<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { state, setCloseMode, setThemeMode, updateSettings, loadComponents, refreshDownloads, downloadComponent, openLibrary, notify } from '../store'
import {
  DEFAULT_ANALYSIS_OPTIONS, DEFAULT_INFERENCE_OPTIONS, DEFAULT_PROMPT_EXTRAS, DEFAULT_GENERATION_PROMPTS,
  DEFAULT_NOTIFICATION_PREFS, VISION_TIER_LABELS, ASR_TIER_LABELS
} from '../../../shared/types'
import type { CloseMode, QualityTier, ThemeMode, AnalysisOptions, InferenceOptions, PromptExtras, NotificationPrefs, DetectedComponent } from '../../../shared/types'

defineEmits<{ (e: 'back'): void }>()

type Section =
  | 'appearance' | 'behavior' | 'keys' | 'notifications' | 'about'
  | 'recognize' | 'cut' | 'meta' | 'taskprompts'
  | 'import' | 'views' | 'viewprompts'
  | 'runtime' | 'registry' | 'data'

const LEGACY: Record<string, Section> = {
  storage: 'registry', generation: 'views', analysis: 'meta', params: 'cut', inference: 'engine', prompts: 'taskprompts'
}
const section = computed({
  get: () => {
    const raw = String(state.settingsSection || 'appearance')
    return (LEGACY[raw] || raw) as Section
  },
  set: (v: Section) => { state.settingsSection = v }
})
const q = computed({
  get: () => state.settingsQuery,
  set: (v: string) => { state.settingsQuery = v }
})

const ICONS = {
  appearance: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/></svg>',
  behavior: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2.2" fill="var(--panel)"/><circle cx="15" cy="12" r="2.2" fill="var(--panel)"/><circle cx="8" cy="18" r="2.2" fill="var(--panel)"/></svg>',
  keys: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M8 14h8"/></svg>',
  notifications: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 9a6 6 0 0 1 12 0c0 4 1.4 5.2 2 6H4c.6-.8 2-2 2-6z"/><path d="M10 18a2 2 0 0 0 4 0"/></svg>',
  about: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="9"/><path d="M12 10v6M12 7.5h.01"/></svg>',
  recognize: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4" width="18" height="14" rx="2"/><circle cx="8.5" cy="9" r="1.6"/><path d="M4 16l5-4 3 2.5 2-1.5 5 3.5"/></svg>',
  cut: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 4v16M12 4v16M18 4v16"/><circle cx="6" cy="9" r="2" fill="var(--panel)"/><circle cx="12" cy="15" r="2" fill="var(--panel)"/><circle cx="18" cy="8" r="2" fill="var(--panel)"/></svg>',
  meta: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h9M17 18h3"/><circle cx="15" cy="6" r="2" fill="var(--panel)"/><circle cx="9" cy="12" r="2" fill="var(--panel)"/><circle cx="15" cy="18" r="2" fill="var(--panel)"/></svg>',
  taskprompts: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M5 5h14v11H9l-4 3z"/><path d="M8.5 9h7M8.5 12h4.5"/></svg>',
  import: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 17v3h16v-3"/></svg>',
  views: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4" width="8" height="16" rx="1.5"/><rect x="13" y="4" width="8" height="7" rx="1.5"/><rect x="13" y="13" width="8" height="7" rx="1.5"/></svg>',
  engine: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="7" y="7" width="10" height="10" rx="1.5"/><path d="M9 7V4M12 7V4M15 7V4M9 20v-3M12 20v-3M15 20v-3M7 9H4M7 12H4M7 15H4M20 9h-3M20 12h-3M20 15h-3"/></svg>',
  runtime: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 7h16M4 12h16M4 17h16"/><circle cx="8" cy="7" r="1.8" fill="var(--panel)"/></svg>',
  registry: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/></svg>',
  data: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>'
}

interface NavItem { k: Section; n: string; d: string; icon: string }
const groups: { name: string; items: NavItem[] }[] = [
  { name: '通用', items: [
    { k: 'appearance', n: '外观', d: '明暗主题', icon: ICONS.appearance },
    { k: 'behavior', n: '行为', d: '关闭窗口与自动分析', icon: ICONS.behavior },
    { k: 'keys', n: '快捷键', d: '已生效的操作', icon: ICONS.keys },
    { k: 'notifications', n: '通知', d: '后台提醒与声音', icon: ICONS.notifications },
    { k: 'about', n: '关于', d: '版本、组件与许可', icon: ICONS.about }
  ] },
  { name: '素材库', items: [
    { k: 'recognize', n: '识别模型', d: '视觉与语音档位', icon: ICONS.recognize },
    { k: 'cut', n: '切镜与抽帧', d: '镜头检测与代表帧', icon: ICONS.cut },
    { k: 'meta', n: '元数据规则', d: '必填字段与置信阈值', icon: ICONS.meta },
    { k: 'taskprompts', n: '任务提示词', d: '四类解析任务的补充指令', icon: ICONS.taskprompts }
  ] },
  { name: '主体库', items: [
    { k: 'import', n: '导入分析', d: '独立视觉档位与提取范围', icon: ICONS.import },
    { k: 'views', n: '四视图生成', d: 'Qwen-Image 2.1 与透明输出', icon: ICONS.views },
    { k: 'viewprompts', n: '任务提示词', d: '四视角编辑指令', icon: ICONS.taskprompts }
  ] },
  { name: '运行与模型', items: [
    { k: 'runtime', n: '运行组件', d: '环境自检、FFmpeg、whisper、ComfyUI', icon: ICONS.runtime },
    { k: 'registry', n: '模型登记', d: '登记、校验与路径', icon: ICONS.registry },
    { k: 'data', n: '数据位置', d: '素材库与个体库', icon: ICONS.data }
  ] }
]
const visibleGroups = computed(() => {
  const needle = q.value.trim()
  if (!needle) return groups
  return groups
    .map(g => ({ name: g.name, items: g.name.includes(needle) ? g.items : g.items.filter(i => i.n.includes(needle)) }))
    .filter(g => g.items.length)
})
const current = computed(() => {
  for (const g of groups) for (const i of g.items) if (i.k === section.value) return i
  return groups[0].items[0]
})

const themes: { v: ThemeMode; n: string }[] = [
  { v: 'light', n: '明亮' }, { v: 'dark', n: '暗黑' }, { v: 'auto', n: '跟随系统' }
]
const closes: { v: CloseMode; n: string }[] = [
  { v: 'ask', n: '每次询问' }, { v: 'hide', n: '隐藏到托盘' }, { v: 'quit', n: '退出后台' }
]

