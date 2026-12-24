import { computed, reactive } from 'vue'
import { api } from './ipc'
import { DEFAULT_REQUIRED_GROUPS, DEFAULT_TAG_THRESHOLD, DEFAULT_NOTIFICATION_PREFS, DEFAULT_TASK_WORKSPACE_SETTINGS, DEFAULT_STORYBOARD_SETTINGS } from '../../shared/types'
import { DEFAULT_AGENT_SETTINGS } from '../../shared/agent'
import { DEFAULT_PLATFORMS } from '../../shared/platform'
import { DEFAULT_SLASH_COMMANDS } from '../../shared/commands'
import { EMPTY_MEDIA_DEFAULTS } from '../../shared/media'
import { DEFAULT_SUBTITLE_STYLE, DEFAULT_RENDER_SETTINGS } from '../../shared/ai'
import type {
  AnalysisEvent, AssetDetail, AssetItem, BootstrapState, ComponentsReport,
  DownloadState, FilterOption, ImportResult, LibraryInfo, QueryReq, SettingsState, SortKey, ThemeMode, TypeTab
} from '../../shared/types'

export type NoticeKind = 'success' | 'error' | 'warning' | 'info'
export type NoticeSurface = 'log' | 'toast' | 'alert'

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
  surface?: NoticeSurface
}

export interface AppState {
  ready: boolean
  view: 'library' | 'settings' | 'individuals' | 'ai'
  libraryCategory: 'all' | 'individual' | 'scene' | 'prop' | 'script'
  settingsOrigin: 'library' | 'individuals' | 'ai'
  theme: 'light' | 'dark'
  settings: SettingsState
  library: LibraryInfo | null
  filters: FilterOption[]
  typeTab: TypeTab
  selections: Record<string, string>
  sort: SortKey
  page: number
  pageSize: number
  total: number
  items: AssetItem[]
  selectedId: number | null
  detail: AssetDetail | null
  showAllMeta: boolean
  importing: boolean
  closeDialog: boolean
  settingsSection: 'appearance' | 'behavior' | 'keys' | 'notifications' | 'about' | 'meta' | 'runtime' | 'data' | 'agent' | 'capabilities' | 'commands' | 'media' | 'mcp' | 'skills' | 'taskWorkspace'
  settingsQuery: string
  keyword: string
  individualKeyword: string
  individualTargetId: number | null
  maximized: boolean
  busy: boolean
  components: ComponentsReport | null
  downloads: DownloadState[]
  summaryDraft: string
  notifications: AppNotice[]
  toast: string
  toastKind: NoticeKind
  tasks: any[]
  aiRefresh: number
}

function defaultSettings(): SettingsState {
  return {
    themeMode: 'light', closeMode: 'ask', compatibilityRender: false, lastLibrary: null,
    engineDir: null, extraDirs: [],
    ffmpegPath: null,
    comfyDir: null, comfyPython: null, comfyPort: 8188, comfyAutoStart: true, comfyAutoDetect: true, comfyIdleMinutes: 1,
    requiredGroups: [...DEFAULT_REQUIRED_GROUPS], tagThreshold: DEFAULT_TAG_THRESHOLD,
    filterOrder: [],
    notifications: { ...DEFAULT_NOTIFICATION_PREFS },
    qwenModelDir: null,
    platforms: DEFAULT_PLATFORMS.map(item => ({ ...item })),
    commands: DEFAULT_SLASH_COMMANDS.map(item => ({ ...item })),
    agent: { ...DEFAULT_AGENT_SETTINGS },
    capabilities: { mcpServers: [], skills: [], skillDirs: [], mcpConfigPaths: [] },
    media: { ...EMPTY_MEDIA_DEFAULTS },
    mediaChannels: [],
    taskWorkspace: { ...DEFAULT_TASK_WORKSPACE_SETTINGS, readDirs: [] },
    storyboard: { ...DEFAULT_STORYBOARD_SETTINGS },
    subtitle: { ...DEFAULT_SUBTITLE_STYLE },
    render: { ...DEFAULT_RENDER_SETTINGS }
  }
}

