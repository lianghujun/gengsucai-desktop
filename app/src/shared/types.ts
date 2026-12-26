import type { AgentSettings } from './agent'
import type { MediaChannel, MediaDefaults } from './media'
import type { ToolModuleKey } from './tool-modules'
export type Kind = 'image' | 'text'
export type TypeTab = '全部' | '图片' | '文字'
export type SortKey = 'default'
export type ThemeMode = 'light' | 'dark' | 'auto'
export type CloseMode = 'ask' | 'hide' | 'quit'

export type McpTransport = 'stdio' | 'http' | 'sse'

export interface McpServerConfig {
  id: string
  name: string
  transport: McpTransport
  command: string | null
  args: string[]
  cwd: string | null
  env: Record<string, string>
  headers: Record<string, string>
  timeoutMs: number
  url: string | null
  authMode: 'none' | 'oauth'
  oauthScopes: string
  enabled: boolean
  idleMinutes: number
  pinned: boolean
  allowWrite: boolean
  allowDestructive: boolean
  confirmWrite: boolean
  enabledTools: string[] | null
  source: 'manual' | 'scan'
  sourcePath: string | null
}

export interface SkillConfig {
  id: string
  name: string
  slug?: string
  description: string
  version: string | null
  dir: string
  source: 'builtin' | 'user' | 'scan'
  enabled: boolean
  loaded: boolean
  hasScripts: boolean
  allowedTools: string[]
}

export interface CapabilitySettings {
  mcpServers: McpServerConfig[]
  skills: SkillConfig[]
  skillDirs: string[]
  mcpConfigPaths: string[]
}

export interface TaskWorkspaceSettings {
  root: string | null
  retentionDays: number
  quotaMb: number
  readDirs: string[]
}

export interface TaskWorkspaceInfo {
  root: string
  defaultRoot: string
  count: number
  bytes: number
}

export const DEFAULT_TASK_WORKSPACE_SETTINGS: TaskWorkspaceSettings = { root: null, retentionDays: 7, quotaMb: 512, readDirs: [] }

export interface StoryboardSettings {
  drawCount: number
  agentDraw: boolean
}

export const DEFAULT_STORYBOARD_SETTINGS: StoryboardSettings = { drawCount: 2, agentDraw: true }

export interface McpToolView {
  name: string
  description: string
  inputSchema: Record<string, unknown> | null
  permission: 'read' | 'write' | 'destructive' | 'unknown'
}

export type McpServerState = 'idle' | 'loading' | 'ready' | 'error'

export interface McpServerView extends McpServerConfig {
  state: McpServerState
  loaded: boolean
  running: boolean
  error: string | null
  tools: McpToolView[]
  lastUsedAt: string | null
}

export interface SkillView extends SkillConfig {
  exists: boolean
  error: string | null
}

export interface BuiltinToolView {
  name: string
  description: string
  permission: 'read' | 'write' | 'destructive' | 'async'
  module: ToolModuleKey
}

export interface CapabilityList {
  builtinToolCount: number
  builtinTools: BuiltinToolView[]
  mcpServers: McpServerView[]
  skills: SkillView[]
}

export interface DiscoveredMcp {
  id: string
  name: string
  transport: McpTransport
  command: string | null
  args: string[]
  cwd: string | null
  env: Record<string, string>
  headers: Record<string, string>
  timeoutMs: number
  url: string | null
  sourcePath: string
}

export interface DiscoveredSkill {
  id: string
  name: string
  slug: string
  description: string
  version: string | null
  dir: string
  sourcePath: string
  hasScripts: boolean
  builtin: boolean
}

export interface CapabilityScanResult {
  sources: { path: string; kind: 'mcp' | 'skill'; found: number; error: string | null }[]
  mcp: DiscoveredMcp[]
  skills: DiscoveredSkill[]
}