const TIERS: QualityTier[] = ['fast', 'standard', 'fine', 'ultra']
const TIER_NAMES: Record<QualityTier, string> = { fast: '极速', standard: '标准', fine: '精细', ultra: '超精细' }
const VISION_DL: Record<QualityTier, string> = { fast: 'model-2b', standard: 'model-4b', fine: 'model-8b', ultra: 'model-30b' }
const ASR_DL: Record<QualityTier, string> = { fast: 'whisper-base', standard: 'whisper-small', fine: 'whisper-medium', ultra: 'whisper-large-v3' }
const visionTiers = computed(() => state.components?.tiers?.vision || null)
const individualTiers = computed(() => state.components?.tiers?.individual || null)
const asrTiers = computed(() => state.components?.tiers?.asr || null)
function tierState(side: 'vision' | 'individual' | 'asr', tier: QualityTier): { installed: boolean; model: string | null } {
  const list = side === 'vision' ? visionTiers.value : side === 'individual' ? individualTiers.value : asrTiers.value
  const hit = list?.tiers?.find(t => t.tier === tier)
  return { installed: !!hit?.installed, model: hit?.model ?? null }
}
function tierDownload(id: string) {
  return state.downloads.find(d => d.id === id) || null
}
function sideFallback(side: 'vision' | 'individual' | 'asr'): string {
  const list = side === 'vision' ? visionTiers.value : side === 'individual' ? individualTiers.value : asrTiers.value
  if (!list || !list.fallback || !list.effective) return ''
  return `所选档位不可用，实际使用：${list.effective}`
}

function go(k: Section): void { section.value = k }
function tierSize(id: string): string { const d = tierDownload(id); return d ? fmtBytes(d.total) : '' }

const tagGroups = computed(() => state.filters.filter(f => f.kind === 'tag'))
const requiredSet = computed(() => new Set(state.settings.requiredGroups || []))
const thresholdPct = computed(() => Math.round((state.settings.tagThreshold ?? 0.6) * 100))
function toggleRequired(key: string, checked: boolean): void {
  const set = new Set(state.settings.requiredGroups || [])
  if (checked) set.add(key); else set.delete(key)
  void updateSettings({ requiredGroups: [...set] })
}
function setAllRequired(checked: boolean): void {
  void updateSettings({ requiredGroups: checked ? tagGroups.value.map(g => g.key) : [] })
}
function setThreshold(v: string): void {
  const n = Math.max(0, Math.min(1, Number(v)))
  if (Number.isFinite(n)) void updateSettings({ tagThreshold: Math.round(n * 100) / 100 })
}
const params = computed<AnalysisOptions>(() => state.settings.analysisOptions || DEFAULT_ANALYSIS_OPTIONS)
function setParam(key: keyof AnalysisOptions, value: string): void {
  const n = Number(value)
  if (!Number.isFinite(n)) return
  void updateSettings({ analysisOptions: { ...params.value, [key]: n } })
}
const inference = computed<InferenceOptions>(() => state.settings.inference || DEFAULT_INFERENCE_OPTIONS)
function setInference(patch: Partial<InferenceOptions>): void {
  void updateSettings({ inference: { ...inference.value, ...patch } })
}
const notificationPrefs = computed<NotificationPrefs>(() => state.settings.notifications || DEFAULT_NOTIFICATION_PREFS)
function setNotifications(patch: Partial<NotificationPrefs>): void {
  void updateSettings({ notifications: { ...notificationPrefs.value, ...patch } })
}

type PromptKey = keyof PromptExtras
const promptTasks: { k: PromptKey; n: string; d: string; ph: string }[] = [
  { k: 'frame', n: '镜头标注', d: '视频抽帧与图片共用，追加在内置字段规则之后', ph: '例如：画面有人物时，优先描述主体动作与服装特征，不要只写环境。' },
  { k: 'text', n: '文本标注', d: '导入的文本/文案解析，追加在内置字段规则之后', ph: '例如：判断叙事类型时，优先考虑文案的营销语气。' },
  { k: 'summary', n: '全片摘要', d: '视频内容摘要，只影响 1～2 句概览', ph: '例如：强调人物动作与时间变化，不使用形容词堆砌。' },
  { k: 'script', n: '剧本整理', d: '角色归并、场次摘要、台词/旁白判断', ph: '例如：只有反复出现的人物才建立角色；群众统一写“路人”。' }
]
const promptExtras = computed<PromptExtras>(() => state.settings.promptExtras || DEFAULT_PROMPT_EXTRAS)
const promptDrafts = ref<PromptExtras>({ ...promptExtras.value })
const promptSaved = ref<PromptKey | null>(null)
const promptPreview = ref<Record<PromptKey, string> | null>(null)
const promptPreviewOpen = ref<PromptKey | null>(null)
function promptChanged(): void {
  promptSaved.value = null
  promptPreview.value = null
}
function savePrompt(key: PromptKey): void {
  const value = (promptDrafts.value[key] || '').trim()
  if (value === (promptExtras.value[key] || '')) return
  void updateSettings({ promptExtras: { ...promptExtras.value, [key]: value } }).then(() => {
    promptDrafts.value[key] = value
    promptSaved.value = key
    promptPreview.value = null
  })
}
function resetPrompt(key: PromptKey): void {
  promptDrafts.value[key] = ''
  savePrompt(key)
}
async function togglePromptPreview(key: PromptKey): Promise<void> {
  if (promptPreviewOpen.value === key) { promptPreviewOpen.value = null; return }
  promptPreviewOpen.value = key
  try {
    const data = await window.api.promptPreview()
    if (!data) { notify({ title: '无法查看提示词', message: '打开素材库后可查看内置提示词', kind: 'info' }); promptPreview.value = null; return }
    promptPreview.value = data
  } catch (e: any) {
    notify({ title: '提示词读取失败', message: e?.message || '未知错误', kind: 'error' })
  }
}

const comfy = ref<any>(null)
const comfyLoading = ref(false)
const comfyState = computed(() => {
  if (!comfy.value) return '尚未检测'
  if (comfy.value.reachable) return `已连接 ${comfy.value.version || ''}${comfy.value.managed ? ' · 应用启动' : ''}`
  if (state.settings.comfyAutoDetect === false && !state.settings.comfyDir) return '未配置 · 自动检测已关闭'
  if (!comfy.value.autoStart) return '未运行 · 自动启动已关闭'
  if (comfy.value.startable) return '未运行 · 生成时自动启动'
  return '未运行 · 未找到可启动的 ComfyUI/Python'
})
const comfyProfile = computed(() => {
  const p = comfy.value?.profile
  if (!p) return ''
  if (p.available) return `${p.name}`
  return p.reason || '档案不可用'
})
const qwen = computed<any>(() => comfy.value?.registry || null)
const qwenFiles = computed<any[]>(() => qwen.value?.files || [])
const generationPrompts = computed(() => state.settings.generationPrompts || DEFAULT_GENERATION_PROMPTS)
function setGenerationPrompt(key: 'head' | 'front' | 'back' | 'side', field: 'positive' | 'negative', value: string): void {
  const current = generationPrompts.value[key]
  const next = {
    positive: field === 'positive' ? value : current.positive,
    negative: field === 'negative' ? value : current.negative
  }
  void updateSettings({ generationPrompts: { [key]: next } as any })
}
function resetGenerationPrompts(): void {
  const next = Object.fromEntries(
    (['head', 'front', 'back', 'side'] as const).map(key => [key, { ...DEFAULT_GENERATION_PROMPTS[key] }])
  )
  void updateSettings({ generationPrompts: next })
}
async function refreshComfy(force = false): Promise<void> {
  comfyLoading.value = true
  try { comfy.value = await window.api.generationStatus(force) } catch (e: any) {
    notify({ title: '后端检测失败', message: e?.message || '未知错误', kind: 'error' })
  } finally { comfyLoading.value = false }
}
async function pickComfy(): Promise<void> {
  try { const s = await window.api.pickComfyDir(); if (s) comfy.value = s } catch (e: any) { notify({ title: '选择 ComfyUI 失败', message: e?.message || '未知错误', kind: 'error' }) }
}
async function clearComfyPaths(): Promise<void> {
  await updateSettings({ comfyDir: null, comfyPython: null, comfyAutoDetect: false })
  await refreshComfy(true)
  notify({ title: '已清除 ComfyUI 目录', message: '自动检测已关闭；选择目录后恢复使用', kind: 'info' })
}

