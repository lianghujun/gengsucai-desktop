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

const FREEVIDEO_DIALOGUE_BLOCK = /<d(?:\s[^>]*)?>[\s\S]*?<\/d>/i
const FREEVIDEO_SPEAKER_TAG = /\(\s*S\d+\s*\)/
const FREEVIDEO_REFERENCE_SECTION = /^(?:subject_definitions|retention_analysis|detailed_description)\s*:/im
const FREEVIDEO_NOTE_LINE = /^(?:台词时机|备注|目的|轴线|转场|台词|对白|旁白|画外音)\s*[：:]/
const FREEVIDEO_SILENT_HINT = /no\s+(?:audible\s+)?(?:speech|dialogue|voices?)|silent\s+performance/i
const FREEVIDEO_NO_CAPTION_HINT = /no\s+subtitles|no\s+captions/i
const FREEVIDEO_NO_SOUND_SPEECH = /no\s+(?:speech|dialogue|voices?)/i

type FreeVideoSection = 'integrated_multimodal_description' | 'overall_soundscape' | 'non_diegetic_music'

function parseFreeVideoSections(text: string): Record<FreeVideoSection, string[]> & { dialogue: string[] } {
  const sections: Record<FreeVideoSection, string[]> & { dialogue: string[] } = {
    integrated_multimodal_description: [],
    overall_soundscape: [],
    non_diegetic_music: [],
    dialogue: []
  }
  let current: FreeVideoSection = 'integrated_multimodal_description'
  for (const line of text.split(/\r?\n/)) {
    const match = /^(integrated_multimodal_description|overall_soundscape|non_diegetic_music)\s*:\s*(.*)$/i.exec(line.trim())
    if (match) {
      current = match[1].toLowerCase() as FreeVideoSection
      if (match[2].trim()) sections[current].push(match[2].trim())
      continue
    }
    if (current !== 'integrated_multimodal_description' && hasFreeVideoDialogue(line)) {
      sections.dialogue.push(line.trim())
      continue
    }
    sections[current].push(line)
  }
  return sections
}

function hasFreeVideoDialogue(text: string): boolean {
  return FREEVIDEO_DIALOGUE_BLOCK.test(text) || FREEVIDEO_SPEAKER_TAG.test(text)
}

export interface FreeVideoDialogueLine {
  speaker?: string
  text: string
  startMs?: number | null
}

function formatFreeVideoDialogueLines(lines: FreeVideoDialogueLine[]): string[] {
  const speakerIndex = new Map<string, string>()
  let cursor = 0
  return lines.map(line => {
    const speaker = String(line.speaker || '').trim()
    const key = speaker || `#${cursor}`
    if (!speakerIndex.has(key)) speakerIndex.set(key, `S${++cursor}`)
    const sid = speakerIndex.get(key)
    const lead = speaker ? `${speaker} (${sid}) says` : `Speaker (${sid}) says`
    return `${lead}: <d>[Chinese] ${line.text}</d>`
  })
}

export function isFreeVideoSilentPrompt(raw: string): boolean {
  const text = String(raw || '')
  if (!text.trim() || hasFreeVideoDialogue(text)) return false
  return FREEVIDEO_SILENT_HINT.test(text)
}

export type FreeVideoAudioMode = 'native' | 'post'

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

