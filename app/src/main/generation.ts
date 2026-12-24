import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { app } from 'electron'
import type { SettingsState } from '../shared/types'
import { writeFileAtomic } from './atomic-write'

export type GenerationStage = 'prepare' | 'start' | 'upload' | 'queue' | 'sampling' | 'download' | 'save' | 'free' | 'done'

export interface GenerationProgress {
  stage: GenerationStage
  done: number
  total: number
  value?: number
  max?: number
  message?: string
}

export interface ComfyModels {
  unet: string[]
  clip: string[]
  vae: string[]
}

export interface GenerationFileStatus {
  role: 'unet' | 'encoder' | 'vae'
  name: string
  path: string
  size: number
  expected: number
  ok: boolean
}

export interface QwenRegistry {
  dir: string | null
  auto: boolean
  files: GenerationFileStatus[]
  available: boolean
  reason: string
  pathsConfigured: boolean
}

export interface GenerationProfile {
  name: string
  available: boolean
  reason: string
  unet: string | null
  clip: string | null
  vae: string | null
}

export interface ComfyNodeStatus { name: string; present: boolean; custom: boolean }

export interface ComfyStatus {
  url: string
  reachable: boolean
  managed: boolean
  version: string | null
  dir: string | null
  python: string | null
  startable: boolean
  autoStart: boolean
  models: ComfyModels
  nodes: ComfyNodeStatus[]
  registry: QwenRegistry
  profile: GenerationProfile
}

interface Runtime {
  dir: string | null
  python: string | null
  url: string
  port: number
}

interface Managed {
  proc: ChildProcess
  url: string
  dir: string
  port: number
}

let managed: Managed | null = null
let starting: Promise<void> | null = null
let activeUrl: string | null = null
let objectCache: { url: string; at: number; data: any } | null = null

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms))
}

function readJson(file: string): any | null {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

function validComfyDir(dir: string | null): dir is string {
  return !!dir && fs.existsSync(path.join(dir, 'main.py'))
}

function pythonFor(dir: string, configured: string | null): string | null {
  const candidates = [
    configured,
    path.join(dir, '..', 'python', 'python.exe'),
    path.join(dir, 'python_embeded', 'python.exe'),
    path.join(dir, '..', 'python_embeded', 'python.exe'),
    path.join(dir, 'python', 'python.exe')
  ].filter((p): p is string => !!p)
  for (const p of candidates) if (fs.existsSync(p)) return p
  return null
}

function freeVideoConfig(): { dir: string | null; python: string | null; url: string | null; engine: string | null } {
  const base = process.env.LOCALAPPDATA || ''
  const cfg = readJson(path.join(base, 'FreeVideo-launcher', 'comfy-launcher.json'))
  const dir = cfg && typeof cfg.comfy === 'string' && validComfyDir(cfg.comfy) ? cfg.comfy : null
  const python = cfg && typeof cfg.python === 'string' && fs.existsSync(cfg.python) ? cfg.python : null
  const url = cfg && typeof cfg.url === 'string' && /^https?:\/\//.test(cfg.url) ? cfg.url : null
  const engine = cfg && typeof cfg.engine === 'string' && fs.existsSync(cfg.engine) ? cfg.engine : null
  return { dir, python, url, engine }
}

function scanComfy(): { dir: string; python: string | null } | null {
  const roots = ['D:/ComfyUI-aki', 'C:/ComfyUI-aki', 'D:/', 'C:/']
  const direct = ['D:/ComfyUI', 'C:/ComfyUI', path.join(app.getPath('home'), 'ComfyUI')]
  for (const dir of direct) {
    if (validComfyDir(dir)) return { dir, python: pythonFor(dir, null) }
  }
  for (const root of roots) {
    let entries: fs.Dirent[] = []
    try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      const base = path.join(root, e.name)
      const dir = path.join(base, 'ComfyUI')
      if (validComfyDir(dir)) return { dir, python: pythonFor(dir, null) }
      if (e.name.toLowerCase() === 'comfyui' && validComfyDir(base)) return { dir: base, python: pythonFor(base, null) }
    }
  }
  return null
}

