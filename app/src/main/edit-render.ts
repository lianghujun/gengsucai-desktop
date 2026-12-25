import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { DatabaseSync } from 'node:sqlite'
import type {
  AiEditBundle,
  AiEditDialogueCue,
  AiEditEffects,
  AiEditFreeClipView,
  AiEditOverlayKeyframe,
  AiEditOverlayView,
  AiEditRenderResult,
  AiEditSegment,
  AiEditTransition,
  AiEditValidation,
  AiTimelineBundle,
  AiTimelineClip,
  RenderPreset,
  RenderQuality,
  RenderSettings,
  SubtitleStyle
} from '../shared/ai'
import { DEFAULT_EDIT_EFFECTS, normalizeSubtitleStyle, RENDER_PRESET_SIZE, RENDER_QUALITY_CRF } from '../shared/ai'
import { aiFrameSize } from '../shared/ai'
import { automationVolume, renderMixdownFromBundle } from './timeline-mix'
import { probeVideoMedia } from './shot-frames'
import { isFullRender } from './edit-render-state'
import { dialogueSpeechMs } from './dialogue-timeline'

export interface EditRenderOptions {
  ffmpeg: string
  preview?: boolean
  subtitleStyle?: SubtitleStyle
  render?: Partial<RenderSettings>
  preset?: RenderPreset
  quality?: RenderQuality
  fps?: number
  crf?: number
  shotIds?: number[]
  fromMs?: number
  toMs?: number
  coverMs?: number
  signal?: AbortSignal
  onProgress?: (progress: number, detail?: string) => void
}

interface RunResult {
  code: number | null
  stdout: string
  stderr: string
}

interface VideoCodec {
  name: string
  args: string[]
}

interface RenderClip {
  outlineId: number
  shotIndex: number
  title: string
  segment: AiEditSegment
  segmentIndex: number
  takeRel: string | null
  takeKind: 'video' | 'image' | null
  sourceAbs: string
  isImage: boolean
  isFree: boolean
  isGap: boolean
  isBlank: boolean
  startMs: number
  sourceDurationMs: number
  inMs: number
  outMs: number
  durationMs: number
  transition: AiEditTransition
  transitionMs: number
  subtitle: string
  cues: AiEditDialogueCue[]
  dropFirstFrame: boolean
}

const PREFERRED_ENCODERS = ['libx264', 'libopenh264', 'h264_mf', 'h264_nvenc', 'h264_qsv', 'h264_amf', 'mpeg4']
const XFADE_NAMES: Record<AiEditTransition, string> = {
  cut: 'fade',
  // xfade 的 dissolve 是随机噪点溶解，写实剧里像粒子特效；叠化用平滑交叉淡化
  dissolve: 'fade',
  fade: 'fadeblack',
  wipeleft: 'wipeleft',
  wiperight: 'wiperight',
  slideleft: 'slideleft',
  slideright: 'slideright',
  zoomin: 'zoomin'
}

export function chooseVideoEncoder(listing: string): string {
  for (const name of PREFERRED_ENCODERS) {
    if (new RegExp(`(^|\\s)${name}(\\s|$)`, 'm').test(listing)) return name
  }
  return 'libx264'
}

function codecArgs(name: string, preview: boolean, crf?: number): VideoCodec {
  if (name === 'libx264') {
    const value = Number.isFinite(Number(crf)) ? Math.max(0, Math.min(51, Math.round(Number(crf)))) : (preview ? 28 : 20)
    return { name, args: ['-c:v', name, '-preset', preview ? 'ultrafast' : 'veryfast', '-crf', String(value)] }
  }
  if (name === 'mpeg4') return { name, args: ['-c:v', name, '-q:v', preview ? '7' : '4'] }
  return { name, args: ['-c:v', name, '-b:v', preview ? '2M' : '8M'] }
}

async function probeFfmpeg(ffmpeg: string, preview: boolean, crf?: number, signal?: AbortSignal): Promise<{ codec: VideoCodec; subtitles: boolean }> {
  const [encoders, filters] = await Promise.all([
    run(ffmpeg, ['-hide_banner', '-encoders'], 20000, undefined, signal),
    run(ffmpeg, ['-hide_banner', '-filters'], 20000, undefined, signal)
  ])
  const name = chooseVideoEncoder(encoders.stdout + encoders.stderr)
  const listing = filters.stdout + filters.stderr
  return { codec: codecArgs(name, preview, crf), subtitles: /(^|\s)subtitles(\s|$)/m.test(listing) }
}

function cancelledError(): Error {
  const error = new Error('渲染已取消')
  ;(error as any).renderCancelled = true
  return error
}

function run(cmd: string, args: string[], timeoutMs: number, cwd?: string, signal?: AbortSignal): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(cancelledError()); return }
    const child = spawn(cmd, args, { windowsHide: true, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let settled = false
    let timer: NodeJS.Timeout
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = () => {
      try { child.kill() } catch {}
      finish(() => reject(cancelledError()))
    }
    timer = setTimeout(() => {
      try { child.kill() } catch {}
      finish(() => reject(new Error('渲染超时')))
    }, timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', chunk => { stdout += String(chunk) })
    child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-12000) })
    child.on('error', error => finish(() => reject(new Error(`无法启动 FFmpeg：${error.message}`))))
    child.on('close', code => finish(() => resolve({ code, stdout, stderr })))
  })
}

function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2)
}

function seconds(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(3)
}

function safeSegment(key: string): string {
  return key.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'shot'
}

