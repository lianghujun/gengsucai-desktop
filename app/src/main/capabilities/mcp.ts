import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { McpServerConfig, McpToolView } from '../../shared/types'

export interface McpCallResult { text: string; data: unknown; isError: boolean }
export interface McpClientLike {
  readonly config: McpServerConfig
  readonly running: boolean
  readonly tools: McpToolView[]
  readonly lastUsedAt: string | null
  start(): Promise<McpToolView[]>
  call(tool: string, args: Record<string, unknown>, timeoutMs?: number): Promise<McpCallResult>
  stop(): void
}

interface Pending { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }

function permissionOf(tool: any): McpToolView['permission'] {
  const hints = tool?.annotations && typeof tool.annotations === 'object' ? tool.annotations : null
  if (!hints) return 'unknown'
  if (hints.readOnlyHint === true) return 'read'
  if (hints.destructiveHint === true) return 'destructive'
  if (hints.readOnlyHint === false || hints.destructiveHint === false) return 'write'
  return 'unknown'
}

function normalizeTools(raw: any): McpToolView[] {
  return (Array.isArray(raw?.tools) ? raw.tools : []).map((tool: any) => ({
    name: String(tool?.name || ''),
    description: String(tool?.description || ''),
    inputSchema: tool?.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : null,
    permission: permissionOf(tool)
  })).filter((tool: McpToolView) => tool.name)
}

export function normalizeResult(result: any): McpCallResult {
  const content = Array.isArray(result?.content) ? result.content : []
  const texts: string[] = []
  const media: { type: 'image' | 'audio' | 'resource'; mimeType?: string; url?: string; uri?: string }[] = []
  for (const item of content) {
    if (item?.type === 'text' && typeof item.text === 'string') texts.push(item.text)
    else if (item?.type === 'image') {
      const mime = String(item.mimeType || 'image/png')
      const url = typeof item.data === 'string' && item.data ? `data:${mime};base64,${item.data}` : (typeof item.url === 'string' ? item.url : '')
      if (url) media.push({ type: 'image', mimeType: mime, url })
      texts.push(`[图片 ${mime}]`)
    }
    else if (item?.type === 'audio') {
      const mime = String(item.mimeType || 'audio/wav')
      if (typeof item.data === 'string' && item.data) media.push({ type: 'audio', mimeType: mime, url: `data:${mime};base64,${item.data}` })
      texts.push(`[音频 ${mime}]`)
    }
    else if (item?.type === 'resource') {
      const uri = String(item.resource?.uri || '')
      if (uri) media.push({ type: 'resource', uri })
      texts.push(`[资源 ${uri}]`)
    }
    else if (typeof item?.text === 'string') texts.push(item.text)
  }
  const text = texts.join('\n').trim() || JSON.stringify(result)
  // MCP 错误常以人类可读文本返回，真正的任务对象只在 structuredContent 里；丢它会把失败任务误判成“没有结果文件”。
  let data: unknown = result?.structuredContent && typeof result.structuredContent === 'object'
    ? result.structuredContent
    : result
  try { data = JSON.parse(text) } catch {}
  if (media.length && data && typeof data === 'object' && !Array.isArray(data)) (data as Record<string, unknown>)._media = media
  return { text, data, isError: result?.isError === true }
}

function isExecutable(file: string): boolean {
  return /\.(exe|com)$/i.test(file)
}

function isScript(file: string): boolean {
  return /\.(cmd|bat)$/i.test(file)
}

function resolveExecutable(command: string): string | null {
  const hasDir = path.isAbsolute(command) || /[\\/]/.test(command)
  if (hasDir) {
    if (isExecutable(command) || isScript(command)) return fs.existsSync(command) ? command : null
    for (const ext of ['.exe', '.cmd', '.bat']) {
      if (fs.existsSync(command + ext)) return command + ext
    }
    return null
  }
  try {
    const lines = execFileSync('where.exe', [command], { encoding: 'utf8', windowsHide: true })
      .split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    return lines.find(isExecutable) || lines.find(isScript) || null
  } catch {
    return null
  }
}

