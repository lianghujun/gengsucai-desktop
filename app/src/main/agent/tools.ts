import { AgentCancelledError } from './cancel'
import { inputFile } from './input-file'
import type { LibraryDB } from '../db'
import { saveGeneratedDataUrl } from '../generated-image'
import type { IndividualDB } from '../individuals'
import type { DbBackupState, SettingsState } from '../../shared/types'
import type { AgentGoalView, AgentQuestionAnswer, AgentQuestionRequest, AgentRef } from '../../shared/agent'
import type { AiOutlineApplyInput, AiOutlineShotPatch, AiCastVoice } from '../../shared/ai'
import { AI_ASPECT_RATIOS, AI_RESOLUTION_OPTIONS, composeProjectScript, castRefRel, pickShotCastRef, shotDisplayNumbers, resolvePromptDocContext, parsePromptDoc, promptTagRefs } from '../../shared/ai'
import { IMAGE_SHEET_LIMITS, SHEET_VIEW_LABELS, normalizeSheetViews } from '../../shared/image-sheet'
import { composeImageSheet } from '../image-sheet'
import { readImageSize } from '../image-meta'
import type { ProviderToolSchema } from './provider'
import { cancelTask, getTasks } from '../tasks'
import type { CapabilityManager } from '../capabilities/manager'
import type { PlatformManager } from '../platforms'
import { platformResultKind } from '../../shared/platform'
import type { PlatformSubmitInput } from '../../shared/platform'
import type { TaskWorkspaceManager, WorkspaceHandle } from '../task-workspace'
import { ARTIFACT_LIMITS, PLATFORM_LIMITS, TOOL_LIMITS, TURN_LIMITS } from './limits'
import { buildRetimeWav, wavSeconds } from './retime'
import { WORKSPACE_TOOLS } from './task-workspace-tools'
// @ts-ignore - 与产线共用同一份连续性承接判定
import { chooseStart, normalizeContinuity, normalizeContinuityForShot } from '../../shared/prompt/continuity.mjs'
import { orderedShotReferenceRoles, shotReferenceRoleIds } from '../../shared/prompt/references.mjs'
import { WORKSPACE_RUN_TOOL } from './workspace-run'
import { openWebPage } from './web-open'
import { UI_TOOLS } from './ui-tools'
import { TIMELINE_TOOLS } from './timeline-tools'
import { EDIT_TOOLS } from './edit-tools'
import { REVIEW_TOOLS } from './review-tools'
import { SOUND_TOOLS } from './sound-tools'
import { SERIES_TOOLS } from './series-tools'
import { ASSEMBLY_TOOLS } from './assembly-tools'
import { CAPABILITY_TOOLS } from './capability-tools'
import { BACKUP_TOOLS } from './backup-tools'
import { PLAN_TOOLS } from './plan-tools'
import { castAddCommand, castRefAddCommand, castRefRemoveCommand, castRemoveCommand, castVoiceSetCommand, outlineApplyCommand, outlineShotUpdateCommand, projectUpdateCommand, shotAudioTrackAddCommand, shotAudioTrackRemoveCommand, shotFrameApplyCommand, shotResultAdoptCommand, shotResultRejectCommand, shotResultRemoveCommand } from '../commands/production'
import { castDescriptionWarnings, changed as changeSet, entity, isGroupCastRole, obj, requireCapabilities } from './tool-helpers'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { buildAiPack } from '../ai-pack'
import { resolveFfmpegPath } from '../components'
import { probeVideoDurationMs } from '../shot-frames'
import { approveShotPrompt, readStoryboardState, shotContentFingerprint, shotUpstreamSignature } from '../storyboard'
import { buildProductionState, shotGenerationGate } from '../production-state'
import { mediaUrl } from '../../shared/media-url'
import { buildMediaRoutes, resolveMediaRoute } from './media-routes'
import { checkDialogueRhythm, measureDialogueLines, validateDialogueLines } from './dialogue-rhythm'
import { validateBeatSheet } from './beat-sheet'
import { ensureProjectConfigSynced } from '../project-config'
import { queryModelMedia, submitModelMedia } from './media-executors'
import { removeAssetFiles } from '../asset-storage'
import type { FreeVideoAudioMode, FreeVideoDialogueLine, MediaKind, MediaReferenceInput, MediaRouteLocks, MediaVoiceBinding } from '../../shared/media'
import { adaptBusinessVideoPrompt, enabledMcpTools, freeVideoVoiceTagIssues, isBusinessVideoPrompt, isMediaKind, mediaChannelCapabilities, mediaJobStatusLabel, normalizeVideoPromptProfile, resolveVideoTagAdapterPrompt, validateFreeVideoVideoPrompt, videoTagSyntaxForProfile } from '../../shared/media'
import { alignVoiceBindings, audioReferenceOrder, deepTaskId, deepUrls, freeVideoAudioBindings, freeVideoAudioCount, hasFreeVideoMedia, mapSchemaMediaArgs, mergeFreeVideoMedia, pickTaskState } from '../platform-adapters'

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

function findFreeVideoPrompt(value: unknown, depth = 0): string {
  if (depth > 6 || value == null) return ''
  if (typeof value === 'string') {
    return /integrated_multimodal_description|overall_soundscape/i.test(value) ? value : ''
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findFreeVideoPrompt(item, depth + 1)
      if (found) return found
    }
    return ''
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    if ('prompt' in record) {
      const found = findFreeVideoPrompt(record.prompt, depth + 1)
      if (found) return found
    }
    for (const item of Object.values(record)) {
      const found = findFreeVideoPrompt(item, depth + 1)
      if (found) return found
    }
  }
  return ''
}

function readWorkspaceAudioMode(ctx: ToolContext): FreeVideoAudioMode | null {
  if (ctx.projectId && ctx.db && typeof (ctx.db as any).getAiProject === 'function') {
    try {
      const project = ctx.db.getAiProject(ctx.projectId)
      if (project?.videoAudioMode === 'native') return 'native'
    } catch {}
  }
  if (!ctx.taskWorkspace || !ctx.projectId) return null
  try {
    const handle = ctx.taskWorkspace.ensure(ctx.sessionId, ctx.projectId)
    for (const rel of ['out/voice-map.json', 'voice-map.json']) {
      let abs = ''
      try { abs = ctx.taskWorkspace.pathOf(handle, rel, 'read').abs } catch {}
      if (!abs || !fs.existsSync(abs)) continue
      const stat = fs.statSync(abs)
      if (!stat.isFile() || stat.size > 256 * 1024) continue
      const map = JSON.parse(fs.readFileSync(abs, 'utf8'))
      const mode = String(map?.audioMode || '').trim().toLowerCase()
      if (mode === 'native') return 'native'
    }
  } catch {}
  return null
}

async function materializeMcpMedia(ctx: ToolContext, serverRef: string, data: unknown): Promise<{ files: { path: string; bytes: number; kind: string }[]; warnings: string[] }> {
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
      const kind = /\.(mp4|webm|mov)$/i.test(source) ? 'video' : 'image'
      files.push({ path: saved.path, bytes: saved.bytes, kind })
    } catch (error: any) {
      warnings.push(`${source}：${error?.message || '复制失败'}`)
    }
  }
  return { files, warnings }
}


function voiceboxSpeechBase(url: string | null | undefined): string {
  const raw = String(url || '').trim()
  if (!raw) return ''
  try {
    const parsed = new URL(raw)
    parsed.pathname = parsed.pathname.replace(/\/mcp\/?$/i, '') || '/'
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString().replace(/\/$/, '')
  } catch {
    return ''
  }
}

export async function synthesizeVoiceboxSpeech(
  ctx: ToolContext,
  url: string | null | undefined,
  routeId: string,
  input: PlatformSubmitInput,
  extra?: Record<string, unknown>
): Promise<{ taskId: string; paths: string[]; previewUrls: string[]; previewSizes: number[] }> {
  const base = voiceboxSpeechBase(url)
  if (!base) throw new Error('VoiceBox 通道缺少服务地址：请把 MCP 服务器配置为 HTTP 地址（如 http://127.0.0.1:17493/mcp）')
  if (!ctx.taskWorkspace) throw new Error('任务工作区未就绪，无法保存配音结果')
  const format = /^(wav|mp3|flac|opus)$/i.test(String(input.format || '')) ? String(input.format).toLowerCase() : 'wav'
  const body: Record<string, unknown> = {
    model: input.model || 'tts-1',
    input: input.prompt,
    response_format: format,
    ...(input.voice ? { voice: input.voice } : {})
  }
  if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
    for (const [key, value] of Object.entries(extra)) {
      if (value === undefined || ['input', 'model', 'response_format', 'voice'].includes(key)) continue
      body[key] = value
    }
  }
  let res: Response
  try {
    res = await fetch(`${base}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(180000)])
    })
  } catch (error: any) {
    if (ctx.signal.aborted) throw error
    const cause = error?.cause?.code || error?.cause?.message || error?.message || '连接失败'
    throw new Error(`VoiceBox 语音服务连接失败（${base}）：${cause}`)
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300)
    if (res.status === 400 && /voice_required|No voice given/i.test(detail)) {
      throw new Error('VoiceBox 配音需要指定音色：给 media_generate 传 voice（音色档案名或 ID），可先用 voicebox_list_profiles 查看角色档案')
    }
    throw new Error(`VoiceBox 语音接口 HTTP ${res.status}${detail ? `：${detail}` : ''}`)
  }
  const bytes = Buffer.from(await res.arrayBuffer())
  if (!bytes.length) throw new Error('VoiceBox 返回空音频')
  if (bytes.length > 300 * 1024 * 1024) throw new Error('配音结果超过 300MB')
  const taskId = `voicebox-${Date.now().toString(36)}`
  const handle = ctx.taskWorkspace.ensure(ctx.sessionId, ctx.projectId)
  const rel = `out/media/${safeMediaSegment(routeId.replace(/[:/\\]/g, '-'))}/${taskId}.${format}`
  const saved = ctx.taskWorkspace.writeBuffer(handle, rel, bytes)
  const normalized = normalizeMediaPaths(ctx, [saved.path], 'audio')
  return { taskId, paths: normalized.paths, previewUrls: normalized.previewUrls, previewSizes: normalized.previewSizes }
}

async function downloadPlatformMedia(ctx: ToolContext, result: { platform: string; taskId: string; state: string; urls: string[] }, kindHint?: string, prefix = 'out/platform'): Promise<{ paths: string[]; previewUrls: string[]; previewSizes: number[]; warnings: string[] }> {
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
    const rel = `${prefix}/${safeMediaSegment(result.platform)}/${safeMediaSegment(result.taskId)}-${index + 1}.${ext}`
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

function mediaOutDir(ctx: ToolContext, routeId: string): { abs: string; rel: string } | null {
  if (!ctx.taskWorkspace) return null
  const handle = ctx.taskWorkspace.ensure(ctx.sessionId, ctx.projectId)
  const rel = `out/media/${safeMediaSegment(routeId.replace(/[:/\\]/g, '-'))}`
  const abs = path.join(handle.dir, rel)
  fs.mkdirSync(abs, { recursive: true })
  return { abs, rel }
}

function workspaceRelativePath(ctx: ToolContext, absolute: string): string | null {
  if (!ctx.taskWorkspace) return null
  const handle = ctx.taskWorkspace.ensure(ctx.sessionId, ctx.projectId)
  const rel = path.relative(handle.dir, absolute)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null
  return rel.split(path.sep).join('/')
}

function mcpTextTaskId(value: unknown): string {
  const direct = deepTaskId(value)
  if (direct) return direct
  const text = typeof value === 'string' ? value : (value as any)?.text || ''
  const match = /(?:task|job|submit|request)[_ -]?id["'\s:=]*([A-Za-z0-9_-]{6,})/i.exec(String(text || ''))
  return match ? match[1] : ''
}

function normalizeMediaPaths(ctx: ToolContext, paths: string[], kind: MediaKind): { paths: string[]; previewUrls: string[]; previewSizes: number[] } {
  const relPaths: string[] = []
  const previewUrls: string[] = []
  const previewSizes: number[] = []
  if (!ctx.taskWorkspace) return { paths, previewUrls, previewSizes }
  const handle = ctx.taskWorkspace.ensure(ctx.sessionId, ctx.projectId)
  for (const raw of paths) {
    const abs = path.isAbsolute(raw) ? raw : path.join(handle.dir, raw)
    const rel = workspaceRelativePath(ctx, abs)
    if (!rel) continue
    relPaths.push(rel)
    if (fs.existsSync(abs)) previewSizes.push(fs.statSync(abs).size)
    else previewSizes.push(0)
    previewUrls.push(mediaUrl(abs))
  }
  return { paths: relPaths.length ? relPaths : paths, previewUrls, previewSizes }
}

function shotCastRoleIds(project: any, shot: any): string[] {
  return shotReferenceRoleIds(project?.cast || [], shot) as string[]
}

interface ShotCastRefEntry {
  abs: string
  role: any
  name: string
  kind: string
  view: string
}

function shotRoleRefPick(ctx: ToolContext, role: any, shot: any): { abs: string; view: string } | null {
  if (!role) return null
  const refs = (Array.isArray(role.refs) ? role.refs : []).filter((ref: any) => refUsable(ctx, ref))
  const explicitView = (Array.isArray(shot?.refs) ? shot.refs : [])
    .filter((ref: any) => ref?.kind === 'cast' && String(ref.id) === String(role.id))
    .map((ref: any) => String(ref.view || '').trim())
    .find((value: string) => ['head', 'front', 'side', 'back'].includes(value))
  const rel = pickShotCastRef(role.kind, refs, explicitView)
  if (!rel) return null
  const picked = refs.find((ref: any) => castRefRel(ref) === rel)
  const rawView = typeof picked === 'object' && picked ? String(picked.view || '') : ''
  return {
    abs: path.join(ctx.db.root, rel),
    view: role.kind === 'scene' || role.kind === 'prop' ? '' : rawView
  }
}

function shotCastRefEntries(ctx: ToolContext, project: any, shot: any): ShotCastRefEntry[] {
  const entries: ShotCastRefEntry[] = []
  const seen = new Set<string>()
  const shotNode = Array.isArray(project?.nodes) ? project.nodes.find((node: any) => Number(node.id) === Number(shot?.outlineId)) : null
  const sceneRole = shotNode?.parentId == null
    ? null
    : (project?.cast || []).find((role: any) => role.kind === 'scene' && Number(role.sceneNodeId) === Number(shotNode.parentId))
  const roles = orderedShotReferenceRoles(project?.cast || [], shot, sceneRole?.id || '') as any[]
  for (const role of roles) {
    const pick = shotRoleRefPick(ctx, role, shot)
    if (!pick || seen.has(pick.abs)) continue
    seen.add(pick.abs)
    entries.push({
      abs: pick.abs,
      role,
      name: String(role.name || role.id || ''),
      kind: role.kind === 'scene' ? 'scene' : role.kind === 'prop' ? 'prop' : 'cast',
      view: pick.view
    })
  }
  return entries
}

export function shotCastRefPaths(ctx: ToolContext, project: any, shot: any): string[] {
  return shotCastRefEntries(ctx, project, shot).map(entry => entry.abs)
}

function refUsable(ctx: ToolContext, ref: any): boolean {
  if (ref && typeof ref === 'object' && ref.sheet === true) return false
  const rel = castRefRel(ref)
  if (!rel) return false
  const abs = path.join(ctx.db.root, rel)
  return fs.existsSync(abs) && fs.statSync(abs).isFile()
}

function roleHasUsableRef(ctx: ToolContext, role: any): boolean {
  return (Array.isArray(role?.refs) ? role.refs : []).some((ref: any) => refUsable(ctx, ref))
}

function shotSceneRoles(project: any, shot: any): any[] {
  const roles: any[] = []
  const shotNode = Array.isArray(project?.nodes) ? project.nodes.find((node: any) => Number(node.id) === Number(shot?.outlineId)) : null
  const sceneRole = shotNode?.parentId == null
    ? null
    : (project?.cast || []).find((role: any) => role.kind === 'scene' && Number(role.sceneNodeId) === Number(shotNode.parentId))
  if (sceneRole) roles.push(sceneRole)
  for (const ref of Array.isArray(shot?.refs) ? shot.refs : []) {
    if (ref?.kind !== 'cast' || !ref.id) continue
    const role = (project?.cast || []).find((item: any) => String(item.id) === String(ref.id))
    if (role?.kind === 'scene' && !roles.some(item => String(item.id) === String(role.id))) roles.push(role)
  }
  return roles
}

function shotCharacterRoles(project: any, shot: any): any[] {
  return shotCastRoleIds(project, shot)
    .map(id => (Array.isArray(project?.cast) ? project.cast : []).find((role: any) => String(role.id) === id))
    .filter((role: any) => role && role.kind !== 'scene' && role.kind !== 'prop')
}

function shotVideoReferenceGaps(ctx: ToolContext, project: any, shot: any): string[] {
  if (!ctx.projectId || !project || !shot) return []
  const gaps: string[] = []
  const sceneRoles = shotSceneRoles(project, shot)
  if (!sceneRoles.length) gaps.push('缺少场景定场图（场次未绑定场景）')
  else if (!sceneRoles.some(role => roleHasUsableRef(ctx, role))) {
    for (const role of sceneRoles) gaps.push(`场景「${String(role.name || role.id)}」（${String(role.id)}）暂无定场图，请先补齐再生成`)
  }
  const castGaps = shotCharacterRoles(project, shot)
    .filter(role => !roleHasUsableRef(ctx, role))
    .map(role => `人物「${String(role.name || role.id)}」（${String(role.id)}）暂无参考图，请先补齐再生成`)
  if (castGaps.length) gaps.push(...castGaps)
  return gaps
}

function assertShotVideoReferences(ctx: ToolContext, project: any, shot: any): void {
  const gaps = shotVideoReferenceGaps(ctx, project, shot)
  if (!gaps.length) return
  const label = String(shot.outlineId || '')
  throw new Error(`镜头「${label}」视频生成缺少必需参考：${gaps.join('；')}。`)
}

function validateShotUpdateTasks(ctx: ToolContext, bundle: any, tasks: { outlineId: number; patch: AiOutlineShotPatch }[]) {
  const cast = Array.isArray(bundle?.cast) ? bundle.cast : []
  const castById = new Map<string, any>(cast.map((role: any) => [String(role.id), role]))
  const sourceScript = ctx.projectId ? (ctx.db.getProjectSourceScript(ctx.projectId)?.text || '') : ''
  const findings: { outlineId: number; severity: 'error' | 'warning'; code: string; message: string }[] = []
  const shots: any[] = []
  for (const task of tasks) {
    const existing = bundle.shots.find((shot: any) => shot.outlineId === task.outlineId)
    const patch: any = task.patch || {}
    const positivePrompt = patch.positivePrompt !== undefined ? String(patch.positivePrompt ?? '') : String(existing?.positivePrompt || '')
    const dialogueLines = patch.dialogue !== undefined ? (Array.isArray(patch.dialogue) ? patch.dialogue : []) : (Array.isArray(existing?.dialogueLines) ? existing.dialogueLines : [])
    const durationMs = patch.durationMs !== undefined ? Number(patch.durationMs) : Number(existing?.durationMs || 0)
    const errors: string[] = []
    const warnings: string[] = []
    for (const field of ['must', 'forbid'] as const) {
      if (patch[field] === undefined || patch[field] === null) continue
      if (!Array.isArray(patch[field])) errors.push(`镜头契约 ${field} 必须是字符串数组`)
      else if ((patch[field] as unknown[]).some(item => typeof item !== 'string')) errors.push(`镜头契约 ${field} 的每一项都必须是字符串`)
    }
    for (const line of dialogueLines) {
      const castId = String(line?.castId || '').trim()
      if (!castId) {
        errors.push(`台词「${String(line?.id || line?.text || '').slice(0, 20)}」缺少说话人 castId`)
        continue
      }
      const role = castById.get(castId)
      if (!role) errors.push(`台词「${String(line?.id || '').slice(0, 20)}」的说话人不存在：${castId}`)
      else if (role.kind === 'scene' || role.kind === 'prop') errors.push(`台词「${String(line?.id || '').slice(0, 20)}」的说话人不是人物角色：${castId}`)
    }
    if (patch.dialogue !== undefined) {
      const dialogueCheck = validateDialogueLines(dialogueLines, sourceScript)
      errors.push(...dialogueCheck.errors)
      warnings.push(...dialogueCheck.warnings)
    }
    const resolved = resolvePromptDocContext(positivePrompt, { cast, dialogueLines })
    const seenBroken = new Set<string>()
    for (const item of resolved.broken) {
      const reason = item.reason || `找不到标签：${item.token || ''}`
      if (!seenBroken.has(reason)) {
        seenBroken.add(reason)
        errors.push(reason)
      }
    }
    for (const name of (resolved as any).unknownSections || []) {
      errors.push(`业务提示词包含不支持的段名「# ${name}」；只允许 # 画面/# 环境声/# 配乐 与手动覆盖 # subject_definitions/# summary/# retention_analysis`)
    }
    const spokenLines = dialogueLines.filter((line: any) => String(line?.text || '').trim())
    if (spokenLines.length && positivePrompt.trim()) {
      const usedDialogueIds = new Set(resolved.tokens.filter((token: any) => token.kind === 'dialogue' && !token.broken).map((token: any) => String(token.lineId || token.id)))
      const unreferenced = spokenLines.filter((line: any) => !line?.id || !usedDialogueIds.has(String(line.id)))
      if (unreferenced.length) {
        warnings.push(`提示词未引用台词（[[台词:台词ID|说话人]]）：${unreferenced.map((line: any) => String(line.id || line.text.slice(0, 12))).join('、')}；生成时不会包含这些台词`)
      }
    }
    const lastSpoken = [...spokenLines].reverse().find((line: any) => String(line?.text || '').trim())
    if (lastSpoken && /[，,、；;]$/.test(String(lastSpoken.text).trim())) {
      warnings.push('本镜最后一句台词以逗号/顿号等结尾，可能把完整台词拆到相邻镜；一句完整台词不拆两镜，确需拆只在完整句界或动作/反应换招处切')
    }
    const refs = [...(Array.isArray(patch.refs) ? patch.refs : Array.isArray(existing?.refs) ? existing.refs : [])]
    for (const token of resolved.tokens) {
      if (token.broken || !token.castId) continue
      if (!['scene', 'cast', 'prop'].includes(token.kind)) continue
      if (!refs.some((ref: any) => ref && ref.kind === 'cast' && String(ref.id) === String(token.castId))) {
        refs.push({ kind: 'cast', id: token.castId, label: token.label || token.castId })
      }
    }
    const merged = { ...(existing || {}), outlineId: task.outlineId, positivePrompt, dialogueLines, durationMs, refs }
    for (const gap of shotVideoReferenceGaps(ctx, bundle, merged)) warnings.push(`素材未齐：${gap}`)
    const measure = measureDialogueLines(dialogueLines)
    const dialogueChars = measure.chars
    const rhythm = checkDialogueRhythm(durationMs, dialogueChars, {
      usedVideo: false,
      effectiveChars: measure.effectiveChars,
      overlapCount: measure.overlapLines
    })
    if (rhythm) warnings.push(rhythm.evidence)
    for (const message of [...new Set(errors)]) findings.push({ outlineId: task.outlineId, severity: 'error', code: 'shot-invalid', message })
    for (const message of [...new Set(warnings)]) findings.push({ outlineId: task.outlineId, severity: 'warning', code: rhythm && message === rhythm.evidence ? rhythm.code : 'shot-warning', message })
    shots.push({
      outlineId: task.outlineId,
      durationMs,
      dialogueChars,
      effectiveDialogueChars: measure.effectiveChars,
      overlapLines: measure.overlapLines,
      dialogueCharsPerSec: rhythm?.charsPerSec ?? (dialogueChars > 0 && durationMs > 0 ? Number((dialogueChars / (durationMs / 1000)).toFixed(2)) : null),
      effectiveCharsPerSec: rhythm?.effectiveCharsPerSec ?? (measure.effectiveChars > 0 && durationMs > 0 ? Number((measure.effectiveChars / (durationMs / 1000)).toFixed(2)) : null),
      errors: [...new Set(errors)],
      warnings: [...new Set(warnings)]
    })
  }
  return {
    ok: findings.every(item => item.severity !== 'error'),
    errors: findings.filter(item => item.severity === 'error').map(item => `镜头 #${item.outlineId}：${item.message}`),
    warnings: findings.filter(item => item.severity === 'warning').map(item => `镜头 #${item.outlineId}：${item.message}`),
    findings,
    shots
  }
}

function validateTempDialoguePreview(ctx: ToolContext, projectBundle: any, args: Record<string, unknown>, kind: MediaKind): { errors: string[]; warnings: string[] } {
  if (kind !== 'video' || args.dryRun !== true || args.shotId == null || !projectBundle || !Array.isArray(args.dialogue)) {
    return { errors: [], warnings: [] }
  }
  const shot = projectBundle.shots.find((item: any) => Number(item.outlineId) === Number(args.shotId))
  if (!shot) return { errors: [], warnings: [] }
  const dialogue = (args.dialogue as any[]).map(item => ({
    id: String(item?.id || '').trim(),
    castId: String(item?.castId || '').trim(),
    speaker: String(item?.speaker || '').trim(),
    text: String(item?.text || '').trim(),
    startMs: item?.startMs != null && item?.startMs !== '' && Number.isFinite(Number(item.startMs)) ? Number(item.startMs) : null,
    ...(item?.overlap === true ? { overlap: true } : {})
  })).filter(item => item.text || item.id || item.castId)
  const positivePrompt = typeof args.prompt === 'string' && args.prompt.trim() ? String(args.prompt).trim() : String(shot.positivePrompt || '')
  const check = validateShotUpdateTasks(ctx, projectBundle, [{
    outlineId: Number(shot.outlineId),
    patch: {
      dialogue,
      positivePrompt,
      ...(Number.isFinite(Number(shot.durationMs)) ? { durationMs: Number(shot.durationMs) } : {})
    }
  }])
  return { errors: check.errors, warnings: check.warnings }
}

interface ProjectMediaRef {
  name: string
  kind: string
  view: string
  abs: string
}

function projectMediaRefLookup(ctx: ToolContext): { byAbs: Map<string, ProjectMediaRef>; byBase: Map<string, ProjectMediaRef> } {
  const byAbs = new Map<string, ProjectMediaRef>()
  const byBase = new Map<string, ProjectMediaRef>()
  if (!ctx.projectId) return { byAbs, byBase }
  const bundle = ctx.db.getAiOutlineBundle(ctx.projectId)
  for (const role of bundle.cast || []) {
    for (const raw of Array.isArray(role.refs) ? role.refs : []) {
      const rel = castRefRel(raw)
      if (!rel) continue
      const abs = path.join(ctx.db.root, rel)
      const info: ProjectMediaRef = {
        name: String(role.name || role.id || ''),
        kind: String(role.kind || 'role'),
        view: typeof raw === 'object' && raw ? String((raw as any).view || '') : '',
        abs
      }
      byAbs.set(path.resolve(abs).toLowerCase(), info)
      const base = path.basename(abs).toLowerCase()
      const stem = base.replace(/\.[^.]+$/, '').replace(/-\d+$/, '')
      if (!byBase.has(base)) byBase.set(base, info)
      if (stem && !byBase.has(stem)) byBase.set(stem, info)
    }
  }
  return { byAbs, byBase }
}

function referenceArgumentPaths(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map(item => {
    if (typeof item === 'string') return item
    if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>
      return String(record.file || record.path || record.image || '')
    }
    return ''
  }).filter(Boolean)
}

function resolveReferenceArgumentPath(ctx: ToolContext, raw: string): string {
  const handle = ctx.taskWorkspace?.ensure(ctx.sessionId, ctx.projectId)
  const candidates = path.isAbsolute(raw)
    ? [path.resolve(raw)]
    : [
        path.resolve(handle?.dir || '.', raw),
        path.resolve(handle?.dir || '.', 'out', raw),
        path.resolve(ctx.db.root, raw),
        path.resolve(raw)
      ]
  return candidates.find(item => fs.existsSync(item)) || path.resolve(raw)
}

function matchProjectMediaRefs(ctx: ToolContext, paths: string[]): ProjectMediaRef[] {
  const lookup = projectMediaRefLookup(ctx)
  const refs: ProjectMediaRef[] = []
  const seen = new Set<string>()
  for (const raw of paths) {
    const abs = resolveReferenceArgumentPath(ctx, raw)
    const base = path.basename(abs).toLowerCase()
    const stem = base.replace(/\.[^.]+$/, '').replace(/-\d+$/, '')
    const info = lookup.byAbs.get(path.resolve(abs).toLowerCase()) || lookup.byBase.get(base) || lookup.byBase.get(stem)
    if (!info || seen.has(info.abs)) continue
    seen.add(info.abs)
    refs.push(info)
  }
  return refs
}

interface PromptRefInfo {
  name: string
  label: string
  kind: string
  view: string
}

function promptReferenceInfos(ctx: ToolContext, project: any, shot: any, paths: string[], structuredRefs: MediaReferenceInput[] = []): PromptRefInfo[] {
  const castEntries = shot && project ? shotCastRefEntries(ctx, project, shot) : []
  const castByPath = new Map(castEntries.map(entry => [path.resolve(entry.abs).toLowerCase(), entry]))
  const matched = matchProjectMediaRefs(ctx, paths)
  const matchedByPath = new Map(matched.map(item => [path.resolve(item.abs).toLowerCase(), item]))
  const structuredByPath = new Map<string, MediaReferenceInput>()
  for (const item of structuredRefs) {
    if (item?.kind === 'image' && item.path) structuredByPath.set(path.resolve(item.path).toLowerCase(), item)
  }
  const roleName = (raw: unknown) => {
    const key = String(raw || '').trim()
    if (!key) return ''
    const role = (Array.isArray(project?.cast) ? project.cast : []).find((item: any) => String(item.id) === key || String(item.name) === key)
    return String(role?.name || key)
  }
  return paths.map(abs => {
    const key = path.resolve(abs).toLowerCase()
    const castEntry = castByPath.get(key)
    const structured = structuredByPath.get(key)
    const matchedRef = matchedByPath.get(key)
    const frameMatch = /^frame-(\d+)-(first|last)-\d+/i.exec(path.basename(abs))
    if (frameMatch && !castEntry && !structured) {
      const isLast = frameMatch[2].toLowerCase() === 'last'
      return {
        name: isLast ? '上一镜尾帧' : '本镜首帧',
        label: isLast ? '上一镜尾帧（同场景承接，保持人物站位、服装与光线）' : '本镜首帧（动作起点）',
        kind: 'frame',
        view: ''
      }
    }
    const name = roleName(structured?.target) || String(structured?.name || '').trim() || castEntry?.name || matchedRef?.name || path.basename(abs).replace(/\.[^.]+$/, '')
    return {
      name,
      label: name,
      kind: String(structured?.role || castEntry?.kind || matchedRef?.kind || 'image'),
      view: String(structured?.view || castEntry?.view || matchedRef?.view || '')
    }
  })
}

function imageReferenceLegend(ctx: ToolContext, toolName: string, callArgs: Record<string, unknown> | null): void {
  if (toolName !== 'freevideo_generate_image') return
  const prompt = typeof callArgs?.prompt === 'string' ? callArgs.prompt.trim() : ''
  if (!callArgs || !prompt) return
  if (/\bimage\s*[1-9]\d*\b|参考图\s*[1-9]\d*|<Picture\s*[1-9]\d*>|subject_definitions\s*:/i.test(prompt)) return
  const paths = referenceArgumentPaths(callArgs.images)
  if (paths.length < 2) return
  const matched = matchProjectMediaRefs(ctx, paths)
  if (matched.length < 2) return
  const listed = matched.map((item, index) => {
    const kindLabel = item.kind === 'scene' ? '场景' : item.kind === 'prop' ? '道具' : '人物'
    return `image ${index + 1} = ${item.name}（${kindLabel}）`
  })
  callArgs.prompt = `${prompt}\n\n参考图绑定：${listed.join('；')}。每个人物、道具和场景只使用对应编号的参考图；不要把同一张脸套到两个人物身上。`
}

function mediaEntryPath(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return String(record.path || record.file || '').trim()
  }
  return ''
}

function mediaInputPaths(ctx: ToolContext, args: Record<string, unknown>): { first?: string; last?: string; references: string[]; structuredReferences: MediaReferenceInput[]; middleFrames: Array<{ path?: string; atSec: number }> } {
  const media = args.media && typeof args.media === 'object' && !Array.isArray(args.media)
    ? args.media as Record<string, unknown>
    : null
  if (!media) return { references: [], structuredReferences: [], middleFrames: [] }
  const firstRaw = mediaEntryPath(media.first)
  const lastRaw = mediaEntryPath(media.last)
  const references: string[] = []
  const structuredReferences: MediaReferenceInput[] = []
  for (const item of Array.isArray(media.references) ? media.references : []) {
    const raw = mediaEntryPath(item)
    if (!raw) continue
    const abs = inputFile(ctx, raw, '参考素材')
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const record = item as Record<string, unknown>
      const kind = ['image', 'video', 'audio', 'keyframe'].includes(String(record.kind || ''))
        ? String(record.kind) as MediaReferenceInput['kind']
        : 'image'
      const structured: MediaReferenceInput = {
        kind,
        ...(record.role ? { role: String(record.role) as MediaReferenceInput['role'] } : {}),
        ...(record.target ? { target: String(record.target) } : {}),
        ...(record.name ? { name: String(record.name) } : {}),
        path: abs,
        ...(record.view ? { view: String(record.view) } : {}),
        ...(record.use === 'original' || record.use === 'reference' ? { use: record.use } : {}),
        ...(Number.isFinite(Number(record.atMs)) ? { atMs: Number(record.atMs) } : {}),
        ...(record.frame === 'first' || record.frame === 'last' || record.frame === 'middle' ? { frame: record.frame } : {}),
        ...(record.tag ? { tag: String(record.tag) } : {})
      }
      structuredReferences.push(structured)
      if (kind === 'image') references.push(abs)
    } else {
      references.push(abs)
    }
  }
  const middleFrames = (Array.isArray(media.middle) ? media.middle : [])
    .map(item => {
      if (!item || typeof item !== 'object') return null
      const raw = mediaEntryPath(item)
      const at = Number((item as any).at ?? (item as any).atSec)
      return raw && Number.isFinite(at) && at > 0 ? { path: inputFile(ctx, raw, '中途关键帧'), atSec: at } : null
    })
    .filter((item): item is { path: string; atSec: number } => !!item)
  for (const item of structuredReferences) {
    if (item.kind === 'keyframe' && item.frame === 'middle' && item.path && item.atMs && item.atMs > 0) {
      middleFrames.push({ path: item.path, atSec: item.atMs / 1000 })
    }
  }
  return {
    first: firstRaw ? inputFile(ctx, firstRaw, '首帧图') : undefined,
    last: lastRaw ? inputFile(ctx, lastRaw, '尾帧图') : undefined,
    references,
    structuredReferences,
    middleFrames
  }
}

