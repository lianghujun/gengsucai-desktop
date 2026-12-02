import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { DEFAULT_REQUIRED_GROUPS, DEFAULT_TAG_THRESHOLD, DEFAULT_ANALYSIS_OPTIONS, DEFAULT_INFERENCE_OPTIONS, DEFAULT_PROMPT_EXTRAS, DEFAULT_GENERATION_PROMPTS, OLD_GENERATION_PROMPTS, DEFAULT_NOTIFICATION_PREFS } from '../shared/types'
import type { SettingsState, ThemeMode, CloseMode, AnalysisOptions, InferenceOptions, PromptExtras, GenerationPrompts, NotificationPrefs } from '../shared/types'

const DEFAULTS: SettingsState = {
  themeMode: 'light',
  closeMode: 'ask',
  lastLibrary: null,
  ffmpegDir: null,
  engineDir: null,
  modelDir: null,
  extraDirs: [],
  serviceUrl: null,
  ffmpegPath: null,
  llamaPath: null,
  modelPath: null,
  mmprojPath: null,
  whisperPath: null,
  asrModelPath: null,
  comfyDir: null,
  comfyPython: null,
  comfyPort: 8188,
  comfyAutoStart: true,
  comfyAutoDetect: true,
  comfyIdleMinutes: 1,
  autoAnalyze: true,
  quality: 'standard',
  individualQuality: 'standard',
  asrTier: 'standard',
  qwenModelDir: null,
  bgModel: null,
  tierSources: {},
  requiredGroups: [...DEFAULT_REQUIRED_GROUPS],
  tagThreshold: DEFAULT_TAG_THRESHOLD,
  filterOrder: [],
  analysisOptions: { ...DEFAULT_ANALYSIS_OPTIONS },
  inference: { ...DEFAULT_INFERENCE_OPTIONS },
  promptExtras: { ...DEFAULT_PROMPT_EXTRAS },
  generationPrompts: { ...DEFAULT_GENERATION_PROMPTS },
  notifications: { ...DEFAULT_NOTIFICATION_PREFS }
}

export function normalizeComfyIdleMinutes(v: unknown): number {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.max(0, Math.min(120, n)) : 1
}

export function normalizeComfyPort(v: unknown): number {
  const n = Math.round(Number(v))
  return Number.isFinite(n) && n >= 1024 && n <= 65535 ? n : 8188
}

export function normalizeAsrTier(v: unknown): QualityTier {
  return v === 'fast' || v === 'fine' || v === 'ultra' ? v : 'standard'
}

export function normalizeNotificationPrefs(raw: Partial<NotificationPrefs> | undefined): NotificationPrefs {
  return {
    background: raw?.background !== false,
    sound: raw?.sound === true
  }
}

const GENERATION_SLOTS = ['head', 'front', 'back', 'side'] as const

function promptText(v: unknown, fallback: string, allowEmpty = false): string {
  if (typeof v !== 'string') return fallback
  const text = v.trim().slice(0, 500)
  if (text) return text
  return allowEmpty ? '' : fallback
}

function promptPair(v: unknown, fallback: { positive: string; negative: string }): { positive: string; negative: string } {
  if (typeof v === 'string') return { positive: promptText(v, fallback.positive), negative: fallback.negative }
  const pair = v && typeof v === 'object' ? v as Record<string, unknown> : {}
  return {
    positive: promptText(pair.positive, fallback.positive),
    negative: promptText(pair.negative, fallback.negative, true)
  }
}

export function normalizeGenerationPrompts(raw: any): GenerationPrompts {
  return Object.fromEntries(
    GENERATION_SLOTS.map(key => [key, promptPair(raw?.[key], DEFAULT_GENERATION_PROMPTS[key])])
  ) as GenerationPrompts
}

export function migrateGenerationPrompts(raw: any): GenerationPrompts {
  const next = normalizeGenerationPrompts(raw)
  if (!raw || typeof raw !== 'object') return next
  for (const key of GENERATION_SLOTS) {
    if (typeof raw[key] === 'string' && OLD_GENERATION_PROMPTS.some(set => set[key] === raw[key])) {
      next[key] = { ...DEFAULT_GENERATION_PROMPTS[key] }
    }
  }
  return next
}

export function normalizeBgModel(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : null
}

export function normalizePromptExtras(raw: Partial<PromptExtras> | undefined): PromptExtras {
  const pick = (v: unknown) => typeof v === 'string' ? v.trim().slice(0, 2000) : ''
  return {
    frame: pick(raw?.frame),
    text: pick(raw?.text),
    summary: pick(raw?.summary),
    script: pick(raw?.script)
  }
}

