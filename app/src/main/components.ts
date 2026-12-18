import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { unzipSync } from 'fflate'
import type {
  ComponentsReport, DetectedComponent, DownloadState, DownloadStatus, SettingsState
} from '../shared/types'



interface DownloadItem {
  id: string
  label: string
  files: { url: string[]; sha256: string; size: number; name: string }[]
  kind: 'zip' | 'files'
  dest: string
}

const FFMPEG_URL = 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/latest/ffmpeg-n8.1-latest-win64-lgpl-shared-8.1.zip'

function managedRoot(): string {
  return path.join(app.getPath('userData'), 'components')
}

export function engineRoot(settings: SettingsState): string {
  return settings.engineDir || path.join(managedRoot(), 'engines')
}

function manifest(settings: SettingsState): DownloadItem[] {
  const engines = engineRoot(settings)
  return [
    {
      id: 'ffmpeg',
      label: '媒体工具 FFmpeg（LGPL）',
      kind: 'zip',
      dest: path.join(engines, 'ffmpeg-n8.1'),
      files: [{ url: [FFMPEG_URL], sha256: '7f94eabdb39b346b705bd10a1f72c4327a7c7c026cbd5c20a2b0f019a30b5f59', size: 81579969, name: 'ffmpeg.zip' }]
    }
  ]
}

export function downloadCatalog(settings: SettingsState): Omit<DownloadState, 'received' | 'speed' | 'error'>[] {
  return manifest(settings).map(m => ({
    id: m.id,
    label: m.label,
    status: 'idle' as DownloadStatus,
    total: m.files.reduce((n, f) => n + f.size, 0),
    dest: m.dest
  }))
}

function findInPath(name: string): string | null {
  const exts = process.platform === 'win32' ? ['.exe', ''] : ['']
  const dirs = (process.env.PATH || '').split(path.delimiter).map(d => d.replace(/^"|"$/g, '')).filter(Boolean)
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = path.join(dir, name + ext)
      try { if (fs.statSync(p).isFile()) return p } catch {}
    }
  }
  return null
}

function walkFiles(root: string, maxDepth: number, filter: (name: string) => boolean, out: string[], depth = 0): void {
  if (depth > maxDepth) return
  let entries: fs.Dirent[]
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { return }
  for (const e of entries) {
    const p = path.join(root, e.name)
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.git') continue
      walkFiles(p, maxDepth, filter, out, depth + 1)
    } else if (filter(e.name)) {
      out.push(p)
    }
  }
}

function runCmd(cmd: string, args: string[], timeoutMs = 10000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    let done = false
    let stdout = ''
    let stderr = ''
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const timer = setTimeout(() => {
      if (!done) { done = true; try { child.kill() } catch {}; resolve({ code: null, stdout, stderr: stderr + '\n[timeout]' }) }
    }, timeoutMs)
    child.stdout?.on('data', d => { stdout += String(d) })
    child.stderr?.on('data', d => { stderr += String(d) })
    child.on('error', err => {
      if (done) return
      done = true; clearTimeout(timer); resolve({ code: null, stdout, stderr: stderr + String(err) })
    })
    child.on('close', code => {
      if (done) return
      done = true; clearTimeout(timer); resolve({ code, stdout, stderr })
    })
  })
}

function fileSize(p: string | null): number | null {
  if (!p) return null
  try { return fs.statSync(p).size } catch { return null }
}

