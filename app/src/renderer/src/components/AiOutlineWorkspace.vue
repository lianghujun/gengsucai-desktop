<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { api } from '../ipc'
import { gpuHeavyActive, notify } from '../store'
import UiDialog from '../ui/UiDialog.vue'
import UiPager from '../ui/UiPager.vue'
import UiMenu from '../ui/UiMenu.vue'
import UiPopover from '../ui/UiPopover.vue'
import UiSelect from '../ui/UiSelect.vue'
import UiIcon from './UiIcon.vue'
import UiContextMenu from '../ui/UiContextMenu.vue'
import { AI_ASPECT_RATIOS, AI_PROJECT_TYPES, AI_RESOLUTION_OPTIONS, aiFrameSize } from '../../../shared/ai'
import AiAgentPanel from './AiAgentPanel.vue'
import AgentWorkspace from './AgentWorkspace.vue'
import AgentAssetDetail from './AgentAssetDetail.vue'
import IndividualView from './IndividualView.vue'
import { aiAssetDisplayName } from '../aiStore'

const props = defineProps<{ projectId: number; projects?: any[] }>()
const emit = defineEmits<{ (e: 'back'): void; (e: 'select:project', id: number): void; (e: 'select:new'): void; (e: 'delete'): void; (e: 'settings'): void }>()
const PROJECT_TYPE_OPTIONS = AI_PROJECT_TYPES.map(item => ({ value: item.key, label: item.name }))
const ASPECT_OPTIONS = AI_ASPECT_RATIOS.map(value => ({ value, label: value }))
const RESOLUTION_OPTIONS = AI_RESOLUTION_OPTIONS.map(item => ({ value: item.value, label: item.label }))
const FRAME_MENU_ITEMS = [
  { key: 'first', label: '设为首帧' },
  { key: 'last', label: '设为尾帧' },
  { key: 'keyframe', label: '加入关键帧' }
]

const outline = ref<any>(null)
const sources = ref<any[]>([])
const selectedId = ref<number | null>(null)
const folded = ref<Record<number, boolean>>({})
const loading = ref(false)
const saving = ref(false)
const railTab = ref<'outline' | 'cast'>('outline')
const sidePane = ref<'detail' | 'workspace' | 'reference'>('detail')
const agentSessionId = ref('')
const workspaceFocus = ref('')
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
const castVoiceDraft = ref('')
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
const refPalette = ref<{ trigger: '/' | '@'; query: string } | null>(null)
const refActive = ref(0)
const refOptions = computed(() => {
  const palette = refPalette.value
  if (!palette) return []
  const query = palette.query.toLowerCase()
  const items: { kind: 'cast' | 'sound' | 'keyframe' | 'file'; id: string; label: string; group: string }[] = []
  if (palette.trigger === '/') {
    for (const role of cast.value) items.push({ kind: 'cast', id: role.id, label: role.name || '未命名角色', group: '角色' })
    for (const [index, frame] of (selectedShot.value?.keyframes || []).entries()) items.push({ kind: 'keyframe', id: frame.rel, label: `K${index + 1}`, group: '关键帧' })
    for (const node of nodes.value) {
      if (node.kind === 'episode' || node.kind === 'scene') items.push({ kind: 'file', id: String(node.id), label: node.kind === 'episode' ? (episodeLabels.value.get(node.id) || '剧集') : (sceneLabels.value.get(node.id) || node.title), group: node.kind === 'episode' ? '剧集' : '场次' })
    }
    for (const shot of shots.value) items.push({ kind: 'file', id: String(shot.outlineId), label: shotLabels.value.get(shot.outlineId) || '镜头', group: '镜头' })
  } else {
    for (const asset of outline.value?.assets || []) items.push({ kind: 'file', id: String(asset.assetId), label: aiAssetDisplayName(asset, outline.value?.assets || []), group: '素材' })
  }
  return items.filter(item => !query || item.label.toLowerCase().includes(query) || item.id.toLowerCase().includes(query)).slice(0, 14)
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
const settingsOpen = ref(false)
const exporting = ref(false)
const framePick = ref<'' | 'first' | 'last' | 'keyframe'>('')
const draggingFrame = ref<string | null>(null)
const frameChoice = ref<string | null>(null)
const generating = ref<'' | 'first' | 'last'>('')
const audioEl = ref<HTMLAudioElement | null>(null)
const audioPlaying = ref(false)
const playingSoundKey = ref<string | null>(null)
let saveChain: Promise<void> = Promise.resolve()
const draggingNodeId = ref<number | null>(null)
const dragOverNodeId = ref<number | null>(null)
const positiveDraft = ref('')
const negativeDraft = ref('')
const audioNoteDraft = ref('')
const dialogueDraft = ref<any[]>([])
const directionDraft = ref<any>({ lighting: {}, transition: {}, actions: [] })
const audioTracks = ref<{ dialogue: any[]; ambient: any[] }>({ dialogue: [], ambient: [] })
function defaultRailWidth(): number { return 300 }
function defaultAgentWidth(): number { return 440 }
const railWidth = ref(defaultRailWidth())
const agentWidth = ref(defaultAgentWidth())
const sideOpen = ref(localStorage.getItem('gs.ai.side.open') !== '0')
watch(sideOpen, value => localStorage.setItem('gs.ai.side.open', value ? '1' : '0'))
function openSide(pane: 'detail' | 'workspace' | 'reference'): void {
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
const switcherItems = computed(() => [
  ...(props.projects || []).map((item: any) => ({ key: `p:${item.id}`, label: item.name, active: item.id === props.projectId })),
  { key: 'new', label: '＋ 新建工作台' }
])
function onSwitcher(key: string): void {
  if (key === 'new') { emit('select:new'); return }
  if (key.startsWith('p:')) emit('select:project', Number(key.slice(2)))
}
const nodes = computed(() => outline.value?.nodes || [])
const shots = computed(() => outline.value?.shots || [])
const cast = computed(() => outline.value?.cast || [])
const selectedCast = computed(() => cast.value.find((role: any) => role.id === selectedCastId.value) || null)
const selectedShot = computed(() => shots.value.find((shot: any) => shot.outlineId === selectedId.value) || null)
const actorOptions = computed(() => cast.value.filter((role: any) => role.kind !== 'scene').map((role: any) => ({ value: role.id, label: role.name })))
const speakerOptions = actorOptions
const actionCastOptions = actorOptions
const castFiltered = computed(() => castCategory.value === 'all' ? cast.value : cast.value.filter((role: any) => castCategoryOf(role) === castCategory.value))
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
  return refs.map((ref: any) => cast.value.find((role: any) => role.id === ref.id)).filter(Boolean)
})
const shotResults = ref<any[]>([])
const selectedResults = ref<number[]>([])
const shotChecks = computed(() => {
  const shot = selectedShot.value
  if (!shot) return []
  const checks: { tone: 'warn' | 'bad'; text: string }[] = []
  if (!String(shot.positivePrompt || '').trim()) checks.push({ tone: 'warn', text: '镜头剧本为空' })
  if (!shot.firstRel) checks.push({ tone: 'bad', text: '缺首帧' })
  if (!shot.lastRel) checks.push({ tone: 'warn', text: '缺尾帧' })
  return checks
})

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
  const items: CastContextItem[] = [{ key: 'precipitate', label: '沉淀为素材' }]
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
    notify({ title: '已沉淀为素材', message: `${role.name || role.id}：${role.kind === 'scene' ? '参考图已复制进素材库' : '参考图与音色参考已复制进素材库'}`, kind: 'success', toast: '已沉淀', surface: 'toast' })
    void result
  } catch (error: any) {
    notify({ title: '沉淀失败', message: error?.message || '未知错误', kind: 'error' })
  } finally {
    precipitating.value = false
  }
}

async function load(): Promise<void> {
  loading.value = true
  try {
    const [nextOutline, nextSources] = await Promise.all([
      api.aiOutline(props.projectId),
      api.aiSources(),
    ])
    outline.value = nextOutline
    sources.value = nextSources || []
    if (selectedId.value == null || !nextOutline?.shots?.some((shot: any) => shot.outlineId === selectedId.value)) {
      selectedId.value = nextOutline?.shots?.[0]?.outlineId ?? nextOutline?.nodes?.find((node: any) => node.kind === 'shot')?.id ?? null
    }
    if (selectedCastId.value == null) selectedCastId.value = nextOutline?.cast?.[0]?.id ?? null
    syncDrafts()
    syncCastDraft()
  } catch (error: any) {
    notify({ title: '大纲读取失败', message: error?.message || '未知错误', kind: 'error' })
  } finally {
    loading.value = false
  }
}

function syncDrafts(): void {
  const shot = selectedShot.value
  positiveDraft.value = shot?.positivePrompt || ''
  negativeDraft.value = shot?.negativePrompt || ''
  audioNoteDraft.value = shot?.audioNote || ''
  dialogueDraft.value = (shot?.dialogueLines || []).map((line: any) => ({ ...line }))
  const direction = shot?.direction || {}
  directionDraft.value = {
    ...direction,
    lighting: { ...(direction.lighting || {}) },
    transition: { ...(direction.transition || {}) },
    actions: (direction.actions || []).map((item: any) => ({ ...item }))
  }
  nextTick(renderScript)
}

function saveDialogueDraft(): void {
  void saveShot({ dialogue: JSON.parse(JSON.stringify(dialogueDraft.value)) })
}

function saveDirectionDraft(): void {
  void saveShot({ direction: JSON.parse(JSON.stringify(directionDraft.value)) })
}

function composeShotFromStructure(): void {
  void saveShot({
    dialogue: JSON.parse(JSON.stringify(dialogueDraft.value)),
    direction: JSON.parse(JSON.stringify(directionDraft.value)),
    composeScript: true
  })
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
  dialogueDraft.value.splice(index, 1)
  saveDialogueDraft()
}

function setDialogueSpeaker(line: any, castId: string): void {
  line.castId = String(castId || '')
  line.speaker = cast.value.find((role: any) => role.id === line.castId)?.name || ''
  saveDialogueDraft()
}

function setActionCast(item: any, castId: string): void {
  item.castId = String(castId || '')
  saveDirectionDraft()
}

function addDirectionAction(): void {
  directionDraft.value.actions.push({ castId: '', action: '' })
}

function removeDirectionAction(index: number): void {
  directionDraft.value.actions.splice(index, 1)
  saveDirectionDraft()
}

