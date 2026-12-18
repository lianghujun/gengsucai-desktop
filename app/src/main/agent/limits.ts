// Agent 基座所有数量级约束的唯一来源：回合循环、上下文压缩、附件、工具输出与网络超时。
// 行为阈值（如压缩比例）与展示阈值（如预览字数）分开声明，调整时只改这里。
import { AGENT_GOAL_LIMIT_OPTIONS, AGENT_GOAL_TOKEN_OPTIONS, AGENT_GOAL_TURN_OPTIONS, DEFAULT_AGENT_SETTINGS } from '../../shared/agent'

export const TURN_LIMITS = {
  // 防失控循环的硬上限；不是项目内容限制，达到后保留已完成动作并收尾。
  maxSteps: 320,
  repeatCallLimit: 5,
  approvalTimeoutMs: 5 * 60 * 1000,
  questionTimeoutMs: 10 * 60 * 1000,
  subagentMaxSteps: 24,
  subagentMaxPerTurn: DEFAULT_AGENT_SETTINGS.subagentMaxPerTurn,
  subagentMaxConcurrent: DEFAULT_AGENT_SETTINGS.subagentMaxConcurrent,
  goalTurnOptions: AGENT_GOAL_TURN_OPTIONS,
  goalDefaultTurns: DEFAULT_AGENT_SETTINGS.goalTurns,
  goalLimitOptions: AGENT_GOAL_LIMIT_OPTIONS,
  goalDefaultLimitMs: DEFAULT_AGENT_SETTINGS.goalLimitMs,
  goalTokenOptions: AGENT_GOAL_TOKEN_OPTIONS,
  goalDefaultTokenBudget: DEFAULT_AGENT_SETTINGS.goalTokenBudget,
  goalRunsKeep: 200,
  goalRunsView: 12,
  checkpointMaxBytes: 2 * 1024 * 1024,
  sessionTitleChars: 24,
  autoContinueMax: 48,
  autoContinueDelayMs: 0,
  autoContinueWaitMs: 15 * 60 * 1000,
  autoContinueTotalMs: 4 * 60 * 60 * 1000
} as const

export const ATTACHMENT_LIMITS = {
  maxCount: 6,
  nameChars: 160,
  textChars: 20000
} as const

export const CONTEXT_LIMITS = {
  defaultBudget: 32768,
  compactAt: 0.72,
  minCompactAt: 0.25,
  maxCompactAt: 0.9,
  compactionKeepFactor: 0.5,
  compactKeepMinMessages: 4,
  minBudgetFloor: 1024,
  minKeepFloor: 512,
  usageBudgetFloor: 2048,
  summaryInjectChars: 12000,
  summaryLineChars: 420,
  summaryTailLines: 80,
  summaryMaxChars: 12000,
  eventPageSize: 200,
  sessionTurnPageSize: 50
} as const

export const COMPACTION_LIMITS = {
  inputChars: 24000,
  autoInputChars: 12000,
  maxOutputTokens: 3000,
  summaryChars: 8000,
  timeoutBaseMs: 20000,
  timeoutMinMs: 60000,
  timeoutMaxMs: 180000,
  autoDelayMs: 1500,
  autoCooldownMs: 5 * 60 * 1000,
  autoFailureCooldownMs: 5 * 60 * 1000,
  autoMinSummaryChars: 600
} as const

export const ARTIFACT_LIMITS = {
  inlineThresholdChars: 24000,
  previewChars: 1200,
  sliceMinChars: 200,
  sliceDefaultChars: 4000,
  sliceMaxChars: 8000
} as const

export const PROVIDER_LIMITS = {
  requestTimeoutMs: 180000,
  rateLimitRetries: 2,
  rateLimitDelayMs: 15000,
  turnRetries: 2,
  turnRetryBaseMs: 1200,
  turnRetryMaxMs: 8000,
  errorSnippetChars: 240,
  testContentChars: 200
} as const

export const PLATFORM_LIMITS = {
  submitBatchMax: 20,
  submitConcurrency: 3
} as const

export const TOOL_LIMITS = {
  pageSizeDefault: 20,
  pageSizeMax: 50,
  webResultDefault: 6,
  webResultMax: 10,
  webTimeoutMs: 20000,
  webOpenCharsDefault: 6000,
  webOpenCharsMax: 20000,
  webOpenBytesMax: 2 * 1024 * 1024,
  webOpenRedirectMax: 5,
  stdoutChars: 20000,
  stderrChars: 4000,
  mediaTimeoutMs: 180000,
  platformMediaMaxBytes: 300 * 1024 * 1024,
  remoteMediaMaxBytes: 200 * 1024 * 1024,
  titleChars: 120,
  hintChars: 60,
  toolListPerPlatform: 30,
  searchRowsMax: 30,
  projectGetShotIdsMax: 50,
  planGetShotKeysMax: 50,
  planGetSceneKeysMax: 20,
  outlineShotUpdateMax: 200
} as const



export const WORKSPACE_RUN_LIMITS = {
  maxStdoutChars: 16000,
  maxStderrChars: 8000,
  maxArgs: 64,
  minTimeoutMs: 1000,
  defaultTimeoutMs: 60000,
  maxTimeoutMs: 300000,
  summaryChars: 80
} as const

export const WORKSPACE_SEARCH_LIMITS = {
  maxResults: 200,
  defaultResults: 50,
  maxFiles: 300,
  maxFileBytes: 32 * 1024 * 1024,
  maxScannedBytes: 128 * 1024 * 1024,
  maxPatternChars: 200,
  maxLineChars: 4000,
  snippetBefore: 60,
  snippetAfter: 120
} as const

export const SKILL_LIMITS = {
  slugMin: 2,
  slugMax: 41,
  titleChars: 120,
  descriptionChars: 500,
  instructionsChars: 200000,
  maxFiles: 20,
  fileChars: 100000
} as const