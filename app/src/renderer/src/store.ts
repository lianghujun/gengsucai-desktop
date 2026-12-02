import { reactive } from 'vue'
import { DEFAULT_REQUIRED_GROUPS, DEFAULT_TAG_THRESHOLD, DEFAULT_ANALYSIS_OPTIONS, DEFAULT_INFERENCE_OPTIONS, DEFAULT_PROMPT_EXTRAS, DEFAULT_GENERATION_PROMPTS, DEFAULT_NOTIFICATION_PREFS } from '../../shared/types'
import type {
  AnalysisBundle, AnalysisEvent, AssetDetail, AssetItem, AssetItem as Item, BootstrapState, ComponentsReport,
  DownloadState, FilterOption, ImportResult, LibraryInfo, QualityTier, QueryReq, SettingsState, SortKey, ThemeMode, TypeTab, ShotRow
} from '../../shared/types'

export type NoticeKind = 'success' | 'error' | 'warning' | 'info'

export interface AppNotice {
  id: number
  title: string
  message: string
  kind: NoticeKind
  createdAt: number
  read: boolean
}

export interface NotifyInput {
  title: string
  message?: string
  kind?: NoticeKind
  toast?: string
}

export interface AppState {
  ready: boolean
  view: 'library' | 'settings' | 'individuals'
  settingsOrigin: 'library' | 'individuals'
  theme: 'light' | 'dark'
  settings: SettingsState
  library: LibraryInfo | null
  filters: FilterOption[]
  typeTab: TypeTab
  selections: Record<string, string>
  sort: SortKey
  mode: 'grid' | 'list'
  page: number
  pageSize: number
  total: number
  items: AssetItem[]
  selectedId: number | null
  detail: AssetDetail | null
  showAllMeta: boolean
  importing: boolean
  closeDialog: boolean
  settingsSection: 'appearance' | 'behavior' | 'keys' | 'storage' | 'generation' | 'analysis' | 'params' | 'inference' | 'prompts' | 'notifications' | 'about'
  settingsQuery: string
  keyword: string
  individualKeyword: string
  maximized: boolean
  busy: boolean
  analysisOpen: boolean
  analysis: AnalysisBundle | null
  analysisEvents: Record<number, AnalysisEvent>
  components: ComponentsReport | null
  downloads: DownloadState[]
  summaryDraft: string
  notifications: AppNotice[]
  toast: string
  toastKind: NoticeKind
  generationProgress: { width: string; tip: string; individualId: number | null } | null
  individualAnalyzeProgress: { width: string; tip: string; individualId: number | null } | null
  tasks: any[]
  importBatchIds: number[]
}

function defaultSettings(): SettingsState {
  return {
    themeMode: 'light', closeMode: 'ask', lastLibrary: null,
    ffmpegDir: null, engineDir: null, modelDir: null, extraDirs: [], serviceUrl: null,
    ffmpegPath: null, llamaPath: null, modelPath: null, mmprojPath: null,
    whisperPath: null, asrModelPath: null,
    comfyDir: null, comfyPython: null, comfyPort: 8188, comfyAutoStart: true, comfyAutoDetect: true, comfyIdleMinutes: 1,
    autoAnalyze: true, quality: 'standard',
    requiredGroups: [...DEFAULT_REQUIRED_GROUPS], tagThreshold: DEFAULT_TAG_THRESHOLD,
    filterOrder: [], analysisOptions: { ...DEFAULT_ANALYSIS_OPTIONS },
    inference: { ...DEFAULT_INFERENCE_OPTIONS }, promptExtras: { ...DEFAULT_PROMPT_EXTRAS },
    generationPrompts: { ...DEFAULT_GENERATION_PROMPTS },
    notifications: { ...DEFAULT_NOTIFICATION_PREFS }
  }
}

const NOTICE_KEY = 'gengsucai.notices.v1'

