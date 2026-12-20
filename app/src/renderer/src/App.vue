<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import UiIcon from './components/UiIcon.vue'
import { api, ipcErrorMessage } from './ipc'
import logo from './assets/logo.svg'
import FilterSelect from './components/FilterSelect.vue'
import SettingsView from './components/SettingsView.vue'
import GlobalNavRail from './components/GlobalNavRail.vue'
import NotificationCenter from './components/NotificationCenter.vue'
import TaskCenter from './components/TaskCenter.vue'
import IndividualView from './components/IndividualView.vue'
import AiVideoView from './components/AiVideoView.vue'
import AllMaterialsGrid from './components/AllMaterialsGrid.vue'
import RightDock from './components/RightDock.vue'
import { openAiProject } from './aiStore'
import { navIconPx, navRailWidth, uiPrefs } from './uiPrefs'
import AiAgentPanel from './components/AiAgentPanel.vue'
import AgentWorkspace from './components/AgentWorkspace.vue'
import LockToggle from './components/LockToggle.vue'
import TagPicker from './components/TagPicker.vue'
import UiMenu from './ui/UiMenu.vue'
import UiTabSeg from './ui/UiTabSeg.vue'
import UiPopover from './ui/UiPopover.vue'
import UiDialog from './ui/UiDialog.vue'
import {
  state, bootstrap, initEvents, openLibrary, importAssets, importPaths, select, loadDetail, closeAssetDetail, setFilter,
  setSort, setPage, setPageSize, toggleTheme, reveal, copyPath, copyText,
  metaRows, defaultMetaKeys, removeTag, setKeyword,
  saveSummary, toggleSummaryLock, updateSettings, notify, deleteAsset, setLibraryCategory, clearFilters
} from './store'
import type { AssetItem, CloseMode, IndividualRecord, LibraryCounts, SortKey } from '../../shared/types'

const gridWrap = ref<HTMLElement | null>(null)
const dragFilterKey = ref<string | null>(null)
const dragOverKey = ref<string | null>(null)
let filterPressTimer: number | undefined
let filterPressKey: string | null = null
let filterPressEl: HTMLElement | null = null
let filterPressX = 0
let filterPressY = 0
let filterSuppressClick = false
const deleteAssetOpen = ref(false)
const dockOpen = ref(localStorage.getItem('gs.dock.open') !== '0')
const savedDockTab = localStorage.getItem('gs.dock.tab')
const dockTab = ref<'assistant' | 'workspace'>(savedDockTab === 'workspace' ? 'workspace' : 'assistant')
const dockWidth = ref(Math.max(320, Math.min(560, Number(localStorage.getItem('gs.dock.width')) || 360)))
const libraryAgentSessionId = ref('')
const libraryWorkspacePath = ref('')
watch([dockOpen, dockTab, dockWidth], () => {
  localStorage.setItem('gs.dock.open', dockOpen.value ? '1' : '0')
  localStorage.setItem('gs.dock.tab', dockTab.value)
  localStorage.setItem('gs.dock.width', String(dockWidth.value))
})

const replacingImage = ref(false)
const individualCategory = computed(() => state.libraryCategory === 'individual' || state.libraryCategory === 'prop')
const searchValue = computed(() => state.keyword)
const searchPlaceholder = computed(() => individualCategory.value ? '搜个体、别名、外观特征…' : '搜文件名、元数据、场景…')
function onTopSearch(e: Event): void {
  const value = (e.target as HTMLInputElement).value
  if (state.view === 'library') setKeyword(value)
  else if (state.view === 'individuals') state.individualKeyword = value
}
const capInstallRequest = ref<any>(null)
const capInstallBusy = ref(false)
const capInstallError = ref('')
const capToolApproval = ref<any>(null)
let offCapabilityInstall: (() => void) | null = null
let offAgentUi: (() => void) | null = null
let offAgentEvent: (() => void) | null = null
let offCapabilityApproval: (() => void) | null = null
type AssetLightboxItem = { id: number; url: string; title: string }
const backgroundAgentProjects = ref<number[]>([])
const aiMounted = ref(state.view === 'ai')
type GlobalArea = 'library' | 'production' | 'assembly' | 'series' | 'settings'
type AiPane = 'production' | 'assembly' | 'series'
const aiPane = ref<AiPane>('production')
const aiPaneRequest = ref<{ pane: AiPane; token: number }>({ pane: 'production', token: 0 })
let aiPaneToken = 0
const activeGlobalArea = computed<GlobalArea>(() => {
  if (state.view === 'settings') return 'settings'
  if (state.view === 'ai') return aiPane.value
  return 'library'
})
function requestAiPane(pane: AiPane): void {
  aiPane.value = pane
  aiPaneRequest.value = { pane, token: ++aiPaneToken }
}
function onAiPane(pane: AiPane): void { aiPane.value = pane }
function selectGlobalArea(area: GlobalArea): void {
  if (area === 'library') { setLibraryCategory('all'); return }
  if (area === 'settings') { void toSettings(state.view === 'ai' ? 'ai' : 'library'); return }
  aiMounted.value = true
  state.view = 'ai'
  requestAiPane(area)
}
const assetLightbox = ref<{ items: AssetLightboxItem[]; index: number } | null>(null)
const assetCurrent = computed(() => assetLightbox.value ? assetLightbox.value.items[assetLightbox.value.index] || null : null)
const dragActive = ref(false)
let ro: ResizeObserver | null = null
let offLibraryOpenError: (() => void) | null = null

const closeAction = ref<CloseMode>('hide')
const closeRemember = ref(false)
const filterOpen = ref(false)
const categoryTabs: { key: 'all' | 'individual' | 'scene' | 'prop' | 'script'; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'scene', label: '图片' },
  { key: 'script', label: '剧本' },
  { key: 'individual', label: '个体' },
  { key: 'prop', label: '道具' }
]
const libraryCounts = ref<LibraryCounts>({ image: 0, text: 0, individuals: 0, props: 0 })
async function loadLibraryCounts(): Promise<void> {
  try { libraryCounts.value = await api.assetCounts() } catch {}
}
const librarySummary = computed(() => {
  const { image, text, individuals, props } = libraryCounts.value
  if (!image && !text && !individuals && !props) return '还没有素材，导入图片、剧本或新建个体'
  return `${image + text} 个素材 · 图片 ${image} · 剧本 ${text} · 个体 ${individuals} · 道具 ${props}`
})
const filterCount = computed(() => Object.keys(state.selections).length)
function clearAllFilters(): void {
  clearFilters()
  filterOpen.value = false
}
const allIndividuals = ref<IndividualRecord[]>([])
const selectedIndividualId = ref<number | null>(null)
const individualMeta = ref<{ name: string; label: string; refs: number } | null>(null)
const creatingIndividual = ref(false)
const individualImportChoice = ref<string[]>([])

