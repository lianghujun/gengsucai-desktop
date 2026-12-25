import fs from 'node:fs'
import path from 'node:path'
import type { LibraryDB } from '../db'
import type { AiOutlineApplyInput, AiOutlineBundle, AiProjectCastInput, AiCastView, AiOutlineShotPatch } from '../../shared/ai'
import { castRefRel, normalizeTransitionMs, transitionFromDirection } from '../../shared/ai'
import type { CapabilityList, SettingsState } from '../../shared/types'
import { adoptShotVideoResult, type AdoptVideoOutcome } from '../storyboard'
import { applyProjectConfigUpdate } from '../project-config'
import type { TaskWorkspaceManager } from '../task-workspace'
import type { IndividualDB } from '../individuals'
import { appLog } from '../logger'
import { getTasks } from '../tasks'
import { editUpdateCommand } from './edit'
import type { CommandActor, CommandChangeSet, CommandEntityRef } from './types'

export type ShotAudioTrackName = 'ambient' | 'music' | 'sfx'

const TRACK_LABELS: Record<ShotAudioTrackName, string> = { ambient: '背景', music: '音乐', sfx: '音效' }

function actorLabel(actor?: CommandActor): string {
  return actor?.kind === 'agent' ? 'agent' : 'user'
}

function ref(kind: CommandEntityRef['kind'], id: number | string, label?: string): CommandEntityRef {
  return label ? { kind, id, label } : { kind, id }
}

function changeSet(created: CommandEntityRef[] = [], updated: CommandEntityRef[] = [], deleted: CommandEntityRef[] = []): CommandChangeSet | undefined {
  return created.length || updated.length || deleted.length ? { created, updated, deleted } : undefined
}

function outlineNodeLabel(node: any): string {
  return node?.title || (node?.kind === 'episode' ? '剧集' : node?.kind === 'scene' ? '场次' : '镜头')
}

function expandRemovedNodes(nodes: AiOutlineBundle['nodes'], removeIds: number[]): Set<number> {
  const doomed = new Set<number>(removeIds)
  let grew = true
  while (grew) {
    grew = false
    for (const node of nodes) {
      const id = Number(node.id)
      if (node.parentId != null && doomed.has(Number(node.parentId)) && !doomed.has(id)) {
        doomed.add(id)
        grew = true
      }
    }
  }
  return doomed
}

export interface OutlineApplyCommandResult {
  bundle: AiOutlineBundle
  changed?: CommandChangeSet
  counts: { episodes: number; scenes: number; nodes: number; shots: number; cast: number }
  removed: number
}

export function outlineApplyCommand(input: {
  db: LibraryDB
  projectId: number
  input: AiOutlineApplyInput
  actor?: CommandActor
}): OutlineApplyCommandResult {
  const { db, projectId, actor } = input
  const before = db.getAiOutlineBundle(projectId)
  if (!before) throw new Error('项目不存在')
  const args = input.input || {}
  const removeIds = (Array.isArray(args.removeNodeIds) ? args.removeNodeIds : []).map(Number).filter(Number.isFinite)
  const doomed = new Set(removeIds)
  if (removeIds.length) {
    const removedNodes = expandRemovedNodes(before.nodes, removeIds)
    const doomedShots = new Set(before.shots.map(shot => Number(shot.outlineId)).filter(id => removedNodes.has(id)))
    const active = getTasks().filter(task => (task.status === 'running' || task.status === 'queued') && task.shotId != null && doomedShots.has(Number(task.shotId)))
    if (active.length) {
      const shotIds = [...new Set(active.map(task => Number(task.shotId)))]
      throw new Error(`镜头 ${shotIds.join('、')} 还有 ${active.length} 个生成任务运行/排队中；请先在任务中心等待完成或取消任务后再删除`)
    }
  }
  const payload: AiOutlineApplyInput = {
    ...args,
    nodes: (Array.isArray(args.nodes) ? args.nodes : []).filter(node => node?.id == null || !doomed.has(Number(node.id)))
  }
  const bundle = db.applyOutline(projectId, payload)
  if (!bundle) throw new Error('项目不存在')
  const beforeNodes = new Map((before.nodes || []).map(node => [Number(node.id), node]))
  const afterNodes = new Map(bundle.nodes.map(node => [Number(node.id), node]))
  const created = bundle.nodes
    .filter(node => !beforeNodes.has(Number(node.id)))
    .map(node => ref(node.kind as CommandEntityRef['kind'], node.id, outlineNodeLabel(node)))
  const deleted = (before.nodes || [])
    .filter(node => !afterNodes.has(Number(node.id)))
    .map(node => ref(node.kind as CommandEntityRef['kind'], node.id, outlineNodeLabel(node)))
  const updated = bundle.nodes
    .filter(node => {
      const old = beforeNodes.get(Number(node.id))
      return old && ['parentId', 'sort', 'title', 'synopsis', 'environment', 'sourceKind', 'sourceAssetId'].some(key => (old as any)[key] !== (node as any)[key])
        || (old && JSON.stringify(old.sceneState || null) !== JSON.stringify(node.sceneState || null))
    })
    .map(node => ref(node.kind as CommandEntityRef['kind'], node.id, outlineNodeLabel(node)))
  const kindCount = (value: string) => bundle.nodes.filter(node => node.kind === value).length
  const counts = {
    episodes: kindCount('episode'),
    scenes: kindCount('scene'),
    nodes: bundle.nodes.length,
    shots: bundle.shots.length,
    cast: bundle.cast.length
  }
  appLog('info', 'command.outline', '大纲变更', {
    projectId,
    actor: actorLabel(actor),
    created: created.length,
    updated: updated.length,
    deleted: deleted.length
  })
  return { bundle, changed: changeSet(created, updated, deleted), counts, removed: deleted.length }
}

