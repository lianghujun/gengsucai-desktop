import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, protocol, safeStorage, screen, shell, Tray } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { Readable } from 'node:stream'
import { LibraryDB, readDictionary } from './db'
import { IndividualDB } from './individuals'
import { loadSettings, saveSettings, updateSetting, normalizeTheme, normalizeClose, normalizeNotificationPrefs, normalizeCapabilities, normalizeTaskWorkspace, normalizeComfyPort, normalizeComfyIdleMinutes, normalizeAgentSettings, normalizePlatforms, normalizeSlashCommands, alignMediaSettings, normalizeStoryboardSettings } from './settings'
import { comfyStatus, comfyRuntimePaths, ensureComfy, stopManagedComfy, releaseManagedComfyModels, qwenRegistry } from './generation'
import { processImage, guessAspect, resolutionLabel } from './media'
import { mediaUrl } from '../shared/media-url'
import { scanComponents, resolveFfmpegPath, getDownloadStates, downloadCatalog, startDownload, cancelDownload, licenseNotes, invalidateComponentCache } from './components'
import { enqueueAnalysis, cancelAnalysis, resetAnalysis, isAnalysisActive } from './analysis'
import { enqueueTask, setTaskListener, setResourceSwitchHook, getTasks, cancelTask, clearFinishedTasks, cancelAllTasks, restoreTaskQueue, flushTaskQueue } from './tasks'
import { buildAiPack } from './ai-pack'
import { extractShotVideoFrames, extractStripFrames, repairLegacyShotVideos, repairNativeShotAudio, syncNativeAudioClips } from './shot-frames'
import { saveGeneratedDataUrl } from './generated-image'
import { integerDeviceZoom } from './display-scale'
import { makeTmpDir, tmpFile, sweepTmp } from './tmp'
import { appLog, appLogDir, appLogWrite, initAppLogger } from './logger'
import { writeFileAtomic } from './atomic-write'
import { createDbBackup, ensureAutoBackup, listDbBackups, validateBackupFile } from './db-backup'

function directoryIfExists(value: string | null | undefined): string | undefined {
  if (!value) return undefined
  try { return fs.statSync(value).isDirectory() ? value : undefined } catch { return undefined }
}

function parentDirectoryIfExists(value: string | null | undefined): string | undefined {
  if (!value) return undefined
  return directoryIfExists(path.dirname(value))
}

function lastExistingDirectory(values: string[] | null | undefined): string | undefined {
  for (const value of [...(values || [])].reverse()) {
    const dir = directoryIfExists(value)
    if (dir) return dir
  }
  return undefined
}

function decodeGeneratedImage(raw: string): { file: string } {
  const match = /^data:image\/([a-z0-9+.-]+);base64,(.+)$/i.exec(String(raw || ''))
  if (!match) throw new Error('图片数据格式无效')
  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase()
  if (!['png', 'jpg', 'webp'].includes(ext)) throw new Error('只支持 PNG/JPG/WebP')
  const buffer = Buffer.from(match[2], 'base64')
  if (buffer.length > 20 * 1024 * 1024) throw new Error('生成图片超过 20MB')
  const file = tmpFile(`generated-${Date.now()}-${crypto.randomUUID().slice(0, 6)}.${ext}`)
  writeFileAtomic(file, buffer)
  return { file }
}
import type { ImportResult, QueryReq, SettingsState, AnalysisEvent, IndividualInput, IndividualViewKind, IndividualEntityType, DbBackupEntry, DbBackupScope, DbBackupState } from '../shared/types'
import type { AiProjectCreateInput, AiProjectPatch, AiOutlineApplyInput, AiOutlineShotPatch, AiProjectCastInput, AiTimelineClipInput, AiTimelineClipPatch, AiTimelineMasterPatch, AiEditPatch, AgentProjectConfigPatch } from '../shared/ai'
import { aiFrameSize, castRefRel, normalizeRenderSettings, normalizeSubtitleStyle } from '../shared/ai'
import { renderMixdown } from './timeline-mix'
import { renderEdit } from './edit-render'
import { fetchKenneyCc0Sounds, fetchOpenCc0Tracks } from './sound-catalog'
import { platformResultKind } from '../shared/platform'
import type { AgentGoalStartInput, AgentQuestionAnswer, AgentSendInput } from '../shared/agent'
import { AgentRuntime } from './agent/runtime'
import { testProvider } from './agent/provider'
import { TOOLS as AGENT_TOOLS } from './agent/tools'
import { CapabilityManager } from './capabilities/manager'
import { PlatformManager } from './platforms'
import { TaskWorkspaceManager } from './task-workspace'
import { adoptShotVideoResult, approveShotPrompt, readStoryboardState } from './storyboard'
import { applyProjectConfigUpdate, ensureProjectConfigSynced, initializeProjectConfig, previewProjectConfigUpdate, syncAllProjectConfigs } from './project-config'
import { startOAuth, oauthStatus, clearOAuth } from './capabilities/oauth'
import { buildMediaRoutes, clearMediaRouteCliCache } from './agent/media-routes'
import { normalizeMediaChannels, normalizeMediaDefaults } from '../shared/media'


protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, stream: true, supportFetchAPI: true, bypassCSP: true } }
])

app.setName('梗素材')
const visualAuditRoot = process.env.GENGSucai_VISUAL_AUDIT_ROOT
if (visualAuditRoot) {
  const auditRoot = path.resolve(visualAuditRoot)
  const auditHome = path.join(auditRoot, 'home')
  const auditAppData = path.join(auditRoot, 'appData')
  const auditUserData = path.join(auditAppData, '梗素材')
  fs.mkdirSync(auditHome, { recursive: true })
  fs.mkdirSync(auditUserData, { recursive: true })
  app.setPath('appData', auditAppData)
  app.setPath('userData', auditUserData)
}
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
let wb: { root: string; db: LibraryDB; name: string } | null = null
let individualsDb: IndividualDB | null = null
let settings = loadSettings()
if (settings.compatibilityRender) app.disableHardwareAcceleration()

const capabilityManager = new CapabilityManager({
  getCapabilities: () => settings.capabilities,
  setCapabilities: next => {
    settings = { ...settings, capabilities: next }
    saveSettings(settings)
    win?.webContents.send('settings:changed', settings)
  },
  getLibrary: () => wb?.db || null,
  builtinTools: AGENT_TOOLS.map(tool => ({ name: tool.name, description: tool.description, permission: tool.permission })),
  onInstallRequest: request => win?.webContents.send('capabilities:install-request', request),
  onToolApprovalRequest: request => win?.webContents.send('capabilities:tool-approval-request', request)
})

capabilityManager.ensureBuiltinSkills()

const platformManager = new PlatformManager({
  getSettings: () => settings,
  getCapabilities: () => capabilityManager,
  getLibrary: () => wb ? { db: wb.db } : null
})

const taskWorkspaceManager = new TaskWorkspaceManager({ getSettings: () => settings })

function insideTaskWorkspace(filePath: string): boolean {
  try {
    const root = fs.realpathSync(taskWorkspaceManager.root())
    const target = fs.realpathSync(filePath)
    if (!target.startsWith(root + path.sep)) return false
    return /^ws-/.test(path.relative(root, target).split(path.sep)[0] || '')
  } catch {
    return false
  }
}

const agentRuntime = new AgentRuntime({
  getLibrary: () => lib,
  getWorkbench: () => wb,
  getIndividuals: () => individualsDb,
  getSettings: () => settings,
  updateSettings: (patch: Partial<SettingsState>) => {
    const next: SettingsState = { ...settings, ...patch }
    if (patch.render) next.render = normalizeRenderSettings({ ...settings.render, ...patch.render }, settings.render)
    if (patch.subtitle) next.subtitle = normalizeSubtitleStyle({ ...settings.subtitle, ...patch.subtitle })
    if (patch.storyboard) next.storyboard = normalizeStoryboardSettings({ ...settings.storyboard, ...patch.storyboard })
    settings = next
    saveSettings(settings)
    win?.webContents.send('settings:changed', settings)
    return settings
  },
  getCapabilities: () => capabilityManager,
  getPlatforms: () => platformManager,
  getTaskWorkspace: () => taskWorkspaceManager,
  onUiAction: action => win?.webContents.send('agent:ui-action', action),
  getSkillRoot: () => path.join(app.getPath('userData'), 'skills'),
  importFiles: files => importFilesInto(lib, files),
  importWorkbenchFiles: files => importFilesInto(wb, files),
  enqueueAnalysis: agentEnqueueAnalysis,
  onEvent: (projectId, event) => win?.webContents.send('agent:event', { projectId, ...event })
})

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
  if (visualAuditRoot) return path.join(path.resolve(visualAuditRoot), 'home')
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

function attachLibraryIndividuals(libraryRoot: string): void {
  const indRoot = path.join(libraryRoot, 'individuals')
  const legacyRoot = path.join(userRoot(), '个体库')
  const legacyDb = path.join(legacyRoot, 'individuals.db')
  const targetDb = path.join(indRoot, 'individuals.db')
  if (process.env.GENGSucai_TEST_HIDDEN !== '1' && !fs.existsSync(targetDb) && fs.existsSync(legacyDb)) {
    const marker = path.join(legacyRoot, 'migrated-to.json')
    let migrate = true
    try {
      if (fs.existsSync(marker)) {
        const info = JSON.parse(fs.readFileSync(marker, 'utf8'))
        if (info?.target && path.resolve(String(info.target)) !== path.resolve(indRoot)) migrate = false
      }
    } catch {}
    if (migrate) {
      try {
        copyTree(legacyRoot, indRoot)
        fs.writeFileSync(marker, JSON.stringify({
          target: indRoot,
          migratedAt: new Date().toISOString(),
          note: '旧全局个体库已迁入首个打开的素材库；原目录保留备份'
        }, null, 2), 'utf8')
      } catch {}
    }
  }
  const next = new IndividualDB(indRoot)
  if (individualsDb) {
    try { individualsDb.db.close() } catch {}
  }
  individualsDb = next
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

const EXT_KIND: Record<string, 'image' | 'text'> = {
  jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', gif: 'image', bmp: 'image',
  txt: 'text', md: 'text'
}
const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp',
  mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm', avi: 'video/x-msvideo',
  wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg',
  txt: 'text/plain', md: 'text/markdown'
}

const WORKSPACE_TEXT_EXT = new Set(['txt', 'md', 'markdown', 'json', 'csv', 'log', 'yaml', 'yml', 'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'vue', 'py', 'java', 'xml', 'ini', 'toml', 'sql', 'sh'])

const VIDEO_EXT = new Set(['mp4', 'webm', 'mov', 'mkv'])
const AUDIO_EXT = new Set(['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg'])

function workspaceKind(rel: string): 'image' | 'video' | 'audio' | 'text' | 'file' {
  const ext = path.extname(rel).slice(1).toLowerCase()
  const kind = EXT_KIND[ext]
  if (kind === 'image') return kind
  if (VIDEO_EXT.has(ext)) return 'video'
  if (AUDIO_EXT.has(ext)) return 'audio'
  if (WORKSPACE_TEXT_EXT.has(ext)) return 'text'
  return 'file'
}

const PROJECT_LIST_MAX = 600
const PROJECT_LIST_DEPTH = 3

function projectRootOf(projectId: number): string | null {
  if (!wb || !Number.isInteger(projectId) || projectId <= 0) return null
  if (!wb.db.db.prepare('SELECT id FROM ai_projects WHERE id = ?').get(projectId)) return null
  return path.join(wb.root, 'ai-projects', String(projectId))
}

function projectRelative(projectId: number, rel: string): { base: string; abs: string; rel: string } {
  const base = projectRootOf(projectId)
  if (!base) throw new Error('项目不存在')
  const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '')
  const abs = path.resolve(base, clean)
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new Error('路径不在项目区内')
  return { base, abs, rel: path.relative(base, abs).split(path.sep).join('/') }
}

function listProjectFiles(base: string, skipDir?: (rel: string) => boolean, skipFile?: (rel: string) => boolean): any[] {
  const out: any[] = []
  const walk = (dir: string, depth: number): void => {
    if (out.length >= PROJECT_LIST_MAX || depth > PROJECT_LIST_DEPTH) return
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (out.length >= PROJECT_LIST_MAX) return
      const abs = path.join(dir, entry.name)
      const rel = path.relative(base, abs).split(path.sep).join('/')
      if (entry.isDirectory()) {
        if (!skipDir?.(rel)) walk(abs, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      if (skipFile?.(rel)) continue
      let stat: fs.Stats
      try { stat = fs.statSync(abs) } catch { continue }
      const kind = workspaceKind(rel)
      out.push({
        path: rel,
        name: entry.name,
        bytes: stat.size,
        modifiedAt: new Date(stat.mtimeMs).toISOString(),
        kind,
        url: kind === 'image' || kind === 'video' || kind === 'audio' ? mediaUrl(abs) : null
      })
    }
  }
  walk(base, 0)
  return out
}


function thumbUrl(sha: string, root?: string | null): string | null {
  const base = root || lib?.root
  if (!base) return null
  const p = path.join(base, 'thumbs', sha.slice(0, 2), sha + '.jpg')
  return fs.existsSync(p) ? mediaUrl(p) : null
}

function insideLibrary(p: string): boolean {
  if (!lib) return false
  const root = path.resolve(lib.root)
  const target = path.resolve(p)
  return target === root || target.startsWith(root + path.sep)
}

function insideWorkbench(p: string): boolean {
  if (!wb) return false
  const root = path.resolve(wb.root)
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
    const thumb = abs + '.thumb.jpg'
    ref.url = fs.existsSync(thumb) ? mediaUrl(thumb) : fs.existsSync(abs) ? mediaUrl(abs) : null
  }
  if (record.voice?.relPath) {
    const abs = path.join(individualsDb.mediaRoot(), record.voice.relPath)
    record.voice.url = fs.existsSync(abs) ? mediaUrl(abs) : null
  }
  return record
}

function castVoiceOut(role: any): { url: string | null; relPath: string; durationMs: number | null; source: string } | null {
  if (!individualsDb || role?.kind === 'scene' || role?.individualId == null) return null
  const person = individualsDb.get(Number(role.individualId))
  const voice = person?.voice
  if (!voice) return null
  const abs = path.join(individualsDb.mediaRoot(), voice.relPath)
  return {
    url: fs.existsSync(abs) ? mediaUrl(abs) : null,
    relPath: voice.relPath,
    durationMs: voice.durationMs,
    source: voice.source
  }
}

function runFfmpegThumbnail(ffmpeg: string, source: string, dest: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-y', '-loglevel', 'error', '-i', source, '-vf', 'scale=1600:1600:force_original_aspect_ratio=decrease', '-frames:v', '1', '-q:v', '3', dest], { windowsHide: true })
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve() : reject(new Error('ffmpeg thumbnail failed')))
  })
}

const IMAGE_THUMB_SCRIPT = `param([string]$Source,[string]$Dest)
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile($Source)
try {
  $scale = [Math]::Min(1600.0 / $img.Width, 1600.0 / $img.Height)
  $tw = [int][Math]::Max(1, [Math]::Round($img.Width * $scale))
  $th = [int][Math]::Max(1, [Math]::Round($img.Height * $scale))
  $thumb = $img.GetThumbnailImage($tw, $th, $null, [IntPtr]::Zero)
  $thumb.Save($Dest, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  $thumb.Dispose()
} finally { $img.Dispose() }
`

function runWindowsThumbnail(source: string, dest: string): Promise<void> {
  if (process.platform !== 'win32') return Promise.reject(new Error('unsupported'))
  const scriptPath = path.join(app.getPath('userData'), 'image-thumb.ps1')
  try { fs.writeFileSync(scriptPath, IMAGE_THUMB_SCRIPT, 'utf8') } catch {}
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Source', source, '-Dest', dest], { windowsHide: true })
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve() : reject(new Error('powershell thumbnail failed')))
  })
}

