import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_ANALYSIS_OPTIONS } from '../shared/types'
import type { AnalysisOptions } from '../shared/types'

export interface MediaProbe {
  durationMs: number | null
  width: number | null
  height: number | null
  fps: number | null
  codec: string | null
  container: string | null
  bitrateKbps: number | null
  aspectRatio: string | null
  colorSpace: string | null
  audioChannels: number | null
  audioSampleRate: number | null
  formatName: string | null
}

interface SpawnResult { code: number | null; stdout: string; stderr: string }

function spawnRun(cmd: string, args: string[], opts: { timeoutMs?: number; signal?: AbortSignal; onStdout?: (s: string) => void; onStderr?: (s: string) => void } = {}): Promise<SpawnResult> {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const finish = (r: SpawnResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      resolve(r)
    }
    const onAbort = () => { try { child.kill() } catch {}; if (!settled) { settled = true; clearTimeout(timer); reject(new Error('已取消')) } }
    const timer = setTimeout(() => { try { child.kill() } catch {}; finish({ code: null, stdout, stderr: stderr + '\n[timeout]' }) }, opts.timeoutMs || 60000)
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', d => { const s = String(d); stdout += s; opts.onStdout?.(s) })
    child.stderr?.on('data', d => { const s = String(d); stderr += s; opts.onStderr?.(s) })
    child.on('error', err => finish({ code: null, stdout, stderr: stderr + String(err) }))
    child.on('close', code => finish({ code, stdout, stderr }))
  })
}

function ratioToNumber(s: string | undefined): number | null {
  if (!s) return null
  const m = /^(\d+)\/(\d+)$/.exec(s)
  if (m && Number(m[2])) return Math.round((Number(m[1]) / Number(m[2])) * 1000) / 1000
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

export async function composeContactSheet(opts: {
  ffmpeg: string
  files: string[]
  out: string
  cols?: number
  cellW?: number
  cellH?: number
  signal?: AbortSignal
}): Promise<boolean> {
  if (opts.files.length < 2) return false
  const cols = Math.max(1, Math.min(opts.cols || 3, opts.files.length))
  const rows = Math.ceil(opts.files.length / cols)
  const w = opts.cellW || 320
  const h = opts.cellH || 180
  const inputs = opts.files.flatMap(f => ['-i', f])
  const scales = opts.files.map((_, i) => `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2[v${i}]`)
  const layout = opts.files.map((_, i) => `${(i % cols) * w}_${Math.floor(i / cols) * h}`).join('|')
  const stack = `${opts.files.map((_, i) => `[v${i}]`).join('')}xstack=inputs=${opts.files.length}:layout=${layout}[out]`
  const args = [
    '-y', ...inputs,
    '-filter_complex', [...scales, stack].join(';'),
    '-map', '[out]', '-frames:v', '1', '-q:v', '2', opts.out
  ]
  const res = await spawnRun(opts.ffmpeg, args, { timeoutMs: 60000, signal: opts.signal })
  return res.code === 0 && fs.existsSync(opts.out) && fs.statSync(opts.out).size > 0 && rows > 0
}

export async function probeMedia(ffprobe: string, file: string): Promise<MediaProbe> {
  const args = ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]
  const res = await spawnRun(ffprobe, args, { timeoutMs: 30000 })
  const out: MediaProbe = {
    durationMs: null, width: null, height: null, fps: null, codec: null, container: null,
    bitrateKbps: null, aspectRatio: null, colorSpace: null, audioChannels: null, audioSampleRate: null, formatName: null
  }
  try {
    const j = JSON.parse(res.stdout)
    const v = (j.streams || []).find((s: any) => s.codec_type === 'video')
    const a = (j.streams || []).find((s: any) => s.codec_type === 'audio')
    const f = j.format || {}
    out.durationMs = f.duration ? Math.round(Number(f.duration) * 1000) : null
    out.container = f.format_name ? String(f.format_name).split(',')[0].toUpperCase() : null
    out.formatName = f.format_name || null
    out.bitrateKbps = f.bit_rate ? Math.round(Number(f.bit_rate) / 1000) : (v?.bit_rate ? Math.round(Number(v.bit_rate) / 1000) : null)
    if (v) {
      out.width = v.width || null
      out.height = v.height || null
      out.fps = ratioToNumber(v.avg_frame_rate) || ratioToNumber(v.r_frame_rate)
      out.codec = v.codec_name ? String(v.codec_name).toUpperCase() : null
      out.colorSpace = v.color_space || null
    }
    if (a) {
      out.audioChannels = a.channels || null
      out.audioSampleRate = a.sample_rate ? Number(a.sample_rate) : null
    }
  } catch {}
  return out
}

export interface ShotSpan { index: number; startMs: number; endMs: number }

function mergeAndSplit(cuts: number[], durationMs: number, options: AnalysisOptions = DEFAULT_ANALYSIS_OPTIONS): ShotSpan[] {
  const points = [0, ...cuts.filter(t => t > 250 && t < durationMs - 250).sort((a, b) => a - b), durationMs]
  const cleaned: number[] = []
  for (const p of points) {
    if (!cleaned.length || p - cleaned[cleaned.length - 1] >= options.minShotMs) cleaned.push(p)
  }
  if (cleaned[cleaned.length - 1] !== durationMs) cleaned.push(durationMs)
  const spans: ShotSpan[] = []
  for (let i = 0; i < cleaned.length - 1; i++) {
    const start = cleaned[i]
    const end = cleaned[i + 1]
    if (end - start < Math.max(150, options.minShotMs / 2)) continue
    if (end - start > options.longShotMs) {
      const parts = Math.ceil((end - start) / options.splitChunkMs)
      const step = (end - start) / parts
      for (let k = 0; k < parts; k++) {
        spans.push({ index: 0, startMs: Math.round(start + k * step), endMs: Math.round(start + (k + 1) * step) })
      }
    } else {
      spans.push({ index: 0, startMs: start, endMs: end })
    }
  }
  const cap = Math.max(1, options.maxShots)
  if (spans.length > cap) {
    const stride = spans.length / cap
    const sampled: ShotSpan[] = []
    for (let i = 0; i < cap; i++) sampled.push(spans[Math.floor(i * stride)])
    return sampled.map((s, i) => ({ ...s, index: i + 1 }))
  }
  return spans.map((s, i) => ({ ...s, index: i + 1 }))
}

