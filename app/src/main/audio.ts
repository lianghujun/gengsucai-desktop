import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import type { AudioEvent, ComponentsReport, SettingsState, TranscriptSegment } from '../shared/types'
import type { LibraryDB } from './db'
import { extractAudioWav } from './ffmpeg'

interface LibRef { root: string; db: LibraryDB; name: string }
function analysisDir(root: string, sha: string): string {
  return path.join(root, 'analysis', sha)
}

function run(cmd: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let done = false
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const finish = (r: { code: number | null; stdout: string; stderr: string }) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(r)
    }
    const onAbort = () => { try { child.kill() } catch {}; finish({ code: null, stdout, stderr: stderr + '\n[cancel]' }) }
    const timer = setTimeout(() => { try { child.kill() } catch {}; finish({ code: null, stdout, stderr: stderr + '\n[timeout]' }) }, timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', d => { stdout += String(d) })
    child.stderr?.on('data', d => { stderr += String(d) })
    child.on('error', err => finish({ code: null, stdout, stderr: stderr + String(err) }))
    child.on('close', code => finish({ code, stdout, stderr }))
  })
}

function findOnPath(name: string): string | null {
  const dirs = (process.env.PATH || '').split(path.delimiter).map(d => d.replace(/^"|"$/g, '')).filter(Boolean)
  for (const d of dirs) {
    for (const ext of ['.exe', '']) {
      const p = path.join(d, name + ext)
      try { if (fs.statSync(p).isFile()) return p } catch {}
    }
  }
  return null
}

function walk(root: string, maxDepth: number, filter: (f: string) => boolean, out: string[], depth = 0): void {
  if (depth > maxDepth) return
  let entries: fs.Dirent[]
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { return }
  for (const e of entries) {
    const p = path.join(root, e.name)
    if (e.isDirectory()) walk(p, maxDepth, filter, out, depth + 1)
    else if (filter(e.name)) out.push(p)
  }
}

export interface AudioPaths { whisper: string | null; model: string | null }

export function resolveAudioTools(settings: SettingsState, report: ComponentsReport | null): AudioPaths {
  const fromReport = {
    whisper: report?.active.whisper && fs.existsSync(report.active.whisper) ? report.active.whisper : null,
    model: report?.active.asrModel && fs.existsSync(report.active.asrModel) ? report.active.asrModel : null
  }
  if (fromReport.whisper && fromReport.model) return fromReport
  const roots = [
    settings.modelDir, settings.engineDir, ...(settings.extraDirs || []),
    path.join(os.homedir(), '.cache', 'whisper.cpp')
  ].filter((x): x is string => !!x)
  let whisper: string | null = fromReport.whisper
  let model: string | null = fromReport.model
  const p = findOnPath('whisper-cli')
  if (p && /whisper/i.test(p)) whisper = p
  for (const r of roots) {
    if (!whisper) {
      const found: string[] = []
      walk(r, 5, n => /^(whisper-cli|main)\.exe$/i.test(n), found)
      whisper = found[0] || null
    }
    if (!model) {
      const models: string[] = []
      walk(r, 5, n => /^ggml-(tiny|base|small|medium|large)[\w.-]*\.bin$/i.test(n), models)
      models.sort((a, b) => scoreModel(b) - scoreModel(a))
      model = models[0] || null
    }
  }
  return { whisper, model }
}

function scoreModel(f: string): number {
  const n = path.basename(f).toLowerCase()
  if (/medium/.test(n)) return 40
  if (/small/.test(n)) return 30
  if (/base/.test(n)) return 20
  return 10
}

interface WhisperSegment { startMs: number; endMs: number; text: string; confidence: number | null }

function parseWhisperJson(file: string): WhisperSegment[] {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    const arr = Array.isArray(j.transcription) ? j.transcription : Array.isArray(j.segments) ? j.segments : []
    return arr.map((s: any) => {
      let start = 0
      let end = 0
      if (s.offsets && typeof s.offsets.from === 'number') {
        start = s.offsets.from
        end = s.offsets.to
      } else if (s.timestamps) {
        start = parseTs(s.timestamps.from)
        end = parseTs(s.timestamps.to)
      } else {
        start = Math.round((s.start || 0) * 1000)
        end = Math.round((s.end || 0) * 1000)
      }
      return { startMs: Math.round(start), endMs: Math.round(end), text: String(s.text || '').trim(), confidence: s.confidence ?? null }
    }).filter(s => s.text)
  } catch {
    return []
  }
}