const NOTICE_KEY = 'gengshipin.notices.v1'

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
  view: 'ai',
  libraryCategory: 'all',
  settingsOrigin: 'library',
  theme: 'light',
  settings: defaultSettings(),
  library: null,
  filters: [],
  typeTab: '全部',
  selections: {},
  sort: 'default',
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
  individualTargetId: null,
  maximized: false,
  busy: false,
  components: null,
  downloads: [],
  summaryDraft: '',
  notifications: loadNotices(),
  toast: '',
  toastKind: 'info',
  tasks: [],
  aiRefresh: 0
})

export const gpuHeavyActive = computed(() => state.tasks.some((task: any) => {
  const status = String(task?.status || '')
  if (status !== 'running' && status !== 'queued') return false
  const kind = String(task?.kind || '')
  return kind === 'ai-keyframe' || kind === 'agent-job' || /视频|图片|生成/.test(String(task?.label || ''))
}))

let noticeSeq = state.notifications.reduce((m, n) => Math.max(m, n.id), 0)
let loadSeq = 0
let detailSeq = 0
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
  const kind = input.kind || 'info'
  const surface: NoticeSurface = input.surface || (kind === 'error' ? 'alert' : kind === 'warning' ? 'toast' : 'log')
  const logLevel = kind === 'error' ? 'error' : kind === 'warning' ? 'warn' : 'info'
  void api.logWrite(logLevel, 'notice', input.message ? `${input.title}：${input.message}` : input.title, {
    kind,
    surface,
    toast: input.toast || ''
  }).catch(() => false)
  if (surface === 'log') return
  state.toast = input.toast || input.message || input.title
  state.toastKind = kind
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => { state.toast = '' }, 3200)
  if (surface === 'toast') return
  const notice: AppNotice = {
    id: ++noticeSeq,
    title: input.title,
    message: input.message || '',
    kind,
    createdAt: Date.now(),
    read: false
  }
  state.notifications.unshift(notice)
  if (state.notifications.length > 100) state.notifications.length = 100
  persistNotices()
  const prefs = state.settings.notifications || DEFAULT_NOTIFICATION_PREFS
  if (prefs.sound && document.hasFocus()) playNoticeSound()
  if (prefs.background && !document.hasFocus()) void api.systemNotify({ title: input.title, body: input.message || '' }).catch(() => false)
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
  const b: BootstrapState = await api.bootstrap()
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
  const info = await api.pickLibrary(mode)
  if (!info) return
  state.library = info
  const b = await api.bootstrap()
  state.filters = b.filters
  state.selections = {}
  state.typeTab = '全部'
  state.libraryCategory = 'all'
  state.sort = 'default'
  state.page = 1
  state.selectedId = null
  state.detail = null
  await load()
}

export async function load(): Promise<void> {
  const seq = ++loadSeq
  if (!state.library) {
    state.items = []
    state.total = 0
    if (seq === loadSeq) state.busy = false
    return
  }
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
    const res = await api.query(req)
    if (seq !== loadSeq) return
    state.total = res.total
    state.items = res.items
    const pages = Math.max(1, Math.ceil(res.total / state.pageSize))
    if (state.page > pages) { state.page = pages; await load(); return }
    const keep = state.selectedId && res.items.some(i => i.id === state.selectedId)
    if (!keep) {
      state.selectedId = null
      state.detail = null
      detailSeq += 1
    }
    if (state.selectedId) await loadDetail(state.selectedId)
  } finally {
    if (seq === loadSeq) state.busy = false
  }
}

export async function loadDetail(id: number): Promise<void> {
  const seq = ++detailSeq
  state.selectedId = id
  state.showAllMeta = false
  const detail = await api.detail(id)
  if (seq !== detailSeq || state.selectedId !== id) return
  state.detail = detail
  state.summaryDraft = detail?.aiSummary || detail?.note || ''
}

