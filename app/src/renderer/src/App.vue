<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import logo from './assets/logo.svg'
import FilterSelect from './components/FilterSelect.vue'
import SettingsView from './components/SettingsView.vue'
import ScreenplayView from './components/ScreenplayView.vue'
import NotificationCenter from './components/NotificationCenter.vue'
import TaskCenter from './components/TaskCenter.vue'
import IndividualView from './components/IndividualView.vue'
import UserFooter from './components/UserFooter.vue'
import LockToggle from './components/LockToggle.vue'
import TagPicker from './components/TagPicker.vue'
import {
  state, bootstrap, initEvents, openLibrary, importAssets, importPaths, select, setFilter, setType,
  setSort, setMode, setPage, setPageSize, toggleTheme, reveal, copyPath, copyText,
  metaRows, defaultMetaKeys, removeTag, setKeyword, openScreenplay, runAnalysis, cancelAnalysis,
  saveSummary, toggleSummaryLock, setAnalysisLocks, updateSettings, notify, deleteAsset
} from './store'
import type { AssetItem, CloseMode, SortKey, TypeTab } from '../../shared/types'

const gridWrap = ref<HTMLElement | null>(null)
const frameStrip = ref<HTMLElement | null>(null)
const dragFilterKey = ref<string | null>(null)
const dragOverKey = ref<string | null>(null)
let filterPressTimer: number | undefined
let filterPressKey: string | null = null
let filterPressEl: HTMLElement | null = null
let filterPressX = 0
let filterPressY = 0
let filterSuppressClick = false
let stripDown = false
let stripMoved = false
let stripCaptured = false
let stripPointerId: number | null = null
let stripResetTimer: number | undefined
let stripStartX = 0
let stripStartScroll = 0
const sortOpen = ref(false)
const deleteAssetOpen = ref(false)
const searchValue = computed(() => state.view === 'library' ? state.keyword : state.view === 'individuals' ? state.individualKeyword : '')
const searchPlaceholder = computed(() => state.view === 'library' ? '搜文件名、标签、场景…' : '搜个体、别名、外观特征…')
const searchVisible = computed(() => state.view === 'library' || state.view === 'individuals')
function onTopSearch(e: Event): void {
  const value = (e.target as HTMLInputElement).value
  if (state.view === 'library') setKeyword(value)
  else if (state.view === 'individuals') state.individualKeyword = value
}
const sortPos = ref({ left: '0px', top: '0px' })
const previewIndex = ref<number | null>(null)
type AssetLightboxItem = { id: number; url: string; title: string }
const assetLightbox = ref<{ items: AssetLightboxItem[]; index: number } | null>(null)
const assetCurrent = computed(() => assetLightbox.value ? assetLightbox.value.items[assetLightbox.value.index] || null : null)
const dragActive = ref(false)
let ro: ResizeObserver | null = null
let offLibraryOpenError: (() => void) | null = null

const closeAction = ref<CloseMode>('hide')
const closeRemember = ref(false)
const openMeta = ref(true)
const openTech = ref(true)

const tabs: TypeTab[] = ['全部', '视频', '图片', '文字']
const sorts: { k: SortKey; n: string }[] = [
  { k: 'default', n: '默认顺序' },
  { k: 'era_detail', n: '朝代/年代（早→晚）' },
  { k: 'headcount', n: '主体规模（少→多）' }
]
const sortLabel = computed(() => sorts.find(s => s.k === state.sort)?.n || '默认顺序')
const pages = computed(() => Math.max(1, Math.ceil(state.total / state.pageSize)))

const tagFilters = computed(() => state.filters.filter(f => f.kind === 'tag'))
const orderedTagFilters = computed(() => {
  const order = state.settings.filterOrder || []
  const pos = new Map(order.map((k, i) => [k, i]))
  return [...tagFilters.value].sort((a, b) => {
    const pa = pos.get(a.key)
    const pb = pos.get(b.key)
    if (pa !== undefined && pb !== undefined) return pa - pb
    if (pa !== undefined) return -1
    if (pb !== undefined) return 1
    return tagFilters.value.indexOf(a) - tagFilters.value.indexOf(b)
  })
})
const techFilters = computed(() => state.filters.filter(f => f.kind === 'field'))

const ERA: Record<string, string> = { 清代: '古代', 民国: '古代', '80年代': '现代' }
const conflict = computed(() => {
  const s = state.selections.era_scale
  const d = state.selections.era_detail
  if (!s || !d) return ''
  if (s === '未来' || ERA[d] !== s) return `「时代大类 ${s}」与「朝代/年代 ${d}」不一致，当前组合可能无结果（不强制）`
  return ''
})

const typeLabel = computed(() => {
  const k = state.detail?.kind
  return k === 'video' ? '视频素材' : k === 'image' ? '图片素材' : k === 'text' ? '文字素材' : '详情'
})
const allMeta = computed(() => metaRows(state.detail))
const visibleMeta = computed(() => {
  if (!state.detail) return []
  const keys = defaultMetaKeys(state.detail.kind)
  return state.showAllMeta ? allMeta.value : allMeta.value.filter(r => keys.includes(r.key))
})
const canExpand = computed(() => allMeta.value.length > visibleMeta.value.length)
const techRows = computed(() => {
  const d = state.detail
  if (!d) return []
  const rows: [string, string][] = []
  if (d.kind === 'text') {
    const ext = (d.name.split('.').pop() || '').toUpperCase()
    if (ext) rows.push(['格式 / 编码', ext + ' / UTF-8'])
    if (d.bytes) rows.push(['文件大小', fmtBytes(d.bytes)])
    if (d.text) {
      rows.push(['字符数', String(d.text.length)])
      rows.push(['行数', String(d.text.split(/\r?\n/).length)])
    }
    rows.push(['导入时间', new Date(d.importedAt).toLocaleString()])
    return rows
  }
  if (d.kind === 'video' && d.codec) rows.push(['容器 / 编码', `${d.container || '—'} / ${d.codec}`])
  else if (d.container) rows.push(['容器', d.container])
  if (d.kind === 'image') {
    const ext = (d.name.split('.').pop() || '').toUpperCase()
    if (ext) rows.push(['格式', ext])
  }
  if (d.codec && d.kind !== 'video') rows.push(['编码', d.codec])
  if (d.resolution || d.aspectRatio) rows.push(['分辨率', [d.resolution, d.aspectRatio].filter(Boolean).join(' · ')])
  if (d.kind === 'video' && d.fps) rows.push(['帧率', d.fps + ' fps'])
  if (d.kind === 'video' && d.bitrateKbps) rows.push(['码率', d.bitrateKbps + ' kbps'])
  if (d.bytes) rows.push(['文件大小', fmtBytes(d.bytes)])
  if (d.kind === 'video' && d.durationMs) rows.push(['时长', fmtDur(d.durationMs)])
  if (d.colorSpace) rows.push(['色彩空间', d.colorSpace])
  if (d.kind === 'video' && d.audio) rows.push(['音频', d.audio])
  return rows
})