export interface CastAddCommandResult {
  bundle: AiOutlineBundle
  role: AiOutlineBundle['cast'][number] | null
  created: boolean
  changed?: CommandChangeSet
}

export function castAddCommand(input: {
  db: LibraryDB
  projectId: number
  input: AiProjectCastInput
  actor?: CommandActor
}): CastAddCommandResult {
  const { db, projectId, actor } = input
  const castId = String(input.input.castId || '').trim()
  const name = String(input.input.name || '').trim()
  if (castId.startsWith('scene:')) throw new Error('场景角色随大纲场次自动生成；请用 outline_apply 增删场次')
  if (!castId) throw new Error('castId 不能为空')
  if (!name || /^(undefined|null|nan|无|未命名)$/i.test(name)) throw new Error('角色名不能为空或占位值；请填写真实名称')
  const before = db.getAiOutlineBundle(projectId)
  if (!before) throw new Error('项目不存在')
  const existed = before.cast.some(item => String(item.id) === castId)
  const bundle = db.addProjectCast(projectId, {
    castId,
    name,
    description: input.input.description == null ? null : String(input.input.description),
    kind: input.input.kind,
    voiceSpec: input.input.voiceSpec
  })
  if (!bundle) throw new Error('项目不存在')
  const role = bundle.cast.find(item => String(item.id) === castId) || null
  const entity = ref('cast', castId, role?.name || name)
  appLog('info', 'command.cast', existed ? '角色更新' : '角色新增', { projectId, actor: actorLabel(actor), castId })
  return { bundle, role, created: !existed, changed: existed ? changeSet([], [entity]) : changeSet([entity]) }
}

export interface CastRemoveCommandResult {
  bundle: AiOutlineBundle
  castId: string
  name: string
  changed?: CommandChangeSet
}

export function castRemoveCommand(input: {
  db: LibraryDB
  projectId: number
  castId: string
  force?: boolean
  actor?: CommandActor
}): CastRemoveCommandResult {
  const { db, projectId, actor } = input
  const castId = String(input.castId || '').trim()
  if (!castId) throw new Error('castId 不能为空')
  const before = db.getAiOutlineBundle(projectId)
  if (!before) throw new Error('项目不存在')
  const role = before.cast.find(item => String(item.id) === castId)
  if (!role) throw new Error('角色不存在')
  if (castId.startsWith('scene:') || role.sceneNodeId != null) throw new Error('场景角色随大纲场次自动生成；请用 outline_apply 删除场次')
  const force = input.force === true
  if (!force) {
    const usage = db.getProjectCastUsage(projectId, castId)
    if (usage.shotRefs.length) throw new Error(`角色仍被 ${usage.shotRefs.length} 个镜头引用；请先移除引用。`)
  }
  const bundle = db.removeProjectCast(projectId, castId, force)
  if (!bundle) throw new Error('角色不存在')
  appLog('info', 'command.cast', '角色删除', { projectId, actor: actorLabel(actor), castId, force })
  return { bundle, castId, name: role.name, changed: changeSet([], [], [ref('cast', castId, role.name)]) }
}

export interface CastVoiceSetCommandResult {
  bundle: AiOutlineBundle
  castId: string
  name: string
  voiceRel: string | null
  changed?: CommandChangeSet
}

