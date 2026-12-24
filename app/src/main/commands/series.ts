import fs from 'node:fs'
import type { LibraryDB } from '../db'
import type { AiCastView, AiSeriesCast, AiSeriesSummary } from '../../shared/ai'
import { castRefRel } from '../../shared/ai'
import type { SeriesCastInput } from '../series'
import { appLog } from '../logger'
import type { CommandActor, CommandChangeSet, CommandEntityRef } from './types'

function actorLabel(actor?: CommandActor): string {
  return actor?.kind === 'agent' ? 'agent' : 'user'
}

function ref(kind: CommandEntityRef['kind'], id: number | string, label?: string): CommandEntityRef {
  return label ? { kind, id, label } : { kind, id }
}

function changeSet(created: CommandEntityRef[] = [], updated: CommandEntityRef[] = [], deleted: CommandEntityRef[] = []): CommandChangeSet | undefined {
  return created.length || updated.length || deleted.length ? { created, updated, deleted } : undefined
}

function requireSeries(db: LibraryDB, id: number): AiSeriesSummary {
  const series = db.series.get(Number(id))
  if (!series) throw new Error('系列不存在')
  return series
}

function requireCast(series: AiSeriesSummary, castId: string): AiSeriesCast {
  const cast = series.cast.find(item => item.id === castId)
  if (!cast) throw new Error(`系列角色不存在。可用角色：${series.cast.map(item => `${item.name}（${item.id}）`).slice(0, 20).join('、') || '无'}`)
  return cast
}

export interface SeriesCreateCommandResult {
  series: AiSeriesSummary
  changed?: CommandChangeSet
}

export function seriesCreateCommand(input: { db: LibraryDB; name: string; note?: string; actor?: CommandActor }): SeriesCreateCommandResult {
  const series = input.db.series.create(String(input.name || ''), String(input.note || ''))
  appLog('info', 'command.series', '新建系列', { seriesId: series.id, actor: actorLabel(input.actor) })
  return { series, changed: changeSet([ref('series', series.id, series.name)]) }
}

export interface SeriesUpdateCommandResult {
  series: AiSeriesSummary
  changed?: CommandChangeSet
}

export function seriesUpdateCommand(input: {
  db: LibraryDB
  seriesId: number
  patch: { name?: string; note?: string; worldview?: string; visual?: unknown }
  actor?: CommandActor
}): SeriesUpdateCommandResult {
  const before = requireSeries(input.db, input.seriesId)
  const series = input.db.series.update(Number(input.seriesId), input.patch)
  appLog('info', 'command.series', '更新系列设定', { seriesId: series.id, actor: actorLabel(input.actor), fields: Object.keys(input.patch || {}) })
  return { series, changed: changeSet([], [ref('series', series.id, series.name || before.name)]) }
}

export interface SeriesRemoveCommandResult {
  removed: boolean
  series: AiSeriesSummary | null
  changed?: CommandChangeSet
}

export function seriesRemoveCommand(input: { db: LibraryDB; seriesId: number; actor?: CommandActor }): SeriesRemoveCommandResult {
  const before = input.db.series.get(Number(input.seriesId))
  const removed = input.db.series.remove(Number(input.seriesId))
  if (removed) appLog('info', 'command.series', '删除系列', { seriesId: input.seriesId, actor: actorLabel(input.actor) })
  return {
    removed,
    series: before,
    changed: removed ? changeSet([], [], [ref('series', Number(input.seriesId), before?.name)]) : undefined
  }
}

export interface SeriesAssignCommandResult {
  series: AiSeriesSummary | null
  changed?: CommandChangeSet
}

export function seriesAssignCommand(input: {
  db: LibraryDB
  projectId: number
  seriesId: number | null
  episodeNo?: number | null
  actor?: CommandActor
}): SeriesAssignCommandResult {
  const project = input.db.getAiProject(Number(input.projectId))
  if (!project) throw new Error('项目不存在')
  const series = input.db.series.assign(Number(input.projectId), input.seriesId == null ? null : Number(input.seriesId), input.episodeNo == null ? null : Number(input.episodeNo))
  const updated = [ref('project', Number(input.projectId), project.name)]
  if (series) updated.push(ref('series', series.id, series.name))
  appLog('info', 'command.series', series ? '项目归入系列' : '项目移出系列', {
    projectId: input.projectId,
    seriesId: series?.id || null,
    actor: actorLabel(input.actor)
  })
  return { series, changed: changeSet([], updated) }
}

export interface SeriesMoveCommandResult {
  series: AiSeriesSummary
  projectId: number
  changed?: CommandChangeSet
}

