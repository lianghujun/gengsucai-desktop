import type { LibraryDB } from '../db'
import type { SettingsState } from '../../shared/types'
import type { AiEditRenderResult, AiTimelineBundle, RenderPreset, RenderQuality, RenderSettings, SubtitleStyle } from '../../shared/ai'
import type { MixdownResult } from '../timeline-mix'
import type { EditRenderSnapshot } from '../edit-render'
import { enqueueDurableTask, hasDurableExecutor } from '../tasks'
import type { CommandActor } from './types'

export interface EditRenderSubmission {
  preview?: boolean
  preset?: RenderPreset
  quality?: RenderQuality
  fps?: number
  crf?: number
  shotIds?: number[]
  fromMs?: number
  toMs?: number
  coverMs?: number
}

export interface EditRenderPayload {
  root: string
  projectId: number
  options: EditRenderSubmission & {
    subtitleStyle: SubtitleStyle
    render: RenderSettings
  }
  snapshot: EditRenderSnapshot
}

export interface MixdownPayload {
  root: string
  projectId: number
  outDir?: string
  timeline: AiTimelineBundle
}

export interface SubmitEditRenderInput {
  db: LibraryDB
  projectId: number
  options?: EditRenderSubmission
  settings: SettingsState
  actor?: CommandActor
  sessionId?: string | null
  goalId?: string | null
}

export interface SubmitMixdownInput {
  db: LibraryDB
  projectId: number
  outDir?: string
  actor?: CommandActor
  sessionId?: string | null
  goalId?: string | null
}

function finiteNumber(value: unknown): number | undefined {
  if (value == null) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function cleanShotIds(value: unknown): number[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined
  const list = value.map(Number).filter(item => Number.isInteger(item) && item > 0)
  return list.length ? list : undefined
}

export function submitEditRenderCommand(input: SubmitEditRenderInput): { jobId: number; done: Promise<AiEditRenderResult> } {
  const raw = input.options || {}
  const preview = raw.preview !== false
  const projectId = Number(input.projectId)
  const row = input.db.db.prepare('SELECT id, aspect_ratio, resolution FROM ai_projects WHERE id = ?').get(projectId) as {
    id: number
    aspect_ratio: string | null
    resolution: string | null
  } | undefined
  if (!row) throw new Error('项目不存在')
  const shotIds = cleanShotIds(raw.shotIds)
  const fromMs = finiteNumber(raw.fromMs)
  const toMs = finiteNumber(raw.toMs)
  const bundle = input.db.edit.getBundle(projectId)
  const validation = input.db.edit.validate(projectId, { shotIds, fromMs, toMs })
  if (!validation.ready) throw new Error(validation.errors[0] || '剪辑未通过校验')
  const timeline = input.db.timeline.getBundle(projectId)
  const payload: EditRenderPayload = {
    root: input.db.root,
    projectId,
    options: {
      preview,
      preset: raw.preset || input.settings.render.preset,
      quality: raw.quality || input.settings.render.quality,
      fps: finiteNumber(raw.fps),
      crf: finiteNumber(raw.crf),
      shotIds,
      fromMs,
      toMs,
      coverMs: finiteNumber(raw.coverMs),
      subtitleStyle: input.settings.subtitle,
      render: input.settings.render
    },
    snapshot: {
      bundle,
      validation,
      timeline,
      project: { aspectRatio: row.aspect_ratio, resolution: row.resolution }
    }
  }
  if (!hasDurableExecutor('edit-render')) throw new Error('渲染执行器未注册')
  const label = preview ? '渲染预览' : '渲染成片'
  const job = enqueueDurableTask({
    kind: 'edit-render',
    label,
    detail: preview ? '生成预览视频与字幕' : '生成成片 MP4 与字幕 SRT',
    priority: 'interactive',
    resource: 'ffmpeg',
    modelKey: 'ffmpeg:render',
    projectId: payload.projectId,
    sessionId: input.sessionId ?? null,
    goalId: input.goalId ?? null,
    payload: payload as unknown as Record<string, unknown>
  })
  return { jobId: job.id, done: job.done as Promise<AiEditRenderResult> }
}

export function submitMixdownCommand(input: SubmitMixdownInput): { jobId: number; done: Promise<MixdownResult> } {
  const projectId = Number(input.projectId)
  const row = input.db.db.prepare('SELECT id FROM ai_projects WHERE id = ?').get(projectId)
  if (!row) throw new Error('项目不存在')
  const payload: MixdownPayload = {
    root: input.db.root,
    projectId,
    ...(input.outDir ? { outDir: input.outDir } : {}),
    timeline: input.db.timeline.getBundle(projectId)
  }
  if (!hasDurableExecutor('timeline-mixdown')) throw new Error('混音执行器未注册')
  const label = '导出混音'
  const job = enqueueDurableTask({
    kind: 'timeline-mixdown',
    label,
    detail: input.outDir ? '导出到选定文件夹' : '导出到项目 mixes 目录',
    priority: 'interactive',
    resource: 'ffmpeg',
    modelKey: 'ffmpeg:mixdown',
    projectId: payload.projectId,
    sessionId: input.sessionId ?? null,
    goalId: input.goalId ?? null,
    payload: payload as unknown as Record<string, unknown>
  })
  return { jobId: job.id, done: job.done as Promise<MixdownResult> }
}