export function castVoiceSetCommand(input: {
  db: LibraryDB
  projectId: number
  castId: string
  sourceFile: string | null
  actor?: CommandActor
}): CastVoiceSetCommandResult {
  const { db, projectId, actor } = input
  const castId = String(input.castId || '').trim()
  if (!castId) throw new Error('castId 不能为空')
  const before = db.getAiOutlineBundle(projectId)
  if (!before) throw new Error('项目不存在')
  const role = before.cast.find(item => String(item.id) === castId)
  if (!role) throw new Error('角色不存在')
  if (input.sourceFile) {
    if (!fs.existsSync(input.sourceFile) || !fs.statSync(input.sourceFile).isFile()) throw new Error('音色参考音频文件不存在')
  }
  const bundle = db.setProjectCastVoice(projectId, castId, input.sourceFile)
  if (!bundle) throw new Error('角色不存在')
  const afterRole = bundle.cast.find(item => String(item.id) === castId)
  const voiceRel = afterRole?.voiceRel ?? null
  const changed = (role.voiceRel ?? null) !== voiceRel ? changeSet([], [ref('cast', castId, role.name)]) : undefined
  if (changed) {
    appLog('info', 'command.cast', input.sourceFile ? '设置角色音色' : '清除角色音色', { projectId, actor: actorLabel(actor), castId })
  }
  return { bundle, castId, name: role.name, voiceRel, changed }
}

export interface ShotAudioTrackAddCommandResult {
  outlineId: number
  track: ShotAudioTrackName
  label: string
  rows: any[]
  changed?: CommandChangeSet
}

export function shotAudioTrackAddCommand(input: {
  db: LibraryDB
  projectId: number
  outlineId: number
  track: string
  filePath: string
  actor?: CommandActor
}): ShotAudioTrackAddCommandResult {
  const { db, projectId, actor } = input
  const outlineId = Number(input.outlineId)
  const bundle = db.getAiOutlineBundle(projectId)
  if (!bundle) throw new Error('项目不存在')
  if (!Number.isInteger(outlineId) || !bundle.shots.some(shot => Number(shot.outlineId) === outlineId)) throw new Error(`镜头 ${outlineId} 不存在`)
  const track = ['ambient', 'music', 'sfx'].includes(String(input.track)) ? String(input.track) as ShotAudioTrackName : null
  if (!track) throw new Error('镜头音轨只支持背景、音乐、音效，不支持台词音频')
  const filePath = String(input.filePath || '')
  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) throw new Error('音频文件不存在')
  if (!/\.(wav|mp3|m4a|flac|ogg|opus)$/i.test(filePath)) throw new Error('只接受音频文件（wav/mp3/m4a/flac/ogg/opus）')
  if (fs.statSync(filePath).size > 100 * 1024 * 1024) throw new Error('音频文件超过 100MB')
  const rows = db.addShotAudioTrack(projectId, outlineId, track, filePath)
  if (!rows) throw new Error('音轨添加失败')
  const label = TRACK_LABELS[track]
  appLog('info', 'command.audio', '添加镜头音轨', { projectId, actor: actorLabel(actor), outlineId, track, file: path.basename(filePath) })
  return {
    outlineId,
    track,
    label,
    rows,
    changed: changeSet([], [ref('shot', outlineId, `镜头 ${outlineId}`)])
  }
}

export interface ShotAudioTrackRemoveCommandResult {
  outlineId: number
  track: ShotAudioTrackName
  label: string
  name: string
  tracks: any[]
  changed?: CommandChangeSet
}

export function shotAudioTrackRemoveCommand(input: {
  db: LibraryDB
  projectId: number
  trackId: number
  actor?: CommandActor
}): ShotAudioTrackRemoveCommandResult {
  const { db, projectId, actor } = input
  const trackId = Number(input.trackId)
  if (!Number.isInteger(trackId) || trackId <= 0) throw new Error('缺少音轨编号 trackId')
  const row = db.db.prepare('SELECT outline_id, track, name FROM ai_shot_audio_tracks WHERE id = ? AND project_id = ?').get(trackId, projectId) as { outline_id: number; track: string; name: string | null } | undefined
  if (!row) throw new Error('音频轨道不存在')
  const ok = db.removeShotAudioTrack(projectId, trackId)
  if (!ok) throw new Error('音频轨道不存在')
  const outlineId = Number(row.outline_id)
  const track = (['ambient', 'music', 'sfx'].includes(row.track) ? row.track : 'ambient') as ShotAudioTrackName
  const tracks = db.listShotAudioTracks(projectId, outlineId)
  appLog('info', 'command.audio', '移除镜头音轨', { projectId, actor: actorLabel(actor), outlineId, trackId })
  return {
    outlineId,
    track,
    label: TRACK_LABELS[track],
    name: String(row.name || ''),
    tracks,
    changed: changeSet([], [ref('shot', outlineId, `镜头 ${outlineId}`)])
  }
}