function stamp(ms: number): string {
  const total = Math.max(0, Math.floor(ms))
  const hours = Math.floor(total / 3600000)
  const minutes = Math.floor((total % 3600000) / 60000)
  const secs = Math.floor((total % 60000) / 1000)
  const millis = total % 1000
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(millis).padStart(3, '0')}`
}

function speechMs(text: string): number {
  return dialogueSpeechMs(text)
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function resolveInside(root: string, rel: string): string {
  const base = path.resolve(root)
  const abs = path.resolve(base, rel)
  return abs === base || abs.startsWith(base + path.sep) ? abs : ''
}

function effectsOf(segment: AiEditSegment | null | undefined): AiEditEffects {
  return { ...DEFAULT_EDIT_EFFECTS, ...(segment?.effects || {}) }
}

function expandShot(shot: AiEditBundle['shots'][number], shotIndex: number, root = ''): RenderClip[] {
  const out: RenderClip[] = []
  const segments = Array.isArray(shot.segmentViews) && shot.segmentViews.length
    ? shot.segmentViews
    : [{ ...shot, durationMs: shot.durationMs, sourceDurationMs: shot.sourceDurationMs, take: null }]
  const allLines = segments.flatMap(segment => segment.subtitle.split('\n').map(line => line.trim()).filter(Boolean))
  const aligned = shot.dialogue.length === allLines.length
  let lineIndex = 0
  let shotCursor = Math.max(0, Number(shot.startMs) || 0)
  for (const [segmentIndex, segment] of segments.entries()) {
    const lines = segment.subtitle.split('\n').map(line => line.trim()).filter(Boolean)
    const cueSlice = aligned ? shot.dialogue.slice(lineIndex, lineIndex + lines.length) : []
    lineIndex += lines.length
    const take = segment.take || null
    const firstRel = segmentIndex === 0 ? shot.firstRel : null
    const firstUsable = !!firstRel && (!root || fs.existsSync(path.join(root, firstRel)))
    const takeRel = take?.relPath || (firstUsable ? firstRel : null)
    const isImage = !take || take.kind === 'image'
    const isBlank = !take && !takeRel
    const speed = clamp(Number(effectsOf(segment).speed) || 1, 0.25, 4)
    const duration = Math.max(200, Math.round((segment.outMs - segment.inMs) / speed))
    out.push({
      outlineId: shot.outlineId,
      shotIndex,
      title: `镜头 ${shotIndex + 1}`,
      segment,
      segmentIndex,
      takeRel,
      takeKind: take?.kind || (takeRel ? 'image' : null),
      sourceAbs: '',
      isImage,
      isFree: false,
      isGap: false,
      isBlank,
      startMs: shotCursor,
      sourceDurationMs: Math.max(500, segment.sourceDurationMs || shot.sourceDurationMs || segment.outMs),
      inMs: segment.inMs,
      outMs: segment.outMs,
      durationMs: duration,
      transition: segment.transition,
      transitionMs: segment.transitionMs,
      subtitle: segment.subtitle,
      cues: cueSlice,
      dropFirstFrame: false
    })
    shotCursor += duration
  }
  return out
}

function freeClipRender(clip: AiEditFreeClipView, streamIndex: number): RenderClip {
  const take = clip.take
  const speed = clamp(Number(clip.effects?.speed) || 1, 0.25, 4)
  const duration = Math.max(100, Math.round((clip.outMs - clip.inMs) / speed))
  return {
    outlineId: clip.sourceOutlineId == null ? 0 : Number(clip.sourceOutlineId),
    shotIndex: streamIndex,
    title: clip.label ? `帧段 · ${clip.label}` : '帧段',
    segment: {
      id: clip.id,
      takeResultId: clip.takeResultId,
      inMs: clip.inMs,
      outMs: clip.outMs,
      transition: clip.transition,
      transitionMs: clip.transitionMs,
      subtitle: clip.subtitle,
      effects: { ...clip.effects },
      audio: clip.audio,
      subtitleTiming: null
    },
    segmentIndex: 0,
    takeRel: take?.relPath || null,
    takeKind: take?.kind || null,
    sourceAbs: '',
    isImage: !take || take.kind === 'image',
    isFree: true,
    isGap: false,
    isBlank: false,
    startMs: Math.max(0, Number(clip.startMs) || 0),
    sourceDurationMs: Math.max(500, clip.sourceDurationMs || clip.outMs),
    inMs: clip.inMs,
    outMs: clip.outMs,
    durationMs: duration,
    transition: clip.transition,
    transitionMs: clip.transitionMs,
    subtitle: clip.subtitle,
    cues: [],
    dropFirstFrame: false
  }
}

function expandClips(bundle: AiEditBundle, root = ''): RenderClip[] {
  const entries: { start: number; kind: 'shot' | 'clip'; index: number }[] = []
  bundle.shots.forEach((shot, index) => entries.push({ start: Math.max(0, Number(shot.startMs) || 0), kind: 'shot', index }))
  ;(bundle.clips || []).forEach((clip, index) => entries.push({ start: Math.max(0, Number(clip.startMs) || 0), kind: 'clip', index }))
  entries.sort((a, b) => a.start - b.start || (a.kind === b.kind ? a.index - b.index : a.kind === 'shot' ? -1 : 1))
  const clips: RenderClip[] = []
  for (const [streamIndex, entry] of entries.entries()) {
    if (entry.kind === 'shot') clips.push(...expandShot(bundle.shots[entry.index], entry.index, root))
    else clips.push(freeClipRender((bundle.clips || [])[entry.index], streamIndex))
  }
  return withGaps(clips)
}

function gapClip(gapMs: number, shotIndex: number): RenderClip {
  return {
    outlineId: 0,
    shotIndex,
    title: '空档',
    segment: {
      id: `gap-${shotIndex}`,
      takeResultId: null,
      inMs: 0,
      outMs: 0,
      transition: 'cut',
      transitionMs: 0,
      subtitle: '',
      effects: { ...DEFAULT_EDIT_EFFECTS },
      audio: 'mix',
      subtitleTiming: null
    },
    segmentIndex: 0,
    takeRel: null,
    takeKind: null,
    sourceAbs: '',
    isImage: false,
    isFree: false,
    isGap: true,
    isBlank: false,
    startMs: 0,
    sourceDurationMs: gapMs,
    inMs: 0,
    outMs: 0,
    durationMs: gapMs,
    transition: 'cut',
    transitionMs: 0,
    subtitle: '',
    cues: [],
    dropFirstFrame: false
  }
}

function withGaps(clips: RenderClip[]): RenderClip[] {
  const out: RenderClip[] = []
  let nominalEnd = 0
  for (const [index, clip] of clips.entries()) {
    if (clip.segmentIndex === 0 || index === 0) {
      const gap = Math.max(0, clip.startMs - nominalEnd)
      if (gap > 0) out.push(gapClip(gap, clip.shotIndex))
      nominalEnd = Math.max(nominalEnd, clip.startMs)
    }
    out.push(clip)
    nominalEnd += clip.durationMs
  }
  return out
}

function transitionOverlap(clip: RenderClip): number {
  return clip.transition === 'cut' ? 0 : clamp(Number(clip.transitionMs) || 350, 100, 1500)
}

// 成片时间线按镜头顺次排布：转场用前一段克隆尾帧在边界内完成，不缩短时长，避免音频/字幕错位。
function layoutClips(clips: RenderClip[]): { startMs: number; endMs: number }[] {
  let cursor = 0
  return clips.map(clip => {
    const startMs = cursor
    cursor += clip.durationMs
    return { startMs, endMs: cursor }
  })
}

function applyRange(clips: RenderClip[], fromMs: number | undefined, toMs: number | undefined): RenderClip[] {
  const from = Math.max(0, Number(fromMs) || 0)
  const to = Number(toMs) > 0 ? Number(toMs) : undefined
  if (from <= 0 && !to) return clips
  const layout = layoutClips(clips)
  const kept: RenderClip[] = []
  for (const [index, clip] of clips.entries()) {
    const slot = layout[index]
    if (to != null && slot.startMs >= to) continue
    if (slot.endMs <= from) continue
    if (clip.isGap) {
      const startMs = Math.max(slot.startMs, from)
      const endMs = Math.min(slot.endMs, to ?? slot.endMs)
      const durationMs = Math.max(0, endMs - startMs)
      if (durationMs >= 100) kept.push({ ...clip, durationMs })
      continue
    }
    const speed = clamp(Number(effectsOf(clip.segment).speed) || 1, 0.25, 4)
    const trimStart = Math.max(0, from - slot.startMs)
    const trimEnd = to == null ? 0 : Math.max(0, slot.endMs - to)
    if (trimStart <= 0 && trimEnd <= 0) {
      kept.push(clip)
      continue
    }
    const inMs = clamp(Math.round(clip.inMs + trimStart * speed), clip.inMs, clip.outMs - 100)
    const outMs = clamp(Math.round(clip.outMs - trimEnd * speed), inMs + 100, clip.outMs)
    const durationMs = Math.max(100, Math.round((outMs - inMs) / speed))
    if (durationMs < 100) continue
    kept.push({ ...clip, inMs, outMs, durationMs, transition: 'cut' })
  }
  if (kept.length) kept[0] = { ...kept[0], transition: from <= 0 && kept[0].transition === 'fade' ? 'fade' : 'cut' }
  return kept
}

const SEAM_FRAME_WIDTH = 64
const SEAM_FRAME_HEIGHT = 36
const SEAM_MAD_LIMIT = 6
const SEAM_DHASH_LIMIT = 4
const SEAM_DHASH_COLUMNS = 9
const SEAM_DHASH_ROWS = 8

function runBinary(cmd: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<{ code: number | null; stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(cancelledError()); return }
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const chunks: Buffer[] = []
    let size = 0
    let stderr = ''
    let settled = false
    let timer: NodeJS.Timeout
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = () => {
      try { child.kill() } catch {}
      finish(() => reject(cancelledError()))
    }
    timer = setTimeout(() => {
      try { child.kill() } catch {}
      finish(() => reject(new Error('渲染超时')))
    }, timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', (chunk: Buffer) => {
      if (size >= 4 * 1024 * 1024) return
      chunks.push(chunk)
      size += chunk.length
    })
    child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4000) })
    child.on('error', error => finish(() => reject(new Error(`无法启动 FFmpeg：${error.message}`))))
    child.on('close', code => finish(() => resolve({ code, stdout: Buffer.concat(chunks), stderr })))
  })
}

async function sampleBoundaryFrame(ffmpeg: string, file: string, atMs: number, signal?: AbortSignal): Promise<Uint8Array | null> {
  const args = ['-hide_banner', '-loglevel', 'error']
  if (atMs > 0) args.push('-ss', seconds(atMs))
  args.push(
    '-i', file,
    '-frames:v', '1',
    '-vf', `scale=${SEAM_FRAME_WIDTH}:${SEAM_FRAME_HEIGHT}:flags=area`,
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'
  )
  try {
    const result = await runBinary(ffmpeg, args, 15000, signal)
    const frameBytes = SEAM_FRAME_WIDTH * SEAM_FRAME_HEIGHT * 3
    if (result.code !== 0 || result.stdout.length < frameBytes) return null
    return result.stdout.subarray(0, frameBytes)
  } catch {
    return null
  }
}

function dhashCells(pixels: Uint8Array): Float64Array {
  const gray = new Float64Array(SEAM_FRAME_WIDTH * SEAM_FRAME_HEIGHT)
  for (let i = 0; i < gray.length; i++) {
    const offset = i * 3
    gray[i] = 0.299 * pixels[offset] + 0.587 * pixels[offset + 1] + 0.114 * pixels[offset + 2]
  }
  const cells = new Float64Array(SEAM_DHASH_COLUMNS * SEAM_DHASH_ROWS)
  for (let row = 0; row < SEAM_DHASH_ROWS; row++) {
    const y0 = Math.floor(row * SEAM_FRAME_HEIGHT / SEAM_DHASH_ROWS)
    const y1 = Math.floor((row + 1) * SEAM_FRAME_HEIGHT / SEAM_DHASH_ROWS)
    for (let col = 0; col < SEAM_DHASH_COLUMNS; col++) {
      const x0 = Math.floor(col * SEAM_FRAME_WIDTH / SEAM_DHASH_COLUMNS)
      const x1 = Math.floor((col + 1) * SEAM_FRAME_WIDTH / SEAM_DHASH_COLUMNS)
      let total = 0
      let count = 0
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          total += gray[y * SEAM_FRAME_WIDTH + x]
          count++
        }
      }
      cells[row * SEAM_DHASH_COLUMNS + col] = count ? total / count : 0
    }
  }
  return cells
}

function seamFrameSimilar(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i])
  if (diff / a.length > SEAM_MAD_LIMIT) return false
  const ca = dhashCells(a)
  const cb = dhashCells(b)
  let distance = 0
  for (let row = 0; row < SEAM_DHASH_ROWS; row++) {
    for (let col = 0; col < SEAM_DHASH_COLUMNS - 1; col++) {
      const index = row * SEAM_DHASH_COLUMNS + col
      if ((ca[index] > ca[index + 1]) !== (cb[index] > cb[index + 1])) distance++
    }
  }
  return distance <= SEAM_DHASH_LIMIT
}

function seamCandidate(prev: RenderClip, cur: RenderClip, root: string): { prevFile: string; curFile: string } | null {
  if (prev.isImage || prev.isGap || prev.isBlank || prev.isFree || !prev.takeRel) return null
  if (cur.isImage || cur.isGap || cur.isBlank || cur.isFree || !cur.takeRel) return null
  if (cur.segmentIndex !== 0 || prev.shotIndex === cur.shotIndex || cur.transition !== 'cut') return null
  const prevFile = path.resolve(root, prev.takeRel)
  const curFile = path.resolve(root, cur.takeRel)
  if (prevFile === curFile || !fs.existsSync(prevFile) || !fs.existsSync(curFile)) return null
  return { prevFile, curFile }
}

// 承接（chain）镜头常把上一镜尾帧作为源第 0 帧，直接拼接会连停两帧且首帧偏暗；检测到后仅丢弃该帧并克隆尾帧补齐时长。
async function markChainedSeams(ffmpeg: string, clips: RenderClip[], root: string, fps: number, signal?: AbortSignal): Promise<RenderClip[]> {
  if (clips.length < 2) return clips
  const tails = new Map<number, Uint8Array | null>()
  const heads = new Map<number, Uint8Array | null>()
  const marked = clips.slice()
  for (let index = 1; index < clips.length; index++) {
    if (signal?.aborted) throw cancelledError()
    const prev = clips[index - 1]
    const cur = clips[index]
    const pair = seamCandidate(prev, cur, root)
    if (!pair) continue
    try {
      if (!tails.has(index - 1)) tails.set(index - 1, await sampleBoundaryFrame(ffmpeg, pair.prevFile, Math.max(0, prev.outMs - 1000 / fps), signal))
      if (!heads.has(index)) heads.set(index, await sampleBoundaryFrame(ffmpeg, pair.curFile, Math.max(0, cur.inMs), signal))
      const tail = tails.get(index - 1)
      const head = heads.get(index)
      if (!tail || !head || !seamFrameSimilar(tail, head)) continue
      marked[index] = { ...cur, dropFirstFrame: true }
    } catch (error) {
      if (signal?.aborted) throw error
      // 检测失败、超时或 FFmpeg 不可用不阻断渲染，按普通接缝继续
    }
  }
  return marked
}

function subtitleLinesForClip(clip: RenderClip, startMs: number): { startMs: number; endMs: number; text: string }[] {
  const texts = clip.subtitle.split('\n').map(line => line.trim()).filter(Boolean)
  if (!texts.length || clip.durationMs <= 0) return []
  const cap = startMs + clip.durationMs - 40
  const timing = Array.isArray(clip.segment.subtitleTiming) ? clip.segment.subtitleTiming : null
  if (timing && timing.length) {
    const events: { startMs: number; endMs: number; text: string }[] = []
    let cursor = startMs + 60
    for (const [index, text] of texts.entries()) {
      const cue = timing[index]
      const lineStart = cue ? clamp(startMs + cue.startMs, startMs, Math.max(startMs, cap - 240)) : cursor
      const next = timing[index + 1]
      const lineEnd = next
        ? clamp(startMs + next.startMs - 80, lineStart + 240, cap)
        : Math.min(cap, lineStart + speechMs(text) + 120)
      events.push({ startMs: lineStart, endMs: Math.max(lineStart + 240, lineEnd), text })
      cursor = lineEnd + 40
    }
    return events
  }
  const aligned = clip.cues.length === texts.length
    ? clip.cues.map(cue => cue.startMs == null ? null : Math.max(0, cue.startMs - clip.inMs))
    : null
  if (aligned && aligned.some(value => value != null)) {
    const events: { startMs: number; endMs: number; text: string }[] = []
    const cueTime = (value: number) => startMs + Math.max(0, Math.min(value, clip.durationMs - 100))
    let cursor = startMs + 80
    for (const [index, text] of texts.entries()) {
      const cueStart = aligned[index]
      const lineStart = Math.max(startMs, Math.min(Math.max(cursor, cueStart == null ? cursor : cueTime(cueStart)), cap - 240))
      const nextCue = aligned[index + 1]
      const nextStart = nextCue == null ? null : cueTime(nextCue)
      const lineEnd = Math.max(lineStart + 240, Math.min(cap, nextStart == null ? lineStart + speechMs(text) + 120 : nextStart - 80))
      const event = { startMs: lineStart, endMs: Math.min(cap, lineEnd), text }
      events.push(event)
      cursor = event.endMs + 40
    }
    return events
  }
  let cursor = startMs + 60
  return texts.map(text => {
    const event = { startMs: Math.max(startMs, Math.min(cursor, cap - 240)), endMs: 0, text }
    event.endMs = Math.min(cap, event.startMs + Math.max(240, speechMs(text) + 120))
    cursor = event.endMs + 60
    return event
  })
}

function subtitleEvents(clips: RenderClip[]): { startMs: number; endMs: number; text: string }[] {
  const events: { startMs: number; endMs: number; text: string }[] = []
  const layout = layoutClips(clips)
  for (const [index, clip] of clips.entries()) {
    events.push(...subtitleLinesForClip(clip, layout[index].startMs))
  }
  return events
}

function srtClips(bundle: AiEditBundle): RenderClip[] {
  return expandClips(bundle)
}

export function buildSrt(bundle: AiEditBundle, useOverlap: boolean): { srt: string; events: { startMs: number; endMs: number; text: string }[]; totalMs: number } {
  const clips = srtClips(bundle)
  const events = subtitleEvents(clips)
  const srt = events.map((line, index) => `${index + 1}\n${stamp(line.startMs)} --> ${stamp(line.endMs)}\n${line.text}\n`).join('\n')
  const layout = layoutClips(clips)
  const totalMs = layout[layout.length - 1]?.endMs || 0
  return { srt, events, totalMs }
}

function assEscape(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/{/g, '\\{').replace(/}/g, '\\}').replace(/\r?\n/g, '\\N')
}

function assTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms))
  const hours = Math.floor(total / 3600000)
  const minutes = Math.floor((total % 3600000) / 60000)
  const secs = Math.floor((total % 60000) / 1000)
  const centis = Math.floor((total % 1000) / 10)
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`
}