export function seriesMoveCommand(input: {
  db: LibraryDB
  projectId: number
  direction: 'up' | 'down'
  actor?: CommandActor
}): SeriesMoveCommandResult {
  const projectId = Number(input.projectId)
  const project = input.db.getAiProject(projectId)
  if (!project) throw new Error('项目不存在')
  const direction = input.direction === 'down' ? 'down' : 'up'
  const series = input.db.series.move(projectId, direction)
  const episode = series.episodes.find(item => item.projectId === projectId)
  appLog('info', 'command.series', '调整系列集顺序', { seriesId: series.id, projectId, direction, actor: actorLabel(input.actor) })
  return {
    series,
    projectId,
    changed: changeSet([], [ref('project', projectId, episode?.name || project.name), ref('series', series.id, series.name)])
  }
}

export interface SeriesCastSaveCommandResult {
  series: AiSeriesSummary
  cast: AiSeriesCast | null
  created: boolean
  changed?: CommandChangeSet
}

export function seriesCastSaveCommand(input: {
  db: LibraryDB
  seriesId: number
  input: SeriesCastInput
  actor?: CommandActor
}): SeriesCastSaveCommandResult {
  const before = requireSeries(input.db, input.seriesId)
  const castId = String(input.input.castId || '').trim()
  const name = String(input.input.name || '').trim()
  const existing = castId
    ? before.cast.find(item => item.id === castId)
    : before.cast.find(item => item.name === name)
  const series = input.db.series.castSave(Number(input.seriesId), input.input)
  const cast = castId
    ? series.cast.find(item => item.id === castId) || null
    : series.cast.find(item => item.name === name) || null
  appLog('info', 'command.series', existing ? '更新系列角色' : '新增系列角色', {
    seriesId: series.id,
    castId: cast?.id || castId,
    actor: actorLabel(input.actor)
  })
  return {
    series,
    cast,
    created: !existing,
    changed: existing
      ? changeSet([], [ref('cast', cast?.id || castId, cast?.name || name)])
      : changeSet([ref('cast', cast?.id || castId, cast?.name || name)])
  }
}

export interface SeriesCastRemoveCommandResult {
  series: AiSeriesSummary
  cast: AiSeriesCast
  changed?: CommandChangeSet
}

export function seriesCastRemoveCommand(input: {
  db: LibraryDB
  seriesId: number
  castId: string
  actor?: CommandActor
}): SeriesCastRemoveCommandResult {
  const series = requireSeries(input.db, input.seriesId)
  const castId = String(input.castId || '')
  const cast = requireCast(series, castId)
  const next = input.db.series.castRemove(Number(input.seriesId), castId)
  appLog('info', 'command.series', '删除系列角色', { seriesId: series.id, castId, actor: actorLabel(input.actor) })
  return { series: next, cast, changed: changeSet([], [], [ref('cast', castId, cast.name)]) }
}

export interface SeriesImportCastCommandResult {
  series: AiSeriesSummary
  project: { id: number; name: string }
  result: { created: number; skipped: number }
  changed?: CommandChangeSet
}

export function seriesImportCastCommand(input: {
  db: LibraryDB
  seriesId: number
  projectId: number
  actor?: CommandActor
}): SeriesImportCastCommandResult {
  const series = requireSeries(input.db, input.seriesId)
  const project = input.db.getAiProject(Number(input.projectId))
  if (!project) throw new Error('来源项目不存在')
  if (Number(project.seriesId) !== series.id) throw new Error('来源项目不属于该系列；请传入该系列内的集')
  const result = input.db.series.importCast(series.id, project.id)
  const next = requireSeries(input.db, series.id)
  appLog('info', 'command.series', '从项目导入系列角色', {
    seriesId: series.id,
    projectId: project.id,
    created: result.created,
    skipped: result.skipped,
    actor: actorLabel(input.actor)
  })
  return {
    series: next,
    project: { id: project.id, name: project.name },
    result,
    changed: result.created ? changeSet([], [ref('series', series.id, series.name)]) : undefined
  }
}

export interface SeriesApplyCastCommandResult {
  series: AiSeriesSummary
  project: { id: number; name: string } | null
  applied: number
  changed?: CommandChangeSet
}

export function seriesApplyCastCommand(input: {
  db: LibraryDB
  projectId: number
  seriesId: number
  castIds?: string[]
  actor?: CommandActor
}): SeriesApplyCastCommandResult {
  const series = requireSeries(input.db, input.seriesId)
  const project = input.db.getAiProject(Number(input.projectId))
  const applied = input.db.series.applyCast(Number(input.projectId), series.id, input.castIds)
  appLog('info', 'command.series', '系列角色拷入项目', {
    seriesId: series.id,
    projectId: input.projectId,
    applied,
    actor: actorLabel(input.actor)
  })
  return {
    series,
    project: project ? { id: project.id, name: project.name } : null,
    applied,
    changed: applied ? changeSet([], [ref('project', Number(input.projectId), project?.name)]) : undefined
  }
}