function resolveRuntime(settings: SettingsState): Runtime {
  const auto = settings.comfyAutoDetect !== false
  const detected = auto ? scanComfy() : null
  const fv = auto ? freeVideoConfig() : { dir: null, python: null, url: null, engine: null }
  const dir = validComfyDir(settings.comfyDir) ? settings.comfyDir : (fv.dir || detected?.dir || null)
  const python = dir ? pythonFor(dir, settings.comfyPython || fv.python || detected?.python || null) : (settings.comfyPython || null)
  const port = settings.comfyPort || 8188
  return { dir, python, port, url: `http://127.0.0.1:${port}` }
}

async function readJsonResponse(res: Response): Promise<any> {
  const text = await res.text()
  try { return JSON.parse(text) } catch { return text }
}

const QWEN_EXPECTED = [
  { role: 'unet' as const, subdir: 'diffusion_models', name: 'qwen_image_2.1_turbo_int8_convrot.safetensors', size: 7256787829, sha256: '8144a0182964aa8403ad6dbc011db837304167d235161b9aabaa8532e967314c', match: /qwen_image_2\.1_turbo.*\.safetensors$/i },
  { role: 'encoder' as const, subdir: 'text_encoders', name: 'qwen3vl_8b_int8_convrot.safetensors', size: 9350798360, sha256: '8bfd0f6e12abf2d2d697ecc888e5e90b0d6741d6708f05799f53afa560452e8f', match: /qwen3vl_8b.*\.safetensors$/i },
  { role: 'vae' as const, subdir: 'vae', name: 'qwen_image_2.1_vae_bf16.safetensors', size: 675509688, sha256: 'bb21f7473051e1ac368515dd3f2e15cd44d7a11748ee8823e1ddca3e4876b7c9', match: /qwen_image_2\.1_vae.*\.safetensors$/i }
]

function findQwenFile(dir: string, subdir: string, name: string, match: RegExp): string | null {
  for (const base of [path.join(dir, subdir), dir]) {
    const exact = path.join(base, name)
    try { if (fs.statSync(exact).isFile()) return exact } catch {}
    let entries: fs.Dirent[] = []
    try { entries = fs.readdirSync(base, { withFileTypes: true }) } catch { continue }
    const hit = entries.find(e => e.isFile() && match.test(e.name))
    if (hit) return path.join(base, hit.name)
  }
  return null
}

const QWEN_MARK_START = '# >>> gengshipin qwen models (managed)'
const QWEN_MARK_END = '# <<< gengshipin qwen models (managed)'
const LEGACY_QWEN_MARKERS = [
  ['# >>> gengsucai qwen models (managed)', '# <<< gengsucai qwen models (managed)']
] as const

function extraPathsFile(comfyDir: string): string {
  return path.join(comfyDir, 'extra_model_paths.yaml')
}

function stripQwenSection(text: string): string {
  let next = text
  for (const [startMark, endMark] of [[QWEN_MARK_START, QWEN_MARK_END], ...LEGACY_QWEN_MARKERS]) {
    while (true) {
      const start = next.indexOf(startMark)
      if (start < 0) break
      const end = next.indexOf(endMark, start)
      next = end < 0
        ? next.slice(0, start).replace(/\s+$/, '')
        : (next.slice(0, start) + next.slice(end + endMark.length)).replace(/\s+$/, '')
    }
  }
  return next
}

