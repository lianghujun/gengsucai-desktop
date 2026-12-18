<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { api } from '../ipc'
import { notify } from '../store'
import type { AiEditBundle, AiTimelineBundle, AiTimelineClip, AiTimelineLane } from '../../../shared/ai'
import UiMenu from '../ui/UiMenu.vue'

const props = defineProps<{ projectId: number; outline: any; shotLabels: Map<number, string>; focusClipId?: number | null; editVersion?: number; rendered?: boolean; libraryActive?: boolean; edit?: AiEditBundle | null; activeOutlineId?: number | null; activeSegmentIndex?: number; selectedOverlayId?: string | null; activeFreeClipId?: string | null }>()
const emit = defineEmits<{
  (e: 'time', ms: number): void
  (e: 'playing', value: boolean): void
  (e: 'total', ms: number): void
  (e: 'select-shot', outlineId: number): void
  (e: 'select-segment', payload: { outlineId: number; segmentIndex: number; startMs: number }): void
  (e: 'shot-move', payload: { outlineId: number; startMs: number }): void
  (e: 'select-overlay', id: string): void
  (e: 'overlay-move', payload: { id: string; startMs: number; endMs: number; track?: number }): void
  (e: 'add-overlay', payload: { kind: 'video' | 'image' | 'text'; track: number }): void
  (e: 'skip-shot', direction: -1 | 1): void
  (e: 'open-library'): void
  (e: 'select-clip', payload: { clip: AiTimelineClip; mergeable: boolean } | null): void
  (e: 'range-select', payload: { outlineId: number; startMs: number; endMs: number }): void
  (e: 'range-clear'): void
  (e: 'free-clip-move', payload: { id: string; startMs: number }): void
  (e: 'free-clip-select', payload: { id: string }): void
  (e: 'free-clip-play', payload: { id: string }): void
  (e: 'duplicate-free-clip', payload: { id: string }): void
  (e: 'delete-free-clip', payload: { id: string }): void
  (e: 'duplicate-shot', payload: { outlineId: number }): void
  (e: 'remove-shot', payload: { outlineId: number }): void
  (e: 'set-seg-in', payload: { outlineId: number; atMs: number }): void
  (e: 'set-seg-out', payload: { outlineId: number; atMs: number }): void
  (e: 'merge-seg', payload: { outlineId: number; segmentIndex: number }): void
  (e: 'notice', text: string): void
  (e: 'split-shot', payload: { outlineId: number; atMs: number }): void
  (e: 'duplicate-overlay', payload: { id: string }): void
  (e: 'remove-overlay', payload: { id: string }): void
  (e: 'overlay-range', payload: { id: string; startMs: number; endMs: number }): void
  (e: 'overlay-range-clear'): void
  (e: 'preview-shot', payload: { outlineId: number }): void
  (e: 'preview-range', payload: { fromMs: number; toMs: number }): void
  (e: 'history'): void
  (e: 'native-linked', ids: number[]): void
}>()

const LANES: AiTimelineLane[] = ['dialogue', 'ambient', 'music', 'sfx']
const LANE_LABEL: Record<AiTimelineLane, string> = { dialogue: '台词', ambient: '背景', music: '音乐', sfx: '音效' }
const MASTER_MIN = -60
const MASTER_MAX = 12
const MIN_CLIP_MS = 150

const bundle = ref<AiTimelineBundle | null>(null)
const clips = ref<AiTimelineClip[]>([])
const masterGainDb = ref(0)
const loudnessNorm = ref(false)
const laneMuted = ref<Record<AiTimelineLane, boolean>>({ dialogue: false, ambient: false, music: false, sfx: false })
const undoLabels = ref<string[]>([])
const redoLabels = ref<string[]>([])

const pps = ref(50)
const MIN_PPS = 0.1
const MAX_PPS = 400
const playheadMs = ref(0)
const playing = ref(false)
const selectedId = ref<number | null>(null)
const snap = ref(true)
const context = ref<{ x: number; y: number } | null>(null)
const exporting = ref(false)
const tlScroll = ref<HTMLElement | null>(null)
const scrollbarH = ref(0)
const snapLeft = ref<number | null>(null)
const masterFill = ref(0)
const masterThumbBottom = ref(0)
const faderEl = ref<HTMLElement | null>(null)

const spans = computed(() => bundle.value?.spans || [])
const totalMs = computed(() => {
  let max = Math.max(1000, bundle.value?.durationMs || 1000)
  for (const clip of props.edit?.clips || []) max = Math.max(max, clip.startMs + Math.max(100, Number(clip.durationMs) || 0))
  for (const shot of props.edit?.shots || []) max = Math.max(max, shot.startMs + (Number(shot.durationMs) || 0))
  return max
})
const selected = computed(() => clips.value.find(clip => clip.id === selectedId.value) || null)
const linkedNativeIds = computed(() => clips.value
  .filter(clip => clip.sourceKind === 'native' && clip.anchorOutlineId != null && !clip.missing && !!clip.url)
  .map(clip => Number(clip.anchorOutlineId)))
watch(linkedNativeIds, ids => emit('native-linked', ids), { immediate: true })
function emitSelectedClip(): void {
  const clip = selected.value
  emit('select-clip', clip ? { clip: { ...clip }, mergeable: mergeable(clip) } : null)
}
watch(selected, emitSelectedClip, { deep: true })
const canSplit = computed(() => {
  const clip = selected.value
  if (!clip || clip.sourceKind === 'native') return false
  const end = clip.startMs + clipDuration(clip)
  return playheadMs.value > clip.startMs + 120 && playheadMs.value < end - 120
})
const currentShot = computed(() => shotAt(playheadMs.value))
const shotImages = computed<Map<number, string | null>>(() => {
  const map = new Map<number, string | null>()
  for (const shot of props.outline?.shots || []) map.set(Number(shot.outlineId), shot.firstUrl || null)
  return map
})
function shotLabel(span: { outlineId: number; title: string }, index: number): string {
  return props.shotLabels?.get(span.outlineId) || span.title || `镜头 ${index + 1}`
}

function shotAt(ms: number) {
  const list = spans.value
  if (!list.length) return null
  return list.find(span => ms >= span.startMs && ms < span.endMs) || list[list.length - 1]
}
watch(playheadMs, ms => emit('time', ms))
watch(playing, value => emit('playing', value))
watch(totalMs, ms => emit('total', ms), { immediate: true })

function fmt(ms: number): string {
  const total = Math.max(0, ms) / 1000
  const minutes = Math.floor(total / 60)
  const rest = (total % 60).toFixed(2).padStart(5, '0')
  return `${String(minutes).padStart(2, '0')}:${rest}`
}

function formatDb(value: number): string {
  return `${value > 0 ? '+' : ''}${value} dB`
}

function clipDuration(clip: AiTimelineClip): number {
  const rate = Math.max(0.25, Math.min(4, Number(clip.playbackRate) || 1))
  return Math.max(0, Math.round((clip.outMs - clip.inMs) / rate))
}