const materialDetailOpen = computed(() => state.selectedId != null || selectedIndividualId.value != null)
const detailTitleText = computed(() => {
  const d = state.detail
  if (!d) return '正在读取素材'
  return d.title || d.name || '素材详情'
})
const detailSubtitle = computed(() => {
  const d = state.detail
  if (!d) return ''
  const parts = [d.kind === 'text' ? '剧本' : '图片', d.resolution || '', fmtBytes(d.bytes)]
  return parts.filter(Boolean).join(' · ')
})
async function loadAllIndividuals(): Promise<void> {
  try { allIndividuals.value = await api.individualsList() } catch { allIndividuals.value = [] }
}
function refreshIndividualsEvent(): void {
  void loadAllIndividuals()
  void loadLibraryCounts()
}
watch(() => [state.library?.path, state.total], () => { if (state.view === 'library') void loadLibraryCounts() })
function closeMaterialIndividual(): void {
  selectedIndividualId.value = null
  individualMeta.value = null
  void loadAllIndividuals()
}
async function openMaterialIndividual(record: IndividualRecord): Promise<void> {
  if (state.detail) closeAssetDetail()
  individualMeta.value = null
  selectedIndividualId.value = record.id
}
async function createIndividualMaterial(): Promise<void> {
  if (creatingIndividual.value) return
  const paths = await api.individualPickImages()
  if (!paths?.length) return
  if (paths.length > 1) { individualImportChoice.value = paths; return }
  await runIndividualImport(paths)
}
async function runIndividualImport(paths: string[], split = false): Promise<void> {
  if (!paths.length || creatingIndividual.value) return
  creatingIndividual.value = true
  individualImportChoice.value = []
  try {
    const scope = state.libraryCategory === 'prop' ? 'prop' : undefined
    const results = split
      ? await Promise.allSettled(paths.map(path => api.individualImport(null, [path], scope)))
      : [await api.individualImport(null, paths, scope)]
    const record = [...results].reverse().map(result => result.status === 'fulfilled' ? result.value?.record : null).find(Boolean) as IndividualRecord | null
    await loadAllIndividuals()
    if (record) {
      if (state.detail) closeAssetDetail()
      selectedIndividualId.value = record.id
      notify({ title: '个体已创建', message: record.name, kind: 'success' })
    }
  } catch (error: any) {
    notify({ title: '新建失败', message: error?.message || '未知错误', kind: 'error' })
  } finally {
    creatingIndividual.value = false
  }
}
watch(() => [state.libraryCategory, state.library?.path], ([category]) => {
  if (category === 'all' || category === 'individual' || category === 'prop') void loadAllIndividuals()
}, { immediate: true })
watch(() => state.selectedId, value => { if (value != null) { selectedIndividualId.value = null; individualMeta.value = null } })
watch(() => state.libraryCategory, () => {
  selectedIndividualId.value = null
  individualMeta.value = null
  if (state.detail) closeAssetDetail()
})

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

const allMeta = computed(() => {
  const rows = metaRows(state.detail)
  if (state.detail?.kind !== 'image') return rows
  return rows
    .map(r => ({ ...r, values: r.values.filter(v => tagSource(r.key, v) === 'manual') }))
    .filter(r => r.values.length)
})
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
    rows.push(['导入时间', fmtImported(d.importedAt)])
    return rows
  }
  if (d.kind === 'image') {
    const ext = (d.name.split('.').pop() || '').toUpperCase()
    if (ext) rows.push(['格式', ext])
  }
  if (d.resolution) rows.push(['分辨率', d.resolution])
  if (d.aspectRatio) rows.push(['画幅', d.aspectRatio])
  if (d.bytes) rows.push(['文件大小', fmtBytes(d.bytes)])
  return rows
})

function fmtBytes(b: number | null): string {
  if (!b) return '—'
  if (b >= 1073741824) return (b / 1073741824).toFixed(1) + ' GB'
  if (b >= 1048576) return (b / 1048576).toFixed(b > 10485760 ? 0 : 1) + ' MB'
  if (b < 1024) return b + ' B'
  return Math.round(b / 1024) + ' KB'
}
function middleName(s: string | null | undefined, max: number): string {
  const str = s || ''
  if (str.length <= max) return str
  const keep = max - 1
  const head = Math.ceil(keep * 0.58)
  const tail = keep - head
  return str.slice(0, head) + '…' + str.slice(str.length - tail)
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
  return k === 'image' ? '图片' : '剧本'
}
function fmtImported(value: string | undefined): string {
  if (!value) return '—'
  try {
    return new Date(value).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  } catch { return '—' }
}
function tagSource(key: string, name: string): 'manual' | 'ai' {
  const t = state.detail?.tags.find(x => x.group === key && x.name === name)
  return t?.source === 'ai' ? 'ai' : 'manual'
}
function tagSourceTitle(key: string, name: string): string {
  return tagSource(key, name) === 'ai' ? 'AI 生成' : '人工填写'
}
function detailMenuItems(): any[] {
  const detail = state.detail
  if (!detail) return []
  const items: any[] = []
  if (detail.kind === 'text') items.push({ key: 'copy-text', label: '复制文本' })
  items.push({ key: 'copy-path', label: '复制路径' })
  items.push({ key: 'reveal', label: '打开文件夹' })
  items.push({ key: 'sep', label: '', separator: true })
  items.push({
    key: 'delete',
    label: '删除素材',
    danger: true,
  })
  return items
}
function onDetailMenu(key: string): void {
  const detail = state.detail
  if (!detail) return
  if (key === 'copy-text') copyText(detail.id)
  else if (key === 'copy-path') copyPath(detail.id)
  else if (key === 'reveal') reveal(detail.id)
  else if (key === 'delete') deleteAssetOpen.value = true
}