function qwenSection(dir: string): string {
  const base = dir.replace(/\\/g, '/').replace(/'/g, "''")
  return `${QWEN_MARK_START}\ngengshipin_qwen:\n  base_path: '${base}'\n  diffusion_models: diffusion_models/\n  text_encoders: text_encoders/\n  vae: vae/\n${QWEN_MARK_END}\n`
}

function qwenPathsConfigured(comfyDir: string | null, dir: string | null): boolean {
  if (!comfyDir || !dir) return false
  try {
    const text = fs.readFileSync(extraPathsFile(comfyDir), 'utf8')
    return text.includes(QWEN_MARK_START) && text.includes(dir.replace(/\\/g, '/'))
  } catch {
    return false
  }
}

function syncQwenExtraPaths(comfyDir: string, dir: string | null): boolean {
  const file = extraPathsFile(comfyDir)
  let old = ''
  try { old = fs.readFileSync(file, 'utf8') } catch {}
  let next = stripQwenSection(old)
  if (dir) {
    if (next) next += '\n\n'
    next += qwenSection(dir)
  }
  if (next.trim() === old.trim()) return false
  try {
    writeFileAtomic(file, next.trimEnd() + '\n')
    objectCache = null
    return true
  } catch {
    return false
  }
}

function candidateQwenDirs(settings: SettingsState): { dir: string; auto: boolean }[] {
  const out: { dir: string; auto: boolean }[] = []
  const add = (dir: string | null | undefined, auto: boolean) => {
    if (!dir) return
    const norm = path.resolve(dir)
    if (!out.some(x => x.dir.toLowerCase() === norm.toLowerCase())) out.push({ dir: norm, auto })
  }
  add(settings.qwenModelDir, false)
  const engine = freeVideoConfig().engine
  add(engine ? path.join(engine, 'models', 'vdn', 'image_gen') : null, true)
  return out
}

export function qwenRegistry(settings: SettingsState): QwenRegistry {
  const comfyDir = resolveRuntime(settings).dir
  const candidates = candidateQwenDirs(settings)
  let chosen: { dir: string; auto: boolean } | null = null
  for (const c of candidates) {
    const any = QWEN_EXPECTED.some(f => !!findQwenFile(c.dir, f.subdir, f.name, f.match))
    if (any) { chosen = c; break }
  }
  if (!chosen && candidates.length) chosen = candidates[0]
  if (!chosen) {
    return { dir: null, auto: true, files: [], available: false, reason: '未找到 Qwen-Image 2.1 模型目录', pathsConfigured: false }
  }
  const files: GenerationFileStatus[] = QWEN_EXPECTED.map(f => {
    const found = findQwenFile(chosen!.dir, f.subdir, f.name, f.match)
    const size = found ? (() => { try { return fs.statSync(found).size } catch { return 0 } })() : 0
    return {
      role: f.role,
      name: found ? path.basename(found) : f.name,
      path: found || path.join(chosen!.dir, f.subdir, f.name),
      size,
      expected: f.size,
      ok: !!found && size === f.size
    }
  })
  const missing = files.filter(f => !f.ok).map(f => f.name)
  return {
    dir: chosen.dir,
    auto: chosen.auto,
    files,
    available: missing.length === 0,
    reason: missing.length ? `缺少或不完整：${missing.join('、')}` : '',
    pathsConfigured: qwenPathsConfigured(comfyDir, chosen.dir)
  }
}

async function health(url: string, timeoutMs = 2500): Promise<{ ok: boolean; version: string | null }> {
  try {
    const res = await fetch(url + '/system_stats', { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return { ok: false, version: null }
    const data = await readJsonResponse(res)
    return { ok: true, version: String(data?.system?.comfyui_version || '') || null }
  } catch {
    return { ok: false, version: null }
  }
}

async function objectInfo(url: string, force = false): Promise<any> {
  if (!force && objectCache && objectCache.url === url && Date.now() - objectCache.at < 30000) return objectCache.data
  const res = await fetch(url + '/object_info', { signal: AbortSignal.timeout(20000) })
  if (!res.ok) throw new Error(`读取 ComfyUI 节点失败 HTTP ${res.status}`)
  const data = await res.json()
  objectCache = { url, at: Date.now(), data }
  return data
}

function enums(info: any, node: string, input: string): string[] {
  const raw = info?.[node]?.input?.required?.[input]?.[0]
  return Array.isArray(raw) ? raw.filter((x: unknown): x is string => typeof x === 'string') : []
}

function pickOne(list: string[], preferred: RegExp, exact?: RegExp): string | null {
  const useful = list.filter(x => !/_0000/i.test(x))
  return useful.find(x => preferred.test(x)) || (exact ? useful.find(x => exact.test(x)) : null) || null
}

export const QWEN_NODES: { name: string; custom: boolean }[] = [
  { name: 'UNETLoader', custom: false },
  { name: 'CLIPLoader', custom: false },
  { name: 'VAELoader', custom: false },
  { name: 'ModelSamplingAuraFlow', custom: false },
  { name: 'TextEncodeQwenImage21', custom: false },
  { name: 'LoadImage', custom: false },
  { name: 'KSampler', custom: false },
  { name: 'VAEDecode', custom: false },
  { name: 'SaveImage', custom: false },
]

function pickProfile(info: any): { models: ComfyModels; profile: GenerationProfile } {
  const unetList = enums(info, 'UNETLoader', 'unet_name')
  const clipList = [...enums(info, 'CLIPLoader', 'clip_name'), ...enums(info, 'CLIPLoaderGGUF', 'clip_name')]
  const vaeList = enums(info, 'VAELoader', 'vae_name')
  const unet = pickOne(unetList, /qwen_image_2\.1.*turbo/i) || pickOne(unetList, /qwen_image_2\.1/i)
  const clip = pickOne(clipList, /qwen3vl_8b.*int8/i) || pickOne(clipList, /qwen3vl_8b/i) || pickOne(clipList, /qwen.*vl.*8b/i) || pickOne(clipList, /qwen3vl/i)
  const vae = pickOne(vaeList, /qwen_image_2\.1.*vae/i)
  const availableNodes = new Set(Object.keys(info || {}))
  const absent = QWEN_NODES.filter(x => !availableNodes.has(x.name)).map(x => x.name)
  const missing: string[] = []
  if (!unet) missing.push('Qwen-Image 2.1 主模型')
  if (!clip) missing.push('Qwen3-VL 8B 编码器')
  if (!vae) missing.push('Qwen-Image 2.1 VAE')
  if (absent.length) missing.push(`节点 ${[...new Set(absent)].join('、')}`)
  const models: ComfyModels = {
    unet: unetList,
    clip: [...new Set(clipList)],
    vae: vaeList
  }
  return {
    models,
    profile: {
      name: 'Qwen-Image 2.1 Turbo',
      available: missing.length === 0,
      reason: missing.length ? `缺少 ${missing.join('、')}` : '',
      unet, clip, vae
    }
  }
}

async function activeComfyUrl(settings: SettingsState): Promise<string | null> {
  const runtime = resolveRuntime(settings)
  const auto = settings.comfyAutoDetect !== false
  const candidates = [...new Set([
    ...(runtime.dir ? [`http://127.0.0.1:${settings.comfyPort || 8188}`] : []),
    auto ? (freeVideoConfig().url || '') : '',
    managed?.url || ''
  ].filter(Boolean))] as string[]
  for (const url of candidates) {
    if ((await health(url)).ok) return url
  }
  return null
}

export function comfyRuntimePaths(settings: SettingsState): { dir: string | null; python: string | null } {
  const runtime = resolveRuntime(settings)
  return { dir: runtime.dir, python: runtime.python }
}

export async function comfyStatus(settings: SettingsState, force = false): Promise<ComfyStatus> {
  const runtime = resolveRuntime(settings)
  const external = await activeComfyUrl(settings)
  const url = external || runtime.url
  const alive = external ? await health(url) : { ok: false, version: null }
  const registry = qwenRegistry(settings)
  let nodes: ComfyNodeStatus[] = []
  let models: ComfyModels = { unet: [], clip: [], vae: [] }
  let profile: GenerationProfile = {
    name: 'Qwen-Image 2.1 Turbo', available: false, reason: 'ComfyUI 未运行',
    unet: null, clip: null, vae: null
  }
  if (alive.ok) {
    try {
      const info = await objectInfo(url, force)
      const keys = new Set(Object.keys(info || {}))
      nodes = QWEN_NODES.map(n => ({ ...n, present: keys.has(n.name) }))
      const picked = pickProfile(info)
      models = picked.models
      profile = picked.profile
      if (!profile.available && registry.available && !registry.pathsConfigured) {
        profile.reason = '模型路径尚未写入 ComfyUI；重启 ComfyUI 后生效'
      }
    } catch (e: any) {
      profile.reason = e?.message || '读取模型失败'
    }
  }
  return {
    url,
    reachable: alive.ok,
    managed: !!managed && managed.url === url,
    version: alive.version,
    dir: runtime.dir,
    python: runtime.python,
    startable: !!(runtime.dir && runtime.python && settings.comfyAutoStart),
    autoStart: settings.comfyAutoStart !== false,
    models,
    nodes,
    registry,
    profile
  }
}

function portFree(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const srv = net.createServer()
    srv.once('error', () => resolve(false))
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)))
  })
}