function crossesShot(clip: AiTimelineClip): boolean {
  const end = clip.startMs + clipDuration(clip)
  return spans.value.some(span => clip.startMs < span.startMs && end > span.startMs)
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function applyBundle(next: AiTimelineBundle): void {
  bundle.value = next
  clips.value = next.clips.map(clip => ({ ...clip }))
  masterGainDb.value = next.state.masterGainDb
  loudnessNorm.value = next.state.loudnessNorm
  laneMuted.value = { ...next.state.laneMuted }
  undoLabels.value = next.history.undo.map(item => item.label)
  redoLabels.value = next.history.redo.map(item => item.label)
  if (selectedId.value != null && !clips.value.some(clip => clip.id === selectedId.value)) selectedId.value = null
  const focus = props.focusClipId == null ? null : clips.value.find(clip => clip.id === props.focusClipId)
  if (focus) {
    selectedId.value = focus.id
    playheadMs.value = focus.startMs
  }
  void nextTick(() => { updateMasterDom(); void drawAll() })
}

let loadSeq = 0
async function load(): Promise<void> {
  const projectId = props.projectId
  const token = ++loadSeq
  try {
    const next = await api.timelineGet(projectId)
    if (token !== loadSeq || projectId !== props.projectId) return
    applyBundle(next)
    emit('time', playheadMs.value)
    emit('playing', playing.value)
  } catch (error: any) {
    if (token === loadSeq && projectId === props.projectId) {
      notify({ title: '声音时间线加载失败', message: String(error?.message || error), kind: 'error' })
    }
  }
}

async function mutate(promise: Promise<AiTimelineBundle>): Promise<void> {
  const projectId = props.projectId
  const token = ++loadSeq
  try {
    const next = await promise
    if (token !== loadSeq || projectId !== props.projectId) return
    applyBundle(next)
  } catch (error: any) {
    if (token !== loadSeq || projectId !== props.projectId) return
    notify({ title: '声音编辑失败', message: String(error?.message || error), kind: 'error' })
    await load()
  }
}

/* ---------------- audio buffers & playback ---------------- */
const audioBuffers = new Map<string, AudioBuffer | null>()
const bufferTasks = new Map<string, Promise<AudioBuffer | null>>()
let audioCtx: AudioContext | null = null
let masterNode: GainNode | null = null
const liveGains = new Map<number, GainNode>()
const liveSources: AudioBufferSourceNode[] = []
let playStartedAtCtx = 0
let playStartedMs = 0
let playRaf = 0

function ctx(): AudioContext {
  if (!audioCtx) {
    audioCtx = new AudioContext()
    masterNode = audioCtx.createGain()
    masterNode.connect(audioCtx.destination)
  }
  return audioCtx
}

function loadBuffer(clip: AiTimelineClip): Promise<AudioBuffer | null> {
  const key = clip.sourceRelPath
  if (!key || clip.missing || !clip.url) return Promise.resolve(null)
  if (audioBuffers.has(key)) return Promise.resolve(audioBuffers.get(key) ?? null)
  const existing = bufferTasks.get(key)
  if (existing) return existing
  const task = (async () => {
    try {
      const response = await fetch(clip.url!)
      if (!response.ok) throw new Error('读取失败')
      const data = await response.arrayBuffer()
      const buffer = await ctx().decodeAudioData(data)
      audioBuffers.set(key, buffer)
      return buffer
    } catch {
      audioBuffers.set(key, null)
      return null
    } finally {
      bufferTasks.delete(key)
    }
  })()
  bufferTasks.set(key, task)
  return task
}

function dbToGain(db: number): number {
  return Math.pow(10, db / 20)
}

function stopPlayback(): void {
  playing.value = false
  if (playRaf) cancelAnimationFrame(playRaf)
  playRaf = 0
  for (const source of liveSources) {
    try { source.stop() } catch {}
  }
  liveSources.length = 0
  liveGains.clear()
  updateMasterDom()
}

function scheduleClip(clip: AiTimelineClip, buffer: AudioBuffer, fromMs: number, startAt: number): void {
  if (laneMuted.value[clip.lane] || clip.muted) return
  const rate = Math.max(0.25, Math.min(4, Number(clip.playbackRate) || 1))
  const duration = clipDuration(clip)
  const end = clip.startMs + duration
  if (end <= fromMs) return
  const skip = Math.max(0, fromMs - clip.startMs)
  const sourceOffset = (clip.inMs + skip * rate) / 1000
  const playDuration = (duration - skip) / 1000
  if (playDuration <= 0.01) return
  const context = ctx()
  const source = context.createBufferSource()
  source.buffer = buffer
  if (Math.abs(rate - 1) > 0.001) source.playbackRate.value = rate
  const gain = context.createGain()
  const base = dbToGain(clip.gainDb)
  const when = startAt + Math.max(0, clip.startMs - fromMs) / 1000
  const localStart = skip / 1000
  const clipLocalDuration = duration / 1000
  gain.gain.setValueAtTime(base, when)
  if (clip.fadeInMs > 0) {
    const fadeIn = Math.min(clip.fadeInMs, duration) / 1000
    if (localStart < fadeIn) {
      gain.gain.setValueAtTime(base * (localStart / fadeIn), when)
      gain.gain.linearRampToValueAtTime(base, when + (fadeIn - localStart))
    }
  }
  if (clip.fadeOutMs > 0) {
    const fadeOut = Math.min(clip.fadeOutMs, duration) / 1000
    const fadeStart = clipLocalDuration - fadeOut
    if (localStart < fadeStart) {
      gain.gain.setValueAtTime(base, when + (fadeStart - localStart))
      gain.gain.linearRampToValueAtTime(0, when + (clipLocalDuration - localStart))
    } else {
      gain.gain.setValueAtTime(base * Math.max(0, (clipLocalDuration - localStart) / fadeOut), when)
      gain.gain.linearRampToValueAtTime(0, when + (clipLocalDuration - localStart))
    }
  }
  source.connect(gain)
  const points = clip.automation || []
  if (points.length) {
    const auto = context.createGain()
    const valueAt = (tMs: number): number => {
      if (!points.length) return 1
      if (tMs <= points[0].tMs) return dbToGain(points[0].gainDb)
      for (let index = 1; index < points.length; index += 1) {
        const prev = points[index - 1]
        const next = points[index]
        if (tMs <= next.tMs) {
          const span = next.tMs - prev.tMs
          const db = span <= 0 ? next.gainDb : prev.gainDb + (next.gainDb - prev.gainDb) * ((tMs - prev.tMs) / span)
          return dbToGain(db)
        }
      }
      return dbToGain(points[points.length - 1].gainDb)
    }
    auto.gain.setValueAtTime(valueAt(skip), when)
    for (const point of points) {
      if (point.tMs <= skip || point.tMs >= duration) continue
      auto.gain.linearRampToValueAtTime(dbToGain(point.gainDb), when + (point.tMs - skip) / 1000)
    }
    gain.connect(auto)
    auto.connect(masterNode!)
  } else {
    gain.connect(masterNode!)
  }
  source.start(when, sourceOffset, Math.min(Math.max(0.01, buffer.duration - sourceOffset), Math.max(0.01, playDuration * rate)))
  liveSources.push(source)
  liveGains.set(clip.id, gain)
}

async function startPlayback(): Promise<void> {
  stopPlayback()
  const context = ctx()
  await context.resume()
  masterNode!.gain.value = dbToGain(masterGainDb.value)
  const from = playheadMs.value >= totalMs.value ? 0 : playheadMs.value
  const startAt = context.currentTime + 0.05
  const buffers = await Promise.all(clips.value.map(clip => loadBuffer(clip)))
  for (const [index, clip] of clips.value.entries()) {
    const buffer = buffers[index]
    if (buffer) scheduleClip(clip, buffer, from, startAt)
  }
  playStartedAtCtx = startAt
  playStartedMs = from
  playing.value = true
  const tick = () => {
    if (!playing.value) return
    const elapsed = (context.currentTime - playStartedAtCtx) * 1000
    playheadMs.value = clamp(playStartedMs + Math.max(0, elapsed), 0, totalMs.value)
    scrollPlayheadIntoView()
    if (playheadMs.value >= totalMs.value) {
      playheadMs.value = totalMs.value
      stopPlayback()
      return
    }
    playRaf = requestAnimationFrame(tick)
  }
  playRaf = requestAnimationFrame(tick)
}

function togglePlay(): void {
  if (playing.value) {
    stopPlayback()
    return
  }
  void startPlayback()
}

function seekStart(): void {
  if (playing.value) stopPlayback()
  playheadMs.value = 0
  scrollPlayheadIntoView()
}

function seekEnd(): void {
  if (playing.value) stopPlayback()
  playheadMs.value = totalMs.value
  scrollPlayheadIntoView()
}

/* ---------------- waveforms ---------------- */
const canvasEls = new Map<number, HTMLCanvasElement>()
const THEME_COLORS: Record<AiTimelineLane, string> = {
  dialogue: 'var(--accent)', ambient: 'var(--info)', music: 'var(--warning)', sfx: 'var(--success)'
}
function setCanvas(id: number, el: unknown): void {
  const canvas = el instanceof HTMLCanvasElement ? el : null
  if (canvas) {
    canvasEls.set(id, canvas)
    return
  }
  const existing = canvasEls.get(id)
  if (existing?.isConnected) return
  canvasEls.delete(id)
}

async function drawClip(canvas: HTMLCanvasElement, clip: AiTimelineClip): Promise<void> {
  const rect = canvas.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  const ratio = window.devicePixelRatio || 1
  const width = Math.max(2, Math.round(rect.width))
  const height = Math.max(2, Math.round(rect.height))
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  const ctx2d = canvas.getContext('2d')
  if (!ctx2d) return
  ctx2d.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx2d.clearRect(0, 0, width, height)
  const style = getComputedStyle(canvas)
  ctx2d.strokeStyle = style.color || '#888'
  ctx2d.lineWidth = 1
  const buffer = await loadBuffer(clip)
  ctx2d.beginPath()
  if (!buffer) {
    ctx2d.globalAlpha = 0.35
    ctx2d.moveTo(0, height / 2 + 0.5)
    ctx2d.lineTo(width, height / 2 + 0.5)
    ctx2d.stroke()
    ctx2d.globalAlpha = 1
    return
  }
  const channel = buffer.getChannelData(0)
  const from = clamp(Math.floor((clip.inMs / 1000) * buffer.sampleRate), 0, channel.length - 1)
  const to = clamp(Math.floor((clip.outMs / 1000) * buffer.sampleRate), from + 1, channel.length)
  const columns = Math.max(1, Math.floor(width / 2))
  const peaks: number[] = []
  let maxPeak = 0
  for (let i = 0; i < columns; i += 1) {
    const startSample = from + Math.floor(((to - from) * i) / columns)
    const endSample = from + Math.floor(((to - from) * (i + 1)) / columns)
    const step = Math.max(1, Math.floor((endSample - startSample) / 24))
    let peak = 0
    for (let j = startSample; j < endSample; j += step) {
      const value = Math.abs(channel[j] || 0)
      if (value > peak) peak = value
    }
    peaks.push(peak)
    if (peak > maxPeak) maxPeak = peak
  }
  const boost = maxPeak > 0.002 ? Math.min(12, 0.92 / maxPeak) : 1
  for (let i = 0; i < peaks.length; i += 1) {
    const amp = Math.min(1, peaks[i] * boost) * height * 0.44
    const x = i * 2 + 0.5
    ctx2d.moveTo(x, height / 2 - amp)
    ctx2d.lineTo(x, height / 2 + amp)
  }
  ctx2d.stroke()
}

let drawToken = 0
async function drawAll(): Promise<void> {
  const token = ++drawToken
  for (const clip of clips.value) {
    const canvas = canvasEls.get(clip.id)
    if (!canvas) continue
    await drawClip(canvas, clip)
    if (token !== drawToken) return
  }
}

let themeObserver: MutationObserver | null = null
let offAgentEvents: (() => void) | null = null
let scrollObserver: ResizeObserver | null = null
function measureScrollbar(): void {
  const el = tlScroll.value
  scrollbarH.value = el ? Math.max(0, el.offsetHeight - el.clientHeight) : 0
}
onMounted(() => {
  void load()
  void nextTick(measureScrollbar)
  void nextTick(scheduleStrips)
  scrollObserver = new ResizeObserver(measureScrollbar)
  if (tlScroll.value) scrollObserver.observe(tlScroll.value)
  offAgentEvents = api.onAgentEvent?.((event: any) => {
    if (event?.projectId !== props.projectId) return
    if (!['tool_result', 'project_changed', 'done'].includes(event.type)) return
    if (dragState || playing.value) return
    refreshQuiet()
  }) || null
  window.addEventListener('timeline:refresh', onTimelineRefresh)
  window.addEventListener('mix:locate-shot', onLocateShot as EventListener)
  themeObserver = new MutationObserver(() => { void nextTick(() => drawAll()) })
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
})

onUnmounted(() => {
  stopPlayback()
  scrollObserver?.disconnect()
  if (stripTimer) window.clearTimeout(stripTimer)
  stripTimer = 0
  if (audioCtx) {
    void audioCtx.close().catch(() => {})
    audioCtx = null
    masterNode = null
  }
  audioBuffers.clear()
  bufferTasks.clear()
  offAgentEvents?.()
  window.removeEventListener('timeline:refresh', onTimelineRefresh)
  window.removeEventListener('mix:locate-shot', onLocateShot as EventListener)
  themeObserver?.disconnect()
  themeObserver = null
  audioBuffers.clear()
})

watch(pps, () => { void nextTick(() => drawAll()) })
watch(() => props.projectId, () => { selectedId.value = null; void load() })
watch(() => props.focusClipId, id => { if (id) locateClip(id) })
watch(() => props.editVersion, () => scheduleStripsSoon())
const structureSignature = computed(() => {
  const nodes = (props.outline?.nodes || []).map((node: any) => `${node.id}:${node.parentId ?? 0}:${node.kind}:${node.sort}`).join(',')
  const durations = (props.outline?.shots || []).map((shot: any) => `${shot.outlineId}:${shot.durationMs}`).join(',')
  return `${props.editVersion || 0}|${nodes}|${durations}`
})
function refreshQuiet(): void {
  if (dragState || playing.value) return
  const projectId = props.projectId
  const token = ++loadSeq
  void api.timelineGet(projectId)
    .then(next => {
      if (token !== loadSeq || projectId !== props.projectId) return
      applyBundle(next)
    })
    .catch(() => {})
}
watch(structureSignature, refreshQuiet)
function onTimelineRefresh(): void { refreshQuiet() }
function onLocateShot(event: Event): void {
  const detail = (event as CustomEvent).detail || {}
  locateShot(Number(detail.outlineId))
}

function locateShot(outlineId: number): void {
  const span = spans.value.find(item => item.outlineId === Number(outlineId))
  if (!span) return
  if (playing.value) stopPlayback()
  playheadMs.value = span.startMs
  scrollPlayheadIntoView()
}

function seekTo(ms: number): void {
  if (playing.value) stopPlayback()
  playheadMs.value = clamp(Math.round(ms), 0, totalMs.value)
  scrollPlayheadIntoView()
}

function playFrom(ms?: number): void {
  if (ms != null) seekTo(ms)
  if (!playing.value) void startPlayback()
}

function dismissOverlay(): boolean {
  if (context.value) {
    closeContext()
    return true
  }
  return false
}

function clearClipSelection(): void {
  selectedId.value = null
}

defineExpose({
  togglePlay,
  playFrom,
  pause: stopPlayback,
  seekTo,
  locateShot,
  locateClip,
  dismissOverlay,
  clearClipSelection,
  clearRange,
  refresh: load
})

/* ---------------- timeline layout ---------------- */
function leftOf(ms: number): number {
  return (ms / 1000) * pps.value
}
function widthOf(ms: number): number {
  return Math.max(pps.value < 12 ? 4 : 18, (ms / 1000) * pps.value)
}
function tickLabel(ms: number, step: number): string {
  const total = Math.max(0, ms) / 1000
  const minutes = Math.floor(total / 60)
  if (step < 1000) {
    const seconds = total - minutes * 60
    return `${minutes}:${seconds.toFixed(1).padStart(4, '0')}`
  }
  return `${minutes}:${String(Math.floor(total % 60)).padStart(2, '0')}`
}
const TICK_STEPS = [100, 200, 250, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 900000, 1800000, 3600000]
const ticks = computed(() => {
  const list: { ms: number; major: boolean; label: string }[] = []
  const step = TICK_STEPS.find(item => (item / 1000) * pps.value >= 72) || TICK_STEPS[TICK_STEPS.length - 1]
  const spacing = (step / 1000) * pps.value
  const sub = spacing >= 300 ? 4 : spacing >= 140 ? 2 : 1
  for (let ms = 0; ms <= totalMs.value; ms += step) {
    list.push({ ms, major: true, label: tickLabel(ms, step) })
    for (let k = 1; k < sub; k += 1) list.push({ ms: ms + (step * k) / sub, major: false, label: '' })
  }
  return list
})
const contentWidth = computed(() => Math.max(1, leftOf(totalMs.value) + 24))

function automationLine(clip: AiTimelineClip): string {
  const duration = Math.max(1, clipDuration(clip))
  const points = clip.automation || []
  const y = (db: number) => Math.max(2, Math.min(98, 100 - ((db + 24) / 36) * 100)).toFixed(1)
  const list: string[] = [`0,${y(points.length ? points[0].gainDb : 0)}`]
  for (const point of points) list.push(`${((point.tMs / duration) * 100).toFixed(2)},${y(point.gainDb)}`)
  list.push(`100,${y(points.length ? points[points.length - 1].gainDb : 0)}`)
  return list.join(' ')
}

function cutMarks(clip: AiTimelineClip): number[] {
  const duration = clipDuration(clip)
  if (!duration) return []
  return spans.value
    .filter(span => span.startMs > clip.startMs && span.startMs < clip.startMs + duration)
    .map(span => ((span.startMs - clip.startMs) / duration) * 100)
}

const editShots = computed(() => new Map((props.edit?.shots || []).map(shot => [Number(shot.outlineId), shot])))
function segmentDurationMs(segment: any): number {
  const speed = Math.max(0.25, Math.min(4, Number(segment?.effects?.speed) || 1))
  return Math.max(0, Math.round((Number(segment?.outMs) - Number(segment?.inMs)) / speed))
}
function shotBlocks() {
  if (props.edit?.shots?.length) {
    return props.edit.shots.map((view, index) => {
      const outlineId = Number(view.outlineId)
      let cursor = Math.max(0, Number(view.startMs) || 0)
      const start = cursor
      const segments: { index: number; startMs: number; endMs: number; durationMs: number; title: string }[] = []
      for (const [segIndex, segment] of (view.segments || []).entries()) {
        const duration = segmentDurationMs(segment)
        segments.push({ index: segIndex, startMs: cursor, endMs: cursor + duration, durationMs: duration, title: `第 ${segIndex + 1} 段` })
        cursor += duration
      }
      return {
        id: outlineId,
        startMs: start,
        endMs: cursor,
        label: props.shotLabels?.get(outlineId) || view.title || `镜头 ${index + 1}`,
        img: shotImages.value.get(outlineId) || null,
        segments
      }
    })
  }
  return spans.value.map((span, index) => {
    const view = editShots.value.get(Number(span.outlineId))
    const segments: { index: number; startMs: number; endMs: number; durationMs: number; title: string }[] = []
    if (view?.segments?.length) {
      let cursor = span.startMs
      for (const [segIndex, segment] of view.segments.entries()) {
        const duration = segmentDurationMs(segment)
        segments.push({ index: segIndex, startMs: cursor, endMs: cursor + duration, durationMs: duration, title: `第 ${segIndex + 1} 段` })
        cursor += duration
      }
    } else {
      segments.push({ index: 0, startMs: span.startMs, endMs: span.endMs, durationMs: span.endMs - span.startMs, title: '整段' })
    }
    return {
      id: span.outlineId,
      startMs: span.startMs,
      endMs: span.endMs,
      label: shotLabel(span, index),
      img: shotImages.value.get(span.outlineId) || null,
      segments
    }
  })
}
function segmentStyle(block: { startMs: number; endMs: number }, segment: { startMs: number; endMs: number }) {
  const width = Math.max(1, block.endMs - block.startMs)
  return {
    left: `${((segment.startMs - block.startMs) / width) * 100}%`,
    width: `${((segment.endMs - segment.startMs) / width) * 100}%`
  }
}
const overlayMenu = [
  { key: 'video', label: '视频层…' },
  { key: 'image', label: '图片层…' },
  { key: 'text', label: '文字层' }
]
const strips = reactive(new Map<number, string[]>())
const clipStrips = reactive(new Map<string, string[]>())
const queuedClipStrips = new Set<string>()
const clipStripRetries = new Map<string, number>()
function clipStripFrames(clip: { id: string }): string[] {
  return clipStrips.get(clip.id) || []
}
function requestClipStrip(clip: { id: string }): void {
  if (clipStrips.has(clip.id) || queuedClipStrips.has(clip.id)) return
  queuedClipStrips.add(clip.id)
  api.aiEditStripClipFrames(props.projectId, clip.id)
    .then((result: { sig: string; urls: string[] } | null) => {
      if (result?.urls?.length) clipStrips.set(clip.id, result.urls)
      else {
        const tries = clipStripRetries.get(clip.id) || 0
        if (tries < 2) {
          clipStripRetries.set(clip.id, tries + 1)
          window.setTimeout(() => requestClipStrip(clip), 2500 * (tries + 1))
        }
      }
    })
    .catch(() => {
      const tries = clipStripRetries.get(clip.id) || 0
      if (tries < 2) {
        clipStripRetries.set(clip.id, tries + 1)
        window.setTimeout(() => requestClipStrip(clip), 2500 * (tries + 1))
      }
    })
    .finally(() => queuedClipStrips.delete(clip.id))
}
const queuedStrips = new Set<string>()
const stripQueue: { outlineId: number; gen: number }[] = []
let stripBusy = 0
let stripGen = 0
let stripTimer = 0
const STRIP_CONCURRENCY = 3
function stripFrames(block: { id: number }): string[] {
  return strips.get(block.id) || []
}
const stripRetries = new Map<number, number>()
function requestStrip(outlineId: number, gen: number): void {
  const key = `${outlineId}:${gen}`
  if (queuedStrips.has(key)) return
  queuedStrips.add(key)
  stripQueue.push({ outlineId, gen })
  pumpStrips()
}
function retryStrip(outlineId: number): void {
  const tries = stripRetries.get(outlineId) || 0
  if (tries >= 2) return
  stripRetries.set(outlineId, tries + 1)
  window.setTimeout(() => { requestStrip(outlineId, stripGen) }, 2500 * (tries + 1))
}
function pumpStrips(): void {
  while (stripBusy < STRIP_CONCURRENCY && stripQueue.length) {
    const task = stripQueue.shift()!
    stripBusy++
    api.aiEditStripFrames(props.projectId, task.outlineId)
      .then((result: { sig: string; urls: string[] } | null) => {
        if (result?.urls?.length) strips.set(task.outlineId, result.urls)
        else if (task.gen === stripGen) retryStrip(task.outlineId)
      })
      .catch(() => { if (task.gen === stripGen) retryStrip(task.outlineId) })
      .finally(() => {
        stripBusy--
        queuedStrips.delete(`${task.outlineId}:${task.gen}`)
        pumpStrips()
      })
  }
}
function scheduleStrips(): void {
  stripGen++
  const gen = stripGen
  for (const block of shotBlocks()) requestStrip(block.id, gen)
  for (const clip of freeClips.value) requestClipStrip(clip)
}
function scheduleStripsSoon(): void {
  if (stripTimer) window.clearTimeout(stripTimer)
  stripTimer = window.setTimeout(() => { stripTimer = 0; scheduleStrips() }, 600)
}
function addOverlayFromMenu(kind: string, track: number): void {
  emit('add-overlay', { kind: kind === 'video' ? 'video' : kind === 'image' ? 'image' : 'text', track })
}
function onSegmentClick(event: MouseEvent, block: { id: number }, segment: { index: number; startMs: number; endMs: number }): void {
  event.stopPropagation()
  if (shotJustDragged.value) {
    shotJustDragged.value = false
    return
  }
  if (playing.value) stopPlayback()
  selectedId.value = null
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const ratio = rect.width > 0 ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) : 0
  playheadMs.value = segment.startMs + ratio * (segment.endMs - segment.startMs)
  scrollPlayheadIntoView()
  emit('select-segment', { outlineId: block.id, segmentIndex: segment.index, startMs: playheadMs.value })
}
const shotDrag = ref<{ outlineId: number; startMs: number; endMs: number; deltaMs: number; snapped: boolean } | null>(null)
const shotJustDragged = ref(false)
const rangeSel = ref<{ outlineId: number; startMs: number; endMs: number } | null>(null)
function timeAtClientX(clientX: number): number {
  const scroll = tlScroll.value
  if (!scroll) return 0
  const rect = scroll.getBoundingClientRect()
  const x = clientX - rect.left + scroll.scrollLeft
  return Math.max(0, (x / Math.max(1, pps.value)) * 1000)
}
function startRangeSelect(event: PointerEvent): void {
  const start = timeAtClientX(event.clientX)
  const block = shotBlocks().find(item => start >= shotTimes(item).startMs && start <= shotTimes(item).endMs)
  if (!block) return
  event.preventDefault()
  const minMs = shotTimes(block).startMs
  const maxMs = shotTimes(block).endMs
  const anchor = Math.max(minMs, Math.min(maxMs, start))
  rangeSel.value = { outlineId: block.id, startMs: anchor, endMs: anchor }
  selectedId.value = null
  const move = (moveEvent: PointerEvent) => {
    const t = Math.max(minMs, Math.min(maxMs, timeAtClientX(moveEvent.clientX)))
    rangeSel.value = { outlineId: block.id, startMs: Math.min(anchor, t), endMs: Math.max(anchor, t) }
  }
  const up = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    const sel = rangeSel.value
    if (!sel || sel.endMs - sel.startMs < 100) {
      rangeSel.value = null
      emit('range-clear')
      return
    }
    shotJustDragged.value = true
    emit('range-select', { ...sel })
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up, { once: true })
}
function startRangeAdjust(event: PointerEvent): void {
  const sel = rangeSel.value
  if (!sel || event.button !== 0) return
  if (event.shiftKey) return
  event.preventDefault()
  event.stopPropagation()
  const block = shotBlocks().find(item => item.id === sel.outlineId)
  if (!block) return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const offsetX = event.clientX - rect.left
  const edge = offsetX <= 10 ? 'start' : offsetX >= rect.width - 10 ? 'end' : null
  if (!edge) return
  const times = shotTimes(block)
  const startX = event.clientX
  const origin = { startMs: sel.startMs, endMs: sel.endMs }
  const MIN_SPAN = 100
  let moved = false
  const move = (moveEvent: PointerEvent) => {
    const delta = ((moveEvent.clientX - startX) / Math.max(1, pps.value)) * 1000
    if (!moved && Math.abs(delta) < 20) return
    moved = true
    const startMs = Number(origin.startMs)
    const endMs = Number(origin.endMs)
    rangeSel.value = edge === 'start'
      ? { outlineId: sel.outlineId, startMs: Math.max(times.startMs, Math.min(endMs - MIN_SPAN, startMs + delta)), endMs }
      : { outlineId: sel.outlineId, startMs, endMs: Math.min(times.endMs, Math.max(startMs + MIN_SPAN, endMs + delta)) }
    emit('range-select', { ...rangeSel.value })
  }
  const up = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    if (moved) shotJustDragged.value = true
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up, { once: true })
}
function clearRange(): void {
  rangeSel.value = null
}
function onLaneBackgroundDown(event: PointerEvent): void {
  if (event.shiftKey) {
    startRangeSelect(event)
    return
  }
  if (playing.value) stopPlayback()
  selectedId.value = null
  if (rangeSel.value) {
    rangeSel.value = null
    emit('range-clear')
  }
}
function rangeSelStyle(block: { id: number; startMs: number; endMs: number }): Record<string, string> | null {
  const sel = rangeSel.value
  if (!sel || sel.outlineId !== block.id) return null
  const times = shotTimes(block)
  const left = leftOf(sel.startMs) - leftOf(times.startMs)
  const width = leftOf(sel.endMs) - leftOf(sel.startMs)
  return { left: `${Math.max(0, left)}px`, width: `${Math.max(2, width)}px` }
}
function shotTimes(block: { id: number; startMs: number; endMs: number }): { startMs: number; endMs: number } {
  const drag = shotDrag.value
  if (!drag || drag.outlineId !== block.id) return { startMs: block.startMs, endMs: block.endMs }
  const span = block.endMs - block.startMs
  const startMs = Math.max(0, block.startMs + drag.deltaMs)
  return { startMs, endMs: startMs + span }
}

