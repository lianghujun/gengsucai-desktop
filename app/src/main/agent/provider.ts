import { AgentCancelledError } from './cancel'
import { safeStorage } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import type { SettingsState } from '../../shared/types'
import { activeAgentModel, resolvedMaxOutputTokens, thinkingRequestParams, type AgentModelConfig, type AgentThinkingLevel } from '../../shared/agent'
import type { AgentProviderId } from '../../shared/agent'
import { PROVIDER_LIMITS } from './limits'
import { connectionTestPrompt } from './prompts'

export type ProviderContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
export type ProviderContent = string | ProviderContentPart[]

export interface ProviderMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: ProviderContent
  tool_call_id?: string
  tool_calls?: ProviderToolCall[]
}

function contentText(content: ProviderContent | undefined): string {
  if (!content) return ''
  if (typeof content === 'string') return content
  return content.filter((part): part is { type: 'text'; text: string } => part.type === 'text').map(part => part.text).join('\n')
}

export interface ProviderToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
  argumentsError?: string
}

export interface ProviderToolSchema {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export type ProviderFinishReason = 'stop' | 'length' | 'tool_calls' | 'other'

export interface ProviderReply {
  content: string
  thinking: string[]
  toolCalls: ProviderToolCall[]
  provider: AgentProviderId
  model: string | null
  usage: { input: number; output: number } | null
  finishReason?: ProviderFinishReason
}

function normalizeFinishReason(reason: unknown): ProviderFinishReason | undefined {
  if (reason === 'length' || reason === 'max_tokens') return 'length'
  if (reason === 'tool_calls' || reason === 'tool_use') return 'tool_calls'
  if (reason === 'stop' || reason === 'end_turn' || reason === 'stop_sequence') return 'stop'
  return reason ? 'other' : undefined
}

export interface ProviderRequest {
  settings: SettingsState
  messages: ProviderMessage[]
  tools: ProviderToolSchema[]
  signal: AbortSignal
  maxOutputTokens?: number
  fake?: boolean
  thinkingLevel?: AgentThinkingLevel
  onDelta?: (kind: 'thinking' | 'content' | 'tool', text: string) => void
}

function parseJson(raw: unknown): any {
  if (typeof raw !== 'string') return null
  try { return JSON.parse(raw) } catch {}
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try { return JSON.parse(raw.slice(start, end + 1)) } catch {}
  }
  return null
}

function parseToolArguments(raw: unknown): { arguments: Record<string, unknown>; error?: string } {
  if (raw == null) return { arguments: {} }
  if (typeof raw === 'object') {
    return Array.isArray(raw) ? { arguments: {}, error: '工具参数必须是 JSON 对象' } : { arguments: raw as Record<string, unknown> }
  }
  const text = String(raw).trim()
  if (!text) return { arguments: {} }
  const parsed = parseJson(text)
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { arguments: parsed }
  return {
    arguments: {},
    error: `工具参数 JSON 无法解析（收到 ${text.length} 个字符：${text.slice(0, 60).replace(/\s+/g, ' ')}${text.length > 60 ? '…' : ''}）；重新调用并输出完整合法的 JSON 对象，大段内容先写入工作区文件再传路径`
  }
}

function toolCallsFromOpenAI(message: any): ProviderToolCall[] {
  const list = Array.isArray(message?.tool_calls) ? message.tool_calls : []
  return list.map((call: any, index: number): ProviderToolCall | null => {
    const name = String(call?.function?.name || '')
    if (!name) return null
    const parsed = parseToolArguments(call?.function?.arguments)
    return {
      id: String(call?.id || `call-${Date.now()}-${index}`),
      name,
      arguments: parsed.arguments,
      ...(parsed.error ? { argumentsError: parsed.error } : {})
    }
  }).filter((call: ProviderToolCall | null): call is ProviderToolCall => Boolean(call))
}