function loadNotices(): AppNotice[] {
  try {
    const raw = JSON.parse(localStorage.getItem(NOTICE_KEY) || '[]')
    if (!Array.isArray(raw)) return []
    const cutoff = Date.now() - 7 * 86400000
    return raw.filter((n: any) =>
      n && Number.isFinite(n.id) && Number.isFinite(n.createdAt) && n.createdAt >= cutoff &&
      typeof n.title === 'string' && typeof n.message === 'string'
    ).slice(0, 100)
  } catch {
    return []
  }
}

function persistNotices(): void {
  try { localStorage.setItem(NOTICE_KEY, JSON.stringify(state.notifications)) } catch {}
}

export const state = reactive<AppState>({
  ready: false,
  view: 'library',
  settingsOrigin: 'library',
  theme: 'light',
  settings: defaultSettings(),
  library: null,
  filters: [],
  typeTab: '全部',
  selections: {},
  sort: 'default',
  mode: 'grid',
  page: 1,
  pageSize: 12,
  total: 0,
  items: [],
  selectedId: null,
  detail: null,
  showAllMeta: false,
  importing: false,
  closeDialog: false,
  settingsSection: 'appearance',
  settingsQuery: '',
  keyword: '',
  individualKeyword: '',
  maximized: false,
  busy: false,
  analysisOpen: false,
  analysis: null,
  analysisEvents: {},
  components: null,
  downloads: [],
  summaryDraft: '',
  notifications: loadNotices(),
  toast: '',
  toastKind: 'info',
  generationProgress: null,
  individualAnalyzeProgress: null,
  tasks: [],
  importBatchIds: []
})

let noticeSeq = state.notifications.reduce((m, n) => Math.max(m, n.id), 0)
let toastTimer: number | undefined
let audioCtx: AudioContext | null = null

function playNoticeSound(): void {
  try {
    audioCtx = audioCtx || new AudioContext()
    const ctx = audioCtx
    const t = ctx.currentTime
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(880, t)
    osc.frequency.exponentialRampToValueAtTime(1320, t + 0.09)
    gain.gain.setValueAtTime(0.0001, t)
    gain.gain.exponentialRampToValueAtTime(0.08, t + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16)
    osc.connect(gain).connect(ctx.destination)
    osc.start(t)
    osc.stop(t + 0.18)
  } catch {}
}

export function notify(input: NotifyInput): void {
  const notice: AppNotice = {
    id: ++noticeSeq,
    title: input.title,
    message: input.message || '',
    kind: input.kind || 'info',
    createdAt: Date.now(),
    read: false
  }
  state.notifications.unshift(notice)
  if (state.notifications.length > 100) state.notifications.length = 100
  persistNotices()
  state.toast = input.toast || input.message || input.title
  state.toastKind = input.kind || 'info'
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => { state.toast = '' }, 3200)
  const prefs = state.settings.notifications || DEFAULT_NOTIFICATION_PREFS
  if (prefs.sound && document.hasFocus()) playNoticeSound()
  void window.api.systemNotify({ title: input.title, body: input.message || '' }).catch(() => false)
}

export async function cancelGeneration(): Promise<void> {
  try { await window.api.generationCancel() } catch (e: any) {
    notify({ title: '取消失败', message: e?.message || '未知错误', kind: 'error' })
  }
}

export function markNotificationsRead(): void {
  for (const n of state.notifications) n.read = true
  persistNotices()
}

export function markNotificationRead(id: number): void {
  const n = state.notifications.find(x => x.id === id)
  if (n) { n.read = true; persistNotices() }
}

export function deleteNotification(id: number): void {
  state.notifications = state.notifications.filter(n => n.id !== id)
  persistNotices()
}

export function clearNotifications(): void {
  state.notifications = []
  persistNotices()
}

function applyTheme(theme: 'light' | 'dark'): void {
  state.theme = theme
  document.documentElement.dataset.theme = theme
}

