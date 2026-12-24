import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { LibraryDB } from './db'
import { nativeAudioRelPath } from './timeline'

export interface ShotFrameExtraction {
  firstRel: string | null
  lastRel: string | null
  warnings: string[]
}

interface RunResult {
  code: number | null
  stdout: string
  stderr: string
}

function run(cmd: string, args: string[], timeoutMs = 60000, timeoutMessage = '抽帧超时'): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      reject(new Error(timeoutMessage))
    }, timeoutMs)
    child.stdout?.on('data', chunk => { stdout = (stdout + String(chunk)).slice(-12000) })
    child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4000) })
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
  })
}

function ffprobeFor(ffmpeg: string): string {
  const dir = path.dirname(ffmpeg)
  const base = path.basename(ffmpeg)
  if (/ffprobe/i.test(base)) return ffmpeg
  if (/ffmpeg/i.test(base)) return path.join(dir, base.replace(/ffmpeg/i, 'ffprobe'))
  const ext = path.extname(ffmpeg) || (process.platform === 'win32' ? '.exe' : '')
  return path.join(dir, `ffprobe${ext}`)
}

export interface VideoMediaProbe {
  available: boolean
  ok: boolean
  durationMs: number | null
  hasAudio: boolean | null
  error: string
}

function parseFfmpegDurationMs(text: string): number | null {
  const match = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/i.exec(text)
  if (!match) return null
  const total = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
  return Number.isFinite(total) && total > 0 ? Math.round(total * 1000) : null
}

export async function probeVideoMedia(ffmpeg: string, video: string): Promise<VideoMediaProbe> {
  const fail = (error: string, extra: Partial<VideoMediaProbe> = {}): VideoMediaProbe => ({
    available: false, ok: false, durationMs: null, hasAudio: null, error, ...extra
  })
  if (!ffmpeg || !fs.existsSync(ffmpeg)) return fail('未登记可用的 FFmpeg')
  if (!fs.existsSync(video)) return fail('视频文件不存在')
  const probe = ffprobeFor(ffmpeg)
  if (fs.existsSync(probe)) {
    try {
      const result = await run(probe, [
        '-v', 'error',
        '-show_entries', 'stream=codec_type,duration:format=duration',
        '-of', 'json', video
      ], 15000, 'ffprobe 查询超时')
      if (result.code !== 0) {
        const detail = result.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 300)
        return fail(detail || `ffprobe 退出码 ${result.code ?? '未知'}`, { available: true })
      }
      const parsed = JSON.parse(result.stdout)
      const streams = Array.isArray(parsed?.streams) ? parsed.streams : []
      const videoStream = streams.find((item: any) => String(item?.codec_type || '').toLowerCase() === 'video')
      const hasAudio = streams.some((item: any) => String(item?.codec_type || '').toLowerCase() === 'audio')
      if (!videoStream) return fail('文件里没有视频画面流', { available: true, hasAudio })
      const value = Number(videoStream?.duration ?? parsed?.format?.duration)
      return {
        available: true,
        ok: true,
        durationMs: Number.isFinite(value) && value > 0 ? Math.round(value * 1000) : null,
        hasAudio,
        error: ''
      }
    } catch (error: any) {
      return fail(String(error?.message || 'ffprobe 解析失败'), { available: true })
    }
  }
  // ffprobe 不在 FFmpeg 同目录时，用 ffmpeg 的输入信息兜底识别画面流、时长与音频流
  try {
    const result = await run(ffmpeg, ['-hide_banner', '-i', video], 15000, 'ffmpeg 查询超时')
    const text = result.stderr || ''
    const hasVideo = /Stream\s+#\d+:\d+[^\n]*:\s*Video:/i.test(text)
    const hasAudio = /Stream\s+#\d+:\d+[^\n]*:\s*Audio:/i.test(text)
    if (!hasVideo) {
      const detail = text.trim().split('\n').slice(-2).join(' ').slice(0, 300)
      return fail(detail || 'FFmpeg 未识别到视频画面流', { available: true, hasAudio })
    }
    return { available: true, ok: true, durationMs: parseFfmpegDurationMs(text), hasAudio, error: '' }
  } catch (error: any) {
    return fail(String(error?.message || 'FFmpeg 探测失败'), { available: true })
  }
}

export async function probeVideoDurationMs(ffmpeg: string, video: string): Promise<number | null> {
  const info = await probeVideoMedia(ffmpeg, video)
  return info.ok ? info.durationMs : null
}

export async function probeVideoHasAudio(ffmpeg: string, video: string): Promise<boolean | null> {
  const info = await probeVideoMedia(ffmpeg, video)
  return info.available && info.ok ? info.hasAudio : null
}