function fmtBytes(b: number | null): string {
  if (!b) return '—'
  if (b >= 1073741824) return (b / 1073741824).toFixed(1) + ' GB'
  if (b >= 1048576) return (b / 1048576).toFixed(b > 10485760 ? 0 : 1) + ' MB'
  if (b < 1024) return b + ' B'
  return Math.round(b / 1024) + ' KB'
}
function fmtDur(ms: number | null): string {
  if (!ms) return ''
  const s = Math.round(ms / 1000)
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0')
}
function middleName(s: string | null | undefined, max: number): string {
  const str = s || ''
  if (str.length <= max) return str
  const keep = max - 1
  const head = Math.ceil(keep * 0.58)
  const tail = keep - head
  return str.slice(0, head) + '…' + str.slice(str.length - tail)
}
function onStripDown(e: PointerEvent): void {
  const el = frameStrip.value
  if (!el) return
  stripDown = true
  stripMoved = false
  stripCaptured = false
  stripPointerId = e.pointerId
  stripStartX = e.clientX
  stripStartScroll = el.scrollLeft
  window.clearTimeout(stripResetTimer)
  el.classList.add('dragging')
}
function onStripMove(e: PointerEvent): void {
  const el = frameStrip.value
  if (!stripDown || !el) return
  const dx = e.clientX - stripStartX
  if (Math.abs(dx) > 4) stripMoved = true
  if (stripMoved && !stripCaptured) {
    try { el.setPointerCapture(e.pointerId) } catch {}
    stripCaptured = true
  }
  el.scrollLeft = stripStartScroll - dx
}
function onStripUp(): void {
  stripDown = false
  const el = frameStrip.value
  el?.classList.remove('dragging')
  if (stripCaptured && stripPointerId !== null) {
    try { el?.releasePointerCapture(stripPointerId) } catch {}
  }
  stripCaptured = false
  stripPointerId = null
  window.clearTimeout(stripResetTimer)
  if (stripMoved) stripResetTimer = window.setTimeout(() => { stripMoved = false }, 180)
}
function onFrameClick(shotId: number): void {
  if (stripMoved) return
  const i = previewFramesAll.value.findIndex(s => s.id === shotId)
  if (i >= 0) { assetLightbox.value = null; previewIndex.value = i }
}
function openAssetLightbox(id: number): void {
  const items = state.items
    .filter(it => it.kind === 'image' && it.url)
    .map(it => ({ id: it.id, url: it.url!, title: it.title || it.name || '图片' }))
  const index = items.findIndex(x => x.id === id)
  if (index < 0) return
  previewIndex.value = null
  assetLightbox.value = { items, index }
}
function stepAssetLightbox(delta: number): void {
  if (!assetLightbox.value) return
  const next = Math.min(Math.max(assetLightbox.value.index + delta, 0), assetLightbox.value.items.length - 1)
  assetLightbox.value.index = next
}
function glyph(it: AssetItem): string {
  const raw = (it.title || it.name || '文').replace(/\.[^.]+$/, '')
  return raw.slice(0, 1) || '文'
}
function kindLabel(k: string): string {
  return k === 'video' ? '视频' : k === 'image' ? '图片' : '文字'
}
function cardMeta(it: AssetItem): string {
  if (it.kind === 'text') return it.name
  return [it.resolution, it.fps ? it.fps + 'fps' : '', it.bytes ? fmtBytes(it.bytes) : ''].filter(Boolean).join(' · ')
}
function analysisBadge(it: AssetItem): string {
  const s = it.analysisStatus
  if (s === 'done') return '分镜'
  if (s === 'partial') return '部分'
  if (s === 'failed') return '失败'
  if (s === 'running' || s === 'pending') return '分析中'
  return ''
}
function tagValue(it: AssetItem, key: string): string {
  return it.tags.find(t => t.group === key)?.name || ''
}
function cardTags(it: AssetItem): { name: string; source: 'manual' | 'ai' }[] {
  const keys = it.kind === 'text' ? ['emotion', 'theme'] : ['camera_size', 'emotion', 'style']
  return keys.map(k => it.tags.find(t => t.group === k)).filter((t): t is NonNullable<typeof t> => !!t)
    .map(t => ({ name: t.name, source: t.source === 'ai' ? 'ai' : 'manual' }))
}
function tagSource(key: string, name: string): 'manual' | 'ai' {
  const t = state.detail?.tags.find(x => x.group === key && x.name === name)
  return t?.source === 'ai' ? 'ai' : 'manual'
}
function tagSourceTitle(key: string, name: string): string {
  return tagSource(key, name) === 'ai' ? 'AI 自动标签' : '人工标签'
}

