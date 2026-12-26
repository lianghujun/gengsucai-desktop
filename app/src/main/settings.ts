import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { DEFAULT_NOTIFICATION_PREFS, DEFAULT_TASK_WORKSPACE_SETTINGS, DEFAULT_STORYBOARD_SETTINGS } from '../shared/types'
import { AGENT_GOAL_LIMIT_OPTIONS, AGENT_GOAL_TOKEN_OPTIONS, AGENT_GOAL_TURN_OPTIONS, AGENT_SUBAGENT_CONCURRENCY_OPTIONS, AGENT_SUBAGENT_TURN_OPTIONS, DEFAULT_AGENT_SETTINGS, normalizeThinkingLevel, type AgentModelConfig } from '../shared/agent'
import { EMPTY_MEDIA_DEFAULTS, normalizeMediaChannels, normalizeMediaDefaults, normalizeMediaKind } from '../shared/media'
import { DEFAULT_RENDER_SETTINGS, DEFAULT_SUBTITLE_STYLE, normalizeRenderSettings, normalizeSubtitleStyle } from '../shared/ai'
import type { AgentSettings } from '../shared/agent'
import { writeFileAtomic } from './atomic-write'
import type { SettingsState, ThemeMode, CloseMode, NotificationPrefs, CapabilitySettings, McpServerConfig, SkillConfig, TaskWorkspaceSettings, StoryboardSettings } from '../shared/types'
import { DEFAULT_SLASH_COMMANDS, isLegacyDefaultCommand, type SlashCommandConfig } from '../shared/commands'

const DEFAULTS: SettingsState = {
  themeMode: 'light',
  closeMode: 'ask',
  compatibilityRender: false,
  lastLibrary: null,
  engineDir: null,
  extraDirs: [],
  ffmpegPath: null,
  comfyDir: null,
  comfyPython: null,
  comfyPort: 8188,
  comfyAutoStart: true,
  comfyAutoDetect: true,
  comfyIdleMinutes: 1,
  qwenModelDir: null,
  commands: DEFAULT_SLASH_COMMANDS.map(item => ({ ...item })),
  notifications: { ...DEFAULT_NOTIFICATION_PREFS },
  agent: { ...DEFAULT_AGENT_SETTINGS },
  capabilities: { mcpServers: [], skills: [], skillDirs: [], mcpConfigPaths: [] },
  media: { ...EMPTY_MEDIA_DEFAULTS },
  mediaChannels: [],
  taskWorkspace: { ...DEFAULT_TASK_WORKSPACE_SETTINGS, readDirs: [] },
  storyboard: { ...DEFAULT_STORYBOARD_SETTINGS },
  subtitle: { ...DEFAULT_SUBTITLE_STYLE },
  render: { ...DEFAULT_RENDER_SETTINGS }
}

export function normalizeComfyIdleMinutes(v: unknown): number {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.max(0, Math.min(120, n)) : 1
}

export function normalizeStoryboardSettings(raw: Partial<StoryboardSettings> | undefined): StoryboardSettings {
  const value = raw || {}
  const n = Math.round(Number(value.drawCount))
  return {
    drawCount: Number.isFinite(n) && n >= 1 && n <= 3 ? n : DEFAULT_STORYBOARD_SETTINGS.drawCount,
    agentDraw: value.agentDraw !== false
  }
}

export function normalizeComfyPort(v: unknown): number {
  const n = Math.round(Number(v))
  return Number.isFinite(n) && n >= 1024 && n <= 65535 ? n : 8188
}