function openWorkbench(): void {
  aiMounted.value = true
  state.view = 'ai'
  state.aiRefresh += 1
}
async function refreshBackgroundAgents(): Promise<void> {
  try {
    const list = await api.agentActive()
    backgroundAgentProjects.value = [...new Set((Array.isArray(list) ? list : []).map((item: any) => Number(item?.projectId)).filter((id: number) => Number.isInteger(id) && id >= 0))]
  } catch {
    backgroundAgentProjects.value = []
  }
}
async function openBackgroundAgent(): Promise<void> {
  const ids = backgroundAgentProjects.value
  if (ids.includes(0)) {
    state.view = 'library'
    dockOpen.value = true
    dockTab.value = 'assistant'
    return
  }
  aiMounted.value = true
  state.view = 'ai'
  state.aiRefresh += 1
  if (ids.length === 1) {
    try { await openAiProject(ids[0]) } catch {}
  }
}

function onLibraryAgentSession(id: string): void {
  if (id) libraryAgentSessionId.value = id
}

function openLibraryWorkspace(payload: { sessionId: string; path: string }): void {
  if (payload.sessionId) libraryAgentSessionId.value = payload.sessionId
  libraryWorkspacePath.value = payload.path
  dockOpen.value = true
  dockTab.value = 'workspace'
}

async function openLibraryAgentRef(payload: { kind: string; id: string; sessionId?: string }): Promise<void> {
  if (payload.kind === 'workspace') {
    openLibraryWorkspace({ sessionId: payload.sessionId || libraryAgentSessionId.value, path: payload.id })
    return
  }
  if (payload.kind === 'asset') {
    const id = Number(payload.id)
    if (!id) return
    state.view = 'library'
    try { await select(id) } catch (error: any) {
      notify({ title: '素材打开失败', message: error?.message || '素材可能已删除', kind: 'error' })
    }
    return
  }
  if (payload.kind === 'individual') {
    const id = Number(payload.id)
    if (!id) return
    try {
      const record = await api.individualGet(id)
      if (!record) return
      state.view = 'library'
      await openMaterialIndividual(record)
    } catch (error: any) {
      notify({ title: '个体打开失败', message: error?.message || '个体可能已删除', kind: 'error' })
    }
    return
  }
  notify({ title: '引用无法打开', message: '角色和镜头引用需要在对应的制片工作台查看。', kind: 'warning' })
}
function winMin(): void { api.minimize() }
async function winMax(): Promise<void> {
  const res = await api.maximize().catch(() => null)
  if (res && typeof res.maximized === 'boolean') state.maximized = res.maximized
}
function winClose(): void { api.close() }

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
  const cols = Math.max(2, Math.floor((W + 14) / 234))
  const colW = (W - (cols - 1) * 14) / cols
  const cardW = Math.min(colW, 320)
  const cardH = Math.round(cardW * 9 / 16) + 80
  const rows = Math.max(1, Math.min(3, Math.floor((H + 14) / (cardH + 14))))
  const n = cols * rows
  if (n !== state.pageSize) void setPageSize(n)
}

const importLabel = computed(() => {
  const map: Record<string, string> = {
    all: '导入素材', individual: '新建个体', prop: '新建道具', scene: '导入图片', script: '导入剧本'
  }
  return map[state.libraryCategory] || '导入素材'
})

async function onCategoryImport(): Promise<void> {
  if (creatingIndividual.value) return
  if (individualCategory.value) {
    await createIndividualMaterial()
    return
  }
  const kind = state.libraryCategory === 'scene' ? 'image' : state.libraryCategory === 'script' ? 'text' : undefined
  const res = await importAssets(kind)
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
    kind: res.failed.length ? 'warning' : 'success',
    surface: 'toast'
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
    const p = api.pathForFile(f)
    if (p) paths.push(p)
  }
  if (!paths.length) return
  const res = await importPaths(paths)
  if (!res) return
  notifyImport(res)
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    if (state.closeDialog) state.closeDialog = false
  }
  if (e.ctrlKey && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault()
    document.querySelector<HTMLInputElement>('.search input')?.focus()
    return
  }
}
function confirmClose(): void {
  state.closeDialog = false
  void api.closeResolve(closeAction.value, closeRemember.value)
}

const deleteAssetDescription = computed(() => {
  const label = state.detail?.title || state.detail?.name || ''
  return `将删除「${label}」的源文件、缩略图、元数据和分析结果，不能撤销。`
})
const summaryDirty = computed(() => (state.summaryDraft || '') !== (state.detail?.aiSummary || ''))
async function onToggleSummaryLock(checked: boolean): Promise<void> {
  await toggleSummaryLock(checked)
}
async function saveSummaryNow(): Promise<void> {
  await saveSummary()
}
function onPreviewKey(e: KeyboardEvent): void {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Escape') return
  if (!assetLightbox.value) return
  e.preventDefault()
  e.stopPropagation()
  if (e.key === 'ArrowLeft') stepAssetLightbox(-1)
  else if (e.key === 'ArrowRight') stepAssetLightbox(1)
  else assetLightbox.value = null
}

async function replaceAssetImage(): Promise<void> {
  const id = state.detail?.id
  if (id == null || state.detail?.kind !== 'image' || replacingImage.value) return
  replacingImage.value = true
  try {
    const ok = await api.replaceAssetImage(id)
    if (ok) {
      await load()
      notify({ title: '图片已替换', message: '已重新解析元数据与技术属性', kind: 'success', surface: 'toast' })
    }
  } catch (e: any) {
    notify({ title: '替换失败', message: e?.message || '未知错误', kind: 'error' })
  } finally { replacingImage.value = false }
}
const settingCover = ref(false)
async function setAssetCover(): Promise<void> {
  const id = state.detail?.id
  if (id == null || state.detail?.kind !== 'text' || settingCover.value) return
  settingCover.value = true
  try {
    const url = await api.setAssetCover(id)
    if (url) {
      await loadDetail(id)
      notify({ title: '封面已更新', kind: 'success', surface: 'toast' })
    }
  } catch (e: any) {
    notify({ title: '设置封面失败', message: ipcErrorMessage(e, '未知错误'), kind: 'error' })
  } finally { settingCover.value = false }
}
async function clearAssetCover(): Promise<void> {
  const id = state.detail?.id
  if (id == null || state.detail?.kind !== 'text' || settingCover.value) return
  settingCover.value = true
  try {
    const ok = await api.clearAssetCover(id)
    if (ok) {
      await loadDetail(id)
      notify({ title: '封面已移除', kind: 'success', surface: 'toast' })
    }
  } catch (e: any) {
    notify({ title: '移除封面失败', message: ipcErrorMessage(e, '未知错误'), kind: 'error' })
  } finally { settingCover.value = false }
}
async function addAssetImage(): Promise<void> {
  const res = await importAssets()
  if (!res) return
  notifyImport(res as any)
  if (res.ids?.length) await select(res.ids[0])
}
async function confirmDeleteAsset(): Promise<void> {
  const id = state.detail?.id
  if (id == null) return
  deleteAssetOpen.value = false
  await deleteAsset(id)
}

