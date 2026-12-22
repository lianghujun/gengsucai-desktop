import type { MediaKind } from './media'

export type AgentProviderId = 'openai' | 'anthropic'

export type AgentMediaProtocol = 'openai' | 'bailian' | 'kling' | 'minimax' | 'jimeng' | 'vidu'

export interface AgentModelOutputs {
  image: boolean
  video: boolean
  audio: boolean
}

export type AgentThinkingLevel = 'off' | 'low' | 'medium' | 'high' | 'max' | 'custom'

export interface AgentModelThinking {
  enabled: boolean
  param: string
  value: string
  level?: AgentThinkingLevel
}

export interface AgentModelConfig {
  id: string
  name: string
  api: 'openai' | 'anthropic'
  baseUrl: string
  model: string
  keyCipher: string | null
  contextWindow: number
  maxOutputTokens: number
  vision: boolean
  mediaProtocol: AgentMediaProtocol
  imageApi: AgentImageApi
  outputs: AgentModelOutputs
  thinking: AgentModelThinking
  enabled: boolean
}

export function isModelEnabled(model: Pick<AgentModelConfig, 'enabled'>): boolean {
  return model.enabled !== false
}

export function enabledAgentModels(models: AgentModelConfig[]): AgentModelConfig[] {
  return models.filter(isModelEnabled)
}

export const AGENT_MEDIA_PROTOCOLS: AgentMediaProtocol[] = ['openai', 'bailian', 'kling', 'minimax', 'jimeng', 'vidu']

export type AgentImageApi = 'dall-e' | 'gpt-image'

export const AGENT_IMAGE_APIS: { value: AgentImageApi; label: string }[] = [
  { value: 'dall-e', label: 'DALL·E 尺寸（1792×1024）' },
  { value: 'gpt-image', label: 'GPT-Image 尺寸（1536×1024）' }
]

export function modelSupportsMediaKind(model: AgentModelConfig, kind: MediaKind): boolean {
  if (!model.outputs?.[kind]) return false
  if (model.mediaProtocol === 'openai') return kind === 'image' || kind === 'audio'
  if (model.mediaProtocol === 'bailian') return true
  return kind === 'video'
}

export function parseThinkingValue(value: string): unknown {
  const text = String(value || '').trim()
  if (!text) return true
  try { return JSON.parse(text) } catch { return text }
}

export interface ThinkingRequestParams {
  [key: string]: unknown
}

const THINKING_LEVELS: AgentThinkingLevel[] = ['off', 'low', 'medium', 'high', 'max', 'custom']
const THINKING_BUDGETS: Record<'low' | 'medium' | 'high' | 'max', number> = { low: 1024, medium: 2048, high: 4096, max: 8192 }

export function thinkingLevelFromLegacy(thinking: AgentModelThinking | undefined): AgentThinkingLevel {
  if (!thinking?.enabled) return 'off'
  const param = String(thinking.param || '').trim()
  const value = parseThinkingValue(thinking.value)
  if (param === 'enable_thinking') return value === false ? 'off' : 'medium'
  if (param === 'reasoning_effort') {
    const text = String(value || '').toLowerCase()
    if (text === 'none') return 'off'
    if (text === 'minimal' || text === 'low') return 'low'
    if (text === 'max' || text === 'xhigh') return 'max'
    if (text === 'high') return 'high'
    return 'medium'
  }
  if (param === 'thinking') {
    const record = value as Record<string, unknown> | null
    if (record && typeof record === 'object' && record.type === 'disabled') return 'off'
    const budget = Number(record?.budget_tokens)
    if (Number.isFinite(budget) && budget > 0) {
      if (budget <= 1024) return 'low'
      if (budget <= 2048) return 'medium'
      if (budget <= 4096) return 'high'
      return 'max'
    }
    return 'medium'
  }
  return param ? 'custom' : 'medium'
}

export function normalizeThinkingLevel(level: unknown, thinking: AgentModelThinking): AgentThinkingLevel {
  return THINKING_LEVELS.includes(level as AgentThinkingLevel) ? level as AgentThinkingLevel : thinkingLevelFromLegacy(thinking)
}

export function effectiveThinkingLevel(model: Pick<AgentModelConfig, 'thinking'>): AgentThinkingLevel {
  return model.thinking?.level ? normalizeThinkingLevel(model.thinking.level, model.thinking) : thinkingLevelFromLegacy(model.thinking)
}

function thinkingBudget(level: 'low' | 'medium' | 'high' | 'max', maxOutputTokens: number): number {
  const output = maxOutputTokens > 0 ? maxOutputTokens : DEFAULT_OUTPUT_TOKENS
  return Math.max(512, Math.min(THINKING_BUDGETS[level], Math.floor(output / 2)))
}

function thinkingEndpoint(model: AgentModelConfig): 'anthropic' | 'deepseek' | 'bailian' | 'openai' | 'compatible' {
  if (model.api === 'anthropic') return 'anthropic'
  const url = String(model.baseUrl || '').toLowerCase()
  if (url.includes('api.deepseek.com') || /deepseek/i.test(String(model.model || ''))) return 'deepseek'
  if (url.includes('maas.aliyuncs.com') || url.includes('dashscope.aliyuncs.com') || url.includes('bailian')) return 'bailian'
  if (url.includes('api.openai.com')) return 'openai'
  return 'compatible'
}