export function normalizeAgentSettings(raw: Partial<AgentSettings> | undefined): AgentSettings {
  const d = DEFAULT_AGENT_SETTINGS
  const value = raw as any
  const text = (v: unknown, max: number) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
  const num = (v: unknown, min: number, max: number, fallback: number) => {
    const n = Number(v)
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback
  }
  const models: AgentModelConfig[] = []
  const seen = new Set<string>()
  const push = (item: AgentModelConfig) => {
    if (seen.has(item.id)) return
    seen.add(item.id)
    models.push(item)
  }
  const readModel = (item: any): AgentModelConfig | null => {
    if (!item || typeof item !== 'object') return null
    if (item.api === 'local') return null
    const id = text(item.id, 80)
    if (!id) return null
    const api = item.api === 'anthropic' ? 'anthropic' : 'openai'
    const rawContext = Number(item.contextWindow)
    const rawOutput = Number(item.maxOutputTokens)
    const contextWindow = rawContext === 0 ? 0 : Math.round(num(item.contextWindow, 2048, 1_000_000, 128000))
    const legacyVendor = typeof item.mediaProtocol === 'string' && item.mediaProtocol !== 'openai'
    return {
      id,
      name: text(item.name, 60) || text(item.model, 60) || id,
      api,
      baseUrl: text(item.baseUrl, 500) || '',
      model: text(item.model, 200) || '',
      keyCipher: typeof item.keyCipher === 'string' && item.keyCipher ? item.keyCipher : null,
      contextWindow: contextWindow === 400000 ? 512000 : contextWindow,
      maxOutputTokens: rawOutput === 0 ? 0 : Math.round(num(item.maxOutputTokens, 256, 131072, 4096)),
      vision: item.vision === true,
      imageApi: item.imageApi === 'gpt-image' ? 'gpt-image' : 'dall-e',
      outputs: {
        image: !legacyVendor && item.outputs?.image === true,
        audio: !legacyVendor && item.outputs?.audio === true
      },
      enabled: item.enabled !== false,
      thinking: (() => {
        const thinking = {
          enabled: item.thinking?.enabled === true,
          param: text(item.thinking?.param, 80) || '',
          value: text(item.thinking?.value, 300) || ''
        }
        return { ...thinking, level: normalizeThinkingLevel(item.thinking?.level, thinking) }
      })()
    }
  }
  if (Array.isArray(value?.models)) {
    for (const item of value.models.slice(0, 30)) {
      const model = readModel(item)
      if (model) push(model)
    }
  }
  const legacyRemote = value?.provider === 'openai' || value?.provider === 'anthropic'
  if (!models.length && legacyRemote && value?.remoteBaseUrl && value?.remoteModel) {
    push({
      id: 'legacy-remote',
      name: text(value.remoteModel, 60) || '外部模型',
      api: value.provider === 'anthropic' ? 'anthropic' : 'openai',
      baseUrl: text(value.remoteBaseUrl, 500) || '',
      model: text(value.remoteModel, 200) || '',
      keyCipher: typeof value.remoteKeyCipher === 'string' && value.remoteKeyCipher ? value.remoteKeyCipher : null,
      contextWindow: 128000,
      maxOutputTokens: 16384,
      vision: true,
      imageApi: 'dall-e',
      outputs: { image: false, audio: false },
      thinking: { enabled: false, param: '', value: '', level: 'off' },
      enabled: true
    })
  }
  const enabledModels = models.filter(model => model.enabled)
  const requested = text(value?.activeModelId, 80)
  const legacyActive = legacyRemote ? 'legacy-remote' : ''
  const activeModelId = requested && enabledModels.some(model => model.id === requested)
    ? requested
    : (enabledModels.some(model => model.id === legacyActive) ? legacyActive : (enabledModels[0]?.id || ''))
  const requestedAnalysis = text(value?.analysisModelId, 80)
  const analysisModelId = requestedAnalysis && enabledModels.some(model => model.id === requestedAnalysis)
    ? requestedAnalysis
    : (enabledModels.find(model => model.vision)?.id || '')
  const goalTurns = Number(value?.goalTurns)
  const goalLimitMs = Number(value?.goalLimitMs)
  const goalTokenBudget = Number(value?.goalTokenBudget)
  const subagentMaxPerTurn = Number(value?.subagentMaxPerTurn)
  const subagentMaxConcurrent = Number(value?.subagentMaxConcurrent)
  return {
    activeModelId,
    analysisModelId,
    autonomy: value?.autonomy === 'chat' || value?.autonomy === 'full' ? value.autonomy : 'smart',
    models,
    temperature: num(value?.temperature, 0, 2, d.temperature),
    goalTurns: (AGENT_GOAL_TURN_OPTIONS as readonly number[]).includes(goalTurns) ? goalTurns : d.goalTurns,
    goalLimitMs: (AGENT_GOAL_LIMIT_OPTIONS as readonly number[]).includes(goalLimitMs) ? goalLimitMs : d.goalLimitMs,
    goalTokenBudget: (AGENT_GOAL_TOKEN_OPTIONS as readonly number[]).includes(goalTokenBudget) ? goalTokenBudget : d.goalTokenBudget,
    subagentMaxPerTurn: (AGENT_SUBAGENT_TURN_OPTIONS as readonly number[]).includes(subagentMaxPerTurn) ? subagentMaxPerTurn : d.subagentMaxPerTurn,
    subagentMaxConcurrent: (AGENT_SUBAGENT_CONCURRENCY_OPTIONS as readonly number[]).includes(subagentMaxConcurrent) ? subagentMaxConcurrent : d.subagentMaxConcurrent
  }
}