export interface DetectOptions {
  ffmpeg: string
  file: string
  durationMs: number
  options?: AnalysisOptions
  signal?: AbortSignal
  onProgress?: (pct: number) => void
}

export async function detectShots(opts: DetectOptions): Promise<ShotSpan[]> {
  const options = opts.options || DEFAULT_ANALYSIS_OPTIONS
  const cuts: number[] = []
  let progressLeft = ''
  let stderrLeft = ''
  const durationSec = Math.max(1, opts.durationMs / 1000)
  const args = [
    '-hide_banner', '-nostats', '-loglevel', 'info', '-i', opts.file, '-an',
    '-vf', `scale=320:-2,select='gt(scene,${options.sceneThreshold.toFixed(2)})',showinfo`,
    '-f', 'null', '-', '-progress', 'pipe:1'
  ]
  try {
    await spawnRun(opts.ffmpeg, args, {
      timeoutMs: Math.min(15 * 60 * 1000, Math.max(120000, opts.durationMs * 0.6)),
      signal: opts.signal,
      onStdout: chunk => {
        progressLeft += chunk
        const lines = progressLeft.split(/\r?\n/)
        progressLeft = lines.pop() || ''
        for (const line of lines) {
          const m = /^(out_time_us|out_time_ms)=(\d+)/.exec(line)
          if (m) {
            const us = Number(m[2])
            if (Number.isFinite(us) && us >= 0) opts.onProgress?.(Math.max(0, Math.min(99, (us / 1e6 / durationSec) * 100)))
          }
        }
      },
      onStderr: chunk => {
        stderrLeft += chunk
        const lines = stderrLeft.split(/\r?\n/)
        stderrLeft = lines.pop() || ''
        for (const line of lines) {
          if (!line.includes('showinfo')) continue
          const m = /pts_time:\s*([0-9.]+)/.exec(line)
          if (m) {
            const ms = Math.round(Number(m[1]) * 1000)
            if (!cuts.length || Math.abs(ms - cuts[cuts.length - 1]) > 250) cuts.push(ms)
          }
        }
      }
    })
  } catch (err: any) {
    if (String(err?.message).includes('已取消')) throw err
  }
  opts.onProgress?.(100)
  if (!cuts.length && opts.durationMs > options.fallbackMs * 4) {
    // 镜头检测失效时按固定间隔兜底
    const step = options.fallbackMs
    for (let t = step; t < opts.durationMs; t += step) cuts.push(t)
  }
  return mergeAndSplit(cuts, opts.durationMs, options)
}

export interface FrameResult { rel: string; path: string }

export async function extractFrame(opts: {
  ffmpeg: string
  file: string
  tsMs: number
  outAbs: string
  width?: number
  signal?: AbortSignal
}): Promise<boolean> {
  fs.mkdirSync(path.dirname(opts.outAbs), { recursive: true })
  const args = [
    '-hide_banner', '-loglevel', 'error', '-ss', (opts.tsMs / 1000).toFixed(3),
    '-i', opts.file, '-frames:v', '1',
    '-vf', `scale=${opts.width || 768}:-2:force_original_aspect_ratio=decrease`,
    '-q:v', '3', '-y', opts.outAbs
  ]
  try {
    const res = await spawnRun(opts.ffmpeg, args, { timeoutMs: 60000, signal: opts.signal })
    return res.code === 0 && fs.existsSync(opts.outAbs) && fs.statSync(opts.outAbs).size > 0
  } catch {
    return false
  }
}

export async function extractAudioWav(opts: {
  ffmpeg: string
  file: string
  outAbs: string
  signal?: AbortSignal
}): Promise<boolean> {
  fs.mkdirSync(path.dirname(opts.outAbs), { recursive: true })
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', opts.file, '-vn', '-ac', '1', '-ar', '16000', '-f', 'wav', opts.outAbs]
  try {
    const res = await spawnRun(opts.ffmpeg, args, { timeoutMs: 15 * 60 * 1000, signal: opts.signal })
    return res.code === 0 && fs.existsSync(opts.outAbs)
  } catch {
    return false
  }
}

export function aspectLabel(w: number | null, h: number | null): string | null {
  if (!w || !h) return null
  const r = w / h
  const known: [number, string][] = [[16 / 9, '16:9'], [9 / 16, '9:16'], [1, '1:1'], [4 / 3, '4:3'], [3 / 2, '3:2'], [2.35, '2.35:1'], [2.39, '2.39:1']]
  let best: string | null = null
  let diff = 0.08
  for (const [v, label] of known) {
    const d = Math.abs(r - v)
    if (d < diff) { diff = d; best = label }
  }
  return best
}

export function resolutionLabel(w: number | null, h: number | null): string | null {
  if (!w || !h) return null
  const short = Math.min(w, h)
  if (short >= 2000) return '4K'
  if (short >= 1000) return '1080P'
  if (short >= 700) return '720P'
  return short + 'P'
}