async function validateFfmpeg(dir: string, source: DetectedComponent['source']): Promise<DetectedComponent[]> {
  const out: DetectedComponent[] = []
  const ffmpeg = path.join(dir, 'ffmpeg.exe')
  const ffprobe = path.join(dir, 'ffprobe.exe')
  if (!fs.existsSync(ffmpeg)) return out
  const ver = await runCmd(ffmpeg, ['-version'], 8000)
  const filters = await runCmd(ffmpeg, ['-hide_banner', '-filters'], 8000)
  const probeVer = fs.existsSync(ffprobe) ? await runCmd(ffprobe, ['-version'], 8000) : null
  const issues: string[] = []
  if (ver.code === null || !/ffmpeg version/i.test(ver.stdout + ver.stderr)) issues.push('无法执行 ffmpeg -version')
  for (const f of ['select', 'scale', 'showinfo']) {
    if (!new RegExp('\\b' + f + '\\b').test(filters.stdout + filters.stderr)) issues.push('缺少滤镜 ' + f)
  }
  if (!probeVer || probeVer.code === null) issues.push('缺少可执行的 ffprobe')
  const version = (/ffmpeg version ([^\s]+)/i.exec(ver.stdout + ver.stderr) || [])[1] || null
  out.push({
    id: 'ffmpeg:' + path.dirname(ffmpeg),
    kind: 'ffmpeg',
    label: 'FFmpeg ' + (version || '未知版本'),
    path: dir,
    version,
    source,
    sizeBytes: (fileSize(ffmpeg) || 0) + (fileSize(ffprobe) || 0),
    valid: issues.length === 0,
    issues,
    detail: { ffmpeg, ffprobe, license: /--enable-gpl/.test(ver.stdout + ver.stderr) ? 'GPL' : 'LGPL/未标注' }
  })
  return out
}

function collectDirs(settings: SettingsState): { dir: string; source: DetectedComponent['source'] }[] {
  const out: { dir: string; source: DetectedComponent['source'] }[] = []
  const add = (d: string | null | undefined, source: DetectedComponent['source']) => {
    if (!d) return
    const p = path.resolve(d)
    if (!out.some(x => x.dir.toLowerCase() === p.toLowerCase())) out.push({ dir: p, source })
  }
  add(engineRoot(settings), settings.engineDir ? 'custom' : 'managed')
  for (const d of settings.extraDirs || []) add(d, 'custom')
  return out
}

function addCandidates(files: string[], file: string, source: DetectedComponent['source']): void {
  if (files.some(f => f.toLowerCase() === file.toLowerCase())) return
  files.push(file)
}

let scanCache: { key: string; at: number; report: ComponentsReport } | null = null

export function invalidateComponentCache(): void {
  scanCache = null
}

// 所有需要 FFmpeg 的入口统一走这里：先用手动登记且存在的路径，否则用组件检测到的可用版本。
export async function resolveFfmpegPath(settings: SettingsState): Promise<string> {
  const pinned = String(settings.ffmpegPath || '').trim()
  if (pinned && fs.existsSync(pinned)) return pinned
  const report = await scanComponents(settings).catch(() => null)
  const active = report ? String(report.active.ffmpeg || '').trim() : ''
  return active && fs.existsSync(active) ? active : ''
}

export async function scanComponents(settings: SettingsState, force = false): Promise<ComponentsReport> {
  const key = JSON.stringify([settings.engineDir, settings.extraDirs, settings.ffmpegPath])
  if (!force && scanCache && scanCache.key === key && Date.now() - scanCache.at < 60000) return scanCache.report
  const dirs = collectDirs(settings)
  const ffmpegFiles: string[] = []
  const pathFfmpeg = findInPath('ffmpeg')
  if (pathFfmpeg) addCandidates(ffmpegFiles, pathFfmpeg, 'system')
  for (const d of dirs) {
    const found: string[] = []
    walkFiles(d.dir, 6, n => /^ffmpeg\.exe$/i.test(n), found)
    found.forEach(f => addCandidates(ffmpegFiles, f, d.source))
  }
  if (settings.ffmpegPath && fs.existsSync(settings.ffmpegPath)) addCandidates(ffmpegFiles, settings.ffmpegPath, 'custom')

  const ffmpeg: DetectedComponent[] = []
  const seen = new Set<string>()
  for (const f of ffmpegFiles) {
    const dir = path.dirname(f)
    if (seen.has(dir.toLowerCase())) continue
    seen.add(dir.toLowerCase())
    const src = f === settings.ffmpegPath ? 'custom' : (f.startsWith(managedRoot()) ? 'managed' : (pathFfmpeg && f === pathFfmpeg ? 'system' : 'custom'))
    ffmpeg.push(...await validateFfmpeg(dir, src))
  }
  if (settings.ffmpegPath) {
    const pinned = ffmpeg.find(c => c.detail.ffmpeg === settings.ffmpegPath)
    if (pinned) pinned.source = 'custom'
  }
  const activeFfmpeg = ffmpeg.find(c => c.detail.ffmpeg === settings.ffmpegPath) || ffmpeg.find(c => c.valid) || null
  const activeFfmpegPath = activeFfmpeg ? String(activeFfmpeg.detail.ffmpeg) : null
  const report: ComponentsReport = {
    ffmpeg,
    engineDir: engineRoot(settings),
    active: {
      ffmpeg: activeFfmpegPath,
      ffprobe: activeFfmpeg ? String(activeFfmpeg.detail.ffprobe || '') || null : null
    },
    scannedAt: new Date().toISOString()
  }
  scanCache = { key, at: Date.now(), report }
  return report
}

