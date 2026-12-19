import type { MediaReferenceInput, MediaVoiceBinding } from './media'

export type PlatformId = 'bailian' | 'kling' | 'minimax' | 'jimeng' | 'vidu'
export type PlatformMode = 'mcp' | 'cli' | 'api'
export type PlatformTaskKind = 'video' | 'image' | 'audio'

export interface PlatformConfig {
  id: PlatformId
  name: string
  mode: PlatformMode
  mcpServerId: string | null
  cliCommand: string
  apiBaseUrl: string
  apiKeyCipher: string | null
  region: 'cn' | 'global'
  enabled: boolean
}

export type PlatformChannel = PlatformMode
export type PlatformReadyState = 'disabled' | 'unconfigured' | 'not-installed' | 'login-required' | 'ready' | 'config-only' | 'error'

export interface PlatformConnectionStatus {
  configured: boolean
  connected: boolean
  detail: string
  tools: string[]
  state: PlatformReadyState
  installed: boolean | null
  authenticated: boolean | null
  verified: boolean
  credits: number | null
  account: string | null
}

export interface PlatformCapabilities {
  nativeAudio: boolean
  nativeAudioModels: string[]
  referenceAudio: boolean
  referenceAudioWithFrames: boolean | null
  frameControl: boolean | null
}

export interface PlatformSubmitInput {
  prompt: string
  kind?: PlatformTaskKind
  negativePrompt?: string
  model?: string
  duration?: number
  resolution?: string
  aspectRatio?: string
  voice?: string
  format?: string
  sampleRate?: number
  firstFrameUrl?: string
  lastFrameUrl?: string
  referenceUrls?: string[]
  referenceVideoUrls?: string[]
  referenceAudioUrls?: string[]
  firstFramePath?: string
  lastFramePath?: string
  referencePaths?: string[]
  referenceAudioPaths?: string[]
  referenceVideoPaths?: string[]
  middleFrames?: Array<{ path?: string; url?: string; atSec: number }>
  continueFromJobId?: string
  firstFrameReference?: boolean
  references?: MediaReferenceInput[]
  voiceBindings?: MediaVoiceBinding[]
  audioPath?: string
  videoPaths?: string[]
  outDir?: string
}

export type PlatformTaskState = 'submitted' | 'processing' | 'succeeded' | 'failed'

export interface PlatformTaskResult {
  platform: PlatformId
  taskId: string
  state: PlatformTaskState
  urls: string[]
  paths?: string[]
  previewUrls?: string[]
  previewSizes?: number[]
  message: string | null
  raw: unknown
}

export interface PlatformTaskRecord {
  id: number | null
  platform: PlatformId
  taskId: string
  kind?: PlatformTaskKind
  input: PlatformSubmitInput
  state: PlatformTaskState
  urls: string[]
  paths: string[]
  message: string | null
  submittedAt: string
  updatedAt: string
}

export interface PlatformDefinition {
  id: PlatformId
  name: string
  recommended: PlatformMode
  channels: PlatformChannel[]
  kinds: PlatformTaskKind[]
  cliCommand: string
  apiBaseUrl: string
  installHint: string
  accountHint: string
}

export const PLATFORM_DEFINITIONS: PlatformDefinition[] = [
  {
    id: 'bailian', name: '百炼', recommended: 'api', channels: ['api', 'cli'], kinds: ['image', 'video', 'audio'],
    cliCommand: 'bl', apiBaseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com', accountHint: 'bl auth login',
    installHint: 'npm install -g bailian-cli（命令 bl / bailian），然后执行 bl auth login --api-key sk-xxx'
  },
  {
    id: 'kling', name: '可灵', recommended: 'cli', channels: ['cli', 'mcp', 'api'], kinds: ['video'],
    cliCommand: 'kling', apiBaseUrl: '', accountHint: 'kling login',
    installHint: 'npm i -g @klingai/cli-cn 或 @klingai/cli-global，然后执行 kling login'
  },
  {
    id: 'minimax', name: '海螺', recommended: 'mcp', channels: ['mcp', 'api'], kinds: ['video'],
    cliCommand: '', apiBaseUrl: 'https://api.minimaxi.com', accountHint: '',
    installHint: ''
  },
  {
    id: 'jimeng', name: '即梦', recommended: 'cli', channels: ['cli', 'api'], kinds: ['video'],
    cliCommand: 'dreamina', apiBaseUrl: 'https://visual.volcengineapi.com', accountHint: 'dreamina login',
    installHint: 'curl -fsSL https://jimeng.jianying.com/cli | bash（官方会员内测，需在终端手动执行）'
  },
  {
    id: 'vidu', name: 'Vidu', recommended: 'api', channels: ['api'], kinds: ['video'],
    cliCommand: '', apiBaseUrl: 'https://api.vidu.cn', accountHint: '',
    installHint: ''
  }
]

export function platformDefinition(id: PlatformId): PlatformDefinition {
  return PLATFORM_DEFINITIONS.find(item => item.id === id) || PLATFORM_DEFINITIONS[0]
}

export function platformSupports(id: PlatformId, mode: PlatformMode): boolean {
  return platformDefinition(id).channels.includes(mode)
}

export function platformSupportsKind(id: PlatformId, kind: PlatformTaskKind): boolean {
  return platformDefinition(id).kinds.includes(kind)
}

export const DEFAULT_PLATFORMS: PlatformConfig[] = PLATFORM_DEFINITIONS.map(item => ({
  id: item.id,
  name: item.name,
  mode: item.recommended,
  mcpServerId: null,
  cliCommand: item.cliCommand,
  apiBaseUrl: item.apiBaseUrl,
  apiKeyCipher: null,
  region: 'cn',
  enabled: false
}))

export function platformResultKind(source: string): PlatformTaskKind {
  if (/\.(png|jpe?g|webp|gif)(?:[?#]|$)/i.test(source)) return 'image'
  if (/\.(mp3|wav|m4a|aac|ogg|flac)(?:[?#]|$)/i.test(source)) return 'audio'
  return 'video'
}