function hexToAssColor(hex: string): string {
  const value = String(hex || '#FFFFFF').replace('#', '')
  const full = value.length === 3 ? value.split('').map(char => char + char).join('') : value.padEnd(6, 'F').slice(0, 6)
  const r = full.slice(0, 2)
  const g = full.slice(2, 4)
  const b = full.slice(4, 6)
  return `&H00${b}${g}${r}&`
}

function alphaTag(opacity: number): string {
  const alpha = Math.round((1 - clamp(Number(opacity) || 1, 0, 1)) * 255)
  return `&H${alpha.toString(16).padStart(2, '0').toUpperCase()}&`
}

function textOverlayLines(overlay: AiEditOverlayView, width: number, height: number, short: number): string[] {
  const text = overlay.text.trim()
  if (!text) return []
  const keys = Array.isArray(overlay.keyframes) ? overlay.keyframes : []
  const fadeIn = overlay.fadeInMs > 0 ? Math.round(overlay.fadeInMs / 10) : 0
  const fadeOut = overlay.fadeOutMs > 0 ? Math.round(overlay.fadeOutMs / 10) : 0
  const staticLine = (x: number, y: number, fs: number, alpha: string, fade: string) =>
    `Dialogue: 1,${assTime(overlay.startMs)},${assTime(overlay.endMs)},Default,,0,0,0,,{\\an5\\pos(${Math.round(x)},${Math.round(y)})\\fs${fs}\\c${hexToAssColor(overlay.color)}\\alpha${alpha}\\bord2\\shad0${fade}}${assEscape(text)}`
  if (!keys.length) {
    const px = Math.max(10, Math.round(short * overlay.fontPct / 100))
    const fade = fadeIn + fadeOut > 0 ? `\\fad(${fadeIn},${fadeOut})` : ''
    return [staticLine(width * overlay.xPct / 100, height * overlay.yPct / 100, px, alphaTag(overlay.opacity), fade)]
  }
  const span = Math.max(200, overlay.endMs - overlay.startMs)
  const points = keys.map(key => ({
    t: Math.min(span, Math.max(0, Number(key.tMs) || 0)),
    x: clamp(Number(key.xPct), 0, 100),
    y: clamp(Number(key.yPct), 0, 100),
    opacity: clamp(Number(key.opacity), 0.05, 1),
    fontPct: clamp(Number(key.fontPct), 2, 20)
  })).sort((a, b) => a.t - b.t)
  const bounds = [...points]
  if (bounds[0].t > 0) bounds.unshift({ ...bounds[0], t: 0 })
  const lastPoint = bounds[bounds.length - 1]
  if (lastPoint.t < span) bounds.push({ ...lastPoint, t: span })
  const lines: string[] = []
  for (let index = 0; index < bounds.length - 1; index++) {
    const a = bounds[index]
    const b = bounds[index + 1]
    if (b.t <= a.t) continue
    const startMs = overlay.startMs + a.t
    const endMs = overlay.startMs + b.t
    const dur = Math.max(10, Math.round(endMs - startMs))
    const x1 = width * a.x / 100
    const y1 = height * a.y / 100
    const x2 = width * b.x / 100
    const y2 = height * b.y / 100
    const fs1 = Math.max(10, Math.round(short * a.fontPct / 100))
    const fs2 = Math.max(10, Math.round(short * b.fontPct / 100))
    const alpha1 = alphaTag(a.opacity)
    const alpha2 = alphaTag(b.opacity)
    const move = Math.round(x1) !== Math.round(x2) || Math.round(y1) !== Math.round(y2)
      ? `\\move(${Math.round(x1)},${Math.round(y1)},${Math.round(x2)},${Math.round(y2)})`
      : `\\pos(${Math.round(x1)},${Math.round(y1)})`
    const anim = [
      alpha1 === alpha2 ? '' : `\\t(0,${dur},\\alpha${alpha2})`,
      fs1 === fs2 ? '' : `\\t(0,${dur},\\fs${fs2})`
    ].join('')
    const first = index === 0
    const last = index === bounds.length - 2
    const fade = first || last ? `\\fad(${first ? fadeIn : 0},${last ? fadeOut : 0})` : ''
    const tags = `{\\an5${move}\\fs${fs1}\\c${hexToAssColor(overlay.color)}\\alpha${alpha1}\\bord2\\shad0${anim}${fade}}`
    lines.push(`Dialogue: 1,${assTime(startMs)},${assTime(endMs)},Default,,0,0,0,,${tags}${assEscape(text)}`)
  }
  return lines
}