export function normalizeInferenceOptions(raw: Partial<InferenceOptions> | undefined): InferenceOptions {
  const d = DEFAULT_INFERENCE_OPTIONS
  const layers = Number(raw?.gpuLayers)
  const ctx = Number(raw?.contextSize)
  return {
    autoMemory: raw?.autoMemory !== false,
    gpuLayers: Number.isFinite(layers) ? Math.max(0, Math.min(999, Math.round(layers))) : d.gpuLayers,
    contextSize: Number.isFinite(ctx) ? Math.max(1024, Math.min(131072, Math.round(ctx))) : d.contextSize,
    kvType: raw?.kvType === 'q8_0' ? 'q8_0' : 'f16',
    kvOffload: raw?.kvOffload !== false,
    useMmap: raw?.useMmap !== false
  }
}

export function normalizeAnalysisOptions(raw: Partial<AnalysisOptions> | undefined): AnalysisOptions {
  const d = DEFAULT_ANALYSIS_OPTIONS
  const n = (v: unknown, min: number, max: number, def: number) => {
    const x = Number(v)
    return Number.isFinite(x) ? Math.max(min, Math.min(max, x)) : def
  }
  return {
    maxShots: Math.round(n(raw?.maxShots, 1, 2000, d.maxShots)),
    sceneThreshold: Math.round(n(raw?.sceneThreshold, 0.05, 0.9, d.sceneThreshold) * 100) / 100,
    minShotMs: Math.round(n(raw?.minShotMs, 100, 3000, d.minShotMs)),
    longShotMs: Math.round(n(raw?.longShotMs, 2000, 60000, d.longShotMs)),
    splitChunkMs: Math.round(n(raw?.splitChunkMs, 1000, 30000, d.splitChunkMs)),
    fallbackMs: Math.round(n(raw?.fallbackMs, 1000, 30000, d.fallbackMs)),
    frameWidth: Math.round(n(raw?.frameWidth, 256, 1920, d.frameWidth))
  }
}

function file(): string {
  return path.join(app.getPath('userData'), 'settings.json')
}

export function loadSettings(): SettingsState {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'))
    if (raw && typeof raw === 'object' && 'generationShared' in raw) {
      delete raw.generationShared
      try { fs.writeFileSync(file(), JSON.stringify(raw, null, 2), 'utf8') } catch {}
    }
    return {
      ...DEFAULTS,
      ...raw,
      extraDirs: Array.isArray(raw.extraDirs) ? raw.extraDirs.filter((d: unknown) => typeof d === 'string' && d) : [],
      requiredGroups: Array.isArray(raw.requiredGroups) ? raw.requiredGroups.filter((k: unknown) => typeof k === 'string' && k) : [...DEFAULT_REQUIRED_GROUPS],
      tagThreshold: typeof raw.tagThreshold === 'number' && raw.tagThreshold >= 0 && raw.tagThreshold <= 1 ? raw.tagThreshold : DEFAULT_TAG_THRESHOLD,
      filterOrder: Array.isArray(raw.filterOrder) ? raw.filterOrder.filter((k: unknown) => typeof k === 'string' && k) : [],
      analysisOptions: normalizeAnalysisOptions(raw.analysisOptions),
      inference: normalizeInferenceOptions(raw.inference),
      promptExtras: normalizePromptExtras(raw.promptExtras),
      generationPrompts: migrateGenerationPrompts(raw.generationPrompts),
      individualQuality: normalizeAsrTier(raw.individualQuality),
      asrTier: normalizeAsrTier(raw.asrTier),
      qwenModelDir: typeof raw.qwenModelDir === 'string' && raw.qwenModelDir ? raw.qwenModelDir : null,
      bgModel: typeof raw.bgModel === 'string' && raw.bgModel ? raw.bgModel : null,
      tierSources: raw.tierSources && typeof raw.tierSources === 'object'
        ? Object.fromEntries(Object.entries(raw.tierSources).filter(([k, v]) => typeof k === 'string' && typeof v === 'string' && v))
        : {},
      comfyDir: typeof raw.comfyDir === 'string' && raw.comfyDir ? raw.comfyDir : null,
      comfyPython: typeof raw.comfyPython === 'string' && raw.comfyPython ? raw.comfyPython : null,
      comfyPort: normalizeComfyPort(raw.comfyPort),
      comfyAutoStart: raw.comfyAutoStart !== false,
      comfyAutoDetect: raw.comfyAutoDetect !== false,
      comfyIdleMinutes: normalizeComfyIdleMinutes(raw.comfyIdleMinutes),
      notifications: normalizeNotificationPrefs(raw.notifications)
    }
  } catch {
    return { ...DEFAULTS }
  }
}

export function saveSettings(next: SettingsState): void {
  fs.mkdirSync(path.dirname(file()), { recursive: true })
  fs.writeFileSync(file(), JSON.stringify(next, null, 2), 'utf8')
}

export function updateSetting<K extends keyof SettingsState>(key: K, value: SettingsState[K]): SettingsState {
  const s = loadSettings()
  s[key] = value
  saveSettings(s)
  return s
}

export function normalizeTheme(v: string): ThemeMode {
  return v === 'dark' || v === 'auto' ? v : 'light'
}

export function normalizeClose(v: string): CloseMode {
  return v === 'hide' || v === 'quit' ? v : 'ask'
}