/* ---------------- 独立帧段 ---------------- */
const freeClips = computed(() => props.edit?.clips || [])
const freeDrag = ref<{ id: string; baseStart: number; deltaMs: number; snapped: boolean } | null>(null)
const freeJustDragged = ref(false)
function freeLeafStart(clip: { id: string; startMs: number; durationMs: number }): number {
  const drag = freeDrag.value
  if (!drag || drag.id !== clip.id) return clip.startMs
  return clampFreeStart(clip.startMs + drag.deltaMs, Math.max(100, Number(clip.durationMs) || 0), clip.id)
}
function freeBlockStyle(clip: { id: string; startMs: number; durationMs: number }) {
  const dur = Math.max(100, Number(clip.durationMs) || 0)
  const start = freeLeafStart(clip)
  return videoBlockStyle(start, start + dur)
}
function clipObstacles(selfId: string): { s: number; e: number }[] {
  const list = shotBlocks().map(block => ({ s: block.startMs, e: block.endMs }))
  for (const clip of freeClips.value) {
    if (clip.id === selfId) continue
    list.push({ s: clip.startMs, e: clip.startMs + Math.max(100, Number(clip.durationMs) || 0) })
  }
  return list
}
function clampFreeStart(desired: number, dur: number, selfId: string): number {
  const list = clipObstacles(selfId).filter(span => span.e > span.s).sort((a, b) => a.s - b.s)
  let start = Math.max(0, Math.round(desired))
  for (let guard = 0; guard < 32; guard++) {
    const hit = list.find(span => start < span.e && start + dur > span.s)
    if (!hit) break
    const useRight = start + dur / 2 >= (hit.s + hit.e) / 2
    start = useRight ? hit.e : hit.s - dur
    if (start < 0) start = hit.e
  }
  return Math.max(0, Math.round(start))
}
function startFreeClipDrag(event: PointerEvent, clip: { id: string; startMs: number; durationMs: number }): void {
  if (event.button !== 0) return
  if (context.value) closeContext()
  const startX = event.clientX
  let moved = false
  freeDrag.value = { id: clip.id, baseStart: clip.startMs, deltaMs: 0, snapped: false }
  const move = (moveEvent: PointerEvent) => {
    if (!freeDrag.value) return
    if (!moved && Math.abs(moveEvent.clientX - startX) < 4) return
    moved = true
    let deltaMs = ((moveEvent.clientX - startX) / Math.max(1, pps.value)) * 1000
    let snapped = false
    if (snap.value) {
      const dur = Math.max(100, Number(clip.durationMs) || 0)
      const desiredStart = clip.startMs + deltaMs
      const desiredEnd = desiredStart + dur
      const startSnap = snapValue(desiredStart, { freeClipId: clip.id })
      const startAdj = startSnap - desiredStart
      const endSnap = snapValue(desiredEnd, { freeClipId: clip.id })
      const endAdj = endSnap - desiredEnd
      if (Math.abs(startAdj) <= Math.abs(endAdj)) {
        deltaMs += startAdj
        snapped = startAdj !== 0
        if (snapped) snapLeft.value = leftOf(startSnap)
      } else {
        deltaMs += endAdj
        snapped = endAdj !== 0
      }
    } else snapLeft.value = null
    freeDrag.value = { ...freeDrag.value, deltaMs, snapped }
  }
  const up = () => {
    document.removeEventListener('pointermove', move)
    document.removeEventListener('pointerup', up)
    snapLeft.value = null
    const drag = freeDrag.value
    freeDrag.value = null
    if (!drag || !moved) return
    const startMs = clampFreeStart(drag.baseStart + drag.deltaMs, Math.max(100, Number(clip.durationMs) || 0), clip.id)
    if (startMs === drag.baseStart) return
    if (!drag.snapped && Math.abs(startMs - drag.baseStart) < 20) return
    freeJustDragged.value = true
    emit('free-clip-move', { id: drag.id, startMs })
  }
  document.addEventListener('pointermove', move)
  document.addEventListener('pointerup', up)
}
function onFreeClipClick(event: MouseEvent, clip: { id: string; startMs: number; durationMs: number }): void {
  if (freeJustDragged.value) {
    freeJustDragged.value = false
    return
  }
  if (playing.value) stopPlayback()
  selectedId.value = null
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const ratio = rect.width > 0 ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) : 0
  playheadMs.value = clip.startMs + ratio * Math.max(1, Number(clip.durationMs) || 0)
  scrollPlayheadIntoView()
  emit('free-clip-select', { id: clip.id })
}
function onFreeClipDblclick(clip: { id: string }): void {
  emit('free-clip-play', { id: clip.id })
}
function startShotDrag(event: PointerEvent, block: { id: number; startMs: number; endMs: number }): void {
  if (event.button !== 0) return
  if (context.value) closeContext()
  if (event.shiftKey) {
    startRangeSelect(event)
    return
  }
  selectedId.value = null
  if (rangeSel.value) {
    rangeSel.value = null
    emit('range-clear')
  }
  const startX = event.clientX
  let moved = false
  shotDrag.value = { outlineId: block.id, startMs: block.startMs, endMs: block.endMs, deltaMs: 0, snapped: false }
  const move = (moveEvent: PointerEvent) => {
    if (!shotDrag.value) return
    if (!moved && Math.abs(moveEvent.clientX - startX) < 5) return
    moved = true
    let deltaMs = ((moveEvent.clientX - startX) / Math.max(1, pps.value)) * 1000
    let snapped = false
    if (snap.value) {
      const start = Math.max(0, shotDrag.value.startMs + deltaMs)
      const target = snapValue(start, { outlineId: block.id })
      deltaMs += target - start
      snapped = target !== start
    } else snapLeft.value = null
    shotDrag.value = { ...shotDrag.value, deltaMs, snapped }
  }
  const up = () => {
    document.removeEventListener('pointermove', move)
    document.removeEventListener('pointerup', up)
    snapLeft.value = null
    const drag = shotDrag.value
    shotDrag.value = null
    if (!drag || !moved) return
    const raw = drag.startMs + drag.deltaMs
    const startMs = drag.snapped ? Math.round(raw) : Math.max(0, Math.round(raw / 100) * 100)
    if (!drag.snapped && Math.abs(startMs - drag.startMs) < 50) return
    shotJustDragged.value = true
    emit('shot-move', { outlineId: drag.outlineId, startMs })
  }
  document.addEventListener('pointermove', move)
  document.addEventListener('pointerup', up)
}
function onOverlayClick(overlay: { id: string; startMs: number }): void {
  if (overlayJustDragged.value) {
    overlayJustDragged.value = false
    return
  }
  if (playing.value) stopPlayback()
  selectedId.value = null
  if (ovRange.value) {
    ovRange.value = null
    emit('overlay-range-clear')
  }
  playheadMs.value = overlay.startMs
  scrollPlayheadIntoView()
  emit('select-overlay', overlay.id)
}