function winMin(): void { window.api.minimize() }
function winMax(): void { window.api.maximize() }
function winClose(): void { window.api.close() }

function filterTargetKey(x: number, y: number): string | null {
  const el = document.elementFromPoint(x, y)
  const wrap = el?.closest('.filter-wrap') as HTMLElement | null
  return wrap?.dataset.key || null
}
function filterPointerDown(e: PointerEvent, key: string): void {
  if (e.button !== 0) return
  filterSuppressClick = false
  filterPressKey = key
  filterPressEl = e.currentTarget as HTMLElement
  filterPressX = e.clientX
  filterPressY = e.clientY
  window.clearTimeout(filterPressTimer)
  filterPressTimer = window.setTimeout(() => {
    if (!filterPressKey) return
    dragFilterKey.value = filterPressKey
    dragOverKey.value = null
    try { filterPressEl?.setPointerCapture(e.pointerId) } catch {}
    filterPressEl?.classList.add('dragging')
  }, 260)
}
function filterPointerMove(e: PointerEvent): void {
  if (!dragFilterKey.value) {
    if (filterPressKey && Math.hypot(e.clientX - filterPressX, e.clientY - filterPressY) > 6) {
      window.clearTimeout(filterPressTimer)
      filterPressKey = null
    }
    return
  }
  e.preventDefault()
  const target = filterTargetKey(e.clientX, e.clientY)
  dragOverKey.value = target && target !== dragFilterKey.value ? target : null
}
function filterPointerUp(e: PointerEvent): void {
  window.clearTimeout(filterPressTimer)
  const from = dragFilterKey.value
  const target = from ? filterTargetKey(e.clientX, e.clientY) : null
  if (from) {
    filterSuppressClick = true
    filterPressEl?.classList.remove('dragging')
    try { filterPressEl?.releasePointerCapture(e.pointerId) } catch {}
    if (target && target !== from) {
      const arr = orderedTagFilters.value.map(g => g.key)
      const fi = arr.indexOf(from)
      if (fi >= 0) {
        arr.splice(fi, 1)
        const ti = arr.indexOf(target)
        arr.splice(ti < 0 ? arr.length : ti, 0, from)
        void updateSettings({ filterOrder: arr })
      }
    }
  }
  dragFilterKey.value = null
  dragOverKey.value = null
  filterPressKey = null
  filterPressEl = null
}
function filterClickCapture(e: MouseEvent): void {
  if (filterSuppressClick) {
    filterSuppressClick = false
    e.preventDefault()
    e.stopPropagation()
  }
}



function computePageSize(): void {
  const el = gridWrap.value
  if (!el) return
  const W = el.clientWidth - 36
  const H = el.clientHeight - 24
  let n: number
  if (state.mode === 'list') {
    n = Math.max(4, Math.floor((H + 8) / 90))
  } else {
    const cols = Math.max(2, Math.floor((W + 14) / 234))
    const colW = (W - (cols - 1) * 14) / cols
    const cardW = Math.min(colW, 320)
    const cardH = Math.round(cardW * 9 / 16) + 80
    const rows = Math.max(1, Math.min(3, Math.floor((H + 14) / (cardH + 14))))
    n = cols * rows
  }
  if (n !== state.pageSize) void setPageSize(n)
}

function changeMode(m: 'grid' | 'list'): void {
  setMode(m)
  nextTick(computePageSize)
}

async function onImport(): Promise<void> {
  const res = await importAssets()
  if (!res) return
  notifyImport(res)
}

function notifyImport(res: { imported: number; duplicated: number; failed: string[] }): void {
  const parts: string[] = []
  if (res.imported) parts.push(`导入 ${res.imported} 个`)
  if (res.duplicated) parts.push(`跳过 ${res.duplicated} 个重复`)
  if (res.failed.length) parts.push(`失败 ${res.failed.length} 个`)
  if (!parts.length) return
  notify({
    title: res.failed.length ? '导入完成（有失败）' : '导入完成',
    message: parts.join('；'),
    kind: res.failed.length ? 'warning' : 'success'
  })
}

function hasExternalFiles(e: DragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')
}
function onDragOver(e: DragEvent): void {
  if (!state.library || state.view !== 'library' || !hasExternalFiles(e)) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
  dragActive.value = true
}
function onDragLeave(e: DragEvent): void {
  const t = e.relatedTarget as Node | null
  if (t && (e.currentTarget as HTMLElement).contains(t)) return
  dragActive.value = false
}
async function onDrop(e: DragEvent): Promise<void> {
  e.preventDefault()
  dragActive.value = false
  if (!state.library || state.view !== 'library' || !hasExternalFiles(e)) return
  const files = Array.from(e.dataTransfer?.files || [])
  const paths: string[] = []
  for (const f of files) {
    const p = window.api.pathForFile(f)
    if (p) paths.push(p)
  }
  if (!paths.length) return
  const res = await importPaths(paths)
  if (!res) return
  notifyImport(res)
}

function openSort(ev: MouseEvent): void {
  const r = (ev.currentTarget as HTMLElement).getBoundingClientRect()
  sortPos.value = { left: Math.min(r.left, window.innerWidth - 190) + 'px', top: r.bottom + 4 + 'px' }
  sortOpen.value = !sortOpen.value
}
function chooseSort(s: SortKey): void {
  sortOpen.value = false
  setSort(s)
}
function onDocClick(e: MouseEvent): void {
  if (!(e.target as HTMLElement).closest('#sortMenu') && !(e.target as HTMLElement).closest('#sortBtn')) sortOpen.value = false
}
function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    if (state.analysisOpen) { state.analysisOpen = false; return }
    if (state.closeDialog) state.closeDialog = false
    sortOpen.value = false
  }
  if (!e.ctrlKey || state.view !== 'library') return
  if (e.key === '1') changeMode('grid')
  if (e.key === '2') changeMode('list')
}
function confirmClose(): void {
  state.closeDialog = false
  void window.api.closeResolve(closeAction.value, closeRemember.value)
}