export interface ShotResultAdoptCommandResult extends AdoptVideoOutcome {
  changed?: CommandChangeSet
}

export async function shotResultAdoptCommand(input: {
  db: LibraryDB
  settings: SettingsState
  projectId: number
  outlineId: number
  resultId: number
  actor?: CommandActor
}): Promise<ShotResultAdoptCommandResult> {
  const { db, settings, projectId, actor } = input
  const outlineId = Number(input.outlineId)
  const resultId = Number(input.resultId)
  if (!Number.isInteger(outlineId) || outlineId <= 0) throw new Error('缺少镜头 outlineId')
  if (!Number.isInteger(resultId) || resultId <= 0) throw new Error('缺少候选 resultId')
  const bundle = db.getAiOutlineBundle(projectId)
  if (!bundle) throw new Error('项目不存在')
  if (!bundle.shots.some(shot => Number(shot.outlineId) === outlineId)) throw new Error(`镜头 ${outlineId} 不存在`)
  const outcome = await adoptShotVideoResult(db, settings, projectId, outlineId, resultId)
  appLog('info', 'command.result', '采用镜头候选', { projectId, actor: actorLabel(actor), outlineId, resultId })
  return { ...outcome, changed: changeSet([], [ref('shot', outlineId, `镜头 ${outlineId}`)]) }
}

export interface ShotResultRejectCommandResult {
  changedCount: number
  ids: number[]
  changed?: CommandChangeSet
}

export function shotResultRejectCommand(input: {
  db: LibraryDB
  projectId: number
  ids: number[]
  rejected?: boolean
  actor?: CommandActor
}): ShotResultRejectCommandResult {
  const { db, projectId, actor } = input
  const ids = [...new Set((Array.isArray(input.ids) ? input.ids : []).map(Number).filter(id => Number.isInteger(id) && id > 0))]
  if (!ids.length) throw new Error('没有要淘汰的候选')
  const rejected = input.rejected !== false
  const rows = db.projectShotResultRows(projectId) as any[]
  const targets = ids
    .map(id => rows.find((row: any) => Number(row.id) === id && String(row.kind) === 'video'))
    .filter(Boolean)
  if (!targets.length) throw new Error('没有可淘汰的视频候选')
  const changedIds: number[] = []
  for (const row of targets) {
    if ((Number(row.rejected) === 1) === rejected) continue
    if (db.rejectShotResult(projectId, Number(row.id), rejected)) changedIds.push(Number(row.id))
  }
  if (changedIds.length) {
    appLog('info', 'command.result', rejected ? '淘汰镜头候选' : '恢复镜头候选', { projectId, actor: actorLabel(actor), ids: changedIds })
  }
  return {
    changedCount: changedIds.length,
    ids: changedIds,
    changed: changeSet([], [], changedIds.map(id => ref('task', id)))
  }
}

export interface ShotResultRemoveCommandResult {
  removed: number
  ids: number[]
  outlineIds: number[]
  adoptedFallbacks: { outlineId: number; resultId: number }[]
  warnings: string[]
  changed?: CommandChangeSet
}

export async function shotResultRemoveCommand(input: {
  db: LibraryDB
  settings: SettingsState
  projectId: number
  ids: number[]
  actor?: CommandActor
}): Promise<ShotResultRemoveCommandResult> {
  const { db, settings, projectId, actor } = input
  const list = [...new Set((Array.isArray(input.ids) ? input.ids : []).map(Number).filter(id => Number.isInteger(id) && id > 0))]
  if (!list.length) throw new Error('没有要删除的结果')
  const rows = db.projectShotResultRows(projectId) as any[]
  const existing = rows.filter((row: any) => list.includes(Number(row.id)))
  const adoptedOutlines = [...new Set(existing
    .filter((row: any) => String(row.kind) === 'video' && Number(row.adopted) === 1)
    .map((row: any) => Number(row.outline_id))
    .filter(outlineId => Number.isInteger(outlineId)))]
  const removed = db.deleteShotResults(projectId, list)
  const ids = existing.map((row: any) => Number(row.id))
  const outlineIds = [...new Set(existing.map((row: any) => Number(row.outline_id)).filter(outlineId => Number.isInteger(outlineId)))]
  const adoptedFallbacks: { outlineId: number; resultId: number }[] = []
  const warnings: string[] = []
  for (const outlineId of adoptedOutlines) {
    const candidates = db.shotResults(projectId, outlineId)
      .filter((row: any) => String(row.kind) === 'video' && Number(row.rejected) !== 1)
    if (!candidates.length) continue
    for (const fallback of candidates) {
      try {
        const outcome = await adoptShotVideoResult(db, settings, projectId, outlineId, Number(fallback.id))
        adoptedFallbacks.push({ outlineId, resultId: Number(outcome.resultId) })
        warnings.push(...outcome.warnings)
        break
      } catch (error: any) {
        warnings.push(`镜头 ${outlineId} 自动采用备用候选 #${fallback.id} 失败：${error?.message || error}`)
      }
    }
  }
  if (removed) {
    appLog('info', 'command.result', '删除镜头结果', {
      projectId,
      actor: actorLabel(actor),
      removed,
      adoptedFallbacks: adoptedFallbacks.length
    })
  }
  const updated = adoptedFallbacks.map(item => ref('shot', item.outlineId, `镜头 ${item.outlineId}`))
  return {
    removed,
    ids,
    outlineIds,
    adoptedFallbacks,
    warnings,
    changed: changeSet([], updated, ids.map(id => ref('task', id)))
  }
}

