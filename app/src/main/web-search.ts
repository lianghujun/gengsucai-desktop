import { TOOL_LIMITS } from './agent/limits'

export interface WebSearchItem {
  title: string
  url: string
  snippet: string
  domain: string
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', middot: '·',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
  copy: '©', reg: '®', trade: '™'
}

function decodeEntities(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, key: string) => {
      const lower = key.toLowerCase()
      if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16) || 0)
      if (lower.startsWith('#')) return String.fromCodePoint(parseInt(lower.slice(1), 10) || 0)
      return ENTITIES[lower] ?? all
    })
    .replace(/\s+/g, ' ')
    .trim()
}

function requestSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(TOOL_LIMITS.webTimeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

function parseSoHtml(html: string, count: number): WebSearchItem[] {
  const items: WebSearchItem[] = []
  const blocks = html.match(/<li class="res-list[\s\S]*?<\/li>/g) || []
  for (const block of blocks) {
    const heading = (block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/) || [])[1] || ''
    const title = decodeEntities(heading)
    const mdUrl = decodeEntities((block.match(/data-mdurl="([^"]+)"/) || [])[1] || '')
    const href = mdUrl || decodeEntities((heading.match(/href="([^"]+)"/) || [])[1] || '')
    if (!title || !href || !/^https?:\/\//i.test(href)) continue
    const descBlock = (block.match(/<p class="res-desc"[\s\S]*?<\/p>/) || [])[0] || ''
    const summary = (descBlock.match(/class="res-list-summary"[^>]*>([\s\S]*?)<\/span>/) || [])[1] || descBlock
    const snippet = decodeEntities(summary)
    const cite = decodeEntities((block.match(/<cite[^>]*>([\s\S]*?)<\/cite>/) || [])[1] || '')
    let domain = cite.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
    if (!domain) {
      try { domain = new URL(href).hostname.replace(/^www\./, '') } catch {}
    }
    items.push({ title, url: href, snippet, domain })
    if (items.length >= count) break
  }
  return items
}

async function searchSo(query: string, count: number, signal?: AbortSignal): Promise<WebSearchItem[]> {
  const res = await fetch(`https://www.so.com/s?q=${encodeURIComponent(query)}`, {
    signal: requestSignal(signal),
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
      Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5'
    }
  })
  if (!res.ok) throw new Error(`搜索请求失败 HTTP ${res.status}`)
  return parseSoHtml(await res.text(), count)
}

function jumpTarget(href: string): string {
  try {
    const parsed = new URL(href, 'https://so.toutiao.com')
    if (!parsed.pathname.startsWith('/search/jump')) return parsed.href
    const raw = parsed.searchParams.get('url') || ''
    if (!/^https?:\/\//i.test(raw)) return parsed.href
    try {
      const nested = new URL(raw)
      const h5 = nested.searchParams.get('h5_url') || ''
      if (/^https?:\/\//i.test(h5)) return h5
    } catch {}
    return raw
  } catch {
    return href
  }
}

function parseToutiaoHtml(html: string, query: string, count: number): WebSearchItem[] {
  const tokens = query.split(/\s+/).filter(token => token.length >= 2)
  const items: { item: WebSearchItem; score: number }[] = []
  const seenText = new Set<string>()
  const seenUrl = new Set<string>()
  for (const match of html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]{0,1800}?)<\/a>/g)) {
    const href = decodeEntities(match[1])
    if (!href.includes('/search/jump')) continue
    const text = decodeEntities(match[2])
    if (text.length < 16 || text.length > 520) continue
    if (/^(首页|登录|下载|打开|查看更多|立即播放)/.test(text)) continue
    const url = jumpTarget(href)
    if (!/^https?:\/\//i.test(url)) continue
    const key = text.slice(0, 40)
    if (seenText.has(key) || seenUrl.has(url + key)) continue
    seenText.add(key)
    seenUrl.add(url + key)
    let domain = ''
    try { domain = new URL(url).hostname.replace(/^www\./, '') } catch {}
    const score = tokens.reduce((sum, token) => sum + (text.includes(token) ? 2 : 0), 0) + (text.includes('简介') || text.includes('作者') ? 1 : 0)
    items.push({
      item: { title: text.slice(0, 80), url, snippet: text, domain },
      score
    })
  }
  return items.sort((a, b) => b.score - a.score).slice(0, count).map(entry => entry.item)
}

async function searchToutiao(query: string, count: number, signal?: AbortSignal): Promise<WebSearchItem[]> {
  const res = await fetch(`https://so.toutiao.com/search?keyword=${encodeURIComponent(query)}`, {
    signal: requestSignal(signal),
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
      Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5'
    }
  })
  if (!res.ok) throw new Error(`搜索请求失败 HTTP ${res.status}`)
  return parseToutiaoHtml(await res.text(), query, count)
}

async function searchBingRss(query: string, count: number, signal?: AbortSignal): Promise<WebSearchItem[]> {
  const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}&format=rss&count=${count}`
  const res = await fetch(url, { signal: requestSignal(signal) })
  if (!res.ok) throw new Error(`搜索请求失败 HTTP ${res.status}`)
  const xml = await res.text()
  const items: WebSearchItem[] = []
  const blocks = xml.match(/<item>[\s\S]*?<\/item>/g) || []
  for (const block of blocks) {
    const title = decodeEntities((block.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '')
    const link = decodeEntities((block.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || '')
    const snippet = decodeEntities((block.match(/<description>([\s\S]*?)<\/description>/) || [])[1] || '')
    if (!title || !link || !/^https?:\/\//i.test(link)) continue
    let domain = ''
    try { domain = new URL(link).hostname.replace(/^www\./, '') } catch {}
    items.push({ title, url: link, snippet, domain })
    if (items.length >= count) break
  }
  return items
}

export async function searchWeb(query: string, count: number, signal?: AbortSignal): Promise<WebSearchItem[]> {
  const limit = Math.max(1, Math.min(TOOL_LIMITS.webResultMax, Number(count) || TOOL_LIMITS.webResultDefault))
  let firstError: unknown = null
  for (const search of [searchToutiao, searchSo, searchBingRss]) {
    try {
      const items = await search(query, limit, signal)
      if (items.length) return items
    } catch (error) {
      if (signal?.aborted) throw error
      if (!firstError) firstError = error
    }
  }
  if (firstError) throw firstError
  return []
}