function buildAss(
  events: { startMs: number; endMs: number; text: string }[],
  textOverlays: AiEditOverlayView[],
  width: number,
  height: number,
  style: SubtitleStyle
): string {
  const short = Math.min(width, height)
  const fontSize = Math.max(16, Math.round(short * style.sizePct / 100))
  const marginV = Math.max(4, Math.round(height * style.bottomPct / 100))
  const alignment = style.position === 'top' ? 8 : style.position === 'middle' ? 5 : 2
  const bgr = `&H00${style.color.slice(5, 7)}${style.color.slice(3, 5)}${style.color.slice(1, 3)}`.toUpperCase()
  const eventLines = events.map(line => `Dialogue: 0,${assTime(line.startMs)},${assTime(line.endMs)},Default,,0,0,0,,${assEscape(line.text)}`)
  for (const overlay of textOverlays) eventLines.push(...textOverlayLines(overlay, width, height, short))
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${style.font || 'Microsoft YaHei'},${fontSize},${bgr},&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,${style.stroke},0,${alignment},40,40,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${eventLines.join('\n')}
`
}

function atempoChain(speed: number): string {
  const filters: string[] = []
  let value = speed
  while (value > 2) { filters.push('atempo=2'); value /= 2 }
  while (value < 0.5) { filters.push('atempo=0.5'); value /= 0.5 }
  if (Math.abs(value - 1) > 0.001) filters.push(`atempo=${value.toFixed(3)}`)
  return filters.length ? filters.join(',') : 'anull'
}

function filterPath(abs: string): string {
  return abs.replace(/\\/g, '/').replace(/:/g, '\\:')
}

function effectFilters(effects: AiEditEffects, width: number, height: number, fps: number, durationMs: number, lutAbs = ''): string[] {
  const speed = clamp(Number(effects.speed) || 1, 0.25, 4)
  const zoom = clamp(Number(effects.zoom) || 1, 1, 3)
  const zoomX = clamp(Number(effects.zoomX) || 0, -50, 50)
  const zoomY = clamp(Number(effects.zoomY) || 0, -50, 50)
  const filters = effects.fill
    ? [
        `scale=${width}:${height}:force_original_aspect_ratio=increase`,
        `crop=${width}:${height}`,
        'setsar=1'
      ]
    : [
        `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`,
        'setsar=1'
      ]
  if (zoom > 1.001) {
    const cropW = Math.round(width / zoom)
    const cropH = Math.round(height / zoom)
    const cropX = Math.round((width - cropW) * ((zoomX + 50) / 100))
    const cropY = Math.round((height - cropH) * ((zoomY + 50) / 100))
    filters.push(`crop=${cropW}:${cropH}:${cropX}:${cropY}`, `scale=${width}:${height}`)
  }
  const motion = effects.motion || 'none'
  if (motion !== 'none') {
    const frames = Math.max(2, Math.round((durationMs / 1000) * fps))
    const span = (frames - 1).toFixed(0)
    const p = `min(1,max(0,on/${span}))`
    let z = '1'
    let x = 'iw/2-(iw/zoom/2)'
    let y = 'ih/2-(ih/zoom/2)'
    if (motion === 'pushin') z = `1+0.12*${p}`
    else if (motion === 'pullout') z = `1.12-0.12*${p}`
    else {
      z = '1.12'
      x = motion === 'panleft' ? `(iw-iw/zoom)*${p}` : `(iw-iw/zoom)*(1-${p})`
    }
    filters.push(`zoompan=z='${z}':x='${x}':y='${y}':d=1:s=${width}x${height}:fps=${fps}`)
  }
  if (effects.color === 'warm') filters.push('colorbalance=rs=0.06:bs=-0.06')
  else if (effects.color === 'cool') filters.push('colorbalance=bs=0.06:rs=-0.06')
  if (lutAbs) filters.push(`lut3d=file='${filterPath(lutAbs)}'`)
  const brightness = clamp(Number(effects.brightness) || 0, -100, 100) / 100
  const contrast = 1 + clamp(Number(effects.contrast) || 0, -100, 100) / 100
  const saturation = Math.max(0, 1 + clamp(Number(effects.saturation) || 0, -100, 100) / 100)
  const mono = effects.color === 'mono'
  const satFactor = mono ? 0 : saturation
  if (Math.abs(satFactor - 1) > 0.001) filters.push(`hue=s=${satFactor.toFixed(3)}`)
  if (Math.abs(brightness) > 0.001 || Math.abs(contrast - 1) > 0.001) {
    filters.push(`lutyuv=y='clip((val-128)*${contrast.toFixed(3)}+128+${(brightness * 255).toFixed(1)},0,255)'`)
  }
  const curve = effects.speedCurve || 'none'
  if (curve === 'up' || curve === 'down') {
    const first = curve === 'up' ? speed * 0.6 : speed * 1.4
    const last = curve === 'up' ? speed * 1.4 : speed * 0.6
    const total = Math.max(0.2, durationMs / 1000)
    const slope = (last - first) / total
    const root = (first * first).toFixed(4)
    filters.push(`setpts='((-${first.toFixed(4)}+sqrt(${root}+${(2 * slope).toFixed(4)}*(PTS-STARTPTS)*TB))/${slope.toFixed(4)})/TB'`)
  } else if (Math.abs(speed - 1) > 0.001) filters.push(`setpts=(PTS-STARTPTS)/${speed.toFixed(3)}`)
  else filters.push('setpts=PTS-STARTPTS')
  filters.push(`fps=${fps}`, 'format=yuv420p')
  return filters
}

interface ClipEncodeCache {
  dir: string
  keys: Set<string>
}

function fileStatFingerprint(file: string): { size: number; mtimeMs: number } | null {
  try {
    const stat = fs.statSync(file)
    return { size: stat.size, mtimeMs: Math.round(stat.mtimeMs) }
  } catch {
    return null
  }
}

function clipCacheKey(input: {
  clip: RenderClip
  source: string
  width: number
  height: number
  fps: number
  preview: boolean
  codec: VideoCodec
  effects: AiEditEffects
  lutAbs: string
}): string {
  const { clip, source, width, height, fps, preview, codec, effects, lutAbs } = input
  const lut = lutAbs && fs.existsSync(lutAbs)
    ? { name: path.basename(lutAbs), ...fileStatFingerprint(lutAbs) }
    : null
  return crypto.createHash('sha1').update(JSON.stringify({
    v: 1,
    source: source.replace(/\\/g, '/'),
    sourceStat: fileStatFingerprint(source),
    isImage: clip.isImage,
    inMs: clip.inMs,
    outMs: clip.outMs,
    durationMs: clip.durationMs,
    dropFirstFrame: clip.dropFirstFrame,
    effects,
    lut,
    width,
    height,
    fps,
    preview,
    codec: { name: codec.name, args: codec.args }
  })).digest('hex')
}

async function encodeClip(ffmpeg: string, clip: RenderClip, root: string, tmp: string, index: number, width: number, height: number, fps: number, preview: boolean, codec: VideoCodec, cache?: ClipEncodeCache, signal?: AbortSignal): Promise<string> {
  const target = path.join(tmp, `clip-${String(index + 1).padStart(3, '0')}-${safeSegment(clip.title)}.mp4`)
  if (clip.isGap || clip.isBlank) {
    const result = await run(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', `color=c=black:s=${width}x${height}:r=${fps}:d=${(clip.durationMs / 1000).toFixed(3)}`,
      '-an', ...codec.args, '-pix_fmt', 'yuv420p', '-t', (clip.durationMs / 1000).toFixed(3), '-r', String(fps), target
    ], preview ? 60000 : 180000, undefined, signal)
    if (result.code !== 0 || !fs.existsSync(target)) throw new Error(result.stderr.trim().split('\n').slice(-3).join(' ') || (clip.isGap ? '空档生成失败' : '空镜生成失败'))
    return target
  }
  const source = path.join(root, clip.takeRel || '')
  if (!clip.takeRel || !fs.existsSync(source)) throw new Error(`${clip.title} 缺少可渲染的视频或首帧`)
  const speed = clamp(Number(effectsOf(clip.segment).speed) || 1, 0.25, 4)
  const rawDuration = Math.max(0.2, (clip.outMs - clip.inMs) / 1000)
  const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error']
  if (clip.isImage) args.push('-loop', '1', '-t', (clip.durationMs / 1000).toFixed(3), '-i', source)
  else args.push('-ss', seconds(clip.inMs), '-t', rawDuration.toFixed(3), '-i', source)
  const effects = effectsOf(clip.segment)
  const lutName = effects.lut ? path.basename(String(effects.lut)) : ''
  const lutAbs = lutName ? path.join(root, 'luts', lutName) : ''
  const cacheKey = cache ? clipCacheKey({ clip, source, width, height, fps, preview, codec, effects, lutAbs }) : ''
  const cachedFile = cache && cacheKey ? path.join(cache.dir, `${cacheKey}.mp4`) : ''
  if (cache && cachedFile && fs.existsSync(cachedFile)) {
    try {
      if (fs.statSync(cachedFile).size > 512) {
        fs.copyFileSync(cachedFile, target)
        cache.keys.add(cacheKey)
        return target
      }
    } catch {}
  }
  const filters = effectFilters(effects, width, height, fps, clip.durationMs, lutAbs && fs.existsSync(lutAbs) ? lutAbs : '')
  if (clip.dropFirstFrame) {
    filters.unshift('trim=start_frame=1', 'setpts=PTS-STARTPTS')
    filters.push('tpad=stop_mode=clone:stop_duration=0.25')
  }
  args.push('-vf', filters.join(','), '-an', ...codec.args, '-t', (clip.durationMs / 1000).toFixed(3), '-r', String(fps), target)
  const result = await run(ffmpeg, args, preview ? 180000 : 600000, undefined, signal)
  if (result.code !== 0 || !fs.existsSync(target)) throw new Error(result.stderr.trim().split('\n').slice(-3).join(' ') || '镜头转码失败')
  if (cache && cachedFile) {
    cache.keys.add(cacheKey)
    try {
      fs.mkdirSync(cache.dir, { recursive: true })
      const staging = `${cachedFile}.tmp-${process.pid}-${Date.now()}`
      fs.copyFileSync(target, staging)
      fs.renameSync(staging, cachedFile)
    } catch {}
  }
  return target
}

async function combineClips(ffmpeg: string, clipFiles: string[], clips: RenderClip[], tmp: string, width: number, height: number, fps: number, preview: boolean, codec: VideoCodec, signal?: AbortSignal): Promise<string> {
  const base = path.join(tmp, 'base.mp4')
  if (clipFiles.length === 1) {
    fs.copyFileSync(clipFiles[0], base)
    return base
  }
  const layout = layoutClips(clips)
  const needXfade = clips.some((clip, index) => index > 0 && clip.transition !== 'cut')
  if (!needXfade) {
    const listFile = path.join(tmp, 'concat.txt')
    fs.writeFileSync(listFile, clipFiles.map(file => `file '${file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'))
    const result = await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', base], preview ? 240000 : 900000, undefined, signal)
    if (result.code === 0 && fs.existsSync(base)) return base
    if (signal?.aborted) throw cancelledError()
  }
  const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error']
  for (const file of clipFiles) args.push('-i', file)
  const filters: string[] = []
  let previous = '[0:v]'
  let currentDuration = clips[0].durationMs / 1000
  for (let index = 1; index < clipFiles.length; index++) {
    const transition = clips[index].transition
    const requested = transition === 'cut' ? 0.02 : Math.max(0.05, transitionOverlap(clips[index]) / 1000)
    // 转场时长不能超过前后任一段，避免 xfade 越界
    const span = Math.max(0.02, Math.round(Math.min(requested, clips[index].durationMs / 1000, currentDuration, 1.5) * 1000) / 1000)
    const offset = Math.max(0, Math.round(currentDuration * 1000) / 1000)
    const name = XFADE_NAMES[transition] || 'fade'
    const ext = `[x${index}]`
    const label = `[v${index}]`
    // 用前一链的克隆尾帧撑出转场窗口：xfade 在切点贴住上一段 EOF 时会提前截断，
    // 至少留 3 帧缓冲，否则后续整条链丢失（实测 12 镜只出 10 秒）。
    const pad = Math.max(span, 0.1)
    filters.push(`${previous}tpad=stop_mode=clone:stop_duration=${pad.toFixed(3)}${ext}`)
    filters.push(`${ext}[${index}:v]xfade=transition=${name}:duration=${span.toFixed(3)}:offset=${offset.toFixed(3)}${label}`)
    previous = label
    currentDuration += clips[index].durationMs / 1000
  }
  filters.push(`${previous}null[vout]`)
  const totalMs = layout[layout.length - 1]?.endMs || 0
  args.push('-filter_complex', filters.join(';'), '-map', '[vout]', '-an', ...codec.args,
    '-pix_fmt', 'yuv420p', '-r', String(fps), '-t', (totalMs / 1000).toFixed(3), '-movflags', '+faststart', base)
  const result = await run(ffmpeg, args, preview ? 240000 : 900000, undefined, signal)
  if (result.code !== 0 || !fs.existsSync(base)) throw new Error(result.stderr.trim().split('\n').slice(-3).join(' ') || '转场合成失败')
  return base
}