export interface CastRefAddCommandResult {
  bundle: AiOutlineBundle
  castId: string
  name: string
  relPath: string
  view: AiCastView | null
  sheet: boolean
  refs: any[]
  changed?: CommandChangeSet
}

export function castRefAddCommand(input: {
  db: LibraryDB
  projectId: number
  castId: string
  sourceFile: string
  view?: string | null
  sheet?: boolean
  actor?: CommandActor
}): CastRefAddCommandResult {
  const { db, projectId, actor } = input
  const castId = String(input.castId || '').trim()
  if (!castId) throw new Error('castId 不能为空')
  const before = db.getAiOutlineBundle(projectId)
  if (!before) throw new Error('项目不存在')
  const role = before.cast.find(item => String(item.id) === castId)
  if (!role) throw new Error('角色不存在')
  const sourceFile = String(input.sourceFile || '')
  if (!sourceFile || !fs.existsSync(sourceFile) || !fs.statSync(sourceFile).isFile()) throw new Error('参考图片不存在')
  if (!/\.(png|jpe?g|webp)$/i.test(sourceFile)) throw new Error('只接受 png/jpg/webp 图片')
  const rawView = input.view == null ? '' : String(input.view)
  if (rawView && !['head', 'front', 'side', 'back'].includes(rawView)) throw new Error('参考图视图只支持 head/front/side/back')
  const view = rawView ? rawView as AiCastView : null
  const bundle = db.addProjectCastRef(projectId, castId, sourceFile, { view, sheet: input.sheet === true })
  if (!bundle) throw new Error('参考图写入失败')
  const updated = bundle.cast.find(item => String(item.id) === castId)
  const refs = Array.isArray(updated?.refs) ? updated!.refs : []
  const last = refs[refs.length - 1] || null
  const relPath = castRefRel(last as any)
  const sheet = Boolean(last && typeof last === 'object' && (last as any).sheet)
  appLog('info', 'command.cast', '添加角色参考图', { projectId, actor: actorLabel(actor), castId, view: view || null, sheet })
  return { bundle, castId, name: role.name || castId, relPath, view, sheet, refs, changed: changeSet([], [ref('cast', castId, role.name)]) }
}

export interface CastRefRemoveCommandResult {
  bundle: AiOutlineBundle
  castId: string
  name: string
  removed: string[]
  missing: string[]
  changed?: CommandChangeSet
}

export function castRefRemoveCommand(input: {
  db: LibraryDB
  projectId: number
  castId: string
  relPaths: string[]
  actor?: CommandActor
}): CastRefRemoveCommandResult {
  const { db, projectId, actor } = input
  const castId = String(input.castId || '').trim()
  if (!castId) throw new Error('castId 不能为空')
  const list = [...new Set((Array.isArray(input.relPaths) ? input.relPaths : []).map(rel => String(rel || '').trim()).filter(Boolean))]
  if (!list.length) throw new Error('没有要移除的参考图')
  const before = db.getAiOutlineBundle(projectId)
  if (!before) throw new Error('项目不存在')
  const role = before.cast.find(item => String(item.id) === castId)
  if (!role) throw new Error('角色不存在')
  const current = new Set((Array.isArray(role.refs) ? role.refs : []).map(rel => castRefRel(rel as any)).filter(Boolean))
  const removed = list.filter(rel => current.has(rel))
  const missing = list.filter(rel => !current.has(rel))
  if (!removed.length) throw new Error('指定的参考图不存在或已移除')
  let bundle = before
  for (const rel of removed) {
    const next = db.removeProjectCastRef(projectId, castId, rel)
    if (next) bundle = next
  }
  appLog('info', 'command.cast', '移除角色参考图', { projectId, actor: actorLabel(actor), castId, removed: removed.length })
  return {
    bundle,
    castId,
    name: role.name || castId,
    removed,
    missing,
    changed: changeSet([], [ref('cast', castId, role.name)])
  }
}

