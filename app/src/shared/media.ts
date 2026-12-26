import { adaptPromptDocument, isBusinessPrompt, normalizePromptProfile, promptProfileForProtocol, referenceLegendLabel, resolvePromptTags as resolveVideoPromptTags, tagSyntaxForPromptProfile, validateVideoPrompt } from './prompt/video-prompt.mjs'
export type MediaKind = 'image' | 'video' | 'audio'

export type MediaRouteSource = 'model' | 'mcp'

export type MediaChannelTransport = 'mcp'

export type MediaChannelProtocol = 'freevideo' | 'voicebox' | 'generic'

export type MediaReferenceKind = 'image' | 'video' | 'audio' | 'keyframe'
export type MediaReferenceRole = 'identity' | 'scene' | 'prop' | 'style' | 'voice' | 'motion' | 'camera' | 'rhythm' | 'ambient' | 'music' | 'continuity' | 'reference'
export type MediaVoiceBindingMode = 'subject' | 'tag' | 'none'

export interface MediaReferenceInput {
  kind: MediaReferenceKind
  role?: MediaReferenceRole
  target?: string
  name?: string
  path?: string
  url?: string
  assetId?: number
  view?: string
  atMs?: number
  frame?: 'first' | 'last' | 'middle'
  use?: 'reference' | 'original'
  tag?: string
}

export interface MediaVoiceBinding {
  castId?: string
  name: string
  path?: string
  url?: string
  audioIndex?: number
  tag?: string
}

