<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api, ipcErrorMessage } from '../ipc'
import { gpuHeavyActive, notify } from '../store'
import UiContextMenu from '../ui/UiContextMenu.vue'
import WorkspaceEntryIcon from './WorkspaceEntryIcon.vue'
import { buildWorkspaceTree, flattenWorkspaceTree, workspaceIconKind, workspacePathLabel, type WorkspaceItem, type WorkspaceTreeNode } from '../workspaceTree'

const props = withDefaults(defineProps<{
  sessionId?: string
  projectId?: number
  scope?: 'workspace' | 'project'
  selectedPath?: string
  revision?: number
  rootClass?: string
  paneState?: { isActive: (scope: 'workspace' | 'project') => boolean }
}>(), { sessionId: '', projectId: 0, scope: 'workspace', selectedPath: '', revision: 0, rootClass: 'agent-workspace' })
const emit = defineEmits<{
  select: [path: string]
  'add-to-session': [payload: { path: string; label: string; dir: boolean; scope: 'workspace' | 'project' }]
}>()

const FILE_MENU_ITEMS = [
  { key: 'add-to-session', label: '添加到会话' },
  { key: 'copy-path', label: '复制路径' },
  { key: 'reveal', label: '打开所在文件夹' }
]
const DIR_MENU_ITEMS = [
  { key: 'add-to-session', label: '添加到会话' },
  { key: 'copy-path', label: '复制路径' }
]

const items = ref<WorkspaceItem[]>([])
const exists = ref(false)
const loading = ref(false)
const mode = computed<'workspace' | 'project'>(() => props.scope === 'project' ? 'project' : 'workspace')
const paneActive = computed(() => props.paneState ? props.paneState.isActive(mode.value) : true)
const projectAvailable = computed(() => Number(props.projectId) > 0)
const current = ref('')
const previewText = ref('')
const previewBusy = ref(false)
const previewMore = ref(false)
const previewBytes = ref(0)
const query = ref('')
const collapsed = ref<Set<string>>(new Set())
const workspaceEl = ref<HTMLElement | null>(null)
const splitRatio = ref(0.42)
const dragging = ref(false)
const hovering = ref(false)
const glowX = ref(50)
const audioEl = ref<HTMLAudioElement | null>(null)
const audioPlaying = ref(false)
const audioCurrent = ref(0)
const audioDuration = ref(0)
let audioSeeking = false
let dragStartY = 0
let dragStartRatio = 0

const currentItem = computed(() => items.value.find(item => item.path === current.value) || null)
const listedBytes = computed(() => items.value.reduce((sum, item) => sum + item.bytes, 0))
const searching = computed(() => query.value.trim().length > 0)
const roots = computed(() => buildWorkspaceTree(items.value, query.value))
const matchedFiles = computed(() => roots.value.reduce((sum, node) => sum + node.files, 0))
const rows = computed(() => flattenWorkspaceTree(roots.value, node => isOpen(node)))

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

function isOpen(node: WorkspaceTreeNode): boolean {
  return searching.value || !collapsed.value.has(node.path)
}

function toggleDir(node: WorkspaceTreeNode): void {
  if (searching.value) return
  const next = new Set(collapsed.value)
  if (next.has(node.path)) next.delete(node.path)
  else next.add(node.path)
  collapsed.value = next
}

function updateGlow(event: PointerEvent): void {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  if (!rect.width) return
  const x = rect.width > 76 ? Math.max(38, Math.min(rect.width - 38, event.clientX - rect.left)) : rect.width / 2
  glowX.value = (x / rect.width) * 100
}

function startResize(event: PointerEvent): void {
  event.preventDefault()
  dragging.value = true
  dragStartY = event.clientY
  dragStartRatio = splitRatio.value
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  updateGlow(event)
}

function moveResize(event: PointerEvent): void {
  updateGlow(event)
  if (!dragging.value) return
  const height = workspaceEl.value?.clientHeight || 0
  if (!height) return
  splitRatio.value = Math.min(0.72, Math.max(0.18, dragStartRatio + (event.clientY - dragStartY) / height))
}

