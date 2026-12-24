import { createHash, createHmac } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import os from 'node:os'
import type { PlatformConfig, PlatformId, PlatformSubmitInput, PlatformTaskState } from '../shared/platform'
import type { MediaVoiceBinding } from '../shared/media'
import { aiFrameSize, normalizeAiResolution } from '../shared/ai'

export interface AdapterOutcome {
  taskId: string
  state: PlatformTaskState
  urls: string[]
  paths?: string[]
  message: string | null
  raw: unknown
}

const TASK_STATE_PENDING = new Set(['processing', 'process', 'running', 'queue', 'queued', 'queuing', 'pending', 'waiting', 'in_progress', 'generating'])
const TASK_STATE_DONE = new Set(['success', 'succeeded', 'succeed', 'done', 'completed', 'complete', 'finished'])
const TASK_STATE_FAILED = new Set(['failed', 'fail', 'error', 'errored', 'cancelled', 'canceled', 'expired', 'timeout', 'not_found'])

export function mapTaskState(value: unknown): PlatformTaskState | null {
  const status = String(value ?? '').trim().toLowerCase()
  if (!status) return null
  if (TASK_STATE_FAILED.has(status)) return 'failed'
  if (TASK_STATE_DONE.has(status)) return 'succeeded'
  if (TASK_STATE_PENDING.has(status)) return 'processing'
  return null
}

