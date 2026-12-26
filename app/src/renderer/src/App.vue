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
import UiMenu from './ui/UiMenu.vue'
import UiTabSeg from './ui/UiTabSeg.vue'
import UiPopover from './ui/UiPopover.vue'
import UiDialog from './ui/UiDialog.vue'
import {
  state, bootstrap, initEvents, openLibrary, load, select, loadDetail, closeAssetDetail, setFilter,
  toggleTheme, reveal, copyPath, copyText,
  setKeyword, saveDescription, toggleDescriptionLock, saveTraits, toggleTraitsLock, toggleCoverLock, updateSettings, notify, deleteAsset, setLibraryCategory, clearFilters
} from './store'
import type { AssetItem, CloseMode, ImportResult, LibraryCounts, LibraryImportOutcome, LibraryImportTarget, MaterialCard, TraitItem } from '../../shared/types'

const deleteAssetOpen = ref(false)
const dockOpen = ref(localStorage.getItem('gengshipin.dock.open') !== '0')
const savedDockTab = localStorage.getItem('gengshipin.dock.tab')
const dockTab = ref<'assistant' | 'workspace'>(savedDockTab === 'workspace' ? 'workspace' : 'assistant')
const dockWidth = ref(Math.max(320, Math.min(560, Number(localStorage.getItem('gengshipin.dock.width')) || 360)))
const libraryAgentSessionId = ref('')
const libraryWorkspacePath = ref('')
watch([dockOpen, dockTab, dockWidth], () => {
  localStorage.setItem('gengshipin.dock.open', dockOpen.value ? '1' : '0')
  localStorage.setItem('gengshipin.dock.tab', dockTab.value)
  localStorage.setItem('gengshipin.dock.width', String(dockWidth.value))
})

const replacingImage = ref(false)
const individualCategory = computed(() => state.libraryCategory === 'individual' || state.libraryCategory === 'prop')
const searchValue = computed(() => state.keyword)
const searchPlaceholder = computed(() => individualCategory.value ? '搜个体、别名、描述、特征…' : '搜标题、描述、特征…')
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
let offLibraryOpenError: (() => void) | null = null

const closeAction = ref<CloseMode>('hide')
const closeRemember = ref(false)
const filterOpen = ref(false)
const categoryTabs: { key: 'all' | 'individual' | 'scene' | 'prop' | 'script'; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'scene', label: '场景' },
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
  if (!image && !text && !individuals && !props) return '还没有素材，导入场景、剧本或新建个体'
  return `${image + text} 个素材 · 场景 ${image} · 剧本 ${text} · 个体 ${individuals} · 道具 ${props}`
})
const filterCount = computed(() => Object.keys(state.selections).length)
function clearAllFilters(): void {
  clearFilters()
  filterOpen.value = false
}
const selectedIndividualId = ref<number | null>(null)
const individualMeta = ref<{ name: string; label: string; refs: number; kind?: 'individual' | 'prop' } | null>(null)
const individualDetailRef = ref<InstanceType<typeof IndividualView> | null>(null)
const headerNameEditing = ref(false)
const headerNameDraft = ref('')
const headerNameSaving = ref(false)
const headerNameInput = ref<HTMLInputElement | null>(null)
const creatingIndividual = ref(false)
const individualImportChoice = ref<{ target: 'individual' | 'prop'; files: string[] } | null>(null)
const convertTarget = ref<'individual' | 'prop' | null>(null)
const convertSource = ref<{ type: 'scene' | 'individual' | 'prop'; id: number; title: string } | null>(null)
const convertingAsset = ref(false)
const deleteCardTarget = ref<MaterialCard | null>(null)