function mergeStructuredReferences(primary: MediaReferenceInput[], secondary: MediaReferenceInput[], referencePaths: string[]): MediaReferenceInput[] {
  const out: MediaReferenceInput[] = []
  const seen = new Set<string>()
  for (const item of [...primary, ...secondary]) {
    if (item.kind === 'image' && item.path && !referencePaths.includes(item.path)) continue
    const key = JSON.stringify(item)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

interface StructuredMediaArgs {
  first?: string
  last?: string
  firstUrl?: string
  lastUrl?: string
  imagePaths: string[]
  videoPaths: string[]
  videoUrls: string[]
  audioPaths: string[]
  audioUrls: string[]
  middleFrames: Array<{ path?: string; url?: string; atSec: number }>
  references: MediaReferenceInput[]
  voiceBindings: MediaVoiceBinding[]
  notes: string[]
}

function resolveStructuredMediaArgs(ctx: ToolContext, args: Record<string, unknown>, project: any): StructuredMediaArgs {
  const out: StructuredMediaArgs = {
    imagePaths: [], videoPaths: [], videoUrls: [], audioPaths: [], audioUrls: [],
    middleFrames: [], references: [], voiceBindings: [], notes: []
  }
  const pushUnique = (list: string[], value: string) => { if (value && !list.includes(value)) list.push(value) }
  const resolvePath = (raw: unknown, label: string) => inputFile(ctx, String(raw || ''), label)
  const resolveAsset = (value: unknown, label: string) => {
    const id = Number(value)
    if (!Number.isInteger(id) || id <= 0) throw new Error(`${label}的 assetId 无效`)
    const abs = ctx.db?.assetAbsPath(id)
    if (!abs) throw new Error(`${label}的素材不存在`)
    return abs
  }
  const roleOf = (target: unknown) => {
    const key = String(target || '').trim()
    if (!key || !project?.cast) return null
    return (project.cast as any[]).find(role => String(role.id) === key || String(role.name) === key) || null
  }
  const pushAudioBinding = (binding: MediaVoiceBinding) => {
    if (!binding.name || !binding.path && !binding.url) return
    if (!out.voiceBindings.some(item => (item.path || item.url) === (binding.path || binding.url))) out.voiceBindings.push(binding)
  }
  for (const raw of Array.isArray(args.references) ? args.references : []) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const item = raw as Record<string, unknown>
    const kind = String(item.kind || '').trim()
    if (!['image', 'video', 'audio', 'keyframe'].includes(kind)) {
      throw new Error(`references 里的 kind 无效：${kind || '(空)'}；可用 image / video / audio / keyframe`)
    }
    const label = String(item.name || item.target || kind)
    const explicitPath = item.path ? resolvePath(item.path, `参考${kind}`) : ''
    const explicitUrl = item.url ? String(item.url).trim() : ''
    const assetPath = item.assetId != null ? resolveAsset(item.assetId, `参考${kind}`) : ''
    let file = assetPath || explicitPath
    const normalized: MediaReferenceInput = {
      kind: kind as MediaReferenceInput['kind'],
      ...(item.role ? { role: String(item.role) as MediaReferenceInput['role'] } : {}),
      ...(item.target ? { target: String(item.target) } : {}),
      ...(item.name ? { name: String(item.name) } : {}),
      ...(file ? { path: file } : {}),
      ...(explicitUrl ? { url: explicitUrl } : {}),
      ...(item.view ? { view: String(item.view) } : {}),
      ...(item.use === 'original' || item.use === 'reference' ? { use: item.use } : {}),
      ...(Number.isFinite(Number(item.atMs)) ? { atMs: Number(item.atMs) } : {}),
      ...(item.frame === 'first' || item.frame === 'last' || item.frame === 'middle' ? { frame: item.frame } : {}),
      ...(item.tag ? { tag: String(item.tag) } : {})
    }
    if (kind === 'image') {
      if (!file && !explicitUrl && item.target) {
        const role = roleOf(item.target)
        if (role) {
          const usableRefs = (Array.isArray(role.refs) ? role.refs : []).filter((ref: any) => refUsable(ctx, ref))
          const requestedView = String(item.view || '').trim()
          const rel = pickShotCastRef(role.kind, usableRefs, ['head', 'front', 'side', 'back'].includes(requestedView) ? requestedView : '')
          if (rel) {
            file = path.join(ctx.db.root, rel)
            if (!normalized.view) {
              const picked = usableRefs.find((ref: any) => castRefRel(ref) === rel)
              const pickedView = typeof picked === 'object' && picked ? String((picked as any).view || '') : ''
              if (pickedView) normalized.view = pickedView
            }
          }
        }
      }
      if (!file && !explicitUrl) {
        throw new Error(`references 图片「${label}」缺少 path / url / assetId${item.target ? `，角色「${String(item.target)}」也没有可用参考图` : ''}；可直接写 target+view 由项目角色参考解析，或先用 project_export_asset 导出到工作区再传 path`)
      }
      if (file) {
        normalized.path = file
        pushUnique(out.imagePaths, file)
      }
      out.references.push(normalized)
      continue
    }
    if (kind === 'video') {
      if (!file && !explicitUrl) throw new Error(`references 视频「${label}」缺少 path / url / assetId`)
      if (file) pushUnique(out.videoPaths, file)
      if (explicitUrl) pushUnique(out.videoUrls, explicitUrl)
      out.references.push(normalized)
      continue
    }
    if (kind === 'audio') {
      const role = roleOf(item.target)
      let audioPath = file
      if (!audioPath && !explicitUrl && role?.voiceRel) audioPath = path.join(ctx.db.root, role.voiceRel)
      if (!audioPath && !explicitUrl) throw new Error(`references 音频「${label}」需要 path / url，或 target 指向已有音色参考音频的角色`)
      const audioName = String(item.name || role?.name || item.target || label)
      if (audioPath) pushUnique(out.audioPaths, audioPath)
      if (explicitUrl && !audioPath) pushUnique(out.audioUrls, explicitUrl)
      out.references.push({ ...normalized, ...(audioPath ? { path: audioPath } : {}) })
      pushAudioBinding({
        ...(role?.id ? { castId: String(role.id) } : item.target ? { castId: String(item.target) } : {}),
        name: audioName,
        ...(audioPath ? { path: audioPath } : {}),
        ...(!audioPath && explicitUrl ? { url: explicitUrl } : {})
      })
      continue
    }
    const frame = item.frame === 'first' || item.frame === 'last' || item.frame === 'middle' ? item.frame : ''
    if (!file && !explicitUrl) throw new Error(`references 关键帧「${label}」缺少 path / url / assetId`)
    if (frame === 'first') {
      if (file) out.first = file
      else if (explicitUrl) out.firstUrl = explicitUrl
      out.references.push({ ...normalized, frame: 'first' })
      continue
    }
    if (frame === 'last') {
      if (file) out.last = file
      else if (explicitUrl) out.lastUrl = explicitUrl
      out.references.push({ ...normalized, frame: 'last' })
      continue
    }
    const atMs = Number(item.atMs)
    if (!Number.isFinite(atMs) || atMs <= 0) throw new Error(`references 中途关键帧「${label}」需要 atMs（大于 0）以指定时间点`)
    out.middleFrames.push({ ...(file ? { path: file } : {}), ...(explicitUrl ? { url: explicitUrl } : {}), atSec: atMs / 1000 })
    out.references.push({ ...normalized, frame: 'middle', atMs })
  }
  for (const raw of Array.isArray(args.middleFrames) ? args.middleFrames : []) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const item = raw as Record<string, unknown>
    const atSec = Number(item.atSec ?? (Number(item.atMs) / 1000))
    if (!Number.isFinite(atSec) || atSec <= 0) throw new Error('middleFrames 每一项都需要 atSec（大于 0）')
    const file = item.path ? resolvePath(item.path, '中途关键帧') : ''
    const url = item.url ? String(item.url).trim() : ''
    if (!file && !url) throw new Error('middleFrames 每一项都需要 path 或 url')
    out.middleFrames.push({ ...(file ? { path: file } : {}), ...(url ? { url } : {}), atSec })
  }
  for (const raw of Array.isArray(args.referenceVideoPaths) ? args.referenceVideoPaths : []) {
    const file = resolvePath(raw, '参考视频')
    pushUnique(out.videoPaths, file)
  }
  return out
}

function resolveReferenceAudioCastBindings(ctx: ToolContext, project: any, args: Record<string, unknown>, options: { shot?: any; allowAuto?: boolean } = {}): { paths: string[]; bindings: MediaVoiceBinding[] } {
  const paths: string[] = []
  const bindings: MediaVoiceBinding[] = []
  const castIds: string[] = (Array.isArray(args.referenceAudioCastIds) ? args.referenceAudioCastIds : []).map(String)
  if (!castIds.length && options.allowAuto && options.shot && project?.project?.videoAudioMode === 'native') {
    for (const line of Array.isArray(options.shot.dialogueLines) ? options.shot.dialogueLines : []) {
      const castId = String(line?.castId || '').trim()
      if (!castId || castIds.includes(castId)) continue
      const role = (project?.cast || []).find((item: any) => String(item.id) === castId)
      if (role?.voiceRel && !isGroupCastRole(role)) castIds.push(castId)
    }
  }
  for (const castId of castIds) {
    const role = project?.cast?.find((item: any) => item.id === castId)
    if (!role) throw new Error('所选角色不存在（可能已被删除），请刷新项目后重试')
    if (!role.voiceRel) throw new Error(`角色「${role.name}」还没有音色参考音频`)
    const abs = path.join(ctx.db.root, role.voiceRel)
    paths.push(abs)
    bindings.push({ castId, name: String(role.name || role.id || castId), path: abs })
  }
  return { paths, bindings }
}

function resolveAutoContinuityStart(ctx: ToolContext, project: any, shot: any, args: Record<string, unknown>, options: {
  explicitFirst?: string
  scriptedMedia: { first?: string; last?: string; references: string[] }
  hasReferenceAudio: boolean
  referenceAudioWithFrames: boolean
}): { first: string; reference: string; note: string } {
  const empty = { first: '', reference: '', note: '' }
  if (!project || !shot || args.includeShotFrames === true || options.explicitFirst || args.firstFrameAssetId != null
    || options.scriptedMedia.first || options.scriptedMedia.last || options.scriptedMedia.references.length) return empty
  const node = project.nodes.find((item: any) => item.id === shot.outlineId)
  const siblings = node && node.parentId != null
    ? project.nodes.filter((item: any) => item.parentId === node.parentId).sort((a: any, b: any) => (a.sort ?? 0) - (b.sort ?? 0) || a.id - b.id)
    : []
  const index = node ? siblings.findIndex((item: any) => item.id === node.id) : -1
  const previousNode = index > 0 ? siblings[index - 1] : null
  const previousShot = previousNode ? project.shots.find((item: any) => item.outlineId === previousNode.id) : null
  const candidateLast = previousShot?.lastRel ? path.join(ctx.db.root, previousShot.lastRel) : ''
  const previousLast = candidateLast && fs.existsSync(candidateLast) ? candidateLast : ''
  const storedContinuity = normalizeContinuity(shot.continuity)
  const hasStoredContinuity = shot.continuity === 'chain' || shot.continuity === 'match' || shot.continuity === 'cut'
  const continuity = hasStoredContinuity ? storedContinuity : normalizeContinuityForShot(shot, index)
  let chainDepth = 0
  for (let i = index; i >= 0; i -= 1) {
    const siblingShot = project.shots.find((item: any) => item.outlineId === siblings[i]?.id)
    if (siblingShot?.continuity !== 'chain') break
    chainDepth += 1
  }
  const decision = chooseStart({
    continuity,
    previousLast: previousLast || null,
    audioMode: 'native',
    referenceAudio: options.hasReferenceAudio,
    referenceAudioWithFrames: options.referenceAudioWithFrames,
    fromKey: String(previousShot?.outlineId || ''),
    chainCompounded: chainDepth > 1
  })
  let castWarning = ''
  if (decision.mode === 'match-reference' && previousShot) {
    const currentIds = new Set(shotCastRoleIds(project, shot))
    const roleById = new Map((Array.isArray(project.cast) ? project.cast : []).map((role: any) => [String(role.id), role]))
    const extraNames = shotCastRoleIds(project, previousShot)
      .filter(id => !currentIds.has(id))
      .map(id => roleById.get(String(id)))
      .filter((role: any) => role && role.kind !== 'scene' && role.kind !== 'prop')
      .map((role: any) => String(role.name || role.id))
    if (extraNames.length) castWarning = `上一镜尾帧含${extraNames.join('、')}，本镜出场人物不同；承接帧可能把上一镜人物带入本镜，主体变化建议把 continuity 改为 cut（不带承接帧）`
  }
  const note = [
    decision.mode === 'chain-new' || decision.mode === 'match-new'
      ? `本镜未接上一镜尾帧：${decision.reason}`
      : decision.mode === 'chain-reference' && /连续接龙/.test(decision.reason) ? `本镜连续接龙已改作参考：${decision.reason}` : '',
    castWarning
  ].filter(Boolean).join('；')
  return {
    first: decision.firstPath || '',
    reference: decision.referencePreviousLast && previousLast ? previousLast : '',
    note
  }
}

function aspectFromDimensions(width: unknown, height: unknown): string {
  const w = Number(width)
  const h = Number(height)
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return ''
  const ratio = w / h
  const options: Array<[string, number]> = [
    ['16:9', 16 / 9], ['9:16', 9 / 16], ['1:1', 1], ['4:3', 4 / 3], ['3:4', 3 / 4],
    ['3:2', 3 / 2], ['2:3', 2 / 3], ['21:9', 21 / 9], ['4:5', 4 / 5]
  ]
  const hit = options.find(([, value]) => Math.abs(value - ratio) / value < 0.02)
  return hit ? hit[0] : ''
}

function buildMediaPlatformInput(ctx: ToolContext, args: Record<string, unknown>, kind: MediaKind, capabilities?: { referenceAudioWithFrames?: boolean | null }, promptProfileInput?: string | null, options: { dryRunErrors?: string[] } = {}): {
  input: import('../../shared/platform').PlatformSubmitInput
  shotId: number | null
  dialogueTexts: string[]
  dialogueLines: FreeVideoDialogueLine[]
  voiceBindings: MediaVoiceBinding[]
  notes: string[]
  businessPrompt: boolean
  businessDialogueError: string
} {
  const project = ctx.projectId ? ctx.db.getAiOutlineBundle(ctx.projectId) : null
  const shotId = args.shotId == null ? null : Number(args.shotId)
  let shot = shotId && project ? project.shots.find(item => item.outlineId === shotId) : null
  if (shotId && !shot) throw new Error('镜头不存在')
  const rawPrompt = String(args.prompt || args.text || (kind === 'audio' ? '' : shot?.positivePrompt) || '').trim()
  if (!rawPrompt) throw new Error(kind === 'audio' ? '台词文本为空' : '提示词为空')
  const previewDialogueLines = kind === 'video' && shot && Array.isArray(args.dialogue)
    ? (args.dialogue as any[]).map(item => ({
        id: String(item?.id || '').trim(),
        castId: String(item?.castId || '').trim(),
        speaker: String(item?.speaker || '').trim(),
        text: String(item?.text || '').trim(),
        startMs: item?.startMs != null && item?.startMs !== '' && Number.isFinite(Number(item.startMs)) ? Number(item.startMs) : null,
        ...(item?.overlap === true ? { overlap: true } : {})
      })).filter(item => item.text)
    : null
  if (kind === 'video' && shot && (args.prompt !== undefined || previewDialogueLines)) {
    const baseShot = shot
    const nextDialogue = previewDialogueLines ?? (Array.isArray(baseShot.dialogueLines) ? baseShot.dialogueLines : [])
    const nextPrompt = args.prompt !== undefined ? rawPrompt : String(baseShot.positivePrompt || rawPrompt)
    const castMeta = Array.isArray(project?.cast) ? project.cast : []
    const derivedRefs = isBusinessVideoPrompt(nextPrompt)
      ? promptTagRefs(nextPrompt, { cast: castMeta, dialogueLines: nextDialogue }).casts
          .filter((item: any) => !item.broken)
          .map((item: any) => ({ kind: 'cast' as const, id: item.id, label: item.label }))
      : (Array.isArray(baseShot.refs) ? baseShot.refs : [])
    shot = { ...baseShot, positivePrompt: nextPrompt, dialogueLines: nextDialogue, refs: derivedRefs }
  }
  const businessPrompt = kind === 'video' && isBusinessVideoPrompt(rawPrompt)
  let businessDialogueError = ''
  const addPromptError = (message: string) => {
    if (options.dryRunErrors) options.dryRunErrors.push(message)
    else throw new Error(message)
  }
  if (previewDialogueLines && project) {
    const castIds = new Set((Array.isArray(project.cast) ? project.cast : []).map((role: any) => String(role.id)))
    const missingCast = previewDialogueLines.filter(line => !line.castId || !castIds.has(line.castId))
    if (missingCast.length) {
      addPromptError(`临时 dialogue 每句需要 castId 且说话人须在项目中存在：${missingCast.map(line => String(line.id || line.text.slice(0, 12))).join('、')}`)
    }
  }
  if (kind === 'video' && isBusinessVideoPrompt(rawPrompt)) {
    const parsedDoc = parsePromptDoc(rawPrompt)
    const bodyText = [parsedDoc.sections.visual, parsedDoc.sections.soundscape, parsedDoc.sections.music].join('\n')
    const syntaxHits: string[] = []
    if (/<\s*(?:Picture|Audio|Video)\b/i.test(bodyText)) syntaxHits.push('<Picture>/<Audio>/<Video> 编号标签')
    if (/<\s*\/?\s*d(?:\s[^>]*)?>/i.test(bodyText)) syntaxHits.push('<d> 台词块')
    if (/\(\s*S\d+\s*\)/i.test(bodyText)) syntaxHits.push('(S#) 说话人标签')
    if (syntaxHits.length) {
      addPromptError(`业务提示词正文不得手写模型语法（发现 ${syntaxHits.join('、')}）；改用 [[场景/人物/道具:ID|名]] 与 [[台词:台词ID|说话人]] 语义标签，编号标签由适配器生成（手动覆盖段可写 FreeVideo 编号标签）`)
    }
  }
  const relPath = (rel: string | null | undefined) => rel ? path.join(ctx.db.root, rel) : undefined
  const sourceAsset = shot?.sourceAssetId && project ? project.assets.find(asset => asset.assetId === shot.sourceAssetId) : null
  const sourceImagePath = sourceAsset?.kind === 'image' ? ctx.db.assetAbsPath(sourceAsset.assetId) || undefined : undefined
  const includeShotFrames = kind === 'video'
    ? args.includeShotFrames === true
    : args.includeShotFrames !== false
  const frameTarget = args.frameTarget === 'first' || args.frameTarget === 'last' ? args.frameTarget : null
  const scriptedMedia = mediaInputPaths(ctx, args)
  const structured = resolveStructuredMediaArgs(ctx, args, project)
  const middleFrames = [...structured.middleFrames, ...scriptedMedia.middleFrames]
  const explicitFirst = args.firstFramePath ? inputFile(ctx, String(args.firstFramePath), '首帧图') : (scriptedMedia.first || structured.first)
  const explicitLast = args.lastFramePath ? inputFile(ctx, String(args.lastFramePath), '尾帧图') : (scriptedMedia.last || structured.last)
  if (explicitFirst && args.firstFrameAssetId != null) throw new Error('首帧图和首帧素材 ID 只能传一种')
  if (explicitLast && args.lastFrameAssetId != null) throw new Error('尾帧图和尾帧素材 ID 只能传一种')
  const autoFirst = includeShotFrames && frameTarget !== 'first' ? (relPath(shot?.firstRel) || sourceImagePath) : undefined
  const autoLast = includeShotFrames && frameTarget !== 'last' ? relPath(shot?.lastRel) : undefined
  // 带 shotId 且未显式给首帧时，按 continuity 与通道能力沿用产线同一套承接规则（显式参数优先）
  const explicitAudio = structured.audioPaths.length > 0 || structured.audioUrls.length > 0 || (Array.isArray(args.referenceAudioUrls) && args.referenceAudioUrls.length > 0)
  const castAudio = resolveReferenceAudioCastBindings(ctx, project, args, { shot, allowAuto: kind === 'video' && !explicitAudio })
  const hasReferenceAudio = castAudio.paths.length > 0 || explicitAudio
  const autoStart = kind === 'video' && shot && project
    ? resolveAutoContinuityStart(ctx, project, shot, args, {
        explicitFirst: explicitFirst || structured.first,
        scriptedMedia: { ...scriptedMedia, references: [...scriptedMedia.references, ...structured.imagePaths] },
        hasReferenceAudio,
        referenceAudioWithFrames: capabilities?.referenceAudioWithFrames === true
      })
    : { first: '', reference: '', note: '' }
  const continuityFirst = autoStart.first || undefined
  const continuityRef = autoStart.reference || undefined
  const continuityNote = autoStart.note
  const notes: string[] = []
  const firstFramePath = explicitFirst || (args.firstFrameAssetId != null ? ctx.db.assetAbsPath(Number(args.firstFrameAssetId)) || undefined : (continuityFirst || autoFirst))
  const lastFramePath = explicitLast || (args.lastFrameAssetId != null ? ctx.db.assetAbsPath(Number(args.lastFrameAssetId)) || undefined : autoLast)
  const explicitRefs = [
    ...scriptedMedia.references,
    ...structured.imagePaths,
    ...(Array.isArray(args.referenceAssetIds)
      ? args.referenceAssetIds.map(id => ctx.db.assetAbsPath(Number(id))).filter((value): value is string => !!value)
      : []),
    ...(Array.isArray(args.referencePaths) ? args.referencePaths.map(item => inputFile(ctx, String(item), '参考图')) : []),
    ...(kind === 'image' && Array.isArray(args.images)
      ? args.images.map(item => mediaEntryPath(item)).filter(Boolean).map(item => inputFile(ctx, item, '参考图'))
      : []),
    ...(continuityRef ? [continuityRef] : [])
  ]
  const autoCastEnabled = (kind === 'image' || kind === 'video') && shot && project && args.includeCastRefs !== false && !scriptedMedia.references.length && !structured.imagePaths.length
  const autoCastEntries = autoCastEnabled ? shotCastRefEntries(ctx, project, shot) : []
  const promptRoleRefs = (() => {
    const tokens: Array<{ id: string; label: string; kind: string }> = []
    const paths: string[] = []
    const speakerNames = new Set<string>()
    if (kind !== 'video' || !shot || !project || !isBusinessVideoPrompt(rawPrompt)) return { tokens, paths, speakerNames }
    const castList = Array.isArray(project.cast) ? project.cast : []
    const resolvedPrompt = resolvePromptDocContext(rawPrompt, { cast: castList, dialogueLines: shot.dialogueLines || [] })
    const seen = new Set<string>()
    for (const token of resolvedPrompt.tokens as any[]) {
      if (token.broken) continue
      if (token.kind === 'dialogue') {
        if (token.speaker) speakerNames.add(String(token.speaker))
        continue
      }
      if (!['scene', 'cast', 'prop'].includes(token.kind)) continue
      const roleId = String(token.castId || token.id || '')
      if (!roleId || seen.has(roleId)) continue
      seen.add(roleId)
      const label = String(token.label || roleId)
      tokens.push({ id: roleId, label, kind: token.kind })
      const role = castList.find((item: any) => String(item.id) === roleId)
      if (!role) continue
      const pick = shotRoleRefPick(ctx, role, shot)
      if (pick) paths.push(pick.abs)
    }
    return { tokens, paths, speakerNames }
  })()
  const castRefs = [...new Set([
    ...autoCastEntries.map(entry => entry.abs),
    ...(autoCastEnabled ? promptRoleRefs.paths : [])
  ])]
  const mergedRefs = [...new Set([...castRefs, ...explicitRefs])]
  const maxRefs = kind === 'video' ? 12 : 8
  if (mergedRefs.length > maxRefs) notes.push(`参考图共 ${mergedRefs.length} 张，超过该通道 ${maxRefs} 张上限，已按顺序保留前 ${maxRefs} 张（场景 > 主要角色 > 次要角色 > 道具）`)
  const referencePaths = mergedRefs.slice(0, maxRefs)
  if (kind === 'video' && shot && project) {
    try {
      assertShotVideoReferences(ctx, project, shot)
    } catch (error: any) {
      if (options.dryRunErrors) options.dryRunErrors.push(String(error?.message || error))
      else throw error
    }
  }
  const scriptedAudioRefs = scriptedMedia.structuredReferences.filter(item => item.kind === 'audio')
  const scriptedVideoRefs = scriptedMedia.structuredReferences.filter(item => item.kind === 'video')
  const scriptedAudioBindings: MediaVoiceBinding[] = scriptedAudioRefs
    .filter(item => (item.path || item.url) && (item.name || item.target))
    .map(item => ({
      ...(item.target ? { castId: item.target } : {}),
      name: String(item.name || item.target),
      ...(item.path ? { path: item.path } : {}),
      ...(item.url ? { url: item.url } : {})
    }))
  const referenceAudioPaths = [...new Set([...castAudio.paths, ...structured.audioPaths, ...scriptedAudioRefs.map(item => item.path || '').filter(Boolean)])]
  const referenceAudioUrls = [...new Set([
    ...(Array.isArray(args.referenceAudioUrls) ? args.referenceAudioUrls.map(String).filter(Boolean) : []),
    ...structured.audioUrls,
    ...scriptedAudioRefs.map(item => item.url || '').filter(Boolean)
  ])]
  const referenceVideoPaths = [...new Set([...structured.videoPaths, ...scriptedVideoRefs.map(item => item.path || '').filter(Boolean)])]
  const referenceVideoUrls = [...new Set([
    ...(Array.isArray(args.referenceVideoUrls) ? args.referenceVideoUrls.map(String).filter(Boolean) : []),
    ...structured.videoUrls,
    ...scriptedVideoRefs.map(item => item.url || '').filter(Boolean)
  ])]
  const structuredRefs = mergeStructuredReferences(structured.references, scriptedMedia.structuredReferences, referencePaths)
  const voiceBindings = alignVoiceBindings([...castAudio.bindings, ...structured.voiceBindings, ...scriptedAudioBindings], {
    referenceAudioPaths,
    referenceAudioUrls,
    references: structuredRefs
  })
  const promptProfile = normalizeVideoPromptProfile(promptProfileInput) || normalizeVideoPromptProfile(project?.project.videoPromptProfile) || 'generic'
  let prompt = rawPrompt
  if (kind === 'video') {
    const refInfos = promptReferenceInfos(ctx, project, shot, referencePaths, structuredRefs)
    if (shot && project && isBusinessVideoPrompt(rawPrompt) && (promptRoleRefs.tokens.length || promptRoleRefs.speakerNames.size)) {
      const referencedNames = new Set([...promptRoleRefs.tokens.map(item => item.label), ...promptRoleRefs.speakerNames])
      const actualNames = new Set(refInfos.map(info => String(info.name || '').trim()).filter(Boolean))
      for (const token of promptRoleRefs.tokens) {
        if (!actualNames.has(token.label)) notes.push(`正文提到「${token.label}」（${token.id}）但本次未带其参考图`)
      }
      for (const entry of autoCastEntries) {
        if (!referencedNames.has(entry.name) && refInfos.some(info => String(info.name || '').trim() === entry.name)) {
          notes.push(`带了「${entry.name}」参考图但正文未引用该角色（请用对应语义标签或台词标签）`)
        }
      }
    }
    const audioMode = 'native' as const
    const adapted = isBusinessVideoPrompt(rawPrompt)
      ? adaptBusinessVideoPrompt(rawPrompt, {
          profile: promptProfile,
          audioMode,
          cast: project?.cast || [],
          dialogueLines: shot?.dialogueLines || [],
          refs: refInfos,
          audioBindings: voiceBindings,
          tagSyntax: videoTagSyntaxForProfile(promptProfile),
          startIndex: 1 + (firstFramePath ? 1 : 0) + (lastFramePath ? 1 : 0)
        })
      : resolveVideoTagAdapterPrompt(rawPrompt, {
          refs: refInfos,
          audioBindings: voiceBindings,
          tagSyntax: videoTagSyntaxForProfile(promptProfile),
          startIndex: 1 + (firstFramePath ? 1 : 0) + (lastFramePath ? 1 : 0)
        })
    let adaptedErrors = adapted.errors
    if (shot && project && adaptedErrors.length) {
      const shotMissingNames = new Set<string>()
      for (const role of shotSceneRoles(project, shot)) {
        if (roleHasUsableRef(ctx, role)) continue
        shotMissingNames.add(String(role.name || ''))
        shotMissingNames.add(String(role.id || ''))
      }
      for (const role of shotCharacterRoles(project, shot)) {
        if (roleHasUsableRef(ctx, role)) continue
        shotMissingNames.add(String(role.name || ''))
        shotMissingNames.add(String(role.id || ''))
      }
      if (shotMissingNames.size) {
        adaptedErrors = adaptedErrors.filter((item: string) => {
          if (!item.includes('暂无定场图') && !item.includes('暂无参考图')) return true
          return ![...shotMissingNames].some(name => name && item.includes(`「${name}」`))
        })
      }
    }
    if (adaptedErrors.length) {
      const message = adaptedErrors.join('；')
      if (options.dryRunErrors) {
        options.dryRunErrors.push(message)
      } else {
        throw new Error(message)
      }
    }
    prompt = adapted.prompt
    notes.push(...adapted.warnings)
    const shotDialogueLines = Array.isArray(shot?.dialogueLines) ? shot.dialogueLines : []
    if (isBusinessVideoPrompt(rawPrompt) && shotDialogueLines.length) {
      const castList = Array.isArray(project?.cast) ? project.cast : []
      const castName = (line: any) => {
        const role = castList.find((item: any) => String(item.id) === String(line?.castId))
        return String(line?.speaker || role?.name || line?.castId || '').trim()
      }
      const resolvedBusiness = resolvePromptDocContext(rawPrompt, { cast: castList, dialogueLines: shotDialogueLines })
      const usedDialogueIds = new Set(resolvedBusiness.tokens.filter((token: any) => token.kind === 'dialogue' && !token.broken).map((token: any) => String(token.lineId || token.id)))
      const missingLines = shotDialogueLines.filter((line: any) => String(line?.text || '').trim() && line?.id && !usedDialogueIds.has(String(line.id)))
      if (missingLines.length) {
        businessDialogueError = `业务提示词缺少台词标签：以下台词未用语义标签引用，适配器不会生成台词块：${missingLines.map((line: any) => `[[台词:${line.id}|${castName(line)}]]（${String(line.text || '').slice(0, 16)}）`).join('、')}；请逐句写 [[台词:台词ID|说话人]]`
        addPromptError(businessDialogueError)
      }
    }
    const frameSlots = (firstFramePath ? 1 : 0) + (lastFramePath ? 1 : 0)
    const maxPictureNo = frameSlots + referencePaths.length
    const pictureNumbers = [...prompt.matchAll(/<Picture\s+(\d+)>/gi)].map(match => Number(match[1]))
    const invalidPictures = [...new Set(pictureNumbers.filter(value => !Number.isInteger(value) || value < 1 || value > maxPictureNo))]
    if (invalidPictures.length) {
      addPromptError(`终稿引用了不存在的参考图编号：${invalidPictures.map(value => `<Picture ${value}>`).join('、')}；本次实际可编号 ${maxPictureNo} 张（首尾帧 ${frameSlots} + 参考图 ${referencePaths.length}，编号 1–${maxPictureNo}${maxPictureNo === 0 ? '；当前没有可用参考图' : ''}）`)
    }
    const maxAudioNo = audioReferenceOrder({ referenceAudioPaths, referenceAudioUrls, references: structuredRefs }).length
    const audioNumbers = [...prompt.matchAll(/<Audio\s+(\d+)>/gi)].map(match => Number(match[1]))
    const invalidAudio = [...new Set(audioNumbers.filter(value => !Number.isInteger(value) || value < 1 || value > maxAudioNo))]
    if (invalidAudio.length) {
      addPromptError(`终稿引用了不存在的音色参考编号：${invalidAudio.map(value => `<Audio ${value}>`).join('、')}；本次实际提供参考音频 ${maxAudioNo} 段`)
    }
  }
  const dialogueLines: FreeVideoDialogueLine[] = Array.isArray(shot?.dialogueLines)
    ? shot.dialogueLines.map((line: any) => ({
        speaker: String(line?.speaker || project?.cast?.find((item: any) => String(item.id) === String(line?.castId))?.name || '').trim() || undefined,
        text: String(line?.text || '').trim(),
        startMs: line?.startMs != null && line.startMs !== '' && Number.isFinite(Number(line.startMs)) ? Number(line.startMs) : null
      })).filter((line: FreeVideoDialogueLine) => line.text)
    : []
  return {
    shotId,
    dialogueTexts: dialogueLines.map(line => line.text),
    dialogueLines,
    voiceBindings,
    businessPrompt,
    businessDialogueError,
    notes: continuityNote ? [continuityNote, ...notes] : notes,
    input: {
      prompt,
      kind,
      negativePrompt: args.negativePrompt ? String(args.negativePrompt) : undefined,
      model: args.model ? String(args.model) : undefined,
      duration: Number.isFinite(args.duration) ? Number(args.duration) : Number.isFinite(args.seconds) ? Number(args.seconds) : kind === 'video' && shot ? Math.round(shot.durationMs / 1000) : undefined,
      resolution: args.resolution ? String(args.resolution) : project?.project.resolution,
      aspectRatio: args.aspectRatio ? String(args.aspectRatio) : args.aspect ? String(args.aspect) : aspectFromDimensions(args.width, args.height) || project?.project.aspectRatio,
      voice: args.voice ? String(args.voice) : undefined,
      format: args.format ? String(args.format) : undefined,
      sampleRate: Number.isFinite(args.sampleRate) ? Number(args.sampleRate) : undefined,
      firstFramePath,
      lastFramePath,
      referencePaths: referencePaths.length ? referencePaths : undefined,
      referenceAudioPaths: referenceAudioPaths.length ? referenceAudioPaths : undefined,
      referenceVideoPaths: referenceVideoPaths.length ? referenceVideoPaths : undefined,
      middleFrames: middleFrames.length ? middleFrames : undefined,
      continueFromJobId: args.continueFromJobId ? String(args.continueFromJobId) : undefined,
      firstFrameReference: args.firstFrameReference === true ? true : undefined,
      references: structuredRefs.length ? structuredRefs : undefined,
      voiceBindings: voiceBindings.length ? voiceBindings : undefined,
      firstFrameUrl: args.firstFrameUrl ? String(args.firstFrameUrl) : structured.firstUrl,
      lastFrameUrl: args.lastFrameUrl ? String(args.lastFrameUrl) : structured.lastUrl,
      referenceUrls: Array.isArray(args.referenceUrls) ? args.referenceUrls.map(String).filter(Boolean) : undefined,
      referenceVideoUrls: referenceVideoUrls.length ? referenceVideoUrls : undefined,
      referenceAudioUrls: referenceAudioUrls.length ? referenceAudioUrls : undefined
    }
  }
}

function isFreeVideoMissingDialogueError(message: string): boolean {
  return message.includes('提示词缺少 <d> 结构化台词') || message.startsWith('提示词缺少台词或未放进 <d>：') || message.includes('无台词镜不应包含 <d>')
}

function localizeFreeVideoFinalError(message: string): string {
  if (message.includes('提示词缺少 <d> 结构化台词')) {
    return '业务提示词缺少台词标签：本镜台词未用 [[台词:台词ID|说话人]] 引用（适配器无法生成台词块）'
  }
  const missingLine = /^提示词缺少台词或未放进 <d>：(.*)$/.exec(message)
  if (missingLine) {
    return `业务提示词缺少台词标签：台词「${missingLine[1]}」未用 [[台词:台词ID|说话人]] 引用`
  }
  if (message.includes('无台词镜不应包含 <d>')) {
    return '本镜无台词，但业务提示词引用了台词标签；请删除这些 [[台词:…]] 引用'
  }
  if (message.startsWith('提示词缺少台词：')) {
    return message.replace('提示词缺少台词：', '业务提示词缺少台词引用：')
  }
  return message
}

function isPromptAdapterError(item: string): boolean {
  return item.includes('提示词引用标签适配失败')
    || item.includes('业务提示词正文不得手写模型语法')
    || item.includes('暂无定场图')
    || item.includes('暂无参考图')
    || /找不到(?:场景|人物|道具|台词)「/.test(item)
    || item.includes('台词标签找不到对应台词')
}

interface MediaDryRunRule {
  rule: string
  ok: boolean
  blocking: boolean
  detail: string
}