function decryptKey(cipher: string | null): string {
  if (!cipher) return ''
  if (!safeStorage.isEncryptionAvailable()) throw new Error('本机加密不可用，无法读取模型密钥；请在设置中重新填写密钥')
  try {
    return safeStorage.decryptString(Buffer.from(cipher, 'base64'))
  } catch {
    throw new Error('模型密钥无法解密；请在设置中重新填写密钥')
  }
}

function fakeReply(messages: ProviderMessage[]): ProviderReply {
  const lastUser = contentText([...messages].reverse().find(item => item.role === 'user')?.content || '')
  if (/搜索测试/.test(lastUser) && !messages.some(item => item.role === 'tool')) {
    return {
      content: '',
      thinking: ['调用网页搜索'],
      toolCalls: [{ id: `fake-search-${Date.now()}`, name: 'web_search', arguments: { query: '梗视频', count: 3 } }],
      provider: 'openai', model: 'fake', usage: null
    }
  }
  if (/内联安装界面测试/.test(lastUser) && !messages.some(item => item.role === 'tool')) {
    return {
      content: '',
      thinking: ['请求安装本地 MCP'],
      toolCalls: [{ id: `fake-install-${Date.now()}`, name: 'mcp_request_install', arguments: { kind: 'mcp', name: 'inline-ui-test', config: { command: process.execPath, args: [path.join(process.cwd(), 'tests', 'fixtures', 'fake-mcp.js')] } } }],
      provider: 'openai', model: 'fake', usage: null
    }
  }
  if (/远程安装测试/.test(lastUser) && !messages.some(item => item.role === 'tool')) {
    return {
      content: '',
      thinking: ['请求安装远程 MCP'],
      toolCalls: [{ id: `fake-install-http-${Date.now()}`, name: 'mcp_request_install', arguments: { kind: 'mcp', name: 'voicebox-ui', config: { url: 'http://127.0.0.1:17493/mcp', headers: { 'X-Voicebox-Client-Id': 'claude-code' } } } }],
      provider: 'openai', model: 'fake', usage: null
    }
  }
  if (/能力启用测试/.test(lastUser) && !messages.some(item => item.role === 'tool')) {
    return {
      content: '',
      thinking: ['启用本地 MCP'],
      toolCalls: [{ id: `fake-enable-${Date.now()}`, name: 'mcp_enable', arguments: { name: 'fake-loop' } }],
      provider: 'openai', model: 'fake', usage: null
    }
  }
  if (/终端测试/.test(lastUser) && !messages.some(item => item.role === 'tool')) {
    return {
      content: '',
      thinking: ['执行终端命令'],
      toolCalls: [{ id: `fake-run-${Date.now()}`, name: 'workspace_run', arguments: { command: process.execPath, args: ['--version'], cwdArea: 'out', timeoutMs: 20000 } }],
      provider: 'openai', model: 'fake', usage: null
    }
  }
  if (/界面测试/.test(lastUser) && !messages.some(item => item.role === 'tool')) {
    return {
      content: '',
      thinking: ['切换界面'],
      toolCalls: [{ id: `fake-ui-${Date.now()}`, name: 'ui_action', arguments: { action: 'settings', section: 'runtime' } }],
      provider: 'openai', model: 'fake', usage: null
    }
  }
  if (/媒体生成测试/.test(lastUser) && !messages.some(item => item.role === 'tool')) {
    return {
      content: '',
      thinking: ['调用媒体生成'],
      toolCalls: [{ id: `fake-media-${Date.now()}`, name: 'media_generate', arguments: { kind: 'image', prompt: '一张测试画面' } }],
      provider: 'openai', model: 'fake', usage: null
    }
  }
  if (/技能脚本测试/.test(lastUser) && !messages.some(item => item.role === 'tool')) {
    return {
      content: '',
      thinking: ['定位场次契约', '运行镜头节奏脚本'],
      toolCalls: [{ id: `fake-skill-${Date.now()}`, name: 'skill_run_script', arguments: { skill: 'storyboard-workshop', script: 'shot-plan', args: { durationMs: 12000, shots: 4, mood: '紧张' } } }],
      provider: 'openai', model: 'fake', usage: null
    }
  }
  if (/提问测试/.test(lastUser)) {
    const answered = messages.some(item => item.role === 'tool')
    if (!answered) {
      return {
        content: '',
        thinking: ['需要用户选择存储方案'],
        toolCalls: [{
          id: `fake-question-${Date.now()}`,
          name: 'ask_user_question',
          arguments: {
            header: '存储边界',
            question: 'AI 工作台与素材库的存储边界怎么划？',
            options: [
              { label: '独立存储', description: '新建应用级工作台库，互不依赖' },
              { label: '只去界面门槛', description: '仍共用素材库文件' }
            ],
            allowOther: true
          }
        }],
        provider: 'openai', model: 'fake', usage: null
      }
    }
    return {
      content: '收到你的选择，继续执行。',
      thinking: ['按用户选择继续'],
      toolCalls: [], provider: 'openai', model: 'fake', usage: null
    }
  }
  if (/续跑测试/.test(lastUser) && !messages.some(item => item.role === 'tool')) {
    return {
      content: '',
      thinking: ['安排自动续跑'],
      toolCalls: [{ id: `fake-continue-${Date.now()}`, name: 'turn_schedule', arguments: { reason: '继续完成后续步骤' } }],
      provider: 'openai', model: 'fake', usage: null
    }
  }
  if (/过程流测试/.test(lastUser)) {
    const rounds = messages.filter(item => item.role === 'tool').length
    if (rounds === 0) {
      return {
        content: '先核对素材库与可用能力。',
        thinking: ['先看素材库里有什么，确认场景、个体与文本素材的数量和缺描述/特征情况，再决定先补分析还是先整理大纲', '再确认能力清单'],
        toolCalls: [
          { id: `fake-flow-lib-${Date.now()}`, name: 'library_search', arguments: { query: '猫' } },
          { id: `fake-flow-cap-${Date.now()}`, name: 'mcp_search', arguments: { query: '抓取' } }
        ],
        provider: 'openai', model: 'fake', usage: null
      }
    }
    if (rounds === 2) {
      return {
        content: '再补一次任务盘点。',
        thinking: ['确认后台任务'],
        toolCalls: [{ id: `fake-flow-task-${Date.now()}`, name: 'tasks_list', arguments: {} }],
        provider: 'openai', model: 'fake', usage: null
      }
    }
    return {
      content: [
        '## 检查结果',
        '',
        '素材、能力与任务都核对完毕。',
        '',
        '- 素材库结构正常',
        '- 能力清单已刷新',
        '- 后台任务已盘点'
      ].join('\n'),
      thinking: ['整理结论'],
      toolCalls: [], provider: 'openai', model: 'fake', usage: null
    }
  }
  if (/渲染测试/.test(lastUser)) {
    return {
      content: [
        '## 渲染测试',
        '',
        '这是 **Markdown**、`行内代码` 与表格。',
        '',
        '第一段用于检查段落间距。',
        '',
        '第二段紧接其后。',
        '',
        '- 列表第一项',
        '- 列表第二项',
        '',
        '| 项目 | 值 |',
        '| --- | --- |',
        '| 素材 | [示例素材](asset:1) |',
        '| 个体 | [第二个素材](asset:2) |',
        '',
        '```ts',
        'const answer = 42',
        '```'
      ].join('\n'),
      thinking: ['确认 Markdown 块', '返回素材引用'],
      toolCalls: [], provider: 'openai', model: 'fake', usage: null
    }
  }

  const last = messages[messages.length - 1]
  const userText = messages.filter(item => item.role === 'user').map(item => contentText(item.content)).join('\n')
  const lastUserText = [...messages].reverse().find(item => item.role === 'user')?.content || ''
  const lastUserTextValue = contentText(lastUserText)
  if (last?.role === 'tool') {
    const tool = parseJson(contentText(last.content))
    if (/分析.*素材/.test(lastUserTextValue) && tool?.tool === 'project_get') {
      const shots = tool?.data?.shots || []
      const previewIds = String(tool?.data?.preview || '').match(/"sourceAssetId":\s*\d+/g) || []
      const ids = [...new Set([
        ...shots.map((item: any) => item.sourceAssetId),
        ...previewIds.map((text: string) => Number(text.replace(/\D/g, '')))
      ].filter((id: any) => id != null && id !== 0))]
      const all = /全部|所有/.test(lastUserTextValue)
      const picked = all ? ids : ids.slice(0, 1)
      return {
        content: '',
        thinking: ['盘点项目素材', '提交元素分析'],
        toolCalls: [{ id: `fake-analyze-${Date.now()}`, name: 'analyze_elements', arguments: { assetIds: picked } }],
        provider: 'openai', model: 'fake', usage: null
      }
    }
    if (/改剧本/.test(userText) && tool?.tool === 'project_get') {
      const shots = tool?.data?.shots || []
      const previewIds = String(tool?.data?.preview || '').match(/"outlineId":\s*(\d+)/g) || []
      const fallbackId = previewIds.length ? Number(previewIds[0].replace(/\D/g, '')) : 0
      const shot = shots.find((item: any) => item.sourceShotId != null) || shots[0] || (fallbackId ? { outlineId: fallbackId } : null)
      if (shot?.outlineId) {
        return {
          content: '',
          thinking: ['读取项目结构', '定位第一个有源镜头', '改写镜头剧本'],
          toolCalls: [{ id: `fake-update-${Date.now()}`, name: 'outline_shot_update', arguments: { outlineId: shot.outlineId, patch: { positivePrompt: 'Agent 撤销测试：角色A在雨夜巷口回头，写实纪实。' } } }],
          provider: 'openai', model: 'fake', usage: null
        }
      }
    }
    return {
      content: '已读取项目结构，可以继续生成或修改大纲。',
      thinking: ['读取工具结果', '整理项目结构'],
      toolCalls: [], provider: 'openai', model: 'fake', usage: null
    }
  }
  const user = contentText([...messages].reverse().find(item => item.role === 'user')?.content)
  if (/分析.*素材/.test(user) && !messages.some(item => item.role === 'tool')) {
    return {
      content: '',
      thinking: ['盘点项目素材'],
      toolCalls: [{ id: `fake-${Date.now()}`, name: 'project_get', arguments: { sections: ['shots'] } }],
      provider: 'openai', model: 'fake', usage: null
    }
  }
  if (/改剧本/.test(user) && !messages.some(item => item.role === 'tool')) {
    return {
      content: '', thinking: ['读取项目结构'],
      toolCalls: [{ id: `fake-${Date.now()}`, name: 'project_get', arguments: { sections: ['shots'] } }],
      provider: 'openai', model: 'fake', usage: null
    }
  }
  if (/生成.*计划镜头/.test(user)) {
    return {
      content: '',
      thinking: ['读取计划镜头'],
      toolCalls: [{ id: `fake-${Date.now()}`, name: 'project_get', arguments: { sections: ['shots'] } }],
      provider: 'openai', model: 'fake', usage: null
    }
  }
  if (/读取项目|盘点|项目结构/.test(user)) {
    return {
      content: '',
      thinking: ['识别为项目盘点请求', '调用项目读取工具'],
      toolCalls: [{ id: `fake-${Date.now()}`, name: 'project_get', arguments: { sections: ['shots'] } }],
      provider: 'openai', model: 'fake', usage: null
    }
  }
  return {
    content: '收到。我会先读取项目状态，再按你的要求处理。',
    thinking: ['读取当前项目摘要', '等待下一步修改'],
    toolCalls: [], provider: 'openai', model: 'fake', usage: null
  }
}

