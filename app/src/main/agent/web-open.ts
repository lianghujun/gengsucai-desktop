import { lookup } from 'node:dns/promises'
import { TOOL_LIMITS } from './limits'

export interface WebOpenResult {
  url: string
  title: string
  text: string
  truncated: boolean
  bytes: number
  contentType: string
}

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308])
const TEXTUAL_TYPES = /^(text\/|application\/(xhtml\+xml|xml|json)$)/
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', middot: '·',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
  copy: '©', reg: '®', trade: '™', times: '×', divide: '÷', laquo: '«', raquo: '»'
}

export async function openWebPage(rawUrl: string, signal: AbortSignal, maxChars: number = TOOL_LIMITS.webOpenCharsDefault): Promise<WebOpenResult> {
  const start = await publicUrl(rawUrl)
  let target = start
  let res: Response | null = null
  for (let hop = 0; hop <= TOOL_LIMITS.webOpenRedirectMax; hop += 1) {
    try {
      res = await fetch(target, {
        redirect: 'manual',
        signal: AbortSignal.any([signal, AbortSignal.timeout(TOOL_LIMITS.webTimeoutMs)]),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) GengShipinAgent/1.0',
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.6,*/*;q=0.1',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6'
        }
      })
    } catch (error: any) {
      throw fetchError(error, signal)
    }
    if (!REDIRECT_CODES.has(res.status)) break
    const location = res.headers.get('location')
    if (!location) throw new Error(`打开网页失败：HTTP ${res.status} 没有跳转地址`)
    if (hop === TOOL_LIMITS.webOpenRedirectMax) throw new Error('打开网页失败：跳转次数过多')
    target = await publicUrl(new URL(location, target).href)
  }
  if (!res) throw new Error('打开网页失败')
  if (!res.ok) throw new Error(`打开网页失败：HTTP ${res.status}`)

  const contentType = String(res.headers.get('content-type') || '')
  const mime = contentType.split(';')[0].trim().toLowerCase()
  if (mime && !TEXTUAL_TYPES.test(mime)) throw new Error(`不支持的内容类型：${mime}；web_open 只读取网页与文本`)

  const read = await readLimited(res)
  const charset = charsetOf(contentType, read.bytes)
  const body = decodeBody(read.bytes, charset)
  const html = /html|xml/.test(mime) || (!mime && /<\s*(!doctype html|html|head|body)/i.test(body.slice(0, 512)))
  const page = html ? htmlToText(body) : { title: '', text: body }
  const text = page.text.trim()
  const limit = Math.max(500, Math.min(TOOL_LIMITS.webOpenCharsMax, Math.floor(maxChars) || TOOL_LIMITS.webOpenCharsDefault))
  const clipped = text.slice(0, limit)
  return {
    url: String(res.url || target.href),
    title: page.title.slice(0, TOOL_LIMITS.titleChars),
    text: clipped,
    truncated: read.truncated || clipped.length < text.length,
    bytes: read.bytes.byteLength,
    contentType: mime || 'unknown'
  }
}

async function publicUrl(raw: string): Promise<URL> {
  let url: URL
  try { url = new URL(String(raw || '').trim()) } catch { throw new Error('网页地址无效') }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('只支持 http/https 网页地址')
  if (url.username || url.password) throw new Error('网页地址不能包含账号密码')
  if (isPrivateHost(url.hostname)) throw new Error('不允许访问本机或内网地址')
  let addresses: { address: string }[] = []
  try { addresses = await lookup(url.hostname.replace(/\.$/, ''), { all: true }) } catch {
    throw new Error(`域名解析失败：${url.hostname}`)
  }
  if (!addresses.length) throw new Error(`域名解析失败：${url.hostname}`)
  if (addresses.some(item => isPrivateAddress(item.address))) throw new Error('不允许访问本机或内网地址')
  return url
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (!host) return true
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true
  return isPrivateAddress(host)
}

function isPrivateAddress(value: string): boolean {
  const address = value.replace(/^\[|\]$/g, '').toLowerCase()
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address)
  if (mapped) return isPrivateIpv4(mapped[1])
  if (/^\d+\.\d+\.\d+\.\d+$/.test(address)) return isPrivateIpv4(address)
  if (!address.includes(':')) return false
  if (address === '::' || address === '::1') return true
  if (/^f[cd][0-9a-f]{2}:/.test(address)) return true
  if (/^fe[89ab][0-9a-f]:/.test(address)) return true
  return false
}

function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map(Number)
  if (parts.length !== 4 || parts.some(part => !Number.isFinite(part) || part < 0 || part > 255)) return true
  const [a, b] = parts
  return a === 0 || a === 10 || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19))
    || a >= 224
}

function fetchError(error: any, signal: AbortSignal): Error {
  if (signal.aborted) return new Error('已取消')
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return new Error(`打开网页超时（${Math.round(TOOL_LIMITS.webTimeoutMs / 1000)} 秒）`)
  return new Error(`打开网页失败：${String(error?.message || error)}`)
}

async function readLimited(res: Response): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!res.body) return { bytes: new Uint8Array(), truncated: false }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    const remain = TOOL_LIMITS.webOpenBytesMax - total
    if (value.byteLength > remain) {
      if (remain > 0) chunks.push(value.subarray(0, remain))
      total += Math.max(0, remain)
      truncated = true
      await reader.cancel().catch(() => {})
      break
    }
    chunks.push(value)
    total += value.byteLength
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return { bytes, truncated }
}

function charsetOf(contentType: string, bytes: Uint8Array): string {
  const header = /charset\s*=\s*"?([\w-]+)/i.exec(contentType)
  if (header) return header[1]
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096))
  const meta = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)
  return meta ? meta[1] : 'utf-8'
}

function decodeBody(bytes: Uint8Array, charset: string): string {
  try { return new TextDecoder(charset).decode(bytes) } catch { return new TextDecoder('utf-8').decode(bytes) }
}

export function htmlToText(html: string): { title: string; text: string } {
  const title = textOf(decodeEntities((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || ''))
  let body = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<head[^>]*>[\s\S]*?<\/head>/gi, '')
    .replace(/<(script|style|noscript|template|svg|canvas|iframe)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li(?:\s[^>]*)?>/gi, '\n- ')
    .replace(/<\/(p|div|section|article|main|header|footer|nav|aside|li|tr|h[1-6]|blockquote|pre|table)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
  body = decodeEntities(body)
  const lines = body.replace(/\r/g, '').split('\n')
    .map(line => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
    .filter(Boolean)
  return { title: title.slice(0, TOOL_LIMITS.titleChars), text: lines.join('\n').replace(/\n{3,}/g, '\n\n') }
}

function textOf(value: string): string {
  return value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => codePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => codePoint(Number(dec)))
    .replace(/&([a-z][a-z0-9]+);/gi, (match, name) => ENTITIES[String(name).toLowerCase()] ?? match)
}

function codePoint(value: number): string {
  if (!Number.isFinite(value) || value <= 0 || value > 0x10ffff) return ''
  try { return String.fromCodePoint(value) } catch { return '' }
}