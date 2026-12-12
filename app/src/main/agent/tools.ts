import type { LibraryDB } from '../db'
import { saveGeneratedDataUrl } from '../generated-image'
import type { IndividualDB } from '../individuals'
import type { SettingsState } from '../../shared/types'
import type { AgentQuestionAnswer, AgentQuestionRequest, AgentRef } from '../../shared/agent'
import type { AiOutlineApplyInput, AiOutlineShotPatch, AiProjectPatch } from '../../shared/ai'
import { AI_ASPECT_RATIOS, AI_RESOLUTION_OPTIONS, composeProjectScript, castRefRel } from '../../shared/ai'
import { IMAGE_SHEET_LIMITS, SHEET_VIEW_LABELS, normalizeSheetViews } from '../../shared/image-sheet'
import { composeImageSheet } from '../image-sheet'
import { readImageSize } from '../../shared/image-meta'
import type { ProviderToolSchema } from './provider'
import { getTasks } from '../tasks'
import type { CapabilityManager } from '../capabilities/manager'
import type { PlatformManager } from '../platforms'
import { platformResultKind } from '../../shared/platform'
import type { TaskWorkspaceManager, WorkspaceHandle } from '../task-workspace'
import { ARTIFACT_LIMITS, PLATFORM_LIMITS, TOOL_LIMITS, TURN_LIMITS } from './limits'
import { WORKSPACE_TOOLS } from './task-workspace-tools'
import { WORKSPACE_RUN_TOOL } from './workspace-run'
import { openWebPage } from './web-open'
import { UI_TOOLS } from './ui-tools'
import { CAPABILITY_TOOLS } from './capability-tools'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { buildAiPack } from '../ai-pack'
import { mediaUrl } from '../../shared/media-url'

function safeMediaSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_')
}

function collectMcpMedia(value: unknown, out: string[], seen = new Set<string>(), depth = 0): void {
  if (depth > 8 || value == null) return
  if (typeof value === 'string') {
    const match = /^(freevideo-image\/[^\/:]+\.(?:png|jpe?g|webp)|FreeVideo\/[^\/:]+\/[^\/:]+\/video\.mp4)$/i.exec(value.trim())
    if (match && !seen.has(match[1])) { seen.add(match[1]); out.push(match[1]) }
    return
  }
  if (Array.isArray(value) || typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) collectMcpMedia(item, out, seen, depth + 1)
  }
}

function materializeMcpMedia(ctx: ToolContext, serverRef: string, data: unknown): { files: { path: string; bytes: number; kind: string }[]; warnings: string[] } {
  const files: { path: string; bytes: number; kind: string }[] = []
  const warnings: string[] = []
  if (!ctx.taskWorkspace || !ctx.capabilities) return { files, warnings }
  const caps = ctx.capabilities.list().mcpServers
  const config = caps.find(item => item.id === serverRef || item.name.toLowerCase() === serverRef.toLowerCase())
  const args = Array.isArray((config as any)?.args) ? (config as any).args as string[] : []
  const rootIndex = args.findIndex(value => value === '--root')
  const root = rootIndex >= 0 ? String(args[rootIndex + 1] || '') : ''
  if (!root) return { files, warnings }
  const comfyDir = path.dirname(root)
  const sources: string[] = []
  collectMcpMedia(data, sources)
  if (!sources.length) return { files, warnings }
  const handle = ctx.taskWorkspace.ensure(ctx.sessionId, ctx.projectId)
  for (const source of sources) {
    const absolute = source.startsWith('freevideo-image/')
      ? path.join(comfyDir, 'input', ...source.split('/'))
      : path.join(comfyDir, 'output', ...source.split('/'))
    if (!fs.existsSync(absolute)) { warnings.push(`媒体文件不存在：${source}`); continue }
    const rel = `out/mcp/${safeMediaSegment(config?.name || 'mcp')}/${source.split('/').map(safeMediaSegment).join('/')}`
    try {
      const saved = ctx.taskWorkspace.exportFile(handle, rel, absolute)
      files.push({ path: saved.path, bytes: saved.bytes, kind: /\.(mp4|webm|mov)$/i.test(source) ? 'video' : 'image' })
    } catch (error: any) {
      warnings.push(`${source}：${error?.message || '复制失败'}`)
    }
  }
  return { files, warnings }
}

async function downloadPlatformMedia(ctx: ToolContext, result: { platform: string; taskId: string; state: string; urls: string[] }, kindHint?: string): Promise<{ paths: string[]; previewUrls: string[]; previewSizes: number[]; warnings: string[] }> {
  const paths: string[] = []
  const sizes: number[] = []
  const warnings: string[] = []
  if (!ctx.taskWorkspace || result.state !== 'succeeded') return { paths, previewUrls: [], previewSizes: [], warnings }
  const urls = (result.urls || []).filter(url => /^https?:\/\//i.test(url)).slice(0, 4)
  if (!urls.length) return { paths, previewUrls: [], previewSizes: [], warnings }
  const handle = ctx.taskWorkspace.ensure(ctx.sessionId, ctx.projectId)
  const downloads = urls.map(async (url, index) => {
    const clean = url.split(/[?#]/)[0]
    const guessed = platformResultKind(clean)
    const kind = guessed === 'video' && (kindHint === 'image' || kindHint === 'audio') ? kindHint : guessed
    const ext = (/\.([a-z0-9]{2,5})$/i.exec(clean)?.[1] || (kind === 'image' ? 'png' : kind === 'audio' ? 'mp3' : 'mp4')).toLowerCase()
    const rel = `out/platform/${safeMediaSegment(result.platform)}/${safeMediaSegment(result.taskId)}-${index + 1}.${ext}`
    if (fs.existsSync(path.join(handle.dir, rel))) return { path: rel, bytes: fs.statSync(path.join(handle.dir, rel)).size }
    const res = await fetch(url, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(180000)]) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length > 300 * 1024 * 1024) throw new Error('结果超过 300MB')
    const saved = ctx.taskWorkspace!.writeBuffer(handle, rel, buffer)
    return { path: saved.path, bytes: saved.bytes }
  })
  const settled = await Promise.allSettled(downloads)
  for (const [index, item] of settled.entries()) {
    if (item.status === 'fulfilled') {
      paths.push(item.value.path)
      sizes.push(Number(item.value.bytes) || 0)
    } else {
      warnings.push(`${urls[index].slice(0, 120)}：${item.reason?.message || '下载失败'}`)
    }
  }
  return { paths, previewUrls: paths.map(rel => mediaUrl(path.join(handle.dir, rel))), previewSizes: sizes, warnings }
}

function freeVideoInputDir(ctx: ToolContext, serverRef: string): string {
  const config = ctx.capabilities?.list().mcpServers.find(item => item.id === serverRef || item.name.toLowerCase() === serverRef.toLowerCase())
  const args = Array.isArray((config as any)?.args) ? (config as any).args as string[] : []
  const index = args.findIndex(value => value === '--root')
  const root = index >= 0 ? String(args[index + 1] || '') : ''
  if (!root) return ''
  return path.join(path.dirname(root), 'input', 'freevideo-image')
}

function stageFreeVideoImage(ctx: ToolContext, inputDir: string, value: unknown): string {
  if (!inputDir || typeof value !== 'string') return String(value || '')
  const raw = value.trim()
  if (!raw || /^freevideo-image\//i.test(raw)) return raw
  const handle = ctx.taskWorkspace?.ensure(ctx.sessionId, ctx.projectId)
  const candidates = path.isAbsolute(raw)
    ? [path.resolve(raw)]
    : [path.resolve(handle?.dir || '.', raw), path.resolve(handle?.dir || '.', 'out', raw), path.resolve(raw)]
  const source = candidates.find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile())
  if (!source) return raw
  fs.mkdirSync(inputDir, { recursive: true })
  const ext = (path.extname(source).toLowerCase() || '.png').replace(/[^.a-z0-9]/g, '')
  const digest = crypto.createHash('sha1').update(`${source}:${fs.statSync(source).size}`).digest('hex').slice(0, 16)
  const name = `${digest}${ext}`
  const target = path.join(inputDir, name)
  if (!fs.existsSync(target)) fs.copyFileSync(source, target)
  return `freevideo-image/${name}`
}

function stageFreeVideoArguments(ctx: ToolContext, serverRef: string, tool: string, args: Record<string, unknown>): Record<string, unknown> {
  if (!/generate_image/i.test(tool)) return args
  const inputDir = freeVideoInputDir(ctx, serverRef)
  if (!inputDir) return args
  const next: Record<string, unknown> = { ...args }
  if (Array.isArray(next.people)) {
    next.people = (next.people as any[]).map(person => person && typeof person === 'object'
      ? { ...person, image: person.image ? stageFreeVideoImage(ctx, inputDir, person.image) : person.image }
      : person)
  }
  if (next.scene_image) next.scene_image = stageFreeVideoImage(ctx, inputDir, next.scene_image)
  if (Array.isArray(next.images)) {
    next.images = (next.images as any[]).map(item => typeof item === 'object' && item?.file
      ? { ...item, file: stageFreeVideoImage(ctx, inputDir, item.file) }
      : stageFreeVideoImage(ctx, inputDir, item))
  }
  return next
}

export interface ToolContext {
  db: LibraryDB
  material?: LibraryDB | null
  individuals: IndividualDB | null
  settings: SettingsState
  projectId: number
  sessionId: string
  turnId: string
  signal: AbortSignal
  refs: AgentRef[]
  enqueueAnalysis?: (assetIds: number[], force?: boolean) => number
  enqueueOutlineFrame?: (outlineId: number, target: 'first' | 'last') => string
  artifactSlice?: (artifactId: number, offset: number, length: number) => { text: string; total: number } | null
  capabilities: CapabilityManager | null
  platforms?: PlatformManager | null
  taskWorkspace: TaskWorkspaceManager | null
  uiAction?: (action: Record<string, unknown>) => void
  askUser?: (request: AgentQuestionRequest) => Promise<AgentQuestionAnswer>
  delegate?: (task: string, context?: string) => Promise<{ summary: string; tools: string[]; steps: number; limitHit: boolean }>
  scheduleWake?: (request: { reason: string; delayMs?: number; waitForTasks?: boolean; timeoutMs?: number }) => { scheduled: boolean; reason: string }
  background?: {
    submit: (spec: {
      label: string
      detail?: string
      jobRef?: string | null
      run: (ctx: { signal: AbortSignal; update: (progress: number, detail?: string) => void }) => Promise<unknown>
      cancel?: () => void
      resultText: (result: unknown) => string
    }) => number
  }
  skillRoot?: string
  importFiles?: (files: string[]) => Promise<{ imported: number; duplicated: number; failed: { file: string; reason: string }[]; ids: number[]; created: number[] }>
  loadTools?: (names: string[]) => { loaded: ProviderToolSchema[]; unknown: string[] }
}

export type ToolEntityKind = 'project' | 'episode' | 'scene' | 'shot' | 'cast' | 'asset' | 'individual' | 'task' | 'artifact'

export interface ToolEntityRef {
  kind: ToolEntityKind
  id: number | string
  label?: string
}

export interface ToolChangeSet {
  created: ToolEntityRef[]
  updated: ToolEntityRef[]
  deleted: ToolEntityRef[]
}

export interface ToolResult {
  summary: string
  data?: unknown
  changed?: ToolChangeSet
  warnings?: string[]
  meta?: { artifactId?: number; truncated?: boolean; nextOffset?: number; total?: number }
}

export interface ToolSpec {
  name: string
  description: string
  permission: 'read' | 'write' | 'destructive' | 'async'
  inputSchema: Record<string, unknown>
  run: (ctx: ToolContext, args: any) => Promise<ToolResult>
}

function obj(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false }
}

function entity(kind: ToolEntityKind, id: number | string, label?: string): ToolEntityRef {
  return label ? { kind, id, label } : { kind, id }
}

function changeSet(created: ToolEntityRef[] = [], updated: ToolEntityRef[] = [], deleted: ToolEntityRef[] = []): ToolChangeSet | undefined {
  return created.length || updated.length || deleted.length ? { created, updated, deleted } : undefined
}

async function mapLimit<T, R>(items: T[], limit: number, run: (item: T, index: number) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length)
  let cursor = 0
  const worker = async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      try { results[index] = { status: 'fulfilled', value: await run(items[index], index) } }
      catch (reason) { results[index] = { status: 'rejected', reason } }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, () => worker()))
  return results
}

function inputFile(ctx: ToolContext, value: unknown, label: string): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) throw new Error(`${label}不能为空`)
  if (path.isAbsolute(raw)) {
    const abs = path.resolve(raw)
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new Error(`${label}不存在：${raw}。脚本返回的路径应直接复制；工作区文件请传相对路径（如 out/audio/xxx.wav）。`)
    }
    return abs
  }
  if (!ctx.taskWorkspace) {
    throw new Error(`${label}需要工作区相对路径（${raw}），但当前没有任务工作区；请传绝对路径。`)
  }
  const handle = ctx.taskWorkspace.ensure(ctx.sessionId, ctx.projectId)
  const candidates = /^(in|out|tmp|source)[\\/]/i.test(raw) ? [raw] : [raw, `out/${raw}`, `in/${raw}`, `tmp/${raw}`]
  for (const candidate of candidates) {
    try {
      const resolved = ctx.taskWorkspace.pathOf(handle, candidate, 'read')
      if (fs.existsSync(resolved.abs) && fs.statSync(resolved.abs).isFile()) return resolved.abs
    } catch {}
  }
  throw new Error(`${label}不在工作区：${raw}。可写区域是 in/、out/、tmp/；脚本 cwd 是 out/，请传脚本返回的路径或 out/… 相对路径。`)
}

function safeSheetName(value: string): string {
  return value.replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim().slice(0, 40) || 'sheet'
}

function sheetStamp(): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

function uniqueSheetOutput(manager: TaskWorkspaceManager, handle: WorkspaceHandle, desired: string): { abs: string; rel: string } {
  const parsed = path.posix.parse(desired.replace(/\\/g, '/'))
  let candidate = parsed.base ? path.posix.join(parsed.dir, parsed.base) : desired
  let index = 2
  for (;;) {
    const resolved = manager.pathOf(handle, candidate, 'write')
    if (!fs.existsSync(resolved.abs)) return { abs: resolved.abs, rel: resolved.rel }
    candidate = path.posix.join(parsed.dir, `${parsed.name}-${index++}${parsed.ext}`)
  }
}