export interface SeriesCastRefAddCommandResult {
  series: AiSeriesSummary
  cast: AiSeriesCast | null
  changed?: CommandChangeSet
}

export function seriesCastRefAddCommand(input: {
  db: LibraryDB
  seriesId: number
  castId: string
  sourceFile: string
  view?: string | null
  actor?: CommandActor
}): SeriesCastRefAddCommandResult {
  const series = requireSeries(input.db, input.seriesId)
  const castId = String(input.castId || '')
  const cast = requireCast(series, castId)
  const rawView = input.view == null ? '' : String(input.view)
  if (rawView && !['head', 'front', 'side', 'back'].includes(rawView)) throw new Error('参考图视图只支持 head/front/side/back')
  const view = rawView ? rawView as AiCastView : null
  const sourceFile = String(input.sourceFile || '')
  if (!sourceFile || !fs.existsSync(sourceFile) || !fs.statSync(sourceFile).isFile()) throw new Error('参考图片不存在')
  if (!/\.(png|jpe?g|webp)$/i.test(sourceFile)) throw new Error('只接受 png/jpg/webp 图片')
  const next = input.db.series.castRefAdd(series.id, castId, sourceFile, view)
  appLog('info', 'command.series', '添加系列角色参考图', { seriesId: series.id, castId, view: view || null, actor: actorLabel(input.actor) })
  return {
    series: next,
    cast: next.cast.find(item => item.id === castId) || null,
    changed: changeSet([], [ref('cast', castId, cast.name)])
  }
}

export interface SeriesCastRefRemoveCommandResult {
  series: AiSeriesSummary
  cast: AiSeriesCast | null
  removed: string[]
  missing: string[]
  changed?: CommandChangeSet
}

export function seriesCastRefRemoveCommand(input: {
  db: LibraryDB
  seriesId: number
  castId: string
  relPaths: string[]
  actor?: CommandActor
}): SeriesCastRefRemoveCommandResult {
  const series = requireSeries(input.db, input.seriesId)
  const castId = String(input.castId || '')
  const cast = requireCast(series, castId)
  const list = [...new Set((Array.isArray(input.relPaths) ? input.relPaths : []).map(rel => String(rel || '').trim()).filter(Boolean))]
  if (!list.length) throw new Error('没有要移除的参考图')
  const current = new Set((cast.refs || []).map(rel => castRefRel(rel as any)).filter(Boolean))
  const removed = list.filter(rel => current.has(rel))
  const missing = list.filter(rel => !current.has(rel))
  const next = input.db.series.castRefRemove(series.id, castId, list)
  appLog('info', 'command.series', '移除系列角色参考图', { seriesId: series.id, castId, removed: removed.length, actor: actorLabel(input.actor) })
  return {
    series: next,
    cast: next.cast.find(item => item.id === castId) || null,
    removed,
    missing,
    changed: changeSet([], [ref('cast', castId, cast.name)])
  }
}

export interface SeriesCastVoiceSetCommandResult {
  series: AiSeriesSummary
  cast: AiSeriesCast | null
  changed?: CommandChangeSet
}

export function seriesCastVoiceSetCommand(input: {
  db: LibraryDB
  seriesId: number
  castId: string
  sourceFile: string
  actor?: CommandActor
}): SeriesCastVoiceSetCommandResult {
  const series = requireSeries(input.db, input.seriesId)
  const castId = String(input.castId || '')
  const cast = requireCast(series, castId)
  const sourceFile = String(input.sourceFile || '')
  if (!sourceFile || !fs.existsSync(sourceFile) || !fs.statSync(sourceFile).isFile()) throw new Error('音色参考音频不存在')
  const next = input.db.series.castVoiceSet(series.id, castId, sourceFile)
  appLog('info', 'command.series', '设置系列角色音色', { seriesId: series.id, castId, actor: actorLabel(input.actor) })
  return {
    series: next,
    cast: next.cast.find(item => item.id === castId) || null,
    changed: changeSet([], [ref('cast', castId, cast.name)])
  }
}

export interface SeriesCastVoiceClearCommandResult {
  series: AiSeriesSummary
  cast: AiSeriesCast | null
  changed?: CommandChangeSet
}

export function seriesCastVoiceClearCommand(input: {
  db: LibraryDB
  seriesId: number
  castId: string
  actor?: CommandActor
}): SeriesCastVoiceClearCommandResult {
  const series = requireSeries(input.db, input.seriesId)
  const castId = String(input.castId || '')
  const cast = requireCast(series, castId)
  const next = input.db.series.castVoiceClear(series.id, castId)
  appLog('info', 'command.series', '清除系列角色音色', { seriesId: series.id, castId, actor: actorLabel(input.actor) })
  return {
    series: next,
    cast: next.cast.find(item => item.id === castId) || null,
    changed: changeSet([], [ref('cast', castId, cast.name)])
  }
}