export interface OutlineShotUpdateCommandResult {
  bundle: AiOutlineBundle
  shots: AiOutlineBundle['shots']
  warnings: string[]
  changed?: CommandChangeSet
}

export async function outlineShotUpdateCommand(input: {
  db: LibraryDB
  settings: SettingsState
  projectId: number
  tasks: { outlineId: number; patch: AiOutlineShotPatch }[]
  actor?: CommandActor
}): Promise<OutlineShotUpdateCommandResult> {
  const { db, settings, projectId, actor } = input
  const tasks = Array.isArray(input.tasks) ? input.tasks : []
  if (!tasks.length) throw new Error('缺少要更新的镜头')
  const before = db.getAiOutlineBundle(projectId)
  if (!before) throw new Error('项目不存在')
  for (const task of tasks) {
    const outlineId = Number(task.outlineId)
    if (!Number.isInteger(outlineId) || outlineId <= 0) throw new Error(`镜头 ${task.outlineId ?? ''} 不存在`)
    if ((task.patch as Record<string, unknown> | undefined)?.title !== undefined) throw new Error('分镜没有名称，不支持 title；只保留集/场标题')
  }
  const missing = tasks.map(task => Number(task.outlineId)).filter(id => !before.shots.some(shot => Number(shot.outlineId) === id))
  if (missing.length) throw new Error(`镜头 ${[...new Set(missing)].join('、')} 不存在`)
  let bundle = before
  const shots: AiOutlineBundle['shots'] = []
  for (const task of tasks) {
    const next = db.updateOutlineShot(projectId, Number(task.outlineId), task.patch)
    const shot = next?.shots.find(item => Number(item.outlineId) === Number(task.outlineId))
    if (!next || !shot) throw new Error(`镜头 ${task.outlineId} 更新失败`)
    bundle = next
    shots.push(shot)
  }
  const edges = new Map<number, { type: string; transitionMs: number }>()
  for (const task of tasks) {
    const transition = task.patch?.direction?.transition
    if (!transition) continue
    const edge = transitionFromDirection({ transition })
    if (!edge) continue
    edges.set(Number(task.outlineId), { type: edge.type, transitionMs: normalizeTransitionMs(edge.durationMs) })
  }
  const warnings: string[] = []
  if (edges.size) {
    try {
      const edit = db.edit.getBundle(projectId)
      const targets = tasks.map(task => Number(task.outlineId)).filter(id => edit.shots.some(item => item.outlineId === id))
      if (targets.length) {
        await editUpdateCommand({
          db,
          settings,
          projectId,
          patch: {
            baseVersion: edit.version,
            shots: targets.map(id => {
              const edge = edges.get(id)
              return edge
                ? { outlineId: id, transition: edge.type as any, transitionMs: edge.transitionMs }
                : { outlineId: id }
            })
          },
          actor
        })
      }
    } catch (error: any) {
      warnings.push(`镜头调度已保存，但同步成片装配转场失败：${error?.message || error}`)
    }
  }
  appLog('info', 'command.shot', '更新镜头', {
    projectId,
    actor: actorLabel(actor),
    shots: shots.map(shot => Number(shot.outlineId)),
    fields: [...new Set(tasks.flatMap(task => Object.keys(task.patch || {})))]
  })
  return {
    bundle,
    shots,
    warnings,
    changed: changeSet([], shots.map(shot => ref('shot', shot.outlineId, `镜头 ${shot.outlineId}`)))
  }
}

export interface ProjectUpdateCommandResult {
  project: NonNullable<ReturnType<LibraryDB['updateAiProject']>>
  configResult: ReturnType<typeof applyProjectConfigUpdate> | null
  scriptNote: string
  changed?: CommandChangeSet
}