export async function select(id: number): Promise<void> {
  if (state.selectedId === id) return
  await loadDetail(id)
}

export function closeAssetDetail(): void {
  detailSeq += 1
  state.selectedId = null
  state.detail = null
  state.summaryDraft = ''
  state.showAllMeta = false
}

export async function deleteAsset(id: number): Promise<boolean> {
  const target = state.detail?.id === id ? state.detail : state.items.find(item => item.id === id)
  const label = target?.title || target?.name || `素材 ${id}`
  analysisNotified.add(id)
  try {
    await api.deleteAsset(id)
    if (state.selectedId === id) {
      detailSeq += 1
      state.selectedId = null
      state.detail = null
      state.summaryDraft = ''
    }
    await load()
    notify({ title: '素材已删除', message: label, kind: 'success', surface: 'toast' })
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

export function setLibraryCategory(category: AppState['libraryCategory']): void {
  state.libraryCategory = category
  state.view = 'library'
  if (category === 'individual' || category === 'prop') {
    state.page = 1
    return
  }
  setType(category === 'scene' ? '图片' : category === 'script' ? '文字' : '全部')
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

export function clearFilters(): void {
  for (const key of Object.keys(state.selections)) delete state.selections[key]
  state.page = 1
  void load()
}

export function setSort(s: SortKey): void {
  state.sort = s
  state.page = 1
  void load()
}

export async function setPageSize(n: number): Promise<void> {
  if (n === state.pageSize) return
  state.pageSize = n
  state.page = 1
  await load()
}

export async function importAssets(kind?: 'image' | 'text'): Promise<ImportResult | null> {
  if (!state.library) return null
  state.importing = true
  try {
    const res = await api.importFiles(kind)
    if (res && res.imported > 0) {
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
    const res = await api.importPaths(paths)
    if (res && res.imported > 0) {
      state.page = 1
      await load()
    }
    return res
  } finally {
    state.importing = false
  }
}

export async function setThemeMode(mode: ThemeMode): Promise<void> {
  const res = await api.setTheme(mode)
  state.settings.themeMode = mode
  applyTheme(res.theme)
}

export async function toggleTheme(): Promise<void> {
  await setThemeMode(state.theme === 'dark' ? 'light' : 'dark')
}

export async function setCloseMode(mode: SettingsState['closeMode']): Promise<void> {
  await api.setSetting('closeMode', mode)
  state.settings.closeMode = mode
}

export async function reveal(id: number): Promise<void> { await api.reveal(id) }
export async function copyPath(id: number): Promise<void> { await api.copyPath(id) }
export async function copyText(id: number): Promise<void> { await api.copyText(id) }

export async function addTag(group: string, value: string): Promise<void> {
  if (!state.selectedId) return
  await api.addTag(state.selectedId, group, value)
  await load()
}
export async function removeTag(group: string, value: string): Promise<void> {
  if (!state.selectedId) return
  await api.removeTag(state.selectedId, group, value)
  await load()
}

export function metaRows(detail: AssetDetail | null): { key: string; name: string; values: string[] }[] {
  if (!detail) return []
  return state.filters
    .filter(f => f.kind === 'tag')
    .map(f => ({ key: f.key, name: f.name, values: detail.tags.filter(t => t.group === f.key).map(t => t.name) }))
    .filter(r => r.values.length)
}

export function defaultMetaKeys(kind: 'image' | 'text'): string[] {
  return kind === 'text'
    ? ['emotion', 'theme', 'narrative']
    : ['subject', 'emotion', 'camera_size', 'style', 'color_hue', 'time_of_day']
}

const analysisNotified = new Set<number>()

export async function initEvents(): Promise<void> {
  api.onCloseRequest(() => { state.closeDialog = true })
  api.onTheme(t => applyTheme(t))
  api.onWindowState(s => { state.maximized = s.maximized })
  api.onLibraryChanged(info => {
    if (info) state.library = info as LibraryInfo
  })
  api.onSettingsChanged((s: SettingsState) => { state.settings = s })
  api.onTasksChanged((tasks: unknown) => { state.tasks = Array.isArray(tasks) ? tasks : [] })
  api.onProjectFilesSwept(result => {
    if (!result || !result.removed) return
    const mb = result.freedBytes / 1024 / 1024
    const size = mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(result.freedBytes / 1024))} KB`
    notify({ title: '已清理项目历史文件', message: `清理 ${result.removed} 个超过保留期且无人引用的文件，释放 ${size}`, kind: 'info' })
  })
  void api.tasksList().then((tasks: unknown) => { state.tasks = Array.isArray(tasks) ? tasks : [] }).catch(() => {})
  let refreshTimer = 0
  let downloadsSettled = false
  api.onDownloadChanged((states: DownloadState[]) => {
    const hadDone = state.downloads.some(d => d.status === 'done')
    const prev = new Map(state.downloads.map(d => [d.id, d.status]))
    state.downloads = states
    if (downloadsSettled) {
      for (const d of states) {
        if (d.status === 'done' && prev.get(d.id) !== 'done') notify({ title: '组件已就绪', message: d.label, kind: 'success', surface: 'toast' })
        else if (d.status === 'error' && prev.get(d.id) === 'downloading') notify({ title: '组件下载失败', message: `${d.label}${d.error ? '：' + d.error : ''}`, kind: 'error' })
      }
      if (!hadDone && states.some(d => d.status === 'done')) {
        window.clearTimeout(refreshTimer)
        refreshTimer = window.setTimeout(() => { void loadComponents() }, 800)
      }
    }
    downloadsSettled = true
  })
  api.onAnalysisEvent((ev: AnalysisEvent) => {
    const item = state.items.find(i => i.id === ev.assetId)
    if (item) item.analysisStatus = ev.status
    if (ev.status === 'running' || ev.status === 'pending') analysisNotified.delete(ev.assetId)
    if ((ev.status === 'done' || ev.status === 'partial' || ev.status === 'failed') && !analysisNotified.has(ev.assetId)) {
      analysisNotified.add(ev.assetId)
      const name = item?.title || item?.name || `素材 ${ev.assetId}`
      if (ev.status === 'done') notify({ title: '分析完成', message: name, kind: 'success', surface: 'toast' })
      else if (ev.status === 'partial') notify({ title: '分析部分完成', message: `${name}${ev.error ? '：' + ev.error : ''}`, kind: 'warning', surface: 'alert' })
      else notify({ title: '分析失败', message: `${name}${ev.error ? '：' + ev.error : ''}`, kind: 'error' })
    }
    if (state.selectedId === ev.assetId && (ev.status === 'done' || ev.status === 'partial' || ev.status === 'failed')) void load()
  })
}

export async function updateSettings(patch: Partial<SettingsState>): Promise<void> {
  state.settings = await api.updateSettings(patch)
}

export async function loadComponents(): Promise<void> {
  const report = await api.scanComponents()
  state.components = report
}

export async function refreshDownloads(): Promise<void> {
  state.downloads = await api.downloadCatalog()
}

export async function downloadComponent(id: string): Promise<void> {
  state.downloads = await api.downloadComponent(id)
}

export async function saveSummary(): Promise<boolean> {
  const detail = state.detail
  if (!detail) return false
  const id = detail.id
  const text = state.summaryDraft.trim() || null
  const ok = await api.setSummaryText(id, text)
  if (ok && state.detail?.id === id) {
    state.detail.aiSummary = text
  }
  return !!ok
}

export async function toggleSummaryLock(locked: boolean): Promise<void> {
  const detail = state.detail
  if (!detail) return
  const id = detail.id
  if (locked && (state.summaryDraft || '') !== (detail.aiSummary || '')) {
    await saveSummary()
  }
  await api.setSummaryLocked(id, locked)
  if (state.detail?.id === id) state.detail.aiSummaryLocked = locked
}