export async function bootstrap(): Promise<void> {
  const b: BootstrapState = await window.api.bootstrap()
  state.settings = b.settings
  state.library = b.library
  state.filters = b.filters
  applyTheme(b.theme)
  if (b.library) {
    state.page = 1
    await load()
  }
  state.ready = true
}

export async function openLibrary(mode: 'create' | 'open'): Promise<void> {
  const info = await window.api.pickLibrary(mode)
  if (!info) return
  state.library = info
  const b = await window.api.bootstrap()
  state.filters = b.filters
  state.selections = {}
  state.typeTab = '全部'
  state.sort = 'default'
  state.page = 1
  state.selectedId = null
  state.detail = null
  await load()
}

export async function load(): Promise<void> {
  if (!state.library) { state.items = []; state.total = 0; return }
  state.busy = true
  const req: QueryReq = {
    type: state.typeTab,
    filters: Object.entries(state.selections).map(([key, value]) => ({ key, value })),
    keyword: state.keyword,
    sort: state.sort,
    page: state.page,
    pageSize: state.pageSize
  }
  try {
    const res = await window.api.query(req)
    state.total = res.total
    state.items = res.items
    const pages = Math.max(1, Math.ceil(res.total / state.pageSize))
    if (state.page > pages) { state.page = pages; await load(); return }
    const keep = state.selectedId && res.items.some(i => i.id === state.selectedId)
    if (!keep) {
      state.selectedId = res.items.length ? res.items[0].id : null
      state.detail = null
    }
    if (state.selectedId) await loadDetail(state.selectedId)
  } finally {
    state.busy = false
  }
  void probeVideos(state.items)
}

export async function loadDetail(id: number): Promise<void> {
  state.selectedId = id
  state.showAllMeta = false
  state.detail = await window.api.detail(id)
  state.summaryDraft = state.detail?.aiSummary || state.detail?.note || ''
  if (state.detail?.kind === 'video') {
    state.analysis = await window.api.getAnalysis(id)
    if (state.analysis) {
      state.detail.aiSummary = state.analysis.aiSummary
      state.detail.aiSummaryLocked = state.analysis.aiSummaryLocked
      state.detail.shotCount = state.analysis.shots.length
      if (state.analysis.run) state.detail.analysisStatus = state.analysis.run.status
    }
  } else {
    state.analysis = null
  }
}

export async function select(id: number): Promise<void> {
  if (state.selectedId === id) return
  await loadDetail(id)
}

export async function deleteAsset(id: number): Promise<boolean> {
  const target = state.detail?.id === id ? state.detail : state.items.find(item => item.id === id)
  const label = target?.title || target?.name || `素材 ${id}`
  try {
    await window.api.deleteAsset(id)
    if (state.selectedId === id) {
      state.selectedId = null
      state.detail = null
      state.analysis = null
      state.analysisOpen = false
      state.summaryDraft = ''
    }
    delete state.analysisEvents[id]
    state.importBatchIds = state.importBatchIds.filter(assetId => assetId !== id)
    await load()
    notify({ title: '素材已删除', message: label, kind: 'success' })
    return true
  } catch (e: any) {
    notify({ title: '删除素材失败', message: e?.message || '未知错误', kind: 'error' })
    return false
  }
}

export function setType(t: TypeTab): void {
  state.typeTab = t
  state.page = 1
  void load()
}

let kwTimer = 0
export function setKeyword(k: string): void {
  state.keyword = k
  window.clearTimeout(kwTimer)
  kwTimer = window.setTimeout(() => {
    state.page = 1
    void load()
  }, 250)
}

export function setFilter(key: string, value: string | null): void {
  if (!value) delete state.selections[key]
  else state.selections[key] = value
  state.page = 1
  void load()
}

export function setSort(s: SortKey): void {
  state.sort = s
  state.page = 1
  void load()
}

export function setMode(m: 'grid' | 'list'): void {
  state.mode = m
}