export function projectUpdateCommand(input: {
  db: LibraryDB
  projectId: number
  patch: Record<string, unknown>
  settings: SettingsState
  capabilities?: CapabilityList | null
  taskWorkspace?: TaskWorkspaceManager | null
  sourceScriptText?: string
  actor?: CommandActor
}): ProjectUpdateCommandResult {
  const { db, projectId, settings, actor } = input
  const rawPatch = input.patch && typeof input.patch === 'object' ? input.patch : {}
  if (rawPatch.videoPromptProfile !== undefined) {
    throw new Error('videoPromptProfile 由项目视频通道自动推导，不能直接设置；要切换提示词格式请用 media_route_list 查看可用视频通道后修改 videoRouteId')
  }
  if (rawPatch.videoAudioMode !== undefined) {
    throw new Error('项目只支持视频原生声（native），不做静音后配与后配音，不提供声音模式设置')
  }
  const basicKeys = ['name', 'projectType', 'aspectRatio', 'resolution', 'note'] as const
  const configKeys = ['chatModelId', 'imageRouteId', 'videoRouteId', 'audioRouteId'] as const
  const basicPatch: Record<string, unknown> = {}
  const configPatch: Record<string, unknown> = {}
  for (const key of basicKeys) if (rawPatch[key] !== undefined) basicPatch[key] = rawPatch[key]
  for (const key of configKeys) if (rawPatch[key] !== undefined) configPatch[key] = rawPatch[key]
  let configResult: ReturnType<typeof applyProjectConfigUpdate> | null = null
  if (Object.keys(configPatch).length) {
    configResult = applyProjectConfigUpdate(db, projectId, configPatch as any, settings, input.capabilities ?? null, input.taskWorkspace ?? null)
  }
  let scriptNote = ''
  if (input.sourceScriptText !== undefined) {
    if (input.sourceScriptText.length > 4 * 1024 * 1024) throw new Error('原剧本超过 4MB；请确认文件后重试')
    const saved = db.setProjectSourceScript(projectId, input.sourceScriptText)
    if (!saved) throw new Error('项目不存在')
    scriptNote = saved.text ? `原剧本 ${saved.chars} 字${saved.changed ? '' : '（内容未变）'}` : '原剧本已清除'
  }
  const project = Object.keys(basicPatch).length
    ? db.updateAiProject(projectId, basicPatch as any)
    : db.getAiProject(projectId)
  if (!project) throw new Error('项目不存在')
  appLog('info', 'command.project', '更新项目设置', {
    projectId,
    actor: actorLabel(actor),
    fields: [...new Set([...Object.keys(rawPatch), ...(input.sourceScriptText !== undefined ? ['sourceScript'] : [])])],
    configChanged: Boolean(configResult?.changed),
    invalidated: configResult?.invalidated || 0
  })
  return {
    project,
    configResult,
    scriptNote,
    changed: changeSet([], [ref('project', project.id, project.name)])
  }
}

export interface ShotKeyframesAddCommandResult {
  bundle: AiOutlineBundle
  outlineId: number
  added: string[]
  refs: any[]
  changed?: CommandChangeSet
}

export function shotKeyframesAddCommand(input: {
  db: LibraryDB
  projectId: number
  outlineId: number
  files: string[]
  actor?: CommandActor
}): ShotKeyframesAddCommandResult {
  const { db, projectId, actor } = input
  const outlineId = Number(input.outlineId)
  if (!Number.isInteger(outlineId) || outlineId <= 0) throw new Error('缺少镜头 outlineId')
  const before = db.getAiOutlineBundle(projectId)
  if (!before) throw new Error('项目不存在')
  const shot = before.shots.find(item => Number(item.outlineId) === outlineId)
  if (!shot) throw new Error(`镜头 ${outlineId} 不存在`)
  const files = (Array.isArray(input.files) ? input.files : []).map(file => String(file || '')).filter(Boolean)
  if (!files.length) throw new Error('只接受 png/jpg/webp 图片')
  for (const file of files) {
    if (!/\.(png|jpe?g|webp)$/i.test(file)) throw new Error('只接受 png/jpg/webp 图片')
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`关键帧图片不存在：${path.basename(file)}`)
  }
  const beforeCount = Array.isArray(shot.keyframes) ? shot.keyframes.length : 0
  const bundle = db.addShotKeyframes(projectId, outlineId, files)
  if (!bundle) throw new Error(`镜头 ${outlineId} 不存在`)
  const updated = bundle.shots.find(item => Number(item.outlineId) === outlineId)
  const keyframes = Array.isArray(updated?.keyframes) ? updated.keyframes : []
  const added = keyframes.slice(beforeCount).map((frame: any) => String(frame?.rel || '')).filter(Boolean)
  if (!added.length) throw new Error('关键帧未写入')
  appLog('info', 'command.shot', '导入关键帧', { projectId, actor: actorLabel(actor), outlineId, count: added.length })
  return {
    bundle,
    outlineId,
    added,
    refs: keyframes,
    changed: changeSet([], [ref('shot', outlineId, `镜头 ${outlineId}`)])
  }
}

export interface ShotFrameApplyCommandResult {
  outlineId: number
  slot: 'first' | 'last'
  relPath: string | null
  absPath: string
  changed?: CommandChangeSet
}

