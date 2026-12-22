<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api } from '../ipc'
import { notify } from '../store'
import UiDialog from '../ui/UiDialog.vue'
import type { AiPromptHistoryEntry } from '../../../shared/ai'

const props = defineProps<{
  open: boolean
  projectId: number
  outlineId: number
  shotLabel: string
}>()

const emit = defineEmits<{
  (e: 'update:open', value: boolean): void
  (e: 'restored', payload: any): void
}>()

const entries = ref<AiPromptHistoryEntry[]>([])
const selectedId = ref<number | null>(null)
const loading = ref(false)
const restoring = ref(false)
const errorText = ref('')
let loadSeq = 0

const selectedEntry = computed(() => entries.value.find(item => item.id === selectedId.value) || entries.value[0] || null)
const selectedIndex = computed(() => {
  const entry = selectedEntry.value
  return entry ? entries.value.findIndex(item => item.id === entry.id) : -1
})
const selectedVersion = computed(() => selectedIndex.value >= 0 ? entries.value.length - selectedIndex.value : 0)

function humanizePrompt(text: string): string {
  return String(text || '')
    .replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
    .replace(/\[\[([^\]|]+)\]\]/g, (_match, inner) => {
      const parts = String(inner).split(':')
      return parts.length > 1 ? parts[parts.length - 1] : String(inner)
    })
}

const PROMPT_HEADING_LABELS: Record<string, string> = {
  subject_definitions: '主体定义',
  summary: '摘要',
  retention_analysis: '保留分析',
  visual: '画面',
  soundscape: '环境声',
  music: '配乐'
}
const selectedBlocks = computed(() => {
  const text = humanizePrompt(selectedEntry.value?.positivePrompt || '')
  const out: { title: string; body: string }[] = []
  let cursor = { title: '', lines: [] as string[] }
  for (const line of text.split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.+)$/.exec(line.trim())
    if (heading) {
      if (cursor.title || cursor.lines.join('').trim()) out.push({ title: cursor.title, body: cursor.lines.join('\n').trim() })
      const rawTitle = heading[1].trim()
      cursor = { title: PROMPT_HEADING_LABELS[rawTitle.toLowerCase()] || rawTitle, lines: [] }
    } else {
      cursor.lines.push(line)
    }
  }
  if (cursor.title || cursor.lines.join('').trim()) out.push({ title: cursor.title, body: cursor.lines.join('\n').trim() })
  return out
})