export function prepareFreeVideoVideoPrompt(raw: string, options: { dialogueTexts?: string[]; dialogueLines?: FreeVideoDialogueLine[]; referenceAudio?: boolean; audioMode?: FreeVideoAudioMode } = {}): { prompt: string; warnings: string[]; nativeDialogue: boolean } {
  const original = String(raw || '').trim()
  const warnings: string[] = []
  if (!original) return { prompt: original, warnings, nativeDialogue: false }
  const nativeMode = options.audioMode === 'native'
  const explicitDialogue = hasFreeVideoDialogue(original)
  const lineInputs = (options.dialogueLines || [])
    .map(line => ({
      speaker: String(line?.speaker || '').trim(),
      text: String(line?.text || '').trim(),
      startMs: Number.isFinite(Number(line?.startMs)) ? Number(line.startMs) : null
    }))
    .filter(line => line.text)
  const autoDialogue = !explicitDialogue && (options.referenceAudio === true || nativeMode) && lineInputs.length > 0
  const nativeDialogue = explicitDialogue || autoDialogue
  if (options.referenceAudio === true && !nativeDialogue) {
    warnings.push('FreeVideo 已带参考音频，但提示词没有结构化台词或 <d> 标记；模型不会按剧本说台词，请补台词或改走静音后配')
  }
  if (FREEVIDEO_REFERENCE_SECTION.test(original)) {
    return { prompt: original, warnings, nativeDialogue }
  }
  let text = original
  if (!nativeDialogue && !nativeMode) {
    for (const line of (options.dialogueTexts || []).map(item => String(item || '').trim()).filter(Boolean)) {
      if (!text.includes(line)) continue
      text = text.split(line).join('')
      warnings.push(`已从后配视频提示词中移除台词文本：${line.slice(0, 24)}`)
    }
    text = text
      .split(/\r?\n/)
      .filter(line => !FREEVIDEO_NOTE_LINE.test(line.trim()))
      .join('\n')
      .replace(/\s*\(\s*S\d+\s*\)\s*/g, ' ')
      .trim()
  }
  const sections = parseFreeVideoSections(text)
  let description = sections.integrated_multimodal_description.join('\n').trim()
  let soundscape = sections.overall_soundscape.join('\n').trim()
  let music = sections.non_diegetic_music.join('\n').trim()
  if (!description) warnings.push('FreeVideo 缺少画面描述；已用空描述补齐，请检查提示词')
  let timing = ''
  if (autoDialogue) {
    const starts = lineInputs.map(line => line.startMs).filter((value): value is number => value != null && value >= 0)
    if (starts.length) timing = `Dialogue timing: the first speaker starts at ${(Math.min(...starts) / 1000).toFixed(1)}s and speaks the lines in order.`
  }
  if (nativeDialogue) {
    if (!soundscape) soundscape = 'Natural room tone and action sounds.'
    if (!music || /^(?:none|null)$/i.test(music)) music = 'N/A'
  } else if (nativeMode) {
    if (!soundscape) soundscape = 'Natural room tone and action sounds.'
    if (!music || /^(?:none|null)$/i.test(music)) music = 'N/A'
  } else {
    if (!FREEVIDEO_SILENT_HINT.test(description)) {
      description = `${description}\nSilent performance: lips may move as if speaking, but no audible voice or words are produced.`.trim()
    }
    if (!FREEVIDEO_NO_CAPTION_HINT.test(description)) {
      description = `${description}\nNo subtitles or captions.`.trim()
    }
    if (!soundscape) soundscape = 'Quiet room tone and natural action sounds.'
    if (!FREEVIDEO_NO_SOUND_SPEECH.test(soundscape)) {
      soundscape = `${soundscape} No speech, no dialogue, no voices; natural breaths and action sounds only.`
    }
    music = 'N/A'
  }
  const parts = [
    `integrated_multimodal_description: ${description}`,
    `overall_soundscape: ${soundscape}`,
    `non_diegetic_music: ${music || 'N/A'}`
  ]
  const dialogue = sections.dialogue.join('\n').trim()
  if (dialogue) parts.push(dialogue)
  if (autoDialogue) {
    if (timing) parts.push(timing)
    parts.push(formatFreeVideoDialogueLines(lineInputs).join('\n'))
  }
  if (!nativeDialogue) {
    const outsideDialogue = text.replace(/<d(?:\s[^>]*)?>[\s\S]*?<\/d>/gi, '')
    if (/[\u4e00-\u9fff]/.test(outsideDialogue)) {
      warnings.push('FreeVideo 画面与声音段应使用英文（中文只放 <d>[Chinese] 台词</d>）；当前正文含中文，H3 会生成中文口音或自创台词')
    }
  }
  return { prompt: parts.join('\n\n'), warnings, nativeDialogue }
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
