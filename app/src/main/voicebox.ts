import type { CapabilityList, SettingsState } from '../shared/types'
import { EMPTY_MEDIA_DEFAULTS, EMPTY_MEDIA_LOCKS, type MediaRouteLocks, type MediaRouteView } from '../shared/media'
import { buildMediaRoutes, resolveMediaRoute } from './agent/media-routes'
import { appLog } from './logger'

export function voiceboxSpeechBase(url: string | null | undefined): string {
  const raw = String(url || '').trim()
  if (!raw) return ''
  try {
    const parsed = new URL(raw)
    parsed.pathname = parsed.pathname.replace(/\/mcp\/?$/i, '') || '/'
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString().replace(/\/$/, '')
  } catch {
    return ''
  }
}

export function resolveVoiceboxRoute(
  settings: SettingsState,
  capabilities: CapabilityList | null,
  locks: MediaRouteLocks = EMPTY_MEDIA_LOCKS
): { route: MediaRouteView; base: string } {
  const routes = buildMediaRoutes(settings, capabilities)
  const resolved = resolveMediaRoute('audio', routes, locks, settings.media || EMPTY_MEDIA_DEFAULTS)
  const route = resolved.route
  if (route.protocol !== 'voicebox') {
    throw new Error(`当前音色参考通道「${route.name}」不是 VoiceBox 语音协议，不能按造声提示词生成音色；请在 设置 → 能力 → 生成通道 选择 VoiceBox 语音协议通道`)
  }
  const serverId = /^mcp:(.+):audio$/.exec(route.id)?.[1] || route.id.slice(4, route.id.length - ':audio'.length)
  const server = (capabilities?.mcpServers || []).find(item => item.id === serverId)
  const base = voiceboxSpeechBase(server?.url)
  if (!base) throw new Error('VoiceBox 通道缺少服务地址：请把 MCP 服务器配置为 HTTP 地址（如 http://127.0.0.1:17493/mcp）')
  return { route, base }
}

export function voiceReferenceSampleText(name: string): string {
  const safe = String(name || '').replace(/\s+/g, '').slice(0, 10) || '这个角色'
  return `你好，我是${safe}。今天想和你聊聊最近发生的事，我们慢慢说，不着急。我想把心里的话，慢慢讲给你听。`
}

export function voiceboxWavDurationMs(bytes: Buffer): number | null {
  if (bytes.length < 12 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') return null
  let offset = 12
  let byteRate = 0
  let dataBytes = 0
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('ascii', offset, offset + 4)
    const length = bytes.readUInt32LE(offset + 4)
    if (id === 'fmt ' && offset + 16 <= bytes.length) byteRate = bytes.readUInt32LE(offset + 16)
    if (id === 'data') {
      dataBytes = Math.min(length, bytes.length - offset - 8)
      break
    }
    offset += 8 + length + (length % 2)
  }
  if (!byteRate || !dataBytes) return null
  return Math.round((dataBytes / byteRate) * 1000)
}

async function errorDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => '')
  return text ? `：${text.slice(0, 300)}` : ''
}

async function voiceboxFetch(
  base: string,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs: number; signal?: AbortSignal }
): Promise<Response> {
  const timeout = AbortSignal.timeout(init.timeoutMs)
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  try {
    return await fetch(`${base}${path}`, { method: init.method, headers: init.headers, body: init.body, signal })
  } catch (error: any) {
    if (init.signal?.aborted) throw error
    const cause = timeout.aborted ? '请求超时' : (error?.cause?.code || error?.cause?.message || error?.message || '连接失败')
    throw new Error(`无法连接本机 VoiceBox（${base}）：${cause}`)
  }
}

export async function voiceboxEnsureDesignModel(base: string, signal?: AbortSignal): Promise<void> {
  const res = await voiceboxFetch(base, '/models/status', { timeoutMs: 20000, signal })
  if (!res.ok) throw new Error(`读取本机 VoiceBox 模型状态失败 HTTP ${res.status}${await errorDetail(res)}`)
  const data: any = await res.json().catch(() => null)
  const models = Array.isArray(data?.models) ? data.models : []
  const model = models.find((item: any) => item?.model_name === 'qwen-voice-design-1.7B' || item?.model_name === 'qwen-voice-design' || item?.engine === 'qwen_voice_design')
  if (!model) throw new Error('本机 VoiceBox 没有音色设计模型 qwen-voice-design-1.7B，无法按造声提示词生成音色')
  if (!model.downloaded) throw new Error('本机 VoiceBox 的音色设计模型 qwen-voice-design-1.7B 尚未下载，请先下载模型后再生成')
}

export async function voiceboxCreateDesignedProfile(base: string, input: { name: string; prompt: string }, signal?: AbortSignal): Promise<string> {
  const name = String(input.name || '').trim().slice(0, 70) || '素材库音色'
  const res = await voiceboxFetch(base, '/profiles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: `${name}·${Date.now().toString(36)}`,
      description: '素材库音色参考',
      language: 'zh',
      voice_type: 'designed',
      design_prompt: String(input.prompt || '').trim().slice(0, 1800),
      default_engine: 'qwen_voice_design'
    }),
    timeoutMs: 60000,
    signal
  })
  if (!res.ok) throw new Error(`本机 VoiceBox 创建音色档案失败 HTTP ${res.status}${await errorDetail(res)}`)
  const data: any = await res.json().catch(() => null)
  const id = String(data?.id || '')
  if (!id) throw new Error('本机 VoiceBox 未返回音色档案 ID')
  return id
}

export async function voiceboxSynthesizeWav(base: string, profileId: string, text: string, signal?: AbortSignal): Promise<Buffer> {
  const res = await voiceboxFetch(base, '/v1/audio/speech', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'qwen_voice_design',
      input: text,
      voice: profileId,
      response_format: 'wav'
    }),
    timeoutMs: 180000,
    signal
  })
  if (!res.ok) throw new Error(`本机 VoiceBox 合成参考音频失败 HTTP ${res.status}${await errorDetail(res)}`)
  const bytes = Buffer.from(await res.arrayBuffer())
  if (!bytes.length) throw new Error('本机 VoiceBox 返回空音频')
  return bytes
}

export async function voiceboxDeleteProfile(base: string, profileId: string): Promise<void> {
  const res = await voiceboxFetch(base, `/profiles/${encodeURIComponent(profileId)}`, {
    method: 'DELETE',
    timeoutMs: 15000
  })
  if (!res.ok && res.status !== 404) throw new Error(`本机 VoiceBox 删除临时音色档案失败 HTTP ${res.status}${await errorDetail(res)}`)
}

export async function voiceboxGenerateDesignedWav(input: {
  base: string
  name: string
  prompt: string
  text: string
  scope: string
  signal?: AbortSignal
  onStage?: (stage: 'model' | 'profile' | 'synth') => void
}): Promise<Buffer> {
  input.onStage?.('model')
  await voiceboxEnsureDesignModel(input.base, input.signal)
  input.onStage?.('profile')
  const profileId = await voiceboxCreateDesignedProfile(input.base, { name: input.name, prompt: input.prompt }, input.signal)
  try {
    input.onStage?.('synth')
    const wav = await voiceboxSynthesizeWav(input.base, profileId, input.text, input.signal)
    if (input.signal?.aborted) throw new Error('已取消')
    return wav
  } finally {
    try {
      await voiceboxDeleteProfile(input.base, profileId)
    } catch (error: any) {
      appLog('warn', input.scope, '清理临时音色档案失败', { profileId, error: String(error?.message || error) })
    }
  }
}