const downloadStates = new Map<string, DownloadState>()
const downloadJobs = new Map<string, { controller: AbortController }>()

export function getDownloadStates(settings: SettingsState): DownloadState[] {
  return downloadCatalog(settings).map(c => {
    const live = downloadStates.get(c.id)
    if (live) return { ...c, ...live }
    const installed = fs.existsSync(c.dest || '')
    return { ...c, status: installed ? 'done' : 'idle', received: installed ? c.total : 0, speed: 0, error: null }
  })
}

type Emit = (states: DownloadState[]) => void

function setState(id: string, patch: Partial<DownloadState>): void {
  const prev = downloadStates.get(id)
  if (!prev) return
  downloadStates.set(id, { ...prev, ...patch })
}

async function downloadFile(
  url: string,
  dest: string,
  sha256: string,
  expectedSize: number,
  onProgress: (received: number, speed: number) => void,
  signal: AbortSignal
): Promise<void> {
  const part = dest + '.part'
  let start = 0
  try { start = fs.statSync(part).size } catch {}
  if (start >= expectedSize && expectedSize > 0) {
    await verifySha(part, sha256)
    fs.renameSync(part, dest)
    onProgress(expectedSize, 0)
    return
  }
  const headers: Record<string, string> = {}
  if (start > 0) headers.Range = `bytes=${start}-`
  const inner = new AbortController()
  const onOuter = () => inner.abort()
  signal.addEventListener('abort', onOuter, { once: true })
  let idle = setTimeout(() => inner.abort(), 60000)
  const bump = () => { clearTimeout(idle); idle = setTimeout(() => inner.abort(), 60000) }
  let res: Response
  try {
    res = await fetch(url, { headers, signal: inner.signal, redirect: 'follow' })
  } catch (e: any) {
    clearTimeout(idle); signal.removeEventListener('abort', onOuter)
    if (signal.aborted) throw new Error('已取消')
    throw new Error('连接失败或停滞：' + (e?.message || ''))
  }
  if (!res.ok && res.status !== 206) { clearTimeout(idle); signal.removeEventListener('abort', onOuter); throw new Error('HTTP ' + res.status) }
  const total = expectedSize || Number(res.headers.get('content-length') || 0) + start
  const out = fs.createWriteStream(part, { flags: start > 0 && res.status === 206 ? 'a' : 'w' })
  let received = res.status === 206 ? start : 0
  let last = Date.now()
  let lastBytes = received
  const reader = res.body?.getReader()
  if (!reader) { clearTimeout(idle); signal.removeEventListener('abort', onOuter); throw new Error('no response body') }
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (signal.aborted || inner.signal.aborted) throw new Error(signal.aborted ? '已取消' : '下载停滞，切换备用地址')
      out.write(Buffer.from(value))
      received += value.length
      bump()
      const now = Date.now()
      if (now - last > 300) {
        const speed = (received - lastBytes) / ((now - last) / 1000)
        onProgress(received, speed)
        last = now
        lastBytes = received
      }
    }
  } finally {
    clearTimeout(idle)
    signal.removeEventListener('abort', onOuter)
  }
  await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => err ? reject(err) : resolve()))
  if (total && received < total) throw new Error(`下载不完整（${received}/${total}）`)
  try {
    await verifySha(part, sha256)
  } catch (e) {
    try { fs.rmSync(part, { force: true }) } catch {}
    throw e
  }
  fs.renameSync(part, dest)
  onProgress(received, 0)
}

function verifySha(file: string, expected: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256')
    const s = fs.createReadStream(file)
    s.on('data', d => h.update(d))
    s.on('end', () => {
      const got = h.digest('hex')
      if (expected && got !== expected) reject(new Error('校验失败：' + got.slice(0, 12)))
      else resolve()
    })
    s.on('error', reject)
  })
}