export async function setPage(p: number): Promise<void> {
  state.page = p
  await load()
}

export async function setPageSize(n: number): Promise<void> {
  if (n === state.pageSize) return
  state.pageSize = n
  state.page = 1
  await load()
}

export async function importAssets(): Promise<ImportResult | null> {
  if (!state.library) return null
  state.importing = true
  try {
    const res = await window.api.importFiles()
    if (res && res.imported > 0) {
      if (state.settings.autoAnalyze && res.ids?.length) state.importBatchIds = [...res.ids]
      state.page = 1
      await load()
    }
    return res
  } finally {
    state.importing = false
  }
}

export async function importPaths(paths: string[]): Promise<ImportResult | null> {
  if (!state.library || !paths.length) return null
  state.importing = true
  try {
    const res = await window.api.importPaths(paths)
    if (res && res.imported > 0) {
      if (state.settings.autoAnalyze && res.ids?.length) state.importBatchIds = [...res.ids]
      state.page = 1
      await load()
    }
    return res
  } finally {
    state.importing = false
  }
}

let probing = false
export async function probeVideos(items: Item[]): Promise<void> {
  if (probing) return
  const targets = items.filter(i => i.kind === 'video' && i.url && !i.durationMs).slice(0, 6)
  if (!targets.length) return
  probing = true
  try {
    let changed = false
    for (const it of targets) {
      const meta = await probeOne(it)
      if (meta) {
        const ok = await window.api.probe({ id: it.id, ...meta })
        if (ok) changed = true
      }
    }
    if (changed) await load()
  } finally {
    probing = false
  }
}

function probeOne(it: Item): Promise<{ durationMs: number | null; width: number | null; height: number | null; poster: string | null } | null> {
  return new Promise(resolve => {
    const v = document.createElement('video')
    v.preload = 'metadata'
    v.muted = true
    v.crossOrigin = 'anonymous'
    v.src = it.url as string
    const done = (val: any) => { try { v.remove() } catch {} ; resolve(val) }
    const timer = setTimeout(() => done(null), 4000)
    v.onerror = () => { clearTimeout(timer); done(null) }
    v.onloadedmetadata = () => {
      const durationMs = Number.isFinite(v.duration) ? Math.round(v.duration * 1000) : null
      const w = v.videoWidth || null
      const h = v.videoHeight || null
      const target = Math.min(1, (v.duration || 2) / 2)
      v.onseeked = () => {
        let poster: string | null = null
        try {
          const canvas = document.createElement('canvas')
          const ratio = w && h ? w / h : 16 / 9
          canvas.width = 512
          canvas.height = Math.max(1, Math.round(512 / ratio))
          const ctx = canvas.getContext('2d')
          if (ctx) { ctx.drawImage(v, 0, 0, canvas.width, canvas.height); poster = canvas.toDataURL('image/jpeg', 0.82) }
        } catch {}
        clearTimeout(timer)
        done({ durationMs, width: w, height: h, poster })
      }
      try { v.currentTime = target } catch { clearTimeout(timer); done({ durationMs, width: w, height: h, poster: null }) }
    }
  })
}

export async function setThemeMode(mode: ThemeMode): Promise<void> {
  const res = await window.api.setTheme(mode)
  state.settings.themeMode = mode
  applyTheme(res.theme)
}

export async function toggleTheme(): Promise<void> {
  await setThemeMode(state.theme === 'dark' ? 'light' : 'dark')
}

export async function setCloseMode(mode: SettingsState['closeMode']): Promise<void> {
  await window.api.setSetting('closeMode', mode)
  state.settings.closeMode = mode
}

export async function reveal(id: number): Promise<void> { await window.api.reveal(id) }
export async function copyPath(id: number): Promise<void> { await window.api.copyPath(id) }
export async function copyText(id: number): Promise<void> { await window.api.copyText(id) }