async function extractOne(ffmpeg: string, video: string, dest: string, at: 'first' | 'last'): Promise<void> {
  const args = ['-y', '-hide_banner', '-loglevel', 'error']
  if (at === 'last') args.push('-sseof', '-0.5')
  else args.push('-ss', '0')
  args.push('-i', video)
  if (at === 'last') args.push('-vf', 'reverse')
  args.push('-frames:v', '1', '-update', '1', dest)
  let result = await run(ffmpeg, args)
  if (at === 'last' && (result.code !== 0 || !fs.existsSync(dest) || fs.statSync(dest).size < 1024)) {
    fs.rmSync(dest, { force: true })
    result = await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-sseof', '-0.08', '-i', video, '-frames:v', '1', '-update', '1', dest])
  }
  if (result.code !== 0 || !fs.existsSync(dest) || fs.statSync(dest).size < 1024) {
    throw new Error(result.stderr.trim().split('\n').slice(-3).join(' ') || `抽取${at === 'last' ? '尾' : '首'}帧失败`)
  }
}

export async function extractShotVideoFrames(
  db: LibraryDB,
  ffmpeg: string,
  projectId: number,
  outlineId: number,
  videoAbsPath: string,
  slots: ('first' | 'last')[] = ['first', 'last']
): Promise<ShotFrameExtraction> {
  const warnings: string[] = []
  const firstRel = `ai-projects/${projectId}/frames/frame-${outlineId}-first-${Date.now()}.png`
  const lastRel = `ai-projects/${projectId}/frames/frame-${outlineId}-last-${Date.now() + 1}.png`
  const firstAbs = path.join(db.root, firstRel)
  const lastAbs = path.join(db.root, lastRel)
  fs.mkdirSync(path.dirname(firstAbs), { recursive: true })

  let first: string | null = null
  let last: string | null = null
  if (slots.includes('first')) {
    try {
      await extractOne(ffmpeg, videoAbsPath, firstAbs, 'first')
      first = firstRel
    } catch (error: any) {
      warnings.push(`首帧抽取失败：${error?.message || error}`)
    }
  }
  if (slots.includes('last')) {
    try {
      await extractOne(ffmpeg, videoAbsPath, lastAbs, 'last')
      last = lastRel
    } catch (error: any) {
      warnings.push(`尾帧抽取失败：${error?.message || error}`)
    }
  }

  if (first || last) {
    db.updateOutlineShot(projectId, outlineId, {
      ...(first ? { firstRel: first } : {}),
      ...(last ? { lastRel: last } : {})
    })
  }
  return { firstRel: first, lastRel: last, warnings }
}

const legacyRepairRuns = new Map<string, Promise<number>>()

function frameCreationMs(rel: string | null, outlineId: number, slot: 'first' | 'last'): number | null {
  if (!rel) return null
  const match = new RegExp(`frame-${outlineId}-${slot}-(\\d+)\\.[a-z0-9]+$`, 'i').exec(rel)
  if (!match) return null
  const value = Number(match[1])
  return Number.isFinite(value) ? value : null
}

