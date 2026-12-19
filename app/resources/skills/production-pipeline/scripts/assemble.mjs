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
  resolveWorkspacePath,
  safeSegment,
  requirePlanGate
} from './lib.mjs'
import { scriptAuditGate } from './gates.mjs'

const args = await readArgs()
const planPath = path.resolve(args.planPath || 'production.json')
let plan = args.plan
if (!plan) {
  if (!fs.existsSync(planPath)) exitJson({ ok: false, error: `制片计划不存在：${planPath}；先运行 plan-build。` }, 1)
  plan = readJson(planPath)
}
requirePlanGate(planPath, plan)
const scriptGate = scriptAuditGate(plan, args.scriptAuditPath)
if (!scriptGate.ok) exitJson({ ok: false, error: `剧本诊断未通过，不能拼接成片：${scriptGate.messages.join('；')}`, gate: scriptGate }, 1)
const videos = args.videos && typeof args.videos === 'object' ? args.videos : {}
const audio = args.audio && typeof args.audio === 'object' ? args.audio : {}
const ambient = args.ambient && typeof args.ambient === 'object' ? args.ambient : {}
const nativeMap = args.native && typeof args.native === 'object' ? args.native : {}
const audioMode = args.audioMode === 'native' ? 'native' : 'post'
const lineAudio = args.lineAudio && typeof args.lineAudio === 'object' ? args.lineAudio : {}
const ffmpeg = String(args.ffmpeg || process.env.FFMPEG_PATH || 'ffmpeg')
const fps = Math.max(12, Math.min(60, Number(args.fps) || 24))
const gapMs = Math.max(0, Math.min(2000, Number(args.gapMs) || 250))
const dryRun = args.dryRun === true
const masterArg = String(args.masterAudio || '').trim()
const masterAudio = masterArg ? resolveFile(masterArg) : ''
if (masterArg && !masterAudio) exitJson({ ok: false, error: `整片混音文件不存在：${masterArg}` }, 1)
const useMaster = Boolean(masterAudio)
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
const SEAM_FRAME_WIDTH = 64
const SEAM_FRAME_HEIGHT = 36
const SEAM_MAD_LIMIT = 6
const SEAM_DHASH_LIMIT = 4
const SEAM_DHASH_COLUMNS = 9
const SEAM_DHASH_ROWS = 8
let cachedVideoEncoder = ''

const shots = []
for (const episode of plan.episodes || []) {
  for (const scene of episode.scenes || []) {
    for (const shot of scene.shots || []) shots.push({ episode, scene, shot, key: String(shot.key || '') })
  }
}

const segments = []
const segmentMeta = []
const warnings = []
const missing = []
let cursor = 0
const srtLines = []
let srtIndex = 0

if (useMaster && (Object.keys(audio).length || Object.keys(ambient).length || Object.keys(nativeMap).length)) {
  warnings.push('已提供整片混音，逐镜台词轨、背景轨与原生声设置将被忽略')
}

for (const [shotIndex, { shot, key }] of shots.entries()) {
  const video = resolveFile(videos[key])
  if (!video) { missing.push(`${key}:视频`); warnings.push(`${key} 没有视频文件，已从成片跳过`); continue }
  const track = useMaster ? '' : resolveFile(audio[key])
  if (!useMaster && audio[key] && !track) warnings.push(`${key} 的台词轨文件不存在：${audio[key]}`)
  const audioSec = track ? fileWavDuration(track) : 0
  if (!useMaster && audio[key] && !audioSec) warnings.push(`${key} 的台词轨不是可读 WAV，混音时跳过该轨`)
  const ambientTrack = useMaster ? '' : resolveFile(ambient[key])
  if (!useMaster && ambient[key] && !ambientTrack) warnings.push(`${key} 的背景音轨文件不存在：${ambient[key]}`)
  const ambientSec = ambientTrack ? fileWavDuration(ambientTrack) : 0
  if (!useMaster && ambient[key] && !ambientSec) warnings.push(`${key} 的背景音轨不是可读 WAV，混音时跳过该轨`)
  const nativeAudio = useMaster ? false : nativeMap[key] === false ? false : nativeMap[key] === true ? true : audioMode === 'native' ? probeAudio(video) : false
  const planned = Number(shot.durationSec) || 3
  const duration = Math.max(planned, audioSec, ambientSec, 1)
  const segment = path.join(segmentDir, `${String(segments.length + 1).padStart(2, '0')}-${safeSegment(key)}.mp4`)
  segments.push({
    shotKey: key,
    video,
    audio: useMaster ? null : (audioSec ? track : null),
    ambient: useMaster ? null : (ambientSec ? ambientTrack : null),
    nativeAudio,
    videoOnly: useMaster,
    durationSec: round3(duration),
    segment
  })
  segmentMeta.push({ shotIndex, continuity: String(shot.continuity || '') })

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
    else if (explicit) warnings.push(`${line.id || '?'} 的 startMs 超出镜头时长，字幕已跳过`)
    offset += lineDur + gapMs / 1000
  }
  cursor += duration
}