async function toSettings(origin: 'library' | 'ai' = 'library'): Promise<void> {
  state.settingsOrigin = origin
  state.view = 'settings'
}
async function backFromSettings(): Promise<void> {
  state.view = state.settingsOrigin
  if (state.view === 'library') {
    await nextTick()
    computePageSize()
  }
}

function applyAgentUiAction(action: any): void {
  if (!action) return
  switch (action.action) {
    case 'library': {
      state.view = 'library'
      const category = String(action.category || '')
      if (['all', 'individual', 'scene', 'prop', 'script'].includes(category)) setLibraryCategory(category as any)
      break
    }
    case 'settings': {
      state.view = 'settings'
      if (typeof action.section === 'string' && action.section) state.settingsSection = action.section as any
      break
    }
    case 'ai': state.view = 'ai'; break
    case 'mix': {
      state.view = 'ai'
      const id = Number(action.projectId)
      const clipId = Number(action.clipId)
      const detail = {
        ...(Number.isInteger(id) && id > 0 ? { projectId: id } : {}),
        ...(Number.isInteger(clipId) && clipId > 0 ? { clipId } : {})
      }
      ;(window as any).__mixOpenRequest = detail
      const dispatch = () => {
        if (!(window as any).__mixOpenRequest) return
        window.dispatchEvent(new CustomEvent('mix:open', { detail }))
      }
      if (Number.isInteger(id) && id > 0) void openAiProject(id).then(() => { setTimeout(dispatch, 60); setTimeout(dispatch, 500) }).catch(() => {})
      else { setTimeout(dispatch, 0); setTimeout(dispatch, 500) }
      break
    }
    case 'ai_project': {
      const id = Number(action.projectId)
      if (Number.isInteger(id) && id > 0) { state.view = 'ai'; void openAiProject(id).catch(() => {}) }
      break
    }
    case 'asset': {
      const id = Number(action.assetId)
      if (Number.isInteger(id) && id > 0) { state.view = 'library'; void select(id).catch(() => {}) }
      break
    }
  }
}

async function approveCapabilityInstall(): Promise<void> {
  const request = capInstallRequest.value
  if (!request || capInstallBusy.value) return
  capInstallBusy.value = true
  capInstallError.value = ''
  try {
    await api.capabilitiesApproveInstall(request.requestId)
    capInstallRequest.value = null
    notify({ title: '能力已安装', message: '默认停用；请在能力页加载后再使用。', kind: 'success', surface: 'toast' })
  } catch (error: any) {
    capInstallError.value = '安装失败：' + (error?.message || '未知错误')
  } finally {
    capInstallBusy.value = false
  }
}

async function denyCapabilityInstall(): Promise<void> {
  const request = capInstallRequest.value
  if (!request) return
  try { await api.capabilitiesDenyInstall(request.requestId) } catch {}
  capInstallRequest.value = null
  capInstallError.value = ''
  capInstallBusy.value = false
}

async function approveCapabilityCall(allow: boolean): Promise<void> {
  const request = capToolApproval.value
  if (!request) return
  capToolApproval.value = null
  try { await api.capabilitiesApproveCall(request.requestId, allow) }
  catch (error: any) { notify({ title: '外部调用确认失败', message: error?.message || '未知错误', kind: 'error' }) }
}

onMounted(async () => {
  await initEvents()
  offCapabilityInstall = api.onCapabilityInstallRequest((request: any) => { capInstallRequest.value = request })
  offAgentUi = api.onAgentUiAction((action: any) => applyAgentUiAction(action))
  offAgentEvent = api.onAgentEvent((event: any) => {
    if (event?.type === 'message' || event?.type === 'done' || event?.type === 'error' || event?.type === 'cancelled') void refreshBackgroundAgents()
    if (event?.type === 'done' && state.view !== 'ai') {
      notify({ title: 'AI 助手已完成', message: String(event.content || '后台任务已结束').slice(0, 120), kind: 'success', surface: 'alert' })
    }
    if (event?.type === 'error' && state.view !== 'ai') {
      notify({ title: 'AI 助手后台任务失败', message: String(event.message || '执行失败').slice(0, 120), kind: 'error' })
    }
  })
  offCapabilityApproval = api.onCapabilityToolApproval((request: any) => { capToolApproval.value = request })
  offLibraryOpenError = api.onLibraryOpenError(msg => notify({ title: '打开素材库失败', message: String(msg || '未知错误'), kind: 'error' }))
  await bootstrap()
  void refreshBackgroundAgents()
  void loadLibraryCounts()
  if (state.libraryCategory === 'all') void loadAllIndividuals()
  document.addEventListener('keydown', onKey)
  window.addEventListener('keydown', onPreviewKey, true)
  window.addEventListener('individuals:changed', refreshIndividualsEvent)
  ro = new ResizeObserver(() => computePageSize())
  if (gridWrap.value) ro.observe(gridWrap.value)
  await nextTick()
  computePageSize()
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey)
  window.removeEventListener('keydown', onPreviewKey, true)
  window.removeEventListener('individuals:changed', refreshIndividualsEvent)
  ro?.disconnect()
  offLibraryOpenError?.()
  offCapabilityInstall?.()
  offAgentUi?.()
  offAgentEvent?.()
  offCapabilityApproval?.()
})
</script>