function tail(file: string, size = 4096): string {
  try {
    const st = fs.statSync(file)
    const fd = fs.openSync(file, 'r')
    const len = Math.min(size, st.size)
    const buf = Buffer.alloc(len)
    fs.readSync(fd, buf, 0, len, st.size - len)
    fs.closeSync(fd)
    return buf.toString('utf8')
  } catch { return '' }
}

async function waitHealth(url: string, timeoutMs = 120000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if ((await health(url, 1500)).ok) return true
    await sleep(1500)
  }
  return false
}

export async function ensureComfy(settings: SettingsState, onProgress?: (p: GenerationProgress) => void): Promise<ComfyStatus> {
  const runtime = resolveRuntime(settings)
  const registry = qwenRegistry(settings)
  if (runtime.dir && registry.dir) {
    const changed = syncQwenExtraPaths(runtime.dir, registry.dir)
    if (changed && (await health(runtime.url)).ok) {
      if (managed) {
        stopManagedComfy()
        await sleep(1200)
      } else {
        throw new Error('已写入 Qwen 模型路径；请重启 ComfyUI 后再生成')
      }
    }
  }
  const running = await comfyStatus(settings)
  if (running.reachable) return running
  if (!runtime.dir) throw new Error('未配置 ComfyUI。请在设置中选择目录，或开启自动检测')
  if (!runtime.python) throw new Error('未找到可用的 Python。请在设置 → 生成中选择 Python')
  if (settings.comfyAutoStart === false) throw new Error('ComfyUI 未运行；请启动后重试，或在设置中开启自动启动')
  if (!starting) {
    starting = (async () => {
      let port = runtime.port
      for (let i = 0; i < 5; i++) {
        if (await portFree(port)) break
        port += 1
      }
      const url = `http://127.0.0.1:${port}`
      const logDir = path.join(app.getPath('userData'), 'logs')
      fs.mkdirSync(logDir, { recursive: true })
      const logFile = path.join(logDir, 'comfyui.log')
      fs.appendFileSync(logFile, `\n[${new Date().toISOString()}] start ${runtime.python} main.py --port ${port}\n`)
      const fd = fs.openSync(logFile, 'a')
      const proc = spawn(runtime.python!, ['main.py', '--listen', '127.0.0.1', '--port', String(port), '--disable-auto-launch'], {
        cwd: runtime.dir!, windowsHide: true, stdio: ['ignore', fd, fd]
      })
      fs.closeSync(fd)
      managed = { proc, url, dir: runtime.dir!, port }
      proc.once('exit', () => { managed = null })
      onProgress?.({ stage: 'start', done: 0, total: 0, message: '正在启动 ComfyUI' })
      if (!(await waitHealth(url))) {
        try { proc.kill() } catch {}
        managed = null
        throw new Error('ComfyUI 启动超时\n' + tail(logFile).slice(-1200))
      }
    })().finally(() => { starting = null })
  }
  await starting
  const status = await comfyStatus(settings)
  if (!status.reachable) throw new Error('ComfyUI 启动失败')
  return status
}

export function stopManagedComfy(): void {
  const m = managed
  if (!m) return
  managed = null
  activeUrl = null
  try {
    if (process.platform === 'win32' && m.proc.pid) spawn('taskkill', ['/pid', String(m.proc.pid), '/T', '/F'], { windowsHide: true })
    else m.proc.kill()
  } catch {}
}

export async function releaseManagedComfyModels(): Promise<void> {
  if (!managed || !activeUrl) return
  try { await freeComfyModels(activeUrl) } catch {}
  activeUrl = null
}

export async function freeComfyModels(url: string): Promise<void> {
  try {
    await fetch(url + '/free', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unload_models: true, free_memory: true }),
      signal: AbortSignal.timeout(8000)
    })
  } catch {}
}