const analysisEvent = computed(() => state.detail ? state.analysisEvents[state.detail.id] : null)
const analysisBusy = computed(() => {
  const st = analysisEvent.value?.status || state.detail?.analysisStatus
  return st === 'running' || st === 'pending'
})
const importProgress = computed(() => {
  const ids = state.importBatchIds
  if (!ids.length) return null
  const terminal = (s: string | undefined) => s === 'done' || s === 'partial' || s === 'failed'
  let done = 0
  let activeProgress = 0
  let activeStage = ''
  for (const id of ids) {
    const ev = state.analysisEvents[id]
    if (terminal(ev?.status)) { done++; continue }
    if (ev && (ev.status === 'running' || ev.status === 'pending')) {
      activeProgress = Math.max(activeProgress, ev.progress || 0)
      activeStage = ev.stage || (ev.status === 'pending' ? '排队' : '分析中')
    }
  }
  if (done >= ids.length) return null
  if (ids.length === 1) {
    const pct = Math.max(2, Math.min(100, activeProgress))
    return { multi: false, width: pct + '%', tip: `${activeStage || '等待分析'} ${Math.round(pct)}%` }
  }
  const pct = Math.max(2, Math.min(100, ((done + activeProgress / 100) / ids.length) * 100))
  return { multi: true, width: pct + '%', tip: `资源 ${done} / ${ids.length}` }
})

const analysisStatusLabel = computed(() => {
  const st = analysisEvent.value?.status || state.detail?.analysisStatus
  if (analysisBusy.value) return `${analysisEvent.value?.stage || '分析中'} ${Math.round(analysisEvent.value?.progress || 0)}%`
  if (st === 'partial') return '部分完成'
  if (st === 'failed') return '分析失败'
  if (st === 'done') return state.detail?.kind === 'video' ? '分镜已生成' : 'AI 解析完成'
  return '尚未分析'
})
const analyzed = computed(() => {
  const st = analysisEvent.value?.status || state.detail?.analysisStatus
  return !!st
})
const showLocks = computed(() => {
  const st = analysisEvent.value?.status || state.detail?.analysisStatus
  if (!st) return false
  return st === 'done' || st === 'partial' || (state.detail?.shotCount || 0) > 0 || !!state.detail?.aiSummary
})
function toggleLock(key: 'structure' | 'metadata' | 'audio', checked: boolean): void {
  if (!state.detail) return
  void setAnalysisLocks({ [key]: checked })
}
const analysisTitle = computed(() => state.detail?.kind === 'video' ? '分镜剧本' : 'AI 解析')
const allLocked = computed(() => {
  const d = state.detail
  if (!d || !analyzed.value) return false
  if (d.kind === 'video') return d.lockStructure && d.lockMetadata && d.lockAudio && d.aiSummaryLocked
  return d.lockMetadata && d.aiSummaryLocked
})
const summaryDirty = computed(() => (state.summaryDraft || '') !== (state.detail?.aiSummary || ''))
async function onToggleSummaryLock(checked: boolean): Promise<void> {
  await toggleSummaryLock(checked)
}
async function saveSummaryNow(): Promise<void> {
  await saveSummary()
}
const previewFrames = computed(() => (state.analysis?.shots || []).filter(s => s.frameUrl).slice(0, 8))
const previewFramesAll = computed(() => (state.analysis?.shots || []).filter(s => s.frameUrl))
const previewShot = computed(() => previewIndex.value == null ? null : previewFramesAll.value[previewIndex.value] || null)
function stepPreview(delta: number): void {
  const i = previewIndex.value
  if (i == null) return
  const next = Math.min(Math.max(i + delta, 0), previewFramesAll.value.length - 1)
  if (next !== i) previewIndex.value = next
}
function onPreviewKey(e: KeyboardEvent): void {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Escape') return
  if (assetLightbox.value) {
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'ArrowLeft') stepAssetLightbox(-1)
    else if (e.key === 'ArrowRight') stepAssetLightbox(1)
    else assetLightbox.value = null
    return
  }
  if (previewIndex.value == null) return
  e.preventDefault()
  e.stopPropagation()
  if (e.key === 'ArrowLeft') stepPreview(-1)
  else if (e.key === 'ArrowRight') stepPreview(1)
  else previewIndex.value = null
}

function openSp(): void {
  if (state.detail?.kind !== 'video') return
  void openScreenplay(state.detail.id)
}
function analyzeNow(force = false): void {
  if (state.detail) void runAnalysis(state.detail.id, force)
}
function stopAnalysis(): void {
  if (state.detail) void cancelAnalysis(state.detail.id)
}
async function confirmDeleteAsset(): Promise<void> {
  const id = state.detail?.id
  if (id == null) return
  deleteAssetOpen.value = false
  await deleteAsset(id)
}

async function toSettings(): Promise<void> {
  state.settingsOrigin = 'library'
  state.view = 'settings'
}
async function backFromSettings(): Promise<void> {
  state.view = state.settingsOrigin
  if (state.view === 'library') {
    await nextTick()
    computePageSize()
  }
}

onMounted(async () => {
  await initEvents()
  offLibraryOpenError = window.api.onLibraryOpenError(msg => notify({ title: '打开素材库失败', message: String(msg || '未知错误'), kind: 'error' }))
  await bootstrap()
  document.addEventListener('click', onDocClick)
  document.addEventListener('keydown', onKey)
  window.addEventListener('keydown', onPreviewKey, true)
  ro = new ResizeObserver(() => computePageSize())
  if (gridWrap.value) ro.observe(gridWrap.value)
  await nextTick()
  computePageSize()
})
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick)
  document.removeEventListener('keydown', onKey)
  window.removeEventListener('keydown', onPreviewKey, true)
  ro?.disconnect()
  offLibraryOpenError?.()
})
</script>

