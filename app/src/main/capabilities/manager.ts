import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import type { LibraryDB } from '../db'
import type {
  BuiltinToolView, CapabilityList, CapabilitySettings, CapabilityScanResult, DiscoveredMcp, DiscoveredSkill,
  McpServerConfig, McpServerState, McpServerView, SkillConfig, SkillView
} from '../../shared/types'
import type { AgentAutonomy } from '../../shared/agent'
import { normalizeCapabilities } from '../settings'
import { createMcpClient, type McpClientLike } from './mcp'
import { compactToolSchema, minimalToolSchema, validateToolArguments } from './tool-schema'
import { oauthAccessToken } from './oauth'
import { defaultSkillDirs, asSkillConfig, scanSkillDir, readSkillText, readSkillResource, scanSkillResources, skillScriptManifest, runSkillScript, type SkillScriptView } from './skills'

type CapabilityCallContext = { projectId?: number; turnId?: string; autonomy?: AgentAutonomy }

interface Deps {
  getCapabilities: () => CapabilitySettings
  setCapabilities: (next: CapabilitySettings) => void
  getLibrary: () => LibraryDB | null
  builtinTools: BuiltinToolView[]
  onInstallRequest?: (request: Record<string, unknown>) => void
  onToolApprovalRequest?: (request: Record<string, unknown>) => void
}

function hash(value: string): string {
  return crypto.createHash('sha1').update(value).digest('hex').slice(0, 12)
}

function defaultMcpConfigPaths(): string[] {
  const home = os.homedir()
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
  return [
    path.join(home, '.qoder-cn', 'mcp.json'),
    path.join(home, '.cursor', 'mcp.json'),
    path.join(home, '.kimi', 'mcp.json'),
    path.join(home, '.kiro', 'settings', 'mcp.json'),
    path.join(home, '.claude.json'),
    path.join(home, '.mcp.json'),
    path.join(appData, 'Code', 'User', 'mcp.json'),
    path.join(appData, 'Lingma', 'SharedClientCache', 'mcp.json'),
    path.join(process.cwd(), '.mcp.json'),
    path.join(process.cwd(), '.vscode', 'mcp.json')
  ].filter(file => fs.existsSync(file))
}

function asDiscovered(name: string, item: any, sourcePath: string): DiscoveredMcp | null {
  if (!item || typeof item !== 'object') return null
  const command = typeof item.command === 'string' && item.command.trim() ? item.command.trim() : null
  const url = typeof item.url === 'string' && item.url.trim() ? item.url.trim() : null
  if (!command && !url) return null
  const transport = item.transport === 'http' || item.transport === 'sse' || item.type === 'http' || item.type === 'sse'
    ? (item.transport || item.type)
    : (url ? 'http' : 'stdio')
  const args = Array.isArray(item.args) ? item.args.filter((v: unknown) => typeof v === 'string') : []
  const env = item.env && typeof item.env === 'object' && !Array.isArray(item.env)
    ? Object.fromEntries(Object.entries(item.env).filter(([, value]) => typeof value === 'string').map(([k, value]) => [k, String(value)]))
    : {}
  const headers = item.headers && typeof item.headers === 'object' && !Array.isArray(item.headers)
    ? Object.fromEntries(Object.entries(item.headers).filter(([k, value]) => /^[A-Za-z0-9-]{1,64}$/.test(k) && typeof value === 'string').map(([k, value]) => [k, String(value)]))
    : {}
  return {
    id: 'mcp-' + hash(sourcePath + ':' + name),
    name,
    transport,
    command,
    args,
    cwd: typeof item.cwd === 'string' && item.cwd ? item.cwd : null,
    env,
    headers,
    timeoutMs: 60000,
    url,
    sourcePath
  }
}

export class CapabilityManager {
  private clients = new Map<string, McpClientLike>()
  private errors = new Map<string, string>()
  private idle = new Map<string, NodeJS.Timeout>()
  private active = new Map<string, number>()
  private loading = new Map<string, Promise<McpServerView>>()
  private pendingInstalls = new Map<string, { kind: 'mcp' | 'skill'; item: DiscoveredMcp | DiscoveredSkill }>()
  private installWaiters = new Map<string, (result: CapabilitySettings | null) => void>()
  private pendingCalls = new Map<string, { resolve: (ok: boolean) => void; timer: NodeJS.Timeout }>()

  constructor(private deps: Deps) {}