export function pickTaskState(data: unknown): PlatformTaskState | null {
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
export function audioReferenceOrder(input: Pick<PlatformSubmitInput, 'referenceAudioPaths' | 'referenceAudioUrls' | 'references'>): string[] {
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

export function alignVoiceBindings(bindings: MediaVoiceBinding[], input: Pick<PlatformSubmitInput, 'referenceAudioPaths' | 'referenceAudioUrls' | 'references'>): MediaVoiceBinding[] {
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

export function mergeFreeVideoMedia(existing: unknown, input: PlatformSubmitInput): Record<string, unknown> {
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

export function mapSchemaMediaArgs(schema: any, input: PlatformSubmitInput): Record<string, unknown> {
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
  const fromStructured = (kind: import('../shared/media').MediaReferenceKind) => structured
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

type FetchLike = typeof fetch

const DEFAULT_BASE: Record<PlatformId, string> = {
  bailian: 'https://token-plan.cn-beijing.maas.aliyuncs.com',
  kling: 'https://api-beijing.klingai.com',
  minimax: 'https://api.minimaxi.com',
  jimeng: 'https://visual.volcengineapi.com',
  vidu: 'https://api.vidu.cn'
}

function baseOf(config: PlatformConfig): string {
  return (config.apiBaseUrl || DEFAULT_BASE[config.id]).replace(/\/+$/, '')
}

async function requestJson(fetcher: FetchLike, url: string, init: RequestInit, timeoutMs = 60000): Promise<any> {
  const res = await fetcher(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  const text = await res.text()
  let json: any = null
  try { json = text ? JSON.parse(text) : null } catch { json = null }
  if (!res.ok) {
    const detail = json ? (json.message || json.err_msg || json.base_resp?.status_msg || JSON.stringify(json).slice(0, 300)) : text.slice(0, 300)
    throw new Error(`平台接口 HTTP ${res.status}${detail ? `：${detail}` : ''}`)
  }
  if (!json) throw new Error('平台接口返回空响应')
  return json
}

function splitKey(raw: string): { access: string; secret: string | null; token: string } {
  const idx = raw.indexOf(':')
  if (idx > 0 && idx < raw.length - 1) return { access: raw.slice(0, idx).trim(), secret: raw.slice(idx + 1).trim(), token: raw }
  return { access: raw.trim(), secret: null, token: raw.trim() }
}

function klingAuth(raw: string): string {
  const { access, secret } = splitKey(raw)
  if (!secret) return `Bearer ${access}`
  const now = Math.floor(Date.now() / 1000)
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({ iss: access, exp: now + 1800, nbf: now - 5 })).toString('base64url')
  const signature = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url')
  return `Bearer ${header}.${payload}.${signature}`
}

function klingBody(input: PlatformSubmitInput, image: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model_name: input.model || 'kling-v2-6',
    prompt: input.prompt,
    negative_prompt: input.negativePrompt || '',
    duration: String(Math.min(30, Math.max(3, Math.round(input.duration || 5)))),
    mode: 'std'
  }
  if (image) {
    body.image = input.firstFrameUrl
    if (input.lastFrameUrl) body.image_tail = input.lastFrameUrl
  } else {
    body.aspect_ratio = input.aspectRatio || '16:9'
  }
  return body
}

function klingTask(json: any): AdapterOutcome {
  if (Number(json.code) !== 0) throw new Error(`可灵接口错误：${json.message || json.code}`)
  const data = json.data || {}
  const videos = Array.isArray(data.task_result?.videos) ? data.task_result.videos : []
  const urls = videos.map((item: any) => String(item?.url || '')).filter(Boolean)
  const status = String(data.task_status || '')
  const state: PlatformTaskState = status === 'succeed' ? 'succeeded' : status === 'failed' ? 'failed' : status === 'processing' ? 'processing' : 'submitted'
  return {
    taskId: String(data.task_id || ''),
    state: state === 'failed' ? 'failed' : urls.length ? 'succeeded' : state,
    urls,
    message: data.task_status_msg || null,
    raw: json
  }
}

async function klingSubmit(config: PlatformConfig, key: string, input: PlatformSubmitInput, fetcher: FetchLike): Promise<AdapterOutcome> {
  const image = !!input.firstFrameUrl
  const json = await requestJson(fetcher, `${baseOf(config)}/v1/videos/${image ? 'image2video' : 'text2video'}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: klingAuth(key) },
    body: JSON.stringify(klingBody(input, image))
  })
  const outcome = klingTask(json)
  if (!outcome.taskId) throw new Error('可灵未返回任务 ID')
  return outcome
}

async function klingQuery(config: PlatformConfig, key: string, taskId: string, input: PlatformSubmitInput | null, fetcher: FetchLike): Promise<AdapterOutcome> {
  const image = !!input?.firstFrameUrl
  const json = await requestJson(fetcher, `${baseOf(config)}/v1/videos/${image ? 'image2video' : 'text2video'}/${encodeURIComponent(taskId)}`, {
    method: 'GET',
    headers: { authorization: klingAuth(key) }
  })
  return klingTask(json)
}

async function minimaxSubmit(config: PlatformConfig, key: string, input: PlatformSubmitInput, fetcher: FetchLike): Promise<AdapterOutcome> {
  const body: Record<string, unknown> = {
    model: input.model || 'MiniMax-Hailuo-02',
    prompt: input.prompt,
    duration: Math.min(10, Math.max(6, Math.round(input.duration || 6))),
    resolution: normalizeAiResolution(input.resolution, '720P') === '1080P' ? '1080P' : '768P'
  }
  if (input.firstFrameUrl) body.first_frame_image = input.firstFrameUrl
  const json = await requestJson(fetcher, `${baseOf(config)}/v1/video_generation`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body)
  })
  if (Number(json.base_resp?.status_code ?? 0) !== 0) throw new Error(`海螺接口错误：${json.base_resp?.status_msg || json.base_resp?.status_code}`)
  const taskId = String(json.task_id || '')
  if (!taskId) throw new Error('海螺未返回任务 ID')
  return { taskId, state: 'submitted', urls: [], message: null, raw: json }
}

async function minimaxQuery(config: PlatformConfig, key: string, taskId: string, _input: PlatformSubmitInput | null, fetcher: FetchLike): Promise<AdapterOutcome> {
  const json = await requestJson(fetcher, `${baseOf(config)}/v1/query/video_generation?task_id=${encodeURIComponent(taskId)}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${key}` }
  })
  if (Number(json.base_resp?.status_code ?? 0) !== 0) throw new Error(`海螺接口错误：${json.base_resp?.status_msg || json.base_resp?.status_code}`)
  const status = String(json.status || '')
  if (status !== 'Success') {
    const state: PlatformTaskState = mapTaskState(status) ?? 'processing'
    return { taskId, state, urls: [], message: status || null, raw: json }
  }
  const fileId = String(json.file_id || '')
  if (!fileId) return { taskId, state: 'failed', urls: [], message: '任务成功但缺少文件 ID', raw: json }
  const file = await requestJson(fetcher, `${baseOf(config)}/v1/files/retrieve?file_id=${encodeURIComponent(fileId)}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${key}` }
  })
  const url = String(file.file?.download_url || '')
  return { taskId, state: url ? 'succeeded' : 'failed', urls: url ? [url] : [], message: url ? null : '未返回下载地址', raw: file }
}

async function viduSubmit(config: PlatformConfig, key: string, input: PlatformSubmitInput, fetcher: FetchLike): Promise<AdapterOutcome> {
  const image = !!input.firstFrameUrl
  const body: Record<string, unknown> = {
    model: input.model || 'vidu2.0',
    prompt: input.prompt,
    duration: Math.round(input.duration || 4),
    resolution: normalizeAiResolution(input.resolution, '720P').toLowerCase()
  }
  if (image) {
    body.images = input.lastFrameUrl ? [input.firstFrameUrl, input.lastFrameUrl] : [input.firstFrameUrl]
  } else {
    body.aspect_ratio = input.aspectRatio || '16:9'
  }
  const json = await requestJson(fetcher, `${baseOf(config)}/ent/v2/${image ? 'img2video' : 'text2video'}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Token ${key}` },
    body: JSON.stringify(body)
  })
  if (json.err_code) throw new Error(`Vidu 接口错误：${json.err_msg || json.err_code}`)
  const taskId = String(json.task_id || '')
  if (!taskId) throw new Error('Vidu 未返回任务 ID')
  return { taskId, state: 'submitted', urls: [], message: null, raw: json }
}

async function viduQuery(config: PlatformConfig, key: string, taskId: string, _input: PlatformSubmitInput | null, fetcher: FetchLike): Promise<AdapterOutcome> {
  const json = await requestJson(fetcher, `${baseOf(config)}/ent/v2/tasks/${encodeURIComponent(taskId)}/creations`, {
    method: 'GET',
    headers: { authorization: `Token ${key}` }
  })
  const urls = (Array.isArray(json.creations) ? json.creations : []).map((item: any) => String(item?.url || '')).filter(Boolean)
  const state = String(json.state || '')
  const mapped: PlatformTaskState = state === 'success' ? 'succeeded' : state === 'failed' ? 'failed' : state === 'processing' ? 'processing' : 'submitted'
  return { taskId, state: mapped, urls, message: json.err_msg || null, raw: json }
}

function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac('sha256', key).update(value).digest()
}

function volcSignedRequest(config: PlatformConfig, key: string, action: string, body: Record<string, unknown>): { url: string; headers: Record<string, string>; body: string } {
  const { access, secret } = splitKey(key)
  if (!secret) throw new Error('即梦需要 AccessKey:SecretKey 形式的密钥')
  const host = (config.apiBaseUrl || DEFAULT_BASE.jimeng).replace(/^https?:\/\//, '').replace(/\/+$/, '')
  const region = 'cn-north-1'
  const service = 'cv'
  const now = new Date()
  const xDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const date = xDate.slice(0, 8)
  const payload = JSON.stringify(body)
  const query = `Action=${action}&Version=2022-08-31`
  const headers: Record<string, string> = { host, 'content-type': 'application/json', 'x-content-sha256': sha256Hex(payload), 'x-date': xDate }
  const signedHeaders = 'content-type;host;x-content-sha256;x-date'
  const canonicalHeaders = signedHeaders.split(';').map(name => `${name}:${headers[name]}`).join('\n')
  const canonical = ['POST', '/', query, canonicalHeaders, '', signedHeaders, sha256Hex(payload)].join('\n')
  const scope = `${date}/${region}/${service}/request`
  const stringToSign = ['HMAC-SHA256', xDate, scope, sha256Hex(canonical)].join('\n')
  const kDate = hmac(`VOLC${secret}`, date)
  const kRegion = hmac(kDate, region)
  const kService = hmac(kRegion, service)
  const signing = hmac(kService, 'request')
  const signature = createHmac('sha256', signing).update(stringToSign).digest('hex')
  headers.authorization = `HMAC-SHA256 Credential=${access}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  return { url: `${(config.apiBaseUrl || DEFAULT_BASE.jimeng).replace(/\/+$/, '')}/?${query}`, headers, body: payload }
}

function jimengReqKey(input: PlatformSubmitInput): string {
  if (input.firstFrameUrl && input.lastFrameUrl) return 'jimeng_i2v_first_tail_v30'
  if (input.firstFrameUrl) return 'jimeng_i2v_first_v30'
  return 'jimeng_t2v_v30'
}

async function jimengSubmit(config: PlatformConfig, key: string, input: PlatformSubmitInput, fetcher: FetchLike): Promise<AdapterOutcome> {
  const reqKey = jimengReqKey(input)
  const body: Record<string, unknown> = { req_key: reqKey, prompt: input.prompt, aspect_ratio: input.aspectRatio || '16:9' }
  if (input.firstFrameUrl) body.image_urls = input.lastFrameUrl ? [input.firstFrameUrl, input.lastFrameUrl] : [input.firstFrameUrl]
  const signed = volcSignedRequest(config, key, 'CVSync2AsyncSubmitTask', body)
  const json = await requestJson(fetcher, signed.url, { method: 'POST', headers: signed.headers, body: signed.body })
  if (json.ResponseMetadata?.Error) throw new Error(`即梦接口错误：${json.ResponseMetadata.Error.Message || json.ResponseMetadata.Error.Code}`)
  const taskId = String(json.data?.task_id || '')
  if (!taskId) throw new Error('即梦未返回任务 ID')
  return { taskId, state: 'submitted', urls: [], message: null, raw: json }
}

async function jimengQuery(config: PlatformConfig, key: string, taskId: string, input: PlatformSubmitInput | null, fetcher: FetchLike): Promise<AdapterOutcome> {
  const body = { req_key: input ? jimengReqKey(input) : 'jimeng_t2v_v30', task_id: taskId }
  const signed = volcSignedRequest(config, key, 'CVSync2AsyncGetResult', body)
  const json = await requestJson(fetcher, signed.url, { method: 'POST', headers: signed.headers, body: signed.body })
  if (json.ResponseMetadata?.Error) throw new Error(`即梦接口错误：${json.ResponseMetadata.Error.Message || json.ResponseMetadata.Error.Code}`)
  const status = String(json.data?.status || '')
  const urls = Array.isArray(json.data?.video_urls) ? json.data.video_urls.map((item: any) => String(item?.url || item || '')).filter(Boolean) : []
  if (!urls.length && json.data?.video_url) urls.push(String(json.data.video_url))
  if (!urls.length && json.data?.binary_data_base64) return { taskId, state: 'succeeded', urls: [], message: '即梦返回内联视频数据，暂不支持直接保存为镜头结果', raw: json }
  const state: PlatformTaskState = mapTaskState(status) ?? 'processing'
  return { taskId, state, urls, message: status || null, raw: json }
}

function quoteWinArg(value: string): string {
  if (!value) return '""'
  if (!/[\s"&|<>^]/.test(value)) return value
  return '"' + value.replace(/"/g, '""') + '"'
}

function assertCmdSafe(value: string): void {
  if (/[\0\r\n]/.test(value)) throw new Error('CLI 参数包含换行或控制字符，已拒绝执行')
  // % 在 cmd 中会展开变量，引号内也无法可靠转义，直接拒绝比拼接更安全
  if (value.includes('%')) throw new Error('CLI 参数包含 %，为避免 cmd 变量展开，已拒绝执行；请改写提示词或改用 API 通道')
}

async function runCli(command: string, args: string[], timeoutMs = 120000): Promise<string> {
  const isWindows = process.platform === 'win32'
  if (isWindows) {
    assertCmdSafe(command)
    for (const arg of args) assertCmdSafe(String(arg))
  }
  const child = isWindows
    ? spawn('cmd.exe', ['/d', '/s', '/c', [command, ...args].map(quoteWinArg).join(' ')], { windowsHide: true, shell: false })
    : spawn(command, args, { windowsHide: true, shell: false })
  const output = await new Promise<string>((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('CLI 执行超时')) }, timeoutMs)
    child.stdout?.on('data', chunk => { stdout += String(chunk) })
    child.stderr?.on('data', chunk => { stderr += String(chunk) })
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('close', code => {
      clearTimeout(timer)
      if (code === 0) resolve(stdout)
      else reject(new Error(`CLI 退出码 ${code}${stderr ? `：${stderr.slice(0, 300)}` : ''}`))
    })
  })
  const lines = output.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  for (let index = lines.length - 1; index >= 0; index--) {
    if (lines[index].startsWith('{')) return lines[index]
  }
  if (!output.trim()) throw new Error('CLI 没有输出 JSON 结果')
  return output.trim()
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

function deepPaths(value: unknown, out: string[] = [], depth = 0): string[] {
  if (!value || depth > 5) return out
  if (typeof value === 'string') {
    if (/^(?:[A-Za-z]:\\|\/)/.test(value) && !value.startsWith('//')) out.push(value)
    return out
  }
  if (Array.isArray(value)) { for (const item of value) deepPaths(item, out, depth + 1); return out }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>
    for (const key of ['result', 'file', 'path', 'local_path', 'localPath']) {
      if (typeof obj[key] === 'string') deepPaths(obj[key], out, depth + 1)
    }
  }
  return out
}

function cliOutcome(json: any): AdapterOutcome {
  const taskId = deepTaskId(json)
  if (!taskId) throw new Error('CLI 未返回任务 ID')
  const status = String(json.status || json.state || json.data?.status || '')
  const urls = deepUrls(json)
  const paths = deepPaths(json)
  const state: PlatformTaskState = mapTaskState(status) ?? (urls.length ? 'succeeded' : 'submitted')
  const message = json.message || json.error || json.msg || null
  return { taskId, state, urls, paths, message, raw: json }
}

function collectUnderDir(value: unknown, dir: string, out: string[], depth = 0): void {
  if (!value || depth > 8 || !dir) return
  if (typeof value === 'string') {
    if (value.startsWith(dir) && !out.includes(value)) out.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectUnderDir(item, dir, out, depth + 1)
    return
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) collectUnderDir(item, dir, out, depth + 1)
  }
}

function bailianCliTaskId(input: PlatformSubmitInput): string {
  return 'bl-' + createHash('sha1').update(`${Date.now()}:${input.kind || 'video'}:${input.prompt}`).digest('hex').slice(0, 16)
}

function bailianCliOutDir(input: PlatformSubmitInput): string {
  const dir = input.outDir && String(input.outDir).trim() ? String(input.outDir) : join(os.tmpdir(), 'gengshipin-bailian')
  mkdirSync(dir, { recursive: true })
  return dir
}

function bailianCliSubmitArgs(input: PlatformSubmitInput, outDir: string, taskId: string): { args: string[]; expected: string | null } {
  const kind = input.kind || 'video'
  const model = input.model ? ['--model', input.model] : []
  const json = ['--output', 'json']
  if (kind === 'audio') {
    const format = (input.format || 'mp3').toLowerCase()
    const out = join(outDir, `${taskId}.${format}`)
    return {
      expected: out,
      args: [
        'speech', 'synthesize', '--text', input.prompt, '--out', out,
        ...model,
        ...(input.voice ? ['--voice', input.voice] : []),
        ...(input.format ? ['--format', input.format] : []),
        ...(input.sampleRate ? ['--sample-rate', String(input.sampleRate)] : []),
        ...json
      ]
    }
  }
  if (kind === 'image') {
    const refs = [
      ...(input.firstFramePath ? [input.firstFramePath] : []),
      ...(input.firstFrameUrl ? [input.firstFrameUrl] : []),
      ...(input.referencePaths || []),
      ...(input.referenceUrls || [])
    ]
    const size = input.aspectRatio || '16:9'
    return {
      expected: null,
      args: refs.length
        ? ['image', 'edit', ...refs.flatMap(ref => ['--image', ref]), '--prompt', input.prompt, '--size', size, '--out-dir', outDir, ...model, ...(input.negativePrompt ? ['--negative-prompt', input.negativePrompt] : []), ...json]
        : ['image', 'generate', '--prompt', input.prompt, '--size', size, '--n', '1', '--out-dir', outDir, ...model, ...(input.negativePrompt ? ['--negative-prompt', input.negativePrompt] : []), ...json]
    }
  }
  const extraRefs = (input.referencePaths || []).length + (input.referenceUrls || []).length
  if (extraRefs) throw new Error('百炼 CLI 视频只支持首帧与尾帧；参考生视频请改走百炼 API 通道')
  const expected = join(outDir, `${taskId}.mp4`)
  const args = ['video', 'generate', '--prompt', input.prompt, '--download', expected, ...model]
  const image = input.firstFramePath || input.firstFrameUrl
  const last = input.lastFramePath || input.lastFrameUrl
  if (image) args.push('--image', image)
  if (last) args.push('--last-frame', last)
  if (input.duration) args.push('--duration', String(input.duration))
  if (input.resolution) args.push('--resolution', normalizeAiResolution(input.resolution, '720P'))
  if (input.aspectRatio) args.push('--ratio', input.aspectRatio)
  if (input.negativePrompt) args.push('--negative-prompt', input.negativePrompt)
  args.push(...json)
  return { args, expected }
}

async function bailianCliSubmit(config: PlatformConfig, input: PlatformSubmitInput, _fetcher: FetchLike): Promise<AdapterOutcome> {
  const taskId = bailianCliTaskId(input)
  const outDir = bailianCliOutDir(input)
  const { args, expected } = bailianCliSubmitArgs(input, outDir, taskId)
  const before = new Set(existsSync(outDir) ? readdirSync(outDir) : [])
  const text = await runCli(config.cliCommand || 'bl', args, input.kind === 'video' ? 900000 : 240000)
  let json: any = null
  try { json = JSON.parse(text) } catch { json = null }
  const paths: string[] = []
  collectUnderDir(json, outDir, paths)
  if (existsSync(outDir)) {
    for (const name of readdirSync(outDir)) {
      if (before.has(name)) continue
      const full = join(outDir, name)
      try { if (statSync(full).isFile() && !paths.includes(full)) paths.push(full) } catch {}
    }
  }
  if (expected && existsSync(expected) && !paths.includes(expected)) paths.push(expected)
  const urls = deepUrls(json)
  if (!paths.length && !urls.length) {
    throw new Error(`百炼 CLI 未返回结果文件：${String(text || '无输出').slice(0, 300)}`)
  }
  return {
    taskId,
    state: 'succeeded',
    urls,
    paths,
    message: null,
    raw: json ?? text
  }
}

async function bailianCliAccount(config: PlatformConfig): Promise<unknown> {
  const text = await runCli(config.cliCommand || 'bl', ['auth', 'status', '--output', 'json'], 30000)
  return JSON.parse(text)
}

export function jimengOutcome(json: any, fallbackId = ''): AdapterOutcome {
  const taskId = String(json.submit_id || json.submitId || fallbackId || '')
  if (!taskId) throw new Error('即梦 CLI 未返回 submit_id')
  const status = String(json.gen_status || json.status || '')
  const rawResult = json.result
  const urls = deepUrls(rawResult)
  const paths = deepPaths(rawResult)
  const state: PlatformTaskState = mapTaskState(status) ?? 'submitted'
  return {
    taskId,
    state: state === 'succeeded' && !urls.length && !paths.length ? 'processing' : state,
    urls,
    paths,
    message: json.fail_reason || json.message || null,
    raw: json
  }
}

export function jimengCliArgs(input: PlatformSubmitInput): string[] {
  const first = input.firstFramePath || input.firstFrameUrl || ''
  const last = input.lastFramePath || input.lastFrameUrl || ''
  const structured = Array.isArray(input.references) ? input.references : []
  const fromKind = (kind: string) => structured.filter(item => item.kind === kind).map(item => item.path || item.url || '').filter(Boolean)
  const refs = [...new Set([...(input.referencePaths || []), ...(input.referenceUrls || []), ...fromKind('image')])]
  const videos = [...new Set([...(input.videoPaths || []), ...(input.referenceVideoPaths || []), ...fromKind('video')])]
  const audios = Array.from(new Set([
    ...(input.audioPath ? [input.audioPath] : []),
    ...(input.referenceAudioPaths || []),
    ...fromKind('audio')
  ]))
  const models = input.model || 'seedance2.0'
  const duration = String(Math.min(15, Math.max(4, Math.round(input.duration || 5))))
  const resolution = normalizeAiResolution(input.resolution, '720P').toLowerCase()
  if (first && last && !refs.length && !videos.length && !audios.length) {
    return [
      'frames2video', `--first=${first}`, `--last=${last}`, `--prompt=${input.prompt}`,
      `--duration=${duration}`, `--model_version=${models}`, `--video_resolution=${resolution}`, '--poll=0'
    ]
  }
  if (first && !refs.length && !videos.length && !audios.length) {
    return [
      'image2video', `--image=${first}`, `--prompt=${input.prompt}`,
      `--duration=${duration}`, `--model_version=${models}`, `--video_resolution=${resolution}`, '--poll=0'
    ]
  }
  if (refs.length || videos.length || audios.length) {
    const args = ['multimodal2video', `--prompt=${input.prompt}`, `--duration=${duration}`, `--model_version=${models}`, '--poll=0']
    args.push(`--ratio=${input.aspectRatio || '16:9'}`)
    if (resolution) args.push(`--video_resolution=${resolution}`)
    if (first) args.push(`--image=${first}`)
    if (last) args.push(`--image=${last}`)
    for (const image of refs) args.push(`--image=${image}`)
    for (const video of videos) args.push(`--video=${video}`)
    for (const audio of audios) args.push(`--audio=${audio}`)
    return args
  }
  const args = ['text2video', `--prompt=${input.prompt}`, `--duration=${duration}`, `--ratio=${input.aspectRatio || '16:9'}`, `--model_version=${models}`, '--poll=0']
  if (resolution) args.push(`--video_resolution=${resolution}`)
  return args
}

function klingCliArgs(input: PlatformSubmitInput): string[] {
  const image = !!input.firstFrameUrl
  const args = [image ? 'image_to_video' : 'text_to_video', '--model', input.model || 'kling-v2-6', '--quiet']
  if (image) args.push('--image', String(input.firstFrameUrl))
  if (image && input.lastFrameUrl) args.push('--tailImage', String(input.lastFrameUrl))
  if (input.duration) args.push('--duration', String(Math.max(3, Math.round(input.duration))))
  if (!image && input.aspectRatio) args.push('--aspectRatio', input.aspectRatio)
  args.push(input.prompt)
  return args
}

export async function cliSubmit(config: PlatformConfig, input: PlatformSubmitInput, _fetcher: FetchLike): Promise<AdapterOutcome> {
  if (config.id === 'bailian') return bailianCliSubmit(config, input, _fetcher)
  if (config.id === 'kling') {
    const text = await runCli(config.cliCommand, klingCliArgs(input), 180000)
    return cliOutcome(JSON.parse(text))
  }
  if (config.id === 'jimeng') {
    const text = await runCli(config.cliCommand, jimengCliArgs(input), 120000)
    return jimengOutcome(JSON.parse(text))
  }
  const text = await runCli(config.cliCommand, ['submit', '--json', JSON.stringify(input)])
  return cliOutcome(JSON.parse(text))
}

export async function cliAccount(config: PlatformConfig): Promise<unknown> {
  if (config.id === 'bailian') return bailianCliAccount(config)
  const text = config.id === 'jimeng'
    ? await runCli(config.cliCommand, ['user_credit'], 30000)
    : await runCli(config.cliCommand, ['account', '--quiet'], 30000)
  return JSON.parse(text)
}

export async function cliQuery(config: PlatformConfig, taskId: string, _input: PlatformSubmitInput | null, _fetcher: FetchLike): Promise<AdapterOutcome> {
  if (config.id === 'bailian') throw new Error('百炼 CLI 为同步执行，结果在提交时已返回，无需查询任务')
  if (config.id === 'kling') {
    const text = await runCli(config.cliCommand, ['query_tasks', taskId, '--quiet'], 60000)
    return cliOutcome(JSON.parse(text))
  }
  if (config.id === 'jimeng') {
    const text = await runCli(config.cliCommand, ['query_result', `--submit_id=${taskId}`], 60000)
    return jimengOutcome(JSON.parse(text), taskId)
  }
  const text = await runCli(config.cliCommand, ['status', taskId])
  return cliOutcome(JSON.parse(text))
}

function bailianHeaders(key: string, asyncVideo = false): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json', authorization: `Bearer ${key.trim()}` }
  if (asyncVideo) headers['X-DashScope-Async'] = 'enable'
  return headers
}

function bailianUrls(value: unknown, out: string[] = [], depth = 0): string[] {
  if (!value || depth > 6 || out.length >= 8) return out
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value) && !out.includes(value)) out.push(value)
    return out
  }
  if (Array.isArray(value)) {
    for (const item of value) bailianUrls(item, out, depth + 1)
    return out
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) bailianUrls(item, out, depth + 1)
  }
  return out
}

