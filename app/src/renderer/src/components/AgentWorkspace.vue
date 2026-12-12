<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api, ipcErrorMessage } from '../ipc'
import { gpuHeavyActive, notify } from '../store'
import UiContextMenu from '../ui/UiContextMenu.vue'

type WorkspaceKind = 'image' | 'video' | 'text' | 'file'
interface WorkspaceItem {
  path: string
  name: string
  bytes: number
  modifiedAt: string
  kind: WorkspaceKind
  url?: string | null
}

const props = withDefaults(defineProps<{
  sessionId?: string
  selectedPath?: string
}>(), { sessionId: '', selectedPath: '' })
const emit = defineEmits<{ select: [path: string] }>()

const items = ref<WorkspaceItem[]>([])
const exists = ref(false)
const loading = ref(false)
const current = ref('')
const previewText = ref('')
const previewBusy = ref(false)
const previewMore = ref(false)
const previewBytes = ref(0)

const currentItem = computed(() => items.value.find(item => item.path === current.value) || null)
const listedBytes = computed(() => items.value.reduce((sum, item) => sum + item.bytes, 0))
const groups = computed(() => {
  const order = ['in', 'out', 'tmp', 'source']
  const labels: Record<string, string> = { in: '输入', out: '产出', tmp: '临时', source: '授权目录' }
  const map = new Map<string, { key: string; label: string; items: WorkspaceItem[] }>()
  for (const item of items.value) {
    const area = item.path.split('/')[0] || 'out'
    const sub = area === 'source' ? item.path.split('/')[1] || '' : ''
    const key = sub ? `${area}:${sub}` : area
    const label = sub ? `授权目录 / ${sub}` : (labels[area] || area)
    if (!map.has(key)) map.set(key, { key, label, items: [] })
    map.get(key)!.items.push(item)
  }
  return [...map.values()].sort((a, b) => {
    const ai = order.indexOf(a.key.split(':')[0])
    const bi = order.indexOf(b.key.split(':')[0])
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi) || a.label.localeCompare(b.label)
  })
})

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function fmtTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

function glyph(item: WorkspaceItem): string {
  if (item.kind === 'image') return '图'
  if (item.kind === 'video') return '视'
  if (item.kind === 'text') return '文'
  return (item.name.split('.').pop() || '件').slice(0, 2).toUpperCase()
}

function reset(): void {
  items.value = []
  exists.value = false
  current.value = ''
  previewText.value = ''
  previewMore.value = false
  previewBytes.value = 0
}

async function loadText(item: WorkspaceItem): Promise<void> {
  if (!props.sessionId) return
  previewBusy.value = true
  previewText.value = ''
  try {
    const result = await api.taskWorkspaceRead(props.sessionId, item.path, 20000)
    if (current.value !== item.path) return
    previewText.value = String(result?.text || '')
    previewMore.value = !result?.eof
    previewBytes.value = Number(result?.bytes) || item.bytes
  } catch (error: any) {
    notify({ title: '文件读取失败', message: ipcErrorMessage(error), kind: 'error' })
  } finally {
    previewBusy.value = false
  }
}

function select(path: string): void {
  const item = items.value.find(entry => entry.path === path)
  if (!item) return
  current.value = path
  emit('select', path)
  previewText.value = ''
  previewMore.value = false
  previewBytes.value = item.bytes
  if (item.kind === 'text') void loadText(item)
}

async function refresh(focusPath = ''): Promise<void> {
  if (!props.sessionId) {
    reset()
    return
  }
  loading.value = true
  try {
    const result = await api.taskWorkspaceList(props.sessionId)
    items.value = Array.isArray(result?.items) ? result.items : []
    exists.value = !!result?.exists
    const wanted = focusPath || props.selectedPath || current.value
    const next = items.value.find(item => item.path === wanted)
      || items.value.find(item => item.kind === 'text')
      || items.value[0]
    if (next) select(next.path)
    else reset()
  } catch (error: any) {
    notify({ title: '工作区读取失败', message: ipcErrorMessage(error), kind: 'error' })
  } finally {
    loading.value = false
  }
}

function reveal(item: WorkspaceItem | null): void {
  if (!item || !props.sessionId) return
  void api.taskWorkspaceReveal(props.sessionId, item.path)
}

function onRowMenu(item: WorkspaceItem, key: string | number): void {
  if (String(key) === 'reveal') reveal(item)
}