function overlayLabel(overlay: any): string {
  if (overlay.kind === 'text') return String(overlay.text || '').trim().slice(0, 12) || '文字层'
  return overlay.kind === 'image' ? '图片层' : '视频层'
}
function overlayLane(track: number): any[] {
  return (props.edit?.overlays || []).filter((overlay: any) => (Number(overlay.track) || 1) === track)
}
const overlayDrag = ref<{ id: string; baseStart: number; baseEnd: number; baseTrack: number; track: number; laneRects: { top: number; bottom: number; track: number }[]; mode: 'move' | 'start' | 'end'; deltaMs: number; dropped?: boolean; finalStart?: number; finalEnd?: number } | null>(null)
let overlaySettleTimer = 0
watch(() => props.edit?.overlays, (list: any[] | undefined) => {
  const drag = overlayDrag.value
  if (!drag?.dropped || drag.finalStart == null || drag.finalEnd == null) return
  const target = (list || []).find((overlay: any) => overlay.id === drag.id)
  if (!target || Math.round(Number(target.startMs)) !== drag.finalStart || Math.round(Number(target.endMs)) !== drag.finalEnd || (Number(target.track) || 1) !== drag.track) return
  overlayDrag.value = null
  if (overlaySettleTimer) {
    window.clearTimeout(overlaySettleTimer)
    overlaySettleTimer = 0
  }
})
const overlayJustDragged = ref(false)
function overlayTimes(overlay: { id: string; startMs: number; endMs: number }): { startMs: number; endMs: number } {
  const drag = overlayDrag.value
  if (!drag || drag.id !== overlay.id) return { startMs: overlay.startMs, endMs: overlay.endMs }
  const total = Math.max(1000, totalMs.value)
  const min = 300
  if (drag.mode === 'move') {
    const span = drag.baseEnd - drag.baseStart
    const startMs = Math.max(0, Math.min(total - span, drag.baseStart + drag.deltaMs))
    return { startMs, endMs: startMs + span }
  }
  if (drag.mode === 'start') {
    return { startMs: Math.max(0, Math.min(drag.baseEnd - min, drag.baseStart + drag.deltaMs)), endMs: drag.baseEnd }
  }
  return { startMs: drag.baseStart, endMs: Math.max(drag.baseStart + min, Math.min(total, drag.baseEnd + drag.deltaMs)) }
}
function overlayDisplayTrack(overlay: { id: string; track: number }): number {
  const drag = overlayDrag.value
  return drag && drag.id === overlay.id ? drag.track : Number(overlay.track) || 1
}
function overlayBlockStyle(overlay: { id: string; startMs: number; endMs: number; track: number }) {
  const times = overlayTimes(overlay)
  const drag = overlayDrag.value?.id === overlay.id ? overlayDrag.value : null
  const shift = drag && drag.track !== drag.baseTrack && drag.laneRects[drag.track - 1] && drag.laneRects[drag.baseTrack - 1]
    ? drag.laneRects[drag.track - 1].top - drag.laneRects[drag.baseTrack - 1].top
    : 0
  return {
    left: `${leftOf(times.startMs)}px`,
    width: `${widthOf(times.endMs - times.startMs)}px`,
    top: '5px',
    ...(drag ? { zIndex: '6' } : {}),
    ...(shift ? { transform: `translateY(${shift}px)` } : {})
  }
}
function beginOverlayDrag(event: PointerEvent, overlay: { id: string; startMs: number; endMs: number; track: number }, mode: 'move' | 'start' | 'end'): void {
  if (event.button !== 0) return
  if (context.value) closeContext()
  const startX = event.clientX
  const startY = event.clientY
  const baseTrack = Number(overlay.track) || 1
  const laneRects = mode === 'move'
    ? Array.from(document.querySelectorAll<HTMLElement>('.tl-scroll .lane.overlay')).map((el, index) => {
        const rect = el.getBoundingClientRect()
        return { top: rect.top, bottom: rect.bottom, track: index + 1 }
      })
    : []
  let moved = false
  overlayDrag.value = { id: overlay.id, baseStart: overlay.startMs, baseEnd: overlay.endMs, baseTrack, track: baseTrack, laneRects, mode, deltaMs: 0 }
  const move = (moveEvent: PointerEvent) => {
    if (!overlayDrag.value) return
    const dy = moveEvent.clientY - startY
    if (!moved && Math.abs(moveEvent.clientX - startX) < 3 && Math.abs(dy) < 3) return
    moved = true
    let deltaMs = ((moveEvent.clientX - startX) / Math.max(1, pps.value)) * 1000
    if (snap.value) {
      const total = Math.max(1000, totalMs.value)
      const min = 300
      if (mode === 'move') {
        const span = overlay.endMs - overlay.startMs
        const start = Math.max(0, Math.min(total - span, overlay.startMs + deltaMs))
        deltaMs += snapValue(start, { overlayId: overlay.id }) - start
      } else if (mode === 'start') {
        const start = Math.max(0, Math.min(overlay.endMs - min, overlay.startMs + deltaMs))
        deltaMs += snapValue(start, { overlayId: overlay.id }) - start
      } else {
        const end = Math.max(overlay.startMs + min, Math.min(total, overlay.endMs + deltaMs))
        deltaMs += snapValue(end, { overlayId: overlay.id }) - end
      }
    } else snapLeft.value = null
    let track = overlayDrag.value.track
    if (mode === 'move' && Math.abs(dy) > 14 && laneRects.length) {
      const hit = laneRects.find(row => moveEvent.clientY >= row.top && moveEvent.clientY < row.bottom)
        || laneRects.reduce((best, row) =>
          Math.abs((row.top + row.bottom) / 2 - moveEvent.clientY) < Math.abs((best.top + best.bottom) / 2 - moveEvent.clientY) ? row : best)
      track = hit.track
    }
    overlayDrag.value = { ...overlayDrag.value, deltaMs, track }
  }
  const up = () => {
    document.removeEventListener('pointermove', move)
    document.removeEventListener('pointerup', up)
    snapLeft.value = null
    const drag = overlayDrag.value
    const times = drag ? overlayTimes({ id: drag.id, startMs: drag.baseStart, endMs: drag.baseEnd }) : null
    if (!drag || !moved || !times) {
      overlayDrag.value = null
      return
    }
    const finalStart = Math.round(times.startMs)
    const finalEnd = Math.round(times.endMs)
    const movedTime = Math.abs(times.startMs - drag.baseStart) >= 20 || Math.abs(times.endMs - drag.baseEnd) >= 20
    const movedTrack = drag.track !== drag.baseTrack
    if (!movedTime && !movedTrack) {
      overlayDrag.value = null
      return
    }
    overlayJustDragged.value = true
    // 保留拖动后的视觉状态，等新数据落库回来再清，避免松手瞬间闪回原位
    overlayDrag.value = { ...drag, dropped: true, finalStart, finalEnd }
    emit('overlay-move', { id: drag.id, startMs: finalStart, endMs: finalEnd, track: drag.track })
    if (overlaySettleTimer) window.clearTimeout(overlaySettleTimer)
    overlaySettleTimer = window.setTimeout(() => {
      overlaySettleTimer = 0
      if (overlayDrag.value?.dropped) overlayDrag.value = null
    }, 3000)
  }
  document.addEventListener('pointermove', move)
  document.addEventListener('pointerup', up)
}
function startOverlayDrag(event: PointerEvent, overlay: { id: string; startMs: number; endMs: number; track: number; kind?: string }): void {
  if (event.shiftKey && overlay.kind === 'video') {
    startOverlayRangeSelect(event, overlay)
    return
  }
  beginOverlayDrag(event, overlay, 'move')
}
function startOverlayResize(event: PointerEvent, overlay: { id: string; startMs: number; endMs: number; track: number }, edge: 'start' | 'end'): void {
  beginOverlayDrag(event, overlay, edge)
}

const ovRange = ref<{ id: string; startMs: number; endMs: number } | null>(null)
function startOverlayRangeSelect(event: PointerEvent, overlay: { id: string; startMs: number; endMs: number }): void {
  if (event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  const min = overlay.startMs
  const max = overlay.endMs
  const anchor = Math.max(min, Math.min(max, timeAtClientX(event.clientX)))
  ovRange.value = { id: overlay.id, startMs: anchor, endMs: anchor }
  const move = (moveEvent: PointerEvent) => {
    const t = Math.max(min, Math.min(max, timeAtClientX(moveEvent.clientX)))
    ovRange.value = { id: overlay.id, startMs: Math.min(anchor, t), endMs: Math.max(anchor, t) }
  }
  const up = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    const sel = ovRange.value
    if (!sel || sel.endMs - sel.startMs < 100) {
      ovRange.value = null
      emit('overlay-range-clear')
      return
    }
    overlayJustDragged.value = true
    emit('overlay-range', { ...sel })
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up, { once: true })
}
function clearOverlayRange(): void {
  ovRange.value = null
}
function overlayRangeStyle(overlay: { id: string; startMs: number; endMs: number }): Record<string, string> | null {
  const sel = ovRange.value
  if (!sel || sel.id !== overlay.id) return null
  const span = Math.max(1, overlay.endMs - overlay.startMs)
  return {
    left: `${((sel.startMs - overlay.startMs) / span) * 100}%`,
    width: `${((sel.endMs - sel.startMs) / span) * 100}%`
  }
}

/* ---------------- selection & actions ---------------- */
function locateClip(id: number): void {
  const clip = clips.value.find(item => item.id === id)
  if (!clip) return
  if (playing.value) stopPlayback()
  selectedId.value = clip.id
  playheadMs.value = clip.startMs
  scrollPlayheadIntoView()
}

function scrollPlayheadIntoView(): void {
  const scroll = tlScroll.value
  if (!scroll) return
  const x = leftOf(playheadMs.value)
  if (x < scroll.scrollLeft + 40) scroll.scrollLeft = Math.max(0, x - 80)
  if (x > scroll.scrollLeft + scroll.clientWidth - 40) scroll.scrollLeft = x - scroll.clientWidth + 120
}
function revealPlayhead(): void {
  const scroll = tlScroll.value
  if (!scroll) return
  const x = leftOf(playheadMs.value)
  if (x < scroll.scrollLeft) scroll.scrollLeft = Math.max(0, x - 8)
  else if (x > scroll.scrollLeft + scroll.clientWidth - 2) scroll.scrollLeft = x - scroll.clientWidth + 2
}

function setPlayheadFromEvent(event: PointerEvent): void {
  const content = document.getElementById('mixRuler')
  if (!content) return
  const rect = content.getBoundingClientRect()
  playheadMs.value = clamp(((event.clientX - rect.left) / pps.value) * 1000, 0, totalMs.value)
  snapLeft.value = null
}

