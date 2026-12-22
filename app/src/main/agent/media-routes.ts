import { execFileSync } from 'node:child_process'
import type { CapabilityList } from '../../shared/types'
import type { SettingsState } from '../../shared/types'
import { isModelEnabled, modelSupportsMediaKind, type AgentModelConfig } from '../../shared/agent'
import {
  MEDIA_KINDS,
  mediaChannelCapabilities,
  type MediaChannel,
  type MediaDefaults,
  type MediaKind,
  type MediaRouteLocks,
  type MediaRouteSnapshot,
  type MediaRouteSource,
  type MediaRouteState,
  type MediaRouteView
} from '../../shared/media'
import { platformDefinition, type PlatformId } from '../../shared/platform'

const CLI_CACHE = new Map<string, { at: number; path: string | null }>()

function cliAvailable(command: string): boolean {
  const key = command.trim()
  if (!key) return false
  const cached = CLI_CACHE.get(key)
  if (cached && Date.now() - cached.at < 30000) return !!cached.path
  let found: string | null = null
  try {
    const tool = process.platform === 'win32' ? 'where.exe' : 'which'
    const output = execFileSync(tool, [key], { encoding: 'utf8', windowsHide: true, timeout: 4000 })
    found = output.split(/\r?\n/).map(line => line.trim()).find(Boolean) || null
  } catch {
    found = null
  }
  CLI_CACHE.set(key, { at: Date.now(), path: found })
  return !!found
}

export function clearMediaRouteCliCache(): void {
  CLI_CACHE.clear()
}

function mcpServerState(server: any): 'idle' | 'loading' | 'ready' | 'error' {
  if (server?.state === 'idle' || server?.state === 'loading' || server?.state === 'ready' || server?.state === 'error') return server.state
  if (server?.running) return 'ready'
  if (server?.loaded) return (server.tools || []).length ? 'ready' : 'loading'
  return server?.error ? 'error' : 'idle'
}

function modelRouteDetail(model: AgentModelConfig): string {
  return `模型 · ${model.mediaProtocol} · ${model.model || model.name}`
}

function modelAvailability(model: AgentModelConfig, kind: MediaKind): { available: boolean; reason: string | null } {
  if (!model.keyCipher) return { available: false, reason: '模型密钥未配置' }
  if (!model.baseUrl) return { available: false, reason: '模型接口地址未配置' }
  if (!modelSupportsMediaKind(model, kind)) {
    if (model.outputs?.[kind]) {
      const label = kind === 'image' ? '图片' : kind === 'video' ? '视频' : '语音'
      if (model.mediaProtocol === 'openai' && kind === 'video') return { available: false, reason: 'OpenAI 兼容协议没有视频直连执行器；视频请改用平台或 MCP 通道' }
      return { available: false, reason: `${model.mediaProtocol} 协议没有${label}生成执行器，请改用平台或 MCP 通道` }
    }
    return { available: false, reason: '模型没有声明该输出能力' }
  }
  return { available: true, reason: null }
}

function legacyChannels(settings: SettingsState): MediaChannel[] {
  const out: MediaChannel[] = []
  for (const config of settings.platforms || []) {
    const meaningful = config.enabled || !!config.apiKeyCipher || (config.mode === 'mcp' && !!config.mcpServerId)
    if (!meaningful) continue
    if (config.mode === 'mcp' && config.mcpServerId) {
      out.push({ id: `mcp:${config.mcpServerId}`, name: config.name, transport: 'mcp', vendor: null, mcpServerId: config.mcpServerId, kinds: [...platformDefinition(config.id).kinds], enabled: true, tools: {}, statusTool: null, taskIdField: null, protocol: 'generic' })
    } else if (config.mode !== 'mcp') {
      out.push({ id: `vendor:${config.id}:${config.mode}`, name: config.name, transport: config.mode, vendor: config.id, mcpServerId: null, kinds: [...platformDefinition(config.id).kinds], enabled: config.enabled !== false, tools: {}, statusTool: null, taskIdField: null, protocol: 'generic' })
    }
  }
  return out
}