function spawnTarget(command: string, args: string[]): { command: string; args: string[]; wrapped: boolean } {
  if (process.platform !== 'win32') return { command, args, wrapped: false }
  const resolved = resolveExecutable(command)
  if (!resolved) return { command, args, wrapped: false }
  if (isScript(resolved)) {
    return { command: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', 'call', resolved, ...args], wrapped: true }
  }
  return { command: resolved, args, wrapped: false }
}

export class McpStdioClient implements McpClientLike {
  private proc: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private pending = new Map<number, Pending>()
  private nextId = 1
  private closed = false
  private wrapped = false
  tools: McpToolView[] = []
  lastUsedAt: string | null = null

  constructor(readonly config: McpServerConfig) {}

  get running(): boolean { return !!this.proc && !this.closed }

  private send(payload: Record<string, unknown>): void {
    if (!this.proc) throw new Error('MCP 未启动')
    this.proc.stdin.write(JSON.stringify(payload) + '\n')
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs = 20000): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP 请求超时：${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try { this.send({ jsonrpc: '2.0', id, method, params }) }
      catch (error: any) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  async start(): Promise<McpToolView[]> {
    if (this.running) return this.tools
    if (!this.config.command) throw new Error('MCP 缺少启动命令')
    const target = spawnTarget(this.config.command, this.config.args)
    const shown = this.config.command || target.command
    this.closed = false
    this.buffer = ''
    this.wrapped = target.wrapped
    const proc = spawn(target.command, target.args, {
      cwd: this.config.cwd || undefined,
      env: { ...process.env, ...this.config.env },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    this.proc = proc
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => this.onData(chunk))
    proc.stderr.setEncoding('utf8')
    let stderrTail = ''
    proc.stderr.on('data', (chunk: string) => {
      const line = String(chunk).trim()
      if (line) {
        stderrTail = line.slice(-300)
        console.warn(`[mcp:${this.config.name}] ${line.slice(0, 800)}`)
      }
    })
    const fail = (error: Error) => {
      const code = (error as NodeJS.ErrnoException)?.code
      const friendly = code === 'ENOENT'
        ? new Error(`找不到启动命令：${shown}。请填写完整路径，或确认它已加入 PATH`)
        : code === 'EACCES'
          ? new Error(`没有权限执行：${shown}`)
          : code === 'ENOTDIR' || code === 'EINVAL'
            ? new Error(`启动命令无效：${shown}。请检查路径与参数`)
            : error
      this.closed = true
      for (const [id, pending] of this.pending) {
        clearTimeout(pending.timer)
        pending.reject(friendly)
        this.pending.delete(id)
      }
    }
    proc.on('exit', code => fail(new Error(code == null
      ? 'MCP 进程已退出'
      : `MCP 进程已退出（退出码 ${code}）${stderrTail ? '：' + stderrTail : '；请检查启动命令与日志'}`)))
    proc.on('error', fail)
    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'gengshipin', version: '0.2.0' }
    }, 20000)
    this.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    this.tools = normalizeTools(await this.request('tools/list', {}, 20000))
    return this.tools
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    let index = this.buffer.indexOf('\n')
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      if (line) this.onLine(line)
      index = this.buffer.indexOf('\n')
    }
  }

  private onLine(line: string): void {
    let payload: any
    try { payload = JSON.parse(line) } catch { return }
    if (payload.id == null) return
    const pending = this.pending.get(Number(payload.id))
    if (!pending) return
    clearTimeout(pending.timer)
    this.pending.delete(Number(payload.id))
    if (payload.error) pending.reject(new Error(String(payload.error?.message || 'MCP 调用失败')))
    else pending.resolve(payload.result)
  }

  async call(tool: string, args: Record<string, unknown>, timeoutMs = this.config.timeoutMs || 60000): Promise<McpCallResult> {
    const result = await this.request('tools/call', { name: tool, arguments: args }, timeoutMs)
    this.lastUsedAt = new Date().toISOString()
    return normalizeResult(result)
  }

  stop(): void {
    this.closed = true
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error('MCP 已卸载'))
      this.pending.delete(id)
    }
    const proc = this.proc
    this.proc = null
    if (!proc || proc.killed) return
    if (process.platform === 'win32' && this.wrapped && proc.pid) {
      try { execFileSync('taskkill', ['/pid', String(proc.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }) } catch {}
      return
    }
    try { proc.kill() } catch {}
  }
}

export class McpHttpClient implements McpClientLike {
  private session: string | null = null
  private nextId = 1
  private stopped = false
  tools: McpToolView[] = []
  lastUsedAt: string | null = null

  constructor(readonly config: McpServerConfig) {}

  get running(): boolean { return !this.stopped && !!this.config.url }

  private async post(method: string, params: Record<string, unknown>, timeoutMs = this.config.timeoutMs || 20000): Promise<any> {
    if (!this.config.url) throw new Error('MCP 缺少 URL')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      let response: Response
      try {
        response = await fetch(this.config.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...this.config.headers,
            ...(this.session ? { 'mcp-session-id': this.session } : {})
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: this.nextId++, method, params }),
          signal: controller.signal
        })
      } catch (error: any) {
        if (controller.signal.aborted) throw new Error(`MCP 请求超时（${timeoutMs}ms）：${method}`)
        const cause = error?.cause?.code || error?.cause?.message || error?.message || '连接失败'
        throw new Error(`MCP 服务连接失败（${this.config.url}）：${cause}`)
      }
      const sid = response.headers.get('mcp-session-id')
      if (sid) this.session = sid
      if (!response.ok) throw new Error(`MCP HTTP ${response.status}`)
      const text = await response.text()
      const payloads: any[] = []
      for (const line of text.split(/\r?\n/)) {
        const raw = line.startsWith('data:') ? line.slice(5).trim() : line.trim()
        if (!raw) continue
        try { payloads.push(JSON.parse(raw)) } catch {}
      }
      const hit = payloads.find(item => item?.id != null)
      if (!hit) throw new Error('MCP HTTP 未返回 JSON-RPC 响应')
      if (hit.error) throw new Error(String(hit.error?.message || 'MCP 调用失败'))
      return hit.result
    } finally {
      clearTimeout(timer)
    }
  }

  async start(): Promise<McpToolView[]> {
    if (this.config.transport === 'sse') throw new Error('SSE 传输暂未接入')
    if (!this.config.url) throw new Error('MCP 缺少 URL')
    this.stopped = false
    await this.post('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'gengshipin', version: '0.2.0' }
    })
    this.tools = normalizeTools(await this.post('tools/list', {}))
    return this.tools
  }

  async call(tool: string, args: Record<string, unknown>, timeoutMs = this.config.timeoutMs || 60000): Promise<McpCallResult> {
    const result = await this.post('tools/call', { name: tool, arguments: args }, timeoutMs)
    this.lastUsedAt = new Date().toISOString()
    return normalizeResult(result)
  }

  stop(): void {
    this.stopped = true
    this.session = null
  }
}

