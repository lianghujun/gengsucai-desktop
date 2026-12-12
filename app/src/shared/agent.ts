export type AgentProviderId = 'openai' | 'anthropic'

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
  maxOutputTokens: 4096,
  vision: false
}

export function activeAgentModel(settings: AgentSettings): AgentModelConfig {
  return settings.models.find(model => model.id === settings.activeModelId)
    || settings.models[0]
    || UNCONFIGURED_AGENT_MODEL
}

export const DEFAULT_OUTPUT_TOKENS = 4096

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

export type AgentRefKind = 'episode' | 'scene' | 'shot' | 'cast' | 'sound' | 'keyframe' | 'file' | 'asset' | 'individual' | 'skill' | 'mcp'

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

export interface AgentMessageView {
  id: number
  turnId: string
  role: 'user' | 'assistant'
  content: string
  refs: AgentRef[]
  attachments?: AgentAttachment[]
  thinking: string[]
  toolCalls: AgentToolCallView[]
  steps?: AgentStepView[]
  interrupted?: boolean
  undoAvailable?: boolean
  createdAt: string
}

export interface AgentTurnView {
  id: string
  projectId: number
  status: 'running' | 'done' | 'failed' | 'cancelled' | 'paused'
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
  modelId: string | null
  createdAt: string
  updatedAt: string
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
  turns: AgentTurnView[]
  messages: AgentMessageView[]
  summary: string | null
  hasMore?: boolean
  cursor?: number
  goal?: AgentGoalView | null
  queue?: AgentQueueItemView[]
  resume?: AgentResumeView | null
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
  planMode?: boolean
  resumeTurnId?: string
  resumeAnswer?: AgentQuestionAnswer
}