const previewRange = ref<{ fromMs: number; toMs: number } | null>(null)
function emitPreviewRange(): void {
  const range = previewRange.value
  if (!range || range.toMs - range.fromMs < 300) return
  emit('preview-range', { fromMs: Math.round(range.fromMs), toMs: Math.round(range.toMs) })
}
function startRulerDrag(event: PointerEvent): void {
  if (event.button !== 0) return
  event.preventDefault()
  if (event.shiftKey) {
    if (playing.value) stopPlayback()
    const anchor = Math.max(0, Math.min(totalMs.value, timeAtClientX(event.clientX)))
    previewRange.value = { fromMs: anchor, toMs: anchor }
    const move = (e: PointerEvent) => {
      const t = Math.max(0, Math.min(totalMs.value, timeAtClientX(e.clientX)))
      previewRange.value = { fromMs: Math.min(anchor, t), toMs: Math.max(anchor, t) }
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      const range = previewRange.value
      if (range && range.toMs - range.fromMs < 300) previewRange.value = null
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return
  }
  setPlayheadFromEvent(event)
  if (playing.value) stopPlayback()
  const move = (e: PointerEvent) => setPlayheadFromEvent(e)
  const up = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
}

/* drag clips */
interface DragState {
  mode: 'move' | 'trimL' | 'trimR'
  clip: AiTimelineClip
  startX: number
  startY: number
  laneRects: { lane: AiTimelineLane; top: number; bottom: number }[]
  moved: boolean
}
let dragState: DragState | null = null
let locateTimer = 0

function scheduleLocate(action: () => void): void {
  if (locateTimer) window.clearTimeout(locateTimer)
  locateTimer = window.setTimeout(() => {
    locateTimer = 0
    action()
  }, 260)
}
function cancelLocate(): void {
  if (locateTimer) window.clearTimeout(locateTimer)
  locateTimer = 0
}

interface SnapExclude { clipId?: number; outlineId?: number; overlayId?: string; freeClipId?: string }
function snapValue(value: number, exclude: SnapExclude): number {
  const edges: number[] = [0, totalMs.value, playheadMs.value]
  for (const span of spans.value) {
    if (exclude.outlineId != null && Number(span.outlineId) === exclude.outlineId) continue
    edges.push(span.startMs, span.endMs)
  }
  for (const clip of clips.value) {
    if (clip.id === exclude.clipId) continue
    edges.push(clip.startMs, clip.startMs + clipDuration(clip))
  }
  for (const free of props.edit?.clips || []) {
    if (free.id === exclude.freeClipId) continue
    edges.push(free.startMs, free.startMs + Math.max(100, Number(free.durationMs) || 0))
  }
  for (const overlay of props.edit?.overlays || []) {
    if (overlay.id === exclude.overlayId) continue
    edges.push(overlay.startMs, overlay.endMs)
  }
  const thresholdMs = (8 / pps.value) * 1000
  let best: number | null = null
  for (const edge of edges) {
    const diff = edge - value
    if (Math.abs(diff) <= thresholdMs && (best == null || Math.abs(diff) < Math.abs(best))) best = diff
  }
  if (best != null) {
    snapLeft.value = leftOf(value + best)
    return value + best
  }
  snapLeft.value = null
  return value
}

function startClipDrag(event: PointerEvent, clip: AiTimelineClip): void {
  if (event.button !== 0) return
  event.stopPropagation()
  if (context.value) closeContext()
  if (playing.value) stopPlayback()
  selectedId.value = clip.id
  emitSelectedClip()
  if (clip.sourceKind === 'native') {
    const up = () => {
      window.removeEventListener('pointerup', up)
      scheduleLocate(() => {
        playheadMs.value = clamp(clip.startMs, 0, totalMs.value)
        revealPlayhead()
      })
    }
    window.addEventListener('pointerup', up)
    return
  }
  const target = event.target as HTMLElement
  const mode: DragState['mode'] = target.classList.contains('handle')
    ? (target.classList.contains('l') ? 'trimL' : 'trimR')
    : 'move'
  const laneRects = Array.from(document.querySelectorAll<HTMLElement>('.tl-scroll .lane.audio')).map(el => {
    const rect = el.getBoundingClientRect()
    return { lane: el.dataset.lane as AiTimelineLane, top: rect.top, bottom: rect.bottom }
  })
  dragState = { mode, clip: { ...clip }, startX: event.clientX, startY: event.clientY, laneRects, moved: false }
  const move = (e: PointerEvent) => onClipDrag(e)
  const up = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    snapLeft.value = null
    const state = dragState
    dragState = null
    if (state?.moved) void persistDrag(clip.id)
    else {
      scheduleLocate(() => {
        playheadMs.value = clamp(clip.startMs, 0, totalMs.value)
        revealPlayhead()
      })
    }
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
}

function playClipFrom(event: MouseEvent, clip: AiTimelineClip): void {
  cancelLocate()
  event.preventDefault()
  event.stopPropagation()
  selectedId.value = clip.id
  playheadMs.value = clamp(clip.startMs, 0, totalMs.value)
  scrollPlayheadIntoView()
  void startPlayback()
}

function onShotClick(block: { id: number; startMs: number; endMs: number }): void {
  if (shotJustDragged.value) {
    shotJustDragged.value = false
    return
  }
  if (playing.value) stopPlayback()
  selectedId.value = null
  emit('select-shot', block.id)
  scheduleLocate(() => {
    playheadMs.value = block.startMs
    revealPlayhead()
  })
}

function playShotFrom(event: MouseEvent, block: { id: number; startMs: number; endMs: number }): void {
  cancelLocate()
  event.preventDefault()
  event.stopPropagation()
  selectedId.value = null
  emit('select-shot', block.id)
  playheadMs.value = clamp(block.startMs, 0, totalMs.value)
  scrollPlayheadIntoView()
  void startPlayback()
}

function onClipDrag(event: PointerEvent): void {
  const state = dragState
  if (!state) return
  const dx = event.clientX - state.startX
  const dy = event.clientY - state.startY
  if (Math.abs(dx) > 2 || Math.abs(dy) > 6) state.moved = true
  const target = clips.value.find(item => item.id === state.clip.id)
  if (!target) return
  const deltaMs = Math.round((dx / pps.value) * 1000)
  if (state.mode === 'move') {
    let start = clamp(state.clip.startMs + deltaMs, 0, Math.max(0, totalMs.value - clipDuration(state.clip)))
    if (snap.value) start = snapValue(start, { clipId: state.clip.id })
    target.startMs = start
    if (Math.abs(dy) > 14 && state.laneRects.length) {
      const hit = state.laneRects.find(row => event.clientY >= row.top && event.clientY < row.bottom)
        || state.laneRects.reduce((best, row) =>
          Math.abs((row.top + row.bottom) / 2 - event.clientY) < Math.abs((best.top + best.bottom) / 2 - event.clientY) ? row : best)
      if (hit && hit.lane !== target.lane) {
        target.lane = hit.lane
        const id = target.id
        void nextTick(() => {
          const canvas = canvasEls.get(id)
          if (canvas) void drawClip(canvas, target)
        })
      }
    }
  } else if (state.mode === 'trimL') {
    const rate = Math.max(0.25, Math.min(4, Number(state.clip.playbackRate) || 1))
    const maxIn = state.clip.outMs - MIN_CLIP_MS
    const inMs = clamp(state.clip.inMs + Math.round(deltaMs * rate), 0, maxIn)
    const delta = Math.round((inMs - state.clip.inMs) / rate)
    target.inMs = inMs
    target.startMs = clamp(state.clip.startMs + delta, 0, totalMs.value)
  } else {
    const rate = Math.max(0.25, Math.min(4, Number(state.clip.playbackRate) || 1))
    target.outMs = clamp(state.clip.outMs + Math.round(deltaMs * rate), state.clip.inMs + MIN_CLIP_MS, state.clip.sourceDurationMs || state.clip.outMs + Math.round(deltaMs * rate))
    if (state.clip.sourceDurationMs <= 0) target.outMs = state.clip.outMs + Math.max(Math.round(deltaMs * rate), MIN_CLIP_MS)
  }
}

async function persistDrag(id: number): Promise<void> {
  const clip = clips.value.find(item => item.id === id)
  if (!clip) return
  await mutate(api.timelineClipUpdate(props.projectId, id, {
    startMs: clip.startMs,
    inMs: clip.inMs,
    outMs: clip.outMs,
    lane: clip.lane
  }))
}

function onChangeClip(patch: Record<string, unknown>): void {
  const clip = selected.value
  if (!clip) return
  if (clip.sourceKind === 'native' && ['lane', 'startMs', 'inMs', 'outMs'].some(key => key in patch)) return
  if (playing.value) stopPlayback()
  void mutate(api.timelineClipUpdate(props.projectId, clip.id, patch))
}

function splitAtPlayhead(): void {
  const clip = selected.value
  if (!clip || clip.sourceKind === 'native' || !canSplit.value) return
  if (playing.value) stopPlayback()
  void mutate(api.timelineClipSplit(props.projectId, clip.id, Math.round(playheadMs.value)))
}

function duplicateSelected(): void {
  const clip = selected.value
  if (!clip) return
  if (clip.sourceKind === 'native') {
    emit('notice', '原生声片段与视频链接：先解除链接再复制')
    return
  }
  if (playing.value) stopPlayback()
  const lane = clip.lane
  const start = clip.startMs
  const dur = clipDuration(clip)
  const projectId = props.projectId
  const token = ++loadSeq
  void api.timelineClipDuplicate(projectId, clip.id)
    .then(next => {
      if (token !== loadSeq || projectId !== props.projectId) return
      applyBundle(next)
      const created = clips.value.find(item => item.id !== clip.id && item.lane === lane && item.name === clip.name && Math.abs(item.startMs - (start + dur)) < 2)
      if (created) {
        selectedId.value = created.id
        playheadMs.value = created.startMs
      }
    })
    .catch(() => {})
}

function mergeSelected(): void {
  const clip = selected.value
  if (!clip || clip.sourceKind === 'native') return
  if (playing.value) stopPlayback()
  void mutate(api.timelineClipMerge(props.projectId, clip.id))
}

function toggleMute(): void {
  const clip = selected.value
  if (!clip) return
  onChangeClip({ muted: !clip.muted })
}

function unlinkSelected(): void {
  const clip = selected.value
  if (!clip || clip.sourceKind !== 'native') return
  if (playing.value) stopPlayback()
  const projectId = props.projectId
  const token = ++loadSeq
  void api.timelineUnlinkNative(projectId, clip.id)
    .then(next => {
      if (token !== loadSeq || projectId !== props.projectId) return
      applyBundle(next)
      emit('native-linked', clips.value.filter(item => item.sourceKind === 'native' && item.anchorOutlineId != null && !item.missing && !!item.url).map(item => Number(item.anchorOutlineId)))
      emit('history')
      emit('notice', '已解除链接，可独立移动和裁剪')
    })
    .catch((error: any) => {
      if (projectId === props.projectId) notify({ title: '解除链接失败', message: String(error?.message || error), kind: 'error' })
    })
}

function removeSelected(): void {
  const clip = selected.value
  if (!clip) return
  const wasNative = clip.sourceKind === 'native'
  if (playing.value) stopPlayback()
  selectedId.value = null
  void mutate(api.timelineClipRemove(props.projectId, clip.id)).then(() => {
    if (wasNative) emit('history')
  })
}

function splitSibling(clip: AiTimelineClip): AiTimelineClip | null {
  if (!clip.splitGroup) return null
  const end = clip.startMs + clipDuration(clip)
  return clips.value.find(item => item.id !== clip.id && item.splitGroup === clip.splitGroup && item.lane === clip.lane &&
    ((Math.abs(item.startMs - end) < 3 && Math.abs(item.inMs - clip.outMs) < 3) ||
     (Math.abs(item.startMs + clipDuration(item) - clip.startMs) < 3 && Math.abs(item.outMs - clip.inMs) < 3))) || null
}

function mergeable(clip: AiTimelineClip | null): boolean {
  if (!clip) return false
  const sibling = splitSibling(clip)
  if (!sibling) return false
  return sibling.gainDb === clip.gainDb && sibling.muted === clip.muted
}

async function undo(): Promise<void> {
  if (!undoLabels.value.length) return
  const label = undoLabels.value[undoLabels.value.length - 1]?.label || ''
  if (playing.value) stopPlayback()
  await mutate(api.timelineUndo(props.projectId))
  emit('notice', `已撤销${label ? `「${label}」` : ''}`)
  emit('history')
}

async function redo(): Promise<void> {
  if (!redoLabels.value.length) return
  const label = redoLabels.value[redoLabels.value.length - 1]?.label || ''
  if (playing.value) stopPlayback()
  await mutate(api.timelineRedo(props.projectId))
  emit('notice', `已重做${label ? `「${label}」` : ''}`)
  emit('history')
}

/* master */
function updateMasterDom(): void {
  const ratio = (masterGainDb.value - MASTER_MIN) / (MASTER_MAX - MASTER_MIN)
  masterFill.value = Math.max(0, ratio * 100)
  const height = faderEl.value?.clientHeight || 120
  const travel = Math.max(1, height - 10)
  masterThumbBottom.value = 1 + ratio * travel
}

function setMasterGain(value: number, persist = true): void {
  const next = clamp(Math.round(value), MASTER_MIN, MASTER_MAX)
  if (next === masterGainDb.value) return
  masterGainDb.value = next
  if (masterNode && audioCtx) masterNode.gain.setTargetAtTime(dbToGain(next), audioCtx.currentTime, 0.02)
  updateMasterDom()
  if (persist) void mutate(api.timelineState(props.projectId, { masterGainDb: next }))
}

let masterDragging = false
function onMasterPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return
  event.preventDefault()
  const fader = faderEl.value
  if (!fader) return
  const rect = fader.getBoundingClientRect()
  masterDragging = true
  const apply = (e: PointerEvent) => {
    const ratio = clamp(1 - (e.clientY - rect.top - 5) / Math.max(1, rect.height - 10), 0, 1)
    setMasterGain(MASTER_MIN + ratio * (MASTER_MAX - MASTER_MIN), false)
  }
  apply(event)
  const move = (e: PointerEvent) => apply(e)
  const up = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    if (masterDragging) void mutate(api.timelineState(props.projectId, { masterGainDb: masterGainDb.value }))
    masterDragging = false
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
}

function onMasterKeydown(event: KeyboardEvent): void {
  const steps: Record<string, number> = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 6, PageDown: -6 }
  if (event.key === 'Home') { event.preventDefault(); setMasterGain(MASTER_MIN); return }
  if (event.key === 'End') { event.preventDefault(); setMasterGain(MASTER_MAX); return }
  if (!(event.key in steps)) return
  event.preventDefault()
  setMasterGain(masterGainDb.value + steps[event.key])
}

function toggleNorm(): void {
  const next = !loudnessNorm.value
  loudnessNorm.value = next
  void mutate(api.timelineState(props.projectId, { loudnessNorm: next }))
}

function toggleLane(lane: AiTimelineLane): void {
  const next = !laneMuted.value[lane]
  laneMuted.value = { ...laneMuted.value, [lane]: next }
  if (playing.value) {
    for (const clip of clips.value) if (clip.lane === lane) {
      const gain = liveGains.get(clip.id)
      if (gain && audioCtx) gain.gain.setTargetAtTime(next ? 0 : dbToGain(clip.gainDb), audioCtx.currentTime, 0.05)
    }
  }
  void mutate(api.timelineState(props.projectId, { laneMuted: { [lane]: next } }))
}

const recordingLane = ref<AiTimelineLane | null>(null)
let laneRecorder: MediaRecorder | null = null
let laneStream: MediaStream | null = null

async function toggleLaneRecord(lane: AiTimelineLane): Promise<void> {
  if (recordingLane.value === lane) {
    laneRecorder?.stop()
    return
  }
  if (recordingLane.value) {
    emit('notice', '先停止当前录音，再换轨录音')
    return
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    emit('notice', '当前环境不支持录音')
    return
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    laneStream = stream
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : ''
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
    laneRecorder = recorder
    const chunks: Blob[] = []
    const startMs = Math.round(playheadMs.value)
    if (playing.value) stopPlayback()
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
    recorder.onstop = async () => {
      laneStream?.getTracks().forEach(track => track.stop())
      laneStream = null
      laneRecorder = null
      recordingLane.value = null
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' })
      if (!blob.size) return
      await mutate(api.timelineRecordClip(props.projectId, lane, await blob.arrayBuffer(), startMs))
      window.dispatchEvent(new Event('timeline:refresh'))
      emit('notice', `录音已落到${LANE_LABEL[lane]}轨`)
    }
    recorder.start()
    recordingLane.value = lane
  } catch (error: any) {
    laneStream?.getTracks().forEach(track => track.stop())
    laneStream = null
    emit('notice', `无法开始录音：${String(error?.message || error || '请检查麦克风权限')}`)
  }
}

onUnmounted(() => {
  if (laneRecorder && laneRecorder.state !== 'inactive') {
    laneRecorder.onstop = null
    laneRecorder.stop()
  }
  laneStream?.getTracks().forEach(track => track.stop())
  laneStream = null
  laneRecorder = null
})

/* add audio / export */
const laneMenu = LANES.map(lane => ({ key: lane, label: LANE_LABEL[lane] }))
const exportMenu = [
  { key: 'project', label: '导出到项目目录', hint: 'mixes' },
  { key: 'folder', label: '导出到文件夹…' }
]
async function addAudioFile(lane: string): Promise<void> {
  const file = await api.pickAudioFile()
  if (!file) return
  if (playing.value) stopPlayback()
  const name = String(file).split(/[\\/]/).pop() || '音频'
  await mutate(api.timelineClipAdd(props.projectId, {
    lane: lane as AiTimelineLane,
    filePath: file,
    name,
    startMs: Math.round(playheadMs.value)
  }))
}

async function exportMix(mode: string): Promise<void> {
  if (exporting.value) return
  if (playing.value) stopPlayback()
  exporting.value = true
  try {
    const result: any = await api.timelineMixdown(props.projectId, { mode: mode === 'folder' ? 'folder' : 'project' })
    if (result?.canceled) return
    const where = result.relPath || result.absPath
    notify({ title: '混音已导出', message: `${String(where)} · ${String(result.clipCount)} 个片段`, kind: 'success' })
  } catch (error: any) {
    notify({ title: '导出混音失败', message: String(error?.message || error), kind: 'error' })
  } finally {
    exporting.value = false
  }
}