async function ensureIndividualRefThumbs(id: number): Promise<void> {
  if (!individualsDb) return
  const person = individualsDb.get(id)
  if (!person) return
  const root = individualsDb.mediaRoot()
  const pending: { source: string; dest: string }[] = []
  for (const ref of person.refs) {
    const source = path.join(root, ref.relPath)
    if (!fs.existsSync(source)) continue
    const dest = source + '.thumb.jpg'
    if (fs.existsSync(dest)) continue
    const image = nativeImage.createFromPath(source)
    if (!image.isEmpty()) {
      const size = image.getSize()
      if (size.width <= 4096 && size.height <= 4096) continue
    }
    pending.push({ source, dest })
  }
  if (!pending.length) return
  let ffmpeg = ''
  try { ffmpeg = await resolveFfmpegPath(settings) } catch { ffmpeg = '' }
  for (const item of pending) {
    if (ffmpeg) {
      try { await runFfmpegThumbnail(ffmpeg, item.source, item.dest) } catch {}
    }
    if (!fs.existsSync(item.dest) || fs.statSync(item.dest).size === 0) {
      try { fs.rmSync(item.dest, { force: true }) } catch {}
      try { await runWindowsThumbnail(item.source, item.dest) } catch {}
    }
  }
}

const IND_IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'])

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
  let name = path.basename(file, path.extname(file)).trim()
  if (!name || /^\d+$/.test(name) || /^[0-9a-f]{16,}$/i.test(name)) name = path.basename(path.dirname(file)).trim()
  if (/^[0-9a-f]{16,}$/i.test(name)) name = ''
  return name.slice(0, 40) || '新建个体'
}

async function importIndividualImages(targetId: number | null, files: string[], forcedType?: IndividualEntityType) {
  if (!individualsDb) return null
  const images = expandIndividualImages(files)
  if (!images.length) throw new Error('没有可用的图片')
  let person = targetId != null ? individualsDb.get(targetId) : null
  if (targetId != null && !person) throw new Error('个体不存在')
  const created = !person
  if (!person) {
    const autoName = deriveIndividualName(images)
    person = individualsDb.create({
      name: forcedType === 'prop' && autoName === '新建个体' ? '新建道具' : autoName,
      alias: '', entityType: forcedType || 'other',
      description: '', traits: [], rights: ''
    } as IndividualInput)
  }
  const refs = individualsDb.importRefs(person.id, images)
  await ensureIndividualRefThumbs(person.id)
  return { record: individualOut(individualsDb.get(person.id)), created, refs, imported: images.length }
}

function libraryInfo() {
  return lib ? { path: lib.root, name: lib.name, count: lib.db.count() } : null
}

function emitAnalysis(ev: AnalysisEvent): void {
  win?.webContents.send('analysis:event', ev)
}

function aiSourcesWithUrls() {
  const seen = new Set<string>()
  const out: any[] = []
  const push = (source: any, root: string, origin: 'material' | 'workbench') => {
    if (source.sha256 && seen.has(source.sha256)) return
    if (source.sha256) seen.add(source.sha256)
    const abs = path.join(root, source.relPath)
    source.url = fs.existsSync(abs) ? mediaUrl(abs) : null
    source.thumbUrl = source.sha256 ? thumbUrl(source.sha256, root) : null
    source.origin = origin
    out.push(source)
  }
  if (lib) for (const source of lib.db.aiSourceCandidates()) push(source, lib.root, 'material')
  if (wb) for (const source of wb.db.aiSourceCandidates()) push(source, wb.root, 'workbench')
  return out
}

async function workbenchAssetIds(assetIds: number[], origins?: ('material' | 'workbench')[]): Promise<number[]> {
  if (!wb) throw new Error('AI 工作台未就绪')
  const ids = Array.isArray(assetIds) ? assetIds : []
  const out: number[] = []
  for (let i = 0; i < ids.length; i++) {
    const id = Number(ids[i])
    const origin = origins?.[i] || (wb.db.detail(id) ? 'workbench' : 'material')
    if (origin === 'workbench') { out.push(id); continue }
    if (!lib) throw new Error('素材库未打开，无法复制所选素材')
    const abs = lib.db.assetAbsPath(id)
    if (!abs || !fs.existsSync(abs)) throw new Error(`素材 ${id} 文件不存在`)
    const imported = await importFilesInto(wb, [abs])
    const wbId = imported.ids[0] || 0
    if (!wbId) throw new Error(imported.failed[0]?.reason || `素材 ${id} 复制失败`)
    out.push(wbId)
  }
  return out
}

function aiBundleWithUrls(id: number) {
  if (!wb) return null
  const bundle = wb.db.getAiProjectBundle(id)
  if (!bundle) return null
  for (const asset of bundle.assets) {
    const abs = asset.relPath ? path.join(wb.root, asset.relPath) : ''
    asset.url = abs && fs.existsSync(abs) ? mediaUrl(abs) : null
    asset.thumbUrl = asset.sha256 ? thumbUrl(asset.sha256, wb?.root) : null
  }
  return bundle
}

function aiOutlineWithUrls(id: number) {
  if (!wb) return null
  const bundle = wb.db.getAiOutlineBundle(id)
  if (!bundle) return null
  for (const asset of bundle.assets) {
    const abs = asset.relPath ? path.join(wb.root, asset.relPath) : ''
    asset.url = abs && fs.existsSync(abs) ? mediaUrl(abs) : null
    asset.thumbUrl = asset.sha256 ? thumbUrl(asset.sha256, wb?.root) : null
  }
  const relUrl = (rel: string | null): string | null => {
    if (!rel) return null
    const abs = path.join(wb.root, rel)
    return fs.existsSync(abs) ? mediaUrl(abs) : null
  }
  for (const shot of bundle.shots) {
    shot.firstUrl = relUrl(shot.firstRel)
    shot.lastUrl = relUrl(shot.lastRel)
    for (const frame of shot.keyframes) frame.url = relUrl(frame.rel)
  }
  for (const role of bundle.cast) {
    role.refs = (role.refs || []).map(ref => {
      const relPath = castRefRel(ref)
      let sheet = typeof ref === 'string' || ref.sheet == null ? null : ref.sheet === true
      if (sheet == null && role.kind === 'role' && relPath) {
        const abs = path.join(wb.root, relPath)
        const size = fs.existsSync(abs) ? nativeImage.createFromPath(abs).getSize() : { width: 0, height: 0 }
        sheet = Boolean(size.width && size.height && size.width / size.height >= 0.95)
      }
      return {
        relPath,
        url: relUrl(relPath),
        view: typeof ref === 'string' ? null : ref.view ?? null,
        sheet: sheet === true
      }
    })
    role.voiceUrl = relUrl(role.voiceRel || null)
  }
  return bundle
}

function openWorkbenchAt(root: string): void {
  fs.mkdirSync(root, { recursive: true })
  for (const sub of ['assets', 'thumbs', 'backup']) fs.mkdirSync(path.join(root, sub), { recursive: true })
  const libFile = path.join(root, 'library.json')
  if (!fs.existsSync(libFile)) {
    writeFileAtomic(libFile, JSON.stringify({ name: 'AI工作台', mode: 'copy', created_at: new Date().toISOString(), schema: 1 }, null, 2))
  }
  wb = { root, db: new LibraryDB(root, readDictionary(dictionaryPath())), name: 'AI工作台' }
  try { syncAllProjectConfigs(wb.db, settings, capabilityManager.list()) } catch {}
}

function sweepProjectFiles(): void {
  if (!wb) return
  try {
    const days = Number(settings.taskWorkspace?.retentionDays) || 7
    const result = wb.db.sweepProjectFiles(days)
    if (result.removed > 0) win?.webContents.send('maintenance:project-files', result)
  } catch {}
}

function migrateWorkbenchFrom(oldRoot: string): void {
  if (!wb || !fs.existsSync(path.join(oldRoot, 'library.db'))) return
  if ((wb.db.db.prepare('SELECT COUNT(*) AS n FROM ai_projects').get() as { n: number }).n > 0) return
  const old = new LibraryDB(oldRoot, readDictionary(dictionaryPath()))
  try {
    if ((old.db.prepare('SELECT COUNT(*) AS n FROM ai_projects').get() as { n: number }).n === 0) return
    const tables = ['ai_series', 'ai_projects', 'ai_outline_nodes', 'ai_outline_shots', 'ai_project_cast', 'ai_project_assets', 'ai_shot_audio_tracks', 'ai_shot_results', 'ai_timeline_clips', 'ai_timeline_state', 'ai_edit_docs', 'ai_project_history', 'ai_review_runs', 'ai_review_decisions', 'sound_assets', 'ai_agent_sessions', 'ai_agent_turns', 'ai_agent_events', 'ai_agent_artifacts', 'ai_agent_undo', 'ai_agent_summaries', 'tool_approvals', 'platform_tasks']
    for (const table of tables) {
      let rows: any[] = []
      try { rows = old.db.prepare(`SELECT * FROM ${table}`).all() as any[] } catch { continue }
      if (!rows.length) continue
      const cols = (wb.db.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(c => c.name)
      const keys = Object.keys(rows[0]).filter(k => cols.includes(k))
      const insert = wb.db.db.prepare(`INSERT OR IGNORE INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`)
      for (const row of rows) insert.run(...keys.map(k => row[k]))
    }
    const copyRel = (rel: string | null | undefined) => {
      if (!rel) return
      const src = path.join(oldRoot, rel)
      const dst = path.join(wb!.root, rel)
      if (!fs.existsSync(src) || fs.existsSync(dst)) return
      fs.mkdirSync(path.dirname(dst), { recursive: true })
      try { fs.copyFileSync(src, dst) } catch {}
    }
    try { if (fs.existsSync(path.join(oldRoot, 'ai-projects'))) copyTree(path.join(oldRoot, 'ai-projects'), path.join(wb.root, 'ai-projects')) } catch {}
    try { if (fs.existsSync(path.join(oldRoot, 'sounds'))) copyTree(path.join(oldRoot, 'sounds'), path.join(wb.root, 'sounds')) } catch {}
    const rels = new Set<string>()
    for (const row of wb.db.db.prepare('SELECT rel_path FROM ai_shot_results').all() as { rel_path: string }[]) rels.add(row.rel_path)
    for (const row of wb.db.db.prepare('SELECT rel_path FROM sound_assets').all() as { rel_path: string }[]) rels.add(row.rel_path)
    for (const row of wb.db.db.prepare('SELECT source_rel_path FROM ai_timeline_clips').all() as { source_rel_path: string }[]) if (row.source_rel_path) rels.add(row.source_rel_path)
    for (const row of wb.db.db.prepare('SELECT source_rel_path FROM ai_project_assets').all() as { source_rel_path: string | null }[]) if (row.source_rel_path) rels.add(row.source_rel_path)
    for (const row of wb.db.db.prepare('SELECT first_rel, last_rel FROM ai_outline_shots').all() as any[]) { rels.add(row.first_rel); rels.add(row.last_rel) }
    for (const row of wb.db.db.prepare('SELECT rel_path FROM ai_shot_audio_tracks').all() as { rel_path: string }[]) rels.add(row.rel_path)
    for (const row of wb.db.db.prepare('SELECT refs_json, voice_rel FROM ai_project_cast').all() as any[]) {
      try {
        for (const r of JSON.parse(row.refs_json || '[]')) {
          const rel = typeof r === 'string' ? r : String(r?.relPath || '')
          if (rel) rels.add(rel)
        }
      } catch {}
      if (row.voice_rel) rels.add(row.voice_rel)
    }
    for (const rel of rels) copyRel(rel)
    const assetRows = old.db.prepare('SELECT * FROM assets').all() as any[]
    const cols = (wb.db.db.prepare('PRAGMA table_info(assets)').all() as { name: string }[]).map(c => c.name)
    const insert = wb.db.db.prepare(`INSERT OR IGNORE INTO assets(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`)
    for (const row of assetRows) {
      if (!rels.has(row.rel_path)) continue
      insert.run(...cols.map(k => row[k]))
      if (row.sha256) {
        const t = path.join('thumbs', String(row.sha256).slice(0, 2), row.sha256 + '.jpg')
        copyRel(t)
      }
    }
  } finally {
    try { old.close() } catch {}
  }
}

function openLibraryAt(root: string): void {
  const dict = readDictionary(dictionaryPath())
  fs.mkdirSync(path.join(root, 'assets'), { recursive: true })
  fs.mkdirSync(path.join(root, 'thumbs'), { recursive: true })
  fs.mkdirSync(path.join(root, 'backup'), { recursive: true })
  const libFile = path.join(root, 'library.json')
  const libName = path.basename(root)
  let meta: any = null
  if (!fs.existsSync(libFile)) {
    meta = { name: libName, mode: 'copy', created_at: new Date().toISOString(), schema: 1 }
    writeFileAtomic(libFile, JSON.stringify(meta, null, 2))
  } else {
    try {
      meta = JSON.parse(fs.readFileSync(libFile, 'utf8'))
      if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('library.json 不是对象')
    } catch (error) {
      try {
        const backup = `${libFile}.corrupt-${Date.now()}.bak`
        fs.copyFileSync(libFile, backup)
        console.error(`[library] library.json 无法解析，已备份到 ${backup}`, error)
      } catch {}
      meta = { name: libName, mode: 'copy', created_at: new Date().toISOString(), schema: 1 }
      writeFileAtomic(libFile, JSON.stringify(meta, null, 2))
    }
    if (meta.name !== libName) {
      meta.name = libName
      writeFileAtomic(libFile, JSON.stringify(meta, null, 2))
    }
  }
  const nextDb = new LibraryDB(root, dict)
  try {
    attachLibraryIndividuals(root)
  } catch (error) {
    try { nextDb.close() } catch {}
    throw error
  }
  resetAnalysis()
  if (lib) { try { lib.db.close() } catch {} }
  lib = { root, db: nextDb, name: libName }
  lib.db.db.prepare("UPDATE assets SET ai_summary = note, ai_summary_model = '历史备注', ai_summary_at = ? WHERE note IS NOT NULL AND note <> '' AND (ai_summary IS NULL OR ai_summary = '')")
    .run(new Date().toISOString())
  lib.db.db.prepare("UPDATE analysis_runs SET status = 'failed', stage = '中断', error = '上次分析被中断', finished_at = ? WHERE status IN ('running', 'pending')")
    .run(new Date().toISOString())
  settings = updateSetting('lastLibrary', root)
  win?.webContents.send('library:changed', libraryInfo())
}

let dbBackupBusy = false
let autoDbBackupTimer: NodeJS.Timeout | null = null

function dbBackupTargets(): Array<{ scope: DbBackupScope; label: string; root: string; db: LibraryDB }> {
  const rows: Array<{ scope: DbBackupScope; label: string; root: string; db: LibraryDB }> = []
  if (lib) rows.push({ scope: 'library', label: '素材库', root: lib.root, db: lib.db })
  if (wb) rows.push({ scope: 'workbench', label: 'AI 工作台', root: wb.root, db: wb.db })
  return rows
}

function dbBackupState(): DbBackupState {
  const items: DbBackupEntry[] = []
  for (const target of dbBackupTargets()) {
    for (const item of listDbBackups(target.root)) {
      items.push({ name: item.name, scope: target.scope, scopeLabel: target.label, kind: item.kind, size: item.size, mtime: item.mtime })
    }
  }
  items.sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name))
  return { items }
}

function findDbBackup(scope: DbBackupScope, name: string): { target: { scope: DbBackupScope; label: string; root: string; db: LibraryDB }; item: { name: string; file: string; kind: string; size: number; mtime: number } } | null {
  const target = dbBackupTargets().find(row => row.scope === scope)
  if (!target) return null
  const item = listDbBackups(target.root).find(entry => entry.name === name)
  return item ? { target, item } : null
}

function ensureAutoDbBackups(): void {
  for (const target of dbBackupTargets()) {
    ensureAutoBackup(target.db.db, target.root, target.scope)
  }
}

function scheduleAutoDbBackups(): void {
  if (autoDbBackupTimer) return
  autoDbBackupTimer = setTimeout(() => {
    autoDbBackupTimer = null
    ensureAutoDbBackups()
  }, 3000)
  autoDbBackupTimer.unref?.()
}

function createManualDbBackups(): DbBackupState {
  if (dbBackupBusy) throw new Error('备份或恢复正在进行，请稍候')
  dbBackupBusy = true
  try {
    let created = 0
    for (const target of dbBackupTargets()) {
      try {
        createDbBackup(target.db.db, target.root, 'manual', target.scope)
        created += 1
      } catch (error: any) {
        appLog('error', 'db', '手动数据库备份失败', { scope: target.scope, error: String(error?.message || error) })
      }
    }
    if (!created) throw new Error('当前没有可备份的数据库')
    return dbBackupState()
  } finally {
    dbBackupBusy = false
  }
}