export interface MediaSubmitInput {
  prompt: string
  kind?: MediaKind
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

export type MediaTaskState = 'submitted' | 'processing' | 'succeeded' | 'failed'

export interface MediaExecutionOutcome {
  taskId: string
  state: MediaTaskState
  urls: string[]
  paths?: string[]
  message: string | null
  raw: unknown
}

export function mediaResultKind(source: string): MediaKind {
  if (/\.(png|jpe?g|webp|gif)(?:[?#]|$)/i.test(source)) return 'image'
  if (/\.(mp3|wav|m4a|aac|ogg|flac)(?:[?#]|$)/i.test(source)) return 'audio'
  return 'video'
}

export interface MediaTagSyntax {
  image: string | null
  video: string | null
  audio: string | null
}

export interface MediaKeyframeCapabilities {
  max: number
  middle: boolean
  timed: boolean
}

export interface MediaChannelCapabilities {
  nativeAudio: boolean
  nativeAudioModels: string[]
  referenceAudio: boolean
  referenceAudioWithFrames: boolean | null
  referenceKinds: MediaReferenceKind[]
  maxReferences: number
  tagSyntax: MediaTagSyntax
  voiceBinding: MediaVoiceBindingMode
  keyframes: MediaKeyframeCapabilities
  continuation: boolean
}

const NO_TAGS: MediaTagSyntax = { image: null, video: null, audio: null }

export function mediaChannelCapabilities(channel: { protocol?: MediaChannelProtocol }): MediaChannelCapabilities {
  if (channel.protocol === 'freevideo') {
    return {
      nativeAudio: true,
      nativeAudioModels: [],
      referenceAudio: true,
      referenceAudioWithFrames: true,
      referenceKinds: ['image', 'video', 'audio', 'keyframe'],
      maxReferences: 32,
      tagSyntax: { image: '<Picture {n}>', video: '<Video {n}>', audio: '<Audio {n}>' },
      voiceBinding: 'tag',
      keyframes: { max: 5, middle: true, timed: true },
      continuation: true
    }
  }
  return {
    nativeAudio: false,
    nativeAudioModels: [],
    referenceAudio: false,
    referenceAudioWithFrames: null,
    referenceKinds: [],
    maxReferences: 0,
    tagSyntax: NO_TAGS,
    voiceBinding: 'none',
    keyframes: { max: 0, middle: false, timed: false },
    continuation: false
  }
}

export interface MediaChannelTools {
  image?: string
  video?: string
  audio?: string
}

export interface MediaChannel {
  id: string
  name: string
  transport: MediaChannelTransport
  mcpServerId: string | null
  kinds: MediaKind[]
  enabled: boolean
  tools: MediaChannelTools
  statusTool: string | null
  taskIdField: string | null
  protocol: MediaChannelProtocol
}

export const MEDIA_CHANNEL_PROTOCOLS: { value: MediaChannelProtocol; label: string }[] = [
  { value: 'generic', label: '通用 MCP 工具' },
  { value: 'freevideo', label: 'FreeVideo 视频协议' },
  { value: 'voicebox', label: 'VoiceBox 语音协议' }
]

export interface McpMediaToolLike {
  name: string
  description?: string
  inputSchema?: unknown
}

export type MediaRouteState = 'ready' | 'loadable' | 'broken'

export interface MediaRouteView {
  id: string
  name: string
  kind: MediaKind
  source: MediaRouteSource
  sourceLabel: string
  detail: string
  state: MediaRouteState
  available: boolean
  reason: string | null
  tool: string | null
  statusTool: string | null
  taskIdField: string | null
  protocol: MediaChannelProtocol | null
  capabilities: MediaChannelCapabilities
}

export interface MediaRouteLocks {
  image: string | null
  video: string | null
  audio: string | null
}

export interface MediaDefaults {
  image: string | null
  video: string | null
  audio: string | null
}

export interface MediaRouteSnapshot {
  routes: MediaRouteView[]
  locks: MediaRouteLocks
  defaults: MediaDefaults
}

export const MEDIA_KINDS: MediaKind[] = ['image', 'video', 'audio']

export const EMPTY_MEDIA_LOCKS: MediaRouteLocks = { image: null, video: null, audio: null }

export const EMPTY_MEDIA_DEFAULTS: MediaDefaults = { image: null, video: null, audio: null }

export function isMediaKind(value: unknown): value is MediaKind {
  return value === 'image' || value === 'video' || value === 'audio'
}

export function normalizeMediaKind(value: unknown): MediaKind | null {
  return isMediaKind(value) ? value : null
}

export function normalizeRouteLocks(raw: unknown): MediaRouteLocks {
  const source = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const read = (key: MediaKind) => typeof source[key] === 'string' && String(source[key]).trim() ? String(source[key]).trim() : null
  return { image: read('image'), video: read('video'), audio: read('audio') }
}

export function normalizeMediaDefaults(raw: unknown): MediaDefaults {
  return normalizeRouteLocks(raw)
}

export function normalizeMediaChannels(raw: unknown): MediaChannel[] {
  if (!Array.isArray(raw)) return []
  const out: MediaChannel[] = []
  const seen = new Set<string>()
  for (const item of raw.slice(0, 40)) {
    if (!item || typeof item !== 'object') continue
    const value = item as Record<string, unknown>
    if (value.transport !== 'mcp') continue
    const mcpServerId = typeof value.mcpServerId === 'string' && value.mcpServerId.trim() ? value.mcpServerId.trim() : null
    if (!mcpServerId) continue
    const id = `mcp:${mcpServerId}`
    if (seen.has(id)) continue
    seen.add(id)
    const kinds = Array.isArray(value.kinds) ? [...new Set(value.kinds.filter(isMediaKind))] : []
    if (!kinds.length) continue
    const rawTools = value.tools && typeof value.tools === 'object' ? value.tools as Record<string, unknown> : {}
    const tools: MediaChannelTools = {}
    for (const kind of MEDIA_KINDS) {
      const tool = typeof rawTools[kind] === 'string' ? rawTools[kind].trim().slice(0, 120) : ''
      if (tool) tools[kind] = tool
    }
    const protocol: MediaChannelProtocol = value.protocol === 'freevideo' || value.protocol === 'voicebox' ? value.protocol : 'generic'
    out.push({
      id,
      name: typeof value.name === 'string' && value.name.trim() ? value.name.trim().slice(0, 80) : (mcpServerId || id),
      transport: 'mcp',
      mcpServerId,
      kinds,
      enabled: value.enabled !== false,
      tools,
      statusTool: typeof value.statusTool === 'string' && value.statusTool.trim() ? value.statusTool.trim().slice(0, 120) : null,
      taskIdField: typeof value.taskIdField === 'string' && value.taskIdField.trim() ? value.taskIdField.trim().slice(0, 60) : null,
      protocol
    })
  }
  return out
}

export function enabledMcpTools<T extends McpMediaToolLike>(tools: T[], enabledTools: string[] | null | undefined): T[] {
  return Array.isArray(enabledTools) ? tools.filter(tool => enabledTools.includes(tool.name)) : tools
}

export interface MediaReferenceInfo {
  name: string
  kind: string
  view?: string | null
}

const MEDIA_REFERENCE_VIEW_LABELS: Record<string, string> = {
  head: '头部',
  front: '正面',
  side: '侧面',
  back: '背面'
}

export function buildReferenceLegend(refs: MediaReferenceInfo[], mode: 'image' | 'video', startIndex = 1): string {
  const items = refs.filter(ref => String(ref.name || '').trim())
  if (items.length < 2) return ''
  const kindLabel = (kind: string) => kind === 'scene' ? '场景' : kind === 'prop' ? '道具' : kind === 'frame' ? '帧' : '人物'
  if (mode === 'image') {
    const listed = items.map((ref, index) => {
      const view = ref.view ? `（${MEDIA_REFERENCE_VIEW_LABELS[ref.view] || ref.view}视图）` : ''
      return `image ${startIndex + index} = ${ref.name}${view}（${kindLabel(ref.kind)}）`
    })
    return `参考图绑定：${listed.join('；')}。每个人物、道具和场景只使用对应编号的参考图；不要把同一张脸套到两个人物身上。`
  }
  const listed = items.map((ref, index) => {
    const view = ref.view ? ` (${ref.view} view)` : ''
    return `<Picture ${startIndex + index}> = ${referenceLegendLabel(ref)}${view}`
  })
  return `Reference pictures: ${listed.join('; ')}. Each picture only fixes the pictured person or object; keep different people's faces distinct.`
}

export const FREEVIDEO_DIALOGUE_BLOCK = /<d(?:\s[^>]*)?>[\s\S]*?<\/d>/i
export const FREEVIDEO_SPEAKER_TAG = /\(\s*S\d+\s*\)/

export interface FreeVideoDialogueLine {
  speaker?: string
  text: string
  startMs?: number | null
}

export type FreeVideoAudioMode = 'native'
export type VideoPromptProfile = 'freevideo-h3' | 'generic'

export function freeVideoVoiceTagIssues(prompt: string, audioCount: number, bindings: Array<{ name: string; audioIndex: number }> = []): string[] {
  const tags = [...String(prompt || '').matchAll(/<Audio\s+(\d+)>/gi)].map(match => Number(match[1]))
  const issues: string[] = []
  for (const index of [...new Set(tags)]) {
    if (!Number.isFinite(index) || index < 1 || index > audioCount) {
      issues.push(`提示词引用了 <Audio ${index}>，但本次实际提交 ${audioCount} 段参考音频；请按参考音频顺序修正标签`)
    }
  }
  for (const binding of bindings) {
    if (!tags.includes(binding.audioIndex)) {
      issues.push(`参考音频「${binding.name}」未在台词或人物描述中体现音色：该角色有台词时请用 [[台词:台词ID|说话人]] 引用（适配器会自动绑定音色）；只出镜时在人物描写里写清使用「${binding.name}」音色`)
    }
  }
  return issues
}

export function validateFreeVideoVideoPrompt(raw: string, options: { dialogueLines?: FreeVideoDialogueLine[]; audioMode?: FreeVideoAudioMode | ''; requireAudioMode?: boolean } = {}): { ok: boolean; errors: string[]; warnings: string[]; nativeDialogue: boolean } {
  return validateVideoPrompt(raw, { ...options, profile: 'freevideo-h3' })
}

export function videoPromptProfileForProtocol(protocol: MediaChannelProtocol | string | null | undefined): VideoPromptProfile {
  return promptProfileForProtocol(protocol) as VideoPromptProfile
}

export function videoTagSyntaxForProfile(profile: string | null | undefined) {
  return tagSyntaxForPromptProfile(profile)
}

export function normalizeVideoPromptProfile(value: unknown, fallback: VideoPromptProfile | '' = ''): VideoPromptProfile | '' {
  return normalizePromptProfile(value, fallback) as VideoPromptProfile | ''
}

export function videoAudioModeForRoute(nativeAudio: boolean | null | undefined, _stored?: unknown): FreeVideoAudioMode | '' {
  return nativeAudio === true ? 'native' : ''
}

export function resolveVideoTagAdapterPrompt(raw: string, options: { refs?: Array<{ name?: string; label?: string; kind?: string; view?: string }>; audioBindings?: Array<{ name?: string; castId?: string; audioIndex?: number; tag?: string }>; tagSyntax?: { image?: string | null; video?: string | null; audio?: string | null } | null; startIndex?: number } = {}): { prompt: string; errors: string[]; warnings: string[]; changed: boolean; legendAdded: boolean; usedPlaceholders: boolean } {
  return resolveVideoPromptTags(raw, options)
}

export function isBusinessVideoPrompt(raw: string): boolean {
  return isBusinessPrompt(raw)
}

export function adaptBusinessVideoPrompt(raw: string, options: {
  profile?: string
  audioMode?: '' | 'native'
  cast?: Array<{ id?: string; name?: string; kind?: string }>
  dialogueLines?: Array<{ id?: string; castId?: string; speaker?: string; text?: string; startMs?: number | null }>
  refs?: Array<{ name?: string; label?: string; kind?: string; view?: string }>
  audioBindings?: Array<{ name?: string; castId?: string; audioIndex?: number; tag?: string }>
  tagSyntax?: { image?: string | null; video?: string | null; audio?: string | null } | null
  startIndex?: number
} = {}): { ok: boolean; prompt: string; errors: string[]; warnings: string[]; changed: boolean; isDoc: boolean } {
  return adaptPromptDocument(raw, options) as any
}

export function mediaJobStatusLabel(status: unknown): string {
  const value = String(status ?? '').trim().toLowerCase()
  if (value === 'queued' || value === 'pending') return '排队中'
  if (value === 'running' || value === 'processing' || value === 'in_progress') return '生成中'
  if (value === 'succeeded' || value === 'done' || value === 'completed') return '已完成'
  if (value === 'failed') return '失败'
  if (value === 'cancelled' || value === 'canceled') return '已取消'
  if (value === 'interrupted') return '已中断'
  return '处理中'
}