const materialDetailOpen = computed(() => state.selectedId != null || selectedIndividualId.value != null)
const detailTitleText = computed(() => {
  const d = state.detail
  if (!d) return '正在读取素材'
  return d.title || d.name || '素材详情'
})
const detailSubtitle = computed(() => {
  const d = state.detail
  if (!d) return ''
  const parts = [d.kind === 'text' ? '剧本' : '场景', d.resolution || '', fmtBytes(d.bytes)]
  return parts.filter(Boolean).join(' · ')
})
function closeMaterialDetail(): void {
  if (selectedIndividualId.value != null) closeMaterialIndividual()
  else closeAssetDetail()
}
const headerTitleText = computed(() => selectedIndividualId.value != null ? (individualMeta.value?.name || '正在读取…') : detailTitleText.value)
const headerType = computed<'scene' | 'script' | 'individual' | 'prop' | null>(() => {
  if (selectedIndividualId.value != null) {
    if (!individualMeta.value) return null
    return individualMeta.value.kind === 'prop' ? 'prop' : 'individual'
  }
  const detail = state.detail
  if (!detail) return null
  return detail.kind === 'text' ? 'script' : 'scene'
})
const headerTypeLabel = computed(() => {
  if (headerType.value === 'prop') return '道具'
  if (headerType.value === 'individual') return individualMeta.value?.label || '个体'
  if (headerType.value === 'script') return '剧本'
  if (headerType.value === 'scene') return '场景'
  return ''
})
const headerSubtitle = computed(() => {
  if (selectedIndividualId.value != null) {
    const meta = individualMeta.value
    if (!meta) return ''
    const refs = meta.refs ? `${meta.refs} 张参考图` : '尚未导入参考图'
    return meta.label ? `${meta.label} · ${refs}` : refs
  }
  return detailSubtitle.value
})
const headerMenuItems = computed(() => {
  if (selectedIndividualId.value != null) return individualMeta.value ? individualDetailMenuItems() : []
  return detailMenuItems()
})
function individualDetailMenuItems(): any[] {
  const prop = individualMeta.value?.kind === 'prop'
  return [
    { key: 'copy', label: '复制路径' },
    { key: 'reveal', label: '打开文件夹' },
    { key: 'sep', label: '', separator: true },
    { key: 'delete', label: prop ? '删除道具' : '删除个体', danger: true }
  ]
}
function onHeaderMenu(key: string): void {
  if (selectedIndividualId.value == null) { onDetailMenu(key); return }
  if (key === 'copy') void api.individualCopyPath(selectedIndividualId.value)
  else if (key === 'reveal') void api.individualReveal(selectedIndividualId.value)
  else if (key === 'delete') individualDetailRef.value?.askDelete()
}
function startHeaderRename(): void {
  const ready = selectedIndividualId.value != null ? !!individualMeta.value : !!state.detail
  if (headerNameSaving.value || !ready) return
  headerNameDraft.value = headerTitleText.value
  headerNameEditing.value = true
  void nextTick(() => { headerNameInput.value?.focus(); headerNameInput.value?.select() })
}
function cancelHeaderRename(): void {
  headerNameEditing.value = false
  headerNameDraft.value = ''
}
async function saveHeaderRename(): Promise<void> {
  if (!headerNameEditing.value || headerNameSaving.value) return
  const name = headerNameDraft.value.trim()
  if (!name || name === headerTitleText.value) { cancelHeaderRename(); return }
  headerNameSaving.value = true
  try {
    if (selectedIndividualId.value != null) {
      const id = selectedIndividualId.value
      const result = await api.libraryUpdate({ individualId: id, name })
      const base = individualMeta.value
      if (base) individualMeta.value = { ...base, name: result.name }
      window.dispatchEvent(new CustomEvent('individuals:changed'))
      notify({ title: '名称已更新', message: result.name, kind: 'success' })
    } else {
      const detail = state.detail
      if (!detail) return
      const result = await api.libraryUpdate({ assetId: detail.id, name })
      if (state.detail?.id === detail.id) state.detail.title = result.name
      const item = state.items.find(entry => (entry.kind === 'scene' || entry.kind === 'script') && entry.id === detail.id)
      if (item) item.title = result.name
      notify({ title: '名称已更新', message: result.name, kind: 'success' })
    }
  } catch (error: any) {
    notify({ title: '改名失败', message: ipcErrorMessage(error, '未知错误'), kind: 'error' })
  } finally {
    headerNameSaving.value = false
    cancelHeaderRename()
  }
}
watch(() => [selectedIndividualId.value, state.selectedId], () => cancelHeaderRename())
function refreshIndividualsEvent(): void {
  void load()
  void loadLibraryCounts()
}
watch(() => [state.library?.path, state.total], () => { if (state.view === 'library') void loadLibraryCounts() })
function closeMaterialIndividual(): void {
  selectedIndividualId.value = null
  individualMeta.value = null
  void load()
  void loadLibraryCounts()
}
async function openMaterialIndividual(id: number): Promise<void> {
  if (state.detail) closeAssetDetail()
  individualMeta.value = null
  selectedIndividualId.value = id
}
async function runIndividualImport(paths: string[], target: 'individual' | 'prop', split = false): Promise<void> {
  if (!paths.length || creatingIndividual.value) return
  creatingIndividual.value = true
  individualImportChoice.value = null
  try {
    const outcome = await api.libraryImport({ target, files: paths, split })
    const ids = outcome.ids || []
    if (state.libraryCategory !== 'all' && state.libraryCategory !== target) setLibraryCategory(target)
    if (state.detail) closeAssetDetail()
    await nextTick()
    await load()
    await loadLibraryCounts()
    const recordId = ids[ids.length - 1]
    if (recordId != null) {
      const record = await api.individualGet(recordId)
      if (record) {
        individualMeta.value = null
        selectedIndividualId.value = record.id
        notify({ title: target === 'prop' ? '道具已创建' : '个体已创建', message: record.name, kind: 'success' })
      }
    }
    if (outcome.failed?.length) notify({ title: '部分图片导入失败', message: `${outcome.failed.length} 个`, kind: 'warning' })
  } catch (error: any) {
    notify({ title: '导入失败', message: error?.message || '未知错误', kind: 'error' })
  } finally {
    creatingIndividual.value = false
  }
}
watch(() => state.selectedId, value => { if (value != null) { selectedIndividualId.value = null; individualMeta.value = null } })
watch(() => state.libraryCategory, () => {
  selectedIndividualId.value = null
  individualMeta.value = null
  if (state.detail) closeAssetDetail()
})

const techFilters = computed(() => state.filters.filter(f => f.kind === 'field'))

const traitsDraft = ref<TraitItem[]>([])
watch(() => state.detail?.traits, traits => {
  traitsDraft.value = (traits || []).map(item => ({ ...item }))
}, { immediate: true, deep: true })
const traitsDirty = computed(() => {
  if (!state.detail) return false
  const current = traitsDraft.value
    .map(item => ({ key: item.key.trim(), value: item.value.trim() }))
    .filter(item => item.key)
  return JSON.stringify(current) !== JSON.stringify(state.detail.traits || [])
})
const analysisStarting = ref(false)
const analysisConfirmOpen = ref(false)
const detailAnalysisTask = computed(() => {
  const id = state.detail?.id
  if (id == null) return null
  return state.tasks.find((task: any) => task && task.kind === 'analysis' && task.assetId === id && task.individualId == null && (task.status === 'queued' || task.status === 'running')) || null
})
const detailAnalyzing = computed(() => !!detailAnalysisTask.value || analysisStarting.value)
const detailIsScript = computed(() => state.detail?.kind === 'text')
const detailHasCover = computed(() => !!state.detail?.coverUrl || !!state.detail?.hasCover)
const detailAllLocked = computed(() => {
  const detail = state.detail
  if (!detail) return false
  const base = !!detail.descriptionLocked && !!detail.traitsLocked
  return detail.kind === 'text' ? base && !!detail.coverLocked : base
})
const coverLockTitle = computed(() => state.detail?.coverLocked
  ? '封面已锁定，重新分析与更换/移除跳过；解锁后可修改'
  : '锁定后重新分析与更换/移除跳过封面，封面只读')
