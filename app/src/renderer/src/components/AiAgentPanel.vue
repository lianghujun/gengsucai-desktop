<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import UiDialog from '../ui/UiDialog.vue'
import UiMenu from '../ui/UiMenu.vue'
import UiPopover from '../ui/UiPopover.vue'
import UiSelect from '../ui/UiSelect.vue'
import AgentMarkdown from './AgentMarkdown.vue'
import UiIcon from './UiIcon.vue'
import WorkspaceEntryIcon from './WorkspaceEntryIcon.vue'
import { load, notify, state } from '../store'
import { ipcErrorMessage, plainForIpc, api } from '../ipc'
import { fmtBytes } from '../format'
import { resolveRecentPaletteItems } from '../agentPalette'
import { workspaceIconKind, workspacePathLabel, type WorkspaceIconKind, type WorkspaceItem } from '../workspaceTree'
import { AGENT_GOAL_LIMIT_OPTIONS, AGENT_GOAL_TOKEN_OPTIONS, AGENT_GOAL_TURN_OPTIONS, AGENT_TRUNCATED_MESSAGE, DEFAULT_AGENT_SETTINGS, resolvedContextWindow, type AgentAttachment, type AgentAutoOrigin } from '../../../shared/agent'
import type { AgentProjectConfigView } from '../../../shared/ai'
import { expandSlashCommand } from '../../../shared/commands'

const props = withDefaults(defineProps<{ projectId?: number; mode?: 'project' | 'library' }>(), { projectId: 0, mode: 'project' })
const emit = defineEmits<{
  session: [id: string]
  'open-workspace': [payload: { sessionId: string; path: string }]
  'open-ref': [payload: { kind: string; id: string; sessionId: string }]
}>()
const libraryMode = computed(() => props.mode === 'library')
const composerPlaceholder = computed(() => busy.value
  ? '输入插话，Enter 加入队列；点队列里的「插话」立即送入；Shift+Enter 换行'
  : libraryMode.value ? '问素材、找个体、触发解析… Shift+Enter 换行' : '让助手改镜头、写剧本… 输入 @ 引用文件')
const history = ref<any>({ sessionId: '', sessions: [], compactions: [], contextUsage: { usedTokens: 0, budget: 0, percent: 0 }, turns: [], messages: [], summary: null })
const projectConfig = ref<AgentProjectConfigView | null>(null)
watch(() => history.value?.sessionId, id => emit('session', String(id || '')), { immediate: true })
const outline = ref<any>(null)
const busy = ref(false)
const editor = ref<HTMLElement | null>(null)
const search = ref<HTMLInputElement | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const attachments = ref<AgentAttachment[]>([])
const chatDragActive = ref(false)
const expandedThoughts = ref<Record<string, boolean>>({})
const streamThinking = ref('')
const streamContent = ref('')
const streaming = ref(false)
const liveTools = ref<any[]>([])
const liveSteps = ref<any[]>([])
let contentBuffer = ''
let contentTimer = 0
let thinkingBuffer = ''
let thinkingTimer = 0

function flushContentBuffer(): void {
  if (contentTimer) { window.clearTimeout(contentTimer); contentTimer = 0 }
  if (!contentBuffer) return
  streamContent.value += contentBuffer
  contentBuffer = ''
  scrollToBottomSoon()
}

function queueContentDelta(text: string): void {
  if (!text) return
  contentBuffer += text
  if (contentTimer) return
  contentTimer = window.setTimeout(() => {
    contentTimer = 0
    flushContentBuffer()
  }, 80)
}

function flushThinkingBuffer(): void {
  if (thinkingTimer) { window.clearTimeout(thinkingTimer); thinkingTimer = 0 }
  if (!thinkingBuffer) return
  const text = thinkingBuffer
  thinkingBuffer = ''
  const last = liveSteps.value[liveSteps.value.length - 1]
  if (last?.kind === 'thinking') liveSteps.value = [...liveSteps.value.slice(0, -1), { ...last, text: last.text + text }]
  else liveSteps.value = [...liveSteps.value, { kind: 'thinking', text }]
  scrollToBottomSoon()
}

function queueThinkingDelta(text: string): void {
  if (!text) return
  thinkingBuffer += text
  if (thinkingTimer) return
  thinkingTimer = window.setTimeout(() => {
    thinkingTimer = 0
    flushThinkingBuffer()
  }, 80)
}

function flushStreamBuffers(): void {
  flushThinkingBuffer()
  flushContentBuffer()
}