export function normalizeCapabilities(raw: Partial<CapabilitySettings> | undefined): CapabilitySettings {
  const text = (v: unknown, max = 500): string => typeof v === 'string' ? v.trim().slice(0, max) : ''
  const env = (v: unknown): Record<string, string> => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    return Object.fromEntries(Object.entries(v as Record<string, unknown>)
      .filter(([k, val]) => k && typeof val === 'string').slice(0, 80)
      .map(([k, val]) => [k.slice(0, 120), String(val).slice(0, 2000)]))
  }
  const headers = env
  const toolNames = (v: unknown): string[] | null => {
    if (!Array.isArray(v)) return null
    return [...new Set(v.filter((name): name is string => typeof name === 'string' && !!name.trim()).map(name => name.trim().slice(0, 200)))].slice(0, 400)
  }
  const servers: McpServerConfig[] = []
  const seen = new Set<string>()
  for (const rawItem of Array.isArray(raw?.mcpServers) ? raw!.mcpServers! : []) {
    const item = rawItem as any
    const id = text(item?.id, 120) || ('mcp-' + servers.length)
    if (seen.has(id)) continue
    seen.add(id)
    const transport = item?.transport === 'http' || item?.transport === 'sse' ? item.transport : 'stdio'
    const args = Array.isArray(item?.args) ? item.args.filter((v: unknown) => typeof v === 'string').slice(0, 40).map((v: string) => v.slice(0, 500)) : []
    const n = Number(item?.idleMinutes)
    servers.push({
      id,
      name: text(item?.name, 80) || id,
      transport,
      command: text(item?.command, 500) || null,
      args,
      cwd: text(item?.cwd, 500) || null,
      env: env(item?.env),
      headers: headers(item?.headers),
      timeoutMs: Number.isFinite(Number(item?.timeoutMs)) ? Math.max(5000, Math.min(300000, Math.round(Number(item.timeoutMs)))) : 60000,
      url: text(item?.url, 800) || null,
      authMode: item?.authMode === 'oauth' ? 'oauth' : 'none',
      oauthScopes: text(item?.oauthScopes, 500) || '',
      enabled: item?.enabled !== false,
      idleMinutes: Number.isFinite(n) ? Math.max(0, Math.min(120, Math.round(n))) : 10,
      pinned: item?.pinned === true,
      allowWrite: item?.allowWrite === true,
      allowDestructive: item?.allowDestructive === true,
      confirmWrite: item?.confirmWrite !== false,
      enabledTools: toolNames(item?.enabledTools),
      source: item?.source === 'scan' ? 'scan' : 'manual',
      sourcePath: text(item?.sourcePath, 800) || null
    })
  }
  const skills: SkillConfig[] = []
  const seenSkill = new Set<string>()
  for (const rawItem of Array.isArray(raw?.skills) ? raw!.skills! : []) {
    const item = rawItem as any
    const id = text(item?.id, 160) || ('skill-' + skills.length)
    if (seenSkill.has(id)) continue
    seenSkill.add(id)
    const allowed = Array.isArray(item?.allowedTools) ? item.allowedTools.filter((v: unknown) => typeof v === 'string').slice(0, 80) : []
    skills.push({
      id,
      name: text(item?.name, 120) || id,
      slug: text(item?.slug, 160) || '',
      description: text(item?.description, 500),
      version: text(item?.version, 60) || null,
      dir: text(item?.dir, 1000),
      source: item?.source === 'builtin' || item?.source === 'user' ? item.source : 'scan',
      enabled: item?.enabled !== false,
      loaded: item?.loaded === true,
      hasScripts: item?.hasScripts === true,
      allowedTools: allowed
    })
  }
  return {
    mcpServers: servers,
    skills: skills.slice(0, 500),
    skillDirs: Array.isArray(raw?.skillDirs) ? raw.skillDirs.filter((v): v is string => typeof v === 'string' && !!v).slice(0, 40) : [],
    mcpConfigPaths: Array.isArray(raw?.mcpConfigPaths) ? raw.mcpConfigPaths.filter((v): v is string => typeof v === 'string' && !!v).slice(0, 40) : []
  }
}