const detailHasFeatures = computed(() => (state.detail?.traits?.length || 0) > 0 || traitsDraft.value.some(item => item.key.trim()))
const detailHasContent = computed(() => detailHasFeatures.value || !!state.detail?.description?.trim() || !!state.descriptionDraft?.trim() || (detailIsScript.value && detailHasCover.value))
const detailReanalysisReplaces = computed(() => {
  const detail = state.detail
  if (!detail) return false
  const hasDescription = !!detail.description?.trim() || !!state.descriptionDraft?.trim()
  if ((!detail.traitsLocked && detailHasFeatures.value) || (!detail.descriptionLocked && hasDescription)) return true
  return detail.kind === 'text' && !detail.coverLocked && detailHasCover.value
})
const detailAnalysisLabel = computed(() => {
  const task = detailAnalysisTask.value
  if (task) return task.status === 'queued' ? '排队中…' : '分析中…'
  if (analysisStarting.value) return '提交中…'
  return detailHasContent.value ? '重新分析' : '一键分析'
})
const detailAnalysisTitle = computed(() => {
  const task = detailAnalysisTask.value
  if (task) return `${task.detail || '元素分析'} · ${task.progress || 0}%`
  if (detailAnalyzing.value) return '正在提交分析'
  if (detailAllLocked.value) return detailIsScript.value ? '描述、特征与封面均已锁定，解锁后再分析' : '描述与特征均已锁定，解锁后再分析'
  if (detailReanalysisReplaces.value) return detailIsScript.value ? '重新分析只更新未锁定的描述、特征与封面' : '重新分析只更新未锁定的描述与特征'
  return detailIsScript.value ? '用分析模型生成描述与特征，并生成剧本封面' : '用分析模型生成描述与特征'
})
const analysisConfirmDescription = computed(() => {
  const detail = state.detail
  if (!detail) return ''
  const hasDescription = !!detail.description?.trim() || !!state.descriptionDraft?.trim()
  const parts: string[] = []
  if (!detail.traitsLocked && detailHasFeatures.value) parts.push('替换当前全部特征')
  if (!detail.descriptionLocked && hasDescription) parts.push('覆盖未锁定的描述')
  if (detail.kind === 'text') {
    if (!detail.coverLocked) parts.push(detailHasCover.value ? '重新生成封面（已有封面会被替换；失败时保留旧封面）' : '生成封面')
    else parts.push('封面已锁定，保持不变')
  }
  if (detail.traitsLocked) parts.push('特征已锁定，保持不变')
  if (detail.descriptionLocked) parts.push('描述已锁定，保持不变')
  return parts.length ? `重新分析会${parts.join('，')}。` : '重新分析会生成描述与特征。'
})
async function runDetailAnalysis(): Promise<void> {
  const detail = state.detail
  if (!detail || detailAnalyzing.value || detailAllLocked.value) return
  analysisConfirmOpen.value = false
  analysisStarting.value = true
  try {
    const desc = state.descriptionDraft.trim()
    const pendingTraits = !detail.traitsLocked && traitsDirty.value
      ? traitsDraft.value.map(item => ({ key: item.key.trim(), value: item.value.trim() })).filter(item => item.key)
      : null
    if (!detail.descriptionLocked && desc !== (detail.description || '')) await saveDescription()
    if (pendingTraits) await saveTraits(pendingTraits)
    if (detail.kind === 'text' && scriptDirty.value) {
      const saved = await persistScriptDraft()
      if (!saved) return
    }
    const result = await api.libraryAnalyze({ assetId: detail.id })
    if (!result?.queued) notify({ title: '已在分析中', message: '该对象已在分析队列中', kind: 'info', surface: 'toast' })
  } catch (error: any) {
    notify({ title: '无法开始分析', message: ipcErrorMessage(error, '未知错误'), kind: 'error' })
  } finally {
    analysisStarting.value = false
  }
}
function requestDetailAnalysis(): void {
  if (!state.detail || detailAnalyzing.value || detailAllLocked.value) return
  if (detailReanalysisReplaces.value) { analysisConfirmOpen.value = true; return }
  void runDetailAnalysis()
}
async function onToggleTraitsLock(checked: boolean): Promise<void> {
  if (!state.detail || detailAnalyzing.value) return
  try {
    if (checked && traitsDirty.value) {
      await saveTraits(traitsDraft.value)
      notify({ title: '特征已保存', kind: 'success', surface: 'toast' })
    }
    await toggleTraitsLock(checked)
  } catch (error: any) {
    notify({ title: '更新特征锁定失败', message: ipcErrorMessage(error, '未知错误'), kind: 'error' })
  }
}

function addTrait(): void { traitsDraft.value.push({ key: '', value: '' }) }
function removeTraitRow(index: number): void { traitsDraft.value.splice(index, 1) }
async function saveTraitsNow(): Promise<void> {
  if (!state.detail || !traitsDirty.value) return
  try {
    await saveTraits(traitsDraft.value)
    notify({ title: '特征已保存', kind: 'success', surface: 'toast' })
  } catch (error: any) {
    notify({ title: '保存特征失败', message: ipcErrorMessage(error, '未知错误'), kind: 'error' })
  }
}