function parseTs(s: string): number {
  const m = /(\d+):(\d+):(\d+)[.,](\d+)/.exec(String(s))
  if (!m) return 0
  return ((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000) + Number(m[4].padEnd(3, '0').slice(0, 3))
}

function parseSilence(stderr: string, durationMs: number): { startMs: number; endMs: number }[] {
  const out: { startMs: number; endMs: number }[] = []
  let cur: number | null = null
  for (const line of stderr.split(/\r?\n/)) {
    const s = /silence_start:\s*([0-9.]+)/.exec(line)
    if (s) { cur = Math.round(Number(s[1]) * 1000); continue }
    const e = /silence_end:\s*([0-9.]+)/.exec(line)
    if (e && cur != null) {
      out.push({ startMs: cur, endMs: Math.round(Number(e[1]) * 1000) })
      cur = null
    }
  }
  if (cur != null && durationMs) out.push({ startMs: cur, endMs: durationMs })
  return out
}

function gapsBetween(speech: WhisperSegment[], silences: { startMs: number; endMs: number }[], durationMs: number): AudioEvent[] {
  const step = 200
  const n = Math.max(1, Math.ceil(durationMs / step))
  const kinds: AudioEvent['kind'][] = new Array(n).fill('ambient')
  const mark = (start: number, end: number, kind: AudioEvent['kind']) => {
    const a = Math.max(0, Math.floor(start / step))
    const b = Math.min(n, Math.ceil(end / step))
    for (let i = a; i < b; i++) kinds[i] = kind
  }
  for (const s of silences) mark(s.startMs, s.endMs, 'silence')
  for (const s of speech) mark(s.startMs, s.endMs, 'speech')
  const runs: { kind: AudioEvent['kind']; startMs: number; endMs: number }[] = []
  for (let i = 0; i < n; i++) {
    const start = i * step
    const end = Math.min(durationMs, (i + 1) * step)
    const last = runs[runs.length - 1]
    if (last && last.kind === kinds[i]) last.endMs = end
    else runs.push({ kind: kinds[i], startMs: start, endMs: end })
  }
  const label = (_k: AudioEvent['kind']): string | null => null
  return runs
    .filter(r => r.endMs - r.startMs >= 400)
    .map((r, i) => ({ id: i + 1, startMs: r.startMs, endMs: r.endMs, kind: r.kind, label: label(r.kind), confidence: null }))
}

export async function runAudioPipeline(opts: {
  lib: LibRef
  assetId: number
  runId: number
  settings: SettingsState
  report: ComponentsReport | null
  signal: AbortSignal
  ffmpeg: string
}): Promise<{ transcript: TranscriptSegment[]; events: AudioEvent[] }> {
  const { lib, assetId, runId, settings, report, signal, ffmpeg } = opts
  const row = lib.db.assetRow(assetId)
  const detail = lib.db.detail(assetId)
  if (!row || !detail || !detail.durationMs) return { transcript: [], events: [] }
  const durationMs = detail.durationMs
  const dir = analysisDir(lib.root, row.sha256)
  const tmp = path.join(os.tmpdir(), 'gengsucai-asr')
  fs.mkdirSync(tmp, { recursive: true })
  const token = `${assetId}-${Date.now()}`
  const wav = path.join(tmp, `a-${token}.wav`)
  const src = path.join(lib.root, row.relPath)
  const tempModel = path.join(tmp, `m-${token}.bin`)
  const outBase = path.join(tmp, `t-${token}`)
  let modelCopied = false
  try {
    const ok = await extractAudioWav({ ffmpeg, file: src, outAbs: wav, signal })
    if (!ok) return { transcript: [], events: [] }

    // 静音区间
    let silences: { startMs: number; endMs: number }[] = []
    const sd = await run(ffmpeg, ['-hide_banner', '-nostats', '-i', src, '-af', 'silencedetect=noise=-35dB:d=0.7', '-f', 'null', '-'], Math.min(120000, durationMs + 30000), signal)
    silences = parseSilence(sd.stderr, durationMs)

    const tools = resolveAudioTools(settings, report)
    let segments: WhisperSegment[] = []
    if (tools.whisper && tools.model && !signal.aborted) {
      // whisper-cli 对非 ASCII 路径处理不可靠，模型与输入统一放到 ASCII 临时目录
      try {
        fs.linkSync(tools.model, tempModel)
      } catch {
        fs.copyFileSync(tools.model, tempModel)
      }
      modelCopied = true
      const res = await run(tools.whisper, ['-m', tempModel, '-f', wav, '-l', 'auto', '-oj', '-of', outBase], Math.min(30 * 60 * 1000, durationMs * 3 + 60000), signal)
      if (res.code === 0) {
        const json = outBase + '.json'
        if (fs.existsSync(json)) segments = parseWhisperJson(json)
      }
    }
    const transcript: TranscriptSegment[] = segments.map((s, i) => ({
      id: i + 1, startMs: s.startMs, endMs: s.endMs, speaker: null, text: s.text, confidence: s.confidence
    }))
    const events: AudioEvent[] = gapsBetween(segments, silences, durationMs)
    return { transcript, events }
  } finally {
    for (const p of [wav, outBase + '.json', modelCopied ? tempModel : '', outBase + '.txt', outBase + '.srt', outBase + '.vtt']) {
      if (p) { try { fs.rmSync(p, { force: true }) } catch {} }
    }
  }
}