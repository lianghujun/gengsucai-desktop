<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api } from '../ipc'
import MarkdownIt from 'markdown-it'
import UiDialog from '../ui/UiDialog.vue'

const props = withDefaults(defineProps<{ content: string; linkMode?: 'right' | 'preview' }>(), { linkMode: 'preview' })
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
  const href = token.attrGet('href') || ''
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
  return `<div class="md-code"><div class="md-code-bar"><span>${md.utils.escapeHtml(lang || 'text')}</span><button type="button" class="md-copy" data-code="${encodeURIComponent(token.content)}">复制</button></div><pre><code>${escaped}</code></pre></div>`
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

const html = computed(() => md.render(props.content || ''))
const refList = computed(() => Object.values(resolved.value))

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
  <div class="agent-markdown" @click="onClick">
    <div v-html="html"></div>
    <div v-if="refList.length" class="md-ref-strip">
      <button v-for="item in refList" :key="`${item.kind}-${item.id}`" class="md-ref-card" :data-ref-kind="item.kind" :data-ref-id="item.id" :title="item.title">
        <img v-if="item.thumbUrl || item.url" :src="item.thumbUrl || item.url || ''" alt="" />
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