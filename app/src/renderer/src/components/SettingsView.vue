<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { state, setCloseMode, setThemeMode, updateSettings, loadComponents, refreshDownloads, downloadComponent, openLibrary, notify } from '../store'
import { ipcErrorMessage, plainForIpc, api } from '../ipc'
import {
  DEFAULT_NOTIFICATION_PREFS, DEFAULT_STORYBOARD_SETTINGS, DEFAULT_TASK_WORKSPACE_SETTINGS
} from '../../../shared/types'
import type { CloseMode, ThemeMode, NotificationPrefs, DetectedComponent, CapabilityList, CapabilityScanResult, McpServerConfig, McpServerView, McpToolView, SkillView, StoryboardSettings, TaskWorkspaceInfo, TaskWorkspaceSettings, DbBackupEntry } from '../../../shared/types'
import { AGENT_GOAL_LIMIT_OPTIONS, AGENT_GOAL_TOKEN_OPTIONS, AGENT_GOAL_TURN_OPTIONS, AGENT_IMAGE_APIS, AGENT_SUBAGENT_CONCURRENCY_OPTIONS, AGENT_SUBAGENT_TURN_OPTIONS, thinkingLevelFromLegacy, type AgentImageApi, type AgentMediaProtocol, type AgentModelConfig, type AgentThinkingLevel } from '../../../shared/agent'
import type { SlashCommandConfig } from '../../../shared/commands'
import { MEDIA_CHANNEL_PROTOCOLS, type MediaChannel, type MediaChannelProtocol, type MediaChannelTransport, type MediaKind, type MediaRouteView } from '../../../shared/media'
import { platformDefinition, platformSupports, PLATFORM_DEFINITIONS } from '../../../shared/platform'
import UiMenu from '../ui/UiMenu.vue'
import UiDialog from '../ui/UiDialog.vue'
import UiSelect from '../ui/UiSelect.vue'
import UiTabSeg from '../ui/UiTabSeg.vue'
import SkillViewer from './SkillViewer.vue'
import { setNavIconSize, setNavText, uiPrefs, type NavIconSize } from '../uiPrefs'
function setNavSize(size: NavIconSize): void { setNavIconSize(size) }

defineEmits<{ (e: 'back'): void }>()

type Section =
  | 'appearance' | 'behavior' | 'keys' | 'notifications' | 'about'
  | 'meta'
  | 'runtime' | 'data' | 'agent'
  | 'capabilities' | 'commands' | 'media' | 'mcp' | 'skills' | 'taskWorkspace'

const LEGACY: Record<string, Section> = {
  storage: 'runtime', generation: 'runtime', analysis: 'meta', params: 'meta', inference: 'runtime', import: 'runtime', platforms: 'media', storyboard: 'behavior'
}
const section = computed({
  get: () => {
    const raw = String(state.settingsSection || 'appearance')
    return (LEGACY[raw] || raw) as Section
  },
  set: (v: Section) => { state.settingsSection = v }
})
const q = computed({
  get: () => state.settingsQuery,
  set: (v: string) => { state.settingsQuery = v }
})

const ICONS = {
  appearance: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/></svg>',
  behavior: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2.2" fill="var(--panel)"/><circle cx="15" cy="12" r="2.2" fill="var(--panel)"/><circle cx="8" cy="18" r="2.2" fill="var(--panel)"/></svg>',
  keys: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M8 14h8"/></svg>',
  notifications: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 9a6 6 0 0 1 12 0c0 4 1.4 5.2 2 6H4c.6-.8 2-2 2-6z"/><path d="M10 18a2 2 0 0 0 4 0"/></svg>',
  about: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="9"/><path d="M12 10v6M12 7.5h.01"/></svg>',
  recognize: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4" width="18" height="14" rx="2"/><circle cx="8.5" cy="9" r="1.6"/><path d="M4 16l5-4 3 2.5 2-1.5 5 3.5"/></svg>',
  cut: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 4v16M12 4v16M18 4v16"/><circle cx="6" cy="9" r="2" fill="var(--panel)"/><circle cx="12" cy="15" r="2" fill="var(--panel)"/><circle cx="18" cy="8" r="2" fill="var(--panel)"/></svg>',
  meta: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h9M17 18h3"/><circle cx="15" cy="6" r="2" fill="var(--panel)"/><circle cx="9" cy="12" r="2" fill="var(--panel)"/><circle cx="15" cy="18" r="2" fill="var(--panel)"/></svg>',
  import: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 17v3h16v-3"/></svg>',
  views: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4" width="8" height="16" rx="1.5"/><rect x="13" y="4" width="8" height="7" rx="1.5"/><rect x="13" y="13" width="8" height="7" rx="1.5"/></svg>',
  engine: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="7" y="7" width="10" height="10" rx="1.5"/><path d="M9 7V4M12 7V4M15 7V4M9 20v-3M12 20v-3M15 20v-3M7 9H4M7 12H4M7 15H4M20 9h-3M20 12h-3M20 15h-3"/></svg>',
  runtime: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 7h16M4 12h16M4 17h16"/><circle cx="8" cy="7" r="1.8" fill="var(--panel)"/></svg>',
  agent: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M5 5h14v11H9l-4 3z"/><path d="M9 9h6M9 12h4"/><circle cx="18" cy="6" r="2" fill="var(--panel)"/></svg>',
  registry: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/></svg>',
  data: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  capability: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M9 4 4 9l5 5M15 4l5 5-5 5"/><path d="M9 20l3-9 3 9"/></svg>',
  mcp: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M9 4v4M15 4v4M6 8h12v3a6 6 0 0 1-12 0V8ZM12 17v4"/></svg>',
  skills: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 5h6.2c1 0 1.8.8 1.8 1.8V20c0-1-.8-1.8-1.8-1.8H4V5ZM20 5h-6.2c-1 0-1.8.8-1.8 1.8V20c0-1 .8-1.8 1.8-1.8H20V5Z"/></svg>',
  command: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M5 7l5 5-5 5M13 17h6"/></svg>',
  taskWorkspace: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 5h18v4H3z"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/></svg>'
}

interface NavItem { k: Section; n: string; d: string; icon: string }
const groups: { name: string; items: NavItem[] }[] = [
  { name: '通用', items: [
    { k: 'appearance', n: '外观', d: '明暗主题', icon: ICONS.appearance },
    { k: 'behavior', n: '行为', d: '关闭窗口方式与分镜抽卡', icon: ICONS.behavior },
    { k: 'keys', n: '快捷键', d: '已生效的操作', icon: ICONS.keys },
    { k: 'notifications', n: '通知', d: '后台提醒与声音', icon: ICONS.notifications },
    { k: 'about', n: '关于', d: '版本、组件与许可', icon: ICONS.about }
  ] },
  { name: '素材库', items: [
    { k: 'meta', n: '元数据规则', d: '必填字段与置信阈值', icon: ICONS.meta }
  ] },
  { name: '能力', items: [
    { k: 'capabilities', n: '能力总览', d: '内置与外部能力', icon: ICONS.capability },
    { k: 'commands', n: '斜杠命令', d: '对话内快捷提示模板', icon: ICONS.command },
    { k: 'media', n: '生成通道', d: '平台账号与生图、视频、配音通道', icon: ICONS.registry },
    { k: 'mcp', n: 'MCP 服务器', d: '外部工具服务器', icon: ICONS.mcp },
    { k: 'skills', n: '技能', d: '过程说明与资源', icon: ICONS.skills },
    { k: 'taskWorkspace', n: '任务工作区', d: '会话目录、配额与清理', icon: ICONS.taskWorkspace }
  ] },
  { name: '运行与模型', items: [
    { k: 'runtime', n: '运行组件', d: '环境自检、FFmpeg、ComfyUI', icon: ICONS.runtime },
    { k: 'agent', n: 'AI 助手', d: '对话模型与上下文', icon: ICONS.agent },
    { k: 'data', n: '数据位置', d: '素材库与个体/道具', icon: ICONS.data }
  ] }
]
const visibleGroups = computed(() => {
  const needle = q.value.trim()
  if (!needle) return groups
  return groups
    .map(g => ({ name: g.name, items: g.name.includes(needle) ? g.items : g.items.filter(i => i.n.includes(needle)) }))
    .filter(g => g.items.length)
})
const current = computed(() => {
  for (const g of groups) for (const i of g.items) if (i.k === section.value) return i
  return groups[0].items[0]
})

const themes: { v: ThemeMode; n: string }[] = [
  { v: 'light', n: '明亮' }, { v: 'dark', n: '暗黑' }, { v: 'auto', n: '跟随系统' }
]
const closes: { v: CloseMode; n: string }[] = [
  { v: 'ask', n: '每次询问' }, { v: 'hide', n: '隐藏到托盘' }, { v: 'quit', n: '退出后台' }
]

const agentSettings = computed(() => state.settings.agent)
const agentModels = computed<AgentModelConfig[]>(() => agentSettings.value?.models || [])
const activeModelId = computed(() => agentSettings.value?.activeModelId || null)
const analysisModelId = computed(() => agentSettings.value?.analysisModelId || null)
const analysisModelOptions = computed(() => agentModels.value.filter(m => m.vision && m.enabled !== false).map(m => ({ value: m.id, label: m.name })))
const goalTurnOptions = AGENT_GOAL_TURN_OPTIONS.map(value => ({ value, label: value === 0 ? '不限' : `${value} 次` }))
const goalLimitOptions = AGENT_GOAL_LIMIT_OPTIONS.map(value => ({ value, label: value === 0 ? '不限' : value < 3600000 ? `${value / 60000} 分钟` : `${value / 3600000} 小时` }))
const goalTokenOptions = AGENT_GOAL_TOKEN_OPTIONS.map(value => ({ value, label: value === 0 ? '不限' : `${value / 10000} 万` }))
const subagentTurnOptions = AGENT_SUBAGENT_TURN_OPTIONS.map(value => ({ value, label: `${value} 个` }))
const subagentConcurrencyOptions = AGENT_SUBAGENT_CONCURRENCY_OPTIONS.map(value => ({ value, label: `${value} 个` }))
const platforms = computed(() => state.settings.platforms || [])
const platformStates = ref<Record<string, any>>({})
const licenses = ref<string[]>([])
function platformInstallHint(id: string): string {
  return platformDefinition(id as any).installHint || ''
}
function platformAccountHint(id: string): string {
  return platformDefinition(id as any).accountHint || ''
}
function stateText(row: any): string {
  const state = String(row?.state || '')
  if (state === 'ready') return '可用'
  if (state === 'login-required') return '未登录'
  if (state === 'not-installed') return '未安装'
  if (state === 'config-only') return '仅配置'
  if (state === 'error') return '错误'
  if (state === 'unconfigured') return '未配置'
  return '未启用'
}
async function refreshPlatforms(): Promise<void> {
  try {
    const list = await api.platformsList()
    platformStates.value = Object.fromEntries((list || []).map((item: any) => [item.id, item]))
  } catch {}
}
async function savePlatform(id: string, patch: Record<string, unknown>): Promise<void> {
  await updateSettings({ platforms: platforms.value.map(item => item.id === id ? { ...item, ...patch } : item) })
  await Promise.all([refreshPlatforms(), refreshMediaRoutes()])
}
async function testPlatform(id: string): Promise<void> {
  const mode = platforms.value.find(item => item.id === id)?.mode
  try {
    const result = await api.platformsTest(id)
    platformStates.value = { ...platformStates.value, [id]: result }
    const kind = result.state === 'ready' ? 'success' : result.state === 'error' ? 'error' : 'warning'
    notify({ title: mode === 'api' ? '配置校验完成' : stateText(result), message: result.detail, kind })
  } catch (error: any) {
    notify({ title: '平台检测失败', message: error?.message || '未知错误', kind: 'error' })
  }
}
async function copyPlatformInstall(id: string): Promise<void> {
  const hint = platformInstallHint(id)
  if (!hint) return
  try {
    await navigator.clipboard.writeText(hint)
    notify({ title: '安装命令已复制', message: '请在终端中手动执行；应用不会自动运行远程安装脚本。', kind: 'success' })
  } catch {
    notify({ title: '复制失败', message: hint, kind: 'warning' })
  }
}
async function quotaPlatform(id: string): Promise<void> {
  try {
    const result = await api.platformsQuota(id)
    notify({ title: result.supported ? '额度查询结果' : '额度需手动查看', message: result.text, kind: result.supported ? 'info' : 'warning' })
  } catch (error: any) {
    notify({ title: '额度查询失败', message: error?.message || '未知错误', kind: 'error' })
  }
}
const commands = computed(() => state.settings.commands || [])
const commandOpen = ref(false)
const commandEditing = ref<string | null>(null)
const commandDraft = ref<SlashCommandConfig>({ name: '', title: '', description: '', template: '', mediaKind: null, enabled: true })
function openNewCommand(): void {
  commandEditing.value = null
  commandDraft.value = { name: '', title: '', description: '', template: '', mediaKind: null, enabled: true }
  commandOpen.value = true
}
function openEditCommand(command: SlashCommandConfig): void {
  commandEditing.value = command.name
  commandDraft.value = { ...command }
  commandOpen.value = true
}
async function saveCommand(): Promise<void> {
  const name = commandDraft.value.name.trim().replace(/^\/+/, '').replace(/\s+/g, '')
  const template = commandDraft.value.template.trim()
  if (!name || !template) {
    notify({ title: '命令不完整', message: '命令名和模板不能为空', kind: 'warning' })
    return
  }
  const list = commands.value.slice()
  const index = commandEditing.value ? list.findIndex(item => item.name === commandEditing.value) : -1
  if (index < 0 && list.some(item => item.name === name)) {
    notify({ title: '命令名重复', message: `已有 /${name}`, kind: 'warning' })
    return
  }
  const entry: SlashCommandConfig = {
    name,
    title: commandDraft.value.title.trim() || name,
    description: commandDraft.value.description.trim(),
    template,
    mediaKind: commandDraft.value.mediaKind || null,
    enabled: commandDraft.value.enabled !== false
  }
  if (index >= 0) list[index] = entry
  else list.push(entry)
  await updateSettings({ commands: list })
  commandOpen.value = false
}
async function removeCommand(name: string): Promise<void> {
  await updateSettings({ commands: commands.value.filter(item => item.name !== name) })
}
async function toggleCommand(command: SlashCommandConfig, enabled: boolean): Promise<void> {
  await updateSettings({ commands: commands.value.map(item => item.name === command.name ? { ...item, enabled } : item) })
}
function commandLegacyTools(command: SlashCommandConfig): boolean {
  return /\b(platform_submit|platform_status|platform_call)\b/.test(command.template || '')
}
const mcpServerOptions = computed(() => (capList.value?.mcpServers || []).map(server => ({ value: server.id, label: server.name + (server.loaded ? ' · 已加载' : '') })))