function restoreDbBackup(scope: DbBackupScope, name: string): DbBackupState {
  if (dbBackupBusy) throw new Error('备份或恢复正在进行，请稍候')
  const found = findDbBackup(scope, name)
  if (!found) throw new Error('备份文件不存在或已被清理')
  if (getTasks().some(task => task.status === 'running' || task.status === 'queued')) {
    throw new Error('有任务正在运行或排队，请等待完成或取消后再恢复')
  }
  if (agentRuntime.hasActiveTurns()) throw new Error('Agent 正在执行，请先停止本轮后再恢复')
  const root = found.target.root
  const live = scope === 'library' ? lib : wb
  if (!live || path.resolve(live.root) !== path.resolve(root)) throw new Error(`${found.target.label}当前未打开，无法恢复`)
  dbBackupBusy = true
  const targetDb = path.join(root, 'library.db')
  let temp = ''
  try {
    temp = path.join(root, `.restore-${process.pid}-${Date.now()}.tmp.db`)
    try { fs.rmSync(temp, { force: true }) } catch {}
    fs.copyFileSync(found.item.file, temp)
    if (!validateBackupFile(temp)) throw new Error('备份文件校验失败，未执行恢复')
    agentRuntime.reset()
    createDbBackup(live.db.db, root, 'pre-restore', scope)
    live.db.close()
    for (const suffix of ['-wal', '-shm']) {
      try { fs.rmSync(targetDb + suffix, { force: true }) } catch {}
    }
    try {
      fs.renameSync(temp, targetDb)
    } catch {
      fs.copyFileSync(temp, targetDb)
      try { fs.rmSync(temp, { force: true }) } catch {}
    }
    temp = ''
    if (scope === 'library') openLibraryAt(root)
    else openWorkbenchAt(root)
    appLog('info', 'db', '已从备份恢复数据库', { scope, name })
    return dbBackupState()
  } catch (error: any) {
    appLog('error', 'db', '恢复数据库备份失败', { scope, name, error: String(error?.message || error) })
    throw error
  } finally {
    if (temp) { try { fs.rmSync(temp, { force: true }) } catch {} }
    dbBackupBusy = false
  }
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
type WindowSnapshot = { x?: number; y?: number; width: number; height: number; maximized: boolean }

function windowStateFile(): string {
  return path.join(app.getPath('userData'), 'window-state.json')
}

function defaultWindowBounds(): WindowSnapshot {
  const area = screen.getPrimaryDisplay().workArea
  const width = Math.max(Math.min(1100, area.width), Math.min(2400, Math.round(area.width * 0.82)))
  const height = Math.max(Math.min(720, area.height), Math.min(1500, Math.round(area.height * 0.86)))
  return {
    width,
    height,
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) / 2),
    maximized: false
  }
}

function loadWindowSnapshot(): WindowSnapshot | null {
  if (TEST_HIDDEN) return null
  try {
    const raw = JSON.parse(fs.readFileSync(windowStateFile(), 'utf8'))
    if (!raw || !Number.isFinite(raw.width) || !Number.isFinite(raw.height)) return null
    const area = screen.getPrimaryDisplay().workArea
    const width = Math.max(Math.min(1100, area.width), Math.min(area.width, Math.round(raw.width)))
    const height = Math.max(Math.min(720, area.height), Math.min(area.height, Math.round(raw.height)))
    const x = Number.isFinite(raw.x) ? Math.round(raw.x) : area.x + Math.round((area.width - width) / 2)
    const y = Number.isFinite(raw.y) ? Math.round(raw.y) : area.y + Math.round((area.height - height) / 2)
    const display = screen.getDisplayMatching({ x, y, width, height })
    const visibleX = Math.max(0, Math.min(x + width, display.workArea.x + display.workArea.width) - Math.max(x, display.workArea.x))
    const visibleY = Math.max(0, Math.min(y + height, display.workArea.y + display.workArea.height) - Math.max(y, display.workArea.y))
    if (visibleX < 160 || visibleY < 100) return null
    return { x, y, width, height, maximized: raw.maximized === true }
  } catch {
    return null
  }
}

function saveWindowSnapshot(): void {
  if (TEST_HIDDEN || !win || win.isDestroyed()) return
  const bounds = win.isMaximized() ? win.getNormalBounds() : win.getBounds()
  try {
    writeFileAtomic(windowStateFile(), JSON.stringify({ ...bounds, maximized: win.isMaximized() }))
  } catch {}
}

function displayZoomFactor(): number {
  if (!win || win.isDestroyed()) return 1
  return integerDeviceZoom(screen.getDisplayMatching(win.getBounds()).scaleFactor || 1)
}

let appliedZoom = 0
function applyDisplayZoom(): void {
  if (TEST_HIDDEN || !win || win.isDestroyed()) return
  const next = displayZoomFactor()
  if (Math.abs(next - appliedZoom) < 0.001) return
  appliedZoom = next
  win.webContents.setZoomFactor(next)
}

let displayHooksBound = false
let windowSaveTimer: NodeJS.Timeout | undefined
function scheduleWindowSave(): void {
  if (TEST_HIDDEN) return
  clearTimeout(windowSaveTimer)
  windowSaveTimer = setTimeout(() => { saveWindowSnapshot(); applyDisplayZoom() }, 250)
}

