import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, protocol, shell, Tray } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { LibraryDB, readDictionary } from './db'
import { IndividualDB } from './individuals'
import { loadSettings, saveSettings, updateSetting, normalizeTheme, normalizeClose, normalizeAnalysisOptions, normalizeInferenceOptions, normalizePromptExtras, normalizeGenerationPrompts, normalizeNotificationPrefs, normalizeComfyPort, normalizeComfyIdleMinutes, normalizeAsrTier, normalizeBgModel } from './settings'
import { comfyStatus, ensureComfy, generateIndividualViews, cancelGeneration, stopManagedComfy, releaseManagedComfyModels, qwenRegistry } from './generation'
import { processImage, guessAspect, resolutionLabel, sniffVideoCodec } from './media'
import { scanComponents, getDownloadStates, downloadCatalog, startDownload, cancelDownload, licenseNotes, invalidateComponentCache } from './components'
import { enqueueAnalysis, cancelAnalysis, resetAnalysis, getExportPayload, isAnalysisActive } from './analysis'
import { enqueueTask, setTaskListener, setResourceSwitchHook, getTasks, cancelTask, clearFinishedTasks, cancelAllTasks } from './tasks'
import { stopEngine, previewPrompts, ensureEngine, analyzeIndividualImage } from './vlm'
import { aggregateTags } from './vlm'
import type { ImportResult, QueryReq, SettingsState, AnalysisEvent, IndividualInput, IndividualViewKind, IndividualEntityType } from '../shared/types'

protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, stream: true, supportFetchAPI: true, bypassCSP: true } }
])

app.setName('梗素材')
if (process.platform === 'win32') app.setAppUserModelId('com.gengsucai.app')

function ensureWindowsIdentity(): void {
  if (process.platform !== 'win32' || app.isPackaged) return
  try {
    const programs = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')
    fs.mkdirSync(programs, { recursive: true })
    const lnk = path.join(programs, '梗素材.lnk')
    const icon = path.join(app.getAppPath(), 'build', 'icon.ico')
    const details = {
      target: process.execPath,
      args: `"${app.getAppPath()}"`,
      cwd: app.getAppPath(),
      description: '梗素材',
      icon: fs.existsSync(icon) ? icon : undefined,
      iconIndex: 0,
      appUserModelId: 'com.gengsucai.app'
    }
    if (fs.existsSync(lnk)) {
      const cur = shell.readShortcutLink(lnk)
      if (cur.appUserModelId === details.appUserModelId && cur.target.toLowerCase() === details.target.toLowerCase() && cur.args === details.args) return
      shell.writeShortcutLink(lnk, 'update', details)
      return
    }
    shell.writeShortcutLink(lnk, 'create', details)
  } catch {}
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) app.quit()

let win: BrowserWindow | null = null
let tray: Tray | null = null
let lib: { root: string; db: LibraryDB; name: string } | null = null
let individualsDb: IndividualDB | null = null
let settings = loadSettings()

let comfyIdleTimer: NodeJS.Timeout | null = null

function rescheduleComfyIdleRelease(tasks = getTasks()): void {
  if (comfyIdleTimer) { clearTimeout(comfyIdleTimer); comfyIdleTimer = null }
  const minutes = Math.max(0, Number(settings.comfyIdleMinutes ?? 1))
  if (!minutes) return
  const pending = tasks.some(task => task.resource === 'comfy' && (task.status === 'queued' || task.status === 'running'))
  const finished = tasks.some(task => task.resource === 'comfy' && task.status !== 'queued' && task.status !== 'running')
  if (pending || !finished) return
  comfyIdleTimer = setTimeout(() => {
    comfyIdleTimer = null
    void releaseManagedComfyModels()
  }, minutes * 60_000)
  comfyIdleTimer.unref?.()
}
let quitting = false

function userRoot(): string {
  return app.getPath('home')
}

function copyTree(src: string, dst: string): void {
  fs.mkdirSync(dst, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name)
    const to = path.join(dst, entry.name)
    if (entry.isDirectory()) copyTree(from, to)
    else if (entry.isFile()) fs.copyFileSync(from, to)
  }
}

function resourcesPath(): string {
  return app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
}

function dictionaryPath(): string {
  return path.join(resourcesPath(), '元数据字典.json')
}

function iconPath(): string {
  return path.join(resourcesPath(), 'icon.png')
}

const EXT_KIND: Record<string, 'image' | 'video' | 'text'> = {
  jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', gif: 'image', bmp: 'image',
  mp4: 'video', mov: 'video', mkv: 'video', webm: 'video', avi: 'video',
  txt: 'text', md: 'text'
}
const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp',
  mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm', avi: 'video/x-msvideo',
  txt: 'text/plain', md: 'text/markdown'
}

function mediaUrl(abs: string): string {
  return `media://local/?p=${encodeURIComponent(abs)}`
}

function thumbUrl(sha: string): string | null {
  if (!lib) return null
  const p = path.join(lib.root, 'thumbs', sha.slice(0, 2), sha + '.jpg')
  return fs.existsSync(p) ? mediaUrl(p) : null
}

function insideLibrary(p: string): boolean {
  if (!lib) return false
  const root = path.resolve(lib.root)
  const target = path.resolve(p)
  return target === root || target.startsWith(root + path.sep)
}

function insideIndividuals(p: string): boolean {
  if (!individualsDb) return false
  const root = path.resolve(individualsDb.mediaRoot())
  const target = path.resolve(p)
  return target.startsWith(root + path.sep)
}

function individualOut(record: any): any {
  if (!record || !individualsDb) return record
  for (const view of record.views || []) {
    const abs = path.join(individualsDb.mediaRoot(), view.relPath)
    view.url = fs.existsSync(abs) ? mediaUrl(abs) : null
  }
  for (const ref of record.refs || []) {
    const abs = path.join(individualsDb.mediaRoot(), ref.relPath)
    ref.url = fs.existsSync(abs) ? mediaUrl(abs) : null
  }
  return record
}

const IND_IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'])
const IND_GENERIC_DIR = /^(desktop|downloads|documents|pictures|music|videos|library|libraries|assets|images|photos|桌面|下载|文档|图片|视频|素材|素材库|图片库|相册|新建文件夹|new folder)$/i

function expandIndividualImages(paths: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (p: string) => {
    const ext = path.extname(p).slice(1).toLowerCase()
    if (!IND_IMAGE_EXT.has(ext)) return
    const key = p.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(p)
  }
  const walk = (dir: string, depth: number) => {
    if (depth > 6 || out.length >= 60) return
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p, depth + 1)
      else if (e.isFile()) add(p)
      if (out.length >= 60) return
    }
  }
  for (const p of paths) {
    try {
      const st = fs.statSync(p)
      if (st.isDirectory()) walk(p, 0)
      else if (st.isFile()) add(p)
    } catch {}
  }
  return out
}

