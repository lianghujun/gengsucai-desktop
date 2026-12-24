import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import { app, safeStorage, shell } from 'electron'
import type { McpServerConfig } from '../../shared/types'

interface OAuthTokenRecord {
  accessToken: string
  refreshToken: string | null
  expiresAt: number
  tokenEndpoint: string
  clientId: string
  scopes: string
  issuer: string
}

interface PendingFlow {
  status: 'pending' | 'authorized' | 'error'
  authUrl: string
  error: string | null
  server: http.Server | null
  finish: Promise<void>
  resolve: () => void
}

const pending = new Map<string, PendingFlow>()
const states = new Map<string, { serverId: string; verifier: string; clientId: string; tokenEndpoint: string; redirectUri: string; scopes: string }>()

function tokenFile(): string {
  return path.join(app.getPath('userData'), 'mcp-oauth.json')
}

function readTokens(): Record<string, OAuthTokenRecord> {
  try {
    const raw = fs.readFileSync(tokenFile(), 'utf8')
    if (!raw) return {}
    if (!safeStorage.isEncryptionAvailable()) throw new Error('本机加密不可用，无法读取 OAuth 凭据')
    const json = safeStorage.decryptString(Buffer.from(raw, 'base64'))
    const data = JSON.parse(json)
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

function writeTokens(tokens: Record<string, OAuthTokenRecord>): void {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('本机加密不可用，无法保存 OAuth 凭据')
  const cipher = safeStorage.encryptString(JSON.stringify(tokens)).toString('base64')
  fs.mkdirSync(path.dirname(tokenFile()), { recursive: true })
  fs.writeFileSync(tokenFile(), cipher, 'utf8')
}

function base64url(input: Buffer): string {
  return input.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error(`OAuth 元数据请求失败 ${res.status}`)
  return res.json()
}

async function authMetadata(serverUrl: string): Promise<any> {
  const origin = new URL(serverUrl).origin
  let issuer = origin
  try {
    const resource = await getJson(origin + '/.well-known/oauth-protected-resource')
    const first = Array.isArray(resource?.authorization_servers) ? resource.authorization_servers[0] : null
    if (first) issuer = String(first).replace(/\/$/, '')
  } catch {}
  for (const candidate of [
    issuer + '/.well-known/oauth-authorization-server',
    issuer + '/.well-known/openid-configuration'
  ]) {
    try {
      const meta = await getJson(candidate)
      if (meta?.authorization_endpoint && meta?.token_endpoint) return meta
    } catch {}
  }
  throw new Error('未找到 OAuth 授权服务器元数据；请确认服务器支持 OAuth 2.0 发现')
}

function form(data: Record<string, string>): string {
  return new URLSearchParams(data).toString()
}

function makeFlow(serverId: string): PendingFlow {
  let resolve: () => void = () => {}
  const finish = new Promise<void>(r => { resolve = r })
  return { status: 'pending', authUrl: '', error: null, server: null, finish, resolve }
}

export async function startOAuth(config: McpServerConfig, openBrowser = true): Promise<{ authUrl: string }> {
  if (!config.url) throw new Error('MCP 缺少 URL')
  const existing = pending.get(config.id)
  if (existing?.server) { try { existing.server.close() } catch {} }
  const flow = makeFlow(config.id)
  pending.set(config.id, flow)
  try {
    const meta = await authMetadata(config.url)
    const issuer = String(meta.issuer || new URL(config.url).origin).replace(/\/$/, '')
    const scopes = String(config.oauthScopes || meta.scopes_supported?.join(' ') || '').trim()

    const loop = http.createServer()
    await new Promise<void>(resolve => loop.listen(0, '127.0.0.1', resolve))
    const port = (loop.address() as any).port
    const redirectUri = `http://127.0.0.1:${port}/callback`
    flow.server = loop

    let clientId = ''
    if (meta.registration_endpoint) {
      const res = await fetch(meta.registration_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          client_name: '梗视频',
          redirect_uris: [redirectUri],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
          ...(scopes ? { scope: scopes } : {})
        }),
        signal: AbortSignal.timeout(15000)
      })
      const json: any = await res.json().catch(() => ({}))
      if (!res.ok || !json?.client_id) throw new Error(json?.error_description || 'OAuth 动态客户端注册失败')
      clientId = String(json.client_id)
    } else {
      throw new Error('授权服务器不支持动态客户端注册；请在服务端登记本机客户端后重试')
    }

    const verifier = base64url(crypto.randomBytes(32))
    const challenge = base64url(crypto.createHash('sha256').update(verifier).digest())
    const state = base64url(crypto.randomBytes(16))
    states.set(state, { serverId: config.id, verifier, clientId, tokenEndpoint: meta.token_endpoint, redirectUri, scopes })
    const authUrl = new URL(meta.authorization_endpoint)
    authUrl.searchParams.set('response_type', 'code')
    authUrl.searchParams.set('client_id', clientId)
    authUrl.searchParams.set('redirect_uri', redirectUri)
    authUrl.searchParams.set('code_challenge', challenge)
    authUrl.searchParams.set('code_challenge_method', 'S256')
    authUrl.searchParams.set('state', state)
    if (scopes) authUrl.searchParams.set('scope', scopes)
    flow.authUrl = authUrl.toString()

    const finishFlow = (error: string | null) => {
      flow.status = error ? 'error' : 'authorized'
      flow.error = error
      try { loop.close() } catch {}
      flow.server = null
      flow.resolve()
    }

    loop.on('request', async (req, res) => {
      if (!req.url?.startsWith('/callback')) { res.writeHead(404).end(); return }
      const url = new URL(req.url, 'http://127.0.0.1')
      const error = url.searchParams.get('error')
      const code = url.searchParams.get('code')
      const returnedState = url.searchParams.get('state') || ''
      const item = states.get(returnedState)
      states.delete(returnedState)
      if (error) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<p>授权已取消，可关闭此页。</p>')
        finishFlow(String(error))
        return
      }
      if (!code || !item || item.serverId !== config.id) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end('<p>授权回调无效，可关闭此页。</p>')
        finishFlow('授权回调无效')
        return
      }
      try {
        const tokenRes = await fetch(item.tokenEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: form({
            grant_type: 'authorization_code',
            code,
            redirect_uri: item.redirectUri,
            client_id: item.clientId,
            code_verifier: item.verifier
          }),
          signal: AbortSignal.timeout(20000)
        })
        const tokenJson: any = await tokenRes.json().catch(() => ({}))
        if (!tokenRes.ok || !tokenJson?.access_token) throw new Error(tokenJson?.error_description || 'Token 交换失败')
        const tokens = readTokens()
        tokens[config.id] = {
          accessToken: String(tokenJson.access_token),
          refreshToken: tokenJson.refresh_token ? String(tokenJson.refresh_token) : null,
          expiresAt: Date.now() + (Number(tokenJson.expires_in) || 3600) * 1000,
          tokenEndpoint: item.tokenEndpoint,
          clientId: item.clientId,
          scopes: item.scopes,
          issuer: meta.issuer || new URL(config.url!).origin
        }
        writeTokens(tokens)
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<p>授权完成，可关闭此页并返回梗视频。</p>')
        finishFlow(null)
      } catch (e: any) {
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' }).end('<p>授权失败，请返回应用重试。</p>')
        finishFlow(e?.message || 'Token 交换失败')
      }
    })

    if (openBrowser) void shell.openExternal(authUrl.toString())
    return { authUrl: authUrl.toString() }
  } catch (error: any) {
    flow.status = 'error'
    flow.error = error?.message || 'OAuth 启动失败'
    try { flow.server?.close() } catch {}
    flow.server = null
    flow.resolve()
    throw error
  }
}