function mediaDryRunResult(
  ctx: ToolContext,
  args: Record<string, unknown>,
  kind: MediaKind,
  route: any,
  routeInfo: Record<string, unknown>,
  built: ReturnType<typeof buildMediaPlatformInput>,
  prompt: string,
  options: {
    promptWarnings: string[]
    rules: MediaDryRunRule[]
    errors: string[]
    callArgs?: Record<string, unknown> | null
  }
): ToolResult {
  const project = ctx.projectId ? ctx.db.getAiOutlineBundle(ctx.projectId) : null
  const shot = built.shotId && project ? project.shots.find((item: any) => Number(item.outlineId) === Number(built.shotId)) : null
  const input = built.input
  const displayPath = (raw: unknown): string => {
    const value = String(raw || '')
    if (!value || /^https?:\/\//i.test(value)) return value
    const abs = path.resolve(value)
    const root = ctx.db?.root ? path.resolve(ctx.db.root) : ''
    const absLower = abs.toLowerCase()
    const rootLower = root.toLowerCase()
    if (root && (absLower === rootLower || absLower.startsWith(rootLower + path.sep))) {
      return path.relative(root, abs).replace(/\\/g, '/')
    }
    const normalized = abs.replace(/\\/g, '/')
    const marker = '/ai-projects/'
    const at = normalized.toLowerCase().indexOf(marker)
    if (at >= 0) return normalized.slice(at + 1)
    const parts = normalized.split('/').filter(Boolean)
    return parts.length ? `…/${parts.slice(-4).join('/')}` : value
  }
  const refPaths = Array.isArray(input.referencePaths) ? input.referencePaths : []
  const structuredRefs = Array.isArray(input.references) ? input.references : []
  const infos = promptReferenceInfos(ctx, project, shot, refPaths, structuredRefs)
  const profileFreeVideo = kind === 'video' && (route.protocol === 'freevideo' || normalizeVideoPromptProfile(project?.project?.videoPromptProfile) === 'freevideo-h3')
  const imageTemplate = profileFreeVideo
    ? '<Picture {n}>'
    : (typeof route.capabilities?.tagSyntax?.image === 'string' ? route.capabilities.tagSyntax.image : '')
  const audioTemplate = profileFreeVideo
    ? '<Audio {n}>'
    : (typeof route.capabilities?.tagSyntax?.audio === 'string' ? route.capabilities.tagSyntax.audio : '')
  const tagFor = (template: string, no: number) => template ? template.replace('{n}', String(no)) : ''
  let nextNo = 1
  const references: Array<Record<string, unknown>> = []
  const firstFrame = input.firstFramePath || input.firstFrameUrl || ''
  const lastFrame = input.lastFramePath || input.lastFrameUrl || ''
  if (firstFrame) {
    const no = nextNo++
    references.push({ no, tag: tagFor(imageTemplate, no), type: 'firstFrame', kind: 'frame', kindLabel: '首帧', name: '首帧', source: '本镜首帧/承接首帧', path: displayPath(firstFrame) })
  }
  if (lastFrame) {
    const no = nextNo++
    references.push({ no, tag: tagFor(imageTemplate, no), type: 'lastFrame', kind: 'frame', kindLabel: '尾帧', name: '尾帧', source: '本镜尾帧/承接尾帧', path: displayPath(lastFrame) })
  }
  refPaths.forEach((abs: string, index: number) => {
    const info = infos[index] || { name: path.basename(abs).replace(/\.[^.]+$/, ''), label: path.basename(abs), kind: 'image', view: '' }
    const rawKind = String(info.kind || '').toLowerCase()
    const kindKey = rawKind === 'scene' ? 'scene' : rawKind === 'prop' ? 'prop' : rawKind === 'frame' ? 'frame' : 'character'
    const kindLabel = kindKey === 'scene' ? '场景' : kindKey === 'prop' ? '道具' : kindKey === 'frame' ? '帧' : '人物'
    const absKey = path.resolve(abs).toLowerCase()
    const structured = structuredRefs.find((item: any) => item?.kind === 'image' && (item.path ? path.resolve(String(item.path)).toLowerCase() === absKey : item.url === abs))
    const source = structured
      ? `显式引用(${structured.role || 'reference'})`
      : kindKey === 'scene'
        ? '场景定场图'
        : kindKey === 'prop'
          ? '道具参考图'
          : kindKey === 'frame'
            ? '承接帧参考'
            : '人物参考图'
    const no = nextNo + index
    const baseLabel = String(info.label || info.name || '')
    const viewSuffix = info.view ? ` (${info.view} view)` : ''
    references.push({
      no,
      tag: tagFor(imageTemplate, no),
      type: 'reference',
      kind: kindKey,
      kindLabel,
      name: String(info.name || ''),
      label: `${baseLabel}${viewSuffix}`,
      ...(info.view ? { view: info.view } : {}),
      ...(structured?.target ? { target: String(structured.target) } : {}),
      source,
      path: displayPath(abs)
    })
  })
  const audioPaths = [...new Set([
    ...(Array.isArray(input.referenceAudioPaths) ? input.referenceAudioPaths : []),
    ...(Array.isArray(input.referenceAudioUrls) ? input.referenceAudioUrls : [])
  ])].map(String).filter(Boolean)
  const audioReferences = audioPaths.map((audioPath, index) => {
    const resolvedKey = /^https?:\/\//i.test(audioPath) ? audioPath : path.resolve(audioPath).toLowerCase()
    const binding = (built.voiceBindings || []).find((item: any) => {
      const key = item.url && /^https?:\/\//i.test(item.url) ? item.url : item.path ? path.resolve(item.path).toLowerCase() : ''
      return key && key === resolvedKey
    })
    const no = binding?.audioIndex && Number.isFinite(Number(binding.audioIndex)) ? Number(binding.audioIndex) : index + 1
    return {
      no,
      tag: tagFor(audioTemplate, no),
      name: String(binding?.name || path.basename(audioPath)),
      ...(binding?.castId ? { castId: binding.castId } : {}),
      source: binding ? '角色音色参考' : '参考音频',
      path: displayPath(audioPath)
    }
  })
  const errors: string[] = []
  for (const item of options.errors.filter(Boolean)) {
    if (!errors.includes(item)) errors.push(item)
  }
  for (const rule of options.rules) {
    if (!rule.blocking || rule.ok || !rule.detail) continue
    if (errors.some(item => item === rule.detail || item.includes(rule.detail) || rule.detail.includes(item))) continue
    errors.push(rule.detail)
  }
  const errorSet = new Set(errors)
  const warnings = [...new Set([...options.promptWarnings.filter(Boolean), ...(built.notes || [])])].filter(item => !errorSet.has(item))
  const kindLabel = kind === 'video' ? '视频' : kind === 'image' ? '图片' : '语音'
  const summaryErrors = errors.slice(0, 2).map(item => item.replace(/[。；;.\s]+$/u, '')).join('；')
  const summary = `[${route.name}] 预检${errors.length ? '未通过' : '通过'}，未提交生成：${kindLabel}，终稿 ${prompt.length} 字，参考图 ${references.length} 张${audioReferences.length ? `、参考音频 ${audioReferences.length} 段` : ''}${errors.length ? `；阻断：${summaryErrors}` : ''}。`
  let channelArgs: Record<string, unknown> | null = null
  let channelArgsPromptOmitted = false
  if (options.callArgs) {
    channelArgs = { ...options.callArgs }
    for (const key of Object.keys(channelArgs)) {
      if (key === 'prompt' && channelArgs[key] === prompt) {
        delete channelArgs[key]
        channelArgsPromptOmitted = true
      }
    }
  }
  return {
    summary,
    data: {
      ...routeInfo,
      dryRun: true,
      ok: errors.length === 0,
      errors,
      kind,
      route: routeInfo,
      prompt,
      channelArgs,
      channelArgsPromptOmitted,
      references,
      audioReferences,
      rules: options.rules,
      warnings
    },
    warnings: warnings.length ? warnings : undefined
  }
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
  for (const key of ['image', 'image_path', 'file']) {
    if (typeof next[key] === 'string' && next[key]) next[key] = stageFreeVideoImage(ctx, inputDir, next[key])
  }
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
  updateSettings?: (patch: Partial<SettingsState>) => SettingsState
  projectId: number
  sessionId: string
  turnId: string
  signal: AbortSignal
  currentTool?: string
  mediaTaskShotId?: number | null
  mediaLocks: MediaRouteLocks
  refs: AgentRef[]
  enqueueAnalysis?: (assetIds: number[], force?: boolean) => number
  artifactSlice?: (artifactId: number, offset: number, length: number) => { text: string; total: number } | null
  capabilities: CapabilityManager | null
  platforms?: PlatformManager | null
  dbBackup?: { list: () => DbBackupState; create: () => DbBackupState } | null
  taskWorkspace: TaskWorkspaceManager | null
  uiAction?: (action: Record<string, unknown>) => void
  askUser?: (request: AgentQuestionRequest) => Promise<AgentQuestionAnswer>
  delegate?: (task: string, context?: string) => Promise<{ summary: string; tools: string[]; steps: number; limitHit: boolean }>
  scheduleWake?: (request: { reason: string; delayMs?: number; waitForTasks?: boolean; timeoutMs?: number }) => { scheduled: boolean; reason: string; goalDelayMs?: number }
  extendGoal?: (turns: number) => { maxTurns: number; turnsUsed: number }
  pauseGoal?: () => AgentGoalView
  cancelGoal?: () => AgentGoalView
  background?: {
    submit: (spec: {
      label: string
      detail?: string
      jobRef?: string | null
      shotId?: number | null
      run: (ctx: { signal: AbortSignal; update: (progress: number, detail?: string) => void }) => Promise<unknown>
      cancel?: () => void
      resultText: (result: unknown) => string
    }) => number
  }
  skillRoot?: string
  importFiles?: (files: string[]) => Promise<{ imported: number; duplicated: number; failed: { file: string; reason: string }[]; ids: number[]; created: number[] }>
  loadTools?: (names: string[]) => { loaded: ProviderToolSchema[]; unknown: string[] }
}

export type ToolEntityKind = 'project' | 'episode' | 'scene' | 'shot' | 'cast' | 'asset' | 'individual' | 'task' | 'artifact' | 'clip' | 'overlay' | 'sound' | 'series'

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
  if (!config) return false
  return (ctx.settings.mediaChannels || []).some(channel => channel.transport === 'mcp' && channel.mcpServerId === config.id && channel.protocol === 'freevideo')
}

function snapFreeVideoFrames(args: Record<string, unknown>): { from: string; to: string } | null {
  const snap = (value: unknown): number | null => {
    const n = Math.round(Number(value))
    if (!Number.isFinite(n) || n <= 0) return null
    return Math.max(256, Math.min(4096, Math.floor(n / 32) * 32))
  }
  const width = snap(args.width)
  const height = snap(args.height)
  if (width != null && height != null && (width !== Number(args.width) || height !== Number(args.height))) {
    const from = `${Number(args.width)}×${Number(args.height)}`
    args.width = width
    args.height = height
    return { from, to: `${width}×${height}` }
  }
  if (typeof args.size === 'string') {
    const match = /^(\d+)\s*[x×]\s*(\d+)$/.exec(args.size.trim())
    const w = match ? snap(match[1]) : null
    const h = match ? snap(match[2]) : null
    if (match && w != null && h != null && (w !== Number(match[1]) || h !== Number(match[2]))) {
      const from = args.size
      const to = `${w}x${h}`
      args.size = to
      return { from, to }
    }
  }
  return null
}

export function unwrapFreeVideoJob(data: unknown): any | null {
  if (!data || typeof data !== 'object') return null
  const value = data as any
  if (value.structuredContent && typeof value.structuredContent === 'object') return unwrapFreeVideoJob(value.structuredContent)
  if (value.job && typeof value.job === 'object') return value.job
  if (Array.isArray(value.jobs) && value.jobs.length === 1) return value.jobs[0]
  return value
}

const JOB_SETTLED = /^(succeeded|failed|cancelled|interrupted)$/i

function errorText(value: unknown, depth = 0): string {
  if (value == null) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (depth > 3) return ''
  if (Array.isArray(value)) return value.map(item => errorText(item, depth + 1)).filter(Boolean).join('；')
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const message = record.message ?? record.detail ?? record.reason
    if (message != null && message !== '') {
      return [errorText(record.code ?? record.type, depth + 1), errorText(message, depth + 1)].filter(Boolean).join('：')
    }
    try {
      const json = JSON.stringify(value)
      return json && json !== '{}' ? json : ''
    } catch {
      return ''
    }
  }
  return String(value)
}

export function freeVideoJobError(job: any): string {
  return (errorText(job?.error) || String(job?.message || '').trim()).slice(0, 500)
}

export function freeVideoJobText(view: any, label: string): string {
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

export interface MaterializedMediaFile {
  path: string
  bytes: number
  kind: string
}

export async function materializeFreeVideoJobMedia(
  ctx: Pick<ToolContext, 'taskWorkspace' | 'capabilities' | 'settings' | 'sessionId' | 'projectId'> & { db?: LibraryDB | null },
  serverRef: string,
  job: unknown
): Promise<{ files: MaterializedMediaFile[]; warnings: string[] }> {
  return materializeMcpMedia(ctx as ToolContext, serverRef, job)
}

export function freeVideoJobResultText(view: any, label: string, files: MaterializedMediaFile[] = [], warnings: string[] = []): string {
  const notes = [...new Set(warnings.filter(Boolean))]
  const warningNote = notes.length ? `（提示：${notes.join('；')}）` : ''
  if (files.length) {
    const primary = files.find(file => file.kind === 'video') || files[0]
    const extra = files.length > 1 ? `；另落地 ${files.length - 1} 个文件` : ''
    return `${label}：成片 ${primary.path}${extra}${warningNote}`
  }
  return `${freeVideoJobText(view, label)}${warningNote}`
}

export async function watchFreeVideoJob(
  capability: CapabilityManager,
  serverId: string,
  jobId: string,
  worker: { signal: AbortSignal; update: (progress: number, detail?: string) => void },
  options: { initial?: any; context?: Parameters<CapabilityManager['callMcp']>[3] } = {}
): Promise<any> {
  const maxAutoResumes = 2
  let resumes = 0
  let last: any = options.initial ?? null
  const callJobTool = (tool: string, args: Record<string, unknown>) => options.context
    ? capability.callMcp(serverId, tool, args, options.context)
    : capability.callMcp(serverId, tool, args)
  const pollOnce = () => new Promise<{ text: string; data: unknown }>((resolve, reject) => {
    const finish = () => { clearTimeout(timer); worker.signal.removeEventListener('abort', onAbort) }
    const onAbort = () => { finish(); reject(new AgentCancelledError()) }
    const timer = setTimeout(() => { finish(); reject(new Error('状态查询超时')) }, 90_000)
    worker.signal.addEventListener('abort', onAbort, { once: true })
    callJobTool('freevideo_job', { id: jobId, wait: 25 })
      .then(result => { finish(); resolve(result) }, error => { finish(); reject(error) })
  })
  for (;;) {
    if (worker.signal.aborted) throw new AgentCancelledError()
    const polled = await pollOnce()
    last = unwrapFreeVideoJob(polled.data) || last
    const status = String(last?.status || '')
    const progress = Number(last?.progress)
    const shown = Number.isFinite(progress) ? Math.min(99, Math.max(1, Math.round(progress))) : 50
    worker.update(shown, `${mediaJobStatusLabel(status)}${Number.isFinite(progress) ? ` ${shown}%` : ''}`)
    if (/^succeeded$/i.test(status)) return last
    if (/^(failed|interrupted)$/i.test(status) && resumes < maxAutoResumes) {
      resumes += 1
      const reason = status === 'interrupted' ? '中断' : '失败'
      worker.update(Math.max(1, shown), `任务${reason}，自动续跑 ${resumes}/${maxAutoResumes}`)
      try {
        const resumed = await callJobTool('freevideo_resume', { id: jobId })
        if (resumed.isError) throw new Error(String(resumed.text || '').trim() || '续跑失败')
        const next = unwrapFreeVideoJob(resumed.data)
        if (next && typeof next === 'object') last = next
        continue
      } catch (error) {
        if (worker.signal.aborted) throw new AgentCancelledError()
        throw new Error(freeVideoJobError(last) || `任务${status}`)
      }
    }
    if (/^(failed|cancelled|interrupted)$/i.test(status)) throw new Error(freeVideoJobError(last) || `任务${status}`)
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { worker.signal.removeEventListener('abort', onAbort); resolve() }, 3000)
      const onAbort = () => { clearTimeout(timer); reject(new AgentCancelledError()) }
      worker.signal.addEventListener('abort', onAbort, { once: true })
    })
  }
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
    error: job?.error ? (freeVideoJobError(job).slice(0, 160) || null) : null,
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

const PROJECT_SECTIONS = ['outline', 'synopsis', 'sourceScript', 'shots', 'script', 'cast', 'readiness', 'beats'] as const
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
    ? { id: node.id, parentId: node.parentId, kind: node.kind, sort: node.sort, title: node.title, synopsis: node.synopsis, environment: node.environment || null, sceneState: node.sceneState || null, sourceKind: node.sourceKind, sourceAssetId: node.sourceAssetId, createdAt: node.createdAt }
    : { id: node.id, parentId: node.parentId, kind: node.kind, sort: node.sort, title: node.title })
}

function projectCastList(bundle: any) {
  return bundle.cast.map((role: any) => ({
    id: role.id,
    name: role.name,
    kind: role.kind || 'role',
    refsCount: Array.isArray(role.refs) ? role.refs.length : 0,
    hasVoice: Boolean(role.voiceRel),
    group: isGroupCastRole(role)
  }))
}