if (!segments.length) exitJson({ ok: false, error: '没有任何可拼接的镜头视频', missing, warnings }, 1)
if (segments.length > 40) warnings.push(`本次拼片 ${segments.length} 个镜头，单次执行可能超过 300 秒上限；建议分组或先降低分辨率`)
const srt = srtLines.map(line => `${line.index}\n${stamp(line.startSec)} --> ${stamp(line.endSec)}\n${line.text}\n`).join('\n')

if (dryRun) {
  exitJson({
    ok: true,
    dryRun: true,
    size,
    fps,
    audioMode,
    masterAudio: useMaster,
    durationSec: round3(cursor),
    segments,
    srt,
    srtPath,
    outPath,
    missing,
    warnings
  })
}

if (missing.length) {
  exitJson({
    ok: false,
    error: `有 ${missing.length} 个镜头缺少视频，未拼接成片；先补齐缺失镜头或确认要删掉这些镜头`,
    missing,
    warnings
  }, 1)
}

for (const [index, item] of segments.entries()) {
  const meta = segmentMeta[index]
  if (index === 0 || meta.continuity !== 'chain') continue
  if (meta.shotIndex !== segmentMeta[index - 1].shotIndex + 1) continue
  const prev = segments[index - 1]
  if (path.resolve(prev.video).toLowerCase() === path.resolve(item.video).toLowerCase()) continue
  if (isDuplicateFirstFrame(prev.video, item.video)) item.dropFirstFrame = true
}

