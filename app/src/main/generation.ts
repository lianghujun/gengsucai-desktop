import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { app, nativeImage } from 'electron'
import { setGenerationActive } from './gpu-lock'
import { makeTmpDir } from './tmp'
import type { SettingsState } from '../shared/types'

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
let generationBusy = false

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

const QWEN_MARK_START = '# >>> gengsucai qwen models (managed)'
const QWEN_MARK_END = '# <<< gengsucai qwen models (managed)'

function extraPathsFile(comfyDir: string): string {
  return path.join(comfyDir, 'extra_model_paths.yaml')
}

function stripQwenSection(text: string): string {
  const start = text.indexOf(QWEN_MARK_START)
  if (start < 0) return text
  const end = text.indexOf(QWEN_MARK_END, start)
  if (end < 0) return text.slice(0, start).replace(/\s+$/, '')
  return (text.slice(0, start) + text.slice(end + QWEN_MARK_END.length)).replace(/\s+$/, '')
}

function qwenSection(dir: string): string {
  const base = dir.replace(/\\/g, '/').replace(/'/g, "''")
  return `${QWEN_MARK_START}\ngengsucai_qwen:\n  base_path: '${base}'\n  diffusion_models: diffusion_models/\n  text_encoders: text_encoders/\n  vae: vae/\n${QWEN_MARK_END}\n`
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
    fs.writeFileSync(file, next.trimEnd() + '\n', 'utf8')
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

function resolutionFor(width: number, height: number): number {
  const ratio = width / height
  const target = Math.round(Math.sqrt(width * height))
  const fits = (r: number) => {
    const w = Math.round(Math.sqrt(r * r * ratio) / 32) * 32
    const h = Math.round(Math.sqrt(r * r / ratio) / 32) * 32
    return w === width && h === height
  }
  for (let delta = 0; delta <= 128; delta++) {
    if (fits(target - delta)) return target - delta
    if (fits(target + delta)) return target + delta
  }
  return target
}

function buildQwenWorkflow(
  profile: GenerationProfile, prompt: string, negative: string, seed: number, width: number, height: number,
  refNames: string[], prefix: string
): any {
  const wf: any = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: profile.unet, weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: profile.clip, type: 'qwen_image' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: profile.vae } },
    '4': { class_type: 'ModelSamplingAuraFlow', inputs: { shift: 3.1, model: ['1', 0] } },
    '7': { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
    '8': {
      class_type: 'KSampler',
      inputs: {
        seed, steps: 8, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1,
        model: ['4', 0], positive: null, negative: null, latent_image: ['7', 0]
      }
    },
    '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } },
    '20': { class_type: 'SaveImage', inputs: { filename_prefix: prefix, images: ['9', 0] } }
  }
  const imageInputs: Record<string, unknown> = {}
  refNames.forEach((name, index) => {
    const node = String(5 + index)
    wf[node] = { class_type: 'LoadImage', inputs: { image: name } }
    imageInputs[`images.image_${index + 1}`] = [node, 0]
  })
  wf['6'] = {
    class_type: 'TextEncodeQwenImage21',
    inputs: {
      clip: ['2', 0], prompt, negative_prompt: negative, resolution: resolutionFor(width, height),
      vae: ['3', 0],
      ...imageInputs
    }
  }
  wf['8'].inputs.positive = ['6', 0]
  wf['8'].inputs.negative = ['6', 1]
  return wf
}

async function uploadReference(url: string, file: string, base: string): Promise<string> {
  const ext = (path.extname(file) || '.png').toLowerCase()
  const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png'
  const form = new FormData()
  form.append('image', new Blob([fs.readFileSync(file)], { type: mime }), base + ext)
  form.append('type', 'input')
  form.append('overwrite', 'true')
  const res = await fetch(url + '/upload/image', { method: 'POST', body: form, signal: AbortSignal.timeout(60000) })
  const data = await readJsonResponse(res)
  if (!res.ok || !data?.name) throw new Error('上传参考图失败' + (typeof data === 'string' ? '：' + data.slice(0, 200) : ''))
  return data.subfolder ? `${data.subfolder}/${data.name}` : String(data.name)
}

function watchProgress(url: string, clientId: string, promptId: string, onStep: (value: number, max: number) => void): () => void {
  const Ctor: any = (globalThis as any).WebSocket
  if (typeof Ctor !== 'function') return () => {}
  let ws: any = null
  try {
    ws = new Ctor(url.replace(/^http/, 'ws') + '/ws?clientId=' + encodeURIComponent(clientId))
    ws.onmessage = (ev: any) => {
      if (typeof ev.data !== 'string') return
      try {
        const m = JSON.parse(ev.data)
        if (m.type === 'progress' && m.data && (m.data.prompt_id === promptId || !m.data.prompt_id)) {
          onStep(Number(m.data.value) || 0, Number(m.data.max) || 0)
        }
      } catch {}
    }
  } catch {}
  return () => { try { ws?.close() } catch {} }
}