<template>
  <div class="app" :class="{ 'ai-active': state.view === 'ai' }" :style="{ '--nav-rail-width': navRailWidth + 'px', '--nav-icon-size': navIconPx + 'px' }" @dragover.prevent @drop.prevent>
    <header class="titlebar">
      <div class="title-actions">
        <button class="icon-btn" :title="state.theme === 'dark' ? '当前暗黑主题，点击切换明亮' : '当前明亮主题，点击切换暗黑'" @click="toggleTheme">
          <svg v-if="state.theme === 'dark'" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" stroke="none"><path d="M13.2 9.3A5.2 5.2 0 1 1 6.7 2.8a4.2 4.2 0 0 0 6.5 6.5z" /></svg>
          <svg v-else width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1"><circle cx="8" cy="8" r="3" /><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" /></svg>
        </button>
        <div class="win-controls">
          <button title="最小化" @click="winMin"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1"><path d="M3.5 8.5h9" /></svg></button>
          <button :title="state.maximized ? '还原' : '最大化'" @click="winMax">
            <svg v-if="state.maximized" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1"><rect x="5.5" y="5.5" width="8" height="8" /><path d="M3.5 10.5v-8h8" /></svg>
            <svg v-else width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1"><rect x="2.5" y="2.5" width="11" height="11" /></svg>
          </button>
          <button id="winClose" title="关闭" @click="winClose"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" /></svg></button>
        </div>
      </div>
    </header>

    <GlobalNavRail :active="activeGlobalArea" :show-text="uiPrefs.navText" :icon-size="navIconPx" @select="selectGlobalArea" />

    <div class="app-body">
    <div v-if="state.library && state.view === 'library'" class="library-view">
      <header v-show="!materialDetailOpen" class="lib-hero">
        <div class="lib-hero-main">
          <h1>素材库</h1>
          <p>{{ librarySummary }}</p>
        </div>
        <div class="lib-hero-actions">
          <button class="btn primary lib-import-btn" :disabled="!state.library || state.importing || creatingIndividual" :title="importLabel" @click="onCategoryImport">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v7M5.2 6.7 8 9.5l2.8-2.8M3 13h10"/></svg>
            {{ importLabel }}
          </button>
        </div>
      </header>

      <div v-show="!materialDetailOpen" class="lib-toolbar">
        <UiTabSeg class="lib-tabs" role="tablist" aria-label="素材分类">
          <button v-for="c in categoryTabs" :key="c.key" type="button" role="tab" :aria-selected="state.libraryCategory === c.key" :class="{ on: state.libraryCategory === c.key }" @click="setLibraryCategory(c.key)">{{ c.label }}</button>
        </UiTabSeg>
        <label class="search ui-shell lib-search">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="7" cy="7" r="4.6" /><path d="M10.5 10.5L14 14" /></svg>
          <input :value="searchValue" :placeholder="searchPlaceholder" @input="onTopSearch" />
          <span class="kbd">Ctrl K</span>
        </label>
        <div class="lib-tool-right">
        <UiPopover :open="filterOpen" side="bottom" align="end" :side-offset="6" content-class="lib-filter-pop" @update:open="filterOpen = $event">
          <template #trigger>
            <button class="lib-tool-btn" :class="{ on: filterCount > 0 }" title="元数据与技术属性筛选">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2.5 4h11M4.5 8h7M6.5 12h3" /></svg>
              筛选
              <em v-if="filterCount">{{ filterCount }}</em>
            </button>
          </template>
          <div class="lf-head">
            <b>筛选</b><span>{{ filterCount }} 项已选</span>
            <button v-if="filterCount" class="lf-clear" @click="clearAllFilters">清除</button>
          </div>
          <div class="lf-body">
            <div class="lf-title">元数据</div>
            <div class="lf-grid">
              <div v-for="g in orderedTagFilters" :key="g.key" class="filter-wrap"
                :data-key="g.key" :class="{ dragging: dragFilterKey === g.key, over: dragOverKey === g.key }"
                title="长按拖动可调整筛选顺序"
                @pointerdown="filterPointerDown($event, g.key)" @pointermove="filterPointerMove"
                @pointerup="filterPointerUp" @pointercancel="filterPointerUp" @click.capture="filterClickCapture">
                <FilterSelect :group="g" :model-value="state.selections[g.key] || null"
                  @update:model-value="v => setFilter(g.key, v)" />
              </div>
            </div>
            <template v-if="techFilters.length">
              <div class="lf-title">技术属性</div>
              <div class="lf-grid">
                <FilterSelect v-for="g in techFilters" :key="g.key" :group="g" :model-value="state.selections[g.key] || null"
                  @update:model-value="v => setFilter(g.key, v)" />
              </div>
            </template>
          </div>
        </UiPopover>
        <UiMenu v-if="!individualCategory" :items="sorts.map(s => ({ key: s.k, label: s.n, active: s.k === state.sort }))" content-class="sort-menu" @select="k => setSort(k as SortKey)">
          <template #trigger>
            <button id="sortBtn" class="sortbtn">
              {{ sortLabel }}
              <svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" /></svg>
            </button>
          </template>
        </UiMenu>
        </div>
      </div>

      <div class="lib-split" :style="{ '--dock-width': dockWidth + 'px' }">
      <div class="lib-col">
      <div v-show="!materialDetailOpen" class="lib-main">
      <section class="center" @dragover.stop.prevent="onDragOver" @dragleave="onDragLeave" @drop.stop.prevent="onDrop">
        <div v-if="conflict" class="hint"><b>校验提示</b>：{{ conflict }}</div>
        <AllMaterialsGrid :individuals="allIndividuals" :category="state.libraryCategory" :selected-individual-id="selectedIndividualId" @open-individual="openMaterialIndividual" />

        <div v-if="dragActive" class="drop-hint">
          <div><b>松开导入</b><span>文件或文件夹将复制到当前素材库</span></div>
        </div>
      </section>
      </div>

      <section v-if="materialDetailOpen" class="asset-page">
        <template v-if="selectedIndividualId != null">
          <header class="asset-head">
            <button class="asset-back" title="回到全部素材" @click="closeMaterialIndividual">
              <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M6.4 2 3.4 5l3 3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
              全部素材
            </button>
            <span class="asset-type" :title="individualMeta?.label || '个体'">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.2" r="3.6" /><path d="M5.3 20.2c.7-3.8 3.4-5.9 6.7-5.9s6 2.1 6.7 5.9" /></svg>
            </span>
            <div class="asset-head-main">
              <h2 :title="individualMeta?.name">{{ individualMeta?.label || '个体' }}</h2>
              <p v-if="individualMeta">{{ individualMeta.refs ? individualMeta.refs + ' 张参考图' : '尚未导入参考图' }}</p>
            </div>
          </header>
          <IndividualView detail-only class="asset-individual" :target-id="selectedIndividualId" @meta="individualMeta = $event" @close="closeMaterialIndividual" />
        </template>
        <template v-else>
          <header class="asset-head">
            <button class="asset-back" title="回到全部素材" @click="closeAssetDetail">
              <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M6.4 2 3.4 5l3 3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
              全部素材
            </button>
            <span v-if="state.detail" class="asset-type" :title="state.detail.kind === 'text' ? '剧本' : '图片'">
              <svg v-if="state.detail.kind === 'text'" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M9 11h6M9 15h6" /></svg>
              <svg v-else viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2" /><circle cx="8.2" cy="9.5" r="1.6" /><path d="M4 17l5-4.5 3.5 3 3-2.6L20 18" /></svg>
            </span>
            <div class="asset-head-main">
              <h2 :title="detailTitleText">{{ middleName(detailTitleText, 48) }}</h2>
              <p v-if="state.detail">{{ detailSubtitle }}</p>
            </div>
            <div class="asset-head-actions">
              <UiMenu v-if="state.detail" :items="detailMenuItems()" align="end" content-class="detail-more-menu" @select="onDetailMenu">
                <template #trigger><button class="asset-toolbtn" title="更多操作" aria-label="更多操作"><UiIcon name="more" /></button></template>
              </UiMenu>
            </div>
          </header>
          <div v-if="!state.detail" class="asset-loading">正在读取素材…</div>
          <div v-else class="asset-body" :class="{ 'image-detail': state.detail.kind === 'image' }">
            <section class="asset-stage" :class="{ fit: state.detail.kind === 'image' }">
              <span class="asset-chip">
                <svg v-if="state.detail.kind === 'text'" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M9 11h6M9 15h6" /></svg>
                <svg v-else viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2" /><circle cx="8.2" cy="9.5" r="1.6" /><path d="M4 17l5-4.5 3.5 3 3-2.6L20 18" /></svg>
                {{ state.detail.kind === 'text' ? '剧本' : '图片' }}
              </span>

              <div v-if="state.detail.kind === 'text'" class="asset-sheet">
                <div v-if="state.detail.coverUrl" class="asset-sheet-cover"><img :src="state.detail.coverUrl" alt="" /></div>
                <div class="asset-sheet-quote">「{{ state.detail.text }}」</div>
              </div>
              <div v-else class="asset-frame">
                <img v-if="state.detail.url" :src="state.detail.url" alt="" @click="openAssetLightbox(state.detail.id)" />
                <div v-else class="asset-frame-empty">{{ glyph(state.detail) }}</div>
              </div>

              <div class="asset-toolbar">
                <template v-if="state.detail.kind === 'text'">
                  <button class="asset-tool" :disabled="settingCover" @click="setAssetCover">
                    <UiIcon :name="state.detail.coverUrl ? 'replace' : 'add'" />
                    <span>{{ state.detail.coverUrl ? '更换封面' : '添加封面' }}</span>
                  </button>
                  <button v-if="state.detail.coverUrl" class="asset-tool" :disabled="settingCover" @click="clearAssetCover">
                    <UiIcon name="delete" />
                    <span>移除封面</span>
                  </button>
                  <button class="asset-tool" @click="copyText(state.detail.id)">
                    <UiIcon name="copy" />
                    <span>复制文本</span>
                  </button>
                </template>
                <template v-else>
                  <button class="asset-tool" :disabled="replacingImage" @click="replaceAssetImage">
                    <UiIcon name="replace" />
                    <span>替换</span>
                  </button>
                  <button class="asset-tool" @click="addAssetImage">
                    <UiIcon name="add" />
                    <span>新增</span>
                  </button>
                </template>
                <span class="asset-tool-sep"></span>
                <button class="asset-tool danger" @click="deleteAssetOpen = true">
                  <UiIcon name="delete" />
                  <span>删除</span>
                </button>
              </div>
            </section>

            <aside class="asset-panel">
              <section v-if="state.detail.kind === 'image' || state.detail.kind === 'text'" class="asset-sec">
                <div class="asset-sec-head">
                  <b>AI 摘要</b>
                  <LockToggle :locked="state.detail.aiSummaryLocked" title="锁定后重分析跳过摘要，文本只读；解锁后可人工编辑，也可能被 AI 覆盖" @toggle="onToggleSummaryLock(!state.detail.aiSummaryLocked)" />
                </div>
                <textarea v-if="!state.detail.aiSummaryLocked" v-model="state.summaryDraft" class="asset-summary-text" rows="5" placeholder="尚未生成摘要；可手动填写，重新分析时 AI 会覆盖"></textarea>
                <p v-else class="asset-summary-text readonly">{{ state.detail.aiSummary || '—' }}</p>
                <div v-if="!state.detail.aiSummaryLocked && summaryDirty" class="asset-sec-foot">
                  <button class="mini primary" @click="saveSummaryNow">保存摘要</button>
                </div>
              </section>

              <section v-if="state.detail.kind !== 'text'" class="asset-sec">
                <div class="asset-sec-head">
                  <b>元数据</b>
                  <span class="asset-sec-actions">
                    <TagPicker v-if="state.detail" :asset-id="state.detail.id" />
                    <span v-if="canExpand || state.showAllMeta" class="asset-link" @click="state.showAllMeta = !state.showAllMeta">{{ state.showAllMeta ? '收起' : '全部元数据' }}</span>
                  </span>
                </div>
                <dl class="facets asset-facets">
                  <div v-for="r in visibleMeta" :key="r.key" class="frow">
                    <dt>{{ r.name }}</dt>
                    <dd>
                      <span v-for="v in r.values" :key="v" class="t" :class="tagSource(r.key, v)" :title="tagSourceTitle(r.key, v)">{{ v }}<span class="rm" title="移除元数据" @click.stop="removeTag(r.key, v)">×</span></span>
                    </dd>
                  </div>
                  <div v-if="!visibleMeta.length" class="frow"><dt>—</dt><dd class="hint-text">尚未填写元数据</dd></div>
                </dl>
              </section>

              <section v-if="techRows.length" class="asset-sec">
                <div class="asset-sec-head"><b>技术属性</b></div>
                <dl class="asset-tech">
                  <div v-for="[k, v] in techRows" :key="k" class="asset-tech-row" :class="{ wide: k === '导入时间' }">
                    <dt>{{ k }}</dt><dd>{{ v }}</dd>
                  </div>
                </dl>
              </section>

              <section v-if="state.detail.kind === 'image'" class="asset-sec">
                <div class="asset-sec-head">
                  <b>场景变体</b>
                  <span v-if="state.detail.variants.length" class="asset-count">{{ state.detail.variants.length }}</span>
                </div>
                <div v-if="state.detail.variants.length" class="asset-variants">
                  <button v-for="variant in state.detail.variants" :key="variant.id" class="variant-card" :title="variant.title || variant.name" @click="select(variant.id)">
                    <img v-if="variant.thumbUrl || variant.url" :src="variant.thumbUrl || variant.url || ''" alt="" />
                    <span>{{ middleName(variant.title || variant.name, 18) }}</span>
                  </button>
                </div>
                <div v-else class="asset-empty">暂无变体</div>
              </section>
            </aside>
          </div>
        </template>
      </section>
      </div>

      <RightDock
        v-show="materialDetailOpen"
        :open="dockOpen"
        :tab="dockTab"
        :width="dockWidth"
        @update:open="dockOpen = $event"
        @update:tab="dockTab = $event"
        @update:width="dockWidth = $event"
      >
        <template #assistant>
          <AiAgentPanel mode="library" :project-id="0" @session="onLibraryAgentSession" @open-workspace="openLibraryWorkspace" @open-ref="openLibraryAgentRef" />
        </template>
        <template #workspace>
          <AgentWorkspace :session-id="libraryAgentSessionId" :selected-path="libraryWorkspacePath" @select="libraryWorkspacePath = $event" />
        </template>
      </RightDock>
      </div>

    </div>

    <div v-if="aiMounted" v-show="state.view === 'ai'" class="ai-view-shell">
      <AiVideoView :pane-request="aiPaneRequest" @pane="onAiPane" @request-pane="requestAiPane" />
    </div>
    <SettingsView v-if="state.view === 'settings'" @back="backFromSettings" />
    </div>
    <UiDialog :open="!!assetCurrent" title="图片预览" content-class="lightbox-dialog" overlay-class="lightbox-mask" hide-header @update:open="value => { if (!value) assetLightbox = null }">
      <div v-if="assetCurrent" class="lb-stage">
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
      <button v-if="assetCurrent" class="lb-close" title="关闭（Esc）" aria-label="关闭" @click="assetLightbox = null">×</button>
    </UiDialog>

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

    <UiDialog :open="!!capToolApproval" title="允许外部能力调用" content-class="dialog cap-install-dialog" hide-header @update:open="value => { if (!value) approveCapabilityCall(false) }">
      <div class="cap-install-title">允许外部能力调用？</div>
      <p class="cap-install-desc">外部写入不会进入项目撤销快照，执行后无法通过撤销恢复。</p>
      <div class="cap-install-meta">
        <span>能力</span><b>{{ capToolApproval?.serverName }} · {{ capToolApproval?.tool }}</b>
        <span>权限</span><b>{{ capToolApproval?.permission === 'destructive' ? '破坏性 · 不可撤销' : '写入 · 不可撤销' }}</b>
        <span>项目</span><b>{{ capToolApproval?.projectId ?? '—' }}</b>
      </div>
      <p class="cap-install-hint">允许只针对本次调用；后续调用仍会再次确认。</p>
      <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="approveCapabilityCall(false)">拒绝</button><button class="btn primary" @click="approveCapabilityCall(true)">允许本次</button></div></div>
    </UiDialog>

    <UiDialog :open="!!capInstallRequest" title="Agent 请求安装能力" content-class="dialog cap-install-dialog" hide-header @update:open="value => { if (!value) denyCapabilityInstall() }">
      <div class="cap-install-title">Agent 请求安装能力</div>
      <p class="cap-install-desc">{{ capInstallRequest?.inline ? '助手提交了一条 MCP 配置，需要你确认后才能注册。' : '助手在本地配置中发现「' + (capInstallRequest?.name || '') + '」，需要你确认后才能写入能力注册表。' }}</p>
      <div class="cap-install-meta">
        <template v-if="capInstallRequest?.kind === 'mcp'">
          <span>类型</span><b>MCP 服务器</b>
          <span>传输</span><b>{{ capInstallRequest?.transport === 'stdio' ? 'stdio（本地进程）' : capInstallRequest?.transport === 'http' ? 'HTTP（远程地址）' : (capInstallRequest?.transport || '—') }}</b>
          <template v-if="capInstallRequest?.command">
            <span>命令</span><b class="mono cap-install-cmd">{{ capInstallRequest?.command }}</b>
            <span>参数</span><b class="mono cap-install-cmd">{{ (capInstallRequest?.args || []).join(' ') || '—' }}</b>
            <span v-if="capInstallRequest?.cwd">工作目录</span><b v-if="capInstallRequest?.cwd" class="mono cap-install-cmd">{{ capInstallRequest?.cwd }}</b>
          </template>
          <template v-else>
            <span>地址</span><b class="mono cap-install-cmd">{{ capInstallRequest?.url || '—' }}</b>
            <span v-if="capInstallRequest?.headers?.length">请求头</span><b v-if="capInstallRequest?.headers?.length">{{ capInstallRequest.headers.join('、') }}（值不显示）</b>
          </template>
        </template>
        <template v-else>
          <span>类型</span><b>技能</b>
          <span>来源</span><b>{{ capInstallRequest?.sourcePath || '本地扫描' }}</b>
          <span>脚本</span><b>{{ capInstallRequest?.hasScripts ? '含脚本，默认关闭' : '无可执行脚本' }}</b>
        </template>
      </div>
      <p class="cap-install-hint">安装后默认停用；加载后才可用，写入与删除工具仍需逐次确认。</p>
      <p v-if="capInstallError" class="cap-install-error">{{ capInstallError }}</p>
      <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="denyCapabilityInstall">拒绝</button><button class="btn primary" :disabled="capInstallBusy" @click="approveCapabilityInstall">{{ capInstallBusy ? '安装中…' : '允许安装' }}</button></div></div>
    </UiDialog>

    <UiDialog :open="state.closeDialog" title="关闭窗口" description="退出后素材库将停止监听变更；隐藏则保留后台运行。" content-class="dialog close-dialog" @update:open="value => state.closeDialog = value">
      <label class="opt">
        <input v-model="closeAction" type="radio" value="hide" />
        <span><b>隐藏到托盘</b><i>保持后台运行，点击托盘图标恢复</i></span>
      </label>
      <label class="opt">
        <input v-model="closeAction" type="radio" value="quit" />
        <span><b>退出后台</b><i>结束进程并释放库锁</i></span>
      </label>
      <label class="remember"><input id="closeRemember" v-model="closeRemember" type="checkbox" />记住本次选择，下次不再询问</label>
      <div class="modal-foot"><div class="modal-foot-actions"><button class="btn primary" @click="confirmClose">确定</button></div></div>
    </UiDialog>

    <UiDialog :open="deleteAssetOpen" title="删除素材" :description="deleteAssetDescription" content-class="dialog" @update:open="value => deleteAssetOpen = value">
      <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="deleteAssetOpen = false">取消</button><button class="btn danger-solid" @click="confirmDeleteAsset">删除</button></div></div>
    </UiDialog>

    <UiDialog :open="individualImportChoice.length > 0" :title="state.libraryCategory === 'prop' ? '导入多张道具图片' : '导入多张个体图片'" :description="`将导入 ${individualImportChoice.length} 张图片。合并为一个${state.libraryCategory === 'prop' ? '道具' : '个体'}，或每张各建一个。`" content-class="dialog" @update:open="value => { if (!value) individualImportChoice = [] }">
      <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="runIndividualImport(individualImportChoice, true)">每张各建一个</button><button class="btn primary" @click="runIndividualImport(individualImportChoice)">合并为一个</button></div></div>
    </UiDialog>


    <Transition name="toast">
      <div v-if="state.toast" class="toast" :class="state.toastKind">{{ state.toast }}</div>
    </Transition>

    <footer class="statusbar">
      <button v-if="backgroundAgentProjects.length" class="agent-background" title="回到 AI 助手" @click="openBackgroundAgent">
        <i></i><span>{{ backgroundAgentProjects.length }} 个后台任务运行中</span>
      </button>
      <TaskCenter />
      <span class="grow">
        <span>v0.2.0</span>
        <NotificationCenter />
      </span>
    </footer>
  </div>
