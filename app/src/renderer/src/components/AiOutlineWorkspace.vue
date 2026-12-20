<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { api } from '../ipc'
import { gpuHeavyActive, notify, state } from '../store'
import UiDialog from '../ui/UiDialog.vue'
import UiPager from '../ui/UiPager.vue'
import UiMenu from '../ui/UiMenu.vue'
import UiPopover from '../ui/UiPopover.vue'
import UiSelect from '../ui/UiSelect.vue'
import UiTabSeg from '../ui/UiTabSeg.vue'
import UiIcon from './UiIcon.vue'
import HoverVideo from './HoverVideo.vue'
import UiContextMenu from '../ui/UiContextMenu.vue'
import { AI_ASPECT_RATIOS, AI_PROJECT_TYPES, AI_RESOLUTION_OPTIONS, aiFrameSize, composeProjectScript, parsePromptDoc, pickShotCastRef, promptDocSegments, promptDocPlainText, promptTagRefs, serializePromptDoc, summaryTagsForPrompt, type AgentProjectConfigView } from '../../../shared/ai'
import { adaptPromptDocument } from '../../../../resources/skills/production-pipeline/scripts/video-prompt.mjs'
import { DEFAULT_STORYBOARD_SETTINGS } from '../../../shared/types'
import type { ShotPromptState, StoryboardShotState, StoryboardState } from '../../../shared/storyboard'
import AiAgentPanel from './AiAgentPanel.vue'
import AiProjectConfigMenu from './AiProjectConfigMenu.vue'
import AiAssemblyWorkspace from './AiAssemblyWorkspace.vue'
import AiSeriesWorkspace from './AiSeriesWorkspace.vue'
import AgentWorkspace from './AgentWorkspace.vue'
import AgentAssetDetail from './AgentAssetDetail.vue'
import AgentMarkdown from './AgentMarkdown.vue'
import IndividualView from './IndividualView.vue'
import { aiAssetDisplayName, projectSwitcherItems } from '../aiStore'
import { shotPathText } from '../outlinePath'

type AiPane = 'production' | 'assembly' | 'series'
const props = defineProps<{ projectId: number; projects?: any[]; paneRequest?: { pane: AiPane; token: number } }>()
const emit = defineEmits<{ (e: 'back'): void; (e: 'select:project', id: number): void; (e: 'select:new'): void; (e: 'pane', pane: AiPane): void }>()
const PROJECT_TYPE_OPTIONS = AI_PROJECT_TYPES.map(item => ({ value: item.key, label: item.name }))
const ASPECT_OPTIONS = AI_ASPECT_RATIOS.map(value => ({ value, label: value }))
const RESOLUTION_OPTIONS = AI_RESOLUTION_OPTIONS.map(item => ({ value: item.value, label: item.label }))