/* zoom */
function setZoom(next: number): void {
  const scroll = tlScroll.value
  const center = scroll ? leftOf(playheadMs.value) - scroll.scrollLeft : 0
  const value = next >= 10 ? Math.round(next) : Math.round(next * 100) / 100
  pps.value = clamp(value, MIN_PPS, MAX_PPS)
  void nextTick(() => {
    if (!scroll) return
    scroll.scrollLeft = Math.max(0, leftOf(playheadMs.value) - center)
  })
}
function zoomIn(): void { setZoom(pps.value * 1.3) }
function zoomOut(): void { setZoom(pps.value / 1.3) }
function zoomFit(): void {
  const scroll = tlScroll.value
  if (!scroll) return
  const fit = Math.floor(((scroll.clientWidth - 40) / (totalMs.value / 1000)) * 100) / 100
  setZoom(Math.max(fit, MIN_PPS))
  if (scroll) scroll.scrollLeft = 0
}
function onWheel(event: WheelEvent): void {
  if (event.ctrlKey) {
    event.preventDefault()
    setZoom(pps.value * (event.deltaY < 0 ? 1.12 : 0.89))
    return
  }
  const scroll = tlScroll.value
  if (!scroll) return
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  if (!delta) return
  event.preventDefault()
  scroll.scrollLeft += delta
}

const panning = ref(false)
function onPanDown(event: PointerEvent): void {
  if (event.button !== 1) return
  const scroll = tlScroll.value
  if (!scroll) return
  event.preventDefault()
  panning.value = true
  const startX = event.clientX
  const startLeft = scroll.scrollLeft
  const move = (e: PointerEvent) => { scroll.scrollLeft = startLeft - (e.clientX - startX) }
  const up = () => {
    panning.value = false
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
}

/* geometry */
function videoBlockStyle(startMs: number, endMs: number) {
  return { left: `${leftOf(startMs)}px`, width: `${widthOf(endMs - startMs)}px` }
}
function clipStyle(clip: AiTimelineClip) {
  return { left: `${leftOf(clip.startMs)}px`, width: `${widthOf(clipDuration(clip))}px` }
}
/* context menu */
const contextTarget = ref<{ kind: 'clip' | 'overlay' | 'free' | 'shot'; id: number | string; atMs?: number; segIndex?: number } | null>(null)
function openShotContext(event: MouseEvent, block: { id: number; startMs: number; endMs: number; segments: { index: number; startMs: number; endMs: number }[] }): void {
  const times = shotTimes(block)
  const at = Math.round(Math.max(times.startMs, Math.min(times.endMs, timeAtClientX(event.clientX))))
  const segIndex = block.segments.find(entry => at >= entry.startMs && at <= entry.endMs)?.index ?? 0
  openContext(event, { kind: 'shot', id: block.id, atMs: at, segIndex })
}
function openContext(event: MouseEvent, target: { kind: 'clip' | 'overlay' | 'free' | 'shot'; id: number | string; atMs?: number; segIndex?: number }): void {
  event.preventDefault()
  event.stopPropagation()
  contextTarget.value = target
  context.value = { x: event.clientX, y: event.clientY }
  void nextTick(() => {
    const menu = document.getElementById('mixContext')
    if (!menu) return
    const rect = menu.getBoundingClientRect()
    context.value = {
      x: Math.min(event.clientX, window.innerWidth - rect.width - 8),
      y: Math.min(event.clientY, window.innerHeight - rect.height - 8)
    }
  })
}
function closeContext(): void {
  context.value = null
  contextTarget.value = null
}
function contextAction(action: string): void {
  const target = contextTarget.value
  closeContext()
  if (!target) return
  if (target.kind === 'clip') {
    if (action === 'unlink') unlinkSelected()
    if (action === 'split') splitAtPlayhead()
    if (action === 'merge') mergeSelected()
    if (action === 'duplicate') duplicateSelected()
    if (action === 'mute') toggleMute()
    if (action === 'remove') removeSelected()
    return
  }
  if (target.kind === 'shot') {
    const atMs = Math.round(Number(target.atMs ?? playheadMs.value))
    if (action === 'shot-duplicate') emit('duplicate-shot', { outlineId: Number(target.id) })
    if (action === 'shot-split') emit('split-shot', { outlineId: Number(target.id), atMs: Math.round(playheadMs.value) })
    if (action === 'shot-in') emit('set-seg-in', { outlineId: Number(target.id), atMs })
    if (action === 'shot-out') emit('set-seg-out', { outlineId: Number(target.id), atMs })
    if (action === 'shot-merge') emit('merge-seg', { outlineId: Number(target.id), segmentIndex: Number(target.segIndex ?? 0) })
    if (action === 'shot-preview') emit('preview-shot', { outlineId: Number(target.id) })
    if (action === 'shot-remove') emit('remove-shot', { outlineId: Number(target.id) })
    return
  }
  const id = String(target.id)
  if (target.kind === 'overlay') {
    if (action === 'overlay-duplicate') emit('duplicate-overlay', { id })
    if (action === 'overlay-remove') emit('remove-overlay', { id })
    return
  }
  if (action === 'free-duplicate') emit('duplicate-free-clip', { id })
  if (action === 'free-remove') emit('delete-free-clip', { id })
  if (action === 'free-preview') {
    const clip = clips.value.find(item => item.id === id)
    if (clip) emit('preview-range', { fromMs: clip.startMs, toMs: clip.startMs + clipDuration(clip) })
  }
}

/* keyboard */
function onKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement
  const typing = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable
  if (event.key === 'Escape') {
    if (document.querySelector('[role="menu"][data-state="open"]')) return
    if (context.value) {
      event.preventDefault()
      event.stopPropagation()
      dismissOverlay()
    }
    return
  }
  if (typing) return
  if (event.ctrlKey && event.key.toLowerCase() === 'b') { event.preventDefault(); splitAtPlayhead(); return }
  if (event.ctrlKey && event.key.toLowerCase() === 'c') {
    if (selectedId.value != null) {
      event.preventDefault()
      duplicateSelected()
    }
    return
  }
  if (event.ctrlKey && event.key.toLowerCase() === 'z') { event.preventDefault(); if (event.shiftKey) redo(); else undo(); return }
  if (event.ctrlKey && event.key.toLowerCase() === 'y') { event.preventDefault(); redo(); return }
  if (event.key === 'Delete' && selectedId.value != null) { event.preventDefault(); removeSelected(); return }
}

function onDocPointerDown(event: PointerEvent): void {
  if (context.value && !(event.target as HTMLElement).closest('#mixContext')) closeContext()
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
  document.addEventListener('pointerdown', onDocPointerDown)
  void nextTick(() => { updateMasterDom(); void drawAll() })
})

onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
  document.removeEventListener('pointerdown', onDocPointerDown)
})

function clipTitle(clip: AiTimelineClip): string {
  const linked = clip.sourceKind === 'native' ? ' · 视频原生声（与视频链接，位置与入出点随视频；先解除链接再调整）' : ''
  return `${clip.name} · ${LANE_LABEL[clip.lane]} · ${fmt(clip.startMs)}–${fmt(clip.startMs + clipDuration(clip))}${crossesShot(clip) ? ' · 跨镜' : ''}${linked} · 淡入 ${clip.fadeInMs} / 淡出 ${clip.fadeOutMs} ms`
}
function laneClip(lane: AiTimelineLane): AiTimelineClip[] {
  return clips.value.filter(clip => clip.lane === lane)
}
function shotTimeLabel(startMs: number, endMs: number): string {
  return `${((endMs - startMs) / 1000).toFixed(1)}s`
}
</script>