async function runWithIdleGuard<T>(signal: AbortSignal, run: (idle: ReturnType<typeof createIdleGuard>) => Promise<T>): Promise<T> {
  const idle = createIdleGuard(PROVIDER_LIMITS.requestTimeoutMs)
  try {
    return await run(idle)
  } catch (error) {
    if (idle.aborted() && !signal.aborted) throw idle.timeoutError
    throw error
  } finally {
    idle.stop()
  }
}

function createIdleGuard(ms: number) {
  const controller = new AbortController()
  const timeoutError = new Error(`模型响应超时（${Math.max(1, Math.round(ms / 1000))} 秒没有新数据）`)
  let timer: ReturnType<typeof setTimeout> | null = null
  const stop = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }
  const touch = () => {
    stop()
    timer = setTimeout(() => controller.abort(timeoutError), ms)
  }
  touch()
  return {
    signal: controller.signal,
    timeoutError,
    touch,
    stop,
    aborted: () => controller.signal.aborted
  }
}

function sleepMs(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new AgentCancelledError()); return }
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, ms)
    const abort = () => { clearTimeout(timer); reject(new AgentCancelledError()) }
    signal.addEventListener('abort', abort, { once: true })
  })
}

function transientFetchError(error: unknown): boolean {
  const message = String((error as any)?.message || error || '')
  return /fetch failed|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|ENOTFOUND|socket hang up|network|连接被重置|网络/i.test(message)
}