function extractZip(file: string, dest: string): void {
  const buf = fs.readFileSync(file)
  const entries = unzipSync(new Uint8Array(buf))
  fs.mkdirSync(dest, { recursive: true })
  for (const [name, data] of Object.entries(entries)) {
    if (name.endsWith('/')) continue
    const target = path.resolve(dest, name)
    if (!target.startsWith(path.resolve(dest) + path.sep)) continue
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, Buffer.from(data))
  }
}

export async function startDownload(settings: SettingsState, id: string, emit: Emit): Promise<void> {
  const item = manifest(settings).find(x => x.id === id)
  if (!item) throw new Error('未知组件')
  if (downloadJobs.has(id)) throw new Error('该组件正在下载')
  const state: DownloadState = {
    id, label: item.label, status: 'queued', received: 0, speed: 0, error: null,
    total: item.files.reduce((n, f) => n + f.size, 0), dest: item.dest
  }
  downloadStates.set(id, state)
  emit(getDownloadStates(settings))
  const controller = new AbortController()
  downloadJobs.set(id, { controller })

  try {
    const tmp = path.join(managedRoot(), '.downloads', id)
    fs.rmSync(tmp, { recursive: true, force: true })
    fs.mkdirSync(tmp, { recursive: true })
    let receivedBase = 0
    setState(id, { status: 'downloading' })
    for (const f of item.files) {
      const target = path.join(tmp, f.name)
      let lastEmitted = 0
      await downloadFile(f.url[0], target, f.sha256, f.size, (received, speed) => {
        const now = Date.now()
        if (now - lastEmitted > 300) {
          lastEmitted = now
          setState(id, { received: receivedBase + received, speed })
          emit(getDownloadStates(settings))
        }
      }, controller.signal).catch(async (err: any) => {
        // 依次尝试备用地址
        for (const alt of f.url.slice(1)) {
          if (controller.signal.aborted) throw err
          setState(id, { error: null })
          let ok = false
          for (let attempt = 0; attempt < 2 && !ok; attempt++) {
            try {
              await downloadFile(alt, target, f.sha256, f.size, (received, speed) => {
                setState(id, { received: receivedBase + received, speed })
                emit(getDownloadStates(settings))
              }, controller.signal)
              ok = true
            } catch (e2: any) {
              if (attempt === 1) throw e2
            }
          }
          if (ok) return
        }
        throw err
      })
      receivedBase += f.size
    }
    setState(id, { status: 'verifying', received: state.total, speed: 0 })
    emit(getDownloadStates(settings))
    setState(id, { status: 'installing' })
    emit(getDownloadStates(settings))
    if (item.kind === 'zip') {
      // 多 zip 合并解压到同一目录
      for (const f of item.files) {
        const z = path.join(tmp, f.name)
        extractZip(z, item.dest)
      }
    } else {
      fs.mkdirSync(item.dest, { recursive: true })
      for (const f of item.files) {
        fs.copyFileSync(path.join(tmp, f.name), path.join(item.dest, f.name))
      }
    }
    setState(id, { status: 'done', speed: 0 })
    scanCache = null
    try {
      fs.mkdirSync(managedRoot(), { recursive: true })
      fs.writeFileSync(path.join(managedRoot(), 'LICENSES.txt'), licenseNotes().join('\n') + '\n', 'utf8')
    } catch {}
    emit(getDownloadStates(settings))
  } catch (err: any) {
    setState(id, { status: 'error', error: err?.message || '下载失败', speed: 0 })
    emit(getDownloadStates(settings))
    throw err
  } finally {
    downloadJobs.delete(id)
  }
}

export function cancelDownload(settings: SettingsState, id: string): boolean {
  const job = downloadJobs.get(id)
  if (!job) return false
  job.controller.abort()
  setState(id, { status: 'error', error: '已取消' })
  downloadJobs.delete(id)
  return true
}

export function licenseNotes(): string[] {
  return [
    'FFmpeg：LGPL v2.1+ 构建，独立进程调用，未静态链接进主程序。',
    'ComfyUI / Qwen-Image：以用户安装的仓库与模型卡许可为准，应用不内嵌分发。',
    'fflate：MIT。'
  ]
}