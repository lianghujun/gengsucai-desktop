import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('@suite-settings mcp-oauth-check：OAuth 发现、PKCE 授权、Token 注入与 SSE 调用', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  let sse: http.ServerResponse | null = null
  let clientId = ''
  const code = 'code-1'
  const accessToken = 'access-1'
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const origin = `http://127.0.0.1:${(server.address() as any).port}`
    if (req.method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        issuer: origin,
        authorization_endpoint: origin + '/authorize',
        token_endpoint: origin + '/token',
        registration_endpoint: origin + '/register',
        scopes_supported: ['tools']
      }))
      return
    }
    if (req.method === 'POST' && url.pathname === '/register') {
      clientId = 'client-test'
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ client_id: clientId }))
      return
    }
    if (req.method === 'GET' && url.pathname === '/authorize') {
      const redirect = new URL(url.searchParams.get('redirect_uri') || '')
      redirect.searchParams.set('code', code)
      redirect.searchParams.set('state', url.searchParams.get('state') || '')
      res.writeHead(302, { Location: redirect.toString() }).end()
      return
    }
    if (req.method === 'POST' && url.pathname === '/token') {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        const form = new URLSearchParams(body)
        if (form.get('code') === code && form.get('client_id') === clientId && form.get('code_verifier')) {
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ access_token: accessToken, refresh_token: 'refresh-1', expires_in: 3600, token_type: 'Bearer' }))
        } else {
          res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error_description: 'bad code' }))
        }
      })
      return
    }
    if (req.method === 'GET' && url.pathname === '/sse') {
      if (req.headers.authorization !== `Bearer ${accessToken}`) { res.writeHead(401).end(); return }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
      res.write('event: endpoint\ndata: /message\n\n')
      sse = res
      req.on('close', () => { if (sse === res) sse = null })
      return
    }
    if (req.method === 'POST' && url.pathname === '/message') {
      if (req.headers.authorization !== `Bearer ${accessToken}`) { res.writeHead(401).end(); return }
      let body = ''
      req.setEncoding('utf8')
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        res.writeHead(202).end('ok')
        let payload: any = null
        try { payload = JSON.parse(body) } catch { return }
        if (payload?.id == null) return
        const send = (result: unknown) => sse?.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: payload.id, result })}\n\n`)
        if (payload.method === 'initialize') send({ protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'oauth-sse', version: '1.0.0' } })
        else if (payload.method === 'tools/list') send({ tools: [{ name: 'read_note', description: '读取记录', inputSchema: { type: 'object', properties: {} } }] })
        else if (payload.method === 'tools/call') send({ content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] })
        else send({})
      })
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as any).port}`
  const id = `mcp-oauth-${Date.now()}`
  try {
    const config = {
      id, name: 'oauth-sse-test', transport: 'sse',
      command: null, args: [], cwd: null, env: {}, url: origin + '/sse',
      authMode: 'oauth', oauthScopes: 'tools', sourcePath: 'test'
    }
    await window.evaluate(cfg => (window as any).api.capabilitiesInstallMcp([cfg]), config)
    await window.evaluate(capId => (window as any).api.capabilitiesUpdateMcp(capId, { enabled: true }), id)
    const started = await window.evaluate(capId => (window as any).api.capabilitiesOAuthStart(capId, false), id)
    expect(started.authUrl).toContain('/authorize')
    await fetch(started.authUrl, { redirect: 'follow' })
    await expect.poll(async () => (await window.evaluate(capId => (window as any).api.capabilitiesOAuthStatus(capId), id)).authorized, { timeout: 10000 }).toBe(true)
    const loaded = await window.evaluate(capId => (window as any).api.capabilitiesLoadMcp(capId), id)
    expect(loaded.tools.map((tool: any) => tool.name)).toContain('read_note')
    const called = await window.evaluate(capId => (window as any).api.capabilitiesCall(capId, 'read_note', {}), id)
    expect(called.text).toContain('true')
    await window.evaluate(capId => (window as any).api.capabilitiesUnloadMcp(capId), id)
  } finally {
    await window.evaluate(capId => (window as any).api.capabilitiesOAuthClear(capId), id).catch(() => {})
    await window.evaluate(capId => (window as any).api.capabilitiesRemoveMcp(capId), id).catch(() => {})
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  expect(appErrors).toEqual([])
})