async function fetchWithRateLimitRetry(url: string, init: RequestInit, cancelSignal: AbortSignal): Promise<Response> {
  let response: Response | null = null
  for (let attempt = 0; attempt <= PROVIDER_LIMITS.rateLimitRetries; attempt += 1) {
    try {
      response = await fetch(url, init)
    } catch (error) {
      if (cancelSignal.aborted) throw new AgentCancelledError()
      if (!transientFetchError(error) || attempt >= PROVIDER_LIMITS.rateLimitRetries) throw error
      await sleepMs(PROVIDER_LIMITS.rateLimitDelayMs * (attempt + 1), cancelSignal)
      continue
    }
    const retryableStatus = response.status === 429 || response.status === 500 || response.status === 502 || response.status === 503 || response.status === 504
    if (!retryableStatus) return response
    if (response.status === 429) {
      const probe = await response.clone().text().catch(() => '')
      if (/quota_exceeded|credit_quota|额度|quota limit/i.test(probe)) {
        throw new Error(`模型服务额度已用尽（HTTP 429）：${probe.slice(0, PROVIDER_LIMITS.errorSnippetChars)}`)
      }
    }
    if (attempt >= PROVIDER_LIMITS.rateLimitRetries) return response
    await response.text().catch(() => '')
    const header = Number(response.headers.get('retry-after'))
    const delay = Number.isFinite(header) && header > 0 ? header * 1000 : PROVIDER_LIMITS.rateLimitDelayMs * (attempt + 1)
    await sleepMs(delay, cancelSignal)
  }
  return response as Response
}