fs.mkdirSync(segmentDir, { recursive: true })
for (const item of segments) {
  normalizeSegment(item, size, fps)
}
fs.mkdirSync(path.dirname(outPath), { recursive: true })
const listPath = path.join(segmentDir, 'concat.txt')
fs.writeFileSync(listPath, segments.map(item => `file '${item.segment.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'))
const concatPath = useMaster ? path.join(segmentDir, 'concat-video.mp4') : outPath
let concat = run([...['-f', 'concat', '-safe', '0', '-i', listPath], '-c', 'copy', '-y', concatPath])
if (concat.status !== 0) {
  concat = run([
    '-f', 'concat', '-safe', '0', '-i', listPath,
    ...videoEncoderArgs(), '-pix_fmt', 'yuv420p',
    ...(useMaster
      ? ['-an']
      : ['-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2']),
    '-movflags', '+faststart', '-y', concatPath
  ])
}
if (concat.status !== 0 || !fs.existsSync(concatPath)) {
  exitJson({
    ok: false,
    error: '拼接失败；请检查 FFmpeg 路径或分段视频编码是否一致。',
    stderr: String(concat.stderr || '').slice(-1600),
    segments: segments.map(item => item.segment)
  }, 1)
}
if (useMaster) {
  const mux = run([
    '-i', concatPath,
    '-i', masterAudio,
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-shortest', '-movflags', '+faststart', '-y', outPath
  ])
  try { fs.rmSync(concatPath, { force: true }) } catch {}
  if (mux.status !== 0 || !fs.existsSync(outPath)) {
    exitJson({
      ok: false,
      error: '整片混音套用失败；检查混音 WAV 是否可读、时长是否覆盖视频。',
      stderr: String(mux.stderr || '').slice(-1600)
    }, 1)
  }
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
  masterAudio: useMaster,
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
  const videoPrefix = item.dropFirstFrame ? 'trim=start_frame=1,setpts=PTS-STARTPTS,' : ''
  if (item.videoOnly) {
    const filter = `[0:v]${videoPrefix}scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${rate},tpad=stop_mode=clone:stop_duration=300,trim=duration=${duration}[v]`
    const result = run([
      ...inputs,
      '-filter_complex', filter,
      '-map', '[v]', '-an',
      '-t', String(duration),
      ...videoEncoderArgs(), '-pix_fmt', 'yuv420p',
      '-y', item.segment
    ])
    if (result.status !== 0 || !fs.existsSync(item.segment)) {
      exitJson({
        ok: false,
        error: `镜头 ${item.shotKey} 归一化失败；检查视频能否解码、FFmpeg 是否可用。`,
        stderr: String(result.stderr || '').slice(-1600)
      }, 1)
    }
    return
  }
  const filter = [
    `[0:v]${videoPrefix}scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1,fps=${rate},tpad=stop_mode=clone:stop_duration=300,trim=duration=${duration}[v]`,
    ...filterParts
  ].join(';')
  const result = run([
    ...inputs,
    '-filter_complex', filter,
    '-map', '[v]', '-map', '[a]',
    '-t', String(duration),
    ...videoEncoderArgs(), '-pix_fmt', 'yuv420p',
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

function videoEncoder() {
  if (cachedVideoEncoder) return cachedVideoEncoder
  const result = spawnSync(ffmpeg, ['-hide_banner', '-encoders'], { windowsHide: true, encoding: 'utf8', timeout: 15000 })
  const listing = String(result.stdout || '') + String(result.stderr || '')
  cachedVideoEncoder = ['libx264', 'libopenh264', 'h264_mf', 'mpeg4'].find(name => new RegExp(`(^|\\s)${name}(\\s|$)`, 'm').test(listing)) || 'libx264'
  return cachedVideoEncoder
}

function videoEncoderArgs() {
  const name = videoEncoder()
  if (name === 'libx264') return ['-c:v', name, '-preset', 'veryfast', '-crf', '20']
  if (name === 'libopenh264') return ['-c:v', name, '-b:v', '8M']
  if (name === 'mpeg4') return ['-c:v', name, '-q:v', '4']
  return ['-c:v', name, '-b:v', '8M']
}

function probeSize(file) {
  const result = spawnSync(ffmpeg, ['-i', file], { windowsHide: true, encoding: 'utf8', timeout: 30000 })
  const match = /Video:.*? (\d{2,5})x(\d{2,5})/.exec(String(result.stderr || ''))
  return match ? { width: Number(match[1]), height: Number(match[2]) } : null
}

function sampleBoundaryFrame(file, tail = false) {
  const argv = ['-hide_banner', '-loglevel', 'error']
  if (tail) argv.push('-sseof', '-0.2')
  argv.push(
    '-i', file,
    ...(tail ? [] : ['-frames:v', '1']),
    '-vf', `scale=${SEAM_FRAME_WIDTH}:${SEAM_FRAME_HEIGHT}:flags=area`,
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'
  )
  const result = spawnSync(ffmpeg, argv, { windowsHide: true, encoding: 'buffer', timeout: 15000, maxBuffer: 4 * 1024 * 1024 })
  if (result.status !== 0 || !result.stdout) return null
  const frameBytes = SEAM_FRAME_WIDTH * SEAM_FRAME_HEIGHT * 3
  const count = Math.floor(result.stdout.length / frameBytes)
  if (count < 1) return null
  const start = (tail ? count - 1 : 0) * frameBytes
  return result.stdout.subarray(start, start + frameBytes)
}

function dhashCells(pixels) {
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

function seamFrameSimilar(a, b) {
  if (!a || !b || a.length !== b.length) return false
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

// 承接（chain）镜头把上一镜尾帧作为源第 0 帧时，直接拼接会连停两帧；仅在相邻且边界帧近似时丢弃该帧。
function isDuplicateFirstFrame(prevFile, curFile) {
  try {
    const tail = sampleBoundaryFrame(prevFile, true)
    const head = sampleBoundaryFrame(curFile, false)
    return seamFrameSimilar(tail, head)
  } catch {
    return false
  }
}

function resolveFile(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  return resolveWorkspacePath(raw, { mustExist: true })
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