  ensureBuiltinSkills(): void {
    const dirs = defaultSkillDirs().filter(dir => dir.includes(path.join('resources', 'skills')))
    if (!dirs.length) return
    const caps = this.deps.getCapabilities()
    const scanned = dirs.flatMap(dir => scanSkillDir(dir, true))
    const byDir = new Map(scanned.map(item => [path.resolve(item.dir), item]))
    const scannedDirs = new Set(scanned.map(item => path.resolve(item.dir)))
    let changed = false
    const skills = caps.skills
      .filter(skill => skill.source !== 'builtin' || scannedDirs.has(path.resolve(skill.dir || '')))
      .map(skill => {
        const item = byDir.get(path.resolve(skill.dir || ''))
        if (!item) return skill
        if (item.name === skill.name && item.slug === skill.slug && item.description === skill.description && item.version === skill.version && item.hasScripts === skill.hasScripts) return skill
        changed = true
        return { ...skill, name: item.name, slug: item.slug, description: item.description, version: item.version, hasScripts: item.hasScripts }
      })
    for (const item of scanned) {
      if (skills.some(skill => skill.id === item.id || skill.dir === item.dir)) continue
      skills.push({ ...asSkillConfig(item), enabled: true, loaded: false, source: 'builtin' })
      changed = true
    }
    if (changed) this.deps.setCapabilities(normalizeCapabilities({ ...caps, skills }))
  }

  list(): CapabilityList {
    const caps = this.deps.getCapabilities()
    const mcpServers: McpServerView[] = caps.mcpServers.map(config => {
      const state = this.stateOf(config.id)
      const client = state === 'ready' ? this.clients.get(config.id) : undefined
      return {
        ...config,
        state,
        loaded: state === 'ready',
        running: !!this.clients.get(config.id)?.running,
        error: this.errors.get(config.id) || null,
        tools: client?.tools || [],
        lastUsedAt: client?.lastUsedAt || null
      }
    })
    const skills: SkillView[] = caps.skills.map(config => ({
      ...config,
      exists: !!config.dir && fs.existsSync(config.dir),
      error: config.dir && fs.existsSync(config.dir) ? null : '技能目录不存在'
    }))
    return { builtinToolCount: this.deps.builtinTools.length, builtinTools: this.deps.builtinTools, mcpServers, skills }
  }

  scan(): CapabilityScanResult {
    const sources: CapabilityScanResult['sources'] = []
    const mcp: DiscoveredMcp[] = []
    const seen = new Set<string>()
    const paths = [...new Set([...defaultMcpConfigPaths(), ...this.deps.getCapabilities().mcpConfigPaths])]
    for (const file of paths) {
      let found = 0
      let error: string | null = null
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
        const servers = raw?.mcpServers && typeof raw.mcpServers === 'object' ? raw.mcpServers : raw?.servers
        if (servers && typeof servers === 'object') {
          for (const [name, item] of Object.entries(servers)) {
            const discovered = asDiscovered(name, item as any, file)
            if (!discovered) continue
            const signature = [discovered.command || '', discovered.args.join('\0'), discovered.url || ''].join('|')
            if (seen.has(signature)) continue
            seen.add(signature)
            mcp.push(discovered)
            found++
          }
        }
      } catch (err: any) {
        error = err?.message || '读取失败'
      }
      sources.push({ path: file, kind: 'mcp', found, error })
    }
    const skills: DiscoveredSkill[] = []
    const seenSkill = new Set<string>()
    const dirs = [...new Set([...defaultSkillDirs(), ...this.deps.getCapabilities().skillDirs])]
    for (const dir of dirs) {
      let error: string | null = null
      let found = 0
      try {
        const items = scanSkillDir(dir, dir.includes(path.join('resources', 'skills')))
        for (const item of items) {
          if (seenSkill.has(item.id)) continue
          seenSkill.add(item.id)
          skills.push(item)
          found++
        }
      } catch (err: any) {
        error = err?.message || '读取失败'
      }
      sources.push({ path: dir, kind: 'skill', found, error })
    }
    return { sources, mcp, skills }
  }

  requestInstall(kind: 'mcp' | 'skill', name: string, config?: unknown): Record<string, unknown> {
    let item: DiscoveredMcp | DiscoveredSkill
    let inline = false
    if (kind === 'mcp' && config !== undefined && config !== null) {
      item = this.inlineMcp(name, config)
      inline = true
    } else {
      const result = this.scan()
      const needle = name.trim().toLowerCase()
      const hit = kind === 'mcp'
        ? result.mcp.find(entry => entry.name.toLowerCase() === needle || entry.id === name)
        : result.skills.find(entry => entry.name.toLowerCase() === needle || entry.id === name)
      if (!hit) throw new Error(`本地扫描未找到${kind === 'mcp' ? ' MCP ' : '技能'}：${name}`)
      item = hit
    }
    const requestId = 'install-' + hash(Date.now() + ':' + kind + ':' + item.id)
    this.pendingInstalls.set(requestId, { kind, item })
    const request = {
      requestId, kind,
      name: (item as any).name,
      inline,
      sourcePath: (item as any).sourcePath || (item as any).dir,
      transport: kind === 'mcp' ? (item as DiscoveredMcp).transport : null,
      command: kind === 'mcp' ? (item as DiscoveredMcp).command : null,
      args: kind === 'mcp' ? (item as DiscoveredMcp).args : null,
      cwd: kind === 'mcp' ? (item as DiscoveredMcp).cwd : null,
      url: kind === 'mcp' ? (item as DiscoveredMcp).url : null,
      headers: kind === 'mcp' ? Object.keys((item as DiscoveredMcp).headers || {}) : null,
      tools: null,
      hasScripts: kind === 'skill' ? (item as DiscoveredSkill).hasScripts : false,
      requiresApproval: true
    }
    this.deps.onInstallRequest?.(request)
    return request
  }