function kfPoints(overlay: AiEditOverlayView): AiEditOverlayKeyframe[] {
  const span = Math.max(200, overlay.endMs - overlay.startMs)
  return (Array.isArray(overlay.keyframes) ? overlay.keyframes : [])
    .map(key => ({ ...key, tMs: clamp(Math.round(Number(key.tMs) || 0), 0, span) }))
    .sort((a, b) => a.tMs - b.tMs)
}

function kfAnimated(points: AiEditOverlayKeyframe[], pick: (key: AiEditOverlayKeyframe) => number): boolean {
  if (points.length < 2) return false
  const first = pick(points[0])
  return points.some(key => Math.abs(pick(key) - first) > 0.0001)
}

function kfExpr(points: AiEditOverlayKeyframe[], pick: (key: AiEditOverlayKeyframe) => number, variable: string): string {
  const fmt = (value: number) => String(Math.round(value * 10000) / 10000)
  const values = points.map(pick)
  if (!values.length) return '0'
  if (values.length === 1) return fmt(values[0])
  const build = (index: number): string => {
    if (index === values.length - 1) return fmt(values[index])
    const ta = points[index].tMs / 1000
    const tb = points[index + 1].tMs / 1000
    const seg = `(${fmt(values[index])}+(${fmt(values[index + 1])}-${fmt(values[index])})*((${variable})-${fmt(ta)})/${fmt(tb - ta)})`
    return `if(lte(${variable},${fmt(tb)}),${seg},${build(index + 1)})`
  }
  return `if(lte(${variable},${fmt(points[0].tMs / 1000)}),${fmt(values[0])},${build(0)})`
}