</template>

<style>
.modules{position:relative;display:flex;padding:3px;margin-left:46px;border:1px solid var(--line);border-radius:8px;background:var(--surface-2);-webkit-app-region:no-drag}
.module-thumb{position:absolute;left:3px;top:3px;width:72px;height:26px;border:1px solid var(--line2);border-radius:6px;background:var(--card);transition:transform .18s ease}
.modules.library .module-thumb{transform:translateX(72px)}
.module{position:relative;z-index:1;width:72px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted);font-size:12px;cursor:pointer;white-space:nowrap;transition:color .15s}
.module:hover{color:var(--ink)}
.module.on{background:transparent;color:var(--ink);font-weight:600;box-shadow:none}
.module[disabled]{opacity:.45;cursor:not-allowed}
.toast{position:fixed;right:16px;bottom:40px;z-index:89;background:var(--card);border:1px solid var(--line-strong);border-left:2px solid var(--info);border-radius:8px;box-shadow:var(--shadow-2);padding:8px 12px;font-size:12px;color:var(--sub);max-width:min(420px,60vw);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.toast-enter-active{transition:opacity .16s ease,transform .18s cubic-bezier(.2,0,0,1)}
.toast-leave-active{transition:opacity .14s ease,transform .14s ease}
.toast-enter-from,.toast-leave-to{opacity:0;transform:translateY(8px)}
.toast.success{border-left-color:var(--success);background:var(--success-soft);color:var(--success)}
.toast.warning{border-left-color:var(--warning);background:var(--warning-soft);color:var(--warning)}
.toast.error{border-left-color:var(--danger);background:var(--danger-soft);color:var(--danger)}
.toast.info{border-left-color:var(--info);background:var(--info-soft);color:var(--info)}
.app.ai-active .toast{bottom:190px}
[data-theme="dark"] .toast{background:var(--card);border-color:var(--line);border-left-color:var(--info);color:var(--sub)}
[data-theme="dark"] .toast.success{background:var(--success-soft);border-color:var(--success-border);color:var(--success)}
[data-theme="dark"] .toast.warning{background:var(--warning-soft);border-color:var(--warning-border);color:var(--warning)}
[data-theme="dark"] .toast.error{background:var(--danger-soft);border-color:var(--danger-border);color:var(--danger)}
[data-theme="dark"] .toast.info{background:var(--info-soft);border-color:var(--info-border);color:var(--info)}

.cap-install-title{font-size:15px;font-weight:600;margin-bottom:4px}
.cap-install-desc{font-size:12px;color:var(--muted);line-height:1.6;margin-bottom:12px}
.cap-install-meta{display:grid;grid-template-columns:54px 1fr;gap:6px 10px;border:1px solid var(--line);border-radius:8px;padding:9px 10px;font-size:11px;margin-bottom:10px}
.cap-install-meta span{color:var(--muted)}
.cap-install-meta b{font-weight:500;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cap-install-meta b.cap-install-cmd{white-space:normal;word-break:break-all;overflow:visible;text-overflow:clip;line-height:1.5}
.cap-install-hint{font-size:11px;color:var(--muted);line-height:1.5;margin-bottom:14px}
.cap-install-error{font-size:11px;color:var(--danger);line-height:1.5;margin-bottom:10px}
</style>