function deriveIndividualName(files: string[]): string {
  const file = files[0] || ''
  const dir = path.basename(path.dirname(file))
  const dirUsable = dir.length > 1 && !IND_GENERIC_DIR.test(dir) && !/^[0-9a-f]{2,12}$/i.test(dir)
  let name = dirUsable ? dir : path.basename(file, path.extname(file))
  if (/^[0-9a-f]{16,}$/i.test(name)) name = ''
  name = name.replace(/[-_ ]*(头部|正面|背面|侧面|head|front|back|side)\d*$/i, '').replace(/[-_ ]+$/, '').trim()
  return name.slice(0, 40) || '新建个体'
}

function shrinkImage(img: any, max = 1280): any {
  const { width, height } = img.getSize()
  if (width <= max && height <= max) return img
  return width >= height ? img.resize({ width: max }) : img.resize({ height: max })
}



async function analyzeIndividualImport(targetId: number | null, files: string[], onProgress?: (progress: any) => void) {
  if (!individualsDb || !win) return null
  const reportProgress = (payload: any) => {
    win?.webContents.send('individuals:analyze-progress', payload)
    onProgress?.(payload)
  }
  const images = expandIndividualImages(files)
  if (!images.length) throw new Error('没有可用的图片')
  const analyzeList = images.slice(0, 24)

  let person = targetId != null ? individualsDb.get(targetId) : null
  if (targetId != null && !person) throw new Error('个体不存在')
  if (person && person.status === 'locked') {
    return {
      record: individualOut(person), created: false, refs: 0, analyzed: 0,
      assigned: [], unclassified: 0, existingSkipped: 0, failed: [],
      engineError: null, blocked: '该个体已锁定，未写入新图片'
    }
  }
  const created = !person
  if (!person) {
    person = individualsDb.create({
      name: deriveIndividualName(images), alias: '', entityType: 'other',
      description: '', traits: [], rights: ''
    } as IndividualInput)
  }
  const id = person.id
  const refs = individualsDb.importRefs(id, images)

  const total = analyzeList.length
  reportProgress({ id, name: person.name, stage: 'load', done: 0, total, file: '' })
  let engine: any = null
  let engineError = ''
  try {
    const report = await scanComponents(settings, true)
    engine = await ensureEngine(settings, report, undefined, report.tiers.individual)
  } catch (e: any) {
    engineError = e?.message || '视觉模型不可用'
  }

  const assigned: { kind: IndividualViewKind; file: string; confidence: number }[] = []
  const failed: { file: string; reason: string }[] = []
  const traitMap = new Map(person.traits.map(t => [t.key, t.value]))
  let description = person.description
  let unclassified = 0
  let existingSkipped = 0
  const typeScore: Record<string, number> = {}
  const tmpDir = fs.mkdtempSync(path.join(app.getPath('temp'), 'gengsucai-ind-'))

  try {
    for (let i = 0; i < analyzeList.length; i++) {
      const file = analyzeList[i]
      reportProgress({ id, name: person.name, stage: 'analyze', done: i, total, file: path.basename(file) })
      if (!engine) { failed.push({ file, reason: engineError }); continue }
      let img: any
      try {
        img = nativeImage.createFromPath(file)
        if (img.isEmpty()) throw new Error('无法读取图片')
      } catch (e: any) {
        failed.push({ file, reason: e?.message || '无法读取图片' })
        continue
      }
      let result: any = null
      try {
        const tmp = path.join(tmpDir, `analyze-${i}.jpg`)
        fs.writeFileSync(tmp, shrinkImage(img).toJPEG(85))
        result = await analyzeIndividualImage(engine, tmp)
      } catch (e: any) {
        failed.push({ file, reason: e?.message || '视觉解析失败' })
        continue
      }
      if (!result) { failed.push({ file, reason: '模型未返回结果' }); continue }
      if (result.subjectCount > 1) { unclassified++; continue }

      if (!description && result.description) description = result.description
      for (const t of result.traits) {
        if (traitMap.size >= 10) break
        if (!traitMap.has(t.key)) traitMap.set(t.key, t.value)
      }
      if (result.entityType !== 'other') {
        typeScore[result.entityType] = (typeScore[result.entityType] || 0) + Math.max(0.2, result.confidence)
      }
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
  }

  const detected = Object.entries(typeScore).sort((a, b) => b[1] - a[1])[0]?.[0] as IndividualEntityType | undefined
  const patch: Partial<IndividualInput> = {}
  if (created && detected) patch.entityType = detected
  if (!person.description && description) patch.description = description
  const mergedTraits = [...traitMap].map(([key, value]) => ({ key, value }))
  if (mergedTraits.length > person.traits.length) patch.traits = mergedTraits
  if (Object.keys(patch).length) individualsDb.update(id, patch)

  reportProgress({ id, name: person.name, stage: 'done', done: total, total, file: '' })
  return {
    record: individualOut(individualsDb.get(id)),
    created,
    refs,
    analyzed: total - failed.length,
    assigned,
    unclassified,
    existingSkipped,
    notAnalyzed: images.length - analyzeList.length,
    failed,
    engineError: engineError || null,
    blocked: null
  }
}

function libraryInfo() {
  return lib ? { path: lib.root, name: lib.name, count: lib.db.count() } : null
}

function emitAnalysis(ev: AnalysisEvent): void {
  win?.webContents.send('analysis:event', ev)
}

function bundleWithUrls(assetId: number) {
  if (!lib) return null
  const bundle = lib.db.getBundle(assetId)
  if (!bundle) return null
  for (const s of bundle.shots) {
    if (s.frameRel) {
      const abs = path.join(lib.root, s.frameRel)
      ;(s as any).frameUrl = fs.existsSync(abs) ? mediaUrl(abs) : null
    }
  }
  return bundle
}

function openLibraryAt(root: string): void {
  if (lib) { try { lib.db.close() } catch {} }
  resetAnalysis()
  const dict = readDictionary(dictionaryPath())
  fs.mkdirSync(path.join(root, 'assets'), { recursive: true })
  fs.mkdirSync(path.join(root, 'thumbs'), { recursive: true })
  fs.mkdirSync(path.join(root, 'backup'), { recursive: true })
  const libFile = path.join(root, 'library.json')
  const libName = path.basename(root)
  if (!fs.existsSync(libFile)) {
    fs.writeFileSync(libFile, JSON.stringify({
      name: libName, mode: 'copy', created_at: new Date().toISOString(), schema: 1
    }, null, 2), 'utf8')
  } else {
    const meta = JSON.parse(fs.readFileSync(libFile, 'utf8'))
    if (meta.name !== libName) {
      meta.name = libName
      fs.writeFileSync(libFile, JSON.stringify(meta, null, 2), 'utf8')
    }
  }
  lib = { root, db: new LibraryDB(root, dict), name: libName }
  lib.db.db.prepare("UPDATE assets SET ai_summary = note, ai_summary_model = '历史备注', ai_summary_at = ? WHERE note IS NOT NULL AND note <> '' AND (ai_summary IS NULL OR ai_summary = '')")
    .run(new Date().toISOString())
  lib.db.db.prepare("UPDATE analysis_runs SET status = 'failed', stage = '中断', error = '上次分析被中断', finished_at = ? WHERE status IN ('running', 'pending')")
    .run(new Date().toISOString())
  settings = updateSetting('lastLibrary', root)
  win?.webContents.send('library:changed', libraryInfo())
}

function bootstrapState() {
  return {
    settings,
    theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
    library: libraryInfo(),
    filters: lib ? lib.db.filters() : [],
    groups: lib ? lib.db.filters() : []
  }
}

const TEST_HIDDEN = process.env.GENGSucai_TEST_HIDDEN === '1'

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 1000,
    minWidth: 1100,
    minHeight: 720,
    show: false,
    skipTaskbar: TEST_HIDDEN,
    focusable: !TEST_HIDDEN,
    frame: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#15130F' : '#F4F1E9',
    icon: fs.existsSync(iconPath()) ? iconPath() : undefined,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  win.once('ready-to-show', () => { if (!TEST_HIDDEN) win?.show() })
  win.on('maximize', () => win?.webContents.send('window:state', { maximized: true }))
  win.on('unmaximize', () => win?.webContents.send('window:state', { maximized: false }))
  win.on('close', (e) => {
    if (quitting || !win) return
    const mode = settings.closeMode
    if (mode === 'hide') { e.preventDefault(); win.hide(); return }
    if (mode === 'quit') { quitting = true; return }
    e.preventDefault()
    win.webContents.send('app:close-request')
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

function createTray(): void {
  if (!fs.existsSync(iconPath())) return
  const img = nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 })
  tray = new Tray(img)
  tray.setToolTip('梗素材')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示主窗口', click: () => { win?.show(); win?.focus() } },
    { label: '退出', click: () => { quitting = true; app.quit() } }
  ]))
  tray.on('click', () => { win?.show(); win?.focus() })
}