function openAiUrl(base: string): string {
  const value = base.replace(/\/$/, '')
  if (/\/chat\/completions$/.test(value)) return value
  return value + '/chat/completions'
}

async function streamOpenAi(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  signal: AbortSignal,
  onDelta?: (kind: 'thinking' | 'content' | 'tool', text: string) => void
): Promise<{ content: string; thinking: string; toolCalls: ProviderToolCall[]; usage: any; finishReason?: ProviderFinishReason }> {
  const idle = createIdleGuard(PROVIDER_LIMITS.requestTimeoutMs)
  try {
    const res = await fetchWithRateLimitRetry(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...body, stream: true }),
      signal: AbortSignal.any([signal, idle.signal])
    }, signal)
    if (!res.ok) {
      const errorText = await res.text().catch(() => '')
      throw new Error(`模型请求失败 HTTP ${res.status} ${errorText.slice(0, PROVIDER_LIMITS.errorSnippetChars)}`)
    }
    idle.touch()
    const type = res.headers.get('content-type') || ''
    if (!type.includes('event-stream')) {
      const json: any = await res.json()
      const message = json?.choices?.[0]?.message || {}
      const thinking = String(message.reasoning_content || message.reasoning || '')
      if (thinking) onDelta?.('thinking', thinking)
      const content = String(message.content || '')
      if (content) onDelta?.('content', content)
      return { content, thinking, toolCalls: toolCallsFromOpenAI(message), usage: json?.usage || null, finishReason: normalizeFinishReason(json?.choices?.[0]?.finish_reason) }
    }
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let content = ''
    let thinking = ''
    let usage: any = null
    let finishReason: ProviderFinishReason | undefined
    const calls = new Map<number, { id: string; name: string; arguments: string }>()
    let lastCallIndex = -1
    const consume = (part: string) => {
      const lines = part.split('\n')
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (!data || data === '[DONE]') continue
        const json: any = parseJson(data)
        if (!json) continue
        if (json.usage) usage = json.usage
        const choice = json?.choices?.[0]
        if (!choice) continue
        const finish = normalizeFinishReason(choice.finish_reason)
        if (finish) finishReason = finish
        const delta = choice.delta || {}
        const think = delta.reasoning_content || delta.reasoning
        if (typeof think === 'string' && think) {
          thinking += think
          onDelta?.('thinking', think)
        }
        if (typeof delta.content === 'string' && delta.content) {
          content += delta.content
          onDelta?.('content', delta.content)
        }
        for (const piece of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
          const rawIndex = Number(piece.index)
          let index: number
          if (piece.index !== undefined && piece.index !== null && Number.isFinite(rawIndex)) index = rawIndex
          else if (piece.id || piece.function?.name) index = calls.size
          else index = lastCallIndex >= 0 ? lastCallIndex : calls.size
          lastCallIndex = index
          const current = calls.get(index) || { id: '', name: '', arguments: '' }
          if (piece.id) current.id = String(piece.id)
          if (piece.function?.name) current.name += String(piece.function.name)
          if (piece.function?.arguments) current.arguments += String(piece.function.arguments)
          if (piece.id || piece.function?.name || piece.function?.arguments) onDelta?.('tool', '')
          calls.set(index, current)
        }
      }
    }
    while (true) {
      const { done, value } = await reader.read()
      idle.touch()
      if (done) break
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n')
      const parts = buffer.split('\n\n')
      buffer = parts.pop() || ''
      for (const part of parts) consume(part)
    }
    buffer = (buffer + decoder.decode()).replace(/\r\n/g, '\n')
    if (buffer) consume(buffer)
    const toolCalls = [...calls.values()].filter(call => call.name).map((call, index): ProviderToolCall => {
      const parsed = parseToolArguments(call.arguments)
      return {
        id: call.id || `stream-${Date.now()}-${index}`,
        name: call.name,
        arguments: parsed.arguments,
        ...(parsed.error ? { argumentsError: parsed.error } : {})
      }
    })
    return { content, thinking, toolCalls, usage, finishReason }
  } catch (error) {
    if (idle.aborted() && !signal.aborted) throw idle.timeoutError
    throw error
  } finally {
    idle.stop()
  }
}