export async function addTag(group: string, value: string): Promise<void> {
  if (!state.selectedId) return
  await window.api.addTag(state.selectedId, group, value)
  await load()
}
export async function removeTag(group: string, value: string): Promise<void> {
  if (!state.selectedId) return
  await window.api.removeTag(state.selectedId, group, value)
  await load()
}

export function groupName(key: string): string {
  return state.filters.find(f => f.key === key)?.name || key
}

export function metaRows(detail: AssetDetail | null): { key: string; name: string; values: string[] }[] {
  if (!detail) return []
  return state.filters
    .filter(f => f.kind === 'tag')
    .map(f => ({ key: f.key, name: f.name, values: detail.tags.filter(t => t.group === f.key).map(t => t.name) }))
    .filter(r => r.values.length)
}

export function defaultMetaKeys(kind: 'image' | 'video' | 'text'): string[] {
  return kind === 'text'
    ? ['emotion', 'theme', 'narrative']
    : ['subject', 'emotion', 'camera_size', 'style', 'color_hue', 'time_of_day']
}

const analysisNotified = new Set<number>()

export async function initEvents(): Promise<void> {
  window.api.onCloseRequest(() => { state.closeDialog = true })
  window.api.onTheme(t => applyTheme(t))
  window.api.onWindowState(s => { state.maximized = s.maximized })
  window.api.onLibraryChanged(info => {
    if (info) state.library = info as LibraryInfo
    state.analysis = null
    state.analysisOpen = false
    state.analysisEvents = {}
    state.importBatchIds = []
  })
  window.api.onSettingsChanged((s: SettingsState) => { state.settings = s })
  window.api.onTasksChanged((tasks: unknown) => { state.tasks = Array.isArray(tasks) ? tasks : [] })
  void window.api.tasksList().then((tasks: unknown) => { state.tasks = Array.isArray(tasks) ? tasks : [] }).catch(() => {})
  let refreshTimer = 0
  let downloadsSettled = false
  window.api.onDownloadChanged((states: DownloadState[]) => {
    const hadDone = state.downloads.some(d => d.status === 'done')
    const prev = new Map(state.downloads.map(d => [d.id, d.status]))
    state.downloads = states
    if (downloadsSettled) {
      for (const d of states) {
        if (d.status === 'done' && prev.get(d.id) !== 'done') notify({ title: '组件已就绪', message: d.label, kind: 'success' })
        else if (d.status === 'error' && prev.get(d.id) === 'downloading') notify({ title: '组件下载失败', message: `${d.label}${d.error ? '：' + d.error : ''}`, kind: 'error' })
      }
      if (!hadDone && states.some(d => d.status === 'done')) {
        window.clearTimeout(refreshTimer)
        refreshTimer = window.setTimeout(() => { void loadComponents() }, 800)
      }
    }
    downloadsSettled = true
  })
  let genClearTimer = 0
  let genStarted = false
  window.api.onGenerationProgress((p: any) => {
    if (genClearTimer) { window.clearTimeout(genClearTimer); genClearTimer = 0 }
    const labels: Record<string, string> = { head: '头部', front: '正面', back: '背面', side: '侧面' }
    const personName = String(p?.individualName || '').trim()
    const personId = Number.isFinite(Number(p?.individualId)) && p?.individualId != null ? Number(p.individualId) : null
    const total = Math.max(1, Number(p?.total) || 1)
    const done = Math.max(0, Number(p?.done) || 0)
    const slot = p?.slot ? (labels[p.slot] || p.slot) : ''
    let frac = 0
    let tip = ''
    if (p?.stage === 'start') { frac = 0.01; tip = '启动 ComfyUI…' }
    else if (p?.stage === 'prepare') { frac = 0.03; tip = p.message || '准备参考图' }
    else if (p?.stage === 'upload') { frac = 0.05 + 0.1 * (done / Math.max(1, total)); tip = p.message || '上传参考图' }
    else if (p?.stage === 'queue') { frac = done / total; tip = `${slot} · 排队` }
    else if (p?.stage === 'sampling') {
      const max = Math.max(1, Number(p?.max) || 8)
      frac = (done + Math.min(1, (Number(p?.value) || 0) / max)) / total
      tip = `${slot} · 采样 ${Number(p?.value) || 0}/${max}`
    }
    else if (p?.stage === 'download') { frac = (done + 0.92) / total; tip = p.message || `${slot} · 下载` }
    else if (p?.stage === 'save') { frac = (done + 0.97) / total; tip = p.message || `${slot} · 写入` }
    else if (p?.stage === 'done') { frac = 1; tip = '生成完成' }
    if (!genStarted && p?.stage && p.stage !== 'done') {
      genStarted = true
      notify({ title: '开始生成视图', message: `${personName ? personName + ' · ' : ''}共 ${total} 个视图`, kind: 'info' })
    }
    state.generationProgress = {
      width: Math.max(2, Math.min(100, Math.round(frac * 100))) + '%',
      tip: personName && tip !== '生成完成' ? `${personName} · ${tip}` : tip,
      individualId: personId
    }
    if (p?.stage === 'done') {
      genStarted = false
      genClearTimer = window.setTimeout(() => { state.generationProgress = null }, 1500)
    }
  })
  let individualAnalyzeTimer = 0
  window.api.onIndividualAnalyzeProgress((p: any) => {
    if (individualAnalyzeTimer) { window.clearTimeout(individualAnalyzeTimer); individualAnalyzeTimer = 0 }
    const total = Math.max(1, Number(p?.total) || 1)
    const done = Math.min(total, Math.max(0, Number(p?.done) || 0))
    const name = String(p?.name || '个体').trim()
    const file = String(p?.file || '').trim()
    let tip = `${name} · 解析中`
    let frac = 0.02
    if (p?.stage === 'load') {
      tip = `${name} · 加载视觉模型`
    } else if (p?.stage === 'analyze') {
      frac = Math.max(0.02, Math.min(1, done / total))
      tip = `${name} · 解析 ${Math.min(total, done + 1)}/${total}${file ? ' · ' + file : ''}`
    } else if (p?.stage === 'done') {
      frac = 1
      tip = `${name} · 解析完成`
    }
    state.individualAnalyzeProgress = {
      width: Math.max(2, Math.min(100, Math.round(frac * 100))) + '%',
      tip,
      individualId: p?.id != null ? Number(p.id) : null
    }
    individualAnalyzeTimer = window.setTimeout(() => {
      state.individualAnalyzeProgress = null
      individualAnalyzeTimer = 0
    }, p?.stage === 'done' ? 1800 : 60_000)
  })
  window.api.onAnalysisEvent((ev: AnalysisEvent) => {
    state.analysisEvents[ev.assetId] = ev
    const item = state.items.find(i => i.id === ev.assetId)
    if (item) item.analysisStatus = ev.status
    if (ev.status === 'running' || ev.status === 'pending') analysisNotified.delete(ev.assetId)
    if ((ev.status === 'done' || ev.status === 'partial' || ev.status === 'failed') && !analysisNotified.has(ev.assetId)) {
      analysisNotified.add(ev.assetId)
      const name = item?.title || item?.name || `素材 ${ev.assetId}`
      if (ev.status === 'done') notify({ title: '分析完成', message: name, kind: 'success' })
      else if (ev.status === 'partial') notify({ title: '分析部分完成', message: `${name}${ev.error ? '：' + ev.error : ''}`, kind: 'warning' })
      else notify({ title: '分析失败', message: `${name}${ev.error ? '：' + ev.error : ''}`, kind: 'error' })
    }
    if (state.selectedId === ev.assetId) {
      const d = state.detail
      if (d) d.analysisStatus = ev.status
      if (ev.status === 'done' || ev.status === 'partial' || ev.status === 'failed') {
        void load().then(() => {
          if (state.analysisOpen) void refreshAnalysis(ev.assetId)
        })
      }
    }
  })
}

