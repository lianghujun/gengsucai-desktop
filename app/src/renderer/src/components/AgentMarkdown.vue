<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api } from '../ipc'
import { state } from '../store'
import MarkdownIt from 'markdown-it'
import UiDialog from '../ui/UiDialog.vue'

const props = withDefaults(defineProps<{ content: string; linkMode?: 'right' | 'preview'; streaming?: boolean }>(), { linkMode: 'preview', streaming: false })
const emit = defineEmits<{ 'open-ref': [ref: { kind: string; id: string }] }>()

type ResolvedRef = {
  kind: 'asset' | 'individual'
  id: number
  title: string
  type: string
  url: string | null
  thumbUrl: string | null
  description?: string
  text?: string | null
}

const resolved = ref<Record<string, ResolvedRef>>({})
const previewRef = ref<ResolvedRef | null>(null)

const md = new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: false })

const defaultLinkOpen = md.renderer.rules.link_open || ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx]
  const href = String(token.attrGet('href') || '')
  const refMatch = /^(asset|individual):(\d+)$/.exec(href)
  const castMatch = /^cast:(.+)$/.exec(href)
  const shotMatch = /^shot:(\d+)$/.exec(href)
  const workspaceMatch = /^workspace:(.+)$/.exec(href)
  if (refMatch || castMatch || shotMatch || workspaceMatch) {
    const kind = refMatch ? refMatch[1] : castMatch ? 'cast' : shotMatch ? 'shot' : 'workspace'
    const rawId = refMatch ? refMatch[2] : castMatch ? castMatch[1] : shotMatch ? shotMatch[1] : workspaceMatch![1]
    token.attrSet('data-ref-kind', kind)
    token.attrSet('data-ref-id', kind === 'workspace' ? encodeURIComponent(rawId) : rawId)
    token.attrSet('href', '#')
    token.attrJoin('class', 'md-ref-link')
    return defaultLinkOpen(tokens, idx, options, env, self)
  }
  token.attrSet('target', '_blank')
  token.attrSet('rel', 'noreferrer noopener')
  return defaultLinkOpen(tokens, idx, options, env, self)
}

md.renderer.rules.fence = (tokens, idx) => {
  const token = tokens[idx]
  const info = token.info ? md.utils.unescapeAll(token.info).trim() : ''
  const lang = info.split(/\s+/)[0] || ''
  const escaped = md.utils.escapeHtml(token.content)
  const encoded = encodeURIComponent(token.content)
  if (lang.toLowerCase() === 'mermaid') {
    return `<div class="md-code md-mermaid" data-mermaid="${encoded}"><div class="md-code-bar"><span>mermaid</span><div class="md-code-actions"><button type="button" class="md-mz" data-mz="out" title="缩小">－</button><i class="md-mermaid-zoom">100%</i><button type="button" class="md-mz" data-mz="in" title="放大">＋</button><button type="button" class="md-mz" data-mz="fit" title="适应宽度">适应</button><button type="button" class="md-mz" data-mz="download" title="下载为图片">下载</button><button type="button" class="md-copy" data-code="${encoded}">复制</button></div></div><div class="md-mermaid-stage"></div><div class="md-mermaid-error" hidden></div><pre class="md-mermaid-source" hidden><code>${escaped}</code></pre></div>`
  }
  return `<div class="md-code"><div class="md-code-bar"><span>${md.utils.escapeHtml(lang || 'text')}</span><button type="button" class="md-copy" data-code="${encoded}">复制</button></div><pre><code>${escaped}</code></pre></div>`
}

const defaultImageOpen = md.renderer.rules.image || ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx]
  if (!token.attrGet('loading')) token.attrSet('loading', 'lazy')
  if (!token.attrGet('decoding')) token.attrSet('decoding', 'async')
  return defaultImageOpen(tokens, idx, options, env, self)
}

md.renderer.rules.code_inline = (tokens, idx) => {
  const text = tokens[idx].content || ''
  const match = /^workspace:(\S+)$/.exec(text.trim())
  if (!match) return `<code>${md.utils.escapeHtml(text)}</code>`
  const path = match[1]
  return `<a href="#" class="md-ref-link" data-ref-kind="workspace" data-ref-id="${md.utils.escapeHtml(encodeURIComponent(path))}">${md.utils.escapeHtml(text.trim())}</a>`
}