function bailianSyncId(prefix: string, input: PlatformSubmitInput): string {
  return `${prefix}-${createHash('sha1').update(`${Date.now()}:${input.prompt}`).digest('hex').slice(0, 16)}`
}

function bailianImageSize(input: PlatformSubmitInput): string {
  const { width, height } = aiFrameSize(input.aspectRatio || '16:9', input.resolution)
  return `${width}*${height}`
}

function happywanAudioData(path: string): string {
  if (!existsSync(path)) throw new Error('参考音频文件不存在')
  const ext = extname(path).toLowerCase()
  const mime = ext === '.wav' ? 'audio/wav' : ext === '.mp3' ? 'audio/mp3' : ''
  if (!mime) throw new Error('HappyWan 参考音频只支持 wav / mp3 文件')
  if (statSync(path).size > 15 * 1024 * 1024) throw new Error('HappyWan 参考音频单文件不能超过 15MB')
  return `data:${mime};base64,${readFileSync(path).toString('base64')}`
}

const IMAGE_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.gif': 'image/gif', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff',
  '.heic': 'image/heic', '.heif': 'image/heif'
}

function localImageData(path: string, label: string, maxBytes: number): string {
  if (!existsSync(path)) throw new Error(`${label}不存在：${path}`)
  const stat = statSync(path)
  if (!stat.isFile()) throw new Error(`${label}不是文件：${path}`)
  if (stat.size > maxBytes) throw new Error(`${label}超过 ${Math.round(maxBytes / 1024 / 1024)}MB，请压缩或改用公网 URL：${path}`)
  const mime = IMAGE_MIME[extname(path).toLowerCase()]
  if (!mime) throw new Error(`${label}格式不支持，仅支持 JPG/PNG/WEBP/GIF/BMP/TIFF/HEIC：${path}`)
  return `data:${mime};base64,${readFileSync(path).toString('base64')}`
}