// 旧版登记视频只改选条、不更新实际时长与尾帧；打开成片工作台时一次性修复，标记写入 meta，之后不再覆盖用户编辑
export async function repairLegacyShotVideos(db: LibraryDB, ffmpeg: string, projectId: number): Promise<number> {
  if (!ffmpeg) return 0
  const probe = ffprobeFor(ffmpeg)
  if (!fs.existsSync(probe)) return 0
  const key = `${db.root}:${projectId}`
  const running = legacyRepairRuns.get(key)
  if (running) return running
  const task = (async () => {
    const markerKey = `legacy_shot_video_sync_v1_p${projectId}`
    if (db.db.prepare('SELECT value FROM meta WHERE key = ?').get(markerKey)) return 0
    const resultRows = db.db.prepare('SELECT id, outline_id, kind, rel_path, created_at FROM ai_shot_results WHERE project_id = ?').all(projectId) as any[]
    const resultsById = new Map(resultRows.map(row => [Number(row.id), row]))
    const bundle = db.edit.getBundle(projectId, { includeHidden: true })
    let repaired = 0
    const frameJobs: { outlineId: number; result: any; videoAbs: string }[] = []
    for (const shot of bundle.shots) {
      if (shot.hidden) continue
      const resultId = Number(shot.segments?.[0]?.takeResultId ?? shot.takeResultId)
      const result = resultsById.get(resultId)
      if (!result || result.kind !== 'video') continue
      const videoAbs = path.join(db.root, String(result.rel_path))
      if (!fs.existsSync(videoAbs)) continue
      const actualMs = await probeVideoDurationMs(ffmpeg, videoAbs)
      if (!actualMs) continue
      frameJobs.push({ outlineId: Number(shot.outlineId), result, videoAbs })
      const metaRow = db.db.prepare('SELECT duration_ms FROM ai_outline_shots WHERE project_id = ? AND outline_id = ?').get(projectId, shot.outlineId) as any
      const metaDuration = Math.round(Number(metaRow?.duration_ms) || 0)
      const segment = shot.segments?.[0]
      const single = shot.segments?.length === 1 && Number(segment?.takeResultId) === resultId && Number(segment?.inMs) === 0 && Number(segment?.outMs) === actualMs
      if (single && shot.durationMs === actualMs && metaDuration === actualMs && Number(shot.takeResultId) === resultId) continue
      db.updateOutlineShot(projectId, shot.outlineId, { durationMs: actualMs })
      db.edit.replaceShotVideo(projectId, shot.outlineId, resultId, actualMs)
      repaired += 1
    }
    let frames = 0
    for (const job of frameJobs) {
      const row = db.db.prepare('SELECT last_rel FROM ai_outline_shots WHERE project_id = ? AND outline_id = ?').get(projectId, job.outlineId) as any
      const lastRel = row?.last_rel ? String(row.last_rel) : null
      const createdMs = Date.parse(String(job.result.created_at || ''))
      const frameMs = frameCreationMs(lastRel, job.outlineId, 'last')
      const autoFrame = !lastRel || (frameMs != null && Number.isFinite(createdMs) && Math.abs(frameMs - createdMs) <= 60_000)
      if (!autoFrame) continue
      const extracted = await extractShotVideoFrames(db, ffmpeg, projectId, job.outlineId, job.videoAbs, ['last'])
      if (extracted.lastRel) frames += 1
    }
    db.db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(markerKey, JSON.stringify({ at: new Date().toISOString(), repaired, frames }))
    return repaired
  })()
  legacyRepairRuns.set(key, task)
  try {
    return await task
  } finally {
    legacyRepairRuns.delete(key)
  }
}

const nativeAudioRepairRuns = new Map<string, Promise<number>>()

// 视频结果带音频流时装配应使用视频自带声音；一次性把历史里停在混音的这类镜头改为原生声
export async function repairNativeShotAudio(db: LibraryDB, ffmpeg: string, projectId: number): Promise<number> {
  if (!ffmpeg) return 0
  const probe = ffprobeFor(ffmpeg)
  if (!fs.existsSync(probe)) return 0
  const key = `${db.root}:${projectId}`
  const running = nativeAudioRepairRuns.get(key)
  if (running) return running
  const task = (async () => {
    const markerKey = `legacy_shot_native_audio_v2_p${projectId}`
    if (db.db.prepare('SELECT value FROM meta WHERE key = ?').get(markerKey)) return 0
    const bundle = db.edit.getBundle(projectId, { includeHidden: true })
    const resultRows = db.db.prepare("SELECT id, outline_id, rel_path FROM ai_shot_results WHERE project_id = ? AND kind = 'video'").all(projectId) as any[]
    const resultsById = new Map(resultRows.map(row => [Number(row.id), row]))
    let updated = 0
    for (const shot of bundle.shots) {
      if (shot.hidden || shot.audio === 'native') continue
      const outlineId = Number(shot.outlineId)
      if ((shot.segments || []).length !== 1) continue
      const segment = shot.segments[0]
      const result = resultsById.get(Number(segment.takeResultId ?? shot.takeResultId))
      if (!result) continue
      const videoAbs = path.join(db.root, String(result.rel_path))
      if (!fs.existsSync(videoAbs)) continue
      if ((await probeVideoHasAudio(ffmpeg, videoAbs)) !== true) continue
      if (db.edit.setShotAudio(projectId, outlineId, 'native')) updated += 1
    }
    db.db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(markerKey, JSON.stringify({ at: new Date().toISOString(), updated }))
    return updated
  })()
  nativeAudioRepairRuns.set(key, task)
  try {
    return await task
  } finally {
    nativeAudioRepairRuns.delete(key)
  }
}