function createWindow(): void {
  appliedZoom = 0
  const saved = loadWindowSnapshot()
  const testBounds = { width: 1440, height: 1000, maximized: false }
  const bounds = saved || (TEST_HIDDEN ? testBounds : defaultWindowBounds())
  const display = TEST_HIDDEN ? screen.getPrimaryDisplay() : screen.getDisplayMatching(bounds as Electron.Rectangle)
  win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: Math.min(1100, display.workAreaSize.width),
    minHeight: Math.min(720, display.workAreaSize.height),
    show: false,
    skipTaskbar: TEST_HIDDEN,
    focusable: !TEST_HIDDEN,
    frame: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0D0E10' : '#F3F5F7',
    icon: fs.existsSync(iconPath()) ? iconPath() : undefined,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      zoomFactor: 1
    }
  })
  win.once('ready-to-show', () => {
    if (TEST_HIDDEN) return
    applyDisplayZoom()
    if (saved?.maximized) win?.maximize()
    win?.show()
  })
  win.webContents.on('did-finish-load', applyDisplayZoom)
  win.webContents.on('render-process-gone', (_event, details) => {
    appLog('error', 'renderer', '渲染进程异常退出', { reason: details.reason, exitCode: details.exitCode })
  })
  win.webContents.on('preload-error', (_event, preloadPath, error) => {
    appLog('error', 'renderer', 'preload 脚本执行失败', {
      preloadPath,
      message: error?.message,
      stack: String(error?.stack || '').slice(0, 3000)
    })
  })
  win.webContents.on('did-fail-load', (_event, code, description, validatedURL, isMainFrame) => {
    if (!isMainFrame || code === -3) return
    appLog('error', 'renderer', '页面加载失败', { code, description, url: validatedURL })
  })
  win.webContents.on('unresponsive', () => appLog('warn', 'renderer', '渲染进程无响应'))
  win.webContents.on('responsive', () => appLog('info', 'renderer', '渲染进程恢复响应'))
  win.on('resize', scheduleWindowSave)
  win.on('move', scheduleWindowSave)
  win.on('maximize', () => { win?.webContents.send('window:state', { maximized: true }); scheduleWindowSave() })
  win.on('unmaximize', () => { win?.webContents.send('window:state', { maximized: false }); scheduleWindowSave() })
  if (!displayHooksBound) {
    displayHooksBound = true
    screen.on('display-metrics-changed', applyDisplayZoom)
    screen.on('display-added', applyDisplayZoom)
    screen.on('display-removed', applyDisplayZoom)
  }
  win.on('close', (e) => {
    saveWindowSnapshot()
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

async function importFilesInto(target: { root: string; db: LibraryDB } | null, files: string[]): Promise<ImportResult & { ids: number[]; created: number[] }> {
  const out: ImportResult & { ids: number[]; created: number[] } = { imported: 0, duplicated: 0, failed: [], ids: [], created: [] }
  if (!target) return out
  for (const file of files) {
    try {
      const ext = path.extname(file).slice(1).toLowerCase()
      const kind = EXT_KIND[ext]
      if (!kind) { out.failed.push({ file, reason: '不支持的类型' }); continue }
      const stat = fs.statSync(file)
      if (!stat.isFile()) { out.failed.push({ file, reason: '不是文件' }); continue }
      const sha = await hashFile(file)
      const reused = target.db.findBySha(sha)
      if (reused) { out.duplicated++; out.ids.push(Number(reused.id)); continue }
      const dir = path.join(target.root, 'assets', sha.slice(0, 2))
      fs.mkdirSync(dir, { recursive: true })
      const dest = path.join(dir, sha + '.' + ext)
      const tmp = path.join(target.root, '.import-' + sha)
      fs.copyFileSync(file, tmp)
      fs.renameSync(tmp, dest)
      const rel = path.relative(target.root, dest).split(path.sep).join('/')
      let width: number | null = null
      let height: number | null = null
      if (kind === 'image') {
        const info = processImage(dest, sha, path.join(target.root, 'thumbs'))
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
      const id = target.db.insertAsset({
        sha256: sha, relPath: rel, originalName: path.basename(file), kind,
        mime: MIME[ext] || 'application/octet-stream', bytes: stat.size,
        width, height, resolution: resolutionLabel(width, height),
        aspectRatio: guessAspect(width, height), title, note: null
      })
      if (kind === 'text' && text) target.db.insertLine(id, text, null, null)
      out.imported++
      out.ids.push(id)
      out.created.push(id)
    } catch (err: any) {
      out.failed.push({ file, reason: err?.message || '导入失败' })
    }
  }
  if (lib && target && path.resolve(target.root) === path.resolve(lib.root)) win?.webContents.send('library:changed', libraryInfo())
  return out
}

function importFilesIntoLibrary(files: string[]) { return importFilesInto(lib, files) }

function agentEnqueueAnalysis(assetIds: number[], force = false): number {
  if (!lib) throw new Error('素材库未打开')
  if (process.env.GENGSucai_AGENT_FAKE === '1' || process.env.E2E_AGENT_FAKE === '1') return assetIds.length
  let queued = 0
  for (const assetId of assetIds) {
    if (enqueueAnalysis({ root: lib.root, db: lib.db, name: lib.name }, assetId, settings, emitAnalysis, force, 'interactive')) queued += 1
  }
  return queued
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
    const theme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
    win?.webContents.send('theme:changed', theme)
    return { theme }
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

  ipcMain.handle('individuals:list', () => (individualsDb ? individualsDb.list().map(r => individualOut(r)) : []))
  ipcMain.handle('individuals:storage', () => individualsDb ? { name: '个体/道具', path: individualsDb.root } : null)
  ipcMain.handle('individuals:get', async (_e, id: number) => {
    if (!individualsDb) return null
    await ensureIndividualRefThumbs(id)
    return individualOut(individualsDb.get(id))
  })

  ipcMain.handle('individuals:copy-path', (_e, id: number) => {
    if (!individualsDb) return false
    const person = individualsDb.get(id)
    if (!person) return false
    const ref = person.refs.find(item => item.primary) || person.refs[0]
    const view = person.views.find(item => item.kind === 'front') || person.views[0]
    const rel = ref?.relPath || view?.relPath || null
    clipboard.writeText(rel ? path.join(individualsDb.mediaRoot(), rel) : individualsDb.mediaRoot())
    return true
  })
  ipcMain.handle('individuals:reveal', (_e, id: number) => {
    if (!individualsDb) return false
    const person = individualsDb.get(id)
    if (!person) return false
    const ref = person.refs.find(item => item.primary) || person.refs[0]
    const view = person.views.find(item => item.kind === 'front') || person.views[0]
    const rel = ref?.relPath || view?.relPath || null
    const target = rel ? path.join(individualsDb.mediaRoot(), rel) : individualsDb.mediaRoot()
    if (fs.existsSync(target)) shell.showItemInFolder(target)
    else void shell.openPath(individualsDb.mediaRoot())
    return true
  })
  ipcMain.handle('individuals:create', (_e, input: IndividualInput) => individualOut(individualsDb?.create(input) || null))
  ipcMain.handle('individuals:update', (_e, id: number, patch: Partial<IndividualInput>) => individualOut(individualsDb?.update(id, patch) || null))
  ipcMain.handle('individuals:voice-import', async (_e, id: number) => {
    if (!individualsDb || !win) return null
    const res = await dialog.showOpenDialog(win, {
      title: '选择角色音色参考',
      properties: ['openFile'],
      filters: [{ name: '音频', extensions: ['wav', 'mp3', 'm4a', 'flac', 'ogg', 'opus'] }]
    })
    if (res.canceled || !res.filePaths[0]) return null
    return individualOut(individualsDb.setVoice(id, res.filePaths[0], { source: 'manual' }))
  })
  ipcMain.handle('individuals:voice-clear', (_e, id: number) => individualOut(individualsDb?.clearVoice(id) || null))
  ipcMain.handle('individuals:delete', (_e, id: number) => { individualsDb?.delete(id); return true })
  ipcMain.handle('individuals:import-view', async (_e, id: number, kind: IndividualViewKind) => {
    if (!individualsDb || !win) return null
    const res = await dialog.showOpenDialog(win, { title: '导入四视图', properties: ['openFile'], filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] })
    if (res.canceled || !res.filePaths[0]) return null
    const source = res.filePaths[0]
    individualsDb.importView(id, kind, source)
    return individualOut(individualsDb.get(id))
  })
  ipcMain.handle('individuals:delete-view', (_e, id: number, kind: IndividualViewKind) => individualOut(individualsDb?.deleteView(id, kind) || null))
  ipcMain.handle('individuals:save-generated-view', async (_e, input: { image: string; individualId: number; slot: IndividualViewKind; title?: string; replace?: boolean }) => {
    if (!individualsDb) throw new Error('个体库未打开')
    const person = individualsDb.get(Number(input.individualId))
    if (!person) throw new Error('个体不存在')
    const slot = String(input.slot || '') as IndividualViewKind
    if (!['head', 'front', 'back', 'side'].includes(slot)) throw new Error('无效视图槽')
    if (!input.replace && person.views.some(view => view.kind === slot)) throw new Error('该视图槽已有图片，请确认替换')
    const decoded = decodeGeneratedImage(input.image)
    try {
      individualsDb.importView(person.id, slot, decoded.file, { source: 'generated' })
      return individualOut(individualsDb.get(person.id))
    } finally {
      fs.rmSync(decoded.file, { force: true })
    }
  })
  ipcMain.handle('individuals:save-generated-ref', async (_e, input: { image: string; individualId: number }) => {
    if (!individualsDb) throw new Error('个体库未打开')
    const person = individualsDb.get(Number(input.individualId))
    if (!person) throw new Error('个体不存在')
    const decoded = decodeGeneratedImage(input.image)
    try {
      const count = individualsDb.importRefs(person.id, [decoded.file])
      await ensureIndividualRefThumbs(person.id)
      return { count, record: individualOut(individualsDb.get(person.id)) }
    } finally {
      fs.rmSync(decoded.file, { force: true })
    }
  })
  ipcMain.handle('individuals:set-primary-ref', (_e, id: number, refId: number) => individualOut(individualsDb?.setPrimaryRef(id, refId) || null))
  ipcMain.handle('individuals:delete-ref', (_e, id: number, refId: number) => individualOut(individualsDb?.deleteRef(id, refId) || null))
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
    await ensureIndividualRefThumbs(id)
    return { count, record: individualOut(individualsDb.get(id)) }
  })
  ipcMain.handle('generation:status', (_e, force = false) => comfyStatus(settings, !!force))
  ipcMain.handle('generation:pick-dir', async () => {
    if (!win) return null
    const runtime = comfyRuntimePaths(settings)
    const res = await dialog.showOpenDialog(win, {
      title: '更改 ComfyUI 目录（含 main.py）',
      properties: ['openDirectory'],
      defaultPath: directoryIfExists(settings.comfyDir) || directoryIfExists(runtime.dir)
    })
    if (res.canceled || !res.filePaths[0]) return null
    if (!fs.existsSync(path.join(res.filePaths[0], 'main.py'))) throw new Error('所选目录没有 main.py，请选择 ComfyUI 根目录')
    settings = { ...settings, comfyDir: res.filePaths[0] }
    saveSettings(settings)
    win.webContents.send('settings:changed', settings)
    return comfyStatus(settings, true)
  })
  ipcMain.handle('generation:pick-python', async () => {
    if (!win) return null
    const runtime = comfyRuntimePaths(settings)
    const res = await dialog.showOpenDialog(win, {
      title: '更改 Python 可执行文件',
      properties: ['openFile'],
      filters: [{ name: 'Python', extensions: ['exe'] }],
      defaultPath: parentDirectoryIfExists(settings.comfyPython) || parentDirectoryIfExists(runtime.python)
    })
    if (res.canceled || !res.filePaths[0]) return null
    settings = { ...settings, comfyPython: res.filePaths[0] }
    saveSettings(settings)
    win.webContents.send('settings:changed', settings)
    return comfyStatus(settings, true)
  })
  ipcMain.handle('generation:qwen-pick', async () => {
    if (!win) return null
    const registry = qwenRegistry(settings)
    const res = await dialog.showOpenDialog(win, {
      title: '更改 Qwen-Image 2.1 模型目录',
      properties: ['openDirectory'],
      defaultPath: directoryIfExists(settings.qwenModelDir) || directoryIfExists(registry.dir)
    })
    if (res.canceled || !res.filePaths.length) return null
    settings = { ...settings, qwenModelDir: res.filePaths[0] }
    saveSettings(settings)
    win.webContents.send('settings:changed', settings)
    return qwenRegistry(settings)
  })
  ipcMain.handle('individuals:import', async (_e, id: number | null, files: string[], forcedType?: IndividualEntityType) => {
    if (!individualsDb || !win) return null
    const forced = forcedType && ['person', 'animal', 'virtual', 'mascot', 'prop', 'other'].includes(forcedType) ? forcedType : undefined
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
    return importIndividualImages(id, paths, forced)
  })

  ipcMain.handle('ai:projects', () => wb ? wb.db.listAiProjects() : [])
  ipcMain.handle('ai:sources', () => aiSourcesWithUrls())
  ipcMain.handle('ai:create', async (_e, input: AiProjectCreateInput) => {
    if (!wb) throw new Error('AI 工作台未就绪')
    const assetIds = await workbenchAssetIds(input.assetIds, input.assetOrigins)
    const id = wb.db.createAiProject({ ...input, assetIds })
    try { initializeProjectConfig(wb.db, id, settings, capabilityManager.list()) } catch {}
    return aiBundleWithUrls(id)
  })
  ipcMain.handle('ai:get', (_e, id: number) => aiBundleWithUrls(id))
  ipcMain.handle('ai:outline', (_e, id: number) => aiOutlineWithUrls(id))
  ipcMain.handle('ai:shot-results-delete', (_e, projectId: number, ids: number[]) => {
    if (!wb) return 0
    return wb.db.deleteShotResults(projectId, Array.isArray(ids) ? ids : [])
  })
  ipcMain.handle('ai:shot-result-counts', (_e, projectId: number) => {
    if (!wb) return {}
    const counts: Record<string, number> = {}
    for (const row of wb.db.shotResultCounts(projectId)) counts[String(row.outlineId)] = row.count
    return counts
  })
  ipcMain.handle('ai:shot-results', (_e, projectId: number, outlineId: number) => {
    if (!wb) return []
    return wb.db.shotResults(projectId, outlineId).map(row => ({
      id: row.id,
      projectId: row.project_id,
      outlineId: row.outline_id,
      platform: row.platform,
      taskId: row.task_id,
      kind: row.kind,
      relPath: row.rel_path,
      adopted: Number(row.adopted) === 1,
      rejected: Number(row.rejected) === 1,
      promptHash: String(row.prompt_hash || ''),
      durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
      batchId: String(row.batch_id || ''),
      url: fs.existsSync(path.join(wb!.root, row.rel_path)) ? mediaUrl(path.join(wb!.root, row.rel_path)) : null,
      missing: !fs.existsSync(path.join(wb!.root, row.rel_path)),
      createdAt: row.created_at
    }))
  })
  ipcMain.handle('ai:storyboard-state', (_e, projectId: number) => {
    if (!wb) return null
    return readStoryboardState(wb.db, taskWorkspaceManager, projectId)
  })
  ipcMain.handle('ai:prompt-restore', (_e, projectId: number, outlineId: number) => {
    if (!wb) throw new Error('素材库未打开')
    const bundle = wb.db.restoreOutlineShotPrompt(Number(projectId), Number(outlineId))
    return { outline: bundle ? aiOutlineWithUrls(Number(projectId)) : null, state: readStoryboardState(wb.db, taskWorkspaceManager, Number(projectId)) }
  })
  ipcMain.handle('ai:prompt-approve', (_e, projectId: number, outlineId: number) => {
    if (!wb) throw new Error('素材库未打开')
    return approveShotPrompt(wb.db, taskWorkspaceManager, Number(projectId), Number(outlineId)).state
  })
  ipcMain.handle('ai:shot-result-adopt', async (_e, projectId: number, outlineId: number, resultId: number) => {
    if (!wb) throw new Error('素材库未打开')
    return adoptShotVideoResult(wb.db, settings, projectId, outlineId, resultId)
  })
  ipcMain.handle('ai:shot-result-reject', (_e, projectId: number, ids: number[], rejected: boolean) => {
    if (!wb) return 0
    const list = Array.isArray(ids) ? ids.map(Number).filter(id => Number.isInteger(id) && id > 0) : []
    const rows = wb.db.projectShotResultRows(projectId)
    let changed = 0
    for (const id of list) {
      if (!rows.some((row: any) => Number(row.id) === id && String(row.kind) === 'video')) continue
      if (wb.db.rejectShotResult(projectId, id, rejected !== false)) changed++
    }
    return changed
  })
  ipcMain.handle('ai:outline-apply', (_e, id: number, input: AiOutlineApplyInput) => {
    if (!wb) throw new Error('素材库未打开')
    wb.db.applyOutline(id, input)
    return aiOutlineWithUrls(id)
  })
  ipcMain.handle('ai:outline-shot-update', (_e, id: number, outlineId: number, patch: AiOutlineShotPatch) => {
    if (!wb) throw new Error('素材库未打开')
    wb.db.updateOutlineShot(id, outlineId, patch)
    return aiOutlineWithUrls(id)
  })
  ipcMain.handle('ai:cast-precipitate', async (_e, id: number, castId: string) => {
    if (!lib || !wb) throw new Error('素材库未打开')
    const bundle = wb.db.getAiOutlineBundle(id)
    const role = bundle?.cast.find(item => item.id === String(castId))
    if (!role) throw new Error('角色不存在')
    if (role.kind === 'scene') {
      const files = (role.refs || []).map((ref: any) => path.join(wb.root, typeof ref === 'string' ? ref : ref.relPath)).filter((file: string) => fs.existsSync(file))
      if (!files.length) throw new Error('该场景还没有参考图')
      const imported = await importFilesInto(lib, files)
      return { assetIds: imported.ids }
    }
    if (!individualsDb) throw new Error('个体库未打开')
    const record = individualsDb.create({
      name: role.name || role.id,
      alias: '',
      entityType: role.kind === 'prop' ? 'prop' : 'person',
      description: role.description || '',
      traits: [],
      rights: ''
    })
    const slots = ['head', 'front', 'side', 'back'] as const
    ;(role.refs || []).slice(0, 4).forEach((ref, index) => {
      const abs = path.join(wb.root, typeof ref === 'string' ? ref : ref.relPath)
      const view = typeof ref === 'string' ? null : ref.view
      if (fs.existsSync(abs)) individualsDb.importView(record.id, view || slots[index], abs, { source: 'manual' })
    })
    if (role.voiceRel) {
      const voiceAbs = path.join(wb.root, role.voiceRel)
      if (fs.existsSync(voiceAbs)) individualsDb.setVoice(record.id, voiceAbs, { source: 'manual', spec: (role.voiceSpec || null) as any })
      else if (role.voiceSpec) individualsDb.setVoiceSpec(record.id, role.voiceSpec as any)
    } else if (role.voiceSpec) {
      individualsDb.setVoiceSpec(record.id, role.voiceSpec as any)
    }
    return { individualId: record.id }
  })
  ipcMain.handle('ai:cast-voice-individual', (_e, id: number, castId: string, individualId: number) => {
    if (!lib || !individualsDb) throw new Error('素材库未打开')
    const person = individualsDb.get(Number(individualId))
    const rel = person?.voice?.relPath
    if (!rel) throw new Error('该个体没有音色参考音频')
    const abs = path.join(individualsDb.mediaRoot(), rel)
    if (!fs.existsSync(abs)) throw new Error('音色参考音频文件不存在')
    wb.db.setProjectCastVoice(id, String(castId), abs)
    if (person.voiceSpec) wb.db.setProjectCastVoiceSpec(id, String(castId), person.voiceSpec as any)
    return aiOutlineWithUrls(id)
  })
  ipcMain.handle('ai:cast-voice-import', async (_e, id: number, castId: string) => {
    if (!wb) throw new Error('素材库未打开')
    const picked = win ? await dialog.showOpenDialog(win, { title: '导入角色音色参考', properties: ['openFile'], filters: [{ name: '音频', extensions: ['wav', 'mp3', 'm4a', 'flac', 'ogg', 'opus'] }] }) : null
    if (!picked || picked.canceled || !picked.filePaths[0]) return null
    wb.db.setProjectCastVoice(id, String(castId), picked.filePaths[0])
    return aiOutlineWithUrls(id)
  })
  ipcMain.handle('ai:cast-voice-set', (_e, id: number, castId: string, assetId: number | null) => {
    if (!wb) throw new Error('素材库未打开')
    const abs = assetId == null ? null : wb.db.assetAbsPath(Number(assetId))
    if (assetId != null && !abs) throw new Error('声音素材不存在')
    wb.db.setProjectCastVoice(id, String(castId), abs)
    return aiOutlineWithUrls(id)
  })
  ipcMain.handle('ai:cast-ref-import', async (_e, id: number, castId: string) => {
    if (!wb) throw new Error('素材库未打开')
    const picked = win ? await dialog.showOpenDialog(win, { title: '导入角色参考图', properties: ['openFile', 'multiSelections'], filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] }) : null
    if (!picked || picked.canceled || !picked.filePaths.length) return null
    for (const file of picked.filePaths) wb.db.addProjectCastRef(id, String(castId), file)
    return aiOutlineWithUrls(id)
  })
  ipcMain.handle('ai:cast-ref-individual', (_e, id: number, castId: string, individualId: number, kind: string, key: string) => {
    if (!lib || !individualsDb) throw new Error('素材库未打开')
    const person = individualsDb.get(Number(individualId))
    if (!person) throw new Error('个体不存在')
    const rel = kind === 'view'
      ? person.views.find(view => view.kind === String(key))?.relPath
      : person.refs[Number(key)]?.relPath
    if (!rel) throw new Error('参考图不存在')
    const abs = path.join(individualsDb.mediaRoot(), rel)
    if (!fs.existsSync(abs)) throw new Error('参考图文件不存在')
    wb.db.addProjectCastRef(id, String(castId), abs)
    return aiOutlineWithUrls(id)
  })
  ipcMain.handle('ai:cast-ref-add', (_e, id: number, castId: string, assetId: number) => {
    if (!wb) throw new Error('AI 工作台未就绪')
    const num = Number(assetId)
    const abs = wb.db.assetAbsPath(num) || (lib ? lib.db.assetAbsPath(num) : null)
    if (!abs || !fs.existsSync(abs)) throw new Error('素材不存在')
    wb.db.addProjectCastRef(id, String(castId), abs)
    return aiOutlineWithUrls(id)
  })
  ipcMain.handle('ai:cast-refs-remove', (_e, id: number, castId: string, relPaths: string[]) => {
    if (!wb) throw new Error('素材库未打开')
    for (const rel of Array.isArray(relPaths) ? relPaths : []) wb.db.removeProjectCastRef(id, String(castId), String(rel))
    return aiOutlineWithUrls(id)
  })
  ipcMain.handle('ai:cast-ref-remove', (_e, id: number, castId: string, relPath: string) => {
    if (!wb) throw new Error('素材库未打开')
    wb.db.removeProjectCastRef(id, String(castId), String(relPath))
    return aiOutlineWithUrls(id)
  })
  ipcMain.handle('ai:cast-add', (_e, id: number, input: AiProjectCastInput) => {
    if (!wb) throw new Error('素材库未打开')
    wb.db.addProjectCast(id, input)
    return aiOutlineWithUrls(id)
  })
  ipcMain.handle('audio:pick', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择音频文件',
      properties: ['openFile'],
      filters: [{ name: '音频', extensions: ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus'] }]
    })
    return res.canceled ? null : res.filePaths[0] || null
  })
  ipcMain.handle('sound:list', (_e, query?: string) => {
    if (!wb) throw new Error('素材库未打开')
    return wb.db.sound.list(String(query || ''))
  })
  ipcMain.handle('sound:import', async () => {
    if (!wb) throw new Error('素材库未打开')
    const res = await dialog.showOpenDialog(win, {
      title: '导入声音素材',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '音频', extensions: ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'aiff', 'wma'] }]
    })
    if (res.canceled || !res.filePaths.length) return { added: [], skipped: 0 }
    let ffprobe: string | null = null
    try {
      const report = await scanComponents(settings)
      ffprobe = report.active.ffprobe
    } catch {}
    return wb.db.sound.importFiles(res.filePaths, ffprobe)
  })
  ipcMain.handle('sound:import-files', async (_e, files: string[]) => {
    if (!wb) throw new Error('素材库未打开')
    let ffprobe: string | null = null
    try {
      const report = await scanComponents(settings)
      ffprobe = report.active.ffprobe
    } catch {}
    return wb.db.sound.importFiles(Array.isArray(files) ? files : [], ffprobe)
  })
  ipcMain.handle('sound:import-folder', async () => {
    if (!wb) throw new Error('素材库未打开')
    const res = await dialog.showOpenDialog(win, { title: '导入声音文件夹', properties: ['openDirectory'] })
    if (res.canceled || !res.filePaths.length) return { added: [], skipped: 0 }
    const files: string[] = []
    const walk = (dir: string, depth: number) => {
      if (depth > 4 || files.length >= 500) return
      let entries: fs.Dirent[] = []
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const entry of entries) {
        if (files.length >= 500) break
        const abs = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(abs, depth + 1)
        else if (/\.(wav|mp3|m4a|aac|flac|ogg|opus|aiff|wma)$/i.test(entry.name)) files.push(abs)
      }
    }
    walk(res.filePaths[0], 0)
    if (!files.length) return { added: [], skipped: 0 }
    let ffprobe: string | null = null
    try {
      const report = await scanComponents(settings)
      ffprobe = report.active.ffprobe
    } catch {}
    return wb.db.sound.importFiles(files, ffprobe)
  })
  ipcMain.handle('sound:save-recording', async (_e, data: ArrayBuffer, name?: string) => {
    if (!wb) throw new Error('素材库未打开')
    const bytes = Buffer.from(new Uint8Array(data || new ArrayBuffer(0)))
    if (!bytes.length) throw new Error('录音数据为空')
    if (bytes.length > 200 * 1024 * 1024) throw new Error('录音文件过大')
    const ffmpeg = await resolveFfmpegPath(settings)
    if (!ffmpeg) throw new Error('未找到 FFmpeg，无法保存录音')
    let ffprobe: string | null = null
    try {
      const report = await scanComponents(settings)
      ffprobe = report.active.ffprobe
    } catch {}
    const tmpDir = path.join(os.tmpdir(), 'gengsucai-record')
    fs.mkdirSync(tmpDir, { recursive: true })
    const stamp = Date.now()
    const source = path.join(tmpDir, `rec-${stamp}.webm`)
    const target = path.join(tmpDir, `rec-${stamp}.wav`)
    fs.writeFileSync(source, bytes)
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', source, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', target], { windowsHide: true })
        let stderr = ''
        child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4000) })
        child.on('error', error => reject(new Error(`无法启动 FFmpeg：${error.message}`)))
        child.on('close', code => code === 0 ? resolve() : reject(new Error(stderr.trim() || `FFmpeg 退出码 ${code}`)))
      })
      const result = await wb.db.sound.importFiles([target], ffprobe)
      const added = result.added[0]
      if (!added) throw new Error('录音保存失败')
      const label = String(name || '').trim().slice(0, 60) || `录音 ${new Date().toLocaleString('zh-CN', { hour12: false })}`
      const asset = wb.db.sound.update(added.id, { kind: 'voice', name: label })
      return { asset }
    } finally {
      try { fs.rmSync(source, { force: true }) } catch {}
      try { fs.rmSync(target, { force: true }) } catch {}
    }
  })
  ipcMain.handle('sound:fetch-cc0', async () => {
    if (!wb) throw new Error('素材库未打开')
    let ffprobe: string | null = null
    try {
      const report = await scanComponents(settings)
      ffprobe = report.active.ffprobe
    } catch {}
    return fetchKenneyCc0Sounds(wb.db.sound, ffprobe)
  })
  ipcMain.handle('sound:fetch-tracks', async () => {
    if (!wb) throw new Error('素材库未打开')
    let ffprobe: string | null = null
    try {
      const report = await scanComponents(settings)
      ffprobe = report.active.ffprobe
    } catch {}
    return fetchOpenCc0Tracks(wb.db.sound, ffprobe)
  })
  ipcMain.handle('sound:update', (_e, id: number, patch: any) => {
    if (!wb) throw new Error('素材库未打开')
    return wb.db.sound.update(Number(id), patch || {})
  })
  ipcMain.handle('sound:remove', (_e, id: number) => {
    if (!wb) throw new Error('素材库未打开')
    return wb.db.sound.remove(Number(id))
  })
  ipcMain.handle('series:list', () => {
    if (!wb) throw new Error('素材库未打开')
    return wb.db.series.list()
  })
  ipcMain.handle('series:create', (_e, name: string, note?: string) => {
    if (!wb) throw new Error('素材库未打开')
    return wb.db.series.create(String(name || ''), String(note || ''))
  })
  ipcMain.handle('series:update', (_e, id: number, patch: any) => {
    if (!wb) throw new Error('素材库未打开')
    return wb.db.series.update(Number(id), patch || {})
  })
  ipcMain.handle('series:remove', (_e, id: number) => {
    if (!wb) throw new Error('素材库未打开')
    return wb.db.series.remove(Number(id))
  })
  ipcMain.handle('series:assign', (_e, projectId: number, seriesId: number | null, episodeNo?: number | null) => {
    if (!wb) throw new Error('素材库未打开')
    return wb.db.series.assign(Number(projectId), seriesId == null ? null : Number(seriesId), episodeNo)
  })
  ipcMain.handle('series:move', (_e, projectId: number, direction: 'up' | 'down') => {
    if (!wb) throw new Error('素材库未打开')
    return wb.db.series.move(Number(projectId), direction === 'down' ? 'down' : 'up')
  })
  ipcMain.handle('series:cast-save', (_e, id: number, input: any) => {
    if (!wb) throw new Error('素材库未打开')
    return wb.db.series.castSave(Number(id), input || {})
  })
  ipcMain.handle('series:cast-remove', (_e, id: number, castId: string) => {
    if (!wb) throw new Error('素材库未打开')
    return wb.db.series.castRemove(Number(id), String(castId))
  })
  ipcMain.handle('series:cast-ref-import', async (_e, id: number, castId: string) => {
    if (!wb) throw new Error('素材库未打开')
    const picked = win ? await dialog.showOpenDialog(win, { title: '导入系列角色参考图', properties: ['openFile', 'multiSelections'], filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] }) : null
    if (!picked || picked.canceled || !picked.filePaths.length) return null
    let next = wb.db.series.get(Number(id))
    for (const file of picked.filePaths) next = wb.db.series.castRefAdd(Number(id), String(castId), file)
    return next
  })
  ipcMain.handle('series:cast-refs-remove', (_e, id: number, castId: string, relPaths: string[]) => {
    if (!wb) throw new Error('素材库未打开')
    return wb.db.series.castRefRemove(Number(id), String(castId), Array.isArray(relPaths) ? relPaths.map(String) : [])
  })
  ipcMain.handle('series:cast-voice-import', async (_e, id: number, castId: string) => {
    if (!wb) throw new Error('素材库未打开')
    const picked = win ? await dialog.showOpenDialog(win, { title: '导入系列角色音色参考', properties: ['openFile'], filters: [{ name: '音频', extensions: ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus'] }] }) : null
    if (!picked || picked.canceled || !picked.filePaths.length) return null
    return wb.db.series.castVoiceSet(Number(id), String(castId), picked.filePaths[0])
  })
  ipcMain.handle('series:cast-voice-clear', (_e, id: number, castId: string) => {
    if (!wb) throw new Error('素材库未打开')
    return wb.db.series.castVoiceClear(Number(id), String(castId))
  })
  ipcMain.handle('images:pick', async () => {
    if (!win) return []
    const res = await dialog.showOpenDialog(win, {
      title: '选择关键帧图片',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
    })
    return res.canceled ? [] : res.filePaths
  })
  ipcMain.handle('ai:keyframe-import', (_e, id: number, outlineId: number, files: string[]) => {
    if (!wb) throw new Error('AI 工作台未就绪')
    const list = (Array.isArray(files) ? files : []).filter(file => /\.(png|jpe?g|webp)$/i.test(String(file)))
    if (!list.length) throw new Error('只接受 png/jpg/webp 图片')
    const next = wb.db.addShotKeyframes(id, outlineId, list)
    if (!next) throw new Error('镜头不在项目大纲中')
    return aiOutlineWithUrls(id)
  })
  ipcMain.handle('ai:audio-track-list', (_e, id: number, outlineId: number) => {
    if (!wb) return []
    return wb.db.listShotAudioTracks(id, outlineId).map(row => ({ ...row, url: mediaUrl(path.join(wb!.root, row.relPath)) }))
  })
  ipcMain.handle('ai:audio-track-add', (_e, id: number, outlineId: number, track: string, filePath: string, castIds?: string[]) => {
    if (!wb) throw new Error('素材库未打开')
    const lane = ['dialogue', 'ambient', 'music', 'sfx'].includes(track) ? track as 'dialogue' | 'ambient' | 'music' | 'sfx' : 'dialogue'
    const rows = wb.db.addShotAudioTrack(id, outlineId, lane, String(filePath || ''), Array.isArray(castIds) ? castIds.map(String) : [])
    if (!rows) throw new Error('音频轨道添加失败')
    return rows.map(row => ({ ...row, url: mediaUrl(path.join(wb!.root, row.relPath)) }))
  })
  ipcMain.handle('ai:audio-track-cast', (_e, id: number, trackId: number, castIds: string[]) => {
    if (!wb) throw new Error('素材库未打开')
    const rows = wb.db.setShotAudioTrackCast(id, trackId, Array.isArray(castIds) ? castIds.map(String) : [])
    if (!rows) throw new Error('音频轨道不存在')
    return rows.map(row => ({ ...row, url: mediaUrl(path.join(wb!.root, row.relPath)) }))
  })
  ipcMain.handle('ai:audio-track-remove', (_e, id: number, trackId: number) => {
    if (!wb) throw new Error('AI 工作台未就绪')
    const row = wb.db.db.prepare('SELECT outline_id FROM ai_shot_audio_tracks WHERE id = ? AND project_id = ?').get(trackId, id) as { outline_id: number } | undefined
    const ok = wb.db.removeShotAudioTrack(id, trackId)
    if (!ok) throw new Error('音频轨道不存在')
    return wb.db.listShotAudioTracks(id, row?.outline_id ?? 0).map(item => ({ ...item, url: mediaUrl(path.join(wb!.root, item.relPath)) }))
  })
  const timelineGuard = (id: number) => {
    if (!wb) throw new Error('素材库未打开')
    const row = wb.db.db.prepare('SELECT id FROM ai_projects WHERE id = ?').get(id)
    if (!row) throw new Error('项目不存在')
    return wb.db.timeline
  }
  ipcMain.handle('timeline:get', (_e, id: number) => timelineGuard(id).getBundle(id))
  ipcMain.handle('timeline:add-clip', (_e, id: number, input: AiTimelineClipInput) => {
    const timeline = timelineGuard(id)
    timeline.addClip(id, input || {})
    return timeline.getBundle(id)
  })
  ipcMain.handle('timeline:update-clip', (_e, id: number, clipId: number, patch: AiTimelineClipPatch) => {
    const timeline = timelineGuard(id)
    timeline.updateClip(id, Number(clipId), patch || {})
    return timeline.getBundle(id)
  })
  ipcMain.handle('timeline:record-clip', async (_e, id: number, lane: string, data: ArrayBuffer, startMs?: number) => {
    const timeline = timelineGuard(id)
    if (!['dialogue', 'ambient', 'music', 'sfx'].includes(lane)) throw new Error('目标轨道无效')
    const bytes = Buffer.from(new Uint8Array(data || new ArrayBuffer(0)))
    if (!bytes.length) throw new Error('录音数据为空')
    if (bytes.length > 200 * 1024 * 1024) throw new Error('录音文件过大')
    const ffmpeg = await resolveFfmpegPath(settings)
    if (!ffmpeg) throw new Error('未找到 FFmpeg，无法保存录音')
    const tmpDir = path.join(os.tmpdir(), 'gengsucai-record')
    fs.mkdirSync(tmpDir, { recursive: true })
    const stamp = Date.now()
    const source = path.join(tmpDir, `lane-${stamp}.webm`)
    const target = path.join(tmpDir, `lane-${stamp}.wav`)
    fs.writeFileSync(source, bytes)
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', source, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', target], { windowsHide: true })
        let stderr = ''
        child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4000) })
        child.on('error', error => reject(new Error(`无法启动 FFmpeg：${error.message}`)))
        child.on('close', code => code === 0 ? resolve() : reject(new Error(stderr.trim() || `FFmpeg 退出码 ${code}`)))
      })
      timeline.addClip(id, {
        lane: lane as 'dialogue' | 'ambient' | 'music' | 'sfx',
        name: '录音',
        filePath: target,
        startMs: Math.max(0, Math.round(Number(startMs) || 0)),
        fadeInMs: 60,
        fadeOutMs: 80
      })
    } finally {
      try { fs.unlinkSync(source) } catch {}
      try { fs.unlinkSync(target) } catch {}
    }
    return timeline.getBundle(id)
  })
  ipcMain.handle('timeline:remove-clip', (_e, id: number, clipId: number) => {
    const timeline = timelineGuard(id)
    const clip = timeline.clips(id).find(item => item.id === Number(clipId))
    if (clip?.sourceKind === 'native') wb!.db.edit.releaseNativeAudio(id, Number(clipId), 'remove')
    else timeline.removeClip(id, Number(clipId))
    return timeline.getBundle(id)
  })
  ipcMain.handle('timeline:unlink-native', (_e, id: number, clipId: number) => {
    const timeline = timelineGuard(id)
    wb!.db.edit.releaseNativeAudio(id, Number(clipId), 'unlink')
    return timeline.getBundle(id)
  })
  ipcMain.handle('timeline:split-clip', (_e, id: number, clipId: number, atMs: number) => {
    const timeline = timelineGuard(id)
    timeline.splitClip(id, Number(clipId), Number(atMs))
    return timeline.getBundle(id)
  })
  ipcMain.handle('timeline:duplicate-clip', (_e, id: number, clipId: number) => {
    const timeline = timelineGuard(id)
    timeline.duplicateClip(id, Number(clipId))
    return timeline.getBundle(id)
  })
  ipcMain.handle('timeline:merge-clip', (_e, id: number, clipId: number, otherId?: number) => {
    const timeline = timelineGuard(id)
    timeline.mergeClips(id, Number(clipId), otherId == null ? undefined : Number(otherId))
    return timeline.getBundle(id)
  })
  ipcMain.handle('timeline:state', (_e, id: number, patch: AiTimelineMasterPatch) => {
    const timeline = timelineGuard(id)
    timeline.setState(id, patch || {})
    return timeline.getBundle(id)
  })
  ipcMain.handle('timeline:undo', (_e, id: number) => timelineGuard(id).undo(id) || timelineGuard(id).getBundle(id))
  ipcMain.handle('timeline:redo', (_e, id: number) => timelineGuard(id).redo(id) || timelineGuard(id).getBundle(id))
  ipcMain.handle('timeline:mixdown', async (_e, id: number, options?: { mode?: 'project' | 'folder' }) => {
    if (!wb) throw new Error('素材库未打开')
    const timeline = timelineGuard(id)
    let outDir: string | undefined
    if (options?.mode === 'folder') {
      if (!win) throw new Error('窗口不可用')
      const picked = await dialog.showOpenDialog(win, { title: '选择混音导出文件夹', properties: ['openDirectory', 'createDirectory'] })
      if (picked.canceled || !picked.filePaths[0]) return { canceled: true }
      outDir = picked.filePaths[0]
    }
    const ffmpeg = await resolveFfmpegPath(settings)
    const result = await renderMixdown(timeline, wb.root, id, ffmpeg, { outDir })
    return { ...result, url: result.relPath ? mediaUrl(path.join(wb.root, result.relPath)) : null }
  })
  const editGuard = (id: number) => {
    if (!wb) throw new Error('素材库未打开')
    const row = wb.db.db.prepare('SELECT id FROM ai_projects WHERE id = ?').get(id)
    if (!row) throw new Error('项目不存在')
    return wb.db.edit
  }
  ipcMain.handle('edit:get', async (_e, id: number) => {
    const store = editGuard(id)
    const library = wb
    if (library) {
      try {
        const ffmpeg = await resolveFfmpegPath(settings)
        if (library === wb) {
          const repaired = await repairLegacyShotVideos(library.db, ffmpeg, id)
          const layout = library.db.edit.repairLegacyOutlineLayout(id)
          const nativeAudio = await repairNativeShotAudio(library.db, ffmpeg, id)
          const nativeLinked = await syncNativeAudioClips(library.db, ffmpeg, id)
          if (repaired > 0 || layout || nativeAudio > 0 || nativeLinked > 0) appLog('info', 'edit', '已同步旧成片装配', { projectId: id, repaired, layout, nativeAudio, nativeLinked })
        }
      } catch (error: any) {
        appLog('warn', 'edit', '旧镜头视频装配修复失败', { projectId: id, error: String(error?.message || error) })
      }
    }
    return store.getBundle(id)
  })
  ipcMain.handle('edit:patch', async (_e, id: number, patch: AiEditPatch) => {
    const store = editGuard(id)
    const library = wb
    if (!library) throw new Error('素材库未打开')
    const before = store.takeSelections(id)
    const input = patch || {}
    const requested = new Map((input.shots || [])
      .filter(shot => shot.takeResultId !== undefined && shot.takeResultId != null)
      .map(shot => [Number(shot.outlineId), Number(shot.takeResultId)]))
    const next = store.patch(id, input)
    const switched = next.shots.filter(shot => {
      const current = shot.takeResultId == null ? null : Number(shot.takeResultId)
      return current != null && requested.get(shot.outlineId) === current && (before.get(shot.outlineId) ?? null) !== current
    })
    const hasNative = next.shots.some(shot => !shot.hidden && (shot.segments || []).some(segment => segment.audio === 'native'))
    if (!switched.length && !hasNative) return next
    const ffmpeg = await resolveFfmpegPath(settings)
    for (const shot of switched) {
      const take = shot.takes.find(item => item.resultId === shot.takeResultId)
      if (!take || take.kind !== 'video') continue
      library.db.updateOutlineShot(id, shot.outlineId, { firstRel: null, lastRel: null })
      if (!ffmpeg) {
        appLog('warn', 'edit', '切换 take 后未登记 FFmpeg，首尾帧已解除', { projectId: id, outlineId: shot.outlineId })
        continue
      }
      try {
        const extracted = await extractShotVideoFrames(library.db, ffmpeg, id, shot.outlineId, path.join(library.root, take.relPath))
        if (extracted.warnings.length) {
          appLog('warn', 'edit', '切换 take 后自动抽首尾帧不完整', { projectId: id, outlineId: shot.outlineId, warnings: extracted.warnings })
        }
      } catch (error: any) {
        appLog('warn', 'edit', '切换 take 后自动抽首尾帧失败', { projectId: id, outlineId: shot.outlineId, error: String(error?.message || error) })
      }
    }
    if (hasNative) {
      try {
        await syncNativeAudioClips(library.db, ffmpeg, id)
      } catch (error: any) {
        appLog('warn', 'edit', '同步原生声时间线失败', { projectId: id, error: String(error?.message || error) })
      }
    }
    return store.getBundle(id)
  })
  ipcMain.handle('edit:validate', (_e, id: number) => editGuard(id).validate(id))
  ipcMain.handle('edit:render', async (_e, id: number, options?: { preview?: boolean; coverMs?: number; shotIds?: number[]; fromMs?: number; toMs?: number }) => {
    if (!wb) throw new Error('素材库未打开')
    const project = wb.db.db.prepare('SELECT id FROM ai_projects WHERE id = ?').get(id)
    if (!project) throw new Error('项目不存在')
    const ffmpeg = await resolveFfmpegPath(settings)
    const result = await renderEdit(wb.db.db, wb.db.edit, wb.db.timeline, wb.root, id, {
      ffmpeg,
      preview: options?.preview !== false,
      subtitleStyle: settings.subtitle,
      render: settings.render,
      preset: settings.render.preset,
      quality: settings.render.quality,
      shotIds: Array.isArray(options?.shotIds) ? options.shotIds.map(Number) : undefined,
      fromMs: options?.fromMs == null ? undefined : Number(options.fromMs),
      toMs: options?.toMs == null ? undefined : Number(options.toMs),
      coverMs: options?.coverMs
    })
    return { ...result, url: mediaUrl(result.absPath) }
  })
  ipcMain.handle('edit:import-media', async (_e, id: number, kind: 'video' | 'image') => {
    if (!wb) throw new Error('素材库未打开')
    const project = wb.db.db.prepare('SELECT id FROM ai_projects WHERE id = ?').get(id)
    if (!project) throw new Error('项目不存在')
    const video = kind !== 'image'
    const res = await dialog.showOpenDialog(win, {
      title: video ? '导入视频到叠加层' : '导入图片到叠加层',
      properties: ['openFile', 'multiSelections'],
      filters: video
        ? [{ name: '视频', extensions: ['mp4', 'mov', 'webm', 'mkv', 'm4v', 'avi'] }]
        : [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }]
    })
    if (res.canceled || !res.filePaths.length) return { canceled: true, files: [] }
    const dir = `ai-projects/${id}/imports`
    fs.mkdirSync(path.join(wb.root, dir), { recursive: true })
    const files: { kind: 'video' | 'image'; relPath: string; url: string; name: string }[] = []
    for (const filePath of res.filePaths.slice(0, 12)) {
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) continue
      if (fs.statSync(filePath).size > 2 * 1024 * 1024 * 1024) continue
      const ext = path.extname(filePath).toLowerCase() || (video ? '.mp4' : '.png')
      const base = path.basename(filePath, path.extname(filePath)).replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 40) || 'media'
      const relPath = `${dir}/${crypto.randomUUID().slice(0, 8)}-${base}${ext}`
      fs.copyFileSync(filePath, path.join(wb.root, relPath))
      files.push({ kind: video ? 'video' : 'image', relPath, url: mediaUrl(path.join(wb.root, relPath)), name: path.basename(filePath) })
    }
    if (!files.length) throw new Error('没有可导入的媒体文件')
    return { canceled: false, files }
  })
  ipcMain.handle('edit:luts', async (_e, id: number, action?: 'import') => {
    if (!wb) throw new Error('素材库未打开')
    const project = wb.db.db.prepare('SELECT id FROM ai_projects WHERE id = ?').get(Number(id))
    if (!project) throw new Error('项目不存在')
    const dir = path.join(wb.root, 'ai-projects', String(Number(id)), 'luts')
    let picked: string | null = null
    if (action === 'import') {
      const res = await dialog.showOpenDialog(win, {
        title: '导入 3D LUT（.cube）',
        properties: ['openFile'],
        filters: [{ name: '3D LUT', extensions: ['cube'] }]
      })
      if (res.canceled || !res.filePaths.length) return { canceled: true, lut: null, luts: [] as string[] }
      const src = res.filePaths[0]
      if (!fs.existsSync(src) || !fs.statSync(src).isFile() || fs.statSync(src).size > 32 * 1024 * 1024) throw new Error('LUT 文件无效或过大')
      fs.mkdirSync(dir, { recursive: true })
      const base = path.basename(src, path.extname(src)).replace(/[^\w一-龥-]+/g, '_').slice(0, 40) || 'lut'
      let name = `${base}.cube`
      for (let index = 2; fs.existsSync(path.join(dir, name)); index += 1) name = `${base}-${index}.cube`
      fs.copyFileSync(src, path.join(dir, name))
      picked = name
    }
    const luts = fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name.toLowerCase().endsWith('.cube')).sort() : []
    return { canceled: false, lut: picked, luts }
  })
  ipcMain.handle('edit:lut-text', (_e, id: number, name: string) => {
    if (!wb) throw new Error('素材库未打开')
    const project = wb.db.db.prepare('SELECT id FROM ai_projects WHERE id = ?').get(Number(id))
    if (!project) throw new Error('项目不存在')
    const clean = path.basename(String(name || ''))
    if (!clean.toLowerCase().endsWith('.cube')) throw new Error('只能读取项目内的 .cube 文件')
    const abs = path.join(wb.root, 'ai-projects', String(Number(id)), 'luts', clean)
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error('LUT 文件不存在')
    if (fs.statSync(abs).size > 32 * 1024 * 1024) throw new Error('LUT 文件过大')
    return fs.readFileSync(abs, 'utf8')
  })
  ipcMain.handle('edit:reveal', (_e, id: number, rel: string) => {
    if (!wb) throw new Error('素材库未打开')
    const clean = String(rel || '').replace(/\\/g, '/')
    const dirRel = `ai-projects/${Number(id)}/renders`
    if (!clean) {
      const dir = path.join(wb.root, dirRel)
      fs.mkdirSync(dir, { recursive: true })
      void shell.openPath(dir)
      return true
    }
    const prefix = `${dirRel}/`
    if (!clean.startsWith(prefix)) throw new Error('只能定位本项目的成片文件')
    const abs = path.join(wb.root, clean)
    if (!fs.existsSync(abs)) throw new Error('成片文件不存在')
    shell.showItemInFolder(abs)
    return true
  })
  ipcMain.handle('edit:strip-frames', async (_e, id: number, outlineId: number) => {
    const edit = editGuard(id)
    const shot = edit.getBundle(id).shots.find(item => Number(item.outlineId) === Number(outlineId))
    if (!shot) return { sig: '', urls: [] as string[] }
    const selected = shot.takes.find(take => take.resultId === shot.takeResultId) || shot.takes.find(take => take.kind === 'video')
    const sig = selected ? `${selected.resultId}:${shot.inMs}:${shot.outMs}` : ''
    const ffmpeg = await resolveFfmpegPath(settings)
    if (!selected || selected.kind !== 'video' || !ffmpeg) return { sig, urls: [] as string[] }
    const abs = path.join(wb!.root, selected.relPath)
    if (!fs.existsSync(abs)) return { sig, urls: [] as string[] }
    try {
      const rels = await extractStripFrames(wb!.db, ffmpeg, id, selected.resultId, abs, shot.inMs, shot.outMs)
      return { sig, urls: rels.map(rel => mediaUrl(path.join(wb!.root, rel))) }
    } catch {
      return { sig, urls: [] as string[] }
    }
  })
  ipcMain.handle('edit:strip-clip-frames', async (_e, id: number, clipId: string) => {
    const edit = editGuard(id)
    const clip = edit.getBundle(id).clips.find(item => String(item.id) === String(clipId))
    if (!clip) return { sig: '', urls: [] as string[] }
    const selected = clip.take
    const sig = selected ? `${selected.resultId}:${clip.inMs}:${clip.outMs}` : ''
    const ffmpeg = await resolveFfmpegPath(settings)
    if (!selected || selected.kind !== 'video' || !ffmpeg) return { sig, urls: [] as string[] }
    const abs = path.join(wb!.root, selected.relPath)
    if (!fs.existsSync(abs)) return { sig, urls: [] as string[] }
    try {
      const rels = await extractStripFrames(wb!.db, ffmpeg, id, selected.resultId, abs, clip.inMs, clip.outMs, false)
      return { sig, urls: rels.map(rel => mediaUrl(path.join(wb!.root, rel))) }
    } catch {
      return { sig, urls: [] as string[] }
    }
  })
  ipcMain.handle('ai:cast-usage', (_e, id: number, castId: string) => {    if (!wb) throw new Error('素材库未打开')
    return wb.db.getProjectCastUsage(id, castId)
  })
  ipcMain.handle('ai:cast-remove', (_e, id: number, castId: string, force = false) => {
    if (!wb) throw new Error('素材库未打开')
    wb.db.removeProjectCast(id, castId, !!force)
    return aiOutlineWithUrls(id)
  })
  ipcMain.handle('agent:send', (_e, projectId: number, input: AgentSendInput) => agentRuntime.run(projectId, input))
  ipcMain.handle('agent:queue', (_e, projectId: number, sessionId?: string) => agentRuntime.queue(projectId, sessionId))
  ipcMain.handle('agent:queue-add', (_e, projectId: number, sessionId: string | null, input: AgentSendInput) => agentRuntime.queueAdd(projectId, sessionId, input))
  ipcMain.handle('agent:queue-update', (_e, projectId: number, sessionId: string | null, id: string, patch: any) => agentRuntime.queueUpdate(projectId, sessionId, String(id), patch || {}))
  ipcMain.handle('agent:queue-remove', (_e, projectId: number, sessionId: string | null, id: string) => agentRuntime.queueRemove(projectId, sessionId, String(id)))
  ipcMain.handle('agent:queue-send', (_e, projectId: number, sessionId: string | null, id: string) => agentRuntime.queueSend(projectId, sessionId, String(id)))
  ipcMain.handle('agent:queue-reorder', (_e, projectId: number, sessionId: string | null, ids: string[]) => agentRuntime.queueReorder(projectId, sessionId, Array.isArray(ids) ? ids : []))
  ipcMain.handle('agent:goal-start', (_e, projectId: number, input: AgentGoalStartInput) => agentRuntime.startGoal(projectId, input))
  ipcMain.handle('agent:goal-pause', (_e, projectId: number, sessionId?: string) => agentRuntime.pauseGoal(projectId, sessionId))
  ipcMain.handle('agent:goal-resume', (_e, projectId: number, sessionId?: string) => agentRuntime.resumeGoal(projectId, sessionId))
  ipcMain.handle('agent:goal-cancel', (_e, projectId: number, sessionId?: string) => agentRuntime.cancelGoal(projectId, sessionId))
  ipcMain.handle('agent:goal-update', (_e, projectId: number, objective: string, sessionId?: string) => agentRuntime.updateGoalObjective(projectId, objective, sessionId))
  ipcMain.handle('agent:answer-question', (_e, projectId: number, callId: string, answer: AgentQuestionAnswer, sessionId?: string) => agentRuntime.answerQuestion(projectId, String(callId), answer, sessionId))
  ipcMain.handle('agent:resume', (_e, projectId: number, sessionId?: string, turnId?: string) => agentRuntime.resumeTurn(projectId, sessionId, turnId))
  ipcMain.handle('agent:active', () => agentRuntime.activeProjects())
  ipcMain.handle('agent:test', (_e, modelId?: string) => {
    const target = modelId
      ? { ...settings, agent: { ...settings.agent, activeModelId: modelId, models: settings.agent.models.map(model => model.id === modelId ? { ...model, enabled: true } : model) } }
      : settings
    return testProvider(target, AbortSignal.timeout(60000))
  })
  ipcMain.handle('agent:history', (_e, projectId: number, sessionId?: string, before?: number) => agentRuntime.history(projectId, sessionId, before))
  ipcMain.handle('agent:resolve-ref', (_e, kind: 'asset' | 'individual', id: number) => {
    if (kind === 'individual') {
      const person = individualsDb?.get(Number(id))
      if (!person) return null
      const record = individualOut(person)
      const preview = record.refs.find((ref: any) => ref.url) || record.views.find((view: any) => view.url) || null
      return {
        kind: 'individual', id: record.id, title: record.name, type: record.entityType,
        description: record.description, traits: record.traits,
        url: preview?.url || null, thumbUrl: preview?.url || null
      }
    }
    if (!lib) return null
    const detail = lib.db.detail(Number(id))
    if (!detail) return null
    const abs = path.join(lib.root, detail.relPath)
    const row = lib.db.db.prepare('SELECT sha256 FROM assets WHERE id = ?').get(Number(id)) as any
    return {
      ...detail, kind: 'asset', type: detail.kind,
      url: fs.existsSync(abs) ? mediaUrl(abs) : null,
      thumbUrl: row?.sha256 ? thumbUrl(row.sha256) : null
    }
  })

  ipcMain.handle('agent:new-session', (_e, projectId: number) => agentRuntime.newSession(projectId))
  ipcMain.handle('agent:delete-session', (_e, projectId: number, sessionId: string) => agentRuntime.deleteSession(projectId, String(sessionId)))
  ipcMain.handle('platforms:list', () => platformManager.list())
  ipcMain.handle('media:routes', () => ({ routes: buildMediaRoutes(settings, capabilityManager.list()), defaults: settings.media }))
  ipcMain.handle('platforms:test', (_e, id: string) => platformManager.test(String(id) as any))
  ipcMain.handle('platforms:quota', (_e, id: string) => platformManager.quota(String(id) as any))
  ipcMain.handle('platforms:submit', (_e, id: string, input: Record<string, unknown>) => platformManager.submit(String(id) as any, JSON.parse(JSON.stringify(input || {}))))
  ipcMain.handle('platforms:status', (_e, id: string, taskId: string) => platformManager.status(String(id) as any, String(taskId)))
  ipcMain.handle('platforms:tasks', (_e, limit?: number) => wb ? wb.db.platformTasks(Number(limit) || 20) : [])
  ipcMain.handle('platforms:save-result', async (_e, id: string, taskId: string, title?: string) => {
    if (!wb) throw new Error('AI 工作台未就绪')
    const platform = String(id) as any
    const result = await platformManager.status(platform, String(taskId))
    if (result.state !== 'succeeded') throw new Error(`任务尚未成功：${result.state}`)
    const source = result.urls?.[0] || result.paths?.[0]
    if (!source) throw new Error('任务没有可保存的文件')
    let buffer: Buffer
    if (/^https?:\/\//i.test(source)) {
      const res = await fetch(source, { signal: AbortSignal.timeout(180000) })
      if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`)
      if (Number(res.headers.get('content-length') || 0) > 300 * 1024 * 1024) throw new Error('媒体文件超过 300MB')
      buffer = Buffer.from(await res.arrayBuffer())
    } else {
      const file = path.resolve(source)
      if (!fs.existsSync(file)) throw new Error('结果文件不存在')
      if (fs.statSync(file).size > 300 * 1024 * 1024) throw new Error('媒体文件超过 300MB')
      buffer = fs.readFileSync(file)
    }
    if (platformResultKind(source) !== 'image') throw new Error('视频结果不存为素材，请登记为镜头结果')
    const ext = (/\.(png|jpe?g|webp)(?:[?#]|$)/i.exec(source)?.[1] || 'png').toLowerCase()
    const saved = wb.db.saveGeneratedImage(buffer, ext, null, String(title || '平台图片').slice(0, 120))
    win?.webContents.send('library:changed')
    return { assetId: saved.id, relPath: saved.relPath, kind: 'image' }
  })
  ipcMain.handle('platforms:set-key', (_e, id: string, key: string) => {
    const text = String(key || '').trim()
    if (!text) throw new Error('密钥为空')
    if (!safeStorage.isEncryptionAvailable()) throw new Error('本机加密不可用')
    const cipher = safeStorage.encryptString(text).toString('base64')
    settings = { ...settings, platforms: settings.platforms.map(item => item.id === id ? { ...item, apiKeyCipher: cipher } : item) }
    saveSettings(settings)
    win?.webContents.send('settings:changed', settings)
    return platformManager.list().find(item => item.id === id) || null
  })
  ipcMain.handle('agent:media-routes', (_e, projectId: number) => agentRuntime.mediaRoutes(Number(projectId) || 0))
  ipcMain.handle('agent:prompt-job-submit', (_e, projectId: number, shotIds: number[]) => agentRuntime.submitPromptGeneration(Number(projectId) || 0, Array.isArray(shotIds) ? shotIds : []))
  ipcMain.handle('project-config:get', (_e, projectId: number) => {
    if (!wb) throw new Error('AI 工作台未就绪')
    const id = Number(projectId) || 0
    return ensureProjectConfigSynced(wb.db, id, settings, capabilityManager.list()).view
  })
  ipcMain.handle('project-config:preview', (_e, projectId: number, patch: AgentProjectConfigPatch) => {
    if (!wb) throw new Error('AI 工作台未就绪')
    return previewProjectConfigUpdate(wb.db, Number(projectId) || 0, patch || {}, settings, capabilityManager.list(), taskWorkspaceManager)
  })
  ipcMain.handle('project-config:update', (_e, projectId: number, patch: AgentProjectConfigPatch) => {
    if (!wb) throw new Error('AI 工作台未就绪')
    const id = Number(projectId) || 0
    const result = applyProjectConfigUpdate(wb.db, id, patch || {}, settings, capabilityManager.list(), taskWorkspaceManager)
    if (result.changed) win?.webContents.send('agent:event', { projectId: id, type: 'project_config_changed' })
    return result
  })
  ipcMain.handle('agent:compress', (_e, projectId: number, sessionId?: string) => agentRuntime.compress(projectId, sessionId))
  ipcMain.handle('agent:cancel', (_e, projectId: number) => agentRuntime.cancel(projectId))
  ipcMain.handle('agent:approve', (_e, projectId: number, callId: string, allow: boolean, scope?: string) => agentRuntime.approve(projectId, String(callId), !!allow, scope === 'project' || scope === 'always' ? scope : 'once'))
  ipcMain.handle('agent:undo', (_e, projectId: number, turnId: string) => agentRuntime.undo(projectId, turnId))
  ipcMain.handle('agent:set-key', (_e, modelId: string, key: string) => {
    const text = String(key || '').trim()
    const id = String(modelId || '')
    if (!text) throw new Error('密钥为空')
    if (!settings.agent.models.some(model => model.id === id)) throw new Error('模型不存在')
    settings.agent = {
      ...settings.agent,
      models: settings.agent.models.map(model => model.id === id
        ? { ...model, keyCipher: safeStorage.encryptString(text).toString('base64') }
        : model)
    }
    saveSettings(settings)
    win?.webContents.send('settings:changed', settings)
    return true
  })
  ipcMain.handle('agent:clear-key', (_e, modelId: string) => {
    const id = String(modelId || '')
    settings.agent = {
      ...settings.agent,
      models: settings.agent.models.map(model => model.id === id ? { ...model, keyCipher: null } : model)
    }
    saveSettings(settings)
    win?.webContents.send('settings:changed', settings)
    return true
  })
  ipcMain.handle('ai:update', (_e, id: number, patch: AiProjectPatch) => {
    if (!wb) return null
    wb.db.updateAiProject(id, patch)
    return aiBundleWithUrls(id)
  })
  ipcMain.handle('ai:delete', (_e, id: number) => {
    if (!wb) return false
    const ok = wb.db.deleteAiProject(id)
    if (ok) {
      agentRuntime.cancel(id)
      fs.rmSync(path.join(wb.root, 'ai-projects', String(id)), { recursive: true, force: true })
    }
    return ok
  })
  ipcMain.handle('ai:add-assets', async (_e, id: number, assetIds: number[], origins?: ('material' | 'workbench')[]) => {
    if (!wb) return null
    const wbIds = await workbenchAssetIds(assetIds, origins)
    wb.db.addAiProjectAssets(id, wbIds)
    return aiBundleWithUrls(id)
  })
  ipcMain.handle('clipboard:write', (_e, text: string) => {
    clipboard.writeText(String(text || ''))
    return true
  })

  ipcMain.handle('ai:pack', async (_e, id: number) => {
    if (!wb || !win) return null
    const pack = await buildAiPack(wb.db, id)
    if (!pack) return null
    const res = await dialog.showSaveDialog(win, {
      title: '导出 AI 素材包',
      defaultPath: `${pack.base}-ai-pack.zip`,
      filters: [{ name: 'AI 素材包', extensions: ['zip'] }]
    })
    if (res.canceled || !res.filePath) return null
    fs.writeFileSync(res.filePath, pack.zip)
    return { path: res.filePath, fileCount: pack.fileCount, bytes: pack.bytes, warnings: pack.warnings }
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
      const coverRel = lib.db.assetCoverRel(item.id)
      const coverAbs = coverRel ? path.join(lib.root, coverRel) : ''
      ;(item as any).coverUrl = coverAbs && fs.existsSync(coverAbs) ? mediaUrl(coverAbs) : null
    }
    return res
  })

  ipcMain.handle('assets:counts', () => {
    const counts = { image: 0, text: 0, individuals: 0, props: 0 }
    if (lib) {
      const rows = lib.db.db.prepare('SELECT kind, COUNT(*) AS n FROM assets GROUP BY kind').all() as { kind: string; n: number }[]
      for (const row of rows) {
        if (row.kind === 'image') counts.image = row.n
        else if (row.kind === 'text') counts.text = row.n
      }
    }
    if (individualsDb) {
      const rows = individualsDb.db.prepare('SELECT entity_type, COUNT(*) AS n FROM individuals GROUP BY entity_type').all() as { entity_type: string; n: number }[]
      for (const row of rows) {
        if (row.entity_type === 'prop') counts.props = row.n
        else counts.individuals += row.n
      }
    }
    return counts
  })

  ipcMain.handle('assets:detail', (_e, id: number) => {
    if (!lib) return null
    const d = lib.db.detail(id)
    if (!d) return null
    const abs = path.join(lib.root, d.relPath)
    const row = lib.db.db.prepare('SELECT sha256 FROM assets WHERE id = ?').get(id) as any
    d.url = fs.existsSync(abs) ? mediaUrl(abs) : null
    d.thumbUrl = row?.sha256 ? thumbUrl(row.sha256) : null
    const coverRel = lib.db.assetCoverRel(id)
    const coverAbs = coverRel ? path.join(lib.root, coverRel) : ''
    d.coverUrl = coverAbs && fs.existsSync(coverAbs) ? mediaUrl(coverAbs) : null
    d.variants = d.variants.map(variant => {
      const child = lib!.db.db.prepare('SELECT rel_path, sha256 FROM assets WHERE id = ?').get(variant.id) as any
      const childAbs = child ? path.join(lib!.root, child.rel_path) : ''
      return {
        ...variant,
        url: childAbs && fs.existsSync(childAbs) ? mediaUrl(childAbs) : null,
        thumbUrl: child?.sha256 ? thumbUrl(child.sha256) : null
      }
    })
    return d
  })

  ipcMain.handle('assets:delete', async (_e, id: number): Promise<boolean> => {
    if (!lib) throw new Error('素材库未打开')
    if (isAnalysisActive(id)) {
      cancelAnalysis(id)
      const deadline = Date.now() + 3000
      while (isAnalysisActive(id) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
      if (isAnalysisActive(id)) throw new Error('分析正在停止，请稍后再删除')
    }
    const coverRel = lib.db.assetCoverRel(id)
    const rows = lib.db.deleteAsset(id)
    if (!rows) return false
    const root = path.resolve(lib.root)
    if (coverRel) {
      const coverAbs = path.resolve(root, coverRel)
      if (coverAbs.startsWith(root + path.sep)) fs.rmSync(coverAbs, { force: true })
    }
    for (const row of rows) {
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
    }
    win?.webContents.send('library:changed', libraryInfo())
    return true
  })

  ipcMain.handle('assets:save-generated', (_e, input: { image: string; title?: string; parentAssetId?: number | null }) => {
    if (!lib) throw new Error('素材库未打开')
    return saveGeneratedDataUrl(lib.db, String(input?.image || ''), String(input?.title || '生成图片'), input?.parentAssetId ?? null)
  })

  ipcMain.handle('assets:replace-image', async (_e, id: number): Promise<boolean> => {
    if (!lib || !win) throw new Error('素材库未打开')
    if (isAnalysisActive(id)) throw new Error('分析进行中，请先取消分析')
    const detail = lib.db.detail(id)
    if (!detail || detail.kind !== 'image') throw new Error('只能替换图片素材')
    const res = await dialog.showOpenDialog(win, {
      title: '替换图片',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }]
    })
    if (res.canceled || !res.filePaths[0]) return false
    const file = res.filePaths[0]
    const ext = path.extname(file).slice(1).toLowerCase()
    if (!EXT_KIND[ext] || EXT_KIND[ext] !== 'image') throw new Error('不支持的图片格式')
    const sha = await hashFile(file)
    const dup = lib.db.findBySha(sha)
    if (dup && dup.id !== id) throw new Error('该图片已在素材库中')
    const old = lib.db.db.prepare('SELECT sha256, rel_path FROM assets WHERE id = ?').get(id) as any
    const dir = path.join(lib.root, 'assets', sha.slice(0, 2))
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(dir, sha + '.' + ext)
    const tmp = path.join(lib.root, '.import-' + sha)
    fs.copyFileSync(file, tmp)
    fs.renameSync(tmp, target)
    const rel = path.relative(lib.root, target).split(path.sep).join('/')
    const info = processImage(target, sha, path.join(lib.root, 'thumbs'))
    const stat = fs.statSync(target)
    lib.db.replaceAssetImage(id, {
      sha256: sha, relPath: rel, originalName: path.basename(file), mime: MIME[ext] || 'application/octet-stream',
      bytes: stat.size, width: info.width, height: info.height,
      resolution: resolutionLabel(info.width, info.height), aspectRatio: guessAspect(info.width, info.height)
    })
    if (old && old.rel_path !== rel) {
      const oldAbs = path.join(lib.root, old.rel_path)
      fs.rmSync(oldAbs, { force: true })
      try { fs.rmdirSync(path.dirname(oldAbs)) } catch {}
    }
    if (old?.sha256 && old.sha256 !== sha) {
      const thumb = path.join(lib.root, 'thumbs', old.sha256.slice(0, 2), old.sha256 + '.jpg')
      fs.rmSync(thumb, { force: true })
      fs.rmSync(path.join(lib.root, 'analysis', old.sha256), { recursive: true, force: true })
      fs.rmSync(path.join(lib.root, '.import-' + old.sha256), { force: true })
    }
    win.webContents.send('library:changed', libraryInfo())
    return true
  })

  ipcMain.handle('assets:cover-set', async (_e, id: number): Promise<string | null> => {
    if (!lib || !win) throw new Error('素材库未打开')
    const detail = lib.db.detail(id)
    if (!detail || detail.kind !== 'text') throw new Error('只能为剧本设置封面')
    const res = await dialog.showOpenDialog(win, {
      title: '选择剧本封面',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }]
    })
    if (res.canceled || !res.filePaths[0]) return null
    const file = res.filePaths[0]
    const ext = path.extname(file).slice(1).toLowerCase()
    if (!EXT_KIND[ext] || EXT_KIND[ext] !== 'image') throw new Error('不支持的图片格式')
    const dir = path.join(lib.root, 'covers')
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(dir, `${id}-${Date.now()}.${ext}`)
    fs.copyFileSync(file, target)
    const old = lib.db.assetCoverRel(id)
    const rel = path.relative(lib.root, target).split(path.sep).join('/')
    lib.db.setAssetCover(id, rel)
    if (old && old !== rel) fs.rmSync(path.join(lib.root, old), { force: true })
    win.webContents.send('library:changed', libraryInfo())
    return mediaUrl(target)
  })

  ipcMain.handle('assets:cover-clear', (_e, id: number): boolean => {
    if (!lib) throw new Error('素材库未打开')
    const old = lib.db.assetCoverRel(id)
    if (!old) return false
    lib.db.setAssetCover(id, null)
    fs.rmSync(path.join(lib.root, old), { force: true })
    win?.webContents.send('library:changed', libraryInfo())
    return true
  })

  ipcMain.handle('assets:import', async (_e, kind?: 'image' | 'text'): Promise<ImportResult> => {
    const empty: ImportResult & { ids: number[] } = { imported: 0, duplicated: 0, failed: [], ids: [] }
    if (!lib || !win) return empty
    const typed = kind === 'image' || kind === 'text' ? kind : null
    const extensions = Object.keys(EXT_KIND).filter(ext => !typed || EXT_KIND[ext] === typed)
    const label = typed === 'image' ? '图片' : typed === 'text' ? '剧本' : '支持的素材'
    const res = await dialog.showOpenDialog(win, {
      title: typed === 'image' ? '导入图片' : typed === 'text' ? '导入剧本' : '导入素材',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: label, extensions }]
    })
    if (res.canceled || !res.filePaths.length) return empty
    const files = res.filePaths.filter(file => !typed || EXT_KIND[path.extname(file).slice(1).toLowerCase()] === typed)
    return importFilesIntoLibrary(files)
  })

  ipcMain.handle('ai:import-local', async (_e): Promise<ImportResult & { ids: number[] }> => {
    const empty: ImportResult & { ids: number[] } = { imported: 0, duplicated: 0, failed: [], ids: [] }
    if (!wb || !win) return empty
    const extensions = Object.keys(EXT_KIND).filter(ext => EXT_KIND[ext] === 'image')
    const res = await dialog.showOpenDialog(win, {
      title: '导入本地图片到工作台',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '图片', extensions }]
    })
    if (res.canceled || !res.filePaths.length) return empty
    return importFilesInto(wb, res.filePaths)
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

  ipcMain.handle('settings:update', (_e, patch: Partial<SettingsState>) => {
    const allowed: (keyof SettingsState)[] = [
      'engineDir', 'extraDirs', 'ffmpegPath', 'comfyDir', 'comfyPython', 'comfyPort', 'comfyAutoStart', 'comfyAutoDetect', 'comfyIdleMinutes', 'qwenModelDir', 'platforms', 'commands', 'requiredGroups', 'tagThreshold', 'filterOrder', 'notifications', 'themeMode', 'closeMode', 'compatibilityRender', 'agent', 'capabilities', 'media', 'mediaChannels', 'taskWorkspace', 'storyboard', 'subtitle', 'render'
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
    if (patch.notifications !== undefined) {
      next.notifications = normalizeNotificationPrefs({ ...settings.notifications, ...patch.notifications })
    }
    if (patch.agent !== undefined) {
      next.agent = normalizeAgentSettings({ ...settings.agent, ...patch.agent })
    }
    if (patch.commands !== undefined) {
      next.commands = normalizeSlashCommands(patch.commands)
    }
    if (patch.capabilities !== undefined) {
      next.capabilities = normalizeCapabilities({ ...settings.capabilities, ...patch.capabilities })
    }
    if (patch.taskWorkspace !== undefined) {
      next.taskWorkspace = normalizeTaskWorkspace({ ...settings.taskWorkspace, ...patch.taskWorkspace })
    }
    if (patch.storyboard !== undefined) {
      next.storyboard = normalizeStoryboardSettings({ ...settings.storyboard, ...patch.storyboard })
    }
    if (patch.media !== undefined) {
      next.media = normalizeMediaDefaults({ ...settings.media, ...patch.media })
    }
    if (patch.mediaChannels !== undefined) next.mediaChannels = normalizeMediaChannels(patch.mediaChannels)
    if (patch.subtitle !== undefined) next.subtitle = normalizeSubtitleStyle({ ...settings.subtitle, ...patch.subtitle })
    if (patch.render !== undefined) next.render = normalizeRenderSettings({ ...settings.render, ...patch.render }, settings.render)
    if (patch.comfyDir !== undefined) next.comfyDir = typeof patch.comfyDir === 'string' && patch.comfyDir ? patch.comfyDir : null
    if (patch.comfyPython !== undefined) next.comfyPython = typeof patch.comfyPython === 'string' && patch.comfyPython ? patch.comfyPython : null
    if (patch.comfyPort !== undefined) next.comfyPort = normalizeComfyPort(patch.comfyPort)
    if (patch.qwenModelDir !== undefined) next.qwenModelDir = typeof patch.qwenModelDir === 'string' && patch.qwenModelDir ? patch.qwenModelDir : null
    if (patch.platforms !== undefined) next.platforms = normalizePlatforms(patch.platforms)
    if (patch.comfyAutoStart !== undefined) next.comfyAutoStart = patch.comfyAutoStart !== false
    if (patch.compatibilityRender !== undefined) next.compatibilityRender = patch.compatibilityRender === true
    if (patch.comfyAutoDetect !== undefined) next.comfyAutoDetect = patch.comfyAutoDetect !== false
    if (patch.comfyIdleMinutes !== undefined) next.comfyIdleMinutes = normalizeComfyIdleMinutes(patch.comfyIdleMinutes)
    const aligned = alignMediaSettings(next.platforms, next.mediaChannels)
    next.platforms = aligned.platforms
    next.mediaChannels = aligned.mediaChannels
    settings = next
    saveSettings(settings)
    appLog('info', 'settings', '更新设置', { keys: allowed.filter(key => patch[key] !== undefined) })
    invalidateComponentCache()
    if (patch.platforms !== undefined || patch.media !== undefined || patch.mediaChannels !== undefined || patch.capabilities !== undefined) clearMediaRouteCliCache()
    rescheduleComfyIdleRelease()
    win?.webContents.send('settings:changed', settings)
    return settings
  })

  ipcMain.handle('task-workspace:info', () => taskWorkspaceManager.info())
  ipcMain.handle('task-workspace:list', (_e, sessionId: string) => {
    const handle = taskWorkspaceManager.locate(String(sessionId || ''))
    if (!handle) return { exists: false, items: [], usage: { bytes: 0, files: 0 } }
    const listed = taskWorkspaceManager.list(handle)
    const items = listed.items.map(item => {
      const kind = workspaceKind(item.path)
      let url: string | null = null
      try {
        const abs = taskWorkspaceManager.pathOf(handle, item.path, 'read').abs
        if (kind === 'image' || kind === 'video' || kind === 'audio') url = mediaUrl(abs)
      } catch {}
      return { ...item, name: path.basename(item.path), kind, url }
    })
    return { exists: true, items, truncated: listed.truncated, usage: taskWorkspaceManager.usage(handle) }
  })
  ipcMain.handle('task-workspace:read', (_e, sessionId: string, rel: string, maxChars?: number) => {
    const handle = taskWorkspaceManager.locate(String(sessionId || ''))
    if (!handle) throw new Error('工作区不存在')
    return taskWorkspaceManager.read(handle, String(rel || ''), Number(maxChars) || 12000, 0)
  })
  ipcMain.handle('task-workspace:pick-root', async () => {
    if (!win) return null
    const res = await dialog.showOpenDialog(win, { title: '选择任务工作区根目录', properties: ['openDirectory', 'createDirectory'] })
    return res.canceled || !res.filePaths.length ? null : res.filePaths[0]
  })
  ipcMain.handle('task-workspace:pick-read-dir', async () => {
    if (!win) return null
    const res = await dialog.showOpenDialog(win, { title: '添加只读授权目录', properties: ['openDirectory'] })
    return res.canceled || !res.filePaths.length ? null : res.filePaths[0]
  })
  ipcMain.handle('task-workspace:open', async () => {
    await shell.openPath(taskWorkspaceManager.root())
    return true
  })
  ipcMain.handle('task-workspace:cleanup', (_e, scope: string) => (scope === 'all' ? taskWorkspaceManager.cleanupAll() : taskWorkspaceManager.sweep()))
  ipcMain.handle('task-workspace:end-session', (_e, sessionId: string) => taskWorkspaceManager.clearTmpBySession(String(sessionId || '')))
  ipcMain.handle('task-workspace:reveal', (_e, sessionId: string, rel: string) => {
    const handle = taskWorkspaceManager.locate(String(sessionId || ''))
    if (!handle) return false
    try {
      const target = taskWorkspaceManager.pathOf(handle, String(rel || ''), 'read')
      if (!fs.existsSync(target.abs)) return false
      shell.showItemInFolder(target.abs)
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('task-workspace:copy-path', (_e, sessionId: string, rel: string) => {
    const handle = taskWorkspaceManager.locate(String(sessionId || ''))
    if (!handle) return null
    try {
      const abs = taskWorkspaceManager.absPath(handle, String(rel || ''))
      clipboard.writeText(abs)
      return abs
    } catch {
      return null
    }
  })

  ipcMain.handle('project-workspace:list', (_e, projectId: number) => {
    const pid = Number(projectId)
    const base = projectRootOf(pid)
    if (!base) return { exists: false, items: [] }
    const pending = new Set<string>()
    try {
      for (const row of wb!.db.db.prepare('SELECT rel_path FROM ai_project_orphan_files WHERE project_id = ?').all(pid) as { rel_path: string }[]) pending.add(row.rel_path)
    } catch {}
    const items = listProjectFiles(
      base,
      rel => rel === 'strips' || rel === 'review-tmp',
      rel => pending.has(`ai-projects/${pid}/${rel}`)
    )
    return { exists: fs.existsSync(base), items }
  })
  ipcMain.handle('project-workspace:read', (_e, projectId: number, rel: string, maxChars?: number) => {
    const target = projectRelative(Number(projectId), rel)
    const limit = Math.max(200, Math.min(200000, Number(maxChars) || 20000))
    const text = fs.readFileSync(target.abs, 'utf8')
    return { path: target.rel, text: text.slice(0, limit), bytes: Buffer.byteLength(text), eof: text.length <= limit }
  })
  ipcMain.handle('project-workspace:reveal', (_e, projectId: number, rel: string) => {
    try {
      const target = projectRelative(Number(projectId), rel)
      if (!fs.existsSync(target.abs)) return false
      shell.showItemInFolder(target.abs)
      return true
    } catch {
      return false
    }
  })
  ipcMain.handle('project-workspace:copy-path', (_e, projectId: number, rel: string) => {
    try {
      const target = projectRelative(Number(projectId), rel)
      clipboard.writeText(target.abs)
      return target.abs
    } catch {
      return null
    }
  })

  ipcMain.handle('capabilities:list', () => capabilityManager.list())
  ipcMain.handle('capabilities:scan', () => capabilityManager.scan())
  ipcMain.handle('capabilities:install-mcp', (_e, items) => capabilityManager.installMcp(Array.isArray(items) ? items : []))
  ipcMain.handle('capabilities:install-skill-dir', (_e, dir: string) => capabilityManager.installSkillDir(String(dir)))
  ipcMain.handle('capabilities:install-skills', (_e, items) => capabilityManager.installSkills(Array.isArray(items) ? items : []))
  ipcMain.handle('capabilities:update-mcp', (_e, id: string, patch) => capabilityManager.updateMcp(String(id), patch || {}))
  ipcMain.handle('capabilities:remove-mcp', (_e, id: string) => capabilityManager.removeMcp(String(id)))
  ipcMain.handle('capabilities:update-skill', (_e, id: string, patch) => capabilityManager.updateSkill(String(id), patch || {}))
  ipcMain.handle('capabilities:remove-skill', (_e, id: string) => capabilityManager.removeSkill(String(id)))
  ipcMain.handle('capabilities:load-mcp', (_e, id: string) => capabilityManager.loadMcp(String(id)))
  ipcMain.handle('capabilities:oauth-start', async (_e, id: string, openBrowser = true) => {
    const config = settings.capabilities.mcpServers.find(server => server.id === String(id))
    if (!config) throw new Error('MCP 服务器不存在')
    if (config.authMode !== 'oauth') throw new Error('该服务器未启用 OAuth')
    if (!config.url) throw new Error('MCP 缺少 URL')
    return startOAuth(config, openBrowser !== false)
  })
  ipcMain.handle('capabilities:oauth-status', (_e, id: string) => oauthStatus(String(id)))
  ipcMain.handle('capabilities:oauth-clear', (_e, id: string) => { clearOAuth(String(id)); return true })

  ipcMain.handle('capabilities:unload-mcp', (_e, id: string) => capabilityManager.unloadMcp(String(id)))
  ipcMain.handle('capabilities:load-skill', (_e, id: string) => capabilityManager.loadSkill(String(id)))
  ipcMain.handle('capabilities:unload-skill', (_e, id: string) => capabilityManager.unloadSkill(String(id)))
  ipcMain.handle('capabilities:call', (_e, id: string, tool: string, args?: Record<string, unknown>) => capabilityManager.callMcp(String(id), String(tool), args || {}))
  ipcMain.handle('capabilities:request-install', (_e, kind: string, name: string, config?: unknown) => capabilityManager.requestInstall(kind === 'mcp' ? 'mcp' : 'skill', String(name), config))
  ipcMain.handle('capabilities:approve-call', (_e, requestId: string, allow: boolean) => capabilityManager.approveToolCall(String(requestId), allow !== false))
  ipcMain.handle('capabilities:approve-install', (_e, requestId: string) => capabilityManager.approveInstall(String(requestId)))
  ipcMain.handle('capabilities:deny-install', (_e, requestId: string) => capabilityManager.denyInstall(String(requestId)))
  ipcMain.handle('capabilities:skill-text', (_e, id: string) => capabilityManager.skillText(String(id)))
  ipcMain.handle('capabilities:skill-resource', (_e, id: string, relPath: string) => capabilityManager.skillResource(String(id), String(relPath || '')))
  ipcMain.handle('capabilities:tool-approvals', () => lib?.db.toolApprovals() || [])
  ipcMain.handle('capabilities:clear-tool-approval', (_e, id: number) => { lib?.db.clearToolApproval(Number(id)); return lib?.db.toolApprovals() || [] })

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
  ipcMain.handle('log:write', (_e, level: unknown, scope: unknown, message: unknown, data?: unknown) => appLogWrite(level, scope, message, data))
  ipcMain.handle('log:open', async () => {
    const dir = appLogDir()
    if (!dir) return false
    await shell.openPath(dir)
    return true
  })
  ipcMain.handle('db-backup:list', () => dbBackupState())
  ipcMain.handle('db-backup:create', () => createManualDbBackups())
  ipcMain.handle('db-backup:reveal', (_e, scope: DbBackupScope, name: string) => {
    if (scope !== 'library' && scope !== 'workbench') return false
    const found = findDbBackup(scope, String(name || ''))
    if (!found) return false
    shell.showItemInFolder(found.item.file)
    return true
  })
  ipcMain.handle('db-backup:restore', (_e, scope: DbBackupScope, name: string) => {
    if (scope !== 'library' && scope !== 'workbench') throw new Error('未知的数据库类型')
    return restoreDbBackup(scope, String(name || ''))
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
        push('comfy', 'ComfyUI 后端', status?.reachable ? 'ok' : 'fail',
          status?.reachable ? `已连接 ${status.version || ''}${status.managed ? ' · 应用启动' : ''}` : (backendError || '未运行且无法启动'))
        if (status?.reachable) {
          const core = (status.nodes || []).filter((n: any) => !n.custom)
          const missingCore = core.filter((n: any) => !n.present).map((n: any) => n.name)
          push('nodes', 'ComfyUI 核心节点', missingCore.length ? 'fail' : 'ok',
            missingCore.length ? `缺少 ${missingCore.join('、')}；请在 ComfyUI 中更新到含 Qwen-Image 2.1 节点的版本` : '全部就绪')
        } else {
          push('nodes', 'ComfyUI 核心节点', 'unknown', 'ComfyUI 未运行，无法检测节点')
        }
        push('qwen', 'Qwen-Image 2.1 模型', status?.registry?.available ? 'ok' : 'fail',
          status?.registry?.available ? String(status.registry.dir) : (status?.registry?.reason || '未找到模型目录'))
        if (status?.registry?.available && !status.registry.pathsConfigured) {
          push('paths', 'Qwen 模型路径映射', 'warn', '路径尚未写入 ComfyUI，重启应用启动的 ComfyUI 后生效')
        }
      context.update(100, '检查完成')
      return { items, checkedAt: new Date().toISOString() }
    }
  }))
  ipcMain.handle('components:catalog', () => getDownloadStates(settings))
  ipcMain.handle('components:download', async (_e, id: string) => {
    const emit = () => win?.webContents.send('components:download', getDownloadStates(settings))
    emit()
    await startDownload(settings, id, emit)
    return getDownloadStates(settings)
  })
  ipcMain.handle('components:cancel', (_e, id: string) => cancelDownload(settings, id))
  ipcMain.handle('components:pick-dir', async (_e, kind: 'engine' | 'extra') => {
    if (!win) return null
    const report = kind === 'extra' ? null : await scanComponents(settings)
    const defaultPath = kind === 'engine'
      ? (directoryIfExists(settings.engineDir) || directoryIfExists(report?.engineDir))
      : lastExistingDirectory(settings.extraDirs)
    const res = await dialog.showOpenDialog(win, {
      title: kind === 'engine' ? '更改媒体组件目录' : '添加搜索目录',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath
    })
    if (res.canceled || !res.filePaths.length) return null
    const dir = res.filePaths[0]
    if (kind === 'engine') settings = { ...settings, engineDir: dir, ffmpegPath: null }
    else if (!settings.extraDirs.includes(dir)) settings = { ...settings, extraDirs: [...settings.extraDirs, dir] }
    saveSettings(settings)
    invalidateComponentCache()
    win?.webContents.send('settings:changed', settings)
    return settings
  })
  ipcMain.handle('components:select', (_e, patch: Partial<Pick<SettingsState, 'ffmpegPath'>>) => {
    settings = { ...settings, ...patch }
    saveSettings(settings)
    invalidateComponentCache()
    win?.webContents.send('settings:changed', settings)
    return settings
  })

  ipcMain.handle('analysis:summary-lock', (_e, assetId: number, locked: boolean) => {
    if (!lib) return false
    lib.db.setAiSummaryLocked(assetId, locked)
    return true
  })
  ipcMain.handle('analysis:set-summary', (_e, assetId: number, text: string | null) => {
    if (!lib) return false
    return lib.db.setAiSummaryManual(assetId, text)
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

function logProcessFailure(scope: string, message: string, error: unknown): void {
  const err = error instanceof Error ? error : null
  const data = err
    ? { name: err.name, message: err.message.slice(0, 1000), stack: String(err.stack || '').slice(0, 4000) }
    : { detail: String((error as any)?.message || error || '').slice(0, 1000) }
  appLog('error', scope, message, data)
  console.error(`[${scope}] ${message}`, error)
}

app.whenReady().then(() => {
  initAppLogger(path.join(app.getPath('userData'), 'logs'))
  appLog('info', 'app', '应用启动', { version: app.getVersion(), platform: process.platform })
  process.on('uncaughtException', error => logProcessFailure('process', '主进程未捕获异常', error))
  process.on('unhandledRejection', reason => logProcessFailure('process', '主进程未处理 Promise 拒绝', reason))
  app.on('child-process-gone', (_event, details: any) => {
    appLog('error', 'process', '子进程异常退出', { type: details?.type, reason: details?.reason, exitCode: details?.exitCode })
  })
  restoreTaskQueue()
  nativeTheme.themeSource = settings.themeMode === 'auto' ? 'system' : settings.themeMode
  nativeTheme.on('updated', () => {
    win?.webContents.send('theme:changed', nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
  })

  protocol.handle('media', (req) => {
    const u = new URL(req.url)
    const p = decodeURIComponent(u.searchParams.get('p') || '')
    if ((!insideLibrary(p) && !insideWorkbench(p) && !insideIndividuals(p) && !insideTaskWorkspace(p)) || !fs.existsSync(p)) return new Response('not found', { status: 404 })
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

  openWorkbenchAt(path.join(userRoot(), 'AI工作台'))
  migrateWorkbenchFrom(path.join(userRoot(), '素材库'))
  if (settings.lastLibrary && path.resolve(settings.lastLibrary) !== path.resolve(userRoot(), '素材库')) migrateWorkbenchFrom(settings.lastLibrary)
  registerIpc()
  try { taskWorkspaceManager.sweep() } catch {}
  try { sweepTmp() } catch {}
  try { sweepProjectFiles() } catch {}
  const taskWorkspaceSweepTimer = setInterval(() => { try { taskWorkspaceManager.sweep(); sweepProjectFiles() } catch {} }, 60 * 60 * 1000)
  taskWorkspaceSweepTimer.unref?.()
  setTaskListener(tasks => {
    win?.webContents.send('tasks:changed', tasks)
    rescheduleComfyIdleRelease(tasks)
  })
  agentRuntime.resumeBackgroundWatchers()
  setResourceSwitchHook(async (from, to) => {
    if (from === 'comfy' && to === 'llm') await releaseManagedComfyModels()
  })
  if (process.platform === 'win32') app.setAppUserModelId('com.gengsucai.app')
  ensureWindowsIdentity()
  createWindow()
  if (!TEST_HIDDEN) createTray()

  if (startLibrary) {
    try { openLibraryAt(startLibrary) } catch (error) { console.error('openLibrary failed', error) }
  }
  scheduleAutoDbBackups()
  const autoBackupInterval = setInterval(() => { try { ensureAutoDbBackups() } catch {} }, 60 * 60 * 1000)
  autoBackupInterval.unref?.()
  const restartGoalTimer = setTimeout(() => { try { agentRuntime.recoverGoalsAfterRestart() } catch {} }, 1200)
  restartGoalTimer.unref?.()

  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow() })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && quitting) app.quit()
})

app.on('before-quit', () => {
  quitting = true
  appLog('info', 'app', '应用退出')
  cancelAllTasks(); flushTaskQueue(); stopManagedComfy(); resetAnalysis(); capabilityManager.stopAll()
  try { taskWorkspaceManager.clearAllTmp() } catch {}
})

app.on('will-quit', () => {
  try { lib?.db.close() } catch {}
  try { wb?.db.close() } catch {}
})