function briefLine(value: unknown, max = 100): string {
  const text = String(value || '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function projectFullCast(bundle: any) {
  return bundle.cast.map((role: any) => ({
    id: role.id,
    name: role.name,
    kind: role.kind || 'role',
    description: role.description ?? null,
    sceneNodeId: role.sceneNodeId ?? null,
    group: isGroupCastRole(role),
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

function projectSettings(ctx: ToolContext, bundle: any) {
  const rawSettings: any = ctx.settings || {}
  const safeSettings = rawSettings.agent && Array.isArray(rawSettings.agent.models)
    ? ctx.settings
    : { ...rawSettings, agent: { models: [], activeModelId: '', temperature: 0.7 } } as any
  const config = ensureProjectConfigSynced(ctx.db, ctx.projectId, safeSettings, ctx.capabilities?.list() || null).view
  return {
    id: bundle.project.id,
    name: bundle.project.name,
    projectType: bundle.project.projectType,
    aspectRatio: bundle.project.aspectRatio,
    resolution: bundle.project.resolution,
    note: bundle.project.note || '',
    chatModelId: config.chatModelId || '',
    chatModelName: config.chatModelName,
    imageRouteId: config.imageRouteId,
    videoRouteId: config.videoRouteId,
    audioRouteId: config.audioRouteId,
    videoPromptProfile: config.videoPromptProfile,
    videoAudioMode: config.videoAudioMode
  }
}


function projectReadiness(ctx: ToolContext, bundle: any) {
  const cast = Array.isArray(bundle?.cast) ? bundle.cast : []
  const display = shotDisplayNumbers(bundle?.nodes || [], bundle?.shots || [])
  const sceneShots = new Map<number, any[]>()
  for (const shot of Array.isArray(bundle?.shots) ? bundle.shots : []) {
    const node = (Array.isArray(bundle?.nodes) ? bundle.nodes : []).find((item: any) => Number(item.id) === Number(shot.outlineId))
    const sceneId = node?.parentId == null ? null : Number(node.parentId)
    if (sceneId == null) continue
    if (!sceneShots.has(sceneId)) sceneShots.set(sceneId, [])
    sceneShots.get(sceneId)!.push(shot)
  }
  return (Array.isArray(bundle?.nodes) ? bundle.nodes : [])
    .filter((node: any) => node.kind === 'scene')
    .map((scene: any) => {
      const shots = sceneShots.get(Number(scene.id)) || []
      const sceneRole = cast.find((role: any) => role.kind === 'scene' && Number(role.sceneNodeId) === Number(scene.id))
      const roles = new Map<string, { id: string; name: string; hasRef: boolean; hasVoice: boolean; group: boolean }>()
      for (const shot of shots) {
        const resolved = resolvePromptDocContext(String(shot.positivePrompt || ''), { cast, dialogueLines: shot.dialogueLines || [] })
        const tokenRoleIds = resolved.tokens
          .filter((token: any) => !token.broken && token.castId && ['scene', 'cast', 'prop'].includes(token.kind))
          .map((token: any) => String(token.castId))
        for (const roleId of [...new Set([...shotCastRoleIds(bundle, shot), ...tokenRoleIds])]) {
          const role = cast.find((item: any) => String(item.id) === String(roleId))
          if (!role || role.kind !== 'role') continue
          const key = String(role.id)
          if (!roles.has(key)) roles.set(key, { id: key, name: String(role.name || role.id), hasRef: roleHasUsableRef(ctx, role), hasVoice: Boolean(role.voiceRel), group: isGroupCastRole(role) })
        }
      }
      const characters = [...roles.values()]
      const shotsMissingPrompt = shots
        .filter((shot: any) => !String(shot.positivePrompt || '').trim())
        .map((shot: any) => ({
          outlineId: Number(shot.outlineId),
          label: display.get(Number(shot.outlineId))?.label || `镜头 ${shot.outlineId}`
        }))
      const shotsMissingRefs = shots
        .map((shot: any) => ({
          outlineId: Number(shot.outlineId),
          label: display.get(Number(shot.outlineId))?.label || `镜头 ${shot.outlineId}`,
          gaps: shotVideoReferenceGaps(ctx, bundle, shot)
        }))
        .filter((item: any) => item.gaps.length > 0)
      return {
        id: scene.id,
        title: scene.title || `场次 ${scene.id}`,
        shotCount: shots.length,
        still: Boolean(sceneRole && roleHasUsableRef(ctx, sceneRole)),
        stillRoleId: sceneRole?.id || `scene:${scene.id}`,
        characters,
        missingRefs: [
          ...(sceneRole && roleHasUsableRef(ctx, sceneRole) ? [] : [`scene:${scene.id}`]),
          ...characters.filter(item => !item.hasRef).map(item => item.name)
        ],
        missingVoice: characters.filter(item => !item.group && !item.hasVoice).map(item => item.name),
        shotsMissingPrompt,
        shotsMissingRefs
      }
    })
}

const PROJECT_SHOT_FIELDS = ['duration', 'prompt', 'dialogue', 'refs', 'frames', 'direction', 'audio', 'source'] as const
type ProjectShotField = (typeof PROJECT_SHOT_FIELDS)[number]

function projectShotView(ctx: ToolContext, shot: any, display: any, fields: Set<ProjectShotField> | null) {
  const view: any = { outlineId: shot.outlineId, ...(display || {}) }
  if (shot.continuity) view.continuity = shot.continuity
  const add = (field: ProjectShotField, values: Record<string, unknown>) => {
    if (!fields || fields.has(field)) Object.assign(view, values)
  }
  add('duration', { durationMs: shot.durationMs })
  add('frames', {
    firstRel: shot.firstRel,
    lastRel: shot.lastRel,
    firstAbs: shot.firstRel ? path.join(ctx.db.root, shot.firstRel) : null,
    lastAbs: shot.lastRel ? path.join(ctx.db.root, shot.lastRel) : null,
    keyframes: (Array.isArray(shot.keyframes) ? shot.keyframes : []).map((frame: any) => ({
      rel: frame?.rel || null,
      abs: frame?.rel ? path.join(ctx.db.root, frame.rel) : null,
      tsMs: frame?.tsMs ?? null
    }))
  })
  add('refs', { refs: shot.refs, sourceAssetId: shot.sourceAssetId })
  add('prompt', {
    positivePrompt: shot.positivePrompt,
    negativePrompt: shot.negativePrompt,
    beforeState: shot.beforeState,
    afterState: shot.afterState,
    must: shot.must,
    forbid: shot.forbid
  })
  add('audio', {
    audioNote: shot.audioNote,
    audioTracks: ctx.db.listShotAudioTracks(ctx.projectId, Number(shot.outlineId)).map((row: any) => ({
      id: row.id,
      track: row.track,
      name: row.name,
      relPath: row.relPath,
      volume: row.volume,
      createdAt: row.createdAt
    }))
  })
  add('dialogue', { dialogue: shot.dialogueLines })
  add('direction', { direction: shot.direction })
  return view
}

function projectSnapshot(ctx: ToolContext, sections: ProjectSection[] = [], fullNodes = false, shotQuery?: { ids?: number[]; fields?: ProjectShotField[] }) {
  const bundle = ctx.db.getAiOutlineBundle(ctx.projectId)
  if (!bundle) throw new Error('项目不存在')
  const data: any = {
    project: projectSettings(ctx, bundle),
    counts: projectCounts(bundle)
  }
  const wanted = new Set(sections)
  const summary = sections.length === 0
  if (summary) {
    data.nodes = projectOutline(bundle, fullNodes)
    data.cast = projectCastList(bundle)
    data.limits = projectLimits()
    const seriesId = Number(bundle.project.seriesId) || 0
    if (seriesId) {
      const series = ctx.db.series.brief(seriesId)
      if (series) {
        data.series = {
          id: series.id,
          name: series.name,
          episodeCount: series.episodeCount,
          episodeNo: bundle.project.episodeNo ?? null,
          cast: series.cast,
          worldviewSummary: briefLine(series.worldview),
          visualSummary: briefLine(series.visual),
          note: '系列全文（世界观、视觉基调与完整角色卡）用 series_get 读取'
        }
      }
    }
  }
  if (wanted.has('outline')) data.nodes = projectOutline(bundle, true)
  if (wanted.has('synopsis')) {
    data.synopsis = bundle.nodes
      .filter((node: any) => node.kind === 'scene' || (node.kind === 'episode' && String(node.synopsis || '').trim()))
      .map((node: any) => ({
        outlineId: node.id,
        parentId: node.parentId ?? null,
        kind: node.kind,
        title: node.title || '',
        synopsis: node.synopsis || ''
      }))
  }
  if (wanted.has('shots') || shotQuery?.ids?.length) {
    const display = shotDisplayNumbers(bundle.nodes, bundle.shots)
    const ids = shotQuery?.ids?.length ? new Set(shotQuery.ids) : null
    const fields = shotQuery?.fields?.length ? new Set(shotQuery.fields) : null
    data.shots = bundle.shots
      .filter(shot => !ids || ids.has(shot.outlineId))
      .map(shot => projectShotView(ctx, shot, display.get(shot.outlineId), fields))
  }
  if (wanted.has('sourceScript') || wanted.has('script')) {
    const source = ctx.db.getProjectSourceScript(ctx.projectId)
    const scriptText = source?.text || ''
    if (wanted.has('sourceScript')) {
      data.sourceScript = scriptText
      data.sourceScriptChars = source?.chars || 0
      data.scriptBaseline = scriptText ? 'sourceScript 原剧本原文' : '未导入原剧本，只有派生 script 与场次 synopsis'
    }
    if (wanted.has('script')) {
      data.project.script = composeProjectScript(bundle)
      data.project.sourceScript = scriptText
      data.project.sourceScriptChars = source?.chars || 0
      data.project.scriptBaseline = scriptText ? 'sourceScript 原剧本原文' : '未导入原剧本，只有派生 script 与场次 synopsis'
      data.project.blockNotes = {
        script: '派生整体剧本（场次 synopsis+镜头内容+台词），用于通读与回归',
        sourceScript: '原稿全文，用于通读、深读与回归判断'
      }
    }
  }
  if (wanted.has('cast')) data.cast = projectFullCast(bundle)
  if (wanted.has('readiness')) data.readiness = projectReadiness(ctx, bundle)
  if (wanted.has('beats')) {
    const beatSheet = ctx.db.getBeatSheet(ctx.projectId)
    data.beats = beatSheet && beatSheet.units.length ? { units: beatSheet.units, revision: beatSheet.revision } : null
    data.beatsSavedAt = beatSheet?.updatedAt || ''
  }
  return { bundle, data }
}

function runBeatAuditForUnits(ctx: ToolContext, units: any[]) {
  const bundle = ctx.db.getAiOutlineBundle(ctx.projectId)
  if (!bundle) throw new Error('项目不存在')
  const display = shotDisplayNumbers(bundle.nodes, bundle.shots)
  const projectShots = bundle.shots.map((shot: any) => {
    const info = display.get(shot.outlineId)
    const refs = [String(shot.outlineId)]
    if (info) {
      refs.push(info.label)
      refs.push(`第${info.sceneNumber}场第${info.shotNumber}镜`)
      refs.push(info.episodeNumber ? `E${info.episodeNumber}S${info.sceneNumber}K${info.shotNumber}` : `S${info.sceneNumber}K${info.shotNumber}`)
    }
    return { outlineId: Number(shot.outlineId), refs, positivePrompt: String(shot.positivePrompt || '') }
  })
  const projectScenes = bundle.nodes
    .filter((node: any) => node.kind === 'scene')
    .map((node: any) => ({ outlineId: Number(node.id), refs: [String(node.id)], title: String(node.title || '') }))
  return validateBeatSheet({ projectShots, projectScenes, beatsUnits: units })
}

function normalizeBeatUnitsInput(raw: any): any[] {
  if (!Array.isArray(raw)) throw new Error('units 需为数组：[{id,line,level,text,shots,note}]')
  return raw.map((item, index) => {
    if (!item || typeof item !== 'object') throw new Error(`第 ${index + 1} 个单元不是对象`)
    return item
  })
}

function beatAuditSummary(result: ReturnType<typeof validateBeatSheet>): string {
  return `节拍工作单：${result.counts.total} 个单元（必保 ${result.counts.must}、可外化 ${result.counts.externalize}、舍弃 ${result.counts.discard}、留待后续集 ${result.counts.later}）${result.errors.length ? `，${result.errors.length} 个错误` : ''}${result.warnings.length ? `，${result.warnings.length} 条提醒` : ''}。`
}

const ALL_TOOLS: ToolSpec[] = [
  {
    name: 'project_get',
    description: '读项目：默认摘要（含所属系列、集号、世界观与视觉基调概览）；shotIds 取指定镜头（可配 fields 只取提示词、台词、引用、首尾帧与关键帧等），sections 按需取 outline/synopsis/sourceScript/shots/script/cast/readiness/beats。单镜生成前读提示词与台词用 shotIds，不要翻工作区 JSON。refs 里 cast 引用按角色名在提示词中的每次出现展开为一条锚点（带 offset），是定位信息不是重复，勿合并或删除。系列全量设定用 series_get。',
    permission: 'read',
    inputSchema: obj({
      sections: {
        type: 'array',
        items: { type: 'string', enum: [...PROJECT_SECTIONS] },
        uniqueItems: true,
        maxItems: PROJECT_SECTIONS.length,
        description: '附加明细段：outline=场次剧情与环境；synopsis=场次/集梗概；sourceScript=原稿全文；shots=全部镜头；script=派生整体剧本+原稿；cast=角色参考与音色；readiness=场次定场图/参考图/音色缺口与镜头级缺口（缺提示词、引用缺图）；beats=可选节拍工作单'
      },
      shotIds: {
        type: 'array',
        items: { type: 'integer' },
        uniqueItems: true,
        maxItems: TOOL_LIMITS.projectGetShotIdsMax,
        description: `只读这些镜头的 outlineId，最多 ${TOOL_LIMITS.projectGetShotIdsMax} 个；与 sections=shots 二选一，单镜或批量生成时用；超出请分批`
      },
      fields: {
        type: 'array',
        items: { type: 'string', enum: [...PROJECT_SHOT_FIELDS] },
        uniqueItems: true,
        description: '配合 shotIds 只返回这些字段组：duration/prompt/dialogue/refs/frames/direction/audio/source（prompt 含正/负提示词与 beforeState/afterState/must/forbid 契约字段；frames 含首尾帧与关键帧）；不传返回全部。业务提示词的 refs 由语义标签派生（场景/人物/道具，已去重）；旧自由文本提示词仍按出现位置返回锚点（带 offset）'
      }
    }),
    async run(ctx, args) {
      const sections = normalizeProjectSections(args?.sections)
      const shotIds: number[] = Array.isArray(args?.shotIds)
        ? [...new Set<number>(args.shotIds.map((id: any) => Number(id)).filter((id: number) => Number.isInteger(id) && id > 0))]
        : []
      if (shotIds.length > TOOL_LIMITS.projectGetShotIdsMax) {
        throw new Error(`shotIds 一次最多读取 ${TOOL_LIMITS.projectGetShotIdsMax} 个镜头（当前 ${shotIds.length} 个）；请分批调用，或改用 sections:['shots'] 读取全部镜头`)
      }
      const fields: ProjectShotField[] = Array.isArray(args?.fields)
        ? args.fields.map((field: any) => String(field)).filter((field: string): field is ProjectShotField => (PROJECT_SHOT_FIELDS as readonly string[]).includes(field))
        : []
      if (Array.isArray(args?.fields) && args.fields.length && !fields.length) throw new Error(`fields 无效；可选值：${PROJECT_SHOT_FIELDS.join('、')}`)
      if (!sections.includes('shots') && shotIds.length) sections.push('shots')
      const { data } = projectSnapshot(ctx, sections, false, shotIds.length || fields.length ? { ids: shotIds, fields } : undefined)
      if (!sections.length) data.note = '这是摘要；单镜用 shotIds，需要全部镜头/剧本/角色时用 sections。'
      const warnings: string[] = []
      if (fields.length && !shotIds.length) warnings.push('fields 只配合 shotIds 使用；本次按所选 sections 返回')
      if (shotIds.length) {
        const found = new Set((data.shots || []).map((shot: any) => shot.outlineId))
        const missing = shotIds.filter(id => !found.has(id))
        if (missing.length) warnings.push(`未找到镜头：${missing.join('、')}`)
      }
      return {
        summary: `项目「${data.project.name}」：${data.counts.episodes} 集、${data.counts.scenes} 场、${data.counts.shots} 个镜头、${data.counts.cast} 个角色。${shotIds.length ? `已读取 ${data.shots?.length || 0} 个指定镜头。` : ''}`,
        data,
        warnings: warnings.length ? warnings : undefined
      }
    }
  },
  {
    name: 'library_search',
    description: '搜索或按 ID 查看素材模块的素材；只读。keyword/type 分页搜索返回素材 ID、类型、文件名、标题与标签；传 assetIds 时按 ID 返回 analysisStatus 与 aiSummary，用于核对生成图/镜头首尾帧内容。',
    permission: 'read',
    inputSchema: obj({
      keyword: { type: 'string' },
      type: { type: 'string', enum: ['全部', '图片', '文字'] },
      pageSize: { type: 'integer', minimum: 1, maximum: TOOL_LIMITS.pageSizeMax },
      assetIds: { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: TOOL_LIMITS.pageSizeMax }
    }),
    async run(ctx, args) {
      const source = ctx.material || ctx.db
      const ids: number[] = Array.isArray(args?.assetIds)
        ? [...new Set<number>(args.assetIds.map((id: any) => Number(id)).filter((id: number) => Number.isInteger(id) && id > 0))]
        : []
      if (ids.length) {
        const assets = ids.map(id => source.detail(id)).filter(Boolean) as any[]
        const missing = ids.filter(id => !assets.some(asset => Number(asset.id) === id))
        return {
          summary: `按 ID 读取 ${assets.length} 个素材。`,
          data: {
            total: assets.length,
            items: assets.map(asset => ({
              id: asset.id,
              kind: asset.kind,
              name: asset.name,
              title: asset.title,
              analysisStatus: asset.analysisStatus,
              aiSummary: asset.aiSummary,
              aiSummaryLocked: asset.aiSummaryLocked,
              tags: asset.tags
            })),
            ...(missing.length ? { missing } : {})
          }
        }
      }
      const result = source.query({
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
          items: result.items.map(item => ({ id: item.id, kind: item.kind, name: item.name, title: item.title, tags: item.tags, analysisStatus: item.analysisStatus }))
        }
      }
    }
  },
  {
    name: 'outline_apply',
    description: '批量增删改项目大纲节点；删除放 removeNodeIds，不用空 nodes；删镜连带结果与音轨，仍有运行/排队生成任务的镜头需先取消或等待完成再删除。建场时 synopsis 只写剧情梗概、environment 只写定场图环境画面（地点、时间、光线、空间陈设，不写人物动作与剧情）；场次另可写 sceneState 状态表（space 空间、blocking 站位、wardrobe 服装、props 道具、lighting 光线、time 时间），只写本场跨镜固定事实供同场镜头复用；更新时 sceneState 只改给出的字段，字段传 null 清空该字段，整体传 null 清空全部；镜头没有名称，不传 title。可建 sourceKind=planned 镜头；返回变更集，全文用 project_get。',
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
          environment: { type: 'string' },
          sceneState: {
            type: ['object', 'null'],
            description: '仅场次：跨镜连续状态表；更新时只改给出的字段，字段传 null 清空，整体 null 清空全部',
            properties: {
              space: { type: ['string', 'null'], description: '空间：地点与空间关系' },
              blocking: { type: ['string', 'null'], description: '站位：人物在空间中的位置、朝向与相互关系' },
              wardrobe: { type: ['string', 'null'], description: '服装：本场角色着装与变化' },
              props: { type: ['string', 'null'], description: '道具：本场关键物件与所在位置' },
              lighting: { type: ['string', 'null'], description: '光线：主光方向、色调与明暗' },
              time: { type: ['string', 'null'], description: '时间：时段与时间推进' }
            }
          },
          sourceAssetId: { type: ['integer', 'null'] },
          sourceKind: { type: 'string', enum: ['image', 'planned', 'text'] }
        })
      },
      removeNodeIds: { type: 'array', items: { type: 'integer' } }
    }, []),
    async run(ctx, args: AiOutlineApplyInput) {
      const result = outlineApplyCommand({
        db: ctx.db,
        projectId: ctx.projectId,
        input: args,
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      const { counts, removed, changed } = result
      const created = changed?.created.length || 0
      const updated = changed?.updated.length || 0
      const deleted = changed?.deleted.length || 0
      return {
        summary: removed ? `已删除 ${removed} 个大纲节点；项目当前 ${counts.nodes} 个节点、${counts.shots} 个镜头。` : `大纲已更新：${counts.nodes} 个节点，${counts.shots} 个镜头。`,
        data: counts,
        changed,
        meta: { total: counts.nodes, shots: counts.shots, created, updated, deleted }
      }
    }
  },
  {
    name: 'beat_audit',
    description: '只读检查项目节拍工作单（SQLite 单元）的结构、映射与外化证据：单元 id 唯一、level 合法（must/externalize/discard/later；discard 兼容旧 ellipsis/省略），text 非空，必保需 shots，可外化需 shots+evidence 或仅 note 说明未转，舍弃需 note；目标镜头/场次引用可解析；可外化单元映射到具体镜头时，evidence 必须非空且包含映射镜头提示词中可检出的证据短语（| 分隔候选，按大小写不敏感子串匹配 positivePrompt），用于发现外化只挂在节拍却漏写进提示词；无提示词时只提醒。只做上述机械核对，不判断提示词语义，台词保真与剧情好坏仍由模型通读原稿与分镜后判断。返回 ok/errors/warnings/resolved（每单元 {unitId,level,line,resolvedTargets}）、counts（含 discard，无 ellipsis）与 mapping（mappedTargets/sceneTargets/pendingTargets）。数据在 SQLite；不读写工作区文件。',
    permission: 'read',
    inputSchema: obj({}),
    async run(ctx) {
      const sheet = ctx.db.getBeatSheet(ctx.projectId)
      if (!sheet || !sheet.units.length) throw new Error('项目节拍工作单为空；先用 beat_save 写入 units（[{id,line,level,text,shots,note}]）')
      const result = runBeatAuditForUnits(ctx, sheet.units)
      return {
        summary: beatAuditSummary(result),
        data: { source: 'sqlite', revision: sheet.revision, updatedAt: sheet.updatedAt, ...result },
        warnings: result.warnings.length ? result.warnings : undefined
      }
    }
  },
  {
    name: 'beat_save',
    description: '把节拍工作单写入项目 SQLite（ai_beat_units，跨会话保留并随项目删除）：直接把分级单元数组传 units:[{id,line,level,text,shots,note,evidence}]，不再写工作区 JSON。只做结构、映射与可外化 evidence 机械核对，不判断提示词或剧本语义；可外化单元映射到有提示词的镜头时要写 evidence（映射镜头提示词里可检出的证据短语，| 分隔候选）；dryRun=true 只检查不写入，有 errors 时拒绝写入且不覆盖现有工作单；clear=true 清空项目节拍工作单；units 整体替换现有单元（按数组顺序保存）；局部改映射/evidence 用 beat_map。',
    permission: 'write',
    inputSchema: obj({
      units: { type: 'array', items: { type: 'object', additionalProperties: true, description: '节拍单元 {id,line?,level,text,shots?,note?,evidence?}；level 取 must/externalize/discard/later（或必保/可外化/舍弃/留待后续集；旧 ellipsis/省略归入 discard）；externalize 映射到有提示词的镜头时必须给 evidence：写映射镜头提示词中可检出的证据短语，多个候选用 | 分隔' }, description: '完整节拍单元数组；替换项目当前工作单' },
      dryRun: { type: 'boolean', description: '只校验 units，不写入项目' },
      clear: { type: 'boolean', description: '清空项目节拍工作单（SQLite）' }
    }),
    async run(ctx, args) {
      if (args?.clear === true) {
        const existed = ctx.db.clearBeatSheet(ctx.projectId)
        return {
          summary: existed ? '已清空项目节拍工作单（SQLite）。' : '项目没有已保存的节拍工作单。',
          data: { cleared: existed, saved: null },
          changed: existed ? changeSet([], [entity('project', ctx.projectId, '节拍工作单')]) : undefined
        }
      }
      const units = normalizeBeatUnitsInput(args?.units)
      if (!units.length) throw new Error('units 为空；至少登记本集必保单元')
      const result = runBeatAuditForUnits(ctx, units)
      if (args?.dryRun === true) {
        return {
          summary: `节拍工作单预检${result.ok ? '通过' : '未通过'}，未写入；${beatAuditSummary(result)}`,
          data: { dryRun: true, saved: null, ...result },
          warnings: result.warnings.length ? result.warnings : undefined
        }
      }
      if (!result.ok) {
        return {
          summary: `节拍工作单校验未通过，未写入项目（未覆盖现有工作单）；${beatAuditSummary(result)}`,
          data: { saved: null, ...result },
          warnings: result.warnings.length ? result.warnings : undefined
        }
      }
      const saved = ctx.db.saveBeatSheet(ctx.projectId, units)
      return {
        summary: `节拍工作单已保存到项目 SQLite（revision ${saved.revision}，${saved.count} 个单元）；${beatAuditSummary(result)}`,
        data: { saved: 'sqlite', revision: saved.revision, updatedAt: saved.updatedAt, ...result },
        warnings: result.warnings.length ? result.warnings : undefined,
        changed: changeSet([], [entity('project', ctx.projectId, '节拍工作单')])
      }
    }
  },
  {
    name: 'beat_map',
    description: '增量更新节拍工作单的单元映射与证据：直接改项目 SQLite 单元，按 assignments 批量替换对应单元的 shots，并可同时改 evidence/note；用于建镜后细化镜头、或为可外化单元补写映射到镜头提示词的证据短语。只做结构与可外化 evidence 机械核对，不判断提示词或剧本语义。assignments 每项 {unitId, shots?/shot?, evidence?, note?}，至少给一项；单元 id 不存在或 shots 为空时报错且不写入。',
    permission: 'write',
    inputSchema: obj({
      assignments: {
        type: 'array',
        items: obj({
          unitId: { type: 'string' },
          shots: { type: 'array', items: { type: 'string' } },
          shot: { type: 'string' },
          evidence: { type: 'string', description: '可外化单元的证据短语，写映射镜头提示词中可检出的内容，多个候选用 | 分隔' },
          note: { type: 'string', description: '备注或未转/舍弃说明' }
        }, ['unitId']),
        description: '批量更新：每项把一个单元的 shots 替换为给定镜头/场次（outlineId、第X集第Y场第Z镜、E1S1K1，0 镜阶段可写场次 outlineId 或 61:场名），可同时更新 evidence/note'
      }
    }, ['assignments']),
    async run(ctx, args) {
      const assignments = Array.isArray(args?.assignments) ? args.assignments : []
      if (!assignments.length) throw new Error('assignments 为空；每项写 {unitId, shots:[...]}、{unitId, shot:"..."}，或只更新 evidence/note')
      const sheet = ctx.db.getBeatSheet(ctx.projectId)
      if (!sheet || !sheet.units.length) throw new Error('项目节拍工作单为空；先用 beat_save 写入 units 再映射镜头')
      const units = sheet.units.map(unit => ({ ...unit, shots: [...unit.shots] }))
      const byId = new Map<string, any>(units.map((unit: any) => [String(unit.id), unit]))
      const unknown: string[] = []
      const updated: string[] = []
      const assignmentsApplied: Array<{ unitId: string; shots: string[]; evidence?: string; note?: string }> = []
      for (const assignment of assignments) {
        if (!assignment || typeof assignment !== 'object' || Array.isArray(assignment)) throw new Error('assignments 每一项必须是对象 {unitId, shots?/shot?, evidence?, note?}')
        const unitId = String((assignment as any).unitId ?? '').trim()
        if (!unitId) throw new Error('assignments 有一项缺少 unitId')
        const unit = byId.get(unitId)
        if (!unit) { unknown.push(unitId); continue }
        const hasShotsInput = Array.isArray((assignment as any).shots) || (assignment as any).shot != null
        const hasEvidenceInput = typeof (assignment as any).evidence === 'string'
        const hasNoteInput = typeof (assignment as any).note === 'string'
        if (!hasShotsInput && !hasEvidenceInput && !hasNoteInput) throw new Error(`单元「${unitId}」缺少更新项：写 shots/shot、evidence 或 note`)
        if (hasShotsInput) {
          const rawShots = Array.isArray((assignment as any).shots) ? (assignment as any).shots : [(assignment as any).shot]
          const shots = rawShots.map((value: any) => String(value ?? '').trim()).filter(Boolean)
          if (!shots.length) throw new Error(`单元「${unitId}」缺少目标：写 shots:[...] 或 shot:"..."`)
          unit.shots = shots
        }
        if (hasEvidenceInput) unit.evidence = String((assignment as any).evidence).trim()
        if (hasNoteInput) unit.note = String((assignment as any).note).trim()
        updated.push(unitId)
        assignmentsApplied.push({ unitId, shots: unit.shots, ...(hasEvidenceInput ? { evidence: unit.evidence } : {}), ...(hasNoteInput ? { note: unit.note } : {}) })
      }
      if (unknown.length) {
        const available = [...byId.keys()].slice(0, 40).join('、')
        throw new Error(`单元 id 不存在：${unknown.join('、')}；现有单元 id：${available || '(空)'}。未写入任何修改`)
      }
      const changedFlag = JSON.stringify(units) !== JSON.stringify(sheet.units)
      if (changedFlag) ctx.db.saveBeatSheet(ctx.projectId, units)
      const result = runBeatAuditForUnits(ctx, units)
      const summary = !changedFlag
        ? `映射与证据未变化（${updated.length} 个单元与现有相同）；${beatAuditSummary(result)}`
        : `已更新 ${updated.length} 个单元的映射/证据并保存到 SQLite；${beatAuditSummary(result)}`
      return {
        summary,
        data: { source: 'sqlite', saved: 'sqlite', updated, assignments: assignmentsApplied, ...result },
        warnings: result.warnings.length ? result.warnings : undefined,
        changed: changedFlag ? changeSet([], [entity('project', ctx.projectId, '节拍工作单')]) : undefined
      }
    }
  },
  {
    name: 'outline_shot_update',
    description: '批量改镜头：时长、台词、引用、首/尾帧、承接方式与镜头契约；durationMs 是计划节奏（单镜 5–20 秒），采用视频结果后会被视频实际时长覆盖；direction 只写转场，continuity 只写承接（chain/match/cut，不写进提示词正文）；分镜没有名称，传 title 会报错。镜头契约字段：beforeState 镜前状态（站位、姿态、手头物件、光线等起始事实）、afterState 镜后状态/落点、must 必须项列表、forbid 禁止项列表；写在正文之前，变更契约字段会使采用结果与审片失效。多镜各自不同内容用 shots:[{outlineId, positivePrompt, …}] 一次提交，别再逐镜调用；同一补丁套多镜用 outlineIds+patch；单次最多修改 200 个镜头，超出请分批。positivePrompt 是业务提示词文档：固定 # 画面/# 环境声/# 配乐 三段自然语言，参考用 [[场景:场景ID|名]]/[[人物:角色ID|名]]/[[道具:道具ID|名]]，native 台词用 [[台词:台词ID|说话人]]；固定三段正文不手写 <Picture>/<Audio>/<d> 等模型语法，手动覆盖段按 FreeVideo 写法可写编号标签，引用由业务标签同步生成，应用写回时按项目登记归一标签；由 Agent 按导演方案与本镜意图写成完整自然语言，不按字段逐行拼接，字段改动后同步整体重写；firstRel/lastRel=null 只解引用，不删文件。台词项 overlap=true 表示与上一句交叠同时说（群声多人连报从第二句起标，组首句不标），交叠组按组内最长一句估算时长与密度。支持 dryRun=true 只校验不写入：只做机械校验（标签 ID、说话人存在、台词相对原稿逐字存在与顺序、overlap 格式、参考缺口、台词字数/时长密度、最后一句以逗号/顿号结尾的拆句提醒），不对提示词或剧本做关键词/语义判断；提示词未引用已有台词标签会提醒；返回 ok/errors/warnings/findings/shots。写整集或多镜大段提示词时，先用 plan_draft_save 把批次按 key 暂存到 SQLite 规划草稿（可按场/批 upsert），再用 outline_shot_update fromDraft=true（可配 draftKeys 只写指定镜）批量写回；少量镜头也可直接内联 shots，不使用工作区 JSON 文件。支持用 key 定位镜头：shots 或规划草稿条目可写 key（E1S1K1、第1集第1场第1镜、S1K1，也认 prompt 作为 positivePrompt 别名）代替 outlineId，按当前项目镜头自动解析。',
    permission: 'write',
    inputSchema: obj({
      outlineId: { type: 'integer' },
      outlineIds: { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: TOOL_LIMITS.outlineShotUpdateMax },
      patch: obj({
        durationMs: { type: 'integer' },
        firstRel: { type: ['string', 'null'] },
        lastRel: { type: ['string', 'null'] },
        keyframes: { type: 'array', items: obj({ rel: { type: 'string' }, tsMs: { type: ['integer', 'null'] } }, ['rel']) },
        positivePrompt: { type: ['string', 'null'] },
        negativePrompt: { type: ['string', 'null'] },
        audioNote: { type: ['string', 'null'] },
        beforeState: { type: ['string', 'null'], description: '镜前状态：站位、姿态、手头物件、光线等起始事实' },
        afterState: { type: ['string', 'null'], description: '镜后状态/落点：本镜结束时人物位置、物件与镜头去向' },
        must: { type: 'array', items: { type: 'string' }, description: '必须项：本镜画面与声音必须出现/成立的事实' },
        forbid: { type: 'array', items: { type: 'string' }, description: '禁止项：本镜不得出现的人物、物件、文字或效果' },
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
            overlap: { type: 'boolean', description: 'true 表示这句与上一句交叠同时说（群声多人连报从第二句起标）；交叠组按组内最长一句估算时长与密度，组首句不标' }
          }, ['id', 'castId', 'text'])
        },
        direction: obj({
          transition: obj({
            type: { type: 'string', enum: ['cut', 'dissolve', 'fade'], description: '转场类型，写入后同步成片工作台' },
            durationMs: { type: 'integer', description: '叠化/淡入时长 100–1500ms；硬切忽略' }
          }, ['type'])
        }),
        continuity: { type: 'string', enum: ['chain', 'match', 'cut'], description: '与上一镜的承接方式：chain 接上一镜尾帧作首帧，match 同场切镜用尾帧作参考，cut 新开；不写则场首 cut、同场后续 match' },
        refs: { type: 'array', items: obj({ kind: { type: 'string', enum: ['cast', 'sound', 'keyframe', 'file'] }, id: { type: 'string' }, label: { type: 'string' } }, ['kind', 'id', 'label']) }
      }),
      fromDraft: { type: 'boolean', description: '从项目 SQLite 规划草稿（plan_draft_save 写入）读取要写回的镜头字段；不传 draftKeys 时取草稿全部镜头，传 draftKeys 只取指定 key（如 E1S1K1）；按项目当前镜头自动解析 key，不再读取工作区 JSON' },
      draftKeys: { type: 'array', items: { type: 'string' }, description: '配合 fromDraft：只写回这些草稿 key（E1S1K1/第1集第1场第1镜），不传则取全部草稿镜头' },
      dryRun: { type: 'boolean', description: '只校验不写入：只做机械校验（标签 ID、说话人存在、台词相对原稿逐字存在与顺序、overlap 格式、参考缺口、台词密度与拆句提醒），不判断提示词语义；返回 findings' },
      shots: {
        type: 'array',
        description: `多镜各自不同补丁：每项带 outlineId 或 key（E1S1K1/第1集第1场第1镜）和要改的字段（与 patch 字段相同），最多 ${TOOL_LIMITS.outlineShotUpdateMax} 项`,
        maxItems: TOOL_LIMITS.outlineShotUpdateMax,
        items: obj({
          outlineId: { type: 'integer' },
          key: { type: 'string', description: '镜头 key（E1S1K1/第1集第1场第1镜/S1K1），与 outlineId 二选一' },
          durationMs: { type: 'integer' },
          firstRel: { type: ['string', 'null'] },
          lastRel: { type: ['string', 'null'] },
          keyframes: { type: 'array', items: obj({ rel: { type: 'string' }, tsMs: { type: ['integer', 'null'] } }, ['rel']) },
          prompt: { type: ['string', 'null'], description: 'positivePrompt 别名' },
          positivePrompt: { type: ['string', 'null'] },
          negativePrompt: { type: ['string', 'null'] },
          audioNote: { type: ['string', 'null'] },
          beforeState: { type: ['string', 'null'] },
          afterState: { type: ['string', 'null'] },
          must: { type: 'array', items: { type: 'string' } },
          forbid: { type: 'array', items: { type: 'string' } },
          dialogue: { type: 'array', items: obj({ id: { type: 'string' }, castId: { type: 'string' }, speaker: { type: 'string' }, text: { type: 'string' }, startMs: { type: ['integer', 'null'] }, overlap: { type: 'boolean', description: 'true 表示这句与上一句交叠同时说（群声多人连报从第二句起标）；交叠组按组内最长一句估算时长与密度，组首句不标' } }, ['id', 'castId', 'text']) },
          direction: obj({ transition: obj({ in: { type: ['string', 'null'] }, out: { type: ['string', 'null'] }, type: { type: ['string', 'null'] }, durationMs: { type: ['integer', 'null'] } }) }),
          continuity: { type: 'string', enum: ['chain', 'match', 'cut'], description: '与上一镜的承接方式：chain 接上一镜尾帧作首帧，match 同场切镜用尾帧作参考，cut 新开' },
          refs: { type: 'array', items: obj({ kind: { type: 'string', enum: ['cast', 'sound', 'keyframe', 'file'] }, id: { type: 'string' }, label: { type: 'string' } }, ['kind', 'id', 'label']) }
        })
      }
    }),
    async run(ctx, args) {
      const before = ctx.db.getAiOutlineBundle(ctx.projectId)
      if (!before) throw new Error('项目不存在')
      const displayKeys = shotDisplayNumbers(before.nodes, before.shots)
      const normalizeKey = (value: string) => value.replace(/\s+/g, '').toUpperCase()
      const keyToShotId = new Map<string, number>()
      const keyForShot = (id: number): string => {
        const info = displayKeys.get(id)
        if (!info) return String(id)
        return info.episodeNumber ? `E${info.episodeNumber}S${info.sceneNumber}K${info.shotNumber}` : `S${info.sceneNumber}K${info.shotNumber}`
      }
      for (const shot of before.shots) {
        const id = Number(shot.outlineId)
        keyToShotId.set(String(id), id)
        const info = displayKeys.get(id)
        if (!info) continue
        const candidates = [
          info.label,
          info.episodeNumber ? `E${info.episodeNumber}S${info.sceneNumber}K${info.shotNumber}` : '',
          `S${info.sceneNumber}K${info.shotNumber}`
        ]
        for (const candidate of candidates) {
          const normalized = normalizeKey(candidate)
          if (normalized && !keyToShotId.has(normalized)) keyToShotId.set(normalized, id)
        }
      }
      const resolveShotOutlineId = (item: any): number | null => {
        if (item?.outlineId != null && String(item.outlineId).trim() !== '' && Number.isFinite(Number(item.outlineId))) return Number(item.outlineId)
        const rawKey = String(item?.key ?? item?.outlineKey ?? item?.outlineId ?? '').trim()
        if (!rawKey) return null
        if (/^\d+$/.test(rawKey)) return Number(rawKey)
        return keyToShotId.get(normalizeKey(rawKey)) ?? null
      }
      const items: Record<string, unknown>[] = Array.isArray(args.shots) ? [...args.shots as Record<string, unknown>[]] : []
      if (args?.fromPath !== undefined) throw new Error('fromPath 已移除：不再读取工作区提示词 JSON；改用 shots 内联，或先用 plan_draft_save 写入 SQLite 规划草稿再传 fromDraft=true')
      if (args?.fromDraft === true || Array.isArray(args?.draftKeys)) {
        const draft = ctx.db.getPlanDraft(ctx.projectId)
        if (!draft || !draft.shots.length) throw new Error('规划草稿为空；先用 plan_draft_save 写入镜头或提示词批次，再用 fromDraft 写回')
        const draftByKey = new Map<string, any>(draft.shots.map((shot: any) => [normalizeKey(String(shot.key || '')), shot]))
        const requestedKeys: string[] = Array.isArray(args?.draftKeys)
          ? [...new Set<string>(args.draftKeys.map((value: any) => String(value ?? '').trim()).filter(Boolean))]
          : []
        const selected: any[] = []
        if (requestedKeys.length) {
          const missingKeys = requestedKeys.filter(key => !draftByKey.has(normalizeKey(key)))
          if (missingKeys.length) {
            const available = draft.shots.slice(0, 20).map((shot: any) => shot.key).join('、') || '无'
            throw new Error(`规划草稿中找不到镜头：${missingKeys.join('、')}；草稿可用 key：${available}`)
          }
          for (const key of requestedKeys) selected.push(draftByKey.get(normalizeKey(key)))
        } else {
          selected.push(...draft.shots)
        }
        for (const entry of selected) {
          if (!entry || typeof entry !== 'object') continue
          const patch: Record<string, unknown> = {}
          for (const key of ['positivePrompt', 'refs', 'dialogue', 'durationMs', 'continuity', 'direction', 'negativePrompt', 'audioNote', 'beforeState', 'afterState', 'must', 'forbid', 'firstRel', 'lastRel', 'keyframes']) {
            if (entry[key] !== undefined) patch[key] = entry[key]
          }
          if (!Object.keys(patch).length) continue
          items.push({ key: entry.key, ...patch })
        }
      }
      const requested: unknown[] = Array.isArray(args.outlineIds) ? args.outlineIds : [args.outlineId]
      const ids = [...new Set(requested.map(Number))].filter(id => Number.isInteger(id))
      if (!items.length && !ids.length) throw new Error('缺少镜头：单镜传 outlineId，多镜同补丁传 outlineIds，多镜不同内容传 shots。')
      const tasks = items.length
        ? items.map(item => {
            const outlineId = resolveShotOutlineId(item)
            if (outlineId == null) {
              const keyLabel = item.key ?? item.outlineId ?? '?'
              const available = before.shots.slice(0, 20).map(shot => keyForShot(Number(shot.outlineId))).join('、') || '无'
              throw new Error(`镜头 key「${keyLabel}」无法解析为当前项目镜头；可写 E1S1K1/第1集第1场第1镜/S1K1。若镜头尚未创建，先 outline_apply 建镜或用 plan_apply 从草稿落地。当前可用 key：${available}`)
            }
            const { outlineId: _ignored, key: _key, prompt: _prompt, ...rest } = item
            return { outlineId, patch: rest as AiOutlineShotPatch }
          })
        : ids.map(id => ({ outlineId: id, patch: { ...(args.patch as AiOutlineShotPatch) } }))
      for (const task of tasks) {
        if ((task.patch as Record<string, unknown>).title !== undefined) throw new Error('分镜没有名称，不支持 title；只保留集/场标题')
      }
      if (tasks.length > TOOL_LIMITS.outlineShotUpdateMax) {
        throw new Error(`一次最多修改 ${TOOL_LIMITS.outlineShotUpdateMax} 个镜头（当前 ${tasks.length} 个）；请拆成多批调用`)
      }
      const missing = tasks.map(task => task.outlineId).filter(id => !before.shots.some(item => item.outlineId === id))
      if (missing.length) {
        const keys = before.shots.map(item => item.outlineId).slice(0, 20).join('、') || '无'
        throw new Error(`镜头 ${[...new Set(missing)].join('、')} 不存在。当前可用 outlineId：${keys}${before.shots.length > 20 ? '…' : ''}。先用 shot_progress 核对。`)
      }
      const validation = validateShotUpdateTasks(ctx, before, tasks)
      if (args.dryRun === true) {
        return {
          summary: validation.ok
            ? `预检通过：${tasks.length} 个镜头${validation.warnings.length ? `，${validation.warnings.length} 条提醒` : '，无提醒'}。`
            : `预检未通过：${validation.errors.length} 个错误${validation.warnings.length ? `，${validation.warnings.length} 条提醒` : ''}。`,
          data: { dryRun: true, ok: validation.ok, errors: validation.errors, warnings: validation.warnings, findings: validation.findings, shots: validation.shots }
        }
      }
      if (!validation.ok) throw new Error(`镜头校验未通过：${validation.errors.join('；')}`)
      const result = await outlineShotUpdateCommand({
        db: ctx.db,
        settings: ctx.settings,
        projectId: ctx.projectId,
        tasks,
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      const shots = result.shots
      const warnings: string[] = [...validation.warnings, ...result.warnings]
      if (shots.length === 1) {
        const shot = shots[0]
        return {
          summary: `镜头 #${shot.outlineId} 已更新。`,
          data: shot,
          warnings: warnings.length ? warnings : undefined,
          changed: result.changed
        }
      }
      return {
        summary: `已更新 ${shots.length} 个镜头。`,
        data: shots.map(shot => ({ outlineId: shot.outlineId })),
        warnings: warnings.length ? warnings : undefined,
        changed: result.changed
      }
    }
  },
  {
    name: 'plan_apply',
    description: '把项目 SQLite 规划草稿（plan_draft_save 写入，结构同 plan_preview）一次落成项目镜头：按每镜 key（如 E1S1K1）复用已存在镜头或在其所属场次下创建缺失镜头，再由 outline_shot_update 按同一份草稿写回 durationMs/positivePrompt|prompt/dialogue/continuity 等内容并做机械校验；草稿未给 dialogue 时保留已有镜头旧台词（返回 dialogueKept 列出保留镜，清空请显式写 dialogue:[]）；dialogueTexts 仅用于 plan_preview 预演，正式落地需写 dialogue:[{id,castId,text}]。校验失败会删除本次新建的空镜并回滚（已有镜头不改动），返回结构化 ok:false、errors、findings、mapping（被回滚新镜 outlineId:null 且 reverted:true）与 reverted:{created:[key],updated:[]}，不留半成品；已存在同 key 镜头只更新不重复建。镜头所属场次写 shot.sceneId/scene/sceneKey（现有场次 outlineId 或标题；草稿 scenes 可写 {key, sceneId/id/title} 映射到现有场次），新建场次仍用 outline_apply 建场。dryRun=true 会临时模拟建镜并跑同一套校验（不落盘，校验后立即清理临时节点），返回 ok/errors/warnings/findings、dialogueKept 与 mapping（新镜 outlineId:null 且 willCreate:true，已存在镜 willCreate:false）。执行后可把 beats.units.shots 里的草稿 key 交给 beat_map 重新映射一次，自动对齐到新 outlineId。',
    permission: 'write',
    inputSchema: obj({
      dryRun: { type: 'boolean', description: '完整预检但不落盘：临时模拟建镜并跑 outline_shot_update 机械校验（逐字/说话人/标签/密度），返回 ok/errors/warnings/findings/mapping，校验后立即清理临时节点，不写入项目' },
    }),
    async run(ctx, args) {
      const draft = ctx.db.getPlanDraft(ctx.projectId)
      if (!draft || !draft.shots.length) throw new Error('规划草稿为空；先用 plan_draft_save 写入镜头（可按场分批）并用 plan_preview 预演')
      const rawShots = draft.shots
      const rawScenes = draft.scenes
      const before = ctx.db.getAiOutlineBundle(ctx.projectId)
      if (!before) throw new Error('项目不存在')
      const sceneNodes = before.nodes.filter((node: any) => node.kind === 'scene')
      const sceneIdSet = new Set(sceneNodes.map((node: any) => Number(node.id)))
      const planSceneKeyToId = new Map<string, number>()
      const resolveSceneValue = (value: unknown): number | null => {
        const text = String(value ?? '').trim()
        if (!text) return null
        const lower = text.toLowerCase()
        if (/^\d+$/.test(text)) return sceneIdSet.has(Number(text)) ? Number(text) : null
        const mapped = planSceneKeyToId.get(lower)
        if (mapped) return mapped
        const exact = sceneNodes.find((node: any) => String(node.title || '').toLowerCase() === lower)
        if (exact) return Number(exact.id)
        const partial = sceneNodes.find((node: any) => {
          const title = String(node.title || '').toLowerCase()
          return title && (title.includes(lower) || lower.includes(title))
        })
        return partial ? Number(partial.id) : null
      }
      for (const scene of rawScenes) {
        if (!scene || typeof scene !== 'object') continue
        const id = resolveSceneValue(scene.sceneId ?? scene.id ?? scene.title ?? scene.key)
        if (!id) continue
        for (const key of [scene.key, scene.title]) {
          if (key != null && String(key).trim()) planSceneKeyToId.set(String(key).trim().toLowerCase(), id)
        }
      }
      const displayKeys = shotDisplayNumbers(before.nodes, before.shots)
      const normalizeKey = (value: string) => value.replace(/\s+/g, '').toUpperCase()
      const existingByKey = new Map<string, number>()
      for (const shot of before.shots) {
        const id = Number(shot.outlineId)
        existingByKey.set(String(id), id)
        const info = displayKeys.get(id)
        if (!info) continue
        for (const candidate of [info.label, info.episodeNumber ? `E${info.episodeNumber}S${info.sceneNumber}K${info.shotNumber}` : '', `S${info.sceneNumber}K${info.shotNumber}`]) {
          const normalized = normalizeKey(candidate)
          if (normalized && !existingByKey.has(normalized)) existingByKey.set(normalized, id)
        }
      }
      const errors: string[] = []
      const seenKeys = new Set<string>()
      const nextSortByScene = new Map<number, number>()
      for (const node of before.nodes) {
        if (node.kind !== 'shot' || node.parentId == null) continue
        const sceneId = Number(node.parentId)
        const sort = Number((node as any).sort) || 0
        nextSortByScene.set(sceneId, Math.max(nextSortByScene.get(sceneId) ?? -1, sort))
      }
      const entries: Array<{ key: string; sceneId: number | null; existingId: number | null; sort: number; create: boolean }> = []
      for (let index = 0; index < rawShots.length; index += 1) {
        const raw = rawShots[index] && typeof rawShots[index] === 'object' ? rawShots[index] : {}
        const key = String(raw.key ?? '').trim()
        if (!key) {
          errors.push(`第 ${index + 1} 个草稿镜头缺少 key（如 E1S1K1）`)
          entries.push({ key: '', sceneId: null, existingId: null, sort: 0, create: false })
          continue
        }
        if (raw.dialogue === undefined && raw.dialogueTexts !== undefined) {
          errors.push(`镜头 ${key} 只有 dialogueTexts（仅供 plan_preview 预演）；正式落地请写 dialogue:[{id,castId,text}]，明确每句 id 与说话人 castId`)
        }
        const normalized = normalizeKey(key)
        if (seenKeys.has(normalized)) errors.push(`草稿镜头 key 重复：${key}`)
        seenKeys.add(normalized)
        const existingId = existingByKey.get(normalized) ?? null
        let sceneId: number | null = null
        const derivedSceneKey = /^(E\d+S\d+)K\d+$/i.exec(key)?.[1]
        for (const candidate of [raw.sceneId, raw.sceneKey, raw.scene, derivedSceneKey]) {
          sceneId = resolveSceneValue(candidate)
          if (sceneId != null) break
        }
        if (existingId == null && sceneId == null) {
          errors.push(`镜头 ${key} 无法匹配项目现有场次（写 sceneId/scene/sceneKey，或在 plan.scenes 给出 key→sceneId；新建场次先用 outline_apply 建场）`)
        }
        let sort = 0
        if (existingId == null && sceneId != null) {
          sort = (nextSortByScene.get(sceneId) ?? -1) + 1
          nextSortByScene.set(sceneId, sort)
        }
        entries.push({ key, sceneId, existingId, sort, create: existingId == null && sceneId != null })
      }
      if (errors.length) {
        return {
          summary: `规划落地校验未通过：${errors.length} 个结构错误，未写入。`,
          data: { ok: false, dryRun: args?.dryRun === true, errors, findings: [], reverted: { created: [], updated: [] } },
          warnings: errors
        }
      }
      const createEntries = entries.filter(entry => entry.create)
      const beforeIds = new Set(before.shots.map((shot: any) => Number(shot.outlineId)))
      const createdIds: number[] = []
      const createdMap = new Map<string, number>()
      const cleanupCreated = () => {
        if (!createdIds.length) return
        const ids = [...createdIds]
        createdIds.length = 0
        try { ctx.db.applyOutline(ctx.projectId, { removeNodeIds: ids }) } catch {}
      }
      try {
        if (createEntries.length) {
          const bundle = ctx.db.applyOutline(ctx.projectId, {
            nodes: createEntries.map(entry => ({ kind: 'shot' as const, parentId: entry.sceneId as number, sort: entry.sort }))
          })
          if (!bundle) throw new Error('项目不存在')
          const newIds = bundle.shots.map((shot: any) => Number(shot.outlineId)).filter((id: number) => !beforeIds.has(id)).sort((a: number, b: number) => a - b)
          if (newIds.length !== createEntries.length) throw new Error(`新建镜头数量异常：期望 ${createEntries.length}，实际 ${newIds.length}`)
          createEntries.forEach((entry, i) => {
            createdIds.push(newIds[i])
            createdMap.set(normalizeKey(entry.key), newIds[i])
          })
        }
        const mapping = entries.map(entry => ({
          key: entry.key,
          outlineId: entry.existingId ?? createdMap.get(normalizeKey(entry.key)) ?? null,
          sceneId: entry.sceneId,
          created: entry.create
        }))
        const dialogueKept = mapping.flatMap((item, index) => {
          if (item.created) return []
          const raw = rawShots[index] && typeof rawShots[index] === 'object' ? rawShots[index] : {}
          if (raw.dialogue !== undefined || raw.dialogueTexts !== undefined) return []
          const existing = before.shots.find((shot: any) => Number(shot.outlineId) === Number(item.outlineId))
          const lines = Array.isArray(existing?.dialogueLines) ? existing.dialogueLines : []
          return lines.length ? [{ key: item.key, outlineId: item.outlineId, lines: lines.length }] : []
        })
        const dialogueKeptNote = dialogueKept.length ? `；${dialogueKept.length} 镜未给 dialogue，已保留旧台词（清空请显式传 dialogue:[]）` : ''
        const updateItems: Record<string, unknown>[] = []
        for (let index = 0; index < rawShots.length; index += 1) {
          const raw = rawShots[index] && typeof rawShots[index] === 'object' ? rawShots[index] : {}
          const outlineId = mapping[index]?.outlineId
          if (outlineId == null) continue
          const patch: Record<string, unknown> = {}
          for (const key of ['positivePrompt', 'refs', 'dialogue', 'durationMs', 'continuity', 'direction', 'negativePrompt', 'audioNote', 'beforeState', 'afterState', 'must', 'forbid', 'firstRel', 'lastRel', 'keyframes']) {
            if (raw[key] !== undefined) patch[key] = raw[key]
          }
          if (raw.prompt !== undefined && patch.positivePrompt === undefined) patch.positivePrompt = raw.prompt
          if (!Object.keys(patch).length) continue
          updateItems.push({ outlineId, ...patch })
        }
        const updateTool = TOOLS.find(tool => tool.name === 'outline_shot_update')
        if (!updateTool) throw new Error('outline_shot_update 未就绪')
        const validation: any = updateItems.length
          ? await updateTool.run(ctx, { shots: updateItems, dryRun: true })
          : { data: { ok: true, errors: [], warnings: [], findings: [] } }
        const validationData = validation?.data || {}
        const validationOk = validationData.ok === true
        const validationErrors: string[] = Array.isArray(validationData.errors) ? validationData.errors : []
        const validationWarnings: string[] = Array.isArray(validationData.warnings) ? validationData.warnings : []
        const validationFindings: any[] = Array.isArray(validationData.findings) ? validationData.findings : []
        const mappingBrief = (mode: 'dryRun' | 'reverted') => mapping.map(item => (
          mode === 'dryRun'
            ? { key: item.key, outlineId: item.created ? null : item.outlineId, willCreate: item.created }
            : { key: item.key, outlineId: item.created ? null : item.outlineId, created: false, ...(item.created ? { reverted: true } : {}) }
        ))
        if (args?.dryRun === true) {
          const tempRolledBack = entries.filter(entry => entry.create).map(entry => entry.key)
          cleanupCreated()
          const warningList = [...new Set([...validationWarnings, ...validationErrors])]
          return {
            summary: validationOk
              ? `规划预检通过：内容校验通过（将新建 ${createEntries.length} 镜${entries.length > createEntries.length ? `、复用已有 ${entries.length - createEntries.length} 镜` : ''}${dialogueKeptNote}${validationWarnings.length ? `，${validationWarnings.length} 条提醒` : ''}）；未写入。`
              : `规划预检未通过：${validationErrors.length} 个错误（未写入）${dialogueKeptNote}。`,
            data: {
              dryRun: true,
              ok: validationOk,
              errors: validationErrors,
              warnings: validationWarnings,
              findings: validationFindings,
              mapping: mappingBrief('dryRun'),
              wouldCreate: tempRolledBack,
              existing: mapping.filter(item => !item.created).map(item => ({ key: item.key, outlineId: item.outlineId })),
              dialogueKept,
              tempRolledBack,
              validation: validationData
            },
            warnings: warningList.length ? warningList : undefined
          }
        }
        if (!validationOk) {
          const revertedCreated = entries.filter(entry => entry.create).map(entry => entry.key)
          cleanupCreated()
          const warningList = [...new Set([...validationWarnings, ...validationErrors])]
          return {
            summary: `规划落地校验未通过：${validationErrors.length} 个错误，已删除本次新建空镜 ${revertedCreated.length} 个并回滚，已有镜头未改动${dialogueKeptNote}。`,
            data: {
              dryRun: false,
              ok: false,
              errors: validationErrors,
              warnings: validationWarnings,
              findings: validationFindings,
              mapping: mappingBrief('reverted'),
              dialogueKept,
              reverted: { created: revertedCreated, updated: [] },
              validation: validationData
            },
            warnings: warningList.length ? warningList : undefined
          }
        }
        const writeResult: any = updateItems.length
          ? await updateTool.run(ctx, { shots: updateItems })
          : { data: [] }
        const mappingData = mapping.map(item => ({ key: item.key, outlineId: item.outlineId, created: item.created }))
        const createdEntities = mapping.filter(item => item.created).map(item => entity('shot', Number(item.outlineId), item.key))
        const updatedEntities = mapping.filter(item => !item.created).map(item => entity('shot', Number(item.outlineId), item.key))
        return {
          summary: `规划已落地：新建 ${createEntries.length} 镜、复用更新 ${entries.length - createEntries.length} 镜${dialogueKeptNote}${validationWarnings.length ? `，${validationWarnings.length} 条提醒` : ''}。`,
          data: {
            dryRun: false,
            ok: true,
            mapping: mappingData,
            dialogueKept,
            created: createdEntities.map(item => ({ kind: item.kind, id: item.id, key: item.label })),
            updated: updatedEntities.map(item => ({ kind: item.kind, id: item.id, key: item.label })),
            validation: validationData,
            write: writeResult.data
          },
          warnings: validationWarnings.length ? validationWarnings : undefined,
          changed: changeSet(createdEntities, updatedEntities),
          meta: { total: entries.length, created: createEntries.length, updated: entries.length - createEntries.length }
        }
      } catch (error) {
        cleanupCreated()
        throw error
      }
    }
  },
  {
    name: 'shot_progress',
    description: '读项目生产总控状态：顶层 pipeline 给出阶段（plan/prompt/assets/waiting/generate/select/review/edit/done）、各阶段数量、可提交生成的镜头（readyToGenerate）、当前视频任务数、按工具分组的下一步 nextActions、按场次汇总的进度 scenes（每场 ready/total、下一待办镜头与工具，并带场次的 `environment` 与 `sceneState` 跨镜状态表）、render（最近终版/预览成片记录：relPath、editVersion、stale、reasons；改剪辑、声音时间线/混音或输出设置后旧成片标为过期，全部镜头就绪且成片过期时下一步会指向 edit_render 重渲染）与 delivery（交付闭环：ready、finalRelPath、editReviewRunId、blocking、important；全部镜头就绪、终版成片最新且成片审查未过期、无未处理阻断/重要项时 stage=done、delivery.ready=true、nextActions 为空，可交付）；每镜除 label、编号、场次、首尾帧状态（true/missing/false）、已登记结果编号与 resultCounts、当前运行/排队生成任务（activeTasks）外，还给出确定性 stage（prompt/assets/waiting/generate/select/review/ready）、contract（beforeState/afterState 镜前镜后状态、must/forbid 必须与禁止项、台词逐句与时轴预估 dialogueTiming、角色参考与音色缺口、承接关系、时长、提示词状态、negativePrompt/audioNote 与场次 sceneState）、dependsOn、blockers（阻塞原因与对应工具；待生成或需重生成的镜头台词时轴预估超出镜头会以 dialogue-timing 阻断，已采用且未过期的结果以实际语音为准不再按文本估算阻断）、next（下一步工具与动作）与 review（采用结果的审片覆盖与未处理发现；采用结果、提示词、台词、承接或时长变化都会使旧审片失效；已采用结果生成于旧提示词/台词/承接/参考/音色或上一镜旧尾帧时标记 result-outdated 需重新生成）。pipeline.softRisks 汇总当前有效审片里除硬阻断（非视觉源的 blocking）外的软风险/灰区项，按审片记录与 code 分组，带 shotIds、findingKeys（可直接传 review_decide 批量豁免或标记）与 count；硬失败按镜头 blockers 逐镜处理，软风险一次性汇总给用户后按需批量处理。承接依赖按 continuity 计算：chain/match 等待同一场上一镜就绪，cut 独立可并行；提交视频前先读本工具的 blockers/next。',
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
      const activeTasks = getTasks().filter(task => task.status === 'running' || task.status === 'queued')
        .filter(task => task.projectId === ctx.projectId || (task.projectId == null && task.shotId != null && shotIds.has(task.shotId)))
      const activeByShot = new Map<number, any[]>()
      for (const task of activeTasks) {
        if (task.shotId == null) continue
        const brief = {
          id: task.id,
          kind: task.kind,
          label: task.label,
          detail: task.detail,
          status: task.status,
          progress: task.progress,
          jobRef: task.jobRef,
          ...(task.error ? { error: task.error } : {})
        }
        activeByShot.set(Number(task.shotId), [...(activeByShot.get(Number(task.shotId)) || []), brief])
      }
      const frameState = (rel: string | null): boolean | 'missing' => (rel ? (fs.existsSync(path.resolve(ctx.db.root, rel)) ? true : 'missing') : false)
      const display = shotDisplayNumbers(bundle.nodes, bundle.shots)
      const production = buildProductionState(ctx.db, ctx.projectId, { workspaces: ctx.taskWorkspace, settings: ctx.settings })
      const productionByShot = new Map(production.shots.map(item => [Number(item.outlineId), item]))
      const shots = bundle.shots.map(shot => {
        const results = owned.get(shot.outlineId) || []
        const state = productionByShot.get(Number(shot.outlineId))
        return {
          outlineId: shot.outlineId,
          ...(display.get(shot.outlineId) || {}),
          scene: nodes.get(nodes.get(shot.outlineId)?.parentId || 0)?.title || '',
          firstFrame: frameState(shot.firstRel),
          lastFrame: frameState(shot.lastRel),
          results,
          resultCounts: {
            image: results.filter(item => item.kind === 'image').length,
            video: results.filter(item => item.kind === 'video').length
          },
          activeTasks: activeByShot.get(shot.outlineId) || [],
          ...(state ? {
            stage: state.stage,
            contract: state.contract,
            dependsOn: state.dependsOn,
            blockers: state.blockers,
            next: state.next,
            review: state.review
          } : {})
        }
      })
      const first = shots.filter(shot => shot.firstFrame === true).length
      const last = shots.filter(shot => shot.lastFrame === true).length
      const lost = shots.filter(shot => shot.firstFrame === 'missing' || shot.lastFrame === 'missing').length
      const total = orphanResults.length + shots.reduce((sum, shot) => sum + shot.results.length, 0)
      const activeBrief = activeTasks.map(task => ({
        id: task.id,
        kind: task.kind,
        label: task.label,
        detail: task.detail,
        status: task.status,
        progress: task.progress,
        shotId: task.shotId,
        jobRef: task.jobRef,
        createdAt: task.createdAt,
        startedAt: task.startedAt,
        error: task.error
      }))
      const renderText = production.render.final
        ? `；终版成片${production.render.final.stale ? `已过期（${production.render.final.reasons[0] || '需重渲染'}）` : '为最新'}`
        : ''
      const softRiskCount = production.softRisks.reduce((sum, item) => sum + item.count, 0)
      const softText = softRiskCount ? `；软风险 ${softRiskCount} 项 ${production.softRisks.length} 组` : ''
      const deliveryText = production.delivery.ready ? '；可交付（终版成片与成片审查均为最新）' : ''
      const stageText = `阶段 ${production.stage}${production.readyToGenerate.length ? `，可并行提交 ${production.readyToGenerate.length} 镜` : ''}${production.nextActions[0] ? `；下一步 ${production.nextActions[0].tool}：${production.nextActions[0].action}` : ''}${renderText}${deliveryText}${softText}`
      return {
        summary: `${shots.length} 个镜头：${first} 个有首帧、${last} 个有尾帧${lost ? `，${lost} 个镜头的帧文件缺失` : ''}；镜头结果 ${total} 条${orphanResults.length ? `，其中 ${orphanResults.length} 条所属镜头已删除` : ''}${activeBrief.length ? `；${activeBrief.length} 个任务运行/排队中` : ''}。${stageText}。`,
        data: {
          shots,
          orphanResults,
          activeTasks: activeBrief,
          pipeline: {
            stage: production.stage,
            counts: production.counts,
            readyToGenerate: production.readyToGenerate,
            activeVideoTaskCount: production.activeVideoTaskCount,
            nextActions: production.nextActions,
            scenes: production.scenes,
            render: production.render,
            delivery: production.delivery,
            softRisks: production.softRisks
          }
        }
      }
    }
  },
  {
    name: 'project_update',
    description: '修改项目级设置：名称、项目类型、画幅、分辨率，或保存项目原剧本（sourceScriptPath / sourceScript；原剧本是台词逐字比对与回归锚点，传空字符串清除）；或修改本项目制作配置（chatModelId / imageRouteId / videoRouteId / audioRouteId，模型从 media_route_list 的 chatModels 取，通道 ID 从 routes 取）。项目只支持视频原生声（native），不提供声音模式切换；视频通道必须支持原生带声。提示词格式 videoPromptProfile 由项目视频通道自动推导（视频通道为 FreeVideo → freevideo-h3，其他通道 → generic），不能直接设置。切换视频通道会令旧提示词与审读记录失效，必须按新配置重写并重新审读。通常应在对话输入区切换模型，在制片工作台顶栏通道菜单中选择通道，只有配置未设置或需要 Agent 协助修正时才调用本工具。',
    permission: 'write',
    inputSchema: obj({
      patch: obj({
        name: { type: 'string' },
        projectType: { type: 'string', enum: ['short-drama', 'film', 'animation', 'advertising', 'graphic', 'ecommerce'] },
        aspectRatio: { type: 'string', enum: [...AI_ASPECT_RATIOS] },
        resolution: { type: 'string', enum: AI_RESOLUTION_OPTIONS.map(item => item.value) },
        note: { type: 'string' },
        chatModelId: { type: 'string', description: '项目对话模型 ID（取自 media_route_list 的 chatModels）；留空表示沿用全局默认模型' },
        imageRouteId: { type: ['string', 'null'], description: '项目生图通道 ID；null 表示自动（沿用默认通道）' },
        videoRouteId: { type: 'string', description: '项目视频通道 ID，必须为具体通道（不能为空/自动）；提示词格式由该通道自动推导' },
        audioRouteId: { type: ['string', 'null'], description: '项目配音通道 ID（仅用于生成角色音色参考）；null 表示自动（沿用默认通道）' },
        sourceScriptPath: { type: 'string', description: '从工作区或可读文件读取原剧本全文，存入项目 sourceScript；与 sourceScript 同时给时以路径为准' },
        sourceScript: { type: 'string', description: '项目原剧本原文；传空字符串清除。长文本优先用 sourceScriptPath' }
      })
    }, ['patch']),
    async run(ctx, args) {
      const rawPatch = args.patch && typeof args.patch === 'object' ? args.patch as Record<string, unknown> : {}
      let sourceScriptText: string | undefined
      if (rawPatch.sourceScriptPath !== undefined || rawPatch.sourceScript !== undefined) {
        if (rawPatch.sourceScriptPath !== undefined) {
          const file = inputFile(ctx, rawPatch.sourceScriptPath, '剧本文件')
          const stat = fs.statSync(file)
          if (stat.size > 4 * 1024 * 1024) throw new Error('剧本文件超过 4MB；请确认文件后重试')
          sourceScriptText = fs.readFileSync(file, 'utf8')
        } else {
          sourceScriptText = String(rawPatch.sourceScript ?? '')
        }
      }
      const result = projectUpdateCommand({
        db: ctx.db,
        projectId: ctx.projectId,
        patch: rawPatch,
        settings: ctx.settings,
        capabilities: ctx.capabilities?.list() || null,
        taskWorkspace: ctx.taskWorkspace,
        sourceScriptText,
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      const { project, configResult, scriptNote } = result
      const notes: string[] = []
      if (scriptNote) notes.push(scriptNote)
      if (configResult) {
        if (rawPatch.chatModelId !== undefined) notes.push(`对话模型 ${configResult.config.chatModelName || '未配置'}`)
        notes.push(`提示词格式 ${configResult.config.videoPromptProfile}，视频原声${configResult.config.videoAudioMode === 'native' ? '已就绪' : '未就绪'}`)
        if (configResult.invalidated > 0) notes.push(`${configResult.invalidated} 条旧审读记录已失效`)
      }
      return {
        summary: `项目「${project.name}」设置已更新${notes.length ? `（${notes.join('；')}）` : ''}。`,
        data: { ...project, config: configResult?.config || null },
        changed: result.changed
      }
    }
  },
  {
    name: 'cast_add',
    description: '新增人物/道具角色：kind=role/prop；场景角色由场次自动生成。description 只写人物外形与服装的视觉描述（族裔/国籍、性别、年龄、脸型发型、体态、内外层服装、常持物、配色；中国故事默认中国人/东亚面孔）或道具材质外观，不写说话方式、口音、性格台词；说话习惯、口音、语气、情绪基调写进 voiceSpec.prompt（六层造声提示词）。群像/背景板角色（如群声、背景板人群）不需要参考音色，description 除群像外观外必须写清总人数与几男几女、族裔，并按从左到右顺序逐人介绍每位成员的性别、年龄、外貌与服装，不锁定具名人物；群像只生成一张独立参考图，不拼图。',
    permission: 'write',
    inputSchema: obj({
      castId: { type: 'string' },
      name: { type: 'string' },
      description: { type: 'string', description: '人物只写视觉形象（族裔/国籍、性别、年龄、脸型发型、体型、内外层服装、常持物、配色；中国故事默认中国人/东亚面孔）；群像角色写清总人数与几男几女、族裔，并按从左到右顺序逐人介绍性别、年龄、外貌与服装，不需要参考音色、只出一张独立参考图；道具写材质尺寸主色；语言习惯与口音不进这里' },
      voiceSpec: {
        type: 'object',
        description: '角色音色，只存提示词。',
        properties: {
          prompt: { type: 'string', description: '六层造声提示词：身份（含性别、年龄）、音色、说话习惯、语言规范、起止控制、情绪基调；没有造声需求时留空' }
        }
      },
      kind: { type: 'string', enum: ['role', 'prop'] }
    }, ['castId', 'name']),
    async run(ctx, args) {
      const result = castAddCommand({
        db: ctx.db,
        projectId: ctx.projectId,
        input: {
          castId: String(args.castId || ''),
          name: String(args.name || ''),
          description: args.description == null ? null : String(args.description),
          voiceSpec: args.voiceSpec && typeof args.voiceSpec === 'object' ? args.voiceSpec as AiCastVoice : undefined,
          kind: args.kind === 'prop' ? 'prop' : 'role'
        },
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      const role = result.role
      const warnings = castDescriptionWarnings(role?.description, role?.kind || (args.kind === 'prop' ? 'prop' : 'role'), role?.name || String(args.name || ''))
      return {
        summary: `角色「${role?.name || String(args.name || '')}」已加入项目。`,
        data: role,
        warnings: warnings.length ? warnings : undefined,
        changed: result.changed
      }
    }
  },
  {
    name: 'analyze_assets',
    description: '用应用登记的素材分析模型触发图片与文本素材分析（标签与摘要，写回当前会话素材库；项目会话为 AI 工作台素材库）。只触发分析，不改标签内容；已完成过的素材默认跳过，已在队列中的素材不重复入队。提交后用 library_search assetIds=[…] 查看 analysisStatus 与 aiSummary，或用 tasks_list 看分析任务；用于核对生成图/镜头首尾帧的画面内容是否符合预期。',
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
      const result = castRemoveCommand({
        db: ctx.db,
        projectId: ctx.projectId,
        castId: String(args.castId),
        force: false,
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      return {
        summary: `角色「${result.name || '未命名角色'}」已删除。`,
        data: result.bundle.cast,
        changed: result.changed
      }
    }
  },
  {
    name: 'shot_audio_track_add',
    description: '回填镜头音轨：背景/音乐/音效；文件复制进项目音频目录并同步时间线。台词只来自视频原生声，不支持台词音频轨。',
    permission: 'write',
    inputSchema: obj({
      outlineId: { type: 'integer' },
      track: { type: 'string', enum: ['ambient', 'music', 'sfx'] },
      filePath: { type: 'string' }
    }, ['outlineId', 'track', 'filePath']),
    async run(ctx, args) {
      const outlineId = Number(args.outlineId)
      const bundle = ctx.db.getAiOutlineBundle(ctx.projectId)
      const shot = bundle?.shots.find(item => item.outlineId === outlineId)
      if (!shot) throw new Error(`镜头 ${outlineId} 不存在`)
      const file = inputFile(ctx, args.filePath, '音频文件')
      if (!/\.(wav|mp3|m4a|flac|ogg|opus)$/i.test(file)) throw new Error('只接受音频文件（wav/mp3/m4a/flac/ogg/opus）')
      if (fs.statSync(file).size > 100 * 1024 * 1024) throw new Error('音频文件超过 100MB')
      const track = ['ambient', 'music', 'sfx'].includes(String(args.track)) ? args.track as 'ambient' | 'music' | 'sfx' : null
      if (!track) throw new Error('镜头音轨只支持背景、音乐、音效，不支持台词音频')
      const result = shotAudioTrackAddCommand({
        db: ctx.db,
        projectId: ctx.projectId,
        outlineId,
        track,
        filePath: file,
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      return {
        summary: `镜头 #${outlineId} 已添加${result.label}轨：${path.basename(file)}。`,
        data: { outlineId, track: result.track, tracks: result.rows },
        changed: result.changed
      }
    }
  },
  {
    name: 'shot_audio_track_remove',
    description: '按音轨编号移除镜头音轨（背景/音乐/音效）；只删除项目内音轨记录与时间线关联，文件按项目清理规则回收。音轨编号来自 shot_audio_track_add、project_get 的 audioTracks 或 timeline_get 的 sourceTrackId。',
    permission: 'write',
    inputSchema: obj({
      trackId: { type: 'integer', description: '要移除的镜头音轨编号' }
    }, ['trackId']),
    async run(ctx, args) {
      const result = shotAudioTrackRemoveCommand({
        db: ctx.db,
        projectId: ctx.projectId,
        trackId: Number(args.trackId),
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      return {
        summary: `镜头 #${result.outlineId} 已移除${result.label}轨${result.name ? `：${result.name}` : ''}。`,
        data: { outlineId: result.outlineId, removed: 1, tracks: result.tracks },
        changed: result.changed
      }
    }
  },
  {
    name: 'shot_retime',
    description: '重排镜头台词时点：按逐句 WAV 与 startMs 合成 out/audio/<shotKey>/<shotKey>.wav，同时更新镜头时长、台词起点、素材库台词轨与时间线（全部以 SQLite 镜头记录为准，不读写 production.json）。只调开口时机与镜头时长；改台词文本用 outline_shot_update，换音色重新生成逐句 WAV 后再用本工具合并。',
    permission: 'write',
    inputSchema: obj({
      shots: {
        type: 'array',
        minItems: 1,
        maxItems: 16,
        items: obj({
          outlineId: { type: 'integer' },
          durationSec: { type: 'number', description: '新镜头时长（秒，2–15）；不传沿用现有' },
          lines: {
            type: 'array',
            items: obj({
              id: { type: 'string' },
              startMs: { type: 'integer', description: '这一句相对镜头开头的开口时刻' },
              audioPath: { type: 'string', description: '这一句的 WAV；不传用 audio/<shotKey>/<id>.wav' }
            }, ['id'])
          }
        }, ['outlineId'])
      },
      gapMs: { type: 'integer', description: '句间静音毫秒，默认 250' }
    }, ['shots']),
    async run(ctx, args) {
      if (!ctx.taskWorkspace) throw new Error('当前没有任务工作区；请先启动 Agent 会话')
      const workspace = ctx.taskWorkspace
      const bundle = ctx.db.getAiOutlineBundle(ctx.projectId)
      if (!bundle) throw new Error('项目不存在')
      const handle = workspace.ensure(ctx.sessionId, ctx.projectId)
      const display = shotDisplayNumbers(bundle.nodes, bundle.shots)
      const shotKeyFor = (outlineId: number): string => {
        const info = display.get(outlineId)
        if (!info) return String(outlineId)
        return info.episodeNumber ? `E${info.episodeNumber}S${info.sceneNumber}K${info.shotNumber}` : `S${info.sceneNumber}K${info.shotNumber}`
      }
      const gapMs = Math.max(0, Math.min(2000, Number(args?.gapMs) || 250))
      const inputs = Array.isArray(args?.shots) ? args.shots : []
      if (!inputs.length) throw new Error('没有要重排的镜头')
      const warnings: string[] = []
      const results: any[] = []
      const updated: { kind: 'shot'; id: number; label?: string }[] = []
      const seen = new Set<number>()
      const jobs: {
        outlineId: number
        shotKey: string
        durationMs: number
        dialogue: any[]
        merged: ReturnType<typeof buildRetimeWav> | null
        nextDialogue: any[]
        castIds: string[]
        startById: Map<string, number>
      }[] = []
      for (const item of inputs) {
        const outlineId = Number(item?.outlineId)
        if (!Number.isInteger(outlineId)) throw new Error(`outlineId 无效：${item?.outlineId}`)
        if (seen.has(outlineId)) throw new Error(`镜头 ${outlineId} 重复传入`)
        seen.add(outlineId)
        const shot = bundle.shots.find(s => s.outlineId === outlineId)
        if (!shot) throw new Error(`镜头 ${outlineId} 不存在`)
        const shotKey = shotKeyFor(outlineId)
        const durationMs = item?.durationSec != null ? Math.round(Number(item.durationSec) * 1000) : Math.round(Number(shot.durationMs) || 0)
        if (!(durationMs >= 2000 && durationMs <= 15000)) throw new Error(`镜头 ${shotKey} 时长 ${(durationMs / 1000).toFixed(1)}s 超出 2–15 秒；请拆镜或改时长`)
        const dialogue = Array.isArray(shot.dialogueLines) ? shot.dialogueLines : []
        if (!dialogue.length) {
          jobs.push({ outlineId, shotKey, durationMs, dialogue, merged: null, nextDialogue: [], castIds: [], startById: new Map() })
          continue
        }
        const overrides = new Map<string, { startMs?: number; audioPath?: string }>()
        for (const line of Array.isArray(item?.lines) ? item.lines : []) {
          const id = String(line?.id || '').trim()
          if (!id) continue
          if (!dialogue.some(row => row.id === id)) throw new Error(`镜头 ${shotKey} 没有台词 ${id}；先核对台词 id`)
          overrides.set(id, {
            startMs: line?.startMs == null ? undefined : Math.max(0, Math.round(Number(line.startMs))),
            audioPath: line?.audioPath ? String(line.audioPath) : undefined
          })
        }
        const parts: { id: string; startMs: number; file: string }[] = []
        const startById = new Map<string, number>()
        let cursorMs = 0
        for (const line of dialogue) {
          const override = overrides.get(line.id) || {}
          const audioPath = override.audioPath || `out/audio/${shotKey}/${line.id}.wav`
          const file = inputFile(ctx, audioPath, `台词 ${line.id} 的音频`)
          const startMs = override.startMs != null
            ? override.startMs
            : line.startMs != null ? Math.max(0, Math.round(Number(line.startMs))) : Math.round(cursorMs)
          parts.push({ id: line.id, startMs, file })
          startById.set(line.id, startMs)
          cursorMs = startMs + wavSeconds(file) * 1000 + gapMs
        }
        const merged = buildRetimeWav(parts, gapMs)
        warnings.push(...merged.warnings.map(text => `镜头 ${shotKey}：${text}`))
        if (merged.speechEndMs > durationMs) {
          throw new Error(`镜头 ${shotKey} 台词到 ${(merged.speechEndMs / 1000).toFixed(2)}s，超过镜头 ${(durationMs / 1000).toFixed(1)}s；把 durationSec 提到至少 ${(Math.ceil(merged.speechEndMs / 100) / 10).toFixed(1)}s，或前移 startMs / 删字`)
        }
        if (durationMs - merged.speechEndMs < 300) warnings.push(`镜头 ${shotKey} 台词结束 ${(merged.speechEndMs / 1000).toFixed(2)}s，离镜头结束不足 0.3s；尾音可能贴边`)
        const nextDialogue = dialogue.map(line => ({ ...line, startMs: startById.get(line.id) ?? line.startMs ?? null }))
        const castIds = [...new Set(dialogue.map(line => String(line.castId || '')).filter(id => id && bundle.cast.some(role => role.id === id)))]
        jobs.push({ outlineId, shotKey, durationMs, dialogue, merged, nextDialogue, castIds, startById })
      }
      for (const job of jobs) {
        const { outlineId, shotKey, durationMs, dialogue, merged, nextDialogue, castIds, startById } = job
        if (!merged) {
          if (!ctx.db.updateOutlineShot(ctx.projectId, outlineId, { durationMs })) throw new Error(`镜头 ${shotKey} 时长更新失败`)
          updated.push({ kind: 'shot', id: outlineId, label: `镜头 ${outlineId}` })
          results.push({ shot: shotKey, outlineId, durationSec: Math.round(durationMs) / 1000, lines: [], note: '没有台词，只改时长' })
          continue
        }
        const tmpRel = `tmp/retime-${Date.now()}/${shotKey}.wav`
        const saved = workspace.writeBuffer(handle, tmpRel, merged.buffer)
        const tmpAbs = path.join(handle.dir, saved.path)
        let trackId = 0
        try {
          const retimed = ctx.db.retimeShotAudio(ctx.projectId, outlineId, { durationMs, dialogue: nextDialogue, sourceFile: tmpAbs, castIds })
          trackId = retimed.trackId
        } finally {
          try { fs.rmSync(tmpAbs, { force: true }) } catch {}
          try { fs.rmdirSync(path.dirname(tmpAbs)) } catch {}
        }
        const mergedRel = `out/audio/${shotKey}/${shotKey}.wav`
        workspace.writeBuffer(handle, mergedRel, merged.buffer)
        updated.push({ kind: 'shot', id: outlineId, label: `镜头 ${outlineId}` })
        results.push({
          shot: shotKey,
          outlineId,
          durationSec: Math.round(durationMs) / 1000,
          speechEndSec: Math.round(merged.speechEndMs / 10) / 100,
          trackId,
          mergedPath: mergedRel,
          lines: dialogue.map(line => ({ id: line.id, startMs: startById.get(line.id) ?? line.startMs ?? null, text: line.text }))
        })
      }
      const merged = results.filter(item => item.lines.length)
      const summary = merged.length
        ? `已重排 ${merged.length} 个镜头的台词时点：${merged.map(item => `${item.shot} ${item.durationSec}s（台词到 ${item.speechEndSec}s）`).join('、')}。`
        : `已更新 ${results.length} 个镜头的时长。`
      return {
        summary,
        data: { results, gapMs },
        changed: changeSet([], updated.map(item => entity(item.kind, item.id, item.label))),
        warnings: warnings.length ? warnings : undefined
      }
    }
  },
  {
    name: 'library_import',
    description: '导入图片/文本到当前库：本地/工作区路径或 data URL；可存场景子变体；返回素材 ID，重复文件不重复入库。',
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
        const files = removeAssetFiles(root, rows)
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
    description: '把一张图片复制为角色参考图（人物/道具/场景统一）。来源为本地/工作区图片（filePath）或素材模块的素材编号（assetId），只复制不建立关联。人物单视图用 view 标注 head/front/side/back；头部特写用 4:5，正面/侧面/背面用 9:16，横图与方图不能标 view。四格拼图不要标 view，只作预览。群像/背景板角色只保留一张独立群像参考图，不标视图、不拼图、不做多视图拼版。',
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
      if (!role) throw new Error(`角色不存在。可用角色：${bundle.cast.map(item => item.name).filter(Boolean).slice(0, 20).join('、') || '无'}`)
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
      if (isGroupCastRole(role) && view) warnings.push('群像/背景板角色只需要一张独立群像参考图，不标 head/front/side/back 四视图槽位。')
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
      const added = castRefAddCommand({
        db: ctx.db,
        projectId: ctx.projectId,
        castId,
        sourceFile: abs,
        view,
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      const updated = added.bundle.cast.find(item => item.id === castId)
      const rel = added.relPath || null
      const isSheet = added.sheet
      if (isSheet) warnings.push('这张图已按拼图记录，只作预览，不作为生成输入；生成请用单张竖版视图。')
      return {
        summary: `「${role.name || castId}」已添加参考图（${viewName}，复制自 ${label}${isSheet ? '，标记为拼图预览' : ''}）。`,
        data: { castId, assetId: explicitAsset || null, view, relPath: rel, refs: updated?.refs || [] },
        changed: added.changed,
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
      const result = castRefRemoveCommand({
        db: ctx.db,
        projectId: ctx.projectId,
        castId,
        relPaths: list,
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      return {
        summary: `${result.name || '该角色'}的参考图已移除 ${result.removed.length} 张${result.missing.length ? `；${result.missing.length} 张不存在或已移除` : ''}。`,
        data: { castId, removed: result.removed.length, missing: result.missing.length ? result.missing : undefined },
        changed: result.changed,
        warnings: result.missing.length ? [`${result.missing.length} 张参考图不存在或已移除，未重复处理`] : undefined
      }
    }
  },
  {
    name: 'cast_voice_set',
    description: '设置角色音色参考音频：复制音频进项目。来源为个体音色参考音频（individualId）或本地/工作区音频（filePath），二者必传其一。参考音频用于锁定角色音色；应使用 6–15 秒、干净单人、前 6 秒至少 4 秒连续说话的音色参考（用连续样句生成，不要只生成一句短台词），不要用整镜合并台词轨。',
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
      const result = castVoiceSetCommand({
        db: ctx.db,
        projectId: ctx.projectId,
        castId,
        sourceFile: source,
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      return {
        summary: `角色「${result.name || '未命名角色'}」的音色参考音频已设置。`,
        data: { castId, voiceRel: result.voiceRel },
        changed: result.changed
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
      const result = castVoiceSetCommand({
        db: ctx.db,
        projectId: ctx.projectId,
        castId,
        sourceFile: null,
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      return {
        summary: `角色「${result.name || '未命名角色'}」的音色参考音频已清除。`,
        data: { castId, voiceRel: result.voiceRel },
        changed: result.changed
      }
    }
  },
  {
    name: 'shot_result_remove',
    description: '批量删除镜头生成结果记录（ids）；删除已采用的视频结果时，若本镜还有未淘汰视频候选会自动采用最新备用候选并同步成片装配；结果文件在保留期后由应用统一清理；不涉及素材库。',
    permission: 'write',
    inputSchema: obj({
      ids: { type: 'array', items: { type: 'integer' }, maxItems: 50 }
    }, ['ids']),
    async run(ctx, args) {
      const ids = Array.isArray(args.ids) ? args.ids.map(Number).filter(id => Number.isInteger(id) && id > 0) : []
      if (!ids.length) throw new Error('没有要删除的结果')
      const result = await shotResultRemoveCommand({
        db: ctx.db,
        settings: ctx.settings,
        projectId: ctx.projectId,
        ids,
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      const fallbackNote = result.adoptedFallbacks.length ? `，已自动采用 ${result.adoptedFallbacks.length} 个备用候选` : ''
      return {
        summary: `已删除 ${result.removed} 个镜头结果${fallbackNote}。`,
        data: { removed: result.removed, outlineIds: result.outlineIds, adoptedFallbacks: result.adoptedFallbacks },
        warnings: result.warnings.length ? result.warnings : undefined,
        changed: result.changed
      }
    }
  },
  {
    name: 'shot_frame_apply',
    description: '人工写回首帧/尾帧：文件复制进项目 frames 目录并更新 firstRel/lastRel，只留在项目里，不进入素材库。正常产线不调用；视频结果登记时 shot_result_add 会自动截取首尾帧，此工具只用于人工改帧、补抽或旧项目回填。',
    permission: 'write',
    inputSchema: obj({
      outlineId: { type: 'integer' },
      slot: { type: 'string', enum: ['first', 'last'] },
      filePath: { type: 'string' }
    }, ['outlineId', 'slot', 'filePath']),
    async run(ctx, args) {
      const outlineId = Number(args.outlineId)
      const file = inputFile(ctx, args.filePath, '帧图片')
      const result = shotFrameApplyCommand({
        db: ctx.db,
        projectId: ctx.projectId,
        outlineId,
        slot: args.slot === 'last' ? 'last' : 'first',
        filePath: file,
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      return {
        summary: `镜头 #${result.outlineId} 已写回${result.slot === 'last' ? '尾帧' : '首帧'}。`,
        data: { outlineId: result.outlineId, slot: result.slot, relPath: result.relPath, absPath: result.absPath },
        changed: result.changed
      }
    }
  },
  {
    name: 'shot_prompt_history',
    description: '读取镜头提示词的历史版本（最新在前，最多 20 条，含 id、提示词与创建时间）和当前提示词。要恢复某一版时把对应 id 传给 shot_prompt_restore。',
    permission: 'read',
    inputSchema: obj({
      outlineId: { type: 'integer' }
    }, ['outlineId']),
    async run(ctx, args) {
      const outlineId = Number(args.outlineId)
      if (!Number.isInteger(outlineId) || outlineId <= 0) throw new Error('缺少镜头 outlineId')
      const bundle = ctx.db.getAiOutlineBundle(ctx.projectId)
      const shot = bundle?.shots.find(item => Number(item.outlineId) === outlineId)
      if (!shot) throw new Error(`镜头 ${outlineId} 不存在`)
      const history = ctx.db.promptHistory(ctx.projectId, outlineId)
      return {
        summary: `镜头 #${outlineId} 有 ${history.length} 个历史版本。`,
        data: { outlineId, currentPrompt: shot.positivePrompt || '', history }
      }
    }
  },
  {
    name: 'shot_prompt_restore',
    description: '把镜头提示词恢复到历史版本：不传 historyId 取上一版，传 historyId 取 shot_prompt_history 返回的指定版本。恢复前会把当前提示词存入历史，恢复后可再恢复回来；没有历史版本时报错。只在需要回退提示词时调用。',
    permission: 'write',
    inputSchema: obj({
      outlineId: { type: 'integer' },
      historyId: { type: 'integer', description: '提示词历史条目 id；省略时取最新一版历史' }
    }, ['outlineId']),
    async run(ctx, args) {
      const outlineId = Number(args.outlineId)
      if (!Number.isInteger(outlineId) || outlineId <= 0) throw new Error('缺少镜头 outlineId')
      const historyId = args.historyId == null ? undefined : Number(args.historyId)
      const bundle = ctx.db.restoreOutlineShotPrompt(ctx.projectId, outlineId, historyId)
      const shot = bundle?.shots.find(item => Number(item.outlineId) === outlineId)
      const label = String(outlineId)
      const state = readStoryboardState(ctx.db, ctx.taskWorkspace || null, ctx.projectId)
      const info = state.shots.find(item => Number(item.outlineId) === outlineId)
      return {
        summary: `镜头「${label}」已恢复${historyId == null ? '上一版' : '所选历史版本'}提示词。`,
        data: {
          outlineId,
          positivePrompt: shot?.positivePrompt || '',
          promptHistoryCount: info?.promptHistoryCount ?? 0,
          promptState: info?.promptState || null,
          history: ctx.db.promptHistory(ctx.projectId, outlineId)
        },
        changed: changeSet([entity('shot', outlineId, label)])
      }
    }
  },
  {
    name: 'shot_prompt_approve',
    description: '把已自检通过的镜头提示词登记为已审读：按当前提示词、台词、项目提示词格式与音频模式写入工作区 prompt-gate.json（auditOk/reviewed=true，来源 agent），用于清除 shot_progress 的 promptState=rewrite / prompt-invalid（改过提示词、切换视频通道或旧审读记录失效后）。只在读完提示词、按镜头提示词规范自检并确认与契约/台词/参考一致后调用，不代替生成审查；支持 outlineId 单镜或 outlineIds 批量；返回每个镜头的最新 promptState。',
    permission: 'write',
    inputSchema: obj({
      outlineId: { type: 'integer' },
      outlineIds: { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: TOOL_LIMITS.outlineShotUpdateMax }
    }),
    async run(ctx, args) {
      const ids = [...new Set([
        ...(Array.isArray(args.outlineIds) ? args.outlineIds.map(Number) : []),
        ...(args.outlineId != null ? [Number(args.outlineId)] : [])
      ].filter(id => Number.isInteger(id) && id > 0))]
      if (!ids.length) throw new Error('缺少镜头：传 outlineId 或 outlineIds')
      const shots: { outlineId: number; shotKey: string; promptState: string | null; workspaceId: string }[] = []
      for (const outlineId of ids) {
        const outcome = approveShotPrompt(ctx.db, ctx.taskWorkspace || null, ctx.projectId, outlineId, 'agent')
        const info = outcome.state.shots.find(item => Number(item.outlineId) === outlineId)
        shots.push({
          outlineId,
          shotKey: info?.shotKey || outcome.shotKey,
          promptState: info?.promptState || null,
          workspaceId: outcome.workspaceId
        })
      }
      return {
        summary: ids.length === 1
          ? `镜头 #${ids[0]} 提示词已登记为已审读${shots[0]?.promptState ? `（${shots[0].promptState}）` : ''}。`
          : `已登记 ${ids.length} 个镜头提示词为已审读。`,
        data: { shots },
        changed: changeSet(shots.map(item => entity('shot', item.outlineId, item.shotKey || String(item.outlineId))))
      }
    }
  },
  {
    name: 'shot_result_add',
    description: '登记镜头结果（video/image）：filePath 或 url 二选一；复制进项目 results/，不入素材库；视频结果记录当前提示词/台词/承接/参考/音色指纹与上一镜尾帧签名（chain/match 承接），后续修改这些要求或上一镜重新采用新尾帧会使该结果在 shot_progress 中判为过期（result-outdated），需重新生成下游受影响链。默认再次登记视频会覆盖该镜旧视频并立即采用：从视频截取首帧和尾帧（尾帧取最后一帧）写回 firstRel/lastRel，按视频实际时长重置该镜成片装配片段并把镜头 durationMs 更新为视频实际时长（原值只是计划节奏），视频带音频流时装配设原生声并抽出原生声 WAV 同步时间线，设为成片工作台当前 take；有台词的原生声镜头用 FFmpeg silencedetect 找实际语音窗口，头尾静音达到阈值时自动设入出点并留 200–250ms 缓冲（承接上一镜的镜头不裁头部、被下一镜承接的镜头不裁尾部，结果见返回 trimmed）；采用后可再用 shot_audit 复查整场节奏与台词密度。抽卡时传 keepExisting=true、adopt=false、同一批共享同一 batchId：只把视频存为候选，不动旧结果、首尾帧、装配与当前 take，由 shot_result_adopt 采用或 shot_result_reject 淘汰；未采用候选自动按保留策略清理。platform 传 media_generate 回执里的 routeName。',
    permission: 'write',
    inputSchema: obj({
      outlineId: { type: 'integer' },
      kind: { type: 'string', enum: ['image', 'video'] },
      filePath: { type: 'string' },
      url: { type: 'string' },
      platform: { type: 'string', description: '实际生成通道名（media_generate 回执的 routeName）；不传则不显示渠道' },
      keepExisting: { type: 'boolean', description: '抽卡候选：保留旧视频与当前 take，只新增一条候选' },
      adopt: { type: 'boolean', description: '是否立即设为该镜当前采用结果；默认 true，抽卡候选传 false' },
      batchId: { type: 'string', description: '同一批抽卡共享的批次标识；keepExisting=true 时建议传入' }
    }, ['outlineId', 'kind']),
    async run(ctx, args) {
      const outlineId = Number(args.outlineId)
      const bundle = ctx.db.getAiOutlineBundle(ctx.projectId)
      const shot = bundle?.shots.find(item => item.outlineId === outlineId)
      if (!shot) throw new Error(`镜头 ${outlineId} 不存在`)
      const kind = args.kind === 'image' ? 'image' : 'video'
      const label = String(outlineId)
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
      if (!data.length) throw new Error('结果文件为空，无法登记')
      const allowed = kind === 'video' ? ['mp4', 'webm', 'mov'] : ['png', 'jpg', 'jpeg', 'webp']
      if (!allowed.includes(ext)) throw new Error(kind === 'video' ? '视频结果只接受 mp4/webm/mov' : '图片结果只接受 png/jpg/webp')
      const keepExisting = kind === 'video' && args.keepExisting === true
      const adopt = kind === 'video' && args.adopt !== false
      const promptHash = shotContentFingerprint(shot, bundle.cast || [], shotUpstreamSignature(bundle, shot))
      const batchId = String(args.batchId || '').trim() || (keepExisting ? `batch-${Date.now()}` : '')
      const replaced = keepExisting
        ? []
        : kind === 'video'
          ? ctx.db.shotResults(ctx.projectId, outlineId).filter((row: any) => String(row.kind) === 'video').map((row: any) => Number(row.id))
          : []
      const relPath = ctx.db.saveShotResultFile(ctx.projectId, data, ext)
      const resultId = ctx.db.addShotResult({
        projectId: ctx.projectId,
        outlineId,
        kind,
        relPath,
        platform: (args.platform ? String(args.platform) : null) as any,
        taskId: null,
        adopted: adopt,
        promptHash: kind === 'video' ? promptHash : '',
        batchId: kind === 'video' ? batchId : ''
      })
      if (kind === 'image') {
        return {
          summary: `镜头「${label}」已登记图片结果。`,
          data: { outlineId, resultId, relPath, bytes: data.length, firstRel: null, lastRel: null, previewUrls: [mediaUrl(path.join(ctx.db.root, relPath))] },
          changed: changeSet([entity('shot', outlineId, label)])
        }
      }
      if (!adopt) {
        // 内容寻址文件可能被新旧结果共用，先新增结果再删除旧结果，避免删除瞬间文件被清理
        if (replaced.length) ctx.db.deleteShotResults(ctx.projectId, replaced)
        let durationMs = 0
        let ffmpegPath = ''
        try { ffmpegPath = await resolveFfmpegPath(ctx.settings) } catch {}
        if (ffmpegPath) {
          try { durationMs = (await probeVideoDurationMs(ffmpegPath, path.join(ctx.db.root, relPath))) || 0 } catch {}
        }
        if (durationMs > 0) ctx.db.updateShotResultMeta(ctx.projectId, resultId, { durationMs })
        const pruned = ctx.db.pruneShotResultCandidates(ctx.projectId, outlineId)
        return {
          summary: `镜头「${label}」已登记候选视频，等待选用。`,
          data: { outlineId, resultId, relPath, bytes: data.length, adopted: false, batchId, ...(durationMs > 0 ? { durationMs } : {}), pruned, previewUrls: [mediaUrl(path.join(ctx.db.root, relPath))] },
          changed: changeSet([entity('shot', outlineId, label)])
        }
      }
      let outcome: Awaited<ReturnType<typeof shotResultAdoptCommand>>
      try {
        outcome = await shotResultAdoptCommand({
          db: ctx.db,
          settings: ctx.settings,
          projectId: ctx.projectId,
          outlineId,
          resultId,
          actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
        })
      } catch (error) {
        try { ctx.db.deleteShotResults(ctx.projectId, [resultId]) } catch {}
        throw error
      }
      // 采用成功后再删除被替换的旧结果；采用失败时新结果回滚、旧结果与文件保留
      if (replaced.length) ctx.db.deleteShotResults(ctx.projectId, replaced)
      if (keepExisting) ctx.db.pruneShotResultCandidates(ctx.projectId, outlineId)
      const firstRel = outcome.firstRel
      const lastRel = outcome.lastRel
      const frameSummary = firstRel && lastRel
        ? '，并自动截取首尾帧'
        : firstRel
          ? '，并自动截取首帧（尾帧抽取失败）'
          : lastRel
            ? '，并自动截取尾帧（首帧抽取失败）'
            : ''
      const trimSummary = outcome.trimmed ? `，并按台词语音窗口自动设入出点 ${outcome.trimmed.inMs}–${outcome.trimmed.outMs}ms` : ''
      return {
        summary: `镜头「${label}」已登记视频结果${frameSummary}${trimSummary}。`,
        data: { outlineId, resultId, relPath, bytes: data.length, durationMs: outcome.durationMs, firstRel, lastRel, trimmed: outcome.trimmed, previewUrls: [mediaUrl(path.join(ctx.db.root, relPath))] },
        warnings: outcome.warnings.length ? outcome.warnings : undefined,
        changed: changeSet([entity('shot', outlineId, label)])
      }
    }
  },
  {
    name: 'shot_result_adopt',
    description: '采用（选用）某个已登记的视频候选作为镜头当前结果：按视频实际时长更新镜头 durationMs 与首尾帧（覆盖原计划时长）、替换成片装配该镜片段、处理原生声并设为当前 take；有台词的原生声镜头按实际语音窗口自动设入出点并裁去头尾静音（承接上一镜不裁头、被下一镜承接不裁尾，返回 trimmed）；其余视频候选保留但不再标记为采用。抽卡后由用户或 Agent 选定候选时调用；采用后可用 shot_audit 复查整场节奏与台词密度。',
    permission: 'write',
    inputSchema: obj({
      resultId: { type: 'integer' },
      outlineId: { type: 'integer', description: '所属镜头；省略时按 resultId 查询' }
    }, ['resultId']),
    async run(ctx, args) {
      const resultId = Number(args.resultId)
      if (!Number.isInteger(resultId) || resultId <= 0) throw new Error('缺少候选 resultId')
      let outlineId = Number(args.outlineId) || 0
      if (!outlineId) {
        const rows = ctx.db.projectShotResultRows(ctx.projectId)
        const row = rows.find((item: any) => Number(item.id) === resultId && String(item.kind) === 'video')
        outlineId = Number(row?.outline_id) || 0
      }
      if (!outlineId) throw new Error(`候选 ${resultId} 不存在`)
      const outcome = await shotResultAdoptCommand({
        db: ctx.db,
        settings: ctx.settings,
        projectId: ctx.projectId,
        outlineId,
        resultId,
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      const { changed, ...data } = outcome
      const label = String(outlineId)
      const trimSummary = outcome.trimmed ? `已按台词语音窗口自动设入出点 ${outcome.trimmed.inMs}–${outcome.trimmed.outMs}ms。` : ''
      return {
        summary: `镜头「${label}」已采用候选视频 #${resultId}。${trimSummary}`,
        data: { ...data, previewUrls: [mediaUrl(path.join(ctx.db.root, outcome.relPath))] },
        warnings: outcome.warnings.length ? outcome.warnings : undefined,
        changed
      }
    }
  },
  {
    name: 'shot_result_reject',
    description: '淘汰视频候选（不再出现在待选列表，不删除记录与文件；已采用候选不能淘汰）。可批量传 ids；rejected=false 可撤销淘汰。',
    permission: 'write',
    inputSchema: obj({
      ids: { type: 'array', items: { type: 'integer' }, maxItems: 50 },
      rejected: { type: 'boolean', description: '默认 true；传 false 恢复候选显示' }
    }, ['ids']),
    async run(ctx, args) {
      const ids = Array.isArray(args.ids) ? args.ids.map(Number).filter(id => Number.isInteger(id) && id > 0) : []
      if (!ids.length) throw new Error('没有要淘汰的候选')
      const rejected = args.rejected !== false
      const result = shotResultRejectCommand({
        db: ctx.db,
        projectId: ctx.projectId,
        ids,
        rejected,
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      return {
        summary: rejected
          ? `已淘汰 ${result.changedCount} 条候选视频${result.changedCount ? '' : '（状态未变化）'}。`
          : `已恢复 ${result.changedCount} 条候选视频${result.changedCount ? '' : '（状态未变化）'}。`,
        data: { changed: result.changedCount, ids: result.ids },
        changed: result.changed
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
    description: '设置个体/道具的音色资产：可同时写基础音色参考音频与造声提示词（voiceSpec.prompt，性别/年龄/效果/口音等选声要求写进提示词）。角色映射到该个体后直接继承图像与音色。文件应已由 Voicebox 或用户生成到工作区；H3 建议 6–15 秒、干净单人、前 6 秒至少 4 秒连续说话。只改音色描述时省略 filePath。',
    permission: 'write',
    inputSchema: obj({
      individualId: { type: 'integer' },
      filePath: { type: 'string' },
      source: { type: 'string', enum: ['voicebox', 'manual', 'generated'] },
      note: { type: 'string' },
      voiceSpec: {
        type: 'object',
        description: '角色音色，只存提示词。',
        properties: {
          prompt: { type: 'string', description: '六层造声提示词：身份（含性别、年龄）、音色、说话习惯、语言规范、起止控制、情绪基调' }
        }
      }
    }, ['individualId']),
    async run(ctx, args) {
      if (!ctx.individuals) throw new Error('个体库未打开')
      const id = Number(args.individualId)
      const person = ctx.individuals.get(id)
      if (!person) throw new Error(`个体 ${id} 不存在`)
      if (!args.filePath && args.voiceSpec == null) throw new Error('音色参考音频与音色描述至少传一项')
      const source = args.source === 'voicebox' || args.source === 'generated' ? args.source : 'manual'
      let record = person
      if (args.filePath) {
        const file = inputFile(ctx, args.filePath, '音色参考音频')
        const next = ctx.individuals.setVoice(id, file, {
          source,
          note: args.note == null ? null : String(args.note),
          spec: (args.voiceSpec || undefined) as any
        })
        if (!next) throw new Error('音色参考音频写入失败')
        record = next
      } else {
        const next = ctx.individuals.setVoiceSpec(id, (args.voiceSpec || null) as any)
        if (!next) throw new Error('音色描述写入失败')
        record = next
      }
      return {
        summary: `个体「${person.name}」的音色资产已更新${record.voice?.durationMs ? `（参考音频 ${(record.voice.durationMs / 1000).toFixed(1)} 秒）` : ''}。`,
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
    description: '读取个体/道具的音色参考音频与音色描述状态；可按个体 ID 过滤。',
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
        voice: person.voice ? { durationMs: person.voice.durationMs, source: person.voice.source, note: person.voice.note } : null,
        voiceSpec: person.voiceSpec || null
      }))
      return {
        summary: `共 ${items.length} 个个体，${items.filter(item => item.voice).length} 个已设置音色参考音频，${items.filter(item => item.voiceSpec).length} 个有音色描述。`,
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
    description: '把当前项目打包成素材包 ZIP：含剧本 script.md、project.json、逐镜 shot.json/dialogue.json/direction.json、首尾帧与关键帧、角色参考图与音色参考音频、原始图片与文本素材（sources/）、shotlist.csv、storyboard.md 与平台流程文件。用于交付与归档；文件写到任务工作区或指定路径。',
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
    description: `只读子 Agent：做调查、检索、审阅，返回证据与结论。写清目标、范围与产物；最多 ${TURN_LIMITS.subagentMaxSteps} 步，不能委派、修改、提问或提交后台任务；并行受运行时上限。`,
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
    description: '回合结束后自动续跑：有下一步且不需用户输入时用；下一步必须在用户本轮要求范围内（等待已提交任务结果并登记等收尾可以，不能自行推进用户未点名的镜头、批次或后续阶段）；待拍板/审批/无下一步不用；delayMs 指定最早开始时间，可等后台任务；受总时长预算限制。目标模式下只采用 delayMs 作为下一轮最早开始时间，由运行时目标续跑负责，不创建独立续跑。',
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
        summary: result.scheduled
          ? (Number(result.goalDelayMs) > 0
            ? `目标模式：下一轮最早在约 ${Math.max(1, Math.round(Number(result.goalDelayMs) / 60000))} 分钟后开始（只生效一次）`
            : `已安排回合结束后继续：${result.reason}`)
          : `未安排续跑：${result.reason}`,
        data: result,
        warnings: result.scheduled ? undefined : [result.reason]
      }
    }
  },
  {
    name: 'goal_extend',
    description: '目标模式专用：给当前目标的推进次数上限加量（1–50 次，需用户审批）。只在剩余次数不足且有明确后续工作时调用；不要为了延长而续。不限次数的目标无需调用。',
    permission: 'write',
    inputSchema: obj({
      turns: { type: 'integer', minimum: 1, maximum: 50 }
    }, ['turns']),
    async run(ctx, args) {
      if (!ctx.extendGoal) throw new Error('当前环境不支持续轮次')
      const result = ctx.extendGoal(Number(args.turns) || 0)
      return {
        summary: `目标推进上限已加到 ${result.maxTurns} 次（已用 ${result.turnsUsed} 次）。`,
        data: result
      }
    }
  },
  {
    name: 'goal_pause',
    description: '目标模式专用：暂停当前目标并停止自动续跑，保留目标与进度供稍后续跑；不打断当前回合。用户要求停止或暂停目标时必须调用，不要只在文字里声称已停止。',
    permission: 'write',
    inputSchema: obj({}),
    async run(ctx) {
      if (!ctx.pauseGoal) throw new Error('当前环境不支持暂停目标')
      const goal = ctx.pauseGoal()
      return {
        summary: goal.status === 'paused' ? '目标已暂停，本轮结束后不再自动续跑；可稍后续跑。' : `目标状态：${goal.status}`,
        data: { goal }
      }
    }
  },
  {
    name: 'goal_cancel',
    description: '目标专用：取消当前目标并永久停止自动续跑，不可续跑；不打断当前回合。用户明确要求取消或放弃目标时使用；只要求停止或暂停时用 goal_pause。',
    permission: 'write',
    inputSchema: obj({}),
    async run(ctx) {
      if (!ctx.cancelGoal) throw new Error('当前环境不支持取消目标')
      const goal = ctx.cancelGoal()
      return {
        summary: '目标已取消，不再自动续跑。',
        data: { goal }
      }
    }
  },
  {
    name: 'artifact_slice',
    description: `分页读大结果：结果超过 ${ARTIFACT_LIMITS.inlineThresholdChars} 字符会变成 artifactId；offset/length 按字符计，返回 total、nextOffset，eof=true 到末尾。`,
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
    name: 'deliverable_note',
    description: '给本轮交付物写用途标注：只标注本轮真实生成或导出的文件，按展示顺序排列；label 用 2–16 字描述这次结果的实际用途（如「带字幕成片」「26 条字幕」「旧版试渲染」），不要写固定档位词，不要复述历史会话。界面按 name 匹配附件并显示 label。',
    permission: 'read',
    inputSchema: obj({
      items: {
        type: 'array',
        minItems: 1,
        maxItems: 20,
        items: obj({
          name: { type: 'string', description: '交付文件名，含扩展名；只写文件名，不写目录' },
          label: { type: 'string', minLength: 2, maxLength: 16, description: '这次结果的具体用途，2–16 字' }
        }, ['name', 'label'])
      }
    }, ['items']),
    async run(_ctx, args) {
      const seen = new Set<string>()
      const items = (Array.isArray(args?.items) ? args.items : []).map((item: any) => {
        const name = String(item?.name || '').trim().split(/[\\/]/).pop() || ''
        const label = String(item?.label || '').trim()
        if (!name) throw new Error('交付物标注缺少文件名')
        if (label.length < 2 || label.length > 16) throw new Error(`交付物「${name}」的标注需 2–16 字`)
        if (seen.has(name.toLowerCase())) throw new Error(`交付物「${name}」重复标注`)
        seen.add(name.toLowerCase())
        return { name, label }
      })
      if (!items.length) throw new Error('至少标注一个交付物')
      return {
        summary: `已标注 ${items.length} 个交付物：${items.map((item: any) => `${item.label}（${item.name}）`).join('、')}。`,
        data: { items }
      }
    }
  },
  {
    name: 'tasks_list',
    description: '读后台任务：运行、排队、未完成、最近结束；串行执行，queued 只是等待，idleSec>120 表示无进展。',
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
      const mineShown = mine.slice(0, 30)
      const warnings = [
        ...(mine.length > mineShown.length ? [`本会话未完成任务共 ${mine.length} 个，仅列出前 ${mineShown.length} 个`] : []),
        ...stale.map(task => `任务 ${task.id}「${task.label}」已 ${Math.round((Date.now() - task.updatedAt) / 1000)} 秒无进展，可能卡住；可用 task_cancel 取消后重试。`)
      ]
      return {
        summary: `运行 ${running.length} 个、排队 ${queued.length} 个；本会话未完成 ${mine.length} 个${mine.length > mineShown.length ? `（仅列前 ${mineShown.length} 个）` : ''}。`,
        data: {
          running: running.map(compactTaskView),
          queued: { count: queued.length, mine: queued.filter(task => task.projectId === ctx.projectId).length },
          mine: mineShown.map(compactTaskView),
          recent: recent.map(compactTaskView),
          note: '队列串行执行：同一时刻只有 1 个任务运行；queued 是等待，不是已开始；运行中 idleSec 过大表示任务长时间没有新进展。'
        },
        warnings: warnings.length ? warnings : undefined
      }
    }
  },
  {
    name: 'task_cancel',
    description: '取消当前会话的后台任务：queuedOnly=true 只取消全部排队中（未开始）任务，不动运行中任务；或传 taskIds 指定任务（运行中会同步取消远端作业）。取消后的任务不再回传结果。',
    permission: 'write',
    inputSchema: obj({
      taskIds: { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 100, description: '要取消的任务 ID（tasks_list 返回的 id）' },
      queuedOnly: { type: 'boolean', description: 'true 时取消本会话全部排队中的任务' }
    }),
    async run(ctx, args) {
      const ids = Array.isArray(args.taskIds)
        ? [...new Set((args.taskIds as unknown[]).map(value => Number(value)).filter(value => Number.isInteger(value) && value > 0))]
        : []
      const queuedOnly = args.queuedOnly === true
      if (queuedOnly && ids.length) throw new Error('taskIds 与 queuedOnly 只能二选一')
      if (!queuedOnly && !ids.length) throw new Error('请传 taskIds，或传 queuedOnly=true 取消本会话排队中的任务')
      const open = getTasks().filter(task => task.projectId === ctx.projectId && task.sessionId === ctx.sessionId && (task.status === 'queued' || task.status === 'running'))
      const skipped: { id: number; label: string; reason: string }[] = []
      let targets: typeof open = []
      if (queuedOnly) {
        targets = open.filter(task => task.status === 'queued')
        for (const task of open.filter(task => task.status === 'running')) skipped.push({ id: task.id, label: task.label, reason: '运行中，未取消（需要时传它的 taskId）' })
      } else {
        for (const id of ids) {
          const task = open.find(item => item.id === id)
          if (!task) {
            skipped.push({ id, label: '', reason: '不存在、已结束或不属于当前会话' })
            continue
          }
          if (task.status !== 'queued' && task.status !== 'running') continue
          targets.push(task)
        }
      }
      const cancelled = targets.filter(task => cancelTask(task.id))
      const cancelledIds = new Set(cancelled.map(task => task.id))
      for (const task of targets) {
        if (!cancelledIds.has(task.id)) skipped.push({ id: task.id, label: task.label, reason: '取消失败或已结束' })
      }
      const remaining = getTasks().filter(task => task.projectId === ctx.projectId && task.sessionId === ctx.sessionId && (task.status === 'queued' || task.status === 'running'))
      const runningSkipped = skipped.filter(item => item.reason.startsWith('运行中')).length
      const summary = queuedOnly
        ? `已取消 ${cancelled.length} 个排队任务${runningSkipped ? `，保留 ${runningSkipped} 个运行中任务` : ''}。`
        : `已请求取消 ${cancelled.length} 个任务${skipped.length ? `，跳过 ${skipped.length} 个` : ''}。`
      return {
        summary,
        data: {
          queuedOnly,
          cancelled: cancelled.map(task => ({ id: task.id, label: task.label, status: task.status, jobRef: task.jobRef })),
          skipped,
          remaining: remaining.map(compactTaskView)
        },
        warnings: skipped.length ? skipped.map(item => `任务 ${item.id}${item.label ? `「${item.label}」` : ''}：${item.reason}`) : undefined
      }
    }
  },
  {
    name: 'mcp_search',
    description: '搜 MCP 服务器与工具：按名称或关键词只返回命中的服务器，默认给工具名、权限与描述首句；需要参数 schema 时传 includeSchema=true，按 serverId 或 tool 精确定位。permission=unknown 只是未标注。',
    permission: 'read',
    inputSchema: obj({
      query: { type: 'string', description: '可选关键词，匹配服务器名、工具名或描述' },
      serverId: { type: 'string', description: '可选：只查这个服务器，传 ID 或名称' },
      tool: { type: 'string', description: '可选：只取这个工具名的完整条目' },
      includeSchema: { type: 'boolean', description: '是否返回 inputSchema；默认只给工具名与描述首句' }
    }),
    async run(ctx, args) {
      requireCapabilities(ctx)
      const data = await ctx.capabilities.search(String(args?.query || ''), {
        serverId: typeof args?.serverId === 'string' ? args.serverId : undefined,
        tool: typeof args?.tool === 'string' ? args.tool : undefined,
        includeSchema: args?.includeSchema === true
      }) as any
      const servers = Array.isArray(data.servers) ? data.servers : []
      const failed = servers.filter((server: any) => server.error).map((server: any) => `${server.name}：${String(server.error).replace(/\s+/g, ' ').slice(0, 180)}`)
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
      requireCapabilities(ctx)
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
      requireCapabilities(ctx)
      const serverRef = String(args.serverId)
      const toolName = String(args.tool)
      const rawArguments = (args.arguments || {}) as Record<string, unknown>
      const serverConfig = ctx.capabilities.list().mcpServers.find(item => item.id === serverRef || item.name.toLowerCase() === serverRef.toLowerCase())
      const serverId = serverConfig?.id || serverRef
      const mediaChannel = (ctx.settings.mediaChannels || []).find(channel =>
        channel.transport === 'mcp'
        && channel.mcpServerId === serverId
        && Object.values(channel.tools || {}).includes(toolName))
      if (mediaChannel && (ctx as any).internalMediaCall !== true) {
        throw new Error(`工具「${toolName}」是「${mediaChannel.name}」的媒体生成工具，必须通过 media_generate 调用；不要直连 MCP 生成工具。`)
      }
      if (toolName === 'freevideo_generate' && !hasFreeVideoMedia(rawArguments.media)) {
        const prompt = rawArguments.prompt
        const continuation = rawArguments.refine_from != null || rawArguments.continue_from != null
          || (prompt != null && typeof prompt === 'object' && !Array.isArray(prompt))
        if (!continuation) {
          throw new Error('FreeVideo 视频缺少首帧、尾帧或参考图/音，提交会变成纯文本 t2va；已拒绝。请先传 media.first / media.last / media.references，或改用 freevideo_generate_image。')
        }
      }
      const preparedArguments = { ...rawArguments }
      imageReferenceLegend(ctx, toolName, preparedArguments)
      const callArguments = stageFreeVideoArguments(ctx, serverRef, toolName, preparedArguments)
      const asyncFreeVideo = isFreeVideoServer(ctx, serverRef) && /^freevideo_(generate|generate_image)$/.test(toolName)
      const result = await ctx.capabilities.callMcp(serverRef, toolName, callArguments, {
        projectId: ctx.projectId,
        turnId: ctx.turnId,
        autonomy: ctx.settings.agent?.autonomy
      })
      if (asyncFreeVideo) {
        const job = unwrapFreeVideoJob(result.data)
        const jobId = String(job?.id || '')
        const jobStatus = String(job?.status || '')
        const jobError = freeVideoJobError(job)
        const submittedTask = String(job?.spec?.task || '')
        if (toolName === 'freevideo_generate' && submittedTask === 't2va' && hasFreeVideoMedia(callArguments.media)) {
          if (jobId) {
            await ctx.capabilities.callMcp(serverRef, 'freevideo_cancel', { id: jobId }, {
              projectId: ctx.projectId,
              turnId: ctx.turnId,
              autonomy: ctx.settings.agent?.autonomy
            }).catch(() => {})
          }
          throw new Error(`FreeVideo 未识别首帧或参考图，任务 ${jobId || '（未返回任务号）'} 被降级为纯文本 t2va，已取消；请检查 media 路径是否存在。`)
        }
        if (jobId && /^cancelled$/i.test(jobStatus)) {
          throw new Error(`FreeVideo 任务 ${jobId} ${jobStatus}${jobError ? `：${jobError}` : ''}`)
        }
        if (result.isError && !jobId) {
          throw new Error(String(result.text || '').trim() || 'FreeVideo 返回错误，但没有任务 ID')
        }
        if (ctx.background && /^j[0-9a-f]{12}$/.test(jobId) && !/^succeeded$/i.test(jobStatus)) {
          const kindLabel = toolName === 'freevideo_generate_image' ? '图片生成' : '视频生成'
          const shotId = ctx.mediaTaskShotId == null ? null : Number(ctx.mediaTaskShotId)
          let shotLabel = ''
          if (shotId != null && ctx.projectId) {
            try {
              const bundle = ctx.db.getAiOutlineBundle(ctx.projectId)
              if (bundle) shotLabel = shotDisplayNumbers(bundle.nodes, bundle.shots).get(shotId)?.label || ''
            } catch {}
          }
          const label = shotLabel ? `${kindLabel} · ${shotLabel}` : kindLabel
          const capability = ctx.capabilities
          const taskId = ctx.background.submit({
            label,
            detail: mediaJobStatusLabel(job?.status || 'running'),
            shotId,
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
              const settled = await watchFreeVideoJob(capability, serverRef, jobId, worker, {
                initial: job,
                context: { projectId: ctx.projectId, turnId: ctx.turnId, autonomy: ctx.settings.agent?.autonomy }
              })
              const media = await materializeMcpMedia(ctx, serverRef, settled)
              return { job: settled, media: media.files, warnings: media.warnings }
            },
            resultText: result => {
              const settled = (result as any)?.job || result
              const files = Array.isArray((result as any)?.media) ? (result as any).media : []
              const warnings = Array.isArray((result as any)?.warnings) ? (result as any).warnings : []
              return freeVideoJobResultText(settled, label, files, warnings)
            }
          })
          return {
            summary: `已转入后台任务「${label}」（任务 ${taskId}）；完成后会自动把结果送回对话，不需要再轮询。`,
            data: { taskId, jobId, status: job?.status || 'running' }
          }
        }
        if (jobId && /^(failed|interrupted)$/i.test(jobStatus)) {
          throw new Error(`FreeVideo 任务 ${jobId} ${jobStatus}${jobError ? `：${jobError}` : ''}`)
        }
      }
      if (result.isError) throw new Error(String(result.text || '').trim() || 'MCP 调用失败')
      const listing = isFreeVideoServer(ctx, serverRef) && FREEVIDEO_LISTING_TOOLS.has(toolName)
      // 列表类工具只查状态，不把历史媒体再复制一遍到工作区
      const media = listing ? { files: [], warnings: [] } : await materializeMcpMedia(ctx, serverRef, result.data)
      const compacted = toolName === 'freevideo_jobs' ? compactFreeVideoJobs(result.data) : result.data
      const payload = compacted && typeof compacted === 'object' && !Array.isArray(compacted)
        ? { ...(compacted as Record<string, unknown>), ...(media.files.length ? { _materials: media.files } : {}) }
        : { value: compacted, ...(media.files.length ? { _materials: media.files } : {}) }
      return {
        summary: toolName === 'freevideo_jobs'
          ? `已调用 ${serverRef}.${args.tool}：${freeVideoJobsSummary(compacted)}。`
          : `已调用 ${serverRef}.${args.tool}${media.files.length ? `，已落地 ${media.files.length} 个媒体文件到工作区` : ''}。`,
        data: { text: result.text, data: payload },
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
      requireCapabilities(ctx)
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
    description: '加载一个已启用的 Skill 完整说明与资源清单；清单只列本技能目录（最多 500 个文件、4 层目录，超限时 resourcesTruncated=true），引用其它技能要另行加载；脚本参数不在这里，用 skill_scripts 查。',
    permission: 'read',
    inputSchema: obj({ name: { type: 'string' } }, ['name']),
    async run(ctx, args) {
      requireCapabilities(ctx)
      const skill = ctx.capabilities.loadSkill(String(args.name))
      return { summary: `已加载技能：${skill.config.name}。`, data: skill }
    }
  },
  {
    name: 'skill_scripts',
    description: '只读技能脚本契约：不传 script 返回脚本清单（id/name/entry/input/output），传 script（id、名称或 entry）只返回该脚本的完整描述与 input/output。运行脚本前用它填参数，不加载整份技能，也不读 .mjs 源码。',
    permission: 'read',
    inputSchema: obj({
      name: { type: 'string', description: '技能中文名（如 视频制作流水线）、slug（如 production-pipeline）或技能 id' },
      script: { type: 'string', description: '可选：脚本 id、名称或 entry，如 plan-lint 或 scripts/plan-lint.mjs' }
    }, ['name']),
    async run(ctx, args) {
      requireCapabilities(ctx)
      const result = ctx.capabilities.skillScripts(String(args.name), args.script ? String(args.script) : undefined)
      const one = args.script ? result.scripts[0] : null
      return {
        summary: one
          ? `已读取脚本「${one.name || one.id}」的入参与返回契约。`
          : `技能「${result.skill}」有 ${result.scripts.length} 个脚本；传 script 查看单个脚本的完整契约。`,
        data: result
      }
    }
  },
  {
    name: 'skill_read',
    description: '读取 Skill 目录内的参考资源；路径必须位于该技能目录内，不能跨技能读文件，超限直接报错。',
    permission: 'read',
    inputSchema: obj({ name: { type: 'string' }, path: { type: 'string' } }, ['name', 'path']),
    async run(ctx, args) {
      requireCapabilities(ctx)
      const text = ctx.capabilities.readSkill(String(args.name), String(args.path))
      return { summary: `已读取技能资源：${args.path}。`, data: { text } }
    }
  },
  {
    name: 'individual_search',
    description: '搜索当前素材库的个体/道具，返回名称、类型、状态、描述与外观特征；只读；单次最多返回 30 条，超出时返回总数与提示，可用关键词或类型缩小范围。',
    permission: 'read',
    inputSchema: obj({
      keyword: { type: 'string' },
      entityType: { type: 'string', enum: ['person', 'animal', 'virtual', 'mascot', 'prop', 'other'] }
    }),
    async run(ctx, args) {
      const keyword = String(args?.keyword || '').trim().toLowerCase()
      const entityType = typeof args?.entityType === 'string' ? args.entityType : ''
      const matched = (ctx.individuals?.list() || []).filter(item => {
        if (entityType && item.entityType !== entityType) return false
        if (!keyword) return true
        return [item.name, item.alias, item.description, ...item.traits.map(t => t.key + t.value)].join(' ').toLowerCase().includes(keyword)
      })
      const rows = matched.slice(0, TOOL_LIMITS.searchRowsMax)
      return {
        summary: `找到 ${matched.length} 个个体/道具${matched.length > rows.length ? `，仅返回前 ${rows.length} 个` : ''}。`,
        data: rows.map(item => ({
          id: item.id, name: item.name, alias: item.alias, entityType: item.entityType,
          status: item.status, description: item.description, traits: item.traits,
          refs: item.refs.length, views: item.views.map(view => view.kind),
          voice: item.voice ? { durationMs: item.voice.durationMs, source: item.voice.source } : null
        })),
        warnings: matched.length > rows.length ? [`共匹配 ${matched.length} 个，只返回前 ${rows.length} 个；请用 keyword 或 entityType 缩小范围`] : undefined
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
    description: '读网页正文：只允许 http/https，不访问本机/内网，不执行 JS、不带登录态；默认 6000 字，可用 maxChars 调整。',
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
      const names: string[] = [...new Set<string>((Array.isArray(args?.names) ? args.names : []).map((name: unknown) => String(name || '').trim()).filter(Boolean))].slice(0, 20)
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
    description: '运行技能已登记脚本：skill 传技能中文名、slug 或技能 id，script 传 manifest 的 id、名称或 entry；参数 JSON 从 stdin 传入；cwd 是工作区 out/，参数里的相对路径从 out/ 算，不要带 out/ 前缀。入参与返回用 skill_scripts 查；缺参数时按契约补，不要读脚本源码猜。',
    permission: 'write',
    inputSchema: obj({
      skill: { type: 'string', description: '已加载技能的中文名、slug 或技能 id，例如 视频制作流水线（slug production-pipeline）；按技能正文写的技能名填写' },
      script: { type: 'string', description: '技能 manifest 里的脚本 id、名称或 entry，例如 plan-lint 或 scripts/plan-lint.mjs' },
      args: { type: 'object', description: '传给脚本的 JSON 参数；文件路径从当前任务工作区的 out/ 目录计算' }
    }, ['skill', 'script']),
    async run(ctx, args) {
      requireCapabilities(ctx)
      const cwd = ctx.taskWorkspace ? ctx.taskWorkspace.scriptDir(ctx.sessionId, ctx.projectId) : undefined
      let ffmpegPath = ''
      try {
        ffmpegPath = await resolveFfmpegPath(ctx.settings)
      } catch {}
      const env = ffmpegPath ? { FFMPEG_PATH: ffmpegPath } : undefined
      const result = await ctx.capabilities.runSkillScript(
        String(args.skill),
        String(args.script),
        args.args && typeof args.args === 'object' ? args.args : {},
        ctx.signal,
        { projectId: ctx.projectId, turnId: ctx.turnId, cwd, env }
      )
      return {
        summary: `已运行技能脚本：${result.skill} / ${result.script}。`,
        data: { stdout: result.stdout.slice(0, TOOL_LIMITS.stdoutChars), stderr: result.stderr.slice(0, TOOL_LIMITS.stderrChars), code: result.code }
      }
    }
  },
  {
    name: 'platform_list',
    description: '查看厂商账号与平台接入状态、连接方式、已启用 MCP 工具；媒体生成、原生带声与音色参考能力以 media_route_list 的通道 capabilities 为准。',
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
    description: '通过已启用平台适配器提交生成任务。kind=video 出视频，kind=image 出图，kind=audio 合成语音（prompt 即台词文本）。分辨率只传 720P / 1080P（短边），画幅单独传 aspectRatio；宽高由平台按两者推导，不要传 MP 或像素量档位。可指定 shotId，用当前镜头的剧本提示词、角色参考图、场景背景图与项目平台；视频优先：默认不再自动带当前镜头首尾帧，生成的视频结果登记后会自动截取首尾帧。绑定 shotId 的视频强制带场景定场图与出场角色的可用参考图（至少一张即可），缺任一项直接拒绝，不允许纯文本或只带单类参考。也可传素材 ID、工作区相对路径或公网 URL。百炼 API 通道会把本地图片和参考音频编码成内联数据，不需要公网 URL 或中转脚本；其他 API 通道暂只接受公网 URL。百炼视频默认 happywan，首尾帧控制与参考生视频模式互斥；参考视频不默认启用，仅显式传 referenceVideoUrls 才发送；参考音频用 referenceAudioCastIds（项目角色音色参考音频）或 referenceAudioUrls，只作音色与声音风格参考，台词内容必须写进 prompt；HappyWan 默认生成原生音频；视频优先默认不预生成首尾帧；带 shotId 且未显式给首帧时按 continuity 与通道能力承接（chain 首跳可把上一镜尾帧作首帧，连续接龙第二跳起或通道 referenceAudioWithFrames=false 且带音色参考时降为参考图并提示改用合并镜头、关键帧或原生续写；match 作空间参考，cut 新开）；只有显式传 includeShotFrames=true 才带当前镜头已有首尾帧。参考素材可用 references 结构化传入（图片/视频/音频/关键帧，带 role 与 target），音色参考用 audio 引用或 referenceAudioCastIds；程序只校验标签与参考顺序，不自动追加说话人限制或音色映射。续写用 continueFromJobId（FreeVideo 仅同镜头长镜，且不能再带首尾中帧），中途关键帧用 middleFrames（需首尾帧同给）。参考音频与首尾帧能否同用以通道 capabilities.referenceAudioWithFrames 为准（false 如百炼 HappyWan 不可，true 如 FreeVideo 可）：false 时原生带声且要锁角色音色改用参考图、不传 firstFramePath/lastFramePath；true 时可同时传参考音频与首尾帧。提交属于付费敏感动作。同一视图下的多个角色/道具用 batch 一次提交，内部最多并发 3 个；给角色补参考图时按视图逐张生成提交。',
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
      seconds: { type: 'number', description: '时长别名，等价 duration' },
      resolution: { type: 'string', enum: AI_RESOLUTION_OPTIONS.map(item => item.value) },
      aspectRatio: { type: 'string', enum: [...AI_ASPECT_RATIOS] },
      aspect: { type: 'string', enum: [...AI_ASPECT_RATIOS], description: '画幅别名，等价 aspectRatio' },
      voice: { type: 'string' },
      format: { type: 'string' },
      sampleRate: { type: 'number' },
      firstFrameAssetId: { type: ['integer', 'null'] },
      lastFrameAssetId: { type: ['integer', 'null'] },
      referenceAssetIds: { type: 'array', items: { type: 'integer' } },
      firstFramePath: { type: 'string', description: '工作区或项目文件相对路径，如 out/platform/bailian/task-1.png' },
      lastFramePath: { type: 'string', description: '工作区或项目文件相对路径' },
      referencePaths: { type: 'array', items: { type: 'string' }, maxItems: 50, description: '参考图的工作区或项目文件相对路径，按顺序传入' },
      media: { type: 'object', additionalProperties: true, description: '中性媒体参数：first/last/references；会转成 firstFramePath/lastFramePath/referencePaths' },
      firstFrameUrl: { type: 'string' },
      lastFrameUrl: { type: 'string' },
      referenceUrls: { type: 'array', items: { type: 'string' } },
      referenceVideoUrls: { type: 'array', items: { type: 'string' } },
      referenceAudioUrls: { type: 'array', items: { type: 'string' } },
      referenceAudioCastIds: { type: 'array', items: { type: 'string' } },
      referenceVideoPaths: { type: 'array', items: { type: 'string' }, description: '本地参考视频路径（用于支持视频参考的通道，如即梦 Seedance CLI）' },
      middleFrames: { type: 'array', description: '中途关键帧：每项 {path|url, atSec}；需要首尾帧同给，按时间点约束动作路径', items: obj({ path: { type: 'string' }, url: { type: 'string' }, atSec: { type: 'number' } }, ['atSec']) },
      continueFromJobId: { type: 'string', description: '原生续写：FreeVideo 传上一任务 ID（continue_from）；只能配合参考素材，不能再带首/尾/中帧' },
      firstFrameReference: { type: 'boolean', description: '续写时每段回看全片首帧以减缓漂移（FreeVideo first_frame_reference）' },
      references: {
        type: 'array',
        description: '结构化参考素材：kind=image/video/audio/keyframe；role=identity/scene/prop/style/voice/motion/camera/rhythm/continuity/reference；target 为目标角色 castId 或名称；音色参考 audio 传 target（可自动取角色音色）或 path/url',
        items: obj({
          kind: { type: 'string', enum: ['image', 'video', 'audio', 'keyframe'] },
          role: { type: 'string', description: 'identity/scene/prop/style/voice/motion/camera/rhythm/continuity/reference' },
          target: { type: 'string', description: '项目角色 castId 或角色名，决定它对应提示词里的哪个语义标签；不写时按 name 当图名' },
          name: { type: 'string' },
          path: { type: 'string' },
          url: { type: 'string' },
          assetId: { type: 'integer' },
          view: { type: 'string', description: 'head/front/side/back；同角色多视图时写入图例区分，如 角色名 (head view)' },
          atMs: { type: 'integer' },
          frame: { type: 'string', enum: ['first', 'last', 'middle'] },
          use: { type: 'string', enum: ['reference', 'original'] },
          tag: { type: 'string' }
        }, ['kind'])
      },
      includeShotFrames: { type: 'boolean', description: '视频默认 false：直接按剧本和参考图生成，首尾帧从结果视频自动截取；只有显式 true 才带当前镜头已有首尾帧。图片仍默认 true。' },
      batch: {
        type: 'array',
        maxItems: PLATFORM_LIMITS.submitBatchMax,
        description: '批量提交独立任务；同一视图下的多个角色/道具一次提交，给角色补参考图时逐张调用。每项继承顶层 kind 与未覆盖参数。',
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
      const outDirArg = typeof args.outDir === 'string' && args.outDir ? args.outDir : undefined
      const outPrefix = outDirArg ? workspaceRelativePath(ctx, outDirArg) || undefined : undefined
      const batch = Array.isArray(args.batch) ? args.batch : []
      if (batch.length) {
        if (batch.length > PLATFORM_LIMITS.submitBatchMax) throw new Error(`批量提交最多 ${PLATFORM_LIMITS.submitBatchMax} 个任务`)
        if (!args.kind) throw new Error('批量提交需显式指定 kind（image / video / audio）')
        if (shotId) throw new Error('批量提交不能绑定单个镜头；请在每项里传首尾帧或参考图')
        const kindLabel = kind === 'image' ? '图片' : kind === 'audio' ? '语音' : '视频'
        const settled = await mapLimit(batch, PLATFORM_LIMITS.submitConcurrency, async (item: any, index: number) => {
          const prompt = String(item?.prompt || '').trim()
          if (!prompt) throw new Error(`第 ${index + 1} 个任务提示词为空`)
          const itemOutDir = outDirArg ? path.join(outDirArg, String(index + 1)) : undefined
          if (itemOutDir) fs.mkdirSync(itemOutDir, { recursive: true })
          const itemPrefix = itemOutDir ? workspaceRelativePath(ctx, itemOutDir) || undefined : undefined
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
            referenceUrls: Array.isArray(item?.referenceUrls) ? item.referenceUrls.map(String).filter(Boolean) : undefined,
            outDir: itemOutDir
          }, { projectId: ctx.projectId, turnId: ctx.turnId })
          const media = await downloadPlatformMedia(ctx, result, kind, itemPrefix)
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
      const rawPrompt = String(args.prompt || args.text || (kind === 'audio' ? '' : shot?.positivePrompt) || '').trim()
      if (!rawPrompt) throw new Error(kind === 'audio' ? '台词文本为空' : '提示词为空')
      const relPath = (rel: string | null | undefined) => rel ? path.join(ctx.db.root, rel) : undefined
      const sourceAsset = shot?.sourceAssetId && project ? project.assets.find(asset => asset.assetId === shot.sourceAssetId) : null
      const sourceImagePath = sourceAsset?.kind === 'image' ? ctx.db.assetAbsPath(sourceAsset.assetId) || undefined : undefined
      const includeShotFrames = kind === 'video'
        ? args.includeShotFrames === true
        : args.includeShotFrames !== false
      const scriptedMedia = mediaInputPaths(ctx, args)
      const structured = resolveStructuredMediaArgs(ctx, args, project)
      const middleFrames = [...structured.middleFrames, ...scriptedMedia.middleFrames]
      const explicitFirst = args.firstFramePath ? inputFile(ctx, args.firstFramePath, '首帧图') : (scriptedMedia.first || structured.first)
      const explicitLast = args.lastFramePath ? inputFile(ctx, args.lastFramePath, '尾帧图') : (scriptedMedia.last || structured.last)
      if (explicitFirst && args.firstFrameAssetId != null) throw new Error('首帧图和首帧素材 ID 只能传一种')
      if (explicitLast && args.lastFrameAssetId != null) throw new Error('尾帧图和尾帧素材 ID 只能传一种')
      const explicitAudio = structured.audioPaths.length > 0 || structured.audioUrls.length > 0 || (Array.isArray(args.referenceAudioUrls) && args.referenceAudioUrls.length > 0)
      const castAudio = resolveReferenceAudioCastBindings(ctx, project, args, { shot, allowAuto: kind === 'video' && !explicitAudio })
      const hasReferenceAudio = castAudio.paths.length > 0 || explicitAudio
      const autoStart = kind === 'video' && shot && project
        ? resolveAutoContinuityStart(ctx, project, shot, args, {
            explicitFirst: explicitFirst || structured.first,
            scriptedMedia: { ...scriptedMedia, references: [...scriptedMedia.references, ...structured.imagePaths] },
            hasReferenceAudio,
            referenceAudioWithFrames: mediaChannelCapabilities({ vendor: platform }).referenceAudioWithFrames === true
          })
        : { first: '', reference: '', note: '' }
      let firstFramePath = explicitFirst || (args.firstFrameAssetId != null ? ctx.db.assetAbsPath(Number(args.firstFrameAssetId)) || undefined : (autoStart.first || (includeShotFrames ? (relPath(shot?.firstRel) || sourceImagePath) : undefined)))
      let lastFramePath = explicitLast || (args.lastFrameAssetId != null ? ctx.db.assetAbsPath(Number(args.lastFrameAssetId)) || undefined : (includeShotFrames ? relPath(shot?.lastRel) : undefined))
      const explicitRefs = [
        ...scriptedMedia.references,
        ...structured.imagePaths,
        ...(Array.isArray(args.referenceAssetIds)
          ? args.referenceAssetIds.map(id => ctx.db.assetAbsPath(Number(id))).filter((value): value is string => !!value)
          : []),
        ...(Array.isArray(args.referencePaths) ? args.referencePaths.map(item => inputFile(ctx, item, '参考图')) : [])
      ]
      if (autoStart.reference) explicitRefs.push(autoStart.reference)
      const castRefs = (kind === 'image' || kind === 'video') && shot && project && args.includeCastRefs !== false && !structured.imagePaths.length
        ? shotCastRefPaths(ctx, project, shot)
        : []
      const mergedRefs = [...new Set([...(kind === 'video' ? castRefs : explicitRefs), ...(kind === 'video' ? explicitRefs : castRefs)])]
      const maxRefs = kind === 'video' ? 12 : 8
      const inputWarnings: string[] = autoStart.note ? [autoStart.note] : []
      if (mergedRefs.length > maxRefs) {
        inputWarnings.push(`参考图共 ${mergedRefs.length} 张，超过该通道 ${maxRefs} 张上限，已按顺序保留前 ${maxRefs} 张（场景 > 主要角色 > 次要角色 > 道具）`)
      }
      const referencePaths = mergedRefs.slice(0, maxRefs)
      if (kind === 'video' && shot && project) assertShotVideoReferences(ctx, project, shot)
      const scriptedAudioRefs = scriptedMedia.structuredReferences.filter(item => item.kind === 'audio')
      const scriptedVideoRefs = scriptedMedia.structuredReferences.filter(item => item.kind === 'video')
      const scriptedAudioBindings: MediaVoiceBinding[] = scriptedAudioRefs
        .filter(item => (item.path || item.url) && (item.name || item.target))
        .map(item => ({
          ...(item.target ? { castId: item.target } : {}),
          name: String(item.name || item.target),
          ...(item.path ? { path: item.path } : {}),
          ...(item.url ? { url: item.url } : {})
        }))
      const referenceVideoPaths = [...new Set([...structured.videoPaths, ...scriptedVideoRefs.map(item => item.path || '').filter(Boolean)])]
      const referenceVideoUrls = [...new Set([
        ...(Array.isArray(args.referenceVideoUrls) ? args.referenceVideoUrls.map(String).filter(Boolean) : []),
        ...structured.videoUrls,
        ...scriptedVideoRefs.map(item => item.url || '').filter(Boolean)
      ])]
      const referenceAudioUrls = [...new Set([
        ...(Array.isArray(args.referenceAudioUrls) ? args.referenceAudioUrls.map(String).filter(Boolean) : []),
        ...structured.audioUrls,
        ...scriptedAudioRefs.map(item => item.url || '').filter(Boolean)
      ])]
      const hasRefMedia = (Array.isArray(args.referenceUrls) && args.referenceUrls.length > 0)
        || referenceVideoUrls.length > 0
        || referenceAudioUrls.length > 0
        || castAudio.paths.length > 0
        || referencePaths.length > 0
      if (platform === 'bailian' && kind === 'video' && hasRefMedia && (firstFramePath || lastFramePath)) {
        firstFramePath = undefined
        lastFramePath = undefined
        inputWarnings.push('百炼参考生视频不能同时使用首尾帧和角色/背景参考图；已保留角色与背景参考图，按新镜头生成')
      }
      const referenceAudioPaths = [...new Set([...castAudio.paths, ...structured.audioPaths, ...scriptedAudioRefs.map(item => item.path || '').filter(Boolean)])]
      const structuredRefs = mergeStructuredReferences(structured.references, scriptedMedia.structuredReferences, referencePaths)
      const voiceBindings = alignVoiceBindings([...castAudio.bindings, ...structured.voiceBindings, ...scriptedAudioBindings], {
        referenceAudioPaths,
        referenceAudioUrls,
        references: structuredRefs
      })
      let prompt = rawPrompt
      if (kind === 'video') {
        const profile = normalizeVideoPromptProfile(project?.project.videoPromptProfile) || 'generic'
        const refInfos = promptReferenceInfos(ctx, project, shot, referencePaths, structuredRefs)
        const audioMode = 'native' as const
        const adapted = isBusinessVideoPrompt(rawPrompt)
          ? adaptBusinessVideoPrompt(rawPrompt, {
              profile,
              audioMode,
              cast: project?.cast || [],
              dialogueLines: shot?.dialogueLines || [],
              refs: refInfos,
              audioBindings: voiceBindings,
              tagSyntax: videoTagSyntaxForProfile(profile),
              startIndex: 1 + (firstFramePath ? 1 : 0) + (lastFramePath ? 1 : 0)
            })
          : resolveVideoTagAdapterPrompt(rawPrompt, {
              refs: refInfos,
              audioBindings: voiceBindings,
              tagSyntax: videoTagSyntaxForProfile(profile),
              startIndex: 1 + (firstFramePath ? 1 : 0) + (lastFramePath ? 1 : 0)
            })
        if (adapted.errors.length) throw new Error(`提示词引用标签适配失败：${adapted.errors.join('；')}`)
        prompt = adapted.prompt
        if (adapted.warnings.length) inputWarnings.push(...adapted.warnings)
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
        referenceVideoPaths: referenceVideoPaths.length ? referenceVideoPaths : undefined,
        middleFrames: middleFrames.length ? middleFrames : undefined,
        continueFromJobId: args.continueFromJobId ? String(args.continueFromJobId) : undefined,
        firstFrameReference: args.firstFrameReference === true ? true : undefined,
        references: structuredRefs.length ? structuredRefs : undefined,
        voiceBindings: voiceBindings.length ? voiceBindings : undefined,
        firstFrameUrl: args.firstFrameUrl ? String(args.firstFrameUrl) : structured.firstUrl,
        lastFrameUrl: args.lastFrameUrl ? String(args.lastFrameUrl) : structured.lastUrl,
        referenceUrls: Array.isArray(args.referenceUrls) ? args.referenceUrls.map(String).filter(Boolean) : undefined,
        referenceVideoUrls: referenceVideoUrls.length ? referenceVideoUrls : undefined,
        referenceAudioUrls: referenceAudioUrls.length ? referenceAudioUrls : undefined,
        outDir: outDirArg
      }, { projectId: ctx.projectId, turnId: ctx.turnId, outlineId: shotId || undefined })
      const media = await downloadPlatformMedia(ctx, result, kind, outPrefix)
      if (media.paths.length) result.paths = [...new Set([...(result.paths || []), ...media.paths])]
      if (media.previewUrls.length) result.previewUrls = media.previewUrls
      if (media.previewSizes.length) result.previewSizes = media.previewSizes
      const kindLabel = kind === 'image' ? '图片' : kind === 'audio' ? '语音' : '视频'
      const warnings = [...inputWarnings, ...media.warnings]
      const submittedModel = String(args.model || (platform === 'bailian' && kind === 'video' ? 'happywan' : ''))
      const speakingRoles = shot
        ? (Array.isArray(shot.dialogueLines) ? shot.dialogueLines : [])
          .map(line => (project?.cast || []).find((role: any) => String(role.id) === String(line?.castId || '')))
          .filter(Boolean)
        : []
      const onlyGroupSpeakers = Boolean(shot) && speakingRoles.length > 0 && speakingRoles.every((role: any) => isGroupCastRole(role))
      if (platform === 'bailian' && kind === 'video' && /^happywan(?:-|$)/i.test(submittedModel)
        && !onlyGroupSpeakers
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
      taskId: { type: 'string' },
      outDir: { type: 'string' }
    }, ['platform', 'taskId']),
    async run(ctx, args) {
      if (!ctx.platforms) throw new Error('平台接入未就绪')
      const result = await ctx.platforms.status(String(args.platform) as any, String(args.taskId), { projectId: ctx.projectId, turnId: ctx.turnId })
      const record = ctx.platforms.task(String(args.platform) as any, String(args.taskId))
      const outPrefix = typeof args.outDir === 'string' && args.outDir ? workspaceRelativePath(ctx, String(args.outDir)) || undefined : undefined
      const media = await downloadPlatformMedia(ctx, result, record?.kind, outPrefix)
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
  {
    name: 'media_route_list',
    description: '查看图片、视频、语音三类媒体通道：本项目所选/自动状态、三态（state=ready 已就绪 / loadable 配置完整、生成时自动加载 / broken 配置或启动失败）、来源、默认通道，以及每条通道的 capabilities（nativeAudio、nativeAudioModels、referenceAudio、referenceAudioWithFrames、referenceKinds、maxReferences、tagSyntax、voiceBinding、keyframes、continuation）；同时返回项目制作配置（chatModelId、chatModelName、imageRouteId、videoRouteId、audioRouteId、推导后的 videoPromptProfile 与是否就绪）与可用对话模型 chatModels（id、name、api）。对话模型在对话输入区切换，通道在制片工作台顶栏通道菜单选择（视频通道必须为具体通道且支持原生带声，生图/配音可自动跟随全局默认）；项目只支持视频原生声，不提供声音模式切换；生成媒体、写参考标签或判断音色/关键帧/续写能力前先用它。tagSyntax 给出该通道的图片/视频/音频引用标签格式（如 <Picture {n}>、@Image{n} 或 null 表示结构化素材）；voiceBinding=subject/tag/none 表示音色能否结构化绑定给主体；keyframes 与 continuation 决定动作控制方式。写分镜提示词前确认项目 videoRouteId 已选定且推导的 videoPromptProfile 与目标通道一致；只有 broken 才需要先报告或请用户处理，loadable 可直接继续生成（生成时会自动加载）；未选定、配置不完整或通道不可用时先如实报告，不要靠猜平台或模型，也不要用 platform_list 判断媒体能力。',
    permission: 'read',
    inputSchema: obj({
      kind: { type: 'string', enum: ['image', 'video', 'audio'], description: '只列某一类；省略则列全部' }
    }),
    async run(ctx, args) {
      const routes = buildMediaRoutes(ctx.settings, ctx.capabilities?.list() || null)
      const kind = isMediaKind(args.kind) ? args.kind : null
      const filtered = kind ? routes.filter(route => route.kind === kind) : routes
      const data = filtered.map(route => ({
        id: route.id,
        name: route.name,
        kind: route.kind,
        source: route.sourceLabel,
        detail: route.detail,
        state: route.state,
        available: route.available,
        reason: route.reason,
        capabilities: route.capabilities,
        locked: ctx.mediaLocks[route.kind] === route.id,
        default: ctx.settings.media?.[route.kind] === route.id
      }))
      const locks = { ...ctx.mediaLocks }
      const projectConfig = ctx.projectId
        ? ensureProjectConfigSynced(ctx.db, ctx.projectId, ctx.settings, ctx.capabilities?.list() || null).view
        : null
      const chatModels = (ctx.settings.agent?.models || []).filter(model => model.enabled !== false).map(model => ({ id: model.id, name: model.name, api: model.api }))
      return {
        summary: `共 ${data.length} 条媒体通道，${data.filter(item => item.available).length} 条可用。${projectConfig ? `项目对话模型：${projectConfig.chatModelName || '未配置'}；项目视频通道：${projectConfig.videoRouteName || '未选择'}；提示词格式：${projectConfig.videoPromptProfile}；视频原声：${projectConfig.videoAudioMode === 'native' ? '就绪' : '未就绪'}。` : ''}`,
        data: {
          routes: data,
          locks,
          defaults: ctx.settings.media || null,
          chatModels,
          project: projectConfig ? {
            chatModelId: projectConfig.chatModelId,
            chatModelName: projectConfig.chatModelName,
            modelReady: projectConfig.modelReady,
            modelIssue: projectConfig.modelIssue,
            imageRouteId: projectConfig.imageRouteId,
            videoRouteId: projectConfig.videoRouteId,
            videoRouteName: projectConfig.videoRouteName,
            videoRouteAvailable: projectConfig.videoRouteAvailable,
            videoIssue: projectConfig.videoIssue,
            audioRouteId: projectConfig.audioRouteId,
            videoPromptProfile: projectConfig.videoPromptProfile,
            ready: projectConfig.ready,
            issues: projectConfig.issues
          } : null
        }
      }
    }
  },
  {
    name: 'media_generate',
    description: '图片、视频、语音生成的唯一入口；按项目制作配置解析通道（项目在制片工作台顶栏通道菜单选择，素材库沿用全局默认）。dryRun=true 只预检不提交：返回将发送的通道终稿 prompt、按编号的参考图/音频清单（references 含 no/tag/type/kind/kindLabel/name/label/view/source/path，path 为相对/省略展示路径，channelArgs 仍保留内部绝对路径；audioReferences 同理；首尾帧排前，类型分场景/人物/道具/帧）、rules（每项含 rule/ok/blocking/detail；顶层 ok 与 errors 只反映 blocking:true 的阻断规则，blocking:false 只是提醒，如未加载 MCP 未读 schema 或音色标签提醒）、channelArgs（不加载 MCP、不调模型、不调用生成工具、不产生任务；图片/视频/配音都生效，VoiceBox 配音 dryRun 只校验文本/音色不合成文件）；用于提交前核对带图顺序、标签展开、承接首帧来源与校验结果。带 shotId + prompt + dryRun=true 可用临时 prompt 只读预览该镜自动参考/台词/承接，不写回镜头（写作阶段自检用）：临时 prompt 的语义标签会连同台词说话人一起参与参考解析，标签角色有可用图则加入参考清单，缺图按业务措辞阻断不静默抹掉；同时给出「正文提到 X 但本次未带其参考图」「带了 X 参考图但正文未引用该角色」提醒；可再传 dialogue:[{id,castId,text,startMs?,overlap?}] 与临时 prompt 一起预览新台词（同样不写回），按 outline_shot_update dryRun 同口径校验原稿逐字/顺序、说话人、台词标签、参考图/音色与台词密度，错误/提醒一并返回，正式提交传 dialogue 会被拒绝；不传 shotId 时可手工传 references（kind/role/target/view/path；图片可只写 target+view 直接从项目角色参考图解析，无需先导出；传 path 时须在工作区或由 project_export_asset 导出；target 写项目角色 castId 或姓名对应语义标签，view 取 head/front/side/back 并同步进 label/图例；references[].label 已含 view 与图例一致；channelArgs 省略与顶层 prompt 逐字相同的 prompt 字段并标 channelArgsPromptOmitted=true；示例见 flow.md）。参数：kind、prompt（配音传台词）、shotId、首尾帧、参考图/音、时长、画幅、分辨率；batch 仅平台（用于参考图/多视图等独立生图；视频按承接链串行：同一承接链等待上一镜审片就绪，cut 独立镜可并行提交；MCP/模型通道不支持 batch，提交前用 shot_progress 看 blockers/readyToGenerate 与 activeTasks；待生成或需重生成的镜头台词时轴预估超出（dialogue-timing）会被拒绝，先调时点、时长或拆镜）。未明确要求时分辨率与画幅跟随项目；FreeVideo 视频宽高按 32 的倍数向下吸附。绑定 shotId 时默认带本镜引用及说话人/提示词中角色参考（includeCastRefs=false 可关），不扫描文件名补参考；视频强制带场景定场图与出场角色可用参考图，缺任一项拒绝；不直接调用平台或 MCP 生成工具。参考素材用 references（kind=image/video/audio/keyframe，带 role、target、path/url 或 assetId）。视频只发送项目业务提示词文档（# 画面/# 环境声/# 配乐 + [[场景/人物/道具:ID|名]]/[[台词:台词ID|说话人]]），由唯一适配器生成通道终稿；输出校验不通过或业务文档格式与项目 videoPromptProfile 不一致直接拒绝，不静默修补；语义标签对应的角色暂无可用参考图时直接报「场景/人物/道具『名』（ID）暂无定场图/参考图，请先补齐再生成」（与镜头参考缺口同因时只保留镜头参考缺口一条阻断）；业务提示词有台词却未用 [[台词:台词ID|说话人]] 引用时按业务台词标签阻断。只支持视频原生声（native），保留环境声与配乐，不静音、不去原生音轨；项目不做后配音。带 shotId 且未显式给首帧时按 continuity 与所选通道 capabilities 承接上一镜尾帧（cut 或上一镜缺尾帧不接并在 warnings 说明），显式参数优先；match 带上一镜尾帧作参考时，若上一镜出场人物包含本镜没有的角色，warnings 提示承接帧可能把上一镜人物带入本镜，主体变化建议 continuity 改 cut；frameTarget=first/last 只用于显式重生成旧帧。原生续写传 continueFromJobId（可配 firstFrameReference），仅同一镜头长镜且只能带参考素材；动作关键帧传 middleFrames（需首尾帧同给）。视频按承接链生成：chain/match 等待同场上一镜就绪，cut 独立镜可并行提交；结果落 out/media；带 shotId 的图片生成可用作镜头首帧/关键帧低成本预演：默认带本镜场景与出场角色参考，输出落在会话工作区且不自动写入镜头结果或素材库；核对满意后再提交视频，需要锁定首帧时显式传 firstFramePath=<预览图路径>，否则仍按 continuity 承接。流程与通道能力细节见技能与 media_route_list。',
    permission: 'write',
    inputSchema: obj({
      kind: { type: 'string', enum: ['image', 'video', 'audio'] },
      routeId: { type: 'string', description: '可选；自动模式下指定具体通道。固定模式下必须与固定通道一致或省略' },
      prompt: { type: 'string' },
      text: { type: 'string' },
      dialogue: {
        type: 'array',
        description: '仅用于带 shotId 的 dryRun 临时预检：与临时 prompt 一起预览的新台词 [{id,castId,text,startMs?,overlap?}]，按新台词算台词标签/参考图/音色/密度；不写回镜头，正式修改台词用 outline_shot_update',
        items: obj({ id: { type: 'string' }, castId: { type: 'string' }, speaker: { type: 'string' }, text: { type: 'string' }, startMs: { type: ['integer', 'null'] }, overlap: { type: 'boolean' } }, ['id', 'castId', 'text'])
      },
      shotId: { type: ['integer', 'null'] },
      negativePrompt: { type: 'string' },
      model: { type: 'string' },
      duration: { type: 'number' },
      seconds: { type: 'number', description: '时长别名，等价 duration' },
      resolution: { type: 'string', enum: AI_RESOLUTION_OPTIONS.map(item => item.value) },
      aspectRatio: { type: 'string', enum: [...AI_ASPECT_RATIOS] },
      aspect: { type: 'string', enum: [...AI_ASPECT_RATIOS], description: '画幅别名，等价 aspectRatio' },
      voice: { type: 'string' },
      format: { type: 'string' },
      sampleRate: { type: 'number' },
      firstFrameAssetId: { type: ['integer', 'null'] },
      lastFrameAssetId: { type: ['integer', 'null'] },
      frameTarget: { type: 'string', enum: ['first', 'last'], description: '重生首帧传 first，重生尾帧传 last；会省略对应的旧帧，避免用旧画面当底图' },
      includeCastRefs: { type: 'boolean', description: '默认开启：图片和视频都带本镜引用角色的参考图（场景优先，其次人物、道具），再合并显式参考图；视频最多 12 张' },
      referenceAssetIds: { type: 'array', items: { type: 'integer' } },
      firstFramePath: { type: 'string' },
      lastFramePath: { type: 'string' },
      referencePaths: { type: 'array', items: { type: 'string' }, maxItems: 50 },
      media: { type: 'object', additionalProperties: true, description: '中性媒体参数：first/last/references；会转成 firstFramePath/lastFramePath/referencePaths' },
      firstFrameUrl: { type: 'string' },
      lastFrameUrl: { type: 'string' },
      referenceUrls: { type: 'array', items: { type: 'string' } },
      referenceVideoUrls: { type: 'array', items: { type: 'string' } },
      referenceAudioUrls: { type: 'array', items: { type: 'string' } },
      referenceAudioCastIds: { type: 'array', items: { type: 'string' } },
      referenceVideoPaths: { type: 'array', items: { type: 'string' }, description: '本地参考视频路径（用于支持视频参考的通道，如即梦 Seedance CLI）' },
      middleFrames: { type: 'array', description: '中途关键帧：每项 {path|url, atSec}；需要首尾帧同给，按时间点约束动作路径', items: obj({ path: { type: 'string' }, url: { type: 'string' }, atSec: { type: 'number' } }, ['atSec']) },
      continueFromJobId: { type: 'string', description: '原生续写：FreeVideo 传上一任务 ID（continue_from）；只能配合参考素材，不能再带首/尾/中帧' },
      firstFrameReference: { type: 'boolean', description: '续写时每段回看全片首帧以减缓漂移（FreeVideo first_frame_reference）' },
      references: {
        type: 'array',
        description: '结构化参考素材：kind=image/video/audio/keyframe；role=identity/scene/prop/style/voice/motion/camera/rhythm/continuity/reference；target 为项目角色 castId 或角色名，对应提示词里的语义标签；图片可只写 target(+view) 直接从项目角色参考图解析，无需导出；若传 path 须在工作区（in/out/tmp，或先 project_export_asset 导出并带语义文件名/元数据）；view 取 head/front/side/back，区分同角色多视图并进 label/图例；音色参考 audio 传 target（可自动取角色音色）或 path/url',
        items: obj({
          kind: { type: 'string', enum: ['image', 'video', 'audio', 'keyframe'] },
          role: { type: 'string', description: 'identity/scene/prop/style/voice/motion/camera/rhythm/continuity/reference' },
          target: { type: 'string', description: '项目角色 castId 或角色名，决定它对应提示词里的哪个语义标签；图片可只写 target(+view) 直接解析项目角色参考图' },
          name: { type: 'string' },
          path: { type: 'string', description: '工作区路径（in/out/tmp）或 project_export_asset 导出路径；图片有 target 时可省略' },
          url: { type: 'string' },
          assetId: { type: 'integer' },
          view: { type: 'string', description: 'head/front/side/back；同角色多图写 view 进 label 和图例区分' },
          atMs: { type: 'integer' },
          frame: { type: 'string', enum: ['first', 'last', 'middle'] },
          use: { type: 'string', enum: ['reference', 'original'] },
          tag: { type: 'string' }
        }, ['kind'])
      },
      includeShotFrames: { type: 'boolean', description: '视频默认 false：直接按剧本和参考图生成，首尾帧从结果视频自动截取；只有显式 true 才带当前镜头已有首尾帧。图片仍默认 true。' },
      dryRun: { type: 'boolean', description: '只预检不提交（图片/视频/配音都生效，含 VoiceBox）：返回将发送的通道终稿 prompt、编号参考清单、规则命中与错误/提醒，不加载 MCP、不调用生成工具、不合成音频、不产生任务；配音缺音色会在 rules 里阻断' },
      extra: { type: 'object', additionalProperties: true, description: 'MCP 通道的额外工具参数，原样并入' },
      batch: { type: 'array', maxItems: PLATFORM_LIMITS.submitBatchMax, items: obj({ label: { type: 'string' }, prompt: { type: 'string' }, model: { type: 'string' }, duration: { type: 'number' }, resolution: { type: 'string', enum: AI_RESOLUTION_OPTIONS.map(item => item.value) }, aspectRatio: { type: 'string', enum: [...AI_ASPECT_RATIOS] }, firstFramePath: { type: 'string' }, lastFramePath: { type: 'string' }, referencePaths: { type: 'array', items: { type: 'string' } }, firstFrameUrl: { type: 'string' }, lastFrameUrl: { type: 'string' }, referenceUrls: { type: 'array', items: { type: 'string' } } }, ['prompt']) }
    }, ['kind']),
    async run(ctx, args) {
      const kind: MediaKind = isMediaKind(args.kind) ? args.kind : 'video'
      const projectBundle = ctx.projectId ? ctx.db.getAiOutlineBundle(ctx.projectId) : null
      const projectConfig = ctx.projectId
        ? ensureProjectConfigSynced(ctx.db, ctx.projectId, ctx.settings, ctx.capabilities?.list() || null).view
        : null
      if (kind === 'video' && projectConfig) {
        if (!projectConfig.videoRouteId) throw new Error('项目未选择视频通道。请先在制片工作台顶栏通道菜单的视频通道中选择具体通道，再生成视频')
        if (projectConfig.videoIssue) throw new Error(`${projectConfig.videoIssue}。请修复或切换项目视频通道后再生成视频`)
      }
      if (args.dialogue !== undefined && !(kind === 'video' && args.dryRun === true && args.shotId != null)) {
        throw new Error('dialogue 仅用于视频带 shotId 的 dryRun 临时预检，不会写回项目；正式修改台词用 outline_shot_update')
      }
      if (kind === 'video' && args.shotId != null && ctx.projectId && args.dryRun !== true) {
        const mediaArg = args.media && typeof args.media === 'object' && !Array.isArray(args.media) ? args.media as Record<string, unknown> : {}
        const explicitFrames = Boolean(
          args.firstFramePath || args.firstFrameUrl || args.firstFrameAssetId != null
          || mediaArg.first || args.continueFromJobId
          || (Array.isArray(args.references) && args.references.length > 0)
          || (Array.isArray(args.referencePaths) && args.referencePaths.length > 0)
        )
        const gate = shotGenerationGate(ctx.db, ctx.projectId, Number(args.shotId), { explicitFrames, workspaces: ctx.taskWorkspace })
        if (!gate.ok) throw new Error(gate.message)
      }
      const mediaLocks = projectConfig
        ? { image: projectConfig.imageRouteId, video: projectConfig.videoRouteId, audio: projectConfig.audioRouteId }
        : ctx.mediaLocks
      const projectResolution = projectBundle?.project.resolution || null
      const requestedResolution = args.resolution ? String(args.resolution) : ''
      if (projectResolution && requestedResolution && requestedResolution !== String(projectResolution)) {
        throw new Error(`项目分辨率是 ${projectResolution}，不能按 ${requestedResolution} 生成；要改分辨率请先在项目设置里改`)
      }
      if (projectResolution && Array.isArray(args.batch)) {
        const mismatch = args.batch.find(item => item?.resolution && String(item.resolution) !== String(projectResolution))
        if (mismatch) throw new Error(`项目分辨率是 ${projectResolution}，批量任务「${mismatch.label || '未命名'}」按 ${mismatch.resolution} 生成会被拒绝；先改项目分辨率`)
      }
      const defaultMedia = ctx.settings.media || { image: null, video: null, audio: null }
      const requestedRoute = args.routeId ? String(args.routeId) : null
      let routes = buildMediaRoutes(ctx.settings, ctx.capabilities?.list() || null)
      let resolved: ReturnType<typeof resolveMediaRoute>
      try {
        resolved = resolveMediaRoute(kind, routes, mediaLocks, defaultMedia, requestedRoute)
      } catch (error: any) {
        const servers = ctx.capabilities?.list().mcpServers || []
        const serverMap = new Map(servers.map(server => [server.id, server]))
        const retryIds = new Set<string>()
        const explicitIds = [mediaLocks[kind], requestedRoute, defaultMedia[kind]].filter(Boolean) as string[]
        for (const id of explicitIds) {
          const match = /^mcp:(.+):(?:image|video|audio)$/.exec(id)
          const server = match ? serverMap.get(match[1]) : null
          if (server?.error) retryIds.add(server.id)
        }
        if (!retryIds.size) {
          for (const channel of ctx.settings.mediaChannels || []) {
            if (channel.transport !== 'mcp' || !channel.enabled || !channel.kinds.includes(kind) || !channel.mcpServerId) continue
            const server = serverMap.get(channel.mcpServerId)
            if (server?.enabled && server.error) retryIds.add(server.id)
          }
        }
        if (!ctx.capabilities || !retryIds.size) throw error
        const ids = [...retryIds]
        const outcomes = await Promise.allSettled(ids.map(id => ctx.capabilities!.loadMcp(id)))
        const failures = outcomes.map((outcome, index) => outcome.status === 'rejected'
          ? `${ids[index]}：${String(outcome.reason?.message || '启动失败').replace(/\s+/g, ' ').slice(0, 160)}`
          : '').filter(Boolean)
        if (failures.length === ids.length) throw new Error(`${String(error?.message || error)}；重试连接仍失败：${failures.join('；')}`)
        routes = buildMediaRoutes(ctx.settings, ctx.capabilities.list())
        resolved = resolveMediaRoute(kind, routes, mediaLocks, defaultMedia, requestedRoute)
      }
      const route = resolved.route
      const routeIsFreeVideo = route.protocol === 'freevideo'
      const lockedPromptProfile = projectConfig?.videoPromptProfile || normalizeVideoPromptProfile(projectBundle?.project.videoPromptProfile) || ''
      const lockedAudioMode = projectConfig?.videoAudioMode || (projectBundle?.project.videoAudioMode === 'native' ? 'native' : '')
      if (kind === 'video' && projectBundle) {
        if (routeIsFreeVideo && lockedPromptProfile !== 'freevideo-h3') {
          throw new Error(`项目视频提示词格式与视频通道不一致（当前 ${lockedPromptProfile || '未设置'}，通道「${route.name}」）。请重新选择项目视频通道，按新格式重写分镜提示词并重新审读后再生成`)
        }
        if (!routeIsFreeVideo && lockedPromptProfile === 'freevideo-h3') {
          throw new Error(`项目分镜提示词格式为 FreeVideo H3，当前视频通道「${route.name}」不是 FreeVideo。请在项目里切换回 FreeVideo 通道，或切换视频通道后按新格式重写提示词并重新审读`)
        }
        if (routeIsFreeVideo && lockedPromptProfile === 'freevideo-h3' && !lockedAudioMode) {
          throw new Error('项目视频通道不支持原生带声或配置未就绪。本项目只支持视频原生声，请在制片工作台顶栏通道菜单选择支持原生带声的视频通道后重试')
        }
      }
      if (Array.isArray(args.batch) && args.batch.length && !route.id.startsWith('platform:')) {
        throw new Error(`「${route.name}」不支持批量提交；MCP 与模型通道请逐条调用 media_generate，只有平台通道支持 batch`)
      }
      const note = resolved.switchedFrom
        ? `自动模式：默认通道「${resolved.switchedFrom.name}」不可用（${resolved.switchReason || '未配置'}），已改用「${route.name}」。`
        : resolved.auto
          ? `自动模式选用「${route.name}」。`
          : ''
      const routeInfo = { routeId: route.id, routeName: route.name, routeSource: route.sourceLabel, auto: resolved.auto }
      if (route.id.startsWith('platform:')) {
        const platform = route.id.split(':')[1]
        if (args.dryRun === true) {
          const dryRunErrors: string[] = []
          const previewCheck = validateTempDialoguePreview(ctx, projectBundle, args, kind)
          dryRunErrors.push(...previewCheck.errors)
          const built = buildMediaPlatformInput(ctx, args, kind, route.capabilities, 'generic', { dryRunErrors })
          const adapterError = dryRunErrors.find(item => isPromptAdapterError(item))
          const rules: MediaDryRunRule[] = [
            { rule: 'channel', ok: true, blocking: true, detail: `平台通道「${route.name}」` },
            ...(kind === 'video' && projectConfig ? [{ rule: 'video-profile', ok: true, blocking: true, detail: `项目提示词格式 ${lockedPromptProfile}，声音模式 ${lockedAudioMode || '未设置'}` }] : []),
            { rule: 'prompt-adapter', ok: !adapterError, blocking: true, detail: adapterError || (kind === 'video' ? '业务提示词文档已按通道适配' : '无需标签适配') }
          ]
          return mediaDryRunResult(ctx, args, kind, route, routeInfo, built, built.input.prompt, { promptWarnings: [...built.notes, ...previewCheck.warnings], rules, errors: dryRunErrors, callArgs: built.input as any })
        }
        const out = mediaOutDir(ctx, route.id)
        const tool = ALL_TOOLS.find(item => item.name === 'platform_submit')
        if (!tool) throw new Error('平台执行器未就绪')
        const result = await tool.run(ctx, { ...args, kind, platform, outDir: out?.abs })
        const data: any = result.data && typeof result.data === 'object' ? { ...(result.data as Record<string, unknown>) } : {}
        if (Array.isArray(data.paths) && data.paths.length) {
          const normalized = normalizeMediaPaths(ctx, data.paths.map(String), kind)
          data.paths = normalized.paths
          if (normalized.previewUrls.length) {
            data.previewUrls = [...(Array.isArray(data.previewUrls) ? data.previewUrls : []), ...normalized.previewUrls]
            data.previewSizes = [...(Array.isArray(data.previewSizes) ? data.previewSizes : []), ...normalized.previewSizes]
          }
        }
        return {
          ...result,
          summary: `[${route.name}] ${result.summary}${note ? ` ${note}` : ''}`,
          data: { ...data, ...routeInfo },
          warnings: [...(result.warnings || []), ...(note ? [note] : [])]
        }
      }
      if (route.id.startsWith('model:')) {
        const modelId = route.id.split(':')[1]
        const model = ctx.settings.agent.models.find(item => item.id === modelId)
        if (!model) throw new Error('模型通道已不存在')
        const dryRunErrors: string[] = []
        const previewCheck = validateTempDialoguePreview(ctx, projectBundle, args, kind)
        dryRunErrors.push(...previewCheck.errors)
        const built = buildMediaPlatformInput(ctx, args, kind, route.capabilities, 'generic', args.dryRun === true ? { dryRunErrors } : {})
        const { input, notes } = built
        if (args.dryRun === true) {
          const adapterError = dryRunErrors.find(item => isPromptAdapterError(item))
          const rules: MediaDryRunRule[] = [
            { rule: 'channel', ok: true, blocking: true, detail: `模型通道「${route.name}」` },
            ...(kind === 'video' && projectConfig ? [{ rule: 'video-profile', ok: true, blocking: true, detail: `项目提示词格式 ${lockedPromptProfile}，声音模式 ${lockedAudioMode || '未设置'}` }] : []),
            { rule: 'prompt-adapter', ok: !adapterError, blocking: true, detail: adapterError || (kind === 'video' ? '业务提示词文档已按通道适配' : '无需标签适配') }
          ]
          return mediaDryRunResult(ctx, args, kind, route, routeInfo, built, input.prompt, { promptWarnings: [...notes, ...previewCheck.warnings], rules, errors: dryRunErrors, callArgs: input as any })
        }
        const out = mediaOutDir(ctx, route.id)
        const outcome = await submitModelMedia(model, kind, input, out?.abs)
        const media = await downloadPlatformMedia(ctx, { platform: `model-${model.id}`, taskId: outcome.taskId, state: outcome.state, urls: outcome.urls }, kind, 'out/model')
        const normalizedLocal = normalizeMediaPaths(ctx, outcome.paths || [], kind)
        const paths = [...new Set([...normalizedLocal.paths, ...media.paths])]
        const urls = [...new Set([...(outcome.urls || []), ...media.previewUrls])]
        if (outcome.state !== 'succeeded') {
          ctx.db.savePlatformTask({
            platform: `model:${model.id}`, taskId: outcome.taskId, projectId: ctx.projectId || null, kind,
            input, state: outcome.state, urls: outcome.urls || [], paths, message: outcome.message
          })
        }
        return {
          summary: `[${route.name}] ${kind === 'image' ? '图片' : kind === 'video' ? '视频' : '语音'}任务 ${outcome.taskId}：${outcome.state}${paths.length ? `，已保存 ${paths.length} 个结果到工作区` : ''}。${note ? ` ${note}` : ''}`,
          data: { taskId: outcome.taskId, state: outcome.state, paths, urls, previewUrls: media.previewUrls, previewSizes: media.previewSizes, ...routeInfo },
          warnings: [...(media.warnings || []), ...notes, ...(note ? [note] : [])]
        }
      }
      const serverId = route.id.slice(4, route.id.length - kind.length - 1)
      let server = ctx.capabilities?.list().mcpServers.find(item => item.id === serverId)
      if (!server) throw new Error('MCP 服务器已不存在')
      if (kind === 'audio' && route.protocol === 'voicebox') {
        const { input, notes } = buildMediaPlatformInput(ctx, args, kind, route.capabilities)
        if (args.dryRun === true) {
          const voice = String(input.voice || '')
          const rules: MediaDryRunRule[] = [
            { rule: 'channel', ok: true, blocking: true, detail: `VoiceBox 配音「${route.name}」(${route.id})` },
            { rule: 'voicebox-voice', ok: Boolean(voice), blocking: true, detail: voice ? `音色：${voice}` : 'VoiceBox 配音需要指定音色：给 media_generate 传 voice（音色档案名或 ID），可先用 voicebox_list_profiles 查看角色档案' }
          ]
          return mediaDryRunResult(ctx, args, kind, route, routeInfo, { input, notes, shotId: null, dialogueLines: [], voiceBindings: [] } as any, input.prompt, { promptWarnings: notes, rules, errors: [], callArgs: { input: input.prompt, ...(voice ? { voice } : {}) } })
        }
        const extra = args.extra && typeof args.extra === 'object' && !Array.isArray(args.extra) ? args.extra as Record<string, unknown> : undefined
        const outcome = await synthesizeVoiceboxSpeech(ctx, server.url, route.id, input, extra)
        return {
          summary: `[${route.name}] 已生成配音（音色：${input.voice || 'VoiceBox 默认'}），保存 ${outcome.paths.length} 个文件到工作区。${note ? ` ${note}` : ''}`,
          data: { ...routeInfo, tool: 'v1/audio/speech', state: 'succeeded', taskId: outcome.taskId, paths: outcome.paths, previewUrls: outcome.previewUrls, previewSizes: outcome.previewSizes },
          warnings: note ? [note] : []
        }
      }
      const fallbackAutoRoute = async (reason: string): Promise<ToolResult | null> => {
        if (!resolved.auto || args.routeId || mediaLocks[kind]) return null
        const next = routes.find(item => item.kind === kind && item.available && item.id !== route.id)
        if (!next) return null
        const spec = ALL_TOOLS.find(item => item.name === 'media_generate')
        if (!spec) return null
        const result = await spec.run(ctx, { ...args, routeId: next.id })
        const note = `自动模式：${reason}，已改用「${next.name}」。`
        return {
          ...result,
          summary: `${String(result.summary || '').trim()} ${note}`.trim(),
          warnings: [...(result.warnings || []), note]
        }
      }
      if (args.dryRun === true) {
        const dryRunErrors: string[] = []
        const dryRunTools = enabledMcpTools(server.tools || [], server.enabledTools)
        const dryRunToolName = String(route.tool || '')
        const dryRunTool = dryRunTools.find(item => item.name === dryRunToolName)
        const rules: MediaDryRunRule[] = [
          { rule: 'channel', ok: true, blocking: true, detail: `MCP 通道「${route.name}」(${route.id})` },
          ...(kind === 'video' && projectBundle ? [{ rule: 'video-profile', ok: true, blocking: true, detail: `项目提示词格式 ${lockedPromptProfile}，声音模式 ${lockedAudioMode || '未设置'}` }] : [])
        ]
        if (kind === 'video' && projectBundle && args.shotId != null) {
          const shot = projectBundle.shots.find((item: any) => Number(item.outlineId) === Number(args.shotId))
          const gaps = shot ? shotVideoReferenceGaps(ctx, projectBundle, shot) : ['镜头不存在']
          const gapsDetail = gaps.length
            ? `镜头「${shot ? shot.outlineId : args.shotId}」视频生成缺少必需参考：${gaps.join('；')}。`
            : '场景定场图与出场角色参考齐全'
          rules.push({ rule: 'video-shot-references', ok: gaps.length === 0, blocking: true, detail: gapsDetail })
        }
        if (!dryRunToolName) {
          rules.push({ rule: 'tool-schema', ok: false, blocking: true, detail: '通道未配置生成工具' })
          dryRunErrors.push(`「${route.name}」没有为该能力配置生成工具`)
        } else if (!dryRunTool) {
          const unloaded = Boolean(server.enabled && !server.loaded)
          if (unloaded) {
            rules.push({ rule: 'tool-schema', ok: true, blocking: false, detail: `channelArgs 为预检字段映射（prompt/media 为真实预检值），正式提交时按已配置工具「${dryRunToolName}」schema 映射` })
          } else {
            const detail = `服务器没有启用工具「${dryRunToolName}」`
            rules.push({ rule: 'tool-schema', ok: false, blocking: true, detail })
            dryRunErrors.push(`「${route.name}」${detail}`)
          }
        } else {
          rules.push({ rule: 'tool-schema', ok: true, blocking: false, detail: `channelArgs 为预检字段映射（prompt/media 为真实预检值），正式提交时按已配置工具「${dryRunToolName}」schema 映射` })
        }
        const previewCheck = validateTempDialoguePreview(ctx, projectBundle, args, kind)
        dryRunErrors.push(...previewCheck.errors)
        const built = buildMediaPlatformInput(ctx, args, kind, route.capabilities, routeIsFreeVideo ? 'freevideo-h3' : 'generic', { dryRunErrors })
        const input = built.input
        const callArgs: Record<string, unknown> = dryRunTool ? mapSchemaMediaArgs(dryRunTool.inputSchema, input) : { prompt: input.prompt }
        let promptWarnings = [...built.notes, ...previewCheck.warnings]
        if (args.extra && typeof args.extra === 'object' && !Array.isArray(args.extra)) {
          const extra = { ...(args.extra as Record<string, unknown>) }
          if (input.resolution && ('width' in extra || 'height' in extra || 'megapixels' in extra)) {
            delete extra.width
            delete extra.height
            delete extra.megapixels
            promptWarnings = [...promptWarnings, `分辨率由项目与 resolution 决定，已忽略 extra 里的宽高/像素档，避免 ${input.resolution} 被覆盖`]
          }
          Object.assign(callArgs, extra)
        }
        let finalPrompt = typeof callArgs.prompt === 'string' ? callArgs.prompt : input.prompt
        const freeVideoVideo = kind === 'video' && route.protocol === 'freevideo'
        if (freeVideoVideo) {
          const snapped = snapFreeVideoFrames(callArgs)
          if (snapped) promptWarnings = [...promptWarnings, `FreeVideo 要求宽高为 32 的倍数，已把 ${snapped.from} 调整为 ${snapped.to}，画面比例大致不变`]
          callArgs.media = mergeFreeVideoMedia(callArgs.media, input)
          if (input.continueFromJobId) {
            const media = callArgs.media as Record<string, unknown>
            const hasFrames = (media.first != null || media.last != null || (Array.isArray(media.middle) && media.middle.length > 0))
            if (hasFrames) {
              const detail = 'FreeVideo continue_from 续写时只能带参考素材（references），不能同时传首/尾/中帧；续写请改用参考图，或改成新镜头重新生成'
              rules.push({ rule: 'freevideo-continue', ok: false, blocking: true, detail })
              dryRunErrors.push(detail)
            } else {
              callArgs.continue_from = { from_job: input.continueFromJobId }
              if (input.firstFrameReference) callArgs.first_frame_reference = true
              rules.push({ rule: 'freevideo-continue', ok: true, blocking: true, detail: `续写自任务 ${input.continueFromJobId}` })
            }
          }
          finalPrompt = typeof callArgs.prompt === 'string' ? callArgs.prompt : input.prompt
          const audioMode = lockedAudioMode || readWorkspaceAudioMode(ctx) || ''
          const validation = validateFreeVideoVideoPrompt(finalPrompt, {
            dialogueLines: built.dialogueLines,
            audioMode,
            requireAudioMode: Boolean(projectBundle) || Boolean(audioMode)
          })
          const missingDialogueCovered = built.businessPrompt && Boolean(built.businessDialogueError)
          const finalErrors = validation.errors
            .filter(item => !(missingDialogueCovered && isFreeVideoMissingDialogueError(item)))
            .map(item => built.businessPrompt ? localizeFreeVideoFinalError(item) : item)
          const referenceErrors = dryRunErrors.filter(item => /^终稿引用了不存在的(?:参考图|音色参考|主体)编号/.test(item))
          const finalOk = validation.ok && referenceErrors.length === 0
          const finalDetail = finalOk
            ? '终稿段名/台词块/中文/时间校验通过'
            : ([...new Set([...finalErrors, ...referenceErrors])].join('；') || built.businessDialogueError || validation.errors.map(item => built.businessPrompt ? localizeFreeVideoFinalError(item) : item).join('；'))
          rules.push({ rule: 'freevideo-final-validation', ok: finalOk, blocking: true, detail: finalDetail })
          if (!validation.ok) {
            if (finalErrors.length) dryRunErrors.push(...finalErrors)
            else if (!built.businessDialogueError) dryRunErrors.push(...validation.errors)
          }
          promptWarnings = [...built.notes, ...validation.warnings]
          const audioCount = freeVideoAudioCount(callArgs.media)
          const audioBindings = freeVideoAudioBindings(callArgs.media, built.voiceBindings)
          const audioNumberInvalid = dryRunErrors.some(item => item.startsWith('终稿引用了不存在的音色参考编号'))
          const voiceIssues = audioNumberInvalid ? [] : freeVideoVoiceTagIssues(finalPrompt, audioCount, audioBindings)
          rules.push({ rule: 'freevideo-voice-tags', ok: voiceIssues.length === 0, blocking: false, detail: voiceIssues.length ? `有 ${voiceIssues.length} 条音色提醒，详见 warnings` : (audioCount ? `参考音频 ${audioCount} 段，音色标签匹配` : '无参考音频') })
          if (voiceIssues.length) promptWarnings = [...promptWarnings, ...voiceIssues]
          const mediaOk = hasFreeVideoMedia(callArgs.media) || Boolean(input.continueFromJobId)
          const mediaPresenceError = 'FreeVideo 视频缺少首帧、尾帧或参考图/音，提交会变成纯文本 t2va；已拒绝。请先补齐场景定场图与出场角色参考图；接上一镜时用上一镜自动截取的尾帧。不允许纯文本生成。'
          rules.push({ rule: 'freevideo-media-presence', ok: mediaOk, blocking: true, detail: mediaOk ? '存在首帧/尾帧/参考图或续写素材（不校验类别完整性；必需参考是否齐全见 video-shot-references）' : mediaPresenceError })
          if (!mediaOk) dryRunErrors.push(mediaPresenceError)
        }
        const adapterError = dryRunErrors.find(item => isPromptAdapterError(item))
        rules.push({ rule: 'prompt-adapter', ok: !adapterError, blocking: true, detail: adapterError || (kind === 'video' ? '业务提示词文档已按通道适配' : '无需标签适配') })
        return mediaDryRunResult(ctx, args, kind, route, routeInfo, built, finalPrompt, { promptWarnings, rules, errors: dryRunErrors, callArgs })
      }
      if (server.enabled && !server.loaded) {
        try {
          await ctx.capabilities!.loadMcp(server.id)
        } catch (error: any) {
          const fallback = await fallbackAutoRoute(`「${route.name}」启动失败：${error?.message || 'MCP 服务器未就绪'}`)
          if (fallback) return fallback
          throw new Error(`「${route.name}」启动失败：${error?.message || 'MCP 服务器未就绪'}`)
        }
        server = ctx.capabilities!.list().mcpServers.find(item => item.id === server.id) || server
      }
      const tools = enabledMcpTools(server.tools || [], server.enabledTools)
      const toolName = String(route.tool || '')
      if (!toolName) {
        const fallback = await fallbackAutoRoute(`「${route.name}」没有为该能力配置生成工具`)
        if (fallback) return fallback
        throw new Error(`「${route.name}」没有为该能力配置生成工具；在 设置 → 能力 → 生成通道 里选择工具`)
      }
      const generateTool = tools.find(item => item.name === toolName)
      if (!generateTool) {
        const reason = `服务器没有启用工具「${toolName}」`
        const fallback = await fallbackAutoRoute(`「${route.name}」${reason}`)
        if (fallback) return fallback
        throw new Error(`「${route.name}」${reason}`)
      }
      const { input, dialogueLines, notes, voiceBindings, businessPrompt, businessDialogueError } = buildMediaPlatformInput(ctx, args, kind, route.capabilities, routeIsFreeVideo ? 'freevideo-h3' : 'generic')
      const freeVideoVideo = kind === 'video' && route.protocol === 'freevideo'
      let promptWarnings: string[] = [...notes]
      const callArgs = mapSchemaMediaArgs(generateTool.inputSchema, input)
      if (args.extra && typeof args.extra === 'object' && !Array.isArray(args.extra)) {
        const extra = { ...(args.extra as Record<string, unknown>) }
        if (input.resolution && ('width' in extra || 'height' in extra || 'megapixels' in extra)) {
          delete extra.width
          delete extra.height
          delete extra.megapixels
          promptWarnings = [...promptWarnings, `分辨率由项目与 resolution 决定，已忽略 extra 里的宽高/像素档，避免 ${input.resolution} 被覆盖`]
        }
        Object.assign(callArgs, extra)
      }
      if (freeVideoVideo) {
        const snapped = snapFreeVideoFrames(callArgs)
        if (snapped) promptWarnings = [...promptWarnings, `FreeVideo 要求宽高为 32 的倍数，已把 ${snapped.from} 调整为 ${snapped.to}，画面比例大致不变`]
        callArgs.media = mergeFreeVideoMedia(callArgs.media, input)
        if (input.continueFromJobId) {
          const media = callArgs.media as Record<string, unknown>
          const hasFrames = (media.first != null || media.last != null || (Array.isArray(media.middle) && media.middle.length > 0))
          if (hasFrames) throw new Error('FreeVideo continue_from 续写时只能带参考素材（references），不能同时传首/尾/中帧；续写请改用参考图，或改成新镜头重新生成')
          callArgs.continue_from = { from_job: input.continueFromJobId }
          if (input.firstFrameReference) callArgs.first_frame_reference = true
        }
        const finalPrompt = typeof callArgs.prompt === 'string' ? callArgs.prompt : input.prompt
        const audioMode = lockedAudioMode || readWorkspaceAudioMode(ctx) || ''
        const validation = validateFreeVideoVideoPrompt(finalPrompt, {
          dialogueLines,
          audioMode,
          requireAudioMode: Boolean(projectBundle) || Boolean(audioMode)
        })
        if (!validation.ok) {
          const finalErrors = validation.errors
            .filter(item => !((businessPrompt && Boolean(businessDialogueError)) && isFreeVideoMissingDialogueError(item)))
            .map(item => businessPrompt ? localizeFreeVideoFinalError(item) : item)
          const detail = finalErrors.join('；') || businessDialogueError || validation.errors.map(item => businessPrompt ? localizeFreeVideoFinalError(item) : item).join('；')
          throw new Error(`FreeVideo 终稿校验未通过（适配器不改写正文或翻译，请检查业务提示词文档与语义标签、台词绑定）：${detail}`)
        }
        promptWarnings = [...notes, ...validation.warnings]
        const audioCount = freeVideoAudioCount(callArgs.media)
        const audioBindings = freeVideoAudioBindings(callArgs.media, voiceBindings)
        const voiceIssues = freeVideoVoiceTagIssues(finalPrompt, audioCount, audioBindings)
        if (voiceIssues.length) promptWarnings = [...promptWarnings, ...voiceIssues]
        if (!hasFreeVideoMedia(callArgs.media) && !input.continueFromJobId) {
          throw new Error('FreeVideo 视频缺少首帧、尾帧或参考图/音，提交会变成纯文本 t2va；已拒绝。请先补齐场景定场图与出场角色参考图；接上一镜时用上一镜自动截取的尾帧。不允许纯文本生成。')
        }
      }
      const mcpTool = ALL_TOOLS.find(item => item.name === 'mcp_call')
      if (!mcpTool) throw new Error('MCP 执行器未就绪')
      const internal = ctx as any
      const previousMediaCall = internal.internalMediaCall
      const previousMediaShotId = internal.mediaTaskShotId
      internal.internalMediaCall = true
      internal.mediaTaskShotId = args.shotId != null && Number.isFinite(Number(args.shotId)) ? Number(args.shotId) : null
      let result
      try {
        result = await mcpTool.run(ctx, { serverId, tool: toolName, arguments: callArgs })
      } finally {
        internal.internalMediaCall = previousMediaCall
        internal.mediaTaskShotId = previousMediaShotId
      }
      const payload = (result.data as any)?.data
      const materials = Array.isArray(payload?._materials) ? payload._materials : []
      const job = unwrapFreeVideoJob(payload)
      const jobId = String((result.data as any)?.jobId || job?.id || '')
      const jobStatus = String(job?.status || '')
      const jobError = freeVideoJobError(job)
      const backgroundTaskId = Number((result.data as any)?.taskId) || 0
      if (!backgroundTaskId && jobId && /^(failed|cancelled|interrupted)$/i.test(jobStatus)) {
        throw new Error(`「${route.name}」FreeVideo 任务 ${jobId} ${jobStatus}${jobError ? `：${jobError}` : ''}`)
      }
      const backgroundJob = String((result.data as any)?.jobId || jobId || '')
      if (materials.length) {
        const normalized = normalizeMediaPaths(ctx, materials.map((item: any) => String(item.path)), kind)
        return {
          summary: `[${route.name}] ${result.summary}${note ? ` ${note}` : ''}`,
          data: { ...routeInfo, tool: toolName, state: 'succeeded', paths: normalized.paths, previewUrls: normalized.previewUrls, previewSizes: normalized.previewSizes },
          warnings: [...(result.warnings || []), ...promptWarnings, ...(note ? [note] : [])]
        }
      }
      if (backgroundJob) {
        return {
          summary: `[${route.name}] ${result.summary}${note ? ` ${note}` : ''}`,
          data: { ...routeInfo, tool: toolName, state: 'submitted', jobId: backgroundJob },
          warnings: [...(result.warnings || []), ...promptWarnings, ...(note ? [note] : [])]
        }
      }
      const taskId = mcpTextTaskId(payload) || mcpTextTaskId((result.data as any)?.text)
      if (taskId && route.statusTool && !JOB_SETTLED.test(jobStatus)) {
        ctx.db.savePlatformTask({
          platform: `mcp:${serverId}` as any, taskId, projectId: ctx.projectId || null, kind,
          input, state: 'submitted', urls: [], paths: [], message: null
        })
        return {
          summary: `[${route.name}] 已提交任务 ${taskId}（${toolName}）；用 media_status 查询进度。${note ? ` ${note}` : ''}`,
          data: { ...routeInfo, tool: toolName, taskId, state: 'submitted' },
          warnings: [...(result.warnings || []), ...promptWarnings, ...(note ? [note] : [])]
        }
      }
      const failureText = String((result.data as any)?.text || '').trim().slice(0, 500)
      const warnings = [...(result.warnings || []), ...promptWarnings].filter(Boolean)
      const warningNote = warnings.length ? `（提示：${warnings.join('；')}）` : ''
      const jobDetail = jobId ? `任务 ${jobId}${jobStatus ? ` ${jobStatus}` : ''}` : ''
      if (failureText || result.isError) {
        throw new Error(`「${route.name}」生成失败：${failureText || 'MCP 工具返回错误，但没有错误说明'}${warningNote}`)
      }
      const missingDetail = jobDetail || (route.statusTool ? '' : '该工具只提交了异步任务，且通道未配置任务查询工具')
      throw new Error(`「${route.name}」没有拿到结果文件${missingDetail ? `：${missingDetail}` : ''}。${warningNote}`)
    }
  },
  {
    name: 'media_status',
    description: '查媒体任务：平台/模型返回状态并下载结果；MCP 自动找查询工具；FreeVideo 后台自动回传。',
    permission: 'read',
    inputSchema: obj({
      routeId: { type: 'string' },
      taskId: { type: 'string' }
    }, ['routeId', 'taskId']),
    async run(ctx, args) {
      const routeId = String(args.routeId)
      const taskId = String(args.taskId)
      if (routeId.startsWith('platform:')) {
        const platform = routeId.split(':')[1]
        const tool = ALL_TOOLS.find(item => item.name === 'platform_status')
        if (!tool) throw new Error('平台查询器未就绪')
        return tool.run(ctx, { platform, taskId, outDir: mediaOutDir(ctx, routeId)?.abs })
      }
      if (routeId.startsWith('model:')) {
        const modelId = routeId.split(':')[1]
        const model = ctx.settings.agent.models.find(item => item.id === modelId)
        if (!model) throw new Error('模型通道已不存在')
        const record = ctx.db.platformTask(`model:${model.id}`, taskId)
        const outcome = await queryModelMedia(model, taskId, (record?.input as any) || null)
        const media = await downloadPlatformMedia(ctx, { platform: `model-${model.id}`, taskId, state: outcome.state, urls: outcome.urls }, record?.kind, 'out/model')
        if (record) {
          ctx.db.updatePlatformTask(`model:${model.id}`, taskId, {
            state: outcome.state, urls: outcome.urls || [], paths: [...new Set([...(record.paths || []), ...(outcome.paths || []), ...media.paths])], message: outcome.message
          })
        }
        return {
          summary: `[${model.name}] 任务 ${taskId}：${outcome.state}${media.paths.length ? `，已保存 ${media.paths.length} 个结果` : ''}。`,
          data: { state: outcome.state, urls: outcome.urls, paths: [...(outcome.paths || []), ...media.paths], previewUrls: media.previewUrls }
        }
      }
      if (routeId.startsWith('mcp:')) {
        const kindMatch = /:(image|video|audio)$/.exec(routeId)
        const kind = (kindMatch ? kindMatch[1] : 'video') as MediaKind
        const serverId = routeId.slice(4, routeId.length - kind.length - 1)
        const record = ctx.db.platformTask(`mcp:${serverId}` as any, taskId)
        if (!record) throw new Error('该 MCP 通道没有这个任务记录：慢任务（如 FreeVideo）会在后台自动回传，查看进度用 tasks_list。')
        let server = ctx.capabilities?.list().mcpServers.find(item => item.id === serverId)
        if (!server) throw new Error('MCP 服务器已不存在')
        if (server.enabled && !server.loaded) {
          await ctx.capabilities!.loadMcp(server.id)
          server = ctx.capabilities!.list().mcpServers.find(item => item.id === server.id) || server
        }
        const channel = (ctx.settings.mediaChannels || []).find(item => item.transport === 'mcp' && item.mcpServerId === serverId)
        const statusToolName = channel?.statusTool || ''
        if (!statusToolName) throw new Error('该 MCP 通道未配置任务查询工具；在 设置 → 能力 → 生成通道 里选择')
        const mcpTool = ALL_TOOLS.find(item => item.name === 'mcp_call')
        if (!mcpTool) throw new Error('MCP 执行器未就绪')
        const result = await mcpTool.run(ctx, { serverId, tool: statusToolName, arguments: { [channel?.taskIdField || 'task_id']: taskId } })
        const payload = (result.data as any)?.data
        const urls = deepUrls(payload)
        const state = pickTaskState(payload) ?? (urls.length ? 'succeeded' : 'submitted')
        const media = await downloadPlatformMedia(ctx, { platform: `mcp-${serverId}`, taskId, state, urls }, kind, 'out/media/mcp')
        ctx.db.updatePlatformTask(`mcp:${serverId}` as any, taskId, {
          state, urls, paths: [...new Set([...(record.paths || []), ...media.paths])], message: result.summary?.slice?.(0, 500) || null
        })
        const normalized = normalizeMediaPaths(ctx, media.paths, kind)
        return {
          summary: `[${server?.name || serverId}] 任务 ${taskId}：${state}${media.paths.length ? `，已保存 ${media.paths.length} 个结果` : ''}。`,
          data: { state, urls, paths: media.paths, previewUrls: [...normalized.previewUrls, ...media.previewUrls], previewSizes: media.previewSizes },
          warnings: media.warnings.length ? media.warnings : undefined
        }
      }
      throw new Error('未知的媒体通道类型')
    }
  },
  ...PLAN_TOOLS,
  ...CAPABILITY_TOOLS,
  ...BACKUP_TOOLS,
  ...TIMELINE_TOOLS,
  ...SOUND_TOOLS,
  ...SERIES_TOOLS,
  ...EDIT_TOOLS,
  ...REVIEW_TOOLS,
  ...ASSEMBLY_TOOLS,
  ...UI_TOOLS,
  ...WORKSPACE_TOOLS,
  WORKSPACE_RUN_TOOL
]

const RETIRED_PLATFORM_TOOLS = new Set(['platform_submit', 'platform_status', 'platform_call'])

export const TOOLS: ToolSpec[] = ALL_TOOLS.filter(tool => !RETIRED_PLATFORM_TOOLS.has(tool.name))

export const CORE_TOOL_NAMES = new Set([
  'tool_load', 'ask_user_question', 'turn_schedule', 'goal_pause', 'goal_cancel', 'task_cancel', 'agent_delegate', 'artifact_slice', 'deliverable_note', 'tasks_list',
  'project_get', 'shot_progress', 'library_search', 'individual_search',
  'outline_apply', 'outline_shot_update', 'plan_draft_save', 'plan_preview', 'plan_apply', 'cast_add',
  'library_import', 'analyze_assets', 'media_route_list', 'media_generate', 'media_status',
  'web_search', 'web_open',
  'workspace_list', 'workspace_read', 'workspace_write', 'workspace_find',
  'skill_search', 'skill_load', 'skill_scripts', 'skill_read', 'skill_run_script', 'mcp_search', 'mcp_call', 'platform_list'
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

function validateSchemaLimits(toolName: string, schema: any, value: any, path = ''): void {
  if (!schema || typeof schema !== 'object' || value === undefined || value === null) return
  const label = path || '参数'
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      throw new Error(`工具「${toolName}」${label} 至少需要 ${schema.minItems} 项（当前 ${value.length} 项）`)
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      throw new Error(`工具「${toolName}」${label} 最多 ${schema.maxItems} 项（当前 ${value.length} 项）；请分批调用`)
    }
    if (schema.items && typeof schema.items === 'object') {
      value.forEach((item: any, index: number) => validateSchemaLimits(toolName, schema.items, item, `${label}[${index}]`))
    }
    return
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      throw new Error(`工具「${toolName}」${label} 不能小于 ${schema.minimum}（当前 ${value}）`)
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      throw new Error(`工具「${toolName}」${label} 不能大于 ${schema.maximum}（当前 ${value}）`)
    }
    return
  }
  if (typeof value === 'string') {
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      throw new Error(`工具「${toolName}」${label} 最多 ${schema.maxLength} 个字符（当前 ${value.length} 个）`)
    }
    return
  }
  if (typeof value === 'object' && schema.properties && typeof schema.properties === 'object') {
    for (const [key, propSchema] of Object.entries(schema.properties)) {
      if (value[key] !== undefined) validateSchemaLimits(toolName, propSchema, value[key], path ? `${path}.${key}` : key)
    }
  }
}

export class ToolGateway {
  async execute(ctx: ToolContext, name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const tool = TOOLS.find(item => item.name === name)
    if (!tool) throw new Error(`未知工具：${name}`)
    if (ctx.signal.aborted) throw new AgentCancelledError()
    const schema = (tool.inputSchema || {}) as any
    const input = args || {}
    const missing = (schema.required || []).filter((key: string) => input[key] === undefined || input[key] === null)
    if (missing.length) {
      const accepted = Object.keys(schema.properties || {})
      throw new Error(`工具「${name}」缺少必填参数：${missing.join('、')}。可用参数：${accepted.join('、') || '无'}`)
    }
    validateSchemaLimits(name, schema, input)
    return tool.run({ ...ctx, currentTool: name }, input)
  }
}