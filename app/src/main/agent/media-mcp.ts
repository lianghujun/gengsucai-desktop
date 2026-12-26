import type { MediaReferenceKind, MediaSubmitInput, MediaTaskState, MediaVoiceBinding } from '../../shared/media'
import { aiFrameSize, normalizeAiResolution } from '../../shared/ai'

const TASK_STATE_PENDING = new Set(['processing', 'process', 'running', 'queue', 'queued', 'queuing', 'pending', 'waiting', 'in_progress', 'generating'])
const TASK_STATE_DONE = new Set(['success', 'succeeded', 'succeed', 'done', 'completed', 'complete', 'finished'])
const TASK_STATE_FAILED = new Set(['failed', 'fail', 'error', 'errored', 'cancelled', 'canceled', 'expired', 'timeout', 'not_found'])

export function mapTaskState(value: unknown): MediaTaskState | null {
  const status = String(value ?? '').trim().toLowerCase()
  if (!status) return null
  if (TASK_STATE_FAILED.has(status)) return 'failed'
  if (TASK_STATE_DONE.has(status)) return 'succeeded'
  if (TASK_STATE_PENDING.has(status)) return 'processing'
  return null
}

export function pickTaskState(data: unknown): MediaTaskState | null {
  if (!data || typeof data !== 'object') return null
  const obj = data as Record<string, unknown>
  const nested = obj.data && typeof obj.data === 'object' ? obj.data as Record<string, unknown> : null
  for (const key of ['status', 'state', 'phase', 'task_status', 'taskStatus', 'gen_status']) {
    const value = obj[key] ?? nested?.[key]
    const mapped = mapTaskState(value)
    if (mapped) return mapped
  }
  return null
}

function hasMediaValue(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== ''
  if (Array.isArray(value)) return value.some(hasMediaValue)
  if (value && typeof value === 'object') return Object.values(value as Record<string, unknown>).some(hasMediaValue)
  return value != null
}

export function hasFreeVideoMedia(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const media = value as Record<string, unknown>
  return hasMediaValue(media.first) || hasMediaValue(media.last) || hasMediaValue(media.middle) || hasMediaValue(media.references)
}

// FreeVideo 的首尾帧与参考图藏在 media 里，通用扁平字段映射认不出来；这里单独组装，避免带帧请求被降级成纯文本 t2va。
export function mediaReferenceKey(value: unknown): string {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  return /^https?:\/\//i.test(raw) ? raw : raw.replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase()
}

// 音频在报文中实际出现的顺序：参考音频路径 → 参考音频地址 → 结构化音频；适配器标签编号与校验都以此为准。
export function audioReferenceOrder(input: Pick<MediaSubmitInput, 'referenceAudioPaths' | 'referenceAudioUrls' | 'references'>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (value: unknown) => {
    const raw = String(value ?? '').trim()
    const key = mediaReferenceKey(raw)
    if (!key || seen.has(key)) return
    seen.add(key)
    out.push(raw)
  }
  for (const path of input.referenceAudioPaths || []) push(path)
  for (const url of input.referenceAudioUrls || []) push(url)
  for (const item of input.references || []) if (item?.kind === 'audio') push(item.path || item.url)
  return out
}

export function alignVoiceBindings(bindings: MediaVoiceBinding[], input: Pick<MediaSubmitInput, 'referenceAudioPaths' | 'referenceAudioUrls' | 'references'>): MediaVoiceBinding[] {
  const order = audioReferenceOrder(input)
  if (!order.length) return []
  const byKey = new Map<string, MediaVoiceBinding>()
  for (const binding of bindings) {
    for (const value of [binding.path, binding.url]) {
      const key = mediaReferenceKey(value)
      if (key && !byKey.has(key)) byKey.set(key, binding)
    }
  }
  const out: MediaVoiceBinding[] = []
  order.forEach((value, index) => {
    const binding = byKey.get(mediaReferenceKey(value))
    if (binding) out.push({ ...binding, audioIndex: index + 1 })
  })
  return out
}