export function buildMediaRoutes(settings: SettingsState, capabilities: CapabilityList | null): MediaRouteView[] {
  const routes: MediaRouteView[] = []
  for (const model of settings.agent?.models || []) {
    for (const kind of MEDIA_KINDS) {
      if (!model.outputs?.[kind]) continue
      const status = isModelEnabled(model)
        ? modelAvailability(model, kind)
        : { available: false, reason: '模型已停用' }
      routes.push({
        id: `model:${model.id}:${kind}`,
        name: model.name,
        kind,
        source: 'model',
        sourceLabel: '模型',
        detail: `${modelRouteDetail(model)}${status.available ? '' : ' · 不可用'}`,
        state: status.available ? 'ready' : 'broken',
        available: status.available,
        reason: status.reason,
        tool: null,
        statusTool: null,
        taskIdField: null,
        protocol: null,
        capabilities: mediaChannelCapabilities({ vendor: model.mediaProtocol === 'bailian' ? 'bailian' : null })
      })
    }
  }
  const servers = capabilities?.mcpServers || []
  const channels = Array.isArray(settings.mediaChannels) ? settings.mediaChannels : legacyChannels(settings)
  for (const channel of channels) {
    if (channel.transport === 'mcp') {
      const server = servers.find(item => item.id === channel.mcpServerId)
      const serverState = mcpServerState(server)
      const serverError = server?.error ? String(server.error).replace(/\s+/g, ' ').slice(0, 160) : null
      for (const kind of channel.kinds) {
        const tool = channel.protocol === 'voicebox' ? null : (channel.tools?.[kind] || null)
        let state: MediaRouteState = 'loadable'
        let reason: string | null = null
        if (!channel.enabled) {
          state = 'broken'
          reason = '通道已停用'
        } else if (!server) {
          state = 'broken'
          reason = 'MCP 服务器未登记'
        } else if (!server.enabled) {
          state = 'broken'
          reason = 'MCP 服务器未启用'
        } else if (serverState === 'error') {
          state = 'broken'
          reason = `MCP 启动失败：${serverError || '未知错误'}`
        } else if (channel.protocol !== 'voicebox' && !tool) {
          state = 'broken'
          reason = `通道未为${kind === 'image' ? '生图' : kind === 'video' ? '视频' : '配音'}选择 MCP 工具`
        } else if (channel.protocol !== 'voicebox' && serverState === 'ready' && !(server.tools || []).some(item => item.name === tool)) {
          state = 'broken'
          reason = `服务器工具列表中不存在「${tool}」`
        } else {
          state = serverState === 'ready' ? 'ready' : 'loadable'
        }
        routes.push({
          id: `mcp:${channel.mcpServerId}:${kind}`,
          name: channel.name,
          kind,
          source: 'mcp',
          sourceLabel: 'MCP',
          detail: `${server?.name || channel.mcpServerId} · ${channel.protocol === 'voicebox' ? 'v1/audio/speech' : tool || '未选择工具'}`,
          state,
          available: state !== 'broken',
          reason,
          tool,
          statusTool: channel.statusTool,
          taskIdField: channel.taskIdField,
          protocol: channel.protocol,
          capabilities: mediaChannelCapabilities({ protocol: channel.protocol, vendor: channel.vendor })
        })
      }
      continue
    }
    const vendor = channel.vendor
    if (!vendor) continue
    const definition = platformDefinition(vendor as PlatformId)
    const config = (settings.platforms || []).find(item => item.id === vendor) || null
    for (const kind of channel.kinds) {
      if (!definition.kinds.includes(kind)) continue
      let available = channel.enabled
      let reason: string | null = channel.enabled ? null : '通道已停用'
      if (available) {
        if (!config) {
          available = false
          reason = '平台配置不存在'
        } else if (!config.enabled) {
          available = false
          reason = '平台配置已停用'
        } else if (config.mode !== channel.transport) {
          available = false
          reason = `接入方式不一致：通道为 ${channel.transport.toUpperCase()}，平台配置为 ${config.mode.toUpperCase()}；请重新保存通道`
        } else if (channel.transport === 'api') {
          available = !!config.apiBaseUrl && !!config.apiKeyCipher
          if (!available) reason = config.apiKeyCipher ? '接口地址未配置' : 'API 密钥未配置'
        } else {
          available = cliAvailable(config.cliCommand)
          if (!available) reason = `未找到 CLI：${config.cliCommand || '未配置'}`
        }
      }
      const source: MediaRouteSource = 'interface'
      routes.push({
        id: `platform:${vendor}:${kind}`,
        name: channel.name,
        kind,
        source,
        sourceLabel: '接口',
        detail: channel.transport === 'cli' ? 'CLI' : 'API',
        state: available ? 'ready' : 'broken',
        available,
        reason,
        tool: null,
        statusTool: null,
        taskIdField: null,
        protocol: null,
        capabilities: mediaChannelCapabilities({ vendor, protocol: channel.protocol })
      })
    }
  }
  return routes
}

export function mediaRouteSnapshot(settings: SettingsState, capabilities: CapabilityList | null, locks: MediaRouteLocks): MediaRouteSnapshot {
  return {
    routes: buildMediaRoutes(settings, capabilities),
    locks,
    defaults: { image: null, video: null, audio: null, ...settings.media }
  }
}

export interface ResolvedMediaRoute {
  route: MediaRouteView
  auto: boolean
  switchedFrom: MediaRouteView | null
  switchReason: string | null
}

export function routeById(routes: MediaRouteView[], kind: MediaKind, id: string | null): MediaRouteView | null {
  if (!id) return null
  return routes.find(route => route.id === id && route.kind === kind) || null
}