export async function updateSettings(patch: Partial<SettingsState>): Promise<void> {
  state.settings = await window.api.updateSettings(patch)
}

export async function loadComponents(): Promise<void> {
  const report = await window.api.scanComponents()
  state.components = report
}

export async function refreshDownloads(): Promise<void> {
  state.downloads = await window.api.downloadCatalog()
}

export async function downloadComponent(id: string): Promise<void> {
  state.downloads = await window.api.downloadComponent(id)
}

export async function openScreenplay(id: number): Promise<void> {
  state.analysisOpen = true
  await refreshAnalysis(id)
}

export async function refreshAnalysis(id: number): Promise<void> {
  state.analysis = await window.api.getAnalysis(id)
  const d = state.detail
  if (d && d.id === id) {
    d.aiSummary = state.analysis?.aiSummary ?? null
    d.aiSummaryLocked = state.analysis?.aiSummaryLocked ?? false
    d.shotCount = state.analysis?.shots.length ?? d.shotCount
  }
}

export function closeScreenplay(): void {
  state.analysisOpen = false
}

export async function runAnalysis(id: number, force = false): Promise<void> {
  await window.api.runAnalysis(id, force)
  const ev: AnalysisEvent = { assetId: id, status: 'pending', stage: '排队', progress: 0, error: null }
  state.analysisEvents[id] = ev
}