const outlineState = ref<any>(null)
const outline = computed({
  get: () => outlineState.value,
  set: (next: any) => {
    if (next?.project?.id != null && Number(next.project.id) !== Number(props.projectId)) return
    outlineState.value = next
  }
})
const sources = ref<any[]>([])
const projectConfig = ref<AgentProjectConfigView | null>(null)
let projectConfigSeq = 0
const promptJob = ref<{ jobId: string; shotIds: number[]; mode: 'single' | 'batch' } | null>(null)
const promptJobRunning = computed(() => promptJob.value != null)
const promptSubmitting = ref(false)
async function loadProjectConfig(): Promise<void> {
  const projectId = props.projectId
  const seq = ++projectConfigSeq
  try {
    const next = await api.projectConfigGet(projectId)
    if (seq !== projectConfigSeq || projectId !== props.projectId) return
    projectConfig.value = next
  } catch {}
}
function onHeaderConfigUpdated(next: AgentProjectConfigView): void {
  if (Number(next.projectId) !== Number(props.projectId)) return
  projectConfig.value = next
}
const promptProfile = computed<'generic' | 'freevideo-h3'>(() => projectConfig.value?.videoPromptProfile === 'freevideo-h3' || (!projectConfig.value && outline.value?.project?.videoPromptProfile === 'freevideo-h3') ? 'freevideo-h3' : 'generic')
const promptAudioMode = computed<'native' | 'post' | ''>(() => {
  const value = projectConfig.value?.videoAudioMode || outline.value?.project?.videoAudioMode || ''
  return value === 'native' || value === 'post' ? value : ''
})
const projectConfigReady = computed(() => projectConfig.value?.ready === true)
const configIssue = computed(() => {
  if (projectConfigReady.value) return ''
  return (projectConfig.value?.issues || []).join('；') || '制作配置读取中…'
})
const selectedId = ref<number | null>(null)
const folded = ref<Record<number, boolean>>({})
const loading = ref(false)
const saving = ref(false)
const railTab = ref<'outline' | 'cast'>('outline')
const canvasTab = ref<'shot' | 'chat'>(localStorage.getItem('gs.ai.canvas.tab') === 'chat' ? 'chat' : 'shot')
watch(canvasTab, value => localStorage.setItem('gs.ai.canvas.tab', value))
const sidePane = ref<'workspace' | 'project' | 'reference'>('workspace')
const sidePaneState = { isActive: (scope: 'workspace' | 'project') => sidePane.value === scope }
const agentSessionId = ref('')
const agentPanel = ref<{
  addWorkspaceRef: (payload: { path: string; label: string; dir?: boolean }) => void
  addProjectRef: (payload: { path: string; label: string; dir?: boolean }) => void
  addMediaReference: (payload: { url: string; name?: string }) => Promise<void>
  applyOutline: (next: any) => void
  startPrompt: (content: string) => Promise<void>
} | null>(null)
const workspaceFocus = ref('')
const workspaceRevision = ref(0)
const linkedRef = ref<{ kind: 'asset' | 'individual'; id: number } | null>(null)
const selectedCastId = ref<string | null>(null)
const sceneRefImages = ref<any[]>([])
const sceneRefLoading = ref(false)
const castRefOpen = ref(false)
const castVoiceOpen = ref(false)
const castVoicePeople = ref<any[]>([])
const castRefPeople = ref<any[]>([])
const castRefQuery = ref('')
const castRefPage = ref(0)
const castVoiceQuery = ref('')
const castVoicePage = ref(0)
const selectedCastRefs = ref<string[]>([])
const pickRefKeys = ref<string[]>([])
type CastVoiceDraft = { prompt: string }
const emptyCastVoice = (): CastVoiceDraft => ({ prompt: '' })
const castVoiceDraft = ref<CastVoiceDraft>(emptyCastVoice())
const castNameDraft = ref('')
const castDescDraft = ref('')
const castKindDraft = ref<'role' | 'prop' | 'scene'>('role')
const newCastOpen = ref(false)
const newCastName = ref('')
const newCastDesc = ref('')
const newCastKind = ref<'role' | 'prop' | 'scene'>('role')
const CAST_KIND_OPTIONS = [{ value: 'role', label: '人物' }, { value: 'prop', label: '道具' }, { value: 'scene', label: '场景' }]
const isSyncedScene = (role: any): boolean => role?.kind === 'scene' && String(role?.id || '').startsWith('scene:')
const castName = ref('')
const castDesc = ref('')
const removePending = ref<string | null>(null)
const pendingRemoveNode = ref<number | null>(null)
const scriptEditor = ref<HTMLElement | null>(null)
const refSearch = ref<HTMLInputElement | null>(null)
let scriptSavedRange: Range | null = null
let renderedScriptShot: number | null = null
let renderedScriptSignature = ''
const refPalette = ref<{ trigger: '/'; query: string } | null>(null)
const refActive = ref(0)
const refGroup = ref<'all' | PromptChipKind>('all')
const refAnchorPos = ref({ left: 0, top: 0 })
const scriptFocused = ref(false)
let lastSectionBody: HTMLElement | null = null
const promptRawOpen = ref(false)
const PROMPT_SECTIONS = [
  { key: 'visual', label: '画面', placeholder: '描述景别、起手状态、动作、光线与画面方位；输入 / 插入场景、人物、道具或台词标签…' },
  { key: 'soundscape', label: '环境声', placeholder: '写环境声与空间氛围，或让 Agent 补全…' },
  { key: 'music', label: '配乐', placeholder: '没有配乐写 N/A' }
] as const
const PROMPT_CHIP_ICONS: Record<string, string> = {
  scene: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.8 13.2V6.5L8 3.1l5.2 3.4v6.7M5.4 13.2V9h5.2v4.2M3.2 13.2h9.6"/></svg>',
  cast: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="5.2" r="2.2"/><path d="M3.8 13.1c.5-2.3 2.1-3.5 4.2-3.5s3.7 1.2 4.2 3.5"/></svg>',
  prop: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m8 2.7 4.6 2.4v5.8L8 13.3l-4.6-2.4V5.1L8 2.7Z"/><path d="M3.6 5.2 8 7.6l4.4-2.4M8 7.6v5.5"/></svg>',
  dialogue: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.4 3.8h9.2v6.4H7.2L4.6 12v-1.8H3.4V3.8Z"/></svg>',
  warn: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.7 14.1 13H1.9z"/><path d="M8 6.3v3.2M8 11.4v.1"/></svg>'
}
const promptContext = computed(() => ({
  cast: (cast.value || []).map((role: any) => ({ id: String(role.id || ''), name: String(role.name || role.id || ''), kind: String(role.kind || 'role') })),
  dialogueLines: (dialogueDraft.value.length ? dialogueDraft.value : (selectedShot.value?.dialogueLines || [])).map((line: any) => ({ ...line }))
}))
const promptSummaryTags = computed(() => summaryTagsForPrompt(positiveDraft.value || '', promptContext.value))
type PromptChipKind = 'scene' | 'cast' | 'prop' | 'dialogue'
interface RefOption {
  kind: PromptChipKind
  id: string
  label: string
  group: string
  token: string
  text?: string
  meta?: string
}
const refAllOptions = computed<RefOption[]>(() => {
  const palette = refPalette.value
  if (!palette) return []
  const query = palette.query.trim().toLowerCase()
  const items: RefOption[] = []
  const roles = [...(cast.value || [])].sort((a: any, b: any) => {
    const order = (kind: string) => kind === 'scene' ? 0 : kind === 'prop' ? 2 : 1
    return order(String(a.kind || 'role')) - order(String(b.kind || 'role'))
  })
  for (const role of roles) {
    const kind = role.kind === 'scene' ? 'scene' : role.kind === 'prop' ? 'prop' : 'cast'
    const id = String(role.id || '')
    const label = String(role.name || '未命名角色')
    if (!id) continue
    const tag = kind === 'scene' ? '场景' : kind === 'prop' ? '道具' : '人物'
    items.push({ kind, id, label, group: tag, token: `[[${tag}:${id}|${label}]]` })
  }
  for (const line of promptContext.value.dialogueLines) {
    const id = String(line.id || '')
    const text = String(line.text || '').trim()
    if (!id || !text) continue
    const speaker = String(line.speaker || cast.value.find((role: any) => String(role.id) === String(line.castId))?.name || line.castId || '说话人')
    items.push({ kind: 'dialogue', id, label: speaker, group: '台词', token: `[[台词:${id}|${speaker}]]`, text, meta: text })
  }
  return items.filter(item => !query || `${item.label} ${item.group} ${item.text || ''} ${item.id}`.toLowerCase().includes(query))
})
const REF_GROUP_TABS: { key: 'all' | PromptChipKind; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'scene', label: '场景' },
  { key: 'cast', label: '人物' },
  { key: 'prop', label: '道具' },
  { key: 'dialogue', label: '台词' }
]
const refGroupTabs = computed(() => REF_GROUP_TABS.map(tab => ({
  ...tab,
  count: tab.key === 'all' ? refAllOptions.value.length : refAllOptions.value.filter(item => item.kind === tab.key).length
})))
const refOptions = computed<RefOption[]>(() => {
  if (refGroup.value === 'all') return refAllOptions.value
  return refAllOptions.value.filter(item => item.kind === refGroup.value)
})
const refGroups = computed(() => {
  const groups: { label: string; items: { option: RefOption; index: number }[] }[] = []
  refOptions.value.forEach((option, index) => {
    const group = groups.find(item => item.label === option.group)
    if (group) group.items.push({ option, index })
    else groups.push({ label: option.group, items: [{ option, index }] })
  })
  return groups
})
const promptRawPreview = computed(() => {
  const raw = positiveDraft.value || ''
  if (!raw.trim()) return ''
  if (!parsePromptDoc(raw).isDoc && !/\[\[(场景|人物|道具|台词):/.test(raw)) return raw
  const profile = promptProfile.value
  const audioMode = promptAudioMode.value
  const refs = promptTagRefs(raw, promptContext.value)
  const order = (kind: string) => kind === 'scene' ? 0 : kind === 'prop' ? 2 : 1
  const castOrder = new Map(promptContext.value.cast.map((role: any, index: number) => [String(role.id), index]))
  const pictureRefs = refs.casts
    .filter(item => !item.broken)
    .slice()
    .sort((a, b) => order(a.kind) - order(b.kind)
      || (castOrder.get(String(a.id)) ?? 9999) - (castOrder.get(String(b.id)) ?? 9999))
    .map(item => ({ name: item.label, label: item.label, kind: item.kind, view: '' }))
  const speakingCastIds: string[] = []
  for (const line of promptContext.value.dialogueLines) {
    const castId = String(line.castId || '')
    if (!castId || !String(line.text || '').trim() || speakingCastIds.includes(castId)) continue
    speakingCastIds.push(castId)
  }
  const audioBindings = speakingCastIds.map((castId, index) => ({
    castId,
    name: promptContext.value.cast.find((role: any) => String(role.id) === castId)?.name || castId,
    audioIndex: index + 1,
    tag: `<Audio ${index + 1}>`
  }))
  const startIndex = 1 + (selectedShot.value?.firstUrl ? 1 : 0) + (selectedShot.value?.lastUrl ? 1 : 0)
  const adapted = adaptPromptDocument(raw, {
    profile,
    audioMode,
    cast: promptContext.value.cast,
    dialogueLines: promptContext.value.dialogueLines,
    refs: pictureRefs,
    audioBindings,
    startIndex
  })
  if (adapted.errors.length) return adapted.errors.join('\n')
  return adapted.prompt
})
const addOpen = ref(false)
const sourceQuery = ref('')
const sourceOptions = computed(() => {
  const keyword = sourceQuery.value.trim().toLowerCase()
  return sources.value.filter(source => {
    if (!keyword) return true
    return [aiAssetDisplayName(source, sources.value), source.name, source.title, source.resolution, sourceKindLabel(source.kind)]
      .some(value => String(value || '').toLowerCase().includes(keyword))
  })
})
const sourceSelected = ref<number[]>([])
const exportOpen = ref(false)
const scriptOpen = ref(false)
const scriptText = computed(() => {
  if (!scriptOpen.value || !outline.value) return ''
  return composeProjectScript(outline.value)
    .replace(/ ?\[(?:cast|shot):[^\]]+\]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
})
const settingsOpen = ref(false)
const exporting = ref(false)
const framePick = ref<'' | 'first' | 'last' | 'keyframe'>('')
const draggingFrame = ref<string | null>(null)
const frameChoice = ref<string | null>(null)
const audioEl = ref<HTMLAudioElement | null>(null)
const audioPlaying = ref(false)
const playingSoundKey = ref<string | null>(null)
const audioCurrentSec = ref(0)
const playbackRange = ref<{ start: number; end: number } | null>(null)
const audioDurations = ref<Record<number, number>>({})
const probingAudioIds = new Set<number>()
const VOICE_BARS = [5, 9, 14, 8, 12, 16, 10, 6, 13, 17, 9, 5, 11, 15, 8, 12]
let saveChain: Promise<void> = Promise.resolve()
let pendingSaves = 0
let projectEpoch = 0
let outlineSeq = 0
let shotResultsSeq = 0
let audioTracksSeq = 0
const draggingNodeId = ref<number | null>(null)
const dragOverNodeId = ref<number | null>(null)
const positiveDraft = ref('')
const mixFocusClipId = ref<number | null>(null)
const assemblyOpen = ref(false)
const seriesOpen = ref(false)
const seriesFocus = ref(false)
watch([assemblyOpen, seriesOpen], () => {
  emit('pane', seriesOpen.value ? 'series' : assemblyOpen.value ? 'assembly' : 'production')
}, { immediate: true })
watch(() => props.paneRequest?.token, () => {
  const pane = props.paneRequest?.pane
  if (pane === 'assembly') { seriesFocus.value = false; seriesOpen.value = false; openAssembly() }
  else if (pane === 'series') { assemblyOpen.value = false; seriesFocus.value = false; seriesOpen.value = true }
  else { assemblyOpen.value = false; seriesFocus.value = false; seriesOpen.value = false; mixFocusClipId.value = null }
}, { immediate: true })

function openAssembly(focusClipId: number | null = null): void {
  mixFocusClipId.value = focusClipId
  assemblyOpen.value = true
}

function onAssemblyAgent(prompt: string): void {
  assemblyOpen.value = false
  mixFocusClipId.value = null
  void nextTick(() => { void agentPanel.value?.startPrompt(prompt) })
}

function onAssemblyOutlineChanged(payload: { outline?: any; selectedId?: number | null }): void {
  if (payload?.outline) outline.value = payload.outline
  if (payload?.selectedId !== undefined) selectedId.value = payload.selectedId
  syncDrafts()
}

function onMixOpenEvent(event: Event): void {
  const detail = (event as CustomEvent).detail || {}
  if (detail.projectId && Number(detail.projectId) !== props.projectId) return
  openAssembly(detail.clipId ? Number(detail.clipId) : null)
  if ((window as any).__mixOpenRequest) delete (window as any).__mixOpenRequest
}
const negativeDraft = ref('')
const audioNoteDraft = ref('')
const dialogueDraft = ref<any[]>([])
const AUDIO_LANES = ['dialogue', 'ambient', 'music', 'sfx'] as const
type AudioLane = typeof AUDIO_LANES[number]
const AUDIO_LANE_LABEL: Record<AudioLane, string> = { dialogue: '台词', ambient: '背景', music: '音乐', sfx: '音效' }
const AUDIO_LANE_SHORT: Record<AudioLane, string> = { dialogue: '台', ambient: '环', music: '乐', sfx: '效' }
const audioTrackMenu = AUDIO_LANES.map(lane => ({ key: lane, label: AUDIO_LANE_LABEL[lane] }))
const audioTracks = ref<Record<AudioLane, any[]>>({ dialogue: [], ambient: [], music: [], sfx: [] })
const audioTrackList = computed(() => AUDIO_LANES.flatMap(lane => audioTracks.value[lane].map(item => ({ ...item, lane }))))
watch(audioTrackList, rows => {
  for (const item of rows) probeAudioDuration(item)
}, { immediate: true })
function defaultRailWidth(): number { return 268 }
function defaultAgentWidth(): number { return 300 }
const railWidth = ref(defaultRailWidth())
const agentWidth = ref(defaultAgentWidth())
const sideOpen = ref(localStorage.getItem('gs.ai.side.open') !== '0')
watch(sideOpen, value => localStorage.setItem('gs.ai.side.open', value ? '1' : '0'))
function openSide(pane: 'workspace' | 'project' | 'reference'): void {
  sidePane.value = pane
  sideOpen.value = true
}
function collapseSide(): void {
  sideOpen.value = false
}
function fitPanelWidths(): void {
  const total = window.innerWidth
  const maxAgent = Math.max(360, total - railWidth.value - 520 - 10)
  if (agentWidth.value > maxAgent) agentWidth.value = maxAgent
  const maxRail = Math.max(240, total - agentWidth.value - 520 - 10)
  if (railWidth.value > maxRail) railWidth.value = maxRail
}

const project = computed(() => outline.value?.project || null)
const switcherItems = computed(() => projectSwitcherItems(props.projects, { id: props.projectId, name: project.value?.name }))
function onSwitcher(key: string): void {
  if (key === 'new') { emit('select:new'); return }
  if (key === 'all') { assemblyOpen.value = false; seriesFocus.value = false; seriesOpen.value = true; return }
  if (key.startsWith('p:')) emit('select:project', Number(key.slice(2)))
}
const nodes = computed(() => outline.value?.nodes || [])
const shots = computed(() => outline.value?.shots || [])
const cast = computed(() => outline.value?.cast || [])
const selectedCast = computed(() => cast.value.find((role: any) => role.id === selectedCastId.value) || null)
const selectedShot = computed(() => shots.value.find((shot: any) => shot.outlineId === selectedId.value) || null)
const actorOptions = computed(() => cast.value.filter((role: any) => role.kind !== 'scene').map((role: any) => ({ value: role.id, label: role.name })))
const speakerOptions = actorOptions
const castFiltered = computed(() => castCategory.value === 'all' ? cast.value : cast.value.filter((role: any) => castCategoryOf(role) === castCategory.value))
const castVisible = computed(() => {
  const q = railQ.value
  if (!q) return castFiltered.value
  return castFiltered.value.filter((role: any) => String(role.name || '').toLowerCase().includes(q))
})
const castCounts = computed(() => ({
  all: cast.value.length,
  person: cast.value.filter((role: any) => castCategoryOf(role) === 'person').length,
  scene: cast.value.filter((role: any) => castCategoryOf(role) === 'scene').length,
  prop: cast.value.filter((role: any) => castCategoryOf(role) === 'prop').length
}))
const tree = computed(() => {
  const episodes = nodes.value.filter((node: any) => node.kind === 'episode').sort((a: any, b: any) => a.sort - b.sort)
  const loose = nodes.value.filter((node: any) => node.kind === 'scene' && node.parentId == null).sort((a: any, b: any) => a.sort - b.sort)
  const list = episodes.length ? episodes : (loose.length ? [{ id: 0, title: '未分集', kind: 'episode', sort: 0 }] : [])
  return list.map((episode: any) => ({
    episode,
    scenes: nodes.value
      .filter((node: any) => node.kind === 'scene' && (episode.id === 0 ? node.parentId == null : node.parentId === episode.id))
      .sort((a: any, b: any) => a.sort - b.sort)
      .map((scene: any) => ({ scene, shots: nodes.value.filter((node: any) => node.kind === 'shot' && node.parentId === scene.id).sort((a: any, b: any) => a.sort - b.sort) }))
  }))
})
const railQuery = ref('')
const railSearch = ref<HTMLInputElement | null>(null)
const railQ = computed(() => railQuery.value.trim().toLowerCase())
const treeBase = computed(() => {
  const detail = stageDetail.value
  const group = stageGroup.value
  if (!detail && group === 'all') return tree.value
  return tree.value.flatMap((episodeGroup: any) => {
    const scenes = episodeGroup.scenes.flatMap((item: any) => {
      const list = item.shots.filter((node: any) => {
        const stage = shotStage(Number(node.id))
        return detail ? stage === detail : SHOT_STAGE_GROUP_OF[stage] === group
      })
      return list.length ? [{ scene: item.scene, shots: list }] : []
    })
    return scenes.length ? [{ episode: episodeGroup.episode, scenes }] : []
  })
})
const treeVisible = computed(() => {
  const q = railQ.value
  if (!q) return treeBase.value
  const hit = (...parts: (string | null | undefined)[]) => parts.some(part => (part || '').toLowerCase().includes(q))
  return treeBase.value.flatMap((group: any) => {
    const epHit = hit(group.episode.title, episodeLabels.value.get(group.episode.id))
    const scenes = group.scenes.flatMap((item: any) => {
      const scHit = hit(item.scene.title, sceneLabels.value.get(item.scene.id))
      const list = epHit || scHit ? item.shots : item.shots.filter((node: any) => hit(node.title, shotLabels.value.get(node.id), shotOf(node.id)?.title))
      return list.length ? [{ scene: item.scene, shots: list }] : []
    })
    return scenes.length ? [{ episode: group.episode, scenes }] : []
  })
})

const CAST_VIEW_LABELS: Record<string, string> = { head: '头部', front: '正面', back: '背面', side: '侧面' }
const castRefEntries = computed(() => {
  const out: any[] = []
  for (const asset of sceneRefImages.value) out.push({ key: `a${asset.id}`, title: asset.title || asset.name || '图片', url: asset.thumbUrl || asset.url || null, assetId: asset.id })
  for (const person of castRefPeople.value) {
    for (const view of person.views || []) {
      if (!view.url) continue
      out.push({ key: `v${person.id}:${view.kind}`, title: `${person.name} · ${CAST_VIEW_LABELS[view.kind] || view.kind}`, url: view.url, individualId: person.id, kind: 'view', slot: view.kind })
    }
    ;(person.refs || []).forEach((ref: any, index: number) => {
      if (!ref.url) return
      out.push({ key: `r${person.id}:${index}`, title: `${person.name} · 参考 ${index + 1}`, url: ref.url, individualId: person.id, kind: 'ref', slot: String(index) })
    })
  }
  const q = castRefQuery.value.trim().toLowerCase()
  return q ? out.filter(item => String(item.title).toLowerCase().includes(q)) : out
})
const castRefPages = computed(() => Math.max(1, Math.ceil(castRefEntries.value.length / 24)))
const castRefPageItems = computed(() => castRefEntries.value.slice(castRefPage.value * 24, castRefPage.value * 24 + 24))
const castVoiceFiltered = computed(() => {
  const q = castVoiceQuery.value.trim().toLowerCase()
  return q ? castVoicePeople.value.filter((item: any) => String(item.name || '').toLowerCase().includes(q)) : castVoicePeople.value
})
const castVoicePages = computed(() => Math.max(1, Math.ceil(castVoiceFiltered.value.length / 12)))
const castVoicePageItems = computed(() => castVoiceFiltered.value.slice(castVoicePage.value * 12, castVoicePage.value * 12 + 12))
const detailCast = computed(() => {
  const refs = (selectedShot.value?.refs || []).filter((ref: any) => ref.kind === 'cast')
  const seen = new Set<string>()
  return refs
    .map((ref: any) => cast.value.find((role: any) => role.id === ref.id))
    .filter((role: any) => {
      if (!role || seen.has(String(role.id))) return false
      seen.add(String(role.id))
      return true
    })
})
const shotSceneRole = computed(() => {
  const shot = selectedShot.value
  if (!shot) return null
  const node = nodes.value.find((item: any) => item.id === shot.outlineId)
  if (!node || node.parentId == null) return null
  return cast.value.find((role: any) => role.kind === 'scene' && Number(role.sceneNodeId) === Number(node.parentId)) || null
})
const shotCastTags = computed(() => {
  const sceneId = shotSceneRole.value?.id != null ? String(shotSceneRole.value.id) : ''
  return detailCast.value.filter((role: any) => String(role.id) !== sceneId)
})
const VIEW_LABELS: Record<string, string> = { head: '头部', front: '正面', side: '侧面', back: '背面' }
const viewLabel = (view: string): string => VIEW_LABELS[view] || view
const submitReferences = computed(() => {
  const list: { id: string; name: string; kind: string; view?: string }[] = []
  const seen = new Set<string>()
  const push = (item: { id: string; name: string; kind: string; view?: string }) => {
    if (!item.id || seen.has(item.id) || item.kind === 'scene') return
    seen.add(item.id)
    list.push(item)
  }
  const scene = shotSceneRole.value
  if (scene) {
    seen.add(String(scene.id))
    list.push({ id: String(scene.id), name: scene.name || '场景', kind: 'scene' })
  }
  for (const role of detailCast.value) push({ id: String(role.id), name: role.name || role.id, kind: role.kind || 'role', view: viewOfRole(role) })
  for (const ref of selectedShot.value?.refs || []) {
    if (ref.kind !== 'cast' || seen.has(String(ref.id))) continue
    const role = cast.value.find((item: any) => item.id === ref.id)
    if (role) push({ id: String(role.id), name: role.name || role.id, kind: role.kind || 'role', view: viewOfRole(role) })
  }
  return list
})
function viewOfRole(role: any): string {
  const refs = Array.isArray(role?.refs) ? role.refs : []
  return refs.map((ref: any) => typeof ref === 'object' ? String(ref.view || '') : '').find(Boolean) || ''
}
const shotResults = ref<any[]>([])
const selectedResults = ref<number[]>([])
type ShotStageKey = 'todo' | 'review' | 'rewrite' | 'ready' | 'generating' | 'picking' | 'done'
type ShotToneKey = 'ok' | 'warn' | 'bad' | 'info' | 'todo'
type ShotStageGroupKey = 'all' | 'pending' | 'active' | 'done'
const SHOT_STAGE_META: Record<ShotStageKey, { label: string; short: string; tone: ShotToneKey }> = {
  todo: { label: '待写提示词', short: '待写', tone: 'todo' },
  review: { label: '待审', short: '待审', tone: 'warn' },
  rewrite: { label: '需重写', short: '需重写', tone: 'bad' },
  ready: { label: '待生成', short: '待生成', tone: 'todo' },
  generating: { label: '生成中', short: '生成中', tone: 'info' },
  picking: { label: '待选片', short: '待选片', tone: 'warn' },
  done: { label: '已完成', short: '已完成', tone: 'ok' }
}
const SHOT_STAGE_GROUPS: { key: ShotStageGroupKey; label: string; stages: ShotStageKey[] }[] = [
  { key: 'all', label: '全部', stages: [] },
  { key: 'pending', label: '需处理', stages: ['todo', 'rewrite', 'review'] },
  { key: 'active', label: '进行中', stages: ['ready', 'generating', 'picking'] },
  { key: 'done', label: '已完成', stages: ['done'] }
]
const SHOT_STAGE_GROUP_OF: Record<ShotStageKey, ShotStageGroupKey> = { todo: 'pending', rewrite: 'pending', review: 'pending', ready: 'active', generating: 'active', picking: 'active', done: 'done' }
const SHOT_STAGE_DETAIL_GROUPS = SHOT_STAGE_GROUPS.filter(group => group.key !== 'all')
const PROMPT_STATE_LABEL: Record<ShotPromptState, string> = { passed: '已通过', review: '待审', rewrite: '需重写', todo: '待写' }
const storyboardState = ref<StoryboardState | null>(null)
let storyboardSeq = 0
const selectedShotIds = ref<number[]>([])
const stageGroup = ref<ShotStageGroupKey>('all')
const stageDetail = ref<ShotStageKey | null>(null)
const stagePopOpen = ref(false)
const batchDialog = ref<'script' | 'video' | null>(null)
const batchLaunching = ref(false)
const regeneratingShotId = ref<number | null>(null)
const approvingPromptShotId = ref<number | null>(null)
const restoringPromptShotId = ref<number | null>(null)
const agentGeneratingShots = ref<number[]>([])
const candidateBusyId = ref<number | null>(null)
const storyboardByShot = computed(() => new Map((storyboardState.value?.shots || []).map(item => [Number(item.outlineId), item])))
const storyboardSettings = computed(() => state.settings.storyboard || DEFAULT_STORYBOARD_SETTINGS)
const effectiveDrawCount = computed(() => storyboardSettings.value.agentDraw ? Math.max(1, Math.min(3, Number(storyboardSettings.value.drawCount) || 1)) : 1)
const currentStoryShot = computed<StoryboardShotState | null>(() => selectedShot.value ? storyboardByShot.value.get(Number(selectedShot.value.outlineId)) || null : null)
const currentPromptState = computed<ShotPromptState>(() => selectedShot.value ? shotPromptState(selectedShot.value.outlineId) : 'todo')
function shotPromptState(id: number): ShotPromptState {
  const info = storyboardByShot.value.get(Number(id))
  if (info) return info.promptState
  return String(shotOf(id)?.positivePrompt || '').trim() ? 'review' : 'todo'
}
function shotIsGenerating(id: number): boolean {
  if (agentGeneratingShots.value.includes(Number(id))) return true
  return (state.tasks || []).some((task: any) => Number(task.projectId) === Number(props.projectId) && Number(task.shotId) === Number(id) && (task.status === 'queued' || task.status === 'running'))
}
function shotStage(id: number): ShotStageKey {
  const promptState = shotPromptState(id)
  if (promptState !== 'passed') return promptState
  if (shotIsGenerating(id)) return 'generating'
  const info = storyboardByShot.value.get(Number(id))
  if ((info?.pendingCandidateCount || 0) > 0) return 'picking'
  if (info?.adoptedResultId != null) return 'done'
  return 'ready'
}
function shotStageMeta(id: number): { label: string; tone: ShotToneKey } {
  return SHOT_STAGE_META[shotStage(id)]
}
const stageCounts = computed(() => {
  const counts: Record<'all' | ShotStageKey, number> = { all: 0, todo: 0, review: 0, rewrite: 0, ready: 0, generating: 0, picking: 0, done: 0 }
  for (const shot of shots.value) {
    const key = shotStage(Number(shot.outlineId))
    counts[key] += 1
    counts.all += 1
  }
  return counts
})
const stageGroupCounts = computed<Record<ShotStageGroupKey, number>>(() => {
  const groups: Record<ShotStageGroupKey, number> = { all: stageCounts.value.all, pending: 0, active: 0, done: 0 }
  for (const group of SHOT_STAGE_GROUPS) {
    if (group.key === 'all') continue
    groups[group.key] = group.stages.reduce((sum, key) => sum + stageCounts.value[key], 0)
  }
  return groups
})
const visibleStageGroups = computed(() => SHOT_STAGE_GROUPS.filter(group => group.key === 'all' || stageGroupCounts.value[group.key] > 0))
const activeStageGroup = computed<ShotStageGroupKey>(() => stageDetail.value ? SHOT_STAGE_GROUP_OF[stageDetail.value] : stageGroup.value)
const stageDetailMeta = computed(() => stageDetail.value ? SHOT_STAGE_META[stageDetail.value] : null)
const stageFilterActive = computed(() => !!stageDetail.value || stageGroup.value !== 'all')
function pickStageGroup(key: ShotStageGroupKey): void {
  stageGroup.value = key
  stageDetail.value = null
  stagePopOpen.value = false
}
function pickStageDetail(key: ShotStageKey): void {
  if (!stageCounts.value[key]) return
  stageDetail.value = key
  stageGroup.value = SHOT_STAGE_GROUP_OF[key]
  stagePopOpen.value = false
}
function clearStageDetail(): void {
  stageDetail.value = null
  stagePopOpen.value = false
}
let stageAnchorOpenOnDown = false
function onStageAnchorDown(): void {
  stageAnchorOpenOnDown = stagePopOpen.value
}
function toggleStagePopover(): void {
  if (stageAnchorOpenOnDown) {
    stageAnchorOpenOnDown = false
    return
  }
  stagePopOpen.value = !stagePopOpen.value
}
function resetStageFilter(): void {
  stageGroup.value = 'all'
  stageDetail.value = null
  stagePopOpen.value = false
}
watch(stageCounts, counts => {
  if (stageDetail.value && !counts[stageDetail.value]) stageDetail.value = null
  if (stageGroup.value !== 'all') {
    const group = SHOT_STAGE_GROUPS.find(item => item.key === stageGroup.value)
    if (group && !group.stages.some(key => counts[key] > 0)) stageGroup.value = 'all'
  }
})
const activeShotResults = computed(() => (shotResults.value as any[]).filter((item: any) => !item.rejected).slice().sort((a: any, b: any) => Number(a.id) - Number(b.id)))
const activeVideoResults = computed(() => activeShotResults.value.filter((item: any) => item.kind === 'video').slice().sort((a: any, b: any) => Number(a.id) - Number(b.id)))
const allResultsAreVideo = computed(() => activeShotResults.value.length > 0 && activeShotResults.value.every((item: any) => item.kind === 'video'))
const promptHint = computed(() => {
  const promptState = currentPromptState.value
  if (!selectedShot.value) return ''
  if (promptState === 'todo') return '提示词为空；补齐后可保存并通过审读。'
  if (promptState === 'review') return '待审：可手动通过审读，或由制片流水线审读通过后提交生成。'
  if (promptState === 'rewrite') {
    const issues = currentStoryShot.value?.issues || []
    return issues.length ? `需重写：${issues.join('；')}` : '提示词已改动或审读未通过；需重写，或手动通过审读后提交生成。'
  }
  return '已通过审读，可以提交生成。'
})
const visibleShotIds = computed(() => treeVisible.value.flatMap((group: any) => group.scenes.flatMap((scene: any) => scene.shots.map((node: any) => Number(node.id)))))
const selectedVisibleIds = computed(() => selectedShotIds.value.filter(id => visibleShotIds.value.includes(Number(id))))
const allVisibleSelected = computed(() => visibleShotIds.value.length > 0 && visibleShotIds.value.every(id => selectedShotIds.value.includes(Number(id))))
const someVisibleSelected = computed(() => selectedVisibleIds.value.length > 0 && !allVisibleSelected.value)
const batchHiddenCount = computed(() => Math.max(0, selectedShotIds.value.length - selectedVisibleIds.value.length))
const batchVisibleShots = computed(() => selectedVisibleIds.value.map(id => shotOf(id)).filter(Boolean).map((shot: any) => ({
  id: Number(shot.outlineId),
  label: shotLabels.value.get(shot.outlineId) || '镜头',
  title: String(shot.title || ''),
  stage: shotStage(Number(shot.outlineId))
})))
const batchVideoPlan = computed(() => {
  const rows: { id: number; label: string; title: string; sub: string }[] = []
  const skips: { id: number; label: string; title: string; reason: string }[] = []
  for (const item of batchVisibleShots.value) {
    const promptState = shotPromptState(item.id)
    const prompt = String(shotOf(item.id)?.positivePrompt || '').trim()
    if (item.stage === 'generating') { skips.push({ ...item, reason: '正在生成中，等待当前任务完成' }); continue }
    if (promptState !== 'passed' || !prompt) {
      const reason = !prompt ? '提示词为空' : promptState === 'review' ? '提示词待审' : promptState === 'rewrite' ? '提示词需重写' : '提示词未通过审读'
      skips.push({ ...item, reason }); continue
    }
    const draw = effectiveDrawCount.value
    const sub = draw === 1
      ? item.stage === 'done' || item.stage === 'picking' ? '生成 1 条并直接采用，替换当前结果' : '生成 1 条并直接采用'
      : item.stage === 'done' ? `追加 ${draw} 条候选，已采用结果保留` : item.stage === 'picking' ? `追加 ${draw} 条候选，已有候选保留` : `提交 ${draw} 条候选，完成后进入待选片`
    rows.push({ id: item.id, label: item.label, title: item.title, sub })
  }
  return { rows, skips }
})
const selectedShotNode = computed(() => nodes.value.find((node: any) => node.id === selectedShot.value?.outlineId) || null)
const shotDiagnostics = computed(() => {
  const shot = selectedShot.value
  if (!shot) return []
  const rows: { tone: 'ok' | 'warn' | 'bad'; title: string; detail: string }[] = []
  const promptState = shotPromptState(shot.outlineId)
  rows.push(promptState === 'passed'
    ? { tone: 'ok', title: '最终提示词', detail: PROMPT_STATE_LABEL.passed }
    : promptState === 'todo'
      ? { tone: 'bad', title: '最终提示词', detail: '为空，生成前需补全' }
      : { tone: promptState === 'rewrite' ? 'bad' : 'warn', title: '最终提示词', detail: PROMPT_STATE_LABEL[promptState] })
  rows.push(shot.firstRel ? { tone: 'ok', title: '首帧', detail: '已截取' } : { tone: 'bad', title: '首帧', detail: '未截取' })
  rows.push(shot.lastRel ? { tone: 'ok', title: '尾帧', detail: '已截取' } : { tone: 'warn', title: '尾帧', detail: '未截取' })
  const videos = activeVideoResults.value
  const adopted = videos.find((item: any) => item.adopted)
  const pending = videos.filter((item: any) => !item.adopted).length
  rows.push(shotIsGenerating(shot.outlineId)
    ? { tone: 'warn', title: '生成结果', detail: '视频生成中' }
    : adopted
      ? { tone: 'ok', title: '生成结果', detail: pending > 0 ? `已采用候选，另有 ${pending} 条待选` : `已采用候选${videos.length > 1 ? ` · 共 ${videos.length} 条` : ''}` }
      : pending > 0
        ? { tone: 'warn', title: '生成结果', detail: `${pending} 条待选片` }
        : { tone: 'warn', title: '生成结果', detail: '尚未生成' })
  return rows
})
const sceneShots = computed(() => {
  const node = selectedShotNode.value
  if (!node || node.parentId == null) return []
  return nodes.value.filter((item: any) => item.kind === 'shot' && item.parentId === node.parentId).sort((a: any, b: any) => a.sort - b.sort)
})
const sceneShotIndex = computed(() => sceneShots.value.findIndex((node: any) => node.id === selectedId.value))
function stepShot(delta: number): void {
  const target = sceneShots.value[sceneShotIndex.value + delta]
  if (target) selectNode(target.id, 'shot')
}
const shotCode = computed(() => {
  const shot = selectedShot.value
  if (!shot) return ''
  const node = nodes.value.find((item: any) => item.id === shot.outlineId)
  const scene = nodes.value.find((item: any) => item.id === node?.parentId)
  const episodes = nodes.value.filter((item: any) => item.kind === 'episode').sort((a: any, b: any) => a.sort - b.sort)
  const episodeIndex = Math.max(0, episodes.findIndex((item: any) => item.id === (scene?.parentId ?? (episodes.length ? episodes[0].id : 0))))
  const scenes = nodes.value.filter((item: any) => item.kind === 'scene' && item.parentId === scene?.parentId).sort((a: any, b: any) => a.sort - b.sort)
  const scenes2 = scene ? scenes : nodes.value.filter((item: any) => item.kind === 'scene' && item.parentId == null).sort((a: any, b: any) => a.sort - b.sort)
  const sceneIndex = Math.max(0, scenes2.findIndex((item: any) => item.id === scene?.id))
  return shotPathText(episodeIndex + 1, sceneIndex + 1, Math.max(0, sceneShotIndex.value) + 1)
})
const stageResults = computed(() => (activeShotResults.value as any[]).filter((item: any) => item.url && !item.missing).slice().sort((a: any, b: any) => Number(a.id) - Number(b.id)))
const stageResultId = ref<number | null>(null)
const stageResult = computed(() => {
  const list = stageResults.value
  const picked = list.find((item: any) => item.id === stageResultId.value)
  if (picked) return picked
  return list.find((item: any) => item.adopted) || list[list.length - 1] || null
})
const stageTake = computed(() => {
  const index = stageResults.value.findIndex((item: any) => item.id === stageResult.value?.id)
  return index >= 0 ? index + 1 : 0
})
const stageVideoUrl = computed(() => (gpuHeavyActive.value || stageResult.value?.kind === 'image' ? '' : stageResult.value?.url || ''))
const stageImageUrl = computed(() => {
  if (stageResult.value?.kind === 'image' && stageResult.value.url) return stageResult.value.url
  if (stageResult.value) return ''
  return selectedShot.value?.lastUrl || selectedShot.value?.firstUrl || (selectedShot.value?.keyframes || []).slice().reverse().find((frame: any) => frame.url)?.url || ''
})
function stepStageResult(direction: number): void {
  const list = stageResults.value
  if (!list.length) return
  const index = Math.max(0, list.findIndex((item: any) => item.id === stageResult.value?.id))
  const next = Math.min(list.length - 1, Math.max(0, index + direction))
  if (next === index) return
  stageResultId.value = list[next].id
}
const shotRefFrames = computed(() => {
  const items: { url: string; label: string; title: string; castId: string; relPath: string; deletable: boolean }[] = []
  const roles: any[] = []
  if (shotSceneRole.value) roles.push(shotSceneRole.value)
  for (const role of detailCast.value) {
    if (!roles.some(item => String(item.id) === String(role.id))) roles.push(role)
  }
  const used: { role: any; ref: any }[] = []
  const spare: { role: any; ref: any }[] = []
  for (const role of roles) {
    const refs = (role.refs || []).filter((ref: any) => ref?.url && ref?.relPath && ref.sheet !== true)
    if (!refs.length) continue
    const explicitView = (selectedShot.value?.refs || [])
      .filter((ref: any) => ref.kind === 'cast' && String(ref.id) === String(role.id))
      .map((ref: any) => String(ref.view || '').trim())
      .find((value: string) => ['head', 'front', 'side', 'back'].includes(value)) || ''
    const pickedRel = pickShotCastRef(role.kind, refs, explicitView)
    const chosen = refs.find((ref: any) => String(ref.relPath) === pickedRel)
    if (chosen) used.push({ role, ref: chosen })
    for (const ref of refs) {
      if (ref === chosen) continue
      if (!String(ref.view || '').trim()) spare.push({ role, ref })
    }
  }
  const push = (role: any, ref: any, deletable: boolean): void => {
    const name = role.name || '角色'
    items.push({
      url: ref.url,
      label: `${name} 参考`,
      title: `${name} · ${castRefLabel(ref)}${deletable ? ' · 备用，可删除' : ' · 生成使用'}`,
      castId: String(role.id),
      relPath: String(ref.relPath),
      deletable
    })
  }
  used.forEach(item => push(item.role, item.ref, false))
  spare.forEach(item => push(item.role, item.ref, true))
  return items
})
const shotFrameGallery = computed(() => {
  const shot = selectedShot.value
  if (!shot) return [] as { url: string; label: string }[]
  const items: { url: string; label: string }[] = []
  if (shot.firstUrl) items.push({ url: shot.firstUrl, label: '首帧' })
  for (const [index, frame] of (shot.keyframes || []).entries()) {
    if (frame?.url) items.push({ url: frame.url, label: `关键帧 ${index + 1}` })
  }
  if (shot.lastUrl) items.push({ url: shot.lastUrl, label: '尾帧' })
  for (const ref of shotRefFrames.value) items.push({ url: ref.url, label: ref.label })
  return items
})
const selectedShotRefs = ref<{ castId: string; relPath: string }[]>([])
function shotRefSelected(ref: { castId: string; relPath: string }): boolean {
  return selectedShotRefs.value.some(item => item.castId === ref.castId && item.relPath === ref.relPath)
}
function toggleShotRef(ref: { castId: string; relPath: string }): void {
  const index = selectedShotRefs.value.findIndex(item => item.castId === ref.castId && item.relPath === ref.relPath)
  if (index >= 0) selectedShotRefs.value.splice(index, 1)
  else selectedShotRefs.value.push({ castId: ref.castId, relPath: ref.relPath })
}
async function deleteSelectedShotRefs(): Promise<void> {
  if (!selectedShotRefs.value.length) return
  const groups = new Map<string, string[]>()
  for (const item of selectedShotRefs.value) {
    const list = groups.get(item.castId) || []
    list.push(item.relPath)
    groups.set(item.castId, list)
  }
  let count = 0
  try {
    let bundle: any = null
    for (const [castId, relPaths] of groups) {
      bundle = await api.aiCastRefsRemove(props.projectId, castId, relPaths)
      count += relPaths.length
    }
    if (bundle) outline.value = bundle
    selectedShotRefs.value = []
    notify({ title: '参考图已删除', message: `已从项目参考图移除 ${count} 张，同角色镜头同步生效`, kind: 'success', toast: `已删除 ${count} 张` })
  } catch (error: any) {
    notify({ title: '参考图删除失败', message: error?.message || '未知错误', kind: 'error' })
  }
}
const castCategory = ref<'all' | 'person' | 'scene' | 'prop'>('all')
const castFilterItems: { key: 'all' | 'person' | 'scene' | 'prop'; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'person', label: '人物' },
  { key: 'scene', label: '场景' },
  { key: 'prop', label: '道具' }
]
function castCategoryOf(role: any): 'person' | 'scene' | 'prop' {
  if (role?.kind === 'scene') return 'scene'
  if (role?.kind === 'prop') return 'prop'
  return 'person'
}

interface CastContextItem {
  key: string
  label: string
}

function castContextItems(role: any): CastContextItem[] {
  const current = castCategoryOf(role)
  const items: CastContextItem[] = [{ key: 'precipitate', label: '加入素材库' }]
  if (isSyncedScene(role)) return items
  const others: { key: 'role' | 'prop' | 'scene'; label: string }[] = [
    { key: 'role', label: '调整为人物' }, { key: 'prop', label: '调整为道具' }, { key: 'scene', label: '调整为场景' }
  ]
  const currentKind = current === 'person' ? 'role' : current
  for (const option of others) if (option.key !== currentKind) items.push(option)
  return items
}

async function onCastMenu(role: any, key: string): Promise<void> {
  if (key === 'precipitate') {
    await precipitateCast(role)
    return
  }
  await changeCastKind(role, key as 'role' | 'prop' | 'scene')
}

async function changeCastKind(role: any, kind: 'role' | 'prop' | 'scene'): Promise<void> {
  try {
    outline.value = await api.aiCastAdd(props.projectId, { castId: role.id, name: role.name, description: role.description || null, kind })
    syncCastDraft()
    notify({ title: '角色类别已调整', message: `「${role.name || role.id}」调整为${kind === 'role' ? '人物' : kind === 'prop' ? '道具' : '场景'}`, kind: 'success', toast: '已调整' })
  } catch (error: any) {
    notify({ title: '调整失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

const precipitating = ref(false)

async function precipitateCast(role: any): Promise<void> {
  if (precipitating.value) return
  precipitating.value = true
  try {
    const result = await api.aiCastPrecipitate(props.projectId, role.id)
    const copied = role.kind === 'scene'
      ? '参考图已复制进素材库'
      : role.voiceRel
        ? '参考图与音色参考已复制进素材库'
        : '参考图已复制进素材库；该角色还没有音色参考，未复制'
    notify({ title: '已加入素材库', message: `${role.name || role.id}：${copied}`, kind: 'success', toast: '已加入', surface: 'toast' })
    void result
  } catch (error: any) {
    notify({ title: '加入素材库失败', message: error?.message || '未知错误', kind: 'error', toast: '失败' })
  } finally {
    precipitating.value = false
  }
}

async function load(): Promise<void> {
  const projectId = props.projectId
  const epoch = projectEpoch
  const token = ++outlineSeq
  loading.value = true
  try {
    const [nextOutline, nextSources, nextConfig] = await Promise.all([
      api.aiOutline(projectId),
      api.aiSources(),
      api.projectConfigGet(projectId).catch(() => null)
    ])
    if (projectId !== props.projectId || epoch !== projectEpoch || token !== outlineSeq) return
    outline.value = nextOutline
    sources.value = nextSources || []
    if (nextConfig) projectConfig.value = nextConfig
    if (selectedId.value == null || !nextOutline?.shots?.some((shot: any) => shot.outlineId === selectedId.value)) {
      selectedId.value = nextOutline?.shots?.[0]?.outlineId ?? nextOutline?.nodes?.find((node: any) => node.kind === 'shot')?.id ?? null
    }
    if (selectedCastId.value == null) selectedCastId.value = nextOutline?.cast?.[0]?.id ?? null
    const existingShotIds = new Set((nextOutline?.shots || []).map((shot: any) => Number(shot.outlineId)))
    if (selectedShotIds.value.some(id => !existingShotIds.has(Number(id)))) selectedShotIds.value = selectedShotIds.value.filter(id => existingShotIds.has(Number(id)))
    syncDrafts()
    syncCastDraft()
    void loadStoryboardState()
  } catch (error: any) {
    if (projectId === props.projectId && epoch === projectEpoch && token === outlineSeq) {
      notify({ title: '大纲读取失败', message: error?.message || '未知错误', kind: 'error' })
    }
  } finally {
    if (projectId === props.projectId && epoch === projectEpoch && token === outlineSeq) loading.value = false
    if (projectId === props.projectId && epoch === projectEpoch) void nextTick(renderScript)
  }
}

function syncDrafts(): void {
  const shot = selectedShot.value
  positiveDraft.value = shot?.positivePrompt || ''
  negativeDraft.value = shot?.negativePrompt || ''
  audioNoteDraft.value = shot?.audioNote || ''
  dialogueDraft.value = (shot?.dialogueLines || []).map((line: any) => ({ ...line }))
  nextTick(renderScript)
}

function saveDialogueDraft(): void {
  void saveShot({ dialogue: JSON.parse(JSON.stringify(dialogueDraft.value)) })
}


function addDialogueLine(): void {
  const first = cast.value.find((role: any) => castCategoryOf(role) === 'person')
  dialogueDraft.value.push({
    id: `line-${Date.now().toString(36)}`,
    castId: first?.id || '',
    speaker: first?.name || '',
    text: '',
    emotion: '',
    instruct: ''
  })
}

function removeDialogueLine(index: number): void {
  const line = dialogueDraft.value[index]
  if (line && playingSoundKey.value?.startsWith(`line-${line.id}-`)) stopAudioPlayback()
  dialogueDraft.value.splice(index, 1)
  saveDialogueDraft()
}

function setDialogueSpeaker(line: any, castId: string): void {
  line.castId = String(castId || '')
  line.speaker = cast.value.find((role: any) => role.id === line.castId)?.name || ''
  saveDialogueDraft()
}

function castRole(castId: string): any {
  return cast.value.find((role: any) => role.id === castId) || null
}

function castThumb(castId: string): string {
  return castRole(castId)?.refs?.find((ref: any) => ref?.url)?.url || ''
}

function castInitial(castId: string): string {
  return String(castRole(castId)?.name || '?').slice(0, 1)
}

function castTitle(castId: string): string {
  const role = castRole(castId)
  if (!role) return '未指定角色'
  return role.description ? `${role.name || '未命名角色'} · ${role.description}` : (role.name || '未命名角色')
}

const dialogueLinesVoice = computed<({ item: any; start: number; end: number } | null)[]>(() => {
  const lines = dialogueDraft.value
  const tracks = audioTracks.value.dialogue.filter((item: any) => item?.url)
  const shotSec = Math.max(0, Number(selectedShot.value?.durationMs || 0) / 1000)
  const result: ({ item: any; start: number; end: number } | null)[] = lines.map(() => null)
  if (!lines.length || !tracks.length) return result
  const makeRange = (item: any, start: number, end: number) => {
    const duration = trackDurationOf(item) || shotSec
    const safeStart = Math.max(0, Math.min(start, duration > 0 ? duration : start))
    const safeEnd = end > safeStart ? end : (duration > safeStart ? duration : safeStart)
    return { item, start: safeStart, end: safeEnd }
  }
  if (tracks.length > 1) {
    lines.forEach((line, index) => {
      const item = tracks[index]
      if (!item) return
      const total = trackDurationOf(item) || shotSec
      const startMs = Number(line.startMs)
      const start = Number.isFinite(startMs) && startMs > 0 && (!total || startMs / 1000 < total) ? startMs / 1000 : 0
      result[index] = makeRange(item, start, total || start)
    })
    return result
  }
  const track = tracks[0]
  const total = trackDurationOf(track) || shotSec
  const starts = lines.map(line => {
    const value = Number(line.startMs)
    return line.startMs != null && Number.isFinite(value) && value >= 0 ? value / 1000 : null
  })
  const hasStarts = starts.some(value => value != null)
  if (hasStarts) {
    lines.forEach((line, index) => {
      let start = starts[index]
      if (start == null) start = index === 0 ? 0 : (starts.slice(0, index).reverse().find(value => value != null) ?? 0)
      if (total > 0 && start >= total) return
      let end = total > start ? total : start
      for (const next of starts) {
        if (next != null && next > start + 0.001) { end = Math.min(end || next, next); break }
      }
      if (end <= start) end = total > start ? total : start + 1
      result[index] = makeRange(track, start, end)
    })
    return result
  }
  if (total <= 0) {
    lines.forEach((line, index) => { result[index] = makeRange(track, 0, 0) })
    return result
  }
  const weights = lines.map(line => Math.max(1, String(line.text || '').trim().length))
  const sum = weights.reduce((a, b) => a + b, 0)
  let cursor = 0
  lines.forEach((line, index) => {
    const span = total * weights[index] / sum
    const end = index === lines.length - 1 ? total : cursor + span
    result[index] = makeRange(track, cursor, end)
    cursor = end
  })
  return result
})

const pairedDialogueIds = computed(() => new Set(dialogueLinesVoice.value.filter(Boolean).map(voice => Number(voice!.item.id))))
const otherAudioTrackList = computed(() => audioTrackList.value.filter(item => item.lane !== 'dialogue' || !pairedDialogueIds.value.has(Number(item.id))))

function audioRowMenu(item: any) {
  const items: any[] = [{ key: 'add-to-session', label: '添加到会话', disabled: !item?.url }]
  if (item?.lane === 'dialogue') {
    const current = Array.isArray(item.castIds) ? item.castIds : []
    items.push({ key: 'cast-sep', label: '', separator: true })
    items.push({ key: 'cast:', label: '未标角色', active: !current.length })
    for (const role of cast.value.filter((role: any) => String(role.kind || 'role') === 'role')) {
      items.push({ key: `cast:${role.id}`, label: role.name || '未命名角色', active: current.includes(role.id) })
    }
  }
  return items
}

async function onAudioRowMenu(item: any, key: string): Promise<void> {
  if (key === 'add-to-session') { addAudioToSession(item); return }
  if (key.startsWith('cast:')) await setAudioTrackCast(item, key.slice(5))
}

function lineVoiceMenu(index: number) {
  const voice = dialogueLinesVoice.value[index]
  const items: any[] = [{ key: 'add-to-session', label: '添加到会话', disabled: !voice?.item?.url }]
  if (voice?.item) {
    items.push({ key: 'voice-sep', label: '', separator: true })
    items.push({ key: 'remove-audio', label: '删除配音音轨', danger: true })
  }
  return items
}

function onLineVoiceMenu(index: number, key: string): void {
  const voice = dialogueLinesVoice.value[index]
  if (key === 'add-to-session') addAudioToSession(voice?.item)
  else if (key === 'remove-audio' && voice?.item) void removeAudioTrack('dialogue', voice.item.id)
}


function shotOf(id: number): any {
  return shots.value.find((item: any) => item.outlineId === id)
}

function shotDuration(id: number): string {
  const ms = Number(shotOf(id)?.durationMs || 0)
  return ms > 0 ? `${(ms / 1000).toFixed(1)}s` : ''
}

function assetThumb(node: any): string | null {
  if (node?.sourceAssetId == null) return null
  return (outline.value?.assets || []).find((asset: any) => asset.assetId === node.sourceAssetId)?.thumbUrl || null
}

const episodeLabels = computed(() => {
  const map = new Map<number, string>()
  nodes.value.filter((node: any) => node.kind === 'episode').sort((a: any, b: any) => a.sort - b.sort).forEach((node: any, index: number) => map.set(node.id, `第 ${index + 1} 集`))
  return map
})

const sceneLabels = computed(() => {
  const map = new Map<number, string>()
  const episodes = nodes.value.filter((node: any) => node.kind === 'episode').sort((a: any, b: any) => a.sort - b.sort)
  episodes.forEach((episode: any, episodeIndex: number) => {
    const scenes = nodes.value.filter((node: any) => node.kind === 'scene' && node.parentId === episode.id).sort((a: any, b: any) => a.sort - b.sort)
    scenes.forEach((scene: any, sceneIndex: number) => map.set(scene.id, `第 ${sceneIndex + 1} 场`))
  })
  return map
})

const shotLabels = computed(() => {
  const map = new Map<number, string>()
  const episodes = nodes.value.filter((node: any) => node.kind === 'episode').sort((a: any, b: any) => a.sort - b.sort)
  episodes.forEach((episode: any, episodeIndex: number) => {
    const scenes = nodes.value.filter((node: any) => node.kind === 'scene' && node.parentId === episode.id).sort((a: any, b: any) => a.sort - b.sort)
    scenes.forEach((scene: any, sceneIndex: number) => {
      const shots = nodes.value.filter((node: any) => node.kind === 'shot' && node.parentId === scene.id).sort((a: any, b: any) => a.sort - b.sort)
      shots.forEach((shot: any, shotIndex: number) => map.set(shot.id, `第 ${shotIndex + 1} 镜`))
    })
  })
  return map
})

const canvasTitle = computed(() => {
  if (railTab.value === 'cast') return selectedCast.value?.name || '角色'
  return (selectedShot.value && shotLabels.value.get(selectedShot.value.outlineId)) || '镜头'
})

function shotTone(id: number): { tone: ShotToneKey; text: string } {
  const meta = shotStageMeta(id)
  return { tone: meta.tone, text: meta.label }
}


function episodeShotCount(group: any): number {
  return group.scenes.reduce((sum: number, scene: any) => sum + scene.shots.length, 0)
}

async function addEpisode(): Promise<void> {
  const sort = nodes.value.filter((node: any) => node.kind === 'episode').reduce((max: number, node: any) => Math.max(max, node.sort ?? 0), -1) + 1
  try {
    outline.value = await api.aiOutlineApply(props.projectId, {
      nodes: [{ parentId: null, kind: 'episode', sort, title: '新剧集', synopsis: '', sourceKind: 'planned' }]
    })
    await nextTick()
    const tree = document.querySelector('.ai-ow-tree')
    if (tree) tree.scrollTop = tree.scrollHeight
    notify({ title: '已新增剧集', kind: 'success', toast: '已新增剧集' })
  } catch (error: any) {
    notify({ title: '新增剧集失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function addScene(episodeId: number): Promise<void> {
  const sort = nodes.value.filter((node: any) => node.kind === 'scene' && node.parentId === episodeId).reduce((max: number, node: any) => Math.max(max, node.sort ?? 0), -1) + 1
  try {
    outline.value = await api.aiOutlineApply(props.projectId, {
      nodes: [{ parentId: episodeId, kind: 'scene', sort, title: '新场次', synopsis: '', sourceKind: 'planned' }]
    })
    await nextTick()
    notify({ title: '已新增场次', kind: 'success', toast: '已新增场次' })
  } catch (error: any) {
    notify({ title: '新增场次失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

function episodeContainsSelected(group: any): boolean {
  return selectedId.value != null && group.scenes.some((scene: any) => scene.shots.some((shot: any) => shot.id === selectedId.value))
}

function sceneContainsSelected(scene: any): boolean {
  return selectedId.value != null && scene.shots.some((shot: any) => shot.id === selectedId.value)
}

async function addPlannedShot(sceneId: number): Promise<void> {
  try {
    const next = await api.aiOutlineApply(props.projectId, { nodes: [{ parentId: sceneId, kind: 'shot', sort: 9999, title: '计划镜头', synopsis: '', sourceKind: 'planned' }] })
    outline.value = next
    const created = next.shots.filter((item: any) => item.sourceAssetId == null).sort((a: any, b: any) => b.outlineId - a.outlineId)[0]
    if (created) { selectedId.value = created.outlineId; syncDrafts() }
    notify({ title: '已新增计划镜头', kind: 'success', toast: '已新增' })
  } catch (error: any) {
    notify({ title: '新增计划镜头失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

function selectNode(id: number, kind: string): void {
  if (kind === 'shot') {
    selectedId.value = id
    canvasTab.value = 'shot'
    syncDrafts()
  }
}

function toggleFold(id: number): void {
  folded.value = { ...folded.value, [id]: !folded.value[id] }
}

function nodePayload(node: any): Record<string, unknown> {
  return {
    id: node.id, parentId: node.parentId ?? null, kind: node.kind, sort: node.sort,
    title: node.title, synopsis: node.synopsis || '', sourceAssetId: node.sourceAssetId ?? null,
    sourceKind: node.sourceKind,
    refs: Array.isArray(node.refs) ? node.refs.map((ref: any) => ({ ...ref })) : []
  }
}

watch(outline, next => {
  workspaceRevision.value += 1
  if (next) agentPanel.value?.applyOutline(next)
})

function startNodeDrag(node: any): void {
  draggingNodeId.value = node.id
}

async function dropNode(target: any): Promise<void> {
  const dragged = nodes.value.find(node => node.id === draggingNodeId.value)
  draggingNodeId.value = null
  dragOverNodeId.value = null
  if (!dragged || dragged.id === target.id) return
  const family = (kind: string, parentId: number | null) => nodes.value.filter(node => node.kind === kind && (node.parentId ?? null) === parentId).sort((a: any, b: any) => a.sort - b.sort)
  let kind = dragged.kind
  let destParent = target.parentId ?? null
  let index = 0
  if (dragged.kind === 'shot') {
    if (target.kind === 'shot') {
      const siblings = family('shot', target.parentId ?? null).filter(node => node.id !== dragged.id)
      const at = Math.max(0, siblings.findIndex(node => node.id === target.id))
      if ((dragged.parentId ?? null) === (target.parentId ?? null) && dragged.sort < target.sort) index = at + 1
      else index = at
    } else if (target.kind === 'scene') {
      destParent = target.id
      index = family('shot', target.id).filter(node => node.id !== dragged.id).length
    } else return
  } else if (dragged.kind === 'scene') {
    if (target.kind === 'scene') {
      const siblings = family('scene', target.parentId ?? null).filter(node => node.id !== dragged.id)
      const at = Math.max(0, siblings.findIndex(node => node.id === target.id))
      if ((dragged.parentId ?? null) === (target.parentId ?? null) && dragged.sort < target.sort) index = at + 1
      else index = at
    } else if (target.kind === 'episode') {
      destParent = target.id
      index = family('scene', target.id).filter(node => node.id !== dragged.id).length
    } else return
  } else if (dragged.kind === 'episode') {
    if (target.kind !== 'episode') return
    const siblings = family('episode', null).filter(node => node.id !== dragged.id)
    const at = Math.max(0, siblings.findIndex(node => node.id === target.id))
    index = dragged.sort < target.sort ? at + 1 : at
    destParent = null
    kind = 'episode'
  } else return
  const next = nodes.value.map(node => ({ ...node }))
  const moving = next.find(node => node.id === dragged.id)!
  moving.parentId = destParent
  moving.kind = kind
  const affectedParents = new Set<number | null>([dragged.parentId ?? null, destParent])
  for (const parent of affectedParents) {
    const siblings = next.filter(node => node.kind === kind && (node.parentId ?? null) === parent && node.id !== moving.id).sort((a: any, b: any) => a.sort - b.sort)
    if (parent === destParent) siblings.splice(Math.min(index, siblings.length), 0, moving)
    siblings.forEach((node: any, order: number) => { node.sort = order })
  }
  const updates = next.filter(node => affectedParents.has(node.parentId ?? null) || node.id === moving.id).map(nodePayload)
  try {
    outline.value = await api.aiOutlineApply(props.projectId, { nodes: updates })
    notify({ title: '排序已保存', kind: 'success', toast: '排序已保存' })
  } catch (error: any) {
    notify({ title: '排序保存失败', message: error?.message || '未知错误', kind: 'error' })
  }
}


async function saveProject(patch: Record<string, unknown>): Promise<void> {
  if (!project.value) return
  try {
    await api.aiUpdate(props.projectId, patch)
    outline.value = await api.aiOutline(props.projectId)
    notify({ title: '项目设置已保存', kind: 'success', toast: '已保存' })
  } catch (error: any) {
    notify({ title: '项目设置失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

function renameProject(event: Event): void {
  const input = event.target as HTMLInputElement
  const name = input.value.trim()
  if (!name || name === project.value?.name) {
    input.value = project.value?.name || ''
    return
  }
  void saveProject({ name })
}

function blurProjectName(event: KeyboardEvent): void {
  ;(event.target as HTMLInputElement).blur()
}

function saveShot(patch: Record<string, unknown>, rethrow = false): Promise<void> {
  const shot = selectedShot.value
  if (!shot) return Promise.resolve()
  const outlineId = shot.outlineId
  const projectId = props.projectId
  const epoch = projectEpoch
  const payload = JSON.parse(JSON.stringify(patch))
  pendingSaves += 1
  saving.value = true
  const task = saveChain.then(async () => {
    try {
      if (projectId !== props.projectId || epoch !== projectEpoch) return
      const token = ++outlineSeq
      const next = await api.aiOutlineShotUpdate(projectId, outlineId, payload)
      if (projectId !== props.projectId || epoch !== projectEpoch || token !== outlineSeq) return
      outline.value = next
      if (selectedId.value === outlineId) syncDrafts()
      if (payload.positivePrompt !== undefined || payload.dialogue !== undefined) void loadStoryboardState()
    } catch (error: any) {
      if (projectId === props.projectId && epoch === projectEpoch) {
        notify({ title: '镜头保存失败', message: error?.message || '未知错误', kind: 'error' })
      }
      if (rethrow) throw error
    } finally {
      pendingSaves = Math.max(0, pendingSaves - 1)
      saving.value = pendingSaves > 0
    }
  })
  saveChain = task.catch(() => {})
  return task
}


function setRailTab(tab: 'outline' | 'cast'): void {
  railTab.value = tab
  stagePopOpen.value = false
  if (tab === 'cast') {
    if (!selectedCastId.value || !cast.value.some((role: any) => role.id === selectedCastId.value)) {
      selectedCastId.value = cast.value[0]?.id || null
    }
    syncCastDraft()
  }
}

function selectCast(role: any): void {
  railTab.value = 'cast'
  selectedCastId.value = role.id
  syncCastDraft()
}

function castVoiceFrom(voice: any): CastVoiceDraft {
  return { prompt: String(voice?.prompt || '') }
}

async function saveCastVoice(): Promise<void> {
  const role = selectedCast.value
  if (!role) return
  const prompt = castVoiceDraft.value.prompt.trim()
  if (prompt === (role.voiceSpec?.prompt || '')) return
  castVoiceDraft.value = { prompt }
  try {
    outline.value = await api.aiCastAdd(props.projectId, {
      castId: role.id,
      name: role.name,
      description: role.description ?? null,
      voiceSpec: { prompt },
      kind: role.kind === 'prop' ? 'prop' : 'role'
    })
    notify({ title: '角色音色已保存', kind: 'success', toast: '已保存' })
  } catch (error: any) {
    notify({ title: '角色音色保存失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

function onAgentSession(id: string): void {
  if (id) agentSessionId.value = id
}

function openWorkspace(payload: { sessionId: string; path: string }): void {
  if (payload.sessionId) agentSessionId.value = payload.sessionId
  workspaceFocus.value = payload.path
  openSide('workspace')
}

function addWorkspaceToSession(payload: { path: string; label: string; dir: boolean; scope?: 'workspace' | 'project' }): void {
  if (payload.scope === 'project') agentPanel.value?.addProjectRef(payload)
  else agentPanel.value?.addWorkspaceRef(payload)
}

function addCastRefToSession(role: any, ref: any): void {
  if (!ref?.url) return
  void agentPanel.value?.addMediaReference({
    url: ref.url,
    name: `${role?.name || '角色'} · ${castRefLabel(ref)}`
  })
}

function addFrameToSession(url: string | null | undefined, label: string): void {
  if (!url) return
  void agentPanel.value?.addMediaReference({ url, name: label })
}

function addShotResultToSession(item: any): void {
  if (!item?.url || item.missing) return
  const platform = item.platform || '平台'
  const kind = item.kind === 'image' ? '图片' : '视频'
  void agentPanel.value?.addMediaReference({ url: item.url, name: `${platform} ${kind}结果` })
}

function addAudioToSession(item: any): void {
  if (!item?.url) return
  void agentPanel.value?.addMediaReference({ url: item.url, name: item.name || trackName(item.relPath) })
}

function openAgentRef(payload: { kind: string; id: string; sessionId?: string }): void {
  const kind = payload.kind
  const id = payload.id
  if (!kind || !id) return
  if (kind === 'workspace') {
    openWorkspace({ sessionId: payload.sessionId || agentSessionId.value, path: id })
    return
  }
  if (kind === 'cast') {
    const role = cast.value.find((item: any) => item.id === id)
    if (!role) {
      notify({ title: '角色引用失效', message: '当前项目没有这个角色，可能已被删除。', kind: 'warning' })
      return
    }
    castCategory.value = 'all'
    selectCast(role)
    return
  }
  if (kind === 'shot') {
    const outlineId = Number(id)
    const node = nodes.value.find((item: any) => item.id === outlineId)
    if (!outlineId || !node) {
      notify({ title: '镜头引用失效', message: '当前项目没有这个镜头，可能已被删除。', kind: 'warning' })
      return
    }
    const nextFolded = { ...folded.value }
    let parentId = node.parentId ?? null
    while (parentId) {
      nextFolded[parentId] = false
      parentId = nodes.value.find((item: any) => item.id === parentId)?.parentId ?? null
    }
    folded.value = nextFolded
    railTab.value = 'outline'
    selectNode(outlineId, 'shot')
    return
  }
  if (kind === 'asset' || kind === 'individual') {
    const numeric = Number(id)
    if (!numeric) return
    linkedRef.value = { kind, id: numeric }
    openSide('reference')
  }
}

function castKindOf(value: string | number): 'role' | 'prop' | 'scene' {
  const kind = String(value)
  return kind === 'prop' || kind === 'scene' ? kind : 'role'
}

function setNewCastKind(value: string | number): void {
  newCastKind.value = castKindOf(value)
}

function setCastKind(value: string | number): void {
  castKindDraft.value = castKindOf(value)
  void saveCastInfo()
}

function syncCastDraft(): void {
  castNameDraft.value = selectedCast.value?.name || ''
  castDescDraft.value = selectedCast.value?.description || ''
  castKindDraft.value = selectedCast.value?.kind === 'prop' ? 'prop' : selectedCast.value?.kind === 'scene' ? 'scene' : 'role'
}

async function saveCastInfo(): Promise<void> {
  const role = selectedCast.value
  if (!role || isSyncedScene(role)) return
  const name = castNameDraft.value.trim()
  if (!name) { syncCastDraft(); return }
  try {
    await api.aiCastAdd(props.projectId, {
      castId: role.id,
      name,
      description: castDescDraft.value.trim() || null,
      kind: castKindDraft.value
    })
    outline.value = await api.aiOutline(props.projectId)
    syncCastDraft()
    notify({ title: '角色资料已保存', kind: 'success', toast: '已保存' })
  } catch (error: any) {
    notify({ title: '角色资料保存失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

function openNewCast(): void {
  newCastName.value = ''
  newCastDesc.value = ''
  newCastKind.value = 'role'
  newCastOpen.value = true
}

async function addNewCast(): Promise<void> {
  const name = newCastName.value.trim()
  if (!name) return
  const castId = `manual-${Date.now()}`
  try {
    const next = await api.aiCastAdd(props.projectId, { castId, name, description: newCastDesc.value.trim() || null, kind: newCastKind.value })
    outline.value = next
    selectedCastId.value = castId
    railTab.value = 'cast'
    syncCastDraft()
    newCastOpen.value = false
    notify({ title: '角色已新增', kind: 'success', toast: '已新增角色' })
  } catch (error: any) {
    notify({ title: '新增角色失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function loadSceneRefImages(force = false): Promise<void> {
  if (sceneRefLoading.value) return
  if (!force && sceneRefImages.value.length) return
  sceneRefLoading.value = true
  try {
    const result = await api.query({ type: '图片', filters: [], sort: 'default', keyword: '', page: 1, pageSize: 200 })
    sceneRefImages.value = result.items || []
  } catch {
    sceneRefImages.value = []
  } finally {
    sceneRefLoading.value = false
  }
}

async function openCastVoice(): Promise<void> {
  castVoiceQuery.value = ''
  castVoicePage.value = 0
  castVoiceOpen.value = true
  try {
    const people = await api.individualsList()
    castVoicePeople.value = (Array.isArray(people) ? people : []).filter((item: any) => !!item.voice?.url)
  } catch {
    castVoicePeople.value = []
  }
}

async function importCastVoice(): Promise<void> {
  const role = selectedCast.value
  if (!role) return
  try {
    const next = await api.aiCastVoiceImport(props.projectId, role.id)
    if (!next) return
    outline.value = next
    castVoiceOpen.value = false
    notify({ title: '角色音色参考已导入', kind: 'success', toast: '已导入' })
  } catch (error: any) {
    notify({ title: '音色参考导入失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function chooseCastVoice(individualId: number): Promise<void> {
  const role = selectedCast.value
  if (!role) return
  try {
    outline.value = await api.aiCastVoiceFromIndividual(props.projectId, role.id, individualId)
    castVoiceOpen.value = false
    notify({ title: '角色音色参考已添加', kind: 'success', toast: '已添加' })
  } catch (error: any) {
    notify({ title: '角色音色参考保存失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function clearCastVoice(): Promise<void> {
  const role = selectedCast.value
  if (!role) return
  try {
    outline.value = await api.aiCastVoiceSet(props.projectId, role.id, null)
    notify({ title: '角色音色参考已清除', kind: 'success', toast: '已清除' })
  } catch (error: any) {
    notify({ title: '角色音色参考清除失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function importCastRef(): Promise<void> {
  const role = selectedCast.value
  if (!role) return
  try {
    const next = await api.aiCastRefImport(props.projectId, role.id)
    if (!next) return
    outline.value = next
    notify({ title: '参考图已导入', kind: 'success', toast: '已导入' })
  } catch (error: any) {
    notify({ title: '参考图导入失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function openCastRef(): Promise<void> {
  castRefQuery.value = ''
  castRefPage.value = 0
  pickRefKeys.value = []
  await loadSceneRefImages()
  try { castRefPeople.value = await api.individualsList() } catch { castRefPeople.value = [] }
  castRefOpen.value = true
}

function togglePickRef(entry: any): void {
  const index = pickRefKeys.value.indexOf(entry.key)
  if (index >= 0) pickRefKeys.value.splice(index, 1)
  else pickRefKeys.value.push(entry.key)
}

async function confirmAddCastRefs(): Promise<void> {
  const role = selectedCast.value
  if (!role || !pickRefKeys.value.length) return
  const entries = castRefEntries.value.filter(item => pickRefKeys.value.includes(item.key))
  try {
    for (const entry of entries) {
      outline.value = entry.assetId != null
        ? await api.aiCastRefAdd(props.projectId, role.id, entry.assetId)
        : await api.aiCastRefIndividual(props.projectId, role.id, entry.individualId, entry.kind, entry.slot)
    }
    pickRefKeys.value = []
    castRefOpen.value = false
    notify({ title: '参考图已添加', message: `已添加 ${entries.length} 张`, kind: 'success', toast: `已添加 ${entries.length} 张` })
  } catch (error: any) {
    notify({ title: '参考图添加失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

function castRefLabel(ref: any): string {
  if (!ref) return ''
  if (ref.sheet) return '拼图 · 不作叙事参考'
  const labels: Record<string, string> = { head: '头部特写', front: '正面', side: '侧面', back: '背面' }
  return ref.view ? labels[ref.view] || String(ref.view) : '未标注视图'
}

function toggleCastRef(relPath: string): void {
  const index = selectedCastRefs.value.indexOf(relPath)
  if (index >= 0) selectedCastRefs.value.splice(index, 1)
  else selectedCastRefs.value.push(relPath)
}

async function deleteSelectedCastRefs(): Promise<void> {
  const role = selectedCast.value
  if (!role || !selectedCastRefs.value.length) return
  try {
    outline.value = await api.aiCastRefsRemove(props.projectId, role.id, [...selectedCastRefs.value])
    selectedCastRefs.value = []
    notify({ title: '参考图已删除', kind: 'success', toast: '已删除' })
  } catch (error: any) {
    notify({ title: '参考图删除失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function removeCastRef(relPath: string): Promise<void> {
  const role = selectedCast.value
  if (!role) return
  try {
    outline.value = await api.aiCastRefRemove(props.projectId, role.id, relPath)
  } catch (error: any) {
    notify({ title: '参考图移除失败', message: error?.message || '未知错误', kind: 'error' })
  }
}







const frameCandidates = computed(() => {
  const seen = new Set<string>()
  const out: { rel: string; url: string | null; label: string }[] = []
  const add = (rel: string | null | undefined, url: string | null | undefined, label: string) => {
    if (!rel || seen.has(rel)) return
    seen.add(rel)
    out.push({ rel, url: url || null, label })
  }
  for (const shot of outline.value?.shots || []) {
    const prefix = shot.title || `镜头 ${shot.outlineId}`
    add(shot.firstRel, shot.firstUrl, `${prefix} · 首帧`)
    add(shot.lastRel, shot.lastUrl, `${prefix} · 尾帧`)
    for (const frame of shot.keyframes || []) add(frame.rel, frame.url, `${prefix} · 关键帧`)
  }
  return out
})

const frameLightbox = ref<{ items: { url: string; label: string; kind?: 'image' | 'video' }[]; index: number } | null>(null)
const frameCurrent = computed(() => {
  const box = frameLightbox.value
  return box ? box.items[box.index] || null : null
})

function previewFrame(url: string | null | undefined, label: string): void {
  if (!url) return
  const items = shotFrameGallery.value
  let index = items.findIndex(item => item.url === url && item.label === label)
  if (index < 0) index = items.findIndex(item => item.url === url)
  frameLightbox.value = index >= 0 ? { items, index } : { items: [{ url, label }], index: 0 }
}

function previewResult(item: any): void {
  if (!item?.url) return
  frameLightbox.value = {
    items: [{ url: item.url, label: `${item.platform || '平台'} · ${item.kind === 'image' ? '图片' : '视频'}`, kind: item.kind === 'image' ? 'image' : 'video' }],
    index: 0
  }
}

function warmResultVideo(event: Event): void {
  const video = event.target as HTMLVideoElement
  try {
    if (Number.isFinite(video.duration) && video.duration > 0.3 && video.currentTime < 0.05) video.currentTime = 0.12
  } catch {}
}

function previewCastRefs(clicked: any): void {
  const role = selectedCast.value
  if (!role?.refs?.length) return
  const items = role.refs.filter((ref: any) => ref.url).map((ref: any) => ({ url: ref.url, label: `${role.name} · ${castRefLabel(ref)}` }))
  const index = items.findIndex(item => item.url === clicked?.url)
  if (!items.length) return
  frameLightbox.value = { items, index: Math.max(0, index) }
}

function stepLightbox(delta: number): void {
  const box = frameLightbox.value
  if (!box) return
  box.index = Math.min(Math.max(box.index + delta, 0), box.items.length - 1)
}

function onLightboxKey(event: KeyboardEvent): void {
  const box = frameLightbox.value
  if (!box) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    frameLightbox.value = null
    return
  }
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  event.stopPropagation()
  stepLightbox(event.key === 'ArrowLeft' ? -1 : 1)
}

async function addKeyframes(): Promise<void> {
  if (!selectedId.value) return
  const files = await api.pickImageFiles()
  if (!files.length) return
  try {
    const next = await api.aiKeyframeImport(props.projectId, selectedId.value, files)
    if (next) outline.value = next
    syncDrafts()
    notify({ title: '关键帧已添加', message: `新增 ${files.length} 张，已复制进项目。`, kind: 'success', toast: '已添加' })
  } catch (error: any) {
    notify({ title: '关键帧导入失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

function openFrame(target: 'first' | 'last' | 'keyframe'): void {
  framePick.value = target
  frameChoice.value = target === 'first' ? selectedShot.value?.firstRel || null : target === 'last' ? selectedShot.value?.lastRel || null : null
}

function applyFrame(): void {
  const target = framePick.value
  if (!target || !frameChoice.value) return
  if (target === 'keyframe') {
    const shot = selectedShot.value
    if (!shot) return
    const keyframes = shot.keyframes.filter(frame => frame.rel !== frameChoice.value)
    keyframes.push({ rel: frameChoice.value, tsMs: null })
    void saveShot({ keyframes: keyframes.map(frame => ({ rel: frame.rel, tsMs: frame.tsMs })) })
  } else {
    void saveShot(target === 'first' ? { firstRel: frameChoice.value } : { lastRel: frameChoice.value })
  }
  framePick.value = ''
  frameChoice.value = null
}

function dropFrame(targetRel: string): void {
  const shot = selectedShot.value
  const sourceRel = draggingFrame.value
  draggingFrame.value = null
  if (!shot || !sourceRel || sourceRel === targetRel) return
  const list = shot.keyframes.slice()
  const from = list.findIndex(frame => frame.rel === sourceRel)
  const to = list.findIndex(frame => frame.rel === targetRel)
  if (from < 0 || to < 0) return
  const [moved] = list.splice(from, 1)
  list.splice(to, 0, moved)
  void saveShot({ keyframes: list.map(frame => ({ rel: frame.rel, tsMs: frame.tsMs })) })
}

async function removeKeyframe(rel: string): Promise<void> {
  const shot = selectedShot.value
  if (!shot) return
  await saveShot({ keyframes: shot.keyframes.filter(frame => frame.rel !== rel).map(frame => ({ rel: frame.rel, tsMs: frame.tsMs })) })
}

async function clearFrame(target: 'first' | 'last'): Promise<void> {
  await saveShot(target === 'first' ? { firstRel: null } : { lastRel: null })
}

const shotRefTargets = computed(() => {
  const list: { id: string; label: string }[] = []
  const seen = new Set<string>()
  const push = (role: any): void => {
    if (!role || seen.has(String(role.id))) return
    seen.add(String(role.id))
    const kind = role.kind === 'scene' ? '场景' : role.kind === 'prop' ? '道具' : '角色'
    list.push({ id: String(role.id), label: `${kind} ${role.name || '未命名'}` })
  }
  push(shotSceneRole.value)
  detailCast.value.forEach(push)
  return list
})
const FRAME_MENU_ITEMS = computed(() => [
  { key: 'first', label: '设为首帧' },
  { key: 'last', label: '设为尾帧' },
  { key: 'keyframe', label: '加入关键帧' },
  { key: 'sep', label: '', separator: true },
  { key: 'ref:add', label: '添加本地参考图', disabled: !shotRefTargets.value.length }
])

function selectFrameMenu(key: string): void {
  if (key === 'first' || key === 'last' || key === 'keyframe') openFrame(key)
  else if (key === 'ref:add') openShotRefPicker()
}

const refImportOpen = ref(false)
function openShotRefPicker(): void {
  if (!shotRefTargets.value.length) return
  if (shotRefTargets.value.length === 1) { void importShotRef(shotRefTargets.value[0].id); return }
  refImportOpen.value = true
}
function chooseShotRefTarget(castId: string): void {
  refImportOpen.value = false
  void importShotRef(castId)
}

async function importShotRef(castId: string): Promise<void> {
  const target = shotRefTargets.value.find(item => item.id === castId)
  try {
    const bundle = await api.aiCastRefImport(props.projectId, castId)
    if (!bundle) return
    outline.value = bundle
    notify({ title: '参考图已添加', message: `已加入 ${target?.label || '角色'}，同角色镜头同步生效`, kind: 'success', toast: '已添加参考图' })
  } catch (error: any) {
    notify({ title: '参考图添加失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

function frameSize(): { width: number; height: number } {
  return aiFrameSize(project.value?.aspectRatio, project.value?.resolution)
}

function closeRefPalette(): void {
  refPalette.value = null
  refActive.value = 0
}

interface ScriptChipData {
  kind: PromptChipKind
  token: string
  id?: string
  label: string
  speaker?: string
  text?: string
  broken?: boolean
}

function promptNodeText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent || ''
  if (!(node instanceof HTMLElement)) return Array.from(node.childNodes).map(promptNodeText).join('')
  if (node.classList.contains('ow-ref-chip')) return node.dataset.token || ''
  if (node.tagName === 'BR') return '\n'
  const inner = Array.from(node.childNodes).map(promptNodeText).join('')
  if (node.tagName === 'DIV' || node.tagName === 'P') return inner.endsWith('\n') ? inner : `${inner}\n`
  return inner
}

function readableNodeText(node: Node | null): string {
  if (!node) return ''
  if (node.nodeType === Node.TEXT_NODE) return node.textContent || ''
  if (!(node instanceof HTMLElement)) return Array.from(node.childNodes).map(readableNodeText).join('')
  if (node.classList.contains('ow-prompt-section-label') || node.classList.contains('ow-prompt-inline-label')) return ''
  if (node.classList.contains('ow-ref-chip')) {
    if (node.dataset.kind === 'dialogue') {
      const speaker = node.dataset.speaker || node.dataset.label || ''
      const text = node.dataset.text || ''
      return text ? `${speaker}：${text}` : speaker
    }
    return node.dataset.label || ''
  }
  if (node.tagName === 'BR') return '\n'
  const inner = Array.from(node.childNodes).map(readableNodeText).join('')
  if (node.tagName === 'DIV' || node.tagName === 'P') return inner.endsWith('\n') ? inner : `${inner}\n`
  return inner
}

function readEditorSections(body: HTMLElement | null): { visual: string; soundscape: string; music: string } {
  const sections = { visual: '', soundscape: '', music: '' }
  if (!body) return sections
  let current: keyof typeof sections = 'visual'
  const append = (chunk: string) => { sections[current] += chunk }
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      append((node.textContent || '').replace(/\u00a0/g, ' '))
      return
    }
    if (!(node instanceof HTMLElement)) return
    if (node.classList.contains('ow-prompt-inline-label')) {
      const key = String(node.dataset.section || '') as keyof typeof sections
      if (key in sections) current = key
      return
    }
    if (node.classList.contains('ow-ref-chip')) {
      append(promptNodeText(node))
      return
    }
    if (node.tagName === 'BR') {
      append('\n')
      return
    }
    for (const child of Array.from(node.childNodes)) walk(child)
    if (node.tagName === 'DIV' || node.tagName === 'P') append('\n')
  }
  for (const child of Array.from(body.childNodes)) walk(child)
  for (const key of Object.keys(sections) as (keyof typeof sections)[]) {
    sections[key] = sections[key].replace(/\n+$/g, '').replace(/^\n+/g, '').trim()
  }
  return sections
}

function composePromptFromEditor(): string {
  const body = scriptEditor.value?.querySelector<HTMLElement>('.ow-prompt-section-text') || null
  if (!body) return ''
  const sections = readEditorSections(body)
  if (!sections.visual && !sections.soundscape && !sections.music) return ''
  return serializePromptDoc(sections)
}

function syncSectionEmpty(body: HTMLElement | null): void {
  if (!body) return
  const sections = readEditorSections(body)
  body.dataset.empty = sections.visual || sections.soundscape || sections.music ? '0' : '1'
}

function createPromptChip(data: ScriptChipData): HTMLElement {
  const chip = document.createElement('span')
  chip.className = `ow-ref-chip${data.broken ? ' broken' : ''}${data.kind === 'dialogue' ? ' dialogue' : ''}`
  chip.contentEditable = 'false'
  chip.dataset.kind = data.kind
  chip.dataset.token = data.token
  chip.dataset.id = data.id || ''
  chip.dataset.label = data.label || ''
  if (data.kind === 'dialogue') {
    chip.dataset.speaker = data.speaker || data.label || ''
    chip.dataset.text = data.text || ''
  }
  const icon = document.createElement('span')
  icon.className = 'ow-chip-icon'
  icon.innerHTML = PROMPT_CHIP_ICONS[data.broken ? 'warn' : data.kind] || ''
  chip.append(icon)
  if (data.kind === 'dialogue') {
    const speaker = document.createElement('span')
    speaker.className = 'ow-chip-speaker'
    speaker.textContent = data.speaker || data.label || ''
    chip.append(speaker)
    if (data.text) {
      const quote = document.createElement('span')
      quote.className = 'ow-chip-quote'
      quote.textContent = data.text
      chip.append(quote)
    }
    chip.title = data.broken ? `${data.label}（已失效）` : `${data.speaker || data.label}：${data.text || ''}`
  } else {
    const label = document.createElement('span')
    label.className = 'ow-chip-label'
    label.textContent = data.broken ? `${data.label}（已失效）` : data.label
    chip.append(label)
    chip.title = data.broken ? `${data.label}（已失效）` : data.label
  }
  return chip
}

function chipDataFromSegment(seg: any): ScriptChipData {
  const kind: PromptChipKind = seg.kind === 'scene' || seg.kind === 'prop' || seg.kind === 'dialogue' ? seg.kind : 'cast'
  return {
    kind,
    token: seg.token || seg.raw || '',
    id: seg.castId || seg.id || '',
    label: seg.label || seg.speaker || seg.id || '',
    speaker: seg.speaker || seg.label || '',
    text: seg.text || '',
    broken: !!seg.broken
  }
}

function renderScript(): void {
  const el = scriptEditor.value
  if (!el) return
  const shotId = selectedShot.value?.outlineId ?? null
  const target = positiveDraft.value || ''
  const signature = `${shotId ?? ''}|${promptProfile.value}|${promptAudioMode.value}|${target}|${JSON.stringify(promptContext.value)}`
  if (shotId === renderedScriptShot && renderedScriptSignature === signature && composePromptFromEditor() === target) return
  const body = el.querySelector<HTMLElement>('.ow-prompt-section-text')
  if (!body) return
  renderedScriptShot = shotId
  renderedScriptSignature = signature
  body.innerHTML = ''
  const doc = promptDocSegments(target, promptContext.value)
  if (target.trim()) {
    const english = promptProfile.value === 'freevideo-h3'
    const sectionLabels: Record<string, string> = english
      ? { visual: 'integrated_multimodal_description:', soundscape: 'overall_soundscape:', music: 'non_diegetic_music:' }
      : { visual: '画面', soundscape: '环境声', music: '配乐' }
    PROMPT_SECTIONS.forEach((def, index) => {
      if (index > 0) body.append(document.createTextNode('\n'))
      const label = document.createElement('span')
      label.className = 'ow-prompt-inline-label'
      label.contentEditable = 'false'
      label.dataset.section = def.key
      label.textContent = sectionLabels[def.key] || def.label
      body.append(label, document.createTextNode('\n'))
      for (const seg of doc.sections[def.key] || []) {
        if (seg.type === 'text') {
          if (seg.text) body.append(document.createTextNode(seg.text))
        } else {
          body.append(createPromptChip(chipDataFromSegment(seg)))
        }
      }
    })
  }
  syncSectionEmpty(body)
  el.scrollTop = 0
}

function onScriptCopy(event: ClipboardEvent): void {
  const el = scriptEditor.value
  const selection = window.getSelection()
  if (!el || !selection || !selection.rangeCount || !event.clipboardData) return
  const range = selection.getRangeAt(0)
  if (range.collapsed || !el.contains(range.commonAncestorContainer)) return
  const holder = document.createElement('div')
  holder.append(range.cloneContents())
  const text = readableNodeText(holder).replace(/\u00a0/g, ' ').replace(/\n+$/g, '')
  if (!text) return
  event.clipboardData.setData('text/plain', text)
  event.preventDefault()
}

function sectionBodyOf(node: Node | null): HTMLElement | null {
  if (!node) return null
  const el = node instanceof HTMLElement ? node : node.parentElement
  return (el?.closest('.ow-prompt-section-text') as HTMLElement | null) || null
}

function saveScriptRange(): void {
  const el = scriptEditor.value
  const selection = window.getSelection()
  if (!el || !selection || !selection.rangeCount || !el.contains(selection.anchorNode)) {
    scriptSavedRange = null
    return
  }
  const body = sectionBodyOf(selection.anchorNode)
  if (!body) { scriptSavedRange = null; return }
  lastSectionBody = body
  const range = selection.getRangeAt(0).cloneRange()
  scriptSavedRange = range
  const rect = range.getBoundingClientRect()
  const host = el.getBoundingClientRect()
  if (rect && (rect.width || rect.height || rect.top || rect.left)) {
    refAnchorPos.value = {
      left: Math.max(0, Math.round(rect.left - host.left)),
      top: Math.max(0, Math.round(rect.top - host.top + rect.height))
    }
  } else {
    refAnchorPos.value = { left: 0, top: 0 }
  }
}

function openScriptPalette(trigger: '/' = '/'): void {
  saveScriptRange()
  refPalette.value = { trigger, query: '' }
  refActive.value = 0
  refGroup.value = 'all'
  nextTick(focusRefPaletteSearch)
}

function selectRefGroup(group: 'all' | PromptChipKind): void {
  refGroup.value = group
  refActive.value = 0
  nextTick(focusRefPaletteSearch)
}

function cycleRefGroup(direction: -1 | 1): void {
  const keys = REF_GROUP_TABS.map(tab => tab.key)
  const current = keys.indexOf(refGroup.value)
  const next = keys[(current + direction + keys.length) % keys.length]
  refGroup.value = next
  refActive.value = 0
}

function focusRefPaletteSearch(): void {
  if (refPalette.value) refSearch.value?.focus()
}

function onRefPaletteInput(event: Event): void {
  if (!refPalette.value) return
  refPalette.value.query = (event.target as HTMLInputElement).value
  refActive.value = 0
}

function isScriptAtom(node: Node | null): node is HTMLElement {
  return node instanceof HTMLElement && (node.classList.contains('ow-ref-chip') || node.classList.contains('ow-prompt-inline-label'))
}

function chipNeighbor(node: Node, key: 'Backspace' | 'Delete'): HTMLElement | null {
  let candidate: Node | null = null
  if (key === 'Backspace') {
    candidate = node.previousSibling
    while (candidate && candidate.nodeType === Node.TEXT_NODE && !(candidate.textContent || '').length) candidate = candidate.previousSibling
  } else {
    candidate = node.nextSibling
    while (candidate && candidate.nodeType === Node.TEXT_NODE && !(candidate.textContent || '').length) candidate = candidate.nextSibling
  }
  return isScriptAtom(candidate) ? candidate : null
}

function deleteAdjacentChip(event: KeyboardEvent, key: 'Backspace' | 'Delete'): boolean {
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount || !selection.isCollapsed) return false
  const range = selection.getRangeAt(0)
  const body = sectionBodyOf(range.startContainer)
  if (!body) return false
  let atom: HTMLElement | null = null
  const container = range.startContainer
  if (container.nodeType === Node.TEXT_NODE) {
    const length = (container.textContent || '').length
    if (key === 'Backspace' && range.startOffset === 0) atom = chipNeighbor(container, key)
    if (key === 'Delete' && range.startOffset === length) atom = chipNeighbor(container, key)
  } else if (container instanceof HTMLElement) {
    if (key === 'Backspace' && range.startOffset > 0) {
      let prev: Node | null = container.childNodes[range.startOffset - 1] || null
      while (prev && prev.nodeType === Node.TEXT_NODE && !(prev.textContent || '').length) prev = prev.previousSibling
      if (isScriptAtom(prev)) atom = prev
    }
    if (key === 'Delete' && range.startOffset < container.childNodes.length) {
      let next: Node | null = container.childNodes[range.startOffset] || null
      while (next && next.nodeType === Node.TEXT_NODE && !(next.textContent || '').length) next = next.nextSibling
      if (isScriptAtom(next)) atom = next
    }
  }
  if (!atom) return false
  event.preventDefault()
  if (!atom.classList.contains('ow-ref-chip')) return true
  const chip = atom
  const nextNode = chip.nextSibling
  chip.remove()
  syncSectionEmpty(body)
  positiveDraft.value = composePromptFromEditor()
  const nextRange = document.createRange()
  if (nextNode && nextNode.parentNode === body) {
    nextRange.setStartBefore(nextNode)
    nextRange.collapse(true)
  } else {
    nextRange.selectNodeContents(body)
    nextRange.collapse(false)
  }
  selection.removeAllRanges()
  selection.addRange(nextRange)
  return true
}

function onScriptEditorKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return
  if (event.key === 'Backspace' || event.key === 'Delete') {
    if (deleteAdjacentChip(event, event.key)) return
  }
  if (event.key === '/') {
    event.preventDefault()
    openScriptPalette('/')
    return
  }
  if (event.key === 'Escape') closeRefPalette()
}

function onScriptPaste(event: ClipboardEvent): void {
  const text = event.clipboardData?.getData('text/plain')
  if (!text) return
  event.preventDefault()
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
  const body = sectionBodyOf(node)
  syncSectionEmpty(body)
  positiveDraft.value = composePromptFromEditor()
}

function scrollRefActive(): void {
  nextTick(() => {
    const root = refSearch.value?.closest('.ow-ref-palette') as HTMLElement | null
    const list = root?.querySelector<HTMLElement>('.ow-ref-palette-list') || null
    const row = list?.querySelector<HTMLElement>('button.on')
    if (!list || !row) return
    const box = list.getBoundingClientRect()
    const item = row.getBoundingClientRect()
    if (item.top < box.top) list.scrollTop -= box.top - item.top
    else if (item.bottom > box.bottom) list.scrollTop += item.bottom - box.bottom
  })
}

function onScriptRefKeydown(event: KeyboardEvent): void {
  if (!refPalette.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    closeRefPalette()
    ;(lastSectionBody || scriptEditor.value?.querySelector<HTMLElement>('.ow-prompt-section-text'))?.focus()
    return
  }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault()
    cycleRefGroup(event.key === 'ArrowLeft' ? -1 : 1)
    return
  }
  if (!refOptions.value.length) return
  if (event.key === 'ArrowDown') { event.preventDefault(); refActive.value = (refActive.value + 1) % refOptions.value.length; scrollRefActive(); return }
  if (event.key === 'ArrowUp') { event.preventDefault(); refActive.value = (refActive.value - 1 + refOptions.value.length) % refOptions.value.length; scrollRefActive(); return }
  if (event.key === 'Enter') {
    event.preventDefault()
    const option = refOptions.value[Math.max(0, Math.min(refActive.value, refOptions.value.length - 1))]
    if (option) insertRef(option)
  }
}

function insertRef(option: RefOption): void {
  const el = scriptEditor.value
  if (!el) return
  const chip = createPromptChip({
    kind: option.kind,
    token: option.token,
    id: option.id,
    label: option.label,
    speaker: option.kind === 'dialogue' ? option.label : '',
    text: option.kind === 'dialogue' ? (option.text || '') : ''
  })
  const saved = scriptSavedRange && el.contains(scriptSavedRange.startContainer) ? scriptSavedRange : null
  const savedBody = saved ? sectionBodyOf(saved.startContainer) : null
  let targetBody: HTMLElement | null = savedBody
  if (saved && savedBody) {
    saved.deleteContents()
    saved.insertNode(chip)
    const space = document.createTextNode(' ')
    chip.after(space)
    saved.setStartAfter(space)
    saved.collapse(true)
  } else {
    targetBody = lastSectionBody && el.contains(lastSectionBody)
      ? lastSectionBody
      : el.querySelector<HTMLElement>('.ow-prompt-section-text')
    if (!targetBody) return
    targetBody.append(chip, document.createTextNode(' '))
  }
  scriptSavedRange = null
  lastSectionBody = targetBody
  syncSectionEmpty(targetBody)
  positiveDraft.value = composePromptFromEditor()
  const prompt = positiveDraft.value
  closeRefPalette()
  const selection = window.getSelection()
  if (saved && targetBody) {
    selection?.removeAllRanges()
    selection?.addRange(saved)
  }
  targetBody?.focus()
  void saveShot({ positivePrompt: prompt })
}

function onScriptInput(event?: Event): void {
  const target = event?.target instanceof HTMLElement ? sectionBodyOf(event.target) : null
  if (target) syncSectionEmpty(target)
  positiveDraft.value = composePromptFromEditor()
}

function onScriptFocusIn(event: FocusEvent): void {
  scriptFocused.value = true
  const body = sectionBodyOf(event.target as Node | null)
  if (body) lastSectionBody = body
}

function onScriptFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget as Node | null
  if (next && scriptEditor.value?.contains(next)) return
  scriptFocused.value = false
}

function onScriptBlur(): void {
  window.setTimeout(() => {
    if (refPalette.value || scriptFocused.value) return
    const prompt = composePromptFromEditor()
    positiveDraft.value = prompt
    if (prompt === (selectedShot.value?.positivePrompt || '')) return
    void saveShot({ positivePrompt: prompt })
  }, 80)
}

async function copyPromptRaw(): Promise<void> {
  const text = promptRawPreview.value
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    notify({ title: '已复制提交原文', kind: 'success', toast: '已复制原文' })
  } catch (error: any) {
    notify({ title: '复制失败', message: error?.message || '未知错误', kind: 'error' })
  }
}


function toggleShotCheck(id: number): void {
  const index = selectedShotIds.value.indexOf(Number(id))
  if (index >= 0) selectedShotIds.value.splice(index, 1)
  else selectedShotIds.value.push(Number(id))
}
function clearShotSelection(): void {
  selectedShotIds.value = []
}
function toggleSelectAllVisible(): void {
  if (allVisibleSelected.value) {
    const remove = new Set(visibleShotIds.value)
    selectedShotIds.value = selectedShotIds.value.filter(id => !remove.has(id))
  } else {
    const have = new Set(selectedShotIds.value)
    selectedShotIds.value = [...selectedShotIds.value, ...visibleShotIds.value.filter(id => !have.has(id))]
  }
}
function shotRefLine(row: { id: number; label: string; title: string }): string {
  return `${row.label}${row.title ? `「${row.title}」` : ''}（outlineId=${row.id}）`
}
function startAgentPrompt(prompt: string): boolean {
  const panel = agentPanel.value
  if (!panel) {
    notify({ title: 'Agent 未就绪', message: '对话面板尚未打开，请稍后重试。', kind: 'warning', toast: 'Agent 未就绪' })
    return false
  }
  void panel.startPrompt(prompt).catch((error: any) => {
    batchLaunching.value = false
    regeneratingShotId.value = null
    agentGeneratingShots.value = []
    notify({ title: 'Agent 启动失败', message: error?.message || '未知错误', kind: 'error', toast: '启动失败' })
  })
  return true
}
function openBatchDialog(mode: 'script' | 'video'): void {
  if (!selectedVisibleIds.value.length) {
    notify({ title: '当前筛选内没有已选镜头', message: '请先在当前筛选结果中勾选镜头。', kind: 'warning', toast: '当前没有已选镜头' })
    return
  }
  if (!projectConfigReady.value) {
    notify({ title: '制作配置不完整', message: configIssue.value || '请先在顶栏通道菜单补齐。', kind: 'warning', toast: '制作配置不完整' })
    return
  }
  batchDialog.value = mode
}
function closeBatchDialog(): void {
  if (batchLaunching.value || promptSubmitting.value) return
  batchDialog.value = null
}
async function confirmBatchDialog(): Promise<void> {
  const mode = batchDialog.value
  if (!mode || batchLaunching.value || promptSubmitting.value || promptJobRunning.value) return
  if (!projectConfigReady.value) {
    notify({ title: '制作配置不完整', message: configIssue.value || '请先在顶栏通道菜单补齐。', kind: 'warning', toast: '制作配置不完整' })
    return
  }
  if (mode === 'script') {
    const rows = batchVisibleShots.value
    if (!rows.length) return
    const hidden = batchHiddenCount.value
    const projectId = props.projectId
    promptSubmitting.value = true
    try {
      const result = await api.agentPromptJobSubmit(projectId, rows.map(row => row.id))
      if (projectId !== props.projectId) return
      promptJob.value = { jobId: result.jobId, shotIds: rows.map(row => row.id), mode: 'batch' }
      batchDialog.value = null
      selectedShotIds.value = []
      notify({ title: '已提交分镜剧本生成', message: `将在后台重写 ${rows.length} 镜最终提示词${hidden ? `（另有 ${hidden} 镜不在当前筛选内，未处理）` : ''}${result.queued ? '；当前有任务运行，完成后自动开始' : ''}，写回后可手动补充。`, kind: 'success', surface: 'toast', toast: `已提交 ${rows.length} 镜分镜剧本` })
    } catch (error: any) {
      notify({ title: '提交分镜剧本生成失败', message: error?.message || '未知错误', kind: 'error', toast: '提交失败' })
    } finally {
      promptSubmitting.value = false
    }
    return
  }
  const plan = batchVideoPlan.value
  if (!plan.rows.length) return
  const draw = effectiveDrawCount.value
  const drawLine = draw > 1
    ? `抽卡：每个镜头生成 ${draw} 条候选（同一镜的多条候选可并行提交），全部返回后用 shot_result_add 传 keepExisting=true、adopt=false，同一镜传给同一个 batchId 登记为候选，不要自动采用，等用户选片。`
    : '抽卡已关闭（或默认数量为 1）：每个镜头只生成 1 条，结果用 shot_result_add 默认方式直接采用并自动截取首尾帧，不额外抽卡。'
  const hidden = batchHiddenCount.value
  const prompt = [
    `用户要求重新生成以下已选镜头的分镜视频：`,
    plan.rows.map((row, index) => `${index + 1}. ${shotRefLine(row)}`).join('\n'),
    `按制片流水线阶段 7/8 执行，只处理以上镜头：先按需 project_export + plan-build + video-jobs 取整份参数，再按连续性逐镜提交视频生成任务，等结果回注并登记后再处理下一镜，禁止一次提交多个不同镜头。`,
    drawLine,
    '若管线门禁或素材未就绪，如实报告缺项并跳过，不绕过门禁、不伪造成功。',
    '完成后汇报哪些镜头已登记、哪些失败或跳过，不自动推进到未选中的镜头；其他镜头保持原状。'
  ].join('\n')
  if (!startAgentPrompt(prompt)) return
  batchLaunching.value = true
  batchDialog.value = null
  agentGeneratingShots.value = plan.rows.map(row => row.id)
  selectedShotIds.value = []
  notify({ title: '已提交分镜视频生成', message: `将处理 ${plan.rows.length} 镜${plan.skips.length ? `，跳过 ${plan.skips.length} 镜` : ''}${hidden ? `；另有 ${hidden} 镜不在当前筛选内，未处理` : ''}。`, kind: 'success', toast: `已提交 ${plan.rows.length} 镜分镜视频` })
}
async function restorePrompt(): Promise<void> {
  const shot = selectedShot.value
  if (!shot || restoringPromptShotId.value != null || batchLaunching.value || !(currentStoryShot.value?.promptHistoryCount)) return
  const outlineId = shot.outlineId
  const label = shotLabels.value.get(outlineId) || '镜头'
  restoringPromptShotId.value = outlineId
  try {
    const result: any = await api.aiPromptRestore(props.projectId, outlineId)
    if (result?.outline) outline.value = result.outline
    if (result?.state) storyboardState.value = result.state
    else await loadStoryboardState()
    const restored = outline.value?.shots?.find((item: any) => Number(item.outlineId) === Number(outlineId))?.positivePrompt || ''
    positiveDraft.value = restored
    await nextTick(renderScript)
    const state = storyboardState.value?.shots?.find((item: any) => Number(item.outlineId) === Number(outlineId))
    notify({ title: '已恢复上一版提示词', message: state?.promptState === 'passed' ? `${label}已恢复上一版提示词，该版本已通过审读。` : `${label}已恢复上一版提示词，需要重新审读。`, kind: 'success', toast: '已恢复上一版' })
  } catch (error: any) {
    notify({ title: '恢复上一版失败', message: error?.message || '未知错误', kind: 'error', toast: '恢复失败' })
  } finally {
    restoringPromptShotId.value = null
  }
}
async function approvePrompt(): Promise<void> {
  const shot = selectedShot.value
  if (!shot || approvingPromptShotId.value != null || restoringPromptShotId.value != null || batchLaunching.value) return
  const outlineId = shot.outlineId
  const label = shotLabels.value.get(outlineId) || '镜头'
  const prompt = composePromptFromEditor()
  if (!prompt.trim()) {
    notify({ title: '提示词为空', message: '先写好最终提示词再通过审读。', kind: 'warning', toast: '提示词为空' })
    return
  }
  approvingPromptShotId.value = outlineId
  try {
    positiveDraft.value = prompt
    await saveShot({ positivePrompt: prompt }, true)
    const next = await api.aiPromptApprove(props.projectId, outlineId)
    if (next) storyboardState.value = next
    else await loadStoryboardState()
    notify({ title: '已通过审读', message: `${label}的最终提示词已通过审读，可以提交生成。`, kind: 'success', toast: '已通过审读' })
  } catch (error: any) {
    notify({ title: '通过审读失败', message: error?.message || '未知错误', kind: 'error', toast: '审读失败' })
  } finally {
    approvingPromptShotId.value = null
  }
}
async function regeneratePrompt(): Promise<void> {
  const shot = selectedShot.value
  if (!shot || regeneratingShotId.value != null || approvingPromptShotId.value != null || restoringPromptShotId.value != null || batchLaunching.value || promptSubmitting.value || promptJobRunning.value) return
  if (!projectConfigReady.value) {
    notify({ title: '制作配置不完整', message: configIssue.value || '请先在顶栏通道菜单补齐。', kind: 'warning', toast: '制作配置不完整' })
    return
  }
  const outlineId = shot.outlineId
  const projectId = props.projectId
  const label = shotLabels.value.get(outlineId) || '镜头'
  promptSubmitting.value = true
  try {
    const result = await api.agentPromptJobSubmit(projectId, [outlineId])
    if (projectId !== props.projectId) return
    promptJob.value = { jobId: result.jobId, shotIds: [outlineId], mode: 'single' }
    regeneratingShotId.value = outlineId
    notify({ title: '已提交最终提示词生成', message: `Agent 正在后台重写${label}的最终提示词${result.queued ? '（前面任务结束后自动开始）' : ''}，完成后可在编辑区手动补充。`, kind: 'info', surface: 'toast', toast: 'Agent 生成中' })
  } catch (error: any) {
    notify({ title: '提交最终提示词生成失败', message: error?.message || '未知错误', kind: 'error', toast: '提交失败' })
  } finally {
    promptSubmitting.value = false
  }
}
function candidateLabel(item: any): string {
  if (item.kind !== 'video') return item.platform || '图片'
  const index = activeVideoResults.value.findIndex((row: any) => Number(row.id) === Number(item.id))
  return index >= 0 ? `候选 ${String.fromCharCode(65 + index)}` : '视频'
}
function candidateStale(item: any): boolean {
  if (item.kind !== 'video' || !item.promptHash || !currentStoryShot.value?.promptHash) return false
  return String(item.promptHash) !== String(currentStoryShot.value.promptHash)
}
async function adoptCandidate(item: any): Promise<void> {
  const outlineId = selectedShot.value?.outlineId
  if (outlineId == null || item?.missing || candidateBusyId.value != null) return
  candidateBusyId.value = Number(item.id)
  try {
    const outcome: any = await api.aiShotResultAdopt(props.projectId, outlineId, Number(item.id))
    stageResultId.value = Number(item.id)
    await loadShotResults()
    await refreshFromAgent()
    await loadStoryboardState()
    const warnings = Array.isArray(outcome?.warnings) ? outcome.warnings : []
    notify({
      title: '已采用候选',
      message: warnings.length ? warnings.join('；') : `候选 ${candidateLabel(item)} 已设为当前结果${outcome?.firstRel && outcome?.lastRel ? '，首尾帧已截取' : ''}。`,
      kind: warnings.length ? 'warning' : 'success',
      toast: '已采用'
    })
  } catch (error: any) {
    notify({ title: '采用候选失败', message: error?.message || '未知错误', kind: 'error', toast: '采用失败' })
  } finally {
    candidateBusyId.value = null
  }
}
async function rejectCandidate(item: any): Promise<void> {
  if (!item || item.adopted || candidateBusyId.value != null) return
  const label = candidateLabel(item)
  candidateBusyId.value = Number(item.id)
  try {
    await api.aiShotResultReject(props.projectId, [Number(item.id)], true)
    await loadShotResults()
    await loadStoryboardState()
    notify({ title: '已淘汰候选', message: `候选 ${label} 不再显示。`, kind: 'success', toast: '已淘汰' })
  } catch (error: any) {
    notify({ title: '淘汰候选失败', message: error?.message || '未知错误', kind: 'error', toast: '淘汰失败' })
  } finally {
    candidateBusyId.value = null
  }
}
async function loadStoryboardState(): Promise<void> {
  const projectId = props.projectId
  const epoch = projectEpoch
  const token = ++storyboardSeq
  try {
    const next = await api.aiStoryboardState(projectId)
    if (projectId !== props.projectId || epoch !== projectEpoch || token !== storyboardSeq) return
    storyboardState.value = next || null
  } catch {
    if (projectId === props.projectId && epoch === projectEpoch && token === storyboardSeq) storyboardState.value = null
  }
}

function toggleResult(id: number): void {
  const index = selectedResults.value.indexOf(id)
  if (index >= 0) selectedResults.value.splice(index, 1)
  else selectedResults.value.push(id)
}

async function deleteSelectedResults(): Promise<void> {
  if (!selectedResults.value.length) return
  try {
    const removed = await api.aiShotResultsDelete(props.projectId, [...selectedResults.value])
    await loadShotResults()
    notify({ title: '镜头结果已删除', message: `已删除 ${removed} 个生成结果及其文件`, kind: 'success', toast: `已删除 ${removed} 个` })
  } catch (error: any) {
    notify({ title: '删除镜头结果失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function loadShotResults(): Promise<void> {
  const projectId = props.projectId
  const outlineId = selectedShot.value?.outlineId
  const token = ++shotResultsSeq
  selectedResults.value = []
  selectedShotRefs.value = []
  if (outlineId == null) { shotResults.value = []; return }
  try {
    const rows = await api.aiShotResults(projectId, outlineId)
    if (token !== shotResultsSeq || projectId !== props.projectId || selectedId.value !== outlineId) return
    shotResults.value = rows
    const active = (rows as any[]).filter((row: any) => !row.rejected)
    if (!active.some((row: any) => Number(row.id) === Number(stageResultId.value))) {
      stageResultId.value = active.find((row: any) => row.adopted)?.id ?? null
    }
  } catch {
    if (token === shotResultsSeq && projectId === props.projectId && selectedId.value === outlineId) shotResults.value = []
  }
}

function useShotResult(item: any, target: 'first' | 'last'): void {
  if (!item?.relPath || item.missing) return
  void saveShot(target === 'first' ? { firstRel: item.relPath } : { lastRel: item.relPath })
}

async function loadAudioTracks(): Promise<void> {
  const projectId = props.projectId
  const outlineId = selectedId.value
  const token = ++audioTracksSeq
  if (!outlineId) {
    audioTracks.value = { dialogue: [], ambient: [], music: [], sfx: [] }
    return
  }
  try {
    const rows = await api.aiAudioTracks(projectId, outlineId)
    if (token !== audioTracksSeq || projectId !== props.projectId || selectedId.value !== outlineId) return
    const next: Record<AudioLane, any[]> = { dialogue: [], ambient: [], music: [], sfx: [] }
    for (const row of rows as any[]) {
      const lane = AUDIO_LANES.includes(row.track) ? row.track as AudioLane : 'dialogue'
      next[lane].push(row)
    }
    audioTracks.value = next
  } catch {
    if (token === audioTracksSeq && projectId === props.projectId && selectedId.value === outlineId) {
      audioTracks.value = { dialogue: [], ambient: [], music: [], sfx: [] }
    }
  }
}

async function addAudioTrack(input: string): Promise<void> {
  if (!selectedId.value) return
  const lane: AudioLane = AUDIO_LANES.includes(input as AudioLane) ? input as AudioLane : 'dialogue'
  const projectId = props.projectId
  const outlineId = selectedId.value
  const file = await api.pickAudioFile()
  if (!file) return
  try {
    await api.aiAudioTrackAdd(projectId, outlineId, lane, file)
    if (projectId !== props.projectId || selectedId.value !== outlineId) return
    await loadAudioTracks()
    window.dispatchEvent(new Event('timeline:refresh'))
    notify({ title: `${AUDIO_LANE_LABEL[lane]}已添加`, kind: 'success', toast: '已添加' })
  } catch (error: any) {
    if (projectId === props.projectId) notify({ title: '音频添加失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function removeAudioTrack(lane: AudioLane, id: number): Promise<void> {
  if (!selectedId.value) return
  const projectId = props.projectId
  const outlineId = selectedId.value
  if (playingSoundKey.value === `track-${id}` || playingSoundKey.value?.endsWith(`-${id}`)) stopAudioPlayback()
  try {
    await api.aiAudioTrackRemove(projectId, id)
    if (projectId !== props.projectId || selectedId.value !== outlineId) return
    await loadAudioTracks()
    window.dispatchEvent(new Event('timeline:refresh'))
    notify({ title: '音频片段已删除', kind: 'success', toast: '已删除' })
  } catch (error: any) {
    if (projectId === props.projectId) notify({ title: '音频片段删除失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

function probeAudioDuration(item: any): void {
  const id = Number(item?.id)
  if (!id || !item?.url || audioDurations.value[id] || probingAudioIds.has(id)) return
  probingAudioIds.add(id)
  const probe = new Audio()
  probe.preload = 'metadata'
  const done = (seconds: number) => {
    probingAudioIds.delete(id)
    if (Number.isFinite(seconds) && seconds > 0) audioDurations.value = { ...audioDurations.value, [id]: seconds }
  }
  probe.onloadedmetadata = () => done(Number(probe.duration))
  probe.onerror = () => done(0)
  probe.src = item.url
}

function trackDurationOf(item: any): number {
  return Number(audioDurations.value[Number(item?.id)] || 0) || 0
}

function fmtVoiceTime(seconds: number): string {
  const total = Math.max(0, Math.round(Number(seconds) || 0))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function stopAudioPlayback(): void {
  const el = audioEl.value
  if (el) el.pause()
  audioPlaying.value = false
  playingSoundKey.value = null
  audioCurrentSec.value = 0
  playbackRange.value = null
}

function linePlaying(index: number, voice: any): boolean {
  if (!voice?.item || !audioPlaying.value || !dialogueDraft.value[index]) return false
  return playingSoundKey.value === `line-${dialogueDraft.value[index].id}-${voice.item.id}`
}

function lineRatio(index: number, voice: any): number {
  if (!voice || !linePlaying(index, voice)) return 0
  const span = Math.max(0.05, Number(voice.end) - Number(voice.start))
  return Math.max(0, Math.min(1, (audioCurrentSec.value - voice.start) / span))
}

function lineElapsed(index: number, voice: any): number {
  if (!voice || !linePlaying(index, voice)) return 0
  return Math.max(0, Math.min(Number(voice.end), audioCurrentSec.value) - Number(voice.start))
}

function lineDuration(voice: any): number {
  if (!voice) return 0
  return Math.max(0, Number(voice.end) - Number(voice.start))
}

function lineTimeText(index: number, voice: any): string {
  if (!voice) return '--:--'
  return fmtVoiceTime(linePlaying(index, voice) ? lineElapsed(index, voice) : lineDuration(voice))
}

function trackPlaying(item: any): boolean {
  return audioPlaying.value && playingSoundKey.value === `track-${item.id}`
}

function trackRatio(item: any): number {
  if (!trackPlaying(item)) return 0
  const total = trackDurationOf(item)
  if (total <= 0) return 0
  return Math.max(0, Math.min(1, audioCurrentSec.value / total))
}

function trackTimeText(item: any): string {
  return fmtVoiceTime(trackPlaying(item) ? audioCurrentSec.value : trackDurationOf(item))
}

async function playLineVoice(index: number): Promise<void> {
  const el = audioEl.value
  const voice = dialogueLinesVoice.value[index]
  const line = dialogueDraft.value[index]
  if (!el || !voice?.item?.url || !line) return
  const key = `line-${line.id}-${voice.item.id}`
  if (audioPlaying.value && playingSoundKey.value === key) {
    stopAudioPlayback()
    return
  }
  stopAudioPlayback()
  try {
    if (el.src !== voice.item.url) el.src = voice.item.url
    el.currentTime = Math.max(0, voice.start)
    audioCurrentSec.value = Math.max(0, voice.start)
    playbackRange.value = voice.end > voice.start ? { start: voice.start, end: voice.end } : null
    playingSoundKey.value = key
    audioPlaying.value = true
    await el.play()
  } catch (error: any) {
    stopAudioPlayback()
    notify({ title: '音频播放失败', message: error?.message || '无法播放当前文件', kind: 'error' })
  }
}

function onAudioTime(): void {
  const el = audioEl.value
  if (!el || !audioPlaying.value) return
  audioCurrentSec.value = el.currentTime
  const range = playbackRange.value
  if (range && el.currentTime >= range.end - 0.03) {
    stopAudioPlayback()
    if (el.src) el.currentTime = 0
  }
}

function onAudioEnded(): void {
  stopAudioPlayback()
}

async function playAudioTrack(item: any): Promise<void> {
  const el = audioEl.value
  if (!el || !item?.url) return
  const key = `track-${item.id}`
  if (audioPlaying.value && playingSoundKey.value === key) {
    stopAudioPlayback()
    return
  }
  stopAudioPlayback()
  try {
    if (el.src !== item.url) el.src = item.url
    el.currentTime = 0
    playingSoundKey.value = key
    audioPlaying.value = true
    await el.play()
  } catch (error: any) {
    stopAudioPlayback()
    notify({ title: '音频播放失败', message: error?.message || '无法播放当前文件', kind: 'error' })
  }
}

function trackName(rel: string): string {
  return String(rel || '').split('/').pop() || '音频'
}

function trackDisplayName(item: any): string {
  const raw = String(item?.name || trackName(item?.relPath || '')).trim()
  return raw.replace(/\.(wav|mp3|m4a|ogg|flac|aac|opus|wma|aiff?|mp4|mov|webm)$/i, '') || '音频'
}

function castNameOf(id: string): string {
  return cast.value.find((role: any) => role.id === id)?.name || '已删除角色'
}

async function setAudioTrackCast(item: any, castId: string): Promise<void> {
  if (!selectedId.value) return
  try {
    const rows = await api.aiAudioTrackCast(props.projectId, item.id, castId ? [castId] : [])
    audioTracks.value[item.lane] = rows.filter((row: any) => row.track === item.lane)
    notify({ title: castId ? `台词角色已标为${castNameOf(castId)}` : '台词角色标记已清除', kind: 'success', toast: '已保存' })
  } catch (error: any) {
    notify({ title: '台词角色标记失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

function audioLabel(cue: any): string {
  const kind = String(cue?.kind || '')
  if (kind === 'speech') return '背景人声'
  if (kind === 'music') return '音乐'
  if (kind === 'ambient') return '环境声'
  if (kind === 'effect') return '音效'
  return cue?.label || kind || '声音'
}

function fmtShortMs(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`
}

function descendantShotIds(nodeId: number): number[] {
  const byId = new Map<number, any>(nodes.value.map((node: any) => [node.id, node]))
  const under = (node: any): boolean => {
    let parent = node.parentId ?? null
    const seen = new Set<number>()
    while (parent != null && !seen.has(parent)) {
      if (parent === nodeId) return true
      seen.add(parent)
      parent = byId.get(parent)?.parentId ?? null
    }
    return false
  }
  return nodes.value.filter((node: any) => node.kind === 'shot' && (node.id === nodeId || under(node))).map((node: any) => node.id)
}

async function removalNotice(id: number): Promise<string> {
  const shotIds = descendantShotIds(id)
  if (!shotIds.length) return ''
  try {
    const counts = await api.aiShotResultCounts(props.projectId)
    const total = shotIds.reduce((sum, shotId) => sum + (Number(counts?.[String(shotId)]) || 0), 0)
    return total ? `，名下 ${total} 个镜头结果会一并移除` : ''
  } catch {
    return ''
  }
}

async function deleteOutlineNode(id: number, label: string): Promise<void> {
  if (pendingRemoveNode.value !== id) {
    pendingRemoveNode.value = id
    const extra = await removalNotice(id)
    notify({ title: `再次确认删除${label}`, kind: 'warning', toast: `再点一次确认删除${extra}` })
    return
  }
  try {
    outline.value = await api.aiOutlineApply(props.projectId, { removeNodeIds: [id] })
    pendingRemoveNode.value = null
    if (selectedId.value != null && !outline.value?.shots?.some((shot: any) => shot.outlineId === selectedId.value)) {
      selectedId.value = outline.value?.shots?.[0]?.outlineId ?? null
    }
    notify({ title: `${label}已删除`, kind: 'success', toast: `已删除${label}` })
    syncDrafts()
  } catch (error: any) {
    notify({ title: `删除${label}失败`, message: error?.message || '未知错误', kind: 'error' })
  }
}

async function removeSelection(): Promise<void> {
  const shot = selectedShot.value
  if (shot) await deleteOutlineNode(shot.outlineId, '镜头')
}

function onWorkspaceKey(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null
  if (assemblyOpen.value || seriesOpen.value) return
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 't') {
    event.preventDefault()
    openAssembly()
    return
  }
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    if (target?.closest('input, textarea, select, [contenteditable="true"], .mask')) return
    event.preventDefault()
    railSearch.value?.focus()
    return
  }
  if (event.key !== 'Delete' || !selectedShot.value) return
  if (target?.closest('input, textarea, select, [contenteditable="true"], .mask')) return
  event.preventDefault()
  void removeSelection()
}


async function addSources(): Promise<void> {
  if (!sourceSelected.value.length) return
  try {
    const ids = sourceSelected.value.slice()
    await api.aiAddAssets(props.projectId, ids)
    outline.value = await api.aiOutline(props.projectId)
    if (selectedId.value == null) selectedId.value = outline.value?.shots?.[0]?.outlineId ?? null
    syncDrafts()
    addOpen.value = false
    sourceSelected.value = []
    notify({ title: '素材已加入项目', kind: 'success', toast: '已加入' })
  } catch (error: any) {
    notify({ title: '添加素材失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function addCast(): Promise<void> {
  if (!castName.value.trim()) return
  try {
    await api.aiCastAdd(props.projectId, {
      castId: `manual-${Date.now()}`,
      name: castName.value.trim(),
      description: castDesc.value.trim() || null
    })
    outline.value = await api.aiOutline(props.projectId)
    castName.value = ''
    castDesc.value = ''
    notify({ title: '角色已新增', kind: 'success', toast: '已新增' })
  } catch (error: any) {
    notify({ title: '新增角色失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function removeCast(role: any): Promise<void> {
  if (isSyncedScene(role)) {
    notify({ title: '场景角色随大纲自动管理', message: '请在大纲中删除对应场次；场景角色不需要单独删除。', kind: 'warning', toast: '请删除场次' })
    return
  }
  try {
    if (removePending.value !== role.id) {
      const usage = await api.aiCastUsage(props.projectId, role.id)
      if (usage.shotRefs.length) {
        removePending.value = role.id
        notify({ title: '角色仍被引用', message: `${usage.shotRefs.length} 个镜头引用该角色；再次点击删除会解除引用`, kind: 'warning', toast: '再点一次确认' })
        return
      }
    }
    const next = await api.aiCastRemove(props.projectId, role.id, true)
    outline.value = next
    removePending.value = null
    if (selectedCastId.value === role.id) {
      selectedCastId.value = next?.cast?.[0]?.id ?? null
      syncCastDraft()
    }
    notify({ title: '角色已删除', kind: 'success', toast: '已删除' })
  } catch (error: any) {
    notify({ title: '删除角色失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function exportPack(): Promise<void> {
  if (exporting.value) return
  exporting.value = true
  try {
    const result = await api.aiPack(props.projectId)
    if (result) notify({ title: '素材包已导出', message: `${result.fileCount} 个文件`, kind: 'success', toast: '已导出' })
    exportOpen.value = false
  } catch (error: any) {
    notify({ title: '导出失败', message: error?.message || '未知错误', kind: 'error' })
  } finally {
    exporting.value = false
  }
}

function sourceKindLabel(kind: string): string {
  return kind === 'image' ? '图片' : kind === 'text' ? '文字' : String(kind || '素材')
}

async function openAdd(): Promise<void> {
  addOpen.value = true
  try { sources.value = await api.aiSources() } catch {}
}

function toggleSource(id: number): void {
  const index = sourceSelected.value.indexOf(id)
  if (index >= 0) sourceSelected.value.splice(index, 1)
  else sourceSelected.value.push(id)
}

function trackResizer(event: PointerEvent): void {
  const el = event.currentTarget as HTMLElement | null
  if (!el) return
  const rect = el.getBoundingClientRect()
  el.style.setProperty('--resizer-y', `${event.clientY - rect.top}px`)
}

function setResizerGlow(event: PointerEvent, on: boolean): void {
  const el = event.currentTarget as HTMLElement | null
  if (!el) return
  if (on) {
    const rect = el.getBoundingClientRect()
    el.style.setProperty('--resizer-y', `${event.clientY - rect.top}px`)
    el.classList.add('glow')
  } else {
    el.classList.remove('glow')
    el.style.removeProperty('--resizer-y')
  }
}

function clearResizer(event: PointerEvent): void {
  setResizerGlow(event, false)
}

function startResize(side: 'rail' | 'agent', event: PointerEvent): void {
  event.preventDefault()
  const startX = event.clientX
  const startWidth = side === 'rail' ? railWidth.value : agentWidth.value
  const target = event.currentTarget as HTMLElement
  target.classList.add('resizing')
  const onMove = (ev: PointerEvent) => {
    const rect = target.getBoundingClientRect()
    target.style.setProperty('--resizer-y', `${ev.clientY - rect.top}px`)
    const dx = ev.clientX - startX
    const next = side === 'rail' ? startWidth + dx : startWidth - dx
    const width = Math.max(side === 'rail' ? 240 : 360, Math.min(side === 'rail' ? 420 : 640, next))
    if (side === 'rail') railWidth.value = width; else agentWidth.value = width
  }
  const onUp = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    target.classList.remove('resizing')
    document.body.classList.remove('ai-resizing')
  }
  document.body.classList.add('ai-resizing')
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}

function resetResize(side: 'rail' | 'agent'): void {
  if (side === 'rail') railWidth.value = defaultRailWidth(); else agentWidth.value = defaultAgentWidth()
}

let offAgentEvents: (() => void) | null = null

async function refreshFromAgent(): Promise<void> {
  const projectId = props.projectId
  const epoch = projectEpoch
  const token = ++outlineSeq
  try {
    const next = await api.aiOutline(projectId)
    if (projectId !== props.projectId || epoch !== projectEpoch || token !== outlineSeq) return
    outline.value = next
    if (selectedId.value == null || !next?.shots?.some((shot: any) => shot.outlineId === selectedId.value)) {
      selectedId.value = next?.shots?.[0]?.outlineId ?? next?.nodes?.find((node: any) => node.kind === 'shot')?.id ?? null
    }
    const existingShotIds = new Set((next?.shots || []).map((shot: any) => Number(shot.outlineId)))
    if (selectedShotIds.value.some(id => !existingShotIds.has(Number(id)))) selectedShotIds.value = selectedShotIds.value.filter(id => existingShotIds.has(Number(id)))
    const active = document.activeElement as HTMLElement | null
    const editingRight = !!active && (active.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) && !!active.closest('.ai-ow-center')
    if (!editingRight) syncDrafts()
    void loadAudioTracks()
    void loadShotResults()
    void loadStoryboardState()
    void loadProjectConfig()
  } catch {}
}

let agentRefreshTimer: ReturnType<typeof setTimeout> | null = null
function scheduleRefreshFromAgent(): void {
  if (agentRefreshTimer) clearTimeout(agentRefreshTimer)
  agentRefreshTimer = setTimeout(() => { agentRefreshTimer = null; void refreshFromAgent() }, 140)
}

onMounted(() => {
  fitPanelWidths()
  window.addEventListener('resize', fitPanelWidths)
  document.addEventListener('keydown', onLightboxKey, true)
  void load()
  const pendingMix = (window as any).__mixOpenRequest
  if (pendingMix) onMixOpenEvent(new CustomEvent('mix:open', { detail: pendingMix }))
  window.addEventListener('keydown', onWorkspaceKey)
  window.addEventListener('mix:open', onMixOpenEvent as EventListener)
  offAgentEvents = api.onAgentEvent?.((event: any) => {
    if (event?.projectId !== props.projectId) return
    if (event.type === 'project_config_changed') {
      void loadProjectConfig()
      scheduleRefreshFromAgent()
      return
    }
    if (event.type === 'approval' && event.call) {
      canvasTab.value = 'chat'
      return
    }
    if (event.type === 'prompt_job_done' || event.type === 'prompt_job_failed') {
      const job = promptJob.value
      if (!job || String(event.jobId) !== job.jobId) return
      promptJob.value = null
      regeneratingShotId.value = null
      scheduleRefreshFromAgent()
      if (event.type === 'prompt_job_done') {
        const count = Math.max(0, Number(event.changedCount) || 0)
        notify({
          title: '最终提示词已生成',
          message: count > 0 ? `已更新 ${count} 镜的最终提示词，可在编辑区查看或手动补充。` : 'Agent 已完成，但没有镜头的提示词发生变化；请查看对应会话。',
          kind: count > 0 ? 'success' : 'warning',
          surface: 'toast',
          toast: count > 0 ? `已更新 ${count} 镜提示词` : '提示词无变化'
        })
      } else {
        notify({ title: '最终提示词生成失败', message: String(event.error || '未知错误'), kind: 'error', toast: '生成失败' })
      }
      return
    }
    if (event.type === 'project_changed' || event.type === 'tool_result' || event.type === 'done') scheduleRefreshFromAgent()
    if (['done', 'incomplete', 'cancelled', 'turn_paused', 'error'].includes(String(event.type))) {
      if (agentGeneratingShots.value.length || batchLaunching.value) {
        agentGeneratingShots.value = []
        batchLaunching.value = false
        scheduleRefreshFromAgent()
      }
    }
  }) || null
})
onUnmounted(() => {
  if (agentRefreshTimer) clearTimeout(agentRefreshTimer)
  offAgentEvents?.()
  document.removeEventListener('keydown', onLightboxKey, true)
  window.removeEventListener('resize', fitPanelWidths)
  window.removeEventListener('keydown', onWorkspaceKey)
  window.removeEventListener('mix:open', onMixOpenEvent as EventListener)
})
watch(() => props.projectId, () => {
  projectEpoch += 1
  outlineSeq += 1
  shotResultsSeq += 1
  storyboardSeq += 1
  audioTracksSeq += 1
  mixFocusClipId.value = null
  storyboardState.value = null
  selectedShotIds.value = []
  resetStageFilter()
  batchDialog.value = null
  batchLaunching.value = false
  regeneratingShotId.value = null
  approvingPromptShotId.value = null
  restoringPromptShotId.value = null
  agentGeneratingShots.value = []
  candidateBusyId.value = null
  projectConfigSeq += 1
  projectConfig.value = null
  promptJob.value = null
  promptSubmitting.value = false
})
watch(() => props.projectId, load)
watch(() => [state.settings.agent?.models, state.settings.agent?.activeModelId, state.settings.media, state.settings.mediaChannels, state.settings.platforms], () => { void loadProjectConfig() }, { deep: true })
watch(projectConfig, () => { void nextTick(renderScript) })
watch(selectedCastId, () => { removePending.value = null; selectedCastRefs.value = []; syncCastDraft(); castVoiceDraft.value = castVoiceFrom(selectedCast.value?.voiceSpec); stopAudioPlayback() })
watch(selectedId, () => {
  pendingRemoveNode.value = null
  stopAudioPlayback()
  void loadAudioTracks()
  void loadShotResults()
})
</script>

<template>
  <div class="ai-ow ai-workspace" :style="{ '--ow-rail': railWidth + 'px', '--ow-agent': (sideOpen ? agentWidth : 40) + 'px' }">
    <header class="ai-ow-head ai-ws-head">
      <div class="ai-ow-title-row">
        <UiMenu :items="switcherItems" align="start" content-class="ai-ow-switcher" @select="onSwitcher">
          <template #trigger>
            <button class="ai-ow-workbench" title="打开项目">
              <div class="ai-ow-title"><b>{{ project?.name || '制片工作台' }}</b></div>
              <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" /></svg>
            </button>
          </template>
        </UiMenu>
        <AiProjectConfigMenu :project-id="projectId" :config="projectConfig" @update:config="onHeaderConfigUpdated" />
        <div class="ai-ow-actions ai-ws-actions">
          <button class="mini icon-only" :class="{ on: seriesOpen }" title="系列详情" aria-label="打开当前系列详情" @click="assemblyOpen = false; seriesFocus = true; seriesOpen = true">
            <svg viewBox="0 0 24 24"><path d="M12 3 3 8l9 5 9-5-9-5z"/><path d="M3 12l9 5 9-5"/><path d="M3 16l9 5 9-5"/></svg><span class="sr-only">系列详情</span>
          </button>
          <button class="mini icon-only" :class="{ on: assemblyOpen }" title="成片工作台（Ctrl+Shift+T）" aria-label="成片工作台" @click="seriesOpen = false; openAssembly()">
            <svg viewBox="0 0 24 24"><path d="M6 4.5h12a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 17V7A2.5 2.5 0 0 1 6 4.5z"/><path d="M8 4.5v15M16 4.5v15M3.5 9h4.5M3.5 15h4.5M16 9h4.5M16 15h4.5"/></svg><span class="sr-only">成片工作台</span>
          </button>
          <button class="mini icon-only" title="项目设置" aria-label="项目设置" @click="settingsOpen = true">
            <svg viewBox="0 0 24 24"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.2"/><circle cx="15" cy="17" r="2.2"/></svg><span class="sr-only">项目设置</span>
          </button>
          <button class="mini icon-only" :class="{ on: scriptOpen }" title="项目剧本" aria-label="项目剧本" @click="scriptOpen = true">
            <svg viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6z"/><path d="M15 3v5h5"/><path d="M9 12h6M9 16h6"/></svg><span class="sr-only">项目剧本</span>
          </button>
          <button class="mini icon-only" title="导出素材包" aria-label="导出素材包" @click="exportOpen = true">
            <svg viewBox="0 0 24 24"><path d="M12 4v12M7 11l5 5 5-5"/><path d="M5 20h14"/></svg><span class="sr-only">导出素材包</span>
          </button>
          <button class="mini icon-only" title="关闭当前制片" aria-label="关闭当前制片" @click="emit('back')">
            <svg viewBox="0 0 24 24"><path d="M14 4h5v16h-5"/><path d="M4 12h10M10 8l4 4-4 4"/></svg><span class="sr-only">关闭当前制片</span>
          </button>
        </div>
      </div>
    </header>

    <div class="ai-ow-main" :class="{ 'side-collapsed': !sideOpen }">
      <aside class="ai-ow-rail">
        <UiTabSeg class="ow-tabs" role="tablist" aria-label="制片侧栏">
          <button role="tab" :aria-selected="railTab === 'outline'" class="ow-tab" :class="{ on: railTab === 'outline' }" @click="setRailTab('outline')">剧集与镜头</button>
          <button role="tab" :aria-selected="railTab === 'cast'" class="ow-tab" :class="{ on: railTab === 'cast' }" @click="setRailTab('cast')">角色</button>
        </UiTabSeg>
        <label class="ow-filter ui-shell">
          <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.6" /><path d="M10.5 10.5 14 14" /></svg>
          <input ref="railSearch" v-model="railQuery" placeholder="筛选镜头或角色" />
          <span class="kbd">/</span>
        </label>
        <template v-if="railTab === 'outline'">
        <div class="ow-batch-top">
          <button class="ow-row-check" :class="{ on: allVisibleSelected, partial: someVisibleSelected }" role="checkbox" :aria-checked="allVisibleSelected" title="全选当前筛选结果" @click="toggleSelectAllVisible"></button>
          <span>已选 <b>{{ selectedShotIds.length }}</b> 镜{{ selectedShotIds.length && !selectedVisibleIds.length ? '（不在当前筛选内）' : '' }}</span>
          <button class="ow-link-btn" @click="toggleSelectAllVisible">{{ allVisibleSelected ? '取消全选' : '全选当前' }}</button>
        </div>
        <div class="ow-stage-filters">
          <div class="ow-stage-row">
            <UiTabSeg class="ow-stage-seg" role="tablist" aria-label="镜头状态分组">
              <button v-for="group in visibleStageGroups" :key="group.key" role="tab" :aria-selected="activeStageGroup === group.key" :class="{ on: activeStageGroup === group.key }" @click="pickStageGroup(group.key)"><span>{{ group.label }}</span><em>{{ stageGroupCounts[group.key] }}</em></button>
            </UiTabSeg>
            <UiPopover :open="stagePopOpen" anchored side="bottom" align="end" :side-offset="4" @update:open="value => stagePopOpen = value">
              <template #anchor>
                <button class="ow-stage-detail-btn" :class="{ active: !!stageDetailMeta }" :title="stageDetailMeta ? `按状态细分 · 当前：${stageDetailMeta.short}` : '按状态细分'" :aria-label="stageDetailMeta ? `按状态细分，当前${stageDetailMeta.short}` : '按状态细分'" :aria-expanded="stagePopOpen" @pointerdown="onStageAnchorDown" @click="toggleStagePopover">
                  <span v-if="stageDetailMeta" class="shot-dot" :class="stageDetailMeta.tone"></span>
                  <svg v-else viewBox="0 0 16 16" aria-hidden="true"><path d="M2.2 3.2h11.6L9.8 8.1v4.4l-3.6-1.7V8.1L2.2 3.2Z" /></svg>
                </button>
              </template>
              <div class="ow-status-menu">
                <div class="ow-status-menu-head">
                  <b>按状态筛选</b>
                  <button v-if="stageDetailMeta" class="ow-link-btn" @click="clearStageDetail">清除细分</button>
                </div>
                <div v-for="sec in SHOT_STAGE_DETAIL_GROUPS" :key="sec.key" class="ow-status-sec">
                  <div v-if="sec.stages.length > 1" class="ow-status-sec-head"><span>{{ sec.label }}</span><em>{{ stageGroupCounts[sec.key] }}</em></div>
                  <button v-for="key in sec.stages" :key="key" class="ow-status-item" :class="{ on: stageDetail === key }" :disabled="!stageCounts[key]" @click="pickStageDetail(key)">
                    <span class="shot-dot" :class="SHOT_STAGE_META[key].tone"></span><span>{{ SHOT_STAGE_META[key].short }}</span><em>{{ stageCounts[key] }}</em><span v-if="stageDetail === key" class="ow-status-check">✓</span>
                  </button>
                </div>
              </div>
            </UiPopover>
          </div>
          <div v-if="stageDetailMeta" class="ow-stage-chip-row">
            <span class="ow-stage-chip"><span class="shot-dot" :class="stageDetailMeta.tone"></span><span>{{ stageDetailMeta.short }}</span><button title="清除细分" aria-label="清除细分" @click="clearStageDetail"><UiIcon name="close" :size="10" /></button></span>
          </div>
        </div>
        <div class="ai-ow-tree">
          <div v-for="group in treeVisible" :key="group.episode.id" class="ai-ow-episode">
            <div class="ai-ow-episode-head" :class="{ on: episodeContainsSelected(group), over: dragOverNodeId === group.episode.id }" draggable="true" @dragstart.stop="startNodeDrag(group.episode)" @dragover.prevent.stop="dragOverNodeId = group.episode.id" @dragleave="dragOverNodeId = dragOverNodeId === group.episode.id ? null : dragOverNodeId" @drop.prevent.stop="dropNode(group.episode)" @dragend="draggingNodeId = null; dragOverNodeId = null" @click="toggleFold(group.episode.id)">
              <span class="ow-shot-grip" title="拖动排序">⋮</span><span class="fold">{{ folded[group.episode.id] ? '▸' : '▾' }}</span>
              <img v-if="assetThumb(group.episode)" class="ow-ep-thumb" :src="assetThumb(group.episode) || undefined" alt="" />
              <span v-else class="ow-ep-fallback">集</span>
              <div class="ow-ep-main"><b>{{ episodeLabels.get(group.episode.id) || '剧集' }}</b><span>{{ episodeShotCount(group) }} 个镜头</span></div>
              <button class="ow-node-delete" :class="{ pending: pendingRemoveNode === group.episode.id }" title="删除剧集" aria-label="删除剧集" @click.stop="deleteOutlineNode(group.episode.id, '剧集')"><UiIcon name="delete" /></button>
            </div>
            <template v-if="!folded[group.episode.id]">
              <div v-for="scene in group.scenes" :key="scene.scene.id" class="ai-ow-scene">
                <div class="ai-ow-scene-head" :class="{ on: sceneContainsSelected(scene), over: dragOverNodeId === scene.scene.id }" draggable="true" @dragstart.stop="startNodeDrag(scene.scene)" @dragover.prevent.stop="dragOverNodeId = scene.scene.id" @dragleave="dragOverNodeId = dragOverNodeId === scene.scene.id ? null : dragOverNodeId" @drop.prevent.stop="dropNode(scene.scene)" @dragend="draggingNodeId = null; dragOverNodeId = null" @click="toggleFold(scene.scene.id)">
                  <span class="ow-shot-grip" title="拖动排序">⋮</span><span class="fold">{{ folded[scene.scene.id] ? '▸' : '▾' }}</span>
                  <span class="ow-scene-label">{{ sceneLabels.get(scene.scene.id) || '场' }}</span>
                  <button class="ow-node-delete" :class="{ pending: pendingRemoveNode === scene.scene.id }" title="删除场次" aria-label="删除场次" @click.stop="deleteOutlineNode(scene.scene.id, '场次')"><UiIcon name="delete" /></button>
                </div>
                <template v-if="!folded[scene.scene.id]">
                  <div class="ow-shot-list">
                  <div v-for="node in scene.shots" :key="node.id" class="ai-ow-shot ai-shot-item" :data-outline-id="node.id" :class="{ on: selectedId === node.id }" @click="selectNode(node.id, 'shot')">
                    <button class="ow-row-check" :class="{ on: selectedShotIds.includes(Number(node.id)) }" role="checkbox" :aria-checked="selectedShotIds.includes(Number(node.id))" title="选择镜头" @click.stop="toggleShotCheck(node.id)"></button>
                    <span class="ow-shot-thumbs"><img v-if="shotOf(node.id)?.firstUrl" :src="shotOf(node.id).firstUrl" alt="" /><span v-else class="ow-shot-thumb-empty"></span></span>
                    <span class="ow-shot-main">
                      <span class="ow-shot-line"><b>{{ shotLabels.get(node.id) || '镜头' }}</b></span>
                      <em class="ow-shot-status"><span class="shot-dot" :class="shotStageMeta(node.id).tone"></span><span>{{ shotStageMeta(node.id).label }}</span></em>
                    </span>
                    <span class="ow-shot-state">
                      <span class="ow-shot-meta">
                        <span class="ow-shot-duration" :class="{ hide: pendingRemoveNode === node.id }">{{ shotDuration(node.id) }}</span>
                        <button class="ow-node-delete" :class="{ pending: pendingRemoveNode === node.id }" title="删除镜头" aria-label="删除镜头" @click.stop="deleteOutlineNode(node.id, '镜头')"><UiIcon name="delete" /></button>
                      </span>
                    </span>
                  </div>
                  <button class="ow-shot-add-card" @click.stop="addPlannedShot(scene.scene.id)"><span>＋</span><b>新增镜头</b></button>
                  </div>
                </template>
              </div>
              <button class="ow-scene-add-card" @click.stop="addScene(group.episode.id)"><span>＋</span><b>新增场次</b></button>
            </template>
          </div>
          <button class="ow-ep-add-card" @click="addEpisode"><span>＋</span><b>新增剧集</b></button>
          
          <div v-if="!treeVisible.length && !loading" class="ai-ow-empty">{{ railQ || stageFilterActive ? '没有符合筛选条件的镜头' : '项目还没有大纲' }}</div>
        </div>
        <div class="ow-batch-dock">
          <div class="ow-batch-dock-head">
            <b>分镜</b>
            <span v-if="selectedShotIds.length">已选 {{ selectedShotIds.length }} 镜<template v-if="selectedVisibleIds.length !== selectedShotIds.length"> · 当前可见 {{ selectedVisibleIds.length }}</template></span>
            <button v-if="selectedShotIds.length" class="ow-link-btn" @click="clearShotSelection">清空</button>
          </div>
          <div class="ow-batch-actions">
            <button class="mini" :disabled="!selectedShotIds.length || batchLaunching || promptSubmitting || promptJobRunning || !projectConfigReady" :title="!projectConfigReady ? configIssue : '按已选镜头重新生成最终提示词'" @click="openBatchDialog('script')">分镜剧本</button>
            <button class="mini primary" :disabled="!selectedShotIds.length || batchLaunching || promptSubmitting || promptJobRunning || !projectConfigReady" :title="!projectConfigReady ? configIssue : '按已选镜头生成视频'" @click="openBatchDialog('video')">分镜视频</button>
          </div>
        </div>
        </template>
        <template v-else>
          <div class="ow-cast-filters">
            <button v-for="item in castFilterItems" :key="item.key" class="ow-cast-filter" :class="{ on: castCategory === item.key }" @click="castCategory = item.key">{{ item.label }} <span>{{ castCounts[item.key] }}</span></button>
          </div>
          <div class="ow-cast-rail-list">
            <template v-for="role in castVisible" :key="role.id">
              <UiContextMenu :items="castContextItems(role)" @select="key => onCastMenu(role, key)">
                <div class="ow-cast-rail-row" :class="{ on: selectedCastId === role.id }">
                  <button class="ow-cast-rail-item" :class="{ on: selectedCastId === role.id }" @click="selectCast(role)">
                    <span class="ow-cast-rail-thumb">
                      <img v-if="role.refs?.[0]?.url" :src="role.refs?.[0]?.url" alt="" />
                      <span v-else class="ow-cast-avatar">{{ (role.name || '未命名角色').slice(0, 1) }}</span>
                    </span>
                    <span class="ow-cast-rail-main">
                      <b>{{ role.name || '未命名角色' }}</b>
                      <small>{{ role.kind === 'scene' ? '场景' : castCategoryOf(role) === 'prop' ? '道具' : '人物' }}<template v-if="role.description"> · {{ role.description }}</template></small>
                    </span>
                    <span class="ow-cast-map-dot" :class="{ on: (role.refs || []).length > 0 }" :title="(role.refs || []).length ? '已添加参考图' : '未添加参考图'"></span>
                  </button>
                  <button v-if="!isSyncedScene(role)" class="ow-cast-delete" :class="{ pending: removePending === role.id }" title="删除角色" aria-label="删除角色" @click.stop="removeCast(role)"><UiIcon name="delete" /></button>
                </div>
              </UiContextMenu>
            </template>
            <button class="ow-cast-add-card" @click="openNewCast"><span>＋</span><b>新增角色</b></button>
            <div v-if="!castVisible.length && !loading" class="ai-ow-empty">{{ railQ ? '没有匹配的角色' : '暂无' + (castCategory === 'all' ? '角色' : castCategory === 'scene' ? '场景' : castCategory === 'prop' ? '道具' : '人物角色') }}</div>
          </div>
        </template>
      </aside>
      <div class="ai-resizer rail-resizer" @pointerdown="startResize('rail', $event)" @pointerenter="setResizerGlow($event, true)" @pointermove="trackResizer" @pointerleave="clearResizer" @dblclick="resetResize('rail')"></div>

      <section class="ai-ow-canvas">
        <div class="ow-canvas-body">
          <div v-if="railTab === 'outline'" class="ow-canvas-top">
            <div class="ow-floatbar">
              <div class="ow-fb-title">
                <span v-if="selectedShot" class="id">{{ shotCode }}</span>
                <b>{{ selectedShotNode?.title || (selectedShot ? shotLabels.get(selectedShot.outlineId) : '镜头') }}</b>
                <span v-if="selectedShot" class="ow-badge" :class="shotTone(selectedShot.outlineId).tone">{{ shotTone(selectedShot.outlineId).text }}</span>
              </div>
              <UiTabSeg class="ow-fb-seg" role="tablist" aria-label="画布视图">
                <button class="ow-fb-seg-btn" role="tab" :aria-selected="canvasTab === 'shot'" :class="{ on: canvasTab === 'shot' }" @click="canvasTab = 'shot'">镜头</button>
                <button class="ow-fb-seg-btn" role="tab" :aria-selected="canvasTab === 'chat'" :class="{ on: canvasTab === 'chat' }" @click="canvasTab = 'chat'">对话</button>
              </UiTabSeg>
              <div class="ow-fb-actions">
                <button class="mini icon-only" title="下一镜" aria-label="下一镜" :disabled="sceneShotIndex < 0 || sceneShotIndex >= sceneShots.length - 1" @click="stepShot(1)"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.2 3.6 10.6 8l-4.4 4.4" /></svg></button>
              </div>
            </div>
          </div>

          <div v-show="railTab === 'outline' && canvasTab === 'shot'" class="ow-shot-wrap">
            <div class="ow-shot-scroll">
            <div v-if="!selectedShot" class="ai-ow-empty ai-ws-empty"><b>这个项目还没有镜头</b><span>项目可以先建后补素材；加入图片后会自动生成对应镜头。</span><div class="ow-empty-actions"><button class="btn primary" @click="openAdd">添加素材</button><button class="btn" @click="emit('back')">关闭当前制片</button></div></div>
            <template v-else>
              <section class="ow-stage">
                <HoverVideo v-if="stageVideoUrl" :key="stageResult?.id" class="ow-stage-video" :src="stageVideoUrl" />
                <img v-else-if="stageImageUrl" :src="stageImageUrl" alt="" @click="previewFrame(stageImageUrl, selectedShotNode?.title || canvasTitle)" />
                <div v-else class="ow-stage-empty"><b>{{ stageResult ? 'GPU 任务运行中，视频预览暂停' : '还没有画面' }}</b><span v-if="!stageResult">可先看首尾帧预览，或用 Agent 生成视频</span></div>
                <div class="ow-stage-safe"></div>
                <div class="ow-stage-hud">
                  <span class="dot" :class="shotTone(selectedShot.outlineId).tone"></span>
                  <span v-if="stageResult">{{ stageResult.kind === 'video' ? `${candidateLabel(stageResult)} / 共 ${activeVideoResults.length} 条` : (stageResult.platform || '图片') }}</span>
                  <span v-else>帧预览</span>
                  <span>·</span><span>{{ frameSize().width }}×{{ frameSize().height }}</span>
                </div>
              </section>
              <div v-if="stageResults.length > 1" class="ow-stage-foot">
                <div class="right">
                  <button class="mini icon-only" title="上一个结果" aria-label="上一个结果" :disabled="stageTake <= 1" @click="stepStageResult(-1)"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.8 3.6 5.4 8l4.4 4.4" /></svg></button>
                  <button class="mini icon-only" title="下一个结果" aria-label="下一个结果" :disabled="stageTake >= stageResults.length" @click="stepStageResult(1)"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.2 3.6 10.6 8l4.4 4.4" /></svg></button>
                </div>
              </div>

              <div class="ow-under">
                <section class="ow-card">
                  <div class="ow-card-head">
                    <b>最终提示词</b>
                    <span class="ow-prompt-status" :class="currentPromptState">{{ PROMPT_STATE_LABEL[currentPromptState] }}</span>
                    <div class="ow-card-actions">
                      <button class="mini ow-restore-btn" :disabled="!currentStoryShot?.promptHistoryCount || restoringPromptShotId === selectedShot.outlineId || approvingPromptShotId === selectedShot.outlineId || regeneratingShotId === selectedShot.outlineId || batchLaunching || promptSubmitting || promptJobRunning" title="恢复到上一版已保存的提示词" @mousedown.prevent @click="restorePrompt">
                        <span v-if="restoringPromptShotId === selectedShot.outlineId" class="ow-spinner"></span>{{ restoringPromptShotId === selectedShot.outlineId ? '恢复中…' : '恢复上一版' }}
                      </button>
                      <button class="mini ow-regen-btn" :disabled="regeneratingShotId === selectedShot.outlineId || approvingPromptShotId === selectedShot.outlineId || restoringPromptShotId === selectedShot.outlineId || batchLaunching || promptSubmitting || promptJobRunning || !projectConfigReady" :title="regeneratingShotId === selectedShot.outlineId ? '正在按本项目制作配置重写最终提示词' : (!projectConfigReady ? configIssue : '按本项目制作配置重新生成该镜最终提示词')" @click="regeneratePrompt">
                        <span v-if="regeneratingShotId === selectedShot.outlineId" class="ow-spinner"></span>{{ regeneratingShotId === selectedShot.outlineId ? 'Agent 生成中…' : 'Agent 重新生成' }}
                      </button>
                      <button v-if="currentPromptState !== 'passed'" class="mini primary ow-approve-btn" :disabled="approvingPromptShotId === selectedShot.outlineId || regeneratingShotId === selectedShot.outlineId || restoringPromptShotId === selectedShot.outlineId || batchLaunching || promptSubmitting || promptJobRunning" @click="approvePrompt">
                        <span v-if="approvingPromptShotId === selectedShot.outlineId" class="ow-spinner"></span>{{ approvingPromptShotId === selectedShot.outlineId ? '审读中…' : '保存并通过审读' }}
                      </button>
                    </div>
                  </div>
                  <div v-if="projectConfig && !projectConfigReady" class="ow-prompt-warn">{{ configIssue }}</div>
                  <div class="ow-prompt-grid single">
                    <div class="ow-prompt">
                      <div ref="scriptEditor" class="ow-script-editor" :class="{ focused: scriptFocused }" @focusin="onScriptFocusIn" @focusout="onScriptFocusOut" @copy="onScriptCopy">
                        <div class="ow-prompt-section-text" contenteditable="true" spellcheck="false" role="textbox" aria-multiline="true" aria-label="最终提示词" data-placeholder="描述画面、环境声与配乐；输入 / 插入场景、人物、道具或台词标签…" @input="onScriptInput" @blur="onScriptBlur" @keydown="onScriptEditorKeydown" @paste="onScriptPaste" />
                      </div>
                      <UiPopover :open="!!refPalette" anchored side="top" align="start" :side-offset="6" content-class="ow-ref-palette" @update:open="value => { if (!value) closeRefPalette() }">
                        <template #anchor><span class="ow-ref-anchor" :style="{ left: `${refAnchorPos.left}px`, top: `${refAnchorPos.top}px` }" aria-hidden="true" /></template>
                        <div class="ow-ref-palette-head">
                          <input ref="refSearch" :value="refPalette?.query || ''" placeholder="搜索场景、人物、道具或台词" @input="onRefPaletteInput" @keydown="onScriptRefKeydown" @vue:mounted="focusRefPaletteSearch" />
                        </div>
                        <div class="ow-ref-tabs">
                          <button v-for="tab in refGroupTabs" :key="tab.key" type="button" class="ow-ref-tab" :class="{ active: refGroup === tab.key }" @mousedown.prevent="selectRefGroup(tab.key)">{{ tab.label }}<span>{{ tab.count }}</span></button>
                        </div>
                        <div class="ow-ref-palette-list">
                          <template v-for="group in refGroups" :key="group.label">
                            <div class="ow-ref-group">{{ group.label }}</div>
                            <button v-for="entry in group.items" :key="entry.option.group + entry.option.id" :class="{ on: entry.index === refActive }" @mousedown.prevent="insertRef(entry.option)" @mouseenter="refActive = entry.index">
                              <span class="ow-ref-opt-icon" aria-hidden="true" v-html="PROMPT_CHIP_ICONS[entry.option.kind]" />
                              <b class="ow-ref-opt-name">{{ entry.option.label }}</b>
                              <span class="ow-ref-opt-meta">{{ entry.option.kind === 'dialogue' ? entry.option.text : entry.option.group }}</span>
                            </button>
                          </template>
                          <div v-if="!refOptions.length" class="ow-ref-empty">没有匹配项</div>
                        </div>
                        <div class="ow-ref-palette-foot"><span><kbd>↑↓</kbd> 选择</span><span><kbd>←→</kbd> 分组</span><span><kbd>Enter</kbd> 插入</span><span><kbd>Esc</kbd> 关闭</span></div>
                      </UiPopover>
                    </div>
                  </div>
                  <div class="ow-prompt-foot">
                    <div class="ow-prompt-hint" :class="currentPromptState">{{ promptHint }}</div>
                    <button class="mini ow-raw-link" :disabled="!promptRawPreview" title="查看适配器实际发给视频模型的完整原文" @click="promptRawOpen = true">
                      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.7 3.4H3.3v9.2h2.4M10.3 3.4h2.4v9.2h-2.4M9.2 2.7 6.8 13.3" /></svg>
                      查看提交原文
                    </button>
                  </div>
                  <div v-if="promptSummaryTags.length" class="ow-summary-tags">
                    <span v-for="(tag, index) in promptSummaryTags" :key="`${tag.kind}:${tag.label}:${index}`" class="ow-summary-tag" :class="{ broken: tag.broken }">
                      <span class="ow-summary-ic" aria-hidden="true" v-html="PROMPT_CHIP_ICONS[tag.broken ? 'warn' : tag.kind]" />{{ tag.label }}
                    </span>
                  </div>
                </section>
                <section class="ow-card">
                  <div class="ow-card-head"><b>镜头校验</b><span>{{ shotDiagnostics.length }} 项</span></div>
                  <div class="ow-diag">
                    <div v-for="(row, index) in shotDiagnostics" :key="index" class="ow-diag-row" :class="row.tone">
                      <svg v-if="row.tone === 'ok'" class="ic" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.1" /><path d="m5.3 8.2 1.8 1.8 3.6-3.9" /></svg>
                      <svg v-else class="ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.7 14.1 13H1.9z" /><path d="M8 6.3v3.2M8 11.4v.1" /></svg>
                      <span><span class="k">{{ row.title }}</span>{{ row.detail }}</span>
                    </div>
                  </div>
                </section>
              </div>

              <section class="ow-card">
                <div class="ow-card-head"><b>帧序列</b>
                  <div class="ow-card-actions ow-frame-actions">
                    <button v-if="selectedShotRefs.length" class="mini ow-frame-delete" @click="deleteSelectedShotRefs">删除所选 ({{ selectedShotRefs.length }})</button>
                    <UiMenu :items="FRAME_MENU_ITEMS" align="end" @select="selectFrameMenu">
                      <template #trigger><button class="mini icon-only ow-card-icon ow-frame-more" title="添加帧或参考图" aria-label="帧与参考图操作"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.4" cy="8" r="1.15" /><circle cx="8" cy="8" r="1.15" /><circle cx="12.6" cy="8" r="1.15" /></svg></button></template>
                    </UiMenu>
                  </div>
                </div>
                <div class="ow-frame-grid">
                  <UiContextMenu :items="[{ key: 'add-to-session', label: '添加到会话', disabled: !selectedShot.firstUrl }]" @select="addFrameToSession(selectedShot.firstUrl, `${shotLabels.get(selectedShot.outlineId) || '镜头'} · 首帧`)">
                    <button class="ow-frame" :class="{ empty: !selectedShot.firstUrl }" :title="selectedShot.firstUrl ? '查看大图' : '选择首帧'" @click="selectedShot.firstUrl ? previewFrame(selectedShot.firstUrl, '首帧') : openFrame('first')"><img v-if="selectedShot.firstUrl" :src="selectedShot.firstUrl" alt=""><span v-else>+</span><em class="ow-frame-label">首帧</em><i v-if="selectedShot.firstRel" class="x" @click.stop="clearFrame('first')">×</i></button>
                  </UiContextMenu>
                  <UiContextMenu v-for="(frame, index) in selectedShot.keyframes" :key="frame.rel" :items="[{ key: 'add-to-session', label: '添加到会话', disabled: !frame.url }]" @select="addFrameToSession(frame.url, `${shotLabels.get(selectedShot.outlineId) || '镜头'} · 关键帧 ${index + 1}`)">
                    <button class="ow-frame kf" :class="{ dragging: draggingFrame === frame.rel }" draggable="true" @dragstart="draggingFrame = frame.rel" @dragover.prevent @drop.prevent="dropFrame(frame.rel)" @dragend="draggingFrame = null" :title="frame.url ? '查看大图' : '关键帧'" @click="frame.url ? previewFrame(frame.url, '关键帧 ' + (index + 1)) : undefined"><img v-if="frame.url" :src="frame.url" alt=""><span v-else>帧</span><em class="ow-frame-index">{{ index + 1 }}</em><span class="ow-frame-drag" title="拖动排序"><svg viewBox="0 0 10 10"><path d="M2 3h6M2 5h6M2 7h6"/></svg></span><i class="x kfx" @click.stop="removeKeyframe(frame.rel)">×</i></button>
                  </UiContextMenu>
                  <button class="ow-frame add" title="从本地添加关键帧" @click="addKeyframes"><span>+</span></button>
                  <UiContextMenu :items="[{ key: 'add-to-session', label: '添加到会话', disabled: !selectedShot.lastUrl }]" @select="addFrameToSession(selectedShot.lastUrl, `${shotLabels.get(selectedShot.outlineId) || '镜头'} · 尾帧`)">
                    <button class="ow-frame" :class="{ empty: !selectedShot.lastUrl }" :title="selectedShot.lastUrl ? '查看大图' : '选择尾帧'" @click="selectedShot.lastUrl ? previewFrame(selectedShot.lastUrl, '尾帧') : openFrame('last')"><img v-if="selectedShot.lastUrl" :src="selectedShot.lastUrl" alt=""><span v-else>+</span><em class="ow-frame-label">尾帧</em><i v-if="selectedShot.lastRel" class="x" @click.stop="clearFrame('last')">×</i></button>
                  </UiContextMenu>
                  <button v-for="ref in shotRefFrames" :key="`${ref.castId}:${ref.relPath}`" class="ow-frame ref" :class="{ on: ref.deletable && shotRefSelected(ref), spare: ref.deletable }" :title="ref.title" @click="previewFrame(ref.url, ref.label)">
                    <img :src="ref.url" alt="" />
                    <em class="ow-frame-label ref">参考</em>
                    <i v-if="ref.deletable" class="ow-frame-check" :class="{ on: shotRefSelected(ref) }" :title="shotRefSelected(ref) ? '取消选择' : '选择'" @click.stop="toggleShotRef(ref)"></i>
                  </button>
                </div>
              </section>

              <section class="ow-card ow-av-card">
                <div class="ow-card-head ow-av-head">
                  <b>角色 · 台词 · 声音</b>
                  <div class="ow-card-actions">
                    <button class="mini ow-av-add" title="添加台词" @click="addDialogueLine">
                      <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 2.2v7.6M2.2 6h7.6" /></svg>添加台词
                    </button>
                    <UiMenu :items="audioTrackMenu" align="end" @select="addAudioTrack">
                      <template #trigger>
                        <button class="mini ow-av-add" title="选择音频类型后添加本地文件">
                          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 2.2v7.6M2.2 6h7.6" /></svg>添加音频
                          <svg class="chev" viewBox="0 0 10 10" aria-hidden="true"><path d="m2.4 3.8 2.6 2.6 2.6-2.6" /></svg>
                        </button>
                      </template>
                    </UiMenu>
                  </div>
                </div>
                <div class="ow-av-list">
                  <div v-for="(line, index) in dialogueDraft" :key="line.id" class="ow-av-row">
                    <span class="ow-av-avatar" :title="castTitle(line.castId)">
                      <img v-if="castThumb(line.castId)" :src="castThumb(line.castId)" alt="" />
                      <template v-else>{{ castInitial(line.castId) }}</template>
                    </span>
                    <UiSelect :model-value="line.castId" :options="speakerOptions" placeholder="角色" trigger-class="ow-av-speaker" @update:model-value="value => setDialogueSpeaker(line, String(value))" />
                    <input v-model="line.text" class="ui-field ow-av-text" placeholder="台词文本" aria-label="台词文本" @change="saveDialogueDraft" />
                    <input v-model="line.emotion" class="ui-field ow-av-emotion" placeholder="情绪" aria-label="情绪" @change="saveDialogueDraft" />
                    <input v-model="line.instruct" class="ui-field ow-av-instruct" placeholder="语气/语速" aria-label="语气/语速" @change="saveDialogueDraft" />
                    <UiContextMenu :items="lineVoiceMenu(index)" @select="key => onLineVoiceMenu(index, String(key))">
                      <button class="ow-voice" :class="{ playing: linePlaying(index, dialogueLinesVoice[index]), empty: !dialogueLinesVoice[index]?.item?.url }" type="button" :disabled="!dialogueLinesVoice[index]?.item?.url" :title="dialogueLinesVoice[index]?.item?.url ? (linePlaying(index, dialogueLinesVoice[index]) ? '暂停' : '试听') : '还没有这句的配音'" :aria-label="dialogueLinesVoice[index]?.item?.url ? '试听台词配音' : '还没有这句的配音'" @click="playLineVoice(index)">
                        <span class="ow-voice-play" aria-hidden="true">
                          <svg v-if="linePlaying(index, dialogueLinesVoice[index])" viewBox="0 0 10 10"><rect x="2.3" y="1.8" width="2" height="6.4" rx=".6" /><rect x="5.7" y="1.8" width="2" height="6.4" rx=".6" /></svg>
                          <svg v-else viewBox="0 0 10 10"><path d="M2.6 1.5 8.4 5l-5.8 3.5z" /></svg>
                        </span>
                        <span class="ow-wave" aria-hidden="true">
                          <i v-for="(height, bar) in VOICE_BARS" :key="bar" :style="{ height: height + 'px' }" :class="{ on: bar < Math.round(lineRatio(index, dialogueLinesVoice[index]) * VOICE_BARS.length) }"></i>
                        </span>
                        <span class="ow-voice-dur">{{ lineTimeText(index, dialogueLinesVoice[index]) }}</span>
                      </button>
                    </UiContextMenu>
                    <button class="ow-av-del" type="button" title="删除台词" aria-label="删除台词" @click="removeDialogueLine(index)"><svg viewBox="0 0 12 12"><path d="m2.6 2.6 6.8 6.8M9.4 2.6 2.6 9.4" /></svg></button>
                  </div>
                  <div v-if="!dialogueDraft.length" class="ow-av-empty">还没有结构化台词；逐句配音与口型对位都取这里。</div>
                </div>
                <div v-if="otherAudioTrackList.length" class="ow-av-other">
                  <UiContextMenu v-for="item in otherAudioTrackList" :key="item.id" :items="audioRowMenu(item)" @select="key => onAudioRowMenu(item, String(key))">
                    <div class="ow-av-row">
                      <span class="ow-av-avatar ow-av-kind" :title="AUDIO_LANE_LABEL[item.lane]">{{ AUDIO_LANE_SHORT[item.lane] }}</span>
                      <div class="ow-av-track-main">
                        <span class="ow-av-track-name" :title="item.name || trackName(item.relPath)">{{ trackDisplayName(item) }}</span>
                        <span class="ow-av-track-note">{{ AUDIO_LANE_LABEL[item.lane] }}</span>
                      </div>
                      <button class="ow-voice" :class="{ playing: trackPlaying(item), empty: !item.url }" type="button" :disabled="!item.url" :title="!item.url ? '音频文件缺失' : (trackPlaying(item) ? '暂停' : '试听')" :aria-label="trackPlaying(item) ? '暂停音频' : '试听音频'" @click="playAudioTrack(item)">
                        <span class="ow-voice-play" aria-hidden="true">
                          <svg v-if="trackPlaying(item)" viewBox="0 0 10 10"><rect x="2.3" y="1.8" width="2" height="6.4" rx=".6" /><rect x="5.7" y="1.8" width="2" height="6.4" rx=".6" /></svg>
                          <svg v-else viewBox="0 0 10 10"><path d="M2.6 1.5 8.4 5l-5.8 3.5z" /></svg>
                        </span>
                        <span class="ow-wave" aria-hidden="true">
                          <i v-for="(height, bar) in VOICE_BARS" :key="bar" :style="{ height: height + 'px' }" :class="{ on: bar < Math.round(trackRatio(item) * VOICE_BARS.length) }"></i>
                        </span>
                        <span class="ow-voice-dur">{{ trackTimeText(item) }}</span>
                      </button>
                      <button class="ow-av-del" type="button" title="删除音频" aria-label="删除音频" @click.stop="removeAudioTrack(item.lane, item.id)"><svg viewBox="0 0 12 12"><path d="m2.6 2.6 6.8 6.8M9.4 2.6 2.6 9.4" /></svg></button>
                    </div>
                  </UiContextMenu>
                </div>
              </section>

              <section v-if="activeShotResults.length || shotIsGenerating(selectedShot.outlineId)" class="ow-card">
                <div class="ow-card-head">
                  <b>生成结果</b>
                  <span>{{ activeShotResults.length }} 条<template v-if="activeVideoResults.length"> · 视频 {{ activeVideoResults.length }} 条</template></span>
                  <div class="ow-card-actions"><button v-if="selectedResults.length" class="mini ow-result-delete" @click="deleteSelectedResults">删除所选</button></div>
                </div>
                <div v-if="!activeShotResults.length && shotIsGenerating(selectedShot.outlineId)" class="ow-result-pending"><span class="ow-spinner"></span>正在生成候选视频，完成后自动进入待选片。</div>
                <div v-if="activeShotResults.length" class="ow-platform-results" :class="{ candidates: allResultsAreVideo }">
                  <UiContextMenu v-for="item in activeShotResults" :key="item.id" :items="[{ key: 'add-to-session', label: '添加到会话', disabled: item.missing || !item.url }]" @select="addShotResultToSession(item)">
                    <div class="ow-result-tile" :class="{ on: selectedResults.includes(item.id), adopted: item.kind === 'video' && item.adopted, stale: candidateStale(item), current: stageResult?.id === item.id }">
                      <div class="ow-result-media">
                        <img v-if="item.kind === 'image' && item.url" :src="item.url" alt="" @click="previewResult(item)" />
                        <video v-else-if="item.url && !gpuHeavyActive" :src="item.url" preload="metadata" muted playsinline @click="previewResult(item)" @loadedmetadata="warmResultVideo"></video>
                        <div v-else-if="item.url && gpuHeavyActive" class="ow-result-missing">GPU 任务运行中，已暂停视频预览</div>
                        <div v-else class="ow-result-missing">文件缺失，可勾选后删除</div>
                        <span v-if="item.kind !== 'image' && item.url && !gpuHeavyActive" class="ow-result-play" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M5.5 3.4 12 8l-6.5 4.6z" /></svg></span>
                        <button class="ow-result-check" :class="{ on: selectedResults.includes(item.id) }" :title="selectedResults.includes(item.id) ? '取消选择' : '选择'" @click.stop="toggleResult(item.id)"></button>
                        <span v-if="item.kind === 'video' && item.adopted" class="ow-result-flag">已采用</span>
                        <span v-else-if="item.kind === 'video' && candidateStale(item)" class="ow-result-flag stale">旧提示词</span>
                        <div v-if="item.kind === 'image'" class="ow-result-actions">
                          <button class="mini" @click="useShotResult(item, 'first')">设为首帧</button>
                          <button class="mini" @click="useShotResult(item, 'last')">设为尾帧</button>
                        </div>
                      </div>
                      <div class="ow-result-cap">
                        <b>{{ candidateLabel(item) }}</b>
                        <em>{{ item.kind === 'image' ? '图片' : (item.platform || '视频') }}{{ item.missing ? ' · 缺失' : '' }}</em>
                        <i class="shot-dot" :class="item.missing ? 'bad' : item.kind === 'video' ? (item.adopted ? 'ok' : 'warn') : 'ok'"></i>
                      </div>
                      <div v-if="item.kind === 'video' && !item.adopted" class="ow-cand-actions">
                        <button class="mini" :disabled="candidateBusyId != null || item.missing" @click.stop="adoptCandidate(item)">采用</button>
                        <button class="mini" :disabled="candidateBusyId != null" @click.stop="rejectCandidate(item)">淘汰</button>
                      </div>
                      <div v-else-if="item.kind === 'video'" class="ow-cand-actions"><span class="ow-cand-state">当前采用结果</span></div>
                    </div>
                  </UiContextMenu>
                </div>
              </section>
            </template>
            </div>
          </div>

          <div v-show="railTab === 'outline' && canvasTab === 'chat'" class="ow-chat-pane">
            <div class="ai-ow-agent"><AiAgentPanel ref="agentPanel" :project-id="projectId" @session="onAgentSession" @open-workspace="openWorkspace" @open-ref="openAgentRef" /></div>
          </div>

          <div v-if="railTab === 'cast'" class="ai-ow-center ow-cast-center ow-side-pane ow-cast-pane">
            <div v-if="!selectedCast" class="ai-ow-empty">项目还没有角色，可在左侧新增</div>
            <template v-else>
              <div class="ow-cast-detail-head">
                <div><b>{{ selectedCast.name || '未命名角色' }}</b><span v-if="selectedCast.kind === 'scene'" class="ow-cast-kind">场景{{ isSyncedScene(selectedCast) ? ' · 随场次同步' : '' }}</span></div>
              </div>
              <div class="ai-ow-scroll">
                <section class="ow-card">
                  <div class="ow-card-head"><b>角色资料</b></div>
                  <div class="ow-cast-form">
                    <label v-if="!isSyncedScene(selectedCast)"><span>分类</span><UiSelect :model-value="castKindDraft" :options="CAST_KIND_OPTIONS" @update:model-value="setCastKind" /></label>
                    <label><span>角色名</span><input v-model="castNameDraft" class="ui-field" :disabled="isSyncedScene(selectedCast)" @blur="saveCastInfo" /></label>
                    <label class="wide"><span>角色描述</span><textarea v-model="castDescDraft" class="ui-field" :disabled="selectedCast.kind === 'scene'" @blur="saveCastInfo" /></label>
                  </div>
                  <div v-if="selectedCast.kind === 'scene'" class="ow-detail-empty">场景角色由大纲场次自动生成：名称与描述跟随场次标题/梗概，请在大纲里修改场次。</div>
                </section>
                <section v-if="selectedCast.kind === 'role'" class="ow-card">
                  <div class="ow-card-head"><b>角色音色</b><div class="ow-card-actions"><button class="mini accent" @click="openCastVoice">{{ selectedCast.voiceRel ? '更换音色参考' : '选择音色参考' }}</button><button class="mini" @click="importCastVoice">从文件夹导入</button><button v-if="selectedCast.voiceRel" class="mini" @click="clearCastVoice">清除</button></div></div>
                  <div class="ow-cast-voice">
                    <div class="ow-cast-form">
                      <label class="wide"><span>造声提示词</span><textarea v-model="castVoiceDraft.prompt" class="ui-field" rows="6" placeholder="写清性别、年龄、效果、口音等选声要求，按六层组织：身份、音色、说话习惯、语言规范、起止控制、情绪基调；不用造声可留空" @blur="saveCastVoice" @keydown.ctrl.enter.prevent="saveCastVoice" /></label>
                    </div>
                    <audio v-if="selectedCast.voiceUrl" :src="selectedCast.voiceUrl" controls preload="metadata"></audio>
                  </div>
                </section>
                <section class="ow-card">
                  <div class="ow-card-head"><b>参考图</b><span>{{ (selectedCast.refs || []).length }} 张</span><div class="ow-card-actions"><button v-if="selectedCastRefs.length" class="mini ow-result-delete" @click="deleteSelectedCastRefs">删除所选</button><button class="mini" @click="openCastRef">添加图片</button><button class="mini" @click="importCastRef">从文件夹导入</button></div></div>
                  <div class="ow-cast-refs">
                    <UiContextMenu
                      v-for="ref in (selectedCast.refs || [])"
                      :key="ref.relPath"
                      :items="[{ key: 'add-to-session', label: '添加到会话', disabled: !ref.url }]"
                      @select="addCastRefToSession(selectedCast, ref)"
                    >
                      <div class="ow-cast-ref">
                        <button class="ow-result-check" :class="{ on: selectedCastRefs.includes(ref.relPath) }" :title="selectedCastRefs.includes(ref.relPath) ? '取消选择' : '选择'" @click.stop="toggleCastRef(ref.relPath)"></button>
                        <button class="ow-cast-ref-open" :title="ref.url ? '查看大图' : '文件缺失'" @click="previewCastRefs(ref)">
                          <img v-if="ref.url" :src="ref.url" alt="" />
                          <span v-else class="ow-result-missing">文件缺失</span>
                        </button>
                        <span class="ow-cast-ref-tag">{{ castRefLabel(ref) }}</span>
                      </div>
                    </UiContextMenu>
                  </div>
                </section>
              </div>
            </template>
          </div>
        </div>
      </section>

      <div v-if="sideOpen" class="ai-resizer side-resizer" @pointerdown="startResize('agent', $event)" @pointerenter="setResizerGlow($event, true)" @pointermove="trackResizer" @pointerleave="clearResizer" @dblclick="resetResize('agent')"></div>
      <aside v-if="!sideOpen" class="ai-ow-siderail">
        <button v-if="linkedRef" class="ai-siderail-btn" :class="{ on: sidePane === 'reference' }" :title="linkedRef.kind === 'asset' ? '素材详情' : '个体详情'" :aria-label="linkedRef.kind === 'asset' ? '打开素材详情' : '打开个体详情'" @click="openSide('reference')">
          <span class="ai-siderail-glyph">{{ linkedRef.kind === 'asset' ? '素' : '个' }}</span>
        </button>
        <button class="ai-siderail-btn" :class="{ on: sidePane === 'workspace' }" title="工作区" aria-label="打开工作区" @click="openSide('workspace')">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M1.8 4h4.1l1.3 1.4h7v7.3H1.8z" /><path d="M5.6 8.2h4.8" /></svg>
        </button>
        <button class="ai-siderail-btn" :class="{ on: sidePane === 'project' }" title="项目" aria-label="打开项目文件" @click="openSide('project')">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M1.8 3.6h12.4v8.8H1.8z" /><path d="M6.6 6.4l3.2 1.8-3.2 1.8z" /></svg>
        </button>
      </aside>

      <aside v-else class="ai-ow-center ai-ow-sidepane ow-right-pane">
        <div class="ow-side-tabs">
          <UiTabSeg role="tablist" aria-label="右侧视图">
            <button v-if="linkedRef" role="tab" :aria-selected="sidePane === 'reference'" class="ow-tab" :class="{ on: sidePane === 'reference' }" @click="sidePane = 'reference'">{{ linkedRef.kind === 'asset' ? '素材' : '个体' }}</button>
            <button role="tab" :aria-selected="sidePane === 'workspace'" class="ow-tab" :class="{ on: sidePane === 'workspace' }" @click="sidePane = 'workspace'">工作区</button>
            <button role="tab" :aria-selected="sidePane === 'project'" class="ow-tab" :class="{ on: sidePane === 'project' }" @click="sidePane = 'project'">项目</button>
          </UiTabSeg>
          <button class="ow-side-collapse" title="收起右侧栏" aria-label="收起右侧栏" @click="collapseSide">
            <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.2" y="3" width="11.6" height="10" rx="2.2" /><path d="M10 3v10" /></svg>
          </button>
        </div>
      <div v-if="sidePane === 'reference' && linkedRef?.kind === 'asset'" class="ai-ow-center ow-side-pane">
        <AgentAssetDetail :asset-id="linkedRef.id" @close="sidePane = 'workspace'" />
      </div>

      <div v-else-if="sidePane === 'reference' && linkedRef?.kind === 'individual'" class="ai-ow-center ow-side-pane ow-ref-individual">
        <IndividualView detail-only :target-id="linkedRef.id" @close="sidePane = 'workspace'" />
      </div>

      <div v-show="sidePane === 'workspace'" class="ow-side-pane ow-side-cache" :class="{ 'agent-workspace': sidePane === 'workspace' }">
        <AgentWorkspace root-class="agent-ws-root" :pane-state="sidePaneState" scope="workspace" :session-id="agentSessionId" :project-id="projectId" :selected-path="workspaceFocus" :revision="workspaceRevision" @select="workspaceFocus = $event" @add-to-session="addWorkspaceToSession" />
      </div>
      <div v-show="sidePane === 'project'" class="ow-side-pane ow-side-cache" :class="{ 'agent-workspace': sidePane === 'project' }">
        <AgentWorkspace root-class="agent-ws-root" :pane-state="sidePaneState" scope="project" :session-id="agentSessionId" :project-id="projectId" :selected-path="workspaceFocus" :revision="workspaceRevision" @select="workspaceFocus = $event" @add-to-session="addWorkspaceToSession" />
      </div>
      </aside>

    </div>

    <UiDialog :open="!!newCastOpen" title="新增角色" content-class="ow-modal" hide-header @update:open="v => { if (!v) newCastOpen = false }">
        <header><b>新增角色</b><button class="mini" @click="newCastOpen = false">关闭</button></header>
        <div class="ow-cast-form">
          <label><span>分类</span><UiSelect :model-value="newCastKind" :options="CAST_KIND_OPTIONS" @update:model-value="setNewCastKind" /></label>
          <label><span>角色名</span><input v-model="newCastName" class="ui-field" placeholder="例如 角色B" /></label>
          <label><span>角色描述</span><textarea v-model="newCastDesc" class="ui-field" placeholder="外观、身份或连续性要求" /></label>
        </div>
        <footer class="modal-foot"><div class="modal-foot-actions"><button class="btn primary" :disabled="!newCastName.trim()" @click="addNewCast">创建角色</button></div></footer>
  </UiDialog>

    <UiDialog :open="scriptOpen" title="项目剧本" content-class="ow-modal ow-script-modal" hide-header @update:open="v => { if (!v) scriptOpen = false }">
        <header><b>项目剧本</b><button class="mini icon-only" title="关闭" aria-label="关闭" @click="scriptOpen = false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" style="width:14px;height:14px"><path d="M6 6l12 12M18 6 6 18"/></svg><span class="sr-only">关闭</span></button></header>
        <div class="ow-script-body"><AgentMarkdown v-if="scriptText" :content="scriptText" /><div v-else class="ow-script-empty">还没有镜头，剧本为空。</div></div>
    </UiDialog>

    <UiDialog :open="promptRawOpen" title="提交原文" content-class="ow-modal ow-prompt-raw-modal" hide-header @update:open="v => { if (!v) promptRawOpen = false }">
        <header><b>提交原文</b><span class="ow-raw-ro">只读</span><button class="mini icon-only" title="关闭" aria-label="关闭" @click="promptRawOpen = false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" style="width:14px;height:14px"><path d="M6 6l12 12M18 6 6 18"/></svg><span class="sr-only">关闭</span></button></header>
        <div class="ow-raw-meta">
          <span class="ow-raw-pill">{{ promptProfile === 'freevideo-h3' ? 'FreeVideo H3' : '通用视频通道' }}</span>
          <span class="ow-raw-pill">{{ promptAudioMode === 'native' ? '原生带声' : promptAudioMode === 'post' ? '先静音后配音' : '声音模式未设置' }}</span>
          <span class="ow-raw-note">由业务提示词文档与当前引用绑定自动适配</span>
        </div>
        <div class="ow-raw-body"><pre class="ow-raw-text">{{ promptRawPreview }}</pre></div>
        <footer class="ow-raw-foot">
          <span class="ow-raw-tip">只转换标签、固定格式与图例，不改写正文。</span>
          <div class="ow-raw-actions">
            <button class="mini" :disabled="!promptRawPreview" @click="copyPromptRaw">复制原文</button>
            <button class="mini primary" @click="promptRawOpen = false">关闭</button>
          </div>
        </footer>
    </UiDialog>

    <UiDialog :open="castVoiceOpen" title="选择音色参考" content-class="ow-modal ow-scene-ref-modal" hide-header @update:open="v => { if (!v) castVoiceOpen = false }">
        <header><b>选择音色参考</b><span>{{ selectedCast?.name || '' }}</span><button class="mini" @click="castVoiceOpen = false">关闭</button></header>
        <div class="ow-picker-tools"><input v-model="castVoiceQuery" class="ui-field" placeholder="搜个体名称" @input="castVoicePage = 0" /></div>
        <div class="ow-scene-ref-list">
          <button v-for="person in castVoicePageItems" :key="person.id" class="ow-scene-ref-item ow-voice-person" @click="chooseCastVoice(person.id)">
            <b>{{ person.name }}</b>
            <audio v-if="person.voice?.url" :src="person.voice.url" controls preload="metadata" @click.stop />
          </button>
          <div v-if="!castVoiceFiltered.length" class="ow-detail-empty">没有带音色参考的个体。</div>
        </div>
        <footer class="ow-picker-foot"><UiPager v-model:page="castVoicePage" :pages="castVoicePages" /></footer>
  </UiDialog>

    <UiDialog :open="castRefOpen" title="添加参考图" content-class="ow-modal ow-scene-ref-modal" hide-header @update:open="v => { if (!v) castRefOpen = false }">
        <header><b>添加参考图</b><span>{{ selectedCast?.name || '' }}</span><button class="mini" @click="castRefOpen = false">关闭</button></header>
        <div class="ow-picker-tools"><input v-model="castRefQuery" class="ui-field" placeholder="搜图片名称或个体名" @input="castRefPage = 0" /></div>
        <div class="ow-scene-ref-list">
          <button v-for="entry in castRefPageItems" :key="entry.key" class="ow-scene-ref-item ow-pick-item" :class="{ on: pickRefKeys.includes(entry.key) }" @click="togglePickRef(entry)">
            <span class="ow-result-check" :class="{ on: pickRefKeys.includes(entry.key) }"></span>
            <img v-if="entry.url" :src="entry.url" alt="" />
            <span v-else class="ow-scene-ref-fallback">{{ String(entry.title || '图').slice(0, 1) }}</span>
            <b>{{ entry.title }}</b>
          </button>
          <div v-if="sceneRefLoading" class="ow-detail-empty">读取图片中…</div>
          <div v-else-if="!castRefEntries.length" class="ow-detail-empty">没有匹配的图片。</div>
        </div>
        <footer class="modal-foot"><UiPager v-model:page="castRefPage" :pages="castRefPages" /><div class="modal-foot-actions"><button class="btn primary" :disabled="!pickRefKeys.length" @click="confirmAddCastRefs">添加所选{{ pickRefKeys.length ? `（${pickRefKeys.length}）` : '' }}</button></div></footer>
  </UiDialog>

    <UiDialog :open="refImportOpen" title="添加本地参考图" content-class="ow-modal ow-scene-ref-modal" hide-header @update:open="v => { if (!v) refImportOpen = false }">
        <header><b>添加本地参考图</b><button class="mini" @click="refImportOpen = false">关闭</button></header>
        <div class="ow-scene-ref-list">
          <button v-for="role in shotRefTargets" :key="role.id" class="ow-scene-ref-item" @click="chooseShotRefTarget(role.id)"><b>{{ role.label }}</b></button>
        </div>
  </UiDialog>





        <UiDialog :open="!!addOpen" title="添加素材" content-class="ow-modal ai-modal" hide-header @update:open="v => { if (!v) addOpen = false }">
        <header class="ai-modal-head"><b>添加素材</b><label class="ai-source-search"><input v-model="sourceQuery" class="ui-field" placeholder="搜素材" /></label><button class="ai-x" @click="addOpen = false">✕</button></header>
        <div class="ow-source-list">
          <button v-for="source in sourceOptions" :key="source.id" class="ow-source ai-source-row" :class="{ on: sourceSelected.includes(source.id) }" :aria-pressed="sourceSelected.includes(source.id)" @click="toggleSource(source.id)">
            <img v-if="source.thumbUrl || source.url" :src="source.thumbUrl || source.url" alt="" />
            <span v-else class="ow-source-glyph">{{ sourceKindLabel(source.kind).slice(0, 1) }}</span>
            <span class="ow-source-main"><b>{{ aiAssetDisplayName(source, sources) }}</b><em>{{ sourceKindLabel(source.kind) }}<template v-if="source.resolution"> · {{ source.resolution }}</template></em></span>
            <span class="ow-check-box" :class="{ on: sourceSelected.includes(source.id) }">{{ sourceSelected.includes(source.id) ? '✓' : '' }}</span>
          </button>
        </div>
        <footer class="modal-foot"><span class="modal-foot-note">{{ sourceSelected.length }} 已选</span><div class="modal-foot-actions"><button class="btn primary" :disabled="!sourceSelected.length" @click="addSources">加入项目</button></div></footer>
  </UiDialog>

    <UiDialog :open="!!batchDialog" :title="batchDialog === 'script' ? '重新生成分镜剧本' : '重新生成分镜视频'" content-class="ow-modal ow-batch-modal" hide-header @update:open="v => { if (!v) closeBatchDialog() }">
      <header><b>{{ batchDialog === 'script' ? '重新生成分镜剧本' : '重新生成分镜视频' }}</b><button class="mini" :disabled="batchLaunching || promptSubmitting" @click="closeBatchDialog">关闭</button></header>
      <div class="ow-batch-body">
        <p v-if="!projectConfigReady" class="ow-batch-warn">{{ configIssue }}</p>
        <template v-if="batchDialog === 'script'">
          <p>将为当前筛选内已选中的 {{ batchVisibleShots.length }} 镜重新生成分镜剧本（最终提示词）<template v-if="batchHiddenCount">；另有 {{ batchHiddenCount }} 镜不在当前筛选内，不会处理</template>。</p>
          <div class="ow-batch-group">
            <b>将生成 {{ batchVisibleShots.length }} 镜</b>
            <div v-for="row in batchVisibleShots" :key="row.id" class="ow-batch-row"><span>{{ row.label }}{{ row.title ? ' · ' + row.title : '' }}</span><em>重写最终提示词，生成后可手动补充</em></div>
          </div>
          <p class="ow-batch-note">只重写这些镜头的最终提示词；不会自动通过审读或提交分镜视频，已有提示词会被覆盖。</p>
        </template>
        <template v-else>
          <p>将为当前筛选内已选中的 {{ batchVisibleShots.length }} 镜生成分镜视频<template v-if="batchHiddenCount">；另有 {{ batchHiddenCount }} 镜不在当前筛选内，不会处理</template>。</p>
          <div v-if="batchVideoPlan.rows.length" class="ow-batch-group">
            <b>将生成 {{ batchVideoPlan.rows.length }} 镜</b>
            <div v-for="row in batchVideoPlan.rows" :key="row.id" class="ow-batch-row"><span>{{ row.label }}{{ row.title ? ' · ' + row.title : '' }}</span><em>{{ row.sub }}</em></div>
          </div>
          <div v-if="batchVideoPlan.skips.length" class="ow-batch-group skip">
            <b>跳过 {{ batchVideoPlan.skips.length }} 镜</b>
            <div v-for="row in batchVideoPlan.skips" :key="row.id" class="ow-batch-row"><span>{{ row.label }}{{ row.title ? ' · ' + row.title : '' }}</span><em>{{ row.reason }}</em></div>
          </div>
          <p v-if="!batchVideoPlan.rows.length" class="ow-batch-note">没有可生成分镜视频的镜头；请先让提示词通过审读，并等待生成中的镜头完成。</p>
          <p v-else class="ow-batch-note">{{ effectiveDrawCount > 1 ? `生成由 Agent 在后台执行，每镜 ${effectiveDrawCount} 条候选，完成后追加到候选列表；不改动当前已采用结果，稍后在候选区选择采用。` : '生成由 Agent 在后台执行，每镜只生成 1 条并直接采用，自动截取首尾帧；不额外抽卡。' }}</p>
        </template>
      </div>
      <footer class="modal-foot"><div class="modal-foot-actions">
        <button class="btn" :disabled="batchLaunching || promptSubmitting" @click="closeBatchDialog">取消</button>
        <button class="btn primary" :disabled="batchLaunching || promptSubmitting || promptJobRunning || !projectConfigReady || (batchDialog === 'script' ? !batchVisibleShots.length : !batchVideoPlan.rows.length)" :title="!projectConfigReady ? configIssue : ''" @click="confirmBatchDialog">{{ batchDialog === 'script' ? (promptSubmitting ? '提交中…' : `生成 ${batchVisibleShots.length} 镜剧本`) : `生成 ${batchVideoPlan.rows.length} 镜视频` }}</button>
      </div></footer>
    </UiDialog>

    <audio ref="audioEl" class="ow-audio" @timeupdate="onAudioTime" @ended="onAudioEnded"></audio>

    <UiDialog :open="!!settingsOpen" title="项目设置" content-class="ow-modal ai-modal ai-settings-modal" hide-header @update:open="v => { if (!v) settingsOpen = false }">
        <header class="ai-modal-head"><div><h3>项目设置</h3><p>规格、角色与导出。</p></div><button class="ai-x" @click="settingsOpen = false">✕</button></header>
        <div class="ai-settings-body">
          <div class="ai-side-sec">
            <div class="ai-side-head"><b>项目规格</b><span>全项目统一</span></div>
            <div class="ai-spec-row"><span>名称</span><input class="ui-field" :value="project.name" @change="renameProject" @keydown.enter="blurProjectName" /></div>
            <div class="ai-spec-row"><span>类型</span><UiSelect :model-value="project.projectType || 'short-drama'" :options="PROJECT_TYPE_OPTIONS" @update:model-value="value => saveProject({ projectType: String(value) })" /></div>
            <div class="ai-spec-row"><span>画幅</span><UiSelect :model-value="project.aspectRatio || '16:9'" :options="ASPECT_OPTIONS" @update:model-value="value => saveProject({ aspectRatio: String(value) })" /></div>
            <div class="ai-spec-row"><span>分辨率</span><UiSelect :model-value="project.resolution || '720P'" :options="RESOLUTION_OPTIONS" @update:model-value="value => saveProject({ resolution: String(value) })" /></div>
          </div>
          <div class="ai-side-sec">
            <div class="ai-side-head"><b>项目状态</b></div>
            <div class="ai-kv"><span>集 / 场 / 镜 / 角</span><b>{{ tree.length }} / {{ tree.reduce((sum, group) => sum + group.scenes.length, 0) }} / {{ shots.length }} / {{ cast.length }}</b></div>
          </div>
        </div>
  </UiDialog>

    <UiDialog :open="!!exportOpen" title="导出素材包" content-class="ow-modal ow-export" hide-header @update:open="v => { if (!v) exportOpen = false }">
        <header><b>导出素材包</b><button class="mini" @click="exportOpen = false">关闭</button></header>
        <footer class="modal-foot"><span class="modal-foot-note">本地编译，不改源文件</span><div class="modal-foot-actions"><button class="btn primary" :disabled="exporting" @click="exportPack">{{ exporting ? '导出中…' : '导出' }}</button></div></footer>
  </UiDialog>

    <UiDialog :open="!!frameLightbox" title="图片预览" content-class="lightbox-dialog" overlay-class="lightbox-mask" hide-header @update:open="v => { if (!v) frameLightbox = null }">
      <div v-if="frameCurrent && frameLightbox" class="lb-stage">
        <button v-if="frameLightbox.items.length > 1" class="lb-arrow" :disabled="frameLightbox.index === 0" title="上一张（←）" aria-label="上一张" @click="stepLightbox(-1)">‹</button>
        <figure class="lb-fig">
          <HoverVideo v-if="frameCurrent.kind === 'video'" :key="frameCurrent.url" class="lightbox-video" :src="frameCurrent.url" autoplay />
          <img v-else class="lightbox-img" :src="frameCurrent.url" :alt="frameCurrent.label" />
          <figcaption class="lb-cap"><span>{{ frameCurrent.label }}</span><span class="lb-hint">{{ frameLightbox.items.length > 1 ? `${frameLightbox.index + 1} / ${frameLightbox.items.length} · ← → 切换 · Esc 关闭` : 'Esc 关闭' }}</span></figcaption>
        </figure>
        <button v-if="frameLightbox.items.length > 1" class="lb-arrow" :disabled="frameLightbox.index >= frameLightbox.items.length - 1" title="下一张（→）" aria-label="下一张" @click="stepLightbox(1)">›</button>
      </div>
      <button v-if="frameLightbox" class="lb-close" title="关闭（Esc）" aria-label="关闭" @click="frameLightbox = null">×</button>
    </UiDialog>

    <UiDialog :open="!!framePick" title="选择帧" content-class="ow-modal ai-modal ai-frame-modal" hide-header @update:open="v => { if (!v) framePick = '' }">
        <header><b>{{ framePick === 'first' ? '选择首帧' : framePick === 'last' ? '选择尾帧' : '加入关键帧' }}</b><button class="mini" @click="framePick = ''">关闭</button></header>
        <div class="ow-source-list">
          <button v-for="frame in frameCandidates" :key="frame.rel" class="ow-source ai-frame-option" :class="{ on: frameChoice === frame.rel }" @click="frameChoice = frame.rel"><img v-if="frame.url" :src="frame.url" alt=""><span v-else class="ow-frame-missing">缺文件</span><span class="ow-source-extra">{{ frame.label }}</span></button>
        </div>
        <footer class="modal-foot"><div class="modal-foot-actions"><button class="btn primary" :disabled="!frameChoice" @click="applyFrame">应用</button></div></footer>
  </UiDialog>

    <AiSeriesWorkspace
      v-if="seriesOpen"
      :project="project"
      :focus-current="seriesFocus"
      @close="seriesOpen = false"
      @close-project="seriesOpen = false; emit('back')"
      @open-project="id => { seriesOpen = false; emit('select:project', id) }"
    />
    <AiAssemblyWorkspace
      v-if="assemblyOpen"
      :project="project"
      :projects="props.projects"
      :shots="shots"
      :nodes="nodes"
      :cast="cast"
      :selected-id="selectedId"
      :focus-clip-id="mixFocusClipId"
      @close="assemblyOpen = false; mixFocusClipId = null"
      @close-project="assemblyOpen = false; mixFocusClipId = null; emit('back')"
      @select:project="id => emit('select:project', id)"
      @select:all="assemblyOpen = false; mixFocusClipId = null; seriesFocus = false; seriesOpen = true"
      @select:new="assemblyOpen = false; mixFocusClipId = null; emit('select:new')"
      @run-agent="onAssemblyAgent"
      @outline-changed="onAssemblyOutlineChanged"
    />
  </div>
</template>

<style scoped>
.ai-ow{position:relative;height:100%;min-height:0;display:flex;flex-direction:column;background:var(--paper);--ok:var(--success);--ok-soft:var(--success-soft);--ok-line:var(--success-border);--warn:var(--warning);--warn-soft:var(--warning-soft);--warn-line:var(--warning-border);--bad:var(--danger);--bad-soft:var(--danger-soft);--bad-line:var(--danger-border)}
.ai-ow-head{display:flex;flex-direction:column;background:var(--panel);box-shadow:inset 0 -1px 0 var(--line2);flex:none;min-width:0}
.ai-ow-title-row{display:grid;grid-template-columns:var(--ow-rail) minmax(0,1fr) auto;align-items:center;gap:0;padding:0 10px 0 0;height:44px;min-height:44px;min-width:0;overflow:hidden}
.ai-ow-workbench{display:flex;align-items:center;gap:6px;height:30px;padding:0 6px;margin-left:6px;border:0;border-radius:6px;background:transparent;color:var(--ink);cursor:pointer;min-width:0;max-width:calc(var(--ow-rail) - 12px);text-align:left;transition:background .12s;justify-self:start}
.ai-ow-workbench:hover{background:var(--surface-2)}
.ai-ow-workbench>svg{width:10px;height:10px;flex:none;color:var(--muted)}
.ai-ow-workbench .ai-ow-title{max-width:none}
.ai-ow-workbench .ai-ow-title b{max-width:100%}
.ai-back{height:26px;padding:0 4px;border:0;border-radius:6px;background:transparent;color:var(--muted);font-size:12px;cursor:pointer;display:inline-flex;align-items:center;flex:none;transition:background .12s,color .12s}
.ai-back:hover{background:var(--surface-2);color:var(--ink)}
.ai-ow-title{min-width:0;max-width:360px;display:flex;flex-direction:column;gap:1px;flex:0 1 auto}
.ai-ow-title b{font-size:14px;font-weight:600;letter-spacing:0;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:360px}
.ai-ow-title span{font-size:11px;color:var(--muted)}
.ai-ow-actions{margin-left:auto;display:flex;align-items:center;gap:6px;flex:none}
.ai-ow-main{flex:1;min-height:0;display:grid;grid-template-columns:var(--ow-rail) 1px minmax(0,1fr) 1px var(--ow-agent);background:var(--paper)}
.ai-ow-main.side-collapsed{grid-template-columns:var(--ow-rail) 1px minmax(0,1fr) 0 var(--ow-agent)}
.ai-ow-rail{grid-column:1}
.rail-resizer{grid-column:2}
.ai-ow-canvas{grid-column:3;min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--paper)}
.ow-canvas-body{flex:1;min-height:0;display:flex;flex-direction:column}
.ow-shot-scroll{flex:1;min-height:0;overflow:auto;padding:12px 16px 20px;scrollbar-width:none}
.ow-shot-scroll::-webkit-scrollbar{display:none}
.ow-shot-scroll>*{width:100%;max-width:1080px;margin-left:auto;margin-right:auto}
.ow-shot-scroll>.ow-card{margin-top:12px}
.ow-canvas-top{position:relative;z-index:2;flex:none;padding:10px 14px 12px;margin-bottom:-12px;background:var(--paper);border-radius:0 0 16px 16px}
.ow-shot-wrap{position:relative;flex:1;min-height:0;display:flex}
.ow-floatbar{height:44px;min-height:44px;display:flex;align-items:center;gap:8px;padding:0 8px 0 14px;margin:0;border:1px solid var(--line2);border-radius:16px;background:var(--card);box-shadow:var(--shadow-card);min-width:0}
.ow-fb-title{display:flex;align-items:center;gap:6px;min-width:0;padding-right:4px}
.ow-fb-title .id{font-size:11px;color:var(--muted);flex:none;white-space:nowrap;letter-spacing:0}
.ow-fb-title b{font-size:12px;font-weight:600;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ow-badge{flex:none;height:18px;padding:0 6px;border-radius:4px;font-size:11px;line-height:16px;border:1px solid var(--line);background:var(--surface-2);color:var(--muted)}
.ow-badge.ok{color:var(--ok);border-color:var(--ok-line);background:var(--ok-soft)}
.ow-badge.warn{color:var(--warn);border-color:var(--warn-line);background:var(--warn-soft)}
.ow-badge.bad{color:var(--bad);border-color:var(--bad-line);background:var(--bad-soft)}
.ow-fb-seg{margin-left:auto}
.ow-fb-seg .ow-fb-seg-btn{min-width:46px}
.ow-fb-actions{display:flex;align-items:center;gap:3px;flex:none}
.ow-floatbar .mini.icon-only,.ow-stage-foot .mini.icon-only{padding:0;display:grid;place-items:center;border-color:transparent;background:transparent;color:var(--muted)}
.ow-floatbar .mini.icon-only:hover,.ow-stage-foot .mini.icon-only:hover{background:var(--surface-2);color:var(--ink)}
.ow-fb-actions svg,.ow-stage-foot svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.3;stroke-linecap:round;stroke-linejoin:round}
.ow-chat-pane{flex:1;min-height:0;display:flex;flex-direction:column;padding:10px 14px 0}
.ow-chat-pane>.ai-ow-agent{flex:1;min-height:0}
.ow-cast-pane{flex:1;min-height:0}
.ow-stage{position:relative;aspect-ratio:16/9;background:#08090B;border:1px solid var(--line);border-radius:14px;overflow:hidden;display:grid;place-items:center;box-shadow:none}
.ow-stage>img{width:100%;height:100%;object-fit:cover;display:block;cursor:zoom-in}
.ow-stage-video{position:absolute;inset:0;width:100%;height:100%;display:block}
.ow-stage-video :deep(video){width:100%;height:100%;object-fit:contain}
.ow-stage-safe{position:absolute;inset:4.5%;border:1px dashed rgba(255,255,255,.14);pointer-events:none}
.ow-stage-hud{position:absolute;right:12px;top:12px;display:flex;align-items:center;gap:7px;padding:5px 8px;border-radius:5px;background:rgba(5,7,10,.55);backdrop-filter:blur(7px);color:rgba(255,255,255,.78);font-size:11px;pointer-events:none}
.ow-stage-hud .dot{width:6px;height:6px;border-radius:50%;background:var(--warn);flex:none}
.ow-stage-hud .dot.ok{background:#8CC4A6}
.ow-stage-hud .dot.bad{background:#E0877D}
.ow-stage-hud .dot.info{background:#8FBCFF}
.ow-stage-hud .dot.todo{background:rgba(255,255,255,.45)}
.ow-stage-empty{display:flex;flex-direction:column;align-items:center;gap:6px;color:rgba(255,255,255,.62);font-size:11px;text-align:center;padding:20px}
.ow-stage-empty b{font-size:12px;font-weight:600;color:rgba(255,255,255,.8)}
.ow-stage-foot{display:flex;align-items:center;gap:6px;padding:8px 1px 0;color:var(--muted);font-size:11px;min-width:0}
.ow-stage-foot b{font-weight:500;color:var(--sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ow-stage-foot>.right{margin-left:auto;display:flex;gap:2px;flex:none}
.ow-under{display:grid;grid-template-columns:minmax(0,1fr) 235px;gap:12px;margin-top:12px}
.ow-under>.ow-card{margin:0;min-width:0}
.ow-tags{display:flex;flex-wrap:wrap;gap:4px;padding:0 12px 11px}
.ow-tag{height:24px;padding:0 9px;border-radius:7px;border:0;background:var(--surface-2);color:var(--sub);font-size:11.5px;line-height:24px;white-space:nowrap}
.ow-diag{padding:4px 0}
.ow-diag-row{display:flex;gap:7px;padding:7px 11px;font-size:11px;line-height:1.45;color:var(--sub);border-bottom:1px solid var(--line2)}
.ow-diag-row:last-child{border-bottom:0}
.ow-diag-row .ic{width:14px;height:14px;margin-top:1px;flex:none;fill:none;stroke:var(--ok);stroke-width:1.2;stroke-linecap:round;stroke-linejoin:round}
.ow-diag-row.warn .ic{stroke:var(--warn)}
.ow-diag-row.bad .ic{stroke:var(--bad)}
.ow-diag-row .k{font-weight:600;color:var(--ink);margin-right:4px}
.ai-ow-agent{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}
.side-resizer{grid-column:4}
.ai-ow-sidepane,.ai-ow-siderail{grid-column:5}
.ai-ow-main .ai-ow-sidepane{background:var(--paper);padding:0}
.ow-right-pane .agent-workspace{flex:1;height:auto;min-height:0;border:0;border-radius:0;background:transparent;box-shadow:none;overflow:hidden}
.ai-ow-siderail{background:var(--panel);border-left:1px solid var(--line);display:flex;flex-direction:column;align-items:center;gap:4px;padding-top:8px;min-height:0}
.ai-siderail-btn{width:30px;height:30px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted);display:grid;place-items:center;cursor:pointer;flex:none}
.ai-siderail-btn:hover,.ai-siderail-btn.on{background:var(--surface-2);color:var(--ink)}
.ai-siderail-btn svg{width:16px;height:16px}
.ai-siderail-glyph{width:16px;height:16px;display:grid;place-items:center;font-size:11px;font-weight:600}
.ai-resizer{width:9px;justify-self:center;cursor:col-resize;background:transparent;position:relative;touch-action:none;z-index:4}
.ai-resizer::before{content:"";position:absolute;left:4px;top:0;bottom:0;width:1px;background:var(--line)}
.ai-resizer::after{content:"";position:absolute;left:-2px;top:calc(var(--resizer-y,-100px) - 38px);width:13px;height:76px;background:linear-gradient(to bottom,transparent 0%,var(--accent) 42%,var(--accent) 58%,transparent 100%) center/1px 76px no-repeat,radial-gradient(ellipse at center,var(--accent-border) 0%,transparent 72%);opacity:0;transition:opacity .12s;pointer-events:none}
.ai-resizer.glow::after,.ai-resizer.resizing::after{opacity:1}
.ai-ow-rail{background:var(--panel);display:flex;flex-direction:column;min-height:0}
.ai-ow-rail-head{display:flex;align-items:center;gap:7px;padding:12px 12px 10px;border-bottom:1px solid var(--line2);font-size:12px}
.ai-ow-rail-head span{margin-left:auto;font-size:11px;color:var(--muted)}
.ai-ow-tree{flex:1;min-height:0;overflow:auto;scrollbar-width:none;padding:4px 8px 14px}
.ai-ow-tree::-webkit-scrollbar{display:none}
.ai-ow-episode-head,.ai-ow-scene-head{display:flex;align-items:center;gap:7px;padding:0 7px;min-width:0;cursor:pointer;border-radius:8px;color:var(--sub);transition:background .12s,color .12s}
.ai-ow-episode-head{min-height:34px;margin-top:2px}
.ai-ow-episode-head:hover,.ai-ow-scene-head:hover{background:var(--surface-2);color:var(--ink)}
.ai-ow-episode-head.on,.ai-ow-scene-head.on{color:var(--ink)}
.ai-ow-episode-head.on .ow-ep-main b{color:var(--ink)}
.ai-ow-episode-head b{font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600}
.ow-ep-thumb{width:22px;height:22px;object-fit:cover;background:var(--line);flex:none;border-radius:5px}
.ow-ep-fallback{width:22px;height:22px;display:grid;place-items:center;background:var(--primary);color:var(--primary-fg);font-size:11px;font-weight:500;flex:none;border-radius:5px}
.ow-ep-main{display:flex;align-items:baseline;gap:6px;min-width:0;flex:1}
.ow-ep-main b{font-size:12.5px;font-weight:600;color:var(--sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-ep-main span{font-size:11px;color:var(--muted);flex:none}
.ai-ow-scene-head{min-height:30px;padding:0 7px 0 16px}
.ow-scene-label{font-size:12px;color:var(--sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ow-shot-list{position:relative;margin-left:22px;padding-left:8px;border-left:1px solid var(--line2)}
.ai-ow-shot{position:relative;display:flex;align-items:center;gap:8px;min-height:40px;padding:5px 7px;cursor:pointer;min-width:0;background:transparent;border-radius:8px;color:var(--sub);transition:background .12s,color .12s}
.ai-ow-shot:hover{background:var(--surface-2);color:var(--ink)}
.ai-ow-scene-head.over,.ai-ow-episode-head.over{outline:1px dashed var(--accent);outline-offset:-1px;background:var(--accent-soft)}
.ai-ow-shot.on{background:var(--primary);color:var(--primary-fg)}
.ai-ow-shot.on:hover{background:var(--primary-hover)}
.ai-ow-shot.on::before{content:"";position:absolute;left:-9px;top:50%;width:2px;height:20px;margin-top:-10px;border-radius:2px;background:var(--accent)}
.ai-ow-shot.on .ow-shot-line b{color:var(--primary-fg)}
.ai-ow-shot.on .ow-shot-line i,.ai-ow-shot.on .ow-shot-main em,.ai-ow-shot.on .ow-shot-duration{color:var(--primary-fg)}
.ai-ow-shot.on .ow-shot-grip{color:var(--primary-fg);opacity:.75}
.ai-ow-shot.on .ow-shot-thumb-empty{border-color:rgba(255,255,255,.45);color:var(--primary-fg);background:rgba(255,255,255,.16)}
.ai-ow-shot.on .ow-node-delete{color:var(--primary-fg)}
.ai-ow-shot.on .ow-node-delete:hover{background:rgba(255,255,255,.2);color:var(--primary-fg)}
.ai-ow-shot.on .shot-dot{box-shadow:0 0 0 1.5px rgba(255,255,255,.4)}
.ow-shot-grip{width:9px;flex:none;text-align:center;color:var(--muted);font-size:11px;line-height:1;cursor:grab;user-select:none;opacity:.55}
.ai-ow-shot:hover .ow-shot-grip,.ai-ow-episode-head:hover .ow-shot-grip,.ai-ow-scene-head:hover .ow-shot-grip{opacity:1}
.ow-shot-state{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;flex:none;margin-left:auto;width:26px}
.ow-shot-meta{position:relative;width:26px;height:20px;display:grid;place-items:center}
.ow-shot-meta>*{grid-area:1/1}
.ow-shot-duration{font-size:11px;line-height:1;color:var(--muted);white-space:nowrap;pointer-events:none;transition:opacity .12s}
.ow-shot-duration.hide,.ai-ow-shot:hover .ow-shot-duration,.ai-ow-shot:focus-within .ow-shot-duration{opacity:0}
.shot-dot{width:5px;height:5px;border-radius:50%;background:var(--warn);flex:none;box-shadow:0 0 0 1.5px var(--warning-soft)}
.shot-dot.ok{background:var(--ok);box-shadow:0 0 0 1.5px rgba(62,125,92,.12)}
.shot-dot.bad{background:var(--bad);box-shadow:0 0 0 1.5px var(--danger-soft)}
.ow-shot-thumbs{display:flex;flex:none;width:56px}
.ow-shot-thumbs img,.ow-shot-thumb-empty{width:56px;height:30px;object-fit:cover;background:var(--surface-2);display:block;border-radius:6px}
.ow-shot-thumb-empty{background:transparent;border:1px dashed var(--line-strong);display:grid;place-items:center;color:var(--muted);font-size:11px}
.ow-shot-main{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.ow-shot-line{display:flex;align-items:center;gap:4px;min-width:0}
.ow-shot-line i{font:11px Consolas,monospace;color:var(--muted);flex:none;font-style:normal}
.ow-shot-line b{font-size:12.5px;font-weight:500;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ow-shot-main em{font-style:normal;font-size:11px;line-height:1.3;color:var(--muted)}
.ow-node-delete{width:26px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted);cursor:pointer;flex:none;display:grid;place-items:center;opacity:0;pointer-events:none;transition:opacity .12s,background .12s,color .12s}
.ai-ow-episode-head .ow-node-delete,.ai-ow-scene-head .ow-node-delete{margin-left:auto}
.ai-ow-episode-head:hover .ow-node-delete,.ai-ow-episode-head:focus-within .ow-node-delete,.ai-ow-scene-head:hover .ow-node-delete,.ai-ow-scene-head:focus-within .ow-node-delete,.ai-ow-shot:hover .ow-node-delete,.ai-ow-shot:focus-within .ow-node-delete,.ow-node-delete.pending{opacity:1;pointer-events:auto}
.ow-node-delete:hover,.ow-node-delete.pending{background:var(--danger-soft);color:var(--danger)}
.fold{width:12px;color:var(--muted);font-size:11px;flex:none}
.ai-ow-center{min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--paper)}
.ow-side-tabs{display:flex;align-items:center;gap:8px;height:40px;min-height:40px;padding:0 12px;background:transparent;flex:none}
.ow-side-collapse{margin-left:auto;align-self:center;width:26px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted);display:grid;place-items:center;cursor:pointer;flex:none}
.ow-side-collapse:hover{background:var(--hover);color:var(--ink)}
.ow-side-collapse svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.3;stroke-linecap:round;stroke-linejoin:round}
.ow-side-pane{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}
.ow-side-cache{overflow:hidden}
.ow-side-cache>.agent-ws-root{flex:1;min-height:0;min-width:0;width:100%}
.ai-ow-shotbar{display:flex;align-items:center;gap:7px;height:40px;padding:0 13px;background:var(--panel);border-bottom:1px solid var(--line);flex:none}
.ow-shotbar-title{font-size:13px;font-weight:600;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ai-ow-scroll{flex:1;min-height:0;overflow:auto;padding:10px 12px 14px;scrollbar-width:none}
.ai-ow-scroll::-webkit-scrollbar{display:none}
.ow-card{background:var(--card);border:1px solid var(--line);border-radius:16px;box-shadow:none;margin-bottom:0;overflow:hidden}
.ow-card-head{display:flex;align-items:center;gap:6px;padding:0 16px;height:44px;min-height:44px;border-bottom:1px solid var(--line2);min-width:0}
.ow-card-head b{font-size:13px;font-weight:600}
.ow-card-head>span{font-size:11px;color:var(--muted)}
.ow-card-head>.ow-card-actions{margin-left:auto;display:flex;align-items:center;gap:4px;flex:none}
.ow-card-head .mini.icon-only{width:28px;height:28px;padding:0;display:grid;place-items:center;border-color:transparent;background:transparent;color:var(--muted)}
.ow-card-head .mini.icon-only:hover{background:var(--surface-2);color:var(--ink)}
.ow-frame-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;padding:14px 16px 16px}
.ow-frame{aspect-ratio:16/9;border:1px solid var(--line2);background:var(--card);position:relative;padding:0;cursor:pointer;border-radius:10px;overflow:hidden;transition:border-color .14s,box-shadow .14s}
.ow-frame:hover{border-color:var(--line-strong)}
.ow-frame img{width:100%;height:100%;object-fit:cover;display:block}
.ow-frame>span{display:grid;place-items:center;height:100%;color:var(--muted);font-size:17px;background:transparent;transition:color .14s,background .14s}
.ow-frame.empty{border-style:dashed;border-color:var(--line-strong);background:var(--card)}
.ow-frame.empty:hover{border-color:var(--line-strong);box-shadow:none}
.ow-frame.empty:hover>span{color:var(--ink);background:transparent}
.ow-frame.empty>span{background:transparent}
.ow-frame .ow-frame-label{position:absolute;left:6px;top:6px;font-style:normal;font-size:11px;font-weight:500;line-height:18px;padding:0 6px;background:var(--accent);color:#fff;letter-spacing:0;border-radius:6px;box-shadow:0 1px 2px rgba(13,18,28,.24)}
.ow-frame .ow-frame-index{position:absolute;right:6px;top:6px;font:11px/18px Consolas,monospace;min-width:18px;padding:0 3px;text-align:center;background:rgba(13,18,28,.6);color:#fff;border:0;border-radius:6px}
.ow-frame .x{position:absolute;right:6px;bottom:6px;font-style:normal;font-size:12px;line-height:20px;width:20px;height:20px;text-align:center;background:rgba(13,18,28,.62);color:#fff;border-radius:6px}
.ow-frame-drag{position:absolute;left:6px;bottom:6px;width:20px;height:20px;display:grid;place-items:center;background:rgba(13,18,28,.58);color:#fff;border-radius:6px;cursor:grab}
.ow-frame-drag svg{width:10px;height:10px;fill:none;stroke:currentColor;stroke-width:1.1;stroke-linecap:round}
.ow-frame.add{display:grid;place-items:center;background:var(--panel);border-style:dashed;color:var(--muted)}
.ow-frame.add>span{display:grid;place-items:center;font-size:14px;background:transparent;color:var(--muted);height:auto;width:auto}
.ow-frame .x,.ow-frame-drag{opacity:0;transition:opacity .12s}
.ow-frame:hover .x,.ow-frame:hover .ow-frame-drag,.ow-frame:focus-within .x,.ow-frame:focus-within .ow-frame-drag{opacity:1}
@media (hover:none){.ow-frame .x,.ow-frame-drag{opacity:1}}
.ow-frame.kf.dragging{opacity:.45}
.ow-frame.ref{cursor:zoom-in}
.ow-frame.ref.on{border-color:var(--ink)}
.ow-frame .ow-frame-label.ref{background:rgba(13,18,28,.62);font-weight:400;box-shadow:none;backdrop-filter:blur(4px)}
.ow-frame-check{position:absolute;top:4px;right:4px;width:16px;height:16px;border-radius:50%;border:1.5px solid var(--line-strong);background:var(--card);cursor:pointer;z-index:2}
.ow-frame-check.on{border-color:var(--ink);background:var(--ink)}
.ow-frame-check.on::after{content:'';position:absolute;inset:4px;border-radius:50%;background:var(--card)}
.ow-card-icon svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round}
.ow-frame-delete{color:var(--danger,#c2413a)}
.ow-frame-more svg{fill:currentColor;stroke:none}
.ow-frame-actions{position:relative;display:flex;gap:6px}
.ow-prompt-grid{display:grid;grid-template-columns:1fr;gap:0;padding:12px 16px 14px}
.ow-prompt{border:0;background:transparent;border-radius:0;padding:0;min-width:0;position:relative}
.ow-script-editor{width:100%;max-height:300px;overflow:auto;border:1px solid var(--line-input);outline:none;background:var(--card);border-radius:12px;padding:0 14px;scrollbar-width:none;transition:border-color .14s}
.ow-script-editor:hover{border-color:var(--line-input-hover)}
.ow-script-editor.focused{border-color:var(--accent)}
.ow-prompt-section-text{font:13px/1.82 "Segoe UI","Microsoft YaHei",sans-serif;color:var(--ink);white-space:pre-wrap;word-break:break-word;user-select:text;min-height:70px;padding:12px 0 13px;outline:none;border:0;background:transparent}
.ow-prompt-section-text.ow-prompt-section-text:focus,.ow-prompt-section-text.ow-prompt-section-text:focus-visible{outline:none;border-color:transparent;box-shadow:none}
.ow-prompt-section-text[data-empty="1"]:before{content:attr(data-placeholder);color:var(--muted);pointer-events:none}
.ow-prompt-inline-label{font:inherit;color:inherit;user-select:none}
.ow-av-card{container-type:inline-size}
.ow-av-head{height:52px;min-height:52px;padding:0 16px;gap:8px}
.ow-av-head b{font-size:13px;font-weight:600;letter-spacing:.01em}
.ow-av-head .ow-card-actions{gap:6px}
.ow-av-add{height:30px;padding:0 10px;display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line-strong);border-radius:8px;background:var(--card);color:var(--ink);font-size:12px;font-weight:500;box-shadow:none}
.ow-av-add:hover,:deep(.ow-av-add:hover){background:var(--card);border-color:var(--muted);color:var(--ink);box-shadow:none}
.ow-av-add>svg{width:12px;height:12px;flex:none;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.ow-av-add>svg.chev{width:10px;height:10px;color:var(--muted);margin-left:1px}
.ow-av-list{padding:2px 0}
.ow-av-other{border-top:1px solid var(--line2);padding:2px 0}
.ow-av-row{display:flex;align-items:center;gap:10px;min-height:54px;padding:10px 16px;border-top:1px solid var(--line2);transition:background .12s;min-width:0}
.ow-av-list>.ow-av-row:first-child,.ow-av-other>.ow-av-row:first-child{border-top:0}
.ow-av-row:hover{background:var(--hover)}
.ow-av-avatar{width:30px;height:30px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;background:var(--surface-2);color:var(--sub);font-size:10.5px;font-weight:600;border:1px solid var(--line2);flex:none;overflow:hidden;box-sizing:border-box}
.ow-av-avatar img{width:100%;height:100%;object-fit:cover;display:block}
.ow-av-row :deep(.ow-av-speaker){width:100px;height:30px;min-width:0;padding:0 8px 0 9px;display:inline-flex;align-items:center;justify-content:space-between;gap:6px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink);font-size:12px;font-weight:500;flex:none;box-shadow:none}
.ow-av-row :deep(.ow-av-speaker:hover){border-color:var(--line-strong);background:var(--card)}
.ow-av-row :deep(.ow-av-speaker:focus-visible){border-color:var(--primary);background:var(--card);box-shadow:0 0 0 2px var(--accent-soft)}
.ow-av-row .ui-field{height:30px;padding:0 8px;border-radius:8px;font-size:12px;min-width:0}
.ow-av-text{width:auto;flex:1 1 0;min-width:0}
.ow-av-emotion{width:84px;flex:none}
.ow-av-instruct{width:94px;flex:none}
.ow-av-track-main{flex:1;min-width:0;display:flex;align-items:baseline;gap:6px}
.ow-av-track-name{font-size:12px;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ow-av-track-note{font-size:10.5px;color:var(--muted);white-space:nowrap;flex:none}
.ow-voice{width:158px;height:30px;padding:0 7px 0 3px;display:flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink);flex:none;cursor:pointer;box-sizing:border-box;text-align:left;transition:border-color .12s,background .12s}
.ow-voice:hover:not(:disabled){border-color:var(--line-strong)}
.ow-voice.playing{border-color:var(--line-strong);background:var(--hover)}
.ow-voice.empty,.ow-voice:disabled{border-color:var(--line2);background:var(--hover);cursor:default}
.ow-voice.empty .ow-voice-play,.ow-voice:disabled .ow-voice-play{opacity:.35}
.ow-voice.empty .ow-wave i,.ow-voice:disabled .ow-wave i{opacity:.5}
.ow-voice-play{width:24px;height:24px;padding:0;display:grid;place-items:center;border:1px solid var(--line);border-radius:50%;background:var(--card);color:var(--ink);flex:none;box-sizing:border-box}
.ow-voice.playing .ow-voice-play{background:var(--ink);border-color:var(--ink);color:var(--card)}
.ow-voice-play svg{width:10px;height:10px;fill:currentColor;margin-left:1px}
.ow-voice-play svg:has(rect){margin-left:0}
.ow-wave{display:flex;align-items:center;gap:2px;height:18px;flex:1;min-width:0;overflow:hidden}
.ow-wave i{display:block;width:2px;border-radius:1px;background:var(--line-input);flex:none}
.ow-wave i.on{background:var(--sub)}
.ow-voice-dur{font-size:10.5px;color:var(--muted);flex:none;min-width:24px;text-align:right}
.ow-av-del{width:26px;height:26px;padding:0;display:grid;place-items:center;border:0;border-radius:6px;background:transparent;color:var(--muted);cursor:pointer;flex:none;box-shadow:none}
.ow-av-del:hover{color:var(--ink)}
.ow-av-del svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round}
.ow-av-empty{padding:14px 16px;font-size:11px;color:var(--muted)}
@container (max-width: 820px){
  .ow-av-row{gap:8px;padding-left:12px;padding-right:12px}
  .ow-av-row :deep(.ow-av-speaker){width:90px}
  .ow-av-emotion{width:66px}
  .ow-av-instruct{width:78px}
  .ow-voice{width:136px}
  .ow-voice-dur{min-width:22px}
}
.ow-dir-grid .ui-field{height:30px;font-size:12px}
.ow-dir-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px 10px;padding:4px 0}
.ow-dir-grid.quad{grid-template-columns:repeat(2,minmax(0,1fr))}
.ow-dir-field{display:flex;flex-direction:column;gap:4px;font-size:11px;color:var(--muted);min-width:0}
.ow-dir-field .ui-field{height:28px;font-size:12px}
.ow-dir-notes{width:100%;padding-top:2px}
.ow-structured-foot{padding:6px 0 8px}
.ow-action-row{display:grid;grid-template-columns:130px minmax(0,1fr) 28px;gap:8px;align-items:center;padding:7px 0;border-top:1px solid var(--line2)}
.ow-script-editor::-webkit-scrollbar{display:none}
:deep(.ow-ref-chip){display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 7px;margin:0 2px;border:1px solid var(--line);background:var(--surface-2);color:var(--ink);border-radius:7px;font-size:12px;font-weight:500;line-height:22px;white-space:nowrap;vertical-align:1px;user-select:none;max-width:230px;overflow:hidden;text-overflow:ellipsis;cursor:default}
:deep(.ow-ref-chip.dialogue){height:26px;max-width:330px;padding:0 8px;border-radius:8px;gap:5px}
:deep(.ow-ref-chip.broken){border-style:dashed;border-color:var(--bad-line);background:var(--bad-soft);color:var(--bad)}
:deep(.ow-chip-icon){display:inline-flex;align-items:center;justify-content:center;flex:none}
:deep(.ow-chip-icon svg){width:12px;height:12px;fill:none;stroke:var(--muted);stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
:deep(.ow-ref-chip.broken .ow-chip-icon svg){stroke:var(--bad)}
:deep(.ow-chip-label){overflow:hidden;text-overflow:ellipsis}
:deep(.ow-chip-speaker){font-weight:600;flex:none}
:deep(.ow-chip-quote){font-weight:400;color:var(--sub);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ow-ref-anchor{position:absolute;width:1px;height:1px;pointer-events:none}

.ow-sound-row{display:flex;align-items:center;gap:7px;padding:4px 0;min-width:0;cursor:pointer;border-radius:6px}
.ow-sound-row:hover{background:var(--surface-2)}
.ow-pick-item{position:relative}
.ow-pick-item.on{border-color:var(--ink);box-shadow:0 0 0 1px var(--ink)}
.ow-picker-tools{padding:8px 12px 0}
.ow-picker-foot{display:flex;align-items:center;justify-content:center;gap:10px}
.ow-picker-foot span{font-size:11px;color:var(--muted)}
.ow-voice-person{display:flex;flex-direction:column;gap:6px;align-items:stretch;text-align:left}
.ow-voice-person audio{width:100%;height:28px}
.ow-cast-refs{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px;padding:9px 11px}
.ow-cast-ref{position:relative;border:1px solid var(--line2);border-radius:10px;overflow:hidden;background:var(--surface-2)}
.ow-cast-ref-open{display:block;width:100%;padding:0;border:0;background:var(--paper);cursor:zoom-in}
.ow-cast-ref img{width:100%;height:120px;object-fit:contain;display:block;background:var(--paper)}
.ow-cast-ref-tag{position:absolute;left:6px;bottom:6px;padding:1px 5px;border-radius:4px;background:rgba(0,0,0,.55);color:#fff;font-size:11px;line-height:1.4;pointer-events:none}
.ow-cast-ref .ow-result-missing{min-height:120px}
.ow-result-missing{display:flex;align-items:center;justify-content:center;min-height:90px;border-radius:6px;background:var(--surface-2);color:var(--muted);font-size:11px;padding:10px;text-align:center}
.ow-result-check{position:absolute;top:12px;right:12px;width:16px;height:16px;border-radius:50%;border:1.5px solid var(--line-strong);background:var(--card);padding:0;cursor:pointer;z-index:2}
.ow-result-check.on{border-color:var(--ink);background:var(--ink)}
.ow-result-check.on::after{content:'';position:absolute;inset:4px;border-radius:50%;background:var(--card)}
.ow-result-delete{margin-left:auto;color:var(--danger,#c2413a)}
.ow-platform-results{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:6px;padding:10px 11px 11px}
.ow-result-tile{position:relative;border:1px solid var(--line);border-radius:5px;overflow:hidden;background:var(--card);min-width:0}
.ow-result-tile.on{border-color:var(--ink);box-shadow:inset 0 0 0 1px var(--ink)}
.ow-result-media{position:relative;aspect-ratio:16/9;background:var(--surface-2)}
.ow-result-media img,.ow-result-media video{width:100%;height:100%;object-fit:cover;display:block;cursor:zoom-in}
.ow-result-media video{object-fit:contain;background:#000}
.ow-result-play{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:34px;height:34px;border-radius:50%;display:grid;place-items:center;background:rgba(5,7,10,.5);border:1px solid rgba(255,255,255,.24);backdrop-filter:blur(6px);color:#fff;pointer-events:none;z-index:1}
.ow-result-play svg{width:12px;height:12px;fill:currentColor;stroke:none;margin-left:1px}
.lightbox-video{display:inline-block;max-width:86vw;max-height:82vh;border-radius:8px;background:#000;box-shadow:0 20px 60px rgba(0,0,0,.35);outline:none;overflow:hidden}
.lightbox-video :deep(video){max-width:86vw;max-height:82vh;width:auto;height:auto;display:block}
.ow-result-media .ow-result-missing{min-height:0;height:100%;border-radius:0;font-size:11px;padding:6px}
.ow-result-media .ow-result-check{top:4px;right:4px;width:14px;height:14px;border-color:rgba(255,255,255,.55);background:rgba(5,7,10,.45)}
.ow-result-media .ow-result-check.on{border-color:var(--ink);background:var(--ink)}
.ow-result-actions{position:absolute;left:4px;right:4px;bottom:4px;display:flex;gap:3px;opacity:0;transition:opacity .12s}
.ow-result-tile:hover .ow-result-actions,.ow-result-tile:focus-within .ow-result-actions{opacity:1}
.ow-result-actions .mini{height:20px;padding:0 6px;font-size:11px;background:rgba(5,7,10,.62);border-color:rgba(255,255,255,.22);color:#fff}
.ow-result-cap{height:23px;display:flex;align-items:center;gap:5px;padding:0 5px;font-size:11px;color:var(--muted);min-width:0}
.ow-result-cap b{font-weight:500;color:var(--sub);flex:none}
.ow-result-cap em{font-style:normal;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-result-cap .shot-dot{margin-left:auto;width:4px;height:4px;flex:none}
.ow-sound-row>div{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.ow-sound-row b{font-size:11px;font-weight:600;color:var(--ink)}
.ow-sound-row span{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-sound-row>em{font-style:normal;font-size:11px;color:var(--muted);flex:none}
.ow-detail-empty{font-size:11px;color:var(--muted);padding:5px 0}


.ow-cast-voice{display:flex;flex-direction:column;gap:7px;padding:9px 11px}
.ow-cast-voice .ow-cast-form{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:0}
.ow-cast-voice .ow-cast-form label.wide{grid-column:1/-1}
.ow-cast-voice audio{width:100%;height:30px}
.ow-cast-voice-meta{font-size:11px;color:var(--muted)}
.ow-cast-voice .mini{align-self:flex-start}
.ow-speaker-list{display:flex;flex-wrap:wrap;gap:6px;padding:2px 0}
.ow-speaker{display:flex;flex-direction:column;align-items:flex-start;gap:1px;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--ink);cursor:pointer;text-align:left}
.ow-speaker b{font-size:12px;font-weight:600}
.ow-speaker span{font-size:11px;color:var(--muted)}
.ow-speaker.on{border-color:var(--accent-border);background:var(--accent-soft)}
.ow-speaker:hover{background:var(--surface-2)}
.ow-tabs{align-self:flex-start;margin:10px 10px 6px}
.ow-filter{margin:4px 9px 8px;height:30px;display:flex;align-items:center;gap:6px;padding:0 9px;border:1px solid var(--line-input);border-radius:8px;background:var(--card);color:var(--muted);flex:none;transition:border-color .14s,box-shadow .14s}
.ow-filter:hover{border-color:var(--line-input-hover)}
.ow-filter:focus-within{background:var(--card);border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-soft)}
.ow-filter svg{width:14px;height:14px;flex:none;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round}
.ow-filter input{flex:1;min-width:0;border:0;background:transparent;padding:0;font:inherit;font-size:11px;color:var(--ink);outline:none}
.ow-filter input:focus,.ow-filter input:focus-visible{border:0;border-radius:0;background:transparent;box-shadow:none;outline:none}
.ow-filter input::placeholder{color:var(--muted)}
.ow-filter .kbd{flex:none}
.ow-cast-rail-list{flex:1;min-height:0;overflow:auto;padding:2px 6px 10px;scrollbar-width:none}
.ow-cast-rail-list::-webkit-scrollbar{display:none}
.ow-cast-rail-row{position:relative;display:flex;min-width:0}
.ow-cast-rail-item{display:flex;align-items:center;gap:7px;width:100%;text-align:left;border:0;border-radius:5px;background:transparent;padding:5px 30px 5px 6px;cursor:pointer;min-width:0;transition:background .12s,color .12s}
.ow-cast-map-dot{width:5px;height:5px;border-radius:50%;background:var(--warn);flex:none;margin-left:auto;margin-right:4px}
.ow-cast-map-dot.on{background:var(--ok)}
.ow-cast-delete{position:absolute;right:2px;top:50%;transform:translateY(-50%);width:24px;height:24px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--muted);cursor:pointer;display:grid;place-items:center;opacity:0;pointer-events:none;transition:opacity .12s,background .12s,color .12s;z-index:1}
.ow-cast-rail-row:hover .ow-cast-delete,.ow-cast-rail-row:focus-within .ow-cast-delete,.ow-cast-rail-row .ow-cast-delete.pending{opacity:1;pointer-events:auto}
.ow-cast-delete:hover,.ow-cast-delete.pending{background:var(--danger-soft);color:var(--danger)}
.ow-cast-rail-item:hover{background:var(--surface-2)}
.ow-cast-rail-item.on{background:var(--accent-soft)}
.ow-cast-rail-item.on b,.ow-cast-rail-item.on small{color:var(--accent-deep)}
.ow-cast-rail-item img,.ow-cast-rail-item .ow-cast-avatar{width:24px;height:28px;object-fit:cover;background:var(--surface-2);display:grid;place-items:center;color:var(--muted);font-size:11px;flex:none;border-radius:3px}
.ow-cast-rail-main{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.ow-cast-rail-main b{font-size:11.5px;font-weight:500;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-ep-add-card,.ow-scene-add-card,.ow-shot-add-card{display:flex;align-items:center;gap:6px;border:1px dashed var(--line);background:transparent;color:var(--muted);cursor:pointer;text-align:left;border-radius:5px;transition:border-color .12s,color .12s,background .12s}
.ow-ep-add-card{width:100%;margin:4px 0;padding:5px 6px}
.ow-scene-add-card{width:calc(100% - 16px);margin:4px 0 6px 16px;padding:5px 6px}
.ow-shot-add-card{width:100%;margin:3px 0 4px;padding:4px 5px}
.ow-ep-add-card:hover,.ow-scene-add-card:hover,.ow-shot-add-card:hover{border-color:var(--accent-border);color:var(--accent-deep);background:var(--surface-2)}
.ow-ep-add-card span,.ow-scene-add-card span,.ow-shot-add-card span{width:18px;height:18px;display:grid;place-items:center;font-size:12px;flex:none}
.ow-ep-add-card b,.ow-scene-add-card b,.ow-shot-add-card b{font-size:11px;font-weight:500}
.ow-cast-add-card{display:flex;align-items:center;gap:6px;width:100%;margin:3px 0 5px;padding:5px 6px;border:1px dashed var(--line);background:transparent;color:var(--muted);cursor:pointer;text-align:left;border-radius:5px;transition:border-color .12s,color .12s,background .12s}
.ow-cast-add-card:hover{border-color:var(--accent-border);color:var(--accent-deep);background:var(--surface-2)}
.ow-cast-add-card span{width:24px;height:28px;display:grid;place-items:center;font-size:13px;color:inherit;flex:none}
.ow-cast-add-card b{font-size:11px;font-weight:500}
.ow-cast-filters{display:flex;gap:2px;padding:4px 6px 2px;flex:none;border-bottom:1px solid var(--line);margin-bottom:4px}
.ow-cast-filter{border:0;background:transparent;color:var(--muted);font-size:11px;padding:3px 6px;border-radius:5px;cursor:pointer;display:flex;align-items:center;gap:4px}
.ow-cast-filter span{font-size:11px;color:var(--muted)}
.ow-cast-filter:hover{background:var(--surface-2)}
.ow-cast-filter.on{background:var(--accent-soft);color:var(--accent-deep)}
.ow-cast-filter.on span{color:var(--accent-deep)}
.ow-cast-rail-main small{font-size:11px;color:var(--muted);line-height:12px}
.ow-scene-ref{display:flex;gap:10px;padding:8px}
.ow-scene-ref-art{width:120px;height:90px;flex:none;background:var(--line);display:grid;place-items:center;color:var(--muted);font-size:11px;overflow:hidden}
.ow-scene-ref-art img{width:100%;height:100%;object-fit:cover}
.ow-scene-ref-main{display:flex;flex-direction:column;gap:6px;min-width:0}
.ow-scene-ref-main p{margin:0;font-size:11px;line-height:1.5;color:var(--muted)}
.ow-scene-ref-actions{display:flex;gap:6px}
.ow-scene-ref-modal{width:640px;max-height:80vh}
.ow-scene-ref-list{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;padding:10px;overflow:auto;max-height:56vh}
.ow-scene-ref-item{display:flex;flex-direction:column;gap:4px;border:1px solid var(--line);background:var(--card);padding:4px;cursor:pointer;text-align:left;border-radius:6px;min-width:0}
.ow-scene-ref-item img,.ow-scene-ref-fallback{width:100%;height:96px;object-fit:cover;background:var(--line);display:grid;place-items:center;color:var(--muted);font-size:12px;border-radius:4px}
.ow-scene-ref-item b{font-size:11px;font-weight:600;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-scene-ref-item.on{border-color:var(--ink);background:var(--accent-soft)}
.ow-scene-ref-modal footer{flex:none}
.ow-view-map-trigger{margin-left:auto;flex:none}
.ow-view-map-modal{width:760px;max-height:84vh}
.ow-view-map-modal header>span{font-size:11px;color:var(--muted);margin-left:2px}
.ow-view-map-body{display:grid;grid-template-columns:220px minmax(0,1fr);min-height:360px;max-height:60vh;overflow:hidden}
.ow-view-map-people{display:flex;flex-direction:column;gap:3px;padding:8px;border-right:1px solid var(--line2);overflow:auto;scrollbar-width:none;background:var(--panel)}
.ow-view-map-person{display:flex;align-items:center;gap:6px;border:1px solid transparent;background:transparent;padding:5px;text-align:left;cursor:pointer;border-radius:6px;min-width:0}
.ow-view-map-person:hover{background:var(--surface-2)}
.ow-view-map-person.on{background:var(--card);border-color:var(--accent-border)}
.ow-view-map-person img,.ow-view-map-person .ow-cast-avatar{width:28px;height:32px;object-fit:cover;background:var(--line);display:grid;place-items:center;color:var(--muted);font-size:11px;flex:none}
.ow-view-map-person>span:last-child{display:flex;flex-direction:column;gap:1px;min-width:0}
.ow-view-map-person b{font-size:11px;font-weight:600;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-view-map-person em{font-style:normal;font-size:11px;color:var(--muted)}
.ow-view-map-preview{padding:10px;overflow:auto;min-width:0;background:var(--paper)}
.ow-view-map-title{display:flex;align-items:center;gap:8px;margin-bottom:6px;font-size:11px;color:var(--muted)}
.ow-view-map-title b{font-size:12px;color:var(--ink)}
.ow-view-map-modal footer{flex:none}

.ow-cast-center{background:var(--paper)}
.ow-cast-detail-head{display:flex;align-items:center;gap:9px;height:40px;min-height:40px;padding:0 13px;background:var(--panel);border-bottom:1px solid var(--line);flex:none;min-width:0}
.ow-cast-detail-head img,.ow-cast-detail-head>.ow-cast-avatar{width:32px;height:40px;object-fit:cover;background:var(--line);display:grid;place-items:center;color:var(--muted);font-size:11px;flex:none}
.ow-cast-detail-head>div{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.ow-cast-detail-head b{font-size:13px;color:var(--ink)}
.ow-cast-detail-head span{font-size:11px;color:var(--muted)}
.ow-cast-detail-head .mini{flex:none}
.ow-cast-form{display:flex;flex-direction:column;gap:11px;padding:14px 16px}
.ow-cast-form label{display:flex;flex-direction:column;gap:6px}
.ow-cast-form label>span{font-size:11.5px;color:var(--muted)}
.ow-cast-form textarea{height:84px;max-height:160px}
.ow-cast-form .ui-field{background:var(--card);border-color:var(--line-input);border-radius:10px;padding:0 11px;font-size:12.5px}
.ow-cast-form input.ui-field{height:32px}
.ow-cast-form textarea.ui-field{height:auto;min-height:84px;padding:10px 11px;line-height:1.7}
.ow-cast-form .ui-field:hover{border-color:var(--line-input-hover)}
.ow-cast-form .ui-field:focus,.ow-cast-form .ui-field:focus-visible{background:var(--card);border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-soft)}
.ow-cast-form .ui-field[disabled]{opacity:.62;background:var(--surface-2)}
.ow-cast-form .ui-select-trigger{width:100%;height:32px;border-radius:10px;font-size:12.5px;padding:0 11px}
.ow-view-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;padding:10px}
.ow-view-grid figure{margin:0;border:1px solid var(--line2);background:var(--card);min-width:0}
.ow-view-art{aspect-ratio:3/4;background:var(--surface-2);display:grid;place-items:center;overflow:hidden}
.ow-view-art img{width:100%;height:100%;object-fit:contain;display:block}
.ow-view-art span{font-size:11px;color:var(--muted)}
.ow-view-grid figcaption{padding:4px 6px;font-size:11px;color:var(--sub);border-top:1px solid var(--line2);background:var(--panel)}
.ow-ind-info{display:grid;grid-template-columns:1fr 1fr;gap:0 14px;padding:8px 10px;font-size:11px}
.ow-ind-info>div{display:flex;gap:6px;padding:4px 0;border-bottom:1px dashed var(--line2);min-width:0}
.ow-ind-info>div.wide{grid-column:1/-1}
.ow-ind-info span{width:36px;flex:none;color:var(--muted)}
.ow-ind-info b{font-weight:500;color:var(--ink);overflow:hidden;text-overflow:ellipsis;word-break:break-word}
.ow-audio{display:none}
.ai-ow-agent{min-height:0;background:var(--paper);display:flex;flex-direction:column}
.ai-ow-empty{padding:30px;text-align:center;color:var(--muted);font-size:11px}
.ow-modal header{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line);font-size:12px}
.ai-source-search{flex:1;display:flex;min-width:0}
.ow-modal header .mini{margin-left:auto}
:global(.ui-dialog.ow-script-modal){width:min(760px,calc(100vw - 48px))}
.ow-script-body{flex:1;min-height:0;overflow:auto;padding:14px 16px;background:var(--card)}
.ow-script-empty{padding:24px;text-align:center;color:var(--muted);font-size:12px}
.ow-modal textarea{flex:1;min-height:320px;border:0;resize:none;padding:12px;font-size:12px;line-height:1.7;background:var(--card);outline:none}
.ow-modal textarea:focus-visible{box-shadow:none}
.ow-source-list{max-height:380px;overflow:auto;padding:7px;display:flex;flex-direction:column;gap:3px}
.ow-source{display:flex;align-items:center;gap:8px;border:1px solid var(--line);background:var(--card);padding:6px 8px;font-size:11px;color:var(--sub);text-align:left;cursor:pointer;border-radius:6px;min-width:0}
.ow-source.on{border-color:var(--ink);background:var(--accent-soft)}
.ow-source img,.ow-source-glyph{width:36px;height:36px;border-radius:6px;object-fit:cover;background:var(--surface-2);border:1px solid var(--line2);flex:none}
.ow-source-glyph{display:grid;place-items:center;color:var(--muted);font-size:11px}
.ow-source-main{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.ow-source-main b{font-weight:500;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-source-main em{font-style:normal;font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-source-extra{margin-left:auto;font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-check-box{width:18px;height:18px;border:1px solid var(--line-strong);border-radius:5px;background:var(--card);color:var(--primary-fg);display:grid;place-items:center;font-size:11px;line-height:1;flex:none}
.ow-check-box.on{background:var(--ink);border-color:var(--ink);color:var(--card)}
.ow-cast-modal{width:560px}
.ow-cast-add{display:flex;gap:5px;padding:8px}
.ow-cast-add input{flex:1;min-width:0}
.ow-cast-list{padding:0 8px 8px;display:flex;flex-direction:column;max-height:420px;overflow:auto;scrollbar-width:none}
.ow-cast-row{display:flex;align-items:center;gap:7px;border-bottom:1px dashed var(--line2);padding:6px 2px;min-width:0}
.ow-cast-row img,.ow-cast-avatar{width:34px;height:34px;object-fit:cover;flex:none;background:var(--line);display:grid;place-items:center;font-size:11px;color:var(--muted)}
.ow-cast-main{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.ow-cast-main b{font-size:11px;color:var(--ink);font-weight:500}
.ow-cast-main span{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-cast-main em{font-style:normal;font-size:11px;color:var(--accent-deep)}
.ow-cast-row .mini{flex:none}
.ow-cast-picker{padding:8px;display:flex;flex-direction:column;gap:3px;max-height:430px;overflow:auto}
.ow-cast-picker-head{display:flex;align-items:center;gap:8px;font-size:11px;margin-bottom:3px}
.ow-cast-picker-head .mini{margin-left:auto}
.ow-cast-picker .ow-source img{width:34px;height:34px}
.ow-export{padding:10px 12px}
.ow-export label{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--sub);padding:4px 0}
.ai-ow-ind-refs{border-top:1px solid var(--line)}
.ai-ow-ind-refs .ai-ow-rail-head{padding:7px 9px;border-bottom:1px solid var(--line2)}
.ai-ind-source{display:flex;align-items:center;gap:6px;padding:4px 9px;font-size:11px;color:var(--muted);min-width:0}
.ai-ind-source img{width:26px;height:26px;object-fit:cover;background:var(--line);flex:none}
.ai-ind-source .ow-cast-main b{font-size:11px}
.ow-empty-actions{display:flex;gap:6px;justify-content:center;margin-top:7px}
.ai-settings-body{padding:8px 12px 12px;overflow:auto;max-height:70vh}
.ai-modal-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line)}
.ai-modal-head h3{font-size:13px;font-weight:600}
.ai-modal-head p{font-size:11px;color:var(--muted);margin-top:1px}
.ai-x{margin-left:auto;border:0;background:none;font-size:14px;color:var(--muted);cursor:pointer}
.ai-side-sec{border-bottom:1px dashed var(--line2);padding:8px 0}
.ai-side-sec:last-child{border-bottom:0}
.ai-side-head{display:flex;align-items:center;gap:8px;margin-bottom:5px;font-size:11px}
.ai-side-head span{margin-left:auto;font-size:11px;color:var(--muted)}
.ai-model-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:5px}
.ai-model-btn{display:flex;flex-direction:column;align-items:flex-start;gap:1px;border:1px solid var(--line);background:var(--card);padding:5px 7px;cursor:pointer;text-align:left;border-radius:6px}
.ai-model-btn b{font-size:11px;color:var(--ink)}
.ai-model-btn span{font-size:11px;color:var(--muted)}
.ai-model-btn.on{border-color:var(--accent);background:var(--accent-soft)}
.ai-spec-row{display:flex;align-items:center;gap:8px;padding:3px 0;font-size:11px;color:var(--sub)}
.ai-spec-row span{width:42px;color:var(--muted)}
.ai-spec-row .ui-field{flex:1;min-width:0}
.ai-kv{display:flex;align-items:center;gap:8px;font-size:11px;color:var(--sub);padding:2px 0}
.ai-kv span{width:84px;color:var(--muted)}
.ai-side-sec .mini{margin-top:4px}

[data-theme="dark"] .ow-frame,[data-theme="dark"] .ow-source,[data-theme="dark"] .ow-modal textarea,[data-theme="dark"] .ai-model-btn{background:var(--card);color:var(--ink)}
[data-theme="dark"] .ai-ow-episode-head.on,[data-theme="dark"] .ai-ow-scene-head.on{background:var(--card);color:var(--ink)}
[data-theme="dark"] .ai-ow-episode-head,[data-theme="dark"] .ai-ow-scene-head,[data-theme="dark"] .ow-frame>span,[data-theme="dark"] .ow-frame.add{background:var(--surface-2)}
[data-theme="dark"] :deep(.ow-ref-chip){background:var(--surface-2);border-color:var(--line);color:var(--ink)}
[data-theme="dark"] :deep(.ow-ref-chip.broken){background:var(--bad-soft);border-color:var(--bad-line);color:var(--bad)}
[data-theme="dark"] .ow-ep-thumb{background:var(--surface-2)}
[data-theme="dark"] .ow-frame.empty,[data-theme="dark"] .ow-frame.add{background:var(--surface-2)}
[data-theme="dark"] .ow-cast-rail-item.on,[data-theme="dark"] .ow-view-grid figure{background:var(--card);color:var(--ink)}
[data-theme="dark"] .ow-cast-rail-item:hover{background:var(--surface-2)}
[data-theme="dark"] .ow-ep-add-card:hover,[data-theme="dark"] .ow-scene-add-card:hover,[data-theme="dark"] .ow-cast-add-card:hover,[data-theme="dark"] .ow-view-map-people{background:var(--surface-2)}
[data-theme="dark"] .ow-view-map-person.on{background:var(--card);color:var(--ink)}
[data-theme="dark"] .ow-view-grid figcaption{background:var(--surface-2)}
[data-theme="dark"] .ow-cast-avatar{background:var(--surface-2)}
[data-theme="dark"] .ow-sound-row:hover{background:var(--surface-2)}
[data-theme="dark"] .ai-ow-shot:not(.on):hover,[data-theme="dark"] .ai-model-btn.on{background:var(--accent-soft)}
[data-theme="dark"] .ow-frame>span{color:var(--sub)}

@media (max-width:1200px){
  .ow-frame-grid{gap:7px;padding:10px 12px}
  .ow-frame-grid{grid-template-columns:repeat(auto-fill,minmax(118px,1fr))}
}

.ow-link-btn{font-size:11px;color:var(--sub);padding:2px 6px;border:0;border-radius:5px;background:transparent;cursor:pointer}
.ow-link-btn:hover{background:var(--surface-2);color:var(--ink)}
.ow-stage-filters{padding:0 9px 8px;flex:none}
.ow-stage-row{display:flex;align-items:center;gap:6px;min-width:0}
.ow-stage-seg{flex:none;min-width:0;max-width:100%;overflow-x:auto;scrollbar-width:none}
.ow-stage-seg::-webkit-scrollbar{display:none}
.ow-stage-seg button{padding:0 4px;gap:2px;font-size:11px}
.ow-stage-seg button em{font-style:normal;font-size:9.5px;color:var(--muted);font-weight:400}
.ow-stage-seg button.on em{color:var(--primary-fg);opacity:.8}
.ow-stage-detail-btn{width:30px;height:30px;margin-left:auto;padding:0;border:1px solid var(--line2);border-radius:6px;background:var(--card);color:var(--sub);display:grid;place-items:center;cursor:pointer;flex:none;transition:border-color .12s,background .12s,color .12s}
.ow-stage-detail-btn:hover{border-color:var(--line-strong);color:var(--ink)}
.ow-stage-detail-btn.active{border-color:var(--primary);background:var(--info-soft)}
.ow-stage-detail-btn svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.ow-stage-detail-btn .shot-dot{width:5px;height:5px;box-shadow:none}
.ow-stage-chip-row{display:flex;align-items:center;margin-top:6px}
.ow-stage-chip{height:22px;padding:0 3px 0 8px;border-radius:6px;border:1px solid var(--info-border);background:var(--info-soft);display:inline-flex;align-items:center;gap:5px;font-size:11px;color:var(--ink);font-weight:500}
.ow-stage-chip .shot-dot{width:5px;height:5px;box-shadow:none}
.ow-stage-chip button{width:16px;height:16px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--muted);display:grid;place-items:center;cursor:pointer}
.ow-stage-chip button:hover{background:var(--surface-3);color:var(--ink)}
.ow-status-menu{width:208px;padding:1px 1px 2px}
.ow-status-menu-head{display:flex;align-items:center;justify-content:space-between;padding:4px 8px 6px;font-size:11px;color:var(--muted)}
.ow-status-menu-head b{font-size:11px;font-weight:600;color:var(--sub)}
.ow-status-menu-head .ow-link-btn{padding:2px 0;color:var(--accent)}
.ow-status-sec{padding:2px 0}
.ow-status-sec+.ow-status-sec{border-top:1px solid var(--line2);margin-top:4px;padding-top:5px}
.ow-status-sec-head{display:flex;align-items:center;gap:5px;padding:3px 8px 4px;font-size:10.5px;color:var(--muted);font-weight:500}
.ow-status-sec-head em{font-style:normal;margin-left:auto;font-weight:400;font-size:10.5px}
.ow-status-item{width:100%;height:28px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:var(--ink);display:flex;align-items:center;gap:7px;font-size:12px;cursor:pointer;text-align:left}
.ow-status-item:hover{background:var(--menu-hover)}
.ow-status-item.on{background:var(--surface-2);font-weight:600}
.ow-status-item:disabled{opacity:.42;cursor:default}
.ow-status-item:disabled:hover{background:transparent}
.ow-status-item em{margin-left:auto;font-style:normal;font-size:11px;color:var(--muted);font-weight:400;font-variant-numeric:tabular-nums}
.ow-status-item.on em{color:var(--sub)}
.ow-status-item .shot-dot{box-shadow:none;width:5px;height:5px}
.ow-status-item:disabled .shot-dot{animation:none}
.ow-status-check{width:12px;color:var(--accent);font-size:11px;line-height:12px;flex:none;text-align:center;font-weight:700}
.ow-batch-top{display:flex;align-items:center;gap:7px;padding:0 11px 6px;font-size:11px;color:var(--muted);flex:none}
.ow-batch-top b{font-weight:500;color:var(--sub)}
.ow-batch-top .ow-link-btn{margin-left:auto;flex:none;padding-right:0}
.ow-row-check{width:14px;height:14px;border:1px solid var(--line-strong);border-radius:4px;background:var(--card);display:inline-grid;place-items:center;flex:none;position:relative;padding:0;cursor:pointer}
.ow-row-check::before{content:"";position:absolute;inset:-7px}
.ow-row-check.on{background:var(--primary);border-color:var(--primary)}
.ow-row-check.on::after{content:"";width:7px;height:4px;border-left:1.5px solid var(--primary-fg);border-bottom:1.5px solid var(--primary-fg);transform:rotate(-45deg) translateY(-1px)}
.ow-row-check.partial{border-color:var(--primary);background:var(--card)}
.ow-row-check.partial::after{content:"";width:7px;height:1.5px;background:var(--primary);border-radius:2px}
.ow-row-check:focus-visible{outline:none;box-shadow:0 0 0 1px var(--accent)}
.ai-ow-shot{padding:4px 6px;gap:7px;min-height:44px}
.ai-ow-shot.on .ow-row-check{border-color:rgba(255,255,255,.7);background:transparent}
.ai-ow-shot.on .ow-row-check.on{background:#fff;border-color:#fff}
.ai-ow-shot.on .ow-row-check.on::after{border-color:var(--primary)}
.ai-ow-shot.on .ow-row-check.partial{border-color:#fff;background:transparent}
.ai-ow-shot.on .ow-row-check.partial::after{background:#fff}
.ai-ow-shot.on .shot-dot{background:#fff;box-shadow:none}
.ai-ow-shot.on .ow-shot-status{color:rgba(255,255,255,.84)}
.ow-shot-status{display:flex;align-items:center;gap:4px;font-style:normal;font-size:10.5px;line-height:14px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-shot-status .shot-dot{width:5px;height:5px;box-shadow:none}
.ow-shot-state{display:flex;align-items:center;justify-content:flex-end;width:26px}
.shot-dot.info{background:var(--info);box-shadow:0 0 0 1.5px var(--info-soft);animation:ow-pulse 1.6s ease-in-out infinite}
.shot-dot.todo{background:var(--muted);box-shadow:0 0 0 1.5px var(--line2);opacity:.7}
.ow-badge.info{color:var(--info);border-color:var(--info-border);background:var(--info-soft)}
.ow-badge.todo{color:var(--sub);border-color:var(--line);background:var(--surface-2)}
@keyframes ow-pulse{50%{opacity:.4}}
.ow-batch-dock{flex:none;margin:6px 8px 2px;padding:9px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
.ow-batch-dock-head{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--muted);margin-bottom:7px;min-width:0}
.ow-batch-dock-head b{color:var(--ink);font-weight:600}
.ow-batch-dock-head span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ow-batch-dock-head .ow-link-btn{margin-left:auto;flex:none}
.ow-batch-actions{display:flex;gap:5px}
.ow-batch-actions .mini{flex:1 1 0;justify-content:center;height:26px;font-size:11.5px}
.ow-batch-note{font-size:10.5px;color:var(--muted);margin-top:6px;line-height:15px}
.ow-prompt-status{flex:none;height:18px;padding:0 6px;border-radius:4px;font-size:11px;line-height:16px;border:1px solid var(--line);background:var(--surface-2);color:var(--muted)}
.ow-prompt-status.passed{color:var(--ok);border-color:var(--ok-line);background:var(--ok-soft)}
.ow-prompt-status.review{color:var(--warn);border-color:var(--warn-line);background:var(--warn-soft)}
.ow-prompt-status.rewrite{color:var(--bad);border-color:var(--bad-line);background:var(--bad-soft)}
.ow-prompt-foot{display:flex;align-items:center;gap:8px;padding:8px 16px 10px;min-height:34px}
.ow-prompt-hint{padding:0;font-size:11px;line-height:16px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ow-prompt-hint.passed{color:var(--ok)}
.ow-prompt-hint.review{color:var(--warn)}
.ow-prompt-hint.rewrite{color:var(--bad)}
.ow-raw-link{margin-left:auto;flex:none;display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 7px;border-color:transparent;background:transparent;color:var(--sub);box-shadow:none;font-weight:500}
.ow-raw-link:hover:not(:disabled){background:var(--surface-2);border-color:transparent;color:var(--ink)}
.ow-raw-link svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round;flex:none}
.ow-summary-tags{display:flex;flex-wrap:wrap;gap:4px;padding:0 16px 12px;min-height:36px}
.ow-summary-tag{height:24px;padding:0 9px;border-radius:7px;border:0;background:var(--surface-2);color:var(--sub);font-size:11.5px;line-height:24px;white-space:nowrap;display:inline-flex;align-items:center;gap:4px}
.ow-summary-tag.broken{color:var(--bad);background:var(--bad-soft)}
.ow-prompt-warn{padding:8px 16px 0;font-size:11px;line-height:1.45;color:var(--warn);font-weight:500}
.ow-batch-body .ow-batch-warn{color:var(--warn);font-weight:500;margin:0}
.ow-summary-ic{display:inline-flex;align-items:center;justify-content:center}
.ow-summary-ic svg{width:11px;height:11px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
:global(.ui-dialog.ow-prompt-raw-modal){width:min(860px,calc(100vw - 48px));max-height:min(780px,calc(100vh - 56px));padding:0;overflow:hidden;display:flex;flex-direction:column}
.ow-raw-ro{height:19px;padding:0 6px;border-radius:4px;background:var(--surface-2);color:var(--sub);font-size:10.5px;line-height:19px}
.ow-raw-meta{display:flex;align-items:center;gap:6px;padding:10px 16px;border-bottom:1px solid var(--line2);flex-wrap:wrap}
.ow-raw-pill{height:22px;padding:0 8px;border-radius:6px;background:var(--surface-2);color:var(--sub);font-size:11px;line-height:22px;white-space:nowrap}
.ow-raw-note{margin-left:auto;font-size:11px;color:var(--muted)}
.ow-raw-body{flex:1;min-height:0;overflow:auto;padding:16px 18px;scrollbar-width:none}
.ow-raw-body::-webkit-scrollbar{display:none}
.ow-raw-text{margin:0;font:12.5px/1.85 "Segoe UI","Microsoft YaHei",sans-serif;color:var(--ink);white-space:pre-wrap;word-break:break-word;user-select:text}
.ow-raw-foot{padding:10px 16px;border-top:1px solid var(--line2);display:flex;align-items:center;gap:8px}
.ow-raw-tip{font-size:11px;color:var(--muted);line-height:1.5;min-width:0}
.ow-raw-actions{margin-left:auto;display:flex;gap:6px;flex:none}
.ow-restore-btn,.ow-regen-btn,.ow-approve-btn{display:inline-flex;align-items:center;gap:5px}
.ow-restore-btn,.ow-regen-btn{background:var(--card);border:1px solid var(--line-strong);color:var(--ink);box-shadow:none}
.ow-restore-btn:hover:not([disabled]),.ow-regen-btn:hover:not([disabled]){background:var(--card);border-color:var(--muted);color:var(--ink);box-shadow:none}
.ow-restore-btn[disabled],.ow-regen-btn[disabled]{background:var(--card);border:1px solid var(--line);color:var(--muted);opacity:.55;box-shadow:none}
.ow-spinner{width:12px;height:12px;border:1.5px solid var(--line-strong);border-top-color:var(--accent);border-radius:50%;animation:ow-spin .8s linear infinite;flex:none;display:inline-block}
@keyframes ow-spin{to{transform:rotate(360deg)}}
.ow-result-tile.current{border-color:var(--accent)}
.ow-result-tile.adopted{background:linear-gradient(180deg,var(--info-soft),var(--card) 54%)}
.ow-result-tile.stale .ow-result-media video,.ow-result-tile.stale .ow-result-media img{filter:grayscale(.55) brightness(.82)}
.ow-result-flag{position:absolute;left:4px;top:4px;height:20px;padding:0 6px;border-radius:5px;background:var(--primary);color:var(--primary-fg);font-size:10.5px;font-weight:500;display:inline-flex;align-items:center;gap:4px;z-index:1;pointer-events:none}
.ow-result-flag.stale{background:rgba(12,15,22,.68);color:#FFDDA6;backdrop-filter:blur(4px)}
.ow-result-actions.always{opacity:1}
.ow-result-actions .mini:disabled{opacity:.5}
.ow-result-pending{display:flex;align-items:center;gap:8px;padding:14px 16px;font-size:12px;color:var(--muted)}
.ow-platform-results.candidates{grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px;padding:12px 14px 12px}
.ow-platform-results.candidates .ow-result-tile{border-radius:10px}
.ow-platform-results.candidates .ow-result-cap{height:28px;padding:0 9px;font-size:11.5px;gap:6px}
.ow-platform-results.candidates .ow-result-media .ow-result-check{top:7px;right:7px}
.ow-platform-results.candidates .ow-result-flag{left:8px;top:8px;height:21px}
.ow-cand-actions{display:flex;align-items:center;gap:6px;padding:0 9px 9px;min-height:32px}
.ow-cand-actions .mini{height:24px;padding:0 10px;font-size:11px}
.ow-cand-actions .mini:not(.primary){background:var(--card);border-color:var(--line);color:var(--ink)}
.ow-cand-actions .mini:not(.primary):hover{border-color:var(--line-strong)}
.ow-cand-state{display:inline-flex;align-items:center;height:24px;font-size:11px;font-weight:500;color:var(--ok)}
.ow-cast-rail-item{gap:9px;padding:6px 30px 6px 8px;border-radius:8px}
.ow-cast-rail-thumb{width:30px;height:30px;flex:none;display:grid;place-items:center}
.ow-cast-rail-thumb img,.ow-cast-rail-thumb .ow-cast-avatar{width:30px;height:30px;border-radius:50%;object-fit:cover;background:var(--surface-2);box-shadow:inset 0 0 0 1px var(--line2);display:grid;place-items:center;color:var(--muted);font-size:11px;flex:none}
.ow-cast-rail-main{gap:0}
.ow-cast-rail-main b{font-size:12.5px;line-height:17px;font-weight:500}
.ow-cast-rail-main small{font-size:10.5px;line-height:14px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-cast-rail-item.on{background:var(--primary);color:var(--primary-fg)}
.ow-cast-rail-item.on:hover{background:var(--primary-hover)}
.ow-cast-rail-item.on b{color:var(--primary-fg)}
.ow-cast-rail-item.on small{color:rgba(255,255,255,.82)}
.ow-cast-rail-item.on .ow-cast-map-dot{background:#fff;opacity:.9;box-shadow:none}
.ow-cast-rail-row.on .ow-cast-delete{color:var(--primary-fg)}
.ow-cast-map-dot{width:6px;height:6px;opacity:.8}
[data-theme="dark"] .ow-cast-rail-item.on{background:var(--primary);color:var(--primary-fg)}
[data-theme="dark"] .ow-cast-rail-item:hover:not(.on){background:var(--surface-2)}
:global(.ui-dialog.ow-batch-modal){width:min(560px,calc(100vw - 48px))}
.ow-batch-body{padding:12px 14px;display:flex;flex-direction:column;gap:9px;max-height:56vh;overflow:auto}
.ow-batch-body p{font-size:12px;line-height:1.6;color:var(--sub)}
.ow-batch-group{border:1px solid var(--line);border-radius:9px;padding:8px 10px;background:var(--panel)}
.ow-batch-group>b{display:block;font-size:11.5px;font-weight:600;color:var(--ink);margin-bottom:5px}
.ow-batch-row{display:flex;align-items:baseline;justify-content:space-between;gap:10px;padding:4px 0;border-top:1px dashed var(--line2);font-size:11.5px;min-width:0}
.ow-batch-row:first-of-type{border-top:0}
.ow-batch-row span{color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ow-batch-row em{font-style:normal;color:var(--muted);flex:none;max-width:60%;text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-batch-group.skip .ow-batch-row span{color:var(--muted)}
.ow-batch-group.skip .ow-batch-row em{color:var(--warn)}
.ow-batch-note{font-size:11px;color:var(--muted);line-height:1.55}
</style>