function expandImportPaths(paths: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (p: string) => {
    const ext = path.extname(p).slice(1).toLowerCase()
    if (!EXT_KIND[ext]) return
    const key = p.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(p)
  }
  const walk = (dir: string, depth: number) => {
    if (depth > 8 || out.length >= 5000) return
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p, depth + 1)
      else if (e.isFile()) add(p)
      if (out.length >= 5000) return
    }
  }
  for (const p of paths) {
    try {
      const st = fs.statSync(p)
      if (st.isDirectory()) walk(p, 0)
      else if (st.isFile()) add(p)
    } catch {}
  }
  return out
}

async function importFilesIntoLibrary(files: string[]): Promise<ImportResult & { ids: number[] }> {
  const out: ImportResult & { ids: number[] } = { imported: 0, duplicated: 0, failed: [], ids: [] }
  if (!lib) return out
  for (const file of files) {
    try {
      const ext = path.extname(file).slice(1).toLowerCase()
      const kind = EXT_KIND[ext]
      if (!kind) { out.failed.push({ file, reason: '不支持的类型' }); continue }
      const stat = fs.statSync(file)
      if (!stat.isFile()) { out.failed.push({ file, reason: '不是文件' }); continue }
      const sha = await hashFile(file)
      if (lib.db.findBySha(sha)) { out.duplicated++; continue }
      const dir = path.join(lib.root, 'assets', sha.slice(0, 2))
      fs.mkdirSync(dir, { recursive: true })
      const target = path.join(dir, sha + '.' + ext)
      const tmp = path.join(lib.root, '.import-' + sha)
      fs.copyFileSync(file, tmp)
      fs.renameSync(tmp, target)
      const rel = path.relative(lib.root, target).split(path.sep).join('/')
      let width: number | null = null
      let height: number | null = null
      if (kind === 'image') {
        const info = processImage(target, sha, path.join(lib.root, 'thumbs'))
        width = info.width
        height = info.height
      }
      let title: string | null = null
      let text: string | null = null
      if (kind === 'text') {
        text = fs.readFileSync(file, 'utf8').slice(0, 200000)
        title = (text.split(/\r?\n/).find(l => l.trim()) || path.basename(file)).slice(0, 60)
      } else {
        title = path.basename(file)
      }
      const id = lib.db.insertAsset({
        sha256: sha, relPath: rel, originalName: path.basename(file), kind,
        mime: MIME[ext] || 'application/octet-stream', bytes: stat.size,
        width, height, durationMs: null,
        container: kind === 'video' ? ext.toUpperCase() : null,
        codec: kind === 'video' ? sniffVideoCodec(target) : null, resolution: kind === 'image' ? resolutionLabel(width, height) : null,
        fps: null, bitrateKbps: null,
        aspectRatio: guessAspect(width, height), colorSpace: null,
        audioChannels: null, audioSampleRate: null, title, note: null
      })
      if (kind === 'text' && text) lib.db.insertLine(id, text, null, null)
      out.imported++
      out.ids.push(id)
    } catch (err: any) {
      out.failed.push({ file, reason: err?.message || '导入失败' })
    }
  }
  win?.webContents.send('library:changed', libraryInfo())
  if (lib && settings.autoAnalyze) {
    const ref = { root: lib.root, db: lib.db, name: lib.name }
    for (const id of out.ids) enqueueAnalysis(ref, id, settings, emitAnalysis)
  }
  return out
}

