<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { api } from '../ipc'
import { notify, state, updateSettings } from '../store'
import AiMixWorkbench from './AiMixWorkbench.vue'
import GpuLutVideo from './GpuLutVideo.vue'
import SoundLibraryPanel from './SoundLibraryPanel.vue'
import UiSelect from '../ui/UiSelect.vue'
import UiMenu from '../ui/UiMenu.vue'
import { normalizeSubtitleStyle, shotDisplayNumbers, SUBTITLE_FONTS } from '../../../shared/ai'
import type { AiEditBundle, AiEditOverlayKeyframe, AiTimelineClip, RenderPreset, RenderQuality, SoundAsset, SoundKind } from '../../../shared/ai'
import { shotPathText } from '../outlinePath'

type Transition = 'cut' | 'dissolve' | 'fade' | 'wipeleft' | 'wiperight' | 'slideleft' | 'slideright' | 'zoomin'
type ColorTone = 'none' | 'warm' | 'cool' | 'mono'
type Motion = 'none' | 'pushin' | 'pullout' | 'panleft' | 'panright'
type SpeedCurve = 'none' | 'up' | 'down'
type AudioMode = 'mix' | 'native'

interface Effects {
  speed: number
  zoom: number
  zoomX: number
  zoomY: number
  brightness: number
  contrast: number
  saturation: number
  motion: Motion
  speedCurve: SpeedCurve
  lut: string
  color: ColorTone
  fill: boolean
}

interface SegmentState {
  id: string
  takeResultId: number | null
  inMs: number
  outMs: number
  transition: Transition
  transitionMs: number
  subtitle: string
  effects: Effects
  audio: AudioMode
  subtitleTiming: { startMs: number }[] | null
}

const DEFAULT_EFFECTS: Effects = { speed: 1, zoom: 1, zoomX: 0, zoomY: 0, brightness: 0, contrast: 0, saturation: 0, motion: 'none', speedCurve: 'none', lut: '', color: 'none' }

const MOTION_OPTIONS: { key: Motion; label: string }[] = [
  { key: 'none', label: '固定' },
  { key: 'pushin', label: '推近' },
  { key: 'pullout', label: '拉远' },
  { key: 'panleft', label: '左移' },
  { key: 'panright', label: '右移' }
]

const SPEED_CURVES: { key: SpeedCurve; label: string }[] = [
  { key: 'none', label: '匀速' },
  { key: 'up', label: '渐快' },
  { key: 'down', label: '渐慢' }
]

function normalizeEffects(input: any): Effects {
  return {
    speed: clamp(Number(input?.speed) || 1, 0.25, 4),
    zoom: clamp(Number(input?.zoom) || 1, 1, 3),
    zoomX: clamp(Number(input?.zoomX) || 0, -50, 50),
    zoomY: clamp(Number(input?.zoomY) || 0, -50, 50),
    brightness: clamp(Number(input?.brightness) || 0, -100, 100),
    contrast: clamp(Number(input?.contrast) || 0, -100, 100),
    saturation: clamp(Number(input?.saturation) || 0, -100, 100),
    motion: ['pushin', 'pullout', 'panleft', 'panright'].includes(String(input?.motion)) ? input.motion : 'none',
    speedCurve: ['up', 'down'].includes(String(input?.speedCurve)) ? input.speedCurve : 'none',
    lut: typeof input?.lut === 'string' ? input.lut.replace(/[\\/]/g, '').slice(0, 80) : '',
    color: ['warm', 'cool', 'mono'].includes(String(input?.color)) ? input.color : 'none',
    fill: input?.fill === true
  }
}

function segmentDuration(seg: SegmentState): number {
  return Math.max(0, Math.round((seg.outMs - seg.inMs) / clamp(seg.effects.speed || 1, 0.25, 4)))
}

function itemDuration(item: AssemblyItem): number {
  return item.segments.reduce((sum, seg) => sum + segmentDuration(seg), 0)
}

function activeSegmentOf(item: AssemblyItem | null | undefined): SegmentState | null {
  if (!item || !item.segments.length) return null
  return item.segments[clamp(item.segmentIndex, 0, item.segments.length - 1)] || null
}

function segmentsFromView(view: any): SegmentState[] {
  const list = Array.isArray(view?.segmentViews) && view.segmentViews.length ? view.segmentViews : [view]
  return list.map((seg: any, segIndex: number) => ({
    id: String(seg.id || `seg-${segIndex + 1}`),
    takeResultId: seg.takeResultId == null ? null : Number(seg.takeResultId),
    inMs: Math.max(0, Number(seg.inMs) || 0),
    outMs: Math.max(Number(seg.inMs) + 200, Number(seg.outMs) || Number(view?.sourceDurationMs) || 1000),
    transition: seg.transition || 'cut',
    transitionMs: Number(seg.transitionMs) || 350,
    subtitle: String(seg.subtitle || ''),
    effects: normalizeEffects(seg.effects),
    audio: seg.audio === 'native' ? 'native' : 'mix',
    subtitleTiming: Array.isArray(seg.subtitleTiming) ? seg.subtitleTiming.map((cue: any) => ({ startMs: Number(cue?.startMs) || 0 })) : null
  }))
}

function syncItem(item: AssemblyItem): void {
  item.segmentIndex = clamp(item.segmentIndex, 0, Math.max(0, item.segments.length - 1))
  item.subtitleText = item.segments.map(seg => seg.subtitle).filter(Boolean).join('\n')
  item.dialogueCount = item.subtitleText.split('\n').filter(Boolean).length
  const seg = activeSegmentOf(item)
  if (!seg) return
  item.takeResultId = seg.takeResultId
  item.transition = seg.transition
  item.transitionMs = seg.transitionMs
  const take = seg.takeResultId == null ? item.takes.find(t => t.resultId == null) : item.takes.find(t => t.resultId === seg.takeResultId)
  item.takeId = take?.id || item.takes[0]?.id || 'frame'
}

interface Take {
  id: string
  label: string
  durationMs: number
  thumb: string | null
  url: string | null
  resultId: number | null
  kind: 'video' | 'image' | 'frame'
}

interface AssemblyItem {
  index: number
  key: string
  path: string
  episodeTitle: string
  sceneKey: string
  sceneTitle: string
  shot: any
  title: string
  startMs: number
  durationMs: number
  firstUrl: string | null
  firstRel: string | null
  dialogueCount: number
  takes: Take[]
  takeId: string
  takeResultId: number | null
  inMs: number
  outMs: number
  transition: Transition
  transitionMs: number
  subtitleText: string
  sourceDurationMs: number
  segments: SegmentState[]
  segmentIndex: number
}

const props = defineProps<{
  project?: any
  projects?: any[]
  shots?: any[]
  nodes?: any[]
  cast?: any[]
  selectedId?: number | null
  focusClipId?: number | null
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'close-project'): void
  (e: 'run-agent', prompt: string): void
  (e: 'select:project', id: number): void
  (e: 'outline-changed', payload: { outline: any; selectedId: number | null }): void
}>()

const projectItems = computed(() => (props.projects || []).map((item: any) => ({
  key: `p:${item.id}`,
  label: item.name,
  active: item.id === Number(props.project?.id)
})))
function onProjectPick(key: string): void {
  if (!key.startsWith('p:')) return
  const id = Number(key.slice(2))
  if (id && id !== Number(props.project?.id)) emit('select:project', id)
}

const items = ref<AssemblyItem[]>([])
const bundle = ref<AiEditBundle | null>(null)
const subtitleStyle = computed(() => normalizeSubtitleStyle(state.settings.subtitle))