function isFreeVideoServer(ctx: ToolContext, serverRef: string): boolean {
  const config = ctx.capabilities?.list().mcpServers.find(item => item.id === serverRef || item.name.toLowerCase() === serverRef.toLowerCase())
  return !!config && /freevideo/i.test(config.name)
}

function unwrapFreeVideoJob(data: unknown): any | null {
  if (!data || typeof data !== 'object') return null
  const value = data as any
  if (value.job && typeof value.job === 'object') return value.job
  if (Array.isArray(value.jobs) && value.jobs.length === 1) return value.jobs[0]
  return value
}

const JOB_SETTLED = /^(succeeded|failed|cancelled|interrupted)$/i

function freeVideoJobText(view: any, label: string): string {
  const result = view?.result ?? view?.output ?? null
  if (result && typeof result === 'object') {
    const path = result.path || result.file || result.video?.path || result.clip?.path || ''
    const url = result.url || result.video?.url || ''
    if (path) return `${label}：成片 ${path}${url ? `（${url}）` : ''}`
    if (url) return `${label}：视频 ${url}`
    return `${label}：${JSON.stringify(result).slice(0, 600)}`
  }
  return `${label}：${String(view?.message || view?.status || '完成')}`
}

// 任务队列对账：串行队列里 queued 只是等待，不代表已开始；长时间无心跳的 running 要标出来
const TASK_STALE_MS = 120_000

function compactTaskView(task: ReturnType<typeof getTasks>[number]) {
  return {
    id: task.id,
    kind: task.kind,
    label: task.label,
    detail: task.detail,
    status: task.status,
    progress: task.progress,
    jobRef: task.jobRef,
    projectId: task.projectId,
    idleSec: Math.max(0, Math.round((Date.now() - task.updatedAt) / 1000)),
    error: task.error || undefined
  }
}

const FREEVIDEO_LISTING_TOOLS = new Set(['freevideo_jobs', 'freevideo_imports'])

function collectMediaPaths(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 8 || value == null || out.length >= 60) return out
  if (typeof value === 'string') {
    const clean = value.trim()
    if (/\.(mp4|webm|mov|png|jpe?g|webp|wav|mp3|m4a)$/i.test(clean) || /^(freevideo-image|FreeVideo)\//.test(clean)) out.push(clean)
    return out
  }
  if (Array.isArray(value) || typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) collectMediaPaths(item, out, depth + 1)
  }
  return out
}

function compactFreeVideoJobs(data: unknown): unknown {
  const value = data as any
  const jobs: any[] | null = Array.isArray(value?.jobs) ? value.jobs : Array.isArray(data) ? data : null
  if (!jobs) return data
  const rows = jobs.map(job => ({
    id: job?.id ?? null,
    kind: job?.kind ?? null,
    label: String(job?.label ?? job?.name ?? '').slice(0, 80) || null,
    status: job?.status ?? null,
    progress: Number.isFinite(Number(job?.progress)) ? Number(job.progress) : null,
    message: job?.message ? String(job.message).slice(0, 160) : null,
    error: job?.error ? String(job.error).slice(0, 160) : null,
    outputs: [...new Set(collectMediaPaths(job))].slice(0, 6)
  }))
  const extra: Record<string, unknown> = {}
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'jobs') continue
      if (item == null || ['string', 'number', 'boolean'].includes(typeof item)) extra[key] = typeof item === 'string' ? item.slice(0, 200) : item
    }
  }
  return { total: rows.length, jobs: rows, ...extra, note: '列表已精简；单个任务详情用 freevideo_job {id, wait:0} 查询。' }
}

function freeVideoJobsSummary(data: any): string {
  const jobs: any[] = Array.isArray(data?.jobs) ? data.jobs : []
  const count = (pattern: RegExp) => jobs.filter(job => pattern.test(String(job?.status || ''))).length
  return `共 ${jobs.length} 个任务：运行/排队 ${count(/^(waiting|queued|running|cancelling)$/i)}，完成 ${count(/^succeeded$/i)}，失败/取消 ${count(/^(failed|cancelled|interrupted)$/i)}`
}

const PROJECT_SECTIONS = ['shots', 'script', 'cast'] as const
type ProjectSection = (typeof PROJECT_SECTIONS)[number]

function projectLimits() {
  return { episodes: 'unlimited', scenes: 'unlimited', shots: 'unlimited' }
}

function normalizeProjectSections(input: unknown): ProjectSection[] {
  if (input == null) return []
  if (!Array.isArray(input)) throw new Error(`sections 需要数组，可选值：${PROJECT_SECTIONS.join('、')}`)
  const picked: ProjectSection[] = []
  for (const value of input) {
    if (!PROJECT_SECTIONS.includes(value as ProjectSection)) {
      throw new Error(`未知的 sections 项「${String(value)}」；可选值：${PROJECT_SECTIONS.join('、')}`)
    }
    const section = value as ProjectSection
    if (!picked.includes(section)) picked.push(section)
  }
  return picked
}

function projectOutline(bundle: any, full = false) {
  return bundle.nodes.map((node: any) => full
    ? { id: node.id, parentId: node.parentId, kind: node.kind, sort: node.sort, title: node.title, synopsis: node.synopsis, sourceKind: node.sourceKind, sourceAssetId: node.sourceAssetId }
    : { id: node.id, parentId: node.parentId, kind: node.kind, sort: node.sort, title: node.title })
}

function projectCastList(bundle: any) {
  return bundle.cast.map((role: any) => ({ id: role.id, name: role.name, kind: role.kind || 'role' }))
}

function projectFullCast(bundle: any) {
  return bundle.cast.map((role: any) => ({
    id: role.id,
    name: role.name,
    kind: role.kind || 'role',
    description: role.description ?? null,
    sceneNodeId: role.sceneNodeId ?? null,
    voiceSpec: role.voiceSpec ?? null,
    voiceRel: role.voiceRel ?? null,
    refs: (role.refs || []).map((ref: any) => typeof ref === 'string'
      ? { relPath: ref, view: null, sheet: false }
      : { relPath: ref.relPath, view: ref.view ?? null, sheet: ref.sheet === true })
  }))
}

function projectCounts(bundle: any) {
  const kind = (value: string) => bundle.nodes.filter((node: any) => node.kind === value).length
  return {
    episodes: kind('episode'),
    scenes: kind('scene'),
    nodes: bundle.nodes.length,
    shots: bundle.shots.length,
    cast: bundle.cast.length
  }
}

function projectSettings(bundle: any) {
  return {
    id: bundle.project.id,
    name: bundle.project.name,
    projectType: bundle.project.projectType,
    targetModel: bundle.project.targetModel,
    aspectRatio: bundle.project.aspectRatio,
    resolution: bundle.project.resolution,
    note: bundle.project.note || ''
  }
}

function projectSnapshot(ctx: ToolContext, sections: ProjectSection[] = [], fullNodes = false) {
  const bundle = ctx.db.getAiOutlineBundle(ctx.projectId)
  if (!bundle) throw new Error('项目不存在')
  const data: any = {
    project: projectSettings(bundle),
    counts: projectCounts(bundle),
    nodes: projectOutline(bundle, fullNodes),
    cast: projectCastList(bundle),
    limits: projectLimits()
  }
  const wanted = new Set(sections)
  if (wanted.has('shots')) {
    data.shots = bundle.shots.map(shot => ({ outlineId: shot.outlineId, title: shot.title, durationMs: shot.durationMs, firstRel: shot.firstRel, lastRel: shot.lastRel, refs: shot.refs, sourceAssetId: shot.sourceAssetId, positivePrompt: shot.positivePrompt, dialogue: shot.dialogueLines, direction: shot.direction }))
  }
  if (wanted.has('script')) data.project.script = composeProjectScript(bundle)
  if (wanted.has('cast')) data.cast = projectFullCast(bundle)
  return { bundle, data }
}