export function resolveMediaRoute(
  kind: MediaKind,
  routes: MediaRouteView[],
  locks: MediaRouteLocks,
  defaults: MediaDefaults,
  requestedId?: string | null
): ResolvedMediaRoute {
  const lockId = locks[kind]
  if (lockId) {
    if (requestedId && requestedId !== lockId) {
      throw new Error(`本项目固定了${kind === 'image' ? '生图' : kind === 'video' ? '生视频' : '配音'}通道「${routeById(routes, kind, lockId)?.name || lockId}」，不能改用其它通道`)
    }
    const locked = routeById(routes, kind, lockId)
    if (!locked) throw new Error(`本项目固定的通道已不存在（${lockId}）；请在制片工作台顶栏通道菜单中重新选择通道，或在设置中重新登记`)
    if (!locked.available) throw new Error(`本项目固定的通道「${locked.name}」不可用：${locked.reason || '未配置'}。请切换通道或在设置中修复`)
    return { route: locked, auto: false, switchedFrom: null, switchReason: null }
  }
  if (requestedId) {
    const requested = routeById(routes, kind, requestedId)
    if (!requested) throw new Error(`通道不存在：${requestedId}`)
    if (!requested.available) throw new Error(`通道「${requested.name}」不可用：${requested.reason || '未配置'}`)
    return { route: requested, auto: true, switchedFrom: null, switchReason: null }
  }
  const defaultId = defaults[kind]
  const preferred = routeById(routes, kind, defaultId)
  if (preferred?.available) return { route: preferred, auto: true, switchedFrom: null, switchReason: null }
  const fallback = routes.find(route => route.kind === kind && route.available)
  if (!fallback) {
    throw new Error(`没有可用的${kind === 'image' ? '生图' : kind === 'video' ? '生视频' : '配音'}通道。请先在 设置 → 能力 → 生成通道 中登记，或在对话下方切换通道`)
  }
  return {
    route: fallback,
    auto: true,
    switchedFrom: preferred || null,
    switchReason: preferred ? `默认通道「${preferred.name}」不可用：${preferred.reason || '未配置'}` : null
  }
}

export function mediaRoutePrompt(settings: SettingsState, snapshot: MediaRouteSnapshot): string {
  const lines: string[] = []
  const label = (kind: MediaKind) => kind === 'image' ? '生图' : kind === 'video' ? '生视频' : '配音'
  const capabilityNote = (route: MediaRouteView | null) => {
    if (!route || route.kind !== 'video') return ''
    const parts: string[] = []
    if (route.capabilities.nativeAudio) parts.push('可直接带声音')
    if (route.capabilities.referenceAudio) parts.push('可用音色参考')
    if (route.capabilities.referenceAudioWithFrames === false) parts.push('音色参考不与首尾帧同用')
    if (route.capabilities.tagSyntax?.image || route.capabilities.tagSyntax?.audio) {
      const tags = [route.capabilities.tagSyntax.image, route.capabilities.tagSyntax.video, route.capabilities.tagSyntax.audio].filter(Boolean).join('/')
      parts.push(`参考标签 ${tags}`)
    }
    if (route.capabilities.voiceBinding !== 'none') parts.push(`音色绑定 ${route.capabilities.voiceBinding}`)
    if (route.capabilities.continuation) parts.push('支持原生续写')
    if (route.capabilities.keyframes?.middle) parts.push('支持中途关键帧')
    return parts.length ? `（${parts.join('、')}）` : ''
  }
  for (const kind of MEDIA_KINDS) {
    const lockedId = snapshot.locks[kind]
    const locked = lockedId ? snapshot.routes.find(route => route.id === lockedId && route.kind === kind) : null
    if (lockedId) {
      lines.push(`${label(kind)}：固定「${locked?.name || lockedId}」${locked ? `（${locked.sourceLabel}${capabilityNote(locked)}）` : '（通道不存在）'}${locked && !locked.available ? `，当前不可用：${locked.reason || '未配置'}` : ''}`)
    } else {
      const defaultId = settings.media?.[kind] || null
      const preferred = defaultId ? snapshot.routes.find(route => route.id === defaultId && route.kind === kind && route.available) : null
      const available = snapshot.routes.filter(route => route.kind === kind && route.available)
      lines.push(`${label(kind)}：自动${preferred ? `（默认「${preferred.name}${capabilityNote(preferred)}」）` : ''}${available.length ? `，可选：${available.map(route => `${route.name}${capabilityNote(route)}`).join('、')}` : '，当前没有可用通道'}`)
    }
  }
  return [
    '媒体通道规则：',
    lines.map(line => `- ${line}`).join('\n'),
    '- 所有图片、视频、语音生成只调用 media_generate；不要直接调用平台提交或 MCP 生成工具。',
    '- 固定通道不可用时停止并如实报告，不得改用其它通道；自动模式可以自行选择或切换，但必须在回执里写明实际通道与原因。'
  ].join('\n')
}
