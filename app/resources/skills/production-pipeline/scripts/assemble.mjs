import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  estimateSpeechSec,
  exitJson,
  fileWavDuration,
  projectSize,
  readArgs,
  readJson,
  safeSegment,
  requirePlanGate
} from './lib.mjs'

const args = await readArgs()
const planPath = path.resolve(args.planPath || 'production.json')
let plan = args.plan
if (!plan) {
  if (!fs.existsSync(planPath)) exitJson({ ok: false, error: `制片计划不存在：${planPath}；先运行 plan-build。` }, 1)
  plan = readJson(planPath)
}
requirePlanGate(planPath, plan)
const videos = args.videos && typeof args.videos === 'object' ? args.videos : {}
const audio = args.audio && typeof args.audio === 'object' ? args.audio : {}
const ambient = args.ambient && typeof args.ambient === 'object' ? args.ambient : {}
const nativeMap = args.native && typeof args.native === 'object' ? args.native : {}
const lineAudio = args.lineAudio && typeof args.lineAudio === 'object' ? args.lineAudio : {}
const ffmpeg = String(args.ffmpeg || process.env.FFMPEG_PATH || 'ffmpeg')
const fps = Math.max(12, Math.min(60, Number(args.fps) || 24))
const gapMs = Math.max(0, Math.min(2000, Number(args.gapMs) || 250))
const dryRun = args.dryRun === true
let size = args.width && args.height
  ? { width: Number(args.width), height: Number(args.height) }
  : projectSize(plan.aspectRatio, plan.resolution)
if (!dryRun && !(args.width && args.height)) {
  const firstVideo = Object.values(videos).map(resolveFile).find(Boolean)
  const probed = firstVideo ? probeSize(firstVideo) : null
  if (probed) size = probed
}
const outPath = path.resolve(args.outPath || 'final.mp4')
const srtPath = path.resolve(args.srtPath || outPath.replace(/\.[^.]+$/, '') + '.srt')
const segmentDir = path.resolve(args.segmentDir || '.assemble')
const keepSegments = args.keepSegments === true

const shots = []
for (const episode of plan.episodes || []) {
  for (const scene of episode.scenes || []) {
    for (const shot of scene.shots || []) shots.push({ episode, scene, shot, key: String(shot.key || '') })
  }
}

const segments = []
const warnings = []
const missing = []
let cursor = 0
const srtLines = []
let srtIndex = 0

for (const { shot, key } of shots) {
  const video = resolveFile(videos[key])
  if (!video) { missing.push(`${key}:视频`); warnings.push(`${key} 没有视频文件，已从成片跳过`); continue }
  const track = resolveFile(audio[key])
  if (audio[key] && !track) warnings.push(`${key} 的台词轨文件不存在：${audio[key]}`)
  const audioSec = track ? fileWavDuration(track) : 0
  if (audio[key] && !audioSec) warnings.push(`${key} 的台词轨不是可读 WAV，混音时跳过该轨`)
  const ambientTrack = resolveFile(ambient[key])
  if (ambient[key] && !ambientTrack) warnings.push(`${key} 的背景音轨文件不存在：${ambient[key]}`)
  const ambientSec = ambientTrack ? fileWavDuration(ambientTrack) : 0
  if (ambient[key] && !ambientSec) warnings.push(`${key} 的背景音轨不是可读 WAV，混音时跳过该轨`)
  const nativeAudio = nativeMap[key] === false ? false : nativeMap[key] === true ? true : probeAudio(video)
  const planned = Number(shot.durationSec) || 3
  const duration = Math.max(planned, audioSec, ambientSec, 1)
  const segment = path.join(segmentDir, `${String(segments.length + 1).padStart(2, '0')}-${safeSegment(key)}.mp4`)
  segments.push({
    shotKey: key,
    video,
    audio: audioSec ? track : null,
    ambient: ambientSec ? ambientTrack : null,
    nativeAudio,
    durationSec: round3(duration),
    segment
  })

  const offsetStart = cursor
  let offset = 0
  for (const line of shot.dialogue || []) {
    const text = String(line.text || '').trim()
    if (!text) continue
    const lineDur = fileWavDuration(resolveFile(lineAudio[String(line.id || '')]) || '') || estimateSpeechSec(text)
    const explicit = line.startMs != null && Number.isFinite(Number(line.startMs)) && Number(line.startMs) >= 0
    const startSec = offsetStart + (explicit ? Number(line.startMs) / 1000 : offset)
    const endSec = Math.min(offsetStart + duration, startSec + lineDur)
    if (endSec > startSec) srtLines.push({ index: ++srtIndex, startSec, endSec, text })
    offset += lineDur + gapMs / 1000
  }
  cursor += duration
}

if (!segments.length) exitJson({ ok: false, error: '没有任何可拼接的镜头视频', missing, warnings }, 1)
const srt = srtLines.map(line => `${line.index}\n${stamp(line.startSec)} --> ${stamp(line.endSec)}\n${line.text}\n`).join('\n')

if (dryRun) {
  exitJson({
    ok: true,
    dryRun: true,
    size,
    fps,
    durationSec: round3(cursor),
    segments,
    srt,
    srtPath,
    outPath,
    missing,
    warnings
  })
}