async function load(): Promise<void> {
  const seq = ++loadSeq
  loading.value = true
  errorText.value = ''
  try {
    const rows = await api.aiPromptHistory(props.projectId, props.outlineId) as AiPromptHistoryEntry[]
    if (seq !== loadSeq) return
    entries.value = Array.isArray(rows) ? rows : []
    selectedId.value = entries.value[0]?.id ?? null
  } catch (error: any) {
    if (seq !== loadSeq) return
    entries.value = []
    selectedId.value = null
    errorText.value = error?.message || '读取提示词历史失败'
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch(() => [props.open, props.projectId, props.outlineId] as const, ([open]) => {
  if (open) void load()
  else {
    loadSeq += 1
    loading.value = false
    restoring.value = false
  }
})

function fmtDateTime(value: string): string {
  const date = new Date(value)
  if (!value || Number.isNaN(date.getTime())) return value || '—'
  return date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

function previewText(text: string): string {
  const flat = humanizePrompt(text).replace(/^#{1,6}\s+/gm, '').replace(/\s+/g, ' ').trim()
  return flat.length > 92 ? `${flat.slice(0, 92)}…` : (flat || '（空提示词）')
}

async function restore(): Promise<void> {
  const entry = selectedEntry.value
  if (!entry || restoring.value) return
  restoring.value = true
  try {
    const result = await api.aiPromptRestore(props.projectId, props.outlineId, entry.id) as any
    emit('restored', { ...result, outlineId: props.outlineId, historyId: entry.id })
    emit('update:open', false)
  } catch (error: any) {
    notify({ title: '恢复历史版本失败', message: error?.message || '未知错误', kind: 'error', toast: '恢复失败' })
  } finally {
    restoring.value = false
  }
}
</script>

<template>
  <UiDialog :open="open" title="提示词历史" content-class="ow-prompt-history-modal" hide-header @update:open="value => emit('update:open', value)">
    <header class="ph-head">
      <div class="ph-title"><b>提示词历史</b><span>{{ shotLabel }}</span></div>
      <button type="button" class="mini icon-only ph-close" title="关闭" aria-label="关闭" @click="emit('update:open', false)">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        <span class="sr-only">关闭</span>
      </button>
    </header>
    <div class="ph-body">
      <div v-if="loading && !entries.length" class="ph-state">正在读取历史版本…</div>
      <div v-else-if="errorText && !entries.length" class="ph-state ph-state-error">
        <span>{{ errorText }}</span>
        <button type="button" class="btn" @click="load">重试</button>
      </div>
      <div v-else-if="!entries.length" class="ph-state">还没有历史版本；提示词修改后会在这里保留旧版本。</div>
      <template v-else>
        <aside class="ph-side" aria-label="历史版本">
          <button
            v-for="entry in entries"
            :key="entry.id"
            type="button"
            class="ph-item"
            :class="{ on: selectedEntry?.id === entry.id }"
            @click="selectedId = entry.id"
          >
            <span class="ph-item-top">
              <b>第 {{ entries.length - entries.findIndex(item => item.id === entry.id) }} 版</b>
              <span>{{ fmtDateTime(entry.createdAt) }}</span>
            </span>
            <span class="ph-item-snippet">{{ previewText(entry.positivePrompt) }}</span>
          </button>
        </aside>
        <section v-if="selectedEntry" class="ph-main">
          <header class="ph-main-head">
            <div class="ph-main-title">
              <b>第 {{ selectedVersion }} 版</b>
              <span>{{ fmtDateTime(selectedEntry.createdAt) }}</span>
            </div>
            <button type="button" class="btn primary" :disabled="restoring" @click="restore">{{ restoring ? '恢复中…' : '恢复此版本' }}</button>
          </header>
          <div class="ph-preview">
            <template v-if="selectedBlocks.length">
              <section v-for="(block, index) in selectedBlocks" :key="index" class="ph-block">
                <b v-if="block.title" class="ph-block-title">{{ block.title }}</b>
                <pre v-if="block.body">{{ block.body }}</pre>
              </section>
            </template>
            <pre v-else class="ph-empty">（空提示词）</pre>
          </div>
          <footer class="ph-foot">恢复后当前版本会保留在历史里，可以再切换回来。</footer>
        </section>
      </template>
    </div>
  </UiDialog>
</template>

<style scoped>
:global(.ui-dialog.ow-prompt-history-modal){width:min(920px,calc(100vw - 56px));height:min(620px,calc(100vh - 80px));max-width:none;max-height:none;padding:0;overflow:hidden;display:flex;flex-direction:column}
.ph-head{flex:none;display:flex;align-items:center;gap:10px;height:52px;padding:0 12px 0 18px;border-bottom:1px solid var(--line);background:var(--card)}
.ph-title{display:flex;align-items:baseline;gap:10px;min-width:0}
.ph-title b{font-size:14px;font-weight:600}
.ph-title span{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ph-close{margin-left:auto;box-shadow:none}
.ph-close svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round}
.ph-body{flex:1;min-height:0;display:flex;background:var(--paper)}
.ph-state{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:32px;color:var(--muted);font-size:12px;text-align:center;line-height:1.7}
.ph-state-error{color:var(--ink)}
.ph-side{flex:none;width:248px;min-height:0;overflow:auto;padding:6px;border-right:1px solid var(--line);background:var(--card);scrollbar-width:none}
.ph-side::-webkit-scrollbar{display:none}
.ph-item{display:flex;flex-direction:column;gap:4px;width:100%;padding:9px 10px;border:0;border-radius:8px;background:transparent;text-align:left;cursor:pointer;color:var(--ink)}
.ph-item+.ph-item{margin-top:2px}
.ph-item:hover{background:var(--surface-2)}
.ph-item.on{background:var(--surface-2);box-shadow:inset 0 0 0 1px var(--line)}
.ph-item-top{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.ph-item-top b{font-size:12px;font-weight:600}
.ph-item-top span{font-size:11px;color:var(--muted);white-space:nowrap}
.ph-item-snippet{font-size:11.5px;line-height:1.55;color:var(--muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.ph-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}
.ph-main-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 18px;border-bottom:1px solid var(--line2);background:var(--card)}
.ph-main-title{display:flex;flex-direction:column;gap:2px}
.ph-main-title b{font-size:13px;font-weight:600}
.ph-main-title span{font-size:12px;color:var(--muted)}
.ph-preview{flex:1;min-height:0;overflow:auto;padding:18px 20px 24px;scrollbar-width:none}
.ph-preview::-webkit-scrollbar{display:none}
.ph-block+.ph-block{margin-top:18px}
.ph-block-title{display:block;margin-bottom:4px;font-size:12px;font-weight:600;color:var(--sub)}
.ph-preview pre{white-space:pre-wrap;word-break:break-word;font:13px/1.8 "Segoe UI Variable Text","Segoe UI","Microsoft YaHei","PingFang SC",sans-serif;color:var(--ink);user-select:text}
.ph-empty{color:var(--muted)!important}
.ph-foot{flex:none;padding:10px 18px;border-top:1px solid var(--line2);font-size:11.5px;color:var(--muted);background:var(--card)}
</style>