async function waitPrompt(url: string, clientId: string, promptId: string, onStep: (v: number, m: number) => void): Promise<any> {
  const stop = watchProgress(url, clientId, promptId, onStep)
  const deadline = Date.now() + 600000
  try {
    while (Date.now() < deadline) {
      const res = await fetch(url + '/history/' + promptId, { signal: AbortSignal.timeout(8000) })
      const data = await res.json()
      const entry = data?.[promptId]
      if (entry) {
        const st = entry?.status
        if (st?.status_str === 'error') {
          const parts: string[] = []
          for (const m of Array.isArray(st.messages) ? st.messages : []) {
            if (!Array.isArray(m)) continue
            const data = m[1]
            if (data && typeof data === 'object' && data.exception_message) parts.push(String(data.exception_message))
            else if (typeof data === 'string') parts.push(data)
          }
          const detail = parts.slice(-3).join('；')
          throw new Error('ComfyUI 执行失败' + (detail ? '：' + detail : ''))
        }
        return entry
      }
      await sleep(1000)
    }
    throw new Error('生成超时')
  } finally {
    stop()
  }
}

async function downloadImage(url: string, image: any, file: string): Promise<void> {
  const q = new URLSearchParams({ filename: String(image.filename || ''), subfolder: String(image.subfolder || ''), type: String(image.type || 'output') })
  const res = await fetch(url + '/view?' + q.toString(), { signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error(`下载生成图失败 HTTP ${res.status}`)
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()))
}

function outputImage(entry: any): any | null {
  for (const node of Object.values(entry?.outputs || {}) as any[]) {
    if (Array.isArray(node?.images) && node.images.length) return node.images[0]
  }
  return null
}

export interface QwenFrameRequest {
  prompt: string
  negative: string
  seed: number | null
  width: number
  height: number
  refs?: string[]
  prefix: string
}

export interface QwenFrameResult {
  image: Buffer
  seed: number
  promptId: string
  prompt: string
  negative: string
  effectivePrompt: string
  width: number
  height: number
  refs: string[]
}

export async function generateQwenFrame(
  settings: SettingsState,
  req: QwenFrameRequest,
  emit: (p: GenerationProgress) => void
): Promise<QwenFrameResult> {
  if (generationBusy) throw new Error('已有生成任务在进行')
  generationBusy = true
  setGenerationActive(true)
  const tmpDir = makeTmpDir('frame-')
  const cleanupFiles: string[] = []
  try {
    emit({ stage: 'prepare', done: 0, total: 1, message: '准备生成关键帧' })
    const status = await ensureComfy(settings, emit)
    activeUrl = status.url
    if (!status.profile.available) throw new Error(status.profile.reason || 'Qwen-Image 2.1 模型不完整')
    const clientId = `gengsucai-frame-${Date.now()}`
    const width = Math.max(256, Math.min(2048, Math.round(req.width / 16) * 16))
    const height = Math.max(256, Math.min(2048, Math.round(req.height / 16) * 16))
    const seed = Math.max(0, Math.floor(req.seed ?? Math.floor(Math.random() * 1_000_000_000)))
    const refs = [...new Set((req.refs || []).map(item => String(item || '').trim()).filter(item => item && fs.existsSync(item)))].slice(0, 8)
    const refNames: string[] = []
    for (const [index, ref] of refs.entries()) {
      emit({ stage: 'upload', done: index, total: refs.length, message: '上传参考图' })
      const refName = await uploadReference(status.url, ref, `gengsucai-frame-ref-${Date.now()}-${index + 1}`)
      refNames.push(refName)
      if (status.dir) cleanupFiles.push(path.join(status.dir, 'input', refName))
    }
    const prompt = req.prompt.trim()
    if (!prompt) throw new Error('提示词为空')
    const negative = req.negative.trim()
    const effectivePrompt = prompt
    const workflow = buildQwenWorkflow(status.profile, effectivePrompt, negative, seed, width, height, refNames, req.prefix)
    emit({ stage: 'queue', done: 0, total: 1, message: '提交关键帧' })
    const qres = await fetch(status.url + '/prompt', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: clientId }),
      signal: AbortSignal.timeout(30000)
    })
    const qjson = await qres.json()
    if (!qres.ok || qjson?.error || (qjson?.node_errors && Object.keys(qjson.node_errors).length)) {
      throw new Error(qjson?.error?.message || JSON.stringify(qjson?.node_errors || qjson).slice(0, 500))
    }
    const promptId = String(qjson.prompt_id)
    emit({ stage: 'sampling', done: 0, total: 1, value: 0, max: 8 })
    const entry = await waitPrompt(status.url, clientId, promptId, (value, max) => {
      emit({ stage: 'sampling', done: 0, total: 1, value, max })
    })
    const image = outputImage(entry)
    if (!image) throw new Error('ComfyUI 没有返回图片')
    if (status.dir && image.filename) cleanupFiles.push(path.join(status.dir, 'output', String(image.subfolder || ''), String(image.filename)))
    emit({ stage: 'download', done: 0, total: 1, message: '下载关键帧' })
    const out = path.join(tmpDir, 'out.png')
    await downloadImage(status.url, image, out)
    const buffer = fs.readFileSync(out)
    const actual = nativeImage.createFromBuffer(buffer).getSize()
    emit({ stage: 'done', done: 1, total: 1 })
    return {
      image: buffer,
      seed,
      promptId,
      prompt,
      negative,
      effectivePrompt,
      width: actual.width || width,
      height: actual.height || height,
      refs
    }
  } finally {
    for (const file of cleanupFiles) {
      try { fs.rmSync(file, { force: true }) } catch {}
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
    setGenerationActive(false)
    generationBusy = false
  }
}