async function pickComfyPython(): Promise<void> {
  try { const s = await window.api.pickComfyPython(); if (s) comfy.value = s } catch (e: any) { notify({ title: '选择 Python 失败', message: e?.message || '未知错误', kind: 'error' }) }
}
async function pickQwenDir(): Promise<void> {
  try {
    const r = await window.api.pickQwenDir()
    if (r) {
      notify({ title: r.available ? 'Qwen 模型已登记' : 'Qwen 模型不完整', message: r.available ? '生成时应用会把路径写入 ComfyUI 配置' : (r.reason || '请检查目录结构'), kind: r.available ? 'success' : 'warning' })
      await refreshComfy(true)
    }
  } catch (e: any) { notify({ title: '选择 Qwen 目录失败', message: e?.message || '未知错误', kind: 'error' }) }
}

function tierStatus(side: 'vision' | 'asr', tier: QualityTier) {
  const list = side === 'vision' ? visionTiers.value : asrTiers.value
  return list?.tiers?.find(t => t.tier === tier) || null
}
async function modifyTier(id: string): Promise<void> {
  try {
    const report = await window.api.pickTierSource(id)
    if (report) {
      state.components = report
      await refreshDownloads()
    }
  } catch (e: any) {
    notify({ title: '修改模型目录失败', message: e?.message || '未知错误', kind: 'error' })
  }
}

function qwenFileTag(f: any): string {
  return f?.ok ? '完整' : (Number(f?.size) > 0 ? '大小不符' : '缺失')
}