<template>
  <div class="app" @dragover.prevent @drop.prevent>
    <header class="titlebar">
      <div class="brand">
        <img class="logo" :src="logo" alt="梗素材" />
        <b>梗素材</b>
      </div>
      <div class="modules">
        <button class="module" :class="{ on: state.view === 'library' || state.view === 'settings' }" @click="state.view = 'library'">素材库</button>
        <button class="module" :class="{ on: state.view === 'individuals' }" @click="state.view = 'individuals'">个体库</button>
      </div>
      <label v-show="searchVisible" class="search">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="7" cy="7" r="4.6" /><path d="M10.5 10.5L14 14" /></svg>
        <input :value="searchValue" :placeholder="searchPlaceholder" @input="onTopSearch" />
        <span class="kbd">Ctrl K</span>
      </label>
      <div class="title-actions">
        <button v-if="state.view === 'library'" class="btn" :disabled="!state.library || state.importing" @click="onImport">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 2v8M4.5 6.5L8 10l3.5-3.5" /><path d="M2.5 13.5h11" /></svg>
          {{ state.importing ? '导入中…' : '导入' }}
        </button>
        <button class="icon-btn" :title="state.theme === 'dark' ? '切换明亮主题' : '切换暗黑主题'" @click="toggleTheme">
          <svg v-if="state.theme === 'dark'" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="8" cy="8" r="2.8" /><path d="M8 1.6v1.5M8 12.9v1.5M1.6 8h1.5M12.9 8h1.5M3.5 3.5l1 1M11.5 11.5l1 1M12.5 3.5l-1 1M4.5 11.5l-1 1" /></svg>
          <svg v-else width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M13.5 9.5A5.5 5.5 0 1 1 6.5 2.5a4.5 4.5 0 0 0 7 7z" /></svg>
        </button>
        <div class="win-controls">
          <button title="最小化" @click="winMin"><svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 5h6" stroke="currentColor" stroke-width="1.2" /></svg></button>
          <button title="最大化/还原" @click="winMax"><svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.1"><rect x="1.8" y="3" width="5.2" height="5.2" /><path d="M3.6 3V1.8h4.6v4.6H7" /></svg></button>
          <button id="winClose" title="关闭" @click="winClose"><svg width="10" height="10" viewBox="0 0 10 10"><path d="M2.5 2.5l5 5M7.5 2.5l-5 5" stroke="currentColor" stroke-width="1.2" /></svg></button>
        </div>
      </div>
    </header>

    <div v-if="state.library && state.view === 'library'" class="main">
      <aside class="rail">
        <div class="sec-head" :class="{ closed: !openMeta }" @click="openMeta = !openMeta">
          <svg class="chev" viewBox="0 0 10 10"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" /></svg>
          元数据标签
        </div>
        <div v-show="openMeta" class="meta-grid">
          <div v-for="g in orderedTagFilters" :key="g.key" class="filter-wrap"
            :data-key="g.key" :class="{ dragging: dragFilterKey === g.key, over: dragOverKey === g.key }"
            title="长按拖动可调整筛选顺序"
            @pointerdown="filterPointerDown($event, g.key)" @pointermove="filterPointerMove"
            @pointerup="filterPointerUp" @pointercancel="filterPointerUp" @click.capture="filterClickCapture">
            <FilterSelect :group="g" :model-value="state.selections[g.key] || null"
              @update:model-value="v => setFilter(g.key, v)" />
          </div>
        </div>
        <div class="sec-head" :class="{ closed: !openTech }" @click="openTech = !openTech">
          <svg class="chev" viewBox="0 0 10 10"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" /></svg>
          技术属性
        </div>
        <div v-show="openTech" class="meta-grid">
          <FilterSelect v-for="g in techFilters" :key="g.key" :group="g" :model-value="state.selections[g.key] || null"
            @update:model-value="v => setFilter(g.key, v)" />
        </div>
        <UserFooter :library-label="state.library.name" :library-path="state.library.path" @settings="toSettings" />
      </aside>

      <section class="center" @dragover.stop.prevent="onDragOver" @dragleave="onDragLeave" @drop.stop.prevent="onDrop">
        <div class="toolbar">
          <div class="tabs">
            <span v-for="t in tabs" :key="t" class="tab" :class="{ on: state.typeTab === t }" @click="setType(t)">{{ t }}</span>
          </div>
          <div class="toolbar-right">
            <button id="sortBtn" class="sortbtn" @click.stop="openSort($event)">
              {{ sortLabel }}
              <svg width="9" height="9" viewBox="0 0 10 10"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" /></svg>
            </button>
            <div class="seg" style="margin-left:8px">
              <span :class="{ on: state.mode === 'grid' }" title="网格视图" @click="changeMode('grid')">
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2.5" y="2.5" width="4.5" height="4.5" /><rect x="9" y="2.5" width="4.5" height="4.5" /><rect x="2.5" y="9" width="4.5" height="4.5" /><rect x="9" y="9" width="4.5" height="4.5" /></svg>
              </span>
              <span :class="{ on: state.mode === 'list' }" title="列表视图" @click="changeMode('list')">
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 4.5h10M3 8h10M3 11.5h10" /></svg>
              </span>
            </div>
          </div>
        </div>

        <div ref="gridWrap" class="grid-wrap">
          <div v-if="conflict" class="hint"><b>校验提示</b>：{{ conflict }}</div>
          <div class="grid" :class="{ list: state.mode === 'list' }">
            <template v-if="state.items.length">
              <div v-for="it in state.items" :key="it.id" class="card" :class="{ sel: it.id === state.selectedId }" @click="select(it.id)">
              <div class="thumb">
                <img v-if="it.thumbUrl" :src="it.thumbUrl" alt="" @click.stop="openAssetLightbox(it.id)" />
                <div v-else class="glyph">{{ glyph(it) }}</div>
                <span class="badge type">{{ kindLabel(it.kind) }}</span>
                <span v-if="it.resolution" class="badge res">{{ it.resolution }}</span>
                <span v-if="it.kind === 'video' && it.durationMs" class="badge dur">{{ fmtDur(it.durationMs) }}</span>
                <span v-if="it.kind === 'video' && analysisBadge(it)" class="badge ana" :class="it.analysisStatus">{{ analysisBadge(it) }}</span>
              </div>
              <div class="card-body">
                <div class="txt">
                  <div class="fname" :title="it.title || it.name">{{ middleName(it.title || it.name, 34) }}</div>
                  <div class="meta">{{ cardMeta(it) }}</div>
                </div>
                <div v-if="state.mode === 'list'" class="list-badges">
                  <span class="lb">{{ kindLabel(it.kind) }}</span>
                  <span v-if="it.resolution" class="lb">{{ it.resolution }}</span>
                  <span v-if="it.kind === 'video' && it.durationMs" class="lb mono">{{ fmtDur(it.durationMs) }}</span>
                  <span v-if="it.kind === 'video' && analysisBadge(it)" class="lb ana" :class="it.analysisStatus">{{ analysisBadge(it) }}</span>
                </div>
                <div class="tags">
                  <span v-for="(t, i) in cardTags(it)" :key="t.name" class="t" :class="[t.source === 'ai' ? 'ai' : 'manual', { hot: i === 0 }]" :title="t.source === 'ai' ? 'AI 自动标签' : '人工标签'">{{ t.name }}</span>
                </div>
              </div>
              </div>
            </template>
            <div v-else class="empty">没有符合条件的结果<br /><span>调整左侧筛选，或切换上方类型</span></div>
          </div>
        </div>

        <div class="pager">
          <span>共 {{ state.total }} 条 · 每页 {{ state.pageSize }}</span>
          <span class="sp"></span>
          <button :disabled="state.page === 1" @click="setPage(state.page - 1)">‹</button>
          <button v-for="p in pages" :key="p" :class="{ on: p === state.page }" @click="setPage(p)">{{ p }}</button>
          <button :disabled="state.page === pages" @click="setPage(state.page + 1)">›</button>
        </div>

        <div v-if="dragActive" class="drop-hint">
          <div><b>松开导入</b><span>文件或文件夹将复制到当前素材库</span></div>
        </div>
      </section>

      <aside class="detail">
        <div class="detail-head">
          <h3>详情</h3>
          <span class="state">{{ typeLabel }}</span>
        </div>
        <div v-if="state.detail" class="detail-body">
          <div v-if="state.detail.kind === 'text'" class="text-preview">
            <div class="tp-quote">「{{ state.detail.text }}」</div>
          </div>
          <div v-else class="big-thumb">
            <img v-if="state.detail.kind === 'image' && state.detail.url" :src="state.detail.url" alt="" @click="openAssetLightbox(state.detail.id)" />
            <video v-else-if="state.detail.kind === 'video' && state.detail.url" :src="state.detail.url"
              :poster="state.detail.thumbUrl || undefined" controls />
            <div v-else class="glyph">{{ glyph(state.detail) }}</div>
          </div>

          <div v-if="state.detail.kind !== 'text'" class="quote-title" :title="state.detail.title || state.detail.name">{{ middleName(state.detail.title || state.detail.name, 44) }}</div>

          <div class="analysis-card">
            <div class="an-head">
              <b>{{ analysisTitle }}</b>
              <span class="an-state" :class="{ run: analysisBusy, fail: state.detail.analysisStatus === 'failed' }">{{ analysisStatusLabel }}</span>
            </div>
            <div v-if="analysisBusy" class="pbar"><i :style="{ width: Math.max(2, analysisEvent?.progress || 0) + '%' }"></i></div>
            <div v-if="state.detail.kind === 'video' && previewFrames.length" ref="frameStrip" class="frame-strip"
              @pointerdown="onStripDown" @pointermove="onStripMove" @pointerup="onStripUp" @pointercancel="onStripUp">
              <img v-for="s in previewFrames" :key="s.id" :src="s.frameUrl!" alt="" draggable="false" :title="'#' + s.idx + ' ' + fmtDur(s.startMs)" @click="onFrameClick(s.id)" />
            </div>
            <div v-if="showLocks" class="lock-row">
              <LockToggle v-if="state.detail.kind === 'video'" label="分镜+抽帧" :locked="state.detail.lockStructure" :disabled="(state.detail.shotCount || 0) === 0"
                title="锁定后重分析复用镜头与代表帧；需已有分镜结果" @toggle="toggleLock('structure', !state.detail.lockStructure)" />
              <LockToggle label="元数据" :locked="state.detail.lockMetadata"
                title="锁定后重分析跳过视觉模型，沿用当前 AI 标签与镜头语义" @toggle="toggleLock('metadata', !state.detail.lockMetadata)" />
              <LockToggle v-if="state.detail.kind === 'video'" label="台词/背景音" :locked="state.detail.lockAudio"
                title="锁定后重分析跳过语音识别与声音分段，沿用当前台词/背景音" @toggle="toggleLock('audio', !state.detail.lockAudio)" />
            </div>
            <div class="an-actions">
              <button v-if="state.detail.kind === 'video' && (state.detail.shotCount || 0) > 0" class="btn primary" @click="openSp">查看分镜剧本</button>
              <button v-if="!analysisBusy && !allLocked" class="btn" :class="{ primary: state.detail.kind !== 'video' }" @click="analyzeNow(true)">{{ analyzed ? '重新分析' : '开始分析' }}</button>
              <button v-else-if="analysisBusy" class="btn" @click="stopAnalysis">取消</button>
              <span v-if="allLocked && !analysisBusy" class="hint-text">全部分析层已锁定，重新分析已跳过</span>
            </div>
          </div>

          <div>
            <div class="ai-summary" :class="{ readonly: state.detail.aiSummaryLocked }">
              <div class="ai-head">
                <span>AI 摘要</span>
                <span style="display:inline-flex;align-items:center;gap:6px">
                  <span class="src">{{ state.detail.aiSummaryLocked ? '已锁定 · 只读' : '可编辑' }}</span>
                  <LockToggle :locked="state.detail.aiSummaryLocked" title="锁定后重分析跳过摘要，文本只读；解锁后可人工编辑，也可能被 AI 覆盖"
                    @toggle="onToggleSummaryLock(!state.detail.aiSummaryLocked)" />
                </span>
              </div>
              <textarea v-if="!state.detail.aiSummaryLocked" v-model="state.summaryDraft" class="summary-text" rows="4" placeholder="尚未生成摘要；可手动填写，重新分析时 AI 会覆盖"></textarea>
              <p v-else>{{ state.detail.aiSummary || '—' }}</p>
              <div class="ai-actions">
                <button v-if="!state.detail.aiSummaryLocked && summaryDirty" class="mini primary" @click="saveSummaryNow">保存摘要</button>
                <span v-if="!state.detail.aiSummaryLocked" class="hint-text">未锁定：重新分析可覆盖人工编辑</span>
                <span v-else class="hint-text">解锁后可编辑</span>
              </div>
            </div>
          </div>

          <div>
            <div class="sec-label">
              元数据
              <span class="meta-actions">
                <TagPicker v-if="state.detail" :asset-id="state.detail.id" />
                <span v-if="canExpand || state.showAllMeta" class="more" @click="state.showAllMeta = !state.showAllMeta">
                  {{ state.showAllMeta ? '收起' : `查看全部维度（${allMeta.length}）` }}
                </span>
              </span>
            </div>
            <dl class="facets">
              <div v-for="r in visibleMeta" :key="r.key" class="frow">
                <dt>{{ r.name }}</dt>
                <dd>
                  <span v-for="v in r.values" :key="v" class="t" :class="tagSource(r.key, v)" :title="tagSourceTitle(r.key, v)">{{ v }}<span class="rm" title="移除标签" @click.stop="removeTag(r.key, v)">×</span></span>
                </dd>
              </div>
              <div v-if="!visibleMeta.length" class="frow"><dt>—</dt><dd class="hint-text">尚未打标签</dd></div>
            </dl>
          </div>

          <div v-if="techRows.length">
            <div class="sec-label">技术属性</div>
            <div class="tech">
              <span v-for="[k, v] in techRows" :key="k">{{ k }} <b>{{ v }}</b></span>
            </div>
          </div>
        </div>
        <div v-else class="detail-body">
          <div class="text-preview"><div class="tp-quote" style="font-size:13px;color:#9A9488">没有符合条件的结果</div></div>
        </div>

        <div v-if="state.detail" class="actions">
          <button class="btn" @click="state.detail.kind === 'text' ? copyText(state.detail.id) : copyPath(state.detail.id)">
            {{ state.detail.kind === 'text' ? '复制文本' : '复制路径' }}
          </button>
          <button class="btn" :disabled="state.detail.kind === 'text'" @click="reveal(state.detail.id)">打开文件夹</button>
          <button class="btn danger" :disabled="analysisBusy" :title="analysisBusy ? '分析进行中，请先取消分析' : '删除整个素材及其分析结果'" @click="deleteAssetOpen = true">删除素材</button>
          <button class="btn primary" disabled title="暂未实现">拖入剪辑</button>
        </div>
      </aside>
    </div>

    <IndividualView v-if="state.view === 'individuals'" />
    <SettingsView v-if="state.view === 'settings'" @back="backFromSettings" />
    <ScreenplayView v-if="state.analysisOpen" />
    <div v-if="assetCurrent" class="mask lightbox-mask" @click.self="assetLightbox = null">
      <div class="lb-stage" @click.stop>
        <button class="lb-arrow" :disabled="(assetLightbox?.index ?? 0) === 0" title="上一张（←）" aria-label="上一张" @click="stepAssetLightbox(-1)">‹</button>
        <figure class="lb-fig">
          <img class="lightbox-img" :src="assetCurrent.url" :alt="assetCurrent.title" />
          <figcaption class="lb-cap">
            <span>{{ assetCurrent.title }}</span>
            <span>{{ (assetLightbox?.index ?? 0) + 1 }} / {{ assetLightbox?.items.length ?? 0 }}</span>
            <span class="lb-hint">← → 切换 · Esc 关闭</span>
          </figcaption>
        </figure>
        <button class="lb-arrow" :disabled="(assetLightbox?.index ?? 0) >= (assetLightbox?.items.length ?? 0) - 1" title="下一张（→）" aria-label="下一张" @click="stepAssetLightbox(1)">›</button>
      </div>
      <button class="lb-close" title="关闭（Esc）" aria-label="关闭" @click="assetLightbox = null">×</button>
    </div>

    <div v-if="previewShot" class="mask lightbox-mask" @click.self="previewIndex = null">
      <div class="lb-stage" @click.stop>
        <button class="lb-arrow" :disabled="(previewIndex ?? 0) === 0" title="上一张（←）" aria-label="上一张" @click="stepPreview(-1)">‹</button>
        <figure class="lb-fig">
          <img class="lightbox-img" :src="previewShot.frameUrl!" :alt="'抽帧 #' + previewShot.idx" />
          <figcaption class="lb-cap">
            <span>#{{ previewShot.idx }} · {{ fmtDur(previewShot.startMs) }}</span>
            <span>{{ (previewIndex ?? 0) + 1 }} / {{ previewFramesAll.length }}</span>
            <span class="lb-hint">← → 切换 · Esc 关闭</span>
          </figcaption>
        </figure>
        <button class="lb-arrow" :disabled="(previewIndex ?? 0) >= previewFramesAll.length - 1" title="下一张（→）" aria-label="下一张" @click="stepPreview(1)">›</button>
      </div>
      <button class="lb-close" title="关闭（Esc）" aria-label="关闭" @click="previewIndex = null">×</button>
    </div>

    <div v-if="!state.library && state.ready && state.view === 'library'" class="onboard">
      <div class="ob-card">
        <img :src="logo" alt="梗素材" />
        <h1>梗素材</h1>
        <p>本地优先的素材管理工具。新建一个素材库，<br />或打开已有的库目录（含 library.db）。</p>
        <div class="ob-actions">
          <button class="btn primary" @click="openLibrary('create')">新建素材库</button>
          <button class="btn" @click="openLibrary('open')">打开素材库</button>
        </div>
      </div>
    </div>

    <div v-if="state.closeDialog" class="mask">
      <div class="dialog">
        <div class="dlg-title">关闭窗口</div>
        <div class="dlg-sub">退出后素材库将停止监听变更；隐藏则保留后台运行。</div>
        <label class="opt">
          <input v-model="closeAction" type="radio" value="hide" />
          <span><b>隐藏到托盘</b><i>保持后台运行，点击托盘图标恢复</i></span>
        </label>
        <label class="opt">
          <input v-model="closeAction" type="radio" value="quit" />
          <span><b>退出后台</b><i>结束进程并释放库锁</i></span>
        </label>
        <label class="remember"><input id="closeRemember" v-model="closeRemember" type="checkbox" />记住本次选择，下次不再询问</label>
        <div class="dlg-actions">
          <button class="btn" @click="state.closeDialog = false">取消</button>
          <button class="btn primary" @click="confirmClose">确定</button>
        </div>
      </div>
    </div>

    <div v-if="deleteAssetOpen" class="mask">
      <div class="dialog">
        <div class="dlg-title">删除素材</div>
        <div class="dlg-sub">将删除「{{ state.detail?.title || state.detail?.name }}」的源文件、缩略图、标签和分析结果，不能撤销。</div>
        <div class="dlg-actions">
          <button class="btn" @click="deleteAssetOpen = false">取消</button>
          <button class="btn danger" @click="confirmDeleteAsset">删除</button>
        </div>
      </div>
    </div>

    <div v-if="sortOpen" id="sortMenu" class="menu" :style="sortPos" @click.stop>
      <div v-for="s in sorts" :key="s.k" class="mi" :class="{ on: s.k === state.sort }" @click="chooseSort(s.k)">{{ s.n }}</div>
    </div>

    <div v-if="state.toast" class="toast" :class="state.toastKind">{{ state.toast }}</div>

    <footer class="statusbar">
      <span v-if="state.generationProgress" class="import-progress" :title="state.generationProgress.tip">
        <span class="pbar ip-pbar"><i :style="{ width: state.generationProgress.width }"></i></span>
        <span class="ip-tip">{{ state.generationProgress.tip }}</span>
        <span class="gen-foot-tip">{{ state.generationProgress.tip }}</span>
      </span>
      <span v-if="state.individualAnalyzeProgress" class="import-progress" :title="state.individualAnalyzeProgress.tip">
        <span class="pbar ip-pbar"><i :style="{ width: state.individualAnalyzeProgress.width }"></i></span>
        <span class="ip-tip">{{ state.individualAnalyzeProgress.tip }}</span>
        <span class="gen-foot-tip">{{ state.individualAnalyzeProgress.tip }}</span>
      </span>
      <span v-if="state.view === 'library' && importProgress" class="import-progress" :title="importProgress.tip">
        <span class="pbar ip-pbar"><i :style="{ width: importProgress.width }"></i></span>
        <span class="ip-tip">{{ importProgress.tip }}</span>
      </span>
      <TaskCenter />
      <span class="grow">
        <span>v0.2.0</span>
        <NotificationCenter />
      </span>
    </footer>
  </div>