function registerIpc(): void {
  ipcMain.handle('tasks:list', () => getTasks())
  ipcMain.handle('tasks:cancel', (_e, id: number) => cancelTask(id))
  ipcMain.handle('tasks:clear', () => { clearFinishedTasks() })

  ipcMain.handle('app:bootstrap', () => bootstrapState())

  ipcMain.handle('settings:set', (_e, key: string, value: string) => {
    if (key === 'themeMode') {
      const mode = normalizeTheme(value)
      settings = updateSetting('themeMode', mode)
      nativeTheme.themeSource = mode === 'auto' ? 'system' : mode
    } else if (key === 'closeMode') {
      settings = updateSetting('closeMode', normalizeClose(value))
    }
    return settings
  })

  ipcMain.handle('theme:set', (_e, mode: string) => {
    const m = normalizeTheme(mode)
    settings = updateSetting('themeMode', m)
    nativeTheme.themeSource = m === 'auto' ? 'system' : m
    return { theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light' }
  })

  ipcMain.handle('window:minimize', () => win?.minimize())
  ipcMain.handle('window:maximize', () => {
    if (!win) return { maximized: false }
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
    return { maximized: win.isMaximized() }
  })
  ipcMain.handle('window:close', () => win?.close())
  ipcMain.handle('app:close-resolve', (_e, action: 'hide' | 'quit', remember: boolean) => {
    if (remember) settings = updateSetting('closeMode', action)
    if (action === 'hide') win?.hide()
    else { quitting = true; app.quit() }
    return true
  })

  ipcMain.handle('library:pick', async (_e, mode: 'create' | 'open') => {
    if (!win) return null
    if (mode === 'create') {
      const root = path.join(userRoot(), '素材库')
      fs.mkdirSync(root, { recursive: true })
      openLibraryAt(root)
      return libraryInfo()
    }
    const res = await dialog.showOpenDialog(win, {
      title: '选择素材库文件夹（含 library.db）',
      properties: ['openDirectory']
    })
    if (res.canceled || !res.filePaths.length) return null
    const root = res.filePaths[0]
    if (!fs.existsSync(path.join(root, 'library.db'))) {
      win?.webContents.send('library:open-error', '该文件夹里没有 library.db，请选择素材库根目录（含 library.db）。')
      return null
    }
    openLibraryAt(root)
    return libraryInfo()
  })

  ipcMain.handle('library:info', () => libraryInfo())
  ipcMain.handle('individuals:list', () => (individualsDb ? individualsDb.list().map(r => individualOut(r)) : []))
  ipcMain.handle('individuals:storage', () => individualsDb ? { name: '个体库', path: individualsDb.root } : null)
  ipcMain.handle('individuals:get', (_e, id: number) => individualOut(individualsDb?.get(id) || null))
  ipcMain.handle('individuals:create', (_e, input: IndividualInput) => individualOut(individualsDb?.create(input) || null))
  ipcMain.handle('individuals:update', (_e, id: number, patch: Partial<IndividualInput> & { locked?: boolean }) => individualOut(individualsDb?.update(id, patch) || null))
  ipcMain.handle('individuals:delete', (_e, id: number) => { individualsDb?.delete(id); return true })
  ipcMain.handle('individuals:import-view', async (_e, id: number, kind: IndividualViewKind) => {
    if (!individualsDb || !win) return null
    const res = await dialog.showOpenDialog(win, { title: '导入四视图', properties: ['openFile'], filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] })
    if (res.canceled || !res.filePaths[0]) return null
    return individualOut(individualsDb.importView(id, kind, res.filePaths[0]))
  })
  ipcMain.handle('individuals:delete-view', (_e, id: number, kind: IndividualViewKind) => individualOut(individualsDb?.deleteView(id, kind) || null))
  ipcMain.handle('individuals:set-primary-ref', (_e, id: number, refId: number) => individualOut(individualsDb?.setPrimaryRef(id, refId) || null))
  ipcMain.handle('individuals:delete-ref', (_e, id: number, refId: number) => individualOut(individualsDb?.deleteRef(id, refId) || null))
  ipcMain.handle('individuals:lock-view', (_e, id: number, kind: IndividualViewKind, locked: boolean) => individualOut(individualsDb?.setViewLocked(id, kind, locked) || null))
  ipcMain.handle('individuals:pick-images', async () => {
    if (!win) return []
    const res = await dialog.showOpenDialog(win, {
      title: '选择个体图片',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'] }]
    })
    if (res.canceled || !res.filePaths.length) return []
    return expandIndividualImages(res.filePaths)
  })
  ipcMain.handle('individuals:expand-images', (_e, paths: string[]) => expandIndividualImages(Array.isArray(paths) ? paths : []))

  ipcMain.handle('individuals:import-refs', async (_e, id: number) => {
    if (!individualsDb || !win) return null
    const res = await dialog.showOpenDialog(win, { title: '导入参考图', properties: ['openFile', 'multiSelections'], filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] })
    if (res.canceled || !res.filePaths.length) return null
    const count = individualsDb.importRefs(id, res.filePaths)
    return { count, record: individualOut(individualsDb.get(id)) }
  })
  ipcMain.handle('generation:status', (_e, force = false) => comfyStatus(settings, !!force))
  ipcMain.handle('generation:pick-dir', async () => {
    if (!win) return null
    const res = await dialog.showOpenDialog(win, { title: '选择 ComfyUI 目录（含 main.py）', properties: ['openDirectory'] })
    if (res.canceled || !res.filePaths[0]) return null
    if (!fs.existsSync(path.join(res.filePaths[0], 'main.py'))) throw new Error('所选目录没有 main.py，请选择 ComfyUI 根目录')
    settings = { ...settings, comfyDir: res.filePaths[0] }
    saveSettings(settings)
    win.webContents.send('settings:changed', settings)
    return comfyStatus(settings, true)
  })
  ipcMain.handle('generation:pick-python', async () => {
    if (!win) return null
    const res = await dialog.showOpenDialog(win, { title: '选择 Python 可执行文件', properties: ['openFile'], filters: [{ name: 'Python', extensions: ['exe'] }] })
    if (res.canceled || !res.filePaths[0]) return null
    settings = { ...settings, comfyPython: res.filePaths[0] }
    saveSettings(settings)
    win.webContents.send('settings:changed', settings)
    return comfyStatus(settings, true)
  })
  ipcMain.handle('generation:info', async (_e, individualId: number) => {
    if (!individualsDb) return null
    const person = individualsDb.get(individualId)
    if (!person) return null
    const slots: IndividualViewKind[] = ['head', 'front', 'back', 'side']
    let status = await comfyStatus(settings)
    let startError = ''
    if (!status.reachable && settings.comfyAutoStart) {
      try { status = await ensureComfy(settings) } catch (e: any) { startError = e?.message || 'ComfyUI 启动失败' }
    }
    return {
      status,
      startError,
      missing: slots.filter(kind => !person.views.some(v => v.kind === kind)),
      existing: slots.filter(kind => person.views.some(v => v.kind === kind)),
      refs: person.refs.length,
      conditionImages: person.refs.length,
      primaryRef: (person.refs.find(ref => ref.primary) || person.refs[0])?.sourceName || null
    }
  })
  ipcMain.handle('generation:run', async (_e, req: any) => {
    if (!individualsDb) throw new Error('个体库未就绪')
    const individualId = Number(req?.individualId)
    const slots: IndividualViewKind[] = Array.isArray(req?.slots) ? req.slots.filter((s: string) => ['head', 'front', 'back', 'side'].includes(s)) : []
    const person = individualsDb.get(individualId)
    if (!person) throw new Error('个体不存在')
    const result = await enqueueTask({
      kind: 'generation',
      label: `生成 ${person.name}`,
      detail: '四视图生成',
      priority: 'interactive',
      resource: 'comfy',
      modelKey: 'comfy:qwen',
      individualId,
      run: context => generateIndividualViews(settings, individualsDb, {
        individualId,
        slots,
        extraPrompt: String(req?.extraPrompt || '').slice(0, 1000),
        seed: req?.seed == null || req.seed === '' ? null : Math.max(0, Math.floor(Number(req.seed))),
        width: Number(req?.width) || 832,
        height: Number(req?.height) || 1472,
        steps: Number(req?.steps) || 8
      }, p => {
        win?.webContents.send('generation:progress', {
          ...p,
          individualId,
          individualName: person.name
        })
        const total = Math.max(1, Number(p?.total) || 1)
        const done = Math.max(0, Number(p?.done) || 0)
        const max = Math.max(1, Number(p?.max) || 8)
        const inStep = p?.stage === 'sampling' ? Math.min(1, Math.max(0, Number(p?.value) || 0) / max) : 0
        const percent = p?.stage === 'done' ? 100 : Math.min(99, Math.round(((done + inStep) / total) * 100))
        const detail = p?.stage === 'sampling'
          ? `${p?.slot || '视图'} · 采样 ${Number(p?.value) || 0}/${max}`
          : p?.message || p?.stage || '生成中'
        context.update(percent, detail)
      }),
      cancel: () => { void cancelGeneration().catch(() => {}) }
    })
    if (result?.record) result.record = individualOut(result.record)
    return result
  })
  ipcMain.handle('generation:cancel', () => cancelGeneration())
  ipcMain.handle('generation:qwen-pick', async () => {
    if (!win) return null
    const res = await dialog.showOpenDialog(win, {
      title: '选择 Qwen-Image 2.1 模型目录',
      properties: ['openDirectory']
    })
    if (res.canceled || !res.filePaths.length) return null
    settings = { ...settings, qwenModelDir: res.filePaths[0] }
    saveSettings(settings)
    win.webContents.send('settings:changed', settings)
    return qwenRegistry(settings)
  })
  ipcMain.handle('individuals:analyze-import', async (_e, id: number | null, files: string[]) => {
    if (!individualsDb || !win) return null
    let paths = Array.isArray(files) ? files : []
    if (!paths.length) {
      const res = await dialog.showOpenDialog(win, {
        title: '导入个体图片',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'] }]
      })
      if (res.canceled || !res.filePaths.length) return null
      paths = res.filePaths
    }
    const target = id != null ? individualsDb.get(id) : null
    const label = target?.name || deriveIndividualName(paths)
    return enqueueTask({
      kind: 'individual-import',
      label: `解析 ${label}`,
      detail: '个体解析',
      priority: 'interactive',
      resource: 'llm',
      modelKey: `llm:${settings.individualQuality}`,
      individualId: id ?? null,
      run: context => analyzeIndividualImport(id ?? null, paths, progress => {
        const total = Math.max(1, Number(progress.total) || 1)
        const done = Math.max(0, Number(progress.done) || 0)
        const percent = progress.stage === 'done' ? 100 : progress.stage === 'load' ? 2 : Math.max(2, done / total * 100)
        const detail = progress.stage === 'analyze'
          ? `解析 ${Math.min(total, done + 1)}/${total}${progress.file ? ' · ' + progress.file : ''}`
          : progress.stage === 'done' ? '解析完成' : '加载视觉模型'
        context.update(percent, detail)
      })
    })
  })

  ipcMain.handle('assets:query', (_e, req: QueryReq) => {
    if (!lib) return { total: 0, items: [] }
    const res = lib.db.query(req)
    for (const item of res.items) {
      const abs = path.join(lib.root, (item as any).relPath)
      ;(item as any).url = fs.existsSync(abs) ? mediaUrl(abs) : null
      ;(item as any).thumbUrl = item.thumbUrl ?? null
      const sha = (lib.db.db.prepare('SELECT sha256 FROM assets WHERE id = ?').get(item.id) as any)?.sha256
      ;(item as any).thumbUrl = sha ? thumbUrl(sha) : null
    }
    return res
  })

  ipcMain.handle('assets:detail', (_e, id: number) => {
    if (!lib) return null
    const d = lib.db.detail(id)
    if (!d) return null
    const abs = path.join(lib.root, d.relPath)
    const row = lib.db.db.prepare('SELECT sha256 FROM assets WHERE id = ?').get(id) as any
    d.url = fs.existsSync(abs) ? mediaUrl(abs) : null
    d.thumbUrl = row?.sha256 ? thumbUrl(row.sha256) : null
    return d
  })

  ipcMain.handle('assets:delete', (_e, id: number): boolean => {
    if (!lib) throw new Error('素材库未打开')
    if (isAnalysisActive(id)) throw new Error('分析进行中，请先取消分析')
    const row = lib.db.deleteAsset(id)
    if (!row) return false
    const root = path.resolve(lib.root)
    const assetPath = path.resolve(root, row.relPath)
    if (assetPath.startsWith(root + path.sep)) {
      fs.rmSync(assetPath, { force: true })
      try { fs.rmdirSync(path.dirname(assetPath)) } catch {}
    }
    if (row.sha256) {
      const thumb = path.join(root, 'thumbs', row.sha256.slice(0, 2), row.sha256 + '.jpg')
      fs.rmSync(thumb, { force: true })
      try { fs.rmdirSync(path.dirname(thumb)) } catch {}
      fs.rmSync(path.join(root, 'analysis', row.sha256), { recursive: true, force: true })
      fs.rmSync(path.join(root, '.import-' + row.sha256), { force: true })
    }
    win?.webContents.send('library:changed', libraryInfo())
    return true
  })

  ipcMain.handle('assets:import', async (): Promise<ImportResult> => {
    const empty: ImportResult & { ids: number[] } = { imported: 0, duplicated: 0, failed: [], ids: [] }
    if (!lib || !win) return empty
    const res = await dialog.showOpenDialog(win, {
      title: '导入素材',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '支持的素材', extensions: Object.keys(EXT_KIND) }]
    })
    if (res.canceled || !res.filePaths.length) return empty
    return importFilesIntoLibrary(res.filePaths)
  })

  ipcMain.handle('assets:import-paths', async (_e, paths: string[]) => {
    const empty: ImportResult & { ids: number[] } = { imported: 0, duplicated: 0, failed: [], ids: [] }
    if (!lib) return empty
    return importFilesIntoLibrary(expandImportPaths(Array.isArray(paths) ? paths : []))
  })

  ipcMain.handle('tags:add', (_e, assetId: number, groupKey: string, value: string) =>
    lib ? lib.db.addTag(assetId, groupKey, value) : false)
  ipcMain.handle('tags:remove', (_e, assetId: number, groupKey: string, value: string) =>
    lib ? lib.db.removeTag(assetId, groupKey, value) : false)

  ipcMain.handle('assets:reveal', (_e, id: number) => {
    if (!lib) return false
    const d = lib.db.detail(id)
    if (!d) return false
    shell.showItemInFolder(path.join(lib.root, d.relPath))
    return true
  })
  ipcMain.handle('assets:copy-path', (_e, id: number) => {
    if (!lib) return false
    const d = lib.db.detail(id)
    if (!d) return false
    clipboard.writeText(path.join(lib.root, d.relPath))
    return true
  })
  ipcMain.handle('assets:copy-text', (_e, id: number) => {
    if (!lib) return false
    const d = lib.db.detail(id)
    if (!d || !d.text) return false
    clipboard.writeText(d.text)
    return true
  })

  ipcMain.handle('assets:probe', (_e, payload: {
    id: number; durationMs: number | null; width: number | null; height: number | null; poster?: string | null
  }) => {
    if (!lib) return false
    const row = lib.db.db.prepare('SELECT sha256, bytes, duration_ms, bitrate_kbps FROM assets WHERE id = ?').get(payload.id) as any
    if (!row) return false
    const dur = payload.durationMs || row.duration_ms
    const bitrate = row.bitrate_kbps || (row.bytes && dur ? Math.round((row.bytes * 8) / (dur / 1000) / 1000) : null)
    lib.db.db.prepare(`UPDATE assets SET duration_ms = COALESCE(?, duration_ms), width = COALESCE(?, width),
      height = COALESCE(?, height), resolution = COALESCE(?, resolution), aspect_ratio = COALESCE(?, aspect_ratio),
      bitrate_kbps = COALESCE(?, bitrate_kbps)
      WHERE id = ?`).run(
      payload.durationMs, payload.width, payload.height,
      resolutionLabel(payload.width, payload.height), guessAspect(payload.width, payload.height), bitrate, payload.id
    )
    if (payload.poster && row.sha256) {
      try {
        const b64 = payload.poster.split(',')[1] || ''
        const dir = path.join(lib.root, 'thumbs', row.sha256.slice(0, 2))
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, row.sha256 + '.jpg'), Buffer.from(b64, 'base64'))
      } catch {}
    }
    return true
  })

  ipcMain.handle('settings:update', (_e, patch: Partial<SettingsState>) => {
    const allowed: (keyof SettingsState)[] = [
      'ffmpegDir', 'engineDir', 'modelDir', 'extraDirs', 'serviceUrl', 'ffmpegPath', 'llamaPath',
      'modelPath', 'mmprojPath', 'whisperPath', 'asrModelPath', 'comfyDir', 'comfyPython', 'comfyPort', 'comfyAutoStart', 'comfyAutoDetect', 'comfyIdleMinutes', 'autoAnalyze', 'quality', 'individualQuality', 'asrTier', 'qwenModelDir', 'requiredGroups', 'tagThreshold', 'filterOrder', 'analysisOptions', 'inference', 'promptExtras', 'generationPrompts', 'bgModel', 'tierSources', 'notifications', 'themeMode', 'closeMode'
    ]
    const next: SettingsState = { ...settings }
    for (const k of allowed) {
      if (patch[k] !== undefined) (next as any)[k] = patch[k]
    }
    next.extraDirs = Array.isArray(next.extraDirs) ? next.extraDirs.filter(d => typeof d === 'string' && d) : []
    if (patch.requiredGroups !== undefined) {
      next.requiredGroups = Array.isArray(patch.requiredGroups) ? patch.requiredGroups.filter(k => typeof k === 'string' && k) : []
    }
    if (patch.tagThreshold !== undefined) {
      const n = Number(patch.tagThreshold)
      next.tagThreshold = Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.6
    }
    if (patch.filterOrder !== undefined) {
      next.filterOrder = Array.isArray(patch.filterOrder) ? patch.filterOrder.filter(k => typeof k === 'string' && k) : []
    }
    if (patch.analysisOptions !== undefined) {
      next.analysisOptions = normalizeAnalysisOptions({ ...settings.analysisOptions, ...patch.analysisOptions })
    }
    if (patch.inference !== undefined) {
      next.inference = normalizeInferenceOptions({ ...settings.inference, ...patch.inference })
    }
    if (patch.promptExtras !== undefined) {
      next.promptExtras = normalizePromptExtras({ ...settings.promptExtras, ...patch.promptExtras })
    }
    if (patch.generationPrompts !== undefined) {
      next.generationPrompts = normalizeGenerationPrompts({ ...settings.generationPrompts, ...patch.generationPrompts })
    }
    if (patch.bgModel !== undefined) next.bgModel = normalizeBgModel(patch.bgModel)
    if (patch.tierSources !== undefined && patch.tierSources && typeof patch.tierSources === 'object') next.tierSources = { ...settings.tierSources, ...patch.tierSources }
    if (patch.notifications !== undefined) {
      next.notifications = normalizeNotificationPrefs({ ...settings.notifications, ...patch.notifications })
    }
    if (patch.comfyDir !== undefined) next.comfyDir = typeof patch.comfyDir === 'string' && patch.comfyDir ? patch.comfyDir : null
    if (patch.comfyPython !== undefined) next.comfyPython = typeof patch.comfyPython === 'string' && patch.comfyPython ? patch.comfyPython : null
    if (patch.comfyPort !== undefined) next.comfyPort = normalizeComfyPort(patch.comfyPort)
    if (patch.individualQuality !== undefined) next.individualQuality = normalizeAsrTier(patch.individualQuality)
    if (patch.asrTier !== undefined) next.asrTier = normalizeAsrTier(patch.asrTier)
    if (patch.qwenModelDir !== undefined) next.qwenModelDir = typeof patch.qwenModelDir === 'string' && patch.qwenModelDir ? patch.qwenModelDir : null
    if (patch.comfyAutoStart !== undefined) next.comfyAutoStart = patch.comfyAutoStart !== false
    if (patch.comfyAutoDetect !== undefined) next.comfyAutoDetect = patch.comfyAutoDetect !== false
    if (patch.comfyIdleMinutes !== undefined) next.comfyIdleMinutes = normalizeComfyIdleMinutes(patch.comfyIdleMinutes)
    settings = next
    saveSettings(settings)
    invalidateComponentCache()
    rescheduleComfyIdleRelease()
    win?.webContents.send('settings:changed', settings)
    return settings
  })

  ipcMain.handle('settings:prompt-preview', () => {
    if (!lib) return null
    return previewPrompts(lib.db.dict, settings.requiredGroups, settings.promptExtras)
  })
  ipcMain.handle('notify:system', (_e, payload: { title?: string; body?: string }) => {
    if (!settings.notifications?.background || !Notification.isSupported()) return false
    if (win && win.isVisible() && win.isFocused()) return false
    const n = new Notification({
      title: String(payload?.title || '梗素材').slice(0, 80),
      body: String(payload?.body || '').slice(0, 240),
      silent: !settings.notifications.sound
    })
    n.on('click', () => { win?.show(); win?.focus() })
    n.show()
    return true
  })
  ipcMain.handle('settings:license-notes', () => licenseNotes())

  ipcMain.handle('components:scan', () => scanComponents(settings, true))
  ipcMain.handle('system:self-check', () => enqueueTask({
    kind: 'self-check',
    label: '环境自检',
    detail: 'ComfyUI 与组件检查',
    priority: 'interactive',
    resource: 'comfy',
    modelKey: 'comfy:self-check',
    run: async context => {
      context.update(5, '扫描组件与后端')
      const report = await scanComponents(settings, true)
        let status: any = null
        let backendError = ''
        try { status = await ensureComfy(settings) } catch (e: any) {
          backendError = e?.message || 'ComfyUI 启动失败'
          try { status = await comfyStatus(settings, true) } catch {}
        }
        const items: { id: string; label: string; level: 'ok' | 'warn' | 'fail' | 'unknown'; detail: string }[] = []
        const push = (id: string, label: string, level: 'ok' | 'warn' | 'fail' | 'unknown', detail: string) => items.push({ id, label, level, detail })
        const a = report.active
        push('ffmpeg', '媒体工具 FFmpeg', a.ffmpeg ? 'ok' : 'fail', a.ffmpeg || '未找到 FFmpeg / ffprobe')
        push('vision', '本地视觉引擎', a.llama && a.model && a.mmproj ? 'ok' : 'fail',
          a.llama && a.model && a.mmproj ? `${a.model}` : '缺少 llama-server、视觉模型或 mmproj')
        push('asr', '语音识别', a.whisper && a.asrModel ? 'ok' : 'warn',
          a.whisper && a.asrModel ? String(a.asrModel) : '未就绪；视频台词不可用')
        push('comfy', 'ComfyUI 后端', status?.reachable ? 'ok' : 'fail',
          status?.reachable ? `已连接 ${status.version || ''}${status.managed ? ' · 应用启动' : ''}` : (backendError || '未运行且无法启动'))
        if (status?.reachable) {
          const core = (status.nodes || []).filter((n: any) => !n.custom)
          const missingCore = core.filter((n: any) => !n.present).map((n: any) => n.name)
          push('nodes', 'ComfyUI 核心节点', missingCore.length ? 'fail' : 'ok',
            missingCore.length ? `缺少 ${missingCore.join('、')}；请在 ComfyUI 中更新到含 Qwen-Image 2.1 节点的版本` : '全部就绪')
          const custom = (status.nodes || []).find((n: any) => n.name === 'BiRefNetRMBG')
          push('rmbg', '抠图自定义节点', custom?.present ? 'ok' : 'fail',
            custom?.present ? 'ComfyUI-RMBG 已安装' : '缺少 ComfyUI-RMBG；需要安装后才能透明抠图')
        } else {
          push('nodes', 'ComfyUI 核心节点', 'unknown', 'ComfyUI 未运行，无法检测节点')
          push('rmbg', '抠图自定义节点', 'unknown', 'ComfyUI 未运行，无法检测节点')
        }
        push('qwen', 'Qwen-Image 2.1 模型', status?.registry?.available ? 'ok' : 'fail',
          status?.registry?.available ? String(status.registry.dir) : (status?.registry?.reason || '未找到模型目录'))
        if (status?.registry?.available && !status.registry.pathsConfigured) {
          push('paths', 'Qwen 模型路径映射', 'warn', '路径尚未写入 ComfyUI，重启应用启动的 ComfyUI 后生效')
        }
        const variants = status?.bgVariants || []
        const missingBg = variants.filter((v: any) => !v.installed).map((v: any) => v.name)
        push('birefnet', 'BiRefNet 抠图权重', missingBg.length ? 'warn' : 'ok',
          missingBg.length ? `未安装 ${missingBg.join('、')}；首次生成时由 ComfyUI-RMBG 自动下载` : '三档均已安装')
      context.update(100, '检查完成')
      return { items, checkedAt: new Date().toISOString() }
    }
  }))
  ipcMain.handle('components:pick-tier-source', async (_e, id: string) => {
    if (!win || typeof id !== 'string') return null
    const res = await dialog.showOpenDialog(win, { title: '选择模型目录', properties: ['openDirectory'] })
    if (res.canceled || !res.filePaths.length) return null
    const dir = res.filePaths[0]
    let names: string[] = []
    try { names = fs.readdirSync(dir) } catch { names = [] }
    const vision = id.startsWith('model-')
    const ok = vision
      ? names.some(n => /\.gguf$/i.test(n) && /mmproj|vision/i.test(n)) && names.some(n => /\.gguf$/i.test(n) && !/mmproj|vision/i.test(n))
      : names.some(n => /ggml-.*\.bin$/i.test(n))
    if (!ok) throw new Error(vision ? '目录中没有 Qwen-VL 模型或配套 mmproj' : '目录中没有 whisper ggml 模型')
    settings = { ...settings, tierSources: { ...(settings.tierSources || {}), [id]: dir } }
    saveSettings(settings)
    invalidateComponentCache()
    win.webContents.send('settings:changed', settings)
    return scanComponents(settings, true)
  })
  ipcMain.handle('components:catalog', () => getDownloadStates(settings))
  ipcMain.handle('components:download', async (_e, id: string) => {
    const emit = () => win?.webContents.send('components:download', getDownloadStates(settings))
    emit()
    await startDownload(settings, id, emit)
    return getDownloadStates(settings)
  })
  ipcMain.handle('components:cancel', (_e, id: string) => cancelDownload(settings, id))
  ipcMain.handle('components:pick-dir', async (_e, kind: 'ffmpeg' | 'engine' | 'model' | 'extra') => {
    if (!win) return null
    const res = await dialog.showOpenDialog(win, { title: '选择组件目录', properties: ['openDirectory', 'createDirectory'] })
    if (res.canceled || !res.filePaths.length) return null
    const dir = res.filePaths[0]
    if (kind === 'ffmpeg') settings = { ...settings, ffmpegDir: dir, ffmpegPath: null }
    else if (kind === 'engine') settings = { ...settings, engineDir: dir, llamaPath: null }
    else if (kind === 'model') settings = { ...settings, modelDir: dir, modelPath: null, mmprojPath: null }
    else if (!settings.extraDirs.includes(dir)) settings = { ...settings, extraDirs: [...settings.extraDirs, dir] }
    saveSettings(settings)
    invalidateComponentCache()
    win?.webContents.send('settings:changed', settings)
    return settings
  })
  ipcMain.handle('components:select', (_e, patch: Partial<Pick<SettingsState, 'ffmpegPath' | 'llamaPath' | 'modelPath' | 'mmprojPath' | 'whisperPath' | 'asrModelPath' | 'serviceUrl' | 'quality'>>) => {
    settings = { ...settings, ...patch }
    saveSettings(settings)
    invalidateComponentCache()
    win?.webContents.send('settings:changed', settings)
    return settings
  })

  ipcMain.handle('analysis:get', (_e, id: number) => bundleWithUrls(id))
  ipcMain.handle('analysis:run', (_e, id: number, force = false) => {
    if (!lib) return false
    enqueueAnalysis({ root: lib.root, db: lib.db, name: lib.name }, id, settings, emitAnalysis, !!force, 'interactive')
    return true
  })
  ipcMain.handle('analysis:cancel', (_e, id: number) => cancelAnalysis(id))
  ipcMain.handle('analysis:update-shot', (_e, assetId: number, shotId: number, patch: { semantic?: Record<string, string[]>; description?: string | null; confidence?: number | null; lock?: string[] }) => {
    if (!lib) return false
    const ok = lib.db.updateShot(assetId, shotId, patch)
    if (ok && patch.semantic) {
      const shots = lib.db.getShots(assetId)
      const tags = aggregateTags(shots.map(s => ({ semantic: s.semantic, confidence: s.confidence })), settings.tagThreshold)
      lib.db.clearAiTags(assetId)
      for (const [group, values] of Object.entries(tags)) {
        for (const v of values) lib.db.addAutoTag(assetId, group, v)
      }
    }
    return ok
  })
  ipcMain.handle('analysis:summary-lock', (_e, assetId: number, locked: boolean) => {
    if (!lib) return false
    lib.db.setAiSummaryLocked(assetId, locked)
    return true
  })
  ipcMain.handle('analysis:merge-roles', (_e, assetId: number, from: string, to: string) => {
    if (!lib) return false
    return lib.db.mergeRoles(assetId, from, to)
  })
  ipcMain.handle('analysis:set-locks', (_e, assetId: number, patch: { structure?: boolean; metadata?: boolean; audio?: boolean; summary?: boolean }) => {
    if (!lib) return null
    lib.db.setAnalysisLocks(assetId, patch || {})
    return lib.db.assetLocks(assetId)
  })
  ipcMain.handle('analysis:set-summary', (_e, assetId: number, text: string | null) => {
    if (!lib) return false
    return lib.db.setAiSummaryManual(assetId, text)
  })
  ipcMain.handle('assets:set-note', (_e, assetId: number, note: string | null) => {
    if (!lib) return false
    lib.db.db.prepare('UPDATE assets SET note = ? WHERE id = ?').run(note, assetId)
    return true
  })
  ipcMain.handle('analysis:export', async (_e, assetId: number, format: 'json' | 'markdown' | 'zip') => {
    if (!lib || !win) return null
    const payload = getExportPayload({ root: lib.root, db: lib.db, name: lib.name }, assetId)
    if (!payload) return null
    const ext = format === 'json' ? 'json' : format === 'markdown' ? 'md' : 'zip'
    const res = await dialog.showSaveDialog(win, {
      title: '导出分镜剧本',
      defaultPath: path.join(app.getPath('downloads'), `${payload.base}-分镜.${ext}`),
      filters: [{ name: ext === 'zip' ? '剧本包' : ext === 'json' ? 'JSON' : 'Markdown', extensions: [ext] }]
    })
    if (res.canceled || !res.filePath) return null
    const data = format === 'json' ? payload.json : format === 'markdown' ? payload.markdown : payload.zip
    fs.writeFileSync(res.filePath, data)
    return res.filePath
  })
}

