import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { AiTimelineBundle, AiTimelineClip } from '../shared/ai'

function run(cmd: string, args: string[], timeoutMs = 10 * 60 * 1000, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('混音导出已取消')); return }
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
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
      finish(() => reject(new Error('混音导出已取消')))
    }
    timer = setTimeout(() => {
      try { child.kill() } catch {}
      finish(() => reject(new Error('混音导出超时')))
    }, timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-8000) })
    child.on('error', error => finish(() => reject(new Error(`无法启动 FFmpeg：${error.message}`))))
    child.on('close', code => {
      finish(() => {
        if (code === 0) resolve()
        else reject(new Error(stderr.trim().split('\n').slice(-4).join(' ') || `FFmpeg 退出码 ${code}`))
      })
    })
  })
}

function seconds(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(3)
}

export function automationVolume(points: AiTimelineClip['automation'], durationMs: number): string {
  if (!points.length) return ''
  const gains = points.map(point => Math.pow(10, Math.max(-60, Math.min(12, point.gainDb)) / 20))
  let expr = gains[gains.length - 1].toFixed(4)
  for (let index = points.length - 2; index >= 0; index -= 1) {
    const start = (points[index].tMs / 1000).toFixed(3)
    const end = (points[index + 1].tMs / 1000).toFixed(3)
    const from = gains[index].toFixed(4)
    const slope = ((gains[index + 1] - gains[index]) / Math.max(0.001, points[index + 1].tMs - points[index].tMs) * 1000).toFixed(4)
    expr = `if(lt(t,${end}),${from}+(${slope})*(t-${start}),${expr})`
  }
  const first = gains[0].toFixed(4)
  expr = `if(lt(t,${(points[0].tMs / 1000).toFixed(3)}),${first},${expr})`
  void durationMs
  return `volume=eval=frame:volume='${expr}'`
}

function atempoChain(rate: number): string[] {
  if (Math.abs(rate - 1) <= 0.001) return []
  const filters: string[] = []
  let value = rate
  while (value > 2) { filters.push('atempo=2'); value /= 2 }
  while (value < 0.5) { filters.push('atempo=0.5'); value /= 0.5 }
  if (Math.abs(value - 1) > 0.001) filters.push(`atempo=${value.toFixed(3)}`)
  return filters
}

function clipFilter(clip: AiTimelineClip, index: number, laneGainDb: number): string {
  const rate = Math.max(0.25, Math.min(4, Number(clip.playbackRate) || 1))
  const durationMs = Math.max(1, Math.round((clip.outMs - clip.inMs) / rate))
  const parts = [
    `atrim=start=${seconds(clip.inMs)}:end=${seconds(clip.outMs)}`,
    'asetpts=PTS-STARTPTS',
    ...atempoChain(rate)
  ]
  const gain = clip.gainDb + laneGainDb
  if (Math.abs(gain) > 0.01) parts.push(`volume=${gain.toFixed(2)}dB`)
  const automation = automationVolume(clip.automation || [], durationMs)
  if (automation) parts.push(automation)
  if (clip.fadeInMs > 0) parts.push(`afade=t=in:st=0:d=${seconds(Math.min(clip.fadeInMs, durationMs))}`)
  if (clip.fadeOutMs > 0) parts.push(`afade=t=out:st=${seconds(Math.max(0, durationMs - clip.fadeOutMs))}:d=${seconds(clip.fadeOutMs)}`)
  parts.push(`adelay=${Math.round(clip.startMs)}:all=1`)
  return `[${index}:a]${parts.join(',')}[c${index}]`
}

export interface MixdownResult {
  relPath: string | null
  absPath: string
  durationMs: number
  clipCount: number
}

export async function renderMixdownFromBundle(
  bundle: AiTimelineBundle,
  root: string,
  projectId: number,
  ffmpeg: string,
  options: { masterGainDb?: number; loudnessNorm?: boolean; outDir?: string; includeNative?: boolean; signal?: AbortSignal } = {}
): Promise<MixdownResult> {
  if (!ffmpeg || !fs.existsSync(ffmpeg)) throw new Error('未找到 FFmpeg，请先在设置中登记')
  const clips = bundle.clips.filter(clip => {
    if (options.includeNative === false && clip.sourceKind === 'native') return false
    if (clip.muted) return false
    if (bundle.state.laneMuted[clip.lane]) return false
    return clip.url && !clip.missing && clip.outMs > clip.inMs
  })
  if (!clips.length) throw new Error('时间线上没有可导出的音频片段')
  const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error']
  const filters: string[] = []
  clips.forEach((clip, index) => {
    args.push('-i', path.join(root, clip.sourceRelPath))
    filters.push(clipFilter(clip, index, 0))
  })
  const mixed = clips.map((_, index) => `[c${index}]`).join('')
  filters.push(`${mixed}amix=inputs=${clips.length}:normalize=0:dropout_transition=0[mix]`)
  const master = options.masterGainDb ?? bundle.state.masterGainDb
  const norm = options.loudnessNorm ?? bundle.state.loudnessNorm
  const chain: string[] = [`volume=${Number(master || 0).toFixed(2)}dB`]
  if (norm) chain.push('loudnorm=I=-16:TP=-1.5:LRA=11')
  filters.push(`[mix]${chain.join(',')}[out]`)
  const fileName = `mix-${Date.now()}.wav`
  const rel = options.outDir ? null : `ai-projects/${projectId}/mixes/${fileName}`
  const abs = options.outDir ? path.join(options.outDir, fileName) : path.join(root, rel!)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  const scriptFile = path.join(os.tmpdir(), `gengshipin-mix-${process.pid}-${Date.now()}.txt`)
  fs.writeFileSync(scriptFile, filters.join(';'), 'utf8')
  args.push('-filter_complex_script', scriptFile, '-map', '[out]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', abs)
  try {
    await run(ffmpeg, args, 10 * 60 * 1000, options.signal)
  } catch (error) {
    try { fs.rmSync(abs, { force: true }) } catch {}
    throw error
  } finally {
    try { fs.rmSync(scriptFile, { force: true }) } catch {}
  }
  return { relPath: rel, absPath: abs, durationMs: bundle.durationMs, clipCount: clips.length }
}