const MEDIA_KIND_LABELS: Record<MediaKind, string> = { image: '生图', video: '视频', audio: '配音' }
const MEDIA_KINDS: MediaKind[] = ['image', 'video', 'audio']
const mediaRouteRows = ref<MediaRouteView[]>([])
const mediaDefaults = ref<Record<MediaKind, string | null>>({ image: null, video: null, audio: null })
const mediaRouteError = ref('')
const mediaChannels = computed(() => state.settings.mediaChannels || [])
function channelRoutes(channel: MediaChannel): MediaRouteView[] {
  const prefix = channel.transport === 'mcp' ? `mcp:${channel.mcpServerId}:` : `platform:${channel.vendor}:`
  return mediaRouteRows.value.filter(route => route.id.startsWith(prefix))
}
interface MediaChannelRow {
  key: string
  name: string
  detail: string
  reason: string | null
  kinds: { kind: MediaKind; available: boolean }[]
  channel: MediaChannel | null
}
const channelRows = computed<MediaChannelRow[]>(() => {
  const rows: MediaChannelRow[] = []
  for (const channel of mediaChannels.value) {
    const routes = channelRoutes(channel)
    const orderedKinds = [...channel.kinds].sort((a, b) => MEDIA_KINDS.indexOf(a) - MEDIA_KINDS.indexOf(b))
    const kinds = orderedKinds.map(kind => ({ kind, available: !!routes.find(route => route.kind === kind)?.available }))
    const reason = orderedKinds
      .filter((kind, index) => !kinds[index]?.available)
      .map(kind => `${MEDIA_KIND_LABELS[kind]}：${routes.find(route => route.kind === kind)?.reason || '不可用'}`)
      .join('；')
    rows.push({
      key: channel.id,
      name: channel.name,
      detail: channel.transport === 'mcp' ? `MCP · ${channelServer(channel.mcpServerId)?.name || '服务器未登记'}` : channel.transport === 'cli' ? 'CLI' : '接口',
      reason: channel.enabled ? reason || null : null,
      kinds,
      channel
    })
  }
  const models = new Map<string, MediaRouteView[]>()
  for (const route of mediaRouteRows.value) {
    if (route.source !== 'model') continue
    const key = route.id.split(':').slice(0, 2).join(':')
    models.set(key, [...(models.get(key) || []), route])
  }
  for (const [key, routes] of models) {
    const first = routes[0]
    const reason = routes
      .filter(route => !route.available)
      .map(route => `${MEDIA_KIND_LABELS[route.kind]}：${route.reason || '不可用'}`)
      .join('；')
    rows.push({
      key,
      name: first.name,
      detail: first.detail.replace(/ · 不可用$/, ''),
      reason: reason || null,
      kinds: routes.map(route => ({ kind: route.kind, available: route.available })),
      channel: null
    })
  }
  return rows
})
function channelServer(serverId: string | null) {
  return (capList.value?.mcpServers || []).find(server => server.id === serverId) || null
}
const channelOpen = ref(false)
const channelEditingId = ref<string | null>(null)
const channelLoading = ref(false)
const channelDraft = ref({
  name: '', transport: '' as MediaChannelTransport | '', vendor: '', mcpServerId: '',
  kinds: [] as MediaKind[], apiBaseUrl: '', cliCommand: '', key: '',
  tools: { image: '', video: '', audio: '' } as Record<MediaKind, string>,
  statusTool: '', taskIdField: '', protocol: 'generic' as MediaChannelProtocol
})
function emptyChannelTools(): Record<MediaKind, string> {
  return { image: '', video: '', audio: '' }
}
const channelDraftMcpTools = computed(() => (channelServer(channelDraft.value.mcpServerId)?.tools || []).map(tool => ({ value: tool.name, label: tool.name })))
const channelTransportOptions = [{ value: 'api', label: '接口' }, { value: 'cli', label: 'CLI' }, { value: 'mcp', label: 'MCP' }]
const channelVendorOptions = computed(() => {
  const transport = channelDraft.value.transport
  if (transport !== 'api' && transport !== 'cli') return []
  return PLATFORM_DEFINITIONS
    .filter(item => platformSupports(item.id, transport))
    .map(item => ({ value: item.id, label: item.name }))
})
const channelDraftKinds = computed(() => {
  const draft = channelDraft.value
  if (!draft.transport) return []
  if (draft.transport === 'mcp') return MEDIA_KINDS
  return PLATFORM_DEFINITIONS.find(item => item.id === draft.vendor)?.kinds || []
})
const channelDraftVendorConfig = computed(() => platforms.value.find(item => item.id === channelDraft.value.vendor) || null)
const channelKeyPlaceholder = computed(() => {
  if (channelEditingId.value && channelDraftVendorConfig.value?.apiKeyCipher) return '已保存，留空不修改'
  const vendor = channelDraft.value.vendor
  if (vendor === 'jimeng') return 'AccessKey:SecretKey'
  if (vendor === 'kling') return 'API Key 或 AccessKey:SecretKey'
  if (vendor === 'bailian') return 'Token Plan Key（sk-sp-...）'
  return 'API Key'
})
function defaultVendor(transport: 'api' | 'cli'): string {
  return PLATFORM_DEFINITIONS.find(item => platformSupports(item.id, transport))?.id || 'bailian'
}
function applyDraftVendor(vendor: string): void {
  const definition = PLATFORM_DEFINITIONS.find(item => item.id === vendor)
  const config = platforms.value.find(item => item.id === vendor) || null
  channelDraft.value.vendor = vendor
  channelDraft.value.kinds = [...(definition?.kinds || [])]
  channelDraft.value.apiBaseUrl = config?.apiBaseUrl || definition?.apiBaseUrl || ''
  channelDraft.value.cliCommand = config?.cliCommand || definition?.cliCommand || ''
}
function openNewChannel(): void {
  channelEditingId.value = null
  channelDraft.value = {
    name: '',
    transport: '',
    vendor: '',
    mcpServerId: mcpServerOptions.value[0]?.value ? String(mcpServerOptions.value[0].value) : '',
    kinds: [],
    apiBaseUrl: '',
    cliCommand: '',
    key: '',
    tools: emptyChannelTools(),
    statusTool: '',
    taskIdField: '',
    protocol: 'generic'
  }
  if (!capList.value) void refreshCapabilities()
  channelOpen.value = true
}
function openEditChannel(channel: MediaChannel): void {
  channelEditingId.value = channel.id
  const definition = channel.vendor ? PLATFORM_DEFINITIONS.find(item => item.id === channel.vendor) : null
  const config = channel.vendor ? platforms.value.find(item => item.id === channel.vendor) : null
  channelDraft.value = {
    name: channel.name,
    transport: channel.transport,
    vendor: channel.vendor || '',
    mcpServerId: channel.mcpServerId || (mcpServerOptions.value[0]?.value ? String(mcpServerOptions.value[0].value) : ''),
    kinds: [...channel.kinds],
    apiBaseUrl: config?.apiBaseUrl || definition?.apiBaseUrl || '',
    cliCommand: config?.cliCommand || definition?.cliCommand || '',
    key: '',
    tools: { ...emptyChannelTools(), ...(channel.tools || {}) },
    statusTool: channel.statusTool || '',
    taskIdField: channel.taskIdField || '',
    protocol: channel.protocol || 'generic'
  }
  if (!capList.value) void refreshCapabilities()
  channelOpen.value = true
}
function onChannelTransport(value: string): void {
  const transport = value as MediaChannelTransport
  channelDraft.value.transport = transport
  channelDraft.value.key = ''
  if (transport === 'mcp') {
    channelDraft.value.vendor = ''
    channelDraft.value.apiBaseUrl = ''
    channelDraft.value.cliCommand = ''
    channelDraft.value.kinds = channelDraft.value.kinds.length ? channelDraft.value.kinds : ['image']
    if (!channelDraft.value.protocol) channelDraft.value.protocol = 'generic'
    if (!capList.value) void refreshCapabilities()
    return
  }
  applyDraftVendor(defaultVendor(transport))
}
function onChannelVendor(value: string): void {
  applyDraftVendor(String(value))
}
function toggleDraftKind(kind: MediaKind): void {
  const kinds = channelDraft.value.kinds.includes(kind)
    ? channelDraft.value.kinds.filter(item => item !== kind)
    : [...channelDraft.value.kinds, kind]
  channelDraft.value.kinds = kinds
}
async function saveChannel(): Promise<void> {
  const draft = channelDraft.value
  if (!draft.transport) {
    notify({ title: '通道不完整', message: '先选择接入方式。', kind: 'warning' })
    return
  }
  if (!draft.kinds.length) {
    notify({ title: '通道不完整', message: '至少选择一类能力。', kind: 'warning' })
    return
  }
  if (draft.transport === 'mcp' ? !draft.mcpServerId : !draft.vendor) {
    notify({ title: '通道不完整', message: draft.transport === 'mcp' ? '选择一个 MCP 服务器。' : '选择厂商协议。', kind: 'warning' })
    return
  }
  if (draft.transport === 'mcp' && draft.protocol !== 'voicebox') {
    const missing = draft.kinds.filter(kind => !String(draft.tools[kind] || '').trim())
    if (missing.length) {
      notify({ title: '通道不完整', message: `为${missing.map(kind => MEDIA_KIND_LABELS[kind]).join('、')}选择 MCP 工具；服务器未连接时先点「检测连接」读取工具清单。`, kind: 'warning' })
      return
    }
  }
  const mcpServerId = draft.transport === 'mcp' ? draft.mcpServerId : null
  const id = draft.transport === 'mcp' ? `mcp:${mcpServerId}` : `vendor:${draft.vendor}:${draft.transport}`
  const editingId = channelEditingId.value
  if (draft.transport === 'mcp' && mediaChannels.value.some(item => item.id === id && item.id !== editingId)) {
    notify({ title: '通道已存在', message: '同一 MCP 服务器只能有一条通道，可直接编辑已有通道。', kind: 'warning' })
    return
  }
  const definition = PLATFORM_DEFINITIONS.find(item => item.id === draft.vendor)
  const server = channelServer(mcpServerId)
  const sameVendor = (item: MediaChannel) => !!channelDraft.value.vendor && draft.transport !== 'mcp' && item.transport !== 'mcp' && item.vendor === draft.vendor
  const existing = editingId
    ? mediaChannels.value.find(item => item.id === editingId) || null
    : mediaChannels.value.find(sameVendor) || null
  const channel: MediaChannel = {
    id,
    name: draft.name.trim() || (draft.transport === 'mcp' ? server?.name || 'MCP 通道' : definition?.name || '媒体通道'),
    transport: draft.transport,
    vendor: draft.transport === 'mcp' ? null : draft.vendor,
    mcpServerId,
    kinds: [...draft.kinds],
    enabled: existing?.enabled ?? true,
    tools: draft.transport === 'mcp' ? Object.fromEntries(draft.kinds.map(kind => [kind, String(draft.tools[kind] || '').trim()]).filter(([, tool]) => tool)) : {},
    statusTool: draft.transport === 'mcp' && draft.statusTool.trim() ? draft.statusTool.trim() : null,
    taskIdField: draft.transport === 'mcp' && draft.taskIdField.trim() ? draft.taskIdField.trim() : null,
    protocol: draft.transport === 'mcp' ? draft.protocol : 'generic'
  }
  const replaceIndex = editingId
    ? mediaChannels.value.findIndex(item => item.id === editingId)
    : mediaChannels.value.findIndex(sameVendor)
  const remaining = mediaChannels.value.filter(item => item.id !== editingId && !sameVendor(item))
  const next = replaceIndex >= 0
    ? [...remaining.slice(0, replaceIndex), channel, ...remaining.slice(replaceIndex)]
    : [...remaining, channel]
  const nextPlatforms = channel.vendor
    ? platforms.value.map(item => item.id === channel.vendor
      ? { ...item, mode: channel.transport as 'api' | 'cli', enabled: channel.enabled, apiBaseUrl: draft.apiBaseUrl.trim(), cliCommand: draft.cliCommand.trim() }
      : item)
    : platforms.value
  try {
    await updateSettings(plainForIpc({ mediaChannels: next, platforms: nextPlatforms }))
    if (channel.vendor && draft.key.trim()) await api.platformsSetKey(channel.vendor, draft.key.trim())
    channelOpen.value = false
    await Promise.all([refreshPlatforms(), refreshMediaRoutes()])
  } catch (error) {
    notify({ title: '通道保存失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

async function setChannelEnabled(channel: MediaChannel, enabled: boolean): Promise<void> {
  const next = mediaChannels.value.map(item => item.id === channel.id ? { ...item, enabled } : item)
  const nextPlatforms = channel.vendor
    ? platforms.value.map(item => item.id === channel.vendor ? { ...item, enabled } : item)
    : platforms.value
  try {
    await updateSettings(plainForIpc({ mediaChannels: next, platforms: nextPlatforms }))
    await Promise.all([refreshPlatforms(), refreshMediaRoutes()])
  } catch (error) {
    notify({ title: '通道状态保存失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

async function removeChannel(channel: MediaChannel): Promise<void> {
  const next = mediaChannels.value.filter(item => item.id !== channel.id)
  const nextPlatforms = channel.vendor
    ? platforms.value.map(item => item.id === channel.vendor ? { ...item, enabled: false } : item)
    : platforms.value
  try {
    await updateSettings(plainForIpc({ mediaChannels: next, platforms: nextPlatforms }))
    channelOpen.value = false
    await Promise.all([refreshPlatforms(), refreshMediaRoutes()])
  } catch (error) {
    notify({ title: '通道移除失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

function onChannelProtocol(value: string): void {
  channelDraft.value.protocol = value === 'freevideo' || value === 'voicebox' ? value : 'generic'
}
function onChannelServer(value: string): void {
  channelDraft.value.mcpServerId = String(value)
}

async function connectDraftServer(): Promise<void> {
  const serverId = channelDraft.value.mcpServerId
  if (!serverId || channelLoading.value) return
  channelLoading.value = true
  try {
    await api.capabilitiesLoadMcp(serverId)
    await Promise.all([refreshCapabilities(), refreshMediaRoutes()])
  } catch (error) {
    notify({ title: '连接 MCP 服务器失败', message: ipcErrorMessage(error, '无法连接服务器'), kind: 'error' })
  } finally {
    channelLoading.value = false
  }
}

const removeChannelPending = ref<MediaChannel | null>(null)
function onChannelMenu(key: string, channel: MediaChannel): void {
  if (key === 'edit') openEditChannel(channel)
  if (key === 'remove') removeChannelPending.value = channel
}
async function confirmRemoveChannel(): Promise<void> {
  const channel = removeChannelPending.value
  if (!channel) return
  removeChannelPending.value = null
  await removeChannel(channel)
}

async function refreshMediaAll(): Promise<void> {
  await Promise.all([refreshMediaRoutes(), refreshCapabilities()])
}

async function refreshMediaRoutes(): Promise<void> {
  try {
    const result = await api.mediaRouteList()
    mediaRouteRows.value = Array.isArray(result?.routes) ? result.routes : []
    mediaDefaults.value = { ...{ image: null, video: null, audio: null }, ...(result?.defaults || {}) }
    mediaRouteError.value = ''
  } catch (error) {
    mediaRouteError.value = ipcErrorMessage(error, '生成通道读取失败')
  }
}

function mediaRows(kind: MediaKind): MediaRouteView[] {
  return mediaRouteRows.value.filter(route => route.kind === kind)
}

function mediaDefaultOptions(kind: MediaKind) {
  return [
    { value: '__auto__', label: '自动（选第一个可用）' },
    ...mediaRows(kind).map(route => ({ value: route.id, label: `${route.name} · ${route.sourceLabel}${route.available ? '' : '（不可用）'}`, disabled: false }))
  ]
}

async function setMediaDefault(kind: MediaKind, value: string): Promise<void> {
  try {
    await updateSettings(plainForIpc({ media: { ...mediaDefaults.value, [kind]: value === '__auto__' ? null : value } }))
    await refreshMediaRoutes()
  } catch (error) {
    notify({ title: '默认通道保存失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}


const modelOpen = ref(false)
const modelEditing = ref<string | null>(null)
function emptyModelDraft() {
  return {
    name: '', api: 'openai' as 'openai' | 'anthropic', baseUrl: '', model: '', contextWindow: 0, maxOutputTokens: 0, vision: false,
    mediaProtocol: 'openai' as AgentMediaProtocol,
    imageApi: 'dall-e' as AgentImageApi,
    outputs: { image: false, video: false, audio: false },
    thinking: { enabled: false, param: '', value: '', level: 'off' as AgentThinkingLevel },
    key: ''
  }
}
const modelDraft = ref(emptyModelDraft())
const MEDIA_PROTOCOL_OPTIONS: { value: AgentMediaProtocol; label: string }[] = [
  { value: 'openai', label: 'OpenAI 兼容' },
  { value: 'bailian', label: '百炼' },
  { value: 'kling', label: '可灵' },
  { value: 'minimax', label: '海螺' },
  { value: 'jimeng', label: '即梦' },
  { value: 'vidu', label: 'Vidu' }
]
const removeModelPending = ref<string | null>(null)
const modelCheckBusy = ref(false)
const modelCheckText = ref('')
const CONTEXT_OPTIONS = [0, 32000, 64000, 128000, 256000, 512000, 1000000]
const OUTPUT_OPTIONS = [0, 4096, 8192, 16384, 32768, 65536, 131072]
const THINKING_LEVEL_OPTIONS: { value: AgentThinkingLevel; label: string }[] = [
  { value: 'off', label: '关闭' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
  { value: 'max', label: '极高' },
  { value: 'custom', label: '自定义参数' }
]
const THINKING_PARAM_OPTIONS = [
  { value: 'enable_thinking', label: 'enable_thinking（开关）' },
  { value: 'reasoning_effort', label: 'reasoning_effort（挡位）' },
  { value: 'thinking', label: 'thinking（结构化）' }
]
const THINKING_VALUE_OPTIONS: Record<string, { value: string; label: string }[]> = {
  enable_thinking: [{ value: 'true', label: 'true（开启）' }, { value: 'false', label: 'false（关闭）' }],
  reasoning_effort: [{ value: 'low', label: 'low' }, { value: 'medium', label: 'medium' }, { value: 'high', label: 'high' }],
  thinking: [
    { value: '{"type":"enabled","budget_tokens":2048}', label: 'enabled · 预算 2048' },
    { value: '{"type":"enabled","budget_tokens":4096}', label: 'enabled · 预算 4096' },
    { value: '{"type":"disabled"}', label: 'disabled' }
  ]
}
const thinkingParamOptions = computed(() => {
  const current = modelDraft.value.thinking.param
  const options = [...THINKING_PARAM_OPTIONS]
  if (current && !options.some(item => item.value === current)) options.push({ value: current, label: `自定义（${current}）` })
  return options
})
const thinkingValueOptions = computed(() => {
  const param = modelDraft.value.thinking.param
  const options = THINKING_VALUE_OPTIONS[param] || []
  const current = modelDraft.value.thinking.value
  if (current && !options.some(item => item.value === current)) return [...options, { value: current, label: `自定义（${current}）` }]
  return options
})
function onThinkingParam(value: string): void {
  const param = String(value)
  modelDraft.value.thinking.param = param
  modelDraft.value.thinking.value = (THINKING_VALUE_OPTIONS[param] || [])[0]?.value || ''
}
function onThinkingLevel(value: string): void {
  const level = value as AgentThinkingLevel
  modelDraft.value.thinking.level = level
  modelDraft.value.thinking.enabled = level !== 'off'
  if (level === 'custom' && !modelDraft.value.thinking.param) onThinkingParam('enable_thinking')
}

function compactTokens(value: number, binary = false): string {
  if (!value) return '默认'
  const base = binary ? 1024 : 1000
  if (value >= base * 1000) return `${(value / (base * 1000)).toFixed(1).replace(/\.0$/, '')}M`
  if (value >= base) return `${(value / base).toFixed(1).replace(/\.0$/, '')}K`
  return String(value)
}

function contextOptionLabel(value: number): string {
  return value ? compactTokens(value) : '使用默认值（128K）'
}

function outputOptionLabel(value: number): string {
  return value ? compactTokens(value, true) : '使用默认值（16K）'
}

const contextWindowOptions = computed(() => {
  const values = CONTEXT_OPTIONS.includes(modelDraft.value.contextWindow) ? CONTEXT_OPTIONS : [...CONTEXT_OPTIONS, modelDraft.value.contextWindow]
  return values.map(value => ({ value, label: contextOptionLabel(value) }))
})
const outputOptions = computed(() => {
  const values = OUTPUT_OPTIONS.includes(modelDraft.value.maxOutputTokens) ? OUTPUT_OPTIONS : [...OUTPUT_OPTIONS, modelDraft.value.maxOutputTokens]
  return values.map(value => ({ value, label: outputOptionLabel(value) }))
})
function modelWindowLabel(model: AgentModelConfig): string {
  return model.contextWindow ? compactTokens(model.contextWindow) : '默认 128K'
}
function modelOutputLabel(model: AgentModelConfig): string {
  return model.maxOutputTokens ? compactTokens(model.maxOutputTokens, true) : '默认 16K'
}
function modelMediaLabel(model: AgentModelConfig): string {
  const outputs = model.outputs || { image: false, video: false, audio: false }
  const parts = [outputs.image ? '生图' : '', outputs.video ? '视频' : '', outputs.audio ? '配音' : ''].filter(Boolean)
  const level = model.thinking?.level || thinkingLevelFromLegacy(model.thinking)
  const levelLabel = level === 'low' ? '低' : level === 'medium' ? '中' : level === 'high' ? '高' : level === 'max' ? '极高' : ''
  const thinking = level !== 'off' ? ` · 思考${levelLabel ? `（${levelLabel}）` : ''}` : ''
  return parts.length ? ` · ${parts.join('/')}${thinking}` : thinking
}
function draftContextWindow(model: AgentModelConfig): number {
  if (!model.contextWindow) return 0
  if (model.contextWindow === 128000) return 0
  return model.contextWindow
}
function draftOutputTokens(model: AgentModelConfig): number {
  return model.maxOutputTokens === 4096 ? 0 : model.maxOutputTokens
}
const modelKeySet = (model: AgentModelConfig) => !!model.keyCipher

function patchAgent(patch: Record<string, unknown>): Promise<void> {
  return updateSettings(plainForIpc({ agent: { ...agentSettings.value, ...patch } }))
}

function openNewModel(): void {
  modelEditing.value = null
  modelDraft.value = emptyModelDraft()
  modelCheckText.value = ''
  modelOpen.value = true
}

function openEditModel(model: AgentModelConfig): void {
  modelEditing.value = model.id
  modelDraft.value = {
    name: model.name, api: model.api, baseUrl: model.baseUrl, model: model.model,
    contextWindow: draftContextWindow(model), maxOutputTokens: draftOutputTokens(model), vision: model.vision,
    mediaProtocol: model.mediaProtocol || 'openai',
    imageApi: model.imageApi || 'dall-e',
    outputs: { image: !!model.outputs?.image, video: !!model.outputs?.video, audio: !!model.outputs?.audio },
    thinking: {
      enabled: !!model.thinking?.enabled,
      param: model.thinking?.param || '',
      value: model.thinking?.value || '',
      level: model.thinking?.level || thinkingLevelFromLegacy(model.thinking)
    },
    key: ''
  }
  modelCheckText.value = ''
  modelOpen.value = true
}

async function saveModel(): Promise<void> {
  const draft = modelDraft.value
  if (!draft.name.trim() || !draft.model.trim() || !draft.baseUrl.trim()) {
    notify({ title: '模型信息不完整', message: '显示名称、模型 ID 与接口地址必填。', kind: 'warning' })
    return
  }
  const id = modelEditing.value || `model-${Date.now()}`
  const existing = agentModels.value.find(item => item.id === id)
  const item: AgentModelConfig = {
    id, name: draft.name.trim(), api: draft.api,
    baseUrl: draft.baseUrl.trim(),
    model: draft.model.trim(),
    keyCipher: existing?.keyCipher || null,
    contextWindow: draft.contextWindow ? Math.max(2048, Math.min(1_000_000, Number(draft.contextWindow))) : 0,
    maxOutputTokens: draft.maxOutputTokens ? Math.max(256, Math.min(131072, Number(draft.maxOutputTokens))) : 0,
    vision: draft.vision,
    mediaProtocol: draft.mediaProtocol,
    imageApi: draft.imageApi,
    outputs: { image: !!draft.outputs.image, video: !!draft.outputs.video, audio: !!draft.outputs.audio },
    thinking: {
      enabled: draft.thinking.level !== 'off',
      level: draft.thinking.level,
      param: draft.thinking.level === 'custom' ? draft.thinking.param.trim() : '',
      value: draft.thinking.level === 'custom' ? draft.thinking.value.trim() : ''
    },
    enabled: existing ? existing.enabled !== false : true
  }
  const models = agentModels.value.some(model => model.id === id)
    ? agentModels.value.map(model => model.id === id ? item : model)
    : [...agentModels.value, item]
  const active = activeModelId.value || id
  try {
    await updateSettings(plainForIpc({ agent: { ...agentSettings.value, models, activeModelId: active } }))
    if (draft.key.trim()) {
      await api.agentSetKey(id, draft.key.trim())
    }
    {
      modelCheckBusy.value = true
      modelCheckText.value = '正在校验连接…'
      try {
        const result = await api.agentTest(id)
        modelCheckText.value = `校验通过 · ${result.provider} / ${result.model}`
      } catch (error: any) {
        modelCheckText.value = ipcErrorMessage(error, '连接校验失败')
        notify({ title: '模型校验失败', message: modelCheckText.value, kind: 'error' })
        return
      } finally {
        modelCheckBusy.value = false
      }
    }
    notify({ title: '模型已保存', message: draft.key.trim() ? '密钥已用系统加密保存，不会回显。' : undefined, kind: 'success', toast: '模型已保存', surface: 'toast' })
    modelOpen.value = false
  } catch (error: any) {
    notify({ title: '模型保存失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function setActiveModel(modelId: string): Promise<void> {
  if (activeModelId.value === modelId) return
  const target = agentModels.value.find(model => model.id === modelId)
  if (!target || target.enabled === false) return
  try {
    await updateSettings(plainForIpc({ agent: { ...agentSettings.value, activeModelId: modelId } }))
  } catch (error: any) {
    notify({ title: '模型切换失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function toggleModel(model: AgentModelConfig): Promise<void> {
  const enabled = model.enabled === false
  const models = agentModels.value.map(item => item.id === model.id ? { ...item, enabled } : item)
  let active = activeModelId.value || ''
  if (!enabled && active === model.id) active = models.find(item => item.enabled)?.id || ''
  if (enabled && !active) active = model.id
  try {
    await updateSettings(plainForIpc({ agent: { ...agentSettings.value, models, activeModelId: active } }))
  } catch (error: any) {
    notify({ title: '模型启用失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function clearModelKey(model: AgentModelConfig): Promise<void> {
  try {
    await api.agentClearKey(model.id)
    notify({ title: '模型密钥已清除', kind: 'warning', toast: '密钥已清除' })
  } catch (error: any) {
    notify({ title: '密钥清除失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function clearEditingKey(): Promise<void> {
  const model = agentModels.value.find(item => item.id === modelEditing.value)
  if (model) await clearModelKey(model)
}

async function removeModel(model: AgentModelConfig): Promise<void> {
  if (removeModelPending.value !== model.id) {
    removeModelPending.value = model.id
    notify({ title: '再次点击删除模型', message: `将移除「${model.name}」及其本机密钥。`, kind: 'warning', toast: '再点一次确认删除' })
    return
  }
  try {
    const models = agentModels.value.filter(item => item.id !== model.id)
    const active = activeModelId.value === model.id ? (models.find(item => item.enabled)?.id || '') : activeModelId.value
    await updateSettings(plainForIpc({ agent: { ...agentSettings.value, models, activeModelId: active } }))
    removeModelPending.value = null
    notify({ title: '模型已删除', kind: 'success', toast: '模型已删除', surface: 'toast' })
  } catch (error: any) {
    notify({ title: '模型删除失败', message: error?.message || '未知错误', kind: 'error' })
  }
}


function go(k: Section): void { section.value = k }

const tagGroups = computed(() => state.filters.filter(f => f.kind === 'tag'))
const requiredSet = computed(() => new Set(state.settings.requiredGroups || []))
const requiredCount = computed(() => tagGroups.value.filter(g => requiredSet.value.has(g.key)).length)
const thresholdPct = computed(() => Math.round((state.settings.tagThreshold ?? 0.6) * 100))
function toggleRequired(key: string, checked: boolean): void {
  const set = new Set(state.settings.requiredGroups || [])
  if (checked) set.add(key); else set.delete(key)
  void updateSettings({ requiredGroups: [...set] })
}
function setAllRequired(checked: boolean): void {
  void updateSettings({ requiredGroups: checked ? tagGroups.value.map(g => g.key) : [] })
}
function setThreshold(v: string): void {
  const n = Math.max(0, Math.min(1, Number(v)))
  if (Number.isFinite(n)) void updateSettings({ tagThreshold: Math.round(n * 100) / 100 })
}
const notificationPrefs = computed<NotificationPrefs>(() => state.settings.notifications || DEFAULT_NOTIFICATION_PREFS)
function setNotifications(patch: Partial<NotificationPrefs>): void {
  void updateSettings({ notifications: { ...notificationPrefs.value, ...patch } })
}
function setCompatibilityRender(value: boolean): void {
  void updateSettings({ compatibilityRender: value })
}

const comfy = ref<any>(null)
const comfyLoading = ref(false)
const comfyState = computed(() => {
  if (!comfy.value) return '尚未检测'
  if (comfy.value.reachable) return `已连接 ${comfy.value.version || ''}${comfy.value.managed ? ' · 应用启动' : ''}`
  if (state.settings.comfyAutoDetect === false && !state.settings.comfyDir) return '未配置 · 自动检测已关闭'
  if (!comfy.value.autoStart) return '未运行 · 自动启动已关闭'
  if (comfy.value.startable) return '未运行 · 生成时自动启动'
  return '未运行 · 未找到可启动的 ComfyUI/Python'
})
const comfyProfile = computed(() => {
  const p = comfy.value?.profile
  if (!p) return ''
  if (p.available) return `${p.name}`
  return p.reason || '档案不可用'
})
const qwen = computed<any>(() => comfy.value?.registry || null)
const qwenFiles = computed<any[]>(() => qwen.value?.files || [])
async function refreshComfy(force = false): Promise<void> {
  comfyLoading.value = true
  try { comfy.value = await api.generationStatus(force) } catch (e: any) {
    notify({ title: '后端检测失败', message: e?.message || '未知错误', kind: 'error' })
  } finally { comfyLoading.value = false }
}
async function pickComfy(): Promise<void> {
  try { const s = await api.pickComfyDir(); if (s) comfy.value = s } catch (e: any) { notify({ title: '更改 ComfyUI 失败', message: e?.message || '未知错误', kind: 'error' }) }
}

async function pickComfyPython(): Promise<void> {
  try { const s = await api.pickComfyPython(); if (s) comfy.value = s } catch (e: any) { notify({ title: '更改 Python 失败', message: e?.message || '未知错误', kind: 'error' }) }
}

async function pickQwenDir(): Promise<void> {
  try {
    const r = await api.pickQwenDir()
    if (r) {
      notify({ title: r.available ? 'Qwen 模型已登记' : 'Qwen 模型不完整', message: r.available ? '生成时应用会把路径写入 ComfyUI 配置' : (r.reason || '请检查目录结构'), kind: r.available ? 'success' : 'warning' })
      await refreshComfy(true)
    }
  } catch (e: any) { notify({ title: '更改 Qwen 目录失败', message: e?.message || '未知错误', kind: 'error' }) }
}



const ffmpegActive = computed(() => state.components?.active.ffmpeg || '')
const validFfmpeg = computed(() => (state.components?.ffmpeg || []).filter(c => c.valid))
const engineDirDisplay = computed(() => state.components?.engineDir || state.settings.engineDir || '检测中…')
const invalidComponents = computed(() => (state.components?.ffmpeg || []).filter(c => !c.valid))
const showUnavailable = ref(false)
const activeChips = computed(() => {
  const r = state.components
  if (!r) return []
  const ff = r.ffmpeg.find(c => String(c.detail.ffmpeg) === r.active.ffmpeg)
  return [{ k: '媒体', v: ff ? '就绪 · ' + (ff.version || 'FFmpeg') : '未就绪' }]
})
function sourceLabel(c: { source: string }): string {
  return c.source === 'managed' ? '应用托管' : c.source === 'system' ? '系统已有' : c.source === 'external' ? '外部服务' : '自定义'
}
function matchedComponent(id: string): DetectedComponent | null {
  const r = state.components
  if (!r) return null
  if (id === 'ffmpeg') return r.ffmpeg.find(c => c.valid) || null
  return null
}
const runtimeDownloads = computed(() => state.downloads.filter(d => d.id === 'ffmpeg').map(d => {
  const by = matchedComponent(d.id)
  return { ...d, installed: !!by || d.status === 'done', by }
}))
function dlBusy(d: { status: string }): boolean {
  return d.status === 'downloading' || d.status === 'verifying' || d.status === 'installing'
}
function dlStatus(d: { status: string }): string {
  return d.status === 'error' ? '失败' : d.status === 'downloading' ? '下载中' : d.status === 'verifying' ? '校验中' : d.status === 'installing' ? '安装中' : '未安装'
}
function dlSizeText(d: { status: string; received: number; total: number }): string {
  return d.status === 'idle' || d.status === 'error' ? fmtBytes(d.total) : `${fmtBytes(d.received)} / ${fmtBytes(d.total)}`
}
function pct(received: number, total: number): number {
  return total ? Math.max(0, Math.min(100, (received / total) * 100)) : 0
}
function fmtBytes(n: number | null | undefined): string {
  if (!n) return '—'
  if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB'
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB'
  return Math.round(n / 1024) + ' KB'
}
async function useFfmpeg(path: string): Promise<void> { await api.selectComponent({ ffmpegPath: path }); await loadComponents() }
async function downloadRuntime(id: string): Promise<void> {
  await downloadComponent(id)
}
async function pickDir(kind: 'engine' | 'extra'): Promise<void> {
  await api.pickComponentDir(kind)
  await loadComponents()
}
async function cancel(id: string): Promise<void> {
  await api.cancelDownload(id)
  await refreshDownloads()
}
const selfChecks = ref<{ id: string; label: string; level: 'ok' | 'warn' | 'fail' | 'unknown'; detail: string }[]>([])
const selfChecking = ref(false)
const selfCheckedAt = ref('')
function checkText(level: string): string {
  return level === 'ok' ? '通过' : level === 'warn' ? '提醒' : level === 'fail' ? '失败' : '未检测'
}
function checkClass(level: string): string {
  return level === 'ok' ? 'on' : level === 'warn' ? 'warn' : level === 'fail' ? 'fail' : ''
}
async function runSelfCheck(): Promise<void> {
  if (selfChecking.value) return
  selfChecking.value = true
  try {
    const r = await api.selfCheck()
    selfChecks.value = Array.isArray(r?.items) ? r.items : []
    selfCheckedAt.value = r?.checkedAt || new Date().toISOString()
    await refreshComfy(true)
    await loadComponents()
  } catch (e: any) {
    notify({ title: '环境自检失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    selfChecking.value = false
  }
}

const individual = ref<{ name: string; path: string } | null>(null)


function onModelMenu(key: string, model: AgentModelConfig): void {
  if (key === 'edit') openEditModel(model)
  else if (key === 'default') setActiveModel(model.id)
  else if (key === 'remove') removeModel(model)
}

type McpDraft = {
  id: string
  name: string
  transport: 'stdio' | 'http' | 'sse'
  command: string
  argsText: string
  cwd: string
  url: string
  authMode: 'none' | 'oauth'
  oauthScopes: string
  envText: string
  headersText: string
  timeoutMs: number
  enabled: boolean
  idleMinutes: number
  pinned: boolean
  allowWrite: boolean
  allowDestructive: boolean
  confirmWrite: boolean
}
const capList = ref<CapabilityList | null>(null)
const builtinDrawer = ref(false)
const builtinKeyword = ref('')
const builtinPermissionText: Record<string, string> = { read: '读', write: '写', destructive: '破坏性', async: '异步' }
const builtinToolRows = computed(() => {
  const q = builtinKeyword.value.trim().toLowerCase()
  return (capList.value?.builtinTools || []).filter(tool => !q || tool.name.toLowerCase().includes(q) || tool.description.toLowerCase().includes(q))
})
function openBuiltinTools(): void { builtinKeyword.value = ''; builtinDrawer.value = true }
const capBusy = ref('')
const capError = ref('')
const scanOpen = ref(false)
const scanResult = ref<CapabilityScanResult | null>(null)
const scanSelected = ref<Record<string, boolean>>({})
const mcpOpen = ref(false)
const mcpEditingId = ref<string | null>(null)
const mcpDraft = ref<McpDraft>({ id: '', name: '', transport: 'stdio', command: '', argsText: '', cwd: '', url: '', authMode: 'none', oauthScopes: '', envText: '', headersText: '', timeoutMs: 60000, enabled: true, idleMinutes: 10, pinned: false, allowWrite: false, allowDestructive: false, confirmWrite: true })
const oauthBusy = ref(false)
const oauthState = ref<{ status: string; error: string | null; authorized: boolean } | null>(null)
const capConfirm = ref<{ title: string; message: string; action: 'mcp' | 'skill'; id: string } | null>(null)
const skillViewerSkill = ref<SkillView | null>(null)
const toolDrawer = ref<{ id: string; name: string; tools: McpToolView[]; pick: Record<string, boolean>; keyword: string; loading: boolean; error: string } | null>(null)

function emptyMcpDraft(): McpDraft {
  return { id: '', name: '', transport: 'stdio', command: '', argsText: '', cwd: '', url: '', authMode: 'none', oauthScopes: '', envText: '', headersText: '', timeoutMs: 60000, enabled: true, idleMinutes: 10, pinned: false, allowWrite: false, allowDestructive: false, confirmWrite: true }
}

async function refreshCapabilities(): Promise<void> {
  try { capList.value = await api.capabilitiesList() } catch (error) { capError.value = ipcErrorMessage(error, '能力列表读取失败') }
}

const toolApprovals = ref<any[]>([])
async function refreshToolApprovals(): Promise<void> {
  try { toolApprovals.value = await api.capabilitiesToolApprovals() } catch {}
}
async function revokeToolApproval(id: number): Promise<void> {
  try {
    toolApprovals.value = await api.capabilitiesClearToolApproval(id)
    notify({ title: '已撤销授权', kind: 'success', surface: 'toast' })
  } catch (error: any) {
    notify({ title: '撤销失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

function scanKey(kind: 'mcp' | 'skill', id: string): string { return kind + ':' + id }

async function openScan(): Promise<void> {
  capBusy.value = 'scan'
  capError.value = ''
  try {
    scanResult.value = await api.capabilitiesScan()
    scanSelected.value = {}
    scanOpen.value = true
  } catch (error) {
    capError.value = ipcErrorMessage(error, '扫描失败')
    notify({ title: '扫描失败', message: capError.value, kind: 'error' })
  } finally { capBusy.value = '' }
}

const builtinSkills = computed(() => (capList.value?.skills || []).filter(skill => skill.source === 'builtin'))
const externalSkills = computed(() => (capList.value?.skills || []).filter(skill => skill.source !== 'builtin'))
const loadedCapCount = computed(() => (capList.value?.mcpServers.filter(server => server.running).length ?? 0) + (capList.value?.skills.filter(skill => skill.loaded).length ?? 0))
const capQuery = ref('')
const capSource = ref<'all' | 'builtin' | 'mcp' | 'skill'>('all')
const capFiltering = computed(() => section.value === 'capabilities')
const capMatches = (...texts: (string | null | undefined)[]): boolean => {
  const needle = capQuery.value.trim().toLowerCase()
  return !needle || texts.some(text => String(text || '').toLowerCase().includes(needle))
}
const capShowBuiltin = computed(() => capFiltering.value && capSource.value !== 'mcp' && capSource.value !== 'skill' && capMatches('应用工具', '项目、素材、角色与生成任务'))
const capShowMcpSection = computed(() => capSource.value === 'all' || capSource.value === 'mcp')
const capShowSkillSection = computed(() => capSource.value !== 'mcp')
const capMcpRows = computed(() => {
  const rows = capList.value?.mcpServers || []
  return capFiltering.value ? rows.filter(server => capMatches(server.name, server.transport, server.sourcePath)) : rows
})
const capSkillRows = computed(() => {
  const rows = capList.value?.skills || []
  if (!capFiltering.value) return rows
  return rows.filter(skill => {
    if (capSource.value === 'builtin' && skill.source !== 'builtin') return false
    if (capSource.value === 'skill' && skill.source === 'builtin') return false
    return capMatches(skill.name, skill.description, skill.dir)
  })
})
const capNoResults = computed(() =>
  capFiltering.value
  && (capQuery.value.trim() !== '' || capSource.value !== 'all')
  && !capShowBuiltin.value
  && !(capShowMcpSection.value && capMcpRows.value.length)
  && !(capShowSkillSection.value && capSkillRows.value.length)
)
const capHasFilter = computed(() => capQuery.value.trim() !== '' || capSource.value !== 'all')

const selectedScanCount = computed(() => {
  const result = scanResult.value
  if (!result) return 0
  return [...result.mcp.map(item => scanKey('mcp', item.id)), ...result.skills.map(item => scanKey('skill', item.id))]
    .filter(key => scanSelected.value[key]).length
})
const selectableScanKeys = computed(() => {
  const result = scanResult.value
  if (!result) return [] as string[]
  const installedMcp = new Set((capList.value?.mcpServers || []).map(item => item.name))
  const installedSkill = new Set((capList.value?.skills || []).map(item => item.dir))
  return [
    ...result.mcp.filter(item => !installedMcp.has(item.name)).map(item => scanKey('mcp', item.id)),
    ...result.skills.filter(item => !installedSkill.has(item.dir)).map(item => scanKey('skill', item.id))
  ]
})
function toggleAllScan(): void {
  const next = { ...scanSelected.value }
  const all = selectableScanKeys.value.every(key => next[key])
  for (const key of selectableScanKeys.value) next[key] = !all
  scanSelected.value = next
}

function toggleScan(key: string): void { scanSelected.value = { ...scanSelected.value, [key]: !scanSelected.value[key] } }

async function installScan(): Promise<void> {
  if (!scanResult.value) return
  const mcp = scanResult.value.mcp.filter(item => scanSelected.value[scanKey('mcp', item.id)])
  const skills = scanResult.value.skills.filter(item => scanSelected.value[scanKey('skill', item.id)])
  if (!mcp.length && !skills.length) return
  capBusy.value = 'install'
  try {
    if (mcp.length) await api.capabilitiesInstallMcp(mcp)
    if (skills.length) await api.capabilitiesInstallSkills(skills)
    await refreshCapabilities()
    scanOpen.value = false
    notify({ title: '已导入能力', message: `MCP ${mcp.length} 个，技能 ${skills.length} 个；默认停用。`, kind: 'success', surface: 'toast' })
  } catch (error) {
    notify({ title: '导入失败', message: ipcErrorMessage(error, '无法导入能力'), kind: 'error' })
  } finally { capBusy.value = '' }
}

function mcpStatus(server: McpServerView): { cls: string; text: string } {
  if (!server.enabled) return { cls: 'off', text: '已停用' }
  if (server.error) return { cls: 'bad', text: '启动失败' }
  if (server.running) return { cls: 'ok', text: '运行中' }
  return { cls: 'idle', text: '待调用' }
}

function toolCountText(server: McpServerView): string {
  if (!server.enabledTools) return server.tools.length + ' 个工具'
  if (!server.tools.length) return server.enabledTools.length + ' 个已选工具'
  const available = new Set(server.tools.map(tool => tool.name))
  return server.enabledTools.filter(name => available.has(name)).length + '/' + server.tools.length + ' 个工具'
}

const toolPermissionText: Record<McpToolView['permission'], string> = { read: '读', write: '写', destructive: '破坏性', unknown: '未标注' }

const toolFiltered = computed(() => {
  const dialog = toolDrawer.value
  if (!dialog) return [] as McpToolView[]
  const q = dialog.keyword.trim().toLowerCase()
  return dialog.tools.filter(tool => !q || tool.name.toLowerCase().includes(q) || tool.description.toLowerCase().includes(q))
})
const toolPickedCount = computed(() => {
  const dialog = toolDrawer.value
  return dialog ? dialog.tools.filter(tool => dialog.pick[tool.name]).length : 0
})

function setAllTools(value: boolean): void {
  const dialog = toolDrawer.value
  if (!dialog) return
  const pick = { ...dialog.pick }
  for (const tool of dialog.tools) pick[tool.name] = value
  toolDrawer.value = { ...dialog, pick }
}

async function openMcpTools(server: McpServerView): Promise<void> {
  if (!server.enabled) {
    toolDrawer.value = { id: server.id, name: server.name, tools: [], pick: {}, keyword: '', loading: false, error: '服务器已停用；启用后可读取工具并选择范围。' }
    return
  }
  toolDrawer.value = { id: server.id, name: server.name, tools: [], pick: {}, keyword: '', loading: true, error: '' }
  capBusy.value = 'mcp:' + server.id
  try {
    const view: McpServerView = server.running ? server : await api.capabilitiesLoadMcp(server.id)
    if (!server.running) await refreshCapabilities()
    if (toolDrawer.value?.id !== server.id) return
    const pick: Record<string, boolean> = {}
    for (const tool of view.tools) pick[tool.name] = !view.enabledTools || view.enabledTools.includes(tool.name)
    toolDrawer.value = { ...toolDrawer.value, tools: view.tools, pick, loading: false }
  } catch (error) {
    const message = ipcErrorMessage(error, '无法读取工具列表')
    if (toolDrawer.value?.id !== server.id) return
    toolDrawer.value = { ...toolDrawer.value, loading: false, error: message }
    notify({ title: '工具读取失败', message, kind: 'error' })
  } finally {
    if (capBusy.value === 'mcp:' + server.id) capBusy.value = ''
  }
}

async function saveMcpTools(): Promise<void> {
  const dialog = toolDrawer.value
  if (!dialog || dialog.loading || dialog.error || !dialog.tools.length) return
  const names = dialog.tools.map(tool => tool.name)
  const chosen = names.filter(name => dialog.pick[name])
  const enabledTools = chosen.length === names.length ? null : chosen
  try {
    await api.capabilitiesUpdateMcp(dialog.id, { enabledTools })
    await refreshCapabilities()
    toolDrawer.value = null
    notify({ title: '工具范围已保存', message: enabledTools === null ? '全部工具可用。' : `仅启用 ${enabledTools.length} / ${names.length} 个工具。`, kind: 'success', surface: 'toast' })
  } catch (error) {
    notify({ title: '保存失败', message: ipcErrorMessage(error, '无法保存工具范围'), kind: 'error' })
  }
}

function skillStatus(skill: SkillView): { cls: string; text: string } {
  if (!skill.enabled) return { cls: 'off', text: '已停用' }
  if (skill.loaded) return { cls: 'ok', text: '已加载' }
  if (skill.source === 'builtin') return { cls: 'ok', text: '已启用' }
  return { cls: 'idle', text: '未加载' }
}

async function loadMcp(server: McpServerView): Promise<void> {
  capBusy.value = 'mcp:' + server.id
  try { await api.capabilitiesLoadMcp(server.id); await refreshCapabilities() }
  catch (error) { notify({ title: 'MCP 启动失败', message: ipcErrorMessage(error, '无法启动 MCP 服务器'), kind: 'error' }) }
  finally { capBusy.value = '' }
}

async function unloadMcp(server: McpServerView): Promise<void> {
  capBusy.value = 'mcp:' + server.id
  try { await api.capabilitiesUnloadMcp(server.id); await refreshCapabilities() }
  finally { capBusy.value = '' }
}

async function toggleMcp(server: McpServerView): Promise<void> {
  try {
    if (server.enabled) {
      await api.capabilitiesUnloadMcp(server.id).catch(() => false)
      await api.capabilitiesUpdateMcp(server.id, { enabled: false })
      await refreshCapabilities()
      notify({ title: '已停用', message: '进程已停止；重新启用时会直接启动。', kind: 'info' })
    } else {
      await api.capabilitiesUpdateMcp(server.id, { enabled: true })
      await refreshCapabilities()
      await loadMcp(server)
    }
  } catch (error) { notify({ title: 'MCP 更新失败', message: ipcErrorMessage(error, '无法更新 MCP 服务器'), kind: 'error' }) }
}

function openMcp(server?: McpServerView): void {
  const next = server ? {
    id: server.id, name: server.name, transport: server.transport, command: server.command || '',
    argsText: server.args.join('\n'), cwd: server.cwd || '', url: server.url || '',
    envText: Object.entries(server.env).map(([k, v]) => k + '=' + v).join('\n'),
    enabled: server.enabled, idleMinutes: server.idleMinutes,
    pinned: server.pinned, allowWrite: server.allowWrite, allowDestructive: server.allowDestructive, confirmWrite: server.confirmWrite !== false
  } : emptyMcpDraft()
  mcpDraft.value = next
  mcpEditingId.value = server?.id || null
  mcpOpen.value = true
  oauthState.value = null
  if (server?.id && server.authMode === 'oauth') void refreshOAuth(server.id)
}

async function refreshOAuth(id = mcpEditingId.value): Promise<void> {
  if (!id) return
  try { oauthState.value = await api.capabilitiesOAuthStatus(id) } catch {}
}
function parseKeyValues(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const i = line.indexOf('=')
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return out
}
function parseHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const i = line.indexOf(':')
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return out
}
function validateMcp(): boolean {
  const d = mcpDraft.value
  if (!d.name.trim()) { notify({ title: '名称必填', message: '请填写服务器名称。', kind: 'warning' }); return false }
  if (d.transport === 'stdio' && !d.command.trim()) { notify({ title: '命令必填', message: 'stdio 需要启动命令。', kind: 'warning' }); return false }
  if (d.transport !== 'stdio' && !d.url.trim()) { notify({ title: 'URL 必填', message: 'HTTP/SSE 需要服务地址。', kind: 'warning' }); return false }
  return true
}
function mcpPayload(id: string) {
  const d = mcpDraft.value
  return {
    id,
    name: d.name.trim(),
    transport: d.transport,
    command: d.transport === 'stdio' ? d.command.trim() : null,
    args: d.transport === 'stdio' ? d.argsText.split(/\r?\n/).map(v => v.trim()).filter(Boolean) : [],
    cwd: d.cwd.trim() || null,
    env: parseKeyValues(d.envText),
    headers: parseHeaders(d.headersText),
    timeoutMs: Math.max(5000, Math.min(300000, Number(d.timeoutMs) || 60000)),
    url: d.transport === 'stdio' ? null : d.url.trim(),
    authMode: d.transport !== 'stdio' && d.authMode === 'oauth' ? 'oauth' : 'none',
    oauthScopes: d.oauthScopes.trim(),
    enabled: d.enabled,
    idleMinutes: Math.max(0, Math.min(120, Number(d.idleMinutes) || 0)),
    pinned: d.pinned, allowWrite: d.allowWrite, allowDestructive: d.allowDestructive, confirmWrite: d.confirmWrite,
    source: mcpEditingId.value ? 'manual' : 'scan',
    sourcePath: null
  }
}
async function persistMcp(): Promise<string> {
  const id = mcpEditingId.value || 'mcp-manual-' + Date.now()
  const payload = mcpPayload(id)
  if (mcpEditingId.value) {
    await api.capabilitiesUpdateMcp(id, payload)
  } else {
    await api.capabilitiesInstallMcp([payload])
    await api.capabilitiesUpdateMcp(id, { ...payload, enabled: true })
    mcpEditingId.value = id
  }
  await refreshCapabilities()
  return id
}
async function startOAuthFlow(): Promise<void> {
  if (!validateMcp()) return
  oauthBusy.value = true
  try {
    const id = await persistMcp()
    const res = await api.capabilitiesOAuthStart(id, true)
    notify({ title: '已打开授权页面', message: '请在浏览器完成授权；完成后返回应用启动服务器。', kind: 'info' })
    if (!res?.authUrl) await refreshOAuth(id)
    window.setTimeout(() => { void refreshOAuth(id) }, 1500)
  } catch (error) {
    notify({ title: 'OAuth 授权失败', message: ipcErrorMessage(error, '无法发起 OAuth 授权'), kind: 'error' })
  } finally { oauthBusy.value = false }
}
async function clearOAuthTokens(): Promise<void> {
  const id = mcpEditingId.value
  if (!id) return
  try {
    await api.capabilitiesOAuthClear(id)
    await refreshOAuth(id)
    notify({ title: '已清除授权', message: '下次启动服务器需要重新授权。', kind: 'info' })
  } catch (error) {
    notify({ title: '清除授权失败', message: ipcErrorMessage(error, '无法清除授权'), kind: 'error' })
  }
}
async function saveMcp(start = false): Promise<void> {
  if (!validateMcp()) return
  try {
    const id = await persistMcp()
    if (start) {
      const server = (capList.value?.mcpServers || []).find(item => item.id === id)
      if (server) await loadMcp(server)
    }
    mcpOpen.value = false
    notify({ title: 'MCP 已保存', message: start ? '已尝试启动，状态见列表。' : '可稍后在列表中启动。', kind: 'success', surface: 'toast' })
  } catch (error) {
    notify({ title: 'MCP 保存失败', message: ipcErrorMessage(error, '无法保存 MCP 服务器'), kind: 'error' })
  }
}

function askRemoveMcp(server: McpServerView): void { capConfirm.value = { title: '移除 MCP 服务器', message: `将从能力注册表移除「${server.name}」，配置记录会删除。`, action: 'mcp', id: server.id } }
function askRemoveSkill(skill: SkillView): void { capConfirm.value = { title: '移除技能', message: `将从能力注册表移除「${skill.name}」；不会删除磁盘目录。`, action: 'skill', id: skill.id } }

async function confirmRemove(): Promise<void> {
  const current = capConfirm.value
  if (!current) return
  capConfirm.value = null
  try {
    if (current.action === 'mcp') await api.capabilitiesRemoveMcp(current.id)
    else await api.capabilitiesRemoveSkill(current.id)
    await refreshCapabilities()
    notify({ title: '已移除', kind: 'success', surface: 'toast' })
  } catch (error) { notify({ title: '移除失败', message: ipcErrorMessage(error, '无法移除能力'), kind: 'error' }) }
}

async function toggleSkill(skill: SkillView): Promise<void> {
  try { await api.capabilitiesUpdateSkill(skill.id, { enabled: !skill.enabled, loaded: false }); await refreshCapabilities() }
  catch (error) { notify({ title: '技能更新失败', message: ipcErrorMessage(error, '无法更新技能'), kind: 'error' }) }
}

function openSkillPreview(skill: SkillView): void {
  skillViewerSkill.value = skill
}
function onSkillRowClick(event: MouseEvent, skill: SkillView): void {
  if ((event.target as HTMLElement | null)?.closest('button')) return
  openSkillPreview(skill)
}
function onMcpRowClick(event: MouseEvent, server: McpServerView): void {
  if ((event.target as HTMLElement | null)?.closest('button')) return
  void openMcpTools(server)
}

function onMcpMenu(key: string, server: McpServerView): void {
  if (key === 'edit') openMcp(server)
  else if (key === 'toggle') void toggleMcp(server)
  else if (key === 'remove') askRemoveMcp(server)
}

function onSkillMenu(key: string, skill: SkillView): void {
  if (key === 'view') openSkillPreview(skill)
  else if (key === 'toggle') void toggleSkill(skill)
  else if (key === 'remove' && skill.source !== 'builtin') askRemoveSkill(skill)
}
function skillMenuItems(skill: SkillView): { key: string; label: string; danger?: boolean }[] {
  const view = { key: 'view', label: '查看全文' }
  const toggle = { key: 'toggle', label: skill.enabled ? '停用' : '启用' }
  return skill.source === 'builtin' ? [view, toggle] : [view, toggle, { key: 'remove', label: '移除', danger: true }]
}

let capabilityMenuRow: HTMLElement | null = null
function onCapabilityMenuOpen(open: boolean): void {
  if (open) return
  window.setTimeout(() => {
    capabilityMenuRow?.focus?.()
    capabilityMenuRow = null
  }, 0)
}

function openCapabilityMenu(event: KeyboardEvent): void {
  capabilityMenuRow = event.currentTarget as HTMLElement
  const trigger = capabilityMenuRow?.querySelector('.cap-more') as HTMLElement | null
  trigger?.click()
}

async function loadSkill(skill: SkillView): Promise<void> {
  try { await api.capabilitiesLoadSkill(skill.id); await refreshCapabilities() }
  catch (error) { notify({ title: '技能加载失败', message: ipcErrorMessage(error, '无法加载技能'), kind: 'error' }) }
}

async function unloadSkill(skill: SkillView): Promise<void> {
  try { await api.capabilitiesUnloadSkill(skill.id); await refreshCapabilities() }
  catch (error) { notify({ title: '技能卸载失败', message: ipcErrorMessage(error, '无法卸载技能'), kind: 'error' }) }
}

onMounted(async () => {
  if (!state.components) void loadComponents()
  void refreshCapabilities()
  void refreshToolApprovals()
  void refreshDownloads()
  void refreshComfy()
  void refreshPlatforms()
  try { licenses.value = await api.licenseNotes() } catch {}
  try { individual.value = await api.individualStorage() } catch {}
})

const sbSettings = computed<StoryboardSettings>(() => state.settings.storyboard || DEFAULT_STORYBOARD_SETTINGS)
function patchStoryboard(patch: Partial<StoryboardSettings>): void {
  void updateSettings({ storyboard: { ...sbSettings.value, ...patch } })
}
const twSettings = computed<TaskWorkspaceSettings>(() => state.settings.taskWorkspace || DEFAULT_TASK_WORKSPACE_SETTINGS)
const twInfo = ref<TaskWorkspaceInfo | null>(null)
const twBusy = ref(false)
const twConfirmAll = ref(false)

function midPath(value: string, head = 20, tail = 28): string {
  const text = String(value || '')
  return text.length <= head + tail + 1 ? text : `${text.slice(0, head)}…${text.slice(-tail)}`
}
function fmtWorkspaceSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
async function refreshTaskWorkspace(): Promise<void> {
  try { twInfo.value = await api.taskWorkspaceInfo() }
  catch (error) { notify({ title: '读取任务工作区失败', message: ipcErrorMessage(error, '无法读取任务工作区'), kind: 'error' }) }
}
async function patchTaskWorkspace(patch: Partial<TaskWorkspaceSettings>): Promise<void> {
  try {
    await updateSettings({ taskWorkspace: { ...twSettings.value, ...patch } })
    await refreshTaskWorkspace()
  } catch (error) { notify({ title: '保存失败', message: ipcErrorMessage(error, '无法保存任务工作区设置'), kind: 'error' }) }
}
async function pickWorkspaceRoot(): Promise<void> {
  const dir = await api.taskWorkspacePickRoot()
  if (dir) await patchTaskWorkspace({ root: dir })
}
async function addReadDir(): Promise<void> {
  const dir = await api.taskWorkspacePickReadDir()
  if (!dir) return
  if (twSettings.value.readDirs.includes(dir)) { notify({ title: '该目录已在授权列表', kind: 'info' }); return }
  await patchTaskWorkspace({ readDirs: [...twSettings.value.readDirs, dir] })
}
function removeReadDir(dir: string): void {
  void patchTaskWorkspace({ readDirs: twSettings.value.readDirs.filter(item => item !== dir) })
}
async function cleanupWorkspaces(scope: 'expired' | 'all'): Promise<void> {
  twBusy.value = true
  try {
    const result = await api.taskWorkspaceCleanup(scope)
    await refreshTaskWorkspace()
    notify({
      title: scope === 'all' ? '已清理全部工作区' : '已清理过期工作区',
      message: `删除 ${result.removed} 个，释放 ${fmtWorkspaceSize(result.freedBytes)}。`,
      kind: 'success',
      surface: 'toast'
    })
  } catch (error) { notify({ title: '清理失败', message: ipcErrorMessage(error, '无法清理任务工作区'), kind: 'error' }) }
  finally { twBusy.value = false }
}
async function confirmCleanupAll(): Promise<void> {
  twConfirmAll.value = false
  await cleanupWorkspaces('all')
}
async function openWorkspaceRoot(): Promise<void> {
  try { await api.taskWorkspaceOpen() }
  catch (error) { notify({ title: '无法打开目录', message: ipcErrorMessage(error, '无法打开任务工作区目录'), kind: 'error' }) }
}
async function openLogs(): Promise<void> {
  try { await api.logOpen() }
  catch (error) { notify({ title: '无法打开日志目录', message: ipcErrorMessage(error, '无法打开日志目录'), kind: 'error' }) }
}

const backups = ref<DbBackupEntry[]>([])
const backupOpen = ref(false)
const backupPick = ref('')
const backupConfirm = ref(false)
const backupBusy = ref(false)
const BACKUP_KIND_LABELS: Record<string, string> = { auto: '自动快照', manual: '手动备份', 'pre-restore': '恢复前备份' }
function backupKey(item: DbBackupEntry): string {
  return `${item.scope}:${item.name}`
}
function fmtBackupTime(mtime: number): string {
  const date = new Date(mtime)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
function fmtBackupSize(bytes: number): string {
  if (!bytes) return '0 B'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
const backupSummary = computed(() => {
  const list = backups.value
  const limits = '自动 5 份 / 手动 3 份 / 恢复前 3 份'
  if (!list.length) return `尚无备份；每日自动快照，最多保留 ${limits}`
  const last = list[0]
  return `最近 ${last.scopeLabel}：${fmtBackupTime(last.mtime)} · 最多保留 ${limits}`
})
async function refreshBackups(): Promise<void> {
  try {
    const res = await api.dbBackupList()
    backups.value = Array.isArray(res?.items) ? res.items as DbBackupEntry[] : []
  } catch {}
}
async function createBackup(): Promise<void> {
  if (backupBusy.value) return
  backupBusy.value = true
  try {
    const res = await api.dbBackupCreate()
    backups.value = Array.isArray(res?.items) ? res.items as DbBackupEntry[] : backups.value
    notify({ title: '数据库备份已创建', message: '已为已打开的数据库保存快照。', kind: 'success', toast: '备份已创建' })
  } catch (error) {
    notify({ title: '创建备份失败', message: ipcErrorMessage(error, '无法创建数据库备份'), kind: 'error' })
  } finally {
    backupBusy.value = false
  }
}
async function openBackupDialog(): Promise<void> {
  backupPick.value = ''
  backupConfirm.value = false
  backupOpen.value = true
  await refreshBackups()
}
function closeBackupDialog(): void {
  backupOpen.value = false
  backupConfirm.value = false
}
function pickBackup(item: DbBackupEntry): void {
  backupPick.value = backupKey(item)
  backupConfirm.value = false
}
async function revealBackup(item: DbBackupEntry): Promise<void> {
  try { await api.dbBackupReveal(item.scope, item.name) }
  catch (error) { notify({ title: '无法定位备份', message: ipcErrorMessage(error, '无法打开备份位置'), kind: 'error' }) }
}
async function restoreBackup(): Promise<void> {
  const target = backups.value.find(item => backupKey(item) === backupPick.value)
  if (!target || backupBusy.value) return
  if (!backupConfirm.value) { backupConfirm.value = true; return }
  backupBusy.value = true
  try {
    await api.dbBackupRestore(target.scope, target.name)
    notify({ title: '备份已恢复', message: `已恢复${target.scopeLabel}，界面即将重载。`, kind: 'success', toast: '备份已恢复' })
    window.setTimeout(() => window.location.reload(), 300)
  } catch (error) {
    backupConfirm.value = false
    notify({ title: '恢复备份失败', message: ipcErrorMessage(error, '无法恢复数据库备份'), kind: 'error' })
  } finally {
    backupBusy.value = false
  }
}
watch(section, () => { if (section.value === 'data') void refreshBackups() }, { immediate: true })
watch(section, () => { if (section.value === 'taskWorkspace') void refreshTaskWorkspace() }, { immediate: true })
watch(section, () => { if (section.value === 'media') void refreshMediaAll() }, { immediate: true })

</script>

<template>
  <div class="settings">
    <aside class="set-nav">
      <button class="set-back" @click="$emit('back')">‹ 返回主页面</button>
      <label class="set-search ui-shell">
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="7" cy="7" r="4.6"/><path d="M10.5 10.5L14 14"/></svg>
        <input v-model="q" placeholder="搜索设置…" />
      </label>
      <div class="set-list">
        <template v-for="(g, gi) in visibleGroups" :key="g.name">
          <div class="set-group" :class="{ first: gi === 0 }">{{ g.name }}</div>
          <button v-for="i in g.items" :key="i.k" type="button" class="set-item" :class="{ on: section === i.k }" :aria-current="section === i.k ? 'page' : undefined" @click="section = i.k">
            <span class="set-ico" v-html="i.icon"></span><span>{{ i.n }}</span>
          </button>
        </template>
      </div>
    </aside>
    <section class="set-body">
      <div class="set-head">
        <h2>{{ current.n }}</h2>
        <p>{{ current.d }}</p>
      </div>

      <div v-if="section === 'appearance'" class="set-panel">
        <div class="set-row">
          <div class="set-label">主题</div>
          <div class="set-ctl">
            <UiTabSeg role="tablist" aria-label="主题">
              <button v-for="t in themes" :key="t.v" type="button" role="tab" class="th-opt" :aria-selected="state.settings.themeMode === t.v" :class="{ on: state.settings.themeMode === t.v }" @click="setThemeMode(t.v)">{{ t.n }}</button>
            </UiTabSeg>
          </div>
        </div>
        <div class="set-row">
          <div class="set-label">导航栏文字</div>
          <div class="set-ctl">
            <UiTabSeg role="tablist" aria-label="导航栏文字">
              <button type="button" role="tab" :aria-selected="uiPrefs.navText" :class="{ on: uiPrefs.navText }" @click="setNavText(true)">显示</button>
              <button type="button" role="tab" :aria-selected="!uiPrefs.navText" :class="{ on: !uiPrefs.navText }" @click="setNavText(false)">隐藏</button>
            </UiTabSeg>
            <span class="hint-text">控制左侧全局导航是否显示中文标签；隐藏后悬停显示名称</span>
          </div>
        </div>
        <div class="set-row">
          <div class="set-label">导航图标大小</div>
          <div class="set-ctl">
            <UiTabSeg role="tablist" aria-label="导航图标大小">
              <button type="button" role="tab" :aria-selected="uiPrefs.navIconSize === 'sm'" :class="{ on: uiPrefs.navIconSize === 'sm' }" @click="setNavSize('sm')">小</button>
              <button type="button" role="tab" :aria-selected="uiPrefs.navIconSize === 'md'" :class="{ on: uiPrefs.navIconSize === 'md' }" @click="setNavSize('md')">中</button>
              <button type="button" role="tab" :aria-selected="uiPrefs.navIconSize === 'lg'" :class="{ on: uiPrefs.navIconSize === 'lg' }" @click="setNavSize('lg')">大</button>
            </UiTabSeg>
          </div>
        </div>
        <div class="set-row">
          <div class="set-label">兼容渲染</div>
          <div class="set-ctl">
            <label class="switch"><input type="checkbox" :checked="state.settings.compatibilityRender" @change="setCompatibilityRender(($event.target as HTMLInputElement).checked)" /><span></span></label>
            <span class="hint-text">关闭硬件加速，降低显卡满载时白屏；下次启动生效</span>
          </div>
        </div>
      </div>

      <div v-else-if="section === 'behavior'" class="set-panel">
        <div class="set-row">
          <div class="set-label">关闭窗口时</div>
          <div class="set-ctl">
            <UiSelect :model-value="state.settings.closeMode" :options="closes.map(c => ({ value: c.v, label: c.n }))" @update:model-value="value => setCloseMode(String(value) as CloseMode)" />
          </div>
        </div>
        <div class="set-row">
          <div class="set-label">每镜默认抽卡条数</div>
          <div class="set-ctl">
            <UiTabSeg role="tablist" aria-label="每镜默认抽卡条数">
              <button v-for="n in [1, 2, 3]" :key="n" type="button" role="tab" :aria-selected="sbSettings.drawCount === n" :class="{ on: sbSettings.drawCount === n }" @click="patchStoryboard({ drawCount: n })">{{ n }} 个</button>
            </UiTabSeg>
            <span class="hint-text">每镜生成视频时默认候选数量；1 表示不抽卡</span>
          </div>
        </div>
        <div class="set-row">
          <div class="set-label">Agent 生成时抽卡</div>
          <div class="set-ctl">
            <label class="switch"><input type="checkbox" :checked="sbSettings.agentDraw" @change="patchStoryboard({ agentDraw: ($event.target as HTMLInputElement).checked })" /><span></span></label>
            <span class="hint-text">{{ sbSettings.agentDraw ? '开启：对话驱动生成时每镜生成默认数量候选，再由用户选片' : '关闭：对话驱动生成时每镜只生成 1 条并直接采用' }}</span>
          </div>
        </div>
      </div>

      <div v-else-if="section === 'keys'" class="set-panel">
        <div class="set-group first">全局</div>
        <div class="set-row"><div class="set-label">搜索</div><div class="set-ctl"><div class="kbdrow"><span>聚焦顶部搜索</span><kbd>Ctrl K</kbd></div></div></div>
        <div class="set-row"><div class="set-label">关闭弹窗</div><div class="set-ctl"><div class="kbdrow"><span>取消当前对话框 / 视图</span><kbd>Esc</kbd></div></div></div>
        <div class="set-row"><div class="set-label">素材大图</div><div class="set-ctl"><div class="kbdrow"><span>切换上一张 / 下一张</span><kbd>← / →</kbd></div></div></div>
        <div class="set-group">制片工作台</div>
        <div class="set-row"><div class="set-label">成片工作台</div><div class="set-ctl"><div class="kbdrow"><span>打开当前项目成片</span><kbd>Ctrl Shift T</kbd></div></div></div>
        <div class="set-row"><div class="set-label">搜索镜头</div><div class="set-ctl"><div class="kbdrow"><span>聚焦左侧镜头搜索</span><kbd>/</kbd></div></div></div>
        <div class="set-row"><div class="set-label">删除镜头</div><div class="set-ctl"><div class="kbdrow"><span>删除所选镜头</span><kbd>Delete</kbd></div></div></div>
        <div class="set-group">成片工作台</div>
        <div class="set-row"><div class="set-label">播放</div><div class="set-ctl"><div class="kbdrow"><span>播放 / 暂停</span><kbd>Space</kbd></div></div></div>
        <div class="set-row"><div class="set-label">逐帧</div><div class="set-ctl"><div class="kbdrow"><span>逐帧前进 / 后退；按住 Shift 按秒跳转</span><kbd>← / →</kbd></div></div></div>
        <div class="set-row"><div class="set-label">跳转镜头</div><div class="set-ctl"><div class="kbdrow"><span>跳到上一段 / 下一段</span><kbd>Alt ← / →</kbd></div></div></div>
        <div class="set-row"><div class="set-label">复制与拆分</div><div class="set-ctl"><div class="kbdrow"><span>复制所选片段或叠加层；在播放头拆分片段</span><kbd>Ctrl C / Ctrl B</kbd></div></div></div>
        <div class="set-row"><div class="set-label">撤销</div><div class="set-ctl"><div class="kbdrow"><span>撤销 / 重做时间线编辑</span><kbd>Ctrl Z / Ctrl Y</kbd></div></div></div>
        <div class="set-row"><div class="set-label">删除片段</div><div class="set-ctl"><div class="kbdrow"><span>删除所选片段 / 镜头</span><kbd>Delete</kbd></div></div></div>
        <div class="set-group">对话</div>
        <div class="set-row"><div class="set-label">发送</div><div class="set-ctl"><div class="kbdrow"><span>发送；运行中加入插话队列</span><kbd>Enter</kbd></div></div></div>
        <div class="set-row"><div class="set-label">换行</div><div class="set-ctl"><div class="kbdrow"><span>输入框换行</span><kbd>Shift Enter</kbd></div></div></div>
        <div class="set-row"><div class="set-label">引用</div><div class="set-ctl"><div class="kbdrow"><span>打开命令 / 文件引用面板</span><kbd>@ 或 /</kbd></div></div></div>
        <div class="set-group">系列化</div>
        <div class="set-row"><div class="set-label">集名</div><div class="set-ctl"><div class="kbdrow"><span>选中剧集时聚焦集名</span><kbd>Ctrl K</kbd></div></div></div>
        <div class="set-row"><div class="set-label">退出</div><div class="set-ctl"><div class="kbdrow"><span>取消选中 / 关闭系列视图</span><kbd>Esc</kbd></div></div></div>
      </div>

      <div v-else-if="section === 'notifications'" class="set-panel">
        <div class="set-row">
          <div class="set-label">后台系统通知</div>
          <div class="set-ctl"><label class="switch"><input type="checkbox" :checked="notificationPrefs.background" @change="setNotifications({ background: ($event.target as HTMLInputElement).checked })" /><span></span></label><span class="hint-text">窗口不在前台时，仅对错误、后台完成等需要关注的通知弹系统通知；常规操作只记日志</span></div>
        </div>
        <div class="set-row">
          <div class="set-label">提示音</div>
          <div class="set-ctl"><label class="switch"><input type="checkbox" :checked="notificationPrefs.sound" @change="setNotifications({ sound: ($event.target as HTMLInputElement).checked })" /><span></span></label><span class="hint-text">新通知播放提示音；前台与后台不重复播放</span></div>
        </div>
      </div>

      <div v-else-if="section === 'about'" class="set-panel">
        <div class="set-row"><div class="set-label">版本</div><div class="set-ctl"><b>0.2.0</b><span class="hint-text">本地优先的素材管理桌面端</span></div></div>
        <div class="set-row top"><div class="set-label">组件与许可</div><div class="set-ctl"><div v-if="licenses.length" class="license-list"><span v-for="line in licenses" :key="line">{{ line }}</span></div><span v-else class="hint-text">未读取到许可信息</span></div></div>
      </div>

      <div v-else-if="section === 'meta'" class="set-panel">
        <div class="set-row"><div class="set-label">置信评分阈值</div><div class="set-ctl"><input class="th-range" type="range" min="0" max="1" step="0.05" :value="state.settings.tagThreshold" @change="setThreshold(($event.target as HTMLInputElement).value)" /><b class="th-val">{{ thresholdPct }}%</b><span class="hint-text">低于阈值的 AI 标签不写入；人工标签不受影响</span></div></div>
        <div class="set-row"><div class="set-label">必填元数据</div><div class="set-ctl"><b class="th-val">{{ requiredCount }} / {{ tagGroups.length }}</b><button class="mini" @click="setAllRequired(true)">全选</button><button class="mini" @click="setAllRequired(false)">清空</button><span class="hint-text">必填表示模型必须输出，不确定填「无法判断」</span></div></div>
        <div class="req-grid">
          <label v-for="g in tagGroups" :key="g.key" class="req-item">
            <input type="checkbox" :checked="requiredSet.has(g.key)" @change="toggleRequired(g.key, ($event.target as HTMLInputElement).checked)" />
            <span>{{ g.name }}</span>
          </label>
        </div>
        <div class="req-note">技术属性（格式、分辨率、文件大小等）在导入时自动读取，不受必填设置影响。</div>
      </div>

      <div v-else-if="['capabilities', 'mcp', 'skills'].includes(section)" class="cap-page">
        <div class="cap-toolbar">
          <div class="cap-summary">
            <span><b>内置</b> {{ capList?.builtinToolCount ?? 0 }} 个工具 · {{ builtinSkills.length }} 个技能</span><span class="sep"></span>
            <span><b>外部</b> {{ capList?.mcpServers.length ?? 0 }} 个 MCP · {{ externalSkills.length }} 个技能</span><span class="sep"></span>
            <span><i class="cap-dot" :class="{ ok: loadedCapCount > 0 }"></i>{{ loadedCapCount }} 个已加载</span>
          </div>
          <button class="btn" :disabled="capBusy === 'scan'" @click="openScan">{{ capBusy === 'scan' ? '扫描中…' : '扫描本地' }}</button>
          <button v-if="section !== 'skills'" class="btn primary" @click="openMcp()">＋ 添加 MCP</button><button v-if="section !== 'mcp'" class="btn" @click="importSkillDir">导入技能</button>
        </div>
        <div v-if="capError" class="cap-error">{{ capError }}</div>
        <div v-if="section === 'capabilities'" class="cap-filter">
          <input v-model="capQuery" class="ui-field cap-search" placeholder="搜索能力或工具…" />
          <UiTabSeg role="tablist" aria-label="能力类型">
            <button type="button" role="tab" :aria-selected="capSource === 'all'" :class="{ on: capSource === 'all' }" @click="capSource = 'all'">全部</button>
            <button type="button" role="tab" :aria-selected="capSource === 'builtin'" :class="{ on: capSource === 'builtin' }" @click="capSource = 'builtin'">内置</button>
            <button type="button" role="tab" :aria-selected="capSource === 'mcp'" :class="{ on: capSource === 'mcp' }" @click="capSource = 'mcp'">MCP</button>
            <button type="button" role="tab" :aria-selected="capSource === 'skill'" :class="{ on: capSource === 'skill' }" @click="capSource = 'skill'">技能</button>
          </UiTabSeg>
        </div>

        <div v-if="section === 'capabilities' && capNoResults" class="cap-table"><div class="cap-empty">没有匹配的能力。</div></div>

        <div v-if="section === 'capabilities' && !capNoResults && capShowBuiltin" class="cap-section">内置能力 <span>默认启用，可停用不可删除</span></div>
        <div v-if="section === 'capabilities' && !capNoResults && capShowBuiltin" class="cap-table">
          <div class="cap-row cap-row-click" tabindex="0" @click="openBuiltinTools" @keydown.enter.self.prevent="openBuiltinTools">
            <div class="cap-name"><b>应用工具</b><small>项目、素材、角色与生成任务</small></div>
            <span class="cap-tag">内置</span>
            <span class="cap-status ok"><i class="cap-dot ok"></i>已启用</span>
            <div class="cap-meta">{{ capList?.builtinToolCount ?? 0 }} 个工具<small>锁定与项目边界生效</small></div>
            <div class="cap-actions"><span class="cap-muted">随应用提供</span></div>
          </div>
        </div>

        <template v-if="section === 'mcp' || (section === 'capabilities' && !capNoResults && capShowMcpSection)">
          <div v-if="section === 'capabilities'" class="cap-section">MCP 服务器 <span>{{ capMcpRows.length }} 个</span></div>
          <div class="cap-table">
            <div v-for="server in capMcpRows" :key="server.id" class="cap-row cap-row-click" tabindex="0" @click="onMcpRowClick($event, server)" @keydown.enter.self.prevent="openMcpTools(server)" @keydown.shift.f10.prevent="openCapabilityMenu($event)">
              <div class="cap-name" title="查看工具范围"><b>{{ server.name }}</b><small>{{ server.transport }} · {{ toolCountText(server) }}</small></div>
              <span class="cap-tag">MCP</span>
              <span class="cap-status" :class="mcpStatus(server).cls"><i class="cap-dot" :class="mcpStatus(server).cls"></i>{{ mcpStatus(server).text }}</span>
              <div class="cap-meta">{{ server.sourcePath || '手动添加' }}<small>{{ server.enabled ? (server.running ? (server.idleMinutes ? '空闲 ' + server.idleMinutes + ' 分钟自动停止' : '不自动停止') : '已启用 · 调用时自动启动') : '已停用 · 不启动进程' }}</small></div>
              <div class="cap-actions">
                <button class="mini" :disabled="capBusy === 'mcp:' + server.id || !server.enabled" @click="server.running ? unloadMcp(server) : loadMcp(server)">{{ server.running ? '停止' : '启动' }}</button>
                <UiMenu :items="[{ key: 'edit', label: '配置' }, { key: 'toggle', label: server.enabled ? '停用' : '启用' }, { key: 'remove', label: '移除', danger: true }]" align="end" @select="key => onMcpMenu(key, server)" @update:open="onCapabilityMenuOpen">
                  <template #trigger><button class="cap-more" title="更多">···</button></template>
                </UiMenu>
              </div>
            </div>
            <div v-if="!capMcpRows.length" class="cap-empty">{{ section === 'capabilities' && capHasFilter ? '没有匹配的 MCP 服务器。' : '尚未添加 MCP 服务器。扫描本地配置或手动添加。' }}</div>
          </div>
        </template>

        <template v-if="section === 'skills' || (section === 'capabilities' && !capNoResults && capShowSkillSection)">
          <div v-if="section === 'capabilities'" class="cap-section">技能 <span>{{ capSkillRows.length }} 个</span></div>
          <div class="cap-table">
            <div v-for="skill in capSkillRows" :key="skill.id" class="cap-row cap-row-click" tabindex="0" @click="onSkillRowClick($event, skill)" @keydown.enter.self.prevent="openSkillPreview(skill)" @keydown.shift.f10.prevent="openCapabilityMenu($event)">
              <div class="cap-name" title="查看技能全文"><b>{{ skill.name }}</b><small>{{ skill.description || skill.dir }}</small></div>
              <span class="cap-tag" :class="{ builtin: skill.source === 'builtin' }">{{ skill.source === 'builtin' ? '内置' : '技能' }}</span>
              <span class="cap-status" :class="skillStatus(skill).cls"><i class="cap-dot" :class="skillStatus(skill).cls"></i>{{ skillStatus(skill).text }}</span>
              <div class="cap-meta">{{ skill.version || '未标注版本' }}<small>{{ skill.hasScripts ? '含脚本 · 默认关闭' : '纯说明型' }}</small></div>
              <div class="cap-actions">
                <button v-if="skill.source !== 'builtin'" class="mini" :disabled="capBusy === 'skill:' + skill.id || !skill.enabled" @click="skill.loaded ? unloadSkill(skill) : loadSkill(skill)">{{ skill.loaded ? '卸载' : '加载' }}</button>
                <UiMenu :items="skillMenuItems(skill)" align="end" @select="key => onSkillMenu(key, skill)" @update:open="onCapabilityMenuOpen">
                  <template #trigger><button class="cap-more" title="更多">···</button></template>
                </UiMenu>
              </div>
            </div>
            <div v-if="!capSkillRows.length" class="cap-empty">{{ section === 'capabilities' && capHasFilter ? '没有匹配的技能。' : '尚未导入技能。扫描本地技能目录或导入技能包。' }}</div>
          </div>
        </template>

        <div class="cap-footnote">外部能力由统一注册表管理；「启用」后调用时自动启动，空闲停止后再次调用会自动拉起；「启动」仅用于预热，写入/删除仍需确认。</div>

        <UiDialog :open="scanOpen" title="扫描本地能力" content-class="cap-modal" hide-header @update:open="value => scanOpen = value">
          <div class="cap-modal-head"><div><b>扫描本地能力</b><span>内置能力始终可用；已加载项不会重复导入。</span></div><button class="mini" @click="scanOpen = false">关闭</button></div>
          <div class="cap-modal-body">
            <div class="cap-scan-paths">
              <div v-for="source in (scanResult?.sources || []).filter(s => s.found || s.error)" :key="source.path" class="cap-scan-path">
                <span class="mono">{{ source.path }}</span>
                <span>{{ source.error ? '读取失败' : source.found + ' 项' }}</span>
              </div>
            </div>
            <div class="cap-scan-list" tabindex="-1">
              <button class="cap-scan-all" @click="toggleAllScan">
                <span class="cap-check" :class="{ on: selectableScanKeys.length && selectableScanKeys.every(key => scanSelected[key]) }">✓</span>
                <span>全选新项（{{ selectableScanKeys.length }}）</span>
              </button>
              <button v-for="item in scanResult?.mcp || []" :key="'mcp:' + item.id" class="cap-scan-item" @click="toggleScan(scanKey('mcp', item.id))">
                <span class="cap-check" :class="{ on: scanSelected[scanKey('mcp', item.id)] }">✓</span>
                <span class="cap-scan-name"><b>{{ item.name }}</b><small>{{ item.command || item.url }} {{ item.args.join(' ') }}</small></span>
                <span class="cap-tag">MCP</span>
              </button>
              <button v-for="item in scanResult?.skills || []" :key="'skill:' + item.id" class="cap-scan-item" @click="toggleScan(scanKey('skill', item.id))">
                <span class="cap-check" :class="{ on: scanSelected[scanKey('skill', item.id)] }">✓</span>
                <span class="cap-scan-name"><b>{{ item.name }}</b><small>{{ item.dir }}</small></span>
                <span class="cap-tag">{{ item.hasScripts ? '含脚本' : '技能' }}</span>
              </button>
            </div>
            <div class="cap-footnote">扫描结果默认不勾选；导入后默认停用，加载后才使用。</div>
          </div>
          <div class="modal-foot"><div class="modal-foot-actions"><button class="btn primary" :disabled="!selectedScanCount" @click="installScan">导入选中 {{ selectedScanCount }} 项</button></div></div>
        </UiDialog>

        <UiDialog :open="mcpOpen" title="MCP 服务器" content-class="cap-modal" hide-header @update:open="value => mcpOpen = value">
          <div class="cap-modal-head"><div><b>{{ mcpEditingId ? '编辑 MCP 服务器' : '添加 MCP 服务器' }}</b><span>外部工具按需启动；密钥只保存为本机密文。</span></div><button class="mini" @click="mcpOpen = false">关闭</button></div>
          <div class="cap-modal-body">
            <div class="cap-form-row"><label>名称</label><input v-model="mcpDraft.name" class="ui-field" placeholder="例如 文件服务"></div>
            <div class="cap-form-row"><label>传输方式</label>
              <div class="cap-field-stack">
                <UiSelect :model-value="mcpDraft.transport" :options="[{ value: 'stdio', label: 'stdio（本地进程）' }, { value: 'http', label: 'HTTP（远程）' }, ...(mcpDraft.transport === 'sse' ? [{ value: 'sse', label: 'SSE（远程）' }] : [])]" @update:model-value="value => mcpDraft.transport = String(value) as McpDraft['transport']" />
                <span class="cap-hint">远程服务器选 HTTP 或 SSE；需要授权时在「认证方式」选择 OAuth 2.0。</span>
              </div>
            </div>
            <template v-if="mcpDraft.transport === 'stdio'">
              <div class="cap-form-row"><label>命令</label><input v-model="mcpDraft.command" class="ui-field mono" placeholder="例如 npx 或完整路径"></div>
              <div class="cap-form-row top"><label>参数</label><textarea v-model="mcpDraft.argsText" class="ui-field mono" placeholder="每行一个参数，例如 -y"></textarea></div>
            </template>
            <template v-else>
              <div class="cap-form-row"><label>URL</label><input v-model="mcpDraft.url" class="ui-field mono" placeholder="https://example.com/mcp"></div>
              <div class="cap-form-row"><label>认证方式</label><UiSelect :model-value="mcpDraft.authMode" :options="[{ value: 'none', label: '无（请求头自填令牌）' }, { value: 'oauth', label: 'OAuth 2.0 浏览器授权' }]" @update:model-value="value => mcpDraft.authMode = String(value) as McpDraft['authMode']" /></div>
              <template v-if="mcpDraft.authMode === 'oauth'">
                <div class="cap-form-row"><label>授权范围</label><input v-model="mcpDraft.oauthScopes" class="ui-field mono" placeholder="可选；空格分隔，例如 read write" /></div>
                <div class="cap-form-row"><label>授权</label>
                  <div class="cap-auth-row">
                    <span class="cap-hint">{{ oauthState?.authorized ? '已授权' : oauthState?.status === 'pending' ? '等待浏览器完成授权…' : oauthState?.error ? oauthState.error : '未授权' }}</span>
                    <button v-if="!oauthState?.authorized" class="mini" :disabled="oauthBusy || !mcpDraft.url.trim()" @click="startOAuthFlow">{{ oauthBusy ? '授权中…' : 'OAuth 2.0 授权' }}</button>
                    <template v-else>
                      <button class="mini" :disabled="oauthBusy || !mcpDraft.url.trim()" @click="startOAuthFlow">{{ oauthBusy ? '授权中…' : '重新授权' }}</button>
                      <button class="mini" @click="clearOAuthTokens">清除授权</button>
                    </template>
                  </div>
                </div>
              </template>
            </template>
            <details class="cap-advanced">
              <summary>高级设置 <span>工作目录、环境变量、工具权限、生命周期</span></summary>
              <div class="cap-form-row"><label>工作目录</label><input v-model="mcpDraft.cwd" class="ui-field mono" placeholder="可选；不填用应用工作目录"></div>
              <div class="cap-form-row top"><label>环境变量</label><textarea v-model="mcpDraft.envText" class="ui-field mono" placeholder="KEY=VALUE，每行一个，例如 API_KEY=xxx"></textarea></div>
              <div class="cap-form-row top"><label>请求头</label><textarea v-model="mcpDraft.headersText" class="ui-field mono" placeholder="每行一个，例如 Authorization: Bearer 令牌"></textarea></div>
              <div class="cap-form-row"><label>调用超时</label><div class="cap-field"><input v-model.number="mcpDraft.timeoutMs" class="ui-field" type="number" min="5000" max="300000" step="1000" title="单次工具调用允许的最长等待时间"><span class="cap-unit">毫秒</span></div></div>
              <label class="cap-switch"><span>允许写入工具</span><input v-model="mcpDraft.allowWrite" type="checkbox"><i></i></label>
              <label class="cap-switch"><span>写入前逐次确认</span><input v-model="mcpDraft.confirmWrite" type="checkbox"><i></i></label>
              <label class="cap-switch"><span>允许破坏性工具</span><input v-model="mcpDraft.allowDestructive" type="checkbox"><i></i></label>
              <div class="cap-form-row"><label>空闲卸载</label><div class="cap-field"><input v-model.number="mcpDraft.idleMinutes" class="ui-field" type="number" min="0" max="120" title="闲置多久后自动停止；0 表示不自动卸载"><span class="cap-unit">分钟（0 不卸载）</span></div></div>
            </details>
          </div>
          <div class="modal-foot">
            <div class="modal-foot-actions"><button class="btn" @click="saveMcp(false)">保存</button><button class="btn primary" @click="saveMcp(true)">保存并启动</button></div>
          </div>
        </UiDialog>

        <UiDialog :open="!!capConfirm" :title="capConfirm?.title || '确认'" content-class="cap-modal" hide-header @update:open="value => { if (!value) capConfirm = null }">
          <div class="cap-modal-head"><div><b>{{ capConfirm?.title }}</b><span>{{ capConfirm?.message }}</span></div><button class="mini" @click="capConfirm = null">关闭</button></div>
          <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="capConfirm = null">取消</button><button class="btn danger-solid" @click="confirmRemove">移除</button></div></div>
        </UiDialog>

        <UiDialog :open="builtinDrawer" title="应用工具" content-class="notice-drawer skill-drawer tool-drawer" overlay-class="notice-mask" hide-header @update:open="value => { if (!value) builtinDrawer = false }">
          <header class="notice-head skill-drawer-head">
            <div class="skill-drawer-title"><b>应用工具</b><span>{{ capList?.builtinToolCount ?? 0 }} 个内置工具；随应用提供，不在此处单独启停</span></div>
            <button class="icon-btn" title="关闭" @click="builtinDrawer = false">✕</button>
          </header>
          <div class="tool-drawer-body">
            <div class="tool-toolbar"><input v-model="builtinKeyword" class="ui-field" placeholder="筛选工具名或说明" /></div>
            <div class="tool-list">
              <div v-for="tool in builtinToolRows" :key="tool.name" class="tool-item">
                <span class="tool-main"><b>{{ tool.name }}</b><small>{{ tool.description || '未提供说明' }}</small></span>
                <span class="tool-perm" :class="tool.permission">{{ builtinPermissionText[tool.permission] || tool.permission }}</span>
              </div>
              <div v-if="!builtinToolRows.length" class="cap-empty">没有匹配的工具。</div>
            </div>
          </div>
        </UiDialog>

        <UiDialog :open="!!toolDrawer" title="MCP 工具" content-class="notice-drawer skill-drawer tool-drawer" overlay-class="notice-mask" hide-header @update:open="value => { if (!value) toolDrawer = null }">
          <header class="notice-head skill-drawer-head">
            <div class="skill-drawer-title"><b>{{ toolDrawer?.name || 'MCP 工具' }}</b><span>只启用勾选的工具；全部勾选等同不限制</span></div>
            <button class="icon-btn" title="关闭" @click="toolDrawer = null">✕</button>
          </header>
          <div v-if="toolDrawer?.loading" class="skill-drawer-empty">正在读取工具列表…</div>
          <div v-else-if="toolDrawer?.error" class="skill-drawer-empty">{{ toolDrawer.error }}</div>
          <div v-else-if="!toolDrawer?.tools.length" class="skill-drawer-empty">服务器没有返回工具。</div>
          <template v-else>
            <div class="tool-drawer-body">
              <div class="tool-toolbar">
                <input v-model="toolDrawer.keyword" class="ui-field" placeholder="筛选工具名或说明" />
                <button class="mini" @click="setAllTools(true)">全选</button>
                <button class="mini" @click="setAllTools(false)">全不选</button>
              </div>
              <div class="tool-list">
                <label v-for="tool in toolFiltered" :key="tool.name" class="tool-item">
                  <input v-model="toolDrawer.pick[tool.name]" type="checkbox" />
                  <span class="tool-main"><b>{{ tool.name }}</b><small>{{ tool.description || '未提供说明' }}</small></span>
                  <span class="tool-perm" :class="tool.permission">{{ toolPermissionText[tool.permission] }}</span>
                </label>
                <div v-if="!toolFiltered.length" class="cap-empty">没有匹配的工具。</div>
              </div>
            </div>
            <div class="tool-drawer-foot">
              <span class="tool-count">{{ toolPickedCount }} / {{ toolDrawer.tools.length }} 个工具已启用</span>
              <button class="btn primary" @click="saveMcpTools">保存</button>
            </div>
          </template>
        </UiDialog>

        <SkillViewer v-if="skillViewerSkill" :skill="skillViewerSkill" @close="skillViewerSkill = null" />
      </div>

      <div v-else-if="section === 'taskWorkspace'" class="set-panel">
        <div class="set-row">
          <div class="set-label">根目录</div>
          <div class="set-ctl">
            <span class="path tw-path" :title="twInfo?.root || ''">{{ midPath(twInfo?.root || '') }}</span>
            <button class="mini" @click="pickWorkspaceRoot">更改</button>
            <button v-if="twSettings.root" class="mini" @click="patchTaskWorkspace({ root: null })">恢复默认</button>
            <button class="mini" @click="openWorkspaceRoot">打开目录</button>
          </div>
        </div>
        <div v-if="twSettings.root" class="set-row"><div class="set-label"></div><div class="set-ctl"><span class="hint-text">更改根目录后，旧目录中的工作区不再纳入清理。</span></div></div>
        <div class="set-row">
          <div class="set-label">保留天数</div>
          <div class="set-ctl">
            <input class="param-num" type="number" min="1" max="365" step="1" :value="twSettings.retentionDays" @change="patchTaskWorkspace({ retentionDays: Number(($event.target as HTMLInputElement).value) })" />
            <span class="hint-text">最后活跃超过该天数的工作区自动清理；启动时与每小时各检查一次</span>
          </div>
        </div>
        <div class="set-row">
          <div class="set-label">单工作区配额</div>
          <div class="set-ctl">
            <input class="param-num" type="number" min="16" max="8192" step="16" :value="twSettings.quotaMb" @change="patchTaskWorkspace({ quotaMb: Number(($event.target as HTMLInputElement).value) })" />
            <span class="hint-text">MB；超出后拒绝写入，单个工作区文件数上限 5000</span>
          </div>
        </div>
        <div class="set-row">
          <div class="set-label">只读授权目录</div>
          <div class="set-ctl">
            <button class="mini" @click="addReadDir">添加</button>
            <span v-if="!twSettings.readDirs.length" class="hint-text">未授权任何目录；模型只能读写工作区内的 in/、out/、tmp/</span>
          </div>
        </div>
        <div v-for="dir in twSettings.readDirs" :key="dir" class="set-row">
          <div class="set-label"></div>
          <div class="set-ctl"><span class="path tw-path" :title="dir">{{ midPath(dir) }}</span><button class="mini danger" @click="removeReadDir(dir)">移除</button></div>
        </div>
        <div class="set-row">
          <div class="set-label">当前占用</div>
          <div class="set-ctl">
            <span class="hint-text">{{ twInfo?.count ?? 0 }} 个工作区，共 {{ fmtWorkspaceSize(twInfo?.bytes ?? 0) }}</span>
            <button class="mini" :disabled="twBusy" @click="cleanupWorkspaces('expired')">清理过期</button>
            <button class="mini danger" :disabled="twBusy || !twInfo?.count" @click="twConfirmAll = true">清理全部</button>
          </div>
        </div>
        <UiDialog :open="twConfirmAll" title="清理全部工作区" content-class="cap-modal" hide-header @update:open="value => { if (!value) twConfirmAll = false }">
          <div class="cap-modal-head">
            <div><b>清理全部工作区</b><span>将删除全部 {{ twInfo?.count ?? 0 }} 个工作区中的文件，共 {{ fmtWorkspaceSize(twInfo?.bytes ?? 0) }}；素材库不受影响。</span></div>
            <button class="mini" @click="twConfirmAll = false">关闭</button>
          </div>
          <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="twConfirmAll = false">取消</button><button class="btn danger-solid" :disabled="twBusy" @click="confirmCleanupAll">清理全部</button></div></div>
        </UiDialog>
      </div>

      <div v-else-if="section === 'runtime'" class="storage-shell">
        <div class="use-chips"><span v-for="chip in activeChips" :key="chip.k" class="use-chip" :class="{ off: chip.v === '未就绪' || chip.v === '未安装' }"><i>{{ chip.k }}</i>{{ chip.v }}</span></div>
        <div class="hint-text" style="padding:0 2px 8px">这里只管理 FFmpeg 与 ComfyUI 运行时；对话与素材分析模型在「AI 助手」页登记。</div>

        <div class="set-panel">
          <div class="comp-head">环境自检</div>
          <div class="set-row"><div class="set-label">自检</div><div class="set-ctl"><button class="mini" :disabled="selfChecking" @click="runSelfCheck">{{ selfChecking ? '检测中…' : '开始自检' }}</button><span class="hint-text">{{ selfCheckedAt ? '上次检测 ' + new Date(selfCheckedAt).toLocaleTimeString() : '会按设置启动 ComfyUI 后逐项检查' }}</span></div></div>
          <div v-for="item in selfChecks" :key="item.id" class="comp">
            <div class="comp-main"><b>{{ item.label }}</b><span class="comp-meta">{{ item.detail }}</span></div>
            <div class="comp-side"><span class="state-pill" :class="checkClass(item.level)">{{ checkText(item.level) }}</span></div>
          </div>
        </div>

        <div class="set-panel">
          <div class="comp-head">ComfyUI 后端</div>
          <div class="set-row"><div class="set-label">ComfyUI 目录</div><div class="set-ctl"><span class="path">{{ state.settings.comfyDir || (state.settings.comfyAutoDetect !== false ? '自动检测' : '未配置') }}</span><span v-if="!state.settings.comfyDir && state.settings.comfyAutoDetect !== false && comfy?.dir" class="hint-text path-hint" :title="comfy.dir">当前使用：{{ comfy.dir }}</span><span v-if="!state.settings.comfyDir && state.settings.comfyAutoDetect === false" class="hint-text">自动检测已关闭</span><button class="mini" @click="pickComfy">更改</button></div></div>
          <div class="set-row"><div class="set-label">Python</div><div class="set-ctl"><span class="path">{{ state.settings.comfyPython || (state.settings.comfyAutoDetect !== false ? '自动检测' : '未配置') }}</span><span v-if="!state.settings.comfyPython && state.settings.comfyAutoDetect !== false && comfy?.python" class="hint-text path-hint" :title="comfy.python">当前使用：{{ comfy.python }}</span><span v-if="!state.settings.comfyPython && state.settings.comfyAutoDetect === false" class="hint-text">自动检测已关闭</span><button class="mini" @click="pickComfyPython">更改</button></div></div>
          <div class="set-row"><div class="set-label">端口</div><div class="set-ctl"><input class="param-num" type="number" min="1024" max="65535" step="1" :value="state.settings.comfyPort" @change="updateSettings({ comfyPort: Number(($event.target as HTMLInputElement).value) })" /><span class="hint-text">默认 8188；占用时自动换端口</span></div></div>
          <div class="set-row"><div class="set-label">自动启动</div><div class="set-ctl"><label class="switch"><input type="checkbox" :checked="state.settings.comfyAutoStart" @change="updateSettings({ comfyAutoStart: ($event.target as HTMLInputElement).checked })" /><span></span></label><span class="hint-text">使用 ComfyUI 时若未运行，由应用启动并在退出时关闭自己启动的实例</span></div></div>
          <div class="set-row"><div class="set-label">空闲释放</div><div class="set-ctl"><input class="param-num" type="number" min="0" max="120" step="1" :value="state.settings.comfyIdleMinutes" @change="updateSettings({ comfyIdleMinutes: Number(($event.target as HTMLInputElement).value) })" /><span class="hint-text">分钟；无 ComfyUI 任务时释放模型；0 表示不自动释放，默认 1</span></div></div>
          <div class="set-row"><div class="set-label">后端状态</div><div class="set-ctl"><button class="mini" :disabled="comfyLoading" @click="refreshComfy(true)">{{ comfyLoading ? '检测中…' : '重新检测' }}</button><span class="hint-text">{{ comfyState }}</span></div></div>
        </div>

        <div class="set-panel">
          <div class="comp-head">目录</div>
          <div class="dir-row"><div class="dir-label">媒体组件目录</div><span class="path" :title="engineDirDisplay">{{ engineDirDisplay }}</span><button class="mini" @click="pickDir('engine')">更改</button></div>
          <div class="dir-row"><div class="dir-label">图像模型目录</div><span class="path" :title="state.settings.qwenModelDir || qwen?.dir || ''">{{ state.settings.qwenModelDir || (qwen?.dir ? '自动检测：' + qwen.dir : '未配置') }}</span><button class="mini" @click="pickQwenDir">更改</button></div>
          <div class="dir-row"><div class="dir-label">其他搜索目录</div><span class="path">{{ state.settings.extraDirs.length ? state.settings.extraDirs.join('；') : '未添加' }}</span><button class="mini" @click="pickDir('extra')">添加</button><button v-if="state.settings.extraDirs.length" class="mini" @click="updateSettings({ extraDirs: [] })">清空</button></div>
        </div>
        <div class="comp-list">
          <div class="comp-head">已识别组件</div>
          <div class="comp-group">
            <div class="group-title">媒体工具</div>
            <div v-if="!validFfmpeg.length" class="comp-empty">未找到 FFmpeg / ffprobe</div>
            <div v-for="c in validFfmpeg" :key="c.id" class="comp"><span class="dot" :class="{ on: c.detail.ffmpeg === ffmpegActive }" role="radio" :aria-checked="c.detail.ffmpeg === ffmpegActive" :title="c.detail.ffmpeg === ffmpegActive ? '使用中' : '使用此组件'" @click="useFfmpeg(String(c.detail.ffmpeg))"></span><div class="comp-main"><b>{{ c.label }}</b><span class="comp-sub">{{ sourceLabel(c) }} · {{ c.version || '未知版本' }}</span><span class="comp-path" :title="c.path">{{ c.path }}</span></div><div class="comp-side"><span v-if="c.detail.ffmpeg === ffmpegActive" class="state-pill on">使用中</span></div></div>
          </div>
        </div>
        <div class="comp-list">
          <div class="comp-head">运行组件下载</div>
          <div v-if="!runtimeDownloads.length" class="comp-empty">没有可下载的运行组件</div>
          <div v-for="d in runtimeDownloads" :key="d.id" class="dl">
            <div class="comp-main"><b>{{ d.label }}</b><span class="comp-sub">{{ d.installed ? (d.by ? sourceLabel(d.by) + ' · ' + d.by.label : '已安装') : dlStatus(d) + ' · ' + dlSizeText(d) }}<span v-if="d.speed"> · {{ fmtBytes(d.speed) }}/s</span></span><div v-if="dlBusy(d)" class="pbar"><i :style="{ width: pct(d.received, d.total) + '%' }"></i></div></div>
            <div class="comp-side"><span v-if="d.installed" class="state-pill on">已就绪</span><button v-else-if="dlBusy(d)" class="mini" @click="cancel(d.id)">取消</button><button v-else class="mini" @click="downloadRuntime(d.id)">{{ d.status === 'error' ? '重试' : '下载' }}</button></div>
          </div>
        </div>
      </div>

      <div v-else-if="section === 'media'" class="set-panel">
        <div class="agent-model-head">
          <div><b>生成通道</b><span>通道自行勾选服务的媒体类型；模型通道在「AI 助手」登记后出现。默认用于素材库与新项目；项目内可在制片工作台顶栏通道菜单切换。</span></div>
          <div class="agent-head-actions"><button class="mini" @click="refreshMediaAll">刷新</button><button class="mini primary" @click="openNewChannel">＋ 添加通道</button></div>
        </div>
        <div class="media-defaults">
          <div v-for="kind in MEDIA_KINDS" :key="kind" class="media-default-row">
            <span>默认{{ MEDIA_KIND_LABELS[kind] }}</span>
            <UiSelect :model-value="mediaDefaults[kind] || '__auto__'" :options="mediaDefaultOptions(kind)" @update:model-value="value => setMediaDefault(kind, String(value))" />
          </div>
        </div>
        <div v-for="row in channelRows" :key="row.key" class="media-route-row">
          <div class="media-route-main">
            <b>{{ row.name }}</b>
            <span>{{ row.detail }}</span>
            <span class="media-row-kinds"><i v-for="item in row.kinds" :key="item.kind" :class="{ off: !item.available }">{{ MEDIA_KIND_LABELS[item.kind] }}</i></span>
            <em v-if="row.reason">{{ row.reason }}</em>
          </div>
          <div v-if="row.channel" class="media-route-actions">
            <label class="cap-switch media-route-switch" :title="row.channel.enabled ? '停用通道' : '启用通道'">
              <input type="checkbox" :checked="row.channel.enabled" @change="setChannelEnabled(row.channel!, ($event.target as HTMLInputElement).checked)"><i></i>
            </label>
            <UiMenu
              :items="[{ key: 'edit', label: '编辑' }, { key: 'remove', label: '删除', danger: true }]"
              align="end" content-class="agent-model-row-menu"
              @select="key => onChannelMenu(String(key), row.channel!)">
              <template #trigger><button class="agent-model-more" title="更多">···</button></template>
            </UiMenu>
          </div>
        </div>
        <div v-if="!channelRows.length" class="cap-empty">还没有通道；点「添加通道」，或在「AI 助手」登记模型。</div>
        <div v-if="mediaRouteError" class="cap-empty">{{ mediaRouteError }}</div>
        <UiDialog :open="channelOpen" :title="channelEditingId ? '编辑通道' : '添加通道'" content-class="agent-model-modal" hide-header @update:open="value => channelOpen = value">
          <header><div><b>{{ channelEditingId ? '编辑通道' : '添加通道' }}</b><span>接入方式决定后续字段：接口或 CLI 选厂商协议；MCP 选服务器、协议适配与各能力的生成工具。</span></div><div class="agent-modal-actions"><button class="mini" @click="channelOpen = false">关闭</button></div></header>
          <div class="agent-model-form">
            <label class="wide"><span>名称</span><input v-model="channelDraft.name" class="ui-field" :placeholder="channelDraft.transport === 'mcp' ? '例如 本地 FreeVideo' : '例如 百炼-主力'" /></label>
            <label><span>接入方式</span><UiSelect :model-value="channelDraft.transport || undefined" :options="channelTransportOptions" placeholder="选择接入方式" @update:model-value="onChannelTransport" /></label>
            <template v-if="channelDraft.transport === 'api'">
              <label><span>厂商协议</span><UiSelect :model-value="channelDraft.vendor || undefined" :options="channelVendorOptions" placeholder="选择厂商" @update:model-value="onChannelVendor" /></label>
              <label class="wide"><span>接口地址</span><input v-model="channelDraft.apiBaseUrl" class="ui-field mono" placeholder="https://…" /></label>
              <label class="wide"><span>API 密钥</span><input v-model="channelDraft.key" class="ui-field mono" type="password" autocomplete="new-password" :placeholder="channelKeyPlaceholder" /></label>
              <div class="wide hint-text">{{ platformStates[channelDraft.vendor]?.detail || '接口与密钥保存后即可使用；该通道不提供联网校验。' }}</div>
            </template>
            <template v-else-if="channelDraft.transport === 'cli'">
              <label><span>厂商协议</span><UiSelect :model-value="channelDraft.vendor || undefined" :options="channelVendorOptions" placeholder="选择厂商" @update:model-value="onChannelVendor" /></label>
              <label class="wide"><span>CLI 命令</span><input v-model="channelDraft.cliCommand" class="ui-field mono" placeholder="例如 dreamina" /></label>
              <div v-if="platformInstallHint(channelDraft.vendor)" class="wide platform-hint">
                <span>{{ platformInstallHint(channelDraft.vendor) }}</span>
                <button class="mini" @click="copyPlatformInstall(channelDraft.vendor)">复制安装命令</button>
              </div>
              <div v-if="platformAccountHint(channelDraft.vendor)" class="wide platform-hint"><span>登录：<code>{{ platformAccountHint(channelDraft.vendor) }}</code></span></div>
              <div class="wide media-config-line">
                <span class="hint-text media-config-detail">{{ platformStates[channelDraft.vendor]?.detail || '未检测' }}</span>
                <button class="mini" @click="testPlatform(channelDraft.vendor)">检测登录</button>
                <button v-if="channelDraft.vendor === 'kling' || channelDraft.vendor === 'jimeng'" class="mini" @click="quotaPlatform(channelDraft.vendor)">查询额度</button>
              </div>
              <div v-if="platformStates[channelDraft.vendor]?.account || platformStates[channelDraft.vendor]?.credits != null" class="wide platform-hint">
                <span v-if="platformStates[channelDraft.vendor]?.account">账号：{{ platformStates[channelDraft.vendor].account }}</span>
                <span v-if="platformStates[channelDraft.vendor]?.credits != null">剩余积分：{{ platformStates[channelDraft.vendor].credits }}</span>
              </div>
            </template>
            <template v-else-if="channelDraft.transport === 'mcp'">
              <label class="wide"><span>MCP 服务器</span><UiSelect :model-value="channelDraft.mcpServerId || undefined" :options="mcpServerOptions" placeholder="选择已登记服务器" @update:model-value="onChannelServer" /></label>
              <label><span>协议适配</span><UiSelect :model-value="channelDraft.protocol" :options="MEDIA_CHANNEL_PROTOCOLS" @update:model-value="onChannelProtocol" /></label>
              <div class="wide media-config-line">
                <span class="hint-text media-config-detail">{{ channelServer(channelDraft.mcpServerId)?.loaded ? '每个能力绑定一个服务器工具；不再按名称猜测。' : '服务器还没连接，连接后读取工具清单再绑定。' }}</span>
                <button class="mini" :disabled="channelLoading" @click="connectDraftServer">{{ channelLoading ? '连接中…' : '检测连接' }}</button>
              </div>
              <template v-if="channelDraft.protocol !== 'voicebox'">
                <label v-for="kind in channelDraft.kinds" :key="`tool-${kind}`"><span>{{ MEDIA_KIND_LABELS[kind] }}工具</span><UiSelect :model-value="channelDraft.tools[kind] || undefined" :options="channelDraftMcpTools" :placeholder="channelDraftMcpTools.length ? '选择生成工具' : '先检测连接'" @update:model-value="value => channelDraft.tools[kind] = String(value || '')" /></label>
                <label><span>查询工具</span><UiSelect :model-value="channelDraft.statusTool || undefined" :options="channelDraftMcpTools" placeholder="可选，异步任务用" @update:model-value="value => channelDraft.statusTool = String(value || '')" /></label>
                <label><span>任务号字段</span><input v-model="channelDraft.taskIdField" class="ui-field mono" :placeholder="channelDraft.statusTool ? '例如 task_id' : '选择查询工具后填写'" /></label>
              </template>
            </template>
            <label v-if="channelDraft.transport" class="wide"><span>能力</span><div class="agent-media-toggles">
              <span v-for="kind in channelDraftKinds" :key="kind" class="agent-media-toggle"><label class="switch"><input type="checkbox" :checked="channelDraft.kinds.includes(kind)" @change="toggleDraftKind(kind)" /><span></span></label><em>{{ MEDIA_KIND_LABELS[kind] }}</em></span>
            </div><em>通道会出现在勾选的能力下。</em></label>
          </div>
          <div class="modal-foot"><div class="modal-foot-actions"><button class="btn primary" @click="saveChannel">保存</button></div></div>
        </UiDialog>
        <UiDialog :open="!!removeChannelPending" title="删除通道" content-class="cap-modal" hide-header @update:open="value => { if (!value) removeChannelPending = null }">
          <div class="cap-modal-head">
            <div><b>删除通道</b><span>将删除「{{ removeChannelPending?.name }}」，该厂商密钥会停用；项目与素材库不再提供此通道。</span></div>
            <button class="mini" @click="removeChannelPending = null">关闭</button>
          </div>
          <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="removeChannelPending = null">取消</button><button class="btn danger-solid" @click="confirmRemoveChannel">删除</button></div></div>
        </UiDialog>
      </div>

      <div v-else-if="section === 'agent'" class="agent-models-panel">
        <div class="set-panel">
        <div class="agent-model-head">
          <div><b>模型</b><span>注册 OpenAI / Anthropic 兼容模型；「默认」用于素材库与新项目；项目内可在对话输入区切换。</span></div>
          <button class="btn primary" @click="openNewModel">＋ 添加模型</button>
        </div>
        <div class="agent-model-list">
          <div v-for="model in agentModels" :key="model.id" class="agent-model-card" :class="{ on: activeModelId === model.id }">
            <span class="agent-model-ico">{{ model.name.slice(0, 1) }}</span>
            <div class="agent-model-main">
              <b>{{ model.name }}<i v-if="activeModelId === model.id" class="agent-model-badge">默认</i></b>
              <span>{{ model.api === 'anthropic' ? 'Anthropic Compatible' : 'OpenAI Compatible' }}{{ model.vision ? ' · 支持图片' : '' }}{{ modelMediaLabel(model) }}</span>
              <em>{{ model.model }} · {{ modelWindowLabel(model) }} 上下文 · {{ modelOutputLabel(model) }} 输出</em>
            </div>
            <div class="agent-model-controls">
              <UiMenu
                :items="[{ key: 'edit', label: '编辑' }, { key: 'default', label: '设为默认', disabled: model.enabled === false || activeModelId === model.id }, { key: 'remove', label: '删除', danger: true }]"
                align="end" content-class="agent-model-row-menu"
                @select="key => onModelMenu(key, model)">
                <template #trigger><button class="agent-model-more" title="更多">···</button></template>
              </UiMenu>
              <button class="agent-model-toggle" :class="{ on: model.enabled !== false }" :title="model.enabled === false ? '启用模型' : '停用模型'" @click="toggleModel(model)"><span></span></button>
            </div>
          </div>
          <div v-if="!agentModels.length" class="agent-model-empty">还没有模型；先添加 OpenAI 兼容或 Anthropic 兼容接口。</div>
        </div>
        </div>
        <div class="set-panel agent-params">
          <div class="set-row"><div class="set-label">素材分析模型</div><div class="set-ctl"><UiSelect :model-value="analysisModelId || '__none__'" :options="[{ value: '__none__', label: '未选择' }, ...analysisModelOptions]" @update:model-value="value => patchAgent({ analysisModelId: String(value) === '__none__' ? '' : String(value) })" /><span class="hint-text">仅列出标记“支持图片”的模型；供 Agent 素材分析工具调用。</span></div></div>
          <div class="set-row"><div class="set-label">温度</div><div class="set-ctl"><input class="param-num" type="number" min="0" max="2" step="0.1" :value="agentSettings.temperature" @change="patchAgent({ temperature: Number(($event.target as HTMLInputElement).value) })" /></div></div>
          <div class="set-row"><div class="set-label">目标默认推进次数</div><div class="set-ctl"><UiSelect :model-value="agentSettings.goalTurns" :options="goalTurnOptions" @update:model-value="value => patchAgent({ goalTurns: Number(value) })" /><span class="hint-text">用 /目标 启动时的默认上限；只统计产生写、生成或登记结果的回合，巡检与等待不计数；不限表示持续到完成或手动停止。</span></div></div>
          <div class="set-row"><div class="set-label">目标时长上限</div><div class="set-ctl"><UiSelect :model-value="agentSettings.goalLimitMs" :options="goalLimitOptions" @update:model-value="value => patchAgent({ goalLimitMs: Number(value) })" /><span class="hint-text">达到上限后目标暂停，不会直接丢弃已完成内容。</span></div></div>
          <div class="set-row"><div class="set-label">目标 token 上限</div><div class="set-ctl"><UiSelect :model-value="agentSettings.goalTokenBudget" :options="goalTokenOptions" @update:model-value="value => patchAgent({ goalTokenBudget: Number(value) })" /><span class="hint-text">按目标累计 token 计算；达到上限后暂停并保留运行记录。</span></div></div>
          <div class="set-row"><div class="set-label">子 Agent 每回合上限</div><div class="set-ctl"><UiSelect :model-value="agentSettings.subagentMaxPerTurn" :options="subagentTurnOptions" @update:model-value="value => patchAgent({ subagentMaxPerTurn: Number(value) })" /><span class="hint-text">每回合最多启动几个子 Agent；超出后工具返回明确错误，启动后失败仍占名额。</span></div></div>
          <div class="set-row"><div class="set-label">子 Agent 并发上限</div><div class="set-ctl"><UiSelect :model-value="agentSettings.subagentMaxConcurrent" :options="subagentConcurrencyOptions" @update:model-value="value => patchAgent({ subagentMaxConcurrent: Number(value) })" /><span class="hint-text">同时运行几个；其余排队等待，取消回合会结束等待。</span></div></div>
        </div>

        <UiDialog :open="modelOpen" title="配置模型" content-class="agent-model-modal" hide-header @update:open="value => modelOpen = value">
            <header><div><b>{{ modelEditing ? '配置模型' : '添加模型' }}</b><span>接口、模型与参数可随时修改；保存时会重新校验连接。</span></div><button class="mini" @click="modelOpen = false">关闭</button></header>
            <div class="agent-model-form">
              <label><span>接口协议</span><UiSelect :model-value="modelDraft.api" :options="[{ value: 'openai', label: 'OpenAI 兼容' }, { value: 'anthropic', label: 'Anthropic' }]" @update:model-value="value => modelDraft.api = String(value) as 'openai' | 'anthropic'" /></label>
              <label class="wide"><span>显示名称</span><input v-model="modelDraft.name" class="ui-field" placeholder="例如 千帆 Qwen3-VL" /></label>
              <label class="wide"><span>接口地址</span><input v-model="modelDraft.baseUrl" class="ui-field" placeholder="https://example.com/v1" /><em>填到 /v1 一类的版本根路径；保存时用当前密钥校验。</em></label>
              <label><span>Model ID</span><input v-model="modelDraft.model" class="ui-field" placeholder="例如 qwen3-vl-8b" /></label>
              <label class="wide"><span>API 密钥</span><input v-model="modelDraft.key" class="ui-field" type="password" autocomplete="new-password" :placeholder="modelEditing && agentModels.find(item => item.id === modelEditing)?.keyCipher ? '留空保持已存密钥' : '输入后保存；不回显已存密钥'" /></label>
              <label><span>上下文窗口</span><UiSelect :model-value="modelDraft.contextWindow" :options="contextWindowOptions" @update:model-value="value => modelDraft.contextWindow = Number(value)" /><em>使用默认 128K；用于触发历史压缩。</em></label>
              <label><span>单次输出上限</span><UiSelect :model-value="modelDraft.maxOutputTokens" :options="outputOptions" @update:model-value="value => modelDraft.maxOutputTokens = Number(value)" /><em>使用默认 16K；思考与正文、工具调用共用该上限，高思考任务建议 32K 以上。</em></label>
              <label class="wide"><span>图片输入</span><label class="switch"><input type="checkbox" :checked="modelDraft.vision" @change="modelDraft.vision = ($event.target as HTMLInputElement).checked" /><span></span></label><em>标记后才能在“素材分析模型”中选择；Qwen3-VL 等视觉模型需开启。</em></label>
              <label><span>媒体协议</span><UiSelect :model-value="modelDraft.mediaProtocol" :options="MEDIA_PROTOCOL_OPTIONS" @update:model-value="value => modelDraft.mediaProtocol = String(value) as AgentMediaProtocol" /><em>生成图片、视频或语音时使用的厂商协议。</em></label>
              <label v-if="modelDraft.mediaProtocol === 'openai' && modelDraft.outputs.image"><span>图片接口</span><UiSelect :model-value="modelDraft.imageApi" :options="AGENT_IMAGE_APIS" @update:model-value="value => modelDraft.imageApi = String(value) as AgentImageApi" /><em>决定生图尺寸档位与返回格式。</em></label>
              <label class="wide"><span>媒体输出</span><div class="agent-media-toggles">
                <label class="switch"><input type="checkbox" :checked="modelDraft.outputs.image" @change="modelDraft.outputs.image = ($event.target as HTMLInputElement).checked" /><span></span></label><em>图片</em>
                <label class="switch"><input type="checkbox" :checked="modelDraft.outputs.video" @change="modelDraft.outputs.video = ($event.target as HTMLInputElement).checked" /><span></span></label><em>视频</em>
                <label class="switch"><input type="checkbox" :checked="modelDraft.outputs.audio" @change="modelDraft.outputs.audio = ($event.target as HTMLInputElement).checked" /><span></span></label><em>语音</em>
              </div><em>勾选后模型会出现在制作配置可选通道；OpenAI 兼容协议支持图片与语音，没有视频直连执行器。</em></label>
              <label class="wide"><span>思考</span><div class="agent-thinking-row"><UiSelect :model-value="modelDraft.thinking.level" :options="THINKING_LEVEL_OPTIONS" @update:model-value="onThinkingLevel" /><em>按接口厂商自动映射；部分兼容端点只支持思考开关，档位不生效；思考会占用单次输出上限</em></div><div v-if="modelDraft.thinking.level === 'custom'" class="agent-thinking-fields"><UiSelect :model-value="modelDraft.thinking.param || undefined" :options="thinkingParamOptions" placeholder="选择参数" @update:model-value="onThinkingParam" /><UiSelect v-if="thinkingValueOptions.length" :model-value="modelDraft.thinking.value || undefined" :options="thinkingValueOptions" placeholder="选择值" @update:model-value="value => modelDraft.thinking.value = String(value)" /><input v-else :value="modelDraft.thinking.value" class="ui-field" placeholder="填写值" @change="modelDraft.thinking.value = ($event.target as HTMLInputElement).value.trim()" /></div><em v-if="modelDraft.thinking.level === 'custom'">自定义参数原样并入请求体，不做映射。</em></label>
            </div>
            <div v-if="modelCheckText" class="agent-model-check">{{ modelCheckText }}</div>
            <div class="modal-foot"><button v-if="modelEditing && agentModels.find(item => item.id === modelEditing)?.keyCipher" class="btn danger" @click="clearEditingKey">清除已存密钥</button><div class="modal-foot-actions"><button class="btn primary" :disabled="modelCheckBusy || !modelDraft.name.trim() || !modelDraft.model.trim() || !modelDraft.baseUrl.trim()" @click="saveModel">校验并保存</button></div></div>
        </UiDialog>
        <div class="set-panel">
          <div class="agent-model-head"><div><b>持久授权</b><span>保存工具审批：本项目仅在当前制片工作台生效，始终作用于当前素材库；可随时撤销。</span></div></div>
          <div class="cap-approvals">
            <div v-for="item in toolApprovals" :key="item.id" class="cap-approval-row">
              <span class="mono">{{ item.tool }}</span>
              <span>{{ item.scope === 'always' ? '始终' : '本项目' }}</span>
              <span>{{ item.scope === 'always' ? '当前库所有项目' : '项目 ' + item.projectId }}</span>
              <button class="mini danger" @click="revokeToolApproval(item.id)">撤销</button>
            </div>
            <div v-if="!toolApprovals.length" class="cap-empty">没有持久授权；敏感工具仍会逐次确认。</div>
          </div>
        </div>
      </div>

      <div v-else-if="section === 'commands'" class="set-panel flat">
        <div class="hint-text" style="padding:0 2px 10px">在对话输入框键入 <b>/</b> 选择命令。命令只是提示模板：发送时把输入框正文填入 <code>$ARGUMENTS</code>，媒体意图只做标记，具体通道由制片工作台顶栏通道菜单决定；模板不绑定具体服务。</div>
        <div v-for="cmd in commands" :key="cmd.name" class="platform-card">
          <div class="platform-head">
            <div><b>/{{ cmd.name }}</b></div>
            <div class="platform-head-state">
              <label class="cap-switch" :title="cmd.enabled ? '停用命令' : '启用命令'"><span class="sr-only">启用</span><input type="checkbox" :checked="cmd.enabled" @change="toggleCommand(cmd, ($event.target as HTMLInputElement).checked)"><i></i></label>
            </div>
          </div>
          <div v-if="cmd.description" class="platform-hint"><span>{{ cmd.description }}</span></div>
          <div v-if="commandLegacyTools(cmd)" class="platform-hint"><span>模板仍在调用已移除的平台工具；请改为让助手用媒体生成完成，或重新插入默认模板。</span></div>
          <div class="platform-foot">
            <span class="hint-text">{{ cmd.mediaKind ? `媒体意图：${MEDIA_KIND_LABELS[cmd.mediaKind]}` : '普通对话' }} · 模板 {{ cmd.template.length }} 字</span>
            <button class="mini" @click="openEditCommand(cmd)">编辑</button>
            <button class="mini" @click="removeCommand(cmd.name)">删除</button>
          </div>
        </div>
        <div v-if="!commands.length" class="cap-empty">还没有命令；新建后可在对话中通过 / 调用。</div>
        <div style="padding-top:10px"><button class="btn primary" @click="openNewCommand">新建命令</button></div>
        <UiDialog :open="commandOpen" title="斜杠命令" content-class="cap-modal" hide-header @update:open="value => commandOpen = value">
          <div class="cap-modal-head"><div><b>{{ commandEditing ? '编辑命令' : '新建命令' }}</b><span>正文填入模板中的 $ARGUMENTS；模板未写占位符时追加到末尾。</span></div><button class="mini" @click="commandOpen = false">关闭</button></div>
          <div class="cap-modal-body">
            <div class="cap-form-row"><label>命令名</label><input v-model="commandDraft.name" class="ui-field" placeholder="例如 出图，不带 /"></div>
            <div class="cap-form-row"><label>显示名</label><input v-model="commandDraft.title" class="ui-field" placeholder="留空与命令名相同"></div>
            <div class="cap-form-row"><label>说明</label><input v-model="commandDraft.description" class="ui-field" placeholder="可选，显示在面板副标题"></div>
            <div class="cap-form-row"><label>媒体意图</label><UiSelect :model-value="commandDraft.mediaKind || '__none__'" :options="[{ value: '__none__', label: '无（普通对话）' }, { value: 'image', label: '生图' }, { value: 'video', label: '视频' }, { value: 'audio', label: '配音' }]" @update:model-value="value => commandDraft.mediaKind = value === '__none__' ? null : value as MediaKind" /></div>
            <div class="cap-form-row"><label>模板</label><textarea v-model="commandDraft.template" class="ui-field" rows="9" style="resize:vertical;font-family:var(--mono,monospace);font-size:12px;line-height:1.5"></textarea></div>
            <div class="cap-footnote">付费调用仍由 Agent 在对话中发起审批。</div>
          </div>
          <div class="modal-foot"><div class="modal-foot-actions"><button class="btn primary" @click="saveCommand">保存</button></div></div>
        </UiDialog>
      </div>

      <div v-else-if="section === 'data'" class="set-panel">
        <div class="set-row"><div class="set-label">素材库</div><div class="set-ctl"><span class="path">{{ state.library?.path || '未打开' }}</span><button class="mini" @click="openLibrary('open')">切换库</button></div></div>
        <div class="set-row"><div class="set-label">个体/道具</div><div class="set-ctl"><span class="path">{{ individual?.path || '未就绪' }}</span></div></div>
        <div class="set-row"><div class="set-label">数据库备份</div><div class="set-ctl"><button class="mini" :disabled="backupBusy" @click="createBackup">立即备份</button><button class="mini" @click="openBackupDialog">恢复备份</button><span class="hint-text">{{ backupSummary }}</span></div></div>
        <div class="set-row"><div class="set-label">运行日志</div><div class="set-ctl"><button class="mini" @click="openLogs">打开目录</button><span class="hint-text">按 5MB 或跨天滚动，保留 14 天、最多 30 份</span></div></div>
        <div class="set-row"><div class="set-label">说明</div><div class="set-ctl"><span class="hint-text">个体/道具随素材库独立存放；旧全局个体库首次迁入当前库，原目录保留备份。</span></div></div>
        <UiDialog :open="backupOpen" title="数据库备份" content-class="cap-modal" hide-header @update:open="value => value ? backupOpen = true : closeBackupDialog()">
          <div class="cap-modal-head"><div><b>恢复数据库备份</b><span>素材库与 AI 工作台分别快照；恢复前会自动备份当前库。</span></div><button class="mini" @click="closeBackupDialog">关闭</button></div>
          <div class="cap-modal-body backup-modal">
            <div v-if="!backups.length" class="cap-empty">尚无备份，先点“立即备份”创建。</div>
            <div v-for="item in backups" :key="backupKey(item)" class="backup-item" :class="{ on: backupPick === backupKey(item) }" @click="pickBackup(item)">
              <span class="backup-radio" :class="{ on: backupPick === backupKey(item) }"></span>
              <div class="backup-meta"><b>{{ item.scopeLabel }} · {{ fmtBackupTime(item.mtime) }}</b><span>{{ BACKUP_KIND_LABELS[item.kind] || item.kind }} · {{ fmtBackupSize(item.size) }}</span></div>
              <button class="mini" @click.stop="revealBackup(item)">打开位置</button>
            </div>
            <div class="hint-text">恢复会关闭对应数据库并用所选快照替换；当前库会先保存为“恢复前备份”，完成后界面自动重载。有运行中或排队任务时不能恢复。每个数据库最多保留自动 5 份、手动 3 份、恢复前 3 份，超出后自动清理最旧文件。</div>
          </div>
          <div class="modal-foot"><div class="modal-foot-actions">
            <button class="btn" @click="closeBackupDialog">取消</button>
            <button class="btn primary" :disabled="!backupPick || backupBusy" @click="restoreBackup">{{ backupConfirm ? '确认恢复并重载' : '恢复所选备份' }}</button>
          </div></div>
        </UiDialog>
      </div>
    </section>
  </div>
</template>

<style scoped>
.set-ctl .path.tw-path{max-width:none}
.set-group{font-size:11px;line-height:16px;color:var(--ink);letter-spacing:0;padding:7px 10px 2px;border-top:1px solid var(--line2);margin-top:2px}
.set-group.first{border-top:0;margin-top:0;padding-top:2px}
.tier{display:flex;align-items:center;gap:11px;padding:9px 12px;border-bottom:1px solid var(--line2);cursor:pointer}
.tier:last-child{border-bottom:0}
.tier.off{opacity:.55;cursor:not-allowed}
.tier.off .dot{border-style:dashed}
.tier .dot,.comp .dot{width:14px;height:14px;border:1.5px solid var(--line);border-radius:50%;flex:0 0 auto;background:var(--card)}
.comp .dot{cursor:pointer}
.comp .dot.frozen{border-style:dashed;background:var(--hover);cursor:not-allowed;pointer-events:none}
.tier.on .dot,.comp .dot.on{border-color:var(--primary);background:var(--primary);box-shadow:inset 0 0 0 3px var(--card)}
.tier-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.tier-main b{font-size:12px;font-weight:600}
.tier-meta{font-size:11px;color:var(--muted)}
.reg-row{position:relative}
.dl-inline{font-size:11px;color:var(--muted);white-space:nowrap}
.dl-edge{position:absolute;left:0;bottom:-1px;height:2px;background:var(--primary);transition:width .25s}
.group-note{font-size:11px;color:var(--muted);padding:7px 12px;border-top:1px solid var(--line2)}
.state-pill.warn{border-color:var(--warning-border);background:var(--warning-soft);color:var(--warning)}
.state-pill.fail{border-color:var(--danger-border);background:var(--danger-soft);color:var(--danger)}
.agent-model-controls{position:relative;display:flex;align-items:center;gap:7px;flex:none;margin-left:auto}
.agent-model-more{width:28px;height:30px;border:0;background:transparent;color:var(--muted);font-size:14px;line-height:1;cursor:pointer;border-radius:6px;padding:0}
.agent-model-more:hover{background:var(--surface-2);color:var(--ink)}
.agent-model-toggle{width:34px;height:18px;border-radius:12px;border:1px solid var(--line);background:var(--line);position:relative;cursor:pointer;flex:none;padding:0}
.agent-model-toggle span{position:absolute;left:1px;top:1px;width:14px;height:14px;border-radius:50%;background:var(--card);box-shadow:0 1px 2px rgba(0,0,0,.15);transition:transform .15s}
.agent-model-toggle.on{background:var(--primary);border-color:var(--primary)}
.agent-model-toggle.on span{transform:translateX(16px)}
.agent-model-check{font-size:11px;color:var(--muted);padding:0 13px 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-model-form .ui-select-trigger:disabled,.agent-model-form input:disabled{background:var(--surface-2);color:var(--muted)}
.agent-model-head{display:flex;align-items:flex-start;gap:10px;padding:13px 14px;border-bottom:1px solid var(--line2);background:var(--panel)}
.agent-model-head>div{display:flex;flex-direction:column;gap:2px;min-width:0}
.agent-model-head b{font-size:13px}
.agent-model-head span{font-size:11px;color:var(--muted)}
.agent-model-head .mini{margin-left:auto;flex:none}
.agent-model-list{padding:0;display:flex;flex-direction:column;gap:0}
.agent-model-card{display:flex;align-items:center;gap:9px;border:0;border-bottom:1px solid var(--line2);border-radius:0;background:transparent;padding:9px 14px;min-width:0}
.agent-model-card:last-of-type{border-bottom:0}
.agent-model-card.on{background:var(--info-soft)}
.agent-model-ico{width:28px;height:30px;border-radius:6px;background:var(--surface-2);color:var(--sub);display:grid;place-items:center;font-size:11px;flex:none}
.agent-model-card.on .agent-model-ico{background:var(--primary);color:var(--primary-fg)}
.agent-model-main{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.agent-model-main b{font-size:12px;color:var(--ink);display:flex;align-items:center;gap:5px;min-width:0}
.agent-model-badge{font-style:normal;font-size:11px;line-height:1;padding:2px 5px;border-radius:4px;border:1px solid var(--line2);background:var(--card);color:var(--ink);font-weight:500;flex:none}
.agent-model-main span{font-size:12px;color:var(--sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-model-main em{font-style:normal;font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-model-actions{display:flex;gap:4px;flex:none}
.agent-model-actions .mini{height:26px;font-size:12px;padding:0 8px}
.agent-model-actions .mini.danger{color:var(--bad)}
.agent-model-actions .mini.danger.pending{border-color:var(--bad);background:var(--bad-soft)}
.agent-model-empty{margin:2px 4px 6px;padding:14px;border:1px dashed var(--line);color:var(--muted);font-size:11px;text-align:center}
.agent-model-modal header{display:flex;align-items:flex-start;gap:10px;padding:11px 13px;border-bottom:1px solid var(--line)}
.agent-model-modal header>div{display:flex;flex-direction:column;gap:2px}
.agent-model-modal header b{font-size:13px}
.agent-model-modal header span{font-size:11px;color:var(--muted)}
.agent-model-modal header .mini{margin-left:auto}
.agent-model-modal header .agent-modal-actions{margin-left:auto;display:flex;align-items:center;gap:6px;flex:none}
.agent-model-modal header .agent-modal-actions .mini{margin-left:0;white-space:nowrap}
.agent-model-form{display:grid;grid-template-columns:1fr 1fr;gap:9px 12px;padding:13px;overflow:auto}
.agent-model-form label{display:flex;flex-direction:column;gap:3px;min-width:0}
.agent-model-form .wide{grid-column:1/-1}
.agent-model-form span{font-size:12px;color:var(--ink)}
.agent-model-form em{font-style:normal;font-size:11px;color:var(--muted);line-height:1.4}
.agent-media-toggles{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.agent-media-toggle{display:inline-flex;align-items:center;gap:6px}
.agent-media-toggles em{font-size:12px;color:var(--sub)}
.agent-thinking-row{display:flex;align-items:center;gap:8px}
.agent-thinking-row .ui-select-trigger{min-width:160px}
.agent-thinking-row em{font-size:12px;color:var(--sub)}
.agent-thinking-fields{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:2px}
.agent-model-head .agent-head-actions{display:flex;flex-direction:row;align-items:center;gap:6px;margin-left:auto;flex:none}
.agent-head-actions .mini{margin-left:0}
.media-defaults{display:flex;flex-direction:column;gap:6px;padding:9px 13px;border-bottom:1px solid var(--line2)}
.media-default-row{display:flex;align-items:center;gap:10px;font-size:11px;color:var(--muted)}
.media-default-row>span{width:60px;flex:none;color:var(--ink)}
.media-default-row .ui-select-trigger{min-width:220px;max-width:320px;flex:1}
.media-route-row{display:flex;align-items:center;gap:9px;padding:6px 13px;border-top:1px dashed var(--line)}
.media-route-main{display:flex;flex-direction:row;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;flex:1}
.media-route-main b{font-size:12px;font-weight:500}
.media-route-main span{font-size:11px;color:var(--muted)}
.media-route-main em{font-style:normal;font-size:11px;color:var(--warn);flex-basis:100%}
.media-route-actions{margin-left:auto;display:flex;align-items:center;gap:8px;flex:none}
.media-row-kinds{display:flex;gap:4px}
.media-row-kinds i{font-style:normal;font-size:11px;line-height:18px;padding:0 6px;border-radius:9px;border:1px solid var(--line2);background:var(--surface-2);color:var(--ink)}
.media-row-kinds i.off{background:transparent;border-color:var(--line);border-style:dashed;color:var(--muted)}
.media-config-line{display:flex;align-items:center;gap:10px;min-width:0}
.media-config-detail{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.media-route-switch{width:auto;flex:none;padding:0;gap:0}
.agent-local-note{font-size:11px;color:var(--muted);display:flex;align-items:center;gap:6px;padding:2px 0}
.agent-local-note .mini{height:26px;font-size:12px}
[data-theme="dark"] .agent-model-head{background:var(--surface-2)}
[data-theme="dark"] .agent-model-row-menu{background:var(--card)}
[data-theme="dark"] .agent-model-more:hover{background:var(--surface-2);color:var(--ink)}
[data-theme="dark"] .agent-model-toggle{background:var(--line);border-color:var(--line)}
[data-theme="dark"] .agent-model-form .ui-select-trigger:disabled,[data-theme="dark"] .agent-model-form input:disabled{background:var(--surface-2)}
[data-theme="dark"] .agent-model-card{background:var(--card);color:var(--ink)}
[data-theme="dark"] .agent-model-card.on{background:var(--info-soft)}
[data-theme="dark"] .agent-model-ico{background:var(--surface-2);color:var(--sub)}
[data-theme="dark"] .agent-model-card.on .agent-model-ico{background:var(--primary);color:var(--primary-fg)}

.cap-page{display:flex;flex-direction:column;min-width:0;max-width:680px}
.cap-toolbar{display:flex;align-items:center;gap:8px;margin-bottom:12px;flex-wrap:wrap}
.cap-filter{display:flex;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap}
.cap-filter .cap-search{width:220px;max-width:100%;flex:none}
.cap-summary{display:flex;align-items:center;gap:8px;color:var(--muted);font-size:11px;flex:1;min-width:0;flex-wrap:wrap}
.cap-summary b{font-weight:500;color:var(--sub)}
.cap-summary .sep{width:1px;height:10px;background:var(--line)}
.cap-dot{width:6px;height:6px;border-radius:50%;background:var(--muted);display:inline-block;margin-right:5px}
.cap-dot.ok{background:var(--success)}
.cap-dot.bad{background:var(--danger)}
.cap-dot.off{background:var(--muted)}
.cap-error{margin:0 0 10px;padding:7px 9px;border:1px solid var(--danger-border);background:var(--danger-soft);color:var(--danger);border-radius:6px;font-size:11px}
.cap-section{display:flex;align-items:center;gap:7px;font-size:12px;color:var(--sub);margin:12px 0 6px}
.cap-section:first-of-type{margin-top:0}
.cap-section span{font-size:11px;color:var(--muted)}
.cap-table{border:1px solid var(--line);border-radius:12px;background:var(--card);overflow:hidden}
.cap-row:focus-visible{outline:1px solid var(--accent);outline-offset:-1px}
.cap-row{display:grid;grid-template-columns:minmax(0,1fr) 46px 72px 138px 92px;gap:8px;align-items:center;min-height:48px;padding:5px 12px;border-top:1px solid var(--line2)}
.cap-row:first-child{border-top:0}
.cap-row:hover{background:var(--surface-2)}
.cap-name{min-width:0;display:flex;flex-direction:column;gap:1px}
.cap-name b{font-size:12px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cap-name small{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cap-tag{display:inline-flex;align-items:center;height:20px;padding:0 6px;border:1px solid var(--line2);border-radius:6px;background:var(--surface-2);color:var(--ink);font-size:11px;width:fit-content}
.cap-tag.builtin{background:var(--surface-2);border-color:var(--line-strong);color:var(--ink);font-weight:500}
.cap-status{display:inline-flex;align-items:center;font-size:11px;color:var(--sub);white-space:nowrap}
.cap-status.ok{color:var(--success)}
.cap-status.bad{color:var(--danger)}
.cap-status.idle{color:var(--sub)}
.cap-status.off{color:var(--muted)}
.cap-meta{font-size:11px;color:var(--sub);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cap-meta small{display:block;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cap-actions{display:flex;align-items:center;justify-content:flex-end;gap:4px;min-width:0}
.cap-actions .mini{height:26px;font-size:11px;padding:0 7px}
.cap-more{width:26px;height:26px;border:0;border-radius:6px;background:transparent;color:var(--muted);font-size:14px;line-height:1;cursor:pointer}
.cap-more:hover{background:var(--surface-2);color:var(--ink)}
.cap-muted{font-size:11px;color:var(--muted);white-space:nowrap}
.cap-empty{padding:16px 12px;text-align:center;font-size:11px;color:var(--muted);border-top:1px solid var(--line2)}
.cap-footnote{margin-top:10px;font-size:11px;color:var(--muted)}
.tool-toolbar{display:flex;align-items:center;gap:6px;margin-bottom:8px}
.tool-toolbar .ui-field{flex:1;min-width:0}
.tool-list{border:1px solid var(--line2);border-radius:8px;overflow:auto;max-height:min(300px,44vh)}
.tool-item{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-top:1px solid var(--line2);cursor:pointer}
.tool-item:first-child{border-top:0}
.tool-item:hover{background:var(--surface-2)}
.tool-item input{margin:2px 0 0;width:14px;height:14px;accent-color:var(--primary);flex:none}
.tool-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.tool-main b{font-size:12px;font-weight:500;color:var(--ink);font-family:Consolas,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tool-main small{font-size:11px;line-height:1.45;color:var(--sub);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.tool-perm{display:inline-flex;align-items:center;height:20px;padding:0 6px;border:1px solid var(--line2);border-radius:6px;background:var(--surface-2);color:var(--ink);font-size:11px;flex:none}
.tool-perm.write{border-color:var(--warning-border);background:var(--warning-soft);color:var(--warning)}
.tool-perm.destructive{border-color:var(--danger-border);background:var(--danger-soft);color:var(--danger)}
.tool-perm.unknown{border-color:var(--warning-border);background:var(--warning-soft);color:var(--warning)}
.tool-count{margin-right:auto;font-size:11px;color:var(--muted)}
.tool-drawer-body{flex:1;min-height:0;overflow:auto;padding:12px 16px}
.tool-drawer-body .tool-list{max-height:none}
.tool-drawer-foot{display:flex;align-items:center;gap:6px;padding:10px 16px;border-top:1px solid var(--line2);background:var(--panel);flex:none}
.tool-drawer-foot .btn{height:30px}
.cap-scan-paths{border:1px solid var(--line);border-radius:8px;overflow:auto;max-height:150px;background:var(--surface-2)}
.cap-scan-path{display:flex;justify-content:space-between;gap:10px;padding:6px 9px;border-top:1px solid var(--line2);font-size:11px;color:var(--sub)}
.cap-scan-path:first-child{border-top:0}
.cap-scan-path .mono{font-family:"Cascadia Mono",Consolas,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.backup-modal{display:flex;flex-direction:column;gap:6px;max-height:52vh}
.backup-item{display:flex;align-items:center;gap:9px;padding:7px 8px;border:1px solid var(--line2);border-radius:8px;background:var(--card);cursor:pointer;flex:none}
.backup-item:hover{border-color:var(--line)}
.backup-item.on{border-color:var(--accent-border);background:var(--accent-soft)}
.backup-radio{width:14px;height:14px;flex:none;border-radius:50%;border:1px solid var(--line-strong);display:grid;place-items:center;transition:border-color .15s,background-color .15s}
.backup-radio::after{content:"";width:6px;height:6px;border-radius:50%;background:var(--accent);opacity:0;transform:scale(.4);transition:opacity .12s,transform .15s cubic-bezier(.2,0,0,1)}
.backup-radio.on{border-color:var(--accent)}
.backup-radio.on::after{opacity:1;transform:scale(1)}
.backup-meta{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0}
.backup-meta b{font-size:12px;font-weight:500;color:var(--ink)}
.backup-meta span{font-size:11px;color:var(--muted)}
.cap-scan-list{margin-top:10px;border:0;box-shadow:inset 0 0 0 1px var(--line);border-radius:8px;overflow-y:auto;max-height:260px;scrollbar-width:none;outline:none}
.cap-scan-list::-webkit-scrollbar{display:none}
.cap-scan-all,.cap-scan-item{display:grid;grid-template-columns:16px minmax(0,1fr) auto;gap:9px;align-items:center;width:100%;padding:7px 9px;border:0;border-top:1px solid var(--line2);text-align:left;background:transparent}
.cap-scan-all{background:var(--surface-2);color:var(--sub);font-size:11px;border-top:0}
.cap-scan-item:hover{background:var(--surface-2)}
.cap-check{width:16px;height:16px;border:1px solid var(--line);border-radius:4px;background:var(--card);color:transparent;display:grid;place-items:center;font-size:11px;line-height:1}
.cap-check.on{background:var(--primary);border-color:var(--primary);color:var(--primary-fg)}
.cap-scan-name{display:flex;flex-direction:column;gap:1px;min-width:0}
.cap-scan-name b{font-size:12px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cap-scan-name small{font-size:11px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cap-form-row{display:grid;grid-template-columns:96px minmax(0,1fr);gap:10px;align-items:center;margin:9px 0}
.cap-form-row.top{align-items:flex-start}
.cap-form-row > label{font-size:12px;color:var(--ink)}
.cap-field{display:flex;align-items:center;gap:8px;min-width:0}
.cap-field input{flex:1;min-width:0}
.cap-unit{flex:none;font-size:11px;color:var(--muted);white-space:nowrap}
.cap-field-stack{display:flex;flex-direction:column;gap:4px;min-width:0}
.cap-auth-row{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
.cap-auth-row .cap-hint{flex:1;min-width:120px}
.cap-row-click{cursor:pointer}
.mono{font-family:"Cascadia Mono",Consolas,monospace;font-size:11px}
.cap-hint{font-size:11px;color:var(--muted)}
.cap-advanced{margin-top:10px;border-top:1px solid var(--line2);padding-top:9px}
.cap-advanced summary{font-size:12px;color:var(--sub);cursor:pointer;list-style:none;display:flex;align-items:center}
.cap-advanced summary::-webkit-details-marker{display:none}
.cap-advanced summary::after{content:"";width:6px;height:6px;border-right:1px solid var(--muted);border-bottom:1px solid var(--muted);transform:rotate(45deg);margin-left:auto;margin-right:2px;transition:transform .15s}
.cap-advanced[open] summary::after{transform:rotate(-135deg)}
.cap-advanced summary span{font-size:11px;color:var(--muted);margin-left:6px}
.cap-switch{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:7px 0;font-size:12px;color:var(--ink)}
.cap-switch input{display:none}
.cap-switch i{width:30px;height:18px;border-radius:12px;background:var(--surface-3);position:relative;flex:none}
.cap-switch i::after{content:"";position:absolute;left:2px;top:2px;width:14px;height:14px;border-radius:50%;background:var(--card);transition:left .15s}
.cap-switch input:checked + i{background:var(--primary)}
.cap-switch input:checked + i::after{left:14px}

.platform-card{border:1px solid var(--line2);border-radius:8px;background:var(--card);padding:10px 12px;margin-bottom:10px;display:flex;flex-direction:column;gap:8px}
.platform-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.platform-head div{display:flex;flex-direction:column;gap:2px}
.platform-head b{font-size:13px;color:var(--ink)}
.platform-head span{font-size:11px;color:var(--muted)}
.platform-head-state{flex-direction:row!important;align-items:center;gap:8px}
.platform-head-state .state-pill{font-size:11px}
.platform-hint{display:flex;align-items:center;gap:8px;padding:4px 0;font-size:11px;color:var(--sub)}
.platform-hint span{flex:1;min-width:0;overflow-wrap:anywhere}
.platform-hint code{font-family:"Cascadia Code","Consolas",monospace;font-size:11px}
.platform-foot{display:flex;align-items:center;gap:8px}
.license-list{display:flex;flex-direction:column;gap:5px;font-size:11px;color:var(--sub);line-height:1.55}
.cap-approvals .cap-approval-row{display:grid;grid-template-columns:minmax(0,1.4fr) 70px minmax(0,1fr) 54px;gap:8px;align-items:center;padding:7px 10px;border-bottom:1px solid var(--line2);font-size:11px;color:var(--sub)}
.cap-approvals .cap-approval-row:last-child{border-bottom:0}
.cap-approvals .cap-approval-row .mini{justify-self:end}
.platform-foot .hint-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.set-body .set-head h2{font-size:20px}
.set-body .set-head p{font-size:12px}
.set-body .set-row{font-size:12px}
.set-body .set-label{font-size:12px}
.set-body .set-ctl{font-size:12px}
.set-body .hint-text{font-size:11px}
.set-body .comp-head,.set-body .group-title{font-size:11px}
.set-body .platform-head b,.set-body .comp-main b,.set-body .tier-main b{font-size:12px}

.set-item{color:var(--ink)}
.set-item .set-ico{color:var(--sub)}
.set-item.on{background:var(--info-soft);color:var(--info);font-weight:600}
.set-item.on .set-ico{color:var(--info)}
.mini:not(.primary):not(.accent):not(.danger):not([disabled]){background:var(--card);border:1px solid var(--line-strong);color:var(--ink);box-shadow:none}
.mini:not(.primary):not(.accent):not(.danger):not([disabled]):hover{background:var(--surface-2);border-color:var(--line-input-hover);color:var(--ink)}
.set-ctl input.th-range{accent-color:var(--primary)}
.agent-params .set-ctl{flex-wrap:nowrap}
.agent-params :deep(.set-ctl > .ui-select-trigger){width:140px;flex:none}
.agent-params :deep(.set-ctl > .ui-select-trigger > span){min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.agent-params .hint-text{flex:1 1 0;min-width:0;line-height:1.5}
</style>