export function normalizeTaskWorkspace(raw: Partial<TaskWorkspaceSettings> | undefined): TaskWorkspaceSettings {
  const d = DEFAULT_TASK_WORKSPACE_SETTINGS
  const days = Math.round(Number(raw?.retentionDays))
  const quota = Math.round(Number(raw?.quotaMb))
  const dirs = Array.isArray(raw?.readDirs)
    ? [...new Set(raw!.readDirs.filter((v): v is string => typeof v === 'string' && !!v.trim()).map(v => v.trim().slice(0, 500)))].slice(0, 20)
    : []
  return {
    root: typeof raw?.root === 'string' && raw.root.trim() ? raw.root.trim().slice(0, 500) : null,
    retentionDays: Number.isFinite(days) ? Math.max(1, Math.min(365, days)) : d.retentionDays,
    quotaMb: Number.isFinite(quota) ? Math.max(16, Math.min(8192, quota)) : d.quotaMb,
    readDirs: dirs
  }
}

export function normalizeNotificationPrefs(raw: Partial<NotificationPrefs> | undefined): NotificationPrefs {
  return {
    background: raw?.background !== false,
    sound: raw?.sound === true
  }
}

export function normalizeSlashCommands(raw: unknown): SlashCommandConfig[] {
  if (!Array.isArray(raw)) return DEFAULT_SLASH_COMMANDS.map(item => ({ ...item }))
  const defaults = new Map(DEFAULT_SLASH_COMMANDS.map(item => [item.name, item]))
  const out: SlashCommandConfig[] = []
  const seen = new Set<string>()
  for (const item of raw.slice(0, 50)) {
    if (!item || typeof item !== 'object') continue
    const name = String((item as any).name || '').trim().replace(/^\/+/, '').replace(/\s+/g, '').slice(0, 20)
    let template = String((item as any).template || '').trim().slice(0, 8000)
    if (!name || !template) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const preset = defaults.get(name)
    const legacy = isLegacyDefaultCommand(name, template)
    if (legacy && preset) template = preset.template
    out.push({
      name,
      title: String((item as any).title || preset?.title || name).trim().slice(0, 40) || name,
      description: legacy && preset ? preset.description : String((item as any).description || preset?.description || '').trim().slice(0, 120),
      template,
      enabled: (item as any).enabled !== false,
      mediaKind: normalizeMediaKind((item as any).mediaKind) || (legacy ? preset?.mediaKind ?? null : preset?.mediaKind ?? null)
    })
  }
  return out
}

function file(): string {
  return path.join(app.getPath('userData'), 'settings.json')
}