function isFreeVideoAudioRef(ref: unknown): boolean {
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return false
  const item = ref as Record<string, unknown>
  if (item.use === 'reference' || item.use === 'original') return true
  const value = String(item.path || item.file || item.url || '')
  return /\.(?:wav|flac|m4a|mp3|ogg|aac|opus)(?:[?#]|$)/i.test(value)
}

// FreeVideo 的参考音频按 media.references 里音频出现顺序编号为 <Audio N>，与图片编号分开计。
export function freeVideoAudioCount(media: unknown): number {
  const references = Array.isArray((media as any)?.references) ? (media as any).references : []
  return references.filter(isFreeVideoAudioRef).length
}

export function freeVideoAudioBindings(media: unknown, bindings: MediaVoiceBinding[] = []): Array<{ audioIndex: number; name: string; path?: string; castId?: string }> {
  const references = Array.isArray((media as any)?.references) ? (media as any).references : []
  const byIndex = new Map<number, MediaVoiceBinding>()
  const byKey = new Map<string, MediaVoiceBinding>()
  for (const binding of bindings) {
    const index = Number(binding.audioIndex)
    if (Number.isInteger(index) && index > 0 && !byIndex.has(index)) byIndex.set(index, binding)
    for (const value of [binding.path, binding.url]) {
      const key = mediaReferenceKey(value)
      if (key && !byKey.has(key)) byKey.set(key, binding)
    }
  }
  const out: Array<{ audioIndex: number; name: string; path?: string; castId?: string }> = []
  let audioIndex = 0
  for (const ref of references) {
    if (!isFreeVideoAudioRef(ref)) continue
    audioIndex += 1
    const file = String((ref as any)?.path || (ref as any)?.file || (ref as any)?.url || '')
    const binding = byIndex.get(audioIndex) || byKey.get(mediaReferenceKey(file))
    if (binding) out.push({ audioIndex, name: binding.name, path: binding.path, castId: binding.castId })
  }
  return out
}

export function mergeFreeVideoMedia(existing: unknown, input: MediaSubmitInput): Record<string, unknown> {
  const media = existing && typeof existing === 'object' && !Array.isArray(existing)
    ? { ...(existing as Record<string, unknown>) }
    : {}
  const first = input.firstFramePath || input.firstFrameUrl
  const last = input.lastFramePath || input.lastFrameUrl
  if (first && !hasMediaValue(media.first)) media.first = { path: first }
  if (last && !hasMediaValue(media.last)) media.last = { path: last }
  const referenceItems = Array.isArray(input.references) ? input.references : []
  const structuredImages: Array<{ path: string }> = []
  const structuredVideos: Array<{ path: string }> = []
  const audioUse = new Map<string, 'original' | 'reference'>()
  for (const item of referenceItems) {
    if (item.kind === 'keyframe') continue
    const path = item.path || item.url || ''
    if (!path) continue
    if (item.kind === 'audio') {
      const key = mediaReferenceKey(path)
      if (item.use === 'original') audioUse.set(key, 'original')
      else if (!audioUse.has(key)) audioUse.set(key, 'reference')
    } else if (item.kind === 'video') {
      structuredVideos.push({ path })
    } else {
      structuredImages.push({ path })
    }
  }
  const audioRefs = audioReferenceOrder({ ...input, references: referenceItems }).map(path => {
    const use = audioUse.get(mediaReferenceKey(path))
    return use === 'original' ? { path, use } : { path, use: 'reference' }
  })
  const references = [
    ...(input.referencePaths || []).map(path => ({ path })),
    ...(input.referenceUrls || []).map(path => ({ path })),
    ...structuredImages,
    ...(input.referenceVideoPaths || []).map(path => ({ path })),
    ...(input.referenceVideoUrls || []).map(path => ({ path })),
    ...(input.videoPaths || []).map(path => ({ path })),
    ...structuredVideos,
    ...audioRefs
  ]
  if (references.length) {
    const list = Array.isArray(media.references) ? [...media.references] : []
    const seen = new Set<string>()
    for (const item of list) {
      const key = mediaReferenceKey((item as any)?.path || (item as any)?.file || (item as any)?.url)
      if (key) seen.add(key)
    }
    for (const item of references) {
      const key = mediaReferenceKey(item.path)
      if (!key || seen.has(key)) continue
      seen.add(key)
      list.push(item)
    }
    media.references = list
  }
  const middle = Array.isArray(input.middleFrames)
    ? input.middleFrames
      .map(item => {
        const path = item.path || item.url || ''
        const at = Number(item.atSec)
        return path && Number.isFinite(at) && at > 0 ? { path, at } : null
      })
      .filter((item): item is { path: string; at: number } => !!item)
    : []
  const structuredMiddle = referenceItems
    .filter(item => item.kind === 'keyframe' && item.frame === 'middle')
    .map(item => {
      const path = item.path || item.url || ''
      const at = Number(item.atMs) / 1000
      return path && Number.isFinite(at) && at > 0 ? { path, at } : null
    })
    .filter((item): item is { path: string; at: number } => !!item)
  const allMiddle = [...middle, ...structuredMiddle]
  if (allMiddle.length) {
    const list = Array.isArray(media.middle) ? [...media.middle] : []
    const seen = new Set(list.map(item => JSON.stringify(item)))
    for (const item of allMiddle) {
      const key = JSON.stringify(item)
      if (seen.has(key)) continue
      seen.add(key)
      list.push(item)
    }
    media.middle = list
  }
  return media
}

export function mapSchemaMediaArgs(schema: any, input: MediaSubmitInput): Record<string, unknown> {
  const props: string[] = Object.keys(schema?.properties || {})
  const has = (...names: string[]) => names.find(name => props.includes(name))
  const isArray = (name: string) => {
    const type = schema?.properties?.[name]?.type
    return type === 'array' || (Array.isArray(type) && type.includes('array'))
  }
  const args: Record<string, unknown> = {}
  const promptKey = has('prompt', 'prompt_text', 'promptText', 'text', 'query', 'content', 'message', 'instruction') || 'prompt'
  args[promptKey] = input.prompt
  const negativeKey = has('negative_prompt', 'negativePrompt')
  if (negativeKey && input.negativePrompt) args[negativeKey] = input.negativePrompt
  const modelKey = has('model', 'model_name', 'modelName')
  if (modelKey && input.model) args[modelKey] = input.model
  const durationKey = has('duration', 'duration_seconds', 'seconds')
  if (durationKey && input.duration) args[durationKey] = input.duration
  const resolutionKey = has('resolution')
  const widthKey = has('width')
  const heightKey = has('height')
  const sizeKey = has('size')
  const hasFrameSize = !!((widthKey && heightKey) || sizeKey)
  if (resolutionKey && input.resolution) args[resolutionKey] = normalizeAiResolution(input.resolution)
  if (!resolutionKey && (input.resolution || input.aspectRatio)) {
    const { width, height } = aiFrameSize(input.aspectRatio || '16:9', input.resolution)
    if (widthKey && heightKey) {
      args[widthKey] = width
      args[heightKey] = height
    } else if (sizeKey) {
      args[sizeKey] = `${width}x${height}`
    }
  }
  // 有宽高或 size 时不再发 aspect：FreeVideo 等工具会把两者视为互斥字段组合
  const aspectKey = has('aspect_ratio', 'aspectRatio', 'ratio', 'aspect')
  if (aspectKey && input.aspectRatio && !hasFrameSize) args[aspectKey] = input.aspectRatio
  const firstKey = has('first_frame_image', 'first_frame', 'image', 'image_url', 'start_image', 'init_image', 'input_image', 'image_path', 'imagePath')
  const firstFrame = input.firstFramePath || input.firstFrameUrl
  if (firstKey && firstFrame) args[firstKey] = firstFrame
  const lastKey = has('last_frame_image', 'last_frame', 'image_tail', 'end_image')
  if (lastKey && (input.lastFramePath || input.lastFrameUrl)) args[lastKey] = input.lastFramePath || input.lastFrameUrl
  const structured = Array.isArray(input.references) ? input.references : []
  const fromStructured = (kind: MediaReferenceKind) => structured
    .filter(item => item.kind === kind)
    .map(item => item.path || item.url || '')
    .filter(Boolean)
  const refs = [
    ...new Set([...(input.referencePaths || []), ...(input.referenceUrls || []), ...fromStructured('image')])
  ]
  const refKey = has('reference_images', 'reference_image', 'reference_urls', 'referenceImages', 'referenceImage', 'images', 'image_urls', 'imageUrls', 'input_images', 'referencePaths')
  if (refKey && refs.length) {
    args[refKey] = refs
  } else if (refs.length && !firstFrame) {
    const fallbackKey = has('image', 'img', 'photo', 'picture', 'reference_image', 'referenceImage')
    if (fallbackKey) args[fallbackKey] = isArray(fallbackKey) ? refs : refs[0]
  }
  const videos = [
    ...new Set([...(input.referenceVideoPaths || []), ...(input.referenceVideoUrls || []), ...(input.videoPaths || []), ...fromStructured('video')])
  ]
  const refVideoKey = has('reference_videos', 'reference_video', 'video_urls', 'videoUrls', 'videos', 'input_videos', 'referenceVideos')
  if (refVideoKey && videos.length) args[refVideoKey] = isArray(refVideoKey) ? videos : videos[0]
  const voiceKey = has('voice', 'voice_id', 'voiceId', 'profile')
  if (voiceKey && input.voice) args[voiceKey] = input.voice
  const formatKey = has('format', 'audio_format', 'response_format')
  if (formatKey && input.format) args[formatKey] = input.format
  const sampleRateKey = has('sample_rate', 'sampleRate', 'sample_rate_hz')
  if (sampleRateKey && input.sampleRate) args[sampleRateKey] = input.sampleRate
  const refAudioKey = has('reference_audios', 'reference_audio', 'reference_audio_url', 'reference_audio_path', 'audio_ref', 'ref_audio', 'voice_sample', 'audio_urls', 'audioUrls')
  const refAudio = audioReferenceOrder(input)
  if (refAudioKey && refAudio.length) args[refAudioKey] = isArray(refAudioKey) ? refAudio : refAudio[0]
  const middleKey = has('middle_frames', 'middleFrames', 'keyframes')
  const middle = [
    ...(input.middleFrames || []).map(item => ({ path: item.path || item.url || '', at: item.atSec }))
  ].filter(item => item.path)
  const structuredMiddle = structured
    .filter(item => item.kind === 'keyframe' && item.frame === 'middle')
    .map(item => ({ path: item.path || item.url || '', at: Number(item.atMs) / 1000 }))
    .filter(item => item.path && Number.isFinite(item.at) && item.at > 0)
  if (middleKey && (middle.length || structuredMiddle.length)) {
    args[middleKey] = [...middle, ...structuredMiddle]
  }
  if (input.continueFromJobId && props.includes('continue_from')) {
    args.continue_from = { from_job: input.continueFromJobId }
  }
  if (input.firstFrameReference && props.includes('first_frame_reference')) {
    args.first_frame_reference = true
  }
  return args
}

export function deepTaskId(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') {
    try { return deepTaskId(JSON.parse(value)) } catch { return '' }
  }
  if (Array.isArray(value)) {
    for (const item of value) { const found = deepTaskId(item); if (found) return found }
    return ''
  }
  if (typeof value !== 'object') return ''
  const obj = value as Record<string, unknown>
  for (const key of ['submit_id', 'submitId', 'generationId', 'generation_id', 'task_id', 'taskId', 'taskID', 'id', 'job_id']) {
    if (typeof obj[key] === 'string' && (obj[key] as string).trim()) return String(obj[key]).trim()
    if (typeof obj[key] === 'number') return String(obj[key])
  }
  for (const key of ['data', 'result', 'content', 'task']) {
    const found = deepTaskId(obj[key])
    if (found) return found
  }
  return ''
}

export function deepUrls(value: unknown, out: string[] = [], depth = 0): string[] {
  if (!value || depth > 6 || out.length >= 8) return out
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) { if (!out.includes(value)) out.push(value) }
    else if (value.startsWith('{') || value.startsWith('[')) { try { deepUrls(JSON.parse(value), out, depth + 1) } catch {} }
    return out
  }
  if (Array.isArray(value)) { for (const item of value) deepUrls(item, out, depth + 1); return out }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>
    if (typeof obj.url === 'string' && /^https?:\/\//i.test(obj.url) && !out.includes(obj.url)) out.push(obj.url)
    for (const item of Object.values(obj)) deepUrls(item, out, depth + 1)
  }
  return out
}