async function openAiReply(req: ProviderRequest, model: AgentModelConfig): Promise<ProviderReply> {
  const key = decryptKey(model.keyCipher)
  if (!model.baseUrl || !model.model || !key) throw new Error(`外部模型「${model.name}」未配置完整`)
  const streamed = await streamOpenAi(
    openAiUrl(model.baseUrl),
    { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    {
      model: model.model,
      messages: req.messages.map(message => message.role === 'assistant' && message.tool_calls?.length
        ? {
            ...message,
            tool_calls: message.tool_calls.map(call => ({
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) }
            }))
          }
        : message),
      temperature: req.settings.agent.temperature,
      max_tokens: req.maxOutputTokens ?? resolvedMaxOutputTokens(model),
      tools: req.tools.map(tool => ({
        type: 'function',
        function: { name: tool.name, description: tool.description, parameters: tool.inputSchema }
      })),
      tool_choice: 'auto',
      stream_options: { include_usage: true },
      ...thinkingRequestParams(model, req.thinkingLevel)
    },
    req.signal,
    req.onDelta
  )
  return {
    content: streamed.content,
    thinking: streamed.thinking ? [streamed.thinking] : [],
    toolCalls: streamed.toolCalls,
    provider: 'openai',
    model: model.model,
    usage: streamed.usage || null,
    finishReason: streamed.finishReason
  }
}