export const TOOLS: ToolSpec[] = [
  {
    name: 'project_get',
    description: '读取当前项目。默认只返回摘要：项目设置、集/场/镜头标题、角色名称与统计；需要细节时用 sections 按需取 shots（镜头剧本、台词、调度、首尾帧相对路径、引用）、script（派生整体剧本）或 cast（角色描述、音色、参考图相对路径）。帧文件只给相对路径，交给脚本时先拼任务工作区或项目帧目录。',
    permission: 'read',
    inputSchema: obj({
      sections: {
        type: 'array',
        items: { type: 'string', enum: [...PROJECT_SECTIONS] },
        uniqueItems: true,
        maxItems: PROJECT_SECTIONS.length,
        description: '按需附加的明细段：shots=镜头详情，script=派生整体剧本，cast=角色参考与音色。不传只返回摘要。'
      }
    }),
    async run(ctx, args) {
      const sections = normalizeProjectSections(args?.sections)
      const { data } = projectSnapshot(ctx, sections)
      if (!sections.length) data.note = '这是摘要；需要镜头详情、整体剧本或角色参考时，用 sections 传 shots/script/cast。'
      return {
        summary: `项目「${data.project.name}」：${data.counts.episodes} 集、${data.counts.scenes} 场、${data.counts.shots} 个镜头、${data.counts.cast} 个角色。`,
        data
      }
    }
  },
  {
    name: 'project_export',
    description: '把当前项目的完整剧本快照（设置、集/场/镜、结构化台词与调度、角色音色与参考、融合剧本）写成工作区 JSON 文件，供技能脚本读取。路径均为相对路径。只写工作区，不修改素材库。',
    permission: 'write',
    inputSchema: obj({
      path: { type: 'string' }
    }),
    async run(ctx, args) {
      if (!ctx.taskWorkspace) throw new Error('当前没有任务工作区；请先启动 Agent 会话')
      const rel = String(args?.path || 'tmp/project.json')
      const handle = ctx.taskWorkspace.ensure(ctx.sessionId, ctx.projectId)
      const { data } = projectSnapshot(ctx, [...PROJECT_SECTIONS], true)
      const saved = ctx.taskWorkspace.write(handle, rel, JSON.stringify(data, null, 1))
      return {
        summary: `项目快照已导出 ${saved.path}（${data.counts.nodes} 个节点、${data.counts.shots} 个镜头）。`,
        data: { path: saved.path, bytes: saved.bytes, nodes: data.counts.nodes, shots: data.counts.shots, cast: data.counts.cast }
      }
    }
  },
  {
    name: 'library_search',
    description: '搜索素材模块的素材。返回素材 ID、类型、文件名、标题与标签；只读。',
    permission: 'read',
    inputSchema: obj({
      keyword: { type: 'string' },
      type: { type: 'string', enum: ['全部', '图片', '文字'] },
      pageSize: { type: 'integer', minimum: 1, maximum: TOOL_LIMITS.pageSizeMax }
    }),
    async run(ctx, args) {
      const result = (ctx.material || ctx.db).query({
        type: args?.type === '图片' || args?.type === '文字' ? args.type : '全部',
        filters: [],
        keyword: String(args?.keyword || ''),
        sort: 'default',
        page: 1,
        pageSize: Math.max(1, Math.min(TOOL_LIMITS.pageSizeMax, Number(args?.pageSize) || TOOL_LIMITS.pageSizeDefault))
      })
      return {
        summary: `找到 ${result.total} 个素材。`,
        data: {
          total: result.total,
          items: result.items.map(item => ({ id: item.id, kind: item.kind, name: item.name, title: item.title, tags: item.tags }))
        }
      }
    }
  },
  {
    name: 'outline_apply',
    description: '批量新增、改名、移动或删除项目大纲节点。删除节点只需把 id 放入 removeNodeIds，不要用空字段的 nodes 更新代替删除；删除镜头会连带删除名下的结果记录与音轨记录，项目文件在保留期后由应用统一清理。删除节点在每次询问和自动审批档会先要求批准，完全访问档直接执行。可以创建计划镜头（sourceKind=planned）。集/场/镜头数量不设上限。只返回本次变更集与统计；需要全文时再用 project_get。',
    permission: 'write',
    inputSchema: obj({
      nodes: {
        type: 'array',
        items: obj({
          id: { type: 'integer' },
          parentId: { type: ['integer', 'null'] },
          kind: { type: 'string', enum: ['episode', 'scene', 'shot'] },
          sort: { type: 'integer' },
          title: { type: 'string' },
          synopsis: { type: 'string' },
          sourceAssetId: { type: ['integer', 'null'] },
          sourceKind: { type: 'string', enum: ['image', 'planned', 'text'] }
        })
      },
      removeNodeIds: { type: 'array', items: { type: 'integer' } }
    }, []),
    async run(ctx, args: AiOutlineApplyInput) {
      const before = ctx.db.getAiOutlineBundle(ctx.projectId)
      // 同一次调用里出现在 removeNodeIds 的节点必须跳过，删除优先于 upsert
      const doomed = new Set((Array.isArray(args?.removeNodeIds) ? args.removeNodeIds : []).map(Number))
      const payload: AiOutlineApplyInput = {
        ...args,
        nodes: (Array.isArray(args?.nodes) ? args.nodes : []).filter(node => node?.id == null || !doomed.has(Number(node.id)))
      }
      const bundle = ctx.db.applyOutline(ctx.projectId, payload)
      if (!bundle) throw new Error('项目不存在')
      const removed = Math.max(0, (before?.nodes.length || 0) - bundle.nodes.length)
      const beforeNodes = new Map((before?.nodes || []).map(node => [node.id, node]))
      const afterNodes = new Map(bundle.nodes.map(node => [node.id, node]))
      const label = (node: any) => node?.title || (node?.kind === 'episode' ? '剧集' : node?.kind === 'scene' ? '场次' : '镜头')
      const created = bundle.nodes.filter(node => !beforeNodes.has(node.id)).map(node => entity(node.kind, node.id, label(node)))
      const deleted = (before?.nodes || []).filter(node => !afterNodes.has(node.id)).map(node => entity(node.kind, node.id, label(node)))
      const updated = bundle.nodes.filter(node => {
        const old = beforeNodes.get(node.id)
        return old && ['parentId', 'sort', 'title', 'synopsis', 'sourceKind', 'sourceAssetId'].some(key => (old as any)[key] !== (node as any)[key])
      }).map(node => entity(node.kind, node.id, label(node)))
      const counts = projectCounts(bundle)
      return {
        summary: removed ? `已删除 ${removed} 个大纲节点；项目当前 ${counts.nodes} 个节点、${counts.shots} 个镜头。` : `大纲已更新：${counts.nodes} 个节点，${counts.shots} 个镜头。`,
        data: counts,
        changed: changeSet(created, updated, deleted),
        meta: { total: counts.nodes, shots: counts.shots, created: created.length, updated: updated.length, deleted: deleted.length }
      }
    }
  },
  {
    name: 'outline_shot_update',
    description: '按 outlineId 修改单个镜头，或用 outlineIds 把同一份修改一次用到多个镜头：标题、时长、镜头剧本（positivePrompt，含画面/动作/台词）、结构化台词与调度（含朝向、视线、站位、互动）、资源引用、首尾帧或关键帧。改 dialogue/direction 不会自动改写镜头剧本；需要同步剧本时同时传 positivePrompt。firstRel/lastRel 传 null 只解除镜头对该帧的引用，不会立即删除项目 frames 目录里的图片文件；无人引用的文件在保留期后由应用统一清理。',
    permission: 'write',
    inputSchema: obj({
      outlineId: { type: 'integer' },
      outlineIds: { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 200 },
      patch: obj({
        title: { type: ['string', 'null'] },
        durationMs: { type: 'integer' },
        firstRel: { type: ['string', 'null'] },
        lastRel: { type: ['string', 'null'] },
        keyframes: { type: 'array', items: obj({ rel: { type: 'string' }, tsMs: { type: ['integer', 'null'] } }, ['rel']) },
        positivePrompt: { type: ['string', 'null'] },
        negativePrompt: { type: ['string', 'null'] },
        audioNote: { type: ['string', 'null'] },
        dialogue: {
          type: 'array',
          items: obj({
            id: { type: 'string' },
            castId: { type: 'string' },
            speaker: { type: 'string' },
            text: { type: 'string' },
            emotion: { type: ['string', 'null'] },
            instruct: { type: ['string', 'null'] },
            startMs: { type: ['integer', 'null'] },
            overlap: { type: 'boolean' }
          }, ['id', 'castId', 'text'])
        },
        direction: obj({
          shotSize: { type: ['string', 'null'] },
          camera: { type: ['string', 'null'] },
          movement: { type: ['string', 'null'] },
          facing: { type: ['string', 'null'] },
          eyeline: { type: ['string', 'null'] },
          blocking: { type: ['string', 'null'] },
          interaction: { type: ['string', 'null'] },
          lighting: obj({
            keyLight: { type: ['string', 'null'] },
            timeOfDay: { type: ['string', 'null'] },
            change: { type: ['string', 'null'] }
          }),
          transition: obj({
            in: { type: ['string', 'null'] },
            out: { type: ['string', 'null'] },
            type: { type: ['string', 'null'] },
            durationMs: { type: ['integer', 'null'] }
          }),
          actions: { type: 'array', items: obj({ castId: { type: 'string' }, action: { type: 'string' } }, ['castId', 'action']) },
          notes: { type: ['string', 'null'] }
        }),
        refs: { type: 'array', items: obj({ kind: { type: 'string', enum: ['cast', 'sound', 'keyframe', 'file'] }, id: { type: 'string' }, label: { type: 'string' } }, ['kind', 'id', 'label']) }
      })
    }, ['patch']),
    async run(ctx, args) {
      const before = ctx.db.getAiOutlineBundle(ctx.projectId)
      if (!before) throw new Error('项目不存在')
      const requested: unknown[] = Array.isArray(args.outlineIds) ? args.outlineIds : [args.outlineId]
      const ids = [...new Set(requested.map(Number))].filter(id => Number.isInteger(id))
      if (!ids.length) throw new Error('缺少 outlineId 或 outlineIds。')
      const missing = ids.filter(id => !before.shots.some(item => item.outlineId === id))
      if (missing.length) {
        const keys = before.shots.map(item => item.outlineId).slice(0, 20).join('、') || '无'
        throw new Error(`镜头 ${missing.join('、')} 不存在。当前可用 outlineId：${keys}${before.shots.length > 20 ? '…' : ''}。先用 shot_progress 核对。`)
      }
      const patch: AiOutlineShotPatch = { ...(args.patch as AiOutlineShotPatch) }
      delete patch.composeScript
      const shots = ids.flatMap(outlineId => {
        const bundle = ctx.db.updateOutlineShot(ctx.projectId, outlineId, patch)
        const shot = bundle?.shots.find(item => item.outlineId === outlineId)
        if (!shot) throw new Error('项目不存在')
        return [shot]
      })
      if (shots.length === 1) {
        const shot = shots[0]
        return {
          summary: `镜头「${shot.title || ids[0]}」已更新。`,
          data: shot,
          changed: changeSet([], [entity('shot', shot.outlineId, shot.title)])
        }
      }
      return {
        summary: `已更新 ${shots.length} 个镜头。`,
        data: shots.map(shot => ({ outlineId: shot.outlineId, title: shot.title })),
        changed: changeSet([], shots.map(shot => entity('shot', shot.outlineId, shot.title)))
      }
    }
  },
  {
    name: 'shot_progress',
    description: '读取镜头进度表：每个镜头的编号、标题、所属场次、有无首帧/尾帧（true=图片文件在；"missing"=有引用但图片文件已不在；false=无）与名下结果（结果编号、类型）；所属镜头已被删除的结果单独列出。查哪些镜头缺首尾帧、取结果编号或核对镜头编号时用它，不必读整个项目。',
    permission: 'read',
    inputSchema: obj({}),
    async run(ctx) {
      const bundle = ctx.db.getAiOutlineBundle(ctx.projectId)
      if (!bundle) throw new Error('项目不存在')
      const nodes = new Map(bundle.nodes.map(node => [node.id, node]))
      const shotIds = new Set(bundle.shots.map(shot => shot.outlineId))
      const owned = new Map<number, { id: number; kind: string }[]>()
      const orphanResults: { id: number; outlineId: number; kind: string }[] = []
      for (const item of ctx.db.projectShotResults(ctx.projectId)) {
        if (!shotIds.has(item.outline_id)) orphanResults.push({ id: item.id, outlineId: item.outline_id, kind: item.kind })
        else owned.set(item.outline_id, [...(owned.get(item.outline_id) || []), { id: item.id, kind: item.kind }])
      }
      const frameState = (rel: string | null): boolean | 'missing' => (rel ? (fs.existsSync(path.resolve(ctx.db.root, rel)) ? true : 'missing') : false)
      const shots = bundle.shots.map(shot => ({
        outlineId: shot.outlineId,
        title: shot.title,
        scene: nodes.get(nodes.get(shot.outlineId)?.parentId || 0)?.title || '',
        firstFrame: frameState(shot.firstRel),
        lastFrame: frameState(shot.lastRel),
        results: owned.get(shot.outlineId) || []
      }))
      const first = shots.filter(shot => shot.firstFrame === true).length
      const last = shots.filter(shot => shot.lastFrame === true).length
      const lost = shots.filter(shot => shot.firstFrame === 'missing' || shot.lastFrame === 'missing').length
      const total = orphanResults.length + shots.reduce((sum, shot) => sum + shot.results.length, 0)
      return {
        summary: `${shots.length} 个镜头：${first} 个有首帧、${last} 个有尾帧${lost ? `，${lost} 个镜头的帧文件缺失` : ''}；镜头结果 ${total} 条${orphanResults.length ? `，其中 ${orphanResults.length} 条所属镜头已删除` : ''}。`,
        data: { shots, orphanResults }
      }
    }
  },
  {
    name: 'project_update',
    description: '修改项目级设置：名称、项目类型、画幅或分辨率。',
    permission: 'write',
    inputSchema: obj({
      patch: obj({
        name: { type: 'string' },
        projectType: { type: 'string', enum: ['short-drama', 'film', 'animation', 'advertising', 'graphic', 'ecommerce'] },
        aspectRatio: { type: 'string', enum: [...AI_ASPECT_RATIOS] },
        resolution: { type: 'string', enum: AI_RESOLUTION_OPTIONS.map(item => item.value) },
        note: { type: 'string' }
      })
    }, ['patch']),
    async run(ctx, args) {
      const project = ctx.db.updateAiProject(ctx.projectId, args.patch as AiProjectPatch)
      if (!project) throw new Error('项目不存在')
      return {
        summary: `项目「${project.name}」设置已更新。`,
        data: project,
        changed: changeSet([], [entity('project', project.id, project.name)])
      }
    }
  },
  {
    name: 'cast_add',
    description: '在项目中新增人物或道具类剧本角色：kind 取 role（人物）或 prop（道具），可同时写角色音色描述。场景角色随大纲场次自动生成，不要用本工具新增。',
    permission: 'write',
    inputSchema: obj({
      castId: { type: 'string' },
      name: { type: 'string' },
      description: { type: 'string' },
      voiceSpec: { type: 'string' },
      kind: { type: 'string', enum: ['role', 'prop'] }
    }, ['castId', 'name']),
    async run(ctx, args) {
      if (String(args.castId || '').startsWith('scene:')) throw new Error('场景角色随大纲场次自动生成；请用 outline_apply 增删场次')
      const castId = String(args.castId || '').trim()
      const name = String(args.name || '').trim()
      if (!castId) throw new Error('castId 不能为空')
      if (!name || /^(undefined|null|nan|无|未命名)$/i.test(name)) throw new Error('角色名不能为空或占位值；请填写真实名称')
      const bundle = ctx.db.addProjectCast(ctx.projectId, {
        castId,
        name,
        description: args.description == null ? null : String(args.description),
        voiceSpec: args.voiceSpec == null ? null : String(args.voiceSpec),
        kind: args.kind === 'prop' ? 'prop' : 'role'
      })
      if (!bundle) throw new Error('项目不存在')
      const role = bundle.cast.find(item => item.id === castId) || null
      return {
        summary: `角色「${name}」已加入项目。`,
        data: role,
        changed: role ? changeSet([entity('cast', role.id, role.name)]) : undefined
      }
    }
  },
  {
    name: 'analyze_assets',
    description: '用应用登记的素材分析模型触发图片与文本素材分析（标签与摘要）。只触发分析，不改标签内容；已完成过的素材默认跳过，已在队列中的素材不重复入队。',
    permission: 'async',
    inputSchema: obj({
      assetIds: { type: 'array', items: { type: 'integer' } },
      force: { type: 'boolean', description: '已完成过的素材也重新分析' }
    }),
    async run(ctx, args) {
      if (!ctx.enqueueAnalysis) throw new Error('当前环境未接入分析队列')
      const bundle = ctx.projectId > 0 ? ctx.db.getAiOutlineBundle(ctx.projectId) : null
      const ids = Array.isArray(args?.assetIds) && args.assetIds.length
        ? args.assetIds.map((id: any) => Number(id)).filter((id: number) => Number.isFinite(id))
        : (bundle?.assets || []).filter(asset => asset.kind === 'image').map(asset => asset.assetId)
      if (!ids.length) throw new Error('没有可分析的素材')
      const queued = ctx.enqueueAnalysis(ids, args.force === true)
      return {
        summary: `已提交 ${queued} 个素材分析任务；结果在任务队列完成后写回。`,
        data: { assetIds: ids, queued },
        warnings: queued < ids.length ? [`${ids.length - queued} 个素材未进入队列`] : undefined,
        meta: { total: queued }
      }
    }
  },
  {
    name: 'cast_remove',
    description: '删除项目角色。仅当角色没有被镜头引用且整体剧本未提及时允许；否则拒绝并提示先解除引用。',
    permission: 'destructive',
    inputSchema: obj({ castId: { type: 'string' } }, ['castId']),
    async run(ctx, args) {
      const castId = String(args.castId)
      const currentBundle = ctx.db.getAiOutlineBundle(ctx.projectId)
      const role = currentBundle?.cast.find((item: any) => item.id === castId)
      if (role?.kind === 'scene') throw new Error('场景角色随大纲场次自动生成；请用 outline_apply 删除场次')
      const usage = ctx.db.getProjectCastUsage(ctx.projectId, castId)
      if (usage.shotRefs.length || usage.scriptMentioned) {
        throw new Error(`角色仍被 ${usage.shotRefs.length} 个镜头引用${usage.scriptMentioned ? '，整体剧本也提及' : ''}；请先移除引用。`)
      }
      const bundle = ctx.db.removeProjectCast(ctx.projectId, castId, false)
      if (!bundle) throw new Error('项目不存在')
      return {
        summary: `角色「${castId}」已删除。`,
        data: bundle.cast,
        changed: changeSet([], [], [entity('cast', castId)])
      }
    }
  },
  {
    name: 'shot_audio_track_add',
    description: '把本地音频回填到镜头音轨：track=dialogue 为台词轨，ambient 为背景音轨；文件会被复制进项目音频目录。路径应指向任务工作区里刚合成的 WAV。',
    permission: 'write',
    inputSchema: obj({
      outlineId: { type: 'integer' },
      track: { type: 'string', enum: ['dialogue', 'ambient'] },
      filePath: { type: 'string' }
    }, ['outlineId', 'filePath']),
    async run(ctx, args) {
      const outlineId = Number(args.outlineId)
      const bundle = ctx.db.getAiOutlineBundle(ctx.projectId)
      const shot = bundle?.shots.find(item => item.outlineId === outlineId)
      if (!shot) throw new Error(`镜头 ${outlineId} 不存在`)
      const file = inputFile(ctx, args.filePath, '音频文件')
      if (!/\.(wav|mp3|m4a|flac|ogg|opus)$/i.test(file)) throw new Error('只接受音频文件（wav/mp3/m4a/flac/ogg/opus）')
      if (fs.statSync(file).size > 100 * 1024 * 1024) throw new Error('音频文件超过 100MB')
      const track = args.track === 'ambient' ? 'ambient' : 'dialogue'
      const rows = ctx.db.addShotAudioTrack(ctx.projectId, outlineId, track, file)
      if (!rows) throw new Error('音轨添加失败')
      return {
        summary: `镜头「${shot.title || outlineId}」已添加${track === 'dialogue' ? '台词' : '背景'}轨：${path.basename(file)}。`,
        data: { outlineId, track, tracks: rows },
        changed: changeSet([], [entity('shot', outlineId, shot.title)])
      }
    }
  },
  {
    name: 'library_import',
    description: '把图片或文本导入当前会话的库（项目会话为工作台库，素材会话为素材库）：本地/工作区文件路径，或 data URL 图片；可指定 parentAssetId 存为场景子变体。返回素材 ID，重复文件不重复入库。',
    permission: 'write',
    inputSchema: obj({
      paths: { type: 'array', items: { type: 'string' }, maxItems: 24 },
      dataUrls: { type: 'array', items: { type: 'string' }, maxItems: 8 },
      parentAssetId: { type: ['integer', 'null'] },
      title: { type: 'string' }
    }),
    async run(ctx, args) {
      const parent = args.parentAssetId == null ? null : Number(args.parentAssetId)
      const dataUrls = Array.isArray(args.dataUrls) ? args.dataUrls.map(String).filter(Boolean) : []
      const paths = (Array.isArray(args.paths) ? args.paths : []).map(item => inputFile(ctx, item, '素材文件'))
      if (!paths.length && !dataUrls.length) throw new Error('没有可导入的文件或图片数据')
      const ids: number[] = []
      const created: number[] = []
      const failed: { file: string; reason: string }[] = []
      let duplicated = 0
      if (paths.length) {
        if (!ctx.importFiles) throw new Error('当前环境未接入素材导入')
        const result = await ctx.importFiles(paths)
        ids.push(...result.ids)
        created.push(...result.created)
        duplicated += result.duplicated
        failed.push(...result.failed)
      }
      for (const dataUrl of dataUrls) {
        const title = String(args.title || '生成图片').slice(0, TOOL_LIMITS.titleChars)
        const saved = saveGeneratedDataUrl(ctx.db, dataUrl, title, parent)
        ids.push(saved.assetId)
        if (saved.reused) duplicated++
        else created.push(saved.assetId)
      }
      const items = ids.map(id => {
        const detail = ctx.db.detail(id)
        return detail ? { id, kind: detail.kind, title: detail.title, relPath: detail.relPath } : { id }
      })
      return {
        summary: `已导入 ${created.length} 个素材${duplicated ? `，${duplicated} 个重复` : ''}${failed.length ? `，${failed.length} 个失败` : ''}。`,
        data: { imported: created.length, duplicated, failed, items },
        changed: changeSet(created.map(id => entity('asset', id))),
        warnings: failed.length ? failed.map(item => `${path.basename(item.file)}: ${item.reason}`) : undefined
      }
    }
  },
  {
    name: 'library_delete',
    description: '从当前会话的库删除素材（含场景子变体）：删除记录、缩略图与文件，不可恢复；执行前会要求审批。项目大纲引用该素材的节点不会自动删除，但来源会失效。',
    permission: 'destructive',
    inputSchema: obj({
      assetIds: { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 50 },
      reason: { type: 'string' }
    }, ['assetIds']),
    async run(ctx, args) {
      const source = ctx.material || ctx.db
      const ids = Array.isArray(args?.assetIds) ? args.assetIds.map(Number).filter((id: number) => Number.isInteger(id) && id > 0) : []
      if (!ids.length) throw new Error('没有要删除的素材')
      const existed = new Set(ids.filter((id: number) => !!source.detail(id)))
      const referenced = new Set<number>((ctx.db.getAiOutlineBundle(ctx.projectId)?.nodes || [])
        .map((node: any) => Number(node.sourceAssetId))
        .filter((id: number) => Number.isInteger(id) && id > 0))
      const root = path.resolve(source.root)
      const deleted: { id: number; title: string | null; files: number }[] = []
      const skipped: number[] = []
      const warnings: string[] = []
      for (const id of ids) {
        if (!existed.has(id)) { skipped.push(id); continue }
        const before = source.detail(id)
        const rows = source.deleteAsset(id)
        if (!rows) { skipped.push(id); continue }
        let files = 0
        for (const row of rows) {
          const assetPath = path.resolve(root, row.relPath)
          if (assetPath.startsWith(root + path.sep)) {
            fs.rmSync(assetPath, { force: true })
            try { fs.rmdirSync(path.dirname(assetPath)) } catch {}
            files++
          }
          if (row.sha256) {
            const thumb = path.join(root, 'thumbs', row.sha256.slice(0, 2), row.sha256 + '.jpg')
            fs.rmSync(thumb, { force: true })
            try { fs.rmdirSync(path.dirname(thumb)) } catch {}
            fs.rmSync(path.join(root, 'analysis', row.sha256), { recursive: true, force: true })
            fs.rmSync(path.join(root, '.import-' + row.sha256), { force: true })
          }
        }
        deleted.push({ id, title: before?.title || before?.name || null, files })
        if (referenced.has(id)) warnings.push(`素材 ${id} 仍被项目大纲引用，来源已失效`)
      }
      return {
        summary: `已删除 ${deleted.length} 个素材${skipped.length ? `，${skipped.length} 个不存在或已随子变体删除` : ''}。`,
        data: { deleted, skipped, reason: args?.reason ? String(args.reason).slice(0, 200) : null },
        changed: changeSet([], [], deleted.map(item => entity('asset', item.id, item.title || undefined))),
        warnings: warnings.length ? warnings : undefined
      }
    }
  },
  {
    name: 'cast_asset_import',
    description: '把一张图片复制为角色参考图（人物/道具/场景统一）。来源为本地/工作区图片（filePath）或素材模块的素材编号（assetId），只复制不建立关联。人物单视图用 view 标注 head/front/side/back；头部特写用 4:5，正面/侧面/背面用 9:16，横图与方图不能标 view。四格拼图不要标 view，只作预览。',
    permission: 'write',
    inputSchema: obj({
      castId: { type: 'string' },
      filePath: { type: 'string' },
      assetId: { type: ['integer', 'null'] },
      view: { type: 'string', enum: ['head', 'front', 'side', 'back'] }
    }, ['castId']),
    async run(ctx, args) {
      const castId = String(args.castId || '').trim()
      if (!castId) throw new Error('castId 不能为空')
      const bundle = ctx.db.getAiOutlineBundle(ctx.projectId)
      if (!bundle) throw new Error('项目不存在')
      const role = bundle.cast.find(item => item.id === castId)
      if (!role) throw new Error(`角色 ${castId} 不存在。可用角色：${bundle.cast.map(item => item.id).slice(0, 20).join('、') || '无'}`)
      const explicitAsset = args.assetId == null ? 0 : Number(args.assetId)
      const view = args.view === 'head' || args.view === 'front' || args.view === 'side' || args.view === 'back' ? args.view : null
      let abs = ''
      let label = ''
      if (explicitAsset) {
        const source = ctx.material || ctx.db
        const asset = source.detail(explicitAsset)
        if (!asset) throw new Error(`素材 ${explicitAsset} 不存在`)
        abs = source.assetAbsPath(explicitAsset) || ''
        label = asset.title || asset.name
      } else {
        abs = inputFile(ctx, args.filePath, '参考图片')
        if (!/\.(png|jpe?g|webp)$/i.test(abs)) throw new Error('只接受 png/jpg/webp 图片')
        label = path.basename(abs)
      }
      if (!abs || !fs.existsSync(abs)) throw new Error('图片文件不存在')
      const viewName = view ? { head: '头部特写', front: '正面', side: '侧面', back: '背面' }[view] : '未标注视图'
      const warnings: string[] = []
      if (view) {
        const size = readImageSize(fs.readFileSync(abs))
        if (!size || !size.width || !size.height) throw new Error(`无法读取「${label}」的图片尺寸；请换一张 png/jpg/webp 图片`)
        if (size.width >= size.height) {
          throw new Error(`「${role.name || castId}」的${viewName}需要竖图（推荐 ${view === 'head' ? '4:5' : '9:16'}），当前 ${size.width}×${size.height} 是横图或方图；四格拼图不要标 view，只作预览。`)
        }
        const target = view === 'head' ? 4 / 5 : 9 / 16
        const ratio = size.width / size.height
        if (Math.abs(ratio - target) / target > 0.1) {
          warnings.push(`${viewName}当前 ${size.width}×${size.height}（${ratio.toFixed(2)}:1），推荐 ${view === 'head' ? '4:5' : '9:16'}；比例偏差会影响后续串行参考。`)
        }
      }
      const next = ctx.db.addProjectCastRef(ctx.projectId, castId, abs, { view: view || null })
      if (!next) throw new Error('参考图写入失败')
      const updated = next.cast.find(item => item.id === castId)
      const last = (updated?.refs || [])[updated!.refs.length - 1] || null
      const rel = castRefRel(last as any) || null
      const isSheet = !view && Boolean(last && typeof last === 'object' && (last as any).sheet)
      if (isSheet) warnings.push('这张图已按拼图记录，只作预览，不作为生成输入；生成请用单张竖版视图。')
      return {
        summary: `「${role.name || castId}」已添加参考图（${viewName}，复制自 ${label}${isSheet ? '，标记为拼图预览' : ''}）。`,
        data: { castId, assetId: explicitAsset || null, view, relPath: rel, refs: updated?.refs || [] },
        changed: changeSet([], [entity('cast', castId, role.name)]),
        warnings: warnings.length ? warnings : undefined
      }
    }
  },
  {
    name: 'cast_ref_remove',
    description: '批量移除角色项目内参考图（relPaths），移除记录；项目内文件在保留期后由应用统一清理。',
    permission: 'write',
    inputSchema: obj({
      castId: { type: 'string' },
      relPaths: { type: 'array', items: { type: 'string' }, maxItems: 50 }
    }, ['castId', 'relPaths']),
    async run(ctx, args) {
      const castId = String(args.castId || '').trim()
      const list = Array.isArray(args.relPaths) ? args.relPaths.map(String) : []
      if (!list.length) throw new Error('没有要移除的参考图')
      let next: any = null
      for (const rel of list) next = ctx.db.removeProjectCastRef(ctx.projectId, castId, rel)
      if (!next) throw new Error('角色不存在')
      return {
        summary: `「${castId}」已移除 ${list.length} 张参考图。`,
        data: { castId, removed: list.length },
        changed: changeSet([], [entity('cast', castId)])
      }
    }
  },
  {
    name: 'cast_voice_set',
    description: '设置角色音色参考音频：复制音频进项目。来源为个体音色参考音频（individualId）或本地/工作区音频（filePath），二者必传其一。参考音频用于锁定角色音色；应使用 2–15 秒、干净单人的一条代表性台词，不要用整镜合并台词轨。',
    permission: 'write',
    inputSchema: obj({
      castId: { type: 'string' },
      individualId: { type: ['integer', 'null'] },
      filePath: { type: 'string' }
    }, ['castId']),
    async run(ctx, args) {
      const castId = String(args.castId || '').trim()
      if (args.individualId == null && !args.filePath) throw new Error('音色参考来源不能为空：传 individualId（个体音色参考音频）或 filePath（本地/工作区音频）；清除请用 cast_voice_clear')
      let source: string | null = null
      if (args.individualId != null) {
        if (!ctx.individuals) throw new Error('个体库未打开')
        const person = ctx.individuals.get(Number(args.individualId))
        const rel = person?.voice?.relPath
        if (!rel) throw new Error('该个体没有音色参考音频')
        source = path.join(ctx.individuals.mediaRoot(), rel)
      } else if (args.filePath) {
        source = inputFile(ctx, args.filePath, '音色参考音频')
      }
      if (source && !fs.existsSync(source)) throw new Error('音色参考音频文件不存在')
      const next = ctx.db.setProjectCastVoice(ctx.projectId, castId, source)
      if (!next) throw new Error('角色不存在')
      return {
        summary: `「${castId}」已设置音色参考音频。`,
        data: { castId, voiceRel: next.cast.find(item => item.id === castId)?.voiceRel ?? null },
        changed: changeSet([], [entity('cast', castId)])
      }
    }
  },
  {
    name: 'cast_voice_clear',
    description: '清除角色音色参考音频记录；项目内声音文件在保留期后由应用统一清理，角色不再带音色参考。',
    permission: 'write',
    inputSchema: obj({ castId: { type: 'string' } }, ['castId']),
    async run(ctx, args) {
      const castId = String(args.castId || '').trim()
      const next = ctx.db.setProjectCastVoice(ctx.projectId, castId, null)
      if (!next) throw new Error('角色不存在')
      return {
        summary: `「${castId}」已清除音色参考音频。`,
        data: { castId, voiceRel: next.cast.find(item => item.id === castId)?.voiceRel ?? null },
        changed: changeSet([], [entity('cast', castId)])
      }
    }
  },
  {
    name: 'shot_result_remove',
    description: '批量删除镜头生成结果记录（ids）；结果文件在保留期后由应用统一清理；不涉及素材库。',
    permission: 'write',
    inputSchema: obj({
      ids: { type: 'array', items: { type: 'integer' }, maxItems: 50 }
    }, ['ids']),
    async run(ctx, args) {
      const ids = Array.isArray(args.ids) ? args.ids.map(Number).filter(id => Number.isInteger(id) && id > 0) : []
      if (!ids.length) throw new Error('没有要删除的结果')
      const removed = ctx.db.deleteShotResults(ctx.projectId, ids)
      return {
        summary: `已删除 ${removed} 个镜头结果。`,
        data: { removed },
        changed: changeSet([], [], ids.map(id => entity('task', id)))
      }
    }
  },
  {
    name: 'shot_frame_apply',
    description: '把刚生成的首帧/尾帧图片立刻写回镜头：文件复制进项目 frames 目录并更新 firstRel/lastRel，只留在项目里，不进入素材库。',
    permission: 'write',
    inputSchema: obj({
      outlineId: { type: 'integer' },
      slot: { type: 'string', enum: ['first', 'last'] },
      filePath: { type: 'string' }
    }, ['outlineId', 'slot', 'filePath']),
    async run(ctx, args) {
      const outlineId = Number(args.outlineId)
      const bundle = ctx.db.getAiOutlineBundle(ctx.projectId)
      const shot = bundle?.shots.find(item => item.outlineId === outlineId)
      if (!shot) throw new Error(`镜头 ${outlineId} 不存在`)
      const file = inputFile(ctx, args.filePath, '帧图片')
      if (!/\.(png|jpe?g|webp)$/i.test(file)) throw new Error('只接受 png/jpg/webp 图片')
      const slot = args.slot === 'last' ? 'last' : 'first'
      const ext = (path.extname(file).toLowerCase() || '.png').replace(/[^.a-z0-9]/g, '')
      const rel = `ai-projects/${ctx.projectId}/frames/frame-${outlineId}-${slot}-${Date.now()}${ext}`
      const abs = path.resolve(ctx.db.root, rel)
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.copyFileSync(file, abs)
      const next = ctx.db.updateOutlineShot(ctx.projectId, outlineId, slot === 'last' ? { lastRel: rel } : { firstRel: rel })
      if (!next) throw new Error('帧写回失败')
      const updated = next.shots.find(item => item.outlineId === outlineId)
      return {
        summary: `镜头「${shot.title || outlineId}」已写回${slot === 'last' ? '尾帧' : '首帧'}。`,
        data: { outlineId, slot, relPath: slot === 'last' ? updated?.lastRel : updated?.firstRel, absPath: abs },
        changed: changeSet([], [entity('shot', outlineId, shot.title)])
      }
    }
  },
  {
    name: 'shot_result_add',
    description: '把成片或成图登记为镜头结果（kind=video/image）。来源二选一：filePath（本地/工作区文件）或 url（下载地址）。文件复制进项目结果目录，只登记镜头结果，不写入素材库。',
    permission: 'write',
    inputSchema: obj({
      outlineId: { type: 'integer' },
      kind: { type: 'string', enum: ['image', 'video'] },
      filePath: { type: 'string' },
      url: { type: 'string' },
      platform: { type: 'string' }
    }, ['outlineId', 'kind']),
    async run(ctx, args) {
      const outlineId = Number(args.outlineId)
      const bundle = ctx.db.getAiOutlineBundle(ctx.projectId)
      const shot = bundle?.shots.find(item => item.outlineId === outlineId)
      if (!shot) throw new Error(`镜头 ${outlineId} 不存在`)
      const kind = args.kind === 'image' ? 'image' : 'video'
      const label = String(shot.title || outlineId)
      const url = String(args.url || '').trim()
      let data: Buffer
      let ext: string
      if (url) {
        if (!/^https?:\/\//i.test(url)) throw new Error('结果地址只支持 http/https')
        const res = await fetch(url, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(TOOL_LIMITS.mediaTimeoutMs)]) })
        if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`)
        if (Number(res.headers.get('content-length') || 0) > TOOL_LIMITS.platformMediaMaxBytes) throw new Error('媒体文件超过 300MB')
        data = Buffer.from(await res.arrayBuffer())
        if (data.length > TOOL_LIMITS.platformMediaMaxBytes) throw new Error('媒体文件超过 300MB')
        ext = (/\.(png|jpe?g|webp|mp4|webm|mov)(?:[?#]|$)/i.exec(url)?.[1] || (kind === 'video' ? 'mp4' : 'png')).toLowerCase()
      } else {
        const file = inputFile(ctx, args.filePath, '结果文件')
        data = fs.readFileSync(file)
        ext = path.extname(file).replace(/^\./, '').toLowerCase()
      }
      const allowed = kind === 'video' ? ['mp4', 'webm', 'mov'] : ['png', 'jpg', 'jpeg', 'webp']
      if (!allowed.includes(ext)) throw new Error(kind === 'video' ? '视频结果只接受 mp4/webm/mov' : '图片结果只接受 png/jpg/webp')
      const relPath = ctx.db.saveShotResultFile(ctx.projectId, data, ext)
      const resultId = ctx.db.addShotResult({
        projectId: ctx.projectId,
        outlineId,
        kind,
        relPath,
        platform: (args.platform ? String(args.platform) : null) as any,
        taskId: null
      })
      return {
        summary: `镜头「${label}」已登记${kind === 'video' ? '视频' : '图片'}结果。`,
        data: { outlineId, resultId, relPath, bytes: data.length, previewUrls: [mediaUrl(path.join(ctx.db.root, relPath))] },
        changed: changeSet([entity('shot', outlineId, label)])
      }
    }
  },
  {
    name: 'individual_create',
    description: '在个体库创建人物、动物、虚拟角色、吉祥物或道具。用于把角色图/道具图对应的实体先立档，再补参考图与视图。',
    permission: 'write',
    inputSchema: obj({
      name: { type: 'string' },
      entityType: { type: 'string', enum: ['person', 'animal', 'virtual', 'mascot', 'prop', 'other'] },
      alias: { type: 'string' },
      description: { type: 'string' },
      rights: { type: 'string' }
    }, ['name', 'entityType']),
    async run(ctx, args) {
      if (!ctx.individuals) throw new Error('个体库未打开')
      const name = String(args.name || '').trim()
      if (!name) throw new Error('名称不能为空')
      const record = ctx.individuals.create({
        name,
        alias: String(args.alias || ''),
        entityType: String(args.entityType || 'person') as any,
        description: String(args.description || ''),
        traits: [],
        rights: String(args.rights || '')
      })
      return {
        summary: `已创建${record.entityType === 'prop' ? '道具' : '个体'}「${record.name}」（ID ${record.id}）。`,
        data: record,
        changed: changeSet([entity('individual', record.id, record.name)])
      }
    }
  },
  {
    name: 'individual_voice_set',
    description: '把一段音频设为个体/道具的基础音色参考音频，角色映射到该个体后直接继承。文件应已由 Voicebox 或用户生成到工作区；H3 建议 2–15 秒、干净单人。',
    permission: 'write',
    inputSchema: obj({
      individualId: { type: 'integer' },
      filePath: { type: 'string' },
      source: { type: 'string', enum: ['voicebox', 'manual', 'generated'] },
      note: { type: 'string' }
    }, ['individualId', 'filePath']),
    async run(ctx, args) {
      if (!ctx.individuals) throw new Error('个体库未打开')
      const id = Number(args.individualId)
      const person = ctx.individuals.get(id)
      if (!person) throw new Error(`个体 ${id} 不存在`)
      const file = inputFile(ctx, args.filePath, '音色参考音频')
      const source = args.source === 'voicebox' || args.source === 'generated' ? args.source : 'manual'
      const record = ctx.individuals.setVoice(id, file, { source, note: args.note == null ? null : String(args.note) })
      if (!record) throw new Error('音色参考音频写入失败')
      return {
        summary: `个体「${person.name}」已设置音色参考音频${record.voice?.durationMs ? `（${(record.voice.durationMs / 1000).toFixed(1)} 秒）` : ''}。`,
        data: record,
        changed: changeSet([], [entity('individual', id, person.name)])
      }
    }
  },
  {
    name: 'individual_voice_clear',
    description: '删除个体/道具的基础音色参考音频。',
    permission: 'write',
    inputSchema: obj({ individualId: { type: 'integer' } }, ['individualId']),
    async run(ctx, args) {
      if (!ctx.individuals) throw new Error('个体库未打开')
      const id = Number(args.individualId)
      const person = ctx.individuals.get(id)
      if (!person) throw new Error(`个体 ${id} 不存在`)
      const record = ctx.individuals.clearVoice(id)
      return {
        summary: `个体「${person.name}」的音色参考音频已删除。`,
        data: record,
        changed: changeSet([], [entity('individual', id, person.name)])
      }
    }
  },
  {
    name: 'individual_voice_list',
    description: '读取个体/道具的音色参考音频状态；可按个体 ID 过滤。',
    permission: 'read',
    inputSchema: obj({ individualId: { type: 'integer' } }),
    async run(ctx, args) {
      if (!ctx.individuals) throw new Error('个体库未打开')
      const id = args.individualId == null ? null : Number(args.individualId)
      const rows = (id ? [ctx.individuals.get(id)].filter(Boolean) : ctx.individuals.list()) as any[]
      const items = rows.map(person => ({
        individualId: person.id,
        name: person.name,
        entityType: person.entityType,
        voice: person.voice ? { durationMs: person.voice.durationMs, source: person.voice.source, note: person.voice.note } : null
      }))
      return {
        summary: `共 ${items.length} 个个体，${items.filter(item => item.voice).length} 个已设置音色参考音频。`,
        data: { items }
      }
    }
  },
  {
    name: 'image_compose_sheet',
    description: '把 2–8 张图片横向拼成等高联合参考图 PNG：不裁切、不拉伸。可用 images 按给定顺序传图片路径；也可用 individualId 加 views 取个体视图槽位，默认顺序为头部特写、正面、侧面、背面。可选 widths 传每张图的相对宽度权重（与图片来源顺序一致），不传按原图比例；只影响拼版，不改变源图。联合参考图只用于预览与导出，不作为生成输入或视图。只写工作区，不修改个体或素材库。',
    permission: 'write',
    inputSchema: obj({
      images: { type: 'array', items: { type: 'string' }, minItems: IMAGE_SHEET_LIMITS.minImages, maxItems: IMAGE_SHEET_LIMITS.maxImages },
      individualId: { type: 'integer' },
      views: {
        type: 'array',
        items: { type: 'string', enum: ['head', 'front', 'side', 'back'] },
        minItems: 1,
        maxItems: 4,
        uniqueItems: true
      },
      widths: {
        type: 'array',
        items: { type: 'number', minimum: 0.01 },
        minItems: IMAGE_SHEET_LIMITS.minImages,
        maxItems: IMAGE_SHEET_LIMITS.maxImages,
        description: '每张图的相对宽度权重，顺序与图片或 views 一致；不传按原图比例。'
      },
      height: { type: 'integer', minimum: IMAGE_SHEET_LIMITS.minHeight, maximum: IMAGE_SHEET_LIMITS.maxHeight },
      output: { type: 'string' }
    }),
    async run(ctx, args) {
      if (!ctx.taskWorkspace) throw new Error('当前没有任务工作区；请先启动 Agent 会话')
      const manager = ctx.taskWorkspace
      const handle = manager.ensure(ctx.sessionId, ctx.projectId)
      const images = Array.isArray(args?.images) ? args.images.map((value: unknown) => String(value || '').trim()).filter(Boolean) : []
      const individualId = args?.individualId == null ? null : Number(args.individualId)
      if (images.length && individualId != null) throw new Error('images 与 individualId 只能二选一')
      if (!images.length && individualId == null) throw new Error('请传 images 图片路径，或传 individualId 取个体视图')
      let sources: { abs: string; label: string }[]
      let baseName = 'sheet'
      if (individualId != null) {
        if (!ctx.individuals) throw new Error('个体库未打开')
        if (!Number.isInteger(individualId) || individualId <= 0) throw new Error('individualId 需要正整数')
        const person = ctx.individuals.get(individualId)
        if (!person) throw new Error(`个体 ${individualId} 不存在`)
        const kinds = normalizeSheetViews(args?.views)
        const missing = kinds.filter(kind => !person.views.some(view => view.kind === kind))
        if (missing.length) {
          const names = missing.map(kind => SHEET_VIEW_LABELS[kind]).join('、')
          throw new Error(`个体「${person.name}」缺少${names}视图；请先补齐，或用 views 只传已有槽位`)
        }
        sources = kinds.map(kind => {
          const view = person.views.find(item => item.kind === kind)!
          const abs = path.join(ctx.individuals!.mediaRoot(), view.relPath)
          if (!fs.existsSync(abs)) throw new Error(`个体「${person.name}」的${SHEET_VIEW_LABELS[kind]}视图文件不存在；请重新导入该槽位`)
          return { abs, label: SHEET_VIEW_LABELS[kind] }
        })
        baseName = person.name
      } else {
        if (args?.views != null) throw new Error('views 只与 individualId 一起使用；images 按数组顺序拼合')
        if (images.length < IMAGE_SHEET_LIMITS.minImages || images.length > IMAGE_SHEET_LIMITS.maxImages) {
          throw new Error(`images 需要 ${IMAGE_SHEET_LIMITS.minImages}–${IMAGE_SHEET_LIMITS.maxImages} 张图片`)
        }
        sources = images.map((value: string, index: number) => ({ abs: inputFile(ctx, value, `图片${index + 1}`), label: `图片${index + 1}` }))
      }
      const height = args?.height == null ? IMAGE_SHEET_LIMITS.defaultHeight : Number(args.height)
      const widths = args?.widths == null ? undefined : (Array.isArray(args.widths) ? args.widths.map((value: unknown) => Number(value)) : null)
      if (widths === null) throw new Error('widths 需要是数字数组')
      if (widths && widths.length !== sources.length) throw new Error(`widths 需要与图片来源数量一致（${sources.length} 个）`)
      const target = args?.output ? String(args.output).trim() : `out/sheets/${safeSheetName(baseName)}-${sheetStamp()}.png`
      if (!/\.png$/i.test(target)) throw new Error('output 必须是 PNG 文件')
      const output = uniqueSheetOutput(manager, handle, target)
      const sheet = await composeImageSheet({ sources, outAbs: output.abs, height, widths, signal: ctx.signal })
      return {
        summary: `已将 ${sources.length} 张图拼成联合参考图 ${output.rel}（${sheet.width}×${sheet.height}）。`,
        data: {
          path: output.rel,
          width: sheet.width,
          height: sheet.height,
          bytes: sheet.bytes,
          parts: sheet.parts.map(part => ({ label: part.label, width: part.width }))
        }
      }
    }
  },
  {
    name: 'project_pack',
    description: '把当前项目的剧本、镜头规格、首尾帧与角色参考打包成素材包 ZIP。用于交付与归档；文件写到任务工作区或指定路径。',
    permission: 'write',
    inputSchema: obj({
      outputPath: { type: 'string' }
    }),
    async run(ctx, args) {
      const pack = await buildAiPack(ctx.db, ctx.projectId)
      if (!pack) throw new Error('项目不存在或无法打包')
      let target = args.outputPath ? path.resolve(String(args.outputPath)) : ''
      if (!target) {
        if (!ctx.taskWorkspace) throw new Error('没有任务工作区，请传 outputPath')
        const dir = ctx.taskWorkspace.scriptDir(ctx.sessionId, ctx.projectId)
        fs.mkdirSync(dir, { recursive: true })
        target = path.join(dir, `${pack.base}-ai-pack.zip`)
      }
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, pack.zip)
      return {
        summary: `素材包已导出：${target}（${pack.fileCount} 个文件，${(pack.bytes / 1024 / 1024).toFixed(1)}MB）。`,
        data: { path: target, fileCount: pack.fileCount, bytes: pack.bytes },
        warnings: pack.warnings.length ? pack.warnings : undefined
      }
    }
  },
  {
    name: 'agent_delegate',
    description: `只读子 Agent：把调查、检索、审阅类子任务交给独立上下文执行，返回证据与结论。互不依赖的调查可以在同一轮并行委派；每回合启动数与并发数由设置限制，超限会返回明确错误，启动后失败仍占本回合名额。单个子 Agent 最多 ${TURN_LIMITS.subagentMaxSteps} 步，不能再委派；不能修改数据、向用户提问或提交后台任务。任务要写清目标、范围与期望产物。`,
    permission: 'read',
    inputSchema: obj({
      task: { type: 'string' },
      context: { type: 'string' }
    }, ['task']),
    async run(ctx, args) {
      if (!ctx.delegate) throw new Error('当前环境不支持子 Agent')
      const task = String(args.task || '').trim()
      if (!task) throw new Error('子任务不能为空')
      const result = await ctx.delegate(task, String(args.context || '').trim() || undefined)
      return {
        summary: result.summary.slice(0, 240),
        data: result
      }
    }
  },
  {
    name: 'turn_schedule',
    description: '在当前回合结束后安排一次自动续跑。有明确下一步且不需要用户新输入时必须使用，不要把“接下来可以……”当成回合结尾；需要用户拍板、等待审批或没有具体下一步时不要使用。可等待后台任务队列空闲后继续。自动续跑受总时长预算约束（默认 4 小时），单次等待最多 15 分钟。',
    permission: 'write',
    inputSchema: obj({
      reason: { type: 'string' },
      delayMs: { type: 'integer', minimum: 0, maximum: 900000 },
      waitForTasks: { type: 'boolean' },
      timeoutMs: { type: 'integer', minimum: 5000, maximum: 900000 }
    }, ['reason']),
    async run(ctx, args) {
      if (!ctx.scheduleWake) throw new Error('当前环境不支持自动续跑')
      const result = ctx.scheduleWake({
        reason: String(args.reason || ''),
        delayMs: Number(args.delayMs) || 0,
        waitForTasks: args.waitForTasks === true,
        timeoutMs: Number(args.timeoutMs) || undefined
      })
      return {
        summary: result.scheduled ? `已安排回合结束后继续：${result.reason}` : `未安排续跑：${result.reason}`,
        data: result,
        warnings: result.scheduled ? undefined : [result.reason]
      }
    }
  },
  {
    name: 'artifact_slice',
    description: `分页读取工具结果留下的大对象。工具结果超过 ${ARTIFACT_LIMITS.inlineThresholdChars} 字符时会变成 artifactId 与预览；offset/length 按字符计，返回 total 与 nextOffset，eof=true 表示已到末尾。`,
    permission: 'read',
    inputSchema: obj({
      artifactId: { type: 'integer' },
      offset: { type: 'integer', minimum: 0 },
      length: { type: 'integer', minimum: ARTIFACT_LIMITS.sliceMinChars, maximum: ARTIFACT_LIMITS.sliceMaxChars }
    }, ['artifactId']),
    async run(ctx, args) {
      if (!ctx.artifactSlice) throw new Error('当前环境不支持 artifact 读取')
      const artifactId = Number(args.artifactId)
      const offset = Math.max(0, Number(args.offset) || 0)
      const slice = ctx.artifactSlice(artifactId, offset, Number(args.length) || ARTIFACT_LIMITS.sliceDefaultChars)
      if (!slice) throw new Error('artifact 不存在')
      const nextOffset = offset + slice.text.length
      const eof = nextOffset >= slice.total
      return {
        summary: `读取 artifact ${artifactId} ${offset ? `从 ${offset} 起` : '开头'}的 ${slice.text.length} 字符，共 ${slice.total} 字符${eof ? '，已到末尾' : `，未读完，下次 offset=${nextOffset}`}。`,
        data: { artifactId, offset, nextOffset, total: slice.total, eof, text: slice.text }
      }
    }
  },
  {
    name: 'tasks_list',
    description: '读取任务队列对账快照：运行中的任务（含 FreeVideo 作业号、进度与最近心跳）、排队数量、本会话未完成任务与最近结束项。任务串行执行，queued 只表示等待，不代表已开始；运行中 idleSec 超过 120 秒说明迟迟没有进展。',
    permission: 'read',
    inputSchema: obj({}),
    async run(ctx) {
      const all = getTasks()
      const running = all.filter(task => task.status === 'running')
      const queued = all.filter(task => task.status === 'queued')
      const mine = all.filter(task => task.projectId === ctx.projectId && (task.status === 'queued' || task.status === 'running'))
      const recent = all
        .filter(task => task.status === 'done' || task.status === 'failed' || task.status === 'cancelled')
        .sort((a, b) => b.id - a.id)
        .slice(0, 10)
      const stale = running.filter(task => Date.now() - task.updatedAt > TASK_STALE_MS)
      return {
        summary: `运行 ${running.length} 个、排队 ${queued.length} 个；本会话未完成 ${mine.length} 个。`,
        data: {
          running: running.map(compactTaskView),
          queued: { count: queued.length, mine: queued.filter(task => task.projectId === ctx.projectId).length },
          mine: mine.slice(0, 30).map(compactTaskView),
          recent: recent.map(compactTaskView),
          note: '队列串行执行：同一时刻只有 1 个任务运行；queued 是等待，不是已开始；运行中 idleSec 过大表示任务长时间没有新进展。'
        },
        warnings: stale.length ? stale.map(task => `任务 ${task.id}「${task.label}」已 ${Math.round((Date.now() - task.updatedAt) / 1000)} 秒无进展，可能卡住；可取消后重试。`) : undefined
      }
    }
  }
  ,
  {
    name: 'mcp_search',
    description: '搜索已登记的 MCP 服务器与其工具；返回 ID、描述、权限、加载状态与参数 schema（字段类型、枚举、必填项）。结果较多时部分工具只给必填项与字段级类型/枚举，按工具名再搜可缩小范围。permission=unknown 只表示服务器未标注，不代表未授权。调用外部工具前先搜索，并按返回的 schema 填参数。',
    permission: 'read',
    inputSchema: obj({ query: { type: 'string', description: '可选关键词' } }),
    async run(ctx, args) {
      if (!ctx.capabilities) throw new Error('能力管理器未就绪')
      const data = await ctx.capabilities.search(String(args?.query || '')) as any
      const servers = Array.isArray(data.servers) ? data.servers : []
      const failed = servers.filter((server: any) => server.error).map((server: any) => `${server.name}：${server.error}`)
      return {
        summary: `找到 ${servers.length} 个 MCP 服务器${failed.length ? `；${failed.length} 个连接失败：${failed.join('；')}` : ''}。`,
        data: { servers }
      }
    }
  },
  {
    name: 'skill_search',
    description: '搜索已登记技能；返回名称、ID、说明、启用与加载状态。运行技能脚本或读取技能前先搜索。',
    permission: 'read',
    inputSchema: obj({ query: { type: 'string', description: '可选关键词' } }),
    async run(ctx, args) {
      if (!ctx.capabilities) throw new Error('能力管理器未就绪')
      const data = await ctx.capabilities.search(String(args?.query || '')) as any
      const skills = Array.isArray(data.skills) ? data.skills : []
      return {
        summary: `找到 ${skills.length} 个技能。`,
        data: { skills }
      }
    }
  },
  {
    name: 'mcp_call',
    description: '调用一个已启用、已加载或可自动加载的 MCP 工具。完全访问档不再询问；自动审批只在写入/破坏性工具前确认；每次询问会在调用前确认。结果进入审计。',
    permission: 'write',
    inputSchema: obj({
      serverId: { type: 'string' },
      tool: { type: 'string' },
      arguments: { type: 'object', additionalProperties: true }
    }, ['serverId', 'tool']),
    async run(ctx, args) {
      if (!ctx.capabilities) throw new Error('能力管理器未就绪')
      const serverRef = String(args.serverId)
      const toolName = String(args.tool)
      const callArguments = stageFreeVideoArguments(ctx, serverRef, toolName, (args.arguments || {}) as Record<string, unknown>)
      const asyncFreeVideo = ctx.background && isFreeVideoServer(ctx, serverRef) && /^freevideo_(generate|generate_image)$/.test(toolName)
      const result = await ctx.capabilities.callMcp(serverRef, toolName, callArguments, {
        projectId: ctx.projectId,
        turnId: ctx.turnId,
        autonomy: ctx.settings.agent?.autonomy
      })
      if (asyncFreeVideo && ctx.background) {
        const job = unwrapFreeVideoJob(result.data)
        const jobId = String(job?.id || '')
        if (/^j[0-9a-f]{12}$/.test(jobId) && !JOB_SETTLED.test(String(job?.status || ''))) {
          const kindLabel = toolName === 'freevideo_generate_image' ? '图片生成' : '视频生成'
          const label = `${kindLabel} ${String((result.data as any)?.label || job?.label || callArguments.label || jobId)}`
          const capability = ctx.capabilities
          const taskId = ctx.background.submit({
            label,
            detail: String(job?.status || ''),
            jobRef: jobId,
            cancel: () => {
              // 应用侧取消要传递到 FreeVideo，否则任务只会在本机标成取消、GPU 作业仍占着资源
              capability.callMcp(serverRef, 'freevideo_cancel', { id: jobId }, {
                projectId: ctx.projectId,
                turnId: ctx.turnId,
                autonomy: ctx.settings.agent?.autonomy
              }).catch(() => {})
            },
            run: async worker => {
              let last: any = job
              // MCP 通道可能不再响应；轮询必须有超时，否则单条任务会永久占住串行任务队列
              const pollJob = () => new Promise<Awaited<ReturnType<typeof capability.callMcp>>>((resolve, reject) => {
                const done = () => {
                  clearTimeout(timer)
                  worker.signal.removeEventListener('abort', onAbort)
                }
                const onAbort = () => { done(); reject(new Error('已取消')) }
                const timer = setTimeout(() => { done(); reject(new Error('状态查询超时')) }, 90_000)
                worker.signal.addEventListener('abort', onAbort, { once: true })
                capability.callMcp(serverRef, 'freevideo_job', { id: jobId, wait: 25 }, {
                  projectId: ctx.projectId,
                  turnId: ctx.turnId,
                  autonomy: ctx.settings.agent?.autonomy
                }).then(result => { done(); resolve(result) }, error => { done(); reject(error) })
              })
              for (;;) {
                if (worker.signal.aborted) throw new Error('已取消')
                const polled = await pollJob()
                last = unwrapFreeVideoJob(polled.data) || last
                const status = String(last?.status || '')
                const progress = Number(last?.progress)
                worker.update(Number.isFinite(progress) ? Math.min(99, Math.max(1, progress)) : 50, status)
                if (/^succeeded$/i.test(status)) return last
                if (/^(failed|cancelled|interrupted)$/i.test(status)) throw new Error(String(last?.error || `任务${status}`))
                await new Promise(resolve => setTimeout(resolve, 3000))
              }
            },
            resultText: view => freeVideoJobText(view, label)
          })
          return {
            summary: `已转入后台任务「${label}」（任务 ${taskId}）；完成后会自动把结果送回对话，不需要再轮询。`,
            data: { taskId, jobId, status: job?.status || 'running' }
          }
        }
      }
      const listing = isFreeVideoServer(ctx, serverRef) && FREEVIDEO_LISTING_TOOLS.has(toolName)
      // 列表类工具只查状态，不把历史媒体再复制一遍到工作区
      const media = listing ? { files: [], warnings: [] } : materializeMcpMedia(ctx, serverRef, result.data)
      const compacted = toolName === 'freevideo_jobs' ? compactFreeVideoJobs(result.data) : result.data
      const payload = compacted && typeof compacted === 'object' && !Array.isArray(compacted)
        ? { ...(compacted as Record<string, unknown>), ...(media.files.length ? { _materials: media.files } : {}) }
        : { value: compacted, ...(media.files.length ? { _materials: media.files } : {}) }
      return {
        summary: toolName === 'freevideo_jobs'
          ? `已调用 ${serverRef}.${args.tool}：${freeVideoJobsSummary(compacted)}。`
          : `已调用 ${serverRef}.${args.tool}${media.files.length ? `，已落地 ${media.files.length} 个媒体文件到工作区` : ''}。`,
        data: { text: result.text, data: payload, auditId: result.auditId },
        warnings: media.warnings.length ? media.warnings : undefined
      }
    }
  },
  {
    name: 'mcp_request_install',
    description: '请求用户安装 MCP；可附内联配置（本地 command/args，或远程 url + headers），也可按已扫描名称。用户给的是 mcpServers 包装时，取其中该服务器的 url/headers/command。只创建安装确认请求，批准后才写入能力注册表，默认停用。',
    permission: 'write',
    inputSchema: obj({
      name: { type: 'string', description: 'MCP 名称' },
      config: {
        type: 'object',
        description: '仅 mcp：本地 stdio 用 command/args；远程用 url/http headers；不传则按已扫描名称',
        properties: {
          command: { type: 'string' },
          args: { type: 'array', items: { type: 'string' } },
          cwd: { type: 'string' },
          env: { type: 'object', additionalProperties: { type: 'string' } },
          url: { type: 'string', description: '远程 MCP 的 http(s) 地址' },
          headers: { type: 'object', additionalProperties: { type: 'string' }, description: '远程请求头，例如 X-Client-Id' },
          timeoutMs: { type: 'number' }
        },
        additionalProperties: false
      }
    }, ['name']),
    async run(ctx, args) {
      if (!ctx.capabilities) throw new Error('能力管理器未就绪')
      const request = ctx.capabilities.requestInstall('mcp', String(args.name), args.config)
      const installed = await ctx.capabilities.awaitInstall(String(request.requestId), ctx.signal)
      if (!installed) throw new Error('安装确认未完成：用户拒绝、取消或等待超时')
      return {
        summary: `已安装 ${request.name}（默认停用）；需要时用 mcp_enable 启用后再使用。`,
        data: { requestId: request.requestId, kind: 'mcp', name: request.name, installed: true }
      }
    }
  },
  {
    name: 'skill_load',
    description: '加载一个已启用的 Skill 完整说明与资源清单；加载状态会在能力页显示。',
    permission: 'read',
    inputSchema: obj({ name: { type: 'string' } }, ['name']),
    async run(ctx, args) {
      if (!ctx.capabilities) throw new Error('能力管理器未就绪')
      const skill = ctx.capabilities.loadSkill(String(args.name))
      return { summary: `已加载技能：${skill.config.name}。`, data: skill }
    }
  },
  {
    name: 'skill_read',
    description: '读取 Skill 目录内的参考资源；路径必须位于技能目录内。',
    permission: 'read',
    inputSchema: obj({ name: { type: 'string' }, path: { type: 'string' } }, ['name', 'path']),
    async run(ctx, args) {
      if (!ctx.capabilities) throw new Error('能力管理器未就绪')
      const text = ctx.capabilities.readSkill(String(args.name), String(args.path))
      return { summary: `已读取技能资源：${args.path}。`, data: { text } }
    }
  },
  {
    name: 'individual_search',
    description: '搜索当前素材库的个体/道具，返回名称、类型、状态、描述与外观特征；只读。',
    permission: 'read',
    inputSchema: obj({
      keyword: { type: 'string' },
      entityType: { type: 'string', enum: ['person', 'animal', 'virtual', 'mascot', 'prop', 'other'] }
    }),
    async run(ctx, args) {
      const keyword = String(args?.keyword || '').trim().toLowerCase()
      const entityType = typeof args?.entityType === 'string' ? args.entityType : ''
      const rows = (ctx.individuals?.list() || []).filter(item => {
        if (entityType && item.entityType !== entityType) return false
        if (!keyword) return true
        return [item.name, item.alias, item.description, ...item.traits.map(t => t.key + t.value)].join(' ').toLowerCase().includes(keyword)
      }).slice(0, TOOL_LIMITS.searchRowsMax)
      return {
        summary: `找到 ${rows.length} 个个体/道具。`,
        data: rows.map(item => ({
          id: item.id, name: item.name, alias: item.alias, entityType: item.entityType,
          status: item.status, description: item.description, traits: item.traits,
          refs: item.refs.length, views: item.views.map(view => view.kind),
          voice: item.voice ? { durationMs: item.voice.durationMs, source: item.voice.source } : null
        }))
      }
    }
  },
  {
    name: 'web_search',
    description: '搜索网页，返回标题、链接、摘要与来源域名；需要网页正文时用 web_open 打开结果链接。',
    permission: 'read',
    inputSchema: obj({ query: { type: 'string' }, count: { type: 'integer', minimum: 1, maximum: TOOL_LIMITS.webResultMax } }, ['query']),
    async run(ctx, args) {
      const query = String(args?.query || '').trim()
      if (!query) throw new Error('搜索关键词为空')
      const count = Math.max(1, Math.min(TOOL_LIMITS.webResultMax, Number(args?.count) || TOOL_LIMITS.webResultDefault))
      const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}&format=rss&count=${count}`
      const res = await fetch(url, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(TOOL_LIMITS.webTimeoutMs)]) })
      if (!res.ok) throw new Error(`搜索请求失败 HTTP ${res.status}`)
      const xml = await res.text()
      const decode = (value: string) => value
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
        .trim()
      const items: { title: string; url: string; snippet: string; domain: string }[] = []
      const blocks = xml.match(/<item>[\s\S]*?<\/item>/g) || []
      for (const block of blocks) {
        const title = decode((block.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '')
        const link = decode((block.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || '')
        const snippet = decode((block.match(/<description>([\s\S]*?)<\/description>/) || [])[1] || '')
        if (!title || !link) continue
        let domain = ''
        try { domain = new URL(link).hostname.replace(/^www\./, '') } catch {}
        items.push({ title, url: link, snippet, domain })
        if (items.length >= count) break
      }
      return {
        summary: `搜索「${query}」返回 ${items.length} 条结果。`,
        data: { query, items }
      }
    }
  },
  {
    name: 'web_open',
    description: '打开网页并读取正文（HTML 转纯文本）。只允许 http/https，不访问本机或内网地址，不执行 JavaScript、不处理登录态；需要脚本渲染或登录的页面可能读不到正文。默认返回 6000 字，可用 maxChars 调整。',
    permission: 'read',
    inputSchema: obj({
      url: { type: 'string' },
      maxChars: { type: 'integer', minimum: 500, maximum: TOOL_LIMITS.webOpenCharsMax }
    }, ['url']),
    async run(ctx, args) {
      const url = String(args?.url || '').trim()
      if (!url) throw new Error('网页地址为空')
      const page = await openWebPage(url, ctx.signal, Number(args?.maxChars) || TOOL_LIMITS.webOpenCharsDefault)
      let host = ''
      try { host = new URL(page.url).hostname.replace(/^www\./, '') } catch {}
      return {
        summary: `已打开 ${host || '网页'}${page.title ? `：${page.title}` : ''}（${page.text.length} 字${page.truncated ? '，已截断' : ''}）`,
        data: page
      }
    }
  },
  {
    name: 'tool_load',
    description: '按名称加载工具定义。工具目录里的工具默认只列名称与用途，首次使用前先用本工具加载完整参数；一次可加载多个，已加载的工具在后续步骤可直接调用。',
    permission: 'read',
    inputSchema: obj({
      names: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 }
    }, ['names']),
    async run(ctx, args) {
      const names = [...new Set((Array.isArray(args?.names) ? args.names : []).map((name: unknown) => String(name || '').trim()).filter(Boolean))].slice(0, 20)
      if (!names.length) throw new Error('需要至少一个工具名')
      if (!ctx.loadTools) throw new Error('工具加载不可用')
      const { loaded, unknown } = ctx.loadTools(names)
      if (!loaded.length) throw new Error(`没有匹配的工具：${names.join('、')}。按工具目录里的名称重新请求。`)
      return {
        summary: `已加载 ${loaded.length} 个工具${unknown.length ? `，未找到 ${unknown.join('、')}` : ''}；下一步可直接调用。`,
        data: { loaded, unknown }
      }
    }
  },
  {
    name: 'skill_run_script',
    description: '运行已加载技能声明的受控 Node 脚本。script 可传 manifest 的 id、名称或 entry 路径；参数以 JSON 从 stdin 传入。脚本 cwd 是当前任务工作区的 out/，文件路径都从这里算。',
    permission: 'write',
    inputSchema: obj({
      skill: { type: 'string' },
      script: { type: 'string' },
      args: { type: 'object' }
    }, ['skill', 'script']),
    async run(ctx, args) {
      if (!ctx.capabilities) throw new Error('能力管理器未就绪')
      const cwd = ctx.taskWorkspace ? ctx.taskWorkspace.scriptDir(ctx.sessionId, ctx.projectId) : undefined
      const result = await ctx.capabilities.runSkillScript(
        String(args.skill),
        String(args.script),
        args.args && typeof args.args === 'object' ? args.args : {},
        ctx.signal,
        { projectId: ctx.projectId, turnId: ctx.turnId, cwd }
      )
      return {
        summary: `已运行技能脚本：${result.skill} / ${result.script}。`,
        data: { stdout: result.stdout.slice(0, TOOL_LIMITS.stdoutChars), stderr: result.stderr.slice(0, TOOL_LIMITS.stderrChars), code: result.code }
      }
    }
  },
  {
    name: 'platform_list',
    description: '查看已登记的视频平台、连接方式、启用状态、连接状态、生成能力与 MCP 工具。capabilities 中 nativeAudio 表示该通道可原生带声，nativeAudioModels 是支持该能力的模型；referenceAudioWithFrames=false 表示参考音频与首尾帧不能同时使用。',
    permission: 'read',
    inputSchema: obj({}),
    async run(ctx) {
      if (!ctx.platforms) throw new Error('平台接入未就绪')
      const rows = ctx.platforms.listWithSchemas().map(item => ({ id: item.id, name: item.name, mode: item.mode, enabled: item.enabled, configured: item.configured, connected: item.connected, detail: item.detail, capabilities: item.capabilities, tools: item.toolSchemas.slice(0, TOOL_LIMITS.toolListPerPlatform) }))
      return { summary: `已登记 ${rows.length} 个平台，${rows.filter(item => item.connected).length} 个已连接。`, data: rows }
    }
  },
  {
    name: 'platform_quota',
    description: '查询平台账号额度或积分：可灵 CLI 用 account 命令，MCP 服务器有额度工具时直调；其余通道返回控制台路径，不编造余额。',
    permission: 'read',
    inputSchema: obj({ platform: { type: 'string', enum: ['bailian', 'kling', 'minimax', 'jimeng', 'vidu'] } }, ['platform']),
    async run(ctx, args) {
      if (!ctx.platforms) throw new Error('平台接入未就绪')
      const quota = await ctx.platforms.quota(String(args.platform) as any)
      return { summary: quota.supported ? `已查询 ${args.platform} 账号额度。` : quota.text, data: quota.data }
    }
  },
  {
    name: 'platform_submit',
    description: '通过已启用平台适配器提交生成任务。kind=video 出视频，kind=image 出图，kind=audio 合成语音（prompt 即台词文本）。分辨率只传 720P / 1080P（短边），画幅单独传 aspectRatio；宽高由平台按两者推导，不要传 MP 或像素量档位。可指定 shotId，用当前镜头的首尾帧、提示词和项目平台；也可传素材 ID、工作区相对路径或公网 URL。百炼 API 通道会把本地图片和参考音频编码成内联数据，不需要公网 URL 或中转脚本；其他 API 通道暂只接受公网 URL。百炼视频默认 happywan，首尾帧控制与参考生视频模式互斥；参考视频不默认启用，仅显式传 referenceVideoUrls 才发送；参考音频用 referenceAudioCastIds（项目角色音色参考音频）或 referenceAudioUrls，只作音色与声音风格参考，台词内容必须写进 prompt；HappyWan 默认生成原生音频；用参考素材时把 includeShotFrames 设为 false，避免自动带镜头首尾帧。HappyWan 的参考音频不能与首尾帧同时使用：原生带声且要锁角色音色时，改用 referencePaths 传角色/场景参考图，不传 firstFramePath/lastFramePath。提交属于付费敏感动作。同一视图下的多个角色/道具用 batch 一次提交，内部最多并发 3 个；单个角色的四视图仍逐视图提交。',
    permission: 'write',
    inputSchema: obj({
      platform: { type: 'string', enum: ['bailian', 'kling', 'minimax', 'jimeng', 'vidu'] },
      kind: { type: 'string', enum: ['video', 'image', 'audio'] },
      shotId: { type: ['integer', 'null'] },
      prompt: { type: 'string' },
      text: { type: 'string' },
      negativePrompt: { type: 'string' },
      model: { type: 'string' },
      duration: { type: 'number' },
      resolution: { type: 'string', enum: AI_RESOLUTION_OPTIONS.map(item => item.value) },
      aspectRatio: { type: 'string', enum: [...AI_ASPECT_RATIOS] },
      voice: { type: 'string' },
      format: { type: 'string' },
      sampleRate: { type: 'number' },
      firstFrameAssetId: { type: ['integer', 'null'] },
      lastFrameAssetId: { type: ['integer', 'null'] },
      referenceAssetIds: { type: 'array', items: { type: 'integer' } },
      firstFramePath: { type: 'string', description: '工作区或项目文件相对路径，如 out/platform/bailian/task-1.png' },
      lastFramePath: { type: 'string', description: '工作区或项目文件相对路径' },
      referencePaths: { type: 'array', items: { type: 'string' }, maxItems: 50, description: '参考图的工作区或项目文件相对路径，按顺序传入' },
      firstFrameUrl: { type: 'string' },
      lastFrameUrl: { type: 'string' },
      referenceUrls: { type: 'array', items: { type: 'string' } },
      referenceVideoUrls: { type: 'array', items: { type: 'string' } },
      referenceAudioUrls: { type: 'array', items: { type: 'string' } },
      referenceAudioCastIds: { type: 'array', items: { type: 'string' } },
      includeShotFrames: { type: 'boolean' },
      batch: {
        type: 'array',
        maxItems: PLATFORM_LIMITS.submitBatchMax,
        description: '批量提交独立任务；同一视图下的多个角色/道具一次提交，单个角色的四视图仍要逐视图调用。每项继承顶层 kind 与未覆盖参数。',
        items: obj({
          label: { type: 'string', description: '任务标签，只用于回执，如角色名+视图' },
          prompt: { type: 'string' },
          model: { type: 'string' },
          duration: { type: 'number' },
          resolution: { type: 'string', enum: AI_RESOLUTION_OPTIONS.map(item => item.value) },
          aspectRatio: { type: 'string', enum: [...AI_ASPECT_RATIOS] },
          firstFramePath: { type: 'string' },
          lastFramePath: { type: 'string' },
          referencePaths: { type: 'array', items: { type: 'string' }, maxItems: 50 },
          firstFrameUrl: { type: 'string' },
          lastFrameUrl: { type: 'string' },
          referenceUrls: { type: 'array', items: { type: 'string' } }
        }, ['prompt'])
      }
    }, []),
    async run(ctx, args) {
      if (!ctx.platforms) throw new Error('平台接入未就绪')
      const project = ctx.projectId ? ctx.db.getAiOutlineBundle(ctx.projectId) : null
      const shotId = args.shotId == null ? null : Number(args.shotId)
      const shot = shotId && project ? project.shots.find(item => item.outlineId === shotId) : null
      if (shotId && !shot) throw new Error('镜头不存在')
      const platform = String(args.platform || '').trim() as any
      if (!platform) throw new Error('未指定平台')
      const kind = args.kind === 'image' || args.kind === 'audio' ? args.kind : 'video'
      const batch = Array.isArray(args.batch) ? args.batch : []
      if (batch.length) {
        if (batch.length > PLATFORM_LIMITS.submitBatchMax) throw new Error(`批量提交最多 ${PLATFORM_LIMITS.submitBatchMax} 个任务`)
        if (!args.kind) throw new Error('批量提交需显式指定 kind（image / video / audio）')
        if (shotId) throw new Error('批量提交不能绑定单个镜头；请在每项里传首尾帧或参考图')
        const kindLabel = kind === 'image' ? '图片' : kind === 'audio' ? '语音' : '视频'
        const settled = await mapLimit(batch, PLATFORM_LIMITS.submitConcurrency, async (item: any, index: number) => {
          const prompt = String(item?.prompt || '').trim()
          if (!prompt) throw new Error(`第 ${index + 1} 个任务提示词为空`)
          const firstFramePath = item?.firstFramePath ? inputFile(ctx, item.firstFramePath, `第 ${index + 1} 个任务首帧图`) : undefined
          const lastFramePath = item?.lastFramePath ? inputFile(ctx, item.lastFramePath, `第 ${index + 1} 个任务尾帧图`) : undefined
          const referencePaths = Array.isArray(item?.referencePaths)
            ? item.referencePaths.map((value: unknown) => inputFile(ctx, value, `第 ${index + 1} 个任务参考图`))
            : []
          const result = await ctx.platforms!.submit(platform, {
            prompt,
            kind,
            model: item?.model ? String(item.model) : (args.model ? String(args.model) : undefined),
            duration: Number.isFinite(item?.duration) ? Number(item.duration) : (Number.isFinite(args.duration) ? Number(args.duration) : undefined),
            resolution: item?.resolution ? String(item.resolution) : (args.resolution ? String(args.resolution) : undefined),
            aspectRatio: item?.aspectRatio ? String(item.aspectRatio) : (args.aspectRatio ? String(args.aspectRatio) : undefined),
            firstFramePath,
            lastFramePath,
            referencePaths: referencePaths.length ? referencePaths : undefined,
            firstFrameUrl: item?.firstFrameUrl ? String(item.firstFrameUrl) : undefined,
            lastFrameUrl: item?.lastFrameUrl ? String(item.lastFrameUrl) : undefined,
            referenceUrls: Array.isArray(item?.referenceUrls) ? item.referenceUrls.map(String).filter(Boolean) : undefined
          }, { projectId: ctx.projectId, turnId: ctx.turnId })
          const media = await downloadPlatformMedia(ctx, result, kind)
          if (media.paths.length) result.paths = [...new Set([...(result.paths || []), ...media.paths])]
          if (media.previewUrls.length) result.previewUrls = media.previewUrls
          if (media.previewSizes.length) result.previewSizes = media.previewSizes
          return { index, label: String(item?.label || `任务 ${index + 1}`), result, warnings: media.warnings }
        })
        const succeeded = settled
          .filter((item): item is PromiseFulfilledResult<{ index: number; label: string; result: any; warnings: string[] }> => item.status === 'fulfilled')
          .map(item => item.value)
        const failed = settled
          .map((item, index) => item.status === 'rejected' ? { index, error: String(item.reason?.message || item.reason || '提交失败') } : null)
          .filter((item): item is { index: number; error: string } => !!item)
        const warnings = [
          ...failed.map(item => `第 ${item.index + 1} 个任务：${item.error}`),
          ...succeeded.flatMap(item => item.warnings || [])
        ]
        const saved = succeeded.reduce((sum, item) => sum + (item.result.paths?.length || 0), 0)
        return {
          summary: `批量提交 ${batch.length} 个${kindLabel}任务：成功 ${succeeded.length}，失败 ${failed.length}${saved ? `，已保存 ${saved} 个结果到工作区` : ''}。`,
          data: { count: batch.length, tasks: succeeded.map(item => ({ label: item.label, ...item.result })), errors: failed },
          warnings: warnings.length ? warnings : undefined,
          changed: changeSet(succeeded.map(item => entity('task', item.result.taskId, `${platform} · ${item.label || item.result.state}`)))
        }
      }
      const prompt = String(args.prompt || args.text || (kind === 'audio' ? '' : shot?.positivePrompt) || '').trim()
      if (!prompt) throw new Error(kind === 'audio' ? '台词文本为空' : '提示词为空')
      const relPath = (rel: string | null | undefined) => rel ? path.join(ctx.db.root, rel) : undefined
      const sourceAsset = shot?.sourceAssetId && project ? project.assets.find(asset => asset.assetId === shot.sourceAssetId) : null
      const sourceImagePath = sourceAsset?.kind === 'image' ? ctx.db.assetAbsPath(sourceAsset.assetId) || undefined : undefined
      const includeShotFrames = args.includeShotFrames !== false
      const explicitFirst = args.firstFramePath ? inputFile(ctx, args.firstFramePath, '首帧图') : undefined
      const explicitLast = args.lastFramePath ? inputFile(ctx, args.lastFramePath, '尾帧图') : undefined
      if (explicitFirst && args.firstFrameAssetId != null) throw new Error('首帧图和首帧素材 ID 只能传一种')
      if (explicitLast && args.lastFrameAssetId != null) throw new Error('尾帧图和尾帧素材 ID 只能传一种')
      const firstFramePath = explicitFirst || (args.firstFrameAssetId != null ? ctx.db.assetAbsPath(Number(args.firstFrameAssetId)) || undefined : (includeShotFrames ? (relPath(shot?.firstRel) || sourceImagePath) : undefined))
      const lastFramePath = explicitLast || (args.lastFrameAssetId != null ? ctx.db.assetAbsPath(Number(args.lastFrameAssetId)) || undefined : (includeShotFrames ? relPath(shot?.lastRel) : undefined))
      const referencePaths = [
        ...(Array.isArray(args.referenceAssetIds)
          ? args.referenceAssetIds.map(id => ctx.db.assetAbsPath(Number(id))).filter((value): value is string => !!value)
          : []),
        ...(Array.isArray(args.referencePaths) ? args.referencePaths.map(item => inputFile(ctx, item, '参考图')) : [])
      ]
      const hasRefMedia = (Array.isArray(args.referenceUrls) && args.referenceUrls.length > 0)
        || (Array.isArray(args.referenceVideoUrls) && args.referenceVideoUrls.length > 0)
        || (Array.isArray(args.referenceAudioUrls) && args.referenceAudioUrls.length > 0)
        || (Array.isArray(args.referenceAudioCastIds) && args.referenceAudioCastIds.length > 0)
        || referencePaths.length > 0
      if (platform === 'bailian' && kind === 'video' && hasRefMedia && (firstFramePath || lastFramePath)) {
        throw new Error('参考生视频模式与首尾帧控制不能同时使用：请去掉首尾帧，或只保留首尾帧而不传参考素材')
      }
      const referenceAudioPaths: string[] = []
      for (const raw of Array.isArray(args.referenceAudioCastIds) ? args.referenceAudioCastIds : []) {
        const castId = String(raw)
        const role = project?.cast.find(item => item.id === castId)
        if (!role) throw new Error(`角色 ${castId} 不存在`)
        if (!role.voiceRel) throw new Error(`角色 ${castId} 没有音色参考音频`)
        referenceAudioPaths.push(path.join(ctx.db.root, role.voiceRel))
      }
      const result = await ctx.platforms.submit(platform, {
        prompt,
        kind,
        negativePrompt: args.negativePrompt ? String(args.negativePrompt) : undefined,
        model: args.model ? String(args.model) : undefined,
        duration: Number.isFinite(args.duration) ? Number(args.duration) : kind === 'video' && shot ? Math.round(shot.durationMs / 1000) : undefined,
        resolution: args.resolution ? String(args.resolution) : project?.project.resolution,
        aspectRatio: args.aspectRatio ? String(args.aspectRatio) : project?.project.aspectRatio,
        voice: args.voice ? String(args.voice) : undefined,
        format: args.format ? String(args.format) : undefined,
        sampleRate: Number.isFinite(args.sampleRate) ? Number(args.sampleRate) : undefined,
        firstFramePath,
        lastFramePath,
        referencePaths: referencePaths.length ? referencePaths : undefined,
        referenceAudioPaths: referenceAudioPaths.length ? referenceAudioPaths : undefined,
        firstFrameUrl: args.firstFrameUrl ? String(args.firstFrameUrl) : undefined,
        lastFrameUrl: args.lastFrameUrl ? String(args.lastFrameUrl) : undefined,
        referenceUrls: Array.isArray(args.referenceUrls) ? args.referenceUrls.map(String).filter(Boolean) : undefined,
        referenceVideoUrls: Array.isArray(args.referenceVideoUrls) ? args.referenceVideoUrls.map(String).filter(Boolean) : undefined,
        referenceAudioUrls: Array.isArray(args.referenceAudioUrls) ? args.referenceAudioUrls.map(String).filter(Boolean) : undefined
      }, { projectId: ctx.projectId, turnId: ctx.turnId, outlineId: shotId || undefined })
      const media = await downloadPlatformMedia(ctx, result, kind)
      if (media.paths.length) result.paths = [...new Set([...(result.paths || []), ...media.paths])]
      if (media.previewUrls.length) result.previewUrls = media.previewUrls
      if (media.previewSizes.length) result.previewSizes = media.previewSizes
      const kindLabel = kind === 'image' ? '图片' : kind === 'audio' ? '语音' : '视频'
      const warnings = [...media.warnings]
      const submittedModel = String(args.model || (platform === 'bailian' && kind === 'video' ? 'happywan' : ''))
      if (platform === 'bailian' && kind === 'video' && /^happywan(?:-|$)/i.test(submittedModel)
        && !(Array.isArray(args.referenceAudioCastIds) && args.referenceAudioCastIds.length)
        && !(Array.isArray(args.referenceAudioUrls) && args.referenceAudioUrls.length)) {
        warnings.push('HappyWan 原生带声未传角色音色参考音频，本次对白使用模型默认音色；需要锁定音色先执行 cast_voice_set。')
      }
      return {
        summary: `已提交${kindLabel}生成到${platform}，任务 ${result.taskId}（${result.state}）${media.paths.length ? `，已保存 ${media.paths.length} 个结果到工作区` : ''}。`,
        data: result,
        warnings: warnings.length ? warnings : undefined,
        changed: changeSet([entity('task', result.taskId, `${platform} · ${result.state}`)])
      }
    }
  },
  {
    name: 'platform_status',
    description: '查询已提交的平台任务状态；成功时把结果下载到当前会话工作区 out/platform/ 并在 paths 返回本地相对路径。',
    permission: 'read',
    inputSchema: obj({
      platform: { type: 'string', enum: ['bailian', 'kling', 'minimax', 'jimeng', 'vidu'] },
      taskId: { type: 'string' }
    }, ['platform', 'taskId']),
    async run(ctx, args) {
      if (!ctx.platforms) throw new Error('平台接入未就绪')
      const result = await ctx.platforms.status(String(args.platform) as any, String(args.taskId), { projectId: ctx.projectId, turnId: ctx.turnId })
      const record = ctx.platforms.task(String(args.platform) as any, String(args.taskId))
      const media = await downloadPlatformMedia(ctx, result, record?.kind)
      result.paths = [...new Set([...(result.paths || []), ...media.paths])]
      if (media.previewUrls.length) result.previewUrls = media.previewUrls
      if (media.previewSizes.length) result.previewSizes = media.previewSizes
      return {
        summary: `任务 ${args.taskId}：${result.state}${result.urls.length ? `，${result.urls.length} 个结果` : ''}${result.paths.length ? `，已保存 ${result.paths.length} 个到工作区` : ''}。`,
        data: result,
        warnings: media.warnings.length ? media.warnings : undefined
      }
    }
  },
  {
    name: 'platform_call',
    description: '调用已启用平台 MCP 服务器上的工具，用于上传参考、提交生成、查询任务或下载结果。先用 platform_list 查看工具名。',
    permission: 'write',
    inputSchema: obj({
      platform: { type: 'string', enum: ['bailian', 'kling', 'minimax', 'jimeng', 'vidu'] },
      tool: { type: 'string' },
      args: { type: 'object' }
    }, ['platform', 'tool']),
    async run(ctx, args) {
      if (!ctx.platforms) throw new Error('平台接入未就绪')
      const callArgs = args.args && typeof args.args === 'object' ? args.args as Record<string, unknown> : {}
      const result = await ctx.platforms.call(String(args.platform) as any, String(args.tool), callArgs, { projectId: ctx.projectId, turnId: ctx.turnId })
      const hint = Object.values(callArgs).find(value => typeof value === 'string' && value.trim()) as string | undefined
      return { summary: hint ? `平台工具 ${args.tool}（${hint.slice(0, TOOL_LIMITS.hintChars)}）已执行。` : `平台工具 ${args.tool} 已执行。`, data: result }
    }
  },
  ...CAPABILITY_TOOLS,
  ...UI_TOOLS,
  ...WORKSPACE_TOOLS,
  WORKSPACE_RUN_TOOL
]