export function thinkingRequestParams(model: AgentModelConfig, override?: AgentThinkingLevel): ThinkingRequestParams {
  const thinking = model.thinking
  if (!thinking) return {}
  const configured = effectiveThinkingLevel(model)
  const level = configured === 'custom' ? 'custom' : (override && override !== 'custom' ? override : configured)
  if (level === 'custom') {
    if (!thinking.enabled) return {}
    const param = String(thinking.param || '').trim()
    if (!param) return {}
    return { [param]: parseThinkingValue(thinking.value) }
  }
  const endpoint = thinkingEndpoint(model)
  if (level === 'off') {
    if (endpoint === 'anthropic') return {}
    if (endpoint === 'deepseek') return { thinking: { type: 'disabled' } }
    if (endpoint === 'openai') return /^(gpt-5|o\d|o-)/i.test(model.model) ? { reasoning_effort: 'minimal' } : {}
    return { enable_thinking: false }
  }
  if (endpoint === 'anthropic') {
    const limit = Math.max(1024, Math.floor((model.maxOutputTokens > 0 ? model.maxOutputTokens : DEFAULT_OUTPUT_TOKENS) / 2))
    return { thinking: { type: 'enabled', budget_tokens: Math.min(THINKING_BUDGETS[level], limit) } }
  }
  if (endpoint === 'deepseek') return { thinking: { type: 'enabled' }, reasoning_effort: level === 'low' ? 'low' : level === 'max' ? 'max' : 'high' }
  if (endpoint === 'openai') return { reasoning_effort: level === 'max' ? 'high' : level }
  return { enable_thinking: true, thinking_budget: thinkingBudget(level, model.maxOutputTokens) }
}

export type AgentAutonomy = 'chat' | 'smart' | 'full'

export interface AgentSettings {
  activeModelId: string
  analysisModelId: string
  autonomy: AgentAutonomy
  models: AgentModelConfig[]
  temperature: number
  goalTurns: number
  goalLimitMs: number
  goalTokenBudget: number
  subagentMaxPerTurn: number
  subagentMaxConcurrent: number
}

export const AGENT_GOAL_TURN_OPTIONS = [20, 50, 0] as const
export const AGENT_GOAL_LIMIT_OPTIONS = [1800000, 7200000, 0] as const
export const AGENT_GOAL_TOKEN_OPTIONS = [5000000, 20000000, 0] as const
export const AGENT_SUBAGENT_TURN_OPTIONS = [4, 8, 16] as const
export const AGENT_SUBAGENT_CONCURRENCY_OPTIONS = [1, 2, 3, 4] as const

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  activeModelId: '',
  analysisModelId: '',
  autonomy: 'smart',
  models: [],
  temperature: 0.2,
  goalTurns: 20,
  goalLimitMs: 7200000,
  goalTokenBudget: 20000000,
  subagentMaxPerTurn: 8,
  subagentMaxConcurrent: 3
}

export const UNCONFIGURED_AGENT_MODEL: AgentModelConfig = {
  id: '',
  name: '未配置模型',
  api: 'openai',
  baseUrl: '',
  model: '',
  keyCipher: null,
  contextWindow: 128000,
  maxOutputTokens: 16384,
  vision: false,
  mediaProtocol: 'openai',
  imageApi: 'dall-e',
  outputs: { image: false, video: false, audio: false },
  thinking: { enabled: false, param: '', value: '', level: 'off' },
  enabled: false
}

export function activeAgentModel(settings: AgentSettings): AgentModelConfig {
  const enabled = enabledAgentModels(settings.models)
  return enabled.find(model => model.id === settings.activeModelId)
    || enabled[0]
    || UNCONFIGURED_AGENT_MODEL
}

export const DEFAULT_OUTPUT_TOKENS = 16384

export const AGENT_TRUNCATED_MESSAGE = '模型输出达到长度上限，本次回答未完成。已保留当前进度，可直接继续；或调高单次输出上限后重试。'
export const AGENT_TRUNCATED_THINKING_MESSAGE = '模型在思考阶段用完了单次输出上限，还没有生成正文或工具调用。已保留当前进度，可直接继续；或调高单次输出上限、关闭思考后重试。'

export function defaultContextWindow(_api: AgentModelConfig['api']): number {
  return 128000
}

export function resolvedContextWindow(model: Pick<AgentModelConfig, 'api' | 'contextWindow'>): number {
  const value = Number(model.contextWindow)
  return Number.isFinite(value) && value > 0 ? value : defaultContextWindow(model.api)
}

export function resolvedMaxOutputTokens(model: Pick<AgentModelConfig, 'maxOutputTokens'>): number {
  const value = Number(model.maxOutputTokens)
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_OUTPUT_TOKENS
}

export type AgentRefKind = 'project' | 'episode' | 'scene' | 'shot' | 'cast' | 'sound' | 'keyframe' | 'file' | 'workspace' | 'asset' | 'individual' | 'skill' | 'mcp'