export interface NotificationPrefs {
  background: boolean
  sound: boolean
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = { background: true, sound: false }

export interface FilterOption {
  key: string
  name: string
  values: string[]
  kind: 'field'
}

export interface TraitItem {
  key: string
  value: string
}

export interface AssetItem {
  id: number
  kind: Kind
  name: string
  title: string | null
  description: string | null
  traits: TraitItem[]
  url: string | null
  thumbUrl: string | null
  coverUrl?: string | null
  resolution: string | null
  bytes: number | null
  importedAt?: string | null
  analysisStatus?: AnalysisStatus | null
}

export type MaterialCardKind = 'scene' | 'script' | 'individual' | 'prop'

export interface MaterialCard {
  id: number
  kind: MaterialCardKind
  title: string
  url: string | null
  thumbUrl: string | null
  coverUrl: string | null
  resolution: string | null
  bytes: number | null
  refs: number
  analysisStatus?: AnalysisStatus | null
  updatedAt: string
}

export interface MaterialQueryReq {
  category: 'all' | 'scene' | 'script' | 'individual' | 'prop'
  keyword: string
  filters: { key: string; value: string }[]
  page: number
  pageSize: number
}

export interface MaterialQueryRes {
  total: number
  items: MaterialCard[]
}

export type AnalysisStatus = 'pending' | 'running' | 'done' | 'failed' | 'partial'

export interface AssetDetail extends AssetItem {
  relPath: string
  aspectRatio: string | null
  importedAt: string
  text: string | null
  textEncoding?: 'utf-8' | 'utf-16le' | 'utf-16be' | 'gb18030' | null
  description: string | null
  descriptionLocked: boolean
  traitsLocked: boolean
  coverLocked: boolean
  hasCover: boolean
  parentId: number | null
  variants: AssetVariant[]
}

export interface AssetVariant {
  id: number
  name: string
  title: string | null
  url: string | null
  thumbUrl: string | null
  importedAt: string
}

export interface QueryReq {
  type: TypeTab
  filters: { key: string; value: string }[]
  keyword?: string
  sort: SortKey
  page: number
  pageSize: number
}

export interface QueryRes {
  total: number
  items: AssetItem[]
}

export interface LibraryCounts {
  image: number
  text: number
  individuals: number
  props: number
}

import type { SlashCommandConfig } from './commands'
import type { RenderSettings, SubtitleStyle } from './ai'

export interface SettingsState {
  themeMode: ThemeMode
  closeMode: CloseMode
  compatibilityRender: boolean
  lastLibrary: string | null
  engineDir: string | null
  extraDirs: string[]
  ffmpegPath: string | null
  comfyDir: string | null
  comfyPython: string | null
  comfyPort: number
  comfyAutoStart: boolean
  comfyAutoDetect: boolean
  comfyIdleMinutes: number
  qwenModelDir: string | null
  commands: SlashCommandConfig[]
  notifications: NotificationPrefs
  agent: AgentSettings
  capabilities: CapabilitySettings
  media: MediaDefaults
  mediaChannels: MediaChannel[]
  taskWorkspace: TaskWorkspaceSettings
  storyboard: StoryboardSettings
  subtitle: SubtitleStyle
  render: RenderSettings
}

export interface BootstrapState {
  settings: SettingsState
  theme: 'light' | 'dark'
  library: LibraryInfo | null
  filters: FilterOption[]
}

export interface LibraryInfo {
  path: string
  name: string
  count: number
}

export interface ImportResult {
  imported: number
  duplicated: number
  failed: { file: string; reason: string }[]
  ids: number[]
}

export type LibraryImportTarget = 'scene' | 'script' | 'individual' | 'prop'

export interface LibraryImportRequest {
  target?: LibraryImportTarget
  files?: string[]
  split?: boolean
  assetId?: number
  cast?: { projectId: number; castId: string }
}

export interface LibraryImportOutcome {
  target: LibraryImportTarget
  imported: number
  duplicated: number
  failed: { file: string; reason: string }[]
  ids: number[]
  created: number[]
  warnings?: string[]
}

export interface LibraryUpdateRequest {
  assetId?: number
  individualId?: number
  name?: string
  description?: string
  descriptionLocked?: boolean
  traitsLocked?: boolean
  coverLocked?: boolean
  voiceSpecLocked?: boolean
  voiceLocked?: boolean
  viewsLocked?: boolean
  text?: string
  traits?: TraitItem[]
}

export interface LibraryUpdateResult {
  kind: 'asset' | 'individual'
  id: number
  name: string
  description: string
  descriptionLocked: boolean
  traitsLocked: boolean
  coverLocked?: boolean
  voiceSpecLocked?: boolean
  voiceLocked?: boolean
  viewsLocked?: boolean
  text?: string
  bytes?: number
  relPath?: string
  traits: TraitItem[]
}

export interface ElementAnalysisRequest {
  assetId?: number
  individualId?: number
  force?: boolean
  complete?: boolean
}

export interface ElementAnalysisResult {
  kind: 'asset' | 'individual'
  id: number
  queued: boolean
}

export interface CastVoiceGenerateRequest {
  projectId: number
  castId: string
  prompt?: string
}

export interface CastVoiceGenerateResult {
  projectId: number
  castId: string
  queued: boolean
  taskId: number | null
}

export interface CastVoicePromptResult {
  projectId: number
  castId: string
  name: string
  prompt: string
}

export interface CastVoiceEvent {
  projectId: number
  castId: string
  label: string
  status: 'done' | 'failed' | 'cancelled'
  durationMs?: number | null
  error?: string | null
}

export type ComponentKind = 'ffmpeg' | 'llama' | 'model' | 'asr' | 'service'

export interface DetectedComponent {
  id: string
  kind: ComponentKind
  label: string
  path: string | null
  version: string | null
  source: 'system' | 'managed' | 'custom' | 'external'
  sizeBytes: number | null
  valid: boolean
  issues: string[]
  detail: Record<string, string | number | null>
}

export interface ComponentsReport {
  ffmpeg: DetectedComponent[]
  engineDir: string
  active: {
    ffmpeg: string | null
    ffprobe: string | null
  }
  scannedAt: string
}

export type DownloadStatus = 'idle' | 'queued' | 'downloading' | 'verifying' | 'installing' | 'done' | 'error'

export interface DownloadState {
  id: string
  label: string
  status: DownloadStatus
  received: number
  total: number
  speed: number
  error: string | null
  dest: string | null
}

export type RunStatus = 'pending' | 'running' | 'done' | 'failed' | 'partial'

export interface AnalysisRunInfo {
  id: number
  assetId: number
  status: RunStatus
  stage: string | null
  engine: string | null
  engineVersion: string | null
  model: string | null
  quant: string | null
  schemaVer: number
  promptVer: number
  progress: number
  startedAt: string | null
  finishedAt: string | null
  error: string | null
}





export interface AnalysisEvent {
  assetId: number | null
  individualId?: number | null
  label?: string
  status: RunStatus
  stage: string | null
  progress: number
  error: string | null
}
export type IndividualKind = 'individual' | 'prop'
export type IndividualViewKind = 'head' | 'front' | 'back' | 'side'
export type IndividualStatus = 'missing' | 'draft'

export interface IndividualView {
  kind: IndividualViewKind
  url: string | null
  relPath: string
  source: 'manual' | 'generated'
  width: number | null
  height: number | null
  bytes: number | null
  version: number
}

export type IndividualTrait = TraitItem

export interface IndividualRef {
  id: number
  url: string | null
  relPath: string
  sourceName: string | null
  primary: boolean
  width: number | null
  height: number | null
  bytes: number | null
}

export type IndividualVoiceSource = 'manual' | 'voicebox' | 'generated'

export interface IndividualVoice {
  url: string | null
  relPath: string
  durationMs: number | null
  bytes: number
  source: IndividualVoiceSource
  note: string | null
  createdAt: string
}

export interface IndividualVoiceSpec {
  prompt: string | null
}

export interface IndividualRecord {
  id: number
  uuid: string
  name: string
  alias: string
  kind: IndividualKind
  description: string
  descriptionLocked: boolean
  traitsLocked: boolean
  voiceSpecLocked: boolean
  voiceLocked: boolean
  viewsLocked: boolean
  traits: IndividualTrait[]
  analysisAt?: string | null
  analysisModel?: string | null
  rights: string
  views: IndividualView[]
  refs: IndividualRef[]
  voice: IndividualVoice | null
  voiceSpec?: IndividualVoiceSpec | null
  status: IndividualStatus
  createdAt: string
  updatedAt: string
}

export interface IndividualInput {
  name: string
  alias: string
  kind: IndividualKind
  description: string
  descriptionLocked?: boolean
  traitsLocked?: boolean
  voiceSpecLocked?: boolean
  voiceLocked?: boolean
  viewsLocked?: boolean
  traits: IndividualTrait[]
  rights?: string
  voiceSpec?: IndividualVoiceSpec | null
}

export type DbBackupScope = 'library' | 'workbench'
export type DbBackupKind = 'auto' | 'manual' | 'pre-restore'

export interface DbBackupEntry {
  name: string
  scope: DbBackupScope
  scopeLabel: string
  kind: DbBackupKind
  size: number
  mtime: number
}

export interface DbBackupState {
  items: DbBackupEntry[]
}