const SUBTITLE_FONT_LABELS: Record<string, string> = { 'Microsoft YaHei': '微软雅黑', SimHei: '黑体', SimSun: '宋体', KaiTi: '楷体', Arial: 'Arial' }
const subtitleFontOptions = SUBTITLE_FONTS.map(font => ({ value: font || 'default', label: font ? SUBTITLE_FONT_LABELS[font] || font : '默认' }))
const SUBTITLE_POSITIONS: { key: 'bottom' | 'middle' | 'top'; label: string }[] = [
  { key: 'bottom', label: '底部' },
  { key: 'middle', label: '中间' },
  { key: 'top', label: '顶部' }
]
const renderSettings = computed(() => {
  const raw = (state.settings.render || {}) as Partial<{ burnSubtitles: boolean; previewFull: boolean; preset: RenderPreset; quality: RenderQuality; cover: boolean }>
  return {
    burnSubtitles: raw.burnSubtitles !== false,
    previewFull: raw.previewFull === true,
    preset: (raw.preset || 'project') as RenderPreset,
    quality: (raw.quality || 'standard') as RenderQuality,
    cover: raw.cover === true
  }
})
const sideTab = ref<'shot' | 'clip' | 'overlay' | 'subtitle' | 'global' | 'library'>('shot')
const railWidth = ref(208)
const sideWidth = ref(320)
const mixHeight = ref(360)
type ResizeSide = 'rail' | 'side' | 'mix'
function markResizer(event: PointerEvent, on: boolean): void {
  const el = event.currentTarget as HTMLElement | null
  if (!el) return
  if (on) {
    const rect = el.getBoundingClientRect()
    if (el.classList.contains('resizer-x')) el.style.setProperty('--resizer-x', `${event.clientX - rect.left}px`)
    else el.style.setProperty('--resizer-y', `${event.clientY - rect.top}px`)
    el.classList.add('glow')
  } else {
    el.classList.remove('glow')
    el.style.removeProperty('--resizer-x')
    el.style.removeProperty('--resizer-y')
  }
}
function trackResizer(event: PointerEvent): void { markResizer(event, true) }
function clearResizer(event: PointerEvent): void { markResizer(event, false) }
function startResize(side: ResizeSide, event: PointerEvent): void {
  event.preventDefault()
  const horizontal = side === 'mix'
  const target = event.currentTarget as HTMLElement
  target.classList.add('resizing')
  const startX = event.clientX
  const startY = event.clientY
  const startRail = railWidth.value
  const startSide = sideWidth.value
  const startMix = mixHeight.value
  const stageHeight = target.parentElement?.getBoundingClientRect().height || 720
  document.body.style.cursor = horizontal ? 'row-resize' : 'col-resize'
  const onMove = (ev: PointerEvent) => {
    const rect = target.getBoundingClientRect()
    if (horizontal) {
      target.style.setProperty('--resizer-x', `${ev.clientX - rect.left}px`)
      const next = startMix - (ev.clientY - startY)
      mixHeight.value = Math.max(240, Math.min(Math.max(260, Math.round(stageHeight * 0.62)), next))
    } else {
      target.style.setProperty('--resizer-y', `${ev.clientY - rect.top}px`)
      const dx = ev.clientX - startX
      if (side === 'rail') railWidth.value = Math.max(176, Math.min(360, startRail + dx))
      else sideWidth.value = Math.max(320, Math.min(480, startSide - dx))
    }
  }
  const onUp = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    target.classList.remove('resizing')
    document.body.style.cursor = ''
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}
function resetResize(side: ResizeSide): void {
  if (side === 'rail') railWidth.value = 208
  else if (side === 'side') sideWidth.value = 320
  else mixHeight.value = 360
}
const loading = ref(true)
const saving = ref(false)
const rendering = ref(false)
const renderedUrl = ref('')
const renderedRel = ref('')
const luts = ref<string[]>([])
const lutOptions = computed(() => [{ value: 'none', label: '无 LUT' }, ...luts.value.map(name => ({ value: name, label: name }))])
const renderedVideo = ref<HTMLVideoElement | null>(null)
const previewVideo = ref<HTMLVideoElement | null>(null)
const previewImageEl = ref<HTMLImageElement | null>(null)
const saveError = ref('')
const mixRef = ref<any>(null)
const mixTotalMs = ref(0)
const selectedOutlineId = ref<number | null>(null)
const selectedOverlayId = ref<string | null>(null)
const playhead = ref(0)
const playing = ref(false)
let saveTimer = 0
let saveChain: Promise<void> = Promise.resolve()

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function fmt(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function fmtTenths(ms: number): string {
  const total = Math.max(0, ms) / 1000
  return `${Math.floor(total / 60)}:${String(Math.floor(total % 60)).padStart(2, '0')}.${Math.floor((total % 1) * 10)}`
}

function fmtShort(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`
}

function sceneTitleOf(scene: any, episodeNumber: number, sceneNumber: number): string {
  const prefix = shotPathText(episodeNumber, sceneNumber, 0) || `第 ${sceneNumber} 场`
  const title = String(scene?.title || '').trim().replace(/^(?:第\s*\d+\s*场|场\s*\d+)\s*[·:：\-—]?\s*/, '').trim()
  return title ? `${prefix} · ${title}` : prefix
}

function readableTitle(value: unknown, fallback: string): string {
  const text = String(value || '').trim()
  if (!text) return fallback
  if (/^[0-9a-f]{16,}$/i.test(text)) return fallback
  if (/^[0-9a-f]{8}-[0-9a-f-]{20,}$/i.test(text)) return fallback
  if (/\.(png|jpe?g|webp|gif|bmp|mp4|mov|webm|mkv)$/i.test(text)) return fallback
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
}

interface SubtitleLine {
  item: AssemblyItem
  segmentIndex: number
  lineIndex: number
  text: string
  startMs: number
  endMs: number
}

function makeSubtitles(item: AssemblyItem): SubtitleLine[] {
  if (!item.segments.length) return []
  const lines: SubtitleLine[] = []
  let cursor = itemStart(item)
  for (const [segmentIndex, segment] of item.segments.entries()) {
    const texts = segment.subtitle.split('\n').map(line => line.trim()).filter(Boolean)
    const duration = segmentDuration(segment)
    if (texts.length && duration > 0) {
      const step = duration / texts.length
      texts.forEach((text, lineIndex) => {
        const cue = segment.subtitleTiming?.[lineIndex]?.startMs
        const startMs = cursor + (cue == null ? lineIndex * step : clamp(Number(cue) || 0, 0, duration - 100))
        const endMs = Math.min(cursor + duration, startMs + Math.max(320, step - 120))
        lines.push({ item, segmentIndex, lineIndex, text, startMs, endMs })
      })
    }
    cursor += duration
  }
  return lines
}

function build(): void {
  const nodes = Array.isArray(props.nodes) ? props.nodes : []
  const shots = Array.isArray(props.shots) ? props.shots : []
  const sceneById = new Map<number, any>()
  const episodeById = new Map<number, any>()
  const nodeById = new Map<number, any>()
  for (const node of nodes) {
    if (!node || typeof node.id !== 'number') continue
    nodeById.set(node.id, node)
    if (node.kind === 'scene') sceneById.set(node.id, node)
    if (node.kind === 'episode') episodeById.set(node.id, node)
  }
  const sceneOrder = new Map<number, number>()
  let sceneIndex = 0
  for (const node of nodes) {
    if (node?.kind === 'scene' && !sceneOrder.has(node.id)) sceneOrder.set(node.id, sceneIndex++)
  }

  const next: AssemblyItem[] = []
  const numbering = shotDisplayNumbers([...nodes].sort((a: any, b: any) => Number(a?.sort || 0) - Number(b?.sort || 0)), shots)
  let startCursor = 0
  shots.forEach((shot: any, index: number) => {
    const node = nodeById.get(Number(shot.outlineId))
    const scene = node ? sceneById.get(Number(node.parentId)) : null
    const episode = scene ? episodeById.get(Number(scene.parentId)) : null
    const sceneKey = String(scene?.id ?? 'loose')
    const display = numbering.get(Number(shot.outlineId))
    const sceneNumber = display?.sceneNumber || (sceneOrder.get(Number(scene?.id)) ?? 0) + 1
    const shotNumber = display?.shotNumber ?? 0
    const episodeNumber = display?.episodeNumber ?? 0
    const durationMs = Math.max(500, Number(shot.durationMs) || 4000)
    const firstUrl = shot.firstUrl || null
    const dialogueLines = Array.isArray(shot.dialogueLines) ? shot.dialogueLines : []
    const subtitleText = dialogueLines
      .map((line: any) => String(line?.text || '').trim())
      .filter(Boolean)
      .join('\n')
    const takeThumb = firstUrl
    const takes: Take[] = [1, 2, 3].map(n => ({
      id: `t${n}`,
      label: `第${n}条`,
      durationMs,
      thumb: n === 1 ? takeThumb : null,
      url: null,
      resultId: null,
      kind: 'frame'
    }))
    next.push({
      index,
      key: shotNumber ? `第 ${shotNumber} 镜` : '镜头',
      path: shotPathText(episodeNumber, sceneNumber, shotNumber),
      episodeTitle: String(episode?.title || '未分集'),
      sceneKey,
      sceneTitle: scene ? sceneTitleOf(scene, episodeNumber, sceneNumber) : '未分场',
      shot,
      title: readableTitle(shot.title, `镜头 ${shotNumber}`),
      startMs: startCursor,
      durationMs,
      firstUrl,
      firstRel: null,
      dialogueCount: dialogueLines.filter((line: any) => String(line?.text || '').trim()).length,
      takes,
      takeId: 't1',
      takeResultId: null,
      inMs: Math.round(durationMs * 0.06),
      outMs: Math.round(durationMs * 0.94),
      transition: index === 0 ? 'fade' : 'cut',
      transitionMs: 350,
      subtitleText,
      sourceDurationMs: durationMs,
      segments: [{
        id: 'seg-1',
        takeResultId: null,
        inMs: Math.round(durationMs * 0.06),
        outMs: Math.round(durationMs * 0.94),
        transition: index === 0 ? 'fade' : 'cut',
        transitionMs: 350,
        subtitle: subtitleText,
        effects: { ...DEFAULT_EFFECTS },
        audio: 'mix',
        subtitleTiming: null
      }],
      segmentIndex: 0
    })
    startCursor += Math.max(0, Math.round((durationMs * 0.94) - (durationMs * 0.06)))
  })
  items.value = next
  const wanted = Number(props.selectedId)
  selectedOutlineId.value = next.some(item => Number(item.shot.outlineId) === wanted)
    ? wanted
    : (next[0]?.shot?.outlineId ?? null)
  playhead.value = Math.min(playhead.value, Math.max(0, totalMs.value))
  if (!next.length) playing.value = false
  loading.value = false
}

function applyBundle(next: AiEditBundle): void {
  const nodes = Array.isArray(props.nodes) ? props.nodes : []
  const scenes = nodes.filter((node: any) => node?.kind === 'scene')
  const sceneIndex = new Map<number, number>(scenes.map((scene: any, index: number) => [Number(scene.id), index]))
  const parentOf = new Map<number, number | null>(nodes.filter((node: any) => node?.kind === 'shot').map((node: any) => [Number(node.id), node.parentId == null ? null : Number(node.parentId)]))
  const numbering = shotDisplayNumbers([...nodes].sort((a: any, b: any) => Number(a?.sort || 0) - Number(b?.sort || 0)), next.shots)
  const shots = new Map<number, any>((Array.isArray(props.shots) ? props.shots : []).map((shot: any) => [Number(shot.outlineId), shot]))
  const nextItems: AssemblyItem[] = next.shots.map((view, index) => {
    const sceneId = parentOf.get(Number(view.outlineId)) ?? null
    const scene = sceneId == null ? null : scenes.find((item: any) => Number(item.id) === sceneId)
    const display = numbering.get(Number(view.outlineId))
    const sceneNumber = display?.sceneNumber || ((scene ? (sceneIndex.get(Number(scene.id)) ?? 0) : 0) + 1)
    const shotNumber = display?.shotNumber ?? 0
    const episodeNumber = display?.episodeNumber ?? 0
    const takes: Take[] = view.takes.length
      ? view.takes.map((take, takeIndex) => ({
          id: `r${take.resultId}`,
          label: `第${takeIndex + 1}条`,
          durationMs: view.sourceDurationMs,
          thumb: take.kind === 'image' ? take.url : null,
          url: take.url,
          resultId: take.resultId,
          kind: take.kind
        }))
      : view.firstUrl
        ? [{ id: 'frame', label: '首帧', durationMs: view.sourceDurationMs, thumb: view.firstUrl, url: null, resultId: null, kind: 'frame' as const }]
        : []
    const selectedTake = view.takeResultId == null ? takes.find(take => take.resultId == null) : takes.find(take => take.resultId === view.takeResultId)
    const shot = shots.get(Number(view.outlineId)) || { outlineId: view.outlineId, title: view.title }
    const segments = segmentsFromView(view)
    return {
      index,
      key: shotNumber ? `第 ${shotNumber} 镜` : '镜头',
      path: shotPathText(episodeNumber, sceneNumber, shotNumber),
      episodeTitle: '未分集',
      sceneKey: String(sceneId ?? 'loose'),
      sceneTitle: scene ? sceneTitleOf(scene, episodeNumber, sceneNumber) : '未分场',
      shot,
      title: readableTitle(view.title || shot.title, `镜头 ${shotNumber}`),
      startMs: Math.max(0, Number(view.startMs) || 0),
      durationMs: segments.reduce((sum, seg) => sum + segmentDuration(seg), 0),
      firstUrl: view.firstUrl || null,
      firstRel: view.firstRel || null,
      dialogueCount: view.subtitle.split('\n').filter(line => line.trim()).length,
      takes,
      takeId: selectedTake?.id || takes[0]?.id || 'frame',
      takeResultId: view.takeResultId,
      inMs: segments[0].inMs,
      outMs: segments[0].outMs,
      transition: segments[0].transition,
      transitionMs: Number(segments[0].transitionMs) || 350,
      subtitleText: view.subtitle,
      sourceDurationMs: view.sourceDurationMs,
      segments,
      segmentIndex: 0
    }
  })
  items.value = nextItems
  bundle.value = next
  const wanted = Number(selectedOutlineId.value ?? props.selectedId)
  selectedOutlineId.value = nextItems.some(item => Number(item.shot.outlineId) === wanted)
    ? wanted
    : (nextItems[0]?.shot?.outlineId ?? null)
  playhead.value = Math.min(playhead.value, Math.max(0, totalMs.value))
  if (!nextItems.length) playing.value = false
  loading.value = false
}

let loadSeq = 0
async function load(): Promise<void> {
  const projectId = Number(props.project?.id)
  if (!projectId) {
    loadSeq += 1
    build()
    return
  }
  const token = ++loadSeq
  loading.value = true
  try {
    const next = await api.aiEditGet(projectId)
    if (token !== loadSeq || Number(props.project?.id) !== projectId) return
    applyBundle(next)
    window.dispatchEvent(new Event('timeline:refresh'))
    const lutsNext = (await api.aiEditLuts(projectId).catch(() => null))?.luts || []
    if (token !== loadSeq || Number(props.project?.id) !== projectId) return
    luts.value = lutsNext
  } catch (error: any) {
    if (token !== loadSeq || Number(props.project?.id) !== projectId) return
    build()
    saveError.value = String(error?.message || error || '读取成片工作台失败')
  }
}

function invalidateRender(): void {
  renderedUrl.value = ''
}

function scheduleSave(): void {
  if (!bundle.value) return
  invalidateRender()
  if (saveTimer) window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    saveTimer = 0
    void saveNow()
  }, 450)
}

let saveBusy = false
let saveQueued = false
let saveWaiters: Array<() => void> = []

function shotPatchPayload(startAdjust?: (item: AssemblyItem) => number): any[] {
  return items.value.map(item => {
    const first = item.segments[0]
    const shift = startAdjust ? Math.round(startAdjust(item)) : 0
    return {
      outlineId: Number(item.shot.outlineId),
      startMs: Math.max(0, Math.round(item.startMs) + shift),
      takeResultId: first.takeResultId,
      inMs: Math.round(first.inMs),
      outMs: Math.round(first.outMs),
      transition: first.transition,
      transitionMs: first.transitionMs,
      subtitle: first.subtitle,
      segments: item.segments.map(seg => ({
        ...(seg.id ? { id: seg.id } : {}),
        takeResultId: seg.takeResultId,
        inMs: Math.round(seg.inMs),
        outMs: Math.round(seg.outMs),
        transition: seg.transition,
        transitionMs: seg.transitionMs,
        subtitle: seg.subtitle,
        effects: seg.effects,
        audio: seg.audio,
        subtitleTiming: seg.subtitleTiming
      }))
    }
  })
}

function waitForSaveIdle(): Promise<void> {
  if (!saveBusy) return Promise.resolve()
  return new Promise(resolve => saveWaiters.push(resolve))
}

async function saveNow(): Promise<void> {
  if (!bundle.value) return
  if (saveBusy) {
    saveQueued = true
    return new Promise<void>(resolve => saveWaiters.push(resolve))
  }
  const projectId = Number(props.project?.id)
  if (!projectId) return
  saveBusy = true
  saving.value = true
  saveError.value = ''
  const token = ++loadSeq
  try {
    const shots = shotPatchPayload()
    if (!shots.length) return
    let next
    try {
      next = await api.aiEditPatch(projectId, { baseVersion: bundle.value.version, shots })
    } catch (error: any) {
      if (!/版本已变化/.test(String(error?.message || error))) throw error
      if (token !== loadSeq || Number(props.project?.id) !== projectId) return
      const fresh = await api.aiEditGet(projectId)
      if (token !== loadSeq || Number(props.project?.id) !== projectId) return
      bundle.value = fresh
      next = await api.aiEditPatch(projectId, { baseVersion: fresh.version, shots })
    }
    if (token !== loadSeq || Number(props.project?.id) !== projectId) return
    bundle.value = next
    for (const view of next.shots) {
      const item = items.value.find(entry => Number(entry.shot.outlineId) === Number(view.outlineId))
      if (!item) continue
      item.startMs = Math.max(0, Number(view.startMs) || 0)
      item.segments = segmentsFromView(view)
      item.sourceDurationMs = Number(view.sourceDurationMs) || item.sourceDurationMs
      syncItem(item)
    }
    sortItems()
    window.dispatchEvent(new Event('timeline:refresh'))
  } catch (error: any) {
    if (projectId === Number(props.project?.id)) {
      saveError.value = String(error?.message || error || '保存失败')
      showFlash(`保存失败：${saveError.value}`)
    }
  } finally {
    saveBusy = false
    saving.value = false
    if (saveQueued) {
      saveQueued = false
      await saveNow()
    }
    const waiters = saveWaiters
    saveWaiters = []
    for (const resolve of waiters) resolve()
  }
}

async function closeWorkspace(): Promise<void> {
  stopPlayback()
  if (saveTimer) {
    window.clearTimeout(saveTimer)
    saveTimer = 0
  }
  await saveNow()
  if (saveError.value) return
  emit('close')
}

async function exitProject(): Promise<void> {
  stopPlayback()
  if (saveTimer) {
    window.clearTimeout(saveTimer)
    saveTimer = 0
  }
  await saveNow()
  if (saveError.value) return
  emit('close-project')
}

async function renderVideo(preview = true, extra: { shotIds?: number[]; fromMs?: number; toMs?: number } = {}): Promise<void> {
  const projectId = Number(props.project?.id)
  if (!projectId || rendering.value) return
  stopPlayback()
  rendering.value = true
  try {
    await saveNow()
    const withCover = !preview && renderSettings.value.cover
    const result = await api.aiEditRender(projectId, {
      preview,
      coverMs: withCover ? Math.round(playhead.value) : undefined,
      shotIds: extra.shotIds,
      fromMs: extra.fromMs,
      toMs: extra.toMs
    })
    renderedUrl.value = result.url
    renderedRel.value = result.relPath
    const coverNote = result.coverRelPath ? ' · 封面已导出' : ''
    showFlash(`${preview ? '预览' : '成片'}已生成 · ${(result.durationMs / 1000).toFixed(1)}s${coverNote}${result.warnings?.length ? ` · ${result.warnings.length} 条提醒` : ''}`)
  } catch (error: any) {
    const message = String(error?.message || error).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
    const label = preview ? '预览渲染失败' : '成片渲染失败'
    notify({ title: label, message, kind: 'error', toast: `${label}：${message}` })
  } finally {
    rendering.value = false
  }
}

function exitRenderedPreview(): void {
  renderedUrl.value = ''
  void nextTick(() => {
    seekPreview()
    if (mixRef.value) mixRef.value.seekTo(playhead.value)
  })
}

function onMixPreviewShot(payload: { outlineId: number }): void {
  void renderVideo(true, { shotIds: [payload.outlineId] })
}

function onMixPreviewRange(payload: { fromMs: number; toMs: number }): void {
  void renderVideo(true, { fromMs: payload.fromMs, toMs: payload.toMs })
}

async function revealRender(): Promise<void> {
  const projectId = Number(props.project?.id)
  if (!projectId) return
  try {
    await api.aiEditReveal(projectId, renderedRel.value || '')
  } catch (error: any) {
    showFlash(`定位失败：${String(error?.message || error)}`)
  }
}

const totalMs = computed(() => items.value.reduce((max, item) => Math.max(max, item.startMs + itemDuration(item)), 0))
const timelineMs = computed(() => Math.max(totalMs.value, mixTotalMs.value))
const totalLabel = computed(() => fmt(timelineMs.value))
const selected = computed(() => items.value.find(item => Number(item.shot.outlineId) === selectedOutlineId.value) || null)
const selectedOverlay = computed(() => (bundle.value?.overlays || []).find(overlay => overlay.id === selectedOverlayId.value) || null)
const selectedFreeClipId = ref<string | null>(null)
const selectedFreeClip = computed(() => (bundle.value?.clips || []).find(clip => clip.id === selectedFreeClipId.value) || null)
watch(selectedOutlineId, value => {
  if (value != null) selectedFreeClipId.value = null
})
const visualEdit = computed<AiEditBundle | null>(() => {
  if (!bundle.value) return null
  return {
    ...bundle.value,
    shots: items.value.map(item => ({
      ...(item.shot || {}),
      outlineId: Number(item.shot.outlineId),
      startMs: item.startMs,
      segments: item.segments
    })) as any
  }
})
const current = computed(() => {
  for (const item of items.value) {
    const duration = itemDuration(item)
    if (playhead.value >= item.startMs && playhead.value < item.startMs + duration) return item
  }
  return null
})
const currentFreeClip = computed(() => {
  const time = playhead.value
  return (bundle.value?.clips || []).find(clip => time >= clip.startMs && time < clip.startMs + clip.durationMs) || null
})

const monitorRef = ref<HTMLElement | null>(null)
const overlayVideos = new Map<string, HTMLVideoElement>()
const overlayBoxState = ref<{ id: string; xPct: number; yPct: number; widthPct: number } | null>(null)
function setOverlayVideo(id: string, el: any): void {
  if (el) overlayVideos.set(id, el as HTMLVideoElement)
  else overlayVideos.delete(id)
}
const activeOverlays = computed(() => {
  const time = playhead.value
  return (bundle.value?.overlays || [])
    .filter(overlay => time >= overlay.startMs && time < overlay.endMs)
    .filter(overlay => overlay.kind === 'text' || !!overlay.url)
    .slice()
    .sort((a, b) => (a.kind === 'text' ? 2 : 1) - (b.kind === 'text' ? 2 : 1) || a.track - b.track)
})
function overlayValues(overlay: any, timeMs = playhead.value): { xPct: number; yPct: number; widthPct: number; opacity: number; fontPct: number } {
  const base = {
    xPct: Number(overlay?.xPct) || 50,
    yPct: Number(overlay?.yPct) || 50,
    widthPct: Number(overlay?.widthPct) || 35,
    opacity: Number(overlay?.opacity) || 1,
    fontPct: Number(overlay?.fontPct) || 5
  }
  const keys: AiEditOverlayKeyframe[] = Array.isArray(overlay?.keyframes) ? overlay.keyframes : []
  if (!keys.length) return base
  const span = Math.max(0, Number(overlay.endMs) - Number(overlay.startMs))
  const local = clamp(timeMs - Number(overlay.startMs), 0, span)
  const pick = (key: AiEditOverlayKeyframe) => ({
    xPct: Number(key.xPct) || 0,
    yPct: Number(key.yPct) || 0,
    widthPct: Number(key.widthPct) || 0,
    opacity: clamp(Number(key.opacity) || 0, 0, 1),
    fontPct: Number(key.fontPct) || base.fontPct
  })
  const first = keys[0]
  const last = keys[keys.length - 1]
  if (local <= first.tMs) return pick(first)
  if (local >= last.tMs) return pick(last)
  for (let index = 1; index < keys.length; index++) {
    const a = keys[index - 1]
    const b = keys[index]
    if (local > b.tMs) continue
    const ratio = (local - a.tMs) / Math.max(1, b.tMs - a.tMs)
    const mix = (from: number, to: number) => from + (to - from) * ratio
    return {
      xPct: mix(Number(a.xPct) || 0, Number(b.xPct) || 0),
      yPct: mix(Number(a.yPct) || 0, Number(b.yPct) || 0),
      widthPct: mix(Number(a.widthPct) || 0, Number(b.widthPct) || 0),
      opacity: clamp(mix(Number(a.opacity) || 0, Number(b.opacity) || 0), 0, 1),
      fontPct: mix(Number(a.fontPct) || base.fontPct, Number(b.fontPct) || base.fontPct)
    }
  }
  return pick(last)
}
function overlayAlpha(overlay: { startMs: number; endMs: number; opacity: number; fadeInMs: number; fadeOutMs: number }): number {
  const time = playhead.value
  let alpha = overlayValues(overlay).opacity
  if (overlay.fadeInMs > 0) alpha *= clamp((time - overlay.startMs) / overlay.fadeInMs, 0, 1)
  if (overlay.fadeOutMs > 0) alpha *= clamp((overlay.endMs - time) / overlay.fadeOutMs, 0, 1)
  return alpha
}
function overlayBoxStyle(overlay: any): Record<string, string | number> {
  const drag = overlayBoxState.value?.id === overlay.id ? overlayBoxState.value : null
  const values = overlayValues(overlay)
  const xPct = drag ? drag.xPct : values.xPct
  const yPct = drag ? drag.yPct : values.yPct
  const widthPct = drag ? drag.widthPct : overlay.kind === 'text' ? Number(overlay.widthPct) || 80 : values.widthPct
  const style: Record<string, string | number> = {
    left: `${xPct}%`,
    top: `${yPct}%`,
    width: `${widthPct}%`,
    opacity: overlayAlpha(overlay),
    zIndex: overlay.kind === 'text' ? 40 : 20 + Number(overlay.track || 1)
  }
  if (overlay.kind === 'text') {
    style.fontSize = `${values.fontPct}cqmin`
    style.color = overlay.color
  }
  return style
}
function syncOverlayVideos(): void {
  if (renderedUrl.value) return
  for (const overlay of bundle.value?.overlays || []) {
    if (overlay.kind !== 'video') continue
    const video = overlayVideos.get(overlay.id)
    if (!video) continue
    const time = playhead.value
    if (time < overlay.startMs || time >= overlay.endMs) {
      if (!video.paused) video.pause()
      continue
    }
    const expected = Math.max(0, Number(overlay.inMs) || 0) + time - overlay.startMs
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration * 1000 : 0
    const target = (duration > 0 ? Math.min(expected, Math.max(0, duration - 40)) : expected) / 1000
    if (Math.abs(video.currentTime - target) > 0.35) {
      try { video.currentTime = target } catch {}
    }
    if (playing.value) {
      if (video.paused) void video.play().catch(() => {})
    } else if (!video.paused) {
      video.pause()
    }
  }
}
watch([playhead, playing, () => bundle.value?.version], () => { void nextTick(syncOverlayVideos) }, { flush: 'post' })

function startOverlayBoxDrag(event: PointerEvent, overlay: any): void {
  if (event.button !== 0 || renderedUrl.value) return
  selectedOverlayId.value = overlay.id
  const rect = monitorRef.value?.getBoundingClientRect()
  if (!rect) return
  stopPlayback()
  const startX = event.clientX
  const startY = event.clientY
  const baseX = Number(overlay.xPct) || 50
  const baseY = Number(overlay.yPct) || 50
  overlayBoxState.value = { id: overlay.id, xPct: baseX, yPct: baseY, widthPct: Number(overlay.widthPct) || 35 }
  let moved = false
  const move = (moveEvent: PointerEvent) => {
    const dx = moveEvent.clientX - startX
    const dy = moveEvent.clientY - startY
    if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return
    moved = true
    if (!overlayBoxState.value) return
    overlayBoxState.value = {
      ...overlayBoxState.value,
      xPct: clamp(Math.round((baseX + (dx / rect.width) * 100) * 10) / 10, 0, 100),
      yPct: clamp(Math.round((baseY + (dy / rect.height) * 100) * 10) / 10, 0, 100)
    }
  }
  const up = async () => {
    document.removeEventListener('pointermove', move)
    document.removeEventListener('pointerup', up)
    const state = overlayBoxState.value
    if (!moved || !state) {
      overlayBoxState.value = null
      return
    }
    if (overlayKeyframes(overlay).length) await upsertOverlayKeyframe(overlay, { xPct: Math.round(state.xPct), yPct: Math.round(state.yPct) })
    else await applyOverlayPatch({ overlays: [{ id: overlay.id, xPct: state.xPct, yPct: state.yPct }] })
    if (overlayBoxState.value?.id === overlay.id) overlayBoxState.value = null
  }
  document.addEventListener('pointermove', move)
  document.addEventListener('pointerup', up)
}
function startOverlayBoxResize(event: PointerEvent, overlay: any): void {
  if (event.button !== 0 || renderedUrl.value) return
  event.stopPropagation()
  selectedOverlayId.value = overlay.id
  const rect = monitorRef.value?.getBoundingClientRect()
  if (!rect) return
  stopPlayback()
  const startX = event.clientX
  const baseWidth = Number(overlay.widthPct) || 35
  overlayBoxState.value = { id: overlay.id, xPct: Number(overlay.xPct) || 50, yPct: Number(overlay.yPct) || 50, widthPct: baseWidth }
  let moved = false
  const move = (moveEvent: PointerEvent) => {
    const dx = moveEvent.clientX - startX
    if (!moved && Math.abs(dx) < 3) return
    moved = true
    if (!overlayBoxState.value) return
    overlayBoxState.value = {
      ...overlayBoxState.value,
      widthPct: clamp(Math.round((baseWidth + (dx / rect.width) * 100) * 10) / 10, 5, 100)
    }
  }
  const up = async () => {
    document.removeEventListener('pointermove', move)
    document.removeEventListener('pointerup', up)
    const state = overlayBoxState.value
    if (!moved || !state) {
      overlayBoxState.value = null
      return
    }
    if (overlayKeyframes(overlay).length && overlay.kind !== 'text') await upsertOverlayKeyframe(overlay, { widthPct: Math.round(state.widthPct) })
    else await applyOverlayPatch({ overlays: [{ id: overlay.id, widthPct: state.widthPct }] })
    if (overlayBoxState.value?.id === overlay.id) overlayBoxState.value = null
  }
  document.addEventListener('pointermove', move)
  document.addEventListener('pointerup', up)
}
const currentSubtitle = computed(() => {
  const clip = currentFreeClip.value
  if (clip) {
    const lines = clip.subtitle.split('\n').map(line => line.trim()).filter(Boolean)
    if (!lines.length) return null
    const span = Math.max(1, clip.durationMs)
    const index = Math.min(lines.length - 1, Math.floor(((playhead.value - clip.startMs) / span) * lines.length))
    return { text: lines[index], startMs: clip.startMs, endMs: clip.startMs + clip.durationMs }
  }
  const subtitles = allSubtitles.value
  return subtitles.find(line => playhead.value >= line.startMs && playhead.value < line.endMs) || null
})
const currentTake = computed(() => {
  const item = current.value
  if (!item) return null
  const spot = segmentAtPlayhead(item)
  const take = item.takes.find(entry => spot?.seg.takeResultId == null ? entry.resultId == null : entry.resultId === spot?.seg.takeResultId)
  return take || item.takes.find(entry => entry.id === item.takeId) || null
})
const previewVideoUrl = computed(() => {
  const clip = currentFreeClip.value
  if (clip) return clip.take?.kind === 'video' ? clip.take.url || '' : ''
  return currentTake.value?.kind === 'video' ? currentTake.value.url || '' : ''
})
const linkedNativeIds = ref<number[]>([])
const previewNativeAudio = computed(() => {
  if (renderedUrl.value) return false
  const clip = currentFreeClip.value
  if (clip) return clip.audio === 'native' && clip.take?.kind === 'video'
  const item = current.value
  if (!item || currentTake.value?.kind !== 'video') return false
  const spot = segmentAtPlayhead(item)
  if (spot?.seg.audio !== 'native') return false
  // 时间线已有原生声链接片段时由混音台出声，视频本身静音避免双声；没有链接片段（如未抽 WAV）才退回视频出声
  return !linkedNativeIds.value.includes(Number(item.shot.outlineId))
})
const previewImageUrl = computed(() => {
  const clip = currentFreeClip.value
  if (clip) return clip.take?.kind === 'image' && clip.take.url ? clip.take.url : clip.imgUrl
  const take = currentTake.value
  if (take?.kind === 'image' && take.url) return take.url
  return current.value?.firstUrl || null
})
const previewBroken = ref(false)
watch(previewVideoUrl, () => { previewBroken.value = false })

/* ---------------- 预览转场：与渲染同一套语义（前段冻结尾帧，边界窗口内过渡） ---------------- */
interface PreviewVisual { videoUrl: string; imageUrl: string; localMs: number; progress: number; effects: Effects }
interface PreviewUnit { key: string; startMs: number; durationMs: number; transition: Transition; transitionMs: number; visual: (at: number) => PreviewVisual }

// 变速曲线下媒体时间按速度积分推进，与渲染 setpts 反解保持同一映射
function curvedLocalMs(effects: Effects, offsetMs: number, durationMs: number): number {
  const base = clamp(Number(effects.speed) || 1, 0.25, 4)
  const curve = effects.speedCurve || 'none'
  if (curve !== 'up' && curve !== 'down') return Math.max(0, offsetMs) * base
  const first = base * (curve === 'up' ? 0.6 : 1.4)
  const last = base * (curve === 'up' ? 1.4 : 0.6)
  const total = Math.max(0.2, durationMs / 1000)
  const t = Math.max(0, offsetMs) / 1000
  return (first * t + 0.5 * ((last - first) / total) * t * t) * 1000
}

function shotVisualAt(item: AssemblyItem, at: number): PreviewVisual {
  let offset = clamp(at - item.startMs, 0, Math.max(0, itemDuration(item) - 1))
  for (const [index, seg] of item.segments.entries()) {
    const duration = segmentDuration(seg)
    if (offset < duration || index === item.segments.length - 1) {
      const take = item.takes.find(entry => seg.takeResultId == null ? entry.resultId == null : entry.resultId === seg.takeResultId)
      return {
        videoUrl: take?.kind === 'video' ? take.url || '' : '',
        imageUrl: take?.kind === 'image' && take.url ? take.url : item.firstUrl || '',
        localMs: seg.inMs + curvedLocalMs(seg.effects, offset, duration),
        progress: duration > 0 ? clamp(Math.max(0, offset) / duration, 0, 1) : 0,
        effects: seg.effects
      }
    }
    offset -= duration
  }
  return { videoUrl: '', imageUrl: item.firstUrl || '', localMs: item.inMs, progress: 1, effects: item.segments[0]?.effects || DEFAULT_EFFECTS }
}

const previewUnits = computed<PreviewUnit[]>(() => {
  const list: PreviewUnit[] = items.value.map(item => ({
    key: `shot-${item.shot.outlineId}`,
    startMs: item.startMs,
    durationMs: itemDuration(item),
    transition: (item.segments[0]?.transition || 'cut') as Transition,
    transitionMs: Number(item.segments[0]?.transitionMs) || 350,
    visual: (at: number) => shotVisualAt(item, at)
  }))
  for (const clip of bundle.value?.clips || []) {
    list.push({
      key: `clip-${clip.id}`,
      startMs: clip.startMs,
      durationMs: clip.durationMs,
      transition: (clip.transition || 'cut') as Transition,
      transitionMs: Number(clip.transitionMs) || 350,
      visual: (at: number) => ({
        videoUrl: clip.take?.kind === 'video' ? clip.take.url || '' : '',
        imageUrl: clip.take?.kind === 'image' && clip.take.url ? clip.take.url : clip.imgUrl || '',
        localMs: clip.inMs + curvedLocalMs(normalizeEffects(clip.effects), at - clip.startMs, clip.durationMs),
        progress: clip.durationMs > 0 ? clamp((at - clip.startMs) / clip.durationMs, 0, 1) : 0,
        effects: normalizeEffects(clip.effects)
      })
    })
  }
  return list.sort((a, b) => a.startMs - b.startMs)
})

const previewTransition = computed(() => {
  if (renderedUrl.value) return null
  const time = playhead.value
  const units = previewUnits.value
  const incoming = units.find(unit => unit.durationMs > 0 && time >= unit.startMs && time < unit.startMs + unit.durationMs)
  if (!incoming || incoming.transition === 'cut') return null
  const previous = units.find(unit => Math.abs(unit.startMs + unit.durationMs - incoming.startMs) <= 2)
  const requested = clamp(Number(incoming.transitionMs) || 350, 100, 1500) / 1000
  const span = Math.min(requested, incoming.durationMs / 1000, previous ? previous.durationMs / 1000 : requested, 1.5)
  if (span <= 0.02) return null
  const local = time - incoming.startMs
  if (local < 0 || local >= span * 1000) return null
  return {
    key: `${incoming.key}:${span.toFixed(3)}`,
    transition: incoming.transition,
    p: clamp(local / (span * 1000), 0, 1),
    outgoing: previous ? previous.visual(previous.startMs + previous.durationMs - 1) : null
  }
})

function previewIncomingStyle(view: { transition: Transition; p: number }): Record<string, string> {
  const p = view.p
  switch (view.transition) {
    case 'dissolve': return { opacity: p.toFixed(3) }
    case 'fade': return { opacity: clamp(p * 2 - 1, 0, 1).toFixed(3) }
    case 'wipeleft': return { clipPath: `inset(0 0 0 ${((1 - p) * 100).toFixed(2)}%)` }
    case 'wiperight': return { clipPath: `inset(0 ${((1 - p) * 100).toFixed(2)}% 0 0)` }
    case 'slideleft': return { transform: `translateX(${((1 - p) * 100).toFixed(2)}%)` }
    case 'slideright': return { transform: `translateX(${(-(1 - p) * 100).toFixed(2)}%)` }
    case 'zoomin': return { transform: `scale(${(1.16 - 0.16 * p).toFixed(3)})`, opacity: clamp(p * 2, 0, 1).toFixed(3) }
    default: return {}
  }
}

function previewOutgoingStyle(view: { transition: Transition; p: number }): Record<string, string> {
  const p = view.p
  switch (view.transition) {
    case 'fade': return { opacity: clamp(1 - p * 2, 0, 1).toFixed(3) }
    case 'slideleft': return { transform: `translateX(${(-p * 100).toFixed(2)}%)` }
    case 'slideright': return { transform: `translateX(${(p * 100).toFixed(2)}%)` }
    default: return {}
  }
}

const transitionVideoEl = ref<HTMLVideoElement | null>(null)
const transitionImageEl = ref<HTMLImageElement | null>(null)

const currentPreviewVisual = computed<PreviewVisual | null>(() => {
  const time = playhead.value
  const unit = previewUnits.value.find(entry => entry.durationMs > 0 && time >= entry.startMs && time < entry.startMs + entry.durationMs)
  return unit ? unit.visual(time) : null
})

// 预览用 CSS 近似调色、取景与运镜，最终以渲染结果为准
function previewMediaStyle(visual: PreviewVisual | null | undefined): Record<string, string> | undefined {
  if (!visual) return undefined
  const effects = visual.effects
  const parts: string[] = []
  const brightness = clamp(Number(effects.brightness) || 0, -100, 100)
  const contrast = clamp(Number(effects.contrast) || 0, -100, 100)
  const saturation = clamp(Number(effects.saturation) || 0, -100, 100)
  if (Math.abs(brightness) > 0.5) parts.push(`brightness(${(1 + brightness / 100).toFixed(2)})`)
  if (Math.abs(contrast) > 0.5) parts.push(`contrast(${(1 + contrast / 100).toFixed(2)})`)
  if (Math.abs(saturation) > 0.5) parts.push(`saturate(${Math.max(0, 1 + saturation / 100).toFixed(2)})`)
  if (effects.color === 'warm') parts.push('sepia(0.2) saturate(1.1)')
  else if (effects.color === 'cool') parts.push('sepia(0.16) hue-rotate(160deg)')
  else if (effects.color === 'mono') parts.push('grayscale(1)')
  const style: Record<string, string> = {}
  const p = clamp(visual.progress, 0, 1)
  let zoom = clamp(Number(effects.zoom) || 1, 1, 3)
  let txPct = -(zoom - 1) * clamp(Number(effects.zoomX) || 0, -50, 50)
  let tyPct = -(zoom - 1) * clamp(Number(effects.zoomY) || 0, -50, 50)
  if (effects.motion === 'pushin') zoom *= 1 + 0.12 * p
  else if (effects.motion === 'pullout') zoom *= 1.12 - 0.12 * p
  else if (effects.motion === 'panleft' || effects.motion === 'panright') {
    zoom *= 1.12
    txPct += -((zoom - zoom / 1.12) * ((effects.motion === 'panleft' ? p : 1 - p) - 0.5))
  }
  if (Math.abs(zoom - 1) > 0.001) {
    style.transform = `translate(${txPct.toFixed(2)}%, ${tyPct.toFixed(2)}%) scale(${zoom.toFixed(3)})`
  }
  if (parts.length) style.filter = parts.join(' ')
  style.objectFit = effects.fill ? 'cover' : 'contain'
  return style
}
const activeProjectId = computed(() => Number(props.project?.id) || 0)
const incomingLut = computed(() => currentPreviewVisual.value?.effects.lut || '')
const outgoingLut = computed(() => previewTransition.value?.outgoing?.effects.lut || '')
const gpuDown = ref({ in: false, out: false })
const gpuInActive = computed(() => !!incomingLut.value && !gpuDown.value.in
  && ((!!previewVideoUrl.value && !!previewVideo.value) || (!!previewImageUrl.value && !!previewImageEl.value)))
const gpuOutActive = computed(() => {
  const outgoing = previewTransition.value?.outgoing
  if (!outgoing || !outgoing.effects.lut || gpuDown.value.out) return false
  return (!!outgoing.videoUrl && !!transitionVideoEl.value) || (!!outgoing.imageUrl && !!transitionImageEl.value)
})
function onGpuFailed(which: 'in' | 'out', message: string): void {
  if (gpuDown.value[which]) return
  gpuDown.value = { ...gpuDown.value, [which]: true }
  showFlash(`LUT 实时预览不可用：${message}`)
}
watch([incomingLut, outgoingLut], () => { gpuDown.value = { in: false, out: false } })
function seekTransitionVideo(): void {
  const video = transitionVideoEl.value
  const outgoing = previewTransition.value?.outgoing
  if (!video || !outgoing) return
  const maxMs = Number.isFinite(video.duration) && video.duration > 0 ? video.duration * 1000 : outgoing.localMs
  try { video.currentTime = clamp(outgoing.localMs, 0, Math.max(0, maxMs - 1)) / 1000 } catch {}
  if (!video.paused) video.pause()
}
watch(() => previewTransition.value?.key ?? '', () => { void nextTick(seekTransitionVideo) })
const allSubtitles = computed(() => items.value.flatMap(makeSubtitles))
const aspectCss = computed(() => String(props.project?.aspectRatio || '16:9').replace(':', ' / '))
const presetOptions: { value: RenderPreset; label: string }[] = [
  { value: 'project', label: '跟随项目' },
  { value: 'landscape1080', label: '横屏 1080P' },
  { value: 'vertical1080', label: '竖屏 1080×1920' },
  { value: 'landscape720', label: '横屏 720P' },
  { value: 'square1080', label: '方形 1080×1080' }
]
const qualityOptions: { key: RenderQuality; label: string }[] = [
  { key: 'small', label: '省空间' },
  { key: 'standard', label: '标准' },
  { key: 'high', label: '高清' }
]
const resolutionLabel = computed(() => {
  const preset = renderSettings.value.preset
  const fixed = preset === 'landscape1080' ? '1080P · 16:9'
    : preset === 'vertical1080' ? '1080×1920 · 9:16'
    : preset === 'landscape720' ? '720P · 16:9'
    : preset === 'square1080' ? '1080×1080 · 1:1'
    : `${String(props.project?.resolution || '720P')} · ${String(props.project?.aspectRatio || '16:9')}`
  return fixed
})
const groups = computed(() => {
  const out: { key: string; title: string; items: AssemblyItem[] }[] = []
  for (const item of items.value) {
    let group = out.find(entry => entry.key === item.sceneKey)
    if (!group) {
      group = { key: item.sceneKey, title: item.sceneTitle, items: [] }
      out.push(group)
    }
    group.items.push(item)
  }
  return out
})
const mixOutline = computed(() => ({ shots: props.shots || [] }))
const mixShotLabels = computed(() => new Map(items.value.map(item => [Number(item.shot.outlineId), item.title])))
const activeSegment = computed(() => activeSegmentOf(selected.value))
const projFps = computed(() => Math.max(1, Math.round(Number(bundle.value?.fps) || 25)))
function framesOf(ms: number): number {
  return Math.max(0, Math.round((ms / 1000) * projFps.value))
}
const selectedTakeLabel = computed(() => {
  const item = selected.value
  const seg = activeSegment.value
  if (!item) return ''
  const take = seg ? item.takes.find(t => seg.takeResultId == null ? t.resultId == null : t.resultId === seg.takeResultId) : null
  return take?.label || '首帧'
})
const takeChoices = computed(() => (selected.value?.takes || []).filter(take => take.resultId != null))
const transitions: { key: Transition; label: string }[] = [
  { key: 'cut', label: '硬切' },
  { key: 'dissolve', label: '叠化' },
  { key: 'fade', label: '淡入' },
  { key: 'zoomin', label: '变焦' },
  { key: 'wipeleft', label: '划左' },
  { key: 'wiperight', label: '划右' },
  { key: 'slideleft', label: '滑左' },
  { key: 'slideright', label: '滑右' }
]
const tones: { key: ColorTone; label: string }[] = [
  { key: 'none', label: '原色' },
  { key: 'warm', label: '暖' },
  { key: 'cool', label: '冷' },
  { key: 'mono', label: '黑白' }
]
const transitionChoices = computed(() => {
  const firstClip = !!selected.value && selected.value.index === 0 && selected.value.segmentIndex === 0
  return transitions.map(transition => ({ value: transition.key, label: transition.label, disabled: firstClip && transition.key !== 'fade' }))
})
const toneChoices = tones.map(tone => ({ value: tone.key, label: tone.label }))
const motionChoices = MOTION_OPTIONS.map(motion => ({ value: motion.key, label: motion.label }))
const curveChoices = SPEED_CURVES.map(curve => ({ value: curve.key, label: curve.label }))
const audioChoices = [{ value: 'mix', label: '混音' }, { value: 'native', label: '原生声' }]
const fillChoices = [{ value: 'fit', label: '原始（留边）' }, { value: 'fill', label: '填满（裁切）' }]
function pickTransition(value: string | number): void {
  if (selected.value) setTransition(selected.value, String(value) as Transition)
}
function pickTone(value: string | number): void {
  if (selected.value) setColor(selected.value, String(value) as ColorTone)
}
function pickMotion(value: string | number): void {
  if (selected.value) setMotion(selected.value, String(value) as Motion)
}
function pickCurve(value: string | number): void {
  if (selected.value) setSpeedCurve(selected.value, String(value) as SpeedCurve)
}
function pickAudio(value: string | number): void {
  if (selected.value) setAudioMode(selected.value, String(value) as AudioMode)
}
function pickFill(value: string | number): void {
  const item = selected.value
  const seg = item ? activeSegmentOf(item) : null
  if (!item || !seg) return
  const fill = String(value) === 'fill'
  if (seg.effects.fill === fill) return
  seg.effects.fill = fill
  syncItem(item)
  invalidateRender()
  scheduleSave()
}

function itemStart(item: AssemblyItem): number {
  return item.startMs
}

function sortItems(): void {
  items.value = [...items.value]
    .sort((a, b) => a.startMs - b.startMs || a.index - b.index)
    .map((item, index) => (item.index === index ? item : { ...item, index }))
}

function selectItem(item: AssemblyItem): void {
  sideTab.value = 'shot'
  const start = itemStart(item)
  selectedOutlineId.value = Number(item.shot.outlineId)
  playhead.value = start
  playing.value = false
  pauseRendered()
  pausePreview()
  seekRendered(start)
  seekPreview()
  if (mixRef.value) {
    mixRef.value.clearClipSelection?.()
    mixRef.value.seekTo(start)
  }
}

function seekRendered(ms: number): void {
  const video = renderedVideo.value
  if (!renderedUrl.value || !video || !Number.isFinite(video.duration)) return
  video.currentTime = clamp(ms, 0, video.duration * 1000) / 1000
}

function pauseRendered(): void {
  const video = renderedVideo.value
  if (video && !video.paused) video.pause()
}

function segmentAtPlayhead(item: AssemblyItem): { seg: SegmentState; offset: number } | null {
  if (!item.segments.length) return null
  let offset = clamp(playhead.value - itemStart(item), 0, Math.max(0, itemDuration(item) - 1))
  for (const [index, seg] of item.segments.entries()) {
    const duration = segmentDuration(seg)
    if (offset < duration || index === item.segments.length - 1) return { seg, offset }
    offset -= duration
  }
  return null
}

function currentLocalMs(): number {
  const clip = currentFreeClip.value
  if (clip) {
    return clip.inMs + curvedLocalMs(normalizeEffects(clip.effects), playhead.value - clip.startMs, clip.durationMs)
  }
  const item = current.value
  if (!item) return 0
  const spot = segmentAtPlayhead(item)
  if (!spot) return 0
  return spot.seg.inMs + curvedLocalMs(spot.seg.effects, spot.offset, segmentDuration(spot.seg))
}

function currentPlaybackRate(): number {
  const visual = currentPreviewVisual.value
  if (!visual) return 1
  const base = clamp(visual.effects.speed || 1, 0.25, 4)
  if (visual.effects.speedCurve === 'up' || visual.effects.speedCurve === 'down') {
    const slow = base * 0.6
    const fast = base * 1.4
    const from = visual.effects.speedCurve === 'up' ? slow : fast
    const to = visual.effects.speedCurve === 'up' ? fast : slow
    return clamp(from + (to - from) * clamp(visual.progress, 0, 1), 0.25, 4)
  }
  return base
}

function seekPreview(): void {
  const video = previewVideo.value
  if (!video || !previewVideoUrl.value || !Number.isFinite(video.duration) || video.duration <= 0) return
  if (!current.value && !currentFreeClip.value) return
  video.currentTime = clamp(currentLocalMs(), 0, video.duration * 1000) / 1000
}

function pausePreview(): void {
  const video = previewVideo.value
  if (video && !video.paused) video.pause()
}

let previewPlayAttempt = 0

function onPreviewLoaded(): void {
  seekPreview()
  if (playing.value) {
    previewPlayAttempt = Date.now()
    void previewVideo.value?.play().catch(() => {})
  }
}

function syncPreview(): void {
  const video = previewVideo.value
  if (!video || !previewVideoUrl.value || !Number.isFinite(video.duration) || video.duration <= 0) return
  if (!current.value && !currentFreeClip.value) {
    if (!video.paused) video.pause()
    return
  }
  const local = currentLocalMs() / 1000
  const rate = currentPlaybackRate()
  if (Math.abs(video.playbackRate - rate) > 0.01) video.playbackRate = rate
  if (Math.abs(video.currentTime - local) > 0.35) video.currentTime = clamp(local, 0, video.duration)
  if (playing.value && video.paused && Date.now() - previewPlayAttempt > 800) {
    previewPlayAttempt = Date.now()
    void video.play().catch(() => {})
  }
  if (!playing.value && !video.paused) video.pause()
}

function skip(direction: -1 | 1): void {
  const list = items.value
  if (!list.length) return
  stopPlayback()
  if (direction > 0) {
    const next = list.find(item => itemStart(item) > playhead.value + 50)
    if (next) selectItem(next)
    else {
      playhead.value = timelineMs.value
      if (mixRef.value) mixRef.value.seekTo(timelineMs.value)
      seekRendered(playhead.value)
      seekPreview()
    }
    return
  }
  const previous = [...list].reverse().find(item => itemStart(item) < playhead.value - 50)
  if (previous) selectItem(previous)
  else {
    selectedOutlineId.value = list[0].shot.outlineId
    playhead.value = 0
    if (mixRef.value) mixRef.value.seekTo(0)
    seekRendered(0)
    seekPreview()
  }
}

function stopPlayback(): void {
  playing.value = false
  pauseRendered()
  pausePreview()
  if (mixRef.value) mixRef.value.pause()
}

function togglePlay(): void {
  if (!items.value.length || !mixRef.value) return
  mixRef.value.togglePlay()
}

let renderedPlayAttempt = 0

function syncRendered(): void {
  const video = renderedVideo.value
  if (!renderedUrl.value || !video || !Number.isFinite(video.duration) || video.duration <= 0) return
  const local = clamp(playhead.value, 0, Math.max(0, video.duration * 1000 - 20)) / 1000
  if (playing.value) {
    if (Math.abs(video.currentTime - local) > 0.35) {
      try { video.currentTime = local } catch {}
    }
    if (video.paused && Date.now() - renderedPlayAttempt > 800) {
      renderedPlayAttempt = Date.now()
      void video.play().catch(() => {})
    }
    return
  }
  if (!video.paused) video.pause()
  if (Math.abs(video.currentTime - local) > 0.05) {
    try { video.currentTime = local } catch {}
  }
}

function onMixTime(ms: number): void {
  playhead.value = clamp(Math.round(ms), 0, timelineMs.value)
  const at = current.value
  if (at) selectedOutlineId.value = Number(at.shot.outlineId)
  if (renderedUrl.value) syncRendered()
  else syncPreview()
}

function onMixPlaying(value: boolean): void {
  playing.value = value
  if (renderedUrl.value) {
    syncRendered()
    return
  }
  if (!value) {
    pausePreview()
    seekPreview()
  } else {
    syncPreview()
  }
}

function onMixSelectShot(outlineId: number): void {
  const item = items.value.find(entry => Number(entry.shot.outlineId) === Number(outlineId))
  if (!item) return
  sideTab.value = 'shot'
  selectedOutlineId.value = Number(item.shot.outlineId)
  playhead.value = itemStart(item)
  seekPreview()
  seekRendered(playhead.value)
}

function onMixSelectSegment(payload: { outlineId: number; segmentIndex: number; startMs: number }): void {
  const item = items.value.find(entry => Number(entry.shot.outlineId) === Number(payload.outlineId))
  if (!item) return
  sideTab.value = 'shot'
  selectedOutlineId.value = Number(item.shot.outlineId)
  selectSegment(item, payload.segmentIndex)
}

const selectedMixClip = ref<{ clip: AiTimelineClip; mergeable: boolean } | null>(null)
let lastMixClipId: number | null = null
function onMixSelectClip(payload: { clip: AiTimelineClip; mergeable: boolean } | null): void {
  const nextId = payload?.clip.id ?? null
  selectedMixClip.value = payload
  if (payload) {
    selectedOverlayId.value = null
    selectedFreeClipId.value = null
    overlayRange.value = null
  }
  if (payload && nextId !== lastMixClipId) sideTab.value = 'clip'
  lastMixClipId = nextId
}
async function onHistoryChanged(): Promise<void> {
  const projectId = Number(props.project?.id)
  if (!projectId) return
  if (saveTimer) {
    window.clearTimeout(saveTimer)
    saveTimer = 0
  }
  await waitForSaveIdle()
  if (projectId !== Number(props.project?.id)) return
  const token = ++loadSeq
  try {
    const next = await api.aiEditGet(projectId)
    if (token !== loadSeq || projectId !== Number(props.project?.id)) return
    applyBundle(next)
    selectedMixClip.value = null
    lastMixClipId = null
    if (selectedOverlayId.value && !(bundle.value?.overlays || []).some(overlay => overlay.id === selectedOverlayId.value)) {
      selectedOverlayId.value = null
    }
    invalidateRender()
  } catch (error: any) {
    if (token === loadSeq && projectId === Number(props.project?.id)) {
      notify({ title: '撤销后刷新失败', message: String(error?.message || error), kind: 'error' })
    }
  }
}

const mixLaneLabel: Record<string, string> = { dialogue: '台词', ambient: '背景', music: '音乐', sfx: '音效' }
function mixDb(value: number): string {
  return `${value > 0 ? '+' : ''}${value} dB`
}
function mixClipDuration(clip: AiTimelineClip): number {
  const rate = Math.max(0.25, Math.min(4, Number(clip.playbackRate) || 1))
  return Math.max(0, Math.round((clip.outMs - clip.inMs) / rate))
}
function mixClipEnd(clip: AiTimelineClip): number {
  return clip.startMs + mixClipDuration(clip)
}
function mixClipCrosses(clip: AiTimelineClip): boolean {
  const end = mixClipEnd(clip)
  return items.value.some(item => clip.startMs < itemStart(item) && end > itemStart(item))
}
async function patchMixClip(patch: Record<string, unknown>): Promise<void> {
  const projectId = Number(props.project?.id)
  const entry = selectedMixClip.value
  if (!projectId || !entry) return
  mixRef.value?.pause?.()
  selectedMixClip.value = { ...entry, clip: { ...entry.clip, ...(patch as any) } }
  try {
    await api.timelineClipUpdate(projectId, entry.clip.id, patch as any)
    window.dispatchEvent(new Event('timeline:refresh'))
  } catch (error: any) {
    notify({ title: '片段修改失败', message: String(error?.message || error), kind: 'error' })
    window.dispatchEvent(new Event('timeline:refresh'))
  }
}
function mixClipNumber(event: Event, field: 'startMs' | 'inMs' | 'outMs' | 'fadeInMs' | 'fadeOutMs'): void {
  const value = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(value)) return
  if (field === 'startMs' || field === 'inMs' || field === 'outMs') void patchMixClip({ [field]: Math.max(0, Math.round(value * 1000)) })
  else void patchMixClip({ [field]: Math.max(0, Math.min(2000, Math.round(value))) })
}
function mixClipGain(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(value)) return
  void patchMixClip({ gainDb: Math.max(-24, Math.min(12, Math.round(value))) })
}
function mixClipMute(): void {
  const entry = selectedMixClip.value
  if (!entry) return
  void patchMixClip({ muted: !entry.clip.muted })
}

function automationGainAt(points: { tMs: number; gainDb: number }[], tMs: number): number {
  if (!points.length) return 0
  if (tMs <= points[0].tMs) return points[0].gainDb
  for (let index = 1; index < points.length; index += 1) {
    const prev = points[index - 1]
    const next = points[index]
    if (tMs <= next.tMs) {
      const span = next.tMs - prev.tMs
      return span <= 0 ? next.gainDb : Math.round(prev.gainDb + (next.gainDb - prev.gainDb) * ((tMs - prev.tMs) / span))
    }
  }
  return points[points.length - 1].gainDb
}

const automationRows = computed(() => (selectedMixClip.value?.clip.automation || []).map((point, index) => ({
  index,
  tSec: (point.tMs / 1000).toFixed(2),
  gainDb: point.gainDb
})))

function saveAutomation(points: { tMs: number; gainDb: number }[]): void {
  const clean = points
    .map(point => ({ tMs: Math.max(0, Math.round(point.tMs)), gainDb: clamp(Math.round(point.gainDb), -60, 12) }))
    .sort((a, b) => a.tMs - b.tMs)
  void patchMixClip({ automation: clean })
}

function addAutomationPoint(): void {
  const entry = selectedMixClip.value
  if (!entry) return
  const clip = entry.clip
  const duration = mixClipDuration(clip)
  if (!duration) return
  const points = [...(clip.automation || [])]
  const t = Math.round(clamp(playhead.value - clip.startMs, 0, Math.max(0, duration - 50)))
  const gainDb = automationGainAt(points, t)
  saveAutomation([...points.filter(point => Math.abs(point.tMs - t) > 30), { tMs: t, gainDb }])
}

function setAutomationPoint(index: number, field: 'tMs' | 'gainDb', event: Event): void {
  const entry = selectedMixClip.value
  const value = Number((event.target as HTMLInputElement).value)
  if (!entry || !Number.isFinite(value)) return
  const duration = mixClipDuration(entry.clip)
  const points = [...(entry.clip.automation || [])]
  if (!points[index]) return
  if (field === 'tMs') points[index] = { ...points[index], tMs: clamp(Math.round(value * 1000), 0, Math.max(0, duration - 50)) }
  else points[index] = { ...points[index], gainDb: clamp(Math.round(value), -60, 12) }
  saveAutomation(points)
}

function removeAutomationPoint(index: number): void {
  const entry = selectedMixClip.value
  if (!entry) return
  const points = [...(entry.clip.automation || [])]
  points.splice(index, 1)
  saveAutomation(points)
}

function clearAutomation(): void {
  saveAutomation([])
}
async function removeMixClip(): Promise<void> {
  const projectId = Number(props.project?.id)
  const entry = selectedMixClip.value
  if (!projectId || !entry) return
  const wasNative = entry.clip.sourceKind === 'native'
  try {
    await api.timelineClipRemove(projectId, entry.clip.id)
    selectedMixClip.value = null
    lastMixClipId = null
    if (wasNative) await load()
    window.dispatchEvent(new Event('timeline:refresh'))
  } catch (error: any) {
    notify({ title: '删除片段失败', message: String(error?.message || error), kind: 'error' })
  }
}
async function unlinkMixClip(): Promise<void> {
  const projectId = Number(props.project?.id)
  const entry = selectedMixClip.value
  if (!projectId || !entry) return
  mixRef.value?.pause?.()
  try {
    await api.timelineUnlinkNative(projectId, entry.clip.id)
    selectedMixClip.value = null
    lastMixClipId = null
    await load()
    window.dispatchEvent(new Event('timeline:refresh'))
  } catch (error: any) {
    notify({ title: '解除链接失败', message: String(error?.message || error), kind: 'error' })
  }
}
async function mergeMixClip(): Promise<void> {
  const projectId = Number(props.project?.id)
  const entry = selectedMixClip.value
  if (!projectId || !entry) return
  try {
    await api.timelineClipMerge(projectId, entry.clip.id)
    window.dispatchEvent(new Event('timeline:refresh'))
  } catch (error: any) {
    notify({ title: '合并片段失败', message: String(error?.message || error), kind: 'error' })
  }
}
function locateMixClip(): void {
  const entry = selectedMixClip.value
  if (!entry) return
  mixRef.value?.locateClip?.(entry.clip.id)
}

function onMixShotMove(payload: { outlineId: number; startMs: number }): void {
  const item = items.value.find(entry => Number(entry.shot.outlineId) === Number(payload.outlineId))
  if (!item) return
  const startMs = Math.max(0, Math.round(payload.startMs))
  if (startMs === item.startMs) return
  item.startMs = startMs
  sortItems()
  invalidateRender()
  scheduleSave()
}

function onMixFreeClipSelect(payload: { id: string }): void {
  selectedFreeClipId.value = payload.id
  selectedOutlineId.value = null
  selectedOverlayId.value = null
  sideTab.value = 'shot'
}

function onMixFreeClipMove(payload: { id: string; startMs: number }): void {
  const projectId = Number(props.project?.id)
  if (!projectId || !bundle.value) return
  void api.aiEditPatch(projectId, { baseVersion: bundle.value.version, clips: [{ id: payload.id, startMs: Math.round(payload.startMs) }] })
    .then(next => { bundle.value = next })
    .catch((error: any) => {
      showFlash(`移动帧段失败：${String(error?.message || error)}`)
      void load()
    })
}

function deleteFreeClip(id?: string): void {
  const clip = (bundle.value?.clips || []).find(entry => entry.id === (id || selectedFreeClip.value?.id))
  const projectId = Number(props.project?.id)
  if (!clip || !projectId || !bundle.value) return
  const dur = Math.max(100, clip.durationMs)
  const after = clip.startMs + dur
  const payload: any = { baseVersion: bundle.value.version, removeClipIds: [clip.id] }
  const shiftedClips: any[] = []
  for (const other of bundle.value.clips || []) {
    if (other.id === clip.id) continue
    if (other.startMs >= after) shiftedClips.push({ id: other.id, startMs: Math.max(0, Math.round(other.startMs - dur)) })
  }
  if (shiftedClips.length) payload.clips = shiftedClips
  if (items.value.some(item => item.startMs >= after)) payload.shots = shotPatchPayload(entry => entry.startMs >= after ? -dur : 0)
  void api.aiEditPatch(projectId, payload)
    .then(next => {
      applyBundle(next)
      selectedFreeClipId.value = null
      showFlash('已删除帧段并合拢空档')
      window.dispatchEvent(new Event('timeline:refresh'))
    })
    .catch((error: any) => showFlash(`删除帧段失败：${String(error?.message || error)}`))
}

function freeClipStartFloor(clip: { id: string; startMs: number; durationMs: number }, desired: number): number {
  const dur = Math.max(100, clip.durationMs)
  const spans: { s: number; e: number }[] = items.value.map(item => ({ s: item.startMs, e: item.startMs + itemDuration(item) }))
  for (const other of bundle.value?.clips || []) {
    if (other.id === clip.id) continue
    spans.push({ s: other.startMs, e: other.startMs + Math.max(100, other.durationMs) })
  }
  spans.sort((a, b) => a.s - b.s)
  const windows: { lo: number; hi: number }[] = []
  let cursor = 0
  for (const span of spans) {
    if (span.s - cursor >= dur) windows.push({ lo: cursor, hi: span.s - dur })
    cursor = Math.max(cursor, span.e)
  }
  windows.push({ lo: cursor, hi: Math.max(cursor, 24 * 3600 * 1000 - dur) })
  let best = Math.max(0, Math.round(desired))
  let bestDist = Infinity
  for (const window of windows) {
    const candidate = Math.max(window.lo, Math.min(window.hi, Math.round(desired)))
    const dist = Math.abs(candidate - desired)
    if (dist < bestDist) {
      best = candidate
      bestDist = dist
    }
  }
  return best
}

function freeClipMaxDuration(clip: { id: string; startMs: number }): number {
  let nextStart = Infinity
  for (const item of items.value) if (item.startMs > clip.startMs + 1) nextStart = Math.min(nextStart, item.startMs)
  for (const other of bundle.value?.clips || []) if (other.id !== clip.id && other.startMs > clip.startMs + 1) nextStart = Math.min(nextStart, other.startMs)
  return Number.isFinite(nextStart) ? Math.max(100, nextStart - clip.startMs) : Infinity
}

function setFreeClipTiming(key: 'startMs' | 'inMs' | 'outMs', event: Event): void {
  const clip = selectedFreeClip.value
  const projectId = Number(props.project?.id)
  const ms = Math.round(Number((event.target as HTMLInputElement).value) * 1000)
  if (!clip || !projectId || !bundle.value || !Number.isFinite(ms)) return
  const patch: any = { id: clip.id }
  if (key === 'startMs') {
    patch.startMs = freeClipStartFloor(clip, Math.max(0, ms))
  } else if (key === 'inMs') {
    patch.inMs = Math.max(0, Math.min(clip.outMs - 100, ms))
    patch.outMs = clip.outMs
  } else {
    const maxOut = Math.min(Math.max(clip.sourceDurationMs || 0, clip.outMs), clip.inMs + freeClipMaxDuration(clip))
    patch.inMs = clip.inMs
    patch.outMs = Math.max(clip.inMs + 100, Math.min(maxOut, ms))
  }
  void api.aiEditPatch(projectId, { baseVersion: bundle.value.version, clips: [patch] })
    .then(next => { bundle.value = next })
    .catch((error: any) => showFlash(`修改帧段失败：${String(error?.message || error)}`))
}

function onFreeClipPlay(payload: { id: string }): void {
  const clip = (bundle.value?.clips || []).find(entry => entry.id === payload.id)
  if (!clip) return
  selectedFreeClipId.value = clip.id
  selectedOutlineId.value = null
  selectedOverlayId.value = null
  sideTab.value = 'shot'
  stopPlayback()
  playhead.value = clip.startMs
  seekRendered(clip.startMs)
  if (mixRef.value) {
    mixRef.value.clearClipSelection?.()
    mixRef.value.seekTo(clip.startMs)
  }
  seekPreview()
  if (!renderedUrl.value && mixRef.value) mixRef.value.togglePlay()
}

function setTake(item: AssemblyItem, take: Take): void {
  const seg = activeSegmentOf(item)
  if (!seg) return
  seg.takeResultId = take.resultId
  syncItem(item)
  invalidateRender()
  scheduleSave()
}

function setTransition(item: AssemblyItem, transition: Transition): void {
  const seg = activeSegmentOf(item)
  if (!seg) return
  const firstClip = item.index === 0 && item.segmentIndex === 0
  if (firstClip && transition !== 'fade') return
  seg.transition = transition
  syncItem(item)
  invalidateRender()
  scheduleSave()
}

function selectSegment(item: AssemblyItem, index: number): void {
  item.segmentIndex = clamp(index, 0, Math.max(0, item.segments.length - 1))
  syncItem(item)
}


/* ---------------- 镜头内分段与时间换算 ---------------- */
interface SegmentSpan {
  index: number
  startMs: number
  endMs: number
  durationMs: number
  inMs: number
  outMs: number
  speed: number
  leftPct: number
  widthPct: number
}
function segmentSpans(item: AssemblyItem | null): SegmentSpan[] {
  if (!item) return []
  const total = Math.max(1, itemDuration(item))
  let cursor = 0
  return item.segments.map((seg, index) => {
    const durationMs = segmentDuration(seg)
    const span: SegmentSpan = {
      index,
      startMs: cursor,
      endMs: cursor + durationMs,
      durationMs,
      inMs: seg.inMs,
      outMs: seg.outMs,
      speed: clamp(seg.effects.speed || 1, 0.25, 4),
      leftPct: (cursor / total) * 100,
      widthPct: (durationMs / total) * 100
    }
    cursor += durationMs
    return span
  })
}
/* ---------------- 视频轴框选：设为入出点 / 两端拆分 / 删除 / 复制 ---------------- */
const frameRange = ref<{ outlineId: number; startMs: number; endMs: number } | null>(null)
const rangeItem = computed(() => {
  const range = frameRange.value
  if (!range) return null
  return items.value.find(item => Number(item.shot.outlineId) === range.outlineId) || null
})
const rangeLabel = computed(() => {
  const range = frameRange.value
  if (!range) return ''
  const duration = range.endMs - range.startMs
  return `${fmtTenths(range.startMs)}–${fmtTenths(range.endMs)} · ${framesOf(duration)} 帧`
})
function rangeLocal(item: AssemblyItem): { startMs: number; endMs: number } | null {
  const range = frameRange.value
  if (!range) return null
  const start = Math.max(0, range.startMs - item.startMs)
  const end = Math.min(itemDuration(item), range.endMs - item.startMs)
  return end - start >= 100 ? { startMs: start, endMs: end } : null
}
function onRangeSelect(payload: { outlineId: number; startMs: number; endMs: number }): void {
  frameRange.value = payload
}
function onRangeClear(): void {
  frameRange.value = null
}
function clearRangeSel(): void {
  frameRange.value = null
  ;(mixRef.value as any)?.clearRange?.()
}
function sliceSubtitle(seg: SegmentState, fromSource: number, toSource: number): string {
  const lines = seg.subtitle.split('\n').map(line => line.trim()).filter(Boolean)
  if (!lines.length) return ''
  const span = Math.max(1, seg.outMs - seg.inMs)
  const a = clamp(Math.floor(lines.length * ((fromSource - seg.inMs) / span)), 0, lines.length)
  const b = clamp(Math.ceil(lines.length * ((toSource - seg.inMs) / span)), a, lines.length)
  return lines.slice(a, b).join('\n')
}
function clippedSegment(seg: SegmentState, span: SegmentSpan, fromTimeline: number, toTimeline: number, needsNewId: boolean): SegmentState {
  const fromSource = span.inMs + (fromTimeline - span.startMs) * span.speed
  const toSource = span.inMs + (toTimeline - span.startMs) * span.speed
  return {
    ...clippedCopy(seg, fromSource, toSource),
    id: needsNewId ? '' : seg.id,
    subtitle: sliceSubtitle(seg, fromSource, toSource),
    subtitleTiming: null,
    effects: { ...seg.effects }
  }
}
function clippedCopy(seg: SegmentState, fromSource: number, toSource: number): SegmentState {
  return { ...seg, inMs: Math.round(fromSource), outMs: Math.round(toSource) }
}
function commitRangeOp(item: AssemblyItem, next: SegmentState[], message: string): void {
  if (!next.length) {
    showFlash('所选范围没有可保留的画面')
    return
  }
  item.segments = next
  item.segmentIndex = clamp(item.segmentIndex, 0, next.length - 1)
  syncItem(item)
  invalidateRender()
  scheduleSave()
  clearRangeSel()
  showFlash(message)
}
function rangeSetInOut(): void {
  const item = rangeItem.value
  const range = item ? rangeLocal(item) : null
  if (!item || !range) return
  const next: SegmentState[] = []
  for (const span of segmentSpans(item)) {
    const start = Math.max(span.startMs, range.startMs)
    const end = Math.min(span.endMs, range.endMs)
    if (end - start < 200) continue
    next.push(clippedSegment(item.segments[span.index], span, start, end, false))
  }
  if (!next.length) {
    showFlash('所选范围太短，至少保留 0.2 秒')
    return
  }
  commitRangeOp(item, next, `入出点已设为所选 ${framesOf(range.endMs - range.startMs)} 帧`)
}
function rangeSplit(): void {
  const item = rangeItem.value
  const range = item ? rangeLocal(item) : null
  if (!item || !range) return
  convertShotToClips(item, [range.startMs, range.endMs], parts => `已按选区拆成 ${parts} 个独立帧段`)
}
function rangeDelete(): void {
  const item = rangeItem.value
  const range = item ? rangeLocal(item) : null
  if (!item || !range) return
  const next: SegmentState[] = []
  for (const span of segmentSpans(item)) {
    if (span.endMs <= range.startMs || span.startMs >= range.endMs) {
      next.push(item.segments[span.index])
      continue
    }
    const leftEnd = Math.min(span.endMs, range.startMs)
    const rightStart = Math.max(span.startMs, range.endMs)
    if (leftEnd - span.startMs >= 200) next.push(clippedSegment(item.segments[span.index], span, span.startMs, leftEnd, false))
    if (span.endMs - rightStart >= 200) next.push(clippedSegment(item.segments[span.index], span, rightStart, span.endMs, true))
  }
  commitRangeOp(item, next, `已删除所选 ${framesOf(range.endMs - range.startMs)} 帧`)
}
interface FreeCopySpec {
  takeResultId: number
  inMs: number
  outMs: number
  label: string
  subtitle: string
  effects: SegmentState['effects']
  sourceOutlineId: number
  durationMs: number
}

function insertFreeClips(anchor: number, copies: FreeCopySpec[], message: string): void {
  const projectId = Number(props.project?.id)
  if (!projectId || !bundle.value || !copies.length) return
  const start = Math.round(anchor)
  const total = copies.reduce((sum, copy) => sum + copy.durationMs, 0)
  let nextStart = Infinity
  for (const entry of items.value) if (entry.startMs >= start) nextStart = Math.min(nextStart, entry.startMs)
  for (const clip of bundle.value.clips || []) if (clip.startMs >= start) nextStart = Math.min(nextStart, clip.startMs)
  const gap = Number.isFinite(nextStart) ? Math.max(0, nextStart - start) : 0
  const shift = Math.max(0, total - gap)
  const clipPatches: any[] = []
  if (shift > 0) {
    for (const clip of bundle.value.clips || []) {
      if (clip.startMs >= start) clipPatches.push({ id: clip.id, startMs: Math.round(clip.startMs + shift) })
    }
  }
  let cursor = start
  for (const copy of copies) {
    clipPatches.push({
      takeResultId: copy.takeResultId,
      startMs: cursor,
      inMs: copy.inMs,
      outMs: copy.outMs,
      label: copy.label,
      sourceOutlineId: copy.sourceOutlineId,
      subtitle: copy.subtitle,
      effects: copy.effects,
      transition: 'cut',
      transitionMs: 350,
      audio: 'mix'
    })
    cursor += copy.durationMs
  }
  const prevIds = new Set((bundle.value.clips || []).map(clip => clip.id))
  const payload: any = { baseVersion: bundle.value.version, clips: clipPatches }
  if (shift > 0) payload.shots = shotPatchPayload(entry => entry.startMs >= start ? shift : 0)
  void api.aiEditPatch(projectId, payload)
    .then(next => {
      applyBundle(next)
      const created = next.clips.find(clip => !prevIds.has(clip.id))
      if (created) {
        selectedFreeClipId.value = created.id
        selectedOutlineId.value = null
        sideTab.value = 'shot'
      }
      clearRangeSel()
      showFlash(`${message}${shift > 0 ? `，后续顺延 ${(shift / 1000).toFixed(1)}s` : ''}`)
      window.dispatchEvent(new Event('timeline:refresh'))
    })
    .catch((error: any) => showFlash(`复制失败：${String(error?.message || error)}`))
}

function rangeDuplicate(): void {
  const item = rangeItem.value
  const range = item ? rangeLocal(item) : null
  const projectId = Number(props.project?.id)
  if (!item || !range || !projectId || !bundle.value) return
  const copies: { takeResultId: number; inMs: number; outMs: number; label: string; subtitle: string; effects: SegmentState['effects']; sourceOutlineId: number; durationMs: number }[] = []
  for (const span of segmentSpans(item)) {
    const start = Math.max(span.startMs, range.startMs)
    const end = Math.min(span.endMs, range.endMs)
    if (end - start < 100) continue
    const seg = item.segments[span.index]
    if (seg.takeResultId == null) {
      showFlash('当前选段没有视频结果，无法复制为帧段')
      return
    }
    const fromSource = span.inMs + (start - span.startMs) * span.speed
    const toSource = span.inMs + (end - span.startMs) * span.speed
    const speed = Math.max(0.25, Math.min(4, Number(seg.effects?.speed) || 1))
    copies.push({
      takeResultId: seg.takeResultId,
      inMs: Math.round(fromSource),
      outMs: Math.round(toSource),
      label: item.title,
      subtitle: sliceSubtitle(seg, fromSource, toSource),
      effects: { ...seg.effects },
      sourceOutlineId: Number(item.shot.outlineId),
      durationMs: Math.max(100, Math.round((toSource - fromSource) / speed))
    })
  }
  if (!copies.length) {
    showFlash('所选范围太短，至少复制 0.1 秒')
    return
  }
  insertFreeClips(item.startMs + itemDuration(item), copies, `已复制 ${framesOf(range.endMs - range.startMs)} 帧为独立帧段，放在本镜之后`)
}

function duplicateShot(outlineId: number): void {
  const item = items.value.find(entry => Number(entry.shot.outlineId) === outlineId)
  if (!item || !bundle.value) return
  const copies: FreeCopySpec[] = []
  for (const span of segmentSpans(item)) {
    const seg = item.segments[span.index]
    if (seg.takeResultId == null) {
      showFlash('该镜头没有视频结果，无法复制')
      return
    }
    const speed = clamp(seg.effects.speed || 1, 0.25, 4)
    copies.push({
      takeResultId: seg.takeResultId,
      inMs: Math.round(span.inMs),
      outMs: Math.round(span.outMs),
      label: item.title,
      subtitle: sliceSubtitle(seg, span.inMs, span.outMs),
      effects: { ...seg.effects },
      sourceOutlineId: Number(item.shot.outlineId),
      durationMs: Math.max(100, Math.round((span.outMs - span.inMs) / speed))
    })
  }
  if (!copies.length) return
  insertFreeClips(item.startMs + itemDuration(item), copies, `已复制镜头为 ${copies.length} 个帧段，放在本镜之后`)
}

const pendingRemoveShot = ref<number | null>(null)
let pendingRemoveTimer = 0

function requestRemoveShot(outlineId: number): void {
  if (pendingRemoveShot.value !== outlineId) {
    pendingRemoveShot.value = outlineId
    notify({ title: '再次确认删除镜头', kind: 'warning', toast: '再点一次确认删除镜头（分镜、结果与音轨一并移除）' })
    if (pendingRemoveTimer) window.clearTimeout(pendingRemoveTimer)
    pendingRemoveTimer = window.setTimeout(() => {
      if (pendingRemoveShot.value === outlineId) pendingRemoveShot.value = null
    }, 4000)
    return
  }
  pendingRemoveShot.value = null
  if (pendingRemoveTimer) { window.clearTimeout(pendingRemoveTimer); pendingRemoveTimer = 0 }
  void removeShot(outlineId)
}

async function removeShot(outlineId: number): Promise<void> {
  const projectId = Number(props.project?.id)
  if (!projectId) return
  const index = items.value.findIndex(entry => Number(entry.shot.outlineId) === outlineId)
  const neighbor = index >= 0 ? (items.value[index + 1]?.shot.outlineId ?? items.value[index - 1]?.shot.outlineId ?? null) : null
  stopPlayback()
  try {
    if (saveTimer) {
      window.clearTimeout(saveTimer)
      saveTimer = 0
      await saveNow()
    }
    const nextOutline = await api.aiOutlineApply(projectId, { removeNodeIds: [outlineId] })
    selectedOutlineId.value = neighbor != null ? Number(neighbor) : null
    emit('outline-changed', { outline: nextOutline, selectedId: selectedOutlineId.value })
    await nextTick()
    await load()
    showFlash('已删除镜头，后续镜头已前移')
  } catch (error: any) {
    notify({ title: '删除镜头失败', message: String(error?.message || error), kind: 'error' })
  }
}

function onMixRemoveShot(payload: { outlineId: number }): void {
  requestRemoveShot(Number(payload.outlineId))
}

function shotClipPatches(item: AssemblyItem, cuts: number[]): { clipPatches: any[]; parts: number } | null {
  const total = itemDuration(item)
  const points = [0, ...cuts.map(value => Math.round(value)).filter(value => value > 100 && value < total - 100).sort((a, b) => a - b), total]
  const clipPatches: any[] = []
  let parts = 0
  for (let index = 0; index < points.length - 1; index += 1) {
    const from = points[index]
    const to = points[index + 1]
    if (to - from < 100) continue
    parts += 1
    for (const span of segmentSpans(item)) {
      const start = Math.max(span.startMs, from)
      const end = Math.min(span.endMs, to)
      if (end - start < 20) continue
      const seg = item.segments[span.index]
      if (seg.takeResultId == null) return null
      const fromSource = span.inMs + (start - span.startMs) * span.speed
      const toSource = span.inMs + (end - span.startMs) * span.speed
      clipPatches.push({
        takeResultId: seg.takeResultId,
        startMs: Math.round(item.startMs + start),
        inMs: Math.round(fromSource),
        outMs: Math.round(toSource),
        label: item.title,
        sourceOutlineId: Number(item.shot.outlineId),
        subtitle: sliceSubtitle(seg, fromSource, toSource),
        effects: { ...seg.effects },
        transition: 'cut',
        transitionMs: 350,
        audio: seg.audio || 'mix'
      })
    }
  }
  return { clipPatches, parts }
}

function convertShotToClips(item: AssemblyItem, cuts: number[], message: (parts: number) => string): void {
  const projectId = Number(props.project?.id)
  if (!projectId || !bundle.value) return
  stopPlayback()
  const built = shotClipPatches(item, cuts)
  if (!built || built.parts < 2) {
    showFlash('切点离镜头两端太近，无法拆开')
    return
  }
  const outlineId = Number(item.shot.outlineId)
  const shots = shotPatchPayload().map(patch => Number(patch.outlineId) === outlineId ? { ...patch, hidden: true } : patch)
  const prevIds = new Set((bundle.value.clips || []).map(clip => clip.id))
  const send = (version: number) => api.aiEditPatch(projectId, { baseVersion: version, clips: built.clipPatches, shots })
  send(bundle.value.version)
    .catch((error: any) => {
      if (!/版本已变化/.test(String(error?.message || error))) throw error
      return api.aiEditGet(projectId).then(fresh => send(fresh.version))
    })
    .then(next => {
      applyBundle(next)
      const created = next.clips.filter(clip => !prevIds.has(clip.id))
      if (created.length) {
        selectedFreeClipId.value = created[created.length - 1].id
        selectedOutlineId.value = null
        sideTab.value = 'shot'
      }
      clearRangeSel()
      showFlash(`${message(built.parts)}，分镜与镜头列表不变`)
      window.dispatchEvent(new Event('timeline:refresh'))
    })
    .catch((error: any) => showFlash(`拆开失败：${String(error?.message || error)}`))
}

function splitShotAtPlayhead(outlineId: number, atMs: number): void {
  const item = items.value.find(entry => Number(entry.shot.outlineId) === outlineId)
  if (!item) return
  const local = Math.round(atMs - itemStart(item))
  const total = itemDuration(item)
  if (local < 300 || local > total - 300) {
    showFlash('播放头离镜头两端太近，无法拆开')
    return
  }
  convertShotToClips(item, [local], parts => `已拆成 ${parts} 个独立帧段`)
}

function setSegmentEdge(outlineId: number, atMs: number, edge: 'in' | 'out'): void {
  const item = items.value.find(entry => Number(entry.shot.outlineId) === outlineId)
  if (!item) return
  const local = atMs - itemStart(item)
  const span = segmentSpans(item).find(entry => local >= entry.startMs && local <= entry.endMs)
  const seg = span ? item.segments[span.index] : null
  if (!span || !seg) {
    showFlash('右键点在镜头内才能设入/出点')
    return
  }
  const source = Math.round(span.inMs + (local - span.startMs) * span.speed)
  if (edge === 'in') {
    const next = clamp(source, 0, seg.outMs - 500)
    if (source > seg.outMs - 500) {
      showFlash(`这一段至少要 0.5 秒，入点最多到 ${((seg.outMs - 500) / 1000).toFixed(2)}s`)
      return
    }
    if (next === seg.inMs) {
      showFlash(`第 ${span.index + 1} 段入点已是 ${(next / 1000).toFixed(2)}s，右键更靠右一点再设`)
      return
    }
    seg.inMs = next
    seg.subtitleTiming = null
    showFlash(`第 ${span.index + 1} 段入点 ${(next / 1000).toFixed(2)}s · 帧 ${framesOf(next)}`)
  } else {
    const next = clamp(source, seg.inMs + 500, item.sourceDurationMs)
    if (source < seg.inMs + 500) {
      showFlash(`这一段至少要 0.5 秒，出点最多往左到 ${((seg.inMs + 500) / 1000).toFixed(2)}s`)
      return
    }
    if (next === seg.outMs) {
      showFlash(`第 ${span.index + 1} 段出点已是 ${(next / 1000).toFixed(2)}s，右键更靠左一点再设`)
      return
    }
    seg.outMs = next
    seg.subtitleTiming = null
    showFlash(`第 ${span.index + 1} 段出点 ${(next / 1000).toFixed(2)}s · 帧 ${framesOf(next)}`)
  }
  syncItem(item)
  invalidateRender()
  scheduleSave()
}

function mergeSegmentAt(outlineId: number, segmentIndex: number): void {
  const item = items.value.find(entry => Number(entry.shot.outlineId) === outlineId)
  if (!item) return
  if (segmentIndex <= 0 || segmentIndex >= item.segments.length) {
    showFlash('第一段没有上一段可并入')
    return
  }
  const prev = item.segments[segmentIndex - 1]
  const cur = item.segments[segmentIndex]
  if (prev.takeResultId !== cur.takeResultId) {
    showFlash('两段来源视频不同，无法直接并段；可先撤销或用右键重设入出点')
    return
  }
  if (Math.abs(clamp(prev.effects.speed || 1, 0.25, 4) - clamp(cur.effects.speed || 1, 0.25, 4)) > 0.001) {
    showFlash('两段速度不同，无法直接并段')
    return
  }
  prev.outMs = cur.outMs
  prev.subtitle = [prev.subtitle, cur.subtitle].map(text => text.trim()).filter(Boolean).join(String.fromCharCode(10))
  prev.subtitleTiming = null
  item.segments.splice(segmentIndex, 1)
  item.segmentIndex = clamp(item.segmentIndex, 0, item.segments.length - 1)
  syncItem(item)
  invalidateRender()
  scheduleSave()
  showFlash(`已把第 ${segmentIndex + 1} 段并入第 ${segmentIndex} 段`)
}

function duplicateFreeClip(id: string): void {
  const clip = (bundle.value?.clips || []).find(entry => entry.id === id)
  if (!clip) return
  if (clip.takeResultId == null) {
    showFlash('帧段没有素材，无法复制')
    return
  }
  insertFreeClips(clip.startMs + clip.durationMs, [{
    takeResultId: clip.takeResultId,
    inMs: clip.inMs,
    outMs: clip.outMs,
    label: clip.label,
    subtitle: clip.subtitle,
    effects: { ...clip.effects },
    sourceOutlineId: clip.sourceOutlineId == null ? 0 : Number(clip.sourceOutlineId),
    durationMs: Math.max(100, clip.durationMs)
  }], '已复制帧段')
}

/* ---------------- 叠加层 / 音频片段复制 ---------------- */
const overlayRange = ref<{ id: string; startMs: number; endMs: number } | null>(null)

function overlayCopyPatch(overlay: any, startMs: number, endMs: number, inMs: number, keepKeyframes: boolean): any {
  return {
    kind: overlay.kind,
    track: overlay.track,
    startMs,
    endMs,
    takeResultId: overlay.takeResultId,
    relPath: overlay.relPath,
    inMs,
    text: overlay.text,
    xPct: overlay.xPct,
    yPct: overlay.yPct,
    widthPct: overlay.widthPct,
    opacity: overlay.opacity,
    fontPct: overlay.fontPct,
    color: overlay.color,
    fadeInMs: overlay.fadeInMs,
    fadeOutMs: overlay.fadeOutMs,
    keyframes: keepKeyframes && overlay.keyframes?.length ? overlay.keyframes.map((key: any) => ({ ...key })) : null
  }
}

function duplicateOverlayAt(id: string, range?: { startMs: number; endMs: number } | null): void {
  const projectId = Number(props.project?.id)
  const overlay = (bundle.value?.overlays || []).find(entry => entry.id === id)
  if (!overlay || !projectId || !bundle.value) return
  const dur = range ? range.endMs - range.startMs : overlay.endMs - overlay.startMs
  const start = overlay.endMs
  const end = start + dur
  const inMs = range ? Math.max(0, Math.round(overlay.inMs + (range.startMs - overlay.startMs))) : overlay.inMs
  const patches: any[] = [overlayCopyPatch(overlay, start, end, inMs, !range)]
  let boundary = end
  const sameTrack = (bundle.value.overlays || [])
    .filter(entry => entry.track === overlay.track && entry.id !== overlay.id && entry.startMs >= start)
    .sort((a, b) => a.startMs - b.startMs)
  for (const other of sameTrack) {
    if (other.startMs >= boundary) break
    const len = other.endMs - other.startMs
    const shift = boundary - other.startMs
    patches.push({ id: other.id, startMs: other.startMs + shift, endMs: other.endMs + shift })
    boundary += len
  }
  const prevIds = new Set((bundle.value.overlays || []).map(entry => entry.id))
  void api.aiEditPatch(projectId, { baseVersion: bundle.value.version, overlays: patches })
    .then(next => {
      bundle.value = next
      const created = next.overlays.find(entry => !prevIds.has(entry.id))
      if (created) {
        selectedOverlayId.value = created.id
        selectedOutlineId.value = null
        selectedFreeClipId.value = null
        sideTab.value = 'overlay'
      }
      showFlash(range ? `已复制叠加层所选 ${framesOf(dur)} 帧` : '已复制叠加层')
      window.dispatchEvent(new Event('timeline:refresh'))
    })
    .catch((error: any) => showFlash(`复制叠加层失败：${String(error?.message || error)}`))
}

function onMixDuplicateOverlay(payload: { id: string }): void { duplicateOverlayAt(payload.id) }
function onMixRemoveOverlay(payload: { id: string }): void {
  const projectId = Number(props.project?.id)
  if (!projectId || !bundle.value) return
  void api.aiEditPatch(projectId, { baseVersion: bundle.value.version, removeOverlayIds: [payload.id] })
    .then(next => {
      bundle.value = next
      if (selectedOverlayId.value === payload.id) selectedOverlayId.value = null
      showFlash('已删除叠加层')
      window.dispatchEvent(new Event('timeline:refresh'))
    })
    .catch((error: any) => showFlash(`删除叠加层失败：${String(error?.message || error)}`))
}
function onMixDuplicateFreeClip(payload: { id: string }): void { duplicateFreeClip(payload.id) }
function onMixDeleteFreeClip(payload: { id: string }): void { deleteFreeClip(payload.id) }

function onMixOverlayRange(payload: { id: string; startMs: number; endMs: number }): void {
  overlayRange.value = payload
  selectedOverlayId.value = payload.id
  selectedOutlineId.value = null
  selectedFreeClipId.value = null
  selectedMixClip.value = null
}
function onMixOverlayRangeClear(): void { overlayRange.value = null }
function cancelOverlayRange(): void {
  overlayRange.value = null
  ;(mixRef.value as any)?.clearOverlayRange?.()
}
function copyOverlayRange(): void {
  const range = overlayRange.value
  if (!range) return
  duplicateOverlayAt(range.id, range)
  cancelOverlayRange()
}

function setEffect(item: AssemblyItem, key: 'speed' | 'zoom' | 'zoomX' | 'zoomY' | 'brightness' | 'contrast' | 'saturation', event: Event): void {
  const seg = activeSegmentOf(item)
  if (!seg) return
  const value = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(value)) return
  if (key === 'speed') seg.effects.speed = clamp(Math.round(value * 100) / 100, 0.25, 4)
  else if (key === 'zoom') seg.effects.zoom = clamp(Math.round(value * 100) / 100, 1, 3)
  else if (key === 'zoomX' || key === 'zoomY') seg.effects[key] = clamp(Math.round(value), -50, 50)
  else seg.effects[key] = clamp(Math.round(value), -100, 100)
  syncItem(item)
  invalidateRender()
  scheduleSave()
}

function setMotion(item: AssemblyItem, motion: Motion): void {
  const seg = activeSegmentOf(item)
  if (!seg) return
  seg.effects.motion = motion
  syncItem(item)
  invalidateRender()
  scheduleSave()
}

function setSpeedCurve(item: AssemblyItem, curve: SpeedCurve): void {
  const seg = activeSegmentOf(item)
  if (!seg) return
  seg.effects.speedCurve = curve
  syncItem(item)
  invalidateRender()
  scheduleSave()
}

function setLut(item: AssemblyItem, name: string): void {
  const seg = activeSegmentOf(item)
  if (!seg) return
  seg.effects.lut = name || ''
  syncItem(item)
  invalidateRender()
  scheduleSave()
}

async function importLut(item: AssemblyItem): Promise<void> {
  const projectId = Number(props.project?.id)
  if (!projectId) return
  try {
    const result = await api.aiEditLuts(projectId, 'import')
    if (result?.canceled) return
    luts.value = result?.luts || []
    if (result?.lut) {
      const seg = activeSegmentOf(item)
      if (seg) {
        seg.effects.lut = result.lut
        syncItem(item)
        invalidateRender()
        scheduleSave()
      }
      notify({ title: '已导入 LUT', message: `「${result.lut}」已套用到本段；预览由显卡实时查表，成片走 lut3d`, kind: 'info' })
    }
  } catch (error: any) {
    notify({ title: '导入 LUT 失败', message: String(error?.message || error), kind: 'error' })
  }
}


function setColor(item: AssemblyItem, color: ColorTone): void {
  const seg = activeSegmentOf(item)
  if (!seg) return
  seg.effects.color = color
  syncItem(item)
  invalidateRender()
  scheduleSave()
}

function setAudioMode(item: AssemblyItem, mode: AudioMode): void {
  const seg = activeSegmentOf(item)
  if (!seg) return
  seg.audio = mode
  syncItem(item)
  invalidateRender()
  scheduleSave()
}

const subtitleEditing = ref(false)
const subtitleDraft = ref('')
const subtitleEditTarget = ref<SubtitleLine | null>(null)
const subtitleEditRef = ref<HTMLTextAreaElement | null>(null)

function autosizeSubtitle(el: HTMLTextAreaElement | null): void {
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight + 2}px`
}

function onSubtitleEditOutside(event: PointerEvent): void {
  const el = subtitleEditRef.value
  if (el && (event.target === el || el.contains(event.target as Node))) return
  commitSubtitleEdit()
}

function listenSubtitleOutside(active: boolean): void {
  window.removeEventListener('pointerdown', onSubtitleEditOutside, true)
  if (active) window.addEventListener('pointerdown', onSubtitleEditOutside, true)
}

function focusSubtitleEditor(el: HTMLTextAreaElement | null): void {
  if (!el) return
  el.focus({ preventScroll: true })
  el.setSelectionRange(el.value.length, el.value.length)
  autosizeSubtitle(el)
}

watch(subtitleEditing, editing => {
  if (!editing) return
  void nextTick(() => focusSubtitleEditor(document.querySelector<HTMLTextAreaElement>('textarea.asm-subtitle-edit')))
})

function startSubtitleEdit(): void {
  const line = currentSubtitle.value
  if (!line || renderedUrl.value) return
  pausePreview()
  mixRef.value?.pause?.()
  sideTab.value = 'shot'
  selectedOutlineId.value = Number(line.item.shot.outlineId)
  line.item.segmentIndex = line.segmentIndex
  subtitleEditTarget.value = line
  subtitleDraft.value = line.text
  subtitleEditing.value = true
  listenSubtitleOutside(true)
}

function onSubtitleDraftInput(event: Event): void {
  subtitleDraft.value = (event.target as HTMLTextAreaElement).value
  autosizeSubtitle(event.target as HTMLTextAreaElement)
}

function commitSubtitleEdit(): void {
  if (!subtitleEditing.value) return
  subtitleEditing.value = false
  listenSubtitleOutside(false)
  const line = subtitleEditTarget.value
  subtitleEditTarget.value = null
  if (!line) return
  const target = line.item
  const segment = target.segments[line.segmentIndex]
  if (!segment) return
  const lines = segment.subtitle.split('\n').map(value => value.trim()).filter(Boolean)
  const replacement = subtitleDraft.value.replace(/\r/g, '').split('\n').map(value => value.trim()).filter(Boolean)
  const nextLines = [...lines]
  nextLines.splice(line.lineIndex, 1, ...replacement)
  const nextText = nextLines.join('\n')
  if (nextText === segment.subtitle) return
  segment.subtitle = nextText
  segment.subtitleTiming = null
  syncItem(target)
  invalidateRender()
  scheduleSave()
}

const captionEditIndex = ref(-1)
const captionDraft = ref('')

function jumpToSubtitle(line: SubtitleLine): void {
  line.item.segmentIndex = line.segmentIndex
  selectedOutlineId.value = Number(line.item.shot.outlineId)
  playhead.value = clamp(line.startMs, 0, timelineMs.value)
  if (renderedUrl.value) seekRendered(playhead.value)
  syncPreview()
}

function startCaptionEdit(index: number, line: SubtitleLine): void {
  if (renderedUrl.value) return
  jumpToSubtitle(line)
  captionEditIndex.value = index
  captionDraft.value = line.text
  void nextTick(() => {
    const el = document.querySelector<HTMLTextAreaElement>('textarea.asm-sub-input')
    if (!el) return
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
  })
}

function cancelCaptionEdit(): void {
  captionEditIndex.value = -1
  captionDraft.value = ''
}

function commitCaptionEdit(line: SubtitleLine): void {
  if (captionEditIndex.value < 0) return
  const draft = captionDraft.value
  captionEditIndex.value = -1
  captionDraft.value = ''
  const segment = line.item.segments[line.segmentIndex]
  if (!segment) return
  const lines = segment.subtitle.split('\n').map(value => value.trim()).filter(Boolean)
  const replacement = draft.replace(/\r/g, '').split('\n').map(value => value.trim()).filter(Boolean)
  const nextLines = [...lines]
  nextLines.splice(line.lineIndex, 1, ...replacement)
  const nextText = nextLines.join('\n')
  if (!nextText || nextText === segment.subtitle) return
  segment.subtitle = nextText
  segment.subtitleTiming = null
  syncItem(line.item)
  invalidateRender()
  scheduleSave()
}

async function flushPendingSave(): Promise<void> {
  const pendingTimer = !!saveTimer
  if (saveTimer) {
    window.clearTimeout(saveTimer)
    saveTimer = 0
  }
  if (pendingTimer || saveBusy || saving.value) await saveNow()
}

async function applyOverlayPatch(input: Record<string, unknown>): Promise<AiEditBundle | null> {
  const projectId = Number(props.project?.id)
  if (!projectId || !bundle.value) return null
  await flushPendingSave()
  if (projectId !== Number(props.project?.id) || !bundle.value) return null
  const token = ++loadSeq
  try {
    const next = await api.aiEditPatch(projectId, { baseVersion: bundle.value.version, ...input } as any)
    if (token !== loadSeq || projectId !== Number(props.project?.id)) return null
    bundle.value = next
    invalidateRender()
    window.dispatchEvent(new Event('timeline:refresh'))
    return next
  } catch (error: any) {
    if (projectId === Number(props.project?.id)) showFlash(`叠加层保存失败：${String(error?.message || error)}`)
    return null
  }
}

async function addOverlay(base: Record<string, unknown>): Promise<void> {
  const before = new Set((bundle.value?.overlays || []).map(overlay => overlay.id))
  const next = await applyOverlayPatch({ overlays: [base] })
  if (!next) return
  const added = next.overlays.find(overlay => !before.has(overlay.id)) || next.overlays[next.overlays.length - 1]
  selectedOverlayId.value = added?.id || null
  sideTab.value = 'overlay'
  showFlash('已添加叠加层；在画面上拖动位置，拖右下角改大小')
}

function overlayWindow(durationMs: number): { startMs: number; endMs: number } | null {
  const total = Math.max(1000, timelineMs.value)
  const startMs = clamp(Math.round(playhead.value), 0, Math.max(0, total - 500))
  const endMs = Math.min(total, startMs + durationMs)
  return endMs - startMs >= 300 ? { startMs, endMs } : null
}

interface OverlaySource {
  key: string
  kind: 'video' | 'image'
  resultId: number | null
  relPath: string | null
  label: string
  thumb: string | null
  current: boolean
}
const sourcePicker = ref<'video' | 'image' | null>(null)
const sourcePickerTrack = ref(1)
const sourceQuery = ref('')
const localImports = ref<OverlaySource[]>([])
const overlaySources = computed<OverlaySource[]>(() => {
  const list: OverlaySource[] = [...localImports.value]
  for (const item of items.value) {
    const current = Number(item.shot.outlineId) === selectedOutlineId.value
    for (const take of item.takes) {
      if (take.resultId == null || (take.kind !== 'video' && take.kind !== 'image')) continue
      list.push({
        key: `r${take.resultId}`,
        kind: take.kind,
        resultId: take.resultId,
        relPath: null,
        label: `${item.path || item.key} · ${item.title} · ${take.label}`,
        thumb: take.thumb || item.firstUrl,
        current
      })
    }
    if (item.firstRel) {
      list.push({
        key: `f${item.shot.outlineId}`,
        kind: 'image',
        resultId: null,
        relPath: item.firstRel,
        label: `${item.path || item.key} · ${item.title} · 首帧`,
        thumb: item.firstUrl,
        current
      })
    }
  }
  return list.sort((a, b) => Number(b.current) - Number(a.current))
})
const filteredSources = computed(() => {
  const keyword = sourceQuery.value.trim().toLowerCase()
  return overlaySources.value.filter(source => (!sourcePicker.value || source.kind === sourcePicker.value) && (!keyword || source.label.toLowerCase().includes(keyword)))
})
function openSourcePicker(kind: 'video' | 'image', track: number): void {
  sourcePicker.value = kind
  sourcePickerTrack.value = clamp(track, 1, 3)
  sourceQuery.value = ''
}
function onAddOverlay(payload: { kind: 'video' | 'image' | 'text'; track: number }): void {
  if (payload.kind === 'text') addTextOverlay(payload.track)
  else openSourcePicker(payload.kind, payload.track)
}
function addSourceOverlay(source: OverlaySource): void {
  const window = overlayWindow(3000)
  if (!window) return
  const track = sourcePickerTrack.value
  sourcePicker.value = null
  const video = source.kind === 'video'
  void addOverlay({
    kind: source.kind,
    track,
    startMs: window.startMs,
    endMs: window.endMs,
    takeResultId: source.resultId,
    relPath: source.relPath,
    inMs: 0,
    xPct: video ? 78 : 50,
    yPct: video ? 76 : 50,
    widthPct: video ? 30 : 40,
    opacity: video ? 0.95 : 1,
    fontPct: 5,
    color: '#FFFFFF',
    fadeInMs: 0,
    fadeOutMs: 0
  })
}
function addTextOverlay(track = 1): void {
  const window = overlayWindow(3000)
  if (!window) return
  void addOverlay({
    kind: 'text', track: clamp(track, 1, 3), startMs: window.startMs, endMs: window.endMs,
    takeResultId: null, relPath: null, inMs: 0, text: '标题',
    xPct: 50, yPct: 18, widthPct: 80, opacity: 1, fontPct: 5, color: '#FFFFFF', fadeInMs: 0, fadeOutMs: 0
  })
}
async function importOverlayMedia(): Promise<void> {
  const projectId = Number(props.project?.id)
  const kind = sourcePicker.value
  if (!projectId || !kind) return
  try {
    const result = await api.aiEditImport(projectId, kind)
    if (!result || result.canceled || !result.files?.length) return
    const window = overlayWindow(3000)
    if (!window) return
    const track = sourcePickerTrack.value
    for (const file of result.files) {
      localImports.value = [
        { key: `i${file.relPath}`, kind: file.kind, resultId: null, relPath: file.relPath, label: file.name, thumb: file.kind === 'image' ? file.url : null, current: false },
        ...localImports.value.filter(source => source.relPath !== file.relPath)
      ]
      await addOverlay({
        kind: file.kind,
        track,
        startMs: window.startMs,
        endMs: window.endMs,
        takeResultId: null,
        relPath: file.relPath,
        inMs: 0,
        xPct: 50,
        yPct: 50,
        widthPct: 100,
        opacity: 1,
        fontPct: 5,
        color: '#FFFFFF',
        fadeInMs: 0,
        fadeOutMs: 0
      })
    }
    sourcePicker.value = null
    showFlash(`已导入 ${result.files.length} 个素材并加到 T${track}`)
  } catch (error: any) {
    showFlash(`导入素材失败：${String(error?.message || error)}`)
  }
}

function overlayKeyframes(overlay: any): AiEditOverlayKeyframe[] {
  return Array.isArray(overlay?.keyframes) ? overlay.keyframes : []
}
const selectedOverlayValues = computed(() => selectedOverlay.value ? overlayValues(selectedOverlay.value) : null)
async function upsertOverlayKeyframe(overlay: any, patch: Partial<AiEditOverlayKeyframe>): Promise<void> {
  const startMs = Number(overlay.startMs) || 0
  const span = Math.max(0, Number(overlay.endMs) - startMs)
  const values = overlayValues(overlay, playhead.value)
  const tMs = clamp(Math.round(playhead.value - startMs), 0, span)
  const keys = overlayKeyframes(overlay).slice()
  const index = keys.findIndex(key => Math.abs(key.tMs - tMs) <= 40)
  const next: AiEditOverlayKeyframe = {
    tMs,
    xPct: Math.round(values.xPct),
    yPct: Math.round(values.yPct),
    widthPct: Math.round(values.widthPct),
    opacity: Math.round(values.opacity * 100) / 100,
    fontPct: Math.round(values.fontPct * 10) / 10,
    ...patch
  }
  if (index >= 0) keys[index] = next
  else keys.push(next)
  keys.sort((a, b) => a.tMs - b.tMs)
  await applyOverlayPatch({ overlays: [{ id: overlay.id, keyframes: keys }] })
}
async function toggleOverlayAnimation(): Promise<void> {
  const overlay = selectedOverlay.value
  if (!overlay) return
  if (overlayKeyframes(overlay).length) {
    const values = overlayValues(overlay)
    await applyOverlayPatch({
      overlays: [{
        id: overlay.id,
        xPct: Math.round(values.xPct),
        yPct: Math.round(values.yPct),
        widthPct: Math.round(values.widthPct),
        opacity: Math.round(values.opacity * 100) / 100,
        fontPct: Math.round(values.fontPct * 10) / 10,
        keyframes: []
      }]
    })
    showFlash('已关闭关键帧动画，当前位置参数保留为静态值')
  } else {
    await upsertOverlayKeyframe(overlay, {})
    showFlash('已开启关键帧动画；移动到其他位置并调整画面会自动记录关键帧')
  }
}
function removeOverlayKeyframe(tMs: number): void {
  const overlay = selectedOverlay.value
  if (!overlay) return
  const keys = overlayKeyframes(overlay).filter(key => Math.abs(key.tMs - tMs) > 1)
  void applyOverlayPatch({ overlays: [{ id: overlay.id, keyframes: keys }] })
}
function seekOverlayKeyframe(tMs: number): void {
  const overlay = selectedOverlay.value
  if (!overlay) return
  stopPlayback()
  playhead.value = clamp(Number(overlay.startMs) + tMs, 0, timelineMs.value)
}

function overlayNumber(field: 'startMs' | 'endMs' | 'track' | 'xPct' | 'yPct' | 'widthPct' | 'opacity' | 'fontPct', event: Event, min: number, max: number, scale = 1): void {
  const overlay = selectedOverlay.value
  const value = Number((event.target as HTMLInputElement).value)
  if (!overlay || !Number.isFinite(value)) return
  const raw = clamp(Math.round(value * scale), Math.round(min * scale), Math.round(max * scale))
  const next = field === 'opacity' ? raw / 100 : raw
  if (field === 'endMs' && next <= overlay.startMs + 200) return
  if (field === 'startMs' && next >= overlay.endMs - 200) return
  const animated = overlayKeyframes(overlay).length > 0
  if (animated && (field === 'xPct' || field === 'yPct' || field === 'opacity' || field === 'fontPct' || (field === 'widthPct' && overlay.kind !== 'text'))) {
    void upsertOverlayKeyframe(overlay, { [field]: next })
    return
  }
  void applyOverlayPatch({ overlays: [{ id: overlay.id, [field]: next }] })
}

function setOverlayText(event: Event): void {
  const overlay = selectedOverlay.value
  if (!overlay) return
  void applyOverlayPatch({ overlays: [{ id: overlay.id, text: (event.target as HTMLInputElement).value }] })
}

function setOverlayColor(event: Event): void {
  const overlay = selectedOverlay.value
  if (!overlay) return
  void applyOverlayPatch({ overlays: [{ id: overlay.id, color: (event.target as HTMLInputElement).value }] })
}

async function removeOverlay(): Promise<void> {
  const overlay = selectedOverlay.value
  if (!overlay) return
  const next = await applyOverlayPatch({ removeOverlayIds: [overlay.id] })
  if (next) selectedOverlayId.value = null
}

function onMixSelectOverlay(id: string): void {
  selectedOverlayId.value = id
  sideTab.value = 'overlay'
}

function onMixOverlayMove(payload: { id: string; startMs: number; endMs: number; track?: number }): void {
  selectedOverlayId.value = payload.id
  const overlay = (bundle.value?.overlays || []).find(entry => entry.id === payload.id)
  const patch: Record<string, unknown> = { id: payload.id, startMs: payload.startMs, endMs: payload.endMs }
  if (payload.track && Number(overlay?.track) !== payload.track) patch.track = payload.track
  void applyOverlayPatch({ overlays: [patch] })
}

function overlayKindLabel(overlay: { kind: string; text: string }): string {
  if (overlay.kind === 'text') return (overlay.text || '').trim().slice(0, 10) || '文字层'
  return overlay.kind === 'image' ? '图片层' : '视频层'
}

function cancelSubtitleEdit(): void {
  subtitleEditing.value = false
  subtitleEditTarget.value = null
  listenSubtitleOutside(false)
}

function setSubtitleStyle(key: 'sizePct' | 'bottomPct' | 'stroke' | 'font' | 'position' | 'color', event: Event): void {
  const target = event.target as HTMLInputElement
  const next: Record<string, unknown> = { ...subtitleStyle.value }
  if (key === 'sizePct' || key === 'bottomPct' || key === 'stroke') {
    const value = Number(target.value)
    if (!Number.isFinite(value)) return
    next[key] = value
  } else {
    next[key] = target.value
  }
  void updateSettings({ subtitle: normalizeSubtitleStyle(next as any) })
  invalidateRender()
}

function setSubtitleFont(value: string | number): void {
  const next = { ...subtitleStyle.value, font: value === 'default' ? '' : String(value) }
  void updateSettings({ subtitle: normalizeSubtitleStyle(next) })
  invalidateRender()
}

function setSubtitlePosition(position: 'bottom' | 'middle' | 'top'): void {
  const next = { ...subtitleStyle.value, position }
  void updateSettings({ subtitle: normalizeSubtitleStyle(next) })
  invalidateRender()
}

function subtitleTexts(seg: SegmentState): string[] {
  return seg.subtitle.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

function subtitleCues(seg: SegmentState): { startMs: number }[] {
  const texts = subtitleTexts(seg)
  const duration = segmentDuration(seg)
  const step = texts.length ? duration / texts.length : 0
  return texts.map((_, index) => ({ startMs: Math.round(seg.subtitleTiming?.[index]?.startMs ?? index * step) }))
}

const subtitleRows = computed(() => {
  const item = selected.value
  const seg = item ? activeSegmentOf(item) : null
  if (!seg) return []
  const duration = segmentDuration(seg)
  return subtitleCues(seg).map((cue, index) => ({
    text: subtitleTexts(seg)[index] || '',
    startSec: (clamp(cue.startMs, 0, Math.max(0, duration - 100)) / 1000).toFixed(1),
    manual: seg.subtitleTiming?.[index]?.startMs != null
  }))
})

function applySubtitleCue(item: AssemblyItem, seg: SegmentState, index: number, startMs: number): void {
  const cues = subtitleCues(seg)
  if (!cues[index]) return
  cues[index].startMs = Math.round(clamp(startMs, 0, Math.max(0, segmentDuration(seg) - 100)))
  seg.subtitleTiming = cues
  syncItem(item)
  invalidateRender()
  scheduleSave()
}

function setSubtitleCue(item: AssemblyItem, index: number, event: Event): void {
  const seg = activeSegmentOf(item)
  const value = Number((event.target as HTMLInputElement).value)
  if (!seg || !Number.isFinite(value)) return
  applySubtitleCue(item, seg, index, value * 1000)
}

function cueAtPlayhead(item: AssemblyItem, index: number): void {
  const seg = activeSegmentOf(item)
  if (!seg) return
  let cursor = itemStart(item)
  for (const entry of item.segments) {
    if (entry === seg) break
    cursor += segmentDuration(entry)
  }
  applySubtitleCue(item, seg, index, playhead.value - cursor)
}

function resetSubtitleCues(item: AssemblyItem): void {
  const seg = activeSegmentOf(item)
  if (!seg) return
  seg.subtitleTiming = null
  syncItem(item)
  invalidateRender()
  scheduleSave()
}

function toggleRender(key: 'burnSubtitles' | 'previewFull' | 'cover'): void {
  void updateSettings({ render: { ...renderSettings.value, [key]: !renderSettings.value[key] } })
  invalidateRender()
}

function setRenderPreset(value: string | number): void {
  const preset = String(value) as RenderPreset
  if (!presetOptions.some(option => option.value === preset)) return
  void updateSettings({ render: { ...renderSettings.value, preset } })
  invalidateRender()
}

function setRenderQuality(quality: RenderQuality): void {
  void updateSettings({ render: { ...renderSettings.value, quality } })
  invalidateRender()
}

function laneForSound(kind: SoundKind): 'dialogue' | 'ambient' | 'music' | 'sfx' {
  if (kind === 'voice') return 'dialogue'
  if (kind === 'ambience') return 'ambient'
  return kind
}

async function onLibraryAdd(item: SoundAsset): Promise<void> {
  const projectId = Number(props.project?.id)
  if (!projectId) return
  try {
    await api.timelineClipAdd(projectId, {
      lane: laneForSound(item.kind),
      name: item.name,
      sourceRelPath: item.relPath,
      sourceDurationMs: item.durationMs,
      startMs: Math.round(playhead.value)
    })
    window.dispatchEvent(new Event('timeline:refresh'))
    notify({ title: '已加入时间线', message: `${item.name} · ${item.durationMs ? `${(item.durationMs / 1000).toFixed(1)}s` : '时长未知'}`, kind: 'success', toast: `已加入「${item.name}」` })
  } catch (error: any) {
    notify({ title: '加入时间线失败', message: String(error?.message || error), kind: 'error' })
  }
}

function showFlash(text: string): void {
  if (!text) return
  const failed = /失败|错误|无法/.test(text)
  if (failed) notify({ title: text, kind: 'error' })
  else notify({ title: text, kind: 'info', surface: 'toast' })
}

function requestAgentReview(): void {
  if (!items.value.length) return
  emit('run-agent', [
    '以导演兼剪辑师的身份，审校并修复当前项目的成片。',
    '先加载「制片流水线」与「混音策略」，再读剧本与场次、装配、逐镜证据、审片记录与声音时间线，自己判断这一版哪里真正影响成片。',
    '镜头内容、剪辑点、字幕、环境（背景）、音乐与音效都可以动；该重生成就回视频阶段，该删并就改结构，该调整就改入出点与时间线。声音按剧情判断三层各进不进，宁缺毋滥，不套模板垫乐。',
    '生成视频走应用媒体生成并登记结果，不用纯文本兜底。修完重新渲染并复审；仍有值得改的就继续，直到你认为剩下的不值得动或再改不会更好，再汇报改了什么、为什么、还保留什么。不为清零审片项改坏作品。'
  ].join('\n'))
}

const frameMs = computed(() => 1000 / Math.max(1, Math.round(Number(bundle.value?.fps) || 24)))

function stepFrame(direction: -1 | 1, frames = 1): void {
  const step = frameMs.value * frames
  const next = clamp(Math.round((playhead.value + direction * step) / frameMs.value) * frameMs.value, 0, timelineMs.value)
  if (Math.round(next) === Math.round(playhead.value)) return
  stopPlayback()
  playhead.value = Math.round(next)
  if (mixRef.value) mixRef.value.seekTo(playhead.value)
  seekRendered(playhead.value)
  seekPreview()
}

function onKey(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null
  const tag = target?.tagName?.toLowerCase()
  if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return
  if (event.code === 'Space') {
    if (target?.closest('button, [role="switch"], [role="slider"]')) return
    event.preventDefault()
    togglePlay()
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault()
    const direction = event.key === 'ArrowLeft' ? -1 : 1
    if (event.altKey) skip(direction)
    else stepFrame(direction, event.shiftKey ? Math.max(1, Math.round(1000 / frameMs.value)) : 1)
  } else if (event.ctrlKey && event.key.toLowerCase() === 'c') {
    if (selectedMixClip.value) return
    if (selectedOverlay.value) {
      event.preventDefault()
      duplicateOverlayAt(selectedOverlay.value.id)
    } else if (selectedFreeClip.value) {
      event.preventDefault()
      duplicateFreeClip(selectedFreeClip.value.id)
    }
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    if (selectedFreeClip.value) {
      event.preventDefault()
      deleteFreeClip()
    } else if (selectedOverlay.value) {
      event.preventDefault()
      void removeOverlay()
    } else if (selected.value) {
      event.preventDefault()
      requestRemoveShot(Number(selected.value.shot.outlineId))
    }
  } else if (event.key === 'Escape') {
    if (event.defaultPrevented) return
    if (document.querySelector('[role="menu"][data-state="open"]')) return
    if (frameRange.value) {
      event.preventDefault()
      clearRangeSel()
      return
    }
    if (mixRef.value?.dismissOverlay?.()) {
      event.preventDefault()
      return
    }
    void closeWorkspace()
  }
}

onMounted(() => {
  void load()
  window.addEventListener('keydown', onKey)
})

onUnmounted(() => {
  stopPlayback()
  listenSubtitleOutside(false)
  if (saveTimer) window.clearTimeout(saveTimer)
  if (pendingRemoveTimer) window.clearTimeout(pendingRemoveTimer)
  window.removeEventListener('keydown', onKey)
})

watch(() => props.shots, () => { void load() })
watch(timelineMs, value => {
  if (playhead.value > value) playhead.value = value
})
watch(() => props.selectedId, value => {
  if (value != null && items.value.some(item => Number(item.shot.outlineId) === Number(value))) {
    selectedOutlineId.value = Number(value)
    const item = items.value.find(entry => Number(entry.shot.outlineId) === Number(value))
    if (item) {
      playhead.value = itemStart(item)
      if (mixRef.value) {
        mixRef.value.clearClipSelection?.()
        mixRef.value.seekTo(playhead.value)
      }
    }
  }
})
</script>

<template>
  <div class="asm">
    <header class="asm-head">
      <UiMenu v-if="(projects || []).length" :items="projectItems" align="start" content-class="asm-project-menu" @select="onProjectPick">
        <template #trigger>
          <button class="asm-project" title="切换项目">
            <span class="asm-title">
              <b>{{ project?.name || '未命名项目' }}</b>
            </span>
            <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" /></svg>
          </button>
        </template>
      </UiMenu>
      <div v-else class="asm-title">
        <b>{{ project?.name || '未命名项目' }}</b>
      </div>
      <div class="asm-meta">
        <span>{{ items.length }} 镜</span>
        <span>{{ totalLabel }}</span>
        <span>{{ resolutionLabel }}</span>
      </div>
      <div class="asm-actions">
        <span v-if="saving" class="asm-save">保存中</span>
        <span v-else-if="saveError" class="asm-save error" :title="saveError">未保存</span>
        <button class="asm-btn primary icon" :disabled="!items.length" title="AI 审片剪辑：Agent 自己读装配、逐镜证据与声音，判断哪里影响成片并修复，完成后重渲染复审" aria-label="AI 审片剪辑" @click="requestAgentReview">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 19.5 12.8 11.2"/><path d="M6 18l-2-2"/><path d="M15.6 3.6l1 2.7 2.7 1-2.7 1-1 2.7-1-2.7-2.7-1 2.7-1z"/><path d="M20 12.6l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z"/></svg>
        </button>
        <button class="asm-btn icon" :class="{ busy: rendering }" :disabled="!items.length || rendering" :title="rendering ? '渲染中…' : '预览：按当前装配渲染带声音的半分辨率预览'" aria-label="预览" @click="renderVideo(true)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.8 12s3.4-6.2 9.2-6.2S21.2 12 21.2 12s-3.4 6.2-9.2 6.2S2.8 12 2.8 12z"/><circle cx="12" cy="12" r="2.6"/></svg>
        </button>
        <button class="asm-btn icon" :class="{ busy: rendering }" :disabled="!items.length || rendering" :title="rendering ? '渲染中…' : '成片：渲染终版 MP4 与字幕 SRT，输出到项目 renders 目录'" aria-label="渲染成片" @click="renderVideo(false)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19V11.5h16V19z"/><path d="M4 11.5 19.8 8l.6 3.5H4"/><path d="M8 11 9.2 8.2M11.9 10.2l1.2-2.8M15.8 9.4l1.2-2.8"/></svg>
        </button>
        <button class="asm-btn icon" :title="renderedRel ? '在文件夹中显示上次成片' : '打开成片目录'" aria-label="成片目录" @click="revealRender">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 8h5.6l1.7-2h9.7v12h-17z"/><path d="M3.5 8V6h5.6l1.7 2"/></svg>
        </button>
        <button class="asm-btn icon" title="制片工作台" aria-label="制片工作台" @click="closeWorkspace">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6.5h16v11H4z"/><path d="M4 10h16"/><path d="M9 6.5V10"/><path d="M15 6.5V10"/></svg>
        </button>
        <button class="asm-btn icon" title="退出当前成片" aria-label="退出当前成片" @click="exitProject">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h5v16h-5"/><path d="M4 12h10M10 8l4 4-4 4"/></svg>
        </button>
      </div>
    </header>

    <div v-if="loading" class="asm-empty">
      <b>正在读取成片工作台…</b>
      <span>镜头、选条与入出点会从项目里恢复。</span>
    </div>

    <div v-else-if="!items.length" class="asm-empty">
      <b>还没有可装配的镜头</b>
      <span>去制片完成分镜与生成，再回来选条和修剪。</span>
      <button class="asm-btn" @click="closeWorkspace">去制片</button>
    </div>

    <div v-else class="asm-body" :style="{ '--asm-rail': railWidth + 'px', '--asm-side': sideWidth + 'px', '--asm-mix': mixHeight + 'px' }">
      <aside class="asm-rail">
        <div class="asm-rail-head">
          <b>镜头序列</b>
        </div>
        <div class="asm-seq">
          <template v-for="group in groups" :key="group.key">
            <div class="asm-scene"><span>{{ group.title }}</span><em>{{ group.items.length }}</em></div>
            <button
              v-for="item in group.items"
              :key="item.shot.outlineId"
              class="asm-row"
              :class="{ on: Number(selectedOutlineId) === Number(item.shot.outlineId) }"
              :title="item.path ? `${item.path} · ${item.title}` : item.title"
              :aria-label="`${item.path || item.key} ${item.title}`"
              @click="selectItem(item)"
            >
              <span class="asm-row-key">{{ item.key }}</span>
              <img v-if="item.firstUrl" class="asm-row-thumb" :src="item.firstUrl" alt="" />
              <span v-else class="asm-row-thumb blank">{{ item.index + 1 }}</span>
              <span class="asm-row-dur">{{ fmtShort(itemDuration(item)) }}</span>
            </button>
          </template>
        </div>
      </aside>
      <div class="asm-resizer rail-resizer" title="拖动调整宽度" @pointerdown="startResize('rail', $event)" @pointerenter="markResizer($event, true)" @pointermove="trackResizer" @pointerleave="clearResizer" @dblclick="resetResize('rail')"></div>

      <main class="asm-stage">
        <div class="asm-monitor-wrap">
          <div ref="monitorRef" class="asm-monitor" :style="{ aspectRatio: aspectCss, '--sub-size': subtitleStyle.sizePct, '--sub-bottom': subtitleStyle.bottomPct, '--sub-color': subtitleStyle.color, '--sub-stroke': subtitleStyle.stroke, '--sub-font': subtitleStyle.font || 'Microsoft YaHei' }">
            <video
              v-if="renderedUrl"
              ref="renderedVideo"
              :src="renderedUrl"
              muted
              playsinline
              preload="auto"
              @loadedmetadata="seekRendered(playhead)"
            ></video>
            <template v-else>
              <div
                v-if="previewTransition && (previewTransition.outgoing?.videoUrl || previewTransition.outgoing?.imageUrl)"
                class="asm-pv-layer asm-pv-out"
                :style="previewOutgoingStyle(previewTransition)"
              >
                <video
                  v-if="previewTransition.outgoing.videoUrl"
                  ref="transitionVideoEl"
                  :class="{ 'asm-pv-hidden': gpuOutActive }"
                  :src="previewTransition.outgoing.videoUrl"
                  :style="gpuOutActive ? undefined : previewMediaStyle(previewTransition.outgoing)"
                  playsinline
                  muted
                  preload="auto"
                  @loadedmetadata="seekTransitionVideo"
                ></video>
                <img v-else ref="transitionImageEl" :class="{ 'asm-pv-hidden': gpuOutActive }" :src="previewTransition.outgoing.imageUrl" :style="gpuOutActive ? undefined : previewMediaStyle(previewTransition.outgoing)" alt="" />
                <GpuLutVideo
                  v-if="gpuOutActive"
                  :video="transitionVideoEl"
                  :image="transitionImageEl"
                  :project-id="activeProjectId"
                  :lut="outgoingLut"
                  :fill="previewTransition.outgoing.effects.fill === true"
                  :style="previewMediaStyle(previewTransition.outgoing)"
                  @failed="onGpuFailed('out', $event)"
                />
              </div>
              <div class="asm-pv-layer" :style="previewTransition ? previewIncomingStyle(previewTransition) : undefined">
                <video
                  v-if="previewVideoUrl && !previewBroken"
                  ref="previewVideo"
                  class="asm-preview-video"
                  :class="{ 'asm-pv-hidden': gpuInActive }"
                  :src="previewVideoUrl"
                  :style="gpuInActive ? undefined : previewMediaStyle(currentPreviewVisual)"
                  playsinline
                  :muted="!previewNativeAudio"
                  preload="auto"
                  @loadedmetadata="onPreviewLoaded"
                  @error="previewBroken = true"
                ></video>
                <img v-else-if="previewImageUrl" ref="previewImageEl" :class="{ 'asm-pv-hidden': gpuInActive }" :src="previewImageUrl" :style="gpuInActive ? undefined : previewMediaStyle(currentPreviewVisual)" alt="" />
                <div v-else-if="items.length && !current" class="asm-monitor-empty">
                  <b>黑场</b>
                  <span>镜头之间留空</span>
                </div>
                <div v-else class="asm-monitor-empty">
                  <b>待生成视频</b>
                  <span>{{ current?.title || (items.length ? '黑场' : '选择镜头') }}</span>
                </div>
                <GpuLutVideo
                  v-if="gpuInActive"
                  :video="previewVideo"
                  :image="previewImageEl"
                  :project-id="activeProjectId"
                  :lut="incomingLut"
                  :fill="currentPreviewVisual?.effects.fill === true"
                  :style="previewMediaStyle(currentPreviewVisual)"
                  @failed="onGpuFailed('in', $event)"
                />
              </div>
            </template>
            <div v-if="!renderedUrl && activeOverlays.length" class="asm-compose">
              <div
                v-for="overlay in activeOverlays"
                :key="overlay.id"
                class="asm-ov"
                :class="[overlay.kind, { on: selectedOverlayId === overlay.id }]"
                :style="overlayBoxStyle(overlay)"
                @pointerdown.stop="startOverlayBoxDrag($event, overlay)"
              >
                <video
                  v-if="overlay.kind === 'video'"
                  :ref="el => setOverlayVideo(overlay.id, el)"
                  :src="overlay.url"
                  muted
                  playsinline
                  preload="auto"
                  @loadedmetadata="syncOverlayVideos"
                ></video>
                <img v-else-if="overlay.kind === 'image'" :src="overlay.url" alt="" />
                <span v-else>{{ overlay.text }}</span>
                <span v-if="selectedOverlayId === overlay.id" class="asm-ov-resize" @pointerdown.stop="startOverlayBoxResize($event, overlay)"></span>
              </div>
            </div>
            <div class="asm-safe" aria-hidden="true"></div>
            <div v-if="currentSubtitle && !renderedUrl && !subtitleEditing" class="asm-subtitle" :class="'pos-' + subtitleStyle.position" title="单击直接修改这句字幕" @click.stop="startSubtitleEdit">{{ currentSubtitle.text }}</div>
            <textarea
              v-else-if="subtitleEditing && !renderedUrl"
              ref="subtitleEditRef"
              class="asm-subtitle asm-subtitle-edit"
              :class="'pos-' + subtitleStyle.position"
              rows="1"
              spellcheck="false"
              :value="subtitleDraft"
              title="Ctrl+Enter 保存，Esc 取消；回车换行会拆成下一句字幕"
              @input="onSubtitleDraftInput"
              @blur="commitSubtitleEdit"
              @keydown.esc.prevent="cancelSubtitleEdit"
              @keydown.enter.ctrl.prevent="commitSubtitleEdit"
              @keydown.enter.meta.prevent="commitSubtitleEdit"
              @pointerdown.stop
              @dblclick.stop
            ></textarea>
            <button v-if="renderedUrl" class="asm-pv-exit" title="退出渲染预览，回到实时编辑" @click.stop="exitRenderedPreview">回到编辑</button>
            <div class="asm-hud">
              <span>{{ currentFreeClip ? '帧段' : (current?.key || '—') }}</span>
              <time>{{ fmtTenths(playhead) }}</time>
            </div>
          </div>
        </div>

        <div class="asm-resizer resizer-x mix-resizer" title="拖动调整剪辑台高度" @pointerdown="startResize('mix', $event)" @pointerenter="markResizer($event, true)" @pointermove="trackResizer" @pointerleave="clearResizer" @dblclick="resetResize('mix')"></div>

        <AiMixWorkbench
          ref="mixRef"
          class="asm-mix"
          :style="{ height: mixHeight + 'px' }"
          :project-id="Number(project?.id || 0)"
          :outline="mixOutline"
          :shot-labels="mixShotLabels"
          :focus-clip-id="focusClipId ?? null"
          :edit-version="bundle?.version || 0"
          :rendered="!!renderedUrl"
          :library-active="sideTab === 'library'"
          :edit="visualEdit"
          :active-outline-id="selectedOutlineId"
          :active-segment-index="selected?.segmentIndex ?? 0"
          :selected-overlay-id="selectedOverlayId"
          @time="onMixTime"
          @playing="onMixPlaying"
          @total="mixTotalMs = $event"
          @select-shot="onMixSelectShot"
          @select-segment="onMixSelectSegment"
          @shot-move="onMixShotMove"
          @select-overlay="onMixSelectOverlay"
          @preview-shot="onMixPreviewShot"
          @preview-range="onMixPreviewRange"
          @select-clip="onMixSelectClip"
          @native-linked="linkedNativeIds = $event"
          @history="onHistoryChanged"
          @notice="showFlash"
          @overlay-move="onMixOverlayMove"
          @add-overlay="onAddOverlay"
          @skip-shot="skip"
          @open-library="sideTab = 'library'"
          @range-select="onRangeSelect"
          @range-clear="onRangeClear"
          :active-free-clip-id="selectedFreeClipId"
          @free-clip-select="onMixFreeClipSelect"
          @free-clip-move="onMixFreeClipMove"
          @free-clip-play="onFreeClipPlay"
          @duplicate-free-clip="onMixDuplicateFreeClip"
          @delete-free-clip="onMixDeleteFreeClip"
          @duplicate-overlay="onMixDuplicateOverlay"
          @remove-overlay="onMixRemoveOverlay"
          @overlay-range="onMixOverlayRange"
          @overlay-range-clear="onMixOverlayRangeClear"
          @duplicate-shot="duplicateShot($event.outlineId)"
          @remove-shot="onMixRemoveShot"
          @split-shot="splitShotAtPlayhead($event.outlineId, $event.atMs)"
          @set-seg-in="setSegmentEdge($event.outlineId, $event.atMs, 'in')"
          @set-seg-out="setSegmentEdge($event.outlineId, $event.atMs, 'out')"
          @merge-seg="mergeSegmentAt($event.outlineId, $event.segmentIndex)"
        />
        <div v-if="frameRange && rangeItem" class="asm-range-bar">
          <span class="asm-range-label">已选 {{ rangeLabel }}</span>
          <button class="asm-mini" @click="rangeSetInOut">设为入出点</button>
          <button class="asm-mini" @click="rangeSplit">在两端拆分</button>
          <button class="asm-mini" @click="rangeDelete">删除所选帧</button>
          <button class="asm-mini" @click="rangeDuplicate">复制所选帧</button>
          <button class="asm-icon sm" title="取消选区" aria-label="取消选区" @click="clearRangeSel">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </div>
        <div v-if="overlayRange" class="asm-range-bar">
          <span class="asm-range-label">叠加选区 {{ fmtTenths(overlayRange.startMs) }}–{{ fmtTenths(overlayRange.endMs) }} · {{ framesOf(overlayRange.endMs - overlayRange.startMs) }} 帧</span>
          <button class="asm-mini" @click="copyOverlayRange">复制所选帧</button>
          <button class="asm-icon sm" title="取消选区" aria-label="取消选区" @click="cancelOverlayRange">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </div>
      </main>
      <div class="asm-resizer side-resizer" title="拖动调整宽度" @pointerdown="startResize('side', $event)" @pointerenter="markResizer($event, true)" @pointermove="trackResizer" @pointerleave="clearResizer" @dblclick="resetResize('side')"></div>

      <aside class="asm-inspector">
        <div class="asm-side-tabs" role="tablist" aria-label="成片工作台侧栏">
          <button role="tab" :aria-selected="sideTab === 'shot'" :class="{ on: sideTab === 'shot' }" @click="sideTab = 'shot'">镜头</button>
          <button role="tab" :aria-selected="sideTab === 'overlay'" :class="{ on: sideTab === 'overlay' }" @click="sideTab = 'overlay'">叠加</button>
          <button role="tab" :aria-selected="sideTab === 'clip'" :class="{ on: sideTab === 'clip' }" @click="sideTab = 'clip'">声音</button>
          <button role="tab" :aria-selected="sideTab === 'subtitle'" :class="{ on: sideTab === 'subtitle' }" @click="sideTab = 'subtitle'">字幕</button>
          <button role="tab" :aria-selected="sideTab === 'global'" :class="{ on: sideTab === 'global' }" @click="sideTab = 'global'">输出</button>
          <button role="tab" :aria-selected="sideTab === 'library'" :class="{ on: sideTab === 'library' }" @click="sideTab = 'library'">声音库</button>
        </div>

        <div v-if="sideTab === 'shot'" class="asm-side-body">
          <div v-if="selectedFreeClip" class="asm-insp">
            <div class="asm-insp-head">
              <b>帧段 · {{ selectedFreeClip.label || '独立帧段' }}</b>
              <span>{{ fmtShort(selectedFreeClip.durationMs) }} · {{ framesOf(selectedFreeClip.durationMs) }} 帧</span>
            </div>
            <section class="asm-sec">
              <div class="asm-sec-head"><b>时间</b><span>起点 {{ fmtTenths(selectedFreeClip.startMs) }}</span></div>
              <div class="asm-effects">
                <label><span>起点</span><input type="number" min="0" step="0.1" :value="(selectedFreeClip.startMs / 1000).toFixed(1)" @change="setFreeClipTiming('startMs', $event)" /><em>s</em></label>
                <label><span>入点</span><input type="number" min="0" step="0.1" :value="(selectedFreeClip.inMs / 1000).toFixed(1)" @change="setFreeClipTiming('inMs', $event)" /><em>s</em></label>
                <label><span>出点</span><input type="number" min="0" step="0.1" :value="(selectedFreeClip.outMs / 1000).toFixed(1)" @change="setFreeClipTiming('outMs', $event)" /><em>s</em></label>
              </div>
              <p class="asm-seg-hint">在主轨上拖动整块改位置，可跨过其他块滑动，不会压住镜头；入出点决定取素材哪一截，只影响本帧段时长。</p>
            </section>
            <div class="asm-mini-row">
              <button class="asm-mini" @click="deleteFreeClip">删除帧段</button>
            </div>
          </div>
          <div v-else-if="selected && activeSegment" class="asm-insp">
            <div class="asm-insp-head">
              <div class="asm-clip-head">
                <b>{{ selected.path || selected.key }} · {{ selected.title }}</b>
                <div class="asm-clip-actions">
                  <button
                    :class="pendingRemoveShot === Number(selected.shot.outlineId) ? 'confirm' : 'danger'"
                    :title="pendingRemoveShot === Number(selected.shot.outlineId) ? '再点一次确认删除镜头（分镜、结果与音轨一并移除）' : '删除镜头'"
                    :aria-label="pendingRemoveShot === Number(selected.shot.outlineId) ? '确认删除镜头' : '删除镜头'"
                    @click.stop="requestRemoveShot(Number(selected.shot.outlineId))"
                  >
                    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" /></svg>
                  </button>
                </div>
              </div>
              <span>{{ selected.sceneTitle }} · {{ selected.takes.length }} 条生成</span>
            </div>

            

            <section v-if="takeChoices.length > 1" class="asm-sec">
              <div class="asm-sec-head"><b>选条</b><span>{{ selectedTakeLabel }}</span></div>
              <div class="asm-takes">
                <button
                  v-for="take in takeChoices"
                  :key="take.id"
                  class="asm-take"
                  :class="{ on: activeSegment.takeResultId === take.resultId }"
                  :title="`${take.label} · ${fmtShort(take.durationMs)}`"
                  @click="setTake(selected, take)"
                >
                  <img v-if="take.thumb" :src="take.thumb" alt="" />
                  <video v-else-if="take.kind === 'video' && take.url" :src="take.url + '#t=0.1'" muted playsinline preload="metadata"></video>
                  <span v-else class="asm-take-empty">{{ take.label }}</span>
                  <em>{{ take.label }}</em>
                </button>
              </div>
            </section>

            

            <section class="asm-sec">
              <div class="asm-sec-head"><b>转场</b><span>第 {{ selected.segmentIndex + 1 }}/{{ selected.segments.length }} 段</span></div>
              <div class="asm-pick-row">
                <UiSelect
                  :model-value="activeSegment.transition"
                  :options="transitionChoices"
                  trigger-class="asm-select asm-select-grow"
                  @update:model-value="pickTransition"
                />
                <template v-if="activeSegment.transition !== 'cut'">
                  <input class="asm-ms" type="number" min="100" max="1500" step="50" :value="activeSegment.transitionMs" @change="setTransitionMs(selected, $event)" />
                  <em>ms</em>
                </template>
              </div>
            </section>

            <section class="asm-sec">
              <div class="asm-sec-head"><b>画面</b><span>第 {{ selected.segmentIndex + 1 }}/{{ selected.segments.length }} 段 · {{ fmtShort(segmentDuration(activeSegment)) }}</span></div>
              <div class="asm-effects">
                <label><span>速度</span><input type="number" min="0.25" max="4" step="0.05" :value="activeSegment.effects.speed" @change="setEffect(selected, 'speed', $event)" /><em>×</em></label>
                <label><span>放大</span><input type="number" min="1" max="3" step="0.05" :value="activeSegment.effects.zoom" @change="setEffect(selected, 'zoom', $event)" /><em>×</em></label>
                <label><span>取景 X</span><input type="number" min="-50" max="50" step="1" :value="activeSegment.effects.zoomX" @change="setEffect(selected, 'zoomX', $event)" /><em>%</em></label>
                <label><span>取景 Y</span><input type="number" min="-50" max="50" step="1" :value="activeSegment.effects.zoomY" @change="setEffect(selected, 'zoomY', $event)" /><em>%</em></label>
                <label><span>亮度</span><input type="number" min="-100" max="100" step="1" :value="activeSegment.effects.brightness" @change="setEffect(selected, 'brightness', $event)" /><em>%</em></label>
                <label><span>对比</span><input type="number" min="-100" max="100" step="1" :value="activeSegment.effects.contrast" @change="setEffect(selected, 'contrast', $event)" /><em>%</em></label>
                <label><span>饱和</span><input type="number" min="-100" max="100" step="1" :value="activeSegment.effects.saturation" @change="setEffect(selected, 'saturation', $event)" /><em>%</em></label>
              </div>
              <div class="asm-pick-grid">
                <div class="asm-pick-row"><span>色调</span><UiSelect :model-value="activeSegment.effects.color" :options="toneChoices" trigger-class="asm-select asm-select-grow" @update:model-value="pickTone" /></div>
                <div class="asm-pick-row"><span>运镜</span><UiSelect :model-value="activeSegment.effects.motion" :options="motionChoices" trigger-class="asm-select asm-select-grow" @update:model-value="pickMotion" /></div>
                <div class="asm-pick-row"><span>曲线</span><UiSelect :model-value="activeSegment.effects.speedCurve" :options="curveChoices" trigger-class="asm-select asm-select-grow" @update:model-value="pickCurve" /></div>
                <div class="asm-pick-row"><span>声音</span><UiSelect :model-value="activeSegment.audio" :options="audioChoices" trigger-class="asm-select asm-select-grow" @update:model-value="pickAudio" /></div>
                <div class="asm-pick-row"><span>画幅</span><UiSelect :model-value="activeSegment.effects.fill ? 'fill' : 'fit'" :options="fillChoices" trigger-class="asm-select asm-select-grow" @update:model-value="pickFill" /></div>
              </div>
              <div class="asm-export-row" title="LUT 只在渲染成片时套用，预览不模拟">
                <span>LUT</span>
                <UiSelect :model-value="activeSegment.effects.lut || 'none'" :options="lutOptions" trigger-class="asm-select" @update:model-value="value => setLut(selected, value === 'none' ? '' : String(value))" />
                <button class="asm-mini" @click="importLut(selected)">导入</button>
              </div>
            </section>

            <section v-if="subtitleRows.length" class="asm-sec">
              <div class="asm-sec-head"><b>字幕节奏</b><span>{{ subtitleRows.length }} 句</span><button class="asm-mini asm-head-btn" title="按段时长平均排布，清除手动起点" @click="resetSubtitleCues(selected)">自动排布</button></div>
              <div class="asm-cues">
                <div v-for="(row, index) in subtitleRows" :key="index" class="asm-cue">
                  <span class="asm-cue-text" :title="row.text">{{ row.text }}</span>
                  <input type="number" min="0" step="0.1" :value="row.startSec" @change="setSubtitleCue(selected, index, $event)" />
                  <em>s</em>
                  <button class="asm-mini" :class="{ on: row.manual }" title="把这句起点定在当前播放头" @click="cueAtPlayhead(selected, index)">在此</button>
                </div>
              </div>
            </section>
          </div>
          <div v-else class="asm-insp-empty">选择左侧镜头查看选条与入出点</div>
        </div>

        <div v-else-if="sideTab === 'clip'" class="asm-side-body">
          <div v-if="selectedMixClip" class="asm-insp">
            <div class="asm-insp-head">
              <div class="asm-clip-head">
                <b>{{ selectedMixClip.clip.name }}</b>
                <div class="asm-clip-actions">
                  <button v-if="selectedMixClip.clip.sourceKind === 'native'" class="asm-clip-merge" title="解除与视频的链接：保留为独立音频片段，可自由移动、裁剪、分开或删除；对应镜头改为混音模式" @click="unlinkMixClip">解除链接</button>
                  <button v-if="selectedMixClip.mergeable" class="asm-clip-merge" title="把同源、时间线相邻的两段接回一段；撤销可还原" @click="mergeMixClip">合并</button>
                  <button title="定位镜头：播放头跳到片段起点" aria-label="定位镜头" @click="locateMixClip">
                    <svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="2.6" /><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2" /></svg>
                  </button>
                  <button :class="{ on: selectedMixClip.clip.muted }" :title="selectedMixClip.clip.muted ? '取消静音' : '静音该片段'" :aria-label="selectedMixClip.clip.muted ? '取消静音' : '静音'" @click="mixClipMute">
                    <svg v-if="selectedMixClip.clip.muted" viewBox="0 0 16 16"><path d="M3 6h2.2L8.5 3.6v8.8L5.2 10H3z" /><path d="M10.6 6.2l2.8 3.6M13.4 6.2l-2.8 3.6" /></svg>
                    <svg v-else viewBox="0 0 16 16"><path d="M3 6h2.2L8.5 3.6v8.8L5.2 10H3z" /><path d="M10.8 5.9a3.1 3.1 0 0 1 0 4.2" /></svg>
                  </button>
                  <button class="danger" title="删除片段" aria-label="删除片段" @click="removeMixClip">
                    <svg viewBox="0 0 16 16"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" /></svg>
                  </button>
                </div>
              </div>
              <span>{{ mixLaneLabel[selectedMixClip.clip.lane] || selectedMixClip.clip.lane }} · {{ selectedMixClip.clip.sourceKind === 'track' ? '镜头音轨' : selectedMixClip.clip.sourceKind === 'native' ? '视频原生声 · 与视频链接' : '工作区音频' }}{{ mixClipCrosses(selectedMixClip.clip) ? ' · 跨镜' : '' }}</span>
            </div>
            <section class="asm-sec">
              <div class="asm-sec-head"><b>位置</b><span>{{ (mixClipDuration(selectedMixClip.clip) / 1000).toFixed(2) }}s</span></div>
              <div class="asm-grid3">
                <label class="asm-field" :title="selectedMixClip.clip.sourceKind === 'native' ? '原生声与视频链接，位置和入出点随视频；先解除链接再调整' : undefined"><span>起点</span><div><input type="number" min="0" step="0.01" :disabled="selectedMixClip.clip.sourceKind === 'native'" :value="(selectedMixClip.clip.startMs / 1000).toFixed(2)" @change="mixClipNumber($event, 'startMs')" /><em>s</em></div></label>
                <label class="asm-field" :title="selectedMixClip.clip.sourceKind === 'native' ? '原生声与视频链接，位置和入出点随视频；先解除链接再调整' : undefined"><span>入点</span><div><input type="number" min="0" step="0.01" :disabled="selectedMixClip.clip.sourceKind === 'native'" :value="(selectedMixClip.clip.inMs / 1000).toFixed(2)" @change="mixClipNumber($event, 'inMs')" /><em>s</em></div></label>
                <label class="asm-field" :title="selectedMixClip.clip.sourceKind === 'native' ? '原生声与视频链接，位置和入出点随视频；先解除链接再调整' : undefined"><span>出点</span><div><input type="number" min="0" step="0.01" :disabled="selectedMixClip.clip.sourceKind === 'native'" :value="(selectedMixClip.clip.outMs / 1000).toFixed(2)" @change="mixClipNumber($event, 'outMs')" /><em>s</em></div></label>
              </div>
            </section>
            <section class="asm-sec">
              <div class="asm-sec-head"><b>音量</b></div>
              <div class="asm-gain-row">
                <span>增益</span>
                <input class="asm-range" type="range" min="-24" max="12" step="1" :value="selectedMixClip.clip.gainDb" @change="mixClipGain" />
                <em>{{ mixDb(selectedMixClip.clip.gainDb) }}</em>
              </div>
              <div class="asm-grid2">
                <label class="asm-field"><span>淡入</span><div><input type="number" min="0" max="2000" step="10" :value="selectedMixClip.clip.fadeInMs" @change="mixClipNumber($event, 'fadeInMs')" /><em>ms</em></div></label>
                <label class="asm-field"><span>淡出</span><div><input type="number" min="0" max="2000" step="10" :value="selectedMixClip.clip.fadeOutMs" @change="mixClipNumber($event, 'fadeOutMs')" /><em>ms</em></div></label>
              </div>
            </section>
            <section class="asm-sec">
              <div class="asm-sec-head" title="自动化点在基础增益之上叠加，点之间线性插值；试听、混音与成片导出走同一条曲线">
                <b>音量自动化</b>
                <span>{{ automationRows.length ? automationRows.length + ' 个点' : '未设' }}</span>
                <button v-if="automationRows.length" class="asm-text-btn" @click="clearAutomation">清除</button>
              </div>
              <div v-if="automationRows.length" class="asm-auto">
                <div v-for="row in automationRows" :key="row.index" class="asm-auto-row">
                  <input type="number" min="0" step="0.1" :value="row.tSec" @change="setAutomationPoint(row.index, 'tMs', $event)" />
                  <em>s</em>
                  <input type="number" min="-60" max="12" step="1" :value="row.gainDb" @change="setAutomationPoint(row.index, 'gainDb', $event)" />
                  <em>dB</em>
                  <button class="asm-auto-del" title="删除该点" aria-label="删除该点" @click="removeAutomationPoint(row.index)">
                    <svg viewBox="0 0 16 16"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>
                  </button>
                </div>
              </div>
              <button class="asm-add-point" title="在播放头位置加一个音量点；点与点之间线性插值，试听与混音导出一致" @click="addAutomationPoint">＋ 在播放头加点</button>
            </section>
          </div>
          <div v-else class="asm-insp-empty">在时间线点选音频片段</div>
        </div>

        <div v-else-if="sideTab === 'overlay'" class="asm-side-body">
          <div v-if="selectedOverlay && selectedOverlayValues" class="asm-insp">
            <div class="asm-ov-edit">
                <input v-if="selectedOverlay.kind === 'text'" class="asm-ov-text" :value="selectedOverlay.text" placeholder="叠加文字" @change="setOverlayText" />
                <div class="asm-effects">
                  <label><span>开始</span><input type="number" min="0" step="0.1" :max="(timelineMs / 1000).toFixed(1)" :value="(selectedOverlay.startMs / 1000).toFixed(2)" @change="overlayNumber('startMs', $event, 0, timelineMs / 1000, 1000)" /><em>s</em></label>
                  <label><span>结束</span><input type="number" min="0" step="0.1" :max="(timelineMs / 1000).toFixed(1)" :value="(selectedOverlay.endMs / 1000).toFixed(2)" @change="overlayNumber('endMs', $event, 0, timelineMs / 1000, 1000)" /><em>s</em></label>
                  <label><span>位置 X</span><input type="number" min="0" max="100" step="1" :value="Math.round(selectedOverlayValues.xPct)" @change="overlayNumber('xPct', $event, 0, 100)" /><em>%</em></label>
                  <label><span>位置 Y</span><input type="number" min="0" max="100" step="1" :value="Math.round(selectedOverlayValues.yPct)" @change="overlayNumber('yPct', $event, 0, 100)" /><em>%</em></label>
                  <label v-if="selectedOverlay.kind !== 'text'"><span>宽度</span><input type="number" min="5" max="100" step="1" :value="Math.round(selectedOverlayValues.widthPct)" @change="overlayNumber('widthPct', $event, 5, 100)" /><em>%</em></label>
                  <label v-if="selectedOverlay.kind === 'text'"><span>字号</span><input type="number" min="2" max="20" step="1" :value="Math.round(selectedOverlayValues.fontPct)" @change="overlayNumber('fontPct', $event, 2, 20)" /><em>% 短边</em></label>
                  <label><span>透明度</span><input type="number" min="0.05" max="1" step="0.05" :value="selectedOverlayValues.opacity.toFixed(2)" @change="overlayNumber('opacity', $event, 0.05, 1, 100)" /><em>0–1</em></label>
                </div>
                <div class="asm-mini-row">
                  <label v-if="selectedOverlay.kind === 'text'" class="asm-ov-color"><input type="color" :value="selectedOverlay.color" @change="setOverlayColor" /><span>颜色</span></label>
                  <button class="asm-mini danger" @click="removeOverlay">删除</button>
                </div>
                <div class="asm-kf">
                  <div class="asm-mini-row">
                    <button class="asm-mini" :class="{ on: overlayKeyframes(selectedOverlay).length > 0 }" @click="toggleOverlayAnimation">关键帧动画</button>
                    <button v-if="overlayKeyframes(selectedOverlay).length" class="asm-mini" @click="upsertOverlayKeyframe(selectedOverlay, {})">在播放头打点</button>
                  </div>
                  <div v-if="overlayKeyframes(selectedOverlay).length" class="asm-kf-chips">
                    <span v-for="key in overlayKeyframes(selectedOverlay)" :key="key.tMs" class="asm-kf-chip" :class="{ on: Math.abs(playhead - selectedOverlay.startMs - key.tMs) < 40 }">
                      <button @click="seekOverlayKeyframe(key.tMs)">{{ (key.tMs / 1000).toFixed(1) }}s</button>
                      <button class="x" title="删除这个关键帧" aria-label="删除关键帧" @click.stop="removeOverlayKeyframe(key.tMs)">×</button>
                    </span>
                  </div>
                  <p v-if="overlayKeyframes(selectedOverlay).length" class="asm-sub-tip">在播放头处拖动画面或改数值会记录关键帧，两个关键帧之间线性过渡。</p>
                </div>
            </div>
          </div>
          <div v-else class="asm-insp-empty">在时间线点选叠加层，查看和修改参数</div>
        </div>
        <div v-else-if="sideTab === 'subtitle'" class="asm-side-body">
          <div v-if="allSubtitles.length" class="asm-sub-list">
            <div
              v-for="(line, index) in allSubtitles"
              :key="`${line.item.shot.outlineId}-${line.segmentIndex}-${line.lineIndex}`"
              class="asm-sub-row"
              :class="{ on: currentSubtitle === line }"
              @click="jumpToSubtitle(line)"
            >
              <span class="asm-sub-time">{{ fmtTenths(line.startMs) }}</span>
              <textarea
                v-if="captionEditIndex === index"
                class="asm-sub-input"
                rows="1"
                :value="captionDraft"
                spellcheck="false"
                @click.stop
                @input="captionDraft = ($event.target as HTMLTextAreaElement).value"
                @blur="commitCaptionEdit(line)"
                @keydown.enter.prevent="commitCaptionEdit(line)"
                @keydown.esc.prevent="cancelCaptionEdit"
              ></textarea>
              <span v-else class="asm-sub-text" :title="line.text" @click.stop="startCaptionEdit(index, line)">{{ line.text }}</span>
            </div>
          </div>
          <div v-else class="asm-insp-empty">还没有字幕；在预览画面单击或镜头页写字幕后再来</div>
        </div>
        <div v-else-if="sideTab === 'library'" class="asm-side-body asm-side-library">
          <SoundLibraryPanel embedded @add="onLibraryAdd" />
        </div>
        <div v-else-if="sideTab === 'global'" class="asm-side-body">
          <div class="asm-insp">
            <section class="asm-sec">
              <div class="asm-sec-head"><b>字幕样式</b><span>全应用</span></div>
              <div class="asm-sub-style">
                <label>
                  <span>字号</span>
                  <input type="number" min="2" max="10" step="0.5" :value="subtitleStyle.sizePct" @change="setSubtitleStyle('sizePct', $event)" />
                  <em>% 短边</em>
                </label>
                <label>
                  <span>{{ subtitleStyle.position === 'top' ? '距顶' : '距底' }}</span>
                  <input type="number" min="1" max="80" step="0.5" :value="subtitleStyle.bottomPct" @change="setSubtitleStyle('bottomPct', $event)" />
                  <em>% 高度</em>
                </label>
                <label>
                  <span>描边</span>
                  <input type="number" min="0" max="5" step="0.5" :value="subtitleStyle.stroke" @change="setSubtitleStyle('stroke', $event)" />
                </label>
              </div>
              <div class="asm-sub-style">
                <label>
                  <span>字体</span>
                  <UiSelect :model-value="subtitleStyle.font || 'default'" :options="subtitleFontOptions" trigger-class="asm-select" @update:model-value="value => setSubtitleFont(value)" />
                </label>
                <label>
                  <span>颜色</span>
                  <input class="asm-color-input" type="color" :value="subtitleStyle.color" @change="setSubtitleStyle('color', $event)" />
                </label>
              </div>
              <div class="asm-mini-row" title="字幕在画面上的垂直位置">
                <span class="asm-mini-label">位置</span>
                <button v-for="pos in SUBTITLE_POSITIONS" :key="pos.key" class="asm-mini" :class="{ on: subtitleStyle.position === pos.key }" @click="setSubtitlePosition(pos.key)">{{ pos.label }}</button>
              </div>
              <p class="asm-sub-tip">所有项目共用；在预览画面上单击字幕改文本，Ctrl+Enter 保存，Esc 取消。</p>
            </section>

            <section class="asm-sec">
              <div class="asm-sec-head"><b>导出参数</b><span>全应用</span></div>
              <div class="asm-export-row">
                <span>画面</span>
                <UiSelect :model-value="renderSettings.preset" :options="presetOptions" trigger-class="asm-select" @update:model-value="setRenderPreset" />
              </div>
              <div class="asm-export-row">
                <span>画质</span>
                <div class="asm-mini-row">
                  <button v-for="quality in qualityOptions" :key="quality.key" class="asm-mini" :class="{ on: renderSettings.quality === quality.key }" @click="setRenderQuality(quality.key)">{{ quality.label }}</button>
                </div>
              </div>
              <button class="asm-opt" role="switch" :aria-checked="renderSettings.burnSubtitles" @click="toggleRender('burnSubtitles')">
                <span><b>烧录字幕</b><small>关闭后成片只输出 SRT，不烧进画面</small></span>
                <i :class="{ on: renderSettings.burnSubtitles }"></i>
              </button>
              <button class="asm-opt" role="switch" :aria-checked="renderSettings.previewFull" @click="toggleRender('previewFull')">
                <span><b>预览用项目分辨率</b><small>默认半分辨率快速预览；开启后与成片同分辨率，渲染更慢</small></span>
                <i :class="{ on: renderSettings.previewFull }"></i>
              </button>
              <button class="asm-opt" role="switch" :aria-checked="renderSettings.cover" @click="toggleRender('cover')">
                <span><b>导出封面帧</b><small>点「成片」时把当前播放头这一帧另存为 PNG</small></span>
                <i :class="{ on: renderSettings.cover }"></i>
              </button>
              <p class="asm-sub-tip">画面与画质只影响之后的渲染；封面跟随成片导出的播放头位置。</p>
            </section>
          </div>
        </div>
      </aside>
    </div>

    <div v-if="sourcePicker" class="asm-picker-mask" @pointerdown.self="sourcePicker = null">
      <section class="asm-picker" role="dialog" aria-label="选择叠加素材">
        <header class="asm-picker-head">
          <b>{{ sourcePicker === 'video' ? '选择视频层素材' : '选择图片层素材' }}</b>
          <span>加到 T{{ sourcePickerTrack }} · 从 {{ fmtTenths(playhead) }} 开始 3s</span>
          <button class="asm-icon sm" title="关闭" aria-label="关闭" @click="sourcePicker = null">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </header>
        <input v-model="sourceQuery" class="asm-picker-search" type="search" placeholder="搜索镜头或结果…" autofocus />
        <div class="asm-picker-list">
          <button v-for="source in filteredSources" :key="source.key" class="asm-picker-row" @click="addSourceOverlay(source)">
            <span class="asm-picker-thumb"><img v-if="source.thumb" :src="source.thumb" alt="" /><i v-else></i></span>
            <span class="asm-picker-main">
              <b>{{ source.label }}</b>
              <small>{{ source.kind === 'video' ? '视频' : '图片' }} · {{ source.current ? '当前镜头' : source.relPath && source.resultId == null ? '本机素材' : '项目结果' }}</small>
            </span>
            <em v-if="source.current" class="asm-picker-now">当前</em>
          </button>
          <div v-if="!filteredSources.length" class="asm-picker-empty">
            <p>{{ sourceQuery ? '没有匹配的结果' : sourcePicker === 'video' ? '项目里还没有视频结果' : '项目里还没有图片结果或首帧' }}</p>
            <button v-if="!sourceQuery" class="asm-mini" @click="importOverlayMedia">{{ sourcePicker === 'video' ? '从本机选视频…' : '从本机选图片…' }}</button>
          </div>
        </div>
        <footer class="asm-picker-foot">
          <button class="asm-mini" @click="importOverlayMedia">从本机导入…</button>
          <span>点一项加到 T{{ sourcePickerTrack }}；加完在画面上拖位置，拖右下角改大小。</span>
        </footer>
      </section>
    </div>

  </div>
</template>

<style scoped>
.asm{position:absolute;inset:0;z-index:40;display:flex;flex-direction:column;min-width:0;min-height:0;background:var(--paper);color:var(--ink);font-size:13px}
.asm-head{height:44px;min-height:44px;display:flex;align-items:center;gap:8px;padding:0 10px 0 12px;box-shadow:inset 0 -1px 0 var(--line2);background:var(--panel);min-width:0}
.asm-project{display:flex;align-items:center;gap:6px;max-width:360px;min-width:0;height:30px;padding:0 6px;margin-left:-6px;border:0;border-radius:6px;background:transparent;color:var(--ink);cursor:pointer;text-align:left}
.asm-project:hover{background:var(--surface-2)}
.asm-project>svg{width:10px;height:10px;flex:none;color:var(--muted)}
.asm-title{display:flex;align-items:baseline;gap:8px;min-width:0;max-width:360px}
.asm-title b{font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.asm-title span{font-size:11px;color:var(--muted);white-space:nowrap}
.asm-meta{display:flex;align-items:center;gap:10px;min-width:0;color:var(--muted);font-size:11px;white-space:nowrap;overflow:hidden}
.asm-meta span+span{padding-left:10px;border-left:1px solid var(--line)}
.asm-actions{margin-left:auto;display:flex;align-items:center;gap:6px;min-width:0}
.asm-save{font-size:11px;color:var(--muted);white-space:nowrap}
.asm-save.error{color:var(--danger)}
.asm-btn{height:30px;padding:0 12px;border:1px solid var(--line-strong);border-radius:8px;background:var(--card);color:var(--ink);font:inherit;font-size:12px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.asm-btn.icon{position:relative;width:30px;padding:0;justify-content:center}
.asm-btn.icon svg{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.asm-btn.icon.busy svg{animation:asm-pulse 1s ease-in-out infinite}
@keyframes asm-pulse{50%{opacity:.35}}
.asm-btn:hover{background:var(--surface-2)}
.asm-btn.primary{background:var(--accent);border-color:var(--accent);color:var(--primary-fg)}
.asm-btn.primary:hover{background:var(--primary-hover);border-color:var(--primary-hover)}
.asm-btn[disabled]{opacity:.45;cursor:not-allowed;background:var(--surface-2);border-color:var(--line)}
.asm-icon{width:30px;height:30px;flex:none;display:grid;place-items:center;border:0;border-radius:8px;background:transparent;color:var(--sub);cursor:pointer;padding:0}
.asm-icon:hover{background:var(--hover);color:var(--ink)}
.asm-icon svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.asm-icon.sm{width:26px;height:26px}
.asm-icon.sm svg{width:14px;height:14px}
.asm-body{flex:1;min-height:0;display:grid;grid-template-columns:var(--asm-rail,208px) 1px minmax(0,1fr) 1px var(--asm-side,320px);background:var(--paper)}
.asm-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;color:var(--muted);text-align:center}
.asm-empty b{font-size:15px;color:var(--ink);font-weight:600}
.asm-empty span{font-size:12px;max-width:320px;line-height:1.7}
.asm-empty .asm-btn{margin-top:8px}
.asm-rail{grid-column:1;background:var(--paper);display:flex;flex-direction:column;min-height:0;min-width:0}
.asm-rail-head{height:38px;min-height:38px;display:flex;align-items:center;gap:8px;padding:0 12px;border-bottom:1px solid var(--line2)}
.asm-rail-head b{font-size:11.5px;font-weight:600}
.asm-seq{flex:1;min-height:0;overflow:auto;scrollbar-width:none;padding:2px 6px 10px}
.asm-scene{height:26px;display:flex;align-items:center;gap:6px;margin-top:2px;padding:0 6px;border-radius:5px;background:transparent;color:var(--sub);font-size:11px;font-weight:500}
.asm-scene:hover{background:var(--surface-2)}
.asm-scene span{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.asm-scene em{margin-left:auto;flex:none;font-style:normal;color:var(--muted);font-weight:400;font-size:11px}
.asm-row{position:relative;width:100%;min-height:40px;display:flex;align-items:center;gap:8px;padding:4px 6px;border:0;border-left:0;border-radius:5px;background:transparent;color:var(--sub);text-align:left;cursor:pointer;font:inherit;transition:background .12s,color .12s}
.asm-row:hover{background:var(--surface-2);color:var(--ink)}
.asm-row.on{background:var(--primary);color:var(--primary-fg)}
.asm-row.on:hover{background:var(--primary-hover);color:var(--primary-fg)}
.asm-row.on .asm-row-key{color:var(--primary-fg);opacity:1}
.asm-row.on::before{content:"";position:absolute;left:-6px;top:50%;width:2px;height:18px;margin-top:-9px;border-radius:2px;background:var(--accent)}
.asm-row.on .asm-row-thumb:not(.blank){border-color:transparent;background:transparent}
.asm-row.on .asm-row-thumb.blank{border-color:rgba(255,255,255,.45);color:var(--primary-fg);background:rgba(255,255,255,.16)}
.asm-row-key{min-width:44px;flex:none;color:var(--muted);opacity:.85;font-size:11px;white-space:nowrap;font-variant-numeric:tabular-nums}
.asm-row-thumb{width:56px;height:30px;flex:none;border-radius:6px;object-fit:cover;background:var(--surface-2);color:var(--muted);display:grid;place-items:center;font-size:11px;border:1px solid var(--line2)}
.asm-row-thumb.blank{background:transparent;border:1px dashed var(--line-strong);font-size:11px;color:var(--muted)}
.asm-row-dur{margin-left:auto;flex:none;font-size:11px;color:var(--muted);white-space:nowrap;font-variant-numeric:tabular-nums}
.asm-row.on .asm-row-dur{color:var(--primary-fg)}
.asm-stage{grid-column:3;min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--paper);position:relative}
.asm-range-bar{position:absolute;left:50%;bottom:calc(var(--asm-mix,360px) + 16px);transform:translateX(-50%);z-index:5;display:flex;align-items:center;gap:6px;padding:6px 8px;border:1px solid var(--line-strong);border-radius:8px;background:var(--card);box-shadow:0 6px 24px rgba(0,0,0,.28)}
.asm-range-label{font-size:11px;color:var(--sub);white-space:nowrap;font-variant-numeric:tabular-nums;padding:0 2px}
.asm-monitor-wrap{flex:1;min-height:0;display:grid;place-items:center;padding:12px 14px 10px;background:var(--paper)}
.asm-monitor{position:relative;height:100%;max-height:100%;max-width:100%;display:grid;place-items:center;overflow:hidden;border:1px solid var(--line);border-radius:14px;background:#0B0C0E;container-type:size;box-shadow:none}
.asm-monitor>img,.asm-monitor>video{width:100%;height:100%;object-fit:contain;background:#0B0C0E}
.asm-monitor>video{outline:none}
.asm-pv-layer{position:absolute;inset:0;display:grid;place-items:center;overflow:hidden;background:#0B0C0E;will-change:opacity,transform}
.asm-pv-layer>img,.asm-pv-layer>video{width:100%;height:100%;object-fit:contain;background:#0B0C0E}
.asm-pv-layer>video{outline:none}
.asm-pv-layer>canvas{position:absolute;inset:0;width:100%;height:100%;background:#0B0C0E;z-index:1}
.asm-pv-hidden{opacity:0}
.asm-pv-out{z-index:0}
.asm-pv-layer:not(.asm-pv-out){z-index:1}
.asm-monitor-empty{display:flex;flex-direction:column;align-items:center;gap:4px;color:#8D939C;text-align:center;padding:24px}
.asm-monitor-empty b{font-size:12px;font-weight:500;color:#C8CCD2}
.asm-monitor-empty span{font-size:11px;color:#737983}
.asm-compose{position:absolute;inset:0;z-index:1;overflow:hidden;pointer-events:none}
.asm-ov{position:absolute;transform:translate(-50%,-50%);pointer-events:auto;cursor:move;line-height:1.2;max-height:100%;overflow:hidden}
.asm-ov video,.asm-ov img{display:block;width:100%;height:auto;pointer-events:none}
.asm-ov.text{white-space:pre-wrap;overflow-wrap:anywhere;text-align:center;font-weight:600;text-shadow:0 2px 6px rgba(0,0,0,.65)}
.asm-ov.on{outline:1px dashed rgba(255,255,255,.9);outline-offset:2px}
.asm-ov-resize{position:absolute;right:-6px;bottom:-6px;width:12px;height:12px;border-radius:3px;background:var(--ink);border:2px solid #fff;cursor:nwse-resize;z-index:1}
.asm-safe{position:absolute;inset:5%;border:1px dashed rgba(255,255,255,.14);border-radius:8px;pointer-events:none;z-index:2}
.asm-subtitle{--sw:calc(var(--sub-stroke,2) * 0.28cqh);position:absolute;z-index:3;left:8%;right:8%;bottom:calc(var(--sub-bottom,7) * 1cqh);padding:2px 10px;color:var(--sub-color,#fff);font-family:var(--sub-font,'Microsoft YaHei');font-size:max(12px,calc(var(--sub-size,4.5) * min(1cqw,1cqh)));line-height:1.45;text-align:center;white-space:pre-wrap;-webkit-text-stroke:var(--sw) #000;paint-order:stroke fill;cursor:text}
.asm-subtitle.pos-middle{top:50%;bottom:auto;transform:translateY(-50%)}
.asm-subtitle.pos-top{top:calc(var(--sub-bottom,7) * 1cqh);bottom:auto}
.asm-subtitle-edit{display:block;min-height:0;resize:none;overflow:hidden;appearance:none;border:0;border-radius:6px;background:rgba(0,0,0,.78);outline:1px solid var(--accent);font-family:inherit;font-weight:400;box-shadow:0 0 0 2px var(--accent-soft)}
.asm-subtitle-edit:focus,.asm-subtitle-edit:focus-visible{outline:1px solid var(--accent);box-shadow:0 0 0 2px var(--accent-soft)}
.asm-pv-exit{position:absolute;top:10px;left:10px;z-index:4;padding:4px 9px;border-radius:6px;border:1px solid rgba(255,255,255,.18);background:rgba(0,0,0,.55);color:#E7E8EB;font-size:11px;cursor:pointer}
.asm-pv-exit:hover{background:rgba(0,0,0,.72);border-color:rgba(255,255,255,.32)}
.asm-hud{position:absolute;top:10px;right:10px;z-index:5;display:flex;align-items:center;gap:8px;padding:3px 8px;border-radius:6px;background:rgba(0,0,0,.52);color:#E7E8EB;font-size:11px;font-variant-numeric:tabular-nums;pointer-events:none}
.asm-hud span{color:#A2A6AE}
.asm-mix{flex:none}
.rail-resizer{grid-column:2}
.side-resizer{grid-column:4}
.asm-resizer{width:9px;justify-self:center;cursor:col-resize;background:transparent;position:relative;touch-action:none;z-index:4}
.asm-resizer::before{content:"";position:absolute;left:4px;top:0;bottom:0;width:1px;background:var(--line)}
.asm-resizer::after{content:"";position:absolute;left:-2px;top:calc(var(--resizer-y,-100px) - 38px);width:13px;height:76px;background:linear-gradient(to bottom,transparent 0%,var(--accent) 42%,var(--accent) 58%,transparent 100%) center/1px 76px no-repeat,radial-gradient(ellipse at center,var(--accent-border) 0%,transparent 72%);opacity:0;transition:opacity .12s;pointer-events:none}
.asm-resizer.glow::after,.asm-resizer.resizing::after{opacity:1}
.asm-resizer.resizer-x{width:auto;height:9px;align-self:stretch;justify-self:auto;cursor:row-resize;flex:none}
.asm-resizer.resizer-x::before{left:0;right:0;top:4px;bottom:auto;width:auto;height:1px}
.asm-resizer.resizer-x::after{left:calc(var(--resizer-x,-100px) - 38px);top:-2px;width:76px;height:13px;background:linear-gradient(to right,transparent 0%,var(--accent) 42%,var(--accent) 58%,transparent 100%) center/76px 1px no-repeat,radial-gradient(ellipse at center,var(--accent-border) 0%,transparent 72%)}
.asm-inspector{grid-column:5;background:var(--paper);min-height:0;min-width:0;display:flex;flex-direction:column}
.asm-side-tabs{height:44px;min-height:44px;flex:none;display:flex;align-items:center;gap:2px;padding:0 12px;background:var(--paper)}
.asm-side-tabs button{border:0;background:transparent;color:var(--muted);font:inherit;font-size:11.5px;height:26px;padding:0 9px;border-radius:6px;cursor:pointer;display:flex;align-items:center;white-space:nowrap;flex:none;transition:background .12s,color .12s}
.asm-side-tabs button:hover{background:var(--surface-2);color:var(--ink)}
.asm-side-tabs button.on{background:var(--primary);color:var(--primary-fg);font-weight:500;box-shadow:0 1px 2px rgba(46,107,255,.28),inset 0 1px 0 rgba(255,255,255,.16)}
.asm-side-tabs button.on:hover{background:var(--primary-hover);color:var(--primary-fg)}
.asm-inspector input:focus-visible,.asm-inspector textarea:focus-visible{outline:none;border-color:var(--accent)}
.asm-side-body{flex:1;min-height:0;overflow:auto;scrollbar-width:none}
.asm-side-library{overflow:hidden;display:flex;flex-direction:column}
.asm-inspector>.sound-panel{flex:1;min-height:0}
.asm-opt{width:100%;display:flex;align-items:center;gap:12px;padding:9px 2px;border:0;border-bottom:1px solid var(--line2);background:none;color:var(--ink);font:inherit;text-align:left;cursor:pointer}
.asm-opt>span{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.asm-opt b{font-size:12px;font-weight:500}
.asm-opt small{font-size:11px;line-height:1.5;color:var(--muted)}
.asm-opt i{position:relative;width:34px;height:18px;border-radius:9px;background:var(--line);flex:none;transition:background .15s}
.asm-opt i:after{content:"";position:absolute;left:2px;top:2px;width:14px;height:14px;border-radius:50%;background:var(--card);box-shadow:0 1px 2px rgba(0,0,0,.2);transition:left .15s}
.asm-opt i.on{background:var(--ink)}
.asm-opt i.on:after{left:18px}
.asm-insp{padding:18px 18px 28px;display:flex;flex-direction:column;gap:22px}
.asm-insp-head{display:flex;flex-direction:column;gap:2px;padding-bottom:12px;border-bottom:1px solid var(--line2)}
.asm-insp-head b{font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.asm-insp-head span{font-size:11.5px;color:var(--muted)}
.asm-sec{display:flex;flex-direction:column;gap:10px}
.asm-sec-head{display:flex;align-items:center;gap:8px;font-size:11px;color:var(--muted)}
.asm-sec-head b{font-size:12.5px;font-weight:600;color:var(--ink)}
.asm-sec-head span{margin-left:auto;font-size:11px;color:var(--muted)}
.asm-takes{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.asm-take{position:relative;aspect-ratio:16/10;border:1px solid var(--line);border-radius:8px;background:var(--surface-2);padding:0;overflow:hidden;cursor:pointer}
.asm-take:hover{border-color:var(--accent-border)}
.asm-take.on{border-color:var(--ink);box-shadow:0 0 0 1px var(--ink) inset}
.asm-take[disabled]{opacity:.55;cursor:default}
.asm-take img{width:100%;height:100%;object-fit:cover;opacity:.85}
.asm-take video{width:100%;height:100%;object-fit:cover;opacity:.85;pointer-events:none}
.asm-take-empty{display:grid;place-items:center;width:100%;height:100%;color:var(--muted);font-size:11px}
.asm-take em{position:absolute;left:4px;bottom:3px;font-style:normal;font-size:11px;color:#fff;text-shadow:0 1px 1px rgba(0,0,0,.7)}
.asm-mini-row{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.asm-mini{height:26px;padding:0 8px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--sub);font:inherit;font-size:12px;cursor:pointer;transition:background .12s,color .12s}
.asm-mini-label{display:inline-flex;align-items:center;font-size:11.5px;color:var(--muted);margin-right:2px}
.asm-mini:hover{background:var(--surface-2);color:var(--ink)}
.asm-mini.on{border-color:transparent;background:var(--accent-soft);color:var(--accent-deep);font-weight:600}
.asm-mini:disabled{opacity:.4;cursor:not-allowed}
.asm-effects{display:grid;grid-template-columns:1fr 1fr;gap:5px 20px}
.asm-effects label{display:flex;align-items:center;gap:6px;height:30px;font-size:12.5px;color:var(--sub)}
.asm-effects input{width:56px;height:26px;margin-left:auto;padding:0 7px;border:1px solid var(--line-input);border-radius:6px;background:var(--card);color:var(--ink);font:inherit;font-size:12px;text-align:right;font-variant-numeric:tabular-nums;outline:none;transition:border-color .12s,box-shadow .12s}
.asm-effects input:hover{border-color:var(--line-input-hover)}
.asm-effects input:focus{background:var(--card);border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-soft)}
.asm-effects em{font-style:normal;font-size:11px;color:var(--muted);width:10px;flex:none}
.asm-ov-edit{display:flex;flex-direction:column;gap:0}
.asm-ov-text{width:100%;height:28px;margin:0 0 8px;padding:0 8px;border:1px solid var(--line-input);border-radius:6px;background:var(--card);color:var(--ink);font:inherit;font-size:12px;outline:none;transition:border-color .12s}
.asm-ov-text:hover{border-color:var(--line-input-hover)}
.asm-ov-text:focus{background:var(--card);border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-soft)}
.asm-ov-color{display:inline-flex;align-items:center;gap:4px;font-size:11px;color:var(--muted)}
.asm-ov-color input{width:26px;height:26px;padding:2px;border:1px solid var(--line);border-radius:8px;background:var(--card);cursor:pointer}
.asm-mini.danger{color:var(--danger)}
.asm-sub-style{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;align-items:end;font-size:11px;color:var(--muted)}
.asm-sub-style label{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:5px;min-width:0}
.asm-sub-style label>span{grid-column:1/-1;font-size:11px;line-height:1.4;color:var(--muted);white-space:nowrap}
.asm-sub-style label:has(.asm-select){grid-column:span 2}
.asm-sub-style input{width:100%;min-width:0;height:28px;padding:0 6px;border:1px solid var(--line-input);border-radius:8px;background:var(--card);color:var(--ink);font:inherit;font-size:12px;text-align:right;font-variant-numeric:tabular-nums;outline:none;transition:border-color .12s,background .12s,box-shadow .12s}
.asm-sub-style input:hover{border-color:var(--line-input-hover)}
.asm-sub-style input:focus{background:var(--card);border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-soft)}
.asm-sub-style em{font-style:normal;font-size:11px;color:var(--muted);white-space:nowrap}
.asm-color-input{width:36px;height:28px;padding:2px;border:1px solid var(--line);border-radius:8px;background:var(--card);cursor:pointer}
.asm-sub-style .asm-color-input{width:36px;height:28px;padding:2px;border-color:var(--line);background:var(--card);text-align:initial}
.asm-sub-list{display:flex;flex-direction:column;gap:2px;padding:6px 8px}
.asm-sub-row{display:flex;align-items:flex-start;gap:10px;padding:6px 8px;border-radius:8px;cursor:pointer}
.asm-sub-row:hover{background:var(--surface-2)}
.asm-sub-row.on{background:var(--accent-soft)}
.asm-sub-time{flex:none;width:52px;padding-top:2px;color:var(--muted);font-size:11.5px;font-variant-numeric:tabular-nums}
.asm-sub-text{flex:1;min-width:0;font-size:12.5px;line-height:1.5;color:var(--ink);cursor:text;white-space:pre-wrap;word-break:break-word}
.asm-sub-input{flex:1;min-width:0;height:26px;padding:2px 7px;border:1px solid var(--accent);border-radius:6px;background:var(--card);color:var(--ink);font:inherit;font-size:12px;line-height:1.45;resize:none;overflow:auto}
.asm-cues{display:flex;flex-direction:column;gap:6px;margin:2px 0 8px}
.asm-cue{display:flex;align-items:center;gap:8px;font-size:11px}
.asm-cue-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--sub)}
.asm-cue input{width:56px;height:26px;padding:0 7px;border:1px solid var(--line-input);border-radius:6px;background:var(--card);color:var(--ink);font:inherit;font-size:12px;text-align:right;font-variant-numeric:tabular-nums;outline:none}
.asm-cue input:hover{border-color:var(--line-input-hover)}
.asm-cue input:focus{background:var(--card);border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-soft)}
.asm-cue em{font-style:normal;color:var(--muted)}
.asm-sub-tip{margin:7px 0 0;font-size:11px;line-height:1.6;color:var(--muted)}
.asm-clip-head{display:flex;align-items:center;gap:8px}
.asm-clip-head b{flex:1;min-width:0}
.asm-clip-actions{display:flex;align-items:center;gap:4px;flex:none}
.asm-clip-actions button{width:26px;height:26px;padding:0;border:0;border-radius:6px;background:none;color:var(--sub);display:grid;place-items:center;cursor:pointer}
.asm-clip-actions button svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.asm-clip-actions button:hover{background:var(--surface-2);color:var(--ink)}
.asm-clip-actions button.on{background:var(--accent-soft);color:var(--accent-deep)}
.asm-clip-actions button.danger:hover{background:var(--danger-soft);color:var(--danger)}
.asm-clip-actions button.confirm{background:var(--danger);color:var(--primary-fg)}
.asm-clip-actions .asm-clip-merge{width:auto;height:24px;padding:0 8px;border:1px solid var(--line);border-radius:6px;font-size:11px;color:var(--sub)}
.asm-clip-actions .asm-clip-merge:hover{background:var(--surface-2);border-color:var(--line-strong);color:var(--ink)}
.asm-grid2{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.asm-grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.asm-field{display:flex;flex-direction:column;gap:4px;min-width:0;font-size:11px;color:var(--muted)}
.asm-field>div{display:flex;align-items:center;gap:2px;min-width:0;height:26px;padding:0 7px;border:1px solid var(--line-input);border-radius:6px;background:var(--card);transition:border-color .12s,box-shadow .12s}
.asm-field>div:hover{border-color:var(--line-input-hover)}
.asm-field>div:focus-within{background:var(--card);border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-soft)}
.asm-field input{flex:1;min-width:0;width:100%;padding:0;border:0;background:none;outline:none;font:inherit;font-size:11px;color:var(--ink);font-variant-numeric:tabular-nums}
.asm-field input:focus,.asm-field input:focus-visible{border-color:transparent;box-shadow:none;outline:none}
.asm-field input:disabled{color:var(--muted);cursor:not-allowed;opacity:.65}
.asm-field em{font-style:normal;font-size:11px;color:var(--muted)}
.asm-gain-row{display:flex;align-items:center;gap:8px;font-size:11px;color:var(--muted)}
.asm-gain-row>span{flex:none}
.asm-gain-row em{font-style:normal;flex:none;width:44px;text-align:right;color:var(--sub);font-variant-numeric:tabular-nums}
.asm-text-btn{margin-left:2px;padding:0;border:0;background:none;color:var(--muted);font:inherit;font-size:11px;cursor:pointer}
.asm-text-btn:hover{color:var(--danger)}
.asm-auto{border:1px solid var(--line);border-radius:6px;background:var(--card);overflow:hidden}
.asm-auto-row{display:flex;align-items:center;gap:2px;height:27px;padding:0 4px 0 8px}
.asm-auto-row+.asm-auto-row{border-top:1px solid var(--line2)}
.asm-auto-row input{width:46px;height:22px;padding:0 2px;border:0;border-radius:4px;background:none;outline:none;font:inherit;font-size:11px;color:var(--ink);font-variant-numeric:tabular-nums;text-align:right}
.asm-auto-row input:hover{background:var(--surface-2)}
.asm-auto-row input:focus{background:var(--paper);box-shadow:0 0 0 1px var(--accent)}
.asm-auto-row em{font-style:normal;font-size:11px;color:var(--muted)}
.asm-auto-row em:first-of-type{width:10px}
.asm-auto-row em:last-of-type{width:18px}
.asm-auto-del{width:20px;height:20px;margin-left:auto;padding:0;border:0;border-radius:4px;background:none;color:var(--muted);display:grid;place-items:center;cursor:pointer}
.asm-auto-del svg{width:11px;height:11px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round}
.asm-auto-del:hover{background:var(--surface-2);color:var(--danger)}
.asm-add-point{height:26px;border:1px dashed var(--line-strong);border-radius:6px;background:none;color:var(--muted);font:inherit;font-size:11px;cursor:pointer}
.asm-add-point:hover{border-color:var(--accent-border);background:var(--accent-soft);color:var(--accent-deep)}
.asm-export-row{display:flex;align-items:center;gap:6px;margin:0;height:30px;font-size:12.5px;color:var(--sub)}
.asm-export-row>span{flex:none;width:34px}
.asm-export-row .asm-select{flex:1;min-width:0;width:auto}
.asm-select{min-width:160px;height:26px;font-size:11px}
.asm-select-grow{min-width:0;width:100%}
:deep(.asm-select){min-width:0}
:deep(.asm-inspector .ui-select-trigger.asm-select){height:28px;min-width:0;font-size:12px;color:var(--ink);white-space:nowrap}
:deep(.asm-inspector .asm-sub-style .ui-select-trigger.asm-select){justify-self:start;min-width:140px;padding:0 8px;border-radius:8px}
.asm-pick-grid{display:grid;grid-template-columns:1fr 1fr;gap:4px 20px;margin-top:0}
.asm-pick-row{display:flex;align-items:center;gap:6px;min-width:0;height:30px;font-size:12.5px;color:var(--sub)}
.asm-pick-row:last-child{grid-column:1/-1}
.asm-pick-row>span{flex:none}
.asm-pick-row em{font-style:normal;color:var(--muted)}
.asm-ms{width:64px;height:26px;padding:0 7px;border:1px solid var(--line-input);border-radius:6px;background:var(--card);color:var(--ink);font:inherit;font-size:12px;font-variant-numeric:tabular-nums;outline:none;transition:border-color .12s,box-shadow .12s}
.asm-ms:hover{border-color:var(--line-input-hover)}
.asm-ms:focus{background:var(--card);border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-soft)}
.asm-head-btn{margin-left:6px;height:22px;padding:0 8px;font-size:11px}
.asm-range{flex:1;min-width:0;accent-color:var(--ink)}
.asm-export-row em{font-style:normal;color:var(--sub);font-variant-numeric:tabular-nums}
.asm-export-row .asm-mini-row{margin:0}
.asm-kf{margin-top:8px;padding-top:8px;border-top:1px dashed var(--line)}
.asm-kf-chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
.asm-kf-chip{display:inline-flex;align-items:center;height:20px;border:1px solid var(--line);border-radius:4px;background:var(--card);color:var(--sub);font-size:11px;overflow:hidden}
.asm-kf-chip.on{border-color:var(--line-strong);color:var(--ink);background:var(--surface-2)}
.asm-kf-chip button{height:100%;padding:0 5px;border:0;background:none;color:inherit;font:inherit;cursor:pointer}
.asm-kf-chip .x{padding:0 4px;border-left:1px solid var(--line);color:var(--muted)}
.asm-kf-chip .x:hover{color:var(--danger)}
.asm-picker-mask{position:absolute;inset:0;z-index:70;display:grid;place-items:center;padding:24px;background:rgba(10,12,16,.48)}
.asm-picker{width:min(480px,88vw);max-height:min(560px,82vh);display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--line);border-radius:14px;background:var(--card);box-shadow:var(--shadow-modal)}
.asm-picker-head{height:42px;flex:none;display:flex;align-items:center;gap:8px;padding:0 8px 0 12px;border-bottom:1px solid var(--line)}
.asm-picker-head b{font-size:13px;font-weight:600;white-space:nowrap}
.asm-picker-head span{margin-left:auto;font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.asm-picker-search{margin:8px 10px;height:30px;flex:none;padding:0 9px;border:1px solid var(--line-input);border-radius:8px;background:var(--card);color:var(--ink);font-size:12px;outline:none;transition:border-color .12s}
.asm-picker-search:hover{border-color:var(--line-input-hover)}
.asm-picker-search:focus{border-color:var(--accent);background:var(--card);box-shadow:0 0 0 2px var(--accent-soft)}
.asm-picker-search:focus{border-color:var(--accent)}
.asm-picker-list{flex:1;min-height:0;overflow:auto;padding:2px 6px 8px;display:flex;flex-direction:column;gap:2px}
.asm-picker-row{display:flex;align-items:center;gap:8px;padding:5px 6px;border:0;border-radius:6px;background:none;color:var(--ink);text-align:left;cursor:pointer}
.asm-picker-row:hover{background:var(--menu-hover)}
.asm-picker-thumb{width:48px;height:27px;flex:none;display:grid;place-items:center;overflow:hidden;border-radius:4px;background:var(--surface-2);color:var(--muted);font-size:11px}
.asm-picker-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.asm-picker-main{min-width:0;display:flex;flex-direction:column;gap:1px}
.asm-picker-main b{font-size:12px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.asm-picker-main small{font-size:11px;color:var(--muted)}
.asm-picker-now{font-style:normal;flex:none;font-size:11px;color:var(--accent-deep);background:var(--accent-soft);border:1px solid var(--accent-border);border-radius:3px;padding:0 4px;line-height:15px}
.asm-picker-empty{padding:26px 12px;text-align:center;font-size:12px;color:var(--muted);line-height:1.7}
.asm-picker-empty p{margin:0 0 8px}
.asm-picker-foot{flex:none;display:flex;align-items:center;gap:10px;padding:7px 12px;border-top:1px solid var(--line);font-size:11px;color:var(--muted);line-height:1.6}
.asm-picker-foot span{flex:1;min-width:0}
.asm-insp-empty{height:100%;display:grid;place-items:center;padding:24px;color:var(--muted);font-size:12px;text-align:center}
@media (max-width:1100px){
  .asm-insp{padding:10px 12px 16px}
}
</style>