function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256')
    const s = fs.createReadStream(file)
    s.on('data', d => h.update(d))
    s.on('end', () => resolve(h.digest('hex')))
    s.on('error', reject)
  })
}

app.on('second-instance', () => { win?.show(); win?.focus() })

app.whenReady().then(() => {
  nativeTheme.themeSource = settings.themeMode === 'auto' ? 'system' : settings.themeMode
  nativeTheme.on('updated', () => {
    win?.webContents.send('theme:changed', nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
  })

  protocol.handle('media', (req) => {
    const u = new URL(req.url)
    const p = decodeURIComponent(u.searchParams.get('p') || '')
    if ((!insideLibrary(p) && !insideIndividuals(p)) || !fs.existsSync(p)) return new Response('not found', { status: 404 })
    const stat = fs.statSync(p)
    const ext = path.extname(p).slice(1).toLowerCase()
    const type = MIME[ext] || 'application/octet-stream'
    const range = req.headers.get('range')
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range)
      const start = m && m[1] ? parseInt(m[1], 10) : 0
      const end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1
      const stream = fs.createReadStream(p, { start, end })
      return new Response(Readable.toWeb(stream) as any, {
        status: 206,
        headers: {
          'Content-Type': type,
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Access-Control-Allow-Origin': '*'
        }
      })
    }
    return new Response(Readable.toWeb(fs.createReadStream(p)) as any, {
      status: 200,
      headers: { 'Content-Type': type, 'Content-Length': String(stat.size), 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' }
    })
  })

  const oldIndividuals = path.join(app.getPath('userData'), 'individuals')
  const individualsRoot = path.join(userRoot(), '个体库')
  const indTargetDb = fs.existsSync(path.join(individualsRoot, 'individuals.db'))
  const indSourceDb = fs.existsSync(path.join(oldIndividuals, 'individuals.db'))
  if (!indTargetDb && indSourceDb) {
    try { copyTree(oldIndividuals, individualsRoot) } catch {}
  }
  const startIndividuals = fs.existsSync(path.join(individualsRoot, 'individuals.db'))
    ? individualsRoot
    : (fs.existsSync(path.join(oldIndividuals, 'individuals.db')) ? oldIndividuals : individualsRoot)
  individualsDb = new IndividualDB(startIndividuals)

  const libraryRoot = path.join(userRoot(), '素材库')
  if (!fs.existsSync(path.join(libraryRoot, 'library.db'))) {
    const src = settings.lastLibrary
    if (src && path.resolve(src) !== path.resolve(libraryRoot) && fs.existsSync(path.join(src, 'library.db'))) {
      try { copyTree(src, libraryRoot) } catch {}
    }
  }
  const startLibrary = fs.existsSync(path.join(libraryRoot, 'library.db'))
    ? libraryRoot
    : (settings.lastLibrary && fs.existsSync(path.join(settings.lastLibrary, 'library.db')) ? settings.lastLibrary : null)
  if (startLibrary === libraryRoot && settings.lastLibrary !== libraryRoot) settings = updateSetting('lastLibrary', libraryRoot)

  registerIpc()
  setTaskListener(tasks => {
    win?.webContents.send('tasks:changed', tasks)
    rescheduleComfyIdleRelease(tasks)
  })
  setResourceSwitchHook(async (from, to) => {
    if (to === 'comfy') stopEngine()
    if (from === 'comfy' && to === 'llm') await releaseManagedComfyModels()
  })
  if (process.platform === 'win32') app.setAppUserModelId('com.gengsucai.app')
  ensureWindowsIdentity()
  createWindow()
  if (!TEST_HIDDEN) createTray()

  if (startLibrary) {
    try { openLibraryAt(startLibrary) } catch {}
  }

  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow() })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && quitting) app.quit()
})

app.on('before-quit', () => { quitting = true; cancelAllTasks(); stopManagedComfy(); resetAnalysis(); stopEngine() })