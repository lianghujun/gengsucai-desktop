import { adaptPromptDocument, isBusinessPrompt, normalizePromptProfile, promptProfileForProtocol, resolvePromptTags as resolveVideoPromptTags, tagSyntaxForPromptProfile, validateVideoPrompt } from '../../resources/skills/production-pipeline/scripts/video-prompt.mjs'
export type MediaKind = 'image' | 'video' | 'audio'

export type MediaRouteSource = 'model' | 'mcp' | 'interface'

export type MediaChannelTransport = 'api' | 'cli' | 'mcp'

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

export function mediaChannelCapabilities(channel: { protocol?: MediaChannelProtocol; vendor?: string | null }): MediaChannelCapabilities {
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
  if (channel.vendor === 'bailian') {
    return {
      nativeAudio: true,
      nativeAudioModels: ['happywan'],
      referenceAudio: true,
      referenceAudioWithFrames: false,
      referenceKinds: ['image', 'video', 'audio', 'keyframe'],
      maxReferences: 50,
      tagSyntax: NO_TAGS,
      voiceBinding: 'none',
      keyframes: { max: 2, middle: false, timed: false },
      continuation: false
    }
  }
  if (channel.vendor === 'jimeng') {
    return {
      nativeAudio: true,
      nativeAudioModels: [],
      referenceAudio: true,
      referenceAudioWithFrames: false,
      referenceKinds: ['image', 'video', 'audio', 'keyframe'],
      maxReferences: 15,
      tagSyntax: { image: '@Image{n}', video: '@Video{n}', audio: '@Audio{n}' },
      voiceBinding: 'tag',
      keyframes: { max: 2, middle: false, timed: false },
      continuation: false
    }
  }
  if (channel.vendor === 'kling') {
    return {
      nativeAudio: true,
      nativeAudioModels: [],
      referenceAudio: false,
      referenceAudioWithFrames: false,
      referenceKinds: ['image', 'keyframe'],
      maxReferences: 2,
      tagSyntax: NO_TAGS,
      voiceBinding: 'none',
      keyframes: { max: 2, middle: false, timed: false },
      continuation: false
    }
  }
  if (channel.vendor === 'vidu') {
    return {
      nativeAudio: false,
      nativeAudioModels: [],
      referenceAudio: false,
      referenceAudioWithFrames: null,
      referenceKinds: ['image', 'keyframe'],
      maxReferences: 2,
      tagSyntax: NO_TAGS,
      voiceBinding: 'none',
      keyframes: { max: 2, middle: false, timed: false },
      continuation: false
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
  vendor: string | null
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

export interface MediaRouteView {
  id: string
  name: string
  kind: MediaKind
  source: MediaRouteSource
  sourceLabel: string
  detail: string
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

export const MEDIA_KIND_LABELS: Record<MediaKind, string> = { image: '生图', video: '生视频', audio: '配音' }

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
    const transport = value.transport === 'api' || value.transport === 'cli' || value.transport === 'mcp' ? value.transport : null
    if (!transport) continue
    const vendor = typeof value.vendor === 'string' && value.vendor.trim() ? value.vendor.trim() : null
    const mcpServerId = typeof value.mcpServerId === 'string' && value.mcpServerId.trim() ? value.mcpServerId.trim() : null
    if (transport === 'mcp' && !mcpServerId) continue
    if (transport !== 'mcp' && !vendor) continue
    const id = transport === 'mcp'
      ? `mcp:${mcpServerId}`
      : `vendor:${vendor}:${transport}`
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
      name: typeof value.name === 'string' && value.name.trim() ? value.name.trim().slice(0, 80) : (mcpServerId || vendor || id),
      transport,
      vendor: transport === 'mcp' ? null : vendor,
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

// 同一厂商只保留一条平台通道；切换接入方式时替换原通道，保持它在列表里的位置。
export function uniquePlatformChannels(channels: MediaChannel[], preferredModes: Record<string, string> = {}): MediaChannel[] {
  const selected = new Map<string, MediaChannel>()
  const firstIndex = new Map<string, number>()
  channels.forEach((channel, index) => {
    if (channel.transport === 'mcp' || !channel.vendor) return
    const vendor = channel.vendor
    const current = selected.get(vendor)
    if (!current) {
      selected.set(vendor, channel)
      firstIndex.set(vendor, index)
      return
    }
    if (preferredModes[vendor] === channel.transport && current.transport !== preferredModes[vendor]) {
      selected.set(vendor, channel)
    }
  })
  const kept: MediaChannel[] = []
  channels.forEach((channel, index) => {
    if (channel.transport === 'mcp') {
      kept.push(channel)
      return
    }
    if (!channel.vendor || firstIndex.get(channel.vendor) !== index) return
    const current = selected.get(channel.vendor)
    if (current) kept.push(current)
  })
  return kept
}

export function enabledMcpTools<T extends McpMediaToolLike>(tools: T[], enabledTools: string[] | null | undefined): T[] {
  return Array.isArray(enabledTools) ? tools.filter(tool => enabledTools.includes(tool.name)) : tools
}

export function routeKindLabel(kind: MediaKind): string {
  return MEDIA_KIND_LABELS[kind]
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
    return `<Picture ${startIndex + index}> = ${ref.name}${view}`
  })
  return `Reference pictures: ${listed.join('; ')}. Each picture only fixes the named person or object; keep different people's faces distinct.`
}

export const FREEVIDEO_DIALOGUE_BLOCK = /<d(?:\s[^>]*)?>[\s\S]*?<\/d>/i
export const FREEVIDEO_SPEAKER_TAG = /\(\s*S\d+\s*\)/
const FREEVIDEO_SILENT_HINT = /no\s+(?:audible\s+)?(?:speech|dialogue|voices?)|silent\s+performance/i

export interface FreeVideoDialogueLine {
  speaker?: string
  text: string
  startMs?: number | null
}

export type FreeVideoAudioMode = 'native' | 'post'
export type VideoPromptProfile = 'freevideo-h3' | 'generic'

export function isFreeVideoSilentPrompt(raw: string): boolean {
  const text = String(raw || '')
  if (!text.trim() || FREEVIDEO_DIALOGUE_BLOCK.test(text) || FREEVIDEO_SPEAKER_TAG.test(text)) return false
  return FREEVIDEO_SILENT_HINT.test(text)
}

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
      issues.push(`提示词未在台词或人物描述里写明 <Audio ${binding.audioIndex}> 是「${binding.name}」的音色；FreeVideo 不会按顺序自动绑定音色`)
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

export function videoAudioModeForRoute(nativeAudio: boolean | null | undefined, stored: unknown): FreeVideoAudioMode {
  if (nativeAudio !== true) return 'post'
  return String(stored || '').trim().toLowerCase() === 'post' ? 'post' : 'native'
}

export function resolveVideoTagAdapterPrompt(raw: string, options: { refs?: Array<{ name?: string; label?: string; kind?: string; view?: string }>; audioBindings?: Array<{ name?: string; castId?: string; audioIndex?: number; tag?: string }>; tagSyntax?: { image?: string | null; video?: string | null; audio?: string | null } | null; startIndex?: number } = {}): { prompt: string; errors: string[]; warnings: string[]; changed: boolean; legendAdded: boolean; usedPlaceholders: boolean } {
  return resolveVideoPromptTags(raw, options)
}

export function isBusinessVideoPrompt(raw: string): boolean {
  return isBusinessPrompt(raw)
}

export function adaptBusinessVideoPrompt(raw: string, options: {
  profile?: string
  audioMode?: '' | 'native' | 'post'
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