function endResize(event: PointerEvent): void {
  if (!dragging.value) return
  dragging.value = false
  const el = event.currentTarget as HTMLElement
  try { el.releasePointerCapture(event.pointerId) } catch {}
  const rect = el.getBoundingClientRect()
  hovering.value = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom
}

function nudgeSplit(direction: number): void {
  splitRatio.value = Math.min(0.72, Math.max(0.18, splitRatio.value + direction * 0.02))
}

function fmtClock(seconds: number): string {
  const value = Math.max(0, Math.floor(Number(seconds) || 0))
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`
}

function audioProgress(): number {
  return audioDuration.value ? Math.min(100, (audioCurrent.value / audioDuration.value) * 100) : 0
}

function toggleAudio(): void {
  const el = audioEl.value
  if (!el) return
  if (el.paused) void el.play().catch(() => notify({ title: '无法播放音频', message: '音频文件可能已损坏或格式不受支持', kind: 'error' }))
  else el.pause()
}

function onAudioMeta(event: Event): void {
  const el = event.target as HTMLAudioElement
  audioDuration.value = Number.isFinite(el.duration) ? el.duration : 0
  audioCurrent.value = el.currentTime
}

function onAudioTime(event: Event): void {
  audioCurrent.value = (event.target as HTMLAudioElement).currentTime
}

function seekAudio(event: PointerEvent): void {
  const el = audioEl.value
  if (!el || !audioDuration.value) return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  if (!rect.width) return
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
  el.currentTime = ratio * audioDuration.value
  audioCurrent.value = el.currentTime
}

function startAudioSeek(event: PointerEvent): void {
  audioSeeking = true
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  seekAudio(event)
}

function moveAudioSeek(event: PointerEvent): void {
  if (audioSeeking) seekAudio(event)
}

function endAudioSeek(event: PointerEvent): void {
  audioSeeking = false
  try { (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId) } catch {}
}

function nudgeAudio(direction: number): void {
  const el = audioEl.value
  if (!el || !audioDuration.value) return
  el.currentTime = Math.max(0, Math.min(audioDuration.value, el.currentTime + direction * audioDuration.value * 0.05))
  audioCurrent.value = el.currentTime
}

function reset(): void {
  audioEl.value?.pause()
  audioPlaying.value = false
  audioCurrent.value = 0
  audioDuration.value = 0
  items.value = []
  exists.value = false
  current.value = ''
  previewText.value = ''
  previewMore.value = false
  previewBytes.value = 0
}

let refreshSeq = 0
let readSeq = 0
async function loadText(item: WorkspaceItem): Promise<void> {
  if (mode.value === 'workspace' && !props.sessionId) return
  const token = ++readSeq
  const currentMode = mode.value
  const projectId = props.projectId
  const sessionId = props.sessionId
  const pathValue = item.path
  previewBusy.value = true
  previewText.value = ''
  try {
    const result = currentMode === 'project'
      ? await api.projectWorkspaceRead(projectId, pathValue, 20000)
      : await api.taskWorkspaceRead(sessionId, pathValue, 20000)
    if (token !== readSeq || currentMode !== mode.value || projectId !== props.projectId || sessionId !== props.sessionId) return
    if (current.value !== pathValue) return
    previewText.value = String(result?.text || '')
    previewMore.value = !result?.eof
    previewBytes.value = Number(result?.bytes) || item.bytes
  } catch (error: any) {
    if (token === readSeq && currentMode === mode.value && projectId === props.projectId) {
      notify({ title: '文件读取失败', message: ipcErrorMessage(error), kind: 'error' })
    }
  } finally {
    if (token === readSeq) previewBusy.value = false
  }
}

function select(path: string): void {
  const item = items.value.find(entry => entry.path === path)
  if (!item) return
  if (item.path !== current.value) {
    audioEl.value?.pause()
    audioPlaying.value = false
    audioCurrent.value = 0
    audioDuration.value = 0
  }
  current.value = path
  if (paneActive.value) emit('select', path)
  previewText.value = ''
  previewMore.value = false
  previewBytes.value = item.bytes
  if (item.kind === 'text') void loadText(item)
}

async function refresh(focusPath = ''): Promise<void> {
  const token = ++refreshSeq
  const currentMode = mode.value
  const projectId = props.projectId
  const sessionId = props.sessionId
  const stillCurrent = () => token === refreshSeq && currentMode === mode.value && projectId === props.projectId && sessionId === props.sessionId
  if (currentMode === 'project') {
    if (!projectAvailable.value) {
      reset()
      return
    }
    loading.value = true
    try {
      const result = await api.projectWorkspaceList(projectId)
      if (!stillCurrent()) return
      items.value = Array.isArray(result?.items) ? result.items : []
      exists.value = true
      const wanted = focusPath || (paneActive.value ? props.selectedPath : '') || current.value
      const next = items.value.find(item => item.path === wanted)
        || items.value.find(item => item.kind === 'text')
        || items.value[0]
      if (next) select(next.path)
      else {
        reset()
        exists.value = true
      }
    } catch (error: any) {
      if (stillCurrent()) notify({ title: '项目区读取失败', message: ipcErrorMessage(error), kind: 'error' })
    } finally {
      if (token === refreshSeq) loading.value = false
    }
    return
  }
  if (!sessionId) {
    reset()
    return
  }
  loading.value = true
  try {
    const result = await api.taskWorkspaceList(sessionId)
    if (!stillCurrent()) return
    items.value = Array.isArray(result?.items) ? result.items : []
    exists.value = !!result?.exists
    const wanted = focusPath || (paneActive.value ? props.selectedPath : '') || current.value
    const next = items.value.find(item => item.path === wanted)
      || items.value.find(item => item.kind === 'text')
      || items.value[0]
    if (next) select(next.path)
    else reset()
  } catch (error: any) {
    if (stillCurrent()) notify({ title: '工作区读取失败', message: ipcErrorMessage(error), kind: 'error' })
  } finally {
    if (token === refreshSeq) loading.value = false
  }
}

function reveal(item: WorkspaceItem | null): void {
  if (!item) return
  if (mode.value === 'project') {
    void api.projectWorkspaceReveal(props.projectId, item.path)
    return
  }
  if (!props.sessionId) return
  void api.taskWorkspaceReveal(props.sessionId, item.path)
}

async function copyNodePath(node: WorkspaceTreeNode): Promise<void> {
  try {
    const abs = mode.value === 'project'
      ? await api.projectWorkspaceCopyPath(props.projectId, node.path)
      : props.sessionId ? await api.taskWorkspaceCopyPath(props.sessionId, node.path) : null
    if (!abs) throw new Error(mode.value === 'project' ? '项目路径不可用' : '工作区路径不可用')
    notify({ title: '路径已复制', message: String(abs), kind: 'success', toast: '路径已复制', surface: 'toast' })
  } catch (error: any) {
    notify({ title: '复制路径失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

function onNodeMenu(node: WorkspaceTreeNode, key: string): void {
  if (key === 'add-to-session') {
    emit('add-to-session', { path: node.path, label: node.name, dir: node.type === 'dir', scope: mode.value })
    return
  }
  if (key === 'copy-path') {
    void copyNodePath(node)
    return
  }
  if (key === 'reveal') reveal(node.item || items.value.find(item => item.path === node.path) || null)
}

let offEvent: (() => void) | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null
function scheduleRefresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => {
    refreshTimer = null
    void refresh()
  }, 250)
}

watch(() => props.sessionId, sessionId => {
  query.value = ''
  collapsed.value = new Set()
  readSeq += 1
  if (mode.value !== 'workspace') return
  if (!sessionId) {
    reset()
    return
  }
  void refresh()
})

watch(() => props.projectId, () => {
  if (mode.value === 'project') void refresh()
})

watch(() => props.revision, () => {
  if (props.sessionId) scheduleRefresh()
})

watch(() => props.selectedPath, path => {
  if (!paneActive.value) return
  if (path && path !== current.value) void refresh(path)
})

if (mode.value === 'workspace') {
  if (props.sessionId) void refresh(props.selectedPath)
  else reset()
} else if (projectAvailable.value) {
  void refresh(props.selectedPath)
}

onMounted(() => {
  offEvent = api.onAgentEvent((event: any) => {
    if (!event || event.sessionId !== props.sessionId) return
    if (event.type === 'done' || event.type === 'cancelled') scheduleRefresh()
    if (event.type === 'tool_result' && /^workspace_|^cast_asset_import$|^shot_frame_apply$/.test(String(event.call?.name || ''))) scheduleRefresh()
  })
})

onBeforeUnmount(() => {
  audioEl.value?.pause()
  offEvent?.()
  if (refreshTimer) clearTimeout(refreshTimer)
})
</script>

<template>
  <div ref="workspaceEl" :class="[rootClass, { resizing: dragging }]">
    <header class="agent-ws-head">
      <div class="agent-ws-summary">
        <b>文件</b>
        <span v-if="searching">{{ matchedFiles }} 个匹配 · 共 {{ items.length }} 个文件</span>
        <span v-else>{{ items.length }} 个文件 · {{ fmtBytes(listedBytes) }}</span>
      </div>
      <button class="agent-ws-icon" title="刷新工作区" aria-label="刷新文件" :disabled="loading" @click="refresh()">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.5" /><path d="M13 2.8V6h-3.2" /></svg>
      </button>
    </header>

    <div v-if="mode === 'workspace' && !sessionId" class="agent-ws-empty">打开一个会话后显示工作区文件</div>
    <div v-else-if="!exists" class="agent-ws-empty">
      <b>{{ mode === 'project' ? '项目区还没有产物文件' : '本会话还没有工作区文件' }}</b>
      <span>{{ mode === 'project' ? '生成或渲染后，成片、镜头结果、首尾帧与配音会出现在这里' : '拖入附件、粘贴图片，或让 Agent 写入文件后会出现在这里' }}</span>
    </div>
    <template v-else>
      <label class="agent-ws-search">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M7.1 2.7a4.4 4.4 0 1 0 0 8.8 4.4 4.4 0 0 0 0-8.8z" /><path d="M10.4 10.4l3 3" /></svg>
        <input v-model="query" type="text" placeholder="按文件名搜索" spellcheck="false" aria-label="按文件名搜索文件" />
        <button v-if="query" class="agent-ws-clear" type="button" title="清除搜索" aria-label="清除搜索" @click="query = ''">
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6" /><path d="M9 3L3 9" /></svg>
        </button>
      </label>

      <div class="agent-ws-files" :style="{ flexBasis: `${splitRatio * 100}%` }" role="tree" aria-label="工作区文件">
        <template v-for="row in rows" :key="row.node.key">
          <UiContextMenu
            v-if="row.node.type === 'file'"
            :items="FILE_MENU_ITEMS"
            @select="key => onNodeMenu(row.node, key)"
          >
            <button
              class="agent-ws-row"
              :class="{ on: row.node.path === current }"
              :style="{ paddingLeft: `${6 + row.depth * 16}px` }"
              :title="workspacePathLabel(row.node.path) + '（修改于 ' + fmtTime(row.node.item?.modifiedAt || '') + '）'"
              @click="select(row.node.path)"
            >
              <span class="agent-ws-chev-spacer"></span>
              <span class="agent-ws-fileicon" :data-icon="workspaceIconKind(row.node.item || { kind: 'file', name: row.node.name })">
                <WorkspaceEntryIcon :kind="workspaceIconKind(row.node.item || { kind: 'file', name: row.node.name })" />
              </span>
              <span class="agent-ws-name">{{ row.node.name }}</span>
              <span class="agent-ws-size">{{ fmtBytes(row.node.item?.bytes || 0) }}</span>
            </button>
          </UiContextMenu>
          <UiContextMenu
            v-else
            :items="DIR_MENU_ITEMS"
            @select="key => onNodeMenu(row.node, key)"
          >
            <button
              class="agent-ws-row dir"
              :class="{ open: isOpen(row.node) }"
              :style="{ paddingLeft: `${6 + row.depth * 16}px` }"
              :title="workspacePathLabel(row.node.path)"
              :aria-expanded="isOpen(row.node)"
              @click="toggleDir(row.node)"
            >
              <span class="agent-ws-chev"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5L8 6l-3.5 3.5" /></svg></span>
              <span class="agent-ws-fileicon" data-icon="folder"><WorkspaceEntryIcon kind="folder" /></span>
              <span class="agent-ws-name">{{ row.node.name }}</span>
              <span class="agent-ws-count">{{ row.node.files }}</span>
            </button>
          </UiContextMenu>
        </template>
        <div v-if="!items.length" class="agent-ws-empty small">{{ mode === 'project' ? '项目区还没有产物文件' : '工作区是空的' }}</div>
        <div v-else-if="!matchedFiles" class="agent-ws-empty small">
          <b>没有匹配的文件</b>
          <span>换个文件名关键词试试</span>
        </div>
      </div>

      <div
        class="agent-ws-split"
        :class="{ active: hovering || dragging, dragging }"
        role="separator"
        aria-orientation="horizontal"
        aria-label="调整文件区高度"
        aria-valuemin="18"
        aria-valuemax="72"
        :aria-valuenow="Math.round(splitRatio * 100)"
        :style="{ '--glow-x': `${glowX}%` }"
        tabindex="0"
        @pointerenter="hovering = true"
        @pointerleave="hovering = false"
        @pointerdown="startResize"
        @pointermove="moveResize"
        @pointerup="endResize"
        @pointercancel="endResize"
        @keydown.up.prevent="nudgeSplit(-1)"
        @keydown.down.prevent="nudgeSplit(1)"
      ></div>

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
        <div v-else-if="currentItem.kind === 'video'" class="agent-ws-media is-video">
          <video v-if="currentItem.url && !gpuHeavyActive" :src="currentItem.url" controls preload="metadata"></video>
          <div v-else-if="gpuHeavyActive" class="agent-ws-empty small">GPU 任务运行中，已暂停视频预览；任务结束后再查看。</div>
          <div v-else class="agent-ws-empty small">无法预览这个视频</div>
        </div>
        <div v-else-if="currentItem.kind === 'audio'" class="agent-ws-audio">
          <template v-if="currentItem.url">
            <button class="agent-ws-audio-play" :title="audioPlaying ? '暂停' : '播放'" :aria-label="audioPlaying ? '暂停' : '播放'" @click="toggleAudio">
              <svg v-if="!audioPlaying" viewBox="0 0 16 16" aria-hidden="true"><path d="M5.4 3.4l7.2 4.6-7.2 4.6z" /></svg>
              <svg v-else viewBox="0 0 16 16" aria-hidden="true"><path d="M5.2 3.6h2v8.8h-2zM8.8 3.6h2v8.8h-2z" /></svg>
            </button>
            <div class="agent-ws-audio-body">
              <div
                class="agent-ws-audio-track"
                role="slider"
                tabindex="0"
                aria-label="音频进度"
                aria-valuemin="0"
                :aria-valuemax="Math.round(audioDuration)"
                :aria-valuenow="Math.round(audioCurrent)"
                @pointerdown="startAudioSeek"
                @pointermove="moveAudioSeek"
                @pointerup="endAudioSeek"
                @pointercancel="endAudioSeek"
                @keydown.left.prevent="nudgeAudio(-1)"
                @keydown.right.prevent="nudgeAudio(1)"
              >
                <span class="agent-ws-audio-fill" :style="{ width: `${audioProgress()}%` }"></span>
              </div>
              <div class="agent-ws-audio-time"><span>{{ fmtClock(audioCurrent) }}</span><span>{{ fmtClock(audioDuration) }}</span></div>
            </div>
            <audio
              ref="audioEl"
              :src="currentItem.url"
              preload="metadata"
              @loadedmetadata="onAudioMeta"
              @timeupdate="onAudioTime"
              @play="audioPlaying = true"
              @pause="audioPlaying = false"
              @ended="audioPlaying = false"
            ></audio>
          </template>
          <div v-else class="agent-ws-empty small">无法播放这个音频</div>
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
.agent-workspace,.agent-ws-root{width:100%;height:100%;min-height:0;min-width:0;display:flex;flex-direction:column;background:var(--paper);color:var(--ink);overflow:hidden}
.agent-ws-head{display:flex;align-items:center;gap:8px;height:38px;min-height:38px;padding:0 8px 0 12px;border-bottom:1px solid var(--line2);background:transparent}
.agent-ws-summary{display:flex;align-items:baseline;gap:8px;min-width:0;flex:1}
.agent-ws-summary b{font-size:11.5px;font-weight:600;flex:none}
.agent-ws-summary span{font-size:11px;color:var(--muted);min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-ws-icon{width:24px;height:24px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--muted);display:grid;place-items:center;cursor:pointer;flex:none}
.agent-ws-icon:hover{background:var(--surface-2);color:var(--ink)}
.agent-ws-icon:disabled{opacity:.5;cursor:default}
.agent-ws-icon svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.agent-ws-search{display:flex;align-items:center;gap:6px;height:30px;min-height:30px;margin:4px 8px 8px;padding:0 9px;border:1px solid var(--line-input);border-radius:8px;background:var(--card);color:var(--muted);flex:none;transition:border-color .14s,box-shadow .14s}
.agent-ws-search:hover{border-color:var(--line-input-hover)}
.agent-ws-search:focus-within{border-color:var(--accent);background:var(--card);box-shadow:0 0 0 2px var(--accent-soft)}
.agent-ws-search>svg{width:14px;height:14px;flex:none;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.agent-ws-search input{flex:1;min-width:0;padding:0;border:0;outline:0;background:transparent;color:var(--ink);font-size:12px;line-height:18px}
.agent-ws-search input:focus,.agent-ws-search input:focus-visible{border-color:transparent;box-shadow:none;outline:none}
.agent-ws-search input::placeholder{color:var(--muted)}
.agent-ws-clear{width:16px;height:16px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--muted);display:grid;place-items:center;cursor:pointer;flex:none}
.agent-ws-clear:hover{background:var(--surface-2);color:var(--ink)}
.agent-ws-clear svg{width:11px;height:11px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round}
.agent-workspace.resizing,.agent-ws-root.resizing{user-select:none}
.agent-ws-files{flex:0 0 auto;min-height:0;overflow-y:auto;overflow-x:hidden;padding:4px 8px 8px;scrollbar-width:none}
.agent-ws-files::-webkit-scrollbar{display:none}
.agent-ws-split{position:relative;flex:none;height:9px;cursor:row-resize;touch-action:none;outline:none}
.agent-ws-split::before{content:'';position:absolute;left:0;right:0;top:4px;height:1px;background:var(--line)}
.agent-ws-split::after{content:'';position:absolute;left:var(--glow-x,50%);top:-2px;width:76px;height:13px;transform:translateX(-50%);background:linear-gradient(to right,transparent 0%,var(--accent) 42%,var(--accent) 58%,transparent 100%) center/76px 1px no-repeat,radial-gradient(ellipse at center,var(--accent-border) 0%,transparent 72%);opacity:0;transition:opacity .12s;pointer-events:none}
.agent-ws-split:hover::after,.agent-ws-split.active::after,.agent-ws-split:focus-visible::after{opacity:1}
.agent-ws-split:focus-visible::before{background:var(--accent)}
.agent-ws-row{width:100%;display:flex;align-items:center;gap:7px;height:30px;padding:0 7px;border:0;border-left:0;background:transparent;color:var(--sub);font-size:12px;text-align:left;cursor:pointer;border-radius:8px;min-width:0;transition:background .12s,color .12s}
.agent-ws-row:hover{background:var(--surface-2);color:var(--ink)}
.agent-ws-row.on{background:var(--accent-soft);color:var(--accent-deep)}
.agent-ws-row.on .agent-ws-size,.agent-ws-row.on .agent-ws-count,.agent-ws-row.on .agent-ws-chev{color:var(--accent-deep)}
.agent-ws-row.dir{color:var(--sub);font-weight:500}
.agent-ws-chev,.agent-ws-chev-spacer{width:11px;height:11px;flex:none;margin-right:2px}
.agent-ws-chev{display:grid;place-items:center;color:var(--muted);transition:transform .12s ease}
.agent-ws-chev svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.agent-ws-row.dir.open .agent-ws-chev{transform:rotate(90deg)}
.agent-ws-fileicon{width:16px;height:16px;display:grid;place-items:center;flex:none;color:#64748B}
.agent-ws-fileicon[data-icon="folder"]{color:#F0A93B}
.agent-ws-fileicon[data-icon="text"]{color:#3B82F6}
.agent-ws-fileicon[data-icon="code"]{color:#8B5CF6}
.agent-ws-fileicon[data-icon="data"]{color:#0891B2}
.agent-ws-fileicon[data-icon="image"]{color:#10B981}
.agent-ws-fileicon[data-icon="video"]{color:#F43F5E}
.agent-ws-fileicon[data-icon="audio"]{color:#EC4899}
.agent-ws-fileicon[data-icon="archive"]{color:#64748B}
.agent-ws-fileicon[data-icon="file"]{color:#64748B}
.agent-ws-name{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-ws-size,.agent-ws-count{font-size:11px;color:var(--muted);flex:none}
.agent-ws-count{min-width:12px;text-align:right}
.agent-ws-preview{flex:1;min-height:0;min-width:0;display:flex;flex-direction:column;overflow:hidden}
.agent-ws-preview-head{display:flex;align-items:center;gap:6px;height:40px;min-height:40px;padding:0 8px 0 12px;border-bottom:1px solid var(--line2)}
.agent-ws-preview-head>div{display:flex;flex-direction:column;gap:0;min-width:0;flex:1}
.agent-ws-preview-head b{font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-ws-preview-head span{font-size:11px;color:var(--muted)}
.agent-ws-text{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:12px 14px;scrollbar-width:none}
.agent-ws-text::-webkit-scrollbar{display:none}
.agent-ws-text pre{margin:0;font:11.5px/1.7 "Cascadia Mono",Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--sub);user-select:text;cursor:text}
.agent-ws-more{margin-top:10px;padding-top:8px;border-top:1px solid var(--line2);font-size:11px;color:var(--muted);line-height:1.5}
.agent-ws-media{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:12px;background:transparent}
.agent-ws-media img{max-width:100%;max-height:100%;object-fit:contain;border-radius:10px;border:1px solid var(--line2)}
.agent-ws-media.is-video{align-items:flex-start;padding:0;overflow:auto}
.agent-ws-media.is-video video{width:100%;height:auto;max-height:none;border-radius:0;background:#000}
.agent-ws-audio{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;gap:12px;padding:16px;background:transparent}
.agent-ws-audio-play{width:36px;height:36px;padding:0;border:1px solid var(--accent-border);border-radius:50%;background:var(--card);color:var(--accent-deep);display:grid;place-items:center;cursor:pointer;flex:none}
.agent-ws-audio-play:hover{background:var(--accent-soft)}
.agent-ws-audio-play svg{width:16px;height:16px;fill:currentColor;stroke:none}
.agent-ws-audio-body{width:min(100%,300px);display:flex;flex-direction:column;gap:2px}
.agent-ws-audio-track{position:relative;height:18px;display:flex;align-items:center;cursor:pointer;touch-action:none;outline:none}
.agent-ws-audio-track::before{content:'';position:absolute;left:0;right:0;height:3px;border-radius:2px;background:var(--line-strong)}
.agent-ws-audio-track:focus-visible::before{box-shadow:0 0 0 2px var(--accent-soft)}
.agent-ws-audio-fill{position:absolute;left:0;height:3px;border-radius:2px;background:var(--ink);pointer-events:none}
.agent-ws-audio-time{display:flex;justify-content:space-between;font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums}
.agent-ws-audio audio{display:none}
.agent-ws-empty{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;padding:16px;text-align:center;color:var(--muted);font-size:11px;line-height:1.55}
.agent-ws-empty b{font-size:12px;font-weight:600;color:var(--sub)}
.agent-ws-empty span{max-width:250px}
.agent-ws-empty.small{flex:none;padding:18px 12px}
</style>