function resetStreamBuffers(): void {
  if (contentTimer) { window.clearTimeout(contentTimer); contentTimer = 0 }
  if (thinkingTimer) { window.clearTimeout(thinkingTimer); thinkingTimer = 0 }
  contentBuffer = ''
  thinkingBuffer = ''
}
const inlineError = ref('')
const inlineNotice = ref('')
type AgentOutgoingDraft = { content: string; refs: any[]; attachments: AgentAttachment[]; draftHtml?: string; planMode?: boolean; goal?: boolean; sessionId?: string }
const lastDraft = ref<AgentOutgoingDraft | null>(null)
const approvalCall = ref<any>(null)
const readUser = ref<any>(null)
const queue = ref<any[]>([])
const goal = ref<any>(null)
const goalArmed = ref(false)
const goalEditing = ref(false)
const goalDraft = ref('')
const goalSaving = ref(false)
const planArmed = ref(false)
const questionCall = ref<any>(null)
const questionSelected = ref<string[]>([])
const questionOther = ref('')
const editingQueueId = ref<string | null>(null)
const editingQueueText = ref('')
const queueDragIndex = ref<number | null>(null)
const composerEl = ref<HTMLElement | null>(null)
const composerShellEl = ref<HTMLElement | null>(null)
const composerHeight = ref(176)
const editorHeight = ref<number | null>(null)
const composerResizing = ref(false)
const composerGlowX = ref('50%')
let composerObserver: ResizeObserver | null = null
const chatBottomPad = computed(() => Math.max(176, composerHeight.value + 12))
const COMPOSER_MIN = 54
const COMPOSER_MAX = 420
const COMPOSER_STORE = 'gengshipin:agent-composer-heights'
const goalProgress = computed(() => {
  if (!goal.value) return ''
  const turns = Number(goal.value.turnsUsed || 0)
  return Number(goal.value.maxTurns) > 0 ? `${turns}/${goal.value.maxTurns} 次推进` : `${turns} 次推进 · 不限`
})
const goalStatusText = computed(() => ({
  running: '进行中',
  paused: '已暂停',
  completed: '已完成',
  cancelled: '已取消',
  failed: '失败'
} as Record<string, string>)[String(goal.value?.status || '')] || '')
const goalCountText = computed(() => {
  if (!goal.value) return ''
  const used = Number(goal.value.turnsUsed || 0)
  const max = Number(goal.value.maxTurns || 0)
  return max > 0 ? `${used}/${max}` : `${used}/∞`
})
const questionCanSubmit = computed(() => Boolean(questionSelected.value.length || questionOther.value.trim()))
const goalBudgetText = computed(() => {
  if (!goal.value) return ''
  const limit = Number(goal.value.limitMs) > 0 ? `${Math.round(Number(goal.value.limitMs) / 60000)} 分钟` : '不限时'
  const tokens = Number(goal.value.tokenBudget) > 0
    ? `${fmtTokens(Number(goal.value.usedTokens || 0))} / ${fmtTokens(Number(goal.value.tokenBudget))} token`
    : `${fmtTokens(Number(goal.value.usedTokens || 0))} token · 不限`
  return `${limit} · ${tokens}`
})
const goalDefaultTurns = computed(() => {
  const value = Number(state.settings.agent?.goalTurns)
  return (AGENT_GOAL_TURN_OPTIONS as readonly number[]).includes(value) ? value : DEFAULT_AGENT_SETTINGS.goalTurns
})
const goalLimitMs = computed(() => {
  const value = Number(state.settings.agent?.goalLimitMs)
  return (AGENT_GOAL_LIMIT_OPTIONS as readonly number[]).includes(value) ? value : DEFAULT_AGENT_SETTINGS.goalLimitMs
})
const goalTokenBudget = computed(() => {
  const value = Number(state.settings.agent?.goalTokenBudget)
  return (AGENT_GOAL_TOKEN_OPTIONS as readonly number[]).includes(value) ? value : DEFAULT_AGENT_SETTINGS.goalTokenBudget
})
const goalBarVisible = computed(() => !goalArmed.value && (goal.value?.status === 'running' || goal.value?.status === 'paused'))
const goalEditDirty = computed(() => goalEditing.value && goalDraft.value.trim().length > 0 && goalDraft.value.trim() !== String(goal.value?.objective || '').trim())
const goalTagTitle = computed(() => {
  if (goalArmed.value) {
    return `目标模式：发送后启动，默认${goalDefaultTurns.value === 0 ? '不限推进次数' : ` ${goalDefaultTurns.value} 次推进`}；悬停后点击删除可退出`
  }
  if (!goal.value) return ''
  const reason = goal.value.status === 'paused' && goal.value.error ? `\n原因：${goal.value.error}` : ''
  return `目标：${cleanLegacyTitle(goal.value.objective)}\n状态：${goalStatusText.value} · ${goalProgress.value}\n${goalBudgetText.value}${reason}`
})
const planTagTitle = '计划模式：先列可执行计划，再从第一步开始执行'
async function toggleGoalState(): Promise<void> {
  if (goalArmed.value) return
  if (goal.value?.status === 'running') await pauseGoal()
  else if (goal.value?.status === 'paused') {
    if (history.value?.resume?.question) {
      notify({ title: '请先回答问题', message: '回答后目标会从断点继续。', kind: 'warning' })
      return
    }
    await resumeGoal()
  }
}
function removeGoalTag(): void {
  goalArmed.value = false
}
function openGoalEdit(): void {
  if (!goal.value) return
  goalDraft.value = String(goal.value.objective || '')
  goalEditing.value = true
}
async function saveGoalEdit(): Promise<void> {
  if (!goalEditDirty.value || goalSaving.value) return
  goalSaving.value = true
  try {
    const next = await api.agentGoalUpdate(props.projectId, goalDraft.value.trim(), sessionId.value || undefined)
    if (next) goal.value = next
    goalEditing.value = false
  } catch (error: any) {
    notify({ title: '保存目标失败', message: ipcErrorMessage(error), kind: 'error' })
  } finally {
    goalSaving.value = false
  }
}
function cleanLegacyTitle(value: unknown): string {
  const raw = String(value || '')
  if (!/(?:^|\r?\n)×(?=\r?\n|$)/.test(raw)) return raw
  return raw.split(/\r?\n/).filter(line => line.trim() !== '×').join(' ').replace(/\s+/g, ' ').trim()
}
function userMessageText(message: any): string {
  const raw = String(message?.content || '')
  if (!/(?:^|\r?\n)×(?=\r?\n|$)/.test(raw)) return raw
  const labels = new Set<string>((message?.refs || []).map((ref: any) => String(ref?.label || '').trim()).filter(Boolean))
  const lines = raw.split(/\r?\n/).filter(line => line.trim() !== '×')
  while (lines.length && labels.has(lines[0].trim())) lines.shift()
  return lines.join('\n').trim()
}
function splitCommandText(value: unknown): { text: string; commands: string[] } {
  const names = new Set<string>((state.settings.commands || []).map((item: any) => String(item.name || '')).filter(Boolean))
  const commands: string[] = []
  const lines: string[] = []
  for (const line of String(value || '').split(/\r?\n/)) {
    const match = /^\s*\/([^\s/]+)\s*(.*)$/.exec(line)
    if (match && names.has(match[1])) {
      commands.push(`/${match[1]}`)
      if (match[2].trim()) lines.push(match[2].trim())
    } else {
      lines.push(line)
    }
  }
  return { text: lines.join('\n').trim(), commands }
}
function userMessageParts(message: any): { text: string; commands: string[] } {
  return splitCommandText(userMessageText(message))
}
const SYSTEM_ORIGIN_LABELS: Record<string, string> = {
  background: '后台任务回传',
  auto_continue: '自动续跑',
  goal: '目标续跑',
  resume: '断点续跑'
}
function systemOriginLabel(origin: unknown): string {
  return SYSTEM_ORIGIN_LABELS[String(origin || '')] || '系统消息'
}
function isSystemInstructionLine(line: string): boolean {
  const text = line.trim()
  if (!text) return false
  return text.startsWith('请核对结果，并按用户要求完成登记等收尾步骤')
    || text === '请核对结果并继续后续步骤。'
    || text.startsWith('目标未在运行（已暂停或已结束）')
    || text.startsWith('请从上一轮结果继续，不要重复已完成步骤')
}
function systemRowParts(content: unknown, origin?: unknown): { summary: string; detail: string; copy: string } {
  const text = String(content || '')
    .trim()
    .replace(/^【后台任务】\s*/, '')
    .replace(/^【自动续跑】\s*/, '')
    .replace(/^继续推进目标：\s*/, '')
  const lines = text.split(/\r?\n/).map(line => line.trimEnd()).filter(line => line.trim() && !isSystemInstructionLine(line))
  let summary = lines[0]?.trim() || '系统消息'
  let rest = lines.slice(1)
  if (origin === 'background') {
    const index = summary.search(/[：:]/)
    if (index > 0) {
      const label = summary.slice(0, index).trim()
      const body = summary.slice(index + 1).trim()
      if (label) {
        summary = label
        if (body) rest = [body, ...rest]
      }
    }
  }
  const detail = rest.join('\n').trim()
  return { summary, detail, copy: lines.join('\n') || summary }
}
function systemSummaryText(content: unknown, origin?: unknown): string {
  return systemRowParts(content, origin).summary
}
function systemDetailText(content: unknown, origin?: unknown): string {
  return systemRowParts(content, origin).detail
}
function systemExpandable(content: unknown, origin?: unknown): boolean {
  return !!systemRowParts(content, origin).detail
}
function systemDetailParts(detail: string): { key: string; text: string; target?: string }[] {
  const text = String(detail || '')
  if (!text) return []
  const parts: { key: string; text: string; target?: string }[] = []
  const pattern = /\/freevideo\/agent\/v1\/library\/[^\s，。；：、！？（）【】《》「」『』"'<>`]+|(?:^|(?<=[\s（(：:]))(?:out|in|tmp|source)\/[^\s，。；：、！？（）【】《》「」『』"'<>`]+/g
  let last = 0
  let index = 0
  for (const match of text.matchAll(pattern)) {
    const raw = match[0]
    const at = match.index ?? 0
    if (at > last) parts.push({ key: `t${index++}`, text: text.slice(last, at) })
    parts.push({ key: `p${index++}`, text: raw, target: raw })
    last = at + raw.length
  }
  if (last < text.length) parts.push({ key: `t${index++}`, text: text.slice(last) })
  return parts
}
const expandedSystem = ref<Record<string, boolean>>({})
function systemOpen(key: string): boolean {
  return !!expandedSystem.value[key]
}
function toggleSystem(key: string, expandable: boolean): void {
  if (!expandable) return
  expandedSystem.value = { ...expandedSystem.value, [key]: !expandedSystem.value[key] }
}
function userClamped(message: any): boolean {
  const text = userMessageText(message)
  return text.length > 260 || (text.match(/\n/g) || []).length > 5
}
function stripToolDigest(value: unknown): string {
  return String(value || '').replace(/\n*\[操作记录\]\n[\s\S]*$/, '').trim()
}
function assistantText(message: any): string {
  const text = stripToolDigest(message?.content)
  return text || '（本轮无文字总结）'
}
function openUserMessage(message: any): void {
  if (!message || message.role !== 'user' || !userClamped(message)) return
  const selection = window.getSelection()
  if (selection && selection.toString()) return
  readUser.value = message
}
const mediaPreview = ref<string | null>(null)
const savingImage = ref(false)
const previewIsGenerated = computed(() => !!mediaPreview.value && /^data:image\//i.test(mediaPreview.value))
const variantParent = computed(() => state.selectedId && state.detail?.kind === 'image' && !(state.detail as any)?.parentId ? state.selectedId : null)
const individualSaveOpen = ref(false)
const individualSaveImage = ref<string | null>(null)
const individualSaveMode = ref<'view' | 'ref'>('view')
const individualOptions = ref<any[]>([])
const individualTargetId = ref<number | null>(null)
const individualSlot = ref<'head' | 'front' | 'back' | 'side'>('front')
const SLOT_LABELS: Record<string, string> = { head: '头部', front: '正面', back: '背面', side: '侧面' }
const slotOptions = Object.entries(SLOT_LABELS).map(([value, label]) => ({ value, label }))
const selectedIndividual = computed(() => individualOptions.value.find(item => item.id === individualTargetId.value) || null)
const slotOccupied = computed(() => !!selectedIndividual.value?.views?.some((view: any) => view.kind === individualSlot.value))
async function openIndividualSave(mode: 'view' | 'ref'): Promise<void> {
  if (!mediaPreview.value) return
  try {
    individualOptions.value = await api.individualsList()
    if (!individualTargetId.value || !individualOptions.value.some(item => item.id === individualTargetId.value)) individualTargetId.value = individualOptions.value[0]?.id || null
    individualSaveImage.value = mediaPreview.value
    mediaPreview.value = null
    individualSaveMode.value = mode
    individualSaveOpen.value = true
  } catch (error: any) {
    notify({ title: '读取个体失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}
async function saveGeneratedToIndividual(): Promise<void> {
  if (!individualSaveImage.value || !individualTargetId.value || savingImage.value) return
  savingImage.value = true
  try {
    if (individualSaveMode.value === 'view') {
      await api.individualSaveGeneratedView({
        image: individualSaveImage.value,
        individualId: individualTargetId.value,
        slot: individualSlot.value,
        title: 'AI 生成视图',
        replace: true
      })
      notify({ title: '已存入' + SLOT_LABELS[individualSlot.value] + '视图', message: '已按新图解析并合并外观特征。', kind: 'success', surface: 'toast' })
    } else {
      await api.individualSaveGeneratedRef({ image: individualSaveImage.value, individualId: individualTargetId.value })
      notify({ title: '已存入个体参考图', kind: 'success', surface: 'toast' })
    }
    individualSaveOpen.value = false
    individualSaveImage.value = null
    window.dispatchEvent(new CustomEvent('individuals:changed'))
  } catch (error: any) {
    notify({ title: '存入个体失败', message: ipcErrorMessage(error), kind: 'error' })
  } finally {
    savingImage.value = false
  }
}
async function savePreviewImage(parentAssetId: number | null): Promise<void> {
  if (!mediaPreview.value || savingImage.value) return
  savingImage.value = true
  try {
    const saved = await api.saveGeneratedImage({ image: mediaPreview.value, title: 'AI 生成图片', parentAssetId })
    mediaPreview.value = null
    notify({ title: saved?.reused ? '素材已存在，已定位' : parentAssetId ? '已存为场景变体' : '已保存为素材', kind: 'success', surface: 'toast' })
    await load()
  } catch (error: any) {
    notify({ title: '保存失败', message: ipcErrorMessage(error), kind: 'error' })
  } finally {
    savingImage.value = false
  }
}
const autonomy = computed(() => state.settings.agent?.autonomy || 'smart')
const AUTONOMY_LABELS: Record<string, string> = { chat: '每次询问', smart: '自动审批', full: '完全访问' }
const autonomyItems = computed(() => [
  { key: 'chat', label: '每次询问', hint: '执行命令、修改工作区外文件或访问网络前，始终询问', active: autonomy.value === 'chat' },
  { key: 'smart', label: '自动审批', hint: '仅在检测到潜在风险时询问', active: autonomy.value === 'smart' },
  { key: 'full', label: '完全访问', hint: '不再询问，可自由访问你的文件、终端和网络', danger: true, active: autonomy.value === 'full' }
])
async function setAutonomy(value: string): Promise<void> {
  try {
    await api.updateSettings(plainForIpc({ agent: { ...state.settings.agent, autonomy: value } }))
  } catch (error: any) {
    notify({ title: '档位切换失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}
async function decideApproval(allow: boolean, scope: 'once' | 'project' | 'always' = 'once'): Promise<void> {
  const call = approvalCall.value
  if (!call) return
  approvalCall.value = null
  try { await api.agentApprove(props.projectId, call.id, allow, scope) } catch {}
}
type AgentPaletteCategory = 'recent' | 'command' | 'episode' | 'cast' | 'skill' | 'mcp' | 'file' | 'library'
const palette = ref(false)
const paletteCategory = ref<AgentPaletteCategory>('recent')
const paletteQuery = ref('')
const paletteActive = ref(0)
const paletteTrigger = ref('')
const paletteSkills = ref<any[]>([])
const paletteMcps = ref<any[]>([])
const recentRefs = ref<any[]>([])
type PaletteFileScope = 'root' | 'project' | 'workspace'
interface PaletteFileItem {
  key: string
  scope: PaletteFileScope
  targetScope?: 'project' | 'workspace'
  path: string
  label: string
  isDir: boolean
  type: string
  refKind: 'project' | 'workspace'
  refPath: string
  icon: WorkspaceIconKind
}
const paletteFileScope = ref<PaletteFileScope>('root')
const paletteFileDir = ref('')
const paletteFileLoading = ref(false)
const paletteProjectItems = ref<WorkspaceItem[]>([])
const paletteWorkspaceItems = ref<WorkspaceItem[]>([])
const paletteProjectExists = ref(false)
const paletteWorkspaceExists = ref(false)
const sessionMenuOpen = ref(false)
let savedRange: Range | null = null
let offEvent: (() => void) | null = null

const messages = computed(() => history.value?.messages || [])
const backgroundTasks = computed(() => (Array.isArray(state.tasks) ? state.tasks : [])
  .filter((task: any) => task?.kind === 'agent-job'
    && task?.projectId === props.projectId
    && task?.sessionId === (sessionId.value || history.value?.sessionId)
    && (task.status === 'queued' || task.status === 'running')))
const wakePlan = ref<{ reason: string; readyAt: number } | null>(null)
const wakeNow = ref(Date.now())
let wakeTick: ReturnType<typeof setInterval> | null = null
const wakeLabel = computed(() => backgroundTasks.value.length ? '巡检' : '自动续跑')
const wakeText = computed(() => {
  const plan = wakePlan.value
  if (!plan) return ''
  const ms = Math.max(0, plan.readyAt - wakeNow.value)
  const total = Math.ceil(ms / 1000)
  const mm = String(Math.floor(total / 60)).padStart(2, '0')
  const ss = String(total % 60).padStart(2, '0')
  return `${ms > 0 ? `剩余 ${mm}:${ss}` : '即将开始'} · ${previewText(plan.reason)}`
})
watch(() => wakePlan.value?.readyAt ?? 0, readyAt => {
  if (wakeTick) { clearInterval(wakeTick); wakeTick = null }
  if (!readyAt) return
  wakeNow.value = Date.now()
  wakeTick = setInterval(() => { wakeNow.value = Date.now() }, 1000)
})
const sessions = computed(() => history.value?.sessions || [])
const compactions = computed(() => history.value?.compactions || [])
const historyTimeline = computed(() => {
  const toTime = (value: any): number => {
    if (typeof value === 'number') return value
    const parsed = Date.parse(String(value || ''))
    return Number.isNaN(parsed) ? 0 : parsed
  }
  const items: any[] = messages.value.map((message: any) => ({ kind: 'message', key: `msg-${message.id}`, createdAt: toTime(message.createdAt), message }))
  for (const compaction of compactions.value) items.push({ kind: 'compaction', key: `cmp-${compaction.id}`, createdAt: toTime(compaction.createdAt), compaction })
  items.sort((a, b) => a.createdAt - b.createdAt)
  return items
})
const minimapHover = ref<number | null>(null)
const turnCards = computed(() => {
  const list = messages.value
  const turns: any[] = []
  let current: any = null
  for (const message of list) {
    if (message.role === 'user' || !current) {
      current = { id: message.turnId || String(message.id), startId: message.id, time: message.createdAt, user: message, assistant: null }
      turns.push(current)
    } else {
      current.assistant = message
    }
  }
  return turns.map((turn, index) => ({
    ...turn,
    index,
    userText: turn.user?.origin ? previewText(`${systemOriginLabel(turn.user.origin)} · ${systemSummaryText(turn.user.content, turn.user.origin)}`) : previewText(turn.user?.content || ''),
    assistantText: previewText(stripToolDigest(turn.assistant?.content))
  }))
})
const visibleTurns = computed(() => {
  const list = turnCards.value.slice(-20)
  const gap = 14
  return list.map((turn, slot) => ({ ...turn, slot, tickTop: (slot - (list.length - 1) / 2) * gap }))
})
const truncatedNotice = computed(() => {
  if (inlineNotice.value) return inlineNotice.value
  if (busy.value) return ''
  const list = turnCards.value
  if (!list[list.length - 1]?.assistant?.truncated) return ''
  const turns = history.value?.turns || []
  return String(turns[turns.length - 1]?.error || AGENT_TRUNCATED_MESSAGE)
})
const hoveredTurn = computed(() => visibleTurns.value.find(turn => turn.index === minimapHover.value) || null)
const activeTurn = computed(() => {
  const list = turnCards.value
  const el = chatEl.value
  void scrollState.value
  if (!list.length || !el) return 0
  if (el.scrollHeight - el.scrollTop - el.clientHeight <= 8) return list.length - 1
  const top = el.getBoundingClientRect().top + 8
  const indexByStart = new Map<string, number>()
  list.forEach((turn, index) => indexByStart.set(String(turn.startId), index))
  const nodes: { index: number; node: HTMLElement }[] = []
  for (const node of Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]'))) {
    const index = indexByStart.get(node.dataset.messageId || '')
    if (index !== undefined) nodes.push({ index, node })
  }
  let low = 0
  let high = nodes.length - 1
  let active = 0
  while (low <= high) {
    const mid = (low + high) >> 1
    if (nodes[mid].node.getBoundingClientRect().top <= top) {
      active = nodes[mid].index
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return active
})
function previewText(value: string): string {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 64)
}
function lineWidth(turn: any): number {
  if (minimapHover.value == null) return turn.index === activeTurn.value ? 20 : 13
  const hovered = hoveredTurn.value
  if (!hovered) return 13
  return Math.max(9, 28 - Math.abs(turn.slot - hovered.slot) * 6)
}
function scrollToTurn(turn: any): void {
  if (!turn || !chatEl.value) return
  const chat = chatEl.value
  const el = chat.querySelector(`[data-message-id="${turn.startId}"]`) as HTMLElement | null
  if (el) {
    const offset = el.getBoundingClientRect().top - chat.getBoundingClientRect().top + chat.scrollTop
    chat.scrollTo({ top: Math.max(0, offset - 8), behavior: 'auto' })
  }
  minimapHover.value = turn.index
}
function readComposerHeights(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(COMPOSER_STORE) || '{}')
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out: Record<string, number> = {}
    for (const [key, value] of Object.entries(raw)) {
      const height = Number(value)
      if (Number.isFinite(height) && height >= COMPOSER_MIN && height <= COMPOSER_MAX) out[key] = height
    }
    return out
  } catch {
    return {}
  }
}
function composerKey(): string {
  return `${props.projectId}:${sessionId.value || 'new'}`
}
function clampComposerHeight(value: number): number {
  const panel = panelEl.value?.clientHeight || 0
  const max = panel > 0 ? Math.max(COMPOSER_MIN, Math.min(COMPOSER_MAX, panel - 180)) : COMPOSER_MAX
  return Math.round(Math.min(max, Math.max(COMPOSER_MIN, Number.isFinite(value) ? value : COMPOSER_MIN)))
}
function saveComposerHeight(): void {
  if (editorHeight.value == null) return
  try {
    const all = readComposerHeights()
    all[composerKey()] = editorHeight.value
    localStorage.setItem(COMPOSER_STORE, JSON.stringify(all))
  } catch {}
}
function restoreComposerHeight(): void {
  const stored = readComposerHeights()[composerKey()]
  editorHeight.value = stored ? clampComposerHeight(stored) : null
  void nextTick(autoGrowEditor)
}
function resetComposerHeight(): void {
  editorHeight.value = null
  try {
    const all = readComposerHeights()
    delete all[composerKey()]
    localStorage.setItem(COMPOSER_STORE, JSON.stringify(all))
  } catch {}
  autoGrowEditor()
}
function reapplyComposerHeight(): void {
  if (editorHeight.value == null) return
  autoGrowEditor()
}
function setComposerGlow(event: PointerEvent): void {
  const rect = composerShellEl.value?.getBoundingClientRect()
  if (!rect || !rect.width) return
  const edge = Math.min(38, rect.width / 2)
  composerGlowX.value = `${Math.round(Math.max(edge, Math.min(rect.width - edge, event.clientX - rect.left)))}px`
}
function startComposerResize(event: PointerEvent): void {
  if (event.button !== 0) return
  event.preventDefault()
  const startY = event.clientY
  const startHeight = editor.value?.offsetHeight || COMPOSER_MIN
  let moved = false
  composerResizing.value = true
  setComposerGlow(event)
  document.body.style.cursor = 'row-resize'
  document.body.style.userSelect = 'none'
  const onMove = (moveEvent: PointerEvent) => {
    setComposerGlow(moveEvent)
    if (!moved && Math.abs(moveEvent.clientY - startY) < 2) return
    moved = true
    editorHeight.value = clampComposerHeight(startHeight + startY - moveEvent.clientY)
    autoGrowEditor()
  }
  const onUp = () => {
    composerResizing.value = false
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    if (moved) saveComposerHeight()
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
}
function autoGrowEditor(): void {
  const el = editor.value
  if (!el) return
  if (editorHeight.value != null) {
    el.style.height = clampComposerHeight(editorHeight.value) + 'px'
    return
  }
  el.style.height = 'auto'
  el.style.height = Math.min(160, Math.max(54, el.scrollHeight)) + 'px'
}
const agentModels = computed(() => state.settings.agent?.models || [])
const chatModels = computed(() => agentModels.value.filter((model: any) => model.enabled !== false))
const activeModelId = computed(() => {
  if (libraryMode.value) return state.settings.agent?.activeModelId || null
  return projectConfig.value?.chatModelId || state.settings.agent?.activeModelId || null
})
const currentSessionTitle = computed(() => {
  const current = sessions.value.find((item: any) => item.id === (sessionId.value || history.value?.sessionId))
  return cleanLegacyTitle(current?.title) || '新会话'
})
const contextUsage = computed(() => {
  const raw = history.value?.contextUsage || { usedTokens: 0, budget: 0, percent: 0 }
  const model = agentModels.value.find((item: any) => item.id === activeModelId.value)
  const budget = model ? resolvedContextWindow(model) : (Number(raw.budget) || 0)
  const usedTokens = Number(raw.usedTokens) || 0
  const percent = budget > 0 ? Math.min(100, Math.round((usedTokens / budget) * 100)) : 0
  const detail = raw.breakdown
  const breakdown = detail
    ? { system: Number(detail.system) || 0, tools: Number(detail.tools) || 0, summary: Number(detail.summary) || 0, messages: Number(detail.messages) || 0 }
    : null
  return { usedTokens, budget, percent, breakdown }
})
const sessionUsage = computed(() => {
  const raw = history.value?.usage
  return {
    turns: Number(raw?.turns) || 0,
    systemTokens: Number(raw?.systemTokens) || 0,
    toolTokens: Number(raw?.toolTokens) || 0,
    summaryTokens: Number(raw?.summaryTokens) || 0,
    messageTokens: Number(raw?.messageTokens) || 0,
    usedTokens: Number(raw?.usedTokens) || 0,
    providerInputTokens: Number(raw?.providerInputTokens) || 0,
    providerOutputTokens: Number(raw?.providerOutputTokens) || 0,
    peakTokens: Number(raw?.peakTokens) || 0,
    steps: Number(raw?.steps) || 0,
    compacted: Number(raw?.compacted) || 0,
    recent: Array.isArray(raw?.recent) ? raw.recent : []
  }
})
const activeModelName = computed(() => {
  if (!libraryMode.value && projectConfig.value?.chatModelId) return projectConfig.value.chatModelName || '未配置模型'
  return agentModels.value.find((item: any) => item.id === activeModelId.value)?.name || '未配置模型'
})
const effectiveModelId = computed(() => activeModelId.value || chatModels.value[0]?.id || '')
const sessionId = ref<string | null>(null)
const DRAFT_STORE = 'gengshipin:agent-drafts'
const DRAFT_MAX_CHARS = 80000
let draftSaveTimer = 0
let activeDraftKey = ''

function draftKeyFor(sid: string | null | undefined): string {
  return `${props.mode}:${props.projectId}:${sid || 'new'}`
}
function readDrafts(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(DRAFT_STORE) || '{}')
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, string> : {}
  } catch {
    return {}
  }
}
function writeDrafts(all: Record<string, string>): void {
  try {
    if (Object.keys(all).length) localStorage.setItem(DRAFT_STORE, JSON.stringify(all))
    else localStorage.removeItem(DRAFT_STORE)
  } catch {}
}
function saveDraftNow(): void {
  if (draftSaveTimer) { window.clearTimeout(draftSaveTimer); draftSaveTimer = 0 }
  if (!activeDraftKey) return
  const hasContent = Boolean(editor.value) && (editorPlainText().length > 0 || refsFromEditor().length > 0)
  const html = hasContent && editor.value ? editor.value.innerHTML : ''
  const next = html && html.length <= DRAFT_MAX_CHARS ? html : ''
  const all = readDrafts()
  if (next) {
    if (all[activeDraftKey] === next) return
    all[activeDraftKey] = next
  } else {
    if (all[activeDraftKey] == null) return
    delete all[activeDraftKey]
  }
  writeDrafts(all)
}
function scheduleSaveDraft(): void {
  if (!activeDraftKey) return
  if (draftSaveTimer) window.clearTimeout(draftSaveTimer)
  draftSaveTimer = window.setTimeout(() => {
    draftSaveTimer = 0
    saveDraftNow()
  }, 250)
}
function sanitizeDraftHtml(raw: string): string {
  if (!raw) return ''
  const doc = new DOMParser().parseFromString(raw, 'text/html')
  const root = document.createElement('div')
  const copy = (node: Node, parent: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.appendChild(document.createTextNode(node.textContent || ''))
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const el = node as HTMLElement
    if (el.tagName === 'BR') {
      parent.appendChild(document.createElement('br'))
      return
    }
    if (el.classList.contains('agent-ref-chip')) {
      const chip = document.createElement('span')
      chip.className = 'agent-ref-chip'
      chip.contentEditable = 'false'
      chip.dataset.kind = el.dataset.kind || 'file'
      chip.dataset.id = el.dataset.id || ''
      chip.dataset.label = el.dataset.label || ''
      const label = document.createElement('span')
      label.className = 'chip-label'
      label.textContent = el.dataset.label || ''
      const close = document.createElement('button')
      close.className = 'ref-x'
      close.title = '移除引用'
      close.textContent = '×'
      chip.append(label, close)
      parent.appendChild(chip)
      return
    }
    const container = el.tagName === 'DIV' || el.tagName === 'P' ? document.createElement('div') : parent
    for (const child of Array.from(el.childNodes)) copy(child, container)
    if (container !== parent) {
      if (!container.childNodes.length) container.appendChild(document.createElement('br'))
      parent.appendChild(container)
    }
  }
  for (const child of Array.from(doc.body.childNodes)) copy(child, root)
  return root.innerHTML
}
function applyDraft(key: string): void {
  activeDraftKey = key
  const html = sanitizeDraftHtml(readDrafts()[key] || '')
  if (editor.value) editor.value.innerHTML = html
  autoGrowEditor()
}
function clearDraftEntry(key: string): void {
  const all = readDrafts()
  if (all[key] == null) return
  delete all[key]
  writeDrafts(all)
}
function migrateDraft(fromKey: string, toKey: string): void {
  if (!fromKey || fromKey === toKey) return
  const all = readDrafts()
  if (all[fromKey] == null) return
  if (all[toKey] == null) all[toKey] = all[fromKey]
  delete all[fromKey]
  writeDrafts(all)
}
function onEditorInput(): void {
  autoGrowEditor()
  scheduleSaveDraft()
}
watch(sessionId, (next, prev) => {
  restoreComposerHeight()
  if (!editor.value || !next) return
  const nextKey = draftKeyFor(next)
  if (!activeDraftKey) {
    applyDraft(nextKey)
    return
  }
  if (nextKey === activeDraftKey) return
  if (prev == null && activeDraftKey === draftKeyFor(null)) {
    saveDraftNow()
    const hasEditor = editorPlainText().length > 0 || refsFromEditor().length > 0
    if (hasEditor) {
      migrateDraft(activeDraftKey, nextKey)
      activeDraftKey = nextKey
    } else {
      clearDraftEntry(activeDraftKey)
      applyDraft(nextKey)
    }
    return
  }
  saveDraftNow()
  applyDraft(nextKey)
}, { flush: 'post' })
let projectConfigSeq = 0
async function loadProjectConfig(): Promise<void> {
  const projectId = props.projectId
  const seq = ++projectConfigSeq
  try {
    const next = await api.projectConfigGet(projectId)
    if (seq !== projectConfigSeq || projectId !== props.projectId) return
    projectConfig.value = next
  } catch {}
}
watch(() => [state.settings.agent?.models, state.settings.agent?.activeModelId], () => { void loadProjectConfig() }, { deep: true })
const chatEl = ref<HTMLElement | null>(null)
const panelEl = ref<HTMLElement | null>(null)
const panelWidth = ref(0)
const panelHeight = ref(0)
const columnResizing = ref(false)
const columnGlowY = ref(50)
const columnWidth = ref<number | null>(readStoredColumnWidth())
let columnObserver: ResizeObserver | null = null
const contextOpen = ref(false)
const compressing = ref(false)
const scrollState = ref({ top: 0, height: 1, scrollTop: 0, scrollHeight: 1 })
const stickBottom = ref(true)

const COLUMN_MIN = 560
const COLUMN_GUTTER = 24
const COLUMN_STORE = 'gengshipin:agent-column-width'

function readStoredColumnWidth(): number | null {
  try {
    const value = Number(localStorage.getItem(COLUMN_STORE))
    return Number.isFinite(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

function columnMin(): number {
  return Math.min(panelWidth.value || COLUMN_MIN, COLUMN_MIN)
}

function columnMax(): number {
  const available = panelWidth.value || 0
  return Math.max(columnMin(), available - COLUMN_GUTTER * 2)
}

function clampColumn(value: number): number {
  return Math.max(columnMin(), Math.min(columnMax(), Math.round(value)))
}

const columnStyle = computed(() => {
  if (!panelWidth.value) return {}
  const width = clampColumn(columnWidth.value ?? panelWidth.value * 0.58)
  return { width: `${width}px` }
})

const jumpBottomStyle = computed(() => {
  const height = panelHeight.value
  const bottom = (composerHeight.value || 0) + 14
  let right = 7
  if (height && turnCards.value.length) {
    const buttonTop = height - bottom - 24
    const buttonBottom = height - bottom
    if (buttonBottom > height * 0.27 && buttonTop < height * 0.73) right = 54
  }
  return { bottom: `${bottom}px`, right: `${right}px` }
})

function measurePanel(): void {
  const width = panelEl.value?.clientWidth || 0
  panelWidth.value = width > 0 ? width : 0
  panelHeight.value = panelEl.value?.clientHeight || 0
  if (columnWidth.value != null && width > 0) columnWidth.value = clampColumn(columnWidth.value)
}

function resetColumnWidth(): void {
  columnWidth.value = null
  try { localStorage.removeItem(COLUMN_STORE) } catch {}
}

function setColumnGlow(event: PointerEvent): void {
  const rect = panelEl.value?.getBoundingClientRect()
  if (!rect || !rect.height) return
  columnGlowY.value = Math.max(4, Math.min(96, ((event.clientY - rect.top) / rect.height) * 100))
}

function startColumnResize(event: PointerEvent, side: -1 | 1): void {
  if (!panelWidth.value) return
  event.preventDefault()
  event.stopPropagation()
  setColumnGlow(event)
  const startX = event.clientX
  const startWidth = clampColumn(columnWidth.value ?? panelWidth.value * 0.58)
  columnResizing.value = true
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  const move = (moveEvent: PointerEvent) => {
    setColumnGlow(moveEvent)
    const delta = (moveEvent.clientX - startX) * side
    columnWidth.value = clampColumn(startWidth + delta)
  }
  const up = () => {
    columnResizing.value = false
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    try { if (columnWidth.value != null) localStorage.setItem(COLUMN_STORE, String(columnWidth.value)) } catch {}
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
}
const libraryRefs = ref<any[]>([])
async function loadLibraryRefs(): Promise<void> {
  if (!libraryMode.value || libraryRefs.value.length) return
  try {
    const [listing, people] = await Promise.all([
      api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 200 }),
      api.individualsList()
    ])
    const kindLabel: Record<string, string> = { image: '图片', text: '剧本' }
    libraryRefs.value = [
      ...(listing.items || []).map((item: any) => ({ kind: 'asset', id: String(item.id), label: item.title || item.name || `素材 ${item.id}`, type: kindLabel[item.kind] || '素材' })),
      ...(people || []).map((item: any) => ({ kind: 'individual', id: String(item.id), label: item.name, type: item.entityType === 'prop' ? '道具' : '个体' }))
    ]
  } catch {}
}

const paletteTabs = computed(() => {
  if (libraryMode.value || paletteCategory.value === 'file') return [] as { key: AgentPaletteCategory; label: string }[]
  return [
    { key: 'recent' as AgentPaletteCategory, label: '最近使用' },
    { key: 'command' as AgentPaletteCategory, label: '命令' },
    { key: 'episode' as AgentPaletteCategory, label: '剧集' },
    { key: 'cast' as AgentPaletteCategory, label: '角色' },
    { key: 'skill' as AgentPaletteCategory, label: '技能' },
    { key: 'mcp' as AgentPaletteCategory, label: 'MCP' }
  ]
})

const palettePlaceholder = computed(() => {
  if (libraryMode.value) return '搜索素材或个体'
  return ({
    recent: '搜索最近引用',
    command: '搜索斜杠命令',
    episode: '搜索集、场次或镜头',
    cast: '搜索人物、道具或场景',
    skill: '搜索内置或外部技能',
    mcp: '搜索已安装连接器',
    file: paletteFileScope.value === 'root' ? '选择项目目录或临时会话目录' : '筛选当前目录',
    library: '搜索素材或个体'
  } as Record<AgentPaletteCategory, string>)[paletteCategory.value] || '搜索'
})

function paletteDirLabel(scope: PaletteFileScope, path: string): string {
  if (scope === 'root') return path
  const parts = path.split('/').filter(Boolean)
  if (!parts.length) return path
  if (parts.length === 1) return workspacePathLabel(path)
  if (parts.length === 2) return workspacePathLabel(path).split(' / ')[1] || parts[1]
  return parts[parts.length - 1]
}

const paletteFileOptions = computed<PaletteFileItem[]>(() => {
  const keyword = paletteQuery.value.trim().toLowerCase()
  const scope = paletteFileScope.value
  if (scope === 'root') {
    const roots: PaletteFileItem[] = [
      { key: 'root:project', scope: 'root', targetScope: 'project', path: '', refKind: 'project', refPath: '.', isDir: true, label: '项目目录', type: paletteProjectExists.value ? `${paletteProjectItems.value.length} 项` : '目录', icon: 'folder' },
      { key: 'root:workspace', scope: 'root', targetScope: 'workspace', path: '', refKind: 'workspace', refPath: '.', isDir: true, label: '临时会话目录', type: paletteWorkspaceExists.value ? `${paletteWorkspaceItems.value.length} 项` : '目录', icon: 'folder' }
    ]
    return keyword ? roots.filter(item => item.label.toLowerCase().includes(keyword) || item.path.includes(keyword)) : roots
  }
  const exists = scope === 'project' ? paletteProjectExists.value : paletteWorkspaceExists.value
  if (!exists) return []
  const sources = scope === 'project' ? paletteProjectItems.value : paletteWorkspaceItems.value
  const dirs = new Map<string, PaletteFileItem>()
  const files: PaletteFileItem[] = []
  const addDir = (path: string): void => {
    if (!path || dirs.has(path)) return
    const fallback = path.split('/').filter(Boolean).pop() || path
    dirs.set(path, {
      key: `${scope}:${path}`,
      scope,
      path,
      label: paletteDirLabel(scope, path) || fallback,
      isDir: true,
      type: '目录',
      refKind: scope,
      refPath: path,
      icon: 'folder'
    })
  }
  if (scope === 'workspace') ['in', 'out', 'tmp'].forEach(addDir)
  for (const item of sources) {
    const path = String(item.path || '').replace(/\\/g, '/').replace(/^\/+/, '')
    if (!path) continue
    const parts = path.split('/').filter(Boolean)
    for (let index = 0; index < parts.length - 1; index++) addDir(parts.slice(0, index + 1).join('/'))
    const name = item.name || parts[parts.length - 1]
    if (!name) continue
    files.push({
      key: `${scope}:${path}`,
      scope,
      path,
      label: name,
      isDir: false,
      type: workspaceFileKind(name),
      refKind: scope,
      refPath: path,
      icon: workspaceIconKind({ kind: item.kind, name })
    })
  }
  const current = paletteFileDir.value
  const parentOf = (path: string): string => {
    const index = path.lastIndexOf('/')
    return index < 0 ? '' : path.slice(0, index)
  }
  const childCount = (path: string): number => files.filter(item => parentOf(item.path) === path).length + [...dirs.values()].filter(item => parentOf(item.path) === path).length
  const visibleDirs = [...dirs.values()].filter(item => parentOf(item.path) === current).map(item => ({ ...item, type: `${childCount(item.path)} 项` }))
  const visible = [...visibleDirs, ...files.filter(item => parentOf(item.path) === current)]
  const all = visible.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.label.localeCompare(b.label, 'zh-Hans-CN', { numeric: true }))
  return keyword ? all.filter(item => item.label.toLowerCase().includes(keyword) || item.path.toLowerCase().includes(keyword)) : all
})

const paletteFileCrumbs = computed<{ label: string; path: string }[]>(() => {
  if (paletteCategory.value !== 'file' || paletteFileScope.value === 'root') return []
  const scope = paletteFileScope.value
  const crumbs = [{ label: scope === 'project' ? '项目目录' : '临时会话目录', path: '' }]
  if (paletteFileDir.value) {
    let acc = ''
    for (const part of paletteFileDir.value.split('/').filter(Boolean)) {
      acc = acc ? `${acc}/${part}` : part
      crumbs.push({ label: paletteDirLabel(scope, acc) || part, path: acc })
    }
  }
  return crumbs
})

const paletteGroups = computed<Record<string, any[]>>(() => {
  const nodes = outline.value?.nodes || []
  const episodes = nodes.filter((node: any) => node.kind === 'episode').sort((a: any, b: any) => a.sort - b.sort)
  const items: any[] = []
  for (const [episodeIndex, episode] of episodes.entries()) {
    const label = `第 ${episodeIndex + 1} 集`
    items.push({ kind: 'episode', id: String(episode.id), label, type: '剧集' })
    const scenes = nodes.filter((node: any) => node.kind === 'scene' && node.parentId === episode.id).sort((a: any, b: any) => a.sort - b.sort)
    for (const [sceneIndex, scene] of scenes.entries()) {
      const sceneLabel = `${label} · 第 ${sceneIndex + 1} 场`
      items.push({ kind: 'scene', id: String(scene.id), label: sceneLabel, type: '场次' })
      const shots = nodes.filter((node: any) => node.kind === 'shot' && node.parentId === scene.id).sort((a: any, b: any) => a.sort - b.sort)
      for (const [shotIndex, shot] of shots.entries()) {
        items.push({ kind: 'shot', id: String(shot.id), label: `${sceneLabel} · 第 ${shotIndex + 1} 镜`, type: '镜头' })
      }
    }
  }
  return {
    command: [
      { kind: 'goal', id: 'goal', label: '目标模式', type: '发送后启动目标并自动续跑；默认推进次数在设置页调整' },
      { kind: 'plan', id: 'plan', label: '计划模式', type: '先列可执行计划，再从第一步开始执行；仅本回合生效' },
      ...(state.settings.commands || []).filter((item: any) => item.enabled).map((item: any) => ({
        kind: 'command',
        id: item.name,
        label: `/${item.name}`,
        type: item.description || item.title || '命令'
      }))
    ],
    episode: items,
    cast: (outline.value?.cast || []).map((role: any) => ({
      kind: 'cast',
      id: role.id,
      label: role.name || role.id,
      type: role.kind === 'scene' ? '场景' : role.kind === 'prop' ? '道具' : '人物'
    })),
    skill: paletteSkills.value.map((skill: any) => ({
      kind: 'skill',
      id: skill.name,
      label: skill.name,
      type: `${skill.source === 'builtin' ? '内置技能' : '外部技能'}${skill.enabled ? '' : ' · 未启用'}`
    })),
    mcp: paletteMcps.value.map((server: any) => ({
      kind: 'mcp',
      id: server.id,
      label: server.name,
      type: `MCP · ${server.enabled ? (server.running ? '已连接' : '已启用') : '已停用'}`
    }))
  }
})

const recentPaletteItems = computed(() => resolveRecentPaletteItems(recentRefs.value, paletteGroups.value))

const paletteOptions = computed(() => {
  if (libraryMode.value || paletteCategory.value === 'library') {
    const query = paletteQuery.value.trim().toLowerCase()
    const list = libraryRefs.value
    return query ? list.filter(item => item.label.toLowerCase().includes(query) || item.type.toLowerCase().includes(query)) : list
  }
  const query = paletteQuery.value.trim().toLowerCase()
  const filter = (list: any[]) => query ? list.filter(item => item.label.toLowerCase().includes(query) || item.type.toLowerCase().includes(query)) : list
  return filter(paletteCategory.value === 'recent' ? recentPaletteItems.value : paletteGroups.value[paletteCategory.value] || [])
})

const paletteVisibleOptions = computed<any[]>(() => paletteCategory.value === 'file' ? paletteFileOptions.value : paletteOptions.value)

let refreshSeq = 0
async function refresh(): Promise<void> {
  const seq = ++refreshSeq
  const projectId = props.projectId
  try {
    const [next, activeList] = await Promise.all([
      api.agentHistory(projectId, sessionId.value || undefined),
      api.agentActive().catch(() => [])
    ])
    if (seq !== refreshSeq || projectId !== props.projectId) return
    olderCursor.value = 0
    history.value = next
    sessionId.value = next.sessionId || sessionId.value
    if (next.resume?.question && !questionCall.value) {
      questionCall.value = { id: next.resume.question.callId, ...next.resume.question.request }
      questionSelected.value = []
      questionOther.value = ''
    }
    queue.value = Array.isArray(next.queue) ? next.queue : []
    goal.value = next.goal || null
    const activeSession = sessionId.value
    void loadProjectConfig()
    busy.value = Array.isArray(activeList) && activeList.some((item: any) => item.projectId === projectId && item.sessionId === activeSession)
    if (next.pendingWake) wakePlan.value = { reason: String(next.pendingWake.reason || '继续后续步骤'), readyAt: Number(next.pendingWake.readyAt) || 0 }
    else if (!busy.value) wakePlan.value = null
    const liveText = liveUser.value?.content
    if (liveUser.value && (!busy.value || (liveText && next.messages.some((message: any) => message.role === 'user' && !message.origin && message.content === liveText)))) liveUser.value = null
    const outlineNext = libraryMode.value ? null : await api.aiOutline(projectId)
    if (seq !== refreshSeq || projectId !== props.projectId) return
    outline.value = outlineNext
    await nextTick()
    if (seq !== refreshSeq || projectId !== props.projectId) return
    if (chatEl.value && stickBottom.value) chatEl.value.scrollTop = chatEl.value.scrollHeight
    scrollToBottomSoon()
    updateScrollState()
  } catch (error: any) {
    if (seq === refreshSeq && projectId === props.projectId) notify({ title: 'Agent 状态读取失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

function scheduleHistorySync(): void {
  if (historySyncTimer) clearTimeout(historySyncTimer)
  historySyncTimer = setTimeout(() => {
    historySyncTimer = null
    void refresh()
  }, 250)
}

onMounted(() => {
  if (!activeDraftKey) activeDraftKey = draftKeyFor(sessionId.value)
  void refresh()
  measurePanel()
  measureComposer()
  columnObserver = new ResizeObserver(measurePanel)
  if (panelEl.value) columnObserver.observe(panelEl.value)
  composerObserver = new ResizeObserver(measureComposer)
  if (composerEl.value) composerObserver.observe(composerEl.value)
  chatEl.value?.addEventListener('load', onChatMediaSettled, true)
  chatEl.value?.addEventListener('loadedmetadata', onChatMediaSettled, true)
  window.addEventListener('resize', measurePanel)
  window.addEventListener('resize', updateScrollState)
  window.addEventListener('resize', reapplyComposerHeight)
  if (libraryMode.value) void loadLibraryRefs()
  offEvent = api.onAgentEvent((event: any) => {
    if (event?.projectId !== props.projectId) return
    if (event.type === 'project_config_changed') {
      void loadProjectConfig()
      return
    }
    if (event.type === 'prompt_job_done' || event.type === 'prompt_job_failed') return
    if (event.type === 'approval' && event.call) {
      streaming.value = false
      approvalCall.value = event.call
      scrollToBottomSoon()
      return
    }
    if (event.type === 'approval_result') {
      approvalCall.value = null
      return
    }
    if (event.sessionId && sessionId.value && event.sessionId !== sessionId.value) return
    if (event.type === 'thinking_delta') {
      queueThinkingDelta(String(event.content || ''))
      return
    }
    if (event.type === 'turn_started') {
      const wasBusy = busy.value
      resetStreamBuffers()
      busy.value = true
      streaming.value = false
      streamThinking.value = ''
      streamContent.value = ''
      liveTools.value = []
      liveSteps.value = []
      if (!wasBusy) liveUser.value = null
      approvalCall.value = null
      questionCall.value = null
      inlineError.value = ''
      inlineNotice.value = ''
      wakePlan.value = null
      return
    }
    if (event.type === 'queue') {
      queue.value = Array.isArray(event.items) ? event.items : []
      return
    }
    if (event.type === 'wake_scheduled') {
      if (event.sessionId && sessionId.value && event.sessionId !== sessionId.value) return
      wakePlan.value = { reason: String(event.content || '继续后续步骤'), readyAt: Date.now() + Math.max(0, Number(event.delayMs) || 0) }
      return
    }
    if (event.type === 'wake') {
      wakePlan.value = null
      return
    }
    if (event.type === 'goal' && event.goal) {
      goal.value = event.goal
      if (event.goal.status !== 'running') {
        busy.value = false
        wakePlan.value = null
        scheduleHistorySync()
      }
      return
    }
    if (event.type === 'question' && event.call) {
      streaming.value = false
      questionCall.value = event.call
      questionSelected.value = []
      questionOther.value = ''
      return
    }
    if (event.type === 'question_result') {
      if (!event.call?.id || questionCall.value?.id === event.call.id) questionCall.value = null
      return
    }
    if (event.type === 'content_delta') {
      streaming.value = true
      queueContentDelta(String(event.content || ''))
      return
    }
    if (event.type === 'narration') {
      flushStreamBuffers()
      flushLiveNarration(String(event.content || ''))
      scrollToBottomSoon()
      return
    }
    if (event.type === 'tool_call' && event.call) {
      flushStreamBuffers()
      flushLiveNarration()
      liveTools.value = [...liveTools.value, { ...event.call, status: 'running' }]
      liveSteps.value = [...liveSteps.value, { kind: 'tool', call: { ...event.call, status: 'running' } }]
      scrollToBottomSoon()
      return
    }
    if (event.type === 'tool_result' && event.call) {
      flushStreamBuffers()
      liveTools.value = liveTools.value.map(item => item.id === event.call.id
        ? { ...item, status: event.call.error ? 'error' : 'done', summary: event.call.summary || event.call.error || item.summary }
        : item)
      liveSteps.value = liveSteps.value.map(step => step.kind === 'tool' && step.call?.id === event.call.id
        ? { ...step, call: { ...step.call, status: event.call.error ? 'error' : 'done', summary: event.call.summary || event.call.error || step.call.summary, error: event.call.error } }
        : step)
      scrollToBottomSoon()
      return
    }
    if (event.type === 'interjection') {
      flushStreamBuffers()
      flushLiveNarration()
      liveSteps.value = [...liveSteps.value, { kind: 'interjection', text: String(event.content || '请查看附件。'), origin: event.origin || undefined }]
      scrollToBottomSoon()
      return
    }
    if (event.type === 'done' || event.type === 'cancelled') {
      flushStreamBuffers()
      streaming.value = false
      const delayed = !!wakePlan.value && wakePlan.value.readyAt - Date.now() > 500
      busy.value = event.type === 'done' && goal.value?.status === 'running' && !delayed
      if (event.type === 'cancelled') {
        wakePlan.value = null
        inlineError.value = ''
      }
      scheduleHistorySync()
      scrollToBottomSoon()
      return
    }
    if (event.type === 'incomplete') {
      flushStreamBuffers()
      streaming.value = false
      busy.value = false
      inlineNotice.value = String(event.message || AGENT_TRUNCATED_MESSAGE)
      scheduleHistorySync()
      scrollToBottomSoon()
      return
    }
    if (event.type === 'turn_paused') {
      flushStreamBuffers()
      streaming.value = false
      busy.value = false
      inlineError.value = ''
      wakePlan.value = null
      scheduleHistorySync()
      scrollToBottomSoon()
      return
    }
    if (event.type === 'goal_warning') {
      notify({ title: '目标预算接近上限', message: String(event.message || ''), kind: 'warning' })
      return
    }
    if (event.type === 'goal_budget_paused') {
      busy.value = false
      scheduleHistorySync()
      notify({ title: '目标已暂停', message: String(event.message || '预算已用尽'), kind: 'warning' })
      return
    }
    if (event.type === 'error') {
      streaming.value = false
      busy.value = false
      const message = String(event.message || 'Agent 执行失败')
      inlineError.value = message === '已取消' ? '' : message
      wakePlan.value = null
      scheduleHistorySync()
    }
  })
})
onBeforeUnmount(() => {
  saveDraftNow()
  offEvent?.()
  if (copiedProcessTimer) clearTimeout(copiedProcessTimer)
  if (historySyncTimer) clearTimeout(historySyncTimer)
  if (wakeTick) clearInterval(wakeTick)
  if (scrollFrame) cancelAnimationFrame(scrollFrame)
  if (scrollBottomFrame) cancelAnimationFrame(scrollBottomFrame)
  columnObserver?.disconnect()
  composerObserver?.disconnect()
  chatEl.value?.removeEventListener('load', onChatMediaSettled, true)
  chatEl.value?.removeEventListener('loadedmetadata', onChatMediaSettled, true)
  window.removeEventListener('resize', measurePanel)
  window.removeEventListener('resize', updateScrollState)
  window.removeEventListener('resize', reapplyComposerHeight)
})
watch([() => props.projectId, () => props.mode], () => {
  saveDraftNow()
  activeDraftKey = ''
  if (editor.value) editor.value.innerHTML = ''
  autoGrowEditor()
  attachments.value = []
  void endSession(sessionId.value)
  sessionId.value = null
  projectConfig.value = null
  queue.value = []
  goal.value = null
  goalArmed.value = false
  planArmed.value = false
  questionCall.value = null
  wakePlan.value = null
  inlineError.value = ''
  inlineNotice.value = ''
  void refresh()
})

function fmtTime(value: string): string {
  try { return new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) } catch { return '' }
}
function fmtSessionTime(value: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  const clock = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  if (sameDay(date, now)) return `今天 ${clock}`
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (sameDay(date, yesterday)) return `昨天 ${clock}`
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${clock}`
}
const TOOL_LABELS: Record<string, string> = {
  project_get: '读取项目',
  library_search: '检索素材',
  library_import: '导入素材',
  library_delete: '删除素材',
  cast_asset_import: '添加角色参考图',
  cast_ref_remove: '移除角色参考图',
  cast_voice_set: '设置角色音色参考',
  cast_voice_clear: '清除角色音色参考',
  individual_create: '新建个体',
  project_pack: '打包项目',
  shot_audio_track_add: '添加镜头音轨',
  shot_audio_track_remove: '移除镜头音轨',
  shot_retime: '重排台词时点',
  shot_frame_apply: '写回镜头帧',
  image_compose_sheet: '拼合参考图',
  shot_result_add: '登记镜头结果',
  shot_result_remove: '删除镜头结果',
  turn_schedule: '安排自动续跑',
  goal_extend: '续轮次',
  goal_pause: '暂停目标',
  goal_cancel: '取消目标',
  task_cancel: '取消任务',
  agent_delegate: '委派只读调查',
  individual_search: '检索个体',
  web_search: '网页搜索',
  outline_apply: '更新大纲',
  outline_shot_update: '修改镜头',
  shot_progress: '镜头进度表',
  project_update: '更新项目',
  cast_add: '新增角色',
  cast_remove: '移除角色',
  individual_voice_set: '设置个体声音',
  individual_voice_clear: '删除个体声音',
  individual_voice_list: '查看个体声音',
  analyze_assets: '分析素材',
  artifact_slice: '查看结果',
  deliverable_note: '标注交付物',
  tasks_list: '查看任务',
  mcp_search: '检索能力',
  mcp_call: '调用能力',
  mcp_request_install: '请求安装能力',
  mcp_enable: '启用 MCP',
  skill_enable: '启用技能',
  skill_search: '检索技能',
  skill_install: '安装技能',
  ui_action: '切换界面',
  workspace_run: '运行命令',
  skill_load: '加载技能',
  skill_scripts: '查看脚本参数',
  tool_load: '加载工具',
  skill_read: '读取技能',
  skill_run_script: '运行技能脚本',
  web_open: '打开网页',
  platform_list: '平台列表',
  platform_quota: '平台额度',
  platform_submit: '提交平台任务',
  platform_status: '查询平台任务',
  platform_call: '调用平台工具',
  media_route_list: '查看生成通道',
  media_generate: '生成媒体',
  media_status: '查询生成任务',
  timeline_get: '读取声音时间线',
  timeline_clip_add: '添加音频片段',
  timeline_clip_update: '修改音频片段',
  timeline_clip_split: '拆分音频片段',
  timeline_clip_merge: '合并音频片段',
  timeline_clip_remove: '删除音频片段',
  timeline_master_set: '设置总输出',
  timeline_mixdown: '导出混音',
  timeline_undo: '撤销成片工作台修改',
  timeline_redo: '重做成片工作台修改',
  sound_library_list: '查看声音素材',
  shot_audit: '审查镜头',
  shot_restructure: '重排分镜结构',
  edit_get: '读取成片装配',
  edit_update: '修改成片装配',
  edit_validate: '校验成片装配',
  edit_render: '渲染成片',
  edit_undo: '撤销成片工作台修改',
  edit_redo: '重做成片工作台修改',
  review_get: '读取审片',
  review_run: '运行审片',
  review_decide: '记录审片结论',
  series_create: '新建系列',
  series_assign: '归入系列',
  series_copy_cast: '复制系列角色',
  series_list: '查看系列',
  ask_user_question: '向你提问',
  workspace_list: '查看工作区',
  workspace_read: '读取工作区文件',
  workspace_find: '搜索工作区文件',
  workspace_write: '写入工作区',
  project_export_asset: '导出素材到工作区',
  project_render: '渲染工作区文件',
  workspace_cleanup: '清空工作区',
  beat_save: '保存节拍',
  beat_map: '更新节拍映射',
  beat_audit: '核对节拍',
  plan_draft_save: '保存规划草稿',
  plan_preview: '预演规划草稿',
  plan_apply: '落地规划草稿',
  review_generate: '运行生成审查',
  series_get: '读取系列',
  series_update: '修改系列',
  series_move: '调整集顺序',
  series_cast_save: '保存系列角色',
  series_cast_remove: '移除系列角色',
  series_cast_import: '导入系列角色',
  series_cast_copy: '复制系列角色',
  series_cast_ref_import: '添加系列角色参考图',
  series_cast_ref_remove: '移除系列角色参考图',
  series_cast_voice_set: '设置系列角色音色',
  series_cast_voice_clear: '清除系列角色音色',
  shot_prompt_history: '查看提示词历史',
  shot_prompt_restore: '恢复提示词版本',
  shot_result_adopt: '采用镜头候选',
  shot_result_reject: '淘汰镜头候选',
  edit_media_import: '导入成片媒体',
  edit_output_set: '设置成片输出',
  edit_overlay_add: '添加画面叠加',
  edit_overlay_update: '修改画面叠加',
  edit_overlay_remove: '删除画面叠加',
  edit_shot_split: '拆分镜头帧段',
  frame_grab: '抽取视频帧',
  sound_library_import: '导入声音素材',
  sound_library_fetch: '下载声音素材',
  sound_library_remove: '删除声音素材',
  timeline_clip_unlink: '解除原生声链接',
  db_backup_list: '查看数据库备份',
  db_backup_create: '创建数据库备份'
}
function collectMedia(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 4 || out.length >= 4) return out
  if (typeof value === 'string') {
    if (/^media:\/\//.test(value) || /^data:(image|audio)\//.test(value) || /^https?:\/\/.*\.(png|jpe?g|webp|gif|mp4|webm|mp3|wav|pdf)(\?|$)/i.test(value)) out.push(value)
    return out
  }
  if (Array.isArray(value)) {
    for (const item of value) collectMedia(item, out, depth + 1)
    return out
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) collectMedia(item, out, depth + 1)
  }
  return out
}
function collectPreviewUrls(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 5 || out.length >= 8) return out
  if (Array.isArray(value)) {
    for (const item of value) collectPreviewUrls(item, out, depth + 1)
    return out
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (Array.isArray(record.previewUrls)) for (const item of record.previewUrls) if (typeof item === 'string' && item) out.push(item)
    for (const item of Object.values(record)) collectPreviewUrls(item, out, depth + 1)
  }
  return out
}
function toolMedia(call: any): string[] {
  const previews = collectPreviewUrls(call?.result)
  const source = previews.length ? previews : collectMedia(call?.result || call?.summary || '')
  return [...new Set(source)].slice(0, 4)
}
function mediaSourcePath(url: string): string {
  if (!/^media:\/\//.test(url)) return url
  try { return decodeURIComponent(new URL(url).searchParams.get('p') || '') } catch { return url }
}
function mediaKind(url: string): 'image' | 'video' | 'audio' | 'file' {
  const target = mediaSourcePath(url)
  if (/\.(mp4|webm|mov)(\?|$)/i.test(target)) return 'video'
  if (/\.(mp3|wav|m4a|ogg|flac)(\?|$)/i.test(target) || /^data:audio\//.test(url)) return 'audio'
  if (/\.(png|jpe?g|webp|gif|bmp)(\?|$)/i.test(target) || /^data:image\//.test(url)) return 'image'
  return 'file'
}
function toolLabel(name: string): string {
  return TOOL_LABELS[name] || name
}

function toolState(call: any): 'running' | 'pending' | 'error' | 'done' {
  if (call?.error) return 'error'
  if (call?.status === 'running') return 'running'
  if (call?.status === 'pending') return 'pending'
  return 'done'
}

function toolStateText(call: any): string {
  const state = toolState(call)
  return state === 'error' ? '失败' : state === 'running' ? '运行中' : state === 'pending' ? '等待' : '完成'
}

function readableThinking(line: string): string {
  const text = String(line || '').trim().replace(/^[-*•·]\s*/, '')
  if (!text || /^(?:终端命令|命令输出|执行工具|工具调用|运行命令|Terminal command)\b/i.test(text)) return ''
  return text
}

interface FlowRow { key: string; kind: 'thinking' | 'tool'; text?: string; call?: any; running?: boolean }
interface FlowBlock { key: string; kind: 'narration' | 'thoughts' | 'group' | 'interjection'; text?: string; origin?: AgentAutoOrigin; rows: FlowRow[]; tools: number; failed: number }

function buildFlow(message: any): FlowBlock[] {
  const blocks: FlowBlock[] = []
  const calls = new Map<string, any>()
  for (const call of message?.toolCalls || []) calls.set(String(call.id), call)
  let group: FlowBlock | null = null
  let pending: string[] = []
  const ensureGroup = (): FlowBlock => {
    if (group) return group
    const next: FlowBlock = { key: `${message.id}:g${blocks.length}`, kind: 'group', rows: [], tools: 0, failed: 0 }
    for (const text of pending) next.rows.push({ key: `${next.key}:r${next.rows.length}`, kind: 'thinking', text })
    pending = []
    blocks.push(next)
    group = next
    return next
  }
  const flushThoughts = (): void => {
    if (!pending.length) return
    const block: FlowBlock = { key: `${message.id}:t${blocks.length}`, kind: 'thoughts', rows: [], tools: 0, failed: 0 }
    for (const text of pending) block.rows.push({ key: `${block.key}:r${block.rows.length}`, kind: 'thinking', text })
    pending = []
    blocks.push(block)
  }
  const pushThinking = (raw: string): void => {
    const text = readableThinking(raw)
    if (text) pending.push(text)
  }
  const pushTool = (call: any): void => {
    const current = ensureGroup()
    current.rows.push({ key: `${current.key}:r${current.rows.length}`, kind: 'tool', call })
    current.tools += 1
    if (call?.error) current.failed += 1
  }
  const steps: any[] = Array.isArray(message?.steps) ? message.steps : []
  if (steps.length) {
    for (const step of steps) {
      if (step?.kind === 'narration') {
        group = null
        blocks.push({ key: `${message.id}:n${blocks.length}`, kind: 'narration', text: String(step.text || ''), rows: [], tools: 0, failed: 0 })
      } else if (step?.kind === 'thinking') pushThinking(String(step.text || ''))
      else if (step?.kind === 'tool') {
        const call = calls.get(String(step.id))
        if (call) pushTool(call)
      }
    }
  } else {
    for (const line of message?.thinking || []) pushThinking(String(line))
    for (const call of message?.toolCalls || []) pushTool(call)
  }
  if (pending.length && group) {
    for (const text of pending) group.rows.push({ key: `${group.key}:r${group.rows.length}`, kind: 'thinking', text })
    pending = []
  }
  flushThoughts()
  return blocks
}

const flowCache = new WeakMap<object, FlowBlock[]>()
function messageFlow(message: any): FlowBlock[] {
  if (!message || typeof message !== 'object') return []
  const cached = flowCache.get(message)
  if (cached) return cached
  const blocks = message.role === 'assistant' ? buildFlow(message) : []
  flowCache.set(message, blocks)
  return blocks
}
function blockStepCount(block: FlowBlock): number {
  return block.kind === 'narration' ? 1 : block.rows.length
}
const liveBlocks = computed<FlowBlock[]>(() => {
  const blocks: FlowBlock[] = []
  let group: FlowBlock | null = null
  let pending: FlowRow[] = []
  const lastIndex = liveSteps.value.length - 1
  const flush = (): void => {
    if (group && group.rows.length) blocks.push(group)
    group = null
  }
  const ensureGroup = (): FlowBlock => {
    if (group) return group
    group = { key: `live:g${blocks.length}`, kind: 'group', rows: [], tools: 0, failed: 0 }
    if (pending.length) group.rows.push(...pending)
    pending = []
    return group
  }
  liveSteps.value.forEach((step, index) => {
    if (step.kind === 'narration') {
      flush()
      blocks.push({ key: `live:n${blocks.length}`, kind: 'narration', text: String(step.text || ''), rows: [], tools: 0, failed: 0 })
      return
    }
    if (step.kind === 'interjection') {
      flush()
      blocks.push({ key: `live:i${blocks.length}`, kind: 'interjection', text: String(step.text || ''), origin: step.origin, rows: [], tools: 0, failed: 0 })
      return
    }
    if (step.kind === 'thinking') {
      const row: FlowRow = { key: `live:r${index}`, kind: 'thinking', text: readableThinking(step.text), running: index === lastIndex }
      if (group) group.rows.push(row)
      else pending.push(row)
      return
    }
    const current = ensureGroup()
    current.rows.push({ key: `live:r${index}`, kind: 'tool', call: step.call })
    current.tools += 1
    if (step.call?.error) current.failed += 1
  })
  if (pending.length && group) {
    group.rows.push(...pending)
    pending = []
  }
  flush()
  if (pending.length) blocks.push({ key: `live:g${blocks.length}`, kind: 'thoughts', rows: pending, tools: 0, failed: 0 })
  return blocks
})
const liveActiveGroupIndex = computed(() => {
  const last = liveBlocks.value.length - 1
  const block = last >= 0 ? liveBlocks.value[last] : null
  return block && (block.kind === 'group' || block.kind === 'thoughts') ? last : -1
})
const hiddenFlow = ref<Record<string, boolean>>({})


function flowHidden(key: string | number): boolean {
  return hiddenFlow.value[String(key)] === true
}
function toggleFlow(key: string | number): void {
  hiddenFlow.value = { ...hiddenFlow.value, [String(key)]: !flowHidden(key) }
}

function truncateText(value: string, max: number): string {
  return value.length > max ? value.slice(0, max - 1) + '…' : value
}
function quoteArg(value: unknown): string {
  const text = String(value ?? '')
  return /\s/.test(text) ? `"${text}"` : text
}
function toolCommand(call: any): string {
  const args = call?.args && typeof call.args === 'object' ? call.args : {}
  if (call?.name === 'workspace_run') {
    return truncateText([args.command, ...(Array.isArray(args.args) ? args.args : [])].filter(Boolean).map(quoteArg).join(' '), 88)
  }
  if (call?.name === 'workspace_read' || call?.name === 'workspace_write') return truncateText(String(args.path || ''), 88)
  if (call?.name === 'workspace_find') return truncateText([args.pattern, args.path].filter(Boolean).join(' @ '), 88)
  if (call?.name === 'library_import') return truncateText(String((args.paths || [])[0] || ''), 88)
  if (call?.name === 'project_export_asset') return truncateText(String(args.assetId || ''), 88)
  if (call?.name === 'mcp_search') return truncateText(String(args.query || ''), 88)
  if (call?.name === 'mcp_call') return truncateText(String(args.tool || args.name || ''), 88)
  if (call?.name === 'mcp_enable' || call?.name === 'skill_enable' || call?.name === 'mcp_request_install') return truncateText(String(args.name || ''), 88)
  if (call?.name === 'web_search') return truncateText(String(args.query || ''), 88)
  return ''
}

function toggleThought(key: string): void {
  expandedThoughts.value = { ...expandedThoughts.value, [key]: !expandedThoughts.value[key] }
}
const THOUGHT_EXPAND = 40
function thoughtExpandable(text: string | undefined): boolean {
  return String(text || '').length > THOUGHT_EXPAND
}

function processBlockText(block: FlowBlock): string {
  if (block.kind === 'narration' || block.kind === 'interjection') return block.text || ''
  return block.rows.map(row => {
    if (row.kind === 'thinking') return row.text || ''
    const detail = toolDetail(row.call) || toolCommand(row.call)
    return toolActionLabel(row.call) + (detail ? '：' + detail : '')
  }).filter(Boolean).join('\n')
}

function processReadableText(message: any): string {
  return messageFlow(message).map(processBlockText).filter(Boolean).join('\n')
}

type LiveUser = { content: string; refs: any[]; attachments: AgentAttachment[] }
const liveUser = ref<LiveUser | null>(null)
const liveUserParts = computed(() => splitCommandText(userMessageText({ content: liveUser.value?.content || '', refs: liveUser.value?.refs || [] })))
const readUserParts = computed(() => splitCommandText(userMessageText(readUser.value || {})))
const copiedProcessKey = ref('')
let copiedProcessTimer: ReturnType<typeof setTimeout> | null = null
let historySyncTimer: ReturnType<typeof setTimeout> | null = null

async function copyReadableText(text: string, title: string, key: string): Promise<void> {
  if (!text.trim()) {
    notify({ title: '没有可复制的内容', kind: 'warning' })
    return
  }
  try {
    await api.writeClipboard(text)
    copiedProcessKey.value = key
    if (copiedProcessTimer) clearTimeout(copiedProcessTimer)
    copiedProcessTimer = setTimeout(() => {
      copiedProcessKey.value = ''
      copiedProcessTimer = null
    }, 1400)
    notify({ title, kind: 'success', toast: '已复制' })
  } catch (error: any) {
    notify({ title: '复制失败', message: error?.message || '剪贴板不可用', kind: 'error' })
  }
}

async function copyProcess(message: any): Promise<void> {
  await copyReadableText(processReadableText(message), '已复制过程记录', `msg:${message.id}`)
}

async function copyLiveBlock(block: FlowBlock): Promise<void> {
  await copyReadableText(processBlockText(block), '已复制本段过程', `block:${block.key}`)
}

function toolDetail(call: any): string {
  const raw = String(call?.error || call?.summary || '').trim()
  if (!raw || /^[\[{]/.test(raw) || /(?:&&|cd\s+\/|grep\s+|npm\s+|npx\s+|taskkill\s+)/i.test(raw)) return ''
  return raw
}

function workspaceFiles(call: any): { path: string; bytes: number; previewUrls?: string[]; previewSizes?: number[] }[] {
  const result = call?.result
  if (!result || typeof result !== 'object') return []
  if (call.name !== 'workspace_write' && call.name !== 'project_render' && call.name !== 'project_export_asset') return []
  const raw = call.name === 'project_export_asset' ? result.items : result.path ? [result] : []
  return (Array.isArray(raw) ? raw : [])
    .filter((item: any) => typeof item?.path === 'string' && item.path && isDeliverableFile(item.path))
    .map((item: any) => ({
      path: String(item.path),
      bytes: Number(item.bytes) || 0,
      previewUrls: Array.isArray(item.previewUrls) ? item.previewUrls.filter((url: unknown): url is string => typeof url === 'string' && !!url) : undefined,
      previewSizes: Array.isArray(item.previewSizes) ? item.previewSizes.map(Number) : undefined
    }))
}

const DELIVERABLE_EXT = new Set([
  'md', 'txt', 'docx', 'pdf', 'srt', 'ass',
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp',
  'mp4', 'mov', 'webm', 'mkv', 'mp3', 'wav', 'm4a', 'flac'
])

function isDeliverableFile(path: string): boolean {
  const ext = (path.split('.').pop() || '').toLowerCase()
  return DELIVERABLE_EXT.has(ext)
}

function workspaceFileName(path: string): string {
  return path.split(/[\\/]/).pop() || path
}

function workspaceFileKind(path: string): string {
  const ext = (path.split('.').pop() || '').toLowerCase()
  return ext === path.toLowerCase() ? '文件' : ext.slice(0, 3).toUpperCase()
}

interface ArtifactMediaEntry { url: string; bytes?: number }
interface MessageArtifact { key: string; kind: 'image' | 'video' | 'audio' | 'file'; url: string | null; path: string; name: string; bytes?: number; label?: string }

const ARTIFACT_LIMIT = 10
const expandedArtifacts = ref<Set<string>>(new Set())
const failedArtifactKeys = ref<Set<string>>(new Set())

function markArtifactFailed(key: string): void {
  const next = new Set(failedArtifactKeys.value)
  next.add(key)
  failedArtifactKeys.value = next
}

function artifactSourcePath(item: MessageArtifact): string {
  return canonicalMediaPath(item.path || mediaSourcePath(item.url || '') || item.name || '')
}

function messageNotes(message: any): { labels: Map<string, string>; order: Map<string, number> } {
  const labels = new Map<string, string>()
  const order = new Map<string, number>()
  for (const call of message?.toolCalls || []) {
    if (call?.name !== 'deliverable_note') continue
    const items = Array.isArray(call.args?.items) ? call.args.items : []
    for (const item of items) {
      const name = String(item?.name || '').trim().split(/[\\/]/).pop().toLowerCase()
      const label = String(item?.label || '').trim()
      if (!name || !label) continue
      labels.set(name, label)
      if (!order.has(name)) order.set(name, order.size)
    }
  }
  return { labels, order }
}

function artifactKindLabel(item: MessageArtifact): string {
  if (item.kind === 'audio') return '音频'
  if (item.kind === 'video') return '视频'
  if (item.kind === 'image') return '图片'
  return workspaceFileKind(item.name || item.path)
}

function isProcessArtifact(item: MessageArtifact): boolean {
  const raw = artifactSourcePath(item)
  if (/\.(mjs|cjs|js|ts|json|log|ps1|sh|py|bat|cmd)$/i.test(raw)) return true
  if (/\/(scripts?|reports?|tmp)\//i.test(raw)) return true
  if (/\/out\/(plan|production|run-state|prompts|reports)\b/i.test(raw)) return true
  return false
}

function collectMediaEntries(value: unknown, out: ArtifactMediaEntry[] = [], depth = 0): ArtifactMediaEntry[] {
  if (depth > 5 || out.length >= 120 || value == null) return out
  if (Array.isArray(value)) {
    for (const item of value) collectMediaEntries(item, out, depth + 1)
    return out
  }
  if (typeof value !== 'object') return out
  const record = value as Record<string, any>
  if (Array.isArray(record.previewUrls)) {
    record.previewUrls.forEach((url: unknown, index: number) => {
      if (typeof url !== 'string' || !url) return
      const size = Number(record.previewSizes?.[index]) || (record.previewUrls.length === 1 ? Number(record.bytes) || undefined : undefined)
      out.push({ url, bytes: size })
    })
  } else if (Array.isArray(record.urls)) {
    for (const url of record.urls) if (typeof url === 'string' && /^https?:\/\//i.test(url)) out.push({ url })
  }
  for (const item of Object.values(record)) {
    if (item && typeof item === 'object') collectMediaEntries(item, out, depth + 1)
  }
  return out
}

function canonicalMediaPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^file:\/\//i, '').replace(/\/+/g, '/').toLowerCase()
}

function messageArtifacts(message: any): MessageArtifact[] {
  const items: MessageArtifact[] = []
  const byPath = new Map<string, MessageArtifact>()
  const byContent = new Map<string, MessageArtifact>()
  const merge = (target: MessageArtifact, source: MessageArtifact): void => {
    if (!target.url && source.url) {
      target.url = source.url
      if (target.kind === 'file') target.kind = source.kind
    }
    if (!target.path && source.path) target.path = source.path
    if (!target.bytes && source.bytes) target.bytes = source.bytes
    if (!target.label && source.label) target.label = source.label
  }
  const add = (item: MessageArtifact): void => {
    const contentKey = (item.kind === 'video' || item.kind === 'audio') && item.bytes ? `${item.kind}:${item.bytes}` : ''
    if (contentKey && byContent.has(contentKey)) {
      const existing = byContent.get(contentKey)!
      merge(existing, item)
      byPath.set(item.key, existing)
      return
    }
    const existing = byPath.get(item.key)
    if (existing) { merge(existing, item); return }
    byPath.set(item.key, item)
    if (contentKey) byContent.set(contentKey, item)
    items.push(item)
  }
  for (const call of message?.toolCalls || []) {
    for (const file of workspaceFiles(call)) {
      const url = file.previewUrls?.[0] || null
      const kind = url ? mediaKind(url) : mediaKind(file.path)
      add({
        key: `rel:${canonicalMediaPath(file.path)}`,
        kind,
        url,
        path: file.path,
        name: workspaceFileName(file.path),
        bytes: Number(file.previewSizes?.[0]) || file.bytes || undefined
      })
    }
    const entries = collectMediaEntries(call.result)
    if (!entries.length) for (const url of toolMedia(call)) entries.push({ url })
    for (const entry of entries) {
      const abs = mediaSourcePath(entry.url)
      const absoluteKey = canonicalMediaPath(abs)
      const relative = [...byPath.entries()].find(([key]) => key.startsWith('rel:') && absoluteKey.endsWith('/' + key.slice(4)))
      if (relative) {
        const existing = relative[1]
        if (!existing.url) existing.url = entry.url
        if (!existing.bytes && entry.bytes) existing.bytes = entry.bytes
        continue
      }
      add({
        key: `abs:${absoluteKey}`,
        kind: mediaKind(entry.url),
        url: entry.url,
        path: '',
        name: workspaceFileName(abs),
        bytes: entry.bytes
      })
    }
  }
  const notes = messageNotes(message)
  for (const item of items) item.label = notes.labels.get(item.name.toLowerCase()) || undefined
  return items.filter(item => !isProcessArtifact(item))
}

const artifactCache = new WeakMap<object, MessageArtifact[]>()
function artifactView(message: any): MessageArtifact[] {
  if (!message || typeof message !== 'object' || message.role !== 'assistant') return []
  const cached = artifactCache.get(message)
  if (cached) return cached
  const items = messageArtifacts(message)
  if (!items.length) {
    artifactCache.set(message, [])
    return []
  }
  const order = new Map(items.map((item, index) => [item, index]))
  const notes = messageNotes(message)
  const rank = (item: MessageArtifact) => notes.order.get(item.name.toLowerCase()) ?? Number.MAX_SAFE_INTEGER
  const sorted = [...items].sort((a, b) => rank(a) - rank(b) || (order.get(a) || 0) - (order.get(b) || 0))
  artifactCache.set(message, sorted)
  return sorted
}

function artifactLabel(item: MessageArtifact): string {
  return item.label || artifactKindLabel(item)
}

function artifactsCollapsed(message: any): boolean {
  return artifactView(message).length > ARTIFACT_LIMIT && !expandedArtifacts.value.has(String(message.id))
}

function toggleArtifacts(message: any): void {
  const key = String(message.id)
  const next = new Set(expandedArtifacts.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  expandedArtifacts.value = next
}

function visibleArtifacts(message: any): MessageArtifact[] {
  const items = artifactView(message)
  return artifactsCollapsed(message) ? items.slice(0, ARTIFACT_LIMIT) : items
}

function artifactTitle(item: MessageArtifact): string {
  const label = artifactLabel(item)
  return item.bytes ? `${label} · ${fmtBytes(item.bytes)}` : label
}

function openArtifact(item: MessageArtifact): void {
  if (item.url && item.kind !== 'file') { mediaPreview.value = item.url; return }
  if (item.path) { void openWorkspaceFile(item.path); return }
  if (item.url) mediaPreview.value = item.url
}

async function endSession(sid: string | null | undefined): Promise<void> {
  if (!sid) return
  try {
    const result = await api.taskWorkspaceEndSession(sid)
    if (result?.removed) {
      notify({ title: '已清理会话中间产物', message: `删除 ${result.removed} 个临时文件，释放 ${fmtBytes(result.freedBytes)}。`, kind: 'info', surface: 'alert' })
    }
  } catch {}
}

const APPROVAL_KEY_LABELS: Record<string, string> = {
  projectId: '项目', project_id: '项目', outlineId: '镜头', shotId: '镜头', castId: '角色',
  parentId: '上级', nodes: '节点', removeNodeIds: '删除节点', patch: '修改', title: '标题', content: '内容', prompt: '提示词',
  assetId: '素材', individualId: '个体', target: '目标', platform: '平台', tool: '工具',
  assetIds: '素材', path: '路径', paths: '路径', area: '区域', output: '输出', width: '宽', height: '高', scope: '范围', maxChars: '字数', turns: '增加次数'
}

function toolActionLabel(call: any): string {
  const ids = call?.args?.removeNodeIds ?? call?.arguments?.removeNodeIds
  return call?.name === 'outline_apply' && Array.isArray(ids) && ids.length ? '删除大纲节点' : toolLabel(call?.name)
}

function approvalFields(call: any): { label: string; value: string }[] {
  const args = call?.args && typeof call.args === 'object' ? call.args : (call?.arguments && typeof call.arguments === 'object' ? call.arguments : {})
  if ((call?.name === 'platform_submit' || call?.name === 'media_generate') && Array.isArray(args.batch) && args.batch.length) {
    const labels = args.batch.map((item: any, index: number) => String(item?.label || item?.prompt || `任务${index + 1}`).trim().slice(0, 40))
    const shown = labels.slice(0, 4)
    return [
      { label: '平台', value: String(args.platform || '—') },
      { label: '类型', value: String(args.kind || 'image') },
      { label: '批量任务', value: `${args.batch.length} 个：${shown.join('、')}${labels.length > shown.length ? '…' : ''}` },
      ...(args.model ? [{ label: '模型', value: String(args.model) }] : []),
      ...(args.aspectRatio ? [{ label: '画幅', value: String(args.aspectRatio) }] : [])
    ]
  }
  const fields: { label: string; value: string }[] = []
  for (const [key, value] of Object.entries(args)) {
    if (fields.length >= 6) break
    if (Array.isArray(value) && value.length === 0) continue
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value as Record<string, unknown>).length === 0) continue
    const label = APPROVAL_KEY_LABELS[key] || key
    const text = typeof value === 'string' ? value : String(value ?? '—')
    const display = Array.isArray(value)
      ? `${value.length} 项`
      : value && typeof value === 'object'
        ? `${Object.keys(value as Record<string, unknown>).length} 个字段`
        : text.length > 120 ? `${text.slice(0, 120)}…` : text
    fields.push({ label, value: display })
  }
  return fields
}

function saveRange(): void {
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount || !editor.value) { savedRange = null; return }
  if (!editor.value.contains(selection.anchorNode)) { savedRange = null; return }
  savedRange = selection.getRangeAt(0).cloneRange()
}

function insertEditorChar(char: string): void {
  if (document.execCommand('insertText', false, char)) return
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount) return
  const range = selection.getRangeAt(0)
  range.deleteContents()
  const node = document.createTextNode(char)
  range.insertNode(node)
  range.setStartAfter(node)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

function consumePaletteTrigger(): void {
  const char = paletteTrigger.value
  paletteTrigger.value = ''
  if (!char || !savedRange) return
  const node = savedRange.startContainer
  if (node.nodeType !== Node.TEXT_NODE) return
  const text = node.textContent || ''
  if (savedRange.startOffset <= 0 || text.slice(savedRange.startOffset - 1, savedRange.startOffset) !== char) return
  const next = savedRange.cloneRange()
  next.setStart(node, savedRange.startOffset - 1)
  next.deleteContents()
  savedRange = next
}

function onPaletteOpenChange(value: boolean): void {
  palette.value = value
  if (!value) paletteTrigger.value = ''
}

function recentKey(): string {
  return `gengshipin:agent-refs:${props.projectId || 0}`
}

function loadRecentRefs(): void {
  try {
    const stored = JSON.parse(localStorage.getItem(recentKey()) || '[]')
    recentRefs.value = Array.isArray(stored) ? stored.slice(0, 12) : []
  } catch {
    recentRefs.value = []
  }
}

function rememberRef(item: any): void {
  const key = `${item.kind}:${item.id}`
  recentRefs.value = [item, ...recentRefs.value.filter(entry => `${entry.kind}:${entry.id}` !== key)].slice(0, 12)
  try { localStorage.setItem(recentKey(), JSON.stringify(recentRefs.value)) } catch {}
}

async function loadPaletteCapabilities(): Promise<void> {
  try {
    const result = await api.capabilitiesList()
    paletteSkills.value = result?.skills || []
    paletteMcps.value = result?.mcpServers || []
  } catch {}
}

function resetPaletteFileBrowser(): void {
  paletteFileScope.value = 'root'
  paletteFileDir.value = ''
  paletteProjectItems.value = []
  paletteWorkspaceItems.value = []
  paletteProjectExists.value = false
  paletteWorkspaceExists.value = false
}

async function loadPaletteFiles(): Promise<void> {
  const sid = sessionId.value || history.value?.sessionId || ''
  const [projectResult, workspaceResult] = await Promise.all([
    props.projectId > 0 ? api.projectWorkspaceList(props.projectId).catch(() => null) : Promise.resolve(null),
    sid ? api.taskWorkspaceList(sid).catch(() => null) : Promise.resolve(null)
  ])
  paletteProjectExists.value = Boolean(projectResult?.exists)
  paletteProjectItems.value = Array.isArray(projectResult?.items) ? projectResult.items : []
  paletteWorkspaceExists.value = Boolean(workspaceResult?.exists)
  paletteWorkspaceItems.value = Array.isArray(workspaceResult?.items) ? workspaceResult.items : []
}

async function openPalette(trigger: 'slash' | 'file' | 'library'): Promise<void> {
  saveRange()
  loadRecentRefs()
  paletteQuery.value = ''
  paletteActive.value = 0
  if (trigger === 'library' || libraryMode.value) paletteCategory.value = 'library'
  else if (trigger === 'file') {
    resetPaletteFileBrowser()
    paletteCategory.value = 'file'
  } else {
    await loadPaletteCapabilities()
    paletteCategory.value = 'command'
  }
  palette.value = true
  nextTick(focusPaletteSearch)
  if (paletteCategory.value === 'file') {
    paletteFileLoading.value = true
    void loadPaletteFiles().finally(() => {
      paletteFileLoading.value = false
      nextTick(scrollPaletteActive)
    })
  }
}

function selectPaletteCategory(key: AgentPaletteCategory): void {
  if (paletteCategory.value === key) return
  paletteCategory.value = key
  paletteQuery.value = ''
  paletteActive.value = 0
  nextTick(focusPaletteSearch)
}

function switchPaletteCategory(delta: number): void {
  const tabs = paletteTabs.value
  if (tabs.length < 2) return
  const index = Math.max(0, tabs.findIndex(tab => tab.key === paletteCategory.value))
  selectPaletteCategory(tabs[(index + delta + tabs.length) % tabs.length].key)
}

function paletteLetter(kind: string): string {
  return ({
    episode: '剧', scene: '场', shot: '镜', cast: '角', skill: '技', mcp: 'M', command: '令', goal: '标',
    file: '文', asset: '素', individual: '个'
  } as Record<string, string>)[kind] || '引'
}

function focusPaletteSearch(): void {
  if (palette.value) search.value?.focus()
}

function enterPaletteFileDir(item?: PaletteFileItem | null): void {
  const target = item || (paletteVisibleOptions.value[paletteActive.value] as PaletteFileItem | undefined)
  if (!target?.isDir) return
  if (target.scope === 'root') {
    paletteFileScope.value = target.targetScope || 'project'
    paletteFileDir.value = ''
  } else {
    paletteFileScope.value = target.scope
    paletteFileDir.value = target.path
  }
  paletteQuery.value = ''
  paletteActive.value = 0
  nextTick(focusPaletteSearch)
}

function paletteFileParent(): void {
  if (paletteFileScope.value === 'root') return
  if (paletteFileDir.value) paletteFileDir.value = paletteFileDir.value.split('/').slice(0, -1).join('/')
  else paletteFileScope.value = 'root'
  paletteQuery.value = ''
  paletteActive.value = 0
  nextTick(focusPaletteSearch)
}

function goPaletteFileCrumb(path: string): void {
  paletteFileDir.value = path
  paletteQuery.value = ''
  paletteActive.value = 0
  nextTick(focusPaletteSearch)
}

function choosePaletteFile(item: PaletteFileItem): void {
  insertRef(item.refKind, item.refPath, item.isDir ? `目录 ${item.label}` : item.label)
}

function onPaletteFileRowClick(item: PaletteFileItem): void {
  if (item.isDir) enterPaletteFileDir(item)
  else choosePaletteFile(item)
}

function onEditorKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && palette.value) { event.preventDefault(); palette.value = false; return }
  if (!event.ctrlKey && !event.metaKey && !event.altKey && (event.key === '/' || event.key === '@')) {
    event.preventDefault()
    insertEditorChar(event.key)
    paletteTrigger.value = event.key
    requestAnimationFrame(autoGrowEditor)
    void openPalette(libraryMode.value ? 'library' : (event.key === '@' ? 'file' : 'slash'))
    return
  }
  if (event.key === 'Enter' && event.shiftKey) {
    event.preventDefault()
    document.execCommand('insertLineBreak')
    requestAnimationFrame(autoGrowEditor)
    return
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    void send()
  }
}

function insertRef(kind: string, id: string, label: string): void {
  consumePaletteTrigger()
  if (kind === 'goal') {
    palette.value = false
    savedRange = null
    if (goal.value?.status === 'running' || goal.value?.status === 'paused') {
      notify({ title: '已有目标', message: `当前目标${goalStatusText.value}；点击“目标”tag 续跑或取消。`, kind: 'warning' })
      return
    }
    planArmed.value = false
    goalArmed.value = true
    editor.value?.focus()
    requestAnimationFrame(autoGrowEditor)
    return
  }
  if (kind === 'plan') {
    palette.value = false
    savedRange = null
    if (goal.value?.status === 'running' || goal.value?.status === 'paused') {
      notify({ title: '目标进行中', message: '等目标结束或取消后再使用计划模式。', kind: 'warning' })
      return
    }
    goalArmed.value = false
    planArmed.value = true
    editor.value?.focus()
    requestAnimationFrame(autoGrowEditor)
    return
  }
  if (!editor.value) return
  const chip = document.createElement('span')
  chip.className = 'agent-ref-chip'
  chip.contentEditable = 'false'
  chip.dataset.kind = kind
  chip.dataset.id = id
  chip.dataset.label = label
  chip.innerHTML = '<span class="chip-label"></span><button class="ref-x" title="移除引用">×</button>'
  chip.querySelector('.chip-label')!.textContent = label
  const range = savedRange || document.createRange()
  if (!savedRange) {
    range.selectNodeContents(editor.value)
    range.collapse(false)
  }
  range.deleteContents()
  range.insertNode(chip)
  chip.after(document.createTextNode(' '))
  range.setStartAfter(chip)
  range.collapse(true)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  const item = paletteOptions.value.find(entry => entry.kind === kind && String(entry.id) === String(id))
  if (item) rememberRef(item)
  palette.value = false
  savedRange = null
  editor.value.focus()
  scheduleSaveDraft()
}

function scrollPaletteActive(): void {
  nextTick(() => {
    const list = search.value?.closest('.agent-palette')?.querySelector<HTMLElement>('.agent-palette-list')
    const row = list?.querySelector<HTMLElement>('.agent-palette-row.on')
    if (!list || !row) return
    const box = list.getBoundingClientRect()
    const item = row.getBoundingClientRect()
    if (item.top < box.top) list.scrollTop -= box.top - item.top
    else if (item.bottom > box.bottom) list.scrollTop += item.bottom - box.bottom
  })
}

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') { event.preventDefault(); palette.value = false; editor.value?.focus(); return }
  if (paletteCategory.value === 'file') {
    const options = paletteVisibleOptions.value as PaletteFileItem[]
    if (!paletteQuery.value && (event.key === 'ArrowLeft' || event.key === 'Backspace')) {
      if (paletteFileScope.value !== 'root') {
        event.preventDefault()
        paletteFileParent()
        return
      }
      if (event.key === 'ArrowLeft' && options.length) {
        event.preventDefault()
        paletteActive.value = (paletteActive.value - 1 + options.length) % options.length
        scrollPaletteActive()
      }
      return
    }
    if (!paletteQuery.value && event.key === 'ArrowRight') {
      event.preventDefault()
      if (!options.length) return
      if (paletteFileScope.value === 'root') {
        paletteActive.value = (paletteActive.value + 1) % options.length
        scrollPaletteActive()
        return
      }
      const target = options[Math.max(0, Math.min(paletteActive.value, options.length - 1))]
      if (target?.isDir) enterPaletteFileDir(target)
      return
    }
    if (!options.length) return
    if (event.key === 'ArrowDown') { event.preventDefault(); paletteActive.value = (paletteActive.value + 1) % options.length; scrollPaletteActive(); return }
    if (event.key === 'ArrowUp') { event.preventDefault(); paletteActive.value = (paletteActive.value - 1 + options.length) % options.length; scrollPaletteActive(); return }
    const item = options[Math.max(0, Math.min(paletteActive.value, options.length - 1))]
    if (event.key === 'Tab') {
      event.preventDefault()
      if (item?.isDir) enterPaletteFileDir(item)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (item) choosePaletteFile(item)
      return
    }
    return
  }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    if (paletteTabs.value.length > 1) {
      event.preventDefault()
      switchPaletteCategory(event.key === 'ArrowRight' ? 1 : -1)
    }
    return
  }
  if (!paletteOptions.value.length) return
  if (event.key === 'ArrowDown') { event.preventDefault(); paletteActive.value = (paletteActive.value + 1) % paletteOptions.value.length; scrollPaletteActive(); return }
  if (event.key === 'ArrowUp') { event.preventDefault(); paletteActive.value = (paletteActive.value - 1 + paletteOptions.value.length) % paletteOptions.value.length; scrollPaletteActive(); return }
  if (event.key === 'Enter' || event.key === 'Tab') {
    event.preventDefault()
    const item = paletteOptions.value[Math.max(0, Math.min(paletteActive.value, paletteOptions.value.length - 1))]
    if (item) insertRef(item.kind, item.id, item.label)
  }
}

watch(paletteQuery, () => { paletteActive.value = 0 })

function onEditorClick(event: MouseEvent): void {
  const target = event.target as HTMLElement
  if (!target.closest('.ref-x')) return
  target.closest('.agent-ref-chip')?.remove()
  scheduleSaveDraft()
}

function refsFromEditor(): any[] {
  return Array.from(editor.value?.querySelectorAll('.agent-ref-chip') || []).map((chip: any) => ({
    kind: String(chip.dataset.kind || 'file'),
    id: String(chip.dataset.id || ''),
    label: String(chip.dataset.label || '')
  })).filter(item => item.id && item.kind !== 'command')
}

function flushLiveNarration(nextText = ''): void {
  const current = streamContent.value.trim()
  if (current) liveSteps.value = [...liveSteps.value, { kind: 'narration', text: current }]
  streamContent.value = ''
  streaming.value = false
  const text = String(nextText || '').trim()
  if (text && text !== current) liveSteps.value = [...liveSteps.value, { kind: 'narration', text }]
}

let scrollBottomQueued = false
let scrollBottomFrame = 0
let processScrollQueued = false
const processStickBottom = new WeakMap<HTMLElement, boolean>()
function onProcessBodyScroll(event: Event): void {
  const el = event.currentTarget as HTMLElement | null
  if (!el) return
  processStickBottom.set(el, el.scrollHeight - el.scrollTop - el.clientHeight <= 24)
}
function scrollProcessToBottom(): void {
  if (processScrollQueued) return
  processScrollQueued = true
  void nextTick(() => {
    requestAnimationFrame(() => {
      processScrollQueued = false
      const list = panelEl.value?.querySelectorAll<HTMLElement>('.agent-process.live.active .agent-process-body') || []
      list.forEach(el => {
        if (processStickBottom.get(el) === false) return
        el.scrollTop = el.scrollHeight
        processStickBottom.set(el, true)
      })
    })
  })
}
function scrollChatToBottom(): void {
  if (scrollBottomQueued || !stickBottom.value) return
  scrollBottomQueued = true
  void nextTick(() => {
    scrollBottomFrame = requestAnimationFrame(() => {
      scrollBottomQueued = false
      scrollBottomFrame = 0
      const el = chatEl.value
      if (el && stickBottom.value) el.scrollTop = el.scrollHeight
    })
  })
}
function scrollToBottomSoon(): void {
  scrollProcessToBottom()
  scrollChatToBottom()
}
function onChatMediaSettled(): void {
  scrollChatToBottom()
}
const lastHistoryDraft = computed<AgentOutgoingDraft | null>(() => {
  const list = messages.value.filter((message: any) => message.role === 'user' && !message.origin && (String(message.content || '').trim() || (message.attachments || []).length))
  const message = list[list.length - 1] as any
  if (!message) return null
  return {
    content: String(message.content || '').trim(),
    refs: Array.isArray(message.refs) ? message.refs : [],
    attachments: Array.isArray(message.attachments) ? message.attachments : []
  }
})
const retryDraft = computed<AgentOutgoingDraft | null>(() => {
  const sid = sessionId.value || history.value?.sessionId || ''
  const recent = lastDraft.value
  if (recent && (!recent.sessionId || recent.sessionId === sid)) return recent
  return lastHistoryDraft.value
})
const canRetryLast = computed(() => !busy.value && Boolean(retryDraft.value && (retryDraft.value.content || retryDraft.value.attachments?.length)))
async function retryLast(): Promise<void> {
  const draft = retryDraft.value
  if (!draft || busy.value) {
    if (!draft) notify({ title: '没有可重试的内容', message: '这一轮没有留下可重发的输入，请重新输入。', kind: 'warning' })
    return
  }
  if (draft.goal) {
    await startGoal(draft.content, draft.refs, draft.attachments)
    return
  }
  await sendDraft({ content: draft.content, refs: draft.refs, attachments: draft.attachments, planMode: draft.planMode }, { clear: false, fromRetry: true })
}
const loadingOlder = ref(false)
const olderCursor = ref(0)
async function loadOlder(): Promise<void> {
  const el = chatEl.value
  if (!el || loadingOlder.value || history.value?.hasMore !== true) return
  const before = olderCursor.value || Number(messages.value[0]?.id) || 0
  if (!before) return
  const seq = refreshSeq
  const projectId = props.projectId
  const requestedSession = sessionId.value || undefined
  loadingOlder.value = true
  const beforeHeight = el.scrollHeight
  const beforeTop = el.scrollTop
  try {
    const next = await api.agentHistory(projectId, requestedSession, before)
    if (seq !== refreshSeq || projectId !== props.projectId || (sessionId.value || undefined) !== requestedSession) return
    const seen = new Set(messages.value.map(message => message.id))
    const older = (next?.messages || []).filter(message => !seen.has(message.id))
    let cursor = Number(next?.cursor) || 0
    let progressed = cursor > 0 ? cursor < before : older.length > 0
    if (!cursor && !older.length && next?.hasMore === true) {
      // 服务端暂未回传游标：整页都是工具事件时按事件页大小前移，继续跳过而不是停掉分页
      cursor = Math.max(1, before - 200)
      progressed = true
    }
    if (cursor > 0) olderCursor.value = cursor
    await nextTick()
    if (seq !== refreshSeq || projectId !== props.projectId || (sessionId.value || undefined) !== requestedSession) return
    history.value = { ...history.value, messages: [...older, ...messages.value], hasMore: next?.hasMore === true && progressed }
    await nextTick()
    el.scrollTop = beforeTop + (el.scrollHeight - beforeHeight)
  } catch (error: any) {
    if (seq === refreshSeq && projectId === props.projectId) notify({ title: '更早记录读取失败', message: ipcErrorMessage(error), kind: 'error' })
  } finally {
    loadingOlder.value = false
    updateScrollState()
  }
}
let scrollFrame = 0
function onChatScroll(): void {
  if (scrollFrame) return
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0
    updateScrollState()
  })
}
function updateScrollState(): void {
  const el = chatEl.value
  if (!el) return
  scrollState.value = { top: el.scrollTop, height: Math.max(1, el.clientHeight), scrollTop: el.scrollTop, scrollHeight: Math.max(1, el.scrollHeight) }
  stickBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 90
  if (el.scrollTop < 48 && el.scrollHeight > el.clientHeight + 120) void loadOlder()
}
function jumpToBottom(): void {
  const el = chatEl.value
  if (!el) return
  stickBottom.value = true
  el.scrollTop = el.scrollHeight
  updateScrollState()
}
function gutterWheel(event: WheelEvent): void {
  const el = chatEl.value
  const target = event.target as HTMLElement | null
  if (!el || !target || event.ctrlKey || el.contains(target)) return
  if (target.closest('textarea, input, [contenteditable="true"]')) return
  for (let node: HTMLElement | null = target; node && node !== panelEl.value; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) return
  }
  if (el.scrollHeight <= el.clientHeight) return
  event.preventDefault()
  const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaMode === 2 ? event.deltaY * el.clientHeight : event.deltaY
  if (delta) el.scrollTop += delta
}

function fmtTokens(value: number): string {
  if (!value) return '0'
  if (value >= 1_000_000) return (value / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M'
  if (value >= 1000) return (value / 1000).toFixed(1).replace(/\.0$/, '') + 'k'
  return String(value)
}

async function compressContext(): Promise<void> {
  if (compressing.value || busy.value) return
  contextOpen.value = false
  compressing.value = true
  const before = compactions.value.length
  const startedAt = Date.now()
  const projectId = props.projectId
  const requestedSession = sessionId.value || undefined
  try {
    const next = await api.agentCompress(projectId, requestedSession)
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 450 - (Date.now() - startedAt))))
    if (projectId !== props.projectId || (sessionId.value || undefined) !== requestedSession) return
    refreshSeq += 1
    history.value = next
    sessionId.value = next.sessionId || sessionId.value
    const added = (next.compactions?.length || 0) > before
    if (added) notify({ title: '上下文已压缩', kind: 'success', toast: '已压缩上下文' })
    else notify({ title: '暂无可压缩内容', message: '当前会话没有更早的原文可摘要。', kind: 'warning', toast: '无需压缩' })
    await nextTick()
    if (chatEl.value) chatEl.value.scrollTop = chatEl.value.scrollHeight
    updateScrollState()
  } catch (error: any) {
    notify({ title: '压缩失败', message: ipcErrorMessage(error), kind: 'error' })
  } finally {
    compressing.value = false
  }
}

function sessionDeleteBlocked(id: string): boolean {
  const current = sessionId.value || history.value?.sessionId || ''
  if (id !== current) return false
  if (busy.value && id === sessionId.value) return true
  if (goal.value?.status === 'running' || goal.value?.status === 'paused') return true
  return backgroundTasks.value.length > 0
}

function sessionDeleteTitle(id: string): string {
  if (!sessionDeleteBlocked(id)) return '删除会话'
  if (busy.value && id === sessionId.value) return '执行中不可删除'
  if (goal.value?.status === 'running' || goal.value?.status === 'paused') return '目标运行或暂停中，请先取消目标后再删除'
  return '仍有后台任务，请先取消后台任务后再删除'
}

async function deleteSession(id: string): Promise<void> {
  if (!id || (busy.value && id === sessionId.value)) return
  const projectId = props.projectId
  try {
    const deletedCurrent = id === (sessionId.value || history.value?.sessionId)
    const next = await api.agentDeleteSession(projectId, id)
    if (projectId !== props.projectId) return
    if (deletedCurrent) {
      if (draftSaveTimer) { window.clearTimeout(draftSaveTimer); draftSaveTimer = 0 }
      clearDraftEntry(draftKeyFor(id))
      activeDraftKey = ''
      refreshSeq += 1
      inlineError.value = ''
      inlineNotice.value = ''
      history.value = next
      sessionId.value = next.sessionId || null
      await nextTick()
      if (!activeDraftKey) applyDraft(draftKeyFor(sessionId.value))
      if (projectId === props.projectId) editor.value?.focus()
    } else {
      clearDraftEntry(draftKeyFor(id))
      await refresh()
    }
    notify({ title: '会话已删除', message: deletedCurrent ? '已切换到新的空会话。' : '已删除该会话。', kind: 'success', toast: '会话已删除', surface: 'toast' })
  } catch (error: any) {
    notify({ title: '删除会话失败', message: ipcErrorMessage(error, '删除会话失败'), kind: 'error' })
  }
}

async function newSession(): Promise<void> {
  const projectId = props.projectId
  try {
    goalArmed.value = false
    planArmed.value = false
    inlineError.value = ''
    inlineNotice.value = ''
    await endSession(sessionId.value)
    const next = await api.agentNewSession(projectId)
    if (projectId !== props.projectId) return
    refreshSeq += 1
    history.value = next
    sessionId.value = next.sessionId
    await nextTick()
    if (projectId === props.projectId) editor.value?.focus()
  } catch (error: any) {
    if (projectId === props.projectId) notify({ title: '新建会话失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

async function switchSession(id: string): Promise<void> {
  if (id !== sessionId.value) {
    goalArmed.value = false
    planArmed.value = false
    inlineError.value = ''
    inlineNotice.value = ''
    await endSession(sessionId.value)
  }
  sessionId.value = id
  await refresh()
}

const modelSaving = ref(false)
async function setModel(value: string): Promise<void> {
  if (modelSaving.value) return
  try {
    if (libraryMode.value) {
      state.settings = await api.updateSettings(plainForIpc({ agent: { ...state.settings.agent, activeModelId: value } }))
      await loadProjectConfig()
      return
    }
    if (value === activeModelId.value) return
    const projectId = props.projectId
    modelSaving.value = true
    try {
      const result = await api.projectConfigUpdate(projectId, { chatModelId: value })
      if (projectId !== props.projectId) return
      projectConfig.value = result.config
    } finally {
      modelSaving.value = false
    }
  } catch (error: any) {
    notify({ title: '模型切换失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

const TEXT_FILE = /\.(txt|md|markdown|json|csv|log|ya?ml|html?|css|js|ts|tsx|vue|py|java|xml|ini|toml|sql|sh)$/i

function fmtAttachmentSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB'
  if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB'
  return bytes + ' B'
}

function attachmentKind(file: File): AgentAttachment['kind'] {
  if (file.type.startsWith('image/')) return 'image'
  if (file.type.startsWith('text/') || TEXT_FILE.test(file.name)) return 'text'
  return 'file'
}

function fileDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

async function addAttachmentFiles(files: File[], sourcePaths: (string | undefined)[] = []): Promise<void> {
  const next: AgentAttachment[] = []
  for (const [index, file] of files.entries()) {
    const kind = attachmentKind(file)
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    if (kind === 'image' && file.size > 6 * 1024 * 1024) {
      notify({ title: '图片过大', message: `${file.name} 超过 6MB，未添加`, kind: 'warning', toast: '图片超过 6MB' })
      continue
    }
    const attachment: AgentAttachment = { id, kind, name: file.name || '粘贴的图片', mime: file.type || 'application/octet-stream', size: file.size }
    const sourcePath = sourcePaths[index] || api.pathForFile(file)
    if (sourcePath) attachment.sourcePath = sourcePath
    if (kind === 'image') attachment.dataUrl = await fileDataUrl(file)
    else if (kind === 'text') {
      if (file.size > 2 * 1024 * 1024) {
        notify({ title: '文本附件过大', message: `${file.name} 超过 2MB，未读取正文，只附带文件`, kind: 'warning', toast: '文本附件超过 2MB' })
      } else {
        const raw = await file.text()
        if (raw.length > 20000) {
          notify({ title: '文本已截取', message: `${file.name} 共 ${raw.length} 字，附件只读取前 20000 字`, kind: 'warning', toast: '文本附件已截取前 20000 字' })
        }
        attachment.text = raw.slice(0, 20000)
      }
    }
    next.push(attachment)
  }
  if (!next.length) return
  const room = 6 - attachments.value.length
  if (room <= 0) {
    notify({ title: '附件已满', message: '对话最多同时添加 6 个附件，请先发送或移除一个', kind: 'warning', toast: '附件最多 6 个' })
    return
  }
  if (next.length > room) {
    notify({ title: '附件超出上限', message: `对话最多同时添加 6 个附件，本次已保留前 ${room} 个，其余 ${next.length - room} 个未添加`, kind: 'warning', toast: '附件最多 6 个' })
  }
  attachments.value = [...attachments.value, ...next.slice(0, room)]
}

function onAttachPick(): void {
  fileInput.value?.click()
}

async function onAttachInput(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (files.length) await addAttachmentFiles(files)
}

function plainTextFromHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('br').forEach(br => br.replaceWith('\n'))
  doc.querySelectorAll('p,div,li').forEach(el => el.append('\n'))
  return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim()
}

function insertPlainText(text: string): void {
  const el = editor.value
  if (!el || !text) return
  el.focus()
  if (document.execCommand('insertText', false, text)) { scheduleSaveDraft(); return }
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount) return
  const range = selection.getRangeAt(0)
  range.deleteContents()
  const node = document.createTextNode(text)
  range.insertNode(node)
  range.setStartAfter(node)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
  scheduleSaveDraft()
}

async function onEditorPaste(event: ClipboardEvent): Promise<void> {
  const files = Array.from(event.clipboardData?.files || [])
  if (!files.length) {
    for (const item of Array.from(event.clipboardData?.items || [])) {
      if (item.kind !== 'file') continue
      const file = item.getAsFile()
      if (file) files.push(file)
    }
  }
  if (files.length) {
    event.preventDefault()
    await addAttachmentFiles(files)
    return
  }
  const text = event.clipboardData?.getData('text/plain') || plainTextFromHtml(event.clipboardData?.getData('text/html') || '')
  if (!text) return
  event.preventDefault()
  insertPlainText(text)
}

function removeAttachment(id: string): void {
  attachments.value = attachments.value.filter(item => item.id !== id)
}

function openAttachment(attachment: AgentAttachment): void {
  if (attachment.kind === 'image' && attachment.dataUrl) {
    mediaPreview.value = attachment.dataUrl
    return
  }
  const path = String(attachment.workspacePath || '')
  const session = sessionId.value || history.value?.sessionId || ''
  if (!path || !session) {
    notify({ title: '附件不可查看', message: '这条消息的附件没有工作区副本，请重新发送该文件。', kind: 'warning' })
    return
  }
  emit('open-workspace', { sessionId: session, path })
}

function onAgentRef(ref: { kind: string; id: string }): void {
  emit('open-ref', { ...ref, sessionId: sessionId.value || history.value?.sessionId || '' })
}

function openWorkspaceFile(path: string): void {
  const session = sessionId.value || history.value?.sessionId || ''
  if (!session) {
    notify({ title: '工作区不可用', message: '当前会话还没有工作区。', kind: 'warning' })
    return
  }
  emit('open-workspace', { sessionId: session, path })
}
async function resolveFreeVideoWorkspacePath(raw: string, session: string): Promise<string> {
  const match = /\/freevideo\/agent\/v1\/library\/([^/\s]+)\/([^/\s]+)/i.exec(raw)
  if (!match) return ''
  const id = match[2]
  try {
    const result: any = await api.taskWorkspaceList(session)
    const items: any[] = Array.isArray(result?.items) ? result.items : []
    const hit = items.find(item => {
      const path = String(item?.path || '')
      return path.includes(`/${id}/`) || path.endsWith(`/${id}`)
    })
    return hit ? String(hit.path) : ''
  } catch {
    return ''
  }
}
async function openSystemPath(raw: string): Promise<void> {
  const target = String(raw || '').trim()
  if (!target) return
  const session = sessionId.value || history.value?.sessionId || ''
  if (!session) {
    notify({ title: '工作区不可用', message: '当前会话还没有工作区。', kind: 'warning' })
    return
  }
  if (/^\/freevideo\/agent\/v1\/library\//i.test(target)) {
    const path = await resolveFreeVideoWorkspacePath(target, session)
    if (!path) {
      notify({ title: '尚未落到工作区', message: '这是生成引擎里的结果路径；等 Agent 把文件取回工作区后，再点这里即可预览。', kind: 'warning' })
      return
    }
    emit('open-workspace', { sessionId: session, path })
    return
  }
  emit('open-workspace', { sessionId: session, path: target })
}

function addWorkspaceRef(payload: { path: string; label: string; dir?: boolean }): void {
  const path = String(payload.path || '').trim()
  if (!path) return
  if (!editor.value) {
    notify({ title: '添加失败', message: '对话输入框尚未就绪', kind: 'error' })
    return
  }
  const label = String(payload.label || path)
  savedRange = null
  insertRef('workspace', path, payload.dir ? `目录 ${label}` : label)
  notify({ title: '已添加到会话', message: payload.dir ? `工作区目录：${label}` : `工作区文件：${label}`, kind: 'success', toast: '已添加到会话', surface: 'toast' })
}

function addProjectRef(payload: { path: string; label: string; dir?: boolean }): void {
  const path = String(payload.path || '').trim()
  if (!path) return
  if (!editor.value) {
    notify({ title: '添加失败', message: '对话输入框尚未就绪', kind: 'error' })
    return
  }
  const label = String(payload.label || path)
  savedRange = null
  insertRef('project', path, payload.dir ? `目录 ${label}` : label)
  notify({ title: '已添加到会话', message: payload.dir ? `项目目录：${label}` : `项目文件：${label}`, kind: 'success', toast: '已添加到会话', surface: 'toast' })
}

async function addMediaReference(payload: { url: string; name?: string }): Promise<void> {
  const url = String(payload.url || '').trim()
  if (!url) return
  if (attachments.value.length >= 6) {
    notify({ title: '附件已满', message: '对话最多同时添加 6 个附件，请先发送或移除一个', kind: 'warning', toast: '附件最多 6 个' })
    return
  }
  try {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const blob = await response.blob()
    const type = blob.type || 'application/octet-stream'
    const ext = (type.split('/')[1] || 'bin').replace('jpeg', 'jpg')
    const fallback = type.startsWith('image/') ? '参考图' : type.startsWith('video/') ? '参考视频' : type.startsWith('audio/') ? '参考音频' : '附件'
    const rawName = String(payload.name || fallback).replace(/[\\/:*?"<>|]+/g, '-').trim() || fallback
    const name = /\.[a-z0-9]+$/i.test(rawName) ? rawName : `${rawName}.${ext}`
    const before = attachments.value.length
    const sourcePath = /^media:\/\//.test(url) ? mediaSourcePath(url) : undefined
    await addAttachmentFiles([new File([blob], name, { type })], [sourcePath])
    if (attachments.value.length > before) notify({ title: '已添加到会话', message: name, kind: 'success', toast: '已添加到会话', surface: 'toast' })
  } catch (error: any) {
    notify({ title: '添加媒体失败', message: error?.message || '无法读取媒体文件', kind: 'error' })
  }
}

function refreshDraftRefLabels(): void {
  if (!editor.value) return
  const labels = new Map<string, string>()
  for (const list of Object.values(paletteGroups.value)) {
    for (const item of list as any[]) labels.set(`${item.kind}:${item.id}`, item.label)
  }
  editor.value.querySelectorAll<HTMLElement>('.agent-ref-chip').forEach(chip => {
    const label = labels.get(`${chip.dataset.kind}:${chip.dataset.id}`)
    if (!label || chip.dataset.label === label) return
    chip.dataset.label = label
    const text = chip.querySelector('.chip-label')
    if (text) text.textContent = label
  })
}

function applyOutline(next: any): void {
  outline.value = next
  void nextTick(refreshDraftRefLabels)
}

function applySuggestion(text: string): void {
  if (!editor.value) return
  editor.value.innerText = text
  autoGrowEditor()
  scheduleSaveDraft()
}

async function startPrompt(content: string): Promise<void> {
  const text = String(content || '').trim()
  if (!text || !editor.value) return
  if (busy.value) {
    notify({ title: '当前回合未结束', message: '等这一轮完成后再发起审片剪辑。', kind: 'warning' })
    return
  }
  editor.value.innerText = text
  autoGrowEditor()
  await nextTick()
  await send()
}

defineExpose({ addWorkspaceRef, addProjectRef, addMediaReference, applyOutline, startPrompt })

function hasDraggedFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types || []).includes('Files')
}

function onChatDragOver(event: DragEvent): void {
  if (!hasDraggedFiles(event)) return
  event.preventDefault()
  event.stopPropagation()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  chatDragActive.value = true
}

function onChatDragLeave(event: DragEvent): void {
  if (!hasDraggedFiles(event)) return
  event.preventDefault()
  event.stopPropagation()
  const related = event.relatedTarget as Node | null
  if (!related || !panelEl.value?.contains(related)) chatDragActive.value = false
}

async function onChatDrop(event: DragEvent): Promise<void> {
  const files = Array.from(event.dataTransfer?.files || [])
  if (!files.length) return
  event.preventDefault()
  event.stopPropagation()
  chatDragActive.value = false
  const before = attachments.value.length
  await addAttachmentFiles(files)
  const added = attachments.value.length - before
  if (added > 0) {
    notify({ title: '已添加附件', message: `${added} 个文件已附在本轮消息中。`, kind: 'success', toast: '已添加附件' })
    await nextTick()
    editor.value?.focus()
  }
}

function editorPlainText(): string {
  if (!editor.value) return ''
  const clone = editor.value.cloneNode(true) as HTMLElement
  clone.querySelectorAll('.agent-ref-chip').forEach(node => node.remove())
  return clone.innerText.trim()
}

function composeDraft(): { content: string; refs: any[]; attachments: AgentAttachment[]; draftHtml: string } | null {
  if (!editor.value) return null
  let content = editorPlainText()
  const commandChips = Array.from(editor.value.querySelectorAll('.agent-ref-chip[data-kind="command"]')) as HTMLElement[]
  if (commandChips.length) {
    const command = (state.settings.commands || []).find((item: any) => item.name === commandChips[0].dataset.id && item.enabled)
    const clone = editor.value.cloneNode(true) as HTMLElement
    clone.querySelectorAll('.agent-ref-chip').forEach(node => node.remove())
    const args = clone.innerText.trim()
    content = command ? expandSlashCommand(command.template, args) : args
  }
  const refs = refsFromEditor()
  const staged = attachments.value.slice()
  if (!content && !staged.length && !refs.length) return null
  return { content: content || (staged.length ? '请查看附件。' : '请查看引用。'), refs, attachments: staged, draftHtml: editor.value.innerHTML }
}

function clearComposer(): void {
  if (editor.value) editor.value.innerHTML = ''
  attachments.value = []
  if (fileInput.value) fileInput.value.value = ''
  autoGrowEditor()
  saveDraftNow()
}

function resetLive(): void {
  resetStreamBuffers()
  streamThinking.value = ''
  streamContent.value = ''
  streaming.value = false
  liveTools.value = []
  liveSteps.value = []
  liveUser.value = null
  approvalCall.value = null
  questionCall.value = null
  inlineError.value = ''
}

async function sendArmedGoal(): Promise<void> {
  if (!editor.value) return
  if (busy.value) {
    notify({ title: '当前回合未结束', message: '稍后再发送目标，或先停止本轮。', kind: 'warning' })
    return
  }
  const raw = editorPlainText()
  if (!raw) {
    notify({ title: '先写目标', message: '输入要达成的目标后发送。', kind: 'warning' })
    editor.value.focus()
    return
  }
  const draft = composeDraft()
  if (!draft) return
  const objective = raw.replace(/^\/(?:目标|goal)\s*/i, '').trim()
  if (!objective) {
    notify({ title: '先写目标', message: '输入要达成的目标后发送。', kind: 'warning' })
    return
  }
  if (await startGoal(objective, draft.refs, draft.attachments)) {
    goalArmed.value = false
    planArmed.value = false
    clearComposer()
  }
}

async function handleGoalCommand(raw: string): Promise<boolean> {
  const match = /^\/(?:目标|goal)(?:\s+([\s\S]*))?$/.exec(raw.trim())
  if (!match) return false
  const rest = String(match[1] || '').trim()
  if (!rest) {
    notify({ title: '写目标', message: '在 /目标 后写要达成的目标内容。', kind: 'warning' })
    return true
  }
  const draft = composeDraft()
  if (await startGoal(rest, draft?.refs, draft?.attachments)) clearComposer()
  return true
}

async function send(): Promise<void> {
  if (!editor.value) return
  if (goalArmed.value) {
    await sendArmedGoal()
    return
  }
  if (questionCall.value) {
    await queueDraft()
    return
  }
  if (await handleGoalCommand(editorPlainText())) return
  if (planArmed.value && busy.value) {
    notify({ title: '当前回合未结束', message: '计划模式只用于新回合，稍后再发送。', kind: 'warning' })
    return
  }
  if (busy.value) {
    await queueDraft()
    return
  }
  const draft = composeDraft()
  if (!draft) return
  await sendDraft(draft, { clear: true })
}

async function sendDraft(draft: AgentOutgoingDraft, options: { clear: boolean; fromRetry?: boolean }): Promise<void> {
  if (busy.value) return
  const planMode = draft.planMode === true || (!options.fromRetry && planArmed.value)
  lastDraft.value = {
    content: draft.content,
    refs: Array.isArray(draft.refs) ? draft.refs : [],
    attachments: Array.isArray(draft.attachments) ? draft.attachments : [],
    draftHtml: draft.draftHtml,
    planMode,
    sessionId: sessionId.value || history.value?.sessionId || ''
  }
  if (options.clear) clearComposer()
  resetLive()
  liveUser.value = {
    content: draft.content,
    refs: lastDraft.value.refs,
    attachments: lastDraft.value.attachments
  }
  stickBottom.value = true
  busy.value = true
  inlineNotice.value = ''
  inlineError.value = ''
  const projectId = props.projectId
  const startSession = sessionId.value || undefined
  try {
    const next = await api.agentSend(projectId, { content: draft.content, refs: lastDraft.value.refs, attachments: plainForIpc(lastDraft.value.attachments), planMode: planMode || undefined, sessionId: startSession })
    if (projectId !== props.projectId || (sessionId.value || undefined) !== startSession) return
    refreshSeq += 1
    planArmed.value = false
    history.value = next
    sessionId.value = next.sessionId || sessionId.value
    const appliedSession = sessionId.value
    if (lastDraft.value) lastDraft.value = { ...lastDraft.value, sessionId: appliedSession || '' }
    goal.value = next.goal || null
    if (!libraryMode.value) {
      const outlineNext = await api.aiOutline(projectId)
      if (projectId !== props.projectId || sessionId.value !== appliedSession) return
      outline.value = outlineNext
    }
    await nextTick()
    if (chatEl.value) chatEl.value.scrollTop = chatEl.value.scrollHeight
    updateScrollState()
  } catch (error: any) {
    if (options.clear && editor.value && !editor.value.innerText.trim()) {
      editor.value.innerHTML = sanitizeDraftHtml(draft.draftHtml || '')
      attachments.value = lastDraft.value?.attachments || []
      autoGrowEditor()
      scheduleSaveDraft()
    }
    const message = error?.message || 'Agent 执行失败'
    if (/已取消/.test(message)) {
      inlineError.value = ''
      await refresh()
      return
    }
    inlineError.value = message
    await refresh()
    notify({ title: 'AI 助手执行失败', message: ipcErrorMessage(error, 'Agent 执行失败'), kind: 'error' })
  } finally {
    busy.value = false
    streaming.value = false
    streamThinking.value = ''
    streamContent.value = ''
    liveTools.value = []
    liveSteps.value = []
    liveUser.value = null
  }
}

async function queueDraft(): Promise<void> {
  if (!editor.value) return
  const draft = composeDraft()
  if (!draft) return
  try {
    const result = await api.agentQueueAdd(props.projectId, sessionId.value || null, {
      content: draft.content,
      refs: draft.refs,
      attachments: plainForIpc(draft.attachments),
      sessionId: sessionId.value || undefined
    })
    queue.value = Array.isArray(result?.items) ? result.items : queue.value
    clearComposer()
    notify({ title: '已加入插话队列', message: '本轮结束后自动应用；也可点队列里的「插话」立即送入。', kind: 'success', toast: '已排队' })
  } catch (error: any) {
    notify({ title: '排队失败', message: ipcErrorMessage(error, '插话入队失败'), kind: 'error' })
  }
}

async function sendQueueItem(item: any): Promise<void> {
  if (!busy.value) {
    notify({ title: '当前回合已结束', message: '插话仍在队列，下一轮开始前会一起应用。', kind: 'warning' })
    return
  }
  try {
    const result = await api.agentQueueSend(props.projectId, sessionId.value || null, String(item.id || ''))
    queue.value = Array.isArray(result?.items) ? result.items : queue.value.filter((row: any) => row.id !== item.id)
    if (!result?.queued) {
      notify({ title: '插话未送入', message: '当前回合已结束；插话仍在队列，下一轮开始前应用。', kind: 'warning' })
      return
    }
    notify({
      title: result.interrupted ? '已打断并送入插话' : '插话已送入',
      message: result.interrupted ? '已保留已生成内容，正在按这条插话继续本轮。' : '当前步骤执行中，结束后会立即应用这条插话并继续。',
      kind: 'success',
      toast: result.interrupted ? '已打断' : '已送入'
    })
  } catch (error: any) {
    notify({ title: '插话失败', message: ipcErrorMessage(error, '插话失败'), kind: 'error' })
  }
}


function startQueueEdit(item: any): void {
  editingQueueId.value = item.id
  editingQueueText.value = String(item.content || '')
}

function cancelQueueEdit(): void {
  editingQueueId.value = null
  editingQueueText.value = ''
}

async function saveQueueEdit(item: any): Promise<void> {
  const content = editingQueueText.value.trim()
  if (!content && !(item.attachments || []).length) { notify({ title: '插话内容不能为空', kind: 'warning' }); return }
  try {
    const result = await api.agentQueueUpdate(props.projectId, sessionId.value || null, item.id, { content })
    queue.value = Array.isArray(result?.items) ? result.items : queue.value
    cancelQueueEdit()
  } catch (error: any) {
    notify({ title: '保存插话失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

async function removeQueueItem(item: any): Promise<void> {
  try {
    const result = await api.agentQueueRemove(props.projectId, sessionId.value || null, item.id)
    queue.value = Array.isArray(result?.items) ? result.items : queue.value
  } catch (error: any) {
    notify({ title: '删除插话失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

function onQueueDragStart(index: number, event: DragEvent): void {
  queueDragIndex.value = index
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(index))
  }
}

function onQueueDragOver(event: DragEvent): void {
  if (queueDragIndex.value == null) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
}

async function onQueueDrop(index: number): Promise<void> {
  const from = queueDragIndex.value
  queueDragIndex.value = null
  if (from == null || from === index) return
  const list = queue.value.slice()
  const [item] = list.splice(from, 1)
  if (!item) return
  list.splice(index, 0, item)
  queue.value = list
  const projectId = props.projectId
  const requestedSession = sessionId.value || undefined
  try {
    const result = await api.agentQueueReorder(projectId, requestedSession || null, list.map((entry: any) => entry.id))
    if (projectId !== props.projectId || (sessionId.value || undefined) !== requestedSession) return
    queue.value = Array.isArray(result?.items) ? result.items : list
  } catch (error: any) {
    notify({ title: '调整顺序失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

async function startGoal(objectiveInput?: string, refs: any[] = [], attachments: AgentAttachment[] = []): Promise<boolean> {
  const objective = String(objectiveInput ?? editorPlainText()).trim()
  if (!objective) { notify({ title: '先写目标', message: '目标不能为空。', kind: 'warning' }); return false }
  const projectId = props.projectId
  const startSession = sessionId.value || undefined
  try {
    const next = await api.agentGoalStart(projectId, {
      objective,
      maxTurns: goalDefaultTurns.value,
      limitMs: goalLimitMs.value,
      tokenBudget: goalTokenBudget.value,
      refs,
      attachments: plainForIpc(attachments),
      sessionId: startSession
    })
    if (projectId !== props.projectId || (sessionId.value || undefined) !== startSession) return true
    refreshSeq += 1
    goal.value = next || goal.value
    if (next?.sessionId) sessionId.value = next.sessionId
    lastDraft.value = {
      content: objective,
      refs: Array.isArray(refs) ? refs : [],
      attachments: Array.isArray(attachments) ? attachments : [],
      planMode: false,
      goal: true,
      sessionId: sessionId.value || history.value?.sessionId || ''
    }
    busy.value = true
    resetLive()
    liveUser.value = {
      content: objective,
      refs,
      attachments
    }
    scheduleHistorySync()
    return true
  } catch (error: any) {
    notify({ title: '启动目标失败', message: ipcErrorMessage(error), kind: 'error' })
    return false
  }
}

async function pauseGoal(): Promise<void> {
  const projectId = props.projectId
  const requestedSession = sessionId.value || undefined
  try {
    const next = await api.agentGoalPause(projectId, requestedSession)
    if (projectId !== props.projectId || (sessionId.value || undefined) !== requestedSession) return
    goal.value = next || goal.value
  } catch (error: any) {
    notify({ title: '暂停目标失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

async function resumeGoal(): Promise<void> {
  const projectId = props.projectId
  const requestedSession = sessionId.value || undefined
  try {
    const next = await api.agentGoalResume(projectId, requestedSession)
    if (projectId !== props.projectId || (sessionId.value || undefined) !== requestedSession) return
    goal.value = next || goal.value
    busy.value = true
    resetLive()
  } catch (error: any) {
    notify({ title: '续跑目标失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

async function cancelGoal(): Promise<void> {
  const projectId = props.projectId
  const requestedSession = sessionId.value || undefined
  try {
    const next = await api.agentGoalCancel(projectId, requestedSession)
    if (projectId !== props.projectId || (sessionId.value || undefined) !== requestedSession) return
    goal.value = next || goal.value
    busy.value = false
  } catch (error: any) {
    notify({ title: '取消目标失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

function toggleQuestionOption(label: string): void {
  if (questionCall.value?.multiSelect) {
    questionSelected.value = questionSelected.value.includes(label)
      ? questionSelected.value.filter(item => item !== label)
      : [...questionSelected.value, label]
  } else {
    questionSelected.value = [label]
  }
}

async function answerQuestion(): Promise<void> {
  if (!questionCall.value || !questionCanSubmit.value) return
  const selected = questionSelected.value.slice()
  const other = questionOther.value.trim()
  const answer = [selected.join('、'), other ? `其他：${other}` : ''].filter(Boolean).join('；')
  try {
    const accepted = await api.agentAnswerQuestion(props.projectId, questionCall.value.id, { selected, other, answer }, sessionId.value || undefined)
    if (!accepted) {
      notify({ title: '问题已失效', message: '请重新发送消息。', kind: 'warning' })
      return
    }
    questionCall.value = null
    questionSelected.value = []
    questionOther.value = ''
    inlineError.value = ''
    busy.value = true
    resetLive()
  } catch (error: any) {
    notify({ title: '提交回答失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

const canResume = computed(() => Boolean(history.value?.resume && !history.value.resume.question && !busy.value))
async function resumeFailedTurn(): Promise<void> {
  if (!canResume.value || busy.value) return
  inlineError.value = ''
  inlineNotice.value = ''
  busy.value = true
  resetLive()
  liveUser.value = { content: '继续执行上一回合', refs: [], attachments: [] }
  try {
    await api.agentResume(props.projectId, sessionId.value || undefined, history.value.resume?.turnId)
  } catch (error: any) {
    busy.value = false
    const message = ipcErrorMessage(error, '继续执行失败')
    if (/已取消/.test(message)) {
      inlineError.value = ''
      await refresh()
      return
    }
    inlineError.value = message
    notify({ title: '继续执行失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

function measureComposer(): void {
  composerHeight.value = composerEl.value?.offsetHeight || 0
}

async function undoMessage(turnId: string): Promise<void> {
  const projectId = props.projectId
  try {
    const next = await api.agentUndo(projectId, turnId)
    if (projectId !== props.projectId) return
    refreshSeq += 1
    history.value = next
    sessionId.value = next.sessionId || sessionId.value
    const appliedSession = sessionId.value
    if (!libraryMode.value) {
      const outlineNext = await api.aiOutline(projectId)
      if (projectId !== props.projectId || sessionId.value !== appliedSession) return
      outline.value = outlineNext
    }
    notify({ title: '已撤销本轮修改', kind: 'success', toast: '已撤销', surface: 'toast' })
  } catch (error: any) {
    notify({ title: '撤销失败', message: ipcErrorMessage(error), kind: 'error' })
  }
}

async function cancel(): Promise<void> {
  try { await api.agentCancel(props.projectId) } catch {}
}

async function copyMessage(message: any): Promise<void> {
  try {
    await api.writeClipboard(message.role === 'user' ? userMessageText(message) : stripToolDigest(message.content))
    notify({ title: '已复制消息', kind: 'success', toast: '已复制' })
  } catch {}
}
async function copySystemText(content: unknown, origin?: unknown): Promise<void> {
  try {
    await api.writeClipboard(systemRowParts(content, origin).copy)
    notify({ title: '已复制消息', kind: 'success', toast: '已复制' })
  } catch {}
}
</script>

<template>
  <div ref="panelEl" class="agent-panel" :class="{ resizing: columnResizing, 'drag-over': chatDragActive }" @wheel="gutterWheel" @dragenter.prevent.stop="onChatDragOver" @dragover.prevent.stop="onChatDragOver" @dragleave.prevent.stop="onChatDragLeave" @drop.prevent.stop="onChatDrop">
    <div v-if="chatDragActive" class="agent-drop-overlay" aria-hidden="true">
      <div class="agent-drop-card">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4"/></svg>
        <b>松开添加为附件</b>
        <span>图片、文本或文件会附加到本轮消息</span>
      </div>
    </div>
    <div class="agent-column" :style="columnStyle">
    <div class="agent-col-resizer left" :style="{ '--glow-y': columnGlowY + '%' }" title="拖动调整对话宽度，双击复位" @pointermove="setColumnGlow" @pointerdown="startColumnResize($event, -1)" @dblclick="resetColumnWidth"></div>
    <div class="agent-col-resizer right" :style="{ '--glow-y': columnGlowY + '%' }" title="拖动调整对话宽度，双击复位" @pointermove="setColumnGlow" @pointerdown="startColumnResize($event, 1)" @dblclick="resetColumnWidth"></div>
    <div class="agent-sessionbar">
      <UiPopover :open="sessionMenuOpen" align="start" :side-offset="6" content-class="agent-session-pop" @update:open="value => sessionMenuOpen = value">
        <template #trigger>
          <button class="agent-session-trigger" :class="{ on: sessionMenuOpen }" :aria-expanded="sessionMenuOpen" title="会话目录" aria-label="会话目录">
            <svg class="agent-session-glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.2h10M3 8h10M3 11.8h6" /></svg>
            <span class="agent-session-trigger-name">{{ currentSessionTitle }}</span>
            <i>▾</i>
          </button>
        </template>
        <div class="agent-session-pop-head"><span>会话</span><em>{{ sessions.length }} 条</em></div>
        <div class="agent-session-pop-list">
          <div v-for="session in sessions" :key="session.id" class="agent-session-row" :class="{ on: session.id === history.sessionId }" role="button" tabindex="0" :aria-label="cleanLegacyTitle(session.title)" @click="sessionMenuOpen = false; switchSession(session.id)" @keydown.enter.prevent="sessionMenuOpen = false; switchSession(session.id)">
            <span class="dot"></span>
            <span class="agent-session-row-copy"><b>{{ cleanLegacyTitle(session.title) || '新会话' }}</b><small>{{ fmtSessionTime(session.updatedAt || session.createdAt) }}</small><small v-if="session.usage?.turns" class="agent-session-row-usage">{{ session.usage.turns }} 回合 · {{ fmtTokens(session.usage.usedTokens) }} tokens</small></span>
            <button class="agent-session-row-close" :title="sessionDeleteTitle(session.id)" :disabled="sessionDeleteBlocked(session.id)" @click.stop="deleteSession(session.id)">×</button>
          </div>
        </div>
      </UiPopover>
      <div class="agent-sessionbar-spacer"></div>
      <button class="agent-session-new" title="新建会话" @click.stop="newSession">＋</button>
    </div>

    <div class="agent-chat-region">
      <div ref="chatEl" class="agent-chat" :style="{ paddingBottom: chatBottomPad + 'px' }" @scroll.passive="onChatScroll">
      <div v-if="!messages.length" class="agent-empty">
        <template v-if="libraryMode">
          <b>素材库助手</b>
          <span>检索素材、盘点个体、触发解析；外部生图先预览，再按你的确认保存为素材、场景变体或个体视图。</span>
          <div class="agent-actions">
            <button @click="applySuggestion('盘点当前素材库：各类素材和个体各有多少，有哪些缺元数据。')">盘点素材库</button>
            <button @click="applySuggestion('找出还没有分析的图片，并告诉我分析状态。')">找未分析图片</button>
            <button @click="applySuggestion('列出所有缺少四视图的个体和道具。')">查缺四视图</button>
          </div>
        </template>
        <template v-else>
          <b>从素材库开始整理</b>
          <span>让助手读项目、盘点素材、写大纲和逐镜剧本。</span>
          <div class="agent-actions">
            <button @click="outline && applySuggestion('读一遍当前项目结构，告诉我下一步怎么准备。')">读项目</button>
            <button @click="applySuggestion('根据当前素材帮我整理一版短剧大纲。')">整理大纲</button>
            <button @click="applySuggestion('检查所有镜头还缺什么，并给出补帧建议。')">检查准备度</button>
          </div>
        </template>
      </div>

      <template v-for="item in historyTimeline" :key="item.key">
      <div v-if="item.kind === 'compaction'" class="agent-compaction done"><span>{{ item.compaction.model && item.compaction.model !== 'local-extractive' ? '模型压缩' : '上下文已压缩' }}</span><em>{{ fmtTokens(item.compaction.tokens) }} tokens · {{ fmtTime(item.compaction.createdAt) }}</em></div>
      <template v-for="message in item.kind === 'message' ? [item.message] : []" :key="message.id">
      <div v-if="message.origin" :data-message-id="message.id" class="agent-msg system">
        <div class="agent-system-row" :class="{ expandable: systemExpandable(message.content, message.origin), open: systemOpen(`msg-${message.id}`) }" :role="systemExpandable(message.content, message.origin) ? 'button' : undefined" :tabindex="systemExpandable(message.content, message.origin) ? 0 : undefined" :aria-expanded="systemExpandable(message.content, message.origin) ? systemOpen(`msg-${message.id}`) : undefined" @click="toggleSystem(`msg-${message.id}`, systemExpandable(message.content, message.origin))" @keydown.enter.prevent="toggleSystem(`msg-${message.id}`, systemExpandable(message.content, message.origin))" @keydown.space.prevent="toggleSystem(`msg-${message.id}`, systemExpandable(message.content, message.origin))">
          <span class="agent-system-mark" aria-hidden="true"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.4" /><path d="M8 5v3.2l2.1 1.3" /></svg></span>
          <span class="agent-system-tag">{{ systemOriginLabel(message.origin) }}</span>
          <span class="agent-system-sep" aria-hidden="true">·</span>
          <span class="agent-system-text" :title="systemSummaryText(message.content, message.origin)">{{ systemSummaryText(message.content, message.origin) }}</span>
          <svg v-if="systemExpandable(message.content, message.origin)" class="agent-system-chev" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 4l3 3 3-3" /></svg>
        </div>
        <div v-if="systemOpen(`msg-${message.id}`)" class="agent-system-full"><template v-for="part in systemDetailParts(systemDetailText(message.content, message.origin))" :key="part.key"><button v-if="part.target" type="button" class="agent-system-link" title="在右侧栏预览" @click="openSystemPath(part.target)">{{ part.text }}</button><span v-else>{{ part.text }}</span></template></div>
        <div class="agent-meta">
          <span>{{ fmtTime(message.createdAt) }}</span>
          <button class="copy" @click="copySystemText(message.content, message.origin)">复制</button>
        </div>
      </div>
      <div v-else :data-message-id="message.id" class="agent-msg" :class="message.role">
        <div v-if="message.role === 'assistant' && messageFlow(message).length" class="agent-process-wrap">
          <template v-for="block in messageFlow(message)" :key="block.key">
            <div v-if="block.kind === 'narration'" class="agent-narration"><AgentMarkdown :content="block.text || ''" link-mode="right" @open-ref="onAgentRef" /></div>
            <div v-else class="agent-process">
              <div class="agent-process-head" role="button" tabindex="0" :aria-expanded="!flowHidden(block.key)" @click="toggleFlow(block.key)" @keydown.enter.prevent="toggleFlow(block.key)" @keydown.space.prevent="toggleFlow(block.key)">
                <svg viewBox="0 0 10 10" aria-hidden="true" :class="{ on: !flowHidden(block.key) }"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" /></svg>
                <b>已处理</b><em>{{ blockStepCount(block) }} 步</em>
                <em v-if="block.tools">· 工具 {{ block.tools }} 次</em>
                <em v-if="block.failed" class="agent-run-fail">其中 {{ block.failed }} 次失败</em>
                <button type="button" class="agent-process-copy" :class="{ copied: copiedProcessKey === `msg:${message.id}` }" :title="copiedProcessKey === `msg:${message.id}` ? '已复制' : '复制过程记录'" aria-label="复制过程记录" @click.stop="copyProcess(message)">
                  <svg v-if="copiedProcessKey === `msg:${message.id}`" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.2 6.4 11l6.1-6"/></svg>
                  <svg v-else viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="7" height="8" rx="1"/><path d="M10.5 5.5V3h-7v7h2"/></svg>
                </button>
              </div>
              <div v-show="!flowHidden(block.key)" class="agent-process-body">
                <template v-for="row in block.rows" :key="row.key">
                  <div v-if="row.kind === 'thinking'" class="agent-thought-item" :class="{ open: expandedThoughts[row.key] }">
                    <button class="agent-thought" :class="{ expandable: thoughtExpandable(row.text) }" :aria-expanded="!!expandedThoughts[row.key] && thoughtExpandable(row.text)" :title="thoughtExpandable(row.text) ? (expandedThoughts[row.key] ? '收起' : '展开') : ''" @click="thoughtExpandable(row.text) && toggleThought(row.key)">
                      <span class="agent-row-glyph done"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 6.2 5 8.6l4.4-5" /></svg></span>
                      <span class="agent-thought-tag">已思考</span>
                      <span class="agent-thought-text">{{ row.text }}</span>
                      <span class="agent-thought-state">完成</span>
                    </button>
                    <div v-if="expandedThoughts[row.key] && thoughtExpandable(row.text)" class="agent-thought-full"><AgentMarkdown :content="row.text || ''" link-mode="right" @open-ref="onAgentRef" /></div>
                  </div>
                  <div v-else class="agent-tool-row" :class="toolState(row.call)">
                    <span class="agent-tool-glyph" :class="toolState(row.call)">
                      <svg v-if="toolState(row.call) === 'done'" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 6.2 5 8.6l4.4-5" /></svg>
                      <svg v-else-if="toolState(row.call) === 'error'" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 2.8v3.6M6 9v.2" /></svg>
                      <i v-else-if="toolState(row.call) === 'running'" class="agent-spin-dot"></i>
                      <i v-else class="agent-idle-dot"></i>
                    </span>
                    <b>{{ toolActionLabel(row.call) }}</b>
                    <code v-if="toolCommand(row.call)" class="agent-tool-cmd" :title="toolCommand(row.call)">{{ toolCommand(row.call) }}</code>
                    <span v-else-if="toolDetail(row.call)" class="agent-tool-detail" :title="toolDetail(row.call)">{{ toolDetail(row.call) }}</span>
                    <span class="agent-tool-state">{{ toolStateText(row.call) }}</span>
                  </div>
                  <div v-if="row.call?.error && toolDetail(row.call) !== row.call.error" class="agent-tool-error">{{ row.call.error }}</div>
                </template>
              </div>
            </div>
          </template>
        </div>

        <div class="agent-bubble" :class="{ clamped: message.role === 'user' && userClamped(message) }" :title="message.role === 'user' && userClamped(message) ? '点击查看全文' : undefined" @click="openUserMessage(message)">
          <div v-if="message.role === 'user' && message.attachments?.length" class="agent-message-attachments">
            <template v-for="attachment in message.attachments" :key="attachment.id">
              <button v-if="attachment.kind === 'image' && attachment.dataUrl" class="agent-message-attachment-image" :title="attachment.name" @click.stop="mediaPreview = attachment.dataUrl">
                <img :src="attachment.dataUrl" alt="" loading="lazy" decoding="async" />
              </button>
              <button v-else class="agent-message-attachment-file" :title="attachment.workspacePath ? '查看工作区文件' : attachment.name" @click.stop="openAttachment(attachment)"><i>{{ attachment.kind === 'text' ? 'T' : (attachment.name.split('.').pop() || '文').slice(0, 3).toUpperCase() }}</i><b>{{ attachment.name }}</b><span class="agent-message-attachment-size">{{ fmtAttachmentSize(attachment.size) }}</span></button>
            </template>
          </div>
          <template v-if="message.role === 'user'">
            <div v-if="message.refs?.length || userMessageParts(message).commands.length" class="agent-msg-refs">
              <span v-for="ref in message.refs" :key="`${ref.kind}-${ref.id}`" class="agent-ref-chip" :data-kind="ref.kind">{{ ref.label }}</span>
              <span v-for="(command, index) in userMessageParts(message).commands" :key="`${command}-${index}`" class="agent-ref-chip" data-kind="command">{{ command }}</span>
            </div>
            <div v-if="userMessageParts(message).text" class="agent-user-text">{{ userMessageParts(message).text }}</div>
          </template>
          <AgentMarkdown v-else :content="assistantText(message)" link-mode="right" @open-ref="onAgentRef" />
        </div>
        <template v-for="call in message.role === 'assistant' ? (message.toolCalls || []) : []" :key="`attachment-${call.id}`">
          <div v-if="call.name === 'web_search' && call.result?.items?.length" class="agent-attachments">
            <div class="agent-search-results">
              <a v-for="item in call.result.items" :key="item.url" :href="item.url" target="_blank" rel="noreferrer noopener">
                <b>{{ item.title }}</b>
                <span>{{ item.domain }}</span>
                <em v-if="item.snippet">{{ item.snippet }}</em>
              </a>
            </div>
          </div>
        </template>
        <div v-if="message.role === 'assistant' && artifactView(message).length" class="agent-artifact-block">
          <div class="agent-artifact-wrap" :class="{ collapsed: artifactsCollapsed(message) }">
            <div class="agent-artifact-grid">
              <figure v-for="item in visibleArtifacts(message)" :key="item.key" class="agent-artifact-item">
                <button
                  class="agent-artifact-tile"
                  :class="item.kind"
                  :title="artifactTitle(item)"
                  @click="openArtifact(item)"
                >
                  <img v-if="item.kind === 'image' && item.url" :src="item.url" alt="" loading="lazy" decoding="async" />
                  <video v-else-if="item.kind === 'video' && item.url && !failedArtifactKeys.has(item.key)" :src="item.url" muted preload="metadata" aria-hidden="true" @error="markArtifactFailed(item.key)" />
                  <span v-else class="agent-artifact-kind" :class="item.kind">
                    <svg v-if="item.kind === 'audio'" viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 10v4M9 7.5v9M13.5 9v6M18 6v12M21.5 10v4" /></svg>
                    <svg v-else-if="item.kind === 'video'" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5.5" width="16" height="13" rx="2.2" /><path d="M10 9.6l4.6 2.4-4.6 2.4z" /></svg>
                    <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 3.5h7l4.5 4.5v12.5h-11.5z" /><path d="M13.5 3.5v4.5H18" /><path d="M9 12.5h6M9 15.8h6" /></svg>
                  </span>
                  <span v-if="item.kind === 'video' && item.url && !failedArtifactKeys.has(item.key)" class="agent-artifact-play" aria-hidden="true">
                    <svg viewBox="0 0 16 16"><path d="M6 4.6 11 8l-5 3.4z" /></svg>
                  </span>
                </button>
                <figcaption class="agent-artifact-label" :title="artifactLabel(item)">{{ artifactLabel(item) }}</figcaption>
              </figure>
            </div>
          </div>
          <button
            v-if="artifactView(message).length > ARTIFACT_LIMIT"
            class="agent-artifact-more"
            @click="toggleArtifacts(message)"
          >{{ artifactsCollapsed(message) ? `展开其余 ${artifactView(message).length - ARTIFACT_LIMIT} 项` : '收起附件' }}</button>
        </div>

        <div class="agent-meta">
          <span>{{ fmtTime(message.createdAt) }}</span>
          <span v-if="message.interrupted" class="agent-interrupted">已中断</span>
          <span v-if="message.truncated" class="agent-interrupted">回答未完成</span>
          <button class="copy" @click="copyMessage(message)">复制</button>
          <button v-if="message.role === 'assistant' && message.undoAvailable" class="undo" title="撤销本轮项目修改，并恢复本轮删除的镜头结果与音轨记录；本轮新生成的结果需要手动删除" @click="undoMessage(message.turnId)">撤销本轮</button>
          
        </div>
      </div>
      </template>
      </template>

      <div v-if="busy && (liveUser || liveBlocks.length || streamContent)" class="agent-msg assistant agent-stream">
        <div v-if="liveUser" class="agent-msg user agent-live-interjection">
          <div class="agent-bubble">
            <div v-if="liveUser.attachments.length" class="agent-message-attachments">
              <template v-for="attachment in liveUser.attachments" :key="attachment.id">
                <button v-if="attachment.kind === 'image' && attachment.dataUrl" class="agent-message-attachment-image" :title="attachment.name" @click.stop="mediaPreview = attachment.dataUrl">
                  <img :src="attachment.dataUrl" alt="" loading="lazy" decoding="async" />
                </button>
                <button v-else class="agent-message-attachment-file" :title="attachment.workspacePath ? '查看工作区文件' : attachment.name" @click.stop="attachment.workspacePath && openAttachment(attachment)">
                  <i>{{ attachment.kind === 'text' ? 'T' : (attachment.name.split('.').pop() || '文').slice(0, 3).toUpperCase() }}</i>
                  <b>{{ attachment.name }}</b><span class="agent-message-attachment-size">{{ fmtAttachmentSize(attachment.size) }}</span>
                </button>
              </template>
            </div>
            <div v-if="liveUser.refs.length || liveUserParts.commands.length" class="agent-msg-refs">
              <span v-for="ref in liveUser.refs" :key="`${ref.kind}-${ref.id}`" class="agent-ref-chip" :data-kind="ref.kind">{{ ref.label }}</span>
              <span v-for="(command, index) in liveUserParts.commands" :key="`${command}-${index}`" class="agent-ref-chip" data-kind="command">{{ command }}</span>
            </div>
            <div v-if="liveUserParts.text" class="agent-user-text">{{ liveUserParts.text }}</div>
          </div>
        </div>
        <template v-for="(block, blockIndex) in liveBlocks" :key="block.key">
          <div v-if="block.kind === 'interjection' && block.origin" class="agent-msg system agent-live-system">
            <div class="agent-system-row" :class="{ expandable: systemExpandable(block.text, block.origin), open: systemOpen(`live-${block.key}`) }" :role="systemExpandable(block.text, block.origin) ? 'button' : undefined" :tabindex="systemExpandable(block.text, block.origin) ? 0 : undefined" :aria-expanded="systemExpandable(block.text, block.origin) ? systemOpen(`live-${block.key}`) : undefined" @click="toggleSystem(`live-${block.key}`, systemExpandable(block.text, block.origin))" @keydown.enter.prevent="toggleSystem(`live-${block.key}`, systemExpandable(block.text, block.origin))" @keydown.space.prevent="toggleSystem(`live-${block.key}`, systemExpandable(block.text, block.origin))">
              <span class="agent-system-mark" aria-hidden="true"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.4" /><path d="M8 5v3.2l2.1 1.3" /></svg></span>
              <span class="agent-system-tag">{{ systemOriginLabel(block.origin) }}</span>
              <span class="agent-system-sep" aria-hidden="true">·</span>
              <span class="agent-system-text" :title="systemSummaryText(block.text, block.origin)">{{ systemSummaryText(block.text, block.origin) }}</span>
              <svg v-if="systemExpandable(block.text, block.origin)" class="agent-system-chev" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 4l3 3 3-3" /></svg>
            </div>
            <div v-if="systemOpen(`live-${block.key}`)" class="agent-system-full"><template v-for="part in systemDetailParts(systemDetailText(block.text, block.origin))" :key="part.key"><button v-if="part.target" type="button" class="agent-system-link" title="在右侧栏预览" @click="openSystemPath(part.target)">{{ part.text }}</button><span v-else>{{ part.text }}</span></template></div>
          </div>
          <div v-else-if="block.kind === 'interjection'" class="agent-msg user agent-live-interjection">
            <div class="agent-bubble"><div class="agent-user-text">{{ block.text }}</div></div>
          </div>
          <div v-else-if="block.kind === 'narration'" class="agent-narration"><AgentMarkdown :content="block.text || ''" link-mode="right" @open-ref="onAgentRef" /></div>
          <div v-else class="agent-process-wrap">
            <div class="agent-process live" :class="{ active: blockIndex === liveActiveGroupIndex }">
              <div class="agent-process-head static">
                <b>{{ blockIndex === liveActiveGroupIndex ? '正在处理' : '已处理' }}</b><em>{{ blockStepCount(block) }} 步</em>
                <em v-if="block.tools">· 工具 {{ block.tools }} 次</em>
                <em v-if="block.failed" class="agent-run-fail">其中 {{ block.failed }} 次失败</em>
                <span v-if="blockIndex === liveActiveGroupIndex" class="agent-process-spinner"></span>
                <button type="button" class="agent-process-copy" :class="{ copied: copiedProcessKey === `block:${block.key}` }" :title="copiedProcessKey === `block:${block.key}` ? '已复制' : '复制这一段过程记录'" aria-label="复制这一段过程记录" @click.stop="copyLiveBlock(block)">
                  <svg v-if="copiedProcessKey === `block:${block.key}`" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.2 6.4 11l6.1-6"/></svg>
                  <svg v-else viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="7" height="8" rx="1"/><path d="M10.5 5.5V3h-7v7h2"/></svg>
                </button>
              </div>
              <div class="agent-process-body" @scroll="onProcessBodyScroll">
                <template v-for="row in block.rows" :key="row.key">
                  <div v-if="row.kind === 'thinking'" class="agent-thought-item" :class="{ open: expandedThoughts[row.key] }">
                    <button class="agent-thought" :class="{ expandable: thoughtExpandable(row.text) }" :aria-expanded="!!expandedThoughts[row.key] && thoughtExpandable(row.text)" :title="thoughtExpandable(row.text) ? (expandedThoughts[row.key] ? '收起' : '展开') : ''" @click="thoughtExpandable(row.text) && toggleThought(row.key)">
                      <span class="agent-row-glyph" :class="row.running ? 'running' : 'done'">
                        <i v-if="row.running" class="agent-spin-dot"></i>
                        <svg v-else viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 6.2 5 8.6l4.4-5" /></svg>
                      </span>
                      <span class="agent-thought-tag">已思考</span>
                      <span class="agent-thought-text">{{ row.text }}</span>
                      <span class="agent-thought-state" :class="row.running ? 'running' : ''">{{ row.running ? '分析中' : '完成' }}</span>
                    </button>
                    <div v-if="expandedThoughts[row.key] && thoughtExpandable(row.text)" class="agent-thought-full"><AgentMarkdown :content="row.text || ''" link-mode="right" @open-ref="onAgentRef" /></div>
                  </div>
                  <div v-else class="agent-tool-row" :class="toolState(row.call)">
                    <span class="agent-tool-glyph" :class="toolState(row.call)">
                      <svg v-if="toolState(row.call) === 'done'" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 6.2 5 8.6l4.4-5" /></svg>
                      <svg v-else-if="toolState(row.call) === 'error'" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 2.8v3.6M6 9v.2" /></svg>
                      <i v-else-if="toolState(row.call) === 'running'" class="agent-spin-dot"></i>
                      <i v-else class="agent-idle-dot"></i>
                    </span>
                    <b>{{ toolActionLabel(row.call) }}</b>
                    <code v-if="toolCommand(row.call)" class="agent-tool-cmd" :title="toolCommand(row.call)">{{ toolCommand(row.call) }}</code>
                    <span v-else-if="toolDetail(row.call)" class="agent-tool-detail" :title="toolDetail(row.call)">{{ toolDetail(row.call) }}</span>
                    <span class="agent-tool-state">{{ toolStateText(row.call) }}</span>
                  </div>
                </template>
              </div>
            </div>
          </div>
        </template>
        <div v-if="streamContent" class="agent-bubble">
          <AgentMarkdown :content="streamContent" :streaming="streaming" link-mode="right" @open-ref="onAgentRef" /><span v-if="streaming" class="agent-stream-caret"></span>
        </div>
      </div>
        <div v-if="approvalCall" class="agent-approval">
          <div class="agent-approval-head"><b>需要确认</b><span>{{ toolActionLabel(approvalCall) }}</span></div>
          <p class="agent-approval-note">该操作会修改项目内容或删除节点，确认后继续。</p>
          <div v-if="approvalFields(approvalCall).length" class="agent-approval-fields">
            <div v-for="field in approvalFields(approvalCall)" :key="field.label"><span>{{ field.label }}</span><b>{{ field.value }}</b></div>
          </div>
          <div class="agent-approval-actions">
            <button class="mini" @click="decideApproval(false)">拒绝</button>
            <button class="mini" @click="decideApproval(true, 'once')">允许本次</button>
            <button class="mini" @click="decideApproval(true, 'project')">本项目允许</button>
            <button class="mini primary" @click="decideApproval(true, 'always')">始终允许</button>
          </div>
        </div>
      <div v-if="!truncatedNotice && (inlineError || canResume)" class="agent-inline-error" :class="{ resume: !inlineError && !canRetryLast }">
        <span>{{ inlineError || '上一回合未完成，可从断点继续。' }}</span>
        <button v-if="canRetryLast" class="mini" :class="{ primary: !canResume }" @click="retryLast">重试</button>
        <button v-if="canResume" class="mini" :class="{ primary: !!inlineError }" @click="resumeFailedTurn">继续</button>
      </div>
      <div v-if="truncatedNotice" class="agent-inline-notice">
        <span>{{ truncatedNotice }}</span>
        <button v-if="canResume" class="mini" @click="resumeFailedTurn">继续</button>
        <button v-if="canRetryLast" class="mini" :class="{ primary: !canResume }" @click="retryLast">重试</button>
      </div>
      <div v-if="compressing" class="agent-compaction pending"><span class="agent-compaction-spinner"></span>正在压缩上下文…</div>
      <div v-if="busy && !liveBlocks.length && !streamContent" class="agent-busy"><span></span><span></span><span></span>正在处理</div>
      </div>
    </div>

    <div ref="composerEl" class="agent-composer">
      <div v-if="backgroundTasks.length" class="agent-task-line" :title="'后台任务完成后会自动回到对话'">
        <i class="agent-task-dot"></i>
        <b>{{ backgroundTasks[0].label }}</b>
        <span>{{ backgroundTasks[0].status === 'queued' ? '排队中' : (backgroundTasks[0].detail || '处理中') }}</span>
        <em v-if="backgroundTasks.length > 1">另有 {{ backgroundTasks.length - 1 }} 项</em>
      </div>
      <div v-if="wakePlan" class="agent-task-line scheduled" :title="'已安排回合结束后自动继续：' + wakePlan.reason">
        <i class="agent-task-dot"></i>
        <b>{{ wakeLabel }}</b>
        <span>{{ wakeText }}</span>
      </div>
      <div v-if="questionCall" class="agent-question" role="dialog" aria-label="需要你的选择">
        <header>
          <b>{{ questionCall.header || '需要你的选择' }}</b>
          <span>{{ questionCall.multiSelect ? '可多选' : '单选' }}</span>
        </header>
        <p>{{ questionCall.question }}</p>
        <div class="agent-question-options">
          <button
            v-for="(option, index) in questionCall.options || []"
            :key="option.label"
            class="agent-question-option"
            :class="{ on: questionSelected.includes(option.label) }"
            @click="toggleQuestionOption(option.label)"
          >
            <i class="agent-question-index">{{ Number(index) + 1 }}</i>
            <span class="agent-question-copy"><b>{{ option.label }}</b><em v-if="option.description">{{ option.description }}</em></span>
            <i v-if="questionSelected.includes(option.label)" class="agent-question-check">✓</i>
          </button>
        </div>
        <div v-if="questionCall.allowOther !== false" class="agent-question-other">
          <input v-model="questionOther" placeholder="输入其他答案" @keydown.enter.prevent="answerQuestion" />
        </div>
        <div class="agent-question-actions">
          <span>选择或输入后提交，模型会继续本轮</span>
          <button class="mini primary" :disabled="!questionCanSubmit" @click="answerQuestion">提交回答</button>
        </div>
      </div>
      <div v-if="queue.length" class="agent-queue" aria-label="插话队列">
        <div
          v-for="(item, index) in queue"
          :key="item.id"
          class="agent-queue-row"
          :class="{ editing: editingQueueId === item.id, dragging: queueDragIndex === index }"
          draggable="true"
          @dragstart="onQueueDragStart(index, $event)"
          @dragover="onQueueDragOver"
          @drop.prevent="onQueueDrop(index)"
          @dragend="queueDragIndex = null"
        >
          <span class="agent-queue-handle" title="拖动调整顺序" aria-hidden="true">⋮⋮</span>
          <template v-if="editingQueueId === item.id">
            <textarea
              v-model="editingQueueText"
              class="agent-queue-edit"
              rows="2"
              @keydown.enter.exact.prevent="saveQueueEdit(item)"
              @keydown.esc.prevent="cancelQueueEdit"
            />
            <button class="agent-queue-action primary" @click="saveQueueEdit(item)">保存</button>
            <button class="agent-queue-action" @click="cancelQueueEdit">取消</button>
          </template>
          <template v-else>
            <span class="agent-queue-text" :title="item.content">{{ item.content }}</span>
            <span v-if="(item.attachments || []).length" class="agent-queue-attach">+{{ item.attachments.length }} 附件</span>
            <button class="agent-queue-action primary" :disabled="!busy" title="立即打断并送入这条插话" @click="sendQueueItem(item)">插话</button>
            <button class="agent-queue-icon" title="编辑插话" aria-label="编辑插话" @click="startQueueEdit(item)"><UiIcon name="edit" :size="14" /></button>
            <button class="agent-queue-icon" title="删除插话" aria-label="删除插话" @click="removeQueueItem(item)"><UiIcon name="delete" :size="14" /></button>
          </template>
        </div>
      </div>
      <input ref="fileInput" class="sr-only" type="file" multiple accept="image/*,.txt,.md,.markdown,.json,.csv,.log,.yaml,.yml,.html,.htm,.css,.js,.ts,.tsx,.vue,.py,.java,.xml,.ini,.toml,.sql,.sh,.pdf,.doc,.docx" @change="onAttachInput" />
      <div v-if="attachments.length" class="agent-draft-float">
        <div class="agent-draft-attachments">
          <div v-for="attachment in attachments" :key="attachment.id" class="agent-draft-attachment" :class="attachment.kind">
            <button v-if="attachment.kind === 'image' && attachment.dataUrl" class="agent-draft-thumb" :title="attachment.name" @click="mediaPreview = attachment.dataUrl"><img :src="attachment.dataUrl" alt="" loading="lazy" decoding="async" /></button>
            <span v-else class="agent-draft-file"><i>{{ attachment.kind === 'text' ? 'T' : (attachment.name.split('.').pop() || '文').slice(0, 3).toUpperCase() }}</i><b>{{ attachment.name }}</b><span>{{ fmtAttachmentSize(attachment.size) }}</span></span>
            <button class="agent-draft-remove" title="移除附件" aria-label="移除附件" @click="removeAttachment(attachment.id)">×</button>
          </div>
        </div>
      </div>
      <div v-if="goalBarVisible" class="agent-goal-bar" :class="goal?.status === 'paused' ? 'paused' : 'running'">
        <svg class="agent-goal-bar-icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="7" cy="9" r="4.2" fill="none" stroke="currentColor" stroke-width="1.3" />
          <circle cx="7" cy="9" r="1.4" fill="currentColor" />
          <path d="M10 6 13.1 2.9M10.6 2.9h2.5v2.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
        </svg>
        <b class="agent-goal-bar-state">{{ goalStatusText }}</b>
        <span class="agent-goal-bar-count" :title="goalTagTitle">{{ goalCountText }}</span>
        <button class="agent-goal-bar-btn" title="编辑目标" aria-label="编辑目标" @click="openGoalEdit"><UiIcon name="edit" :size="12" /></button>
        <button class="agent-goal-bar-btn" :title="goal?.status === 'running' ? '暂停目标' : '续跑目标'" :aria-label="goal?.status === 'running' ? '暂停目标' : '续跑目标'" @click="toggleGoalState"><UiIcon :name="goal?.status === 'running' ? 'pause' : 'play'" :size="12" /></button>
        <button class="agent-goal-bar-btn danger" title="取消目标" aria-label="取消目标" @click="cancelGoal"><UiIcon name="delete" :size="12" /></button>
      </div>
      <div
        class="agent-composer-resize"
        :class="{ dragging: composerResizing }"
        :style="{ '--glow-x': composerGlowX }"
        title="拖动调整输入框高度，双击复位"
        @pointermove="setComposerGlow"
        @pointerdown="startComposerResize"
        @dblclick="resetComposerHeight"
      ></div>
      <div ref="composerShellEl" class="agent-composer-shell ui-shell">
      <div
        ref="editor"
        class="agent-editor"
        contenteditable="true"
        spellcheck="false"
        :data-placeholder="composerPlaceholder"
        :aria-label="composerPlaceholder"
        title="Shift+Enter 换行"
        @keydown="onEditorKeydown"
        @paste="onEditorPaste"
        @input="onEditorInput"
        @click="onEditorClick"
      />
      <div class="agent-controls">
        <button class="agent-attach" title="添加图片或文件" aria-label="添加图片或文件" @click="onAttachPick">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 4.5 5.2 8.8a2.4 2.4 0 0 0 3.4 3.4l4.6-4.6a3.4 3.4 0 0 0-4.8-4.8L3.8 7.4a4.4 4.4 0 0 0 6.2 6.2l4-4" /></svg>
        </button>
        <UiMenu :items="autonomyItems" align="start" content-class="agent-mode-menu" @select="setAutonomy">
          <template #trigger><button class="agent-autonomy" :title="'访问控制：' + (AUTONOMY_LABELS[autonomy] || autonomy) + '。' + (autonomyItems.find(item => item.key === autonomy)?.hint || '')">{{ AUTONOMY_LABELS[autonomy] || autonomy }}<i>▾</i></button></template>
          <template #item="{ item }">
            <button class="agent-mode-item" :class="{ active: item.active, danger: item.danger }">
              <span class="agent-mode-icon">
                <svg v-if="item.key === 'chat'" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.6 13 3.7v4c0 2.9-2.1 5.3-5 6.7-2.9-1.4-5-3.8-5-6.7v-4z"/><path d="M5.6 8.2 7.4 10l3.3-3.7"/></svg>
                <svg v-else-if="item.key === 'smart'" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2"/><path d="M6.8 5.4 10.8 8l-4 2.6z"/></svg>
                <svg v-else viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.2 14 13H2z"/><path d="M8 6v3.2M8 11.2v.2"/></svg>
              </span>
              <span class="agent-mode-copy"><b>{{ item.label }}</b><em>{{ item.hint }}</em></span>
              <i v-if="item.active">✓</i>
            </button>
          </template>
        </UiMenu>
        <div class="agent-model-wrap">
          <UiMenu
            :items="chatModels.map(model => ({ key: model.id, label: model.name, hint: model.api === 'anthropic' ? 'Anthropic' : 'OpenAI', active: effectiveModelId === model.id }))"
            content-class="agent-model-menu" align="start" :side-offset="6"
            @select="setModel">
            <template #trigger><button class="agent-provider" :title="libraryMode ? '全局默认对话模型；新项目继承此模型' : '本项目对话模型；本项目所有会话共用'"><span class="agent-provider-name">{{ activeModelName }}</span><i>▾</i></button></template>
            <template #item="{ item }">
              <button class="agent-model-option" :class="{ on: item.active }"><b>{{ item.label }}</b><em>{{ item.hint }}</em></button>
            </template>
          </UiMenu>
        </div>
        <div v-if="planArmed" class="agent-goal-tag plan">
          <button class="agent-goal-main" :title="planTagTitle" aria-label="计划模式">
            <svg class="agent-goal-icon" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 3.2h8M4 8h8M4 12.8h5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
              <circle cx="1.8" cy="3.2" r=".8" fill="currentColor" />
              <circle cx="1.8" cy="8" r=".8" fill="currentColor" />
              <circle cx="1.8" cy="12.8" r=".8" fill="currentColor" />
            </svg>
            <span>计划</span>
          </button>
          <button class="agent-goal-remove" title="退出计划模式" aria-label="退出计划模式" @click.stop="planArmed = false">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="7" fill="currentColor" />
              <path d="M5.8 5.8 10.2 10.2M10.2 5.8 5.8 10.2" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" />
            </svg>
          </button>
        </div>
        <div v-if="goalArmed" class="agent-goal-tag armed">
          <button class="agent-goal-main" :title="goalTagTitle" aria-label="目标模式">
            <svg class="agent-goal-icon" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="7" cy="9" r="4.2" fill="none" stroke="currentColor" stroke-width="1.3" />
              <circle cx="7" cy="9" r="1.4" fill="currentColor" />
              <path d="M10 6 13.1 2.9M10.6 2.9h2.5v2.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
            </svg>
            <span>目标</span>
          </button>
          <button class="agent-goal-remove" title="退出目标模式" aria-label="退出目标模式" @click.stop="removeGoalTag">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="7" fill="currentColor" />
              <path d="M5.8 5.8 10.2 10.2M10.2 5.8 5.8 10.2" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" />
            </svg>
          </button>
        </div>
        <button class="agent-send" :class="{ stop: busy }" :title="busy ? '停止本轮' : '发送'" @click="busy ? cancel() : send()">
          <svg v-if="busy" viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.2"/></svg>
          <svg v-else viewBox="0 0 16 16" aria-hidden="true"><path d="M8 12.5V4M4.6 7.2 8 3.8l3.4 3.4"/></svg>
        </button>
      </div>
      </div>
      <div class="agent-context-row">
        <UiPopover :open="contextOpen" side="top" align="end" :side-offset="8" content-class="agent-context-pop" @update:open="value => contextOpen = value">
          <template #trigger>
            <button class="agent-context-trigger" :aria-expanded="contextOpen" aria-label="查看上下文占用">
              <span class="agent-context-line"><i :style="{ width: contextUsage.percent + '%' }"></i></span>
              <em>{{ contextUsage.percent }}%</em>
            </button>
          </template>
          <header><b>上下文窗口</b><span>{{ contextUsage.percent }}%</span></header>
          <p>展示当前会话的上下文占用；压缩会摘要更早内容，旧消息不再逐条发送。</p>
          <div class="agent-context-line big"><i :style="{ width: contextUsage.percent + '%' }"></i></div>
          <div class="agent-context-meta">{{ fmtTokens(contextUsage.usedTokens) }} / {{ fmtTokens(contextUsage.budget) }} tokens · 已压缩 {{ compactions.length }} 次</div>
          <div v-if="contextUsage.breakdown" class="agent-context-split">
            <span>系统 {{ fmtTokens(contextUsage.breakdown.system) }}</span>
            <span>工具 {{ fmtTokens(contextUsage.breakdown.tools) }}</span>
            <span>摘要 {{ fmtTokens(contextUsage.breakdown.summary) }}</span>
            <span>对话 {{ fmtTokens(contextUsage.breakdown.messages) }}</span>
          </div>
          <div class="agent-session-usage">
            <header><b>本会话用量</b><span>{{ sessionUsage.turns }} 回合</span></header>
            <div class="agent-usage-grid">
              <span>累计消耗 <b :title="`${sessionUsage.usedTokens} tokens`">{{ fmtTokens(sessionUsage.usedTokens) }}</b></span>
              <span>峰值上下文 <b :title="`${sessionUsage.peakTokens} tokens`">{{ fmtTokens(sessionUsage.peakTokens) }}</b></span>
              <span>模型输入 <b :title="`${sessionUsage.providerInputTokens} tokens`">{{ fmtTokens(sessionUsage.providerInputTokens) }}</b></span>
              <span>模型输出 <b :title="`${sessionUsage.providerOutputTokens} tokens`">{{ fmtTokens(sessionUsage.providerOutputTokens) }}</b></span>
              <span>执行步数 <b>{{ sessionUsage.steps }}</b></span>
              <span>上下文压缩 <b>{{ sessionUsage.compacted }}</b></span>
            </div>
            <div v-if="sessionUsage.recent.length" class="agent-usage-turns">
              <div v-for="turn in sessionUsage.recent" :key="turn.turnId" class="agent-usage-turn" :title="`消耗 ${turn.usedTokens} tokens · 输入 ${turn.providerInputTokens ?? 0} · 输出 ${turn.providerOutputTokens ?? 0} · 峰值 ${turn.peakTokens}`">
                <span>{{ fmtSessionTime(turn.createdAt) }}</span>
                <span>{{ turn.steps }} 步<em v-if="turn.compacted">已压缩</em></span>
                <span>{{ fmtTokens(turn.usedTokens) }}</span>
              </div>
            </div>
            <div v-else class="agent-usage-empty">还没有完成的回合。</div>
          </div>
          <button class="agent-compress" :disabled="compressing || busy" :title="busy ? '回合运行中不能压缩，等本轮结束后再操作' : ''" @click="compressContext">{{ compressing ? '压缩中…' : '压缩上下文' }}</button>
        </UiPopover>
      </div>

      <UiPopover :open="palette" anchored side="top" align="start" :side-offset="7" content-class="agent-palette" @update:open="onPaletteOpenChange">
        <template #anchor><span class="agent-palette-anchor" aria-hidden="true" /></template>
        <div v-if="paletteTabs.length" class="agent-palette-tabs">
          <button v-for="tab in paletteTabs" :key="tab.key" :class="{ on: paletteCategory === tab.key }" @click="selectPaletteCategory(tab.key)">{{ tab.label }}</button>
        </div>
        <div class="agent-palette-search">
          <input ref="search" v-model="paletteQuery" :placeholder="palettePlaceholder" @keydown="onSearchKeydown" @vue:mounted="focusPaletteSearch" />
        </div>
        <div v-if="paletteFileCrumbs.length" class="agent-palette-crumbs">
          <button class="agent-palette-crumb-back" title="上一级（←）" @click="paletteFileParent">‹</button>
          <button v-for="crumb in paletteFileCrumbs" :key="crumb.path" class="agent-palette-crumb" :class="{ on: crumb.path === paletteFileDir }" @click="goPaletteFileCrumb(crumb.path)">{{ crumb.label }}</button>
        </div>
        <div class="agent-palette-list">
          <template v-if="paletteCategory === 'file'">
            <div
              v-for="(item, index) in paletteFileOptions"
              :key="item.key"
              class="agent-palette-row agent-palette-file-row"
              :class="{ on: index === paletteActive }"
              @mouseenter="paletteActive = index"
              @click="onPaletteFileRowClick(item)"
            >
              <WorkspaceEntryIcon :kind="item.icon" :size="14" />
              <b>{{ item.label }}</b>
              <span>{{ item.type }}</span>
              <button v-if="item.isDir" class="agent-palette-pick" title="选中文件夹" @click.stop="choosePaletteFile(item)">选中</button>
            </div>
            <div v-if="!paletteFileOptions.length" class="agent-palette-empty">{{ paletteFileLoading ? '读取文件…' : paletteQuery.trim() ? '没有匹配项' : '当前目录为空' }}</div>
          </template>
          <template v-else>
            <button v-for="(item, index) in paletteOptions" :key="`${item.kind}-${item.id}`" class="agent-palette-row" :class="{ on: index === paletteActive }" @mouseenter="paletteActive = index" @click="insertRef(item.kind, item.id, item.label)">
              <i>{{ paletteLetter(item.kind) }}</i>
              <b>{{ item.label }}</b>
              <span>{{ item.type }}</span>
            </button>
            <div v-if="!paletteOptions.length" class="agent-palette-empty">{{ paletteCategory === 'recent' ? '还没有最近引用；切到其他类别挑选' : '没有匹配项' }}</div>
          </template>
        </div>
        <div v-if="paletteTabs.length || paletteCategory === 'file'" class="agent-palette-foot">
          <template v-if="paletteCategory === 'file'">
            <span><kbd>↑↓</kbd> 切换条目</span>
            <span><kbd>←→</kbd> 切换目录</span>
            <span><kbd>Tab</kbd> 打开文件夹</span>
            <span><kbd>Enter</kbd> 选中</span>
            <span><kbd>Esc</kbd> 关闭</span>
          </template>
          <template v-else>
            <span><kbd>↑↓</kbd> 选择</span>
            <span><kbd>←→</kbd> 切换类别</span>
            <span><kbd>Enter</kbd> / <kbd>Tab</kbd> 添加</span>
            <span><kbd>Esc</kbd> 关闭</span>
          </template>
        </div>
      </UiPopover>
    </div>
    </div>

    <button v-if="!stickBottom" class="agent-jump-bottom" :style="jumpBottomStyle" title="回到底部" aria-label="回到底部" @click="jumpToBottom">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 6.5L8 10l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </button>
    <div v-if="visibleTurns.length" class="agent-minimap" @mouseleave="minimapHover = null">
      <div class="agent-minimap-rail">
        <span v-for="turn in visibleTurns" :key="turn.id" class="agent-minimap-line agent-minimap-tick" :class="{ on: turn.index === activeTurn, hover: turn.index === minimapHover }" :style="{ top: `calc(50% + ${turn.tickTop}px)`, '--tick-width': lineWidth(turn) + 'px' }" @pointerenter="minimapHover = turn.index" @click="scrollToTurn(turn)"></span>
      </div>
      <div v-if="hoveredTurn" class="agent-minimap-panel">
        <button class="agent-minimap-card on" @click="scrollToTurn(hoveredTurn)">
          <span class="agent-minimap-card-main">
            <b>{{ hoveredTurn.userText || '继续对话' }}</b>
            <em v-if="hoveredTurn.assistantText">{{ hoveredTurn.assistantText }}</em>
          </span>
          <time>{{ fmtTime(hoveredTurn.time) }}</time>
        </button>
      </div>
    </div>

    <UiDialog :open="mediaPreview != null" title="媒体预览" content-class="md-media-dialog" @update:open="value => { if (!value) mediaPreview = null }">
      <div v-if="mediaPreview" class="md-media-body">
        <img v-if="mediaKind(mediaPreview) === 'image'" class="md-media-image" :src="mediaPreview" alt="" />
        <video v-else-if="mediaKind(mediaPreview) === 'video'" class="md-media-video" :src="mediaPreview" controls preload="metadata" />
        <audio v-else-if="mediaKind(mediaPreview) === 'audio'" :src="mediaPreview" controls />
        <div v-else class="md-media-empty">不支持在对话内预览该文件。</div>
        <div v-if="previewIsGenerated" class="md-media-actions">
          <button class="mini primary" :disabled="savingImage" @click="savePreviewImage(null)">保存为素材</button>
          <button v-if="variantParent" class="mini" :disabled="savingImage" @click="savePreviewImage(variantParent)">存为场景变体</button>
          <button class="mini" :disabled="savingImage" @click="openIndividualSave('view')">存为个体视图</button>
          <button class="mini" :disabled="savingImage" @click="openIndividualSave('ref')">存为个体参考图</button>
        </div>
      </div>
    </UiDialog>
    <UiDialog :open="readUser != null" title="你的提问" content-class="agent-read-dialog" @update:open="value => { if (!value) readUser = null }">
      <div v-if="readUser" class="agent-read-body">
        <div v-if="readUser.refs?.length || readUserParts.commands.length" class="agent-msg-refs">
          <span v-for="ref in readUser.refs" :key="`${ref.kind}-${ref.id}`" class="agent-ref-chip" :data-kind="ref.kind">{{ ref.label }}</span>
          <span v-for="(command, index) in readUserParts.commands" :key="`${command}-${index}`" class="agent-ref-chip" data-kind="command">{{ command }}</span>
        </div>
        <div v-if="readUserParts.text" class="agent-user-text">{{ readUserParts.text }}</div>
      </div>
    </UiDialog>
    <UiDialog :open="individualSaveOpen" :title="individualSaveMode === 'view' ? '存入个体视图' : '存入个体参考图'" content-class="agent-individual-dialog" @update:open="value => { if (!value) individualSaveOpen = false }">
      <div class="agent-individual-body">
        <label>个体<UiSelect :model-value="individualTargetId ?? ''" :options="individualOptions.map(item => ({ value: item.id, label: item.name }))" placeholder="选择个体" @update:model-value="value => individualTargetId = Number(value) || null" /></label>
        <label v-if="individualSaveMode === 'view'">视图槽<UiSelect :model-value="individualSlot" :options="slotOptions" @update:model-value="value => individualSlot = String(value) as any" /></label>
        <p v-if="!individualOptions.length" class="agent-individual-note">还没有个体；请先在主体库创建。</p>
        <p v-else-if="individualSaveMode === 'view' && slotOccupied" class="agent-individual-warn">该槽位已有图片；保存会替换原图，并解析新图合并特征。</p>
        <p v-else class="agent-individual-note">由你选择个体与位置；模型不会自行判断视图类型。</p>
      </div>
      <footer class="modal-foot">
        <div class="modal-foot-actions"><button class="btn primary" :disabled="!individualTargetId || savingImage" @click="saveGeneratedToIndividual">{{ individualSaveMode === 'view' ? '确认存入视图' : '存入参考图' }}</button></div>
      </footer>
    </UiDialog>
    <UiDialog :open="goalEditing" title="编辑目标" content-class="agent-goal-edit-dialog" @update:open="value => { if (!value) goalEditing = false }">
      <div class="agent-goal-edit-body">
        <textarea v-model="goalDraft" rows="4" placeholder="写要达成的目标" @keydown.ctrl.enter.prevent="saveGoalEdit" />
        <p class="agent-goal-edit-note">只改目标文字，推进次数与预算沿用当前目标，不重置。</p>
      </div>
      <footer class="modal-foot">
        <div class="modal-foot-actions"><button class="btn primary" :disabled="!goalEditDirty || goalSaving" @click="saveGoalEdit">保存</button></div>
      </footer>
    </UiDialog>
  </div>
</template>

<style scoped>
.agent-panel{height:100%;min-height:0;display:flex;flex-direction:column;background:var(--paper);position:relative}
.agent-drop-overlay{position:absolute;inset:0;z-index:30;display:grid;place-items:center;background:var(--paper);opacity:.97;pointer-events:none}
.agent-drop-card{display:flex;flex-direction:column;align-items:center;gap:4px;padding:14px 20px;border:1px dashed var(--accent-border);border-radius:10px;background:var(--card);color:var(--accent-deep);box-shadow:var(--shadow-2)}
.agent-drop-card svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.agent-drop-card b{font-size:13px;font-weight:600;color:var(--ink)}
.agent-drop-card span{font-size:11px;color:var(--muted)}
.agent-column{width:min(100%,max(560px,58%));margin:0 auto;flex:1;min-height:0;display:flex;flex-direction:column;background:var(--paper);position:relative}
.agent-col-resizer{position:absolute;top:0;bottom:0;width:9px;z-index:10;cursor:col-resize;touch-action:none}
.agent-col-resizer.left{left:-5px}
.agent-col-resizer.right{right:-5px}
.agent-col-resizer::after{content:"";position:absolute;left:50%;top:var(--glow-y,50%);width:2px;height:96px;transform:translate(-50%,-50%);border-radius:2px;background:linear-gradient(to bottom,transparent,var(--accent),transparent);opacity:0;transition:opacity .14s ease;pointer-events:none}
.agent-col-resizer:hover::after,.agent-panel.resizing .agent-col-resizer::after{opacity:.85}
.agent-sessionbar{height:40px;flex:none;display:flex;align-items:center;gap:4px;padding:0 8px;box-shadow:inset 0 -1px 0 var(--line2);background:var(--paper);position:relative}
.agent-session-trigger{display:flex;align-items:center;gap:6px;height:28px;min-width:0;max-width:240px;padding:0 8px;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--ink);font-size:12px;cursor:pointer;outline:none}
.agent-session-trigger:hover,.agent-session-trigger.on{background:var(--surface-2);color:var(--ink)}
.agent-session-glyph{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;flex:none;opacity:.75}
.agent-session-trigger:hover .agent-session-glyph,.agent-session-trigger.on .agent-session-glyph{opacity:1;color:var(--accent-deep)}
.agent-session-trigger-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.agent-session-trigger i{flex:none;font-style:normal;font-size:11px;color:var(--muted)}
.agent-sessionbar-spacer{flex:1}
.agent-session-new{width:30px;height:30px;border:1px solid transparent;background:transparent;color:var(--muted);border-radius:6px;font-size:13px;line-height:1;cursor:pointer;flex:none;padding:0;margin-left:2px}
.agent-session-new:hover{background:var(--surface-2);border-color:var(--line);color:var(--ink)}


.agent-chat-region{flex:1;min-height:0;position:relative;display:flex;min-width:0;background:var(--paper)}
.agent-chat{flex:1;min-height:0;overflow:auto;padding:14px 16px 176px;scrollbar-width:none;overflow-x:hidden;overflow-anchor:none}
.agent-jump-bottom{position:absolute;right:7px;bottom:190px;z-index:11;width:26px;height:26px;padding:0;display:grid;place-items:center;border:1px solid var(--line);border-radius:50%;background:var(--card);color:var(--muted);box-shadow:var(--shadow-card);cursor:pointer;transition:background .12s,color .12s}
.agent-jump-bottom:hover{background:var(--surface-2);color:var(--ink)}
.agent-jump-bottom svg{width:12px;height:12px}
.agent-chat::-webkit-scrollbar{display:none}
.agent-empty{display:flex;flex-direction:column;gap:6px;padding:12px 2px;color:var(--muted);font-size:13px;line-height:1.65}
.agent-empty b{font-size:14px;font-weight:600;color:var(--ink)}
.agent-actions{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
.agent-actions button{height:26px;padding:0 8px;border:1px solid var(--line-strong);background:var(--card);color:var(--ink);border-radius:6px;font-size:12px;cursor:pointer}
.agent-msg{display:flex;flex-direction:column;gap:6px;margin-bottom:22px;max-width:100%}
.agent-msg.user{align-items:flex-end}
.agent-process-wrap{max-width:100%}
.agent-process{background:transparent;border:0;border-radius:0;overflow:visible;max-width:100%}
.agent-process-head{display:flex;align-items:center;gap:6px;height:30px;padding:0 2px;cursor:pointer;color:var(--muted);font-size:12px;outline:none;user-select:none}
.agent-process-head:hover{background:transparent}
.agent-process-head b{font-size:12px;font-weight:600;color:var(--ink)}
.agent-process-head em{font-style:normal;font-size:11px;color:var(--muted)}
.agent-process-head.static{cursor:default}
.agent-process-spinner{width:10px;height:10px;margin-left:auto;border:1.5px solid var(--line);border-top-color:var(--accent);border-radius:50%;animation:agent-spin .8s linear infinite;flex:none}
.agent-process-spinner + .agent-process-copy{margin-left:0}
.agent-process-body{padding:2px 0 5px 14px;margin-left:9px;border-top:0;border-left:1px solid var(--line);max-height:272px;overflow:auto;scrollbar-width:none;-webkit-mask-image:linear-gradient(to bottom,transparent 0,#000 14px,#000 calc(100% - 14px),transparent 100%);mask-image:linear-gradient(to bottom,transparent 0,#000 14px,#000 calc(100% - 14px),transparent 100%)}
.agent-process-body::-webkit-scrollbar{display:none}
.agent-process-head svg{width:10px;height:10px;flex:none;color:var(--muted);transition:transform .12s}
.agent-process-head svg.on{transform:rotate(180deg)}
.agent-process-copy{margin-left:auto;width:22px;height:22px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--muted);cursor:pointer;display:grid;place-items:center;flex:none}
.agent-process-copy:hover{background:var(--card);color:var(--ink)}
.agent-process-copy.copied{color:var(--success)}
.agent-process-copy svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round;transition:none}
.agent-narration{margin:6px 0 2px;padding:0 2px;font-size:13px;line-height:1.65;color:var(--ink)}
.agent-narration :deep(.agent-markdown){font-size:13px;line-height:1.65}
.agent-run-fail{font-style:normal;font-size:11px;color:var(--danger);white-space:nowrap}
.agent-thought-item{margin:1px 0}
.agent-thought{display:flex;align-items:center;gap:7px;width:100%;min-height:26px;padding:2px 7px;border:0;border-radius:6px;background:transparent;color:var(--ink);font-size:12px;line-height:1.55;text-align:left;cursor:default;min-width:0}
.agent-row-glyph{width:14px;height:14px;flex:none;display:grid;place-items:center;color:var(--muted)}
.agent-row-glyph svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.agent-row-glyph.done{color:var(--ok)}
.agent-row-glyph.running{color:var(--accent)}
.agent-thought-state{margin-left:auto;flex:none;font-size:11px;color:var(--muted);white-space:nowrap}
.agent-thought-state.running{color:var(--info)}
.agent-thought.expandable{cursor:pointer}
.agent-thought.expandable:hover{background:var(--card)}
.agent-thought-tag{flex:none;font-size:11px;color:var(--muted)}
.agent-thought-text{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-thought-full{padding:2px 7px 5px 52px;font-size:12px;line-height:1.65;color:var(--ink);overflow-wrap:anywhere}
.agent-thought-full :deep(.agent-markdown){font-size:12px;line-height:1.65;color:var(--ink)}
.agent-tool-row{display:flex;align-items:center;gap:7px;min-height:28px;padding:2px 7px;border-radius:6px;font-size:12px;min-width:0;color:var(--ink)}
.agent-tool-row:hover{background:var(--card)}
.agent-tool-glyph{width:14px;height:14px;flex:none;display:grid;place-items:center;color:var(--muted)}
.agent-tool-glyph svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.agent-tool-glyph.done{color:var(--ok)}
.agent-tool-glyph.error{color:var(--danger)}
.agent-spin-dot{width:9px;height:9px;border:1.5px solid var(--line);border-top-color:var(--accent);border-radius:50%;animation:agent-spin .8s linear infinite;display:block}
.agent-idle-dot{width:5px;height:5px;border-radius:50%;background:var(--line-strong);display:block}
.agent-tool-row b{font-weight:500;color:var(--ink);white-space:nowrap;flex:none}
.agent-tool-cmd{min-width:0;font-family:"Cascadia Code","Consolas",monospace;font-size:11px;line-height:1.5;color:var(--ink);background:var(--card);border:1px solid var(--line2);border-radius:4px;padding:0 5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.agent-tool-detail{min-width:0;flex:1;font-size:11px;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-tool-state{margin-left:auto;font-size:11px;color:var(--muted);white-space:nowrap;flex:none}
.agent-tool-row.done .agent-tool-state{color:var(--muted)}
.agent-tool-row.running .agent-tool-state{color:var(--info)}
.agent-tool-row.pending .agent-tool-state{color:var(--muted)}
.agent-tool-row.error .agent-tool-state{color:var(--danger)}
.agent-tool-error{margin:0 7px 4px 35px;font-size:11px;line-height:1.5;color:var(--danger);overflow-wrap:anywhere}
.agent-attachments{display:flex;flex-direction:column;gap:6px;max-width:100%}
.agent-attachments .agent-search-results{margin-top:0}
.agent-bubble{font-size:13px;line-height:1.65;color:var(--ink);white-space:normal;overflow-wrap:anywhere;max-width:100%;user-select:text;cursor:text}
.agent-user-text,.agent-thought-text,.agent-thought-full,.agent-tool-cmd,.agent-tool-detail,.agent-tool-error{user-select:text;cursor:text}
.agent-msg.user .agent-bubble{display:flex;flex-direction:column;align-items:flex-start;gap:6px;text-align:left;color:var(--ink);font-weight:400;line-height:1.6;white-space:normal;background:var(--surface-2);border:0;border-radius:12px;padding:8px 12px;max-width:88%}
.agent-msg-refs{display:flex;flex-wrap:wrap;gap:4px;max-width:100%}
.agent-user-text{max-width:100%;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6}
.agent-live-interjection{width:100%;margin:4px 0 10px}
.agent-msg.system{align-items:stretch;gap:4px;margin-bottom:12px}
.agent-system-row{display:flex;align-items:center;gap:5px;width:100%;min-width:0;min-height:26px;padding:0 2px;border:0;border-radius:6px;background:transparent;color:var(--ink);font-size:13px;line-height:1.65;cursor:default}
.agent-system-row.expandable{cursor:pointer}
.agent-system-row.expandable:hover .agent-system-chev{color:var(--ink)}
.agent-system-row:focus-visible{outline:1px solid var(--accent-border);outline-offset:2px}
.agent-system-mark{width:16px;height:16px;flex:none;display:grid;place-items:center;color:var(--muted)}
.agent-system-mark svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.agent-system-tag{flex:none;font-size:13px;font-weight:600;color:var(--ink);white-space:nowrap}
.agent-system-sep{flex:none;font-size:13px;color:var(--muted);margin:0 -2px}
.agent-system-text{flex:1;min-width:0;font-size:13px;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-system-chev{width:11px;height:11px;flex:none;color:var(--muted);transition:transform .12s,color .12s}
.agent-system-chev path{fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.agent-system-row.open .agent-system-chev{transform:rotate(180deg)}
.agent-system-full{margin:0 0 0 21px;padding:4px 0 4px 9px;border-left:1px solid var(--line);font-size:13px;line-height:1.65;color:var(--ink);white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;cursor:text}
.agent-system-link{display:inline;padding:0;border:0;border-bottom:1px dashed var(--accent-border);background:transparent;color:var(--accent-deep);font:inherit;line-height:inherit;text-align:left;cursor:pointer;overflow-wrap:anywhere}
.agent-system-link:hover{border-bottom-color:var(--accent);color:var(--ink)}
.agent-msg.system .agent-meta{padding:0 2px}
.agent-live-system{width:100%;margin:4px 0 10px}
:deep(.agent-ref-chip){display:inline-flex;align-items:center;height:19px;padding:0 5px;margin:0 2px 2px 0;border:1px solid var(--line);background:var(--surface-2);color:var(--ink);border-radius:6px;font-size:11px;white-space:nowrap;line-height:17px;user-select:none;vertical-align:1px}
:deep(.agent-ref-chip[data-kind="shot"]){border-color:var(--accent-border);background:var(--accent-soft);color:var(--accent-deep)}
:deep(.agent-ref-chip[data-kind="cast"]){border-color:var(--blue-line);background:var(--blue-soft);color:var(--blue)}
:deep(.agent-ref-chip[data-kind="file"]){border-color:var(--line);background:var(--surface-2);color:var(--ink)}
:deep(.agent-ref-chip[data-kind="workspace"]){border-color:var(--line-strong);background:var(--card);color:var(--ink)}
:deep(.agent-ref-chip[data-kind="skill"]){border-color:var(--accent-border);background:var(--accent-soft);color:var(--accent-deep)}
:deep(.agent-ref-chip[data-kind="mcp"]){border-style:dashed;border-color:var(--accent-border);background:var(--card);color:var(--accent-deep)}
:deep(.agent-ref-chip .ref-x){width:16px;height:16px;margin:0 -3px 0 2px;border:0;border-radius:4px;background:none;color:var(--muted);cursor:pointer;font-size:12px;line-height:1;padding:0;display:grid;place-items:center;flex:none}
:deep(.agent-ref-chip .ref-x:hover){background:var(--surface-3);color:var(--ink)}
.agent-msg.user .agent-ref-chip{background:var(--card)}
.agent-meta{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--muted);min-height:20px;width:100%}
.agent-msg.user .agent-meta{justify-content:flex-end}
.agent-interrupted{font-size:11px;color:var(--warning)}
.agent-meta .copy{min-height:26px;border:0;background:none;color:var(--muted);cursor:pointer;font-size:12px;padding:0 4px}
.agent-meta .copy:hover{color:var(--accent-deep)}
.agent-meta .undo{min-height:26px;border:0;background:none;color:var(--accent-deep);cursor:pointer;font-size:12px;padding:0 4px}
.agent-busy{display:flex;align-items:center;gap:3px;font-size:11px;color:var(--muted);padding:3px 0}
.agent-busy span{width:3px;height:3px;border-radius:50%;background:var(--muted);animation:agent-blink 1s infinite}
.agent-busy span:nth-child(2){animation-delay:.15s}.agent-busy span:nth-child(3){animation-delay:.3s}
@keyframes agent-blink{0%,100%{opacity:.25}50%{opacity:1}}
.agent-composer{position:absolute;left:0;right:0;bottom:0;padding:0 10px 8px;background:var(--paper);z-index:5}
.agent-task-line{display:flex;align-items:center;gap:6px;height:24px;margin:0 2px 6px;padding:0 9px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--muted);font-size:11px;line-height:1;overflow:hidden}
.agent-task-line b{font-weight:600;color:var(--ink);white-space:nowrap;flex:none}
.agent-task-line span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-task-line em{font-style:normal;margin-left:auto;flex:none;color:var(--muted);opacity:.8}
.agent-question{margin:0 2px 6px;padding:10px 11px;border:1px solid var(--accent-border);border-radius:10px;background:var(--card);box-shadow:var(--shadow-2);max-height:300px;overflow:auto;scrollbar-width:none}
.agent-question::-webkit-scrollbar{display:none}
.agent-question header{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted)}
.agent-question header b{font-size:13px;color:var(--ink);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.agent-question header span{margin-left:auto;flex:none;font-size:11px}
.agent-question>p{margin:6px 0 9px;font-size:13px;line-height:1.55;color:var(--ink)}
.agent-question-options{display:flex;flex-direction:column;gap:6px}
.agent-question-option{display:flex;align-items:flex-start;gap:8px;width:100%;padding:8px 9px;border:1px solid var(--line);border-radius:8px;background:var(--panel);text-align:left;cursor:pointer;color:var(--ink)}
.agent-question-option:hover{border-color:var(--accent-border);background:var(--accent-soft)}
.agent-question-option.on{border-color:var(--ink);background:var(--accent-soft)}
.agent-question-index{flex:none;width:18px;height:18px;border:1px solid var(--line-strong);border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:11px;color:var(--muted);font-style:normal}
.agent-question-option.on .agent-question-index{border-color:var(--ink);background:var(--ink);color:var(--card)}
.agent-question-copy{min-width:0;display:flex;flex-direction:column;gap:2px}
.agent-question-copy b{font-size:12px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.agent-question-copy em{font-style:normal;font-size:11px;line-height:1.45;color:var(--muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.agent-question-check{margin-left:auto;flex:none;font-style:normal;color:var(--accent-deep)}
.agent-question-other{margin-top:8px}
.agent-question-other input{width:100%;height:30px;padding:0 9px;border:1px solid var(--line-input);border-radius:7px;background:var(--card);color:var(--ink);font-size:12px}
.agent-question-actions{display:flex;align-items:center;gap:8px;margin-top:9px}
.agent-question-actions span{font-size:11px;color:var(--muted);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.agent-queue{margin:0 2px 6px;border:1px solid var(--line);border-radius:10px;background:var(--card);overflow:auto;max-height:190px;scrollbar-width:none}
.agent-queue::-webkit-scrollbar{display:none}
.agent-queue-row{display:flex;align-items:center;gap:7px;min-height:34px;padding:5px 8px;border-bottom:1px solid var(--line);font-size:12px;cursor:default;background:var(--card)}
.agent-queue-row:last-child{border-bottom:0}
.agent-queue-row.dragging{opacity:.45}
.agent-queue-row.editing{background:var(--panel)}
.agent-queue-handle{flex:none;color:var(--muted);font-size:11px;letter-spacing:-2px;cursor:grab;user-select:none}
.agent-queue-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink)}
.agent-queue-attach{flex:none;font-size:11px;color:var(--muted);border:1px solid var(--line);border-radius:4px;padding:1px 4px}
.agent-queue-action{flex:none;height:23px;padding:0 7px;border:1px solid var(--line);border-radius:5px;background:var(--panel);color:var(--ink);font-size:11px;cursor:pointer}
.agent-queue-action:hover{border-color:var(--accent-border);color:var(--accent-deep)}
.agent-queue-action.primary{background:var(--accent);border-color:var(--accent);color:#fff}
.agent-queue-action.primary:disabled{opacity:.45;cursor:default}
.agent-queue-icon{flex:none;width:24px;height:24px;display:flex;align-items:center;justify-content:center;border:0;border-radius:5px;background:transparent;color:var(--muted);cursor:pointer}
.agent-queue-icon:hover{background:var(--panel);color:var(--ink)}
.agent-queue-edit{flex:1;min-width:0;min-height:42px;resize:vertical;padding:5px 7px;border:1px solid var(--line-strong);border-radius:6px;background:var(--card);color:var(--ink);font:inherit;font-size:12px;line-height:1.5}
.agent-goal-tag{position:relative;display:inline-flex;align-items:center;height:26px;padding:0 9px 0 7px;border:1px solid var(--accent-border);border-radius:6px;background:var(--accent-soft);color:var(--accent-deep);font-size:11px;flex:none;white-space:nowrap}
.agent-goal-bar{display:flex;align-items:center;gap:6px;height:28px;margin:0 0 2px;padding:0 4px 0 8px;border:1px solid var(--info-border);border-radius:8px;background:var(--info-soft);color:var(--info)}
.agent-goal-bar.paused{border-color:var(--warning-border);background:var(--warning-soft);color:var(--warning)}
.agent-goal-bar.paused .agent-goal-bar-count{color:var(--warning)}
.agent-goal-bar-icon{width:12px;height:12px;flex:none}
.agent-goal-bar-state{flex:none;font-size:11px;font-weight:600}
.agent-goal-bar-count{flex:1;min-width:0;font-size:12px;color:var(--info);font-variant-numeric:tabular-nums}
.agent-goal-bar-btn{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;flex:none;padding:0;border:0;border-radius:5px;background:transparent;color:inherit;cursor:pointer}
.agent-goal-bar-btn:hover,.agent-goal-bar-btn:focus-visible{outline:none;background:transparent;color:var(--ink)}
.agent-goal-bar-btn.danger:hover,.agent-goal-bar-btn.danger:focus-visible{color:var(--danger)}
.agent-goal-main{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer}
.agent-goal-tag.armed .agent-goal-main,.agent-goal-tag.plan .agent-goal-main{cursor:default}
.agent-goal-icon{width:12px;height:12px;flex:none;transition:opacity .12s}
.agent-goal-remove{position:absolute;left:5px;top:5px;width:14px;height:14px;padding:0;border:0;background:transparent;color:currentColor;opacity:0;pointer-events:none;cursor:pointer;transition:opacity .12s}
.agent-goal-remove svg{display:block;width:14px;height:14px}
.agent-goal-tag:hover .agent-goal-icon{opacity:0}
.agent-goal-tag:hover .agent-goal-remove{opacity:1;pointer-events:auto}
.agent-goal-remove:hover{color:var(--danger, #d1435b)}
.agent-goal-edit-body{padding:12px 14px;display:flex;flex-direction:column;gap:8px}
.agent-goal-edit-body textarea{width:100%;min-height:96px;max-height:220px;resize:none;border:1px solid var(--line-input);border-radius:8px;padding:9px 11px;background:var(--card);color:var(--ink);font-size:13px;line-height:1.6;outline:none;transition:border-color .14s,box-shadow .14s}
.agent-goal-edit-body textarea:hover{border-color:var(--line-input-hover)}
.agent-goal-edit-body textarea:focus{border-color:var(--accent);background:var(--card)}
.agent-goal-edit-note{margin:0;font-size:11px;line-height:1.5;color:var(--muted)}
.agent-task-dot{width:6px;height:6px;border-radius:50%;background:var(--accent);flex:none;animation:agent-task-pulse 1.2s ease-in-out infinite}
@keyframes agent-task-pulse{0%,100%{opacity:.35}50%{opacity:1}}
.agent-composer-resize{position:relative;height:8px;margin-bottom:-8px;z-index:6;cursor:row-resize;touch-action:none}
.agent-composer-resize::after{content:"";position:absolute;left:var(--glow-x,50%);top:0;width:76px;height:13px;transform:translate(-50%,-50%);background:linear-gradient(to right,transparent 0%,var(--accent) 42%,var(--accent) 58%,transparent 100%) center/76px 1px no-repeat,radial-gradient(ellipse at center,var(--accent-border) 0%,transparent 72%);opacity:0;transition:opacity .12s;pointer-events:none}
.agent-composer-resize:hover::after,.agent-composer-resize.dragging::after{opacity:1}
.agent-composer-shell{border:1px solid var(--line);border-radius:14px;background:var(--card);overflow:hidden;box-shadow:var(--shadow-card);transition:border-color .12s,box-shadow .12s}
.agent-composer-shell:focus-within{border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-soft)}
.agent-draft-float{position:absolute;left:0;right:0;bottom:calc(100% + 8px);z-index:8;padding:8px;border:1px solid var(--line);border-radius:12px;background:var(--card);box-shadow:var(--shadow-modal);max-height:172px;overflow:auto;scrollbar-width:none}
.agent-draft-float::-webkit-scrollbar{display:none}
.agent-draft-attachments{display:flex;flex-wrap:wrap;gap:6px}
.agent-draft-attachment{position:relative;display:flex;align-items:center;min-width:0}
.agent-draft-attachment.image{width:56px;height:56px;border:1px solid var(--line2);border-radius:8px;overflow:hidden;background:var(--surface-2)}
.agent-draft-thumb{width:100%;height:100%;padding:0;border:0;background:transparent;cursor:zoom-in}
.agent-draft-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.agent-draft-file{display:flex;align-items:center;gap:6px;max-width:190px;height:46px;padding:0 24px 0 5px;border:1px solid var(--line2);border-radius:8px;background:var(--surface-2);min-width:0}
.agent-draft-file i{width:28px;height:28px;border-radius:6px;background:var(--card);color:var(--muted);font-style:normal;font-size:11px;font-weight:600;display:grid;place-items:center;flex:none}
.agent-draft-file b{font-size:11px;font-weight:500;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.agent-draft-file span{font-size:11px;color:var(--muted);flex:none;margin-left:auto}
.agent-draft-remove{position:absolute;right:3px;top:3px;width:18px;height:18px;padding:0;border:1px solid var(--line2);border-radius:6px;background:var(--card);color:var(--muted);font-size:12px;line-height:1;cursor:pointer;display:grid;place-items:center;z-index:1}
.agent-draft-remove:hover{background:var(--surface-2);color:var(--ink)}
.agent-message-attachments{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:5px}
.agent-message-attachment-image{width:72px;height:72px;padding:0;border:1px solid var(--line2);border-radius:8px;overflow:hidden;background:var(--card);cursor:zoom-in;flex:none}
.agent-message-attachment-image img{width:100%;height:100%;object-fit:cover;display:block}
.agent-message-attachment-file{display:flex;align-items:center;gap:5px;max-width:230px;height:30px;padding:0 8px 0 4px;border:1px solid var(--line2);border-radius:6px;background:var(--card);min-width:0}
.agent-message-attachments .agent-message-attachment-file{font:inherit;text-align:left;cursor:pointer}
.agent-message-attachments .agent-message-attachment-file:hover{border-color:var(--line);background:var(--surface-2)}
.agent-message-attachment-file i{width:22px;height:22px;border-radius:4px;background:var(--surface-2);color:var(--muted);font-style:normal;font-size:11px;font-weight:600;display:grid;place-items:center;flex:none}
.agent-message-attachment-file b{font-size:11px;font-weight:500;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.agent-message-attachment-size{font-size:11px;color:var(--muted);white-space:nowrap;flex:none;margin-left:auto}
.agent-artifact-block{display:flex;flex-direction:column;gap:3px;max-width:100%}
.agent-artifact-wrap{position:relative;max-width:100%}
.agent-artifact-wrap.collapsed{max-height:186px;overflow:hidden;-webkit-mask-image:linear-gradient(to bottom,#000 55%,transparent);mask-image:linear-gradient(to bottom,#000 55%,transparent)}
.agent-artifact-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:6px;max-width:100%}
.agent-artifact-item{display:flex;flex-direction:column;gap:3px;min-width:0;margin:0}
.agent-artifact-tile{position:relative;width:100%;height:72px;border:1px solid var(--line2);border-radius:6px;background:var(--card);overflow:hidden;padding:0;cursor:pointer;display:grid;place-items:center;color:var(--muted);font-size:11px}
.agent-artifact-tile:hover{border-color:var(--accent-border)}
.agent-artifact-tile img,.agent-artifact-tile video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block;pointer-events:none}
.agent-artifact-kind{display:grid;place-items:center;width:34px;height:34px;border-radius:9px;background:var(--surface-2);color:var(--muted)}
.agent-artifact-kind svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.agent-artifact-kind.audio{background:var(--accent-soft);color:var(--accent-deep)}
.agent-artifact-kind.video{background:var(--blue-soft);color:var(--blue)}
.agent-artifact-kind.file{background:var(--warning-soft);color:var(--warning)}
.agent-artifact-label{font-size:11px;line-height:1.3;color:var(--muted);text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-artifact-play{position:absolute;left:50%;top:50%;width:20px;height:20px;margin:-10px 0 0 -10px;border-radius:50%;background:rgba(0,0,0,.55);display:grid;place-items:center;pointer-events:none}
.agent-artifact-play svg{width:12px;height:12px;fill:#fff;stroke:none}
.agent-artifact-more{align-self:flex-start;padding:0;border:0;background:none;color:var(--accent-deep);font-size:11px;line-height:1.4;cursor:pointer}
.agent-artifact-more:hover{text-decoration:underline}
.agent-editor{min-height:54px;max-height:420px;overflow:auto;border:0;background:transparent;border-radius:0;padding:7px;font-size:13px;line-height:1.5;color:var(--ink);outline:none;white-space:pre-wrap;cursor:text;user-select:text}
.agent-editor:empty:before{content:attr(data-placeholder);color:var(--muted)}.agent-controls{height:40px;border-top:1px solid var(--line2);border-radius:0;background:transparent;display:flex;align-items:center;gap:7px;padding:0 8px}
.agent-editor::-webkit-scrollbar{width:6px;height:6px}
.agent-editor::-webkit-scrollbar-button{display:none;width:0;height:0}
.agent-editor::-webkit-scrollbar-track{background:transparent}
.agent-editor::-webkit-scrollbar-thumb{background:var(--line-strong);border-radius:6px}
.agent-model-wrap{position:relative;flex:0 1 auto;min-width:0}
.agent-provider{height:26px;max-width:100%;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--ink);font-size:12px;cursor:pointer;padding:0 6px;display:flex;align-items:center;gap:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-provider-name{overflow:hidden;text-overflow:ellipsis;min-width:0}
.agent-provider:hover{background:var(--surface-2);border-color:transparent;color:var(--ink)}
.agent-provider i{font-style:normal;font-size:14px;line-height:1;color:var(--muted);flex:none}
.agent-model-option{width:100%;display:flex;align-items:center;gap:6px;border:0;background:transparent;color:var(--ink);text-align:left;padding:6px 8px;border-radius:6px;cursor:pointer;font-size:12px;min-width:0}
.agent-model-option b{font-weight:500;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:1}
.agent-model-option em{font-style:normal;font-size:11px;color:var(--muted);flex:none}
.agent-model-option:hover{background:var(--surface-2)}
.agent-model-option.on{background:var(--accent-soft)}
.agent-model-option.on b{color:var(--accent-deep)}
.agent-send{margin-left:auto;width:28px;height:28px;padding:0;border:1px solid var(--primary);background:var(--primary);color:var(--primary-fg);border-radius:8px;cursor:pointer;display:grid;place-items:center;flex:none;box-shadow:0 1px 2px rgba(46,107,255,.28),inset 0 1px 0 rgba(255,255,255,.16)}
.agent-send svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.agent-send.stop svg{fill:currentColor;stroke:none}
.agent-context-row{display:flex;align-items:center;justify-content:flex-end;padding:4px 7px 2px;min-height:18px}
.agent-context-trigger{border:0;background:transparent;display:flex;align-items:center;gap:6px;cursor:pointer;padding:0;color:var(--muted);font-size:11px}
.agent-context-trigger>span:first-child{font-size:11px;color:var(--muted)}
.agent-context-line{width:52px;height:3px;border-radius:6px;background:var(--line);overflow:hidden;display:block}
.agent-context-line i{display:block;height:100%;background:var(--info);border-radius:6px;transition:width .2s}
.agent-context-trigger em{font-style:normal;font-size:11px;color:var(--muted);min-width:26px;text-align:right}
.agent-context-trigger:hover em{color:var(--ink)}
.agent-minimap{position:absolute;right:6px;top:50%;transform:translateY(-50%);height:46%;width:44px;z-index:9}
.agent-minimap-rail{position:absolute;right:0;top:0;bottom:0;width:44px}
.agent-minimap-line{position:absolute;right:0;width:44px;height:14px;display:flex;align-items:center;justify-content:flex-end;padding-right:6px;cursor:pointer;background:transparent}
.agent-minimap-line::after{content:"";width:var(--tick-width,13px);height:3px;border-radius:6px;background:var(--muted);opacity:.42;transition:width .12s ease,background .12s ease,opacity .12s ease}
.agent-minimap-line.on::after{background:var(--ink);opacity:.85}
.agent-minimap-line.hover::after{background:var(--accent-deep);opacity:1}
.agent-minimap-panel{position:absolute;right:44px;top:50%;transform:translateY(-50%);width:272px;max-height:min(300px,56vh);overflow:auto;padding:10px 12px;background:var(--card);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow-modal);opacity:0;visibility:hidden;pointer-events:none;transition:opacity .05s ease,visibility .05s}
.agent-minimap:hover .agent-minimap-panel,.agent-minimap:focus-within .agent-minimap-panel{opacity:1;visibility:visible;pointer-events:auto}
.agent-minimap-card{display:flex;width:100%;gap:8px;border:0;background:transparent;text-align:left;padding:0;border-radius:0;cursor:pointer;min-width:0}
.agent-minimap-card-main{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.agent-minimap-card b{font-size:11px;font-weight:500;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-minimap-card em{font-style:normal;font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agent-minimap-card time{font-size:11px;color:var(--muted);flex:none;margin-top:1px}
.agent-compaction{display:flex;align-items:center;gap:6px;border:1px dashed var(--line);background:var(--panel);color:var(--muted);font-size:11px;padding:5px 7px;border-radius:6px;margin:3px 0 9px}
.agent-compaction.done span{color:var(--accent-deep)}
.agent-compaction em{font-style:normal;margin-left:auto;font-size:11px;color:var(--muted)}
.agent-compaction-spinner{width:10px;height:10px;border:1.5px solid var(--line);border-top-color:var(--accent);border-radius:50%;animation:agent-spin .8s linear infinite;flex:none}
@keyframes agent-spin{to{transform:rotate(360deg)}}
.agent-palette-anchor{position:absolute;left:0;top:0;width:1px;height:1px;pointer-events:none}

[data-theme="dark"] .agent-compaction{background:var(--surface-2)}
[data-theme="dark"] .agent-editor,[data-theme="dark"] .agent-controls{background:var(--card);color:var(--ink)}
[data-theme="dark"] .agent-controls{background:transparent}

[data-theme="dark"] :deep(.agent-ref-chip),[data-theme="dark"] .agent-actions button{background:var(--surface-2)}

.agent-stream .agent-bubble{opacity:.98}
.agent-stream-caret{display:inline-block;width:2px;height:14px;margin-left:2px;background:var(--ink);vertical-align:-2px;animation:agent-caret 1s steps(1) infinite}
@keyframes agent-caret{50%{opacity:0}}
.agent-inline-error{display:flex;align-items:flex-start;gap:8px;margin:8px 0;padding:8px 10px;border:1px solid var(--danger-border);border-radius:8px;background:var(--danger-soft);color:var(--danger);font-size:12px;line-height:1.6}
.agent-inline-error span{flex:1;min-width:0}
.agent-inline-error .mini{flex:none;height:24px;border-color:var(--danger-border);color:var(--danger);background:var(--card)}
.agent-inline-error.resume{border-color:var(--line2);background:var(--surface-2);color:var(--muted)}
.agent-inline-error.resume .mini{border-color:var(--line2);color:var(--ink)}
.agent-inline-notice{display:flex;align-items:flex-start;gap:8px;margin:8px 0;padding:8px 10px;border:1px solid var(--warning-border);border-radius:8px;background:var(--warning-soft);color:var(--warning);font-size:12px;line-height:1.6}
.agent-inline-notice span{flex:1;min-width:0}
.agent-inline-notice .mini{flex:none;height:24px;border-color:var(--warning-border);color:var(--warning);background:var(--card)}
.agent-msg.user .agent-bubble{position:relative}
.agent-msg.user .agent-bubble.clamped{max-height:132px;overflow:hidden;cursor:pointer}
.agent-msg.user .agent-bubble.clamped::after{content:"";position:absolute;left:0;right:0;bottom:0;height:36px;background:linear-gradient(rgba(0,0,0,0),var(--surface-2));pointer-events:none;border-radius:0 0 12px 12px}
.agent-read-body{padding:12px 14px 16px;font-size:13px;line-height:1.65;color:var(--ink);white-space:pre-wrap;overflow-wrap:anywhere;max-height:62vh;overflow:auto}

.agent-attach{width:26px;height:26px;padding:0;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--muted);cursor:pointer;display:grid;place-items:center;flex:none}
.agent-attach:hover{background:var(--surface-2);color:var(--ink)}
.agent-attach svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.agent-autonomy{height:26px;padding:0 6px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--ink);font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;flex:none}
.agent-autonomy:hover{background:var(--surface-2);color:var(--ink);border-color:transparent}
.agent-autonomy i{font-style:normal;color:var(--muted)}
.agent-mode-menu{width:340px;padding:6px}
.agent-mode-item{width:100%;display:flex;align-items:flex-start;gap:9px;padding:8px 9px;border:0;border-radius:6px;background:transparent;color:var(--ink);text-align:left;cursor:pointer;white-space:normal}
.agent-mode-item:hover,.agent-mode-item[data-highlighted]{background:var(--surface-2)}
.agent-mode-item.active{background:var(--accent-soft);color:var(--accent-deep)}
.agent-mode-item.danger{color:var(--danger)}
.agent-mode-item.danger.active{background:var(--danger-soft)}
.agent-mode-icon{width:16px;height:16px;flex:none;margin-top:1px;color:var(--muted)}
.agent-mode-item.active .agent-mode-icon,.agent-mode-item.danger .agent-mode-icon{color:currentColor}
.agent-mode-icon svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.agent-mode-copy{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0}
.agent-mode-copy b{font-size:12px;font-weight:600;line-height:1.35}
.agent-mode-copy em{font-style:normal;font-size:11px;color:var(--muted);line-height:1.45}
.agent-mode-item.danger .agent-mode-copy em{color:var(--danger);opacity:.85}
.agent-mode-item>i{font-style:normal;color:var(--accent-deep);flex:none;line-height:18px}
.agent-mode-item.danger>i{color:var(--danger)}
.agent-approval{margin:8px 0;border:1px solid var(--warning-border);border-radius:8px;background:var(--warning-soft);padding:9px 10px}
.agent-approval-head{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--warning)}
.agent-approval-head span{color:var(--ink)}
.agent-approval-note{margin:4px 0 0;font-size:11px;line-height:1.55;color:var(--muted)}
.agent-approval-fields{display:flex;flex-direction:column;gap:4px;margin:7px 0 9px;padding:7px 8px;border:1px solid var(--line2);border-radius:6px;background:var(--card)}
.agent-approval-fields>div{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:11px;min-width:0}
.agent-approval-fields span{color:var(--muted);flex:none}
.agent-approval-fields b{font-weight:500;color:var(--ink);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.agent-approval-actions{display:flex;justify-content:flex-end;gap:6px;flex-wrap:wrap}
.agent-approval-actions .mini.primary{background:var(--accent);border-color:var(--accent);color:#fff}

.agent-search-results{grid-column:1 / -1;display:flex;flex-direction:column;gap:5px;margin-top:6px}
.agent-search-results a{display:block;padding:7px 9px;border:1px solid var(--line2);border-radius:6px;background:var(--card);text-decoration:none;min-width:0}
.agent-search-results a:hover{border-color:var(--accent-border);background:var(--surface-2)}
.agent-search-results b{display:block;font-size:12px;font-weight:600;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.agent-search-results span{display:block;font-size:11px;color:var(--accent-deep);margin-top:1px}
.agent-search-results em{display:block;font-style:normal;font-size:11px;line-height:1.5;color:var(--muted);margin-top:3px;max-height:33px;overflow:hidden}


.md-media-body{padding:10px 14px 14px;display:flex;flex-direction:column;gap:8px;max-height:70vh;overflow:auto}
.md-media-image{max-width:100%;max-height:58vh;border-radius:8px;object-fit:contain;background:var(--surface-2)}
.md-media-video{max-width:100%;max-height:58vh;border-radius:8px}
.md-media-empty{font-size:12px;color:var(--muted);padding:20px;text-align:center}
.md-media-actions{display:flex;justify-content:flex-end;gap:6px;padding-top:2px;flex-wrap:wrap}
.agent-individual-body{padding:10px 14px;display:flex;flex-direction:column;gap:10px}
.agent-individual-body label{display:flex;flex-direction:column;gap:5px;font-size:11px;color:var(--muted)}
.agent-individual-note,.agent-individual-warn{margin:0;font-size:11px;line-height:1.55;color:var(--muted);padding:7px 8px;background:var(--surface-2);border:1px solid var(--line2);border-radius:6px}
.agent-individual-warn{color:var(--warning);background:var(--warning-soft);border-color:var(--warning-border)}
.agent-panel{container-type:inline-size}
@container (max-width: 400px){
  .agent-controls{gap:4px;padding:0 5px}
  .agent-controls .agent-send{width:26px}
  .agent-autonomy{max-width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .agent-provider{max-width:112px}
  .agent-goal-tag{padding-right:7px}
  .agent-queue-row{padding-left:7px;padding-right:7px}
}
</style>