function backupCorruptSettings(): void {
  try {
    const pathValue = file()
    if (!fs.existsSync(pathValue)) return
    const backup = `${pathValue}.corrupt-${Date.now()}.bak`
    fs.copyFileSync(pathValue, backup)
    console.error(`[settings] settings.json 无法读取，已备份到 ${backup}，本次使用默认设置`)
  } catch {}
}

export function loadSettings(): SettingsState {
  let raw: any
  try {
    raw = JSON.parse(fs.readFileSync(file(), 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('settings.json 不是对象')
  } catch (error: any) {
    if (error?.code !== 'ENOENT') backupCorruptSettings()
    return { ...DEFAULTS }
  }
  try {
    if (raw && typeof raw === 'object' && 'generationShared' in raw) {
      delete raw.generationShared
      try { fs.writeFileSync(file(), JSON.stringify(raw, null, 2), 'utf8') } catch {}
    }
    const legacyFfmpegDir = raw && typeof raw === 'object' && typeof raw.ffmpegDir === 'string' && raw.ffmpegDir ? raw.ffmpegDir : null
    if (raw && typeof raw === 'object') {
      for (const key of ['platforms', 'ffmpegDir', 'whisperPath', 'asrModelPath', 'asrTier', 'individualQuality', 'autoAnalyze', 'quality', 'modelDir', 'serviceUrl', 'llamaPath', 'modelPath', 'mmprojPath', 'sherpaNodeDir', 'sherpaAsrModel', 'sherpaVadModel', 'sherpaSeparationModel', 'sherpaSegmentationModel', 'sherpaEmbeddingModel', 'tierSources', 'inference', 'imageModels', 'activeImageModelId', 'promptExtras', 'requiredGroups', 'tagThreshold', 'filterOrder']) delete raw[key]
    }
    if (raw && raw.capabilities && typeof raw.capabilities === 'object') delete raw.capabilities.mcpMediaBindings
    return {
      ...DEFAULTS,
      ...raw,
      compatibilityRender: raw.compatibilityRender === true,
      extraDirs: Array.isArray(raw.extraDirs) ? raw.extraDirs.filter((d: unknown) => typeof d === 'string' && d) : [],
      qwenModelDir: typeof raw.qwenModelDir === 'string' && raw.qwenModelDir ? raw.qwenModelDir : null,
      commands: normalizeSlashCommands(raw.commands),
      engineDir: typeof raw.engineDir === 'string' && raw.engineDir ? raw.engineDir : legacyFfmpegDir,
      comfyDir: typeof raw.comfyDir === 'string' && raw.comfyDir ? raw.comfyDir : null,
      comfyPython: typeof raw.comfyPython === 'string' && raw.comfyPython ? raw.comfyPython : null,
      comfyPort: normalizeComfyPort(raw.comfyPort),
      comfyAutoStart: raw.comfyAutoStart !== false,
      comfyAutoDetect: raw.comfyAutoDetect !== false,
      comfyIdleMinutes: normalizeComfyIdleMinutes(raw.comfyIdleMinutes),
      notifications: normalizeNotificationPrefs(raw.notifications),
      agent: normalizeAgentSettings(raw.agent),
      capabilities: normalizeCapabilities(raw.capabilities),
      media: normalizeMediaDefaults(raw.media),
      mediaChannels: normalizeMediaChannels(raw.mediaChannels),
      taskWorkspace: normalizeTaskWorkspace(raw.taskWorkspace),
      storyboard: normalizeStoryboardSettings(raw.storyboard),
      subtitle: normalizeSubtitleStyle(raw.subtitle),
      render: normalizeRenderSettings(raw.render, DEFAULT_RENDER_SETTINGS)
    }
  } catch (error) {
    backupCorruptSettings()
    console.error('[settings] 设置规范化失败，本次使用默认设置', error)
    return { ...DEFAULTS }
  }
}

export function saveSettings(next: SettingsState): void {
  writeFileAtomic(file(), JSON.stringify(next, null, 2))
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