export const CORE_TOOL_NAMES = new Set([
  'tool_load', 'ask_user_question', 'turn_schedule', 'agent_delegate', 'artifact_slice', 'tasks_list',
  'project_get', 'shot_progress', 'library_search', 'individual_search',
  'outline_apply', 'outline_shot_update', 'cast_add', 'shot_frame_apply', 'shot_result_add', 'shot_audio_track_add',
  'library_import', 'analyze_assets', 'platform_submit',
  'web_search', 'web_open',
  'workspace_list', 'workspace_read', 'workspace_write', 'workspace_find',
  'skill_search', 'skill_load', 'skill_read', 'mcp_search', 'platform_list'
])

function shortPurpose(description: string): string {
  const text = String(description || '').split(/[；。]/)[0].trim()
  return text.length > 46 ? `${text.slice(0, 45)}…` : text
}

export function toolCatalog(names?: Iterable<string>): string {
  const wanted = names ? new Set(names) : null
  return TOOLS
    .filter(tool => !wanted || wanted.has(tool.name))
    .map(tool => `${CORE_TOOL_NAMES.has(tool.name) ? '★ ' : ''}${tool.name}：${shortPurpose(tool.description)}`)
    .join('\n')
}

export function toolSchemasFor(names: Iterable<string>): ProviderToolSchema[] {
  const wanted = new Set(names)
  return TOOLS.filter(tool => wanted.has(tool.name)).map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }))
}

export function toolSchemas(): ProviderToolSchema[] {
  return TOOLS.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }))
}

export function toolPermission(name: string): ToolSpec['permission'] | null {
  return TOOLS.find(tool => tool.name === name)?.permission || null
}

export class ToolGateway {
  async execute(ctx: ToolContext, name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const tool = TOOLS.find(item => item.name === name)
    if (!tool) throw new Error(`未知工具：${name}`)
    if (ctx.signal.aborted) throw new Error('已取消')
    return tool.run(ctx, args || {})
  }
}