<template>
  <section class="dock mix-workbench">
    <header class="dock-head">
      <div class="dock-transport">
        <button class="tbtn" title="回到开头" aria-label="回到开头" @click="seekStart"><svg viewBox="0 0 16 16"><path d="M4 3h2v10H4zM13 3v10L6 8z" /></svg></button>
        <button class="tbtn" title="上一镜" aria-label="上一镜" @click="emit('skip-shot', -1)"><svg viewBox="0 0 16 16"><path d="M3 3h2v10H3zM13 3v10L6 8z" /></svg></button>
        <button class="tbtn play" :title="playing ? '暂停（空格）' : '播放（空格）'" :aria-label="playing ? '暂停' : '播放'" @click="togglePlay">
          <svg v-if="playing" viewBox="0 0 16 16"><path d="M4 3h3v10H4zM9 3h3v10H9z" /></svg>
          <svg v-else viewBox="0 0 16 16"><path d="M5 3l7 5-7 5z" /></svg>
        </button>
        <button class="tbtn" title="下一镜" aria-label="下一镜" @click="emit('skip-shot', 1)"><svg viewBox="0 0 16 16"><path d="M5 3l6 5-6 5zM11 3h2v10h-2z" /></svg></button>
        <button class="tbtn" title="跳到结尾" aria-label="跳到结尾" @click="seekEnd"><svg viewBox="0 0 16 16"><path d="M10 3h2v10h-2zM3 3v10l7-5z" /></svg></button>
        <div class="timecode"><b>{{ fmt(playheadMs) }}</b><em>/ {{ fmt(totalMs) }}</em></div>
      </div>
      <div class="dock-tools">
        <button class="icon-tool" :title="undoLabels.length ? `撤销：${undoLabels[undoLabels.length - 1]}（Ctrl+Z）` : '没有可撤销的操作'" :disabled="!undoLabels.length" @click="undo"><svg viewBox="0 0 16 16"><path d="M6 4 3 7l3 3" /><path d="M3.5 7H9a4 4 0 0 1 0 8H6" /></svg></button>
        <button class="icon-tool" :title="redoLabels.length ? `重做：${redoLabels[redoLabels.length - 1]}（Ctrl+Shift+Z）` : '没有可重做的操作'" :disabled="!redoLabels.length" @click="redo"><svg viewBox="0 0 16 16"><path d="M10 4l3 3-3 3" /><path d="M12.5 7H7a4 4 0 0 0 0 8h3" /></svg></button>
        <span class="tool-sep"></span>
        <button class="icon-tool" title="在播放头把选中的音频分成两段；先选片段并把播放头放在片段内部（Ctrl+B）" :disabled="!canSplit" @click="splitAtPlayhead"><svg viewBox="0 0 16 16"><circle cx="4.5" cy="11.5" r="2" /><circle cx="11.5" cy="11.5" r="2" /><path d="M5.8 10.1 11 3M10.2 10.1 5 3" /></svg>分开</button>
        <span class="tool-sep"></span>
        <button class="icon-tool" :class="{ on: snap }" title="拖动时自动贴齐镜头切点、其他片段边缘和播放头；关闭后可自由摆放" @click="snap = !snap"><svg viewBox="0 0 16 16"><path d="M4 3v5a4 4 0 0 0 8 0V3M4 3h3v3H4zM9 3h3v3H9z" /></svg>吸附</button>
        <button class="icon-tool" title="缩小" @click="zoomOut"><svg viewBox="0 0 16 16"><path d="M3 8h10" /></svg></button>
        <button class="icon-tool" title="放大" @click="zoomIn"><svg viewBox="0 0 16 16"><path d="M3 8h10M8 3v10" /></svg></button>
        <button class="icon-tool" title="适配窗口" @click="zoomFit">适配</button>
        <span class="tool-sep"></span>
        <button class="icon-tool" :class="{ on: libraryActive }" title="在右侧打开声音库，浏览、导入并复用声音素材" @click="emit('open-library')">声音库</button>
        <UiMenu :items="laneMenu" align="end" @select="addAudioFile">
          <template #trigger>
            <button class="icon-tool" title="添加音频到时间线"><svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10" /></svg>添加</button>
          </template>
        </UiMenu>
        <UiMenu :items="exportMenu" align="end" @select="exportMix">
          <template #trigger>
            <button class="icon-tool" :disabled="exporting" title="按当前总输出与归一导出混音 WAV；可选项目目录或自选文件夹"><svg viewBox="0 0 16 16"><path d="M8 3v8M5 8l3 3 3-3M3 14h10" /></svg>{{ exporting ? '导出中' : '导出' }}</button>
          </template>
        </UiMenu>
      </div>
    </header>

    <div class="dock-body">

      <div class="timeline">
        <div class="tl-wrap">
          <div class="tl-labels">
            <div class="label-ruler">轨道</div>
            <div class="lane-label video"><b>主轨</b></div>
            <div v-for="track in [1, 2, 3]" :key="'t' + track" class="lane-label overlay" :class="'t' + track">
              <i class="dot"></i>
              <b>T{{ track }}</b>
              <UiMenu :items="overlayMenu" align="start" @select="(kind: string) => addOverlayFromMenu(kind, track)">
                <template #trigger>
                  <button class="mute track-add" :title="`在第 ${track} 层添加叠加`"><svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10" /></svg></button>
                </template>
              </UiMenu>
            </div>
            <div v-for="lane in LANES" :key="lane" class="lane-label audio">
              <b>{{ LANE_LABEL[lane] }}</b>
              <button
                class="mute mic"
                :class="{ on: recordingLane === lane }"
                :title="recordingLane === lane ? '停止录音并落到' + LANE_LABEL[lane] + '轨' : '录音到' + LANE_LABEL[lane] + '轨（停止后直接落轨，不入声音库）'"
                :aria-label="recordingLane === lane ? '停止录音并落到' + LANE_LABEL[lane] + '轨' : '录音到' + LANE_LABEL[lane] + '轨'"
                @click.stop="toggleLaneRecord(lane)"
              >
                <svg v-if="recordingLane === lane" viewBox="0 0 16 16"><rect x="5.5" y="5.5" width="5" height="5" rx="1" fill="currentColor" stroke="none" /></svg>
                <svg v-else viewBox="0 0 16 16"><rect x="6" y="2.5" width="4" height="6.5" rx="2" /><path d="M4 8a4 4 0 0 0 8 0M8 12v2" /></svg>
              </button>
              <button class="mute" :class="{ on: laneMuted[lane] }" :title="(laneMuted[lane] ? '恢复' : '静音') + LANE_LABEL[lane] + '轨'" :aria-label="(laneMuted[lane] ? '恢复' : '静音') + LANE_LABEL[lane] + '轨'" :aria-pressed="laneMuted[lane]" @click.stop="toggleLane(lane)">
                <svg v-if="laneMuted[lane]" viewBox="0 0 16 16"><path d="M3 6h2l3-2.4v8.8L5 10H3z" /><path d="M10.8 6.2l3.4 3.6M14.2 6.2l-3.4 3.6" /></svg>
                <svg v-else viewBox="0 0 16 16"><path d="M3 6h2l3-2.4v8.8L5 10H3z" /><path d="M10.6 5.9a3.1 3.1 0 0 1 0 4.2M12.6 4a6 6 0 0 1 0 8" /></svg>
              </button>
            </div>
            <div class="label-spacer" :style="{ height: scrollbarH + 'px' }"></div>
          </div>
          <div ref="tlScroll" class="tl-scroll" :class="{ panning }" title="滚轮或中键拖动左右平移；Ctrl+滚轮缩放" @wheel="onWheel" @pointerdown="onPanDown" @pointerdown.self="selectedId = null">
            <div id="mixRuler" class="tl-content" :style="{ width: contentWidth + 'px' }">
              <div class="ruler" @pointerdown="startRulerDrag">
                <div v-for="tick in ticks" :key="tick.ms" class="tick" :class="{ minor: !tick.major }" :style="{ left: Math.round(leftOf(tick.ms)) + 'px' }"><span v-if="tick.label">{{ tick.label }}</span></div>
              </div>
              <div class="lane video" @pointerdown.self="onLaneBackgroundDown">
                <div
                  v-for="(block, index) in shotBlocks()"
                  :key="block.id"
                  class="shot-block"
                  :class="{ blank: !block.img, on: currentShot?.outlineId === block.id }"
                  :style="videoBlockStyle(shotTimes(block).startMs, shotTimes(block).endMs)"
                  :title="(block.img ? block.label : block.label + '：无视频，可在声音时间线继续铺底噪') + '；拖动改位置/顺序，单击定位，双击从片段开头播放'"
                  @pointerdown.stop="startShotDrag($event, block)"
                  @click.stop="onShotClick(block)"
                  @dblclick.stop="playShotFrom($event, block)"
                  @contextmenu.prevent.stop="openShotContext($event, block)"
                >
                  <div v-if="block.img" class="film" :style="{ backgroundImage: `url(${block.img})` }"></div>
                  <div v-if="stripFrames(block).length" class="strip">
                    <img v-for="(frame, frameIndex) in stripFrames(block)" :key="frameIndex" :src="frame" alt="">
                  </div>
                  <div class="shade"></div>
                  <div
                    v-for="segment in block.segments"
                    :key="segment.index"
                    class="shot-seg"
                    :class="{ first: segment.index === 0, on: props.activeOutlineId === block.id && props.activeSegmentIndex === segment.index }"
                    :style="segmentStyle(block, segment)"
                    :title="`${segment.title} · ${shotTimeLabel(segment.startMs, segment.endMs)} · 单击定位并选中该段`"
                    @click.stop="onSegmentClick($event, block, segment)"
                  >
                    <span v-if="block.segments.length > 1" class="seg-no">{{ segment.index + 1 }}</span>
                  </div>
                  <div v-if="rangeSelStyle(block)" class="range-sel" :style="rangeSelStyle(block) || undefined" title="拖左沿调整起点，拖右沿调整终点" @pointerdown="startRangeAdjust($event)"></div>
                  <div class="lab"><b>{{ block.label }}</b><time>{{ block.img ? shotTimeLabel(block.startMs, block.endMs) : '空镜' }}</time></div>
                </div>
                <div
                  v-for="clip in freeClips"
                  :key="clip.id"
                  class="shot-block free"
                  :class="{ on: props.activeFreeClipId === clip.id }"
                  :style="freeBlockStyle(clip)"
                  :title="`帧段 · ${clip.label || '独立帧段'}；拖动改位置，单击选中，双击从帧段开头播放`"
                  @pointerdown.stop="startFreeClipDrag($event, clip)"
                  @click.stop="onFreeClipClick($event, clip)"
                  @dblclick.stop="onFreeClipDblclick(clip)"
                  @contextmenu.prevent.stop="emit('free-clip-select', { id: clip.id }); openContext($event, { kind: 'free', id: clip.id })"
                >
                  <div v-if="clip.imgUrl" class="film" :style="{ backgroundImage: `url(${clip.imgUrl})` }"></div>
                  <div v-if="clipStripFrames(clip).length" class="strip">
                    <img v-for="(frame, frameIndex) in clipStripFrames(clip)" :key="frameIndex" :src="frame" alt="">
                  </div>
                  <div class="shade"></div>
                  <div class="lab"><b>帧段 · {{ clip.label || '独立帧段' }}</b><time>{{ shotTimeLabel(clip.startMs, clip.startMs + clip.durationMs) }}</time></div>
                </div>
              </div>
              <div v-for="track in [1, 2, 3]" :key="'ov' + track" class="lane overlay" @pointerdown.self="selectedId = null">
                <div v-if="track === 1 && !(props.edit?.overlays || []).length" class="ov-hint">用左侧 + 添加视频 / 图片 / 文字</div>
                <div
                  v-for="overlay in overlayLane(track)"
                  :key="overlay.id"
                  class="ov-block"
                  :class="[overlay.kind, 't' + overlayDisplayTrack(overlay), { on: props.selectedOverlayId === overlay.id }]"
                  :style="overlayBlockStyle(overlay)"
                  :title="`${overlayLabel(overlay)} · 轨道 ${overlay.track} · 拖动整体移动，上下拖到 T1–T3 换轨，拖两端改时长，单击定位${overlay.kind === 'video' ? '，Shift+拖拽框选一段帧' : ''}`"
                  @pointerdown.stop="startOverlayDrag($event, overlay)"
                  @click.stop="onOverlayClick(overlay)"
                  @contextmenu.prevent.stop="emit('select-overlay', overlay.id); openContext($event, { kind: 'overlay', id: overlay.id })"
                >
                  <span class="ov-handle l" @pointerdown.stop="startOverlayResize($event, overlay, 'start')"></span>
                  <b>{{ overlayLabel(overlay) }}</b>
                  <span v-for="key in overlay.keyframes || []" :key="key.tMs" class="ov-kf" :style="{ left: ((key.tMs / Math.max(1, overlay.endMs - overlay.startMs)) * 100) + '%' }"></span>
                  <span v-if="overlayRangeStyle(overlay)" class="ov-range" :style="overlayRangeStyle(overlay) || undefined"></span>
                  <span class="ov-handle r" @pointerdown.stop="startOverlayResize($event, overlay, 'end')"></span>
                </div>
              </div>
              <div v-for="lane in LANES" :key="lane" class="lane audio" :class="{ muted: laneMuted[lane] }" :data-lane="lane" @pointerdown.self="selectedId = null">
                <div
                  v-for="clip in laneClip(lane)"
                  :key="clip.id"
                  class="clip"
                  :class="['lane-' + clip.lane, { on: clip.id === selectedId, muted: clip.muted, linked: clip.sourceKind === 'native' }]"
                  :style="clipStyle(clip)"
                  :title="clipTitle(clip)"
                  @pointerdown="startClipDrag($event, clip)"
                  @dblclick.stop="playClipFrom($event, clip)"
                  @contextmenu="selectedId = clip.id; openContext($event, { kind: 'clip', id: clip.id })"
                >
                  <canvas :ref="el => setCanvas(clip.id, el)"></canvas>
                  <svg v-if="clip.automation && clip.automation.length" class="tl-auto" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                    <polyline :points="automationLine(clip)" />
                  </svg>
                  <span v-for="(percent, index) in cutMarks(clip)" :key="index" class="cut-mark" :style="{ left: percent + '%' }"></span>
                  <span class="handle l"></span><span class="handle r"></span>
                </div>
              </div>
              <div
                v-if="previewRange"
                class="tl-pv-band"
                :style="{ left: Math.round(leftOf(previewRange.fromMs)) + 'px', width: Math.max(1, Math.round(widthOf(previewRange.toMs - previewRange.fromMs))) + 'px' }"
              ></div>
              <div v-if="previewRange" class="tl-pv-bar" :style="{ left: Math.max(0, Math.round(leftOf(previewRange.fromMs))) + 'px' }">
                <span>{{ (previewRange.fromMs / 1000).toFixed(1) }}–{{ (previewRange.toMs / 1000).toFixed(1) }}s</span>
                <button @click.stop="emitPreviewRange">预览区间</button>
                <button class="x" title="清除区间" aria-label="清除区间" @click.stop="previewRange = null">×</button>
              </div>
              <div class="playhead" :style="{ left: Math.round(leftOf(playheadMs)) + 'px' }"></div>
              <div v-if="snapLeft != null" class="snap-line" :style="{ left: Math.round(snapLeft) + 'px', display: 'block' }"></div>
            </div>
          </div>
        </div>
      </div>

      <aside class="master">
        <div class="master-head"><span>总输出</span></div>
        <div class="master-body">
          <div class="master-scale"><span>+12</span><span>0</span><span>-12</span><span>-24</span><span>-36</span><span>-48</span><span>-60</span></div>
          <div
            ref="faderEl"
            class="master-fader"
            role="slider"
            tabindex="0"
            aria-label="总输出音量"
            :aria-valuemin="MASTER_MIN"
            :aria-valuemax="MASTER_MAX"
            :aria-valuenow="masterGainDb"
            :title="`总输出 ${formatDb(masterGainDb)}；只作用于最终混音，不改变单个片段增益`"
            @pointerdown="onMasterPointerDown"
            @keydown="onMasterKeydown"
            @dblclick="setMasterGain(0)"
          >
            <div class="fader-track"><div class="fader-fill" :style="{ height: masterFill + '%' }"></div><span class="fader-detent"></span></div>
            <div class="fader-thumb" :style="{ bottom: masterThumbBottom + 'px' }"></div>
          </div>
        </div>
        <b class="master-val">{{ formatDb(masterGainDb) }}</b>
        <button class="norm-row" :class="{ on: loudnessNorm }" role="switch" :aria-checked="loudnessNorm" title="响度归一：开启后，合并/导出时把最终混音统一到 -16 LUFS，不改变片段之间的相对音量" @click="toggleNorm"><span>归一</span><i></i></button>
      </aside>
    </div>

    <div v-if="context" id="mixContext" class="context" :style="{ left: context.x + 'px', top: context.y + 'px', display: 'block' }">
      <template v-if="contextTarget?.kind === 'clip'">
        <button v-if="selected?.sourceKind === 'native'" @click="contextAction('unlink')">解除链接</button>
        <button :disabled="!canSplit" @click="contextAction('split')">在播放头分开</button>
        <button :disabled="!selected || selected.sourceKind === 'native' || !splitSibling(selected)" @click="contextAction('merge')">合并相邻片段</button>
        <button :disabled="selected?.sourceKind === 'native'" @click="contextAction('duplicate')">复制</button>
        <button @click="contextAction('mute')">{{ selected?.muted ? '取消静音' : '静音' }}</button>
        <button @click="contextAction('remove')" class="danger">删除</button>
      </template>
      <template v-else-if="contextTarget?.kind === 'shot'">
        <button @click="contextAction('shot-duplicate')">复制</button>
        <button @click="contextAction('shot-split')">在播放头分开</button>
        <button @click="contextAction('shot-in')">设为入点</button>
        <button @click="contextAction('shot-out')">设为出点</button>
        <button @click="contextAction('shot-preview')">预览本镜</button>
        <button v-if="(contextTarget?.segIndex ?? 0) > 0" @click="contextAction('shot-merge')">并入上一段</button>
        <button @click="contextAction('shot-remove')" class="danger">删除镜头</button>
      </template>
      <template v-else-if="contextTarget?.kind === 'overlay'">
        <button @click="contextAction('overlay-duplicate')">复制</button>
        <button @click="contextAction('overlay-remove')" class="danger">删除</button>
      </template>
      <template v-else-if="contextTarget?.kind === 'free'">
        <button @click="contextAction('free-preview')">预览此帧段</button>
        <button @click="contextAction('free-duplicate')">复制</button>
        <button @click="contextAction('free-remove')" class="danger">删除</button>
      </template>
    </div>
  </section>
</template>

<style scoped>
.dock{flex:none;display:flex;flex-direction:column;border-top:0;background:var(--panel);position:relative;min-height:0;min-width:0}
.dock-head{height:36px;flex:none;display:flex;align-items:center;gap:10px;padding:0 10px;box-shadow:inset 0 -1px 0 var(--line2);background:transparent;min-width:0}
.dock-transport{display:flex;align-items:center;gap:1px;flex:none}
.tbtn{width:28px;height:28px;border-radius:8px;display:grid;place-items:center;color:var(--sub);border:0;background:none;cursor:pointer;padding:0}
.tbtn:hover{background:var(--surface-2);color:var(--ink)}
.tbtn svg{width:12px;height:12px;fill:currentColor;stroke:none}
.tbtn.play{width:28px;height:28px;border:1px solid var(--line);background:var(--card);border-radius:8px;color:var(--ink);box-shadow:var(--shadow-1)}
.timecode{display:flex;align-items:baseline;gap:4px;padding:0 6px;white-space:nowrap;font-variant-numeric:tabular-nums}
.timecode b{font-size:12px;font-weight:600;color:var(--ink)}
.timecode em{font-style:normal;color:var(--muted);font-size:11px}
.dock-tools{margin-left:auto;display:flex;align-items:center;gap:4px;flex:none}
.tool-sep{width:1px;height:16px;background:var(--line);margin:0 4px}
.icon-tool{height:26px;min-width:26px;padding:0 6px;border-radius:5px;display:inline-flex;align-items:center;justify-content:center;gap:5px;color:var(--sub);font-size:11px;border:0;background:none;cursor:pointer}
.icon-tool:hover{background:var(--surface-2);color:var(--ink)}
.icon-tool.on{background:var(--accent-soft);color:var(--accent-deep)}
.icon-tool:disabled{opacity:.4;cursor:not-allowed}
.icon-tool svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.dock-body{flex:1;min-height:0;display:flex;position:relative}
.timeline{flex:1;min-width:0;display:flex;flex-direction:column;background:var(--paper);position:relative}
.tl-wrap{flex:1;min-height:0;display:flex}
.tl-labels{width:92px;flex:none;border-right:1px solid var(--line);background:var(--panel);z-index:3;display:flex;flex-direction:column}
.label-ruler{height:24px;flex:none;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:center;font-size:11px;color:var(--muted)}
.lane-label{display:flex;align-items:center;gap:4px;padding:0 6px;border-bottom:1px solid var(--line2);font-size:11px;color:var(--sub);white-space:nowrap}
.lane-label.video{flex:1;min-height:52px}
.lane-label.audio{height:30px;flex:none}