export async function cancelAnalysis(id: number): Promise<void> {
  await window.api.cancelAnalysis(id)
}

export async function exportAnalysis(id: number, format: 'json' | 'markdown' | 'zip'): Promise<string | null> {
  return window.api.exportAnalysis(id, format)
}

export async function mergeRoles(assetId: number, from: string, to: string): Promise<boolean> {
  const ok = await window.api.mergeRoles(assetId, from, to)
  if (ok) await refreshAnalysis(assetId)
  return !!ok
}

export async function updateShotField(assetId: number, shotId: number, patch: { semantic?: Record<string, string[]>; description?: string | null; lock?: string[] }): Promise<void> {
  await window.api.updateShot(assetId, shotId, JSON.parse(JSON.stringify(patch)))
  await load()
  await refreshAnalysis(assetId)
}

export async function saveSummary(): Promise<boolean> {
  if (!state.detail) return false
  const text = state.summaryDraft.trim() || null
  const ok = await window.api.setSummaryText(state.detail.id, text)
  if (ok) {
    state.detail.aiSummary = text
    if (state.analysis) state.analysis.aiSummary = text
  }
  return !!ok
}

export async function toggleSummaryLock(locked: boolean): Promise<void> {
  if (!state.detail) return
  if (locked && (state.summaryDraft || '') !== (state.detail.aiSummary || '')) {
    await saveSummary()
  }
  await window.api.setSummaryLocked(state.detail.id, locked)
  state.detail.aiSummaryLocked = locked
  if (state.analysis) state.analysis.aiSummaryLocked = locked
}

export async function setAnalysisLocks(patch: { structure?: boolean; metadata?: boolean; audio?: boolean; summary?: boolean }): Promise<void> {
  if (!state.detail) return
  const res = await window.api.setAnalysisLocks(state.detail.id, patch)
  if (res) {
    if (patch.structure !== undefined) state.detail.lockStructure = !!res.structure
    if (patch.metadata !== undefined) state.detail.lockMetadata = !!res.metadata
    if (patch.audio !== undefined) state.detail.lockAudio = !!res.audio
    if (patch.summary !== undefined) {
      state.detail.aiSummaryLocked = !!res.summary
      if (state.analysis) state.analysis.aiSummaryLocked = !!res.summary
    }
  }
}

export function setQuality(q: QualityTier): void {
  void updateSettings({ quality: q })
}