async function composeOverlays(
  ffmpeg: string,
  root: string,
  baseFile: string,
  overlays: AiEditOverlayView[],
  assFile: string | null,
  fadeInMs: number,
  outFile: string,
  width: number,
  height: number,
  fps: number,
  preview: boolean,
  codec: VideoCodec,
  signal?: AbortSignal
): Promise<void> {
  const media = overlays.filter(overlay => overlay.kind !== 'text' && overlay.url).sort((a, b) => a.track - b.track)
  const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error', '-i', baseFile]
  const inputs: { index: number; overlay: AiEditOverlayView }[] = []
  for (const overlay of media) {
    const rel = overlay.relPath
    const abs = rel ? resolveInside(root, rel) : ''
    if (!abs || !fs.existsSync(abs)) continue
    const duration = Math.max(0.2, (overlay.endMs - overlay.startMs) / 1000)
    if (overlay.kind === 'image') args.push('-loop', '1', '-t', duration.toFixed(3), '-i', abs)
    else args.push('-ss', seconds(overlay.inMs), '-t', duration.toFixed(3), '-i', abs)
    inputs.push({ index: inputs.length + 1, overlay })
  }
  const filters: string[] = []
  let previous = '[0:v]'
  if (fadeInMs > 0) {
    filters.push(`[0:v]fade=t=in:st=0:d=${(fadeInMs / 1000).toFixed(2)}[vbase]`)
    previous = '[vbase]'
  }
  for (const [position, input] of inputs.entries()) {
    const overlay = input.overlay
    const points = kfPoints(overlay)
    const duration = Math.max(0.2, (overlay.endMs - overlay.startMs) / 1000)
    const widthAnim = kfAnimated(points, key => key.widthPct)
    const xAnim = kfAnimated(points, key => key.xPct)
    const yAnim = kfAnimated(points, key => key.yPct)
    const opacityAnim = kfAnimated(points, key => key.opacity)
    const parts = [
      `[${input.index}:v]trim=duration=${duration.toFixed(3)}`,
      'setpts=PTS-STARTPTS'
    ]
    if (widthAnim) {
      const pctExpr = kfExpr(points, key => key.widthPct, 't')
      parts.push(`scale=w='floor((${pctExpr})*${width}/100/2)*2':h=-2:eval=frame`)
    } else {
      parts.push(`scale=${even(Math.max(16, width * overlay.widthPct / 100))}:-2`)
    }
    parts.push('format=rgba')
    if (opacityAnim) {
      const opacityExpr = kfExpr(points, key => key.opacity, 'T')
      parts.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(${opacityExpr})'`)
    } else {
      parts.push(`colorchannelmixer=aa=${overlay.opacity.toFixed(2)}`)
    }
    parts.push(`fps=${fps}`)
    if (overlay.fadeInMs > 0) parts.push(`fade=t=in:st=0:d=${(overlay.fadeInMs / 1000).toFixed(2)}:alpha=1`)
    if (overlay.fadeOutMs > 0) parts.push(`fade=t=out:st=${Math.max(0, duration - overlay.fadeOutMs / 1000).toFixed(3)}:d=${(overlay.fadeOutMs / 1000).toFixed(2)}:alpha=1`)
    parts.push(`setpts=PTS+${(overlay.startMs / 1000).toFixed(3)}/TB`)
    const label = `[ov${position}]`
    filters.push(`${parts.join(',')}${label}`)
    const posVar = `max(t-${(overlay.startMs / 1000).toFixed(3)},0)`
    const xExpr = xAnim ? `W*(${kfExpr(points, key => key.xPct, posVar)})/100-w/2` : `W*${(overlay.xPct / 100).toFixed(4)}-w/2`
    const yExpr = yAnim ? `H*(${kfExpr(points, key => key.yPct, posVar)})/100-h/2` : `H*${(overlay.yPct / 100).toFixed(4)}-h/2`
    const next = `[o${position}]`
    filters.push(`${previous}${label}overlay=x='${xExpr}':y='${yExpr}':eof_action=pass${next}`)
    previous = next
  }
  const needAss = !!assFile && fs.existsSync(assFile)
  if (needAss) filters.push(`${previous}subtitles=filename='subtitles.ass'[vout]`)
  else if (filters.length) filters.push(`${previous}null[vout]`)
  if (!filters.length) {
    fs.copyFileSync(baseFile, outFile)
    return
  }
  args.push('-filter_complex', filters.join(';'), '-map', '[vout]', '-an', ...codec.args, '-pix_fmt', 'yuv420p', '-r', String(fps), '-movflags', '+faststart', outFile)
  const result = await run(ffmpeg, args, preview ? 240000 : 900000, needAss ? path.dirname(assFile!) : undefined, signal)
  if (result.code !== 0 || !fs.existsSync(outFile)) throw new Error(result.stderr.trim().split('\n').slice(-3).join(' ') || '画面合成失败')
}

