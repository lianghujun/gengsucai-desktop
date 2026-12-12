import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { safeStorage } from 'electron'
import type { CapabilityManager } from './capabilities/manager'
import type { LibraryDB } from './db'
import {
  platformDefinition, platformSupports,
  type PlatformCapabilities, type PlatformConfig, type PlatformConnectionStatus, type PlatformId, type PlatformSubmitInput,
  type PlatformTaskRecord, type PlatformTaskResult
} from '../shared/platform'
import type { SettingsState } from '../shared/types'
import { aiFrameSize, normalizeAiResolution } from '../shared/ai'
import { apiQuery, apiSubmit, cliAccount, cliQuery, cliSubmit } from './platform-adapters'

const memoryTasks = new Map<string, PlatformTaskRecord>()

function keyOf(id: PlatformId, taskId: string): string {
  return `${id}:${taskId}`
}

function deepTaskId(value: unknown): string {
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
    const raw = obj[key]
    if (typeof raw === 'string' && raw.trim()) return raw.trim()
    if (typeof raw === 'number') return String(raw)
  }
  for (const key of ['data', 'result', 'content', 'task']) {
    const found = deepTaskId(obj[key])
    if (found) return found
  }
  return ''
}

function deepUrls(value: unknown, out: string[] = [], depth = 0): string[] {
  if (!value || depth > 6 || out.length >= 8) return out
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value) && !out.includes(value)) out.push(value)
    else if (value.startsWith('{') || value.startsWith('[')) { try { deepUrls(JSON.parse(value), out, depth + 1) } catch {} }
    return out
  }
  if (Array.isArray(value)) { for (const item of value) deepUrls(item, out, depth + 1); return out }
  if (typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) deepUrls(item, out, depth + 1)
  }
  return out
}

function creditValue(value: unknown): number | null {
  if (!value || typeof value !== 'object') return null
  const obj = value as Record<string, unknown>
  for (const key of ['total_credit', 'totalCredit', 'credits', 'availableRemainCredits', 'remain_credits', 'balance', 'available_credit']) {
    const raw = obj[key]
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw
    if (typeof raw === 'string' && /^\d+(\.\d+)?$/.test(raw)) return Number(raw)
  }
  for (const item of Object.values(obj)) {
    if (item && typeof item === 'object') {
      const nested = creditValue(item)
      if (nested != null) return nested
    }
  }
  return null
}

function accountValue(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null
  const obj = value as Record<string, unknown>
  for (const key of ['user_name', 'userName', 'name', 'account', 'email', 'user_id']) {
    const raw = obj[key]
    if (typeof raw === 'string' && raw.trim()) return raw.trim()
    if (typeof raw === 'number') return String(raw)
  }
  return null
}

function normalizeTaskResult(platform: PlatformId, taskId: string, state: PlatformTaskResult['state'], urls: string[], paths: string[] | undefined, message: string | null, raw: unknown): PlatformTaskResult {
  return { platform, taskId, state, urls, paths: paths || [], message, raw }
}

export class PlatformManager {
  constructor(
    private deps: {
      getSettings: () => SettingsState
      getCapabilities: () => CapabilityManager | null
      getLibrary: () => { db: LibraryDB } | null
    }
  ) {}

  list(): Array<PlatformConfig & PlatformConnectionStatus> {
    return (this.deps.getSettings().platforms || []).map(config => ({ ...config, ...this.connectionStatus(config) }))
  }

  private find(id: PlatformId): PlatformConfig {
    const config = (this.deps.getSettings().platforms || []).find(item => item.id === id)
    if (!config) throw new Error('平台未登记')
    return config
  }