export class McpSseClient implements McpClientLike {
  private abort: AbortController | null = null
  private endpoint: string | null = null
  private pending = new Map<number, Pending>()
  private nextId = 1
  private stopped = false
  tools: McpToolView[] = []
  lastUsedAt: string | null = null

  constructor(readonly config: McpServerConfig) {}

  get running(): boolean { return !this.stopped && !!this.endpoint }

  private async post(payload: Record<string, unknown>, timeoutMs = this.config.timeoutMs || 20000): Promise<any> {
    if (!this.endpoint) throw new Error('MCP SSE 尚未就绪')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.config.headers },
        body: JSON.stringify(payload),
        signal: controller.signal
      })
      if (!response.ok) throw new Error(`MCP SSE POST ${response.status}`)
      if (payload.id == null) return null
      return await new Promise((resolve, reject) => {
        this.pending.set(Number(payload.id), { resolve, reject, timer })
      })
    } catch (error) {
      clearTimeout(timer)
      throw error
    }
  }

  private async connect(): Promise<void> {
    if (!this.config.url) throw new Error('MCP 缺少 URL')
    const controller = new AbortController()
    this.abort = controller
    const response = await fetch(this.config.url, {
      method: 'GET',
      headers: { Accept: 'text/event-stream', ...this.config.headers },
      signal: controller.signal
    })
    if (!response.ok || !response.body) throw new Error(`MCP SSE 连接失败 ${response.status}`)
    void this.readStream(response.body)
  }

  private async readStream(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const parts = buffer.split(/\r?\n\r?\n/)
        buffer = parts.pop() || ''
        for (const part of parts) {
          let event = ''
          const data: string[] = []
          for (const line of part.split(/\r?\n/)) {
            if (line.startsWith('event:')) event = line.slice(6).trim()
            else if (line.startsWith('data:')) data.push(line.slice(5).trim())
          }
          const raw = data.join('\n')
          if (!raw) continue
          if (event === 'endpoint') {
            try { this.endpoint = new URL(raw, this.config.url).toString() } catch { this.endpoint = raw }
            continue
          }
          const payload = (() => { try { return JSON.parse(raw) } catch { return null } })()
          if (!payload) continue
          if (payload.id != null) {
            const pending = this.pending.get(Number(payload.id))
            if (!pending) continue
            this.pending.delete(Number(payload.id))
            clearTimeout(pending.timer)
            if (payload.error) pending.reject(new Error(String(payload.error?.message || 'MCP 调用失败')))
            else pending.resolve(payload.result)
          }
        }
      }
    } catch (error: any) {
      if (!this.stopped) {
        for (const [id, pending] of this.pending) {
          clearTimeout(pending.timer)
          pending.reject(new Error(error?.message || 'MCP SSE 连接中断'))
          this.pending.delete(id)
        }
      }
    }
  }

  async start(): Promise<McpToolView[]> {
    this.stopped = false
    this.endpoint = null
    await this.connect()
    const deadline = Date.now() + (this.config.timeoutMs || 20000)
    while (!this.endpoint && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 60))
    }
    if (!this.endpoint) throw new Error('MCP SSE 未返回 endpoint 事件')
    await this.post({ jsonrpc: '2.0', id: this.nextId++, method: 'initialize', params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'gengshipin', version: '0.2.0' }
    } })
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' })
    this.tools = normalizeTools(await this.post({ jsonrpc: '2.0', id: this.nextId++, method: 'tools/list', params: {} }))
    return this.tools
  }

  async call(tool: string, args: Record<string, unknown>, timeoutMs = this.config.timeoutMs || 60000): Promise<McpCallResult> {
    const result = await this.post({ jsonrpc: '2.0', id: this.nextId++, method: 'tools/call', params: { name: tool, arguments: args } }, timeoutMs)
    this.lastUsedAt = new Date().toISOString()
    return normalizeResult(result)
  }

  stop(): void {
    this.stopped = true
    this.endpoint = null
    try { this.abort?.abort() } catch {}
    this.abort = null
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error('MCP 已停止'))
      this.pending.delete(id)
    }
  }
}

export function createMcpClient(config: McpServerConfig): McpClientLike {
  if (config.transport === 'stdio') return new McpStdioClient(config)
  if (config.transport === 'sse') return new McpSseClient(config)
  return new McpHttpClient(config)
}