async function buildNativeAudio(ffmpeg: string, clips: RenderClip[], root: string, tmp: string, nativeClips: AiTimelineClip[] = [], disableNative = false, masterGainDb = 0, signal?: AbortSignal): Promise<{ file: string; spans: { startMs: number; endMs: number }[] } | null> {
  const natives = clips.filter(clip => clip.segment.audio === 'native')
  if (!natives.length) return null
  const linkedClip = (clip: RenderClip): AiTimelineClip | null => {
    if (clip.isFree) return null
    const candidates = nativeClips.filter(item => item.sourceKind === 'native' && item.anchorOutlineId != null && Number(item.anchorOutlineId) === clip.outlineId)
    return candidates.sort((a, b) => Math.abs(a.startMs - clip.startMs) - Math.abs(b.startMs - clip.startMs))
      .find(item => Math.abs(item.startMs - clip.startMs) <= 5) || null
  }
  const layout = layoutClips(clips)
  const parts: string[] = []
  const spans: { startMs: number; endMs: number }[] = []
  for (const [index, clip] of clips.entries()) {
    const target = path.join(tmp, `aud-${String(index + 1).padStart(3, '0')}.wav`)
    const duration = Math.max(0.2, clip.durationMs / 1000)
    const linked = clip.segment.audio === 'native' && !clip.isImage ? linkedClip(clip) : null
    const nativeActive = clip.segment.audio === 'native' && !clip.isImage && !disableNative && linked?.muted !== true
    if (nativeActive) {
      const source = path.join(root, clip.takeRel || '')
      const speed = clamp(Number(effectsOf(clip.segment).speed) || 1, 0.25, 4)
      const rawDuration = Math.max(0.2, (clip.outMs - clip.inMs) / 1000)
      const chain = [`${atempoChain(speed)},aresample=48000`]
      const gainDb = (linked?.gainDb || 0) + masterGainDb
      if (Math.abs(gainDb) > 0.01) chain.push(`volume=${gainDb.toFixed(2)}dB`)
      if (linked) {
        const auto = automationVolume(linked.automation || [], clip.durationMs)
        if (auto) chain.push(auto)
        if (linked.fadeInMs > 0) chain.push(`afade=t=in:st=0:d=${seconds(Math.min(linked.fadeInMs, clip.durationMs))}`)
        if (linked.fadeOutMs > 0) chain.push(`afade=t=out:st=${seconds(Math.max(0, clip.durationMs - linked.fadeOutMs))}:d=${seconds(linked.fadeOutMs)}`)
      }
      const result = await run(ffmpeg, [
        '-y', '-hide_banner', '-loglevel', 'error', '-ss', seconds(clip.inMs), '-t', rawDuration.toFixed(3), '-i', source,
        '-vn', '-af', chain.join(','), '-ac', '2', '-c:a', 'pcm_s16le', target
      ], 120000, undefined, signal)
      if (result.code !== 0 || !fs.existsSync(target)) throw new Error(result.stderr.trim().split('\n').slice(-3).join(' ') || '原生声提取失败')
      spans.push({ startMs: layout[index].startMs, endMs: layout[index].endMs })
    } else {
      const result = await run(ffmpeg, [
        '-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo`, '-t', duration.toFixed(3),
        '-c:a', 'pcm_s16le', target
      ], 60000, undefined, signal)
      if (result.code !== 0 || !fs.existsSync(target)) throw new Error('生成静音音轨失败')
    }
    parts.push(target)
  }
  const list = path.join(tmp, 'native-audio.txt')
  fs.writeFileSync(list, parts.map(file => `file '${file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'))
  const file = path.join(tmp, 'native.wav')
  const result = await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', file], 120000, undefined, signal)
  if (result.code !== 0 || !fs.existsSync(file)) throw new Error(result.stderr.trim().split('\n').slice(-3).join(' ') || '原生声拼接失败')
  return { file, spans }
}

async function muxAudio(ffmpeg: string, videoFile: string, audioFile: string, mixdown: string | null, duckSpans: { startMs: number; endMs: number }[], outFile: string, durationMs: number, preview: boolean, mixdownOffsetMs = 0, signal?: AbortSignal): Promise<void> {
  const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error', '-i', videoFile, '-i', audioFile]
  if (mixdown) {
    if (mixdownOffsetMs > 0) args.push('-ss', seconds(mixdownOffsetMs))
    args.push('-i', mixdown)
    const duck = duckSpans
      .map(span => `between(t,${(span.startMs / 1000).toFixed(3)},${(span.endMs / 1000).toFixed(3)})`)
      .join('+')
    const expression = duckSpans.length ? `volume='if(${duck},0.35,1)':eval=frame[mix]` : '[2:a]anull[mix]'
    const filters = duckSpans.length ? `[2:a]${expression};[1:a][mix]amix=inputs=2:duration=longest:normalize=0[a]` : '[1:a][2:a]amix=inputs=2:duration=longest:normalize=0[a]'
    args.push('-filter_complex', filters, '-map', '0:v:0', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-t', (durationMs / 1000).toFixed(3), '-movflags', '+faststart', outFile)
  } else {
    args.push('-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-af', 'apad', '-t', (durationMs / 1000).toFixed(3), '-movflags', '+faststart', outFile)
  }
  const result = await run(ffmpeg, args, preview ? 180000 : 600000, undefined, signal)
  if (result.code !== 0 || !fs.existsSync(outFile)) throw new Error(result.stderr.trim().split('\n').slice(-3).join(' ') || '音频封装失败')
}

export interface EditRenderSnapshot {
  bundle: AiEditBundle
  validation: AiEditValidation
  timeline: AiTimelineBundle
  project: { aspectRatio: string | null; resolution: string | null }
}

export async function renderEdit(
  root: string,
  projectId: number,
  snapshot: EditRenderSnapshot,
  options: EditRenderOptions
): Promise<AiEditRenderResult> {
  const ffmpeg = String(options.ffmpeg || '').trim()
  if (!ffmpeg || !fs.existsSync(ffmpeg)) throw new Error('未找到 FFmpeg，请先在设置中登记')
  const signal = options.signal
  const report = (value: number, detail?: string) => options.onProgress?.(Math.max(0, Math.min(100, Math.round(value))), detail)
  if (signal?.aborted) throw cancelledError()
  const { bundle, validation, timeline: timelineBundle, project } = snapshot
  if (!validation.ready) throw new Error(validation.errors[0] || '剪辑未通过校验')
  const preset = options.preset && options.preset !== 'project'
    ? RENDER_PRESET_SIZE[options.preset as Exclude<RenderPreset, 'project'>] || null
    : null
  const target = preset || aiFrameSize(project.aspectRatio || '16:9', project.resolution || '720P')
  const previewScale = options.preview && options.render?.previewFull !== true ? 2 : 1
  const width = even(target.width / previewScale)
  const height = even(target.height / previewScale)
  const fps = clamp(Number(options.fps) || Number(bundle.fps) || 24, 12, 60)
  const crf = Number.isFinite(Number(options.crf))
    ? Number(options.crf)
    : RENDER_QUALITY_CRF[options.quality || 'standard'][options.preview ? 'preview' : 'final']
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-edit-'))
  const warnings: string[] = []
  const createdFiles: string[] = []
  try {
    report(2, '检查 FFmpeg 能力')
    const caps = await probeFfmpeg(ffmpeg, !!options.preview, crf, signal)
    if (caps.codec.name === 'mpeg4') warnings.push('当前 FFmpeg 没有 H.264 编码器，已用 mpeg4 后备编码，成片清晰度会明显下降')
    let clips = expandClips(bundle, root)
    if (!clips.length) throw new Error('当前装配没有可渲染的镜头')
    const originalClips = clips
    const originalLayout = layoutClips(originalClips)
    if (Array.isArray(options.shotIds) && options.shotIds.length) {
      const wanted = new Set(options.shotIds.map(Number))
      clips = clips.filter(clip => wanted.has(clip.outlineId))
      if (!clips.length) throw new Error('指定的镜头不在当前装配里')
      clips[0] = { ...clips[0], transition: 'cut' }
    }
    clips = applyRange(clips, options.fromMs, options.toMs)
    if (!clips.length) throw new Error('指定区间没有可渲染内容')
    report(8, '检查镜头衔接')
    clips = await markChainedSeams(ffmpeg, clips, root, fps, signal)
    const firstKey = `${clips[0].outlineId}:${clips[0].segment.id}`
    const firstOriginal = originalClips.findIndex(clip => `${clip.outlineId}:${clip.segment.id}` === firstKey)
    const windowStartMs = Number(options.fromMs) > 0
      ? Number(options.fromMs)
      : (firstOriginal >= 0 ? originalLayout[firstOriginal].startMs : 0)

    const clipFiles: string[] = []
    const stillClips: string[] = []
    const blankClips: string[] = []
    const cacheDir = path.join(root, `ai-projects/${projectId}/renders/cache`)
    const cacheKeys = new Set<string>()
    for (const [index, clip] of clips.entries()) {
      report(12 + index / clips.length * 48, `转码镜头 ${index + 1}/${clips.length}`)
      clipFiles.push(await encodeClip(ffmpeg, clip, root, tmp, index, width, height, fps, !!options.preview, caps.codec, { dir: cacheDir, keys: cacheKeys }, signal))
      const clipLabel = clip.segmentIndex > 0 ? `${clip.title} 第 ${clip.segmentIndex + 1} 段` : clip.title
      if (clip.isBlank) blankClips.push(clipLabel)
      else if (clip.isImage) stillClips.push(clipLabel)
    }
    if (stillClips.length) warnings.push(`${stillClips.length} 段没有视频结果，成片使用静帧：${stillClips.slice(0, 5).join('、')}${stillClips.length > 5 ? ' 等' : ''}`)
    if (blankClips.length) warnings.push(`${blankClips.length} 段没有视频结果或首帧，成片渲染为空镜黑场：${blankClips.slice(0, 5).join('、')}${blankClips.length > 5 ? ' 等' : ''}`)

    report(63, '合成转场')
    const base = await combineClips(ffmpeg, clipFiles, clips, tmp, width, height, fps, !!options.preview, caps.codec, signal)
    const layout = layoutClips(clips)
    const renderMs = layout[layout.length - 1]?.endMs || clips.reduce((sum, clip) => sum + clip.durationMs, 0)

    let mixdownFile = ''
    if (timelineBundle.clips.some(clip => clip.sourceKind !== 'native' && !clip.muted && !clip.missing && clip.outMs > clip.inMs)) {
      try {
        report(72, '混合声音时间线')
        const mix = await renderMixdownFromBundle(timelineBundle, root, projectId, ffmpeg, { outDir: tmp, includeNative: false, signal })
        mixdownFile = mix.absPath
        if (mix.durationMs < windowStartMs + renderMs - 200) {
          warnings.push(`混音在 ${(mix.durationMs / 1000).toFixed(2)}s 结束，比剪辑短约 ${((windowStartMs + renderMs - mix.durationMs) / 1000).toFixed(2)}s，尾部会静音`)
        }
      } catch (error: any) {
        if (signal?.aborted) throw error
        warnings.push(`混音未导出：${error?.message || error}`)
      }
    }

    const subtitleData = { events: subtitleEvents(clips) }
    const srtRel = `ai-projects/${projectId}/renders/${options.preview ? 'preview' : 'final'}-${Date.now()}.srt`
    const srtAbs = path.join(root, srtRel)
    fs.mkdirSync(path.dirname(srtAbs), { recursive: true })
    const srt = subtitleData.events.map((line, index) => `${index + 1}\n${stamp(line.startMs)} --> ${stamp(line.endMs)}\n${line.text}\n`).join('\n')
    fs.writeFileSync(srtAbs, srt)
    createdFiles.push(srtAbs)

    const shiftedOverlays = windowStartMs > 0
      ? bundle.overlays
          .map(overlay => ({ ...overlay, startMs: Math.max(0, overlay.startMs - windowStartMs), endMs: Math.max(0, overlay.endMs - windowStartMs) }))
          .filter(overlay => overlay.endMs > 0 && overlay.startMs < renderMs)
      : bundle.overlays
    const textOverlays = shiftedOverlays.filter(overlay => overlay.kind === 'text' && overlay.text.trim())
    const mediaOverlays = shiftedOverlays.filter(overlay => overlay.kind !== 'text')
    const burnSubtitles = (subtitleData.events.length > 0 || textOverlays.length > 0) && caps.subtitles && options.render?.burnSubtitles !== false
    if ((subtitleData.events.length || textOverlays.length) && !burnSubtitles) {
      warnings.push(options.render?.burnSubtitles === false ? '已按设置关闭字幕与文字烧录，只输出字幕 SRT' : 'FFmpeg 未包含 subtitles/libass，字幕与文字只输出 SRT，未烧录进画面')
    }
    let assFile: string | null = null
    if (burnSubtitles) {
      assFile = path.join(tmp, 'subtitles.ass')
      fs.writeFileSync(assFile, buildAss(subtitleData.events, textOverlays, width, height, normalizeSubtitleStyle(options.subtitleStyle)))
    }

    const fadeInMs = clips[0]?.transition === 'fade' && !(options.fromMs && options.fromMs > 0)
      ? Math.max(20, clips[0].transitionMs || 350)
      : 0
    report(79, '合成画面与字幕')
    const rawVideo = path.join(tmp, 'raw.mp4')
    await composeOverlays(ffmpeg, root, base, mediaOverlays, assFile, fadeInMs, rawVideo, width, height, fps, !!options.preview, caps.codec, signal)

    report(87, '处理原生声与混音')
    const nativeClips = timelineBundle.clips.filter(clip => clip.sourceKind === 'native')
    const native = await buildNativeAudio(ffmpeg, clips, root, tmp, nativeClips, !!timelineBundle.state.laneMuted.dialogue, timelineBundle.state.masterGainDb || 0, signal)
    const finalRel = `ai-projects/${projectId}/renders/${options.preview ? 'preview' : 'final'}-${Date.now()}.mp4`
    const finalAbs = path.join(root, finalRel)
    fs.mkdirSync(path.dirname(finalAbs), { recursive: true })
    createdFiles.push(finalAbs)
    report(91, '封装音视频')
    if (native) {
      if (mixdownFile) await muxAudio(ffmpeg, rawVideo, native.file, mixdownFile, native.spans, finalAbs, renderMs, !!options.preview, windowStartMs, signal)
      else await muxAudio(ffmpeg, rawVideo, native.file, null, [], finalAbs, renderMs, !!options.preview, 0, signal)
      warnings.push(mixdownFile ? '已保留选中镜头的原生声；原生声区间内混音自动压低到 35%' : '已保留选中镜头的原生声')
    } else if (mixdownFile) {
      await muxAudio(ffmpeg, rawVideo, mixdownFile, null, [], finalAbs, renderMs, !!options.preview, windowStartMs, signal)
    } else {
      fs.copyFileSync(rawVideo, finalAbs)
    }
    report(96, '校验成片时长与音轨')
    const outputMedia = await probeVideoMedia(ffmpeg, finalAbs)
    if (signal?.aborted) throw cancelledError()
    const videoSec = outputMedia.ok && outputMedia.durationMs ? outputMedia.durationMs / 1000 : null
    if (videoSec != null && videoSec < renderMs / 1000 - 0.5) {
      warnings.push(`成片画面在 ${videoSec.toFixed(2)}s 结束，比时间线短约 ${(renderMs / 1000 - videoSec).toFixed(2)}s；可能合成中断，请重新渲染`)
    }
    if (!outputMedia.ok) {
      warnings.push(`成片探测失败：${outputMedia.error || '无法读取输出视频'}`)
    } else if ((native || mixdownFile) && outputMedia.hasAudio === false) {
      warnings.push('成片没有音频轨：原生声或混音未写入，请检查 FFmpeg 与声音时间线')
    }

    let coverRelPath: string | null = null
    if (Number(options.coverMs) >= 0) {
      const at = clamp(Number(options.coverMs), 0, Math.max(0, renderMs - 40))
      coverRelPath = `ai-projects/${projectId}/renders/cover-${Date.now()}.png`
      const coverAbs = path.join(root, coverRelPath)
      const cover = await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-ss', (at / 1000).toFixed(3), '-i', finalAbs, '-frames:v', '1', '-q:v', '2', coverAbs], 60000, undefined, signal)
      if (fs.existsSync(coverAbs)) createdFiles.push(coverAbs)
      if (cover.code !== 0 || !fs.existsSync(coverAbs)) {
        warnings.push('封面帧导出失败')
        coverRelPath = null
      }
    }

    if (options.preview) {
      // 预览是可再生成的输出：新预览完成后只留最新一份，旧预览与 SRT 直接清掉
      const currentStamp = Number(/preview-(\d+)/.exec(path.basename(finalAbs))?.[1] || 0)
      let previews: string[] = []
      try { previews = fs.readdirSync(path.dirname(finalAbs)) } catch {}
      for (const name of previews) {
        const match = /^preview-(\d+)\.(mp4|srt)$/.exec(name)
        if (!match || Number(match[1]) >= currentStamp) continue
        try { fs.rmSync(path.join(path.dirname(finalAbs), name), { force: true }) } catch {}
      }
    }

    if (isFullRender(options) && cacheKeys.size) {
      try {
        for (const entry of fs.readdirSync(cacheDir, { withFileTypes: true })) {
          if (!entry.isFile()) continue
          const match = /^([0-9a-f]{40})\.mp4$/.exec(entry.name)
          if (match && !cacheKeys.has(match[1])) fs.rmSync(path.join(cacheDir, entry.name), { force: true })
        }
      } catch {}
    }

    if (signal?.aborted) throw cancelledError()
    report(100, options.preview ? '预览渲染完成' : '成片渲染完成')
    return {
      relPath: finalRel,
      absPath: finalAbs,
      url: '',
      srtRelPath: srtRel,
      durationMs: renderMs,
      shots: new Set(clips.map(clip => clip.outlineId)).size,
      warnings,
      preview: !!options.preview,
      coverRelPath
    }
  } catch (error) {
    for (const file of createdFiles) {
      try { fs.rmSync(file, { force: true }) } catch {}
    }
    throw error
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  }
}

export async function grabFrame(
  db: DatabaseSync,
  root: string,
  projectId: number,
  options: { ffmpeg: string; takeResultId?: number; shotId?: number; relPath?: string; atMs: number }
): Promise<{ relPath: string; absPath: string }> {
  const ffmpeg = String(options.ffmpeg || '').trim()
  if (!ffmpeg || !fs.existsSync(ffmpeg)) throw new Error('未找到 FFmpeg，请先在设置中登记')
  let rel = ''
  if (options.takeResultId != null) {
    const row = db.prepare('SELECT rel_path FROM ai_shot_results WHERE project_id = ? AND id = ?').get(projectId, Number(options.takeResultId)) as any
    rel = String(row?.rel_path || '')
  } else if (options.shotId != null) {
    const row = db.prepare("SELECT rel_path FROM ai_shot_results WHERE project_id = ? AND outline_id = ? ORDER BY CASE kind WHEN 'video' THEN 0 ELSE 1 END, id DESC LIMIT 1").get(projectId, Number(options.shotId)) as any
    rel = String(row?.rel_path || '')
  } else if (options.relPath) {
    rel = String(options.relPath).replace(/\\/g, '/')
  }
  const abs = rel ? resolveInside(root, rel) : ''
  if (!abs || !fs.existsSync(abs)) throw new Error('找不到要抽帧的视频文件')
  const targetRel = `ai-projects/${projectId}/renders/grab-${Date.now()}.png`
  const targetAbs = path.join(root, targetRel)
  fs.mkdirSync(path.dirname(targetAbs), { recursive: true })
  const at = Math.max(0, Number(options.atMs) || 0)
  const result = await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-ss', (at / 1000).toFixed(3), '-i', abs, '-frames:v', '1', '-q:v', '2', targetAbs], 60000)
  if (result.code !== 0 || !fs.existsSync(targetAbs)) throw new Error(result.stderr.trim().split('\n').slice(-3).join(' ') || '抽帧失败')
  return { relPath: targetRel, absPath: targetAbs }
}