let offEvent: (() => void) | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null
function scheduleRefresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => { refreshTimer = null; void refresh() }, 250)
}

watch([() => props.sessionId, () => props.selectedPath], ([sessionId, path]) => {
  if (!sessionId) {
    reset()
    return
  }
  if (path && path !== current.value) void refresh(path)
  else if (!items.value.length) void refresh()
}, { immediate: true })

onMounted(() => {
  offEvent = api.onAgentEvent((event: any) => {
    if (!event || event.sessionId !== props.sessionId) return
    if (event.type === 'done' || event.type === 'cancelled') scheduleRefresh()
    if (event.type === 'tool_result' && /^workspace_|^cast_asset_import$|^shot_frame_apply$/.test(String(event.call?.name || ''))) scheduleRefresh()
  })
})

onBeforeUnmount(() => {
  offEvent?.()
  if (refreshTimer) clearTimeout(refreshTimer)
})
</script>

<template>
  <div class="agent-workspace">
    <header class="agent-ws-head">
      <div class="agent-ws-summary">
        <b>文件</b>
        <span>{{ items.length }} 个文件 · {{ fmtBytes(listedBytes) }}</span>
      </div>
      <button class="agent-ws-icon" title="刷新工作区" aria-label="刷新工作区" :disabled="loading" @click="refresh()">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.5" /><path d="M13 2.8V6h-3.2" /></svg>
      </button>
    </header>

    <div v-if="!sessionId" class="agent-ws-empty">打开一个会话后显示工作区文件</div>
    <div v-else-if="!exists" class="agent-ws-empty">
      <b>本会话还没有工作区文件</b>
      <span>拖入附件、粘贴图片，或让 Agent 写入文件后会出现在这里</span>
    </div>
    <template v-else>
      <div class="agent-ws-files">
        <div v-for="group in groups" :key="group.key" class="agent-ws-group">
          <div class="agent-ws-group-head"><span>{{ group.label }}</span><em>{{ group.items.length }}</em></div>
          <UiContextMenu
            v-for="item in group.items"
            :key="item.path"
            :items="[{ key: 'reveal', label: '打开所在文件夹' }]"
            @select="key => onRowMenu(item, key)"
          >
            <button class="agent-ws-row" :class="{ on: item.path === current }" :title="item.path + '（修改于 ' + fmtTime(item.modifiedAt) + '）'" @click="select(item.path)">
              <span class="agent-ws-glyph" :data-kind="item.kind">{{ glyph(item) }}</span>
              <span class="agent-ws-name">{{ item.name }}</span>
              <span class="agent-ws-size">{{ fmtBytes(item.bytes) }}</span>
            </button>
          </UiContextMenu>
        </div>
        <div v-if="!items.length" class="agent-ws-empty small">工作区是空的</div>
      </div>

      <div class="agent-ws-preview">
        <header v-if="currentItem" class="agent-ws-preview-head">
          <div><b>{{ currentItem.name }}</b><span>{{ fmtTime(currentItem.modifiedAt) }} · {{ fmtBytes(previewBytes || currentItem.bytes) }}</span></div>
          <button class="agent-ws-icon" title="在文件夹中显示" aria-label="在文件夹中显示" @click="reveal(currentItem)">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.8 4.2h4l1.2 1.3h7.2v7.2H1.8z" /><path d="M8.5 7.2v4M6.7 9h3.6" /></svg>
          </button>
        </header>
        <div v-if="!currentItem" class="agent-ws-empty small">选择左侧文件查看</div>
        <div v-else-if="currentItem.kind === 'text'" class="agent-ws-text">
          <pre v-if="previewText">{{ previewText }}</pre>
          <div v-else-if="previewBusy" class="agent-ws-empty small">读取中…</div>
          <div v-else class="agent-ws-empty small">文件为空</div>
          <div v-if="previewMore" class="agent-ws-more">仅显示文件开头；完整内容可让 Agent 分页读取或在文件夹中打开</div>
        </div>
        <div v-else-if="currentItem.kind === 'image'" class="agent-ws-media">
          <img v-if="currentItem.url" :src="currentItem.url" :alt="currentItem.name" />
          <div v-else class="agent-ws-empty small">无法预览这张图片</div>
        </div>
        <div v-else-if="currentItem.kind === 'video'" class="agent-ws-media">
          <video v-if="currentItem.url && !gpuHeavyActive" :src="currentItem.url" controls preload="none"></video>
          <div v-else-if="gpuHeavyActive" class="agent-ws-empty small">GPU 任务运行中，已暂停视频预览；任务结束后再查看。</div>
          <div v-else class="agent-ws-empty small">无法预览这个视频</div>
        </div>
        <div v-else class="agent-ws-empty small">
          <b>{{ currentItem.name }}</b>
          <span>这个类型暂不支持预览，可在文件夹中打开</span>
          <button class="mini" @click="reveal(currentItem)">在文件夹中显示</button>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.agent-workspace{height:100%;min-height:0;display:flex;flex-direction:column;background:var(--paper);color:var(--ink)}