export interface AgentRef {
  kind: AgentRefKind
  id: string
  label: string
}

export type AgentAttachmentKind = 'image' | 'text' | 'file'

export interface AgentAttachment {
  id: string
  kind: AgentAttachmentKind
  name: string
  mime: string
  size: number
  dataUrl?: string
  text?: string
  sourcePath?: string
  workspacePath?: string
}

export interface AgentToolCallView {
  id: string
  name: string
  args: Record<string, unknown>
  summary?: string
  result?: unknown
  error?: string
}

export type AgentStepView =
  | { kind: 'thinking'; text: string }
  | { kind: 'narration'; text: string }
  | { kind: 'tool'; id: string }

export type AgentAutoOrigin = 'background' | 'auto_continue' | 'goal' | 'resume'

export interface AgentMessageView {
  id: number
  turnId: string
  role: 'user' | 'assistant'
  content: string
  origin?: AgentAutoOrigin
  refs: AgentRef[]
  attachments?: AgentAttachment[]
  thinking: string[]
  toolCalls: AgentToolCallView[]
  steps?: AgentStepView[]
  interrupted?: boolean
  truncated?: boolean
  undoAvailable?: boolean
  createdAt: string
}

export interface AgentTurnView {
  id: string
  projectId: number
  status: 'running' | 'done' | 'incomplete' | 'failed' | 'cancelled' | 'paused'
  provider: AgentProviderId
  model: string | null
  startedAt: string
  finishedAt: string | null
  error: string | null
}

export interface AgentSessionView {
  id: string
  projectId: number
  title: string
  createdAt: string
  updatedAt: string
  usage?: { turns: number; usedTokens: number }
}

export interface AgentCompactionView {
  id: number
  summary: string
  tokens: number
  model?: string
  createdAt: string
}

export interface AgentContextUsage {
  usedTokens: number
  budget: number
  percent: number
  breakdown?: {
    system: number
    tools: number
    summary: number
    messages: number
  }
}

export interface AgentUsageTurnView {
  turnId: string
  createdAt: string
  usedTokens: number
  peakTokens: number
  providerInputTokens: number | null
  providerOutputTokens: number | null
  steps: number
  compacted: boolean
}

export interface AgentSessionUsage {
  turns: number
  systemTokens: number
  toolTokens: number
  summaryTokens: number
  messageTokens: number
  usedTokens: number
  providerInputTokens: number
  providerOutputTokens: number
  peakTokens: number
  steps: number
  compacted: number
  recent: AgentUsageTurnView[]
}

export type AgentGoalStatus = 'running' | 'paused' | 'completed' | 'cancelled' | 'failed'

export interface AgentGoalRunView {
  id: string
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'paused'
  tokens: number
  error: string | null
  startedAt: string
  finishedAt: string | null
}

export interface AgentGoalView {
  id: string
  projectId: number
  sessionId: string
  objective: string
  maxTurns: number
  turnsUsed: number
  limitMs: number
  tokenBudget: number
  usedTokens: number
  status: AgentGoalStatus
  stopReason: 'time_budget' | 'token_budget' | null
  error: string | null
  budgetStartedAt: string
  createdAt: string
  updatedAt: string
  runs?: AgentGoalRunView[]
}

export interface AgentQueueItemView {
  id: string
  content: string
  refs: AgentRef[]
  attachments: AgentAttachment[]
  createdAt: string
}

export interface AgentQuestionOption {
  label: string
  description?: string
}

export interface AgentQuestionRequest {
  question: string
  header?: string
  options: AgentQuestionOption[]
  multiSelect?: boolean
  allowOther?: boolean
}

export interface AgentQuestionAnswer {
  answer: string
  selected: string[]
  other: string
}

export interface AgentResumeQuestion {
  callId: string
  request: AgentQuestionRequest
}

export interface AgentResumeView {
  turnId: string
  reason: string
  createdAt: string
  question?: AgentResumeQuestion | null
}

export interface AgentHistory {
  sessionId: string
  sessions: AgentSessionView[]
  compactions: AgentCompactionView[]
  contextUsage: AgentContextUsage
  usage?: AgentSessionUsage
  turns: AgentTurnView[]
  messages: AgentMessageView[]
  summary: string | null
  hasMore?: boolean
  cursor?: number
  goal?: AgentGoalView | null
  queue?: AgentQueueItemView[]
  resume?: AgentResumeView | null
  pendingWake?: { reason: string; readyAt: number } | null
}

export interface AgentGoalStartInput {
  objective: string
  maxTurns?: number
  limitMs?: number
  tokenBudget?: number
  refs?: AgentRef[]
  attachments?: AgentAttachment[]
  sessionId?: string
}

export interface AgentSendInput {
  content: string
  refs?: AgentRef[]
  attachments?: AgentAttachment[]
  sessionId?: string
  autoDepth?: number
  origin?: AgentAutoOrigin
  planMode?: boolean
  resumeTurnId?: string
  resumeAnswer?: AgentQuestionAnswer
}