private inlineMcp(name: string, config: unknown): DiscoveredMcp {
    const raw = String(name || '').trim()
    if (!raw) throw new Error('内联 MCP 需要名称')
    const value = (config && typeof config === 'object' ? config : {}) as Record<string, unknown>
    const bad = (text: string): boolean => text.includes('\u0000') || text.includes('\n') || text.includes('\r')
    const command = typeof value.command === 'string' ? value.command.trim() : ''
    const url = typeof value.url === 'string' ? value.url.trim() : ''
    if (command && bad(command)) throw new Error('内联 MCP 命令无效')
    if (url) {
      if (!/^https?:\/\//i.test(url) || /\s/.test(url)) throw new Error('内联 MCP 地址需要 http(s) URL')
    }
    if (!command && !url) throw new Error('内联 MCP 需要命令或远程地址')
    if (command && url) throw new Error('内联 MCP 只能二选一：命令或地址')
    const args = Array.isArray(value.args)
      ? value.args.filter(v => typeof v === 'string').map(v => String(v))
      : []
    if (args.length > 64 || args.some(arg => bad(arg))) throw new Error('内联 MCP 参数无效')
    const cwd = typeof value.cwd === 'string' && value.cwd.trim() ? value.cwd.trim() : null
    if (cwd && bad(cwd)) throw new Error('内联 MCP 工作目录无效')
    const env = value.env && typeof value.env === 'object' && !Array.isArray(value.env)
      ? Object.fromEntries(Object.entries(value.env).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, String(v)]))
      : {}
    const headers = value.headers && typeof value.headers === 'object' && !Array.isArray(value.headers)
      ? Object.fromEntries(Object.entries(value.headers)
          .filter(([k, v]) => /^[A-Za-z0-9-]{1,64}$/.test(k) && typeof v === 'string' && !bad(String(v)))
          .map(([k, v]) => [k, String(v)]))
      : {}
    const timeout = Number(value.timeoutMs)
    const timeoutMs = Number.isFinite(timeout) ? Math.min(300000, Math.max(5000, timeout)) : 60000
    if (this.deps.getCapabilities().mcpServers.some(server => server.name === raw)) throw new Error(`已存在同名 MCP：${raw}`)
    return {
      id: 'mcp-inline-' + hash(raw + ':' + (command || url)),
      name: raw.slice(0, 60),
      transport: command ? 'stdio' : 'http',
      command: command || null,
      args: command ? args : [],
      cwd: command ? cwd : null,
      env: command ? env : {},
      headers,
      timeoutMs,
      url: url || null,
      sourcePath: 'inline'
    }
  }  approveInstall(requestId: string): CapabilitySettings {
    const pending = this.pendingInstalls.get(requestId)
    if (!pending) throw new Error('安装请求已失效')
    this.pendingInstalls.delete(requestId)
    try {
      const settings = pending.kind === 'mcp'
        ? this.installMcp([pending.item as DiscoveredMcp])
        : this.installSkills([pending.item as DiscoveredSkill])
      this.installWaiters.get(requestId)?.(settings)
      this.installWaiters.delete(requestId)
      return settings
    } catch (error) {
      this.installWaiters.get(requestId)?.(null)
      this.installWaiters.delete(requestId)
      throw error
    }
  }

  denyInstall(requestId: string): void {
    this.pendingInstalls.delete(requestId)
    this.installWaiters.get(requestId)?.(null)
    this.installWaiters.delete(requestId)
  }

  async awaitInstall(requestId: string, signal?: AbortSignal, timeoutMs = 5 * 60 * 1000): Promise<CapabilitySettings | null> {
    if (!this.pendingInstalls.has(requestId)) return null
    if (signal?.aborted) {
      this.pendingInstalls.delete(requestId)
      return null
    }
    return await new Promise<CapabilitySettings | null>(resolve => {
      let timer: NodeJS.Timeout | null = null
      const finish = (result: CapabilitySettings | null): void => {
        if (timer) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.installWaiters.delete(requestId)
        if (!result) this.pendingInstalls.delete(requestId)
        resolve(result)
      }
      const onAbort = (): void => finish(null)
      timer = setTimeout(() => finish(null), timeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.installWaiters.set(requestId, finish)
    })
  }

  installMcp(items: DiscoveredMcp[]): CapabilitySettings {
    const caps = this.deps.getCapabilities()
    const servers = [...caps.mcpServers]
    for (const item of items) {
      if (servers.some(server => server.id === item.id || server.name === item.name)) continue
      servers.push({
        ...item,
        enabled: false,
        idleMinutes: 10,
        pinned: false,
        allowWrite: false,
        allowDestructive: false,
        confirmWrite: true,
        enabledTools: null,
        authMode: 'none',
        oauthScopes: '',
        headers: { ...(item.headers || {}) },
        timeoutMs: item.timeoutMs || 60000,
        source: 'scan',
        sourcePath: item.sourcePath
      })
    }
    this.deps.setCapabilities(normalizeCapabilities({ ...caps, mcpServers: servers }))
    return this.deps.getCapabilities()
  }

  installSkillDir(dir: string): CapabilitySettings {
    const items = scanSkillDir(dir, false)
    if (!items.length) throw new Error('目录中没有找到 SKILL.md')
    return this.installSkills(items)
  }

  installSkills(items: DiscoveredSkill[]): CapabilitySettings {
    const caps = this.deps.getCapabilities()
    const skills = [...caps.skills]
    for (const item of items) {
      if (skills.some(skill => skill.id === item.id || skill.dir === item.dir)) continue
      skills.push({ ...asSkillConfig(item), enabled: false, loaded: false, source: item.builtin ? 'builtin' : 'scan' })
    }
    this.deps.setCapabilities(normalizeCapabilities({ ...caps, skills }))
    return this.deps.getCapabilities()
  }

  updateMcp(id: string, patch: Partial<McpServerConfig>): CapabilitySettings {
    const caps = this.deps.getCapabilities()
    const current = caps.mcpServers.find(server => server.id === id)
    if (!current) throw new Error('MCP 服务器不存在')
    if (this.clients.has(id) && ['command', 'args', 'cwd', 'url', 'transport', 'env', 'authMode', 'oauthScopes'].some(key => key in patch)) this.unloadMcp(id)
    this.deps.setCapabilities(normalizeCapabilities({
      ...caps,
      mcpServers: caps.mcpServers.map(server => server.id === id ? { ...server, ...patch, id } : server)
    }))
    return this.deps.getCapabilities()
  }

  removeMcp(id: string): CapabilitySettings {
    this.unloadMcp(id)
    const caps = this.deps.getCapabilities()
    this.deps.setCapabilities(normalizeCapabilities({ ...caps, mcpServers: caps.mcpServers.filter(server => server.id !== id) }))
    return this.deps.getCapabilities()
  }

  updateSkill(id: string, patch: Partial<SkillConfig>): CapabilitySettings {
    const caps = this.deps.getCapabilities()
    this.deps.setCapabilities(normalizeCapabilities({
      ...caps,
      skills: caps.skills.map(skill => skill.id === id ? { ...skill, ...patch, id } : skill)
    }))
    return this.deps.getCapabilities()
  }

  removeSkill(id: string): CapabilitySettings {
    const caps = this.deps.getCapabilities()
    this.deps.setCapabilities(normalizeCapabilities({ ...caps, skills: caps.skills.filter(skill => skill.id !== id) }))
    return this.deps.getCapabilities()
  }

  async loadMcp(id: string): Promise<McpServerView> {
    const inflight = this.loading.get(id)
    if (inflight) return inflight
    const task = this.startMcp(id).finally(() => this.loading.delete(id))
    this.loading.set(id, task)
    return task
  }

  private async startMcp(id: string): Promise<McpServerView> {
    const config = this.deps.getCapabilities().mcpServers.find(server => server.id === id)
    if (!config) throw new Error('MCP 服务器不存在')
    if (!config.enabled) throw new Error('MCP 服务器已停用')
    const existing = this.clients.get(id)
    if (existing?.running) return this.viewOf(config)
    this.clearIdle(id)
    let effective = config
    if (config.authMode === 'oauth') {
      const token = await oauthAccessToken(config)
      effective = { ...config, headers: { ...config.headers, Authorization: `Bearer ${token}` } }
    }
    const client = createMcpClient(effective)
    this.errors.delete(id)
    try {
      await client.start()
      this.clients.set(id, client)
      this.scheduleIdle(id, config)
      return this.viewOf(config)
    } catch (error: any) {
      client.stop()
      this.errors.set(id, error?.message || 'MCP 启动失败')
      throw error
    }
  }

  private stateOf(id: string): McpServerState {
    if (this.loading.has(id)) return 'loading'
    if (this.clients.get(id)?.running) return 'ready'
    if (this.errors.has(id)) return 'error'
    return 'idle'
  }

  unloadMcp(id: string): boolean {
    this.clearIdle(id)
    const client = this.clients.get(id)
    if (!client) return false
    client.stop()
    this.clients.delete(id)
    return true
  }

  private viewOf(config: McpServerConfig): McpServerView {
    const state = this.stateOf(config.id)
    const client = state === 'ready' ? this.clients.get(config.id) : undefined
    return {
      ...config,
      state,
      loaded: state === 'ready',
      running: !!this.clients.get(config.id)?.running,
      error: this.errors.get(config.id) || null,
      tools: client?.tools || [],
      lastUsedAt: client?.lastUsedAt || null
    }
  }

  private clearIdle(id: string): void {
    const timer = this.idle.get(id)
    if (timer) clearTimeout(timer)
    this.idle.delete(id)
  }

  private scheduleIdle(id: string, config: McpServerConfig): void {
    this.clearIdle(id)
    if (config.pinned || !config.idleMinutes || this.active.get(id)) return
    const timer = setTimeout(() => {
      this.idle.delete(id)
      if (!this.active.get(id)) this.unloadMcp(id)
    }, config.idleMinutes * 60_000)
    timer.unref?.()
    this.idle.set(id, timer)
  }

  approveToolCall(requestId: string, allow: boolean): void {
    const pending = this.pendingCalls.get(requestId)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pendingCalls.delete(requestId)
    pending.resolve(allow)
  }

  private requestToolApproval(config: McpServerConfig, tool: string, args: Record<string, unknown>, permission: string, context?: CapabilityCallContext): Promise<boolean> {
    const requestId = 'call-' + hash(Date.now() + ':' + config.id + ':' + tool)
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.pendingCalls.delete(requestId)
        resolve(false)
      }, 120_000)
      this.pendingCalls.set(requestId, { resolve, timer })
      this.deps.onToolApprovalRequest?.({
        requestId,
        serverId: config.id,
        serverName: config.name,
        tool,
        args,
        permission,
        projectId: context?.projectId ?? null,
        turnId: context?.turnId ?? null,
        irreversible: true
      })
    })
  }

  private toolAllowed(config: McpServerConfig, tool: string): boolean {
    return !config.enabledTools || config.enabledTools.includes(tool)
  }

  async callMcp(serverRef: string, tool: string, args: Record<string, unknown>, context?: CapabilityCallContext): Promise<{ text: string; data: unknown; isError: boolean }> {
    const servers = this.deps.getCapabilities().mcpServers
    const needle = String(serverRef || '').trim().toLowerCase()
    const config = servers.find(server => server.id === serverRef)
      || servers.find(server => server.name.toLowerCase() === needle)
    if (!config) {
      const available = servers.map(server => `${server.name}(${server.id})`).join('、') || '无'
      throw new Error(`MCP 服务器不存在：${serverRef}。可用服务器：${available}`)
    }
    const id = config.id
    if (!config.enabled) throw new Error('MCP 服务器已停用')
    if (!this.toolAllowed(config, tool)) throw new Error(`工具未启用：${tool}；请在设置 > 能力 > MCP 服务器的「工具」中勾选`)
    if (!this.clients.has(id)) await this.loadMcp(id)
    const client = this.clients.get(id) as McpClientLike
    const info = client.tools.find(item => item.name === tool)
    if (!info) {
      const available = client.tools.map(item => item.name).slice(0, 40).join('、') || '无'
      throw new Error(`MCP 工具不存在：${config.name}.${tool}。可用工具：${available}`)
    }
    const permission = info.permission || 'unknown'
    const effective = permission === 'unknown' && context?.autonomy ? 'write' : permission
    const deny = (message: string) => {
      throw new Error(message)
    }
    if (context?.autonomy && info.inputSchema) {
      const problem = validateToolArguments(info.inputSchema, args)
      if (problem) deny(`MCP 参数校验未通过（${config.name}.${tool}）：${problem}`)
    }
    const mode = context?.autonomy
    if (mode === 'smart' && (effective === 'write' || effective === 'destructive')) {
      const allowed = await this.requestToolApproval(config, tool, args, effective, context)
      if (!allowed) deny('用户拒绝了本次外部调用')
    } else if (!mode) {
      if (permission === 'destructive' && !config.allowDestructive) deny('破坏性 MCP 工具未启用：请先在能力页允许')
      if (effective === 'write' && !config.allowWrite) deny('写入型或未标注 MCP 工具未启用：请先在能力页允许')
      if ((effective === 'write' || effective === 'destructive') && config.confirmWrite !== false) {
        const allowed = await this.requestToolApproval(config, tool, args, effective, context)
        if (!allowed) deny('用户拒绝了本次外部调用')
      }
    }
    this.active.set(id, (this.active.get(id) || 0) + 1)
    this.clearIdle(id)
    try {
      const result = await client.call(tool, args)
      return { text: result.text, data: result.data, isError: result.isError === true }
    } finally {
      const count = (this.active.get(id) || 1) - 1
      if (count <= 0) this.active.delete(id)
      else this.active.set(id, count)
      const current = this.deps.getCapabilities().mcpServers.find(server => server.id === id)
      if (current) this.scheduleIdle(id, current)
    }
  }

  async search(query = '', options: { serverId?: string; tool?: string; includeSchema?: boolean } = {}): Promise<Record<string, unknown>> {
    const q = query.trim().toLowerCase()
    const serverRef = String(options.serverId || '').trim().toLowerCase()
    const toolFilter = String(options.tool || '').trim().toLowerCase()
    const includeSchema = options.includeSchema === true
    const caps = this.deps.getCapabilities()
    const enabled = caps.mcpServers.filter(server => server.enabled)
    const exact = serverRef
      ? enabled.filter(server => server.id.toLowerCase() === serverRef || server.name.toLowerCase() === serverRef)
      : []
    const nameMatched = exact.length ? exact : q
      ? enabled.filter(server => server.id.toLowerCase().includes(q) || server.name.toLowerCase().includes(q))
      : []
    const toLoad = (exact.length || nameMatched.length ? nameMatched : (q || toolFilter ? enabled : []))
      .filter(server => !this.clients.has(server.id))
    await Promise.allSettled(toLoad.map(server => this.loadMcp(server.id)))
    const fresh = this.deps.getCapabilities()
    let schemaBudget = 6000
    const servers = fresh.mcpServers.filter(server => server.enabled).filter(server => {
      if (serverRef) return server.id.toLowerCase() === serverRef || server.name.toLowerCase() === serverRef
      const state = this.stateOf(server.id)
      const all = (state === 'ready' ? this.clients.get(server.id)?.tools || [] : []).filter(tool => this.toolAllowed(server, tool.name))
      const textHit = (needle: string) =>
        server.id.toLowerCase().includes(needle)
        || server.name.toLowerCase().includes(needle)
        || all.some(tool => tool.name.toLowerCase().includes(needle) || tool.description.toLowerCase().includes(needle))
      if (toolFilter) {
        const names = (state === 'ready' ? all.map(tool => tool.name.toLowerCase()) : [])
        return names.includes(toolFilter) && (!q || textHit(q))
      }
      return q ? textHit(q) : true
    }).map(server => {
      const state = this.stateOf(server.id)
      const client = state === 'ready' ? this.clients.get(server.id) : undefined
      const all = (client?.tools || []).filter(tool => this.toolAllowed(server, tool.name))
      const matched = toolFilter
        ? all.filter(tool => tool.name.toLowerCase() === toolFilter)
        : q
          ? all.filter(tool => tool.name.toLowerCase().includes(q) || tool.description.toLowerCase().includes(q))
          : all
      const picked = (toolFilter ? matched : (q && matched.length ? matched : all)).slice(0, 12)
      return {
        id: server.id,
        name: server.name,
        transport: server.transport,
        state,
        loaded: state === 'ready',
        error: this.errors.get(server.id) || null,
        toolNames: all.map(tool => tool.name),
        tools: picked.map(tool => {
          const entry: Record<string, unknown> = {
            name: tool.name,
            description: includeSchema ? tool.description : String(tool.description || '').split(/\r?\n/)[0].slice(0, 240),
            permission: tool.permission === 'unknown' ? 'write' : tool.permission,
            callable: true
          }
          if (includeSchema) {
            const full = compactToolSchema(tool.inputSchema)
            const minimal = minimalToolSchema(tool.inputSchema)
            const size = full ? JSON.stringify(full).length : 0
            entry.inputSchema = full && size <= schemaBudget ? full : minimal
            if (full && size <= schemaBudget) schemaBudget -= size
          }
          return entry
        })
      }
    })
    const skills = fresh.skills.filter(skill => skill.enabled && (!q || skill.name.toLowerCase().includes(q) || skill.description.toLowerCase().includes(q)))
      .map(skill => ({ id: skill.id, name: skill.name, description: skill.description, hasScripts: skill.hasScripts, loaded: skill.loaded }))
      .slice(0, 100)
    return { servers, skills }
  }

  async runSkillScript(nameOrId: string, scriptId: string, args: unknown, signal?: AbortSignal, context?: { projectId?: number; turnId?: string; cwd?: string; env?: Record<string, string> }): Promise<{ stdout: string; stderr: string; code: number | null; skill: string; script: string }> {
    const caps = this.deps.getCapabilities()
    const skill = caps.skills.find(item => item.id === nameOrId || item.name === nameOrId || item.slug === nameOrId)
    if (!skill) {
      const available = caps.skills.map(item => `${item.name}(${item.id})`).join('、') || '无'
      throw new Error(`技能不存在：${nameOrId}。可用技能：${available}`)
    }
    if (!skill.enabled) throw new Error(`技能已停用：${skill.name}`)
    if (!skill.loaded) throw new Error(`技能尚未加载：${skill.name}；先 skill_enable 或用 skill_load 读取`)
    const scripts = skillScriptManifest(skill.dir)
    const normalized = String(scriptId || '').replace(/^\.?[\\/]/, '')
    const script = scripts.find(item =>
      item.id === scriptId ||
      item.name === scriptId ||
      item.entry === normalized ||
      item.entry.replace(/^scripts[\\/]/, '') === normalized
    )
    if (!script) throw new Error(`技能脚本不存在：${scriptId || '（空）'}。可用脚本：${scripts.map(item => item.id).join('、') || '无'}`)
    const result = await runSkillScript(skill.dir, script, args, signal, { cwd: context?.cwd, env: context?.env })
    if (result.timedOut) throw new Error(`技能脚本超时：${script.name}`)
    if (result.code !== 0) {
      const parts = [result.stderr, result.stdout].filter(Boolean)
      const hint = /[\\/]out[\\/]out[\\/]/i.test(result.stderr || '')
        ? '\n提示：脚本 cwd 已是工作区 out/，路径参数不要带 out/ 前缀（workspace 工具里的路径在脚本参数里写去掉 out/ 后的相对路径）。'
        : ''
      throw new Error(((parts.join('\n') || `脚本退出码 ${result.code}`).slice(0, 1800)) + hint)
    }
    return { ...result, skill: skill.name, script: script.name }
  }

  loadSkill(id: string): { config: SkillConfig; text: string; resources: string[]; resourcesTruncated: boolean } {
    const caps = this.deps.getCapabilities()
    const skill = caps.skills.find(item => item.id === id || item.name === id || item.slug === id)
    if (!skill) throw new Error(`技能不存在：${id}。可用技能：${caps.skills.map(item => `${item.name}(${item.id})`).join('、') || '无'}`)
    if (!skill.enabled) throw new Error('技能已停用')
    const text = readSkillText(skill)
    const listed = scanSkillResources(skill)
    this.updateSkill(skill.id, { loaded: true })
    return { config: { ...skill, loaded: true }, text, resources: listed.files, resourcesTruncated: listed.truncated }
  }

  skillScripts(id: string, scriptId?: string): { skill: string; scripts: SkillScriptView[] } {
    const caps = this.deps.getCapabilities()
    const skill = caps.skills.find(item => item.id === id || item.name === id || item.slug === id)
    if (!skill) throw new Error(`技能不存在：${id}。可用技能：${caps.skills.map(item => `${item.name}(${item.id})`).join('、') || '无'}`)
    if (!skill.enabled) throw new Error('技能已停用')
    const scripts = skillScriptManifest(skill.dir)
    const wanted = String(scriptId || '').trim().replace(/^\.?[\\/]/, '')
    if (!wanted) return { skill: skill.name, scripts }
    const one = scripts.find(item => item.id === wanted || item.name === wanted || item.entry === wanted || item.entry.replace(/^scripts[\\/]/, '') === wanted)
    if (!one) throw new Error(`技能「${skill.name}」没有脚本：${scriptId}。可用脚本：${scripts.map(item => item.id).join('、') || '无'}`)
    return { skill: skill.name, scripts: [one] }
  }

  unloadSkill(id: string): CapabilitySettings {
    return this.updateSkill(id, { loaded: false })
  }

  readSkill(id: string, relPath: string): string {
    const caps = this.deps.getCapabilities()
    const skill = caps.skills.find(item => item.id === id || item.name === id || item.slug === id)
    if (!skill) throw new Error(`技能不存在：${id}。可用技能：${caps.skills.map(item => `${item.name}(${item.id})`).join('、') || '无'}`)
    if (!skill.enabled) throw new Error('技能已停用')
    return readSkillResource(skill, relPath)
  }

  skillText(id: string): { name: string; dir: string; text: string; files: string[]; filesTruncated: boolean } {
    const caps = this.deps.getCapabilities()
    const skill = caps.skills.find(item => item.id === id || item.name === id || item.slug === id)
    if (!skill) throw new Error(`技能不存在：${id}。可用技能：${caps.skills.map(item => `${item.name}(${item.id})`).join('、') || '无'}`)
    const raw = readSkillText(skill)
    const listed = scanSkillResources(skill)
    return { name: skill.name, dir: skill.dir, text: raw, files: listed.files, filesTruncated: listed.truncated }
  }

  skillResource(id: string, relPath: string): { path: string; text: string } {
    const caps = this.deps.getCapabilities()
    const skill = caps.skills.find(item => item.id === id || item.name === id || item.slug === id)
    if (!skill) throw new Error(`技能不存在：${id}。可用技能：${caps.skills.map(item => `${item.name}(${item.id})`).join('、') || '无'}`)
    return { path: String(relPath || '').replace(/\\/g, '/'), text: readSkillResource(skill, relPath) }
  }

  agentIndex(): string {
    const caps = this.deps.getCapabilities()
    const servers = caps.mcpServers.filter(server => server.enabled)
      .map(server => {
        const state = this.stateOf(server.id)
        const client = state === 'ready' ? this.clients.get(server.id) : undefined
        const tools = (client?.tools || []).slice(0, 10).map(tool => tool.name)
        const label = state === 'ready' ? '已加载' : state === 'loading' ? '加载中' : state === 'error' ? '启动失败' : '待调用'
        return `${server.name}(${server.transport} · ${label}${tools.length ? ' · ' + tools.join(', ') : ''})`
      })
    const skills = caps.skills.filter(skill => skill.enabled)
      .map(skill => `${skill.name}${skill.loaded ? ' · 已加载' : ''}`)
    return [servers.length ? `可调用 MCP：${servers.join('、')}` : '', skills.length ? `可用技能：${skills.join('、')}` : ''].filter(Boolean).join('\n')
  }

  stopAll(): void {
    for (const id of [...this.clients.keys()]) this.unloadMcp(id)
  }
}