.agent-ws-head{display:flex;align-items:center;gap:8px;height:40px;min-height:40px;padding:0 10px 0 13px;border-bottom:1px solid var(--line);background:var(--panel)}
.agent-ws-summary{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.agent-ws-summary b{font-size:12px;font-weight:600}
.agent-ws-summary span{font-size:11px;color:var(--muted)}
.agent-ws-icon{width:26px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted);display:grid;place-items:center;cursor:pointer;flex:none}
.agent-ws-icon:hover{background:var(--hover);color:var(--ink)}
.agent-ws-icon:disabled{opacity:.5;cursor:default}
.agent-ws-icon svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.agent-ws-files{flex:0 0 42%;min-height:0;overflow:auto;border-bottom:1px solid var(--line);scrollbar-width:none}
.agent-ws-files::-webkit-scrollbar{display:none}
.agent-ws-group{padding:6px 6px 4px}
.agent-ws-group+.agent-ws-group{border-top:1px solid var(--line2)}
.agent-ws-group-head{display:flex;align-items:center;gap:6px;padding:3px 6px 5px;font-size:11px;color:var(--muted)}
.agent-ws-group-head em{font-style:normal;color:var(--muted);opacity:.8}
.agent-ws-row{width:100%;display:flex;align-items:center;gap:7px;height:32px;padding:0 7px;border:0;border-left:2px solid transparent;background:transparent;color:var(--ink);font-size:12px;text-align:left;cursor:pointer;border-radius:5px;min-width:0}
.agent-ws-row:hover{background:var(--hover)}
.agent-ws-row.on{background:var(--accent-soft);border-left-color:var(--accent);color:var(--accent-deep)}
.agent-ws-glyph{width:22px;height:22px;border-radius:5px;border:1px solid var(--line);background:var(--card);color:var(--muted);font-size:10px;display:grid;place-items:center;flex:none}
.agent-ws-glyph[data-kind="text"]{color:var(--accent-deep);border-color:var(--accent-border)}
.agent-ws-name{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-ws-size{font-size:10px;color:var(--muted);flex:none}
.agent-ws-preview{flex:1;min-height:0;display:flex;flex-direction:column}
.agent-ws-preview-head{display:flex;align-items:center;gap:8px;height:34px;min-height:34px;padding:0 8px 0 11px;border-bottom:1px solid var(--line2)}
.agent-ws-preview-head>div{display:flex;flex-direction:column;gap:0;min-width:0;flex:1}
.agent-ws-preview-head b{font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-ws-preview-head span{font-size:10px;color:var(--muted)}
.agent-ws-text{flex:1;min-height:0;overflow:auto;padding:9px 11px 12px;scrollbar-width:none}
.agent-ws-text::-webkit-scrollbar{display:none}
.agent-ws-text pre{margin:0;font:12px/1.6 "Cascadia Mono",Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--sub);user-select:text;cursor:text}
.agent-ws-more{margin-top:10px;padding-top:8px;border-top:1px solid var(--line2);font-size:11px;color:var(--muted);line-height:1.5}
.agent-ws-media{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:10px;background:var(--surface-2)}
.agent-ws-media img{max-width:100%;max-height:100%;object-fit:contain;border-radius:8px}
.agent-ws-media video{max-width:100%;max-height:100%;border-radius:8px}
.agent-ws-empty{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;padding:16px;text-align:center;color:var(--muted);font-size:11px;line-height:1.55}
.agent-ws-empty b{font-size:12px;font-weight:600;color:var(--sub)}
.agent-ws-empty span{max-width:250px}
.agent-ws-empty.small{flex:none;padding:18px 12px}
</style>