export function oauthStatus(serverId: string): { status: string; error: string | null; authorized: boolean } {
  const flow = pending.get(serverId)
  const token = readTokens()[serverId]
  return {
    status: flow?.status || (token ? 'authorized' : 'idle'),
    error: flow?.error || null,
    authorized: !!token
  }
}

export function clearOAuth(serverId: string): void {
  const tokens = readTokens()
  if (tokens[serverId]) {
    delete tokens[serverId]
    writeTokens(tokens)
  }
  const flow = pending.get(serverId)
  try { flow?.server?.close() } catch {}
  pending.delete(serverId)
}

export async function oauthAccessToken(config: McpServerConfig): Promise<string> {
  const tokens = readTokens()
  const token = tokens[config.id]
  if (!token) throw new Error('MCP 需要 OAuth 授权；请在服务器配置中完成授权')
  if (token.expiresAt > Date.now() + 30000) return token.accessToken
  if (!token.refreshToken) throw new Error('OAuth 访问令牌已过期，请重新授权')
  const res = await fetch(token.tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: form({ grant_type: 'refresh_token', refresh_token: token.refreshToken, client_id: token.clientId }),
    signal: AbortSignal.timeout(20000)
  })
  const json: any = await res.json().catch(() => ({}))
  if (!res.ok || !json?.access_token) throw new Error(json?.error_description || 'OAuth 刷新失败，请重新授权')
  const next: OAuthTokenRecord = {
    ...token,
    accessToken: String(json.access_token),
    refreshToken: json.refresh_token ? String(json.refresh_token) : token.refreshToken,
    expiresAt: Date.now() + (Number(json.expires_in) || 3600) * 1000
  }
  tokens[config.id] = next
  writeTokens(tokens)
  return next.accessToken
}