// 原生声从视频抽出 WAV 供时间线链接片段试听与波形；同一视频结果复用同一份
export async function ensureNativeAudioWav(root: string, ffmpeg: string, projectId: number, resultId: number, videoAbs: string): Promise<string | null> {
  const rel = nativeAudioRelPath(projectId, resultId)
  const abs = path.join(root, rel)
  try {
    if (fs.existsSync(abs) && fs.statSync(abs).size > 256) return rel
  } catch {}
  if (!ffmpeg || !fs.existsSync(ffmpeg) || !fs.existsSync(videoAbs)) return null
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  const tmp = `${abs}.${process.pid}.${Date.now()}.tmp.wav`
  try {
    const result = await run(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error', '-i', videoAbs,
      '-vn', '-map', '0:a:0', '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', tmp
    ], 120000)
    if (result.code !== 0 || !fs.existsSync(tmp) || fs.statSync(tmp).size <= 256) {
      fs.rmSync(tmp, { force: true })
      return null
    }
    fs.rmSync(abs, { force: true })
    fs.renameSync(tmp, abs)
    return rel
  } catch {
    fs.rmSync(tmp, { force: true })
    return null
  }
}

// 扫描当前装配里标为原生声的分段，补齐抽出 WAV 并同步时间线链接片段
export async function syncNativeAudioClips(db: LibraryDB, ffmpeg: string, projectId: number): Promise<number> {
  let linked = 0
  const canExtract = !!ffmpeg && fs.existsSync(ffmpeg)
  if (canExtract) {
    const bundle = db.edit.getBundle(projectId, { includeHidden: true })
    const rows = db.db.prepare("SELECT id, rel_path FROM ai_shot_results WHERE project_id = ? AND kind = 'video'").all(projectId) as any[]
    const results = new Map(rows.map(row => [Number(row.id), String(row.rel_path || '')]))
    for (const shot of bundle.shots) {
      if (shot.hidden) continue
      for (const segment of shot.segments || []) {
        if (segment.audio !== 'native') continue
        const resultId = Number(segment.takeResultId ?? shot.takeResultId)
        const rel = results.get(resultId)
        if (!rel) continue
        const videoAbs = path.join(db.root, rel)
        const wavRel = nativeAudioRelPath(projectId, resultId)
        const wavAbs = path.join(db.root, wavRel)
        if (!fs.existsSync(wavAbs) || fs.statSync(wavAbs).size <= 256) {
          const extracted = await ensureNativeAudioWav(db.root, ffmpeg, projectId, resultId, videoAbs)
          if (!extracted) continue
        }
        linked += 1
      }
    }
  }
  db.timeline.syncNativeClips(projectId)
  return linked
}

// 主轨胶片条：按每秒不超过 4 帧、单镜不超过 30 帧抽一段视频帧，按选条与入出点缓存，换条自动重建
export async function extractStripFrames(
  db: LibraryDB,
  ffmpeg: string,
  projectId: number,
  resultId: number,
  videoAbsPath: string,
  startMs: number,
  endMs: number,
  evictSiblings = true
): Promise<string[]> {
  const stripsRoot = path.join(db.root, `ai-projects/${projectId}/strips`)
  const cacheKey = `${resultId}-${Math.round(startMs)}-${Math.round(endMs)}`
  const dirRel = `ai-projects/${projectId}/strips/${cacheKey}`
  const dirAbs = path.join(stripsRoot, cacheKey)
  const cached = fs.existsSync(dirAbs) ? fs.readdirSync(dirAbs).filter(name => /^f\d+\.jpg$/.test(name)).sort() : []
  if (cached.length) return cached.map(name => `${dirRel}/${name}`)

  const seconds = Math.max(0.2, (endMs - startMs) / 1000)
  const fps = Math.max(0.5, Math.min(4, 30 / seconds))
  fs.mkdirSync(dirAbs, { recursive: true })
  const result = await run(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-ss', (startMs / 1000).toFixed(3),
    '-t', seconds.toFixed(3),
    '-i', videoAbsPath,
    '-vf', `fps=${fps.toFixed(3)},scale=-2:160`,
    '-q:v', '4',
    path.join(dirAbs, 'f%03d.jpg')
  ], 90000)
  let files = fs.readdirSync(dirAbs).filter(name => /^f\d+\.jpg$/.test(name)).sort()
  if (result.code !== 0 || !files.length) {
    for (const name of files) fs.rmSync(path.join(dirAbs, name), { force: true })
    return []
  }
  if (evictSiblings && fs.existsSync(stripsRoot)) {
    for (const name of fs.readdirSync(stripsRoot)) {
      if (name === cacheKey || !name.startsWith(`${resultId}-`)) continue
      try { fs.rmSync(path.join(stripsRoot, name), { recursive: true, force: true }) } catch {}
    }
  }
  files = fs.readdirSync(dirAbs).filter(name => /^f\d+\.jpg$/.test(name)).sort()
  return files.map(name => `${dirRel}/${name}`)
}