.lane-label.overlay{height:26px;flex:none;display:flex;align-items:center;gap:5px;padding:0 6px;font-size:11px;line-height:1}
.lane-label.overlay .dot{width:6px;height:6px;border-radius:50%;background:var(--ov);flex:none}
.lane-label.overlay.t1{--ov:var(--accent)}
.lane-label.overlay.t2{--ov:var(--success)}
.lane-label.overlay.t3{--ov:var(--warning)}
.lane-label.overlay b{color:var(--ov);line-height:1}
.lane-label.overlay .mute{margin-left:auto;width:16px;height:16px;padding:0}
.lane-label b{font-weight:500;min-width:0;overflow:hidden;text-overflow:ellipsis}
.lane-label .mute{margin-left:auto;width:18px;height:18px;padding:0;border-radius:3px;display:inline-flex;align-items:center;justify-content:center;color:var(--muted);flex:none;border:0;background:none;cursor:pointer}
.lane-label .mute:hover{background:var(--surface-2);color:var(--ink)}
.lane-label .mute.on{color:var(--danger)}
.lane-label.audio .mic{margin-left:auto}
.lane-label.audio .mute{margin-left:0}
.lane-label .mute svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.3;stroke-linecap:round;stroke-linejoin:round}
.lane-label .readonly{margin-left:auto;flex:none;height:16px;padding:0 3px;border:1px solid var(--line2);border-radius:3px;font-size:11px;line-height:14px;color:var(--muted);font-weight:400;display:inline-flex;align-items:center}
.tl-scroll{flex:1;min-width:0;overflow-x:scroll;overflow-y:hidden;scrollbar-width:thin;scrollbar-color:var(--line-strong) transparent;position:relative;overscroll-behavior-x:contain}
.label-spacer{flex:none}
.tl-scroll.panning{cursor:grabbing;user-select:none}
.tl-scroll::-webkit-scrollbar{height:10px}
.tl-scroll::-webkit-scrollbar-thumb{background:var(--line-strong);border-radius:5px;border:2px solid transparent;background-clip:padding-box}
.tl-scroll::-webkit-scrollbar-thumb:hover{background:var(--muted);background-clip:padding-box}
.tl-scroll::-webkit-scrollbar-track{background:transparent}
.tl-content{position:relative;min-width:100%;height:100%;display:flex;flex-direction:column}
.ruler{height:24px;flex:none;border-bottom:1px solid var(--line);position:relative;background:var(--panel)}
.ruler .tick{position:absolute;top:0;bottom:0;border-left:1px solid var(--line2)}
.ruler .tick:after{content:"";position:absolute;left:-1px;bottom:0;width:1px;height:8px;background:var(--line-strong)}
.ruler .tick.minor{opacity:.55}
.ruler .tick.minor:after{height:5px;background:var(--line2)}
.ruler .tick span{position:absolute;left:4px;top:3px;font-size:11px;line-height:16px;color:var(--muted);font-family:Consolas,monospace;white-space:nowrap}
.lane{position:relative;border-bottom:1px solid var(--line2);background:var(--paper)}
.lane.video{flex:1;min-height:52px;background:repeating-linear-gradient(135deg,transparent 0 7px,var(--line2) 7px 8px),var(--paper)}
.lane.audio{height:30px;flex:none}
.lane.overlay{height:26px;flex:none}
.ov-block{position:absolute;top:auto;height:15px;display:flex;align-items:center;gap:4px;padding:0 7px;border-radius:3px;border:1px solid var(--ov-border,var(--line-strong));background:var(--ov-soft,var(--card));color:var(--ov-ink,var(--sub));font-size:11px;line-height:13px;cursor:grab;overflow:hidden}
.ov-block:active{cursor:grabbing}
.ov-block b{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ov-handle{position:absolute;top:0;bottom:0;width:7px;cursor:ew-resize;opacity:0}
.ov-handle::after{content:'';position:absolute;top:3px;bottom:3px;left:2px;width:2px;border-radius:1px;background:currentColor}
.ov-handle.l{left:0}
.ov-handle.r{right:0}
.ov-block:hover .ov-handle,.ov-block.on .ov-handle{opacity:.9}
.ov-hint{position:absolute;left:10px;top:6px;font-size:11px;color:var(--muted);pointer-events:none}
.ov-block.t1{--ov:var(--accent);--ov-border:var(--accent-border);--ov-soft:var(--accent-soft);--ov-ink:var(--accent-deep)}
.ov-block.t2{--ov:var(--success);--ov-border:var(--success-border);--ov-soft:var(--success-soft);--ov-ink:var(--success)}
.ov-block.t3{--ov:var(--warning);--ov-border:var(--warning-border);--ov-soft:var(--warning-soft);--ov-ink:var(--warning)}
.ov-block.on{border-color:var(--ink)}
.ov-range{position:absolute;top:0;bottom:0;z-index:2;background:repeating-linear-gradient(135deg,transparent 0 4px,color-mix(in srgb,var(--accent) 55%,transparent) 4px 5px),color-mix(in srgb,var(--accent) 26%,transparent);border-left:1px solid var(--line-strong);border-right:1px solid var(--line-strong);pointer-events:none}
.ov-kf{position:absolute;bottom:1px;width:4px;height:4px;transform:rotate(45deg);background:var(--ov,var(--accent));pointer-events:none;opacity:.9}
.lane.muted .clip{opacity:.42;filter:saturate(.4)}
.shot-block{position:absolute;top:4px;bottom:4px;border-radius:4px;overflow:hidden;box-shadow:inset -1px 0 0 var(--line-strong);background:var(--card);cursor:pointer}
.shot-block:hover{outline:1px solid var(--accent-border);outline-offset:-1px}
.shot-block.on{outline:1px solid var(--accent);outline-offset:-1px;box-shadow:none}
.shot-block .film{position:absolute;inset:0;background-repeat:no-repeat;background-position:center;background-size:cover;opacity:.78}
.shot-block .strip{position:absolute;inset:0;display:flex;overflow:hidden}
.shot-block .strip img{flex:1;min-width:0;height:100%;object-fit:cover;opacity:.78;display:block}
.shot-block .shade{position:absolute;inset:0;background:linear-gradient(transparent 40%,rgba(0,0,0,.62));pointer-events:none}
.shot-block .range-sel{position:absolute;top:0;bottom:0;z-index:3;background:repeating-linear-gradient(135deg,transparent 0 5px,color-mix(in srgb,var(--accent) 55%,transparent) 5px 6px),color-mix(in srgb,var(--accent) 24%,transparent);border-left:1px solid var(--line-strong);border-right:1px solid var(--line-strong);cursor:ew-resize}
.shot-block .lab{position:absolute;left:5px;right:5px;bottom:3px;display:flex;align-items:center;gap:4px;font-size:11px;color:#fff;text-shadow:0 1px 2px rgba(0,0,0,.6)}
.shot-block .lab b{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.shot-block .lab time{margin-left:auto;font-family:Consolas,monospace;font-size:11px;opacity:.8}
.shot-seg{position:absolute;top:0;bottom:0;border-left:1px solid rgba(255,255,255,.65);cursor:pointer;box-sizing:border-box}
.shot-seg.first{border-left:0}
.shot-seg:hover{box-shadow:none}
.shot-seg.on{box-shadow:none}
.shot-seg.on .seg-no{background:var(--ink);color:var(--card)}
.shot-seg .seg-no{position:absolute;top:3px;left:4px;height:14px;min-width:14px;padding:0 3px;border-radius:3px;background:rgba(0,0,0,.55);color:#fff;font-size:11px;line-height:14px;text-align:center}
.shot-block.blank{outline:1px dashed var(--line-strong);outline-offset:-1px;box-shadow:none;background:repeating-linear-gradient(135deg,var(--paper) 0 6px,var(--line2) 6px 7px)}
.shot-block.blank .shade{display:none}
.shot-block.blank .lab{color:var(--muted);text-shadow:none}
.shot-block.blank.on{outline:1px solid var(--accent)}
.shot-block.free{outline:1px dashed var(--accent-border);outline-offset:-1px}
.shot-block.free:hover{outline:1px solid var(--accent-border)}
.shot-block.free.on{outline:1px solid var(--accent);box-shadow:none}
.clip{position:absolute;top:3px;height:24px;border-radius:4px;border:1px solid var(--line-strong);background:var(--surface-2);overflow:hidden;cursor:grab;min-width:10px}
.clip.linked{cursor:default}
.clip.lane-dialogue{--c:var(--accent);border-color:var(--accent-border);background:var(--accent-soft);color:var(--accent-deep)}
.clip.lane-ambient{--c:var(--info);border-color:var(--info-border);background:var(--info-soft);color:var(--info)}
.clip.lane-music{--c:var(--warning);border-color:var(--warning-border);background:var(--warning-soft);color:var(--warning)}
.clip.lane-sfx{--c:var(--success);border-color:var(--success-border);background:var(--success-soft);color:var(--success)}
.clip canvas{position:absolute;inset:0;width:100%;height:100%;opacity:.32;pointer-events:none}
:global([data-theme="light"] .clip canvas){opacity:.5}
.clip .handle{position:absolute;top:0;bottom:0;width:8px;cursor:ew-resize;z-index:3;display:none}
.clip .handle.l{left:0}
.tl-auto{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;opacity:.9}
.tl-auto polyline{fill:none;stroke:#FFD27D;stroke-width:1.4;vector-effect:non-scaling-stroke}
.clip .handle.r{right:0}
.clip .handle:after{content:"";position:absolute;top:5px;bottom:5px;width:2px;border-radius:1px;background:var(--c);opacity:.65}
.clip .handle.l:after{left:2px}
.clip .handle.r:after{right:2px}
.clip:hover{border-color:var(--line-strong)}
.clip.on,.clip.on:hover{border-color:var(--ink);outline:none}
.clip.on .handle{display:block}
.clip.linked.on .handle{display:none}
.clip.muted{opacity:.45}
.clip .cut-mark{position:absolute;top:0;bottom:0;width:1px;background:var(--card);opacity:.55;z-index:1;box-shadow:0 0 0 1px rgba(0,0,0,.12)}
.playhead{position:absolute;top:0;bottom:0;width:1px;background:var(--accent);z-index:6;pointer-events:none;left:0}
.playhead:before{content:"";position:absolute;left:-4px;top:0;width:9px;height:9px;background:var(--accent);clip-path:polygon(0 0,100% 0,50% 100%)}
.snap-line{position:absolute;top:24px;bottom:0;width:1px;background:var(--warning);opacity:.9;z-index:5;pointer-events:none}
.tl-pv-band{position:absolute;top:24px;bottom:0;background:var(--accent-soft);border-left:1px solid var(--line-strong);border-right:1px solid var(--line-strong);pointer-events:none;z-index:1;opacity:.7}
.tl-pv-bar{position:absolute;top:2px;z-index:7;display:flex;align-items:center;gap:6px;padding:2px 4px 2px 8px;border-radius:5px;background:var(--panel);border:1px solid var(--line-strong);color:var(--ink);font-size:11px;box-shadow:0 2px 8px rgba(0,0,0,.18);white-space:nowrap}
.tl-pv-bar span{color:var(--sub);font-variant-numeric:tabular-nums}
.tl-pv-bar button{padding:1px 6px;font-size:11px;border:0;border-radius:4px;background:var(--surface-2);color:var(--ink);cursor:pointer}
.tl-pv-bar button:hover{background:var(--line)}
.tl-pv-bar .x{padding:1px 5px;color:var(--muted)}
.master{width:54px;flex:none;border-left:1px solid var(--line);background:var(--panel);display:flex;flex-direction:column;align-items:center;padding:8px 4px 7px;gap:4px;min-height:0}
.master-head{width:100%;display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:11px;white-space:nowrap}
.master-body{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;gap:3px;padding:4px 0}
.master-scale{height:100%;min-height:70px;max-height:150px;width:21px;padding:5px 0;display:flex;flex-direction:column;justify-content:space-between;align-items:flex-end;font:9px/1 Consolas,monospace;color:var(--muted)}
.master-scale span:nth-child(2){color:var(--sub)}
.master-fader{position:relative;width:18px;height:100%;min-height:70px;max-height:150px;cursor:ns-resize;touch-action:none;outline:none}
.master-fader:focus-visible{outline:1px solid var(--accent);outline-offset:2px;border-radius:3px}
.fader-track{position:absolute;left:7px;top:5px;bottom:5px;width:4px;border-radius:2px;background:var(--line)}
.fader-track:before{content:"";position:absolute;left:-5px;top:0;bottom:0;width:3px;background:repeating-linear-gradient(to bottom,var(--line) 0 1px,transparent 1px 8.333%)}
.fader-fill{position:absolute;left:0;right:0;bottom:0;border-radius:2px;background:var(--accent)}
.fader-detent{position:absolute;left:-3px;right:-3px;top:16.7%;height:1px;background:var(--line)}
.fader-thumb{position:absolute;left:0;width:18px;height:8px;border-radius:2px;background:var(--card);border:1px solid var(--accent-border);box-shadow:0 1px 2px rgba(0,0,0,.12)}
.master-val{font:11px/1 Consolas,monospace;color:var(--sub);font-weight:400;white-space:nowrap}
.norm-row{display:flex;align-items:center;gap:4px;height:18px;border:0;background:none;padding:0;cursor:pointer;font-family:inherit;color:var(--muted);font-size:11px;white-space:nowrap}
.norm-row i{position:relative;width:24px;height:13px;border-radius:7px;background:var(--line);flex:none;transition:background .15s}
.norm-row i:after{content:"";position:absolute;left:2px;top:2px;width:9px;height:9px;border-radius:50%;background:var(--card);transition:left .15s}
.norm-row:hover{color:var(--ink)}
.norm-row.on{color:var(--ink)}
.norm-row.on i{background:var(--ink)}
.norm-row.on i:after{left:13px;background:#fff}
.context{position:fixed;z-index:900;min-width:178px;padding:5px;border-radius:12px;border:1px solid var(--line);background:var(--card);box-shadow:var(--shadow-modal)}
.context button{width:100%;height:30px;display:flex;align-items:center;gap:8px;padding:0 8px;border-radius:8px;font-size:12px;color:var(--ink);text-align:left;border:0;background:none;cursor:pointer}
.context button:hover{background:var(--menu-hover)}
.context button:disabled{opacity:.4;cursor:not-allowed}
.context button:disabled:hover{background:transparent}
.context button.danger{color:var(--danger)}
</style>