const techRows = computed(() => {
  const d = state.detail
  if (!d) return []
  const rows: [string, string][] = []
  if (d.kind === 'text') {
    const ext = (d.name.split('.').pop() || '').toUpperCase()
    const enc = d.textEncoding === 'gb18030' ? 'GB18030'
      : d.textEncoding === 'utf-16le' ? 'UTF-16 LE'
        : d.textEncoding === 'utf-16be' ? 'UTF-16 BE'
          : 'UTF-8'
    if (ext) rows.push(['格式 / 编码', ext + ' / ' + enc])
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
function normalizeScriptText(text: string | null | undefined): string {
  return (text || '').replace(/\r\n?/g, '\n')
}
const scriptDraft = ref('')
const scriptSaving = ref(false)
const scriptHadCrlf = computed(() => {
  const text = state.detail?.kind === 'text' ? state.detail.text : null
  return !!text && text.includes('\r\n')
})
const scriptDirty = computed(() => {
  const detail = state.detail
  if (!detail || detail.kind !== 'text' || detail.text == null) return false
  return normalizeScriptText(detail.text) !== scriptDraft.value
})
watch(
  () => [state.detail?.id, state.detail?.kind] as const,
  () => { scriptDraft.value = normalizeScriptText(state.detail?.text) },
  { immediate: true }
)
watch(
  () => state.detail?.text,
  text => {
    if (!scriptDirty.value) scriptDraft.value = normalizeScriptText(text)
  }
)
function resetScriptDraft(): void {
  if (scriptSaving.value) return
  scriptDraft.value = normalizeScriptText(state.detail?.text)
}
async function persistScriptDraft(): Promise<boolean> {
  const detail = state.detail
  if (!detail || detail.kind !== 'text' || detail.text == null || !scriptDirty.value || scriptSaving.value) return true
  const id = detail.id
  const raw = scriptDraft.value
  const text = scriptHadCrlf.value ? raw.replace(/\n/g, '\r\n') : raw
  scriptSaving.value = true
  try {
    const result = await api.libraryUpdate({ assetId: id, text })
    if (state.detail?.id === id) {
      state.detail.text = result.text ?? text
      state.detail.textEncoding = 'utf-8'
      state.detail.bytes = result.bytes ?? state.detail.bytes
      if (result.relPath) state.detail.relPath = result.relPath
    }
    scriptDraft.value = raw
    return true
  } catch (error: any) {
    notify({ title: '保存正文失败', message: ipcErrorMessage(error, '未知错误'), kind: 'error' })
    return false
  } finally {
    scriptSaving.value = false
  }
}
async function saveScriptNow(): Promise<void> {
  if (detailAnalyzing.value || scriptSaving.value || !scriptDirty.value) return
  if (!await persistScriptDraft()) return
  notify({ title: '剧本正文已保存', kind: 'success', surface: 'toast' })
}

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
    .filter(it => it.kind === 'scene' && it.url)
    .map(it => ({ id: it.id, url: it.url!, title: it.title || '场景' }))
  const index = items.findIndex(x => x.id === id)
  if (index < 0) return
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
function fmtImported(value: string | undefined): string {
  if (!value) return '—'
  try {
    return new Date(value).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  } catch { return '—' }
}
function detailMenuItems(): any[] {
  const detail = state.detail
  if (!detail) return []
  const items: any[] = []
  if (detail.kind === 'image') {
    items.push({ key: 'convert-individual', label: '转为个体' })
    items.push({ key: 'convert-prop', label: '转为道具' })
    items.push({ key: 'sep', label: '', separator: true })
  }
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
  if (key === 'convert-individual' || key === 'convert-prop') {
    convertSource.value = { type: 'scene', id: detail.id, title: detail.title || detail.name || '该场景' }
    convertTarget.value = key === 'convert-prop' ? 'prop' : 'individual'
  }
  else if (key === 'copy-text') copyText(detail.id)
  else if (key === 'copy-path') copyPath(detail.id)
  else if (key === 'reveal') reveal(detail.id)
  else if (key === 'delete') deleteAssetOpen.value = true
}
function onCardMenu(item: MaterialCard, key: string): void {
  if (key === 'delete') {
    deleteCardTarget.value = item
    return
  }
  if (item.kind !== 'individual' && item.kind !== 'prop') return
  const target = key === 'convert-prop' ? 'prop' : key === 'convert-individual' ? 'individual' : null
  if (!target) return
  convertSource.value = { type: item.kind, id: item.id, title: item.title }
  convertTarget.value = target
}

const convertTargetLabel = computed(() => convertTarget.value === 'prop' ? '道具' : '个体')
const convertDescription = computed(() => {
  const source = convertSource.value
  if (!source) return ''
  if (source.type === 'scene') return `将把「${source.title}」移出场景，图片复制为新${convertTargetLabel.value}的参考图，原场景素材及其文件会删除。`
  if (convertTarget.value === 'prop') return `将把「${source.title}」转为道具，保留参考图、四视图、描述与特征；造声提示词、音色参考与锁定会清除，不能撤销。`
  return `将把「${source.title}」转为个体，保留参考图、四视图、描述与特征；不会自动生成造声提示词与音色参考。`
})

async function confirmConvert(): Promise<void> {
  const source = convertSource.value
  const target = convertTarget.value
  if (!source || !target || convertingAsset.value) return
  convertingAsset.value = true
  try {
    if (source.type === 'scene') {
      const outcome = await api.libraryImport({ target, assetId: source.id })
      const recordId = outcome.ids[0] ?? null
      closeAssetDetail()
      if (state.libraryCategory !== 'all' && state.libraryCategory !== target) setLibraryCategory(target)
      await nextTick()
      await load()
      await loadLibraryCounts()
      if (recordId != null) {
        const record = await api.individualGet(recordId)
        if (record) {
          individualMeta.value = null
          selectedIndividualId.value = record.id
        }
      }
      notify({ title: `已转为${convertTargetLabel.value}`, message: source.title || '场景素材已迁移', kind: 'success', surface: 'toast' })
    } else {
      const result = await api.individualConvert(source.id, target)
      if (selectedIndividualId.value === source.id) {
        const base = individualMeta.value
        if (base) individualMeta.value = { ...base, kind: result.kind, label: target === 'prop' ? '道具' : '个体' }
      }
      if (state.libraryCategory !== 'all' && state.libraryCategory !== target) setLibraryCategory(target)
      else await load()
      await loadLibraryCounts()
      window.dispatchEvent(new CustomEvent('individuals:changed'))
      notify({ title: `已转为${convertTargetLabel.value}`, message: result.name || source.title, kind: 'success', surface: 'toast' })
    }
  } catch (error: any) {
    notify({ title: '转换失败', message: error?.message || '未知错误', kind: 'error' })
  } finally {
    convertingAsset.value = false
    convertTarget.value = null
    convertSource.value = null
  }
}

const deleteCardTitle = computed(() => {
  const item = deleteCardTarget.value
  if (item?.kind === 'prop') return '删除道具'
  if (item?.kind === 'individual') return '删除个体'
  return '删除素材'
})
const deleteCardDescription = computed(() => {
  const item = deleteCardTarget.value
  if (!item) return ''
  if (item.kind === 'prop') return `将删除「${item.title}」及其四视图、参考图和生成记录，不能撤销。`
  if (item.kind === 'individual') return `将删除「${item.title}」及其四视图、参考图、造声提示词、音色参考和生成记录，不能撤销。`
  return `将删除「${item.title}」的源文件、缩略图、描述、特征与分析结果，不能撤销。`
})
async function confirmDeleteCard(): Promise<void> {
  const item = deleteCardTarget.value
  if (!item) return
  deleteCardTarget.value = null
  if (item.kind === 'individual' || item.kind === 'prop') {
    try {
      await api.individualDelete(item.id)
      if (selectedIndividualId.value === item.id) { selectedIndividualId.value = null; individualMeta.value = null }
      await load()
      await loadLibraryCounts()
      window.dispatchEvent(new CustomEvent('individuals:changed'))
      notify({ title: item.kind === 'prop' ? '道具已删除' : '个体已删除', message: item.title, kind: 'success', surface: 'toast' })
    } catch (error: any) {
      notify({ title: item.kind === 'prop' ? '删除道具失败' : '删除个体失败', message: error?.message || '未知错误', kind: 'error' })
    }
    return
  }
  await deleteAsset(item.id)
  await loadLibraryCounts()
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
      await openMaterialIndividual(record.id)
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

const importMenuItems: { key: LibraryImportTarget; label: string; hint: string }[] = [
  { key: 'scene', label: '场景', hint: '图片' },
  { key: 'script', label: '剧本', hint: 'txt / md' },
  { key: 'individual', label: '个体', hint: '图片' },
  { key: 'prop', label: '道具', hint: '图片' }
]

async function refreshLibraryAfterImport(): Promise<void> {
  await load()
  await loadLibraryCounts()
}

async function onImportMenu(key: string): Promise<void> {
  const target = key as LibraryImportTarget
  if (!state.library || state.importing || creatingIndividual.value) return
  if (target === 'individual' || target === 'prop') {
    const paths = await api.libraryImportPick(target)
    if (!paths?.length) return
    if (paths.length > 1) { individualImportChoice.value = { target, files: paths }; return }
    await runIndividualImport(paths, target, false)
    return
  }
  state.importing = true
  try {
    const paths = await api.libraryImportPick(target)
    if (!paths?.length) return
    const res = await api.libraryImport({ target, files: paths })
    if (state.libraryCategory !== 'all' && state.libraryCategory !== target) setLibraryCategory(target)
    await refreshLibraryAfterImport()
    notifyImport(res)
  } catch (error: any) {
    notify({ title: '导入失败', message: error?.message || '未知错误', kind: 'error' })
  } finally {
    state.importing = false
  }
}

async function importDroppedPaths(paths: string[]): Promise<void> {
  state.importing = true
  try {
    const res = await api.libraryImport({ files: paths })
    await refreshLibraryAfterImport()
    notifyImport(res)
  } catch (error: any) {
    notify({ title: '导入失败', message: error?.message || '未知错误', kind: 'error' })
  } finally {
    state.importing = false
  }
}

function notifyImport(res: Pick<ImportResult, 'imported' | 'duplicated' | 'failed'>): void {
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
  await importDroppedPaths(paths)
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
  return `将删除「${label}」的源文件、缩略图、描述、特征与分析结果，不能撤销。`
})
const descriptionDirty = computed(() => (state.descriptionDraft || '') !== (state.detail?.description || ''))
async function onToggleDescriptionLock(checked: boolean): Promise<void> {
  try {
    await toggleDescriptionLock(checked)
  } catch (error: any) {
    notify({ title: '更新描述锁定失败', message: ipcErrorMessage(error, '未知错误'), kind: 'error' })
  }
}
async function onToggleCoverLock(checked: boolean): Promise<void> {
  if (!detailIsScript.value || detailAnalyzing.value) return
  try {
    await toggleCoverLock(checked)
  } catch (error: any) {
    notify({ title: '更新封面锁定失败', message: ipcErrorMessage(error, '未知错误'), kind: 'error' })
  }
}
async function saveDescriptionNow(): Promise<void> {
  try {
    await saveDescription()
    notify({ title: '描述已保存', kind: 'success', surface: 'toast' })
  } catch (error: any) {
    notify({ title: '保存描述失败', message: ipcErrorMessage(error, '未知错误'), kind: 'error' })
  }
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
      notify({ title: '图片已替换', message: '技术属性已更新，可重新分析描述与特征', kind: 'success', surface: 'toast' })
    }
  } catch (e: any) {
    notify({ title: '替换失败', message: e?.message || '未知错误', kind: 'error' })
  } finally { replacingImage.value = false }
}
const settingCover = ref(false)
async function setAssetCover(): Promise<void> {
  const id = state.detail?.id
  if (id == null || state.detail?.kind !== 'text' || state.detail?.coverLocked || settingCover.value) return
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
  if (id == null || state.detail?.kind !== 'text' || state.detail?.coverLocked || settingCover.value) return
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
  if (state.importing) return
  state.importing = true
  try {
    const paths = await api.libraryImportPick('scene')
    if (!paths?.length) return
    const res = await api.libraryImport({ target: 'scene', files: paths })
    await refreshLibraryAfterImport()
    notifyImport(res)
    if (res.ids?.length) await select(res.ids[0])
  } catch (error: any) {
    notify({ title: '导入失败', message: error?.message || '未知错误', kind: 'error' })
  } finally {
    state.importing = false
  }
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
  document.addEventListener('keydown', onKey)
  window.addEventListener('keydown', onPreviewKey, true)
  window.addEventListener('individuals:changed', refreshIndividualsEvent)
  await nextTick()
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey)
  window.removeEventListener('keydown', onPreviewKey, true)
  window.removeEventListener('individuals:changed', refreshIndividualsEvent)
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
          <UiMenu :items="importMenuItems" align="end" content-class="import-menu" @select="onImportMenu">
            <template #trigger>
              <button class="btn primary lib-import-btn" :disabled="!state.library || state.importing || creatingIndividual" title="导入素材">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v7M5.2 6.7 8 9.5l2.8-2.8M3 13h10"/></svg>
                导入素材
              </button>
            </template>
          </UiMenu>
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
            <button class="lib-tool-btn" :class="{ on: filterCount > 0 }" title="技术属性筛选">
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
            <template v-if="techFilters.length">
              <div class="lf-title">技术属性</div>
              <div class="lf-grid">
                <FilterSelect v-for="g in techFilters" :key="g.key" :group="g" :model-value="state.selections[g.key] || null"
                  @update:model-value="v => setFilter(g.key, v)" />
              </div>
            </template>
          </div>
        </UiPopover>
        </div>
      </div>

      <div class="lib-split" :style="{ '--dock-width': dockWidth + 'px' }">
      <div class="lib-col">
      <div v-show="!materialDetailOpen" class="lib-main">
      <section class="center" @dragover.stop.prevent="onDragOver" @dragleave="onDragLeave" @drop.stop.prevent="onDrop">
        <AllMaterialsGrid :category="state.libraryCategory" :selected-individual-id="selectedIndividualId" @open-individual="openMaterialIndividual" @card-menu="onCardMenu" />

        <div v-if="dragActive" class="drop-hint">
          <div><b>松开导入</b><span>文件或文件夹将复制到当前素材库</span></div>
        </div>
      </section>
      </div>

      <section v-if="materialDetailOpen" class="asset-page">
        <header class="asset-head">
          <button class="asset-back" title="回到全部素材" @click="closeMaterialDetail">
            <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M6.4 2 3.4 5l3 3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
            全部素材
          </button>
          <span v-if="headerType" class="asset-type" :title="headerTypeLabel">
            <svg v-if="headerType === 'script'" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M9 11h6M9 15h6" /></svg>
            <svg v-else-if="headerType === 'prop'" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 4 7v10l8 4 8-4V7l-8-4z" /><path d="M4 7l8 4 8-4M12 11v10" /></svg>
            <svg v-else-if="headerType === 'individual'" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.2" r="3.6" /><path d="M5.3 20.2c.7-3.8 3.4-5.9 6.7-5.9s6 2.1 6.7 5.9" /></svg>
            <svg v-else viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2" /><circle cx="8.2" cy="9.5" r="1.6" /><path d="M4 17l5-4.5 3.5 3 3-2.6L20 18" /></svg>
          </span>
          <div class="asset-head-main">
            <input
              v-if="headerNameEditing"
              ref="headerNameInput"
              v-model="headerNameDraft"
              class="ui-field asset-name-input"
              maxlength="120"
              :disabled="headerNameSaving"
              @keydown.enter.prevent="saveHeaderRename"
              @keydown.esc.prevent="cancelHeaderRename"
              @blur="saveHeaderRename"
            />
            <h2 v-else :title="headerTitleText" class="asset-name-view" @click="startHeaderRename">
              <span>{{ middleName(headerTitleText, 48) }}</span>
              <svg class="asset-name-pencil" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 2.5l2 2L5 13H3v-2z" /><path d="M10 4l2 2" /></svg>
            </h2>
            <p v-if="headerSubtitle">{{ headerSubtitle }}</p>
          </div>
          <div v-if="headerMenuItems.length" class="asset-head-actions">
            <UiMenu :items="headerMenuItems" align="end" content-class="detail-more-menu" @select="onHeaderMenu">
              <template #trigger><button class="asset-toolbtn" title="更多操作" aria-label="更多操作"><UiIcon name="more" /></button></template>
            </UiMenu>
          </div>
        </header>
        <template v-if="selectedIndividualId != null">
          <IndividualView ref="individualDetailRef" detail-only class="asset-individual" :target-id="selectedIndividualId" @meta="individualMeta = $event" @close="closeMaterialIndividual" />
        </template>
        <template v-else>
          <div v-if="!state.detail" class="asset-loading">正在读取素材…</div>
          <div v-else class="asset-body">
            <div class="asset-top">
            <section class="asset-stage">
              <div v-if="state.detail.kind === 'text'" class="asset-cover-preview" :class="{ empty: !state.detail.coverUrl }">
                <img v-if="state.detail.coverUrl" :src="state.detail.coverUrl" alt="" />
                <div v-else class="asset-cover-empty">暂无封面</div>
              </div>
              <div v-else class="asset-stage-frame">
                <div v-if="state.detail.url" class="asset-stage-media">
                  <img :src="state.detail.url" alt="" @click="openAssetLightbox(state.detail.id)" />
                </div>
                <div v-else class="asset-stage-empty">{{ glyph(state.detail) }}</div>
              </div>

              <div class="asset-toolbar">
                <button class="asset-tool" :disabled="detailAnalyzing || replacingImage || detailAllLocked" :title="detailAnalysisTitle" @click="requestDetailAnalysis">
                  <UiIcon name="sparkle" />
                  <span>{{ detailAnalysisLabel }}</span>
                </button>
                <span class="asset-tool-sep"></span>
                <template v-if="state.detail.kind === 'text'">
                  <button class="asset-tool" :disabled="settingCover || detailAnalyzing || state.detail.coverLocked" :title="state.detail.coverLocked ? coverLockTitle : ''" @click="setAssetCover">
                    <UiIcon :name="state.detail.coverUrl ? 'replace' : 'add'" />
                    <span>{{ state.detail.coverUrl ? '更换封面' : '添加封面' }}</span>
                  </button>
                  <button v-if="state.detail.coverUrl || state.detail.hasCover" class="asset-tool" :disabled="settingCover || detailAnalyzing || state.detail.coverLocked" :title="state.detail.coverLocked ? coverLockTitle : ''" @click="clearAssetCover">
                    <UiIcon name="delete" />
                    <span>移除封面</span>
                  </button>
                  <LockToggle :locked="state.detail.coverLocked" :disabled="detailAnalyzing || settingCover" :title="coverLockTitle" @toggle="onToggleCoverLock(!state.detail.coverLocked)" />
                  <button class="asset-tool" @click="copyText(state.detail.id)">
                    <UiIcon name="copy" />
                    <span>复制文本</span>
                  </button>
                </template>
                <template v-else>
                  <button class="asset-tool" :disabled="replacingImage || detailAnalyzing" @click="replaceAssetImage">
                    <UiIcon name="replace" />
                    <span>替换</span>
                  </button>
                  <button class="asset-tool" :disabled="detailAnalyzing" @click="addAssetImage">
                    <UiIcon name="add" />
                    <span>新增</span>
                  </button>
                </template>
                <span class="asset-tool-sep"></span>
                <button class="asset-tool danger" :disabled="detailAnalyzing" @click="deleteAssetOpen = true">
                  <UiIcon name="delete" />
                  <span>删除</span>
                </button>
              </div>
            </section>

            <aside class="asset-side">
              <template v-if="detailIsScript">
                <div v-if="state.detail.text === null" class="asset-script-empty">剧本文件不存在或无法读取</div>
                <textarea
                  v-else
                  v-model="scriptDraft"
                  class="asset-script-view"
                  spellcheck="false"
                  aria-label="剧本正文"
                  placeholder="输入剧本正文…"
                  :disabled="detailAnalyzing || scriptSaving"
                  @keydown.ctrl.enter.prevent="saveScriptNow"
                  @keydown.esc.prevent="resetScriptDraft"
                ></textarea>
                <div v-if="scriptDirty" class="asset-script-foot">
                  <button class="mini primary" :disabled="detailAnalyzing || scriptSaving" @click="saveScriptNow">{{ scriptSaving ? '保存中…' : '保存正文' }}</button>
                </div>
              </template>
              <template v-else>
                <div class="asset-side-head">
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
              </template>
            </aside>
            </div>

            <aside class="asset-panel asset-info">
              <section class="asset-sec asset-sec-desc">
                <div class="asset-sec-head">
                  <b>描述</b>
                  <span class="asset-sec-actions">
                    <LockToggle :locked="state.detail.descriptionLocked" :disabled="detailAnalyzing" title="锁定后重新分析跳过描述，文本只读；解锁后可编辑，也可能被分析覆盖" @toggle="onToggleDescriptionLock(!state.detail.descriptionLocked)" />
                  </span>
                </div>
                <textarea v-if="!state.detail.descriptionLocked" v-model="state.descriptionDraft" class="asset-description-text" rows="5" placeholder="可手动填写；重新分析时 AI 会覆盖" :disabled="detailAnalyzing"></textarea>
                <p v-else class="asset-description-text readonly">{{ state.detail.description || '—' }}</p>
                <div v-if="!state.detail.descriptionLocked && descriptionDirty" class="asset-sec-foot">
                  <button class="mini primary" :disabled="detailAnalyzing" @click="saveDescriptionNow">保存描述</button>
                </div>
              </section>

              <section class="asset-sec asset-sec-traits">
                <div class="asset-sec-head">
                  <b>特征</b>
                  <span class="asset-sec-actions">
                    <button v-if="!state.detail.traitsLocked && traitsDirty" class="mini primary" :disabled="detailAnalyzing" @click="saveTraitsNow">保存特征</button>
                    <LockToggle :locked="state.detail.traitsLocked" :disabled="detailAnalyzing" title="锁定后重新分析跳过特征，特征只读；解锁后可编辑" @toggle="onToggleTraitsLock(!state.detail.traitsLocked)" />
                  </span>
                </div>
                <div v-if="state.detail.traitsLocked" class="asset-traits-readonly">
                  <div v-for="(trait, index) in state.detail.traits" :key="index" class="asset-trait-value">
                    <span>{{ trait.key }}</span><b>{{ trait.value || '—' }}</b>
                  </div>
                  <div v-if="!state.detail.traits.length" class="hint-text">尚未填写特征</div>
                </div>
                <div v-else class="asset-traits">
                  <div v-for="(trait, index) in traitsDraft" :key="index" class="asset-trait-row">
                    <input v-model="trait.key" placeholder="名称" aria-label="特征名称" :disabled="detailAnalyzing" />
                    <input v-model="trait.value" placeholder="内容" aria-label="特征内容" :disabled="detailAnalyzing" />
                    <button class="asset-trait-rm" type="button" title="删除特征" aria-label="删除特征" :disabled="detailAnalyzing" @click="removeTraitRow(index)">×</button>
                  </div>
                  <div v-if="!traitsDraft.length" class="hint-text">尚未填写特征；可手动添加，或点“一键分析”提炼</div>
                  <button class="mini asset-traits-add" type="button" :disabled="detailAnalyzing" @click="addTrait">＋ 添加特征</button>
                </div>
              </section>

              <section v-if="techRows.length" class="asset-sec asset-sec-tech">
                <div class="asset-sec-head"><b>技术属性</b></div>
                <dl class="asset-tech">
                  <div v-for="[k, v] in techRows" :key="k" class="asset-tech-row" :class="{ wide: k === '导入时间' }">
                    <dt>{{ k }}</dt><dd>{{ v }}</dd>
                  </div>
                </dl>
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
    <UiDialog :open="!!assetCurrent" title="场景预览" content-class="lightbox-dialog" overlay-class="lightbox-mask" hide-header @update:open="value => { if (!value) assetLightbox = null }">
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
        <img :src="logo" alt="梗视频" />
        <h1>梗视频</h1>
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

    <UiDialog :open="!!deleteCardTarget" :title="deleteCardTitle" :description="deleteCardDescription" content-class="dialog" @update:open="value => { if (!value) deleteCardTarget = null }">
      <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="deleteCardTarget = null">取消</button><button class="btn danger-solid" @click="confirmDeleteCard">删除</button></div></div>
    </UiDialog>

    <UiDialog :open="analysisConfirmOpen" title="重新分析" :description="analysisConfirmDescription" content-class="dialog" @update:open="value => analysisConfirmOpen = value">
      <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="analysisConfirmOpen = false">取消</button><button class="btn primary" :disabled="analysisStarting" @click="runDetailAnalysis">重新分析</button></div></div>
    </UiDialog>

    <UiDialog :open="!!convertTarget && !!convertSource" :title="`转为${convertTargetLabel}`" :description="convertDescription" content-class="dialog" @update:open="value => { if (!value) { convertTarget = null; convertSource = null } }">
      <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="convertTarget = null; convertSource = null">取消</button><button class="btn primary" :disabled="convertingAsset" @click="confirmConvert">{{ convertingAsset ? '转换中…' : `转为${convertTargetLabel}` }}</button></div></div>
    </UiDialog>

    <UiDialog :open="!!individualImportChoice" :title="individualImportChoice?.target === 'prop' ? '导入多张道具图片' : '导入多张个体图片'" :description="individualImportChoice ? `将导入 ${individualImportChoice.files.length} 张图片。合并为一个${individualImportChoice.target === 'prop' ? '道具' : '个体'}，或每张各建一个。` : ''" content-class="dialog" @update:open="value => { if (!value) individualImportChoice = null }">
      <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="individualImportChoice && runIndividualImport(individualImportChoice.files, individualImportChoice.target, true)">每张各建一个</button><button class="btn primary" @click="individualImportChoice && runIndividualImport(individualImportChoice.files, individualImportChoice.target)">合并为一个</button></div></div>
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
.toast{position:fixed;left:50%;top:9px;transform:translateX(-50%);z-index:89;pointer-events:none;background:var(--card);border:1px solid var(--line-strong);border-left:2px solid var(--info);border-radius:8px;box-shadow:var(--shadow-2);padding:6px 12px;font-size:12px;color:var(--sub);max-width:min(420px,calc(100vw - 200px));overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.toast-enter-active{transition:opacity .16s ease,transform .18s cubic-bezier(.2,0,0,1)}
.toast-leave-active{transition:opacity .14s ease,transform .14s ease}
.toast-enter-from,.toast-leave-to{opacity:0;transform:translate(-50%,-8px)}
.toast.success{border-left-color:var(--success);background:var(--success-soft);color:var(--success)}
.toast.warning{border-left-color:var(--warning);background:var(--warning-soft);color:var(--warning)}
.toast.error{border-left-color:var(--danger);background:var(--danger-soft);color:var(--danger)}
.toast.info{border-left-color:var(--info);background:var(--info-soft);color:var(--info)}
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
