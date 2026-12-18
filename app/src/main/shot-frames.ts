import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { LibraryDB } from './db'

export interface ShotFrameExtraction {
  firstRel: string | null
  lastRel: string | null
  warnings: string[]
}

interface RunResult {
  code: number | null
  stderr: string
}

function run(cmd: string, args: string[], timeoutMs = 60000): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      reject(new Error('抽帧超时'))
    }, timeoutMs)
    child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4000) })
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('close', code => { clearTimeout(timer); resolve({ code, stderr }) })
  })
}

async function extractOne(ffmpeg: string, video: string, dest: string, at: 'first' | 'last'): Promise<void> {
  const args = ['-y', '-hide_banner', '-loglevel', 'error']
  if (at === 'last') args.push('-sseof', '-0.12')
  else args.push('-ss', '0')
  args.push('-i', video, '-frames:v', '1', '-update', '1', dest)
  let result = await run(ffmpeg, args)
  if (at === 'last' && (result.code !== 0 || !fs.existsSync(dest) || fs.statSync(dest).size < 1024)) {
    fs.rmSync(dest, { force: true })
    result = await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-sseof', '-0.5', '-i', video, '-frames:v', '1', '-update', '1', dest])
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
  videoAbsPath: string
): Promise<ShotFrameExtraction> {
  const warnings: string[] = []
  const firstRel = `ai-projects/${projectId}/frames/frame-${outlineId}-first-${Date.now()}.png`
  const lastRel = `ai-projects/${projectId}/frames/frame-${outlineId}-last-${Date.now() + 1}.png`
  const firstAbs = path.join(db.root, firstRel)
  const lastAbs = path.join(db.root, lastRel)
  fs.mkdirSync(path.dirname(firstAbs), { recursive: true })

  let first: string | null = null
  let last: string | null = null
  try {
    await extractOne(ffmpeg, videoAbsPath, firstAbs, 'first')
    first = firstRel
  } catch (error: any) {
    warnings.push(`首帧抽取失败：${error?.message || error}`)
  }
  try {
    await extractOne(ffmpeg, videoAbsPath, lastAbs, 'last')
    last = lastRel
  } catch (error: any) {
    warnings.push(`尾帧抽取失败：${error?.message || error}`)
  }

  if (first || last) {
    db.updateOutlineShot(projectId, outlineId, {
      ...(first ? { firstRel: first } : {}),
      ...(last ? { lastRel: last } : {})
    })
  }
  return { firstRel: first, lastRel: last, warnings }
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
