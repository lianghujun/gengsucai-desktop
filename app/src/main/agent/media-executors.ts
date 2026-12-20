import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { safeStorage } from 'electron'
import type { AgentModelConfig } from '../../shared/agent'
import type { MediaKind } from '../../shared/media'
import type { PlatformConfig, PlatformSubmitInput } from '../../shared/platform'
import { apiSubmit, apiQuery, type AdapterOutcome } from '../platform-adapters'
import { writeFileAtomic } from '../atomic-write'

function decryptKey(cipher: string | null): string {
  if (!cipher) throw new Error('模型密钥未配置')
  if (!safeStorage.isEncryptionAvailable()) throw new Error('本机加密不可用，无法读取模型密钥')
  try {
    return safeStorage.decryptString(Buffer.from(cipher, 'base64'))
  } catch {
    throw new Error('模型密钥无法解密，请在设置中重新填写密钥')
  }
}

function taskId(): string {
  return 'model-' + crypto.randomBytes(6).toString('hex')
}

function baseUrl(model: AgentModelConfig): string {
  const value = String(model.baseUrl || '').replace(/\/+$/, '')
  if (!value) throw new Error('模型接口地址未配置')
  return value
}

function openAiSize(input: PlatformSubmitInput, imageApi: string): string {
  const ratio = input.aspectRatio || '16:9'
  const gptImage = imageApi === 'gpt-image'
  const sizes: Record<string, string> = gptImage
    ? {
      '16:9': '1536x1024', '9:16': '1024x1536', '1:1': '1024x1024',
      '4:3': '1536x1024', '3:4': '1024x1536', '3:2': '1536x1024', '2:3': '1024x1536'
    }
    : {
      '16:9': '1792x1024', '9:16': '1024x1792', '1:1': '1024x1024',
      '4:3': '1536x1024', '3:4': '1024x1536', '3:2': '1536x1024', '2:3': '1024x1536'
    }
  return sizes[ratio] || '1024x1024'
}

function ensureOutDir(outDir: string | undefined): string {
  const dir = outDir && String(outDir).trim() ? String(outDir) : path.join(process.cwd(), 'out', 'model')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

async function openAiImage(model: AgentModelConfig, input: PlatformSubmitInput, outDir: string): Promise<AdapterOutcome> {
  const key = decryptKey(model.keyCipher)
  const id = taskId()
  const gptImage = model.imageApi === 'gpt-image'
  const body: Record<string, unknown> = {
    model: model.model,
    prompt: input.prompt,
    size: openAiSize(input, model.imageApi),
    n: 1
  }
  if (!gptImage) body.response_format = 'b64_json'
  const res = await fetch(`${baseUrl(model)}/images/generations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(240000)
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`模型图片接口 HTTP ${res.status}：${text.slice(0, 300)}`)
  let json: any = null
  try { json = JSON.parse(text) } catch { json = null }
  const entries = Array.isArray(json?.data) ? json.data : []
  const paths: string[] = []
  const urls: string[] = []
  for (const [index, entry] of entries.entries()) {
    if (entry?.b64_json) {
      const file = path.join(outDir, `${id}-${index + 1}.png`)
      writeFileAtomic(file, Buffer.from(String(entry.b64_json), 'base64'))
      paths.push(file)
    } else if (entry?.url) {
      urls.push(String(entry.url))
    }
  }
  if (!paths.length && !urls.length) throw new Error(`模型图片接口未返回结果：${text.slice(0, 200)}`)
  return { taskId: id, state: 'succeeded', urls, paths, message: null, raw: json }
}

async function openAiSpeech(model: AgentModelConfig, input: PlatformSubmitInput, outDir: string): Promise<AdapterOutcome> {
  const key = decryptKey(model.keyCipher)
  const id = taskId()
  const res = await fetch(`${baseUrl(model)}/audio/speech`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: model.model,
      input: input.prompt,
      voice: input.voice || 'alloy',
      response_format: input.format || 'mp3'
    }),
    signal: AbortSignal.timeout(240000)
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`模型语音接口 HTTP ${res.status}：${text.slice(0, 300)}`)
  }
  const buffer = Buffer.from(await res.arrayBuffer())
  if (!buffer.length) throw new Error('模型语音接口返回空音频')
  const ext = (input.format || 'mp3').toLowerCase().replace(/[^.a-z0-9]/g, '') || 'mp3'
  const file = path.join(outDir, `${id}.${ext}`)
  writeFileAtomic(file, buffer)
  return { taskId: id, state: 'succeeded', urls: [], paths: [file], message: null, raw: null }
}

function vendorConfig(model: AgentModelConfig): PlatformConfig {
  if (model.mediaProtocol === 'openai') throw new Error('OpenAI 兼容协议不能作为平台厂商执行')
  return {
    id: model.mediaProtocol,
    name: model.name,
    mode: 'api',
    mcpServerId: null,
    cliCommand: '',
    apiBaseUrl: baseUrl(model),
    apiKeyCipher: model.keyCipher,
    region: 'cn',
    enabled: true
  }
}

export async function submitModelMedia(model: AgentModelConfig, kind: MediaKind, input: PlatformSubmitInput, outDir: string | undefined): Promise<AdapterOutcome> {
  const dir = ensureOutDir(outDir)
  if (kind === 'image') {
    if (model.mediaProtocol === 'openai') return openAiImage(model, input, dir)
    if (model.mediaProtocol !== 'bailian') throw new Error('该模型协议不支持图片生成')
    return apiSubmit(vendorConfig(model), decryptKey(model.keyCipher), { ...input, kind: 'image', outDir: dir })
  }
  if (kind === 'audio') {
    if (model.mediaProtocol === 'openai') return openAiSpeech(model, input, dir)
    if (model.mediaProtocol !== 'bailian') throw new Error('该模型协议不支持语音合成')
    return apiSubmit(vendorConfig(model), decryptKey(model.keyCipher), { ...input, kind: 'audio', outDir: dir })
  }
  if (model.mediaProtocol === 'openai') throw new Error('OpenAI 兼容协议没有视频直连执行器；请改用平台或 MCP 通道')
  return apiSubmit(vendorConfig(model), decryptKey(model.keyCipher), { ...input, kind: 'video', outDir: dir })
}

export async function queryModelMedia(model: AgentModelConfig, taskIdValue: string, input: PlatformSubmitInput | null): Promise<AdapterOutcome> {
  if (model.mediaProtocol === 'openai') throw new Error('OpenAI 兼容媒体接口为同步执行，没有任务查询')
  return apiQuery(vendorConfig(model), decryptKey(model.keyCipher), taskIdValue, input)
}