  private cliPath(command: string): string | null {
    if (!command) return null
    if ((command.includes('\\') || command.includes('/')) && fs.existsSync(command)) return command
    try {
      const tool = process.platform === 'win32' ? 'where.exe' : 'which'
      const output = execFileSync(tool, [command], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
      return output.split(/\r?\n/).map(line => line.trim()).find(Boolean) || null
    } catch {
      return null
    }
  }

  private statusBase(config: PlatformConfig): PlatformConnectionStatus {
    return {
      configured: false, connected: false, detail: '', tools: [],
      state: 'disabled', installed: null, authenticated: null, verified: false, credits: null, account: null
    }
  }

  connectionStatus(config: PlatformConfig): PlatformConnectionStatus {
    const base = this.statusBase(config)
    if (!config.enabled) return { ...base, detail: '未启用' }
    if (!platformSupports(config.id, config.mode)) {
      return { ...base, state: 'unconfigured', detail: `该平台不支持 ${config.mode.toUpperCase()} 通道` }
    }
    if (config.mode === 'mcp') {
      const server = this.deps.getCapabilities()?.list().mcpServers.find(item => item.id === config.mcpServerId)
      if (!server) return { ...base, state: 'unconfigured', detail: '未选择 MCP 服务器' }
      return {
        ...base,
        configured: true,
        connected: !!server.loaded,
        verified: !!server.loaded,
        authenticated: server.loaded ? true : null,
        installed: true,
        state: server.loaded ? 'ready' : 'login-required',
        detail: server.loaded ? `${server.name} 已加载 · ${(server.tools || []).length} 个工具` : `${server.name} 未加载`,
        tools: (server.tools || []).map(tool => tool.name)
      }
    }
    if (config.mode === 'cli') {
      const path = this.cliPath(config.cliCommand)
      const definition = platformDefinition(config.id)
      return {
        ...base,
        configured: !!config.cliCommand,
        connected: !!path,
        installed: !!path,
        verified: false,
        state: path ? 'config-only' : 'not-installed',
        detail: path ? `已安装 ${config.cliCommand}，尚未验证登录` : `未找到命令 ${config.cliCommand || '（未配置）'}${definition.installHint ? `；${definition.installHint}` : ''}`
      }
    }
    const configured = !!config.apiBaseUrl && !!config.apiKeyCipher
    return {
      ...base,
      configured,
      connected: false,
      installed: true,
      authenticated: null,
      verified: false,
      state: configured ? 'config-only' : 'unconfigured',
      detail: configured ? '接口与密钥已保存，未做真实请求验证' : '接口地址或密钥未配置'
    }
  }

  listWithSchemas(): Array<PlatformConfig & PlatformConnectionStatus & { toolSchemas: Array<{ name: string; inputSchema: unknown }>; capabilities: PlatformCapabilities }> {
    const capabilities = this.deps.getCapabilities()
    return (this.deps.getSettings().platforms || []).map(config => {
      const status = this.connectionStatus(config)
      const server = config.mode === 'mcp' && config.mcpServerId ? capabilities?.list().mcpServers.find(item => item.id === config.mcpServerId) : null
      const bailian = config.id === 'bailian'
      return {
        ...config,
        ...status,
        toolSchemas: (server?.tools || []).map(tool => ({ name: tool.name, inputSchema: tool.inputSchema })),
        capabilities: {
          nativeAudio: bailian,
          nativeAudioModels: bailian ? ['happywan'] : [],
          referenceAudio: bailian,
          referenceAudioWithFrames: bailian ? false : null,
          frameControl: bailian ? true : null
        }
      }
    })
  }

  private async mcpEnsure(config: PlatformConfig): Promise<CapabilityManager> {
    if (!config.mcpServerId) throw new Error('未选择 MCP 服务器')
    const capabilities = this.deps.getCapabilities()
    if (!capabilities) throw new Error('能力管理器未就绪')
    const server = capabilities.list().mcpServers.find(item => item.id === config.mcpServerId)
    if (!server) throw new Error('MCP 服务器不存在')
    if (!server.loaded) await capabilities.loadMcp(server.id)
    return capabilities
  }

  async probe(id: PlatformId): Promise<PlatformConfig & PlatformConnectionStatus> {
    const config = this.find(id)
    if (!config.enabled) return { ...config, ...this.connectionStatus(config) }
    if (!platformSupports(config.id, config.mode)) return { ...config, ...this.connectionStatus(config) }
    if (config.mode === 'mcp') {
      const capabilities = this.deps.getCapabilities()
      const server = capabilities?.list().mcpServers.find(item => item.id === config.mcpServerId)
      if (server && !server.loaded) {
        try { await capabilities!.loadMcp(config.mcpServerId!) } catch (error: any) {
          return { ...config, ...this.connectionStatus(config), state: 'error', detail: `MCP 加载失败：${error?.message || error}` }
        }
      }
      return { ...config, ...this.connectionStatus(config) }
    }
    if (config.mode === 'cli') {
      const path = this.cliPath(config.cliCommand)
      const definition = platformDefinition(config.id)
      if (!path) return { ...config, ...this.connectionStatus(config) }
      try {
        const data = await cliAccount(config)
        const credits = creditValue(data)
        return {
          ...config,
          ...this.connectionStatus(config),
          connected: true,
          installed: true,
          authenticated: true,
          verified: true,
          credits,
          account: accountValue(data),
          state: 'ready',
          detail: credits == null ? `${config.cliCommand} 已登录` : `${config.cliCommand} 已登录 · 剩余 ${credits}`
        }
      } catch (error: any) {
        return {
          ...config,
          ...this.connectionStatus(config),
          connected: false,
          installed: true,
          authenticated: false,
          verified: true,
          state: 'login-required',
          detail: `${config.cliCommand} 已安装但未登录或不可用：${String(error?.message || error).slice(0, 160)}${definition.accountHint ? `；先执行 ${definition.accountHint}` : ''}`
        }
      }
    }
    return { ...config, ...this.connectionStatus(config) }
  }

  async test(id: PlatformId): Promise<PlatformConfig & PlatformConnectionStatus> {
    return this.probe(id)
  }

  private auditStart(config: PlatformConfig, action: string, context?: { projectId?: number; turnId?: string }): number | null {
    const db = this.deps.getLibrary()?.db
    if (!db) return null
    try {
      return db.recordCapabilityEvent({
        projectId: context?.projectId ?? null,
        turnId: context?.turnId ?? null,
        capabilityId: `platform:${config.id}.${action}`,
        permission: 'write',
        status: 'running'
      })
    } catch { return null }
  }

  private auditFinish(auditId: number | null, status: 'ok' | 'error', error?: string): void {
    if (!auditId) return
    try { this.deps.getLibrary()?.db.updateCapabilityEvent(auditId, status, error || null) } catch {}
  }

  private persist(config: PlatformConfig, result: PlatformTaskResult, input: PlatformSubmitInput, context?: { projectId?: number; outlineId?: number }): PlatformTaskRecord {
    const now = new Date().toISOString()
    const record: PlatformTaskRecord = {
      id: null,
      platform: config.id,
      taskId: result.taskId,
      kind: input.kind || 'video',
      input,
      state: result.state,
      urls: result.urls,
      paths: result.paths || [],
      message: result.message,
      submittedAt: now,
      updatedAt: now
    }
    const db = this.deps.getLibrary()?.db
    if (db) {
      try { return db.savePlatformTask({ ...record, projectId: context?.projectId ?? null, outlineId: context?.outlineId ?? null }) } catch {}
    }
    memoryTasks.set(keyOf(config.id, result.taskId), record)
    return record
  }

  async call(id: PlatformId, tool: string, args: Record<string, unknown>, context?: { projectId?: number; turnId?: string }): Promise<{ text: string; data: unknown }> {
    const config = this.find(id)
    if (!config.enabled) throw new Error('平台未启用')
    if (config.mode !== 'mcp' || !config.mcpServerId) throw new Error('当前通道不支持工具直连；MCP 通道可直接调用平台工具')
    const capabilities = await this.mcpEnsure(config)
    const server = capabilities.list().mcpServers.find(item => item.id === config.mcpServerId)
    if (!(server?.tools || []).some(item => item.name === tool)) throw new Error(`平台工具不存在：${tool}`)
    const result = await capabilities.callMcp(config.mcpServerId!, tool, args, context)
    return { text: result.text, data: result.data }
  }

  private async mcpSubmit(config: PlatformConfig, input: PlatformSubmitInput, context?: { projectId?: number; turnId?: string }): Promise<PlatformTaskResult> {
    const capabilities = await this.mcpEnsure(config)
    const server = capabilities.list().mcpServers.find(item => item.id === config.mcpServerId)
    const tool = (server?.tools || []).find(item => /(text.?to.?video|image.?to.?video|video_generation|create.?video|submit.?task|omni|generate.?video)/i.test(item.name))
    if (!tool) throw new Error('该 MCP 服务器没有视频提交工具')
    const result = await capabilities.callMcp(config.mcpServerId!, tool.name, this.mcpSubmitArgs((tool as any).inputSchema, input), context)
    const taskId = deepTaskId(result.data) || deepTaskId(result.text)
    if (!taskId) throw new Error('平台工具未返回任务 ID')
    return normalizeTaskResult(config.id, taskId, 'submitted', deepUrls(result.data), [], result.text.slice(0, 500), result.data)
  }

  async submit(id: PlatformId, input: PlatformSubmitInput, context?: { projectId?: number; turnId?: string; outlineId?: number }): Promise<PlatformTaskResult> {
    const config = this.find(id)
    if (!config.enabled) throw new Error('平台未启用')
    if (!platformSupports(id, config.mode)) throw new Error(`该平台不支持 ${config.mode.toUpperCase()} 通道`)
    const clean: PlatformSubmitInput = { ...input, prompt: String(input.prompt || '').trim() }
    if (!clean.prompt) throw new Error('提示词为空')
    const hasReferenceVideo = !!clean.referenceVideoUrls?.length
    const hasReferenceAudio = !!clean.referenceAudioUrls?.length || !!clean.referenceAudioPaths?.length
    if ((hasReferenceVideo || hasReferenceAudio) && id !== 'bailian') throw new Error('参考视频与参考音频目前仅百炼支持')
    if ((hasReferenceVideo || hasReferenceAudio) && clean.kind !== 'video') throw new Error('参考视频与参考音频只用于视频生成')
    if (config.mode === 'cli' && !this.cliPath(config.cliCommand)) throw new Error(`未安装 CLI：${config.cliCommand}${platformDefinition(id).installHint ? `。${platformDefinition(id).installHint}` : ''}`)
    if (config.mode === 'api' && ((clean.firstFramePath && !clean.firstFrameUrl) || (clean.lastFramePath && !clean.lastFrameUrl) || (clean.referencePaths?.length && !clean.referenceUrls?.length) || clean.audioPath || clean.videoPaths?.length)) {
      if (id !== 'bailian') {
        throw new Error(`${config.name} API 通道暂不支持本地参考文件；请改用 CLI 通道或公网 URL`)
      }
      if (clean.audioPath || clean.videoPaths?.length) {
        throw new Error('百炼 API 的本地参考目前支持图片与参考音频；本地视频请改用公网 URL 或平台 MCP/CLI 通道')
      }
    }
    const auditId = this.auditStart(config, 'submit', context)
    try {
      let result: PlatformTaskResult
      if (config.mode === 'mcp') {
        result = await this.mcpSubmit(config, clean, context)
      } else if (config.mode === 'cli') {
        const outcome = await cliSubmit(config, clean, fetch)
        result = normalizeTaskResult(id, outcome.taskId, outcome.state, outcome.urls, outcome.paths, outcome.message, outcome.raw)
      } else {
        const outcome = await apiSubmit(config, this.apiKey(config), clean)
        result = normalizeTaskResult(id, outcome.taskId, outcome.state, outcome.urls, outcome.paths, outcome.message, outcome.raw)
      }
      this.persist(config, result, clean, { projectId: context?.projectId, outlineId: context?.outlineId })
      this.auditFinish(auditId, result.state === 'failed' ? 'error' : 'ok', result.message || undefined)
      return result
    } catch (error: any) {
      this.auditFinish(auditId, 'error', String(error?.message || error).slice(0, 500))
      throw error
    }
  }

  private async mcpStatus(config: PlatformConfig, taskId: string, context?: { projectId?: number; turnId?: string }): Promise<PlatformTaskResult> {
    const capabilities = await this.mcpEnsure(config)
    const server = capabilities.list().mcpServers.find(item => item.id === config.mcpServerId)
    const tool = (server?.tools || []).find(item => /(query|status|task|result|fetch)/i.test(item.name))
    if (!tool) throw new Error('该 MCP 服务器没有任务查询工具')
    const props = Object.keys((tool as any).inputSchema?.properties || {})
    const taskKey = ['task_id', 'taskId', 'taskID', 'submit_id', 'id', 'job_id'].find(name => props.includes(name)) || 'task_id'
    const result = await capabilities.callMcp(config.mcpServerId!, tool.name, { [taskKey]: taskId }, context)
    const text = `${result.text}\n${JSON.stringify(result.data ?? '')}`
    const urls = deepUrls(result.data)
    const state = urls.length ? 'succeeded' : /fail|error/i.test(text) ? 'failed' : /success|succeed|done|complete/i.test(text) ? 'succeeded' : /process|queue|running/i.test(text) ? 'processing' : 'submitted'
    return normalizeTaskResult(config.id, taskId, state, urls, [], result.text.slice(0, 500), result.data)
  }

  private currentTask(config: PlatformConfig, taskId: string): PlatformTaskRecord | null {
    const db = this.deps.getLibrary()?.db
    const stored = db ? db.platformTask(config.id, taskId) : null
    return stored || memoryTasks.get(keyOf(config.id, taskId)) || null
  }

  async status(id: PlatformId, taskId: string, context?: { projectId?: number; turnId?: string }): Promise<PlatformTaskResult> {
    const config = this.find(id)
    if (!config.enabled) throw new Error('平台未启用')
    if (!platformSupports(id, config.mode)) throw new Error(`该平台不支持 ${config.mode.toUpperCase()} 通道`)
    const record = this.currentTask(config, taskId)
    let result: PlatformTaskResult
    if (config.mode === 'mcp') {
      result = await this.mcpStatus(config, taskId, context)
    } else {
      const outcome = config.mode === 'cli'
        ? await cliQuery(config, taskId, record?.input || null, fetch)
        : await apiQuery(config, this.apiKey(config), taskId, record?.input || null)
      result = normalizeTaskResult(id, taskId, outcome.state, outcome.urls, outcome.paths, outcome.message, outcome.raw)
    }
    if (record) {
      const db = this.deps.getLibrary()?.db
      if (db) db.updatePlatformTask(id, taskId, { state: result.state, urls: result.urls, paths: result.paths || [], message: result.message })
      else memoryTasks.set(keyOf(id, taskId), { ...record, state: result.state, urls: result.urls, paths: result.paths || [], message: result.message, updatedAt: new Date().toISOString() })
    }
    return result
  }

  task(id: PlatformId, taskId: string): PlatformTaskRecord | null {
    return this.currentTask(this.find(id), taskId)
  }

  async quota(id: PlatformId): Promise<{ platform: PlatformId; supported: boolean; text: string; data: unknown }> {
    const config = this.find(id)
    if (!config.enabled) throw new Error('平台未启用')
    if (config.mode === 'cli' && (config.id === 'kling' || config.id === 'jimeng') && config.cliCommand) {
      try {
        const data = await cliAccount(config)
        return { platform: id, supported: true, text: JSON.stringify(data, null, 2).slice(0, 2000), data }
      } catch (error: any) {
        return { platform: id, supported: false, text: `${config.name} CLI 不可用或未登录：${error?.message || error}`, data: null }
      }
    }
    if (config.mode !== 'mcp' || !config.mcpServerId) {
      const text: Record<PlatformId, string> = {
        bailian: '百炼 Token Plan 不提供余额查询；请在百炼控制台查看 Token 用量与套餐余量。',
        vidu: 'Vidu 官方未提供公开余额接口；任务查询会返回本次 credits 扣减，余额请在 platform.vidu.cn 控制台查看。',
        minimax: '海螺视频 API 不提供余额查询；请在开放平台「账户管理 → 余额与账单」查看。',
        kling: '可灵 CLI 用 account 查询；API 请在控制台查看积分。',
        jimeng: '即梦 CLI 用 user_credit 查询积分；火山 API 请在火山引擎费用中心查看。'
      }
      return { platform: config.id, supported: false, text: text[config.id], data: null }
    }
    const capabilities = this.deps.getCapabilities()
    if (!capabilities) throw new Error('能力管理器未就绪')
    const server = capabilities.list().mcpServers.find(item => item.id === config.mcpServerId)
    if (!server) throw new Error('MCP 服务器不存在')
    if (!server.loaded) await capabilities.loadMcp(server.id)
    const normalized = capabilities.list().mcpServers.find(item => item.id === config.mcpServerId)
    const tool = (normalized?.tools || []).find(item => /(credit|quota|balance|membership)/i.test(item.name))
    if (!tool) return { platform: config.id, supported: false, text: '该 MCP 服务器没有额度查询工具', data: null }
    const result = await capabilities.callMcp(config.mcpServerId, tool.name, {})
    return { platform: config.id, supported: true, text: result.text.slice(0, 2000), data: result.data }
  }

  private mcpTools(id: PlatformId): Array<{ name: string; inputSchema?: any }> {
    const config = this.find(id)
    const server = this.deps.getCapabilities()?.list().mcpServers.find(item => item.id === config.mcpServerId)
    return (server?.tools || []) as any[]
  }

  private mcpSubmitArgs(schema: any, input: PlatformSubmitInput): Record<string, unknown> {
    const props: string[] = Object.keys(schema?.properties || {})
    const has = (...names: string[]) => names.find(name => props.includes(name))
    const args: Record<string, unknown> = {}
    const promptKey = has('prompt', 'prompt_text', 'text') || 'prompt'
    args[promptKey] = input.prompt
    const negativeKey = has('negative_prompt', 'negativePrompt')
    if (negativeKey && input.negativePrompt) args[negativeKey] = input.negativePrompt
    const modelKey = has('model', 'model_name', 'modelName')
    if (modelKey && input.model) args[modelKey] = input.model
    const durationKey = has('duration', 'duration_seconds')
    if (durationKey && input.duration) args[durationKey] = input.duration
    const resolutionKey = has('resolution')
    if (resolutionKey && input.resolution) args[resolutionKey] = normalizeAiResolution(input.resolution)
    if (!resolutionKey && (input.resolution || input.aspectRatio)) {
      const { width, height } = aiFrameSize(input.aspectRatio || '16:9', input.resolution)
      const widthKey = has('width')
      const heightKey = has('height')
      const sizeKey = has('size')
      if (widthKey && heightKey) {
        args[widthKey] = width
        args[heightKey] = height
      } else if (sizeKey) {
        args[sizeKey] = `${width}x${height}`
      }
    }
    const aspectKey = has('aspect_ratio', 'aspectRatio', 'ratio')
    if (aspectKey && input.aspectRatio) args[aspectKey] = input.aspectRatio
    const firstKey = has('first_frame_image', 'first_frame', 'image', 'image_url', 'start_image')
    if (firstKey && (input.firstFramePath || input.firstFrameUrl)) args[firstKey] = input.firstFramePath || input.firstFrameUrl
    const lastKey = has('last_frame_image', 'last_frame', 'image_tail', 'end_image')
    if (lastKey && (input.lastFramePath || input.lastFrameUrl)) args[lastKey] = input.lastFramePath || input.lastFrameUrl
    const refKey = has('reference_images', 'reference_urls', 'images')
    if (refKey && (input.referencePaths?.length || input.referenceUrls?.length)) args[refKey] = [...(input.referencePaths || []), ...(input.referenceUrls || [])]
    return args
  }

  private apiKey(config: PlatformConfig): string {
    if (!config.apiKeyCipher) throw new Error('平台密钥未配置')
    if (!safeStorage.isEncryptionAvailable()) throw new Error('本机加密不可用，无法读取平台密钥')
    return safeStorage.decryptString(Buffer.from(config.apiKeyCipher, 'base64'))
  }
}