const ffmpegActive = computed(() => state.components?.active.ffmpeg || '')
const llamaActive = computed(() => state.components?.active.llama || '')
const modelActive = computed(() => state.components?.active.model || '')
const serviceActive = computed(() => state.components?.active.serviceUrl || '')
const validFfmpeg = computed(() => (state.components?.ffmpeg || []).filter(c => c.valid))
const validLlama = computed(() => (state.components?.llama || []).filter(c => c.valid))
const validModels = computed(() => (state.components?.models || []).filter(c => c.valid))
const validWhisper = computed(() => (state.components?.whisper || []).filter(c => c.valid))
const validAsr = computed(() => (state.components?.asrModels || []).filter(c => c.valid))
const validServices = computed(() => (state.components?.services || []).filter(c => c.valid))
const invalidComponents = computed(() => [
  ...(state.components?.ffmpeg || []),
  ...(state.components?.llama || []),
  ...(state.components?.whisper || [])
].filter(c => !c.valid))
const showUnavailable = ref(false)
const activeChips = computed(() => {
  const r = state.components
  if (!r) return []
  const ff = r.ffmpeg.find(c => String(c.detail.ffmpeg) === r.active.ffmpeg)
  const ll = r.llama.find(c => c.path === r.active.llama)
  const wh = r.whisper.find(c => c.path === r.active.whisper)
  return [
    { k: '媒体', v: ff ? (ff.version || 'FFmpeg') : '未就绪' },
    { k: '引擎', v: ll ? String(ll.detail.backend || 'llama.cpp') : (r.active.serviceUrl ? '外部服务' : '未就绪') },
    { k: '语音引擎', v: wh ? wh.label : '未安装' }
  ]
})
function sourceLabel(c: { source: string }): string {
  return c.source === 'managed' ? '应用托管' : c.source === 'system' ? '系统已有' : c.source === 'external' ? '外部服务' : '自定义'
}
function matchedComponent(id: string): DetectedComponent | null {
  const r = state.components
  if (!r) return null
  if (id === 'ffmpeg') return r.ffmpeg.find(c => c.valid) || null
  if (id === 'llama-vulkan' || id === 'llama-cuda') return r.llama.find(c => c.valid) || null
  if (id === 'whisper') return r.whisper.find(c => c.valid) || null
  if (id.startsWith('whisper-')) {
    const tierName: Record<string, RegExp> = {
      'whisper-base': /base|tiny/i,
      'whisper-small': /small/i,
      'whisper-medium': /medium/i,
      'whisper-large-v3': /large/i
    }
    const re = tierName[id]
    return re ? r.asrModels.find(c => c.valid && re.test(String(c.version || ''))) || null : null
  }
  if (id === 'model-2b') return r.models.find(c => c.valid && /\b2b\b/i.test(c.label)) || null
  if (id === 'model-4b') return r.models.find(c => c.valid && /\b4b\b/i.test(c.label)) || null
  if (id === 'model-8b') return r.models.find(c => c.valid && /\b8b\b/i.test(c.label)) || null
  if (id === 'model-30b') return r.models.find(c => c.valid && /(30b|32b)/i.test(c.label)) || null
  return null
}
const effectiveDownloads = computed(() => state.downloads.map(d => {
  const by = matchedComponent(d.id)
  return { ...d, installed: !!by || d.status === 'done', by }
}))
const visionDownloads = computed(() => effectiveDownloads.value.filter(d => Object.values(VISION_DL).includes(d.id)))
const asrDownloads = computed(() => effectiveDownloads.value.filter(d => Object.values(ASR_DL).includes(d.id)))
const runtimeDownloads = computed(() => effectiveDownloads.value.filter(d => ['ffmpeg', 'llama-vulkan', 'llama-cuda', 'whisper'].includes(d.id)))
function dlBusy(d: { status: string }): boolean {
  return d.status === 'downloading' || d.status === 'verifying' || d.status === 'installing'
}
function dlStatus(d: { status: string }): string {
  return d.status === 'error' ? '失败' : d.status === 'downloading' ? '下载中' : d.status === 'verifying' ? '校验中' : d.status === 'installing' ? '安装中' : '未安装'
}
function dlSizeText(d: { status: string; received: number; total: number }): string {
  return d.status === 'idle' || d.status === 'error' ? fmtBytes(d.total) : `${fmtBytes(d.received)} / ${fmtBytes(d.total)}`
}
function pct(received: number, total: number): number {
  return total ? Math.max(0, Math.min(100, (received / total) * 100)) : 0
}
function fmtBytes(n: number | null | undefined): string {
  if (!n) return '—'
  if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB'
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB'
  return Math.round(n / 1024) + ' KB'
}
async function useFfmpeg(path: string): Promise<void> { await window.api.selectComponent({ ffmpegPath: path }); await loadComponents() }
async function useLlama(path: string): Promise<void> { await window.api.selectComponent({ llamaPath: path }); await loadComponents() }
async function useModel(path: string, mmproj: string | null): Promise<void> { await window.api.selectComponent({ modelPath: path, mmprojPath: mmproj }); await loadComponents() }
async function useService(path: string): Promise<void> { await window.api.selectComponent({ serviceUrl: path }); await loadComponents() }
async function useWhisper(path: string): Promise<void> { await window.api.selectComponent({ whisperPath: path }); await loadComponents() }
async function useAsr(path: string): Promise<void> { await window.api.selectComponent({ asrModelPath: path }); await loadComponents() }
async function pickDir(kind: 'ffmpeg' | 'engine' | 'model' | 'extra'): Promise<void> {
  await window.api.pickComponentDir(kind)
  await loadComponents()
}
async function cancel(id: string): Promise<void> {
  await window.api.cancelDownload(id)
  await refreshDownloads()
}
const selfChecks = ref<{ id: string; label: string; level: 'ok' | 'warn' | 'fail' | 'unknown'; detail: string }[]>([])
const selfChecking = ref(false)
const selfCheckedAt = ref('')
function checkText(level: string): string {
  return level === 'ok' ? '通过' : level === 'warn' ? '提醒' : level === 'fail' ? '失败' : '未检测'
}
function checkClass(level: string): string {
  return level === 'ok' ? 'on' : level === 'warn' ? 'warn' : level === 'fail' ? 'fail' : ''
}
async function runSelfCheck(): Promise<void> {
  if (selfChecking.value) return
  selfChecking.value = true
  try {
    const r = await window.api.selfCheck()
    selfChecks.value = Array.isArray(r?.items) ? r.items : []
    selfCheckedAt.value = r?.checkedAt || new Date().toISOString()
    await refreshComfy(true)
    await loadComponents()
  } catch (e: any) {
    notify({ title: '环境自检失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    selfChecking.value = false
  }
}

const individual = ref<{ name: string; path: string } | null>(null)

onMounted(async () => {
  if (!state.components) void loadComponents()
  void refreshDownloads()
  void refreshComfy()
  try { individual.value = await window.api.individualStorage() } catch {}
})
</script>

<template>
  <div class="settings">
    <aside class="set-nav">
      <button class="set-back" @click="$emit('back')">‹ 返回主页面</button>
      <label class="set-search">
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="7" cy="7" r="4.6"/><path d="M10.5 10.5L14 14"/></svg>
        <input v-model="q" placeholder="搜索设置…" />
      </label>
      <div class="set-list">
        <template v-for="(g, gi) in visibleGroups" :key="g.name">
          <div class="set-group" :class="{ first: gi === 0 }">{{ g.name }}</div>
          <div v-for="i in g.items" :key="i.k" class="set-item" :class="{ on: section === i.k }" @click="section = i.k">
            <span class="set-ico" v-html="i.icon"></span><span>{{ i.n }}</span>
          </div>
        </template>
      </div>
    </aside>
    <section class="set-body">
      <div class="set-head">
        <h2>{{ current.n }}</h2>
        <p>{{ current.d }}</p>
      </div>

      <div v-if="section === 'appearance'" class="set-panel">
        <div class="set-row">
          <div class="set-label">主题</div>
          <div class="set-ctl">
            <div class="seg">
              <span v-for="t in themes" :key="t.v" class="th-opt" :class="{ on: state.settings.themeMode === t.v }" @click="setThemeMode(t.v)">{{ t.n }}</span>
            </div>
          </div>
        </div>
      </div>

      <div v-else-if="section === 'behavior'" class="set-panel">
        <div class="set-row">
          <div class="set-label">关闭窗口时</div>
          <div class="set-ctl">
            <select :value="state.settings.closeMode" @change="setCloseMode(($event.target as HTMLSelectElement).value as CloseMode)">
              <option v-for="c in closes" :key="c.v" :value="c.v">{{ c.n }}</option>
            </select>
          </div>
        </div>
        <div class="set-row">
          <div class="set-label">导入后自动分析</div>
          <div class="set-ctl">
            <label class="switch"><input type="checkbox" :checked="state.settings.autoAnalyze" @change="updateSettings({ autoAnalyze: ($event.target as HTMLInputElement).checked })" /><span></span></label>
            <span class="hint-text">视频、图片、文本导入后自动排队解析</span>
          </div>
        </div>
      </div>

      <div v-else-if="section === 'keys'" class="set-panel">
        <div class="set-row"><div class="set-label">视图切换</div><div class="set-ctl"><div class="kbdrow"><span>网格 / 列表</span><span><kbd>Ctrl 1</kbd> <kbd>Ctrl 2</kbd></span></div></div></div>
        <div class="set-row"><div class="set-label">关闭弹窗</div><div class="set-ctl"><div class="kbdrow"><span>取消当前对话框 / 剧本视图</span><kbd>Esc</kbd></div></div></div>
      </div>

      <div v-else-if="section === 'notifications'" class="set-panel">
        <div class="set-row">
          <div class="set-label">后台系统通知</div>
          <div class="set-ctl"><label class="switch"><input type="checkbox" :checked="notificationPrefs.background" @change="setNotifications({ background: ($event.target as HTMLInputElement).checked })" /><span></span></label><span class="hint-text">窗口不在前台时额外弹系统通知；应用内消息仍会保留</span></div>
        </div>
        <div class="set-row">
          <div class="set-label">提示音</div>
          <div class="set-ctl"><label class="switch"><input type="checkbox" :checked="notificationPrefs.sound" @change="setNotifications({ sound: ($event.target as HTMLInputElement).checked })" /><span></span></label><span class="hint-text">新通知播放提示音；前台与后台不重复播放</span></div>
        </div>
      </div>

      <div v-else-if="section === 'about'" class="set-panel">
        <div class="set-row"><div class="set-label">版本</div><div class="set-ctl"><b>0.2.0</b><span class="hint-text">本地优先的素材管理桌面端</span></div></div>
        <div class="set-row"><div class="set-label">许可</div><div class="set-ctl"><button class="mini">查看随包与按需组件许可</button></div></div>
      </div>

      <div v-else-if="section === 'recognize'" class="storage-shell">
        <div class="comp-list">
          <div class="comp-head">视觉模型</div>
          <div v-for="t in TIERS" :key="'v-' + t" class="tier" :class="{ on: state.settings.quality === t }" @click="updateSettings({ quality: t })">
            <span class="dot"></span>
            <div class="tier-main"><b>{{ TIER_NAMES[t] }} · {{ VISION_TIER_LABELS[t] }}</b><span class="tier-meta">{{ tierState('vision', t).installed ? '已安装 · ' + (tierState('vision', t).model || '') : (tierDownload(VISION_DL[t]) ? tierSize(VISION_DL[t]) + ' · 未下载' : '未下载') }}</span></div>
            <span class="state-pill" :class="tierState('vision', t).installed ? 'on' : ''">{{ tierState('vision', t).installed ? '已安装' : '未下载' }}</span>
          </div>
          <template v-if="validServices.length">
            <div v-for="c in validServices" :key="c.id" class="comp" :class="{ active: c.path === serviceActive }">
              <div class="comp-main"><b>外部服务</b><span class="comp-meta">{{ c.detail.models }}</span></div>
              <div class="comp-side"><span v-if="c.path === serviceActive" class="state-pill on">使用中</span><button v-else class="mini" @click="useService(c.path!)">使用</button></div>
            </div>
          </template>
          <div class="group-note">视觉档位同时影响「素材解析」与「主体导入分析」；修改后重新分析才生效。</div>
          <div v-if="sideFallback('vision')" class="group-note" style="color:var(--accent-deep)">{{ sideFallback('vision') }}</div>
        </div>
        <div class="comp-list">
          <div class="comp-head">语音识别</div>
          <div v-for="t in TIERS" :key="'a-' + t" class="tier" :class="{ on: state.settings.asrTier === t }" @click="updateSettings({ asrTier: t })">
            <span class="dot"></span>
            <div class="tier-main"><b>{{ TIER_NAMES[t] }} · {{ ASR_TIER_LABELS[t] }}</b><span class="tier-meta">{{ tierState('asr', t).installed ? '已安装 · ' + (tierState('asr', t).model || '') : (tierDownload(ASR_DL[t]) ? tierSize(ASR_DL[t]) + ' · 未下载' : '未下载') }}</span></div>
            <span class="state-pill" :class="tierState('asr', t).installed ? 'on' : ''">{{ tierState('asr', t).installed ? '已安装' : '未下载' }}</span>
          </div>
          <div class="group-note">语音档位独立于视觉档位；只影响之后的新转写，已锁定的台词复用原结果。</div>
          <div v-if="sideFallback('asr')" class="group-note" style="color:var(--accent-deep)">{{ sideFallback('asr') }}</div>
        </div>
      </div>

      <div v-else-if="section === 'cut'" class="set-panel">
        <div class="set-row"><div class="set-label">抽帧/镜头上限</div><div class="set-ctl"><input class="param-num" type="number" min="1" max="2000" step="1" :value="params.maxShots" @change="setParam('maxShots', ($event.target as HTMLInputElement).value)" /><span class="hint-text">每个视频最多保留的镜头/代表帧数量；默认 400</span></div></div>
        <div class="set-row"><div class="set-label">切镜灵敏度</div><div class="set-ctl"><input class="param-num" type="number" min="0.05" max="0.9" step="0.01" :value="params.sceneThreshold" @change="setParam('sceneThreshold', ($event.target as HTMLInputElement).value)" /><span class="hint-text">画面变化阈值，越低越容易切出镜头；默认 0.30</span></div></div>
        <div class="set-row"><div class="set-label">最短镜头</div><div class="set-ctl"><input class="param-num" type="number" min="100" max="3000" step="50" :value="params.minShotMs" @change="setParam('minShotMs', ($event.target as HTMLInputElement).value)" /><span class="hint-text">毫秒；更短的切点会与相邻镜头合并；默认 500</span></div></div>
        <div class="set-row"><div class="set-label">长镜头阈值</div><div class="set-ctl"><input class="param-num" type="number" min="2000" max="60000" step="500" :value="params.longShotMs" @change="setParam('longShotMs', ($event.target as HTMLInputElement).value)" /><span class="hint-text">毫秒；超过该长度的镜头会被切段；默认 12000</span></div></div>
        <div class="set-row"><div class="set-label">长镜头分段</div><div class="set-ctl"><input class="param-num" type="number" min="1000" max="30000" step="500" :value="params.splitChunkMs" @change="setParam('splitChunkMs', ($event.target as HTMLInputElement).value)" /><span class="hint-text">毫秒；长镜头每段的目标时长；默认 8000</span></div></div>
        <div class="set-row"><div class="set-label">兜底抽帧间隔</div><div class="set-ctl"><input class="param-num" type="number" min="1000" max="30000" step="500" :value="params.fallbackMs" @change="setParam('fallbackMs', ($event.target as HTMLInputElement).value)" /><span class="hint-text">毫秒；镜头检测失效时按此间隔抽帧；默认 6000</span></div></div>
        <div class="set-row"><div class="set-label">代表帧宽度</div><div class="set-ctl"><input class="param-num" type="number" min="256" max="1920" step="64" :value="params.frameWidth" @change="setParam('frameWidth', ($event.target as HTMLInputElement).value)" /><span class="hint-text">像素；越大越清晰也越慢；默认 768</span></div></div>
        <div class="set-row"><div class="set-label">说明</div><div class="set-ctl"><span class="hint-text">只影响之后的重新分析；已锁定分镜/抽帧时复用原结果</span></div></div>
      </div>

      <div v-else-if="section === 'meta'" class="set-panel">
        <div class="set-row"><div class="set-label">置信评分阈值</div><div class="set-ctl"><input class="th-range" type="range" min="0" max="1" step="0.05" :value="state.settings.tagThreshold" @change="setThreshold(($event.target as HTMLInputElement).value)" /><b class="th-val">{{ thresholdPct }}%</b><span class="hint-text">低于阈值的 AI 标签不写入；人工标签不受影响</span></div></div>
        <div class="set-row"><div class="set-label">必填元数据</div><div class="set-ctl"><b class="th-val">{{ state.settings.requiredGroups.length }} / {{ tagGroups.length }}</b><button class="mini" @click="setAllRequired(true)">全选</button><button class="mini" @click="setAllRequired(false)">清空</button><span class="hint-text">必填表示模型必须输出，不确定填「无法判断」</span></div></div>
        <div class="req-grid">
          <label v-for="g in tagGroups" :key="g.key" class="req-item">
            <input type="checkbox" :checked="requiredSet.has(g.key)" @change="toggleRequired(g.key, ($event.target as HTMLInputElement).checked)" />
            <span>{{ g.name }}</span>
          </label>
        </div>
        <div class="req-note">技术属性（容器、编码、分辨率、音频等）仍由工具自动读取，不受必填设置影响。</div>
      </div>

      <div v-else-if="section === 'taskprompts'" class="set-panel">
        <article v-for="t in promptTasks" :key="t.k" class="prompt-card">
          <div class="prompt-head">
            <div class="prompt-head-text"><b>{{ t.n }}</b><span>{{ t.d }}</span></div>
            <button class="mini" @click="togglePromptPreview(t.k)">{{ promptPreviewOpen === t.k ? '收起内置提示词' : '查看内置提示词' }}</button>
            <button class="mini" :disabled="!promptDrafts[t.k]" @click="resetPrompt(t.k)">恢复默认</button>
          </div>
          <textarea v-model="promptDrafts[t.k]" class="prompt-input" rows="3" maxlength="2000" :placeholder="t.ph" @input="promptChanged" @blur="savePrompt(t.k)"></textarea>
          <div class="prompt-foot"><span class="hint-text">{{ promptSaved === t.k ? '已保存 · 重新分析后生效' : '失焦保存；重新分析后生效' }}</span><span class="hint-text">{{ (promptDrafts[t.k] || '').length }} / 2000</span></div>
          <div v-if="promptPreviewOpen === t.k && promptPreview" class="prompt-preview-box"><pre class="prompt-pre">{{ promptPreview[t.k] }}</pre></div>
        </article>
      </div>

      <div v-else-if="section === 'import'" class="set-panel">
        <div class="comp-head">分析模型档位</div>
        <div v-for="t in TIERS" :key="'ind-' + t" class="tier" :class="{ on: state.settings.individualQuality === t }" @click="updateSettings({ individualQuality: t })">
          <span class="dot"></span>
          <div class="tier-main"><b>{{ TIER_NAMES[t] }} · {{ VISION_TIER_LABELS[t] }}</b><span class="tier-meta">{{ tierState('individual', t).installed ? '已就绪' : '未下载' }}</span></div>
          <span class="state-pill" :class="tierState('individual', t).installed ? 'on' : ''">{{ tierState('individual', t).installed ? '已就绪' : '未下载' }}</span>
        </div>
        <div v-if="sideFallback('individual')" class="group-note" style="color:var(--accent-deep)">{{ sideFallback('individual') }}</div>
        <div class="set-row"><div class="set-label">提取内容</div><div class="set-ctl"><span class="hint-text">实体类型、外观描述、外观特征；原图保存为参考图</span></div></div>
        <div class="set-row"><div class="set-label">多主体图片</div><div class="set-ctl"><span class="hint-text">跳过特征合并，只保存参考图</span></div></div>
        <div class="set-row"><div class="set-label">视图槽</div><div class="set-ctl"><span class="hint-text">四视图只由生成产生，导入不写槽位</span></div></div>
      </div>

      <div v-else-if="section === 'views'" class="set-panel">
        <div class="set-row"><div class="set-label">后端</div><div class="set-ctl"><button class="mini" :disabled="comfyLoading" @click="refreshComfy(true)">{{ comfyLoading ? '检测中…' : '重新检测' }}</button><span class="hint-text">{{ comfyState }}</span><button class="mini" @click="go('runtime')">运行组件</button></div></div>
        <div class="comp-head">生成模型</div>
        <div class="comp">
          <div class="comp-main">
            <b>Qwen-Image 2.1 Turbo · int8</b>
            <span class="comp-meta">{{ qwen?.available ? '三件套完整' : (qwen?.reason || '尚未检测') }}</span>
          </div>
          <div class="comp-side"><button class="mini" @click="go('registry')">模型登记</button><span class="state-pill" :class="qwen?.available ? 'on' : ''">{{ qwen?.available ? '已登记' : '不可用' }}</span></div>
        </div>
        <div class="comp-head">抠图模型</div>
        <div class="tier" :class="{ on: !state.settings.bgModel }" @click="updateSettings({ bgModel: null })">
          <span class="dot"></span>
          <div class="tier-main"><b>自动（优先 HR-matting）</b><span class="tier-meta">按已安装档位自动选择</span></div>
          <span class="state-pill">自动</span>
        </div>
        <div v-for="v in (comfy?.bgVariants || [])" :key="'bgopt-' + v.name" class="tier" :class="{ on: state.settings.bgModel === v.name }" @click="updateSettings({ bgModel: v.name })">
          <span class="dot"></span>
          <div class="tier-main"><b>{{ v.name === 'BiRefNet_512x512' ? '512 · 快速' : v.name === 'BiRefNet-matting' ? 'matting · 毛发边缘' : v.name === 'BiRefNet-HR-matting' ? 'HR-matting · 高质量' : v.name }}</b><span class="tier-meta">{{ v.name }} · {{ v.installed ? '已安装' : '未安装，首次生成自动下载' }}</span></div>
          <span class="state-pill" :class="v.installed ? 'on' : ''">{{ v.installed ? '已安装' : '未安装' }}</span>
        </div>
        <div class="group-note">当前生效：{{ comfy?.profile?.bgModel || '启动 ComfyUI 后显示' }}</div>
        <div class="set-row"><div class="set-label">边界</div><div class="set-ctl"><span class="hint-text">只连接本机 ComfyUI，不随包分发 Python、ComfyUI 或模型；生成前会暂时卸载视觉分析引擎，避免 8GB 显存冲突。</span></div></div>
      </div>

      <div v-else-if="section === 'viewprompts'" class="set-panel">
        <div class="gen-prompt-block" style="border-bottom:0">
          <div class="gen-prompts">
            <section v-for="p in ([['head','头部'],['front','正面'],['back','背面'],['side','侧面']] as const)" :key="p[0]" class="gen-prompt-view">
              <div class="gen-view-head">{{ p[1] }}</div>
              <label>
                <span class="gen-dir plus">正向</span>
                <textarea :value="generationPrompts[p[0]].positive" rows="4" maxlength="500" @change="setGenerationPrompt(p[0], 'positive', ($event.target as HTMLTextAreaElement).value)"></textarea>
              </label>
              <label>
                <span class="gen-dir minus">负向</span>
                <textarea :value="generationPrompts[p[0]].negative" rows="3" maxlength="500" @change="setGenerationPrompt(p[0], 'negative', ($event.target as HTMLTextAreaElement).value)"></textarea>
              </label>
            </section>
            <div class="gen-prompt-foot">
              <span class="hint-text">当前 Turbo 采样 CFG=1：负向词会并入正向作为排除指令，不做独立负向引导。</span>
              <button class="mini" @click="resetGenerationPrompts">恢复默认</button>
            </div>
          </div>
        </div>
      </div>

      <div v-else-if="section === 'runtime'" class="storage-shell">
        <div class="use-chips"><span v-for="chip in activeChips" :key="chip.k" class="use-chip" :class="{ off: chip.v === '未就绪' || chip.v === '未安装' }"><i>{{ chip.k }}</i>{{ chip.v }}</span></div>
        <div class="hint-text" style="padding:0 2px 8px">这里只管理运行时；模型地址、下载与档位在「模型登记」和业务页。</div>

        <div class="comp-head">环境自检</div>
        <div class="set-panel">
          <div class="set-row"><div class="set-label">自检</div><div class="set-ctl"><button class="mini" :disabled="selfChecking" @click="runSelfCheck">{{ selfChecking ? '检测中…' : '开始自检' }}</button><span class="hint-text">{{ selfCheckedAt ? '上次检测 ' + new Date(selfCheckedAt).toLocaleTimeString() : '会按设置启动 ComfyUI 后逐项检查' }}</span></div></div>
          <div v-for="item in selfChecks" :key="item.id" class="comp">
            <div class="comp-main"><b>{{ item.label }}</b><span class="comp-meta">{{ item.detail }}</span></div>
            <div class="comp-side"><span class="state-pill" :class="checkClass(item.level)">{{ checkText(item.level) }}</span></div>
          </div>
        </div>

        <div class="comp-head">ComfyUI 后端</div>
        <div class="set-panel">
          <div class="set-row"><div class="set-label">ComfyUI 目录</div><div class="set-ctl"><span class="path">{{ state.settings.comfyDir || (state.settings.comfyAutoDetect !== false ? '自动检测' : '未配置') }}</span><span v-if="!state.settings.comfyDir && state.settings.comfyAutoDetect !== false && comfy?.dir" class="hint-text">当前使用：{{ comfy.dir }}</span><span v-if="!state.settings.comfyDir && state.settings.comfyAutoDetect === false" class="hint-text">自动检测已关闭</span><button class="mini" @click="pickComfy">选择</button><button v-if="state.settings.comfyDir || state.settings.comfyAutoDetect !== false" class="mini" @click="clearComfyPaths">清除</button></div></div>
          <div class="set-row"><div class="set-label">Python</div><div class="set-ctl"><span class="path">{{ state.settings.comfyPython || (state.settings.comfyAutoDetect !== false ? '自动检测' : '未配置') }}</span><span v-if="!state.settings.comfyPython && state.settings.comfyAutoDetect !== false && comfy?.python" class="hint-text">当前使用：{{ comfy.python }}</span><span v-if="!state.settings.comfyPython && state.settings.comfyAutoDetect === false" class="hint-text">自动检测已关闭</span><button class="mini" @click="pickComfyPython">选择</button><button v-if="state.settings.comfyPython || state.settings.comfyAutoDetect !== false" class="mini" @click="clearComfyPaths">清除</button></div></div>
          <div class="set-row"><div class="set-label">端口</div><div class="set-ctl"><input class="param-num" type="number" min="1024" max="65535" step="1" :value="state.settings.comfyPort" @change="updateSettings({ comfyPort: Number(($event.target as HTMLInputElement).value) })" /><span class="hint-text">默认 8188；占用时自动换端口</span></div></div>
          <div class="set-row"><div class="set-label">自动启动</div><div class="set-ctl"><label class="switch"><input type="checkbox" :checked="state.settings.comfyAutoStart" @change="updateSettings({ comfyAutoStart: ($event.target as HTMLInputElement).checked })" /><span></span></label><span class="hint-text">生成时若未运行，由应用启动并在退出时关闭自己启动的实例</span></div></div>
          <div class="set-row"><div class="set-label">空闲释放</div><div class="set-ctl"><input class="param-num" type="number" min="0" max="120" step="1" :value="state.settings.comfyIdleMinutes" @change="updateSettings({ comfyIdleMinutes: Number(($event.target as HTMLInputElement).value) })" /><span class="hint-text">分钟；无生成任务时释放 ComfyUI 模型；0 表示不自动释放，默认 1</span></div></div>
          <div class="set-row"><div class="set-label">后端状态</div><div class="set-ctl"><button class="mini" :disabled="comfyLoading" @click="refreshComfy(true)">{{ comfyLoading ? '检测中…' : '重新检测' }}</button><span class="hint-text">{{ comfyState }}</span></div></div>
        </div>

        <div class="comp-head">本地视觉引擎</div>
        <div class="set-panel">
        <div class="set-row"><div class="set-label">自动内存策略</div><div class="set-ctl"><label class="switch"><input type="checkbox" :checked="inference.autoMemory" @change="setInference({ autoMemory: ($event.target as HTMLInputElement).checked })" /><span></span></label><span class="hint-text">按显存自动决定 GPU 层数与 KV 位置；8G 自动分层</span></div></div>
        <template v-if="!inference.autoMemory">
          <div class="set-row"><div class="set-label">GPU 层数</div><div class="set-ctl"><input class="param-num" type="number" min="0" max="999" step="1" :value="inference.gpuLayers" @change="setInference({ gpuLayers: Number(($event.target as HTMLInputElement).value) })" /><span class="hint-text">99 / 999 表示尽量全部放显存</span></div></div>
          <div class="set-row"><div class="set-label">上下文长度</div><div class="set-ctl"><input class="param-num" type="number" min="1024" max="131072" step="1024" :value="inference.contextSize" @change="setInference({ contextSize: Number(($event.target as HTMLInputElement).value) })" /><span class="hint-text">tokens；默认 8192</span></div></div>
          <div class="set-row"><div class="set-label">KV 缓存精度</div><div class="set-ctl"><select :value="inference.kvType" @change="setInference({ kvType: ($event.target as HTMLSelectElement).value as 'f16' | 'q8_0' })"><option value="f16">F16（更准）</option><option value="q8_0">Q8_0（省显存）</option></select></div></div>
          <div class="set-row"><div class="set-label">KV 放显存</div><div class="set-ctl"><label class="switch"><input type="checkbox" :checked="inference.kvOffload" @change="setInference({ kvOffload: ($event.target as HTMLInputElement).checked })" /><span></span></label><span class="hint-text">关闭后 KV 放系统内存，省显存但更慢</span></div></div>
          <div class="set-row"><div class="set-label">模型内存映射</div><div class="set-ctl"><label class="switch"><input type="checkbox" :checked="inference.useMmap" @change="setInference({ useMmap: ($event.target as HTMLInputElement).checked })" /><span></span></label><span class="hint-text">开启使用 mmap；关闭则一次性读入内存</span></div></div>
        </template>
        <div v-else class="set-row"><div class="set-label">策略说明</div><div class="set-ctl"><span class="hint-text">检测到 NVIDIA 显卡时用 nvidia-smi 读取可用显存；其他显卡按 8G 估算。显存不足时自动分层并把 KV 放内存。</span></div></div>
        </div>
        <div class="set-panel">
          <div class="dir-row"><div class="dir-label">引擎目录</div><span class="path">{{ state.settings.engineDir || '应用托管目录' }}</span><button class="mini" @click="pickDir('engine')">更改</button></div>
          <div class="dir-row"><div class="dir-label">FFmpeg 目录</div><span class="path">{{ state.settings.ffmpegDir || '系统 PATH / 托管目录' }}</span><button class="mini" @click="pickDir('ffmpeg')">更改</button></div>
          <div class="dir-row"><div class="dir-label">其他搜索目录</div><span class="path">{{ state.settings.extraDirs.length ? state.settings.extraDirs.join('；') : '未添加' }}</span><button class="mini" @click="pickDir('extra')">添加</button><button v-if="state.settings.extraDirs.length" class="mini" @click="updateSettings({ extraDirs: [] })">清空</button></div>
        </div>
        <div class="comp-list">
          <div class="comp-head">已识别组件</div>
          <div class="comp-group">
            <div class="group-title">媒体工具</div>
            <div v-if="!validFfmpeg.length" class="comp-empty">未找到 FFmpeg / ffprobe</div>
            <div v-for="c in validFfmpeg" :key="c.id" class="comp"><span class="dot" :class="{ on: c.detail.ffmpeg === ffmpegActive }" role="radio" :aria-checked="c.detail.ffmpeg === ffmpegActive" :title="c.detail.ffmpeg === ffmpegActive ? '使用中' : '使用此组件'" @click="useFfmpeg(String(c.detail.ffmpeg))"></span><div class="comp-main"><b>{{ c.label }}</b><span class="comp-sub">{{ sourceLabel(c) }} · {{ c.version || '未知版本' }}</span><span class="comp-path" :title="c.path">{{ c.path }}</span></div><div class="comp-side"><span v-if="c.detail.ffmpeg === ffmpegActive" class="state-pill on">使用中</span></div></div>
          </div>
          <div class="comp-group">
            <div class="group-title">推理引擎</div>
            <div v-if="!validLlama.length" class="comp-empty">未找到 llama-server</div>
            <div v-for="c in validLlama" :key="c.id" class="comp"><span class="dot" :class="{ on: c.path === llamaActive }" role="radio" :aria-checked="c.path === llamaActive" :title="c.path === llamaActive ? '使用中' : '使用此组件'" @click="useLlama(c.path!)"></span><div class="comp-main"><b>{{ c.label }}</b><span class="comp-sub">{{ sourceLabel(c) }} · {{ c.detail.backend }}</span><span class="comp-path" :title="c.path">{{ c.path }}</span></div><div class="comp-side"><span v-if="c.path === llamaActive" class="state-pill on">使用中</span></div></div>
          </div>
          <div class="comp-group">
            <div class="group-title">语音引擎</div>
            <div v-if="!validWhisper.length" class="comp-empty">未找到 whisper-cli</div>
            <div v-for="c in validWhisper" :key="c.id" class="comp"><span class="dot" :class="{ on: c.path === state.components?.active.whisper }" role="radio" :aria-checked="c.path === state.components?.active.whisper" :title="c.path === state.components?.active.whisper ? '使用中' : '使用此组件'" @click="useWhisper(c.path!)"></span><div class="comp-main"><b>{{ c.label }}</b><span class="comp-sub">{{ sourceLabel(c) }} · {{ c.detail.backend }}</span><span class="comp-path" :title="c.path">{{ c.path }}</span></div><div class="comp-side"><span v-if="c.path === state.components?.active.whisper" class="state-pill on">使用中</span></div></div>
          </div>
          <div v-if="invalidComponents.length" class="comp-group">
            <div class="group-title">不可用候选</div>
            <button class="reveal" @click="showUnavailable = !showUnavailable">{{ showUnavailable ? '收起不可用候选' : `展开不可用候选（${invalidComponents.length}）` }}</button>
            <template v-if="showUnavailable">
              <div v-for="c in invalidComponents" :key="c.id" class="comp">
                <span class="dot frozen" title="不可用"></span>
                <div class="comp-main"><b>{{ c.label }}</b><span class="comp-sub" :title="c.path || ''">{{ sourceLabel(c) }} · {{ c.issues.join('；') || '不可用' }}</span></div>
              </div>
            </template>
          </div>
        </div>
        <div class="comp-list">
          <div class="comp-head">运行组件下载</div>
          <div v-if="!runtimeDownloads.length" class="comp-empty">没有可下载的运行组件</div>
          <div v-for="d in runtimeDownloads" :key="d.id" class="dl">
            <div class="comp-main"><b>{{ d.label }}</b><span class="comp-sub">{{ d.installed ? (d.by ? sourceLabel(d.by) + ' · ' + d.by.label : '已安装') : dlStatus(d) + ' · ' + dlSizeText(d) }}<span v-if="d.speed"> · {{ fmtBytes(d.speed) }}/s</span></span><div v-if="dlBusy(d)" class="pbar"><i :style="{ width: pct(d.received, d.total) + '%' }"></i></div></div>
            <div class="comp-side"><span v-if="d.installed" class="state-pill on">已就绪</span><button v-else-if="dlBusy(d)" class="mini" @click="cancel(d.id)">取消</button><button v-else class="mini" @click="downloadComponent(d.id)">{{ d.status === 'error' ? '重试' : '下载' }}</button></div>
          </div>
        </div>
      </div>

      <div v-else-if="section === 'registry'" class="storage-shell">
        <div class="comp-list">
          <div class="comp-head">视觉模型</div>
          <div v-for="t in TIERS" :key="'vreg-' + t" class="comp">
            <div class="comp-main"><b>{{ TIER_NAMES[t] }} · {{ VISION_TIER_LABELS[t] }}</b><span class="comp-path">{{ tierStatus('vision', t)?.path || '未扫描到' }}</span></div>
            <div class="comp-side">
              <button v-if="tierStatus('vision', t)?.installed" class="mini" @click="modifyTier(VISION_DL[t])">修改</button>
              <button v-else class="mini" :disabled="dlBusy(tierDownload(VISION_DL[t]) || { status: '' })" @click="downloadComponent(VISION_DL[t])">{{ dlBusy(tierDownload(VISION_DL[t]) || { status: '' }) ? '下载中…' : '下载' }}</button>
            </div>
          </div>
        </div>
        <div class="comp-list">
          <div class="comp-head">语音识别</div>
          <div v-for="t in TIERS" :key="'areg-' + t" class="comp">
            <div class="comp-main"><b>{{ TIER_NAMES[t] }} · {{ ASR_TIER_LABELS[t] }}</b><span class="comp-path">{{ tierStatus('asr', t)?.path || '未扫描到' }}</span></div>
            <div class="comp-side">
              <button v-if="tierStatus('asr', t)?.installed" class="mini" @click="modifyTier(ASR_DL[t])">修改</button>
              <button v-else class="mini" :disabled="dlBusy(tierDownload(ASR_DL[t]) || { status: '' })" @click="downloadComponent(ASR_DL[t])">{{ dlBusy(tierDownload(ASR_DL[t]) || { status: '' }) ? '下载中…' : '下载' }}</button>
            </div>
          </div>
        </div>
        <div class="comp-list">
          <div class="comp-head">四视图生成</div>
          <div class="comp">
            <div class="comp-main"><b>Qwen-Image 2.1 Turbo · int8</b><span class="comp-path">{{ qwen?.dir || '未扫描到' }}</span></div>
            <div class="comp-side"><button class="mini" @click="pickQwenDir">修改</button></div>
          </div>
        </div>
        <div class="hint-text" style="padding:8px 2px 12px">地址修改只影响对应档位；“下载”安装到应用托管目录。抠图模型在「运行组件」查看。</div>
      </div>

      <div v-else-if="section === 'data'" class="set-panel">
        <div class="set-row"><div class="set-label">素材库</div><div class="set-ctl"><span class="path">{{ state.library?.path || '未打开' }}</span><button class="mini" @click="openLibrary('open')">切换库</button></div></div>
        <div class="set-row"><div class="set-label">个体库</div><div class="set-ctl"><span class="path">{{ individual?.path || '未就绪' }}</span></div></div>
        <div class="set-row"><div class="set-label">说明</div><div class="set-ctl"><span class="hint-text">素材库与个体库都存放在用户目录；外部模型只登记路径，不复制文件。</span></div></div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.set-group{font-size:10px;color:var(--muted);letter-spacing:1.2px;padding:7px 10px 2px;border-top:1px solid var(--line2);margin-top:2px}
.set-group.first{border-top:0;margin-top:0;padding-top:2px}
.tier{display:flex;align-items:center;gap:11px;padding:9px 12px;border-bottom:1px solid var(--line2);cursor:pointer}
.tier:last-child{border-bottom:0}
.tier .dot,.comp .dot{width:14px;height:14px;border:1.5px solid var(--line);border-radius:50%;flex:0 0 auto;background:#fff}
.comp .dot{cursor:pointer}
.comp .dot.frozen{border-style:dashed;background:#F3EFE5;cursor:not-allowed;pointer-events:none}
.tier.on .dot,.comp .dot.on{border-color:var(--accent);background:var(--accent);box-shadow:inset 0 0 0 3px #fff}
.tier-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.tier-main b{font-size:12px;font-weight:600}
.tier-meta{font-size:10.5px;color:var(--muted)}
.group-note{font-size:10.5px;color:var(--muted);padding:8px 12px;background:#FAF7EF;border-top:1px solid var(--line2)}
.state-pill.warn{border-color:#E2D2A8;background:#F8F1DF;color:#7A5B22}
.state-pill.fail{border-color:#E2BEB8;background:#FBECEA;color:#A6332A}
</style>