export function shotFrameApplyCommand(input: {
  db: LibraryDB
  projectId: number
  outlineId: number
  slot: string
  filePath: string
  actor?: CommandActor
}): ShotFrameApplyCommandResult {
  const { db, projectId, actor } = input
  const outlineId = Number(input.outlineId)
  if (!Number.isInteger(outlineId) || outlineId <= 0) throw new Error('缺少镜头 outlineId')
  const bundle = db.getAiOutlineBundle(projectId)
  if (!bundle) throw new Error('项目不存在')
  if (!bundle.shots.some(item => Number(item.outlineId) === outlineId)) throw new Error(`镜头 ${outlineId} 不存在`)
  const file = String(input.filePath || '')
  if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error('帧图片不存在')
  if (!/\.(png|jpe?g|webp)$/i.test(file)) throw new Error('只接受 png/jpg/webp 图片')
  const slot = input.slot === 'last' ? 'last' : 'first'
  const ext = (path.extname(file).toLowerCase() || '.png').replace(/[^.a-z0-9]/g, '')
  const rel = `ai-projects/${projectId}/frames/frame-${outlineId}-${slot}-${Date.now()}${ext}`
  const abs = path.resolve(db.root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.copyFileSync(file, abs)
  const next = db.updateOutlineShot(projectId, outlineId, slot === 'last' ? { lastRel: rel } : { firstRel: rel })
  if (!next) throw new Error('帧写回失败')
  const updated = next.shots.find(item => Number(item.outlineId) === outlineId)
  appLog('info', 'command.shot', '写回镜头帧', { projectId, actor: actorLabel(actor), outlineId, slot })
  return {
    outlineId,
    slot,
    relPath: slot === 'last' ? updated?.lastRel || null : updated?.firstRel || null,
    absPath: abs,
    changed: changeSet([], [ref('shot', outlineId, `镜头 ${outlineId}`)])
  }
}

export interface CastPrecipitateCommandResult {
  assetIds?: number[]
  individualId?: number
}

export async function castPrecipitateCommand(input: {
  db: LibraryDB
  projectId: number
  castId: string
  individualsDb?: IndividualDB | null
  importLibraryFiles?: (files: string[]) => Promise<number[]>
  actor?: CommandActor
}): Promise<CastPrecipitateCommandResult> {
  const { db, projectId, actor } = input
  const castId = String(input.castId || '').trim()
  if (!castId) throw new Error('castId 不能为空')
  const bundle = db.getAiOutlineBundle(projectId)
  if (!bundle) throw new Error('项目不存在')
  const role = bundle.cast.find(item => String(item.id) === castId)
  if (!role) throw new Error('角色不存在')
  if (role.kind === 'scene') {
    if (!input.importLibraryFiles) throw new Error('素材库未打开')
    const files = (role.refs || [])
      .map((item: any) => path.join(db.root, typeof item === 'string' ? item : item.relPath))
      .filter((file: string) => fs.existsSync(file))
    if (!files.length) throw new Error('该场景还没有参考图')
    const ids = await input.importLibraryFiles(files)
    appLog('info', 'command.cast', '场景角色加入素材库', { projectId, actor: actorLabel(actor), castId, count: ids.length })
    return { assetIds: ids }
  }
  if (!input.individualsDb) throw new Error('个体库未打开')
  const record = input.individualsDb.create({
    name: role.name || role.id,
    alias: '',
    entityType: role.kind === 'prop' ? 'prop' : 'person',
    description: role.description || '',
    traits: [],
    rights: ''
  })
  const slots = ['head', 'front', 'side', 'back'] as const
  ;(role.refs || []).slice(0, 4).forEach((item: any, index: number) => {
    const abs = path.join(db.root, typeof item === 'string' ? item : item.relPath)
    const view = typeof item === 'string' ? null : (item.view || null)
    if (fs.existsSync(abs)) input.individualsDb!.importView(record.id, view || slots[index], abs, { source: 'manual' })
  })
  if (role.voiceRel) {
    const voiceAbs = path.join(db.root, role.voiceRel)
    if (fs.existsSync(voiceAbs)) input.individualsDb.setVoice(record.id, voiceAbs, { source: 'manual', spec: (role.voiceSpec || null) as any })
    else if (role.voiceSpec) input.individualsDb.setVoiceSpec(record.id, role.voiceSpec as any)
  } else if (role.voiceSpec) {
    input.individualsDb.setVoiceSpec(record.id, role.voiceSpec as any)
  }
  appLog('info', 'command.cast', '角色加入素材库', { projectId, actor: actorLabel(actor), castId, individualId: record.id })
  return { individualId: record.id }
}