fs.mkdirSync(segmentDir, { recursive: true })
for (const item of segments) {
  normalizeSegment(item, size, fps)
}
fs.mkdirSync(path.dirname(outPath), { recursive: true })
const listPath = path.join(segmentDir, 'concat.txt')
fs.writeFileSync(listPath, segments.map(item => `file '${item.segment.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'))
let concat = run([...['-f', 'concat', '-safe', '0', '-i', listPath], '-c', 'copy', '-y', outPath])
if (concat.status !== 0) {
  concat = run([
    '-f', 'concat', '-safe', '0', '-i', listPath,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart', '-y', outPath
  ])
}
if (concat.status !== 0 || !fs.existsSync(outPath)) {
  exitJson({
    ok: false,
    error: '拼接失败；请检查 FFmpeg 路径或分段视频编码是否一致。',
    stderr: String(concat.stderr || '').slice(-1600),
    segments: segments.map(item => item.segment)
  }, 1)
}
fs.mkdirSync(path.dirname(srtPath), { recursive: true })
fs.writeFileSync(srtPath, srt)
if (!keepSegments) {
  for (const item of segments) { try { fs.rmSync(item.segment, { force: true }) } catch {} }
  try { fs.rmSync(listPath, { force: true }) } catch {}
  try { fs.rmdirSync(segmentDir) } catch {}
}
exitJson({
  ok: true,
  outPath,
  srtPath,
  size,
  fps,
  durationSec: round3(cursor),
  shots: segments.length,
  subtitleLines: srtLines.length,
  missing,
  warnings
})

function normalizeSegment(item, target, rate) {
  const inputs = ['-i', item.video]
  const filterParts = []
  const audioLabels = []
  let inputIndex = 1
  const duration = item.durationSec

  if (item.nativeAudio) {
    filterParts.push(`[0:a]aresample=48000,aformat=channel_layouts=stereo,volume=1.0,apad=pad_dur=300,atrim=duration=${duration}[native]`)
    audioLabels.push('[native]')
  }
  if (item.audio) {
    const idx = inputIndex++
    inputs.push('-i', item.audio)
    filterParts.push(`[${idx}:a]aresample=48000,aformat=channel_layouts=stereo,volume=1.0,apad=pad_dur=300,atrim=duration=${duration}[dialogue]`)
    audioLabels.push('[dialogue]')
  }
  if (item.ambient) {
    const idx = inputIndex++
    inputs.push('-i', item.ambient)
    filterParts.push(`[${idx}:a]aresample=48000,aformat=channel_layouts=stereo,volume=0.35,apad=pad_dur=300,atrim=duration=${duration}[ambient]`)
    audioLabels.push('[ambient]')
  }
  if (!audioLabels.length) {
    const idx = inputIndex++
    inputs.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000')
    filterParts.push(`[${idx}:a]apad=pad_dur=300,atrim=duration=${duration}[silence]`)
    audioLabels.push('[silence]')
  }
  if (audioLabels.length === 1) {
    filterParts.push(`${audioLabels[0]}anull[a]`)
  } else {
    filterParts.push(`${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.95[a]`)
  }

  const width = Math.max(64, Math.round(target.width))
  const height = Math.max(64, Math.round(target.height))
  const filter = [
    `[0:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${rate},tpad=stop_mode=clone:stop_duration=300,trim=duration=${duration}[v]`,
    ...filterParts
  ].join(';')
  const result = run([
    ...inputs,
    '-filter_complex', filter,
    '-map', '[v]', '-map', '[a]',
    '-t', String(duration),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2',
    '-y', item.segment
  ])
  if (result.status !== 0 || !fs.existsSync(item.segment)) {
    exitJson({
      ok: false,
      error: `镜头 ${item.shotKey} 归一化失败；检查视频能否解码、FFmpeg 是否可用。`,
      stderr: String(result.stderr || '').slice(-1600)
    }, 1)
  }
}

function probeAudio(file) {
  const result = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { windowsHide: true, encoding: 'utf8', timeout: 30000 })
  return /\bAudio:\s/.test(String(result.stderr || ''))
}

function run(argv) {
  return spawnSync(ffmpeg, argv, { windowsHide: true, encoding: 'utf8', timeout: 300000 })
}

function probeSize(file) {
  const result = spawnSync(ffmpeg, ['-i', file], { windowsHide: true, encoding: 'utf8', timeout: 30000 })
  const match = /Video:.*? (\d{2,5})x(\d{2,5})/.exec(String(result.stderr || ''))
  return match ? { width: Number(match[1]), height: Number(match[2]) } : null
}

function resolveFile(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  const abs = path.resolve(raw)
  return fs.existsSync(abs) ? abs : ''
}

function round3(value) {
  return Math.round(Number(value) * 1000) / 1000
}

function stamp(seconds) {
  const total = Math.max(0, Math.round(seconds * 1000))
  const ms = total % 1000
  const sec = Math.floor(total / 1000) % 60
  const min = Math.floor(total / 60000) % 60
  const hour = Math.floor(total / 3600000)
  return `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms).padStart(3, '0')}`
}