</template>

<style>
.modules{display:flex;gap:3px;padding:3px;margin-left:46px;border:1px solid var(--line);border-radius:8px;background:#F7F3EA;-webkit-app-region:no-drag}
.module{height:24px;padding:0 10px;border:0;border-radius:5px;background:transparent;color:var(--sub);font-size:11.5px;cursor:pointer;white-space:nowrap}
.module:hover{background:#EFEADF;color:var(--ink)}
.module.on{background:#fff;color:var(--accent-deep);font-weight:600;box-shadow:0 0 0 1px var(--line)}
.module[disabled]{opacity:.45;cursor:not-allowed}
.toast{position:fixed;right:16px;bottom:40px;z-index:89;background:var(--panel);border:1px solid var(--line);border-left:3px solid #6E7F92;border-radius:8px;box-shadow:0 8px 24px rgba(40,30,15,.16);padding:8px 12px;font-size:12px;color:var(--sub);max-width:min(420px,60vw);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.toast.success{border-left-color:#3E7D5C;background:#F2F8F4;color:#2F5F47}
.toast.warning{border-left-color:#B58A3C;background:#FBF6E8;color:#7A5B22}
.toast.error{border-left-color:#B84336;background:#FBECEA;color:#A6332A}
.toast.info{border-left-color:#6E7F92;background:#F1F4F7;color:#4A5B6B}
[data-theme="dark"] .toast{background:#26221B;border-color:#332E26;border-left-color:#6E7F92;color:#C8BDAA}
[data-theme="dark"] .toast.success{background:#223026;border-color:#2F4436;color:#A8D0B7}
[data-theme="dark"] .toast.warning{background:#352D1E;border-color:#4A3E28;color:#E2C98A}
[data-theme="dark"] .toast.error{background:#3A2420;border-color:#5A3732;color:#F0C9C4}
[data-theme="dark"] .toast.info{background:#222A32;border-color:#33414C;color:#B8C7D4}
</style>