function shotOf(id: number): any {
  return shots.value.find((item: any) => item.outlineId === id)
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

function shotTone(id: number): { tone: 'ok' | 'warn' | 'bad'; text: string } {
  const shot = shotOf(id)
  if (shot?.firstRel && shot?.lastRel) return { tone: 'ok', text: '首尾就绪' }
  if (shot?.firstRel || shot?.lastRel) return { tone: 'warn', text: shot.firstRel ? '缺尾帧' : '缺首帧' }
  return { tone: 'bad', text: '缺首尾帧' }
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
    sidePane.value = 'detail'
    sideOpen.value = true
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

function saveShot(patch: Record<string, unknown>): Promise<void> {
  const shot = selectedShot.value
  if (!shot) return Promise.resolve()
  const outlineId = shot.outlineId
  const payload = JSON.parse(JSON.stringify(patch))
  saving.value = true
  const task = saveChain.then(async () => {
    try {
      const next = await api.aiOutlineShotUpdate(props.projectId, outlineId, payload)
      outline.value = next
      if (selectedId.value === outlineId) syncDrafts()
    } catch (error: any) {
      notify({ title: '镜头保存失败', message: error?.message || '未知错误', kind: 'error' })
    } finally {
      saving.value = false
    }
  })
  saveChain = task.catch(() => {})
  return task
}


function setRailTab(tab: 'outline' | 'cast'): void {
  railTab.value = tab
  sidePane.value = 'detail'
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
  sidePane.value = 'detail'
  sideOpen.value = true
  syncCastDraft()
}

async function saveCastVoice(): Promise<void> {
  const role = selectedCast.value
  if (!role) return
  const value = castVoiceDraft.value.trim()
  if ((role.voiceSpec || '') === value) return
  try {
    outline.value = await api.aiCastAdd(props.projectId, {
      castId: role.id,
      name: role.name,
      description: role.description ?? null,
      voiceSpec: value || null,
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
      notify({ title: '角色引用失效', message: '当前工作台没有这个角色，可能已被删除。', kind: 'warning' })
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
      notify({ title: '镜头引用失效', message: '当前工作台没有这个镜头，可能已被删除。', kind: 'warning' })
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

const frameLightbox = ref<{ items: { url: string; label: string }[]; index: number } | null>(null)
const frameCurrent = computed(() => {
  const box = frameLightbox.value
  return box ? box.items[box.index] || null : null
})

function previewFrame(url: string | null | undefined, label: string): void {
  if (url) frameLightbox.value = { items: [{ url, label }], index: 0 }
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

async function generateFrame(target: 'first' | 'last'): Promise<void> {
  const shot = selectedShot.value
  if (!shot || !project.value || generating.value) return
  generating.value = target
  try {
    const result = await api.aiOutlineGenerateFrame(props.projectId, {
      outlineId: shot.outlineId,
      target,
      referenceRel: target === 'last' ? shot.firstRel : null,
      prompt: positiveDraft.value,
      negative: '',
      width: frameSize().width,
      height: frameSize().height
    })
    if (result?.bundle) outline.value = result.bundle
    notify({ title: target === 'first' ? '首帧已生成' : '尾帧已生成', message: '已写回当前镜头', kind: 'success', toast: '关键帧已写回' })
  } catch (error: any) {
    notify({ title: '关键帧生成失败', message: error?.message || '请检查 ComfyUI', kind: 'error' })
  } finally {
    generating.value = ''
  }
}

const generateMenuItems = computed(() => [
  { key: 'first', label: '生成首帧', disabled: !!generating.value },
  { key: 'last', label: '生成尾帧', disabled: !!generating.value }
])

function selectFrameMenu(key: string): void {
  if (key === 'first' || key === 'last' || key === 'keyframe') openFrame(key)
}

function selectGenerateMenu(key: string): void {
  if (key === 'first' || key === 'last') void generateFrame(key)
}

function frameSize(): { width: number; height: number } {
  return aiFrameSize(project.value?.aspectRatio, project.value?.resolution)
}

function closeRefPalette(): void {
  refPalette.value = null
  refActive.value = 0
}

function scriptPlainText(node: Node | null = scriptEditor.value): string {
  if (!node) return ''
  if (node.nodeType === Node.TEXT_NODE) return node.textContent || ''
  if (node instanceof HTMLElement && node.classList.contains('ow-ref-chip')) return ''
  return Array.from(node.childNodes).map(child => scriptPlainText(child)).join('')
}

function scriptRefsFromEditor(): { kind: 'cast' | 'sound' | 'keyframe' | 'file'; id: string; label: string; offset: number }[] {
  const root = scriptEditor.value
  if (!root) return []
  const refs: { kind: 'cast' | 'sound' | 'keyframe' | 'file'; id: string; label: string; offset: number }[] = []
  let offset = 0
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) { offset += (node.textContent || '').length; return }
    if (node instanceof HTMLElement && node.classList.contains('ow-ref-chip')) {
      refs.push({ kind: (node.dataset.kind || 'file') as any, id: String(node.dataset.id || ''), label: String(node.dataset.label || ''), offset })
      return
    }
    node.childNodes.forEach(walk)
  }
  root.childNodes.forEach(walk)
  return refs.filter(ref => ref.id)
}

function createScriptChip(ref: { kind: string; id: string; label: string }): HTMLElement {
  const chip = document.createElement('span')
  chip.className = 'ow-ref-chip'
  chip.contentEditable = 'false'
  chip.dataset.kind = ref.kind
  chip.dataset.id = ref.id
  chip.dataset.label = ref.label
  chip.append(document.createTextNode(ref.label))
  const x = document.createElement('button')
  x.type = 'button'
  x.className = 'ref-x'
  x.title = '移除引用'
  x.textContent = '×'
  x.addEventListener('click', event => {
    event.preventDefault()
    event.stopPropagation()
    chip.remove()
    positiveDraft.value = scriptPlainText()
    void saveShot({ positivePrompt: positiveDraft.value, refs: scriptRefsFromEditor() })
  })
  chip.append(x)
  return chip
}

function renderScript(): void {
  const el = scriptEditor.value
  if (!el) return
  el.innerHTML = ''
  const text = positiveDraft.value || ''
  const refs = (selectedShot.value?.refs || [])
    .filter((ref: any) => ref && ref.id)
    .map((ref: any, index: number) => ({ ...ref, offset: Number.isFinite(ref.offset) ? Math.max(0, Math.min(text.length, Number(ref.offset))) : text.length + index }))
    .sort((a: any, b: any) => a.offset - b.offset)
  let cursor = 0
  for (const ref of refs) {
    if (ref.offset > cursor) el.append(document.createTextNode(text.slice(cursor, ref.offset)))
    el.append(createScriptChip(ref))
    el.append(document.createTextNode(' '))
    cursor = Math.max(cursor, ref.offset)
  }
  if (cursor < text.length) el.append(document.createTextNode(text.slice(cursor)))
}

function saveScriptRange(): void {
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount || !scriptEditor.value) { scriptSavedRange = null; return }
  if (!scriptEditor.value.contains(selection.anchorNode)) { scriptSavedRange = null; return }
  scriptSavedRange = selection.getRangeAt(0).cloneRange()
}

function openScriptPalette(trigger: '/' | '@'): void {
  saveScriptRange()
  refPalette.value = { trigger, query: '' }
  refActive.value = 0
  nextTick(focusRefPaletteSearch)
}

function focusRefPaletteSearch(): void {
  if (refPalette.value) refSearch.value?.focus()
}

function onRefPaletteInput(event: Event): void {
  if (!refPalette.value) return
  refPalette.value.query = (event.target as HTMLInputElement).value
  refActive.value = 0
}

function onScriptEditorKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return
  if (event.key === '/' || event.key === '@') {
    event.preventDefault()
    openScriptPalette(event.key as '/' | '@')
    return
  }
  if (event.key === 'Escape') closeRefPalette()
}

function scrollRefActive(): void {
  nextTick(() => {
    const list = refSearch.value?.closest('.ow-ref-palette') as HTMLElement | null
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
  if (event.key === 'Escape') { event.preventDefault(); closeRefPalette(); scriptEditor.value?.focus(); return }
  if (!refOptions.value.length) return
  if (event.key === 'ArrowDown') { event.preventDefault(); refActive.value = (refActive.value + 1) % refOptions.value.length; scrollRefActive(); return }
  if (event.key === 'ArrowUp') { event.preventDefault(); refActive.value = (refActive.value - 1 + refOptions.value.length) % refOptions.value.length; scrollRefActive(); return }
  if (event.key === 'Enter') {
    event.preventDefault()
    const option = refOptions.value[Math.max(0, Math.min(refActive.value, refOptions.value.length - 1))]
    if (option) insertRef(option)
  }
}

function insertRef(option: { kind: 'cast' | 'sound' | 'keyframe' | 'file'; id: string; label: string }): void {
  const el = scriptEditor.value
  if (!el) return
  const chip = createScriptChip(option)
  const range = scriptSavedRange && el.contains(scriptSavedRange.startContainer) ? scriptSavedRange : null
  if (range) {
    range.deleteContents()
    range.insertNode(chip)
    const space = document.createTextNode(' ')
    chip.after(space)
    range.setStartAfter(space)
    range.collapse(true)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  } else {
    el.append(chip, document.createTextNode(' '))
  }
  scriptSavedRange = null
  positiveDraft.value = scriptPlainText()
  const refs = scriptRefsFromEditor()
  closeRefPalette()
  el.focus()
  void saveShot({ positivePrompt: positiveDraft.value, refs })
}

function onScriptInput(): void {
  positiveDraft.value = scriptPlainText()
}

function onScriptBlur(): void {
  window.setTimeout(() => {
    if (refPalette.value) return
    const prompt = scriptPlainText()
    positiveDraft.value = prompt
    void saveShot({ positivePrompt: prompt, refs: scriptRefsFromEditor() })
  }, 80)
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
  selectedResults.value = []
  const shot = selectedShot.value
  if (!shot) { shotResults.value = []; return }
  try {
    shotResults.value = await api.aiShotResults(props.projectId, shot.outlineId)
  } catch {
    shotResults.value = []
  }
}

function useShotResult(item: any, target: 'first' | 'last'): void {
  if (!item?.relPath || item.missing) return
  void saveShot(target === 'first' ? { firstRel: item.relPath } : { lastRel: item.relPath })
}

async function loadAudioTracks(): Promise<void> {
  if (!selectedId.value) {
    audioTracks.value = { dialogue: [], ambient: [] }
    return
  }
  try {
    const rows = await api.aiAudioTracks(props.projectId, selectedId.value)
    audioTracks.value = {
      dialogue: rows.filter((row: any) => row.track === 'dialogue'),
      ambient: rows.filter((row: any) => row.track === 'ambient')
    }
  } catch {
    audioTracks.value = { dialogue: [], ambient: [] }
  }
}

async function addAudioTrack(track: 'dialogue' | 'ambient'): Promise<void> {
  if (!selectedId.value) return
  const file = await api.pickAudioFile()
  if (!file) return
  try {
    const rows = await api.aiAudioTrackAdd(props.projectId, selectedId.value, track, file)
    audioTracks.value[track] = rows.filter((row: any) => row.track === track)
    notify({ title: track === 'dialogue' ? '台词轨已添加' : '背景声轨已添加', kind: 'success', toast: '已添加' })
  } catch (error: any) {
    notify({ title: '音频轨添加失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function removeAudioTrack(track: 'dialogue' | 'ambient', id: number): Promise<void> {
  if (!selectedId.value) return
  try {
    const rows = await api.aiAudioTrackRemove(props.projectId, id)
    audioTracks.value[track] = rows.filter((row: any) => row.track === track)
    notify({ title: '音频片段已删除', kind: 'success', toast: '已删除' })
  } catch (error: any) {
    notify({ title: '音频片段删除失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function playAudioTrack(item: any): Promise<void> {
  const el = audioEl.value
  if (!el || !item?.url) return
  const key = `track-${item.id}`
  if (audioPlaying.value && playingSoundKey.value === key) {
    el.pause()
    audioPlaying.value = false
    playingSoundKey.value = null
    return
  }
  try {
    if (el.src !== item.url) el.src = item.url
    el.currentTime = 0
    await el.play()
    audioPlaying.value = true
    playingSoundKey.value = key
  } catch (error: any) {
    notify({ title: '音频播放失败', message: error?.message || '无法播放当前文件', kind: 'error' })
  }
}

function trackName(rel: string): string {
  return String(rel || '').split('/').pop() || '音频'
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
  if (event.key !== 'Delete' || !selectedShot.value) return
  const target = event.target as HTMLElement | null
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
      if (usage.shotRefs.length || usage.scriptMentioned) {
        removePending.value = role.id
        notify({ title: '角色仍被引用', message: `${usage.shotRefs.length} 个镜头${usage.scriptMentioned ? '，整体剧本也提及' : ''}；再次点击删除会解除引用`, kind: 'warning', toast: '再点一次确认' })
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
  try {
    const next = await api.aiOutline(props.projectId)
    outline.value = next
    if (selectedId.value == null || !next?.shots?.some((shot: any) => shot.outlineId === selectedId.value)) {
      selectedId.value = next?.shots?.[0]?.outlineId ?? next?.nodes?.find((node: any) => node.kind === 'shot')?.id ?? null
    }
    const active = document.activeElement as HTMLElement | null
    const editingRight = !!active && !!active.closest('.ai-ow-center')
    if (!editingRight) syncDrafts()
    void loadAudioTracks()
    void loadShotResults()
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
  window.addEventListener('keydown', onWorkspaceKey)
  offAgentEvents = api.onAgentEvent?.((event: any) => {
    if (event?.projectId !== props.projectId) return
    if (event.type === 'project_changed' || event.type === 'tool_result' || event.type === 'done') scheduleRefreshFromAgent()
  }) || null
})
onUnmounted(() => {
  if (agentRefreshTimer) clearTimeout(agentRefreshTimer)
  offAgentEvents?.()
  document.removeEventListener('keydown', onLightboxKey, true)
  window.removeEventListener('resize', fitPanelWidths)
  window.removeEventListener('keydown', onWorkspaceKey)
})
watch(() => props.projectId, load)
watch(selectedCastId, () => { removePending.value = null; selectedCastRefs.value = []; syncCastDraft(); castVoiceDraft.value = selectedCast.value?.voiceSpec || ''; audioEl.value?.pause(); audioPlaying.value = false; playingSoundKey.value = null })
watch(selectedId, () => {
  pendingRemoveNode.value = null
  audioEl.value?.pause()
  audioPlaying.value = false
  playingSoundKey.value = null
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
            <button class="ai-ow-workbench" title="切换 AI 视频工作台">
              <div class="ai-ow-title"><b>{{ project?.name || 'AI 视频工作台' }}</b><span>{{ nodes.filter(n => n.kind === 'episode').length }} 集 · {{ tree.reduce((sum, group) => sum + group.scenes.length, 0) }} 场 · {{ shots.length }} 镜 · {{ cast.length }} 角</span></div>
              <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" /></svg>
            </button>
          </template>
        </UiMenu>
        <div class="ai-ow-actions ai-ws-actions">
          <button class="mini icon-only" title="设置" aria-label="应用设置" @click="emit('settings')">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.2" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.89a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 8.96 4.6a1.7 1.7 0 0 0 1-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87V9a1.7 1.7 0 0 0 1.56 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.56 1z" /></svg><span class="sr-only">设置</span>
          </button>
          <button class="mini icon-only" title="项目设置" aria-label="项目设置" @click="settingsOpen = true">
            <svg viewBox="0 0 24 24"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.2"/><circle cx="15" cy="17" r="2.2"/></svg><span class="sr-only">项目设置</span>
          </button>
          <button class="mini icon-only" title="添加素材" aria-label="添加素材" @click="openAdd">
            <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg><span class="sr-only">添加素材</span>
          </button>
          <button class="mini icon-only" title="导出素材包" aria-label="导出素材包" @click="exportOpen = true">
            <svg viewBox="0 0 24 24"><path d="M12 4v12M7 11l5 5 5-5"/><path d="M5 20h14"/></svg><span class="sr-only">导出素材包</span>
          </button>
          <button class="mini icon-only" title="删除工作台" aria-label="删除工作台" @click="emit('delete')">
            <svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/><path d="M10 11v5M14 11v5"/></svg><span class="sr-only">删除工作台</span>
          </button>
        </div>
      </div>
    </header>

    <div class="ai-ow-main" :class="{ 'side-collapsed': !sideOpen }">
      <aside class="ai-ow-rail">
        <div class="ow-tabs">
          <button class="ow-tab" :class="{ on: railTab === 'outline' }" @click="setRailTab('outline')">剧集与镜头 <span>{{ shots.length }}</span></button>
          <button class="ow-tab" :class="{ on: railTab === 'cast' }" @click="setRailTab('cast')">角色 <span>{{ cast.length }}</span></button>
        </div>
        <template v-if="railTab === 'outline'">
        <div class="ai-ow-tree">
          <div v-for="group in tree" :key="group.episode.id" class="ai-ow-episode">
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
                  <div v-for="node in scene.shots" :key="node.id" class="ai-ow-shot ai-shot-item" :data-outline-id="node.id" :class="{ on: selectedId === node.id, over: dragOverNodeId === node.id, dragging: draggingNodeId === node.id }" draggable="true" @dragstart.stop="startNodeDrag(node)" @dragover.prevent.stop="dragOverNodeId = node.id" @dragleave="dragOverNodeId = dragOverNodeId === node.id ? null : dragOverNodeId" @drop.prevent.stop="dropNode(node)" @dragend="draggingNodeId = null; dragOverNodeId = null" @click="selectNode(node.id, 'shot')">
                    <span class="ow-shot-grip" title="拖动排序">⋮</span>
                    <span class="ow-shot-thumbs"><img v-if="shotOf(node.id)?.firstUrl" :src="shotOf(node.id).firstUrl" alt="" /><span v-else class="ow-shot-thumb-empty"></span><img v-if="shotOf(node.id)?.lastUrl" :src="shotOf(node.id).lastUrl" alt="" /><span v-else class="ow-shot-thumb-empty"></span></span>
                    <span class="ow-shot-main"><span class="ow-shot-line"><b>{{ shotLabels.get(node.id) || '镜头' }}</b></span><em v-if="shotTone(node.id).tone !== 'ok'">{{ shotTone(node.id).text }}</em></span>
                    <span class="ow-shot-state">
                      <button class="ow-node-delete" :class="{ pending: pendingRemoveNode === node.id }" title="删除镜头" aria-label="删除镜头" @click.stop="deleteOutlineNode(node.id, '镜头')"><UiIcon name="delete" /></button>
                      <span class="shot-dot" :class="shotTone(node.id).tone" :title="shotTone(node.id).text"></span>
                    </span>
                  </div>
                  <button class="ow-shot-add-card" @click.stop="addPlannedShot(scene.scene.id)"><span>＋</span><b>新增镜头</b></button>
                </template>
              </div>
              <button class="ow-scene-add-card" @click.stop="addScene(group.episode.id)"><span>＋</span><b>新增场次</b></button>
            </template>
          </div>
          <button class="ow-ep-add-card" @click="addEpisode"><span>＋</span><b>新增剧集</b></button>
          
          <div v-if="!tree.length && !loading" class="ai-ow-empty">项目还没有大纲</div>
        </div>
        </template>
        <template v-else>
          <div class="ow-cast-filters">
            <button v-for="item in castFilterItems" :key="item.key" class="ow-cast-filter" :class="{ on: castCategory === item.key }" @click="castCategory = item.key">{{ item.label }} <span>{{ castCounts[item.key] }}</span></button>
          </div>
          <div class="ow-cast-rail-list">
            <template v-for="role in castFiltered" :key="role.id">
              <UiContextMenu :items="castContextItems(role)" @select="key => onCastMenu(role, key)">
                <div class="ow-cast-rail-row" :class="{ on: selectedCastId === role.id }">
                  <button class="ow-cast-rail-item" :class="{ on: selectedCastId === role.id }" @click="selectCast(role)">
                    <img v-if="role.refs?.[0]?.url" :src="role.refs?.[0]?.url" alt="" />
                    <span v-else class="ow-cast-avatar">{{ (role.name || '未命名角色').slice(0, 1) }}</span>
                    <span class="ow-cast-rail-main"><b>{{ role.name || '未命名角色' }}</b><small>{{ role.kind === 'scene' ? '场景' : castCategoryOf(role) === 'prop' ? '道具' : '人物' }}</small></span>
                    <span class="ow-cast-map-dot" :class="{ on: (role.refs || []).length > 0 }" :title="(role.refs || []).length ? '已添加参考图' : '未添加参考图'"></span>
                  </button>
                  <button v-if="!isSyncedScene(role)" class="ow-cast-delete" :class="{ pending: removePending === role.id }" title="删除角色" aria-label="删除角色" @click.stop="removeCast(role)"><UiIcon name="delete" /></button>
                </div>
              </UiContextMenu>
            </template>
            <button class="ow-cast-add-card" @click="openNewCast"><span>＋</span><b>新增角色</b></button>
            <div v-if="!castFiltered.length && !loading" class="ai-ow-empty">暂无{{ castCategory === 'all' ? '角色' : castCategory === 'scene' ? '场景' : castCategory === 'prop' ? '道具' : '人物角色' }}</div>
          </div>
        </template>
      </aside>
      <div class="ai-resizer rail-resizer" @pointerdown="startResize('rail', $event)" @pointerenter="setResizerGlow($event, true)" @pointermove="trackResizer" @pointerleave="clearResizer" @dblclick="resetResize('rail')"></div>

      <aside class="ai-ow-agent"><AiAgentPanel :project-id="projectId" @session="onAgentSession" @open-workspace="openWorkspace" @open-ref="openAgentRef" /></aside>
      <div v-if="sideOpen" class="ai-resizer side-resizer" @pointerdown="startResize('agent', $event)" @pointerenter="setResizerGlow($event, true)" @pointermove="trackResizer" @pointerleave="clearResizer" @dblclick="resetResize('agent')"></div>
      <aside v-if="!sideOpen" class="ai-ow-siderail">
        <button class="ai-siderail-btn" :class="{ on: sidePane === 'detail' }" title="详情" aria-label="打开右侧详情" @click="openSide('detail')">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path d="M5 6h6M5 9h4" /></svg>
        </button>
        <button v-if="linkedRef" class="ai-siderail-btn" :class="{ on: sidePane === 'reference' }" :title="linkedRef.kind === 'asset' ? '素材详情' : '个体详情'" :aria-label="linkedRef.kind === 'asset' ? '打开素材详情' : '打开个体详情'" @click="openSide('reference')">
          <span class="ai-siderail-glyph">{{ linkedRef.kind === 'asset' ? '素' : '个' }}</span>
        </button>
        <button class="ai-siderail-btn" :class="{ on: sidePane === 'workspace' }" title="工作区" aria-label="打开工作区" @click="openSide('workspace')">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M1.8 4h4.1l1.3 1.4h7v7.3H1.8z" /><path d="M5.6 8.2h4.8" /></svg>
        </button>
      </aside>

      <section v-else class="ai-ow-center ai-ow-sidepane">
        <div class="ow-side-tabs">
          <button class="ow-tab" :class="{ on: sidePane === 'detail' }" @click="sidePane = 'detail'">详情</button>
          <button v-if="linkedRef" class="ow-tab" :class="{ on: sidePane === 'reference' }" @click="sidePane = 'reference'">{{ linkedRef.kind === 'asset' ? '素材' : '个体' }}</button>
          <button class="ow-tab" :class="{ on: sidePane === 'workspace' }" @click="sidePane = 'workspace'">工作区</button>
          <button class="ow-side-collapse" title="收起右侧栏" aria-label="收起右侧栏" @click="collapseSide">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 3.5 11 8l-4.5 4.5" /></svg>
          </button>
        </div>
        <div v-if="sidePane === 'detail' && railTab === 'cast'" class="ai-ow-center ow-cast-center ow-side-pane">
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
                <textarea v-model="castVoiceDraft" class="ui-field" rows="2" placeholder="女 · 25–35 · 播音腔 · 原声" @blur="saveCastVoice" @keydown.ctrl.enter.prevent="saveCastVoice" />
                <audio v-if="selectedCast.voiceUrl" :src="selectedCast.voiceUrl" controls preload="metadata"></audio>
              </div>
            </section>
            <section class="ow-card">
              <div class="ow-card-head"><b>参考图</b><span>{{ (selectedCast.refs || []).length }} 张</span><div class="ow-card-actions"><button v-if="selectedCastRefs.length" class="mini ow-result-delete" @click="deleteSelectedCastRefs">删除所选</button><button class="mini" @click="openCastRef">添加图片</button><button class="mini" @click="importCastRef">从文件夹导入</button></div></div>
              <div class="ow-cast-refs">
                <div v-for="ref in (selectedCast.refs || [])" :key="ref.relPath" class="ow-cast-ref">
                  <button class="ow-result-check" :class="{ on: selectedCastRefs.includes(ref.relPath) }" :title="selectedCastRefs.includes(ref.relPath) ? '取消选择' : '选择'" @click.stop="toggleCastRef(ref.relPath)"></button>
                  <button class="ow-cast-ref-open" :title="ref.url ? '查看大图' : '文件缺失'" @click="previewCastRefs(ref)">
                    <img v-if="ref.url" :src="ref.url" alt="" />
                    <span v-else class="ow-result-missing">文件缺失</span>
                  </button>
                  <span class="ow-cast-ref-tag">{{ castRefLabel(ref) }}</span>
                </div>
              </div>
            </section>
            
          </div>
        </template>
      </div>

      <div v-else-if="sidePane === 'detail'" class="ai-ow-center ow-side-pane">
        <div v-if="!selectedShot" class="ai-ow-empty ai-ws-empty"><b>这个工作台还没有镜头</b><span>工作台可以先建后补素材；加入图片后会自动生成对应镜头。</span><div class="ow-empty-actions"><button class="btn primary" @click="openAdd">添加素材</button><button class="btn" @click="emit('back')">关闭工作台</button></div></div>
        <template v-else>
          <div class="ai-ow-shotbar ai-shot-toolbar">
            <b class="ow-shotbar-title">{{ shotLabels.get(selectedShot.outlineId) || '镜头' }}</b>
          </div>
          <div class="ai-ow-scroll">
            <section class="ow-card">
              <div class="ow-card-head"><b>帧序列</b>
                <div class="ow-card-actions ow-frame-actions">
                  <UiMenu :items="FRAME_MENU_ITEMS" align="end" @select="selectFrameMenu">
                    <template #trigger><button class="mini">从项目帧选择 <i>▾</i></button></template>
                  </UiMenu>
                  <UiMenu :items="generateMenuItems" align="end" @select="selectGenerateMenu">
                    <template #trigger><button class="mini accent" :disabled="!!generating">本地生成 <i>▾</i></button></template>
                  </UiMenu>
                </div>
              </div>
              <div class="ow-frame-strip">
                <button class="ow-frame" :class="{ empty: !selectedShot.firstUrl }" :title="selectedShot.firstUrl ? '查看大图' : '选择首帧'" @click="selectedShot.firstUrl ? previewFrame(selectedShot.firstUrl, '首帧') : openFrame('first')"><img v-if="selectedShot.firstUrl" :src="selectedShot.firstUrl" alt=""><span v-else>+</span><em class="ow-frame-label">首帧</em><i v-if="selectedShot.firstRel" class="x" @click.stop="clearFrame('first')">×</i></button>
                <button v-for="(frame, index) in selectedShot.keyframes" :key="frame.rel" class="ow-frame kf" :class="{ dragging: draggingFrame === frame.rel }" draggable="true" @dragstart="draggingFrame = frame.rel" @dragover.prevent @drop.prevent="dropFrame(frame.rel)" @dragend="draggingFrame = null" :title="frame.url ? '查看大图' : '关键帧'" @click="frame.url ? previewFrame(frame.url, '关键帧 ' + (index + 1)) : undefined"><img v-if="frame.url" :src="frame.url" alt=""><span v-else>帧</span><em class="ow-frame-index">{{ index + 1 }}</em><span class="ow-frame-drag" title="拖动排序"><svg viewBox="0 0 10 10"><path d="M2 3h6M2 5h6M2 7h6"/></svg></span><i class="x kfx" @click.stop="removeKeyframe(frame.rel)">×</i></button>
                <button class="ow-frame add" title="从本地添加关键帧" @click="addKeyframes"><span>+</span></button>
                <button class="ow-frame" :class="{ empty: !selectedShot.lastUrl }" :title="selectedShot.lastUrl ? '查看大图' : '选择尾帧'" @click="selectedShot.lastUrl ? previewFrame(selectedShot.lastUrl, '尾帧') : openFrame('last')"><img v-if="selectedShot.lastUrl" :src="selectedShot.lastUrl" alt=""><span v-else>+</span><em class="ow-frame-label">尾帧</em><i v-if="selectedShot.lastRel" class="x" @click.stop="clearFrame('last')">×</i></button>
              </div>
            </section>

            <section class="ow-card">
              <div class="ow-card-head"><b>剧本</b>
                <div class="ow-card-actions"><button class="mini" title="用结构化台词与调度覆盖镜头剧本" @click="composeShotFromStructure">生成镜头剧本</button></div>
              </div>
              <div class="ow-prompt-grid single">
                <div class="ow-prompt">
                  <div ref="scriptEditor" class="ow-script-editor" contenteditable="true" spellcheck="false" aria-label="镜头剧本" data-placeholder="写画面、动作、台词与光线；/ 引用资源，@ 引用文件…" @input="onScriptInput" @blur="onScriptBlur" @keydown="onScriptEditorKeydown" />
                  <UiPopover :open="!!refPalette" anchored side="top" align="start" :side-offset="6" content-class="ow-ref-palette" @update:open="value => { if (!value) closeRefPalette() }">
                    <template #anchor><span class="ow-ref-anchor" aria-hidden="true" /></template>
                    <div class="ow-ref-palette-head">
                      <span>{{ refPalette?.trigger === '/' ? '资源' : '文件' }}</span>
                      <input ref="refSearch" :value="refPalette?.query || ''" placeholder="输入名称" @input="onRefPaletteInput" @keydown="onScriptRefKeydown" @vue:mounted="focusRefPaletteSearch" />
                    </div>
                    <button v-for="(option, index) in refOptions" :key="option.group + option.id" :class="{ on: index === refActive }" @mousedown.prevent="insertRef(option)" @mouseenter="refActive = index"><b>{{ option.label }}</b><span>{{ option.group }}</span></button>
                    <div v-if="!refOptions.length" class="ow-ref-empty">没有匹配项</div>
                  </UiPopover>
                </div>
              </div>
            </section>

            <section class="ow-card">
              <div class="ow-card-head"><b>台词</b>
                <div class="ow-card-actions"><span class="ow-muted-count">{{ dialogueDraft.length }} 句</span><button class="mini" @click="addDialogueLine">+ 添加</button></div>
              </div>
              <div class="ow-structured-body">
                <div v-for="(line, index) in dialogueDraft" :key="line.id" class="ow-dialogue-row">
                  <UiSelect :model-value="line.castId" :options="speakerOptions" @update:model-value="value => setDialogueSpeaker(line, String(value))" />
                  <input v-model="line.text" class="ui-field" placeholder="台词文本" @change="saveDialogueDraft" />
                  <input v-model="line.emotion" class="ui-field" placeholder="情绪" @change="saveDialogueDraft" />
                  <input v-model="line.instruct" class="ui-field" placeholder="语气/语速" @change="saveDialogueDraft" />
                  <button class="mini icon-only" title="删除台词" @click="removeDialogueLine(index)">×</button>
                </div>
                <div v-if="!dialogueDraft.length" class="ow-detail-empty">还没有结构化台词；添加后可一键合成镜头剧本，也供配音逐句取用。</div>
              </div>
            </section>

            <section class="ow-card">
              <div class="ow-card-head"><b>调度</b><span class="ow-muted-count">镜头动作 · 光线 · 转场 · 站位与互动</span></div>
              <div class="ow-structured-body">
                <div class="ow-dir-grid">
                  <label class="ow-dir-field"><span>景别</span><input v-model="directionDraft.shotSize" class="ui-field" placeholder="例如：中景" @change="saveDirectionDraft" /></label>
                  <label class="ow-dir-field"><span>机位</span><input v-model="directionDraft.camera" class="ui-field" placeholder="例如：平视" @change="saveDirectionDraft" /></label>
                  <label class="ow-dir-field"><span>运动</span><input v-model="directionDraft.movement" class="ui-field" placeholder="例如：固定" @change="saveDirectionDraft" /></label>
                </div>
                <div class="ow-dir-grid quad">
                  <label class="ow-dir-field"><span>朝向</span><input v-model="directionDraft.facing" class="ui-field" placeholder="例如：主体 3/4 侧对镜头" @change="saveDirectionDraft" /></label>
                  <label class="ow-dir-field"><span>视线</span><input v-model="directionDraft.eyeline" class="ui-field" placeholder="例如：看向桌上的清样" @change="saveDirectionDraft" /></label>
                  <label class="ow-dir-field"><span>站位</span><input v-model="directionDraft.blocking" class="ui-field" placeholder="例如：左前景 / 右后景，隔桌相对" @change="saveDirectionDraft" /></label>
                  <label class="ow-dir-field"><span>互动</span><input v-model="directionDraft.interaction" class="ui-field" placeholder="例如：递清样、抬眼对视" @change="saveDirectionDraft" /></label>
                </div>
                <div class="ow-dir-grid">
                  <label class="ow-dir-field"><span>主光</span><input v-model="directionDraft.lighting.keyLight" class="ui-field" placeholder="例如：冷白顶光" @change="saveDirectionDraft" /></label>
                  <label class="ow-dir-field"><span>时间</span><input v-model="directionDraft.lighting.timeOfDay" class="ui-field" placeholder="例如：清晨" @change="saveDirectionDraft" /></label>
                  <label class="ow-dir-field"><span>光线变化</span><input v-model="directionDraft.lighting.change" class="ui-field" placeholder="例如：渐暗" @change="saveDirectionDraft" /></label>
                </div>
                <div class="ow-dir-grid quad">
                  <label class="ow-dir-field"><span>入场</span><input v-model="directionDraft.transition.in" class="ui-field" placeholder="例如：cut" @change="saveDirectionDraft" /></label>
                  <label class="ow-dir-field"><span>出场</span><input v-model="directionDraft.transition.out" class="ui-field" placeholder="例如：fade" @change="saveDirectionDraft" /></label>
                  <label class="ow-dir-field"><span>转场类型</span><input v-model="directionDraft.transition.type" class="ui-field" placeholder="例如：硬切" @change="saveDirectionDraft" /></label>
                  <label class="ow-dir-field"><span>时长 ms</span><input v-model.number="directionDraft.transition.durationMs" class="ui-field" type="number" min="0" placeholder="例如：300" @change="saveDirectionDraft" /></label>
                </div>
                <div v-for="(item, index) in directionDraft.actions" :key="index" class="ow-action-row">
                  <UiSelect :model-value="item.castId" :options="actionCastOptions" @update:model-value="value => setActionCast(item, String(value))" />
                  <input v-model="item.action" class="ui-field" placeholder="例如：人物/道具动作" @change="saveDirectionDraft" />
                  <button class="mini icon-only" title="删除动作" @click="removeDirectionAction(index)">×</button>
                </div>
                <div class="ow-structured-foot">
                  <button class="mini" @click="addDirectionAction">+ 添加动作</button>
                </div>
                <label class="ow-dir-field ow-dir-notes"><span>调度备注</span><input v-model="directionDraft.notes" class="ui-field" placeholder="例如：轴线、道具、连续性提醒" @change="saveDirectionDraft" /></label>
              </div>
            </section>
            <section class="ow-card ow-detail-card">
              <div class="ow-card-head"><b>镜头详情</b></div>
              <div class="ow-detail-block">
                <h4>角色</h4>
                <div v-for="role in detailCast" :key="role.id" class="ow-role-row">
                  <img v-if="role.individualThumbUrl" :src="role.individualThumbUrl" alt="" /><span v-else class="ow-role-avatar">{{ (role.name || '未命名角色').slice(0, 1) }}</span>
                  <div class="ow-role-main"><b>{{ role.name || '未命名角色' }}</b><span>{{ role.description || '无描述' }}</span></div>
                </div>
                <div v-if="!detailCast.length" class="ow-detail-empty">未引用角色；可在左侧新增角色。</div>
              </div>
              <div class="ow-detail-block">
                <h4>声音</h4>
                <div v-if="!dialogueDraft.length && !audioTracks.dialogue.length && !audioTracks.ambient.length" class="ow-detail-empty">还没有台词或音频。</div>
                <div class="ow-track-panel">
                  <div class="ow-track-head"><b>台词轨</b><button class="mini" @click.stop="addAudioTrack('dialogue')">＋ 添加音频</button></div>
                  <div v-for="item in audioTracks.dialogue" :key="item.id" class="ow-track-row">
                    <button class="ow-play" :title="playingSoundKey === 'track-' + item.id ? '暂停' : '试听'" @click.stop="playAudioTrack(item)">{{ playingSoundKey === 'track-' + item.id && audioPlaying ? 'Ⅱ' : '▶' }}</button>
                    <span>{{ item.name || trackName(item.relPath) }}</span>
                    <button class="mini" title="删除音频" @click.stop="removeAudioTrack('dialogue', item.id)">×</button>
                  </div>
                  <div v-if="!audioTracks.dialogue.length" class="ow-detail-empty">台词轨为空。</div>
                </div>
                <div class="ow-track-panel">
                  <div class="ow-track-head"><b>背景声轨</b><button class="mini" @click.stop="addAudioTrack('ambient')">＋ 添加音频</button></div>
                  <div v-for="item in audioTracks.ambient" :key="item.id" class="ow-track-row">
                    <button class="ow-play" :title="playingSoundKey === 'track-' + item.id ? '暂停' : '试听'" @click.stop="playAudioTrack(item)">{{ playingSoundKey === 'track-' + item.id && audioPlaying ? 'Ⅱ' : '▶' }}</button>
                    <span>{{ item.name || trackName(item.relPath) }}</span>
                    <button class="mini" title="删除音频" @click.stop="removeAudioTrack('ambient', item.id)">×</button>
                  </div>
                  <div v-if="!audioTracks.ambient.length" class="ow-detail-empty">背景声轨为空。</div>
                </div>
              </div>
            </section>

            <section v-if="shotResults.length" class="ow-card">
              <div class="ow-card-head"><b>平台结果</b><span>{{ shotResults.length }} 个</span><button v-if="selectedResults.length" class="mini ow-result-delete" @click="deleteSelectedResults">删除所选</button></div>
              <div class="ow-platform-results">
                <div v-for="item in shotResults" :key="item.id" class="ow-platform-result" :class="{ 'is-video': item.kind !== 'image' }">
                  <button class="ow-result-check" :class="{ on: selectedResults.includes(item.id) }" :title="selectedResults.includes(item.id) ? '取消选择' : '选择'" @click.stop="toggleResult(item.id)"></button>
                  <img v-if="item.kind === 'image' && item.url" :src="item.url" alt="" />
                  <video v-else-if="item.url && !gpuHeavyActive" :src="item.url" controls preload="none"></video>
                  <div v-else-if="item.url && gpuHeavyActive" class="ow-result-missing">GPU 任务运行中，已暂停视频预览</div>
                  <div v-else class="ow-result-missing">文件缺失，可勾选后删除这条结果</div>
                  <div class="ow-platform-result-meta"><b>{{ item.platform || '平台' }}</b><span>{{ item.kind === 'image' ? '图片' : '视频' }}{{ item.missing ? ' · 缺失' : '' }}</span></div>
                  <div v-if="item.kind === 'image'" class="ow-platform-result-actions">
                    <button class="mini" @click="useShotResult(item, 'first')">设为首帧</button>
                    <button class="mini" @click="useShotResult(item, 'last')">设为尾帧</button>
                  </div>
                </div>
              </div>
            </section>

            <section v-if="shotChecks.length" class="ow-card">
              <div class="ow-card-head"><b>镜头校验</b><span>{{ shotChecks.length }} 项</span></div>
              <div class="ow-checks"><div v-for="(check, index) in shotChecks" :key="index" class="ow-check" :class="check.tone">{{ check.text }}</div></div>
            </section>
          </div>
        </template>
      </div>

      <div v-else-if="sidePane === 'reference' && linkedRef?.kind === 'asset'" class="ai-ow-center ow-side-pane">
        <AgentAssetDetail :asset-id="linkedRef.id" @close="sidePane = 'detail'" />
      </div>

      <div v-else-if="sidePane === 'reference' && linkedRef?.kind === 'individual'" class="ai-ow-center ow-side-pane ow-ref-individual">
        <IndividualView detail-only :target-id="linkedRef.id" @close="sidePane = 'detail'" />
      </div>

      <AgentWorkspace v-else class="ow-side-pane" :session-id="agentSessionId" :selected-path="workspaceFocus" @select="workspaceFocus = $event" />
    </section>

    </div>

    <UiDialog :open="!!newCastOpen" title="新增角色" content-class="ow-modal" hide-header @update:open="v => { if (!v) newCastOpen = false }">
        <header><b>新增角色</b><button class="mini" @click="newCastOpen = false">关闭</button></header>
        <div class="ow-cast-form">
          <label><span>分类</span><UiSelect :model-value="newCastKind" :options="CAST_KIND_OPTIONS" @update:model-value="setNewCastKind" /></label>
          <label><span>角色名</span><input v-model="newCastName" class="ui-field" placeholder="例如 角色B" /></label>
          <label><span>角色描述</span><textarea v-model="newCastDesc" class="ui-field" placeholder="外观、身份或连续性要求" /></label>
        </div>
        <footer><button class="mini" @click="newCastOpen = false">取消</button><button class="mini accent" :disabled="!newCastName.trim()" @click="addNewCast">创建角色</button></footer>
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
        <footer class="ow-picker-foot"><UiPager v-model:page="castRefPage" :pages="castRefPages" /><button class="mini accent" :disabled="!pickRefKeys.length" @click="confirmAddCastRefs">添加所选{{ pickRefKeys.length ? `（${pickRefKeys.length}）` : '' }}</button></footer>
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
        <footer class="ai-modal-foot ow-source-foot"><span>{{ sourceSelected.length }} 已选</span><button class="btn primary" :disabled="!sourceSelected.length" @click="addSources">加入项目</button></footer>
  </UiDialog>

    <audio ref="audioEl" class="ow-audio" @ended="audioPlaying = false; playingSoundKey = null"></audio>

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
        <footer><span>本地编译，不改源文件</span><button class="mini accent" :disabled="exporting" @click="exportPack">{{ exporting ? '导出中…' : '导出' }}</button></footer>
  </UiDialog>

    <UiDialog :open="!!frameLightbox" title="图片预览" content-class="lightbox-dialog" overlay-class="lightbox-mask" hide-header @update:open="v => { if (!v) frameLightbox = null }">
      <div v-if="frameCurrent && frameLightbox" class="lb-stage">
        <button v-if="frameLightbox.items.length > 1" class="lb-arrow" :disabled="frameLightbox.index === 0" title="上一张（←）" aria-label="上一张" @click="stepLightbox(-1)">‹</button>
        <figure class="lb-fig">
          <img class="lightbox-img" :src="frameCurrent.url" :alt="frameCurrent.label" />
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
        <footer class="ai-modal-foot"><button class="btn primary" :disabled="!frameChoice" @click="applyFrame">应用</button></footer>
  </UiDialog>
  </div>
</template>

<style scoped>
.ai-ow{height:100%;min-height:0;display:flex;flex-direction:column;background:var(--paper);--ok:var(--success);--ok-soft:var(--success-soft);--ok-line:var(--success-border);--warn:var(--warning);--warn-soft:var(--warning-soft);--warn-line:var(--warning-border);--bad:var(--danger);--bad-soft:var(--danger-soft);--bad-line:var(--danger-border)}
.ai-ow-head{display:flex;flex-direction:column;background:var(--paper);border-bottom:1px solid var(--line);flex:none;min-width:0}
.ai-ow-title-row{display:flex;align-items:center;gap:10px;padding:0 14px;height:40px;min-height:40px;min-width:0;overflow:hidden}
.ai-ow-workbench{display:flex;align-items:center;gap:4px;height:34px;padding:0 7px;border:0;border-radius:8px;background:transparent;cursor:pointer;min-width:0;max-width:340px;text-align:left;transition:background .12s}
.ai-ow-workbench:hover{background:var(--surface-2)}
.ai-ow-workbench>svg{width:14px;height:14px;flex:none;color:var(--muted)}
.ai-ow-workbench .ai-ow-title{max-width:none}
.ai-back{height:26px;padding:0 4px;border:0;border-radius:6px;background:transparent;color:var(--muted);font-size:12px;cursor:pointer;display:inline-flex;align-items:center;flex:none;transition:background .12s,color .12s}
.ai-back:hover{background:var(--surface-2);color:var(--ink)}
.ai-ow-title{min-width:0;max-width:220px;display:flex;flex-direction:column;gap:1px;flex:0 1 auto}
.ai-ow-title b{font-size:15px;font-weight:600;letter-spacing:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:220px}
.ai-ow-title span{font-size:11px;color:var(--muted)}
.ai-ow-actions{margin-left:auto;display:flex;gap:5px;flex:none}
.ai-ow-main{flex:1;min-height:0;display:grid;grid-template-columns:var(--ow-rail) 1px minmax(0,1fr) 1px var(--ow-agent);background:var(--paper)}
.ai-ow-main.side-collapsed{grid-template-columns:var(--ow-rail) 1px minmax(0,1fr) 0 var(--ow-agent)}
.ai-ow-rail{grid-column:1}
.rail-resizer{grid-column:2}
.ai-ow-agent{grid-column:3}
.side-resizer{grid-column:4}
.ai-ow-sidepane,.ai-ow-siderail{grid-column:5}
.ai-ow-siderail{background:var(--panel);border-left:1px solid var(--line);display:flex;flex-direction:column;align-items:center;gap:4px;padding-top:8px;min-height:0}
.ai-siderail-btn{width:30px;height:30px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted);display:grid;place-items:center;cursor:pointer;flex:none}
.ai-siderail-btn:hover,.ai-siderail-btn.on{background:var(--surface-2);color:var(--ink)}
.ai-siderail-btn svg{width:16px;height:16px}
.ai-siderail-glyph{width:16px;height:16px;display:grid;place-items:center;font-size:11px;font-weight:600}
.ai-resizer{width:9px;justify-self:center;cursor:col-resize;background:transparent;position:relative;touch-action:none;z-index:4}
.ai-resizer::before{content:"";position:absolute;left:4px;top:0;bottom:0;width:1px;background:var(--line)}
.ai-resizer::after{content:"";position:absolute;left:-2px;top:calc(var(--resizer-y,-100px) - 38px);width:13px;height:76px;background:linear-gradient(to bottom,transparent 0%,var(--accent) 42%,var(--accent) 58%,transparent 100%) center/1px 76px no-repeat,radial-gradient(ellipse at center,var(--accent-border) 0%,transparent 72%);opacity:0;transition:opacity .12s;pointer-events:none}
.ai-resizer.glow::after,.ai-resizer.resizing::after{opacity:1}
.ai-ow-rail{background:var(--paper);display:flex;flex-direction:column;min-height:0}
.ai-ow-rail-head{display:flex;align-items:center;gap:7px;padding:10px 11px;border-bottom:1px solid var(--line);font-size:12px}
.ai-ow-rail-head span{margin-left:auto;font-size:11px;color:var(--muted)}
.ai-ow-tree{flex:1;min-height:0;overflow:auto;scrollbar-width:thin}
.ai-ow-episode{border-bottom:1px solid var(--line2)}
.ai-ow-episode-head,.ai-ow-scene-head{display:flex;align-items:center;gap:6px;padding:6px 8px;min-width:0;cursor:pointer;background:var(--surface-2)}
.ai-ow-episode-head{min-height:50px}
.ai-ow-episode-head b{font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600}
.ow-ep-thumb{width:34px;height:34px;object-fit:cover;background:var(--line);flex:none;border-radius:12px}
.ow-ep-fallback{width:34px;height:34px;display:grid;place-items:center;background:var(--line);color:var(--muted);font-size:11px;flex:none}
.ow-ep-main{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.ow-ep-main b{font-size:13px;font-weight:600;color:var(--ink)}
.ow-ep-main span{font-size:11px;color:var(--muted)}
.ai-ow-scene{border-top:1px solid var(--line2)}
.ai-ow-scene-head{padding-left:7px;background:var(--panel);border-left:1px solid var(--line);min-height:32px}
.ow-scene-label{font-size:12px;color:var(--sub);white-space:nowrap;flex:none}
.ai-ow-shot{display:flex;align-items:center;gap:7px;min-height:48px;padding:4px 7px;border-top:1px solid var(--line2);cursor:pointer;min-width:0;background:transparent}
.ai-ow-shot:hover{background:var(--surface-2)}
.ai-ow-shot.over,.ai-ow-scene-head.over,.ai-ow-episode-head.over{outline:1px dashed var(--accent);outline-offset:-2px;background:var(--accent-soft)}
.ai-ow-shot.dragging{opacity:.45}
.ai-ow-shot.on{background:var(--card);border-left:2px solid var(--accent);padding-left:4px}
.ai-ow-episode-head.on,.ai-ow-scene-head.on{background:var(--card);border-left:2px solid var(--accent);padding-left:6px;color:var(--ink)}
.ow-shot-grip{width:10px;flex:none;text-align:center;color:var(--muted);font-size:11px;line-height:1;cursor:grab;user-select:none}
.ow-shot-state{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:9px;flex:none;margin-left:auto;width:20px}
.shot-dot{width:6px;height:6px;border-radius:50%;background:var(--warn);flex:none;box-shadow:0 0 0 2px var(--warning-soft)}
.shot-dot.ok{background:var(--ok);box-shadow:0 0 0 2px rgba(62,125,92,.12)}
.shot-dot.bad{background:var(--bad);box-shadow:0 0 0 2px var(--danger-soft)}
.ow-shot-thumbs{display:flex;gap:3px;flex:none;width:55px}
.ow-shot-thumbs img,.ow-shot-thumb-empty{width:26px;height:32px;object-fit:cover;background:var(--surface-2);display:block}
.ow-shot-thumb-empty{border:1px dashed var(--line);display:grid;place-items:center;color:var(--muted);font-size:11px}
.ow-shot-thumb-empty::before{content:'+'}
.ow-shot-main{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.ow-shot-line{display:flex;align-items:center;gap:4px;min-width:0}
.ow-shot-line i{font:11px Consolas,monospace;color:var(--muted);flex:none;font-style:normal}
.ow-shot-line b{font-size:12px;font-weight:600;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ow-shot-main em{font-style:normal;font-size:11px;color:var(--muted)}
.ow-node-delete{width:26px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted);cursor:pointer;flex:none;display:grid;place-items:center;opacity:0;pointer-events:none;transition:opacity .12s,background .12s,color .12s}
.ai-ow-episode-head .ow-node-delete,.ai-ow-scene-head .ow-node-delete{margin-left:auto}
.ai-ow-episode-head:hover .ow-node-delete,.ai-ow-episode-head:focus-within .ow-node-delete,.ai-ow-scene-head:hover .ow-node-delete,.ai-ow-scene-head:focus-within .ow-node-delete,.ai-ow-shot:hover .ow-node-delete,.ai-ow-shot:focus-within .ow-node-delete,.ow-node-delete.pending{opacity:1;pointer-events:auto}
.ow-node-delete:hover,.ow-node-delete.pending{background:var(--danger-soft);color:var(--danger)}
.fold{width:12px;color:var(--muted);font-size:11px;flex:none}
.ai-ow-center{min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--paper)}
.ow-side-tabs{display:flex;align-items:stretch;gap:2px;height:36px;min-height:36px;padding:0 8px;border-bottom:1px solid var(--line);background:var(--panel);flex:none}
.ow-side-tabs .ow-tab{height:36px;padding:0 8px}
.ow-side-collapse{margin-left:auto;align-self:center;width:26px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted);display:grid;place-items:center;cursor:pointer;flex:none}
.ow-side-collapse:hover{background:var(--hover);color:var(--ink)}
.ow-side-collapse svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.3;stroke-linecap:round;stroke-linejoin:round}
.ow-side-pane{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}
.ai-ow-shotbar{display:flex;align-items:center;gap:7px;height:40px;padding:0 13px;background:var(--panel);border-bottom:1px solid var(--line);flex:none}
.ow-shotbar-title{font-size:13px;font-weight:600;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ai-ow-scroll{flex:1;min-height:0;overflow:auto;padding:10px 12px 14px;scrollbar-width:none}
.ai-ow-scroll::-webkit-scrollbar{display:none}
.ow-card{background:var(--card-ai);border:1px solid var(--line);border-radius:12px;box-shadow:none;margin-bottom:0;overflow:hidden}
.ow-card-head{display:flex;align-items:center;gap:6px;padding:7px 9px;border-bottom:1px solid var(--line2);min-width:0}
.ow-card-head b{font-size:12px;font-weight:600}
.ow-card-head>span{font-size:11px;color:var(--muted)}
.ow-card-head>.ow-card-actions{margin-left:auto;display:flex;gap:4px;flex:none}
.ow-frame-strip{display:flex;align-items:center;gap:16px;padding:12px 14px;overflow:auto;scrollbar-width:none;min-height:196px;position:relative}
.ow-frame-strip::-webkit-scrollbar{display:none}
.ow-frame-strip::before{content:"";position:absolute;left:12px;right:12px;top:97px;height:1px;background:var(--line2);z-index:0}
.ow-frame{width:120px;height:170px;border:1px solid var(--line);background:var(--card);position:relative;padding:0;cursor:pointer;flex:none;border-radius:12px;overflow:hidden;box-shadow:none;z-index:1}
.ow-frame img{width:100%;height:100%;object-fit:cover;display:block}
.ow-frame>span{display:grid;place-items:center;height:100%;color:var(--muted);font-size:20px;background:var(--surface-2)}
.ow-frame.empty{border-style:dashed;background:var(--panel)}
.ow-frame.empty>span{background:transparent}
.ow-frame .ow-frame-label{position:absolute;left:0;top:0;font-style:normal;font-size:11px;line-height:18px;padding:0 7px;background:var(--accent);color:#fff;letter-spacing:0;border-radius:0 0 3px 0}
.ow-frame .ow-frame-index{position:absolute;right:5px;top:5px;font:11px/17px Consolas,monospace;width:18px;text-align:center;background:var(--card);color:var(--accent);border:1px solid var(--line);border-radius:6px;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.ow-frame .x{position:absolute;right:4px;bottom:4px;font-style:normal;font-size:13px;line-height:22px;width:26px;height:26px;text-align:center;background:rgba(15,23,42,.62);color:#fff;border-radius:6px}
.ow-frame-drag{position:absolute;left:4px;bottom:4px;width:26px;height:26px;display:grid;place-items:center;background:rgba(15,23,42,.58);color:#fff;border-radius:6px;cursor:grab}
.ow-frame-drag svg{width:9px;height:9px;fill:none;stroke:currentColor;stroke-width:1.1;stroke-linecap:round}
.ow-frame.add{width:120px;height:170px;display:grid;place-items:center;background:var(--panel);border-style:dashed;color:var(--muted);padding:0}
.ow-frame.add>span{display:grid;place-items:center;font-size:14px;background:transparent;color:var(--muted);height:auto;width:auto}
.ow-frame .x,.ow-frame-drag{opacity:0;transition:opacity .12s}
.ow-frame:hover .x,.ow-frame:hover .ow-frame-drag,.ow-frame:focus-within .x,.ow-frame:focus-within .ow-frame-drag{opacity:1}
@media (hover:none){.ow-frame .x,.ow-frame-drag{opacity:1}}
.ow-frame.kf.dragging{opacity:.45}
.ow-frame-actions{position:relative;display:flex;gap:6px}
.ow-prompt-grid{display:grid;grid-template-columns:1fr;gap:0;padding:10px 12px}
.ow-prompt{border:0;background:transparent;border-radius:0;padding:0;min-width:0;position:relative}
.ow-script-editor{width:100%;min-height:168px;max-height:260px;overflow:auto;border:1px solid var(--line2);outline:none;background:var(--card);border-radius:8px;font:13px/1.75 "Segoe UI","Microsoft YaHei",sans-serif;color:var(--ink);white-space:pre-wrap;word-break:break-word;user-select:text;scrollbar-width:thin;padding:10px 12px;transition:border-color .15s}
.ow-muted-count{font-size:11px;color:var(--muted)}
.ow-structured-body{padding:9px 12px 11px}
.ow-dialogue-row{display:grid;grid-template-columns:130px minmax(0,1fr) 84px 96px 28px;gap:8px;align-items:center;padding:7px 0;border-top:1px solid var(--line2)}
.ow-dialogue-row:first-child{border-top:0;padding-top:2px}
.ow-dialogue-row .ui-field,.ow-dir-grid .ui-field{height:28px;font-size:12px}
.ow-dir-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px 10px;padding:4px 0}
.ow-dir-grid.quad{grid-template-columns:repeat(2,minmax(0,1fr))}
.ow-dir-field{display:flex;flex-direction:column;gap:4px;font-size:11px;color:var(--muted);min-width:0}
.ow-dir-field .ui-field{height:28px;font-size:12px}
.ow-dir-notes{width:100%;padding-top:2px}
.ow-structured-foot{padding:6px 0 8px}
.ow-action-row{display:grid;grid-template-columns:130px minmax(0,1fr) 28px;gap:8px;align-items:center;padding:7px 0;border-top:1px solid var(--line2)}
.ow-script-editor::-webkit-scrollbar{display:none}
.ow-script-editor:focus,.ow-script-editor:focus-visible{border-color:var(--accent);box-shadow:none}
.ow-script-editor:empty:before{content:attr(data-placeholder);color:var(--muted)}
:deep(.ow-ref-chip){display:inline-flex;align-items:center;height:26px;padding:0 6px;margin:0 2px;border:1px solid var(--accent-border);background:var(--accent-soft);color:var(--accent-deep);border-radius:6px;font-size:12px;line-height:22px;white-space:nowrap;vertical-align:1px;user-select:none;max-width:180px;overflow:hidden;text-overflow:ellipsis}
:deep(.ow-ref-chip[data-kind="sound"]){border-color:var(--info-border);background:var(--info-soft);color:var(--info)}
:deep(.ow-ref-chip[data-kind="keyframe"]){border-color:var(--warning-border);background:var(--warning-soft);color:var(--warning)}
:deep(.ow-ref-chip[data-kind="file"]){border-color:var(--line);background:var(--surface-2);color:var(--sub)}
:deep(.ow-ref-chip .ref-x){border:0;background:none;color:inherit;opacity:.62;cursor:pointer;font-size:11px;line-height:1;padding:0 1px;margin-left:3px;flex:none}
:deep(.ow-ref-chip .ref-x:hover){opacity:1}
.ow-ref-anchor{position:absolute;left:0;bottom:0;width:1px;height:1px;pointer-events:none}

.ow-detail-block{padding:10px 12px 11px;border-top:1px solid var(--line2)}
.ow-detail-block:first-of-type{border-top:0}
.ow-detail-block h4{font-size:11px;font-weight:600;color:var(--muted);letter-spacing:0;margin-bottom:5px}
.ow-role-row{display:flex;align-items:flex-start;gap:7px;padding:4px 0;min-width:0}
.ow-role-row img,.ow-role-avatar{width:26px;height:32px;object-fit:cover;background:var(--line);display:grid;place-items:center;color:var(--muted);font-size:11px;flex:none}
.ow-role-main{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.ow-role-main b{font-size:12px;font-weight:600;color:var(--ink)}
.ow-role-main span{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-sound-row{display:flex;align-items:center;gap:7px;padding:4px 0;min-width:0;cursor:pointer;border-radius:6px}
.ow-sound-row:hover{background:var(--surface-2)}
.ow-play{width:26px;height:26px;border:1px solid var(--line);border-radius:50%;background:var(--card);color:var(--accent-deep);font-size:12px;line-height:1;display:grid;place-items:center;cursor:pointer;flex:none;padding:0}
.ow-play[disabled]{color:var(--muted);cursor:not-allowed}
.ow-pick-item{position:relative}
.ow-pick-item.on{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
.ow-picker-tools{padding:8px 12px 0}
.ow-picker-foot{display:flex;align-items:center;justify-content:center;gap:10px}
.ow-picker-foot span{font-size:11px;color:var(--muted)}
.ow-voice-person{display:flex;flex-direction:column;gap:6px;align-items:stretch;text-align:left}
.ow-voice-person audio{width:100%;height:28px}
.ow-cast-refs{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px;padding:9px 11px}
.ow-cast-ref{position:relative;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:var(--surface-2)}
.ow-cast-ref-open{display:block;width:100%;padding:0;border:0;background:var(--paper);cursor:zoom-in}
.ow-cast-ref img{width:100%;height:120px;object-fit:contain;display:block;background:var(--paper)}
.ow-cast-ref-tag{position:absolute;left:6px;bottom:6px;padding:1px 5px;border-radius:4px;background:rgba(0,0,0,.55);color:#fff;font-size:10px;line-height:1.4;pointer-events:none}
.ow-cast-ref .ow-result-missing{min-height:120px}
.ow-result-missing{display:flex;align-items:center;justify-content:center;min-height:90px;border-radius:6px;background:var(--surface-2);color:var(--muted);font-size:11px;padding:10px;text-align:center}
.ow-result-check{position:absolute;top:12px;right:12px;width:16px;height:16px;border-radius:50%;border:1.5px solid var(--line-strong);background:var(--card);padding:0;cursor:pointer;z-index:2}
.ow-result-check.on{border-color:var(--accent);background:var(--accent)}
.ow-result-check.on::after{content:'';position:absolute;inset:4px;border-radius:50%;background:var(--card)}
.ow-result-delete{margin-left:auto;color:var(--danger,#c2413a)}
.ow-platform-result{position:relative}
.ow-platform-results{display:flex;flex-direction:column;gap:8px;padding:8px 10px}
.ow-platform-result{display:grid;grid-template-columns:80px minmax(0,1fr);gap:8px;align-items:center}
.ow-platform-result img,.ow-platform-result video{width:80px;height:52px;object-fit:cover;border-radius:6px;background:var(--surface-2)}
.ow-platform-result video{object-fit:contain}
.ow-platform-result.is-video{grid-template-columns:minmax(0,1fr);gap:6px;padding:6px;border:1px solid var(--line2);border-radius:8px;background:var(--card)}
.ow-platform-result.is-video video{width:100%;height:auto;max-height:260px;object-fit:contain;border-radius:6px;background:#000}
.ow-platform-result-meta{display:flex;flex-direction:column;gap:2px;min-width:0}
.ow-platform-result.is-video .ow-platform-result-meta{flex-direction:row;align-items:center;justify-content:space-between;gap:8px;padding:0 2px 2px}
.ow-platform-result-meta b{font-size:11px;color:var(--ink)}
.ow-platform-result-meta span{font-size:11px;color:var(--muted)}
.ow-platform-result-actions{display:flex;gap:6px;grid-column:2}
.ow-sound-row>div{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.ow-sound-row b{font-size:11px;font-weight:600;color:var(--ink)}
.ow-sound-row span{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-sound-row>em{font-style:normal;font-size:11px;color:var(--muted);flex:none}
.ow-detail-empty{font-size:11px;color:var(--muted);padding:5px 0}

.ow-track-panel{display:flex;flex-direction:column;gap:5px;padding-top:6px}
.ow-track-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.ow-track-head b{font-size:12px;color:var(--ink)}
.ow-track-row{display:flex;align-items:center;gap:7px;padding:4px 0;border-top:1px solid var(--line2)}
.ow-track-row span{flex:1;font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-cast-voice{display:flex;flex-direction:column;gap:7px;padding:9px 11px}
.ow-cast-voice audio{width:100%;height:30px}
.ow-cast-voice-meta{font-size:11px;color:var(--muted)}
.ow-cast-voice .mini{align-self:flex-start}
.ow-speaker-list{display:flex;flex-wrap:wrap;gap:6px;padding:2px 0}
.ow-speaker{display:flex;flex-direction:column;align-items:flex-start;gap:1px;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--ink);cursor:pointer;text-align:left}
.ow-speaker b{font-size:12px;font-weight:600}
.ow-speaker span{font-size:11px;color:var(--muted)}
.ow-speaker.on{border-color:var(--accent-border);background:var(--accent-soft)}
.ow-speaker:hover{background:var(--surface-2)}
.ow-tabs{display:flex;align-items:stretch;gap:2px;height:40px;padding:0 8px;border-bottom:1px solid var(--line);background:var(--panel);flex:none}
.ow-tab{border:0;background:transparent;color:var(--muted);font-size:12px;height:40px;padding:0 9px;border-bottom:2px solid transparent;border-radius:0;cursor:pointer;display:flex;align-items:center;gap:5px}
.ow-tab span{font-size:11px;line-height:16px;padding:0 4px;border:1px solid var(--line);border-radius:6px;color:var(--muted);background:var(--card)}
.ow-tab.on{color:var(--ink);font-weight:600;border-bottom-color:var(--accent)}
.ow-tab.on span{color:var(--accent-deep);border-color:var(--accent-border);background:var(--accent-soft)}
.ow-cast-rail-list{flex:1;min-height:0;overflow:auto;padding:6px;scrollbar-width:none}
.ow-cast-rail-list::-webkit-scrollbar{display:none}
.ow-cast-rail-row{position:relative;display:flex;min-width:0}
.ow-cast-rail-item{display:flex;align-items:center;gap:7px;width:100%;text-align:left;border:0;border-left:2px solid transparent;background:transparent;padding:6px 34px 6px 7px;cursor:pointer;min-width:0}
.ow-cast-map-dot{width:6px;height:6px;border-radius:50%;background:var(--warn);flex:none;margin-left:auto;margin-right:4px}
.ow-cast-map-dot.on{background:var(--ok)}
.ow-cast-delete{position:absolute;right:4px;top:50%;transform:translateY(-50%);width:26px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted);cursor:pointer;display:grid;place-items:center;opacity:0;pointer-events:none;transition:opacity .12s,background .12s,color .12s;z-index:1}
.ow-cast-rail-row:hover .ow-cast-delete,.ow-cast-rail-row:focus-within .ow-cast-delete,.ow-cast-rail-row .ow-cast-delete.pending{opacity:1;pointer-events:auto}
.ow-cast-delete:hover,.ow-cast-delete.pending{background:var(--danger-soft);color:var(--danger)}
.ow-cast-rail-item:hover{background:var(--surface-2)}
.ow-cast-rail-item.on{background:var(--card);border-left-color:var(--accent)}
.ow-cast-rail-item img,.ow-cast-rail-item .ow-cast-avatar{width:28px;height:34px;object-fit:cover;background:var(--line);display:grid;place-items:center;color:var(--muted);font-size:11px;flex:none}
.ow-cast-rail-main{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.ow-cast-rail-main b{font-size:12px;font-weight:600;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-ep-add-card,.ow-scene-add-card,.ow-shot-add-card{display:flex;align-items:center;gap:7px;border:1px dashed var(--line);background:transparent;color:var(--muted);cursor:pointer;text-align:left;border-radius:6px}
.ow-ep-add-card{width:calc(100% - 12px);margin:6px;padding:9px 8px}
.ow-scene-add-card{width:calc(100% - 16px);margin:6px 8px 10px;padding:9px 8px}
.ow-shot-add-card{width:calc(100% - 10px);margin:4px 5px 6px;padding:6px 8px}
.ow-ep-add-card:hover,.ow-scene-add-card:hover,.ow-shot-add-card:hover{border-color:var(--accent-border);color:var(--accent-deep);background:var(--panel)}
.ow-ep-add-card span,.ow-scene-add-card span,.ow-shot-add-card span{width:26px;height:26px;display:grid;place-items:center;font-size:14px;flex:none}
.ow-ep-add-card b,.ow-scene-add-card b,.ow-shot-add-card b{font-size:12px;font-weight:600}
.ow-cast-add-card{display:flex;align-items:center;gap:7px;width:calc(100% - 2px);margin:3px 1px 5px;padding:8px 7px;border:1px dashed var(--line);background:transparent;color:var(--muted);cursor:pointer;text-align:left;border-radius:6px}
.ow-cast-add-card:hover{border-color:var(--accent-border);color:var(--accent-deep);background:var(--panel)}
.ow-cast-add-card span{width:28px;height:34px;display:grid;place-items:center;font-size:14px;color:inherit;flex:none}
.ow-cast-add-card b{font-size:11px;font-weight:600}
.ow-cast-filters{display:flex;gap:2px;padding:6px 6px 2px;flex:none;border-bottom:1px solid var(--line)}
.ow-cast-filter{border:0;background:transparent;color:var(--muted);font-size:11px;padding:3px 7px;border-radius:6px;cursor:pointer;display:flex;align-items:center;gap:4px}
.ow-cast-filter span{font-size:10px;color:var(--muted)}
.ow-cast-filter:hover{background:var(--surface-2)}
.ow-cast-filter.on{background:var(--accent-soft);color:var(--accent-deep)}
.ow-cast-filter.on span{color:var(--accent-deep)}
.ow-cast-rail-main small{font-size:10px;color:var(--muted);line-height:12px}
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
.ow-scene-ref-item.on{border-color:var(--accent);background:var(--accent-soft)}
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
.ow-cast-form{display:flex;flex-direction:column;gap:8px;padding:10px}
.ow-cast-form label{display:flex;flex-direction:column;gap:3px}
.ow-cast-form label>span{font-size:11px;color:var(--muted)}
.ow-cast-form textarea{height:84px;max-height:160px}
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
.ow-checks{padding:5px 9px 8px}
.ow-check{font-size:11px;padding:4px 0;color:var(--sub);border-bottom:1px dashed var(--line2)}
.ow-check:last-child{border-bottom:0}
.ow-check.bad{color:var(--bad)}
.ow-check.warn{color:var(--warn)}
.ow-check.ok{color:var(--ok)}
.ai-ow-agent{min-height:0;background:var(--paper);display:flex;flex-direction:column;border-left:1px solid var(--line);border-right:1px solid var(--line)}
.ai-ow-empty{padding:30px;text-align:center;color:var(--muted);font-size:11px}
.ow-modal header{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line);font-size:12px}
.ai-source-search{flex:1;display:flex;min-width:0}
.ow-modal header .mini{margin-left:auto}
.ow-modal textarea{flex:1;min-height:320px;border:0;resize:none;padding:12px;font-size:12px;line-height:1.7;background:var(--card);outline:none}
.ow-modal textarea:focus-visible{box-shadow:none}
.ow-modal footer{display:flex;align-items:center;gap:8px;padding:9px 12px;border-top:1px solid var(--line);font-size:11px;color:var(--muted)}
.ow-modal footer .mini{margin-left:auto}
.ow-source-list{max-height:380px;overflow:auto;padding:7px;display:flex;flex-direction:column;gap:3px}
.ow-source{display:flex;align-items:center;gap:8px;border:1px solid var(--line);background:var(--card);padding:6px 8px;font-size:11px;color:var(--sub);text-align:left;cursor:pointer;border-radius:6px;min-width:0}
.ow-source.on{border-color:var(--accent);background:var(--accent-soft)}
.ow-source img,.ow-source-glyph{width:36px;height:36px;border-radius:6px;object-fit:cover;background:var(--surface-2);border:1px solid var(--line2);flex:none}
.ow-source-glyph{display:grid;place-items:center;color:var(--muted);font-size:10px}
.ow-source-main{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.ow-source-main b{font-weight:500;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-source-main em{font-style:normal;font-size:10px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-source-extra{margin-left:auto;font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ow-check-box{width:18px;height:18px;border:1px solid var(--line-strong);border-radius:5px;background:var(--card);color:var(--primary-fg);display:grid;place-items:center;font-size:11px;line-height:1;flex:none}
.ow-check-box.on{background:var(--accent);border-color:var(--accent);color:var(--primary-fg)}
.ow-source-foot .btn{margin-left:auto}
.ow-cast-modal{width:560px}
.ow-cast-add{display:flex;gap:5px;padding:8px}
.ow-cast-add input{flex:1;min-width:0}
.ow-cast-list{padding:0 8px 8px;display:flex;flex-direction:column;max-height:420px;overflow:auto;scrollbar-width:thin}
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

[data-theme="dark"] .ai-ow-shot.on,[data-theme="dark"] .ow-frame,[data-theme="dark"] .ow-source,[data-theme="dark"] .ow-modal textarea,[data-theme="dark"] .ai-model-btn{background:var(--card);color:var(--ink)}
[data-theme="dark"] .ai-ow-episode-head.on,[data-theme="dark"] .ai-ow-scene-head.on{background:var(--card);color:var(--ink)}
[data-theme="dark"] .ai-ow-episode-head,[data-theme="dark"] .ai-ow-scene-head,[data-theme="dark"] .ow-frame>span,[data-theme="dark"] .ow-frame.add{background:var(--surface-2)}
[data-theme="dark"] :deep(.ow-ref-chip){background:var(--accent-soft);border-color:var(--accent-border);color:var(--accent-deep)}
[data-theme="dark"] .ow-shot-thumb-empty,[data-theme="dark"] .ow-ep-thumb,[data-theme="dark"] .ow-ep-fallback,[data-theme="dark"] .ow-role-row img,[data-theme="dark"] .ow-role-avatar{background:var(--surface-2)}
[data-theme="dark"] .ow-play{background:var(--card)}
[data-theme="dark"] .ow-frame.empty,[data-theme="dark"] .ow-frame.add{background:var(--surface-2)}
[data-theme="dark"] .ow-tab span,[data-theme="dark"] .ow-cast-rail-item.on,[data-theme="dark"] .ow-view-grid figure{background:var(--card);color:var(--ink)}
[data-theme="dark"] .ow-cast-rail-item:hover{background:var(--surface-2)}
[data-theme="dark"] .ow-ep-add-card:hover,[data-theme="dark"] .ow-scene-add-card:hover,[data-theme="dark"] .ow-cast-add-card:hover,[data-theme="dark"] .ow-view-map-people{background:var(--surface-2)}
[data-theme="dark"] .ow-view-map-person.on{background:var(--card);color:var(--ink)}
[data-theme="dark"] .ow-view-grid figcaption{background:var(--surface-2)}
[data-theme="dark"] .ow-cast-avatar{background:var(--surface-2)}
[data-theme="dark"] .ow-sound-row:hover{background:var(--surface-2)}
[data-theme="dark"] .ai-ow-shot:hover,[data-theme="dark"] .ai-model-btn.on{background:var(--accent-soft)}
[data-theme="dark"] .ow-frame>span{color:var(--sub)}

@media (max-width:1200px){
  .ow-frame{width:92px;height:128px}
  .ow-frame-strip{gap:8px;padding:10px 12px;min-height:150px}
  .ow-frame-strip::before{top:74px}
}
</style>