function anthropicUrl(base: string): string {
  const value = base.replace(/\/$/, '')
  if (/\/messages$/.test(value)) return value
  if (/\/v1$/.test(value)) return value + '/messages'
  return value + '/v1/messages'
}

async function anthropicReply(req: ProviderRequest, model: AgentModelConfig): Promise<ProviderReply> {
  const key = decryptKey(model.keyCipher)
  if (!model.baseUrl || !model.model || !key) throw new Error(`外部模型「${model.name}」未配置完整`)
  const system = req.messages.filter(item => item.role === 'system').map(item => item.content).join('\n')
  const messages = req.messages.filter(item => item.role !== 'system').map(item => {
    if (item.role === 'tool') {
      return { role: 'user', content: [{ type: 'tool_result', tool_use_id: item.tool_call_id || '', content: item.content }] }
    }
    if (item.role === 'assistant' && item.tool_calls?.length) {
      return {
        role: 'assistant',
        content: [
          ...(item.content ? [{ type: 'text', text: item.content }] : []),
          ...item.tool_calls.map(call => ({ type: 'tool_use', id: call.id, name: call.name, input: call.arguments }))
        ]
      }
    }
    if (Array.isArray(item.content)) {
      return {
        role: item.role,
        content: item.content.map(part => {
          if (part.type === 'text') return { type: 'text', text: part.text }
          const match = /^data:([^;]+);base64,(.*)$/s.exec(part.image_url.url)
          if (!match) return { type: 'text', text: `[图片附件：${part.image_url.url}]` }
          return { type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } }
        })
      }
    }
    return { role: item.role, content: item.content }
  })
  return runWithIdleGuard(req.signal, async idle => {
    const res = await fetchWithRateLimitRetry(anthropicUrl(model.baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: model.model,
        max_tokens: req.maxOutputTokens ?? resolvedMaxOutputTokens(model),
        temperature: req.settings.agent.temperature,
        system: system || undefined,
        messages,
        tools: req.tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema })),
        stream: true,
        ...thinkingRequestParams(model, req.thinkingLevel)
      }),
      signal: AbortSignal.any([req.signal, idle.signal])
    }, req.signal)
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`Anthropic 请求失败 HTTP ${res.status} ${text.slice(0, PROVIDER_LIMITS.errorSnippetChars)}`)
    }
    idle.touch()
    const type = res.headers.get('content-type') || ''
    let content = ''
    let thinking = ''
    const blocks = new Map<number, { id: string; name: string; json: string }>()
    let usage: any = null
    let stopReason: unknown = null
    const consume = (eventName: string, data: string) => {
      if (!data) return
      const json = parseJson(data)
      if (!json) return
      if (eventName === 'message_start') {
        if (json.message?.usage) usage = { ...json.message.usage }
        if (json.message?.stop_reason) stopReason = json.message.stop_reason
      }
      if (eventName === 'message_delta') {
        if (json.usage) usage = { ...(usage || {}), ...json.usage }
        if (json.delta?.stop_reason) stopReason = json.delta.stop_reason
      }
      if (eventName === 'content_block_start' && json.content_block?.type === 'tool_use') {
        blocks.set(Number(json.index) || blocks.size, {
          id: String(json.content_block.id || ''),
          name: String(json.content_block.name || ''),
          json: ''
        })
        req.onDelta?.('tool', '')
      }
      if (eventName === 'content_block_delta') {
        const delta = json.delta || {}
        if (delta.type === 'text_delta' && delta.text) {
          content += String(delta.text)
          req.onDelta?.('content', String(delta.text))
        } else if (delta.type === 'thinking_delta' && delta.thinking) {
          thinking += String(delta.thinking)
          req.onDelta?.('thinking', String(delta.thinking))
        } else if (delta.type === 'input_json_delta') {
          const block = blocks.get(Number(json.index))
          if (block) block.json += String(delta.partial_json || '')
        }
      }
    }
    if (!type.includes('event-stream')) {
      const json: any = await res.json()
      const list = Array.isArray(json.content) ? json.content : []
      content = list.filter((block: any) => block.type === 'text').map((block: any) => String(block.text || '')).join('')
      thinking = list.filter((block: any) => block.type === 'thinking' && !block.redacted).map((block: any) => String(block.thinking || '')).join('')
      if (thinking) req.onDelta?.('thinking', thinking)
      if (content) req.onDelta?.('content', content)
      const calls = list.filter((block: any) => block.type === 'tool_use').map((block: any) => ({ id: String(block.id || ''), name: String(block.name || ''), arguments: block.input || {} }))
      return { content, thinking: thinking ? [thinking] : [], toolCalls: calls, provider: 'anthropic', model: model.model, usage: json.usage || null, finishReason: normalizeFinishReason(json.stop_reason) }
    }
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const handlePart = (part: string) => {
      let eventName = ''
      let data = ''
      for (const line of part.split('\n')) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim()
        else if (line.startsWith('data:')) data += line.slice(5).trim()
      }
      consume(eventName, data)
    }
    while (true) {
      const { done, value } = await reader.read()
      idle.touch()
      if (done) break
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n')
      const parts = buffer.split('\n\n')
      buffer = parts.pop() || ''
      for (const part of parts) handlePart(part)
    }
    buffer = (buffer + decoder.decode()).replace(/\r\n/g, '\n')
    if (buffer.trim()) handlePart(buffer)
    const toolCalls = [...blocks.values()].filter(block => block.name).map((block, index) => ({
      id: block.id || `anthropic-${Date.now()}-${index}`,
      name: block.name,
      arguments: parseJson(block.json) || {}
    }))
    return { content, thinking: thinking ? [thinking] : [], toolCalls, provider: 'anthropic', model: model.model, usage, finishReason: normalizeFinishReason(stopReason) }
  })
}