function externalMediaUrl(value: string | undefined, label: string): string | undefined {
  const raw = String(value || '').trim()
  if (!raw) return undefined
  if (/^data:/i.test(raw) || /^oss:\/\//i.test(raw)) return raw
  if (!/^https?:\/\//i.test(raw)) throw new Error(`${label}必须是公网 URL 或本地文件`)
  const host = (() => { try { return new URL(raw).hostname.toLowerCase() } catch { return '' } })()
  if (!host || host === 'localhost' || host === '::1' || /^(?:127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0)/.test(host) || /^172\.(?:1[6-9]|2\d|3[01])\./.test(host)) {
    throw new Error(`${label}是内网地址，平台无法访问；请改用本地文件或公网 URL`)
  }
  return raw
}

function bailianImageRefs(input: PlatformSubmitInput): string[] {
  const refs = [
    ...(input.referencePaths || []).map(path => localImageData(path, '参考图', 7 * 1024 * 1024)),
    ...(input.referenceUrls || []).map((url, index) => externalMediaUrl(url, `参考图 ${index + 1}`) || '').filter(Boolean)
  ]
  if (input.firstFramePath) refs.push(localImageData(input.firstFramePath, '首帧图', 7 * 1024 * 1024))
  else if (input.firstFrameUrl) refs.push(externalMediaUrl(input.firstFrameUrl, '首帧图') || '')
  return refs.filter(Boolean)
}

function bailianTask(json: any, fallbackTaskId = ''): AdapterOutcome {
  const out = json?.output || {}
  const status = String(out.task_status || json?.task_status || '')
  const urls = [out.video_url, out.image_url, out.audio_url, ...bailianUrls(out)]
    .filter((value): value is string => typeof value === 'string' && /^https?:\/\//i.test(value))
    .filter((value, index, list) => list.indexOf(value) === index)
  const failed = status === 'FAILED' || status === 'CANCELED' || status === 'UNKNOWN'
  const state: PlatformTaskState = failed ? 'failed' : status === 'SUCCEEDED' || urls.length ? 'succeeded' : status === 'RUNNING' ? 'processing' : 'submitted'
  return {
    taskId: String(out.task_id || json?.task_id || fallbackTaskId || ''),
    state,
    urls: failed ? [] : urls,
    message: out.message || out.code || json?.message || (failed ? `任务状态 ${status || '未知'}` : null),
    raw: json
  }
}

async function bailianImage(config: PlatformConfig, key: string, input: PlatformSubmitInput, fetcher: FetchLike): Promise<AdapterOutcome> {
  const content: Array<Record<string, string>> = [{ text: input.prompt }]
  const refs = bailianImageRefs(input)
  const maxRefs = /qwen-image-2\.1/i.test(input.model || '') ? 10 : 3
  if (refs.length > maxRefs) throw new Error(`当前图片模型最多接收 ${maxRefs} 张参考图，收到 ${refs.length} 张；请减少参考图或改传更少视图`)
  for (const url of refs) content.push({ image: url })
  const body: Record<string, unknown> = {
    model: input.model || 'qwen-image-3.0-pro',
    input: { messages: [{ role: 'user', content }] },
    parameters: { size: bailianImageSize(input) }
  }
  const json = await requestJson(fetcher, `${baseOf(config)}/api/v1/services/aigc/multimodal-generation/generation`, {
    method: 'POST', headers: bailianHeaders(key), body: JSON.stringify(body)
  }, 180000)
  const contentOut = json?.output?.choices?.[0]?.message?.content
  const urls = Array.isArray(contentOut) ? bailianUrls(contentOut) : bailianUrls(contentOut ?? json?.output)
  const taskId = String(json?.output?.task_id || json?.request_id || bailianSyncId('img', input))
  if (!urls.length) throw new Error(`百炼图片接口未返回图片地址：${String(json?.output?.message || json?.message || json?.code || '未知响应').slice(0, 200)}`)
  return { taskId, state: 'succeeded', urls, message: null, raw: json }
}

async function bailianSpeech(config: PlatformConfig, key: string, input: PlatformSubmitInput, fetcher: FetchLike): Promise<AdapterOutcome> {
  const body = {
    model: input.model || 'qwen-audio-3.0-tts-plus',
    input: {
      text: input.prompt,
      voice: input.voice || 'longanhuan_v3.6',
      format: input.format || 'mp3',
      sample_rate: input.sampleRate || 22050
    }
  }
  const json = await requestJson(fetcher, `${baseOf(config)}/api/v1/services/audio/tts/SpeechSynthesizer`, {
    method: 'POST', headers: bailianHeaders(key), body: JSON.stringify(body)
  }, 120000)
  const urls = bailianUrls(json?.output?.audio ?? json?.output)
  const taskId = String(json?.output?.request_id || json?.request_id || bailianSyncId('tts', input))
  if (!urls.length) throw new Error(`百炼语音接口未返回音频地址：${String(json?.output?.message || json?.message || json?.code || '未知响应').slice(0, 200)}`)
  return { taskId, state: 'succeeded', urls, message: null, raw: json }
}

async function bailianVideo(config: PlatformConfig, key: string, input: PlatformSubmitInput, fetcher: FetchLike): Promise<AdapterOutcome> {
  const model = input.model || 'happywan'
  const happywan = /^happywan(?:-|$)/i.test(model)
  const frames: Array<{ type: string; url: string }> = []
  if (input.firstFramePath) frames.push({ type: 'first_frame', url: localImageData(input.firstFramePath, '首帧图', 30 * 1024 * 1024) })
  else if (input.firstFrameUrl) frames.push({ type: 'first_frame', url: externalMediaUrl(input.firstFrameUrl, '首帧图') || '' })
  if (input.lastFramePath) frames.push({ type: 'last_frame', url: localImageData(input.lastFramePath, '尾帧图', 30 * 1024 * 1024) })
  else if (input.lastFrameUrl) frames.push({ type: 'last_frame', url: externalMediaUrl(input.lastFrameUrl, '尾帧图') || '' })
  const structured = Array.isArray(input.references) ? input.references : []
  const structuredPaths = (kind: string) => structured.filter(item => item.kind === kind && item.path).map(item => item.path as string)
  const structuredUrls = (kind: string) => structured.filter(item => item.kind === kind && item.url).map(item => item.url as string)
  const imagePaths = [...new Set([...(input.referencePaths || []), ...structuredPaths('image')])]
  const imageUrls = [...new Set([...(input.referenceUrls || []), ...structuredUrls('image')])]
  const videoPaths = [...new Set([...(input.referenceVideoPaths || []), ...structuredPaths('video')])]
  const videoRefs = [...new Set([...(input.referenceVideoUrls || []), ...structuredUrls('video')])]
  const audioRefs = [...new Set([...(input.referenceAudioUrls || []), ...structuredUrls('audio')])]
  const audioPaths = [...new Set([...(input.referenceAudioPaths || []), ...structuredPaths('audio')])]
  if (!happywan && (videoRefs.length || videoPaths.length || audioRefs.length || audioPaths.length)) {
    throw new Error('参考视频与参考音频目前仅支持百炼 happywan 模型')
  }
  if (videoPaths.length) throw new Error('百炼 API 的参考视频只接受公网 URL；本地视频请改用上游或 MCP/CLI 通道')
  const referenceMedia: Array<{ type: string; url: string }> = [
    ...imagePaths.map(path => ({ type: 'reference_image', url: localImageData(path, '参考图', 30 * 1024 * 1024) })),
    ...imageUrls.map((url, index) => ({ type: 'reference_image', url: externalMediaUrl(url, `参考图 ${index + 1}`) || '' })),
    ...videoRefs.map((url, index) => ({ type: 'reference_video', url: externalMediaUrl(url, `参考视频 ${index + 1}`) || '' })),
    ...audioRefs.map((url, index) => ({ type: 'reference_audio', url: externalMediaUrl(url, `参考音频 ${index + 1}`) || '' })),
    ...audioPaths.map(path => ({ type: 'reference_audio', url: happywanAudioData(path) }))
  ].filter(item => !!item.url)
  if (happywan && frames.length && referenceMedia.length) {
    throw new Error('百炼 HappyWan 的帧控制（first_frame/last_frame）与参考生视频（reference_image/reference_video/reference_audio）不能同时使用：请只留其中一种。')
  }
  const count = (type: string) => referenceMedia.filter(item => item.type === type).length
  if (happywan && count('reference_image') > 50) throw new Error('HappyWan 参考图最多 50 张')
  if (happywan && count('reference_video') > 10) throw new Error('HappyWan 参考视频最多 10 段')
  if (happywan && count('reference_audio') > 10) throw new Error('HappyWan 参考音频最多 10 段')
  const media = frames.length ? frames : referenceMedia
  const body: Record<string, unknown> = {
    model,
    input: { prompt: input.prompt },
    parameters: {}
  }
  if (media.length) (body.input as Record<string, unknown>).media = media
  const parameters = body.parameters as Record<string, unknown>
  if (input.duration) parameters.duration = happywan ? Math.min(45, Math.max(2, Math.round(input.duration))) : Math.round(input.duration)
  if (input.resolution) parameters.resolution = normalizeAiResolution(input.resolution, '720P')
  if (input.aspectRatio) parameters.ratio = input.aspectRatio
  if (happywan) {
    parameters.audio = true
    parameters.watermark = false
    if (media.length) parameters.reference_task_type = frames.length ? 'auto' : 'reference'
  }
  const json = await requestJson(fetcher, `${baseOf(config)}/api/v1/services/aigc/video-generation/video-synthesis`, {
    method: 'POST', headers: bailianHeaders(key, true), body: JSON.stringify(body)
  }, 90000)
  const outcome = bailianTask(json)
  if (!outcome.taskId) throw new Error('百炼未返回任务 ID')
  return outcome
}

async function bailianSubmit(config: PlatformConfig, key: string, input: PlatformSubmitInput, fetcher: FetchLike): Promise<AdapterOutcome> {
  if (input.kind === 'image') return bailianImage(config, key, input, fetcher)
  if (input.kind === 'audio') return bailianSpeech(config, key, input, fetcher)
  return bailianVideo(config, key, input, fetcher)
}

async function bailianQuery(config: PlatformConfig, key: string, taskId: string, _input: PlatformSubmitInput | null, fetcher: FetchLike): Promise<AdapterOutcome> {
  const json = await requestJson(fetcher, `${baseOf(config)}/api/v1/tasks/${encodeURIComponent(taskId)}`, {
    method: 'GET', headers: bailianHeaders(key)
  }, 60000)
  return bailianTask(json, taskId)
}

export async function apiSubmit(config: PlatformConfig, key: string, input: PlatformSubmitInput, fetcher: FetchLike = fetch): Promise<AdapterOutcome> {
  if (config.id === 'bailian') return bailianSubmit(config, key, input, fetcher)
  if (config.id === 'kling') return klingSubmit(config, key, input, fetcher)
  if (config.id === 'minimax') return minimaxSubmit(config, key, input, fetcher)
  if (config.id === 'vidu') return viduSubmit(config, key, input, fetcher)
  return jimengSubmit(config, key, input, fetcher)
}

export async function apiQuery(config: PlatformConfig, key: string, taskId: string, input: PlatformSubmitInput | null, fetcher: FetchLike = fetch): Promise<AdapterOutcome> {
  if (config.id === 'bailian') return bailianQuery(config, key, taskId, input, fetcher)
  if (config.id === 'kling') return klingQuery(config, key, taskId, input, fetcher)
  if (config.id === 'minimax') return minimaxQuery(config, key, taskId, input, fetcher)
  if (config.id === 'vidu') return viduQuery(config, key, taskId, input, fetcher)
  return jimengQuery(config, key, taskId, input, fetcher)
}