md.core.ruler.push('workspace_linkify', state => {
  for (const block of state.tokens) {
    if (block.type !== 'inline' || !block.children) continue
    const out: any[] = []
    let linkDepth = 0
    for (const child of block.children) {
      if (child.type === 'link_open') linkDepth += 1
      if (child.type === 'link_close') linkDepth = Math.max(0, linkDepth - 1)
      if (child.type !== 'text' || linkDepth > 0) { out.push(child); continue }
      const parts = String(child.content || '').split(/(workspace:[^\s，。；：、！？（）【】《》「」『』"'<>`]+)/g)
      for (const part of parts) {
        if (!part) continue
        const match = /^workspace:(.+)$/.exec(part)
        if (!match) {
          const token = new state.Token('text', '', 0)
          token.content = part
          out.push(token)
          continue
        }
        const open = new state.Token('link_open', 'a', 1)
        open.attrSet('href', part)
        const label = new state.Token('text', '', 0)
        label.content = part
        out.push(open, label, new state.Token('link_close', 'a', -1))
      }
    }
    block.children = out
  }
})

const MD_CACHE_LIMIT = 80
const MD_CACHE_CHARS = 600_000
const mdCache = new Map<string, string>()
let mdCacheChars = 0

function splitFrontmatter(source: string): { rows: [string, string][]; body: string } | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source)
  if (!match) return null
  const rows: [string, string][] = []
  let parent = ''
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^(\s*)([^:#\s][^:]*):(?:\s*(.*))?$/.exec(line)
    if (!kv) continue
    const indented = kv[1].length > 0
    const key = kv[2].trim()
    const val = (kv[3] || '').trim()
    if (!indented) {
      if (val) {
        rows.push([key, val])
        parent = ''
      } else {
        parent = key
      }
    } else if (parent) {
      rows.push([`${parent}.${key}`, val])
    }
  }
  if (!rows.length) return null
  return { rows, body: source.slice(match[0].length) }
}

function renderFrontmatter(rows: [string, string][]): string {
  const clean = (value: string) => {
    const quote = value[0]
    return quote && quote === value[value.length - 1] && (quote === '"' || quote === "'") ? value.slice(1, -1) : value
  }
  const items = rows.map(([key, value]) => `<span class="md-fm-key">${md.utils.escapeHtml(key)}</span><span class="md-fm-val">${md.utils.escapeHtml(clean(value))}</span>`).join('')
  return `<div class="md-frontmatter">${items}</div>`
}

function renderMarkdownCached(source: string): string {
  const hit = mdCache.get(source)
  if (hit !== undefined) {
    mdCache.delete(source)
    mdCache.set(source, hit)
    return hit
  }
  const front = splitFrontmatter(source)
  const value = (front ? renderFrontmatter(front.rows) : '') + md.render(front ? front.body : source)
  if (source.length + value.length <= MD_CACHE_CHARS) {
    mdCache.set(source, value)
    mdCacheChars += source.length + value.length
    while (mdCache.size > 1 && (mdCache.size > MD_CACHE_LIMIT || mdCacheChars > MD_CACHE_CHARS)) {
      const oldest = mdCache.keys().next().value as string
      mdCacheChars -= oldest.length + (mdCache.get(oldest) || '').length
      mdCache.delete(oldest)
    }
  }
  return value
}

const html = computed(() => renderMarkdownCached(props.content || ''))
const refList = computed(() => Object.values(resolved.value))

const host = ref<HTMLElement | null>(null)
let mermaidPromise: Promise<any> | null = null
let mermaidReadyTheme = ''
let mermaidSeq = 0
let mermaidTimer: number | undefined
let mermaidRenderSeq = 0
const mermaidCache = new Map<string, string>()

function mermaidConfig(dark: boolean): Record<string, any> {
  const palette = dark
    ? { bg: '#171A21', node: '#1C222C', text: '#F2F4F8', border: '#3A4352', line: '#727D8E', sub: '#111318', edge: '#171A21' }
    : { bg: '#FFFFFF', node: '#F0F2F5', text: '#101828', border: '#D2D8E0', line: '#98A2B3', sub: '#F8FAFC', edge: '#FFFFFF' }
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    fontFamily: '"Segoe UI Variable Text","Segoe UI","Microsoft YaHei","PingFang SC",sans-serif',
    themeVariables: {
      background: palette.bg,
      fontSize: '13px',
      primaryColor: palette.node,
      primaryTextColor: palette.text,
      primaryBorderColor: palette.border,
      lineColor: palette.line,
      secondaryColor: palette.bg,
      secondaryTextColor: palette.text,
      secondaryBorderColor: palette.border,
      tertiaryColor: palette.sub,
      tertiaryTextColor: palette.text,
      tertiaryBorderColor: palette.border,
      textColor: palette.text,
      edgeLabelBackground: palette.edge,
      clusterBkg: palette.sub,
      clusterBorder: palette.border
    },
    flowchart: { curve: 'basis', padding: 10, nodeSpacing: 32, rankSpacing: 34, useMaxWidth: false }
  }
}

async function mermaidApi(): Promise<any> {
  if (!mermaidPromise) mermaidPromise = import('mermaid').then(mod => (mod as any).default || mod)
  const api = await mermaidPromise
  const theme = state.theme === 'dark' ? 'dark' : 'light'
  if (mermaidReadyTheme !== theme) {
    api.initialize(mermaidConfig(theme === 'dark'))
    mermaidReadyTheme = theme
  }
  return api
}

function mermaidSize(svg: SVGSVGElement): { width: number; height: number } {
  const vb = svg.viewBox?.baseVal
  if (vb && vb.width > 0 && vb.height > 0) return { width: vb.width, height: vb.height }
  const width = Number(svg.getAttribute('width')) || svg.getBoundingClientRect().width || 800
  const height = Number(svg.getAttribute('height')) || svg.getBoundingClientRect().height || 600
  return { width, height }
}

function applyMermaidZoom(block: HTMLElement, zoom: number): void {
  const stage = block.querySelector<HTMLElement>('.md-mermaid-stage')
  const svg = stage?.querySelector<SVGSVGElement>('svg')
  if (!stage || !svg) return
  const next = Math.max(0.2, Math.min(4, zoom))
  const size = mermaidSize(svg)
  svg.style.width = `${Math.round(size.width * next)}px`
  svg.style.height = `${Math.round(size.height * next)}px`
  block.dataset.zoom = String(next)
  const label = block.querySelector<HTMLElement>('.md-mermaid-zoom')
  if (label) label.textContent = `${Math.round(next * 100)}%`
}

function fitMermaidView(block: HTMLElement): void {
  const stage = block.querySelector<HTMLElement>('.md-mermaid-stage')
  const svg = stage?.querySelector<SVGSVGElement>('svg')
  if (!stage || !svg) return
  const available = stage.clientWidth - 24
  const zoom = available > 0 ? Math.min(1, available / mermaidSize(svg).width) : 1
  applyMermaidZoom(block, zoom)
  stage.scrollLeft = 0
  stage.scrollTop = 0
}

function initMermaidView(block: HTMLElement): void {
  const stage = block.querySelector<HTMLElement>('.md-mermaid-stage')
  applyMermaidZoom(block, 1)
  if (stage) {
    stage.scrollLeft = 0
    stage.scrollTop = 0
  }
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return
  const target = event.target as HTMLElement | null
  if (!target || target.closest('button')) return
  const stage = target.closest('.md-mermaid-stage') as HTMLElement | null
  if (!stage || !stage.querySelector('svg')) return
  event.preventDefault()
  const startX = event.clientX
  const startY = event.clientY
  const startLeft = stage.scrollLeft
  const startTop = stage.scrollTop
  stage.classList.add('dragging')
  const move = (e: PointerEvent) => {
    stage.scrollLeft = startLeft - (e.clientX - startX)
    stage.scrollTop = startTop - (e.clientY - startY)
  }
  const end = () => {
    stage.classList.remove('dragging')
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
}

function scheduleMermaidRender(): void {
  if (mermaidTimer) window.clearTimeout(mermaidTimer)
  const seq = ++mermaidRenderSeq
  mermaidTimer = window.setTimeout(() => { void renderMermaids(seq) }, 80)
}

async function renderMermaids(seq: number): Promise<void> {
  const root = host.value
  if (!root || props.streaming) return
  const blocks = Array.from(root.querySelectorAll<HTMLElement>('.md-mermaid'))
  if (!blocks.length) return
  const theme = state.theme === 'dark' ? 'dark' : 'light'
  let api: any
  try {
    api = await mermaidApi()
  } catch (error: any) {
    for (const block of blocks) {
      const errEl = block.querySelector<HTMLElement>('.md-mermaid-error')
      const srcEl = block.querySelector<HTMLElement>('.md-mermaid-source')
      if (errEl) { errEl.hidden = false; errEl.textContent = `图表组件加载失败：${String(error?.message || error || '未知错误').slice(0, 200)}` }
      if (srcEl) srcEl.hidden = false
    }
    return
  }
  for (const block of blocks) {
    if (seq !== mermaidRenderSeq) return
    let source = ''
    try { source = decodeURIComponent(block.dataset.mermaid || '') } catch { source = block.dataset.mermaid || '' }
    if (!source.trim()) continue
    const stage = block.querySelector<HTMLElement>('.md-mermaid-stage')
    const errEl = block.querySelector<HTMLElement>('.md-mermaid-error')
    const srcEl = block.querySelector<HTMLElement>('.md-mermaid-source')
    if (!stage) continue
    const key = `${theme}\n${source}`
    const cached = mermaidCache.get(key)
    if (cached) {
      stage.innerHTML = cached
      if (errEl) errEl.hidden = true
      if (srcEl) srcEl.hidden = true
      block.classList.add('rendered')
      initMermaidView(block)
      continue
    }
    try {
      const result = await api.render(`mmd-${++mermaidSeq}`, source)
      if (seq !== mermaidRenderSeq) return
      if (!result?.svg) throw new Error('没有返回 SVG')
      stage.innerHTML = result.svg
      result.bindFunctions?.(stage)
      if (errEl) errEl.hidden = true
      if (srcEl) srcEl.hidden = true
      block.classList.add('rendered')
      initMermaidView(block)
      if (mermaidCache.size >= 60) mermaidCache.clear()
      mermaidCache.set(key, result.svg)
    } catch (error: any) {
      if (seq !== mermaidRenderSeq) return
      block.classList.add('failed')
      const message = String(error?.message || error || '语法错误').split('\n')[0].slice(0, 200)
      if (errEl) { errEl.hidden = false; errEl.textContent = `图表渲染失败：${message}` }
      if (srcEl) srcEl.hidden = false
    }
  }
}

onMounted(() => { void nextTick(() => scheduleMermaidRender()) })
onBeforeUnmount(() => { if (mermaidTimer) window.clearTimeout(mermaidTimer) })
function scheduleMermaidIfNeeded(): void {
  if (props.streaming || !html.value.includes('md-mermaid')) return
  void nextTick(() => scheduleMermaidRender())
}
watch(html, scheduleMermaidIfNeeded)
watch(() => props.streaming, value => { if (!value) scheduleMermaidIfNeeded() })
watch(() => state.theme, scheduleMermaidIfNeeded)

async function loadRefs(content: string): Promise<void> {
  const found = new Map<string, { kind: 'asset' | 'individual'; id: number }>()
  for (const match of content.matchAll(/\b(asset|individual):(\d+)\b/g)) {
    found.set(`${match[1]}:${match[2]}`, { kind: match[1] as 'asset' | 'individual', id: Number(match[2]) })
  }
  const missing = [...found.entries()].filter(([key]) => !resolved.value[key])
  if (!missing.length) return
  try {
    const results = await Promise.all(missing.map(async ([key, item]) => {
      try {
        const data = await api.agentResolveRef(item.kind, item.id)
        return [key, data] as const
      } catch { return [key, null] as const }
    }))
    const next = { ...resolved.value }
    for (const [key, data] of results) if (data) next[key] = data
    resolved.value = next
  } catch {}
}

watch(() => props.content, content => { void loadRefs(content || '') }, { immediate: true })

async function downloadMermaidImage(block: HTMLElement): Promise<void> {
  const stage = block.querySelector<HTMLElement>('.md-mermaid-stage')
  const svg = stage?.querySelector<SVGSVGElement>('svg')
  const errEl = block.querySelector<HTMLElement>('.md-mermaid-error')
  if (!stage || !svg) return
  try {
    const { width, height } = mermaidSize(svg)
    const clone = svg.cloneNode(true) as SVGSVGElement
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    clone.setAttribute('width', String(width))
    clone.setAttribute('height', String(height))
    clone.style.width = `${width}px`
    clone.style.height = `${height}px`
    clone.style.maxWidth = 'none'
    const xml = new XMLSerializer().serializeToString(clone)
    const image = new Image()
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('图片渲染失败'))
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`
    })
    const scale = Math.min(2, 16000 / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('画布不可用')
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--card').trim() || (state.theme === 'dark' ? '#171A21' : '#FFFFFF')
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!png) throw new Error('图片导出失败')
    const pngUrl = URL.createObjectURL(png)
    const link = document.createElement('a')
    link.href = pngUrl
    link.download = `mermaid-${Date.now()}.png`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(pngUrl), 1500)
  } catch (error: any) {
    if (errEl) {
      errEl.hidden = false
      errEl.textContent = `图片下载失败：${String(error?.message || error || '未知错误').slice(0, 200)}`
      window.setTimeout(() => {
        if (errEl.textContent?.startsWith('图片下载失败')) errEl.hidden = true
      }, 3000)
    }
  }
}

async function onClick(event: MouseEvent): Promise<void> {
  const target = event.target as HTMLElement | null
  if (!target) return
  if (target.classList.contains('md-copy')) {
    event.preventDefault()
    event.stopPropagation()
    const code = decodeURIComponent(target.dataset.code || '')
    try {
      await navigator.clipboard.writeText(code)
      target.textContent = '已复制'
      window.setTimeout(() => { target.textContent = '复制' }, 1200)
    } catch {}
    return
  }
  const zoomBtn = target.closest('[data-mz]') as HTMLElement | null
  if (zoomBtn) {
    event.preventDefault()
    event.stopPropagation()
    const block = zoomBtn.closest('.md-mermaid') as HTMLElement | null
    if (!block) return
    const action = zoomBtn.dataset.mz || ''
    if (action === 'fit') { fitMermaidView(block); return }
    if (action === 'download') { void downloadMermaidImage(block); return }
    const current = Number(block.dataset.zoom) || 1
    applyMermaidZoom(block, action === 'in' ? current * 1.25 : current / 1.25)
    return
  }
  const link = target.closest('a.md-ref-link') as HTMLElement | null
  if (link) {
    event.preventDefault()
    const kind = String(link.dataset.refKind || '')
    const raw = String(link.dataset.refId || '')
    let id = raw
    if (kind === 'workspace' || kind === 'cast') {
      try { id = decodeURIComponent(raw) } catch {}
    }
    if (!kind || !id) return
    if (props.linkMode === 'right') {
      emit('open-ref', { kind, id })
      return
    }
    if (kind === 'asset' || kind === 'individual') {
      await loadRefs(props.content)
      const item = resolved.value[`${kind}:${id}`]
      if (item) previewRef.value = item
    }
    return
  }
  const card = target.closest('.md-ref-card') as HTMLElement | null
  if (card) {
    event.preventDefault()
    const kind = String(card.dataset.refKind || '')
    const id = String(card.dataset.refId || '')
    if (!kind || !id) return
    if (props.linkMode === 'right') {
      emit('open-ref', { kind, id })
      return
    }
    const item = resolved.value[`${kind}:${id}`]
    if (item) previewRef.value = item
  }
}
</script>

<template>
  <div class="agent-markdown" @click="onClick" @pointerdown="onPointerDown">
    <div ref="host" v-html="html"></div>
    <div v-if="refList.length" class="md-ref-strip">
      <button v-for="item in refList" :key="`${item.kind}-${item.id}`" class="md-ref-card" :data-ref-kind="item.kind" :data-ref-id="item.id" :title="item.title">
        <img v-if="item.thumbUrl || item.url" :src="item.thumbUrl || item.url || ''" alt="" loading="lazy" decoding="async" />
        <span v-else class="md-ref-glyph">{{ item.kind === 'individual' ? '个' : '素' }}</span>
        <span class="md-ref-meta"><b>{{ item.title }}</b><em>{{ item.kind === 'individual' ? '个体/道具' : '素材' }}</em></span>
      </button>
    </div>
    <UiDialog :open="previewRef != null" :title="previewRef?.title || '预览'" content-class="md-media-dialog" @update:open="value => { if (!value) previewRef = null }">
      <div v-if="previewRef" class="md-media-body">
        <img v-if="previewRef.type === 'image' || previewRef.type === 'individual'" class="md-media-image" :src="previewRef.url || previewRef.thumbUrl || ''" :alt="previewRef.title" />
        <video v-else-if="previewRef.type === 'video' && previewRef.url" class="md-media-video" :src="previewRef.url" :poster="previewRef.thumbUrl || undefined" controls preload="none" />
        <audio v-else-if="previewRef.type === 'audio' && previewRef.url" :src="previewRef.url" controls />
        <pre v-else-if="previewRef.text" class="md-media-text">{{ previewRef.text.slice(0, 12000) }}</pre>
        <div v-else class="md-media-empty">该素材没有可预览的媒体内容。</div>
        <p v-if="previewRef.description" class="md-media-desc">{{ previewRef.description }}</p>
      </div>
    </UiDialog>
  </div>
</template>

<style scoped>
.agent-markdown{font-size:13px;line-height:1.65;color:var(--ink);word-break:break-word;user-select:text;cursor:text}
.agent-markdown :deep(> div > :first-child){margin-top:0}
.agent-markdown :deep(> div > :last-child){margin-bottom:0}
.agent-markdown :deep(.md-frontmatter){margin:0 0 16px;padding:10px 14px;border:1px solid var(--line2);border-radius:8px;background:var(--surface-2);display:grid;grid-template-columns:max-content minmax(0,1fr);column-gap:16px;row-gap:5px;font-size:12px;line-height:1.6}
.agent-markdown :deep(.md-fm-key){font-family:"Cascadia Code","Consolas",monospace;font-size:12px;color:var(--muted);white-space:nowrap}
.agent-markdown :deep(.md-fm-val){color:var(--ink);min-width:0}
.agent-markdown :deep(p){margin:0 0 6px}
.agent-markdown :deep(p:last-child){margin-bottom:0}
.agent-markdown :deep(h1),.agent-markdown :deep(h2),.agent-markdown :deep(h3),.agent-markdown :deep(h4){margin:10px 0 4px;font-weight:600;line-height:1.4;color:var(--ink)}
.agent-markdown :deep(h1){font-size:15px}
.agent-markdown :deep(h2){font-size:14px}
.agent-markdown :deep(h3){font-size:13px}
.agent-markdown :deep(h4){font-size:13px}
.agent-markdown :deep(ul),.agent-markdown :deep(ol){margin:0 0 6px;padding-left:18px}
.agent-markdown :deep(li){margin:1px 0}
.agent-markdown :deep(li>p){margin:0}
.agent-markdown :deep(blockquote){margin:0 0 6px;padding:2px 10px;border-left:2px solid var(--accent-border);color:var(--ink);background:var(--surface-2);border-radius:4px}
.agent-markdown :deep(a){color:var(--accent-deep);text-decoration:none;border-bottom:1px solid var(--accent-border)}
.agent-markdown :deep(a:hover){border-bottom-color:var(--accent)}
.agent-markdown :deep(a.md-ref-link){border-bottom-style:dashed}
.agent-markdown :deep(code){font-family:"Cascadia Code","Consolas",monospace;font-size:12px;background:var(--surface-2);border:1px solid var(--line2);border-radius:4px;padding:1px 4px}
.agent-markdown :deep(.md-code){margin:7px 0;border:1px solid var(--line2);border-radius:8px;overflow:hidden;background:var(--surface-2)}
.agent-markdown :deep(.md-code-bar){height:28px;display:flex;align-items:center;justify-content:space-between;padding:0 10px;border-bottom:1px solid var(--line2);font-size:11px;color:var(--muted)}
.agent-markdown :deep(.md-copy){height:20px;padding:0 7px;border:1px solid var(--line);border-radius:4px;background:var(--card);color:var(--muted);font-size:11px;cursor:pointer}
.agent-markdown :deep(.md-copy:hover){color:var(--ink);border-color:var(--accent-border)}
.agent-markdown :deep(.md-code pre){margin:0;padding:9px 11px;overflow:auto}
.agent-markdown :deep(.md-code code){background:transparent;border:0;padding:0;font-size:12px;line-height:1.6;color:var(--ink)}
.agent-markdown :deep(table){border-collapse:collapse;margin:7px 0;font-size:12px;display:block;overflow:auto;max-width:100%}
.agent-markdown :deep(th),.agent-markdown :deep(td){border:1px solid var(--line2);padding:5px 8px;text-align:left;vertical-align:top}
.agent-markdown :deep(th){background:var(--surface-2);font-weight:600}
.agent-markdown :deep(hr){border:0;border-top:1px solid var(--line2);margin:10px 0}
.agent-markdown :deep(img){max-width:100%;border-radius:8px;border:1px solid var(--line2);display:block;margin:6px 0}
.agent-markdown :deep(.md-code-actions){display:flex;align-items:center;gap:4px}
.agent-markdown :deep(.md-mz){height:20px;min-width:20px;padding:0 6px;border:1px solid var(--line);border-radius:4px;background:var(--card);color:var(--muted);font-size:11px;line-height:1;cursor:pointer}
.agent-markdown :deep(.md-mz:hover){color:var(--ink);border-color:var(--accent-border)}
.agent-markdown :deep(.md-mermaid-zoom){font-style:normal;font-size:10.5px;color:var(--muted);min-width:34px;text-align:center;font-variant-numeric:tabular-nums}
.agent-markdown :deep(.md-mermaid){background:var(--card)}
.agent-markdown :deep(.md-mermaid-stage){padding:12px;overflow:auto;background:var(--card);cursor:grab;user-select:none;touch-action:none}
.agent-markdown :deep(.md-mermaid-stage.dragging){cursor:grabbing}
.agent-markdown :deep(.md-mermaid-stage:empty){display:none}
.agent-markdown :deep(.md-mermaid-stage svg){display:block;max-width:none;height:auto;margin:0 auto}
.agent-markdown :deep(.md-mermaid-error){padding:8px 11px;border-top:1px solid var(--line2);font-size:11px;line-height:1.5;color:var(--danger);white-space:pre-wrap;word-break:break-word}
.agent-markdown :deep(.md-mermaid-source){margin:0;border-top:1px solid var(--line2)}
.agent-markdown :deep(.md-mermaid-error[hidden]),.agent-markdown :deep(.md-mermaid-source[hidden]){display:none}
.md-ref-strip{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0 2px}
.md-ref-card{display:flex;align-items:center;gap:7px;max-width:220px;padding:5px 7px;border:1px solid var(--line2);border-radius:8px;background:var(--surface-2);cursor:pointer;text-align:left;min-width:0}
.md-ref-card:hover{border-color:var(--accent-border);background:var(--card)}
.md-ref-card img{width:34px;height:34px;border-radius:6px;object-fit:cover;flex:none}
.md-ref-glyph{width:34px;height:34px;border-radius:6px;display:grid;place-items:center;background:var(--card);border:1px solid var(--line2);color:var(--muted);flex:none;font-size:11px}
.md-ref-meta{display:flex;flex-direction:column;min-width:0}
.md-ref-meta b{font-size:11px;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:150px}
.md-ref-meta em{font-style:normal;font-size:11px;color:var(--muted)}
.md-media-body{padding:10px 14px 14px;display:flex;flex-direction:column;gap:8px;max-height:70vh;overflow:auto}
.md-media-image{max-width:100%;max-height:58vh;border-radius:8px;object-fit:contain;background:var(--surface-2)}
.md-media-video{max-width:100%;max-height:58vh;border-radius:8px}
.md-media-text{max-height:52vh;overflow:auto;white-space:pre-wrap;font:12px/1.6 "Cascadia Code","Consolas",monospace;background:var(--surface-2);border:1px solid var(--line2);border-radius:8px;padding:10px;color:var(--ink)}
.md-media-desc{font-size:12px;line-height:1.6;color:var(--muted)}
.md-media-empty{font-size:12px;color:var(--muted);padding:20px;text-align:center}
</style>