export async function chat(req: ProviderRequest): Promise<ProviderReply> {
  if (req.fake || process.env.GENGSHIPIN_AGENT_FAKE === '1' || process.env.E2E_AGENT_FAKE === '1') {
    if (req.messages.some(item => item.role === 'system' && contentText(item.content).includes('上下文压缩器'))) {
      return { content: '模型摘要：保留目标、决定与未完成事项。', thinking: [], toolCalls: [], provider: 'openai', model: 'fake', usage: null }
    }
    const lastUser = contentText([...req.messages].reverse().find(item => item.role === 'user')?.content)
    if (/慢测试|长测试|排队测试/.test(lastUser)) {
      req.onDelta?.('thinking', '正在等待本轮结果')
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, /长测试/.test(lastUser) ? 15000 : /排队测试/.test(lastUser) ? 900 : 4000)
        req.signal.addEventListener('abort', () => { clearTimeout(timer); reject(new AgentCancelledError()) }, { once: true })
      })
    }
    return fakeReply(req.messages)
  }
  const model = activeAgentModel(req.settings.agent)
  if (!model.id) throw new Error('未配置对话模型。请先在 设置 → 模型 添加 OpenAI 兼容或 Anthropic 兼容接口')
  if (model.api === 'anthropic') return anthropicReply(req, model)
  return openAiReply(req, model)
}

export async function testProvider(settings: SettingsState, signal?: AbortSignal): Promise<{ ok: boolean; content: string; provider: string; model: string }> {
  const controller = signal || new AbortController().signal
  const reply = await chat({
    settings,
    messages: [
      { role: 'system', content: connectionTestPrompt() },
      { role: 'user', content: 'ping' }
    ],
    tools: [],
    signal: controller
  })
  return { ok: true, content: reply.content.slice(0, PROVIDER_LIMITS.testContentChars), provider: reply.provider, model: reply.model }
}
