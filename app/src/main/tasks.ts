import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { mediaJobStatusLabel } from '../shared/media'
import { writeFileAtomic } from './atomic-write'

export class TaskCancelledError extends Error {
  readonly taskCancelled = true

  constructor(message = '已取消') {
    super(message)
    this.name = 'TaskCancelledError'
  }
}

export function isTaskCancelled(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { taskCancelled?: unknown }).taskCancelled === true
}

export type TaskKind = 'analysis' | 'individual-import' | 'cast-voice' | 'ai-keyframe' | 'self-check' | 'agent-job' | DurableTaskKind
export type DurableTaskKind = 'edit-render' | 'timeline-mixdown'
export type TaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
export type TaskPriority = 'interactive' | 'background'
export type TaskResource = 'llm' | 'comfy' | 'ffmpeg'

const DURABLE_KINDS = new Set<TaskKind>(['edit-render', 'timeline-mixdown'])

export function isDurableTaskKind(kind: unknown): kind is DurableTaskKind {
  return DURABLE_KINDS.has(kind as TaskKind)
}

export interface TaskView {
  id: number
  kind: TaskKind
  label: string
  detail: string
  status: TaskStatus
  progress: number
  priority: TaskPriority
  resource: TaskResource
  modelKey: string
  individualId: number | null
  assetId: number | null
  projectId: number | null
  castId: string | null
  sessionId: string | null
  shotId: number | null
  createdAt: number
  updatedAt: number
  startedAt: number | null
  finishedAt: number | null
  error: string | null
  jobRef: string | null
  cancellable: boolean
  result?: unknown
}

export interface TaskContext {
  taskId: number
  update(progress: number, detail?: string): void
  signal: AbortSignal
}

interface TaskSpec<T> {
  kind: TaskKind
  label: string
  detail?: string
  priority: TaskPriority
  resource: TaskResource
  modelKey: string
  individualId?: number | null
  assetId?: number | null
  projectId?: number | null
  castId?: string | null
  sessionId?: string | null
  shotId?: number | null
  goalId?: string | null
  jobRef?: string | null
  payload?: Record<string, unknown>
  run: (ctx: TaskContext) => Promise<T>
  cancel?: () => void
}

interface TaskJob extends TaskView {
  goalId?: string | null
  run: (ctx: TaskContext) => Promise<unknown>
  cancel?: () => void
  controller: AbortController
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  cancelled: boolean
  revivable?: boolean
  payload?: Record<string, unknown>
  result?: unknown
}

export type DurableTaskExecutor = (ctx: {
  taskId: number
  signal: AbortSignal
  update: (progress: number, detail?: string) => void
  payload: Record<string, unknown>
}) => Promise<unknown>

const durableExecutors = new Map<DurableTaskKind, DurableTaskExecutor>()

function durableJobRun(kind: TaskKind, payload: Record<string, unknown>): (ctx: TaskContext) => Promise<unknown> {
  return async ctx => {
    if (!isDurableTaskKind(kind)) throw new Error(`不是可恢复任务类型：${kind}`)
    const executor = durableExecutors.get(kind)
    if (!executor) throw new Error(`任务执行器未注册：${kind}`)
    return executor({ taskId: ctx.taskId, signal: ctx.signal, update: ctx.update, payload })
  }
}

export function registerDurableExecutor(kind: DurableTaskKind, executor: DurableTaskExecutor): void {
  durableExecutors.set(kind, executor)
  void pump()
}

export function hasDurableExecutor(kind: DurableTaskKind): boolean {
  return durableExecutors.has(kind)
}

const jobs: TaskJob[] = []
let sequence = 0
const activeJobs = new Set<TaskJob>()
const ANALYSIS_CONCURRENCY = 2
const MEDIA_JOB_CONCURRENCY = 4
let lastKey = ''
let lastResource: TaskResource | null = null
let listener: ((tasks: TaskView[]) => void) | null = null
let resourceHook: ((from: TaskResource, to: TaskResource) => void | Promise<void>) | null = null

function view(job: TaskJob): TaskView {
  return {
    id: job.id, kind: job.kind, label: job.label, detail: job.detail, status: job.status,
    progress: job.progress, priority: job.priority, resource: job.resource, modelKey: job.modelKey,
    individualId: job.individualId, assetId: job.assetId, projectId: job.projectId, castId: job.castId, sessionId: job.sessionId,
    shotId: job.shotId,
    createdAt: job.createdAt, updatedAt: job.updatedAt,
    startedAt: job.startedAt, finishedAt: job.finishedAt, error: job.error,
    jobRef: job.jobRef,
    cancellable: job.status === 'queued' || job.status === 'running',
    ...(job.result !== undefined && isDurableTaskKind(job.kind) ? { result: job.result } : {})
  }
}

function snapshot(): TaskView[] {
  return jobs.map(view)
}

let persistTimer: NodeJS.Timeout | null = null
const TEST_HIDDEN = process.env.GENGSHIPIN_TEST_HIDDEN === '1'

function taskFile(): string {
  return path.join(app.getPath('userData'), 'task-queue.json')
}

function writeTaskQueueFile(): void {
  try {
    const rows = jobs.slice(0, 60).map(job => ({
      ...view(job),
      cancellable: false,
      goalId: job.goalId ?? null,
      ...(job.payload !== undefined ? { payload: job.payload } : {})
    }))
    writeFileAtomic(taskFile(), JSON.stringify(rows, null, 2))
  } catch {}
}

function schedulePersist(): void {
  if (TEST_HIDDEN || persistTimer) return
  persistTimer = setTimeout(() => {
    persistTimer = null
    writeTaskQueueFile()
  }, 700)
}

export function flushTaskQueue(): void {
  if (TEST_HIDDEN) return
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null }
  writeTaskQueueFile()
}

export function restoreTaskQueue(): void {
  if (TEST_HIDDEN || jobs.length) return
  try {
    const raw = JSON.parse(fs.readFileSync(taskFile(), 'utf8'))
    if (!Array.isArray(raw)) return
    const now = Date.now()
    for (const item of raw.slice(0, 60)) {
      if (!item || !Number.isFinite(item.id) || !item.kind) continue
      const interrupted = item.status === 'queued' || item.status === 'running'
      const durablePayload = item.payload && typeof item.payload === 'object' && !Array.isArray(item.payload)
        ? item.payload as Record<string, unknown>
        : undefined
      const durable = isDurableTaskKind(item.kind) && durablePayload !== undefined
      // 媒体任务的真身在外部作业（jobRef），恢复成待巡检由运行时重新挂轮询；可恢复本地任务按输入重跑；其余任务只能标记中断
      const revivable = interrupted
        && item.kind === 'agent-job'
        && /^j[0-9a-f]{12}$/i.test(String(item.jobRef || ''))
        && item.projectId !== null && item.projectId !== undefined && Number.isFinite(Number(item.projectId))
        && Boolean(item.sessionId)
      const rawLabel = String(item.label || '')
      const label = rawLabel.replace(/^(视频生成|图片生成)\s+j[0-9a-f]{12}$/i, '$1')
      const rawDetail = String(item.detail || '')
      const detail = /^(queued|pending|running|processing|in_progress|succeeded|done|completed|failed|cancelled|canceled|interrupted)$/i.test(rawDetail)
        ? mediaJobStatusLabel(rawDetail)
        : rawDetail
      const resumable = durable || revivable
      const resource: TaskResource = item.resource === 'comfy' ? 'comfy' : item.resource === 'ffmpeg' ? 'ffmpeg' : 'llm'
      const job: TaskJob = {
        id: Number(item.id), kind: item.kind, label, detail: durable && interrupted ? '应用重启，恢复执行' : detail,
        status: interrupted ? (resumable ? 'queued' : 'failed') : item.status, progress: durable && interrupted ? 0 : Number(item.progress) || 0,
        priority: item.priority === 'interactive' ? 'interactive' : 'background',
        resource, modelKey: String(item.modelKey || ''),
        individualId: item.individualId ?? null, assetId: item.assetId ?? null,
        projectId: Number.isFinite(Number(item.projectId)) ? Number(item.projectId) : null,
        castId: item.castId ? String(item.castId) : null,
        sessionId: item.sessionId ? String(item.sessionId) : null,
        shotId: Number.isFinite(Number(item.shotId)) ? Number(item.shotId) : null,
        goalId: typeof item.goalId === 'string' ? item.goalId : item.goalId === null ? null : undefined,
        createdAt: Number(item.createdAt) || now, updatedAt: Number(item.updatedAt) || (item.finishedAt ? Number(item.finishedAt) : now),
        startedAt: interrupted ? null : item.startedAt ?? null,
        finishedAt: interrupted ? (resumable ? null : now) : item.finishedAt ?? null,
        error: interrupted ? (resumable ? null : '应用退出，任务已中断') : item.error || null,
        jobRef: item.jobRef ? String(item.jobRef) : null,
        cancellable: false,
        revivable: durable ? undefined : (revivable || undefined),
        payload: durable ? durablePayload : undefined,
        result: !interrupted && item.result !== undefined ? item.result : undefined,
        run: durable ? durableJobRun(item.kind, durablePayload!) : async () => undefined,
        controller: new AbortController(),
        resolve: () => {}, reject: () => {}, cancelled: false
      }
      jobs.push(job)
      sequence = Math.max(sequence, job.id)
    }
    jobs.sort((a, b) => b.id - a.id)
    emit()
    void pump()
  } catch {}
}

function emit(): void {
  listener?.(snapshot())
  schedulePersist()
}

export function setTaskListener(fn: ((tasks: TaskView[]) => void) | null): void {
  listener = fn
  emit()
}

export function setResourceSwitchHook(fn: ((from: TaskResource, to: TaskResource) => void | Promise<void>) | null): void {
  resourceHook = fn
}

export function getTasks(): TaskView[] {
  return snapshot()
}

export function taskGoalBinding(taskId: number): string | null | undefined {
  return jobs.find(item => item.id === taskId)?.goalId
}

export function takeRevivableTasks(): TaskView[] {
  // jobs 列表供界面按新到旧展示，恢复巡检要按提交顺序（旧到新），否则后提交的任务会先挂巡检、卡住前一个结果回传
  return jobs.filter(job => job.revivable === true).sort((a, b) => a.id - b.id).map(view)
}

export function failRestoredTask(id: number, message: string): void {
  const job = jobs.find(item => item.id === id)
  if (!job || !job.revivable) return
  job.revivable = false
  job.status = 'failed'
  job.error = message
  job.finishedAt = Date.now()
  job.updatedAt = job.finishedAt
  emit()
}

export function reviveTask<T>(id: number, spec: { run: (ctx: TaskContext) => Promise<T>; cancel?: () => void }): Promise<T> | null {
  const job = jobs.find(item => item.id === id)
  if (!job || !job.revivable) return null
  job.revivable = false
  job.run = spec.run
  job.cancel = spec.cancel
  job.controller = new AbortController()
  job.cancelled = false
  job.status = 'queued'
  job.detail = '重启后恢复巡检'
  job.error = null
  const promise = new Promise<T>((resolve, reject) => {
    job.resolve = resolve as (value: unknown) => void
    job.reject = reject as (error: Error) => void
  })
  emit()
  void pump()
  return promise
}

function priorityRank(priority: TaskPriority): number {
  return priority === 'interactive' ? 0 : 1
}

function hasRunningNonAnalysis(): boolean {
  for (const job of activeJobs) if (job.kind !== 'analysis') return true
  return false
}

function hasRunningExclusiveTask(): boolean {
  for (const job of activeJobs) {
    if (job.kind !== 'analysis' && job.kind !== 'agent-job') return true
  }
  return false
}

function runningAnalysisCount(): number {
  let count = 0
  for (const job of activeJobs) if (job.kind === 'analysis') count += 1
  return count
}

function runningAgentJobCount(): number {
  let count = 0
  for (const job of activeJobs) if (job.kind === 'agent-job') count += 1
  return count
}

function canStart(job: TaskJob): boolean {
  if (job.kind === 'analysis') return runningAnalysisCount() < ANALYSIS_CONCURRENCY
  if (job.kind === 'agent-job') {
    // 后台媒体任务只是巡检远端作业与落盘，允许独立镜头/不同通道并发跟踪；本地 GPU/ffmpeg 冲突由各自引擎队列处理
    return !hasRunningExclusiveTask() && runningAgentJobCount() < MEDIA_JOB_CONCURRENCY
  }
  return !hasRunningNonAnalysis()
}

function pickNext(): TaskJob | null {
  const queued = jobs.filter(job => {
    if (job.status !== 'queued' || job.revivable || !canStart(job)) return false
    if (isDurableTaskKind(job.kind) && job.payload !== undefined && !durableExecutors.has(job.kind)) return false
    return true
  })
  queued.sort((a, b) => {
    const priority = priorityRank(a.priority) - priorityRank(b.priority)
    if (priority) return priority
    const affinity = Number(b.modelKey === lastKey) - Number(a.modelKey === lastKey)
    if (affinity) return affinity
    return a.id - b.id
  })
  return queued[0] || null
}

function prune(): void {
  const finished = jobs.filter(job => job.status !== 'queued' && job.status !== 'running').sort((a, b) => a.id - b.id)
  if (finished.length <= 40) return
  for (const job of finished.slice(0, finished.length - 40)) {
    const index = jobs.indexOf(job)
    if (index >= 0) jobs.splice(index, 1)
  }
}

function startJob(job: TaskJob): void {
  activeJobs.add(job)
  job.status = 'running'
  job.startedAt = Date.now()
  job.updatedAt = job.startedAt
  emit()
  void (async () => {
    const concurrentMain = [...activeJobs].some(item => item !== job && item.kind !== 'analysis')
    if (job.kind !== 'analysis' || !concurrentMain) {
      if (lastResource && lastResource !== job.resource) {
        try { await resourceHook?.(lastResource, job.resource) } catch {}
      }
      lastResource = job.resource
    }
    const context: TaskContext = {
      taskId: job.id,
      signal: job.controller.signal,
      update(progress, detail) {
        if (job.status !== 'running') return
        job.progress = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)))
        if (detail != null) job.detail = String(detail).slice(0, 160)
        job.updatedAt = Date.now()
        emit()
      }
    }
    try {
      const result = await job.run(context)
      if (job.cancelled) {
        job.status = 'cancelled'
        job.reject(new TaskCancelledError())
      } else {
        job.status = 'done'
        job.progress = 100
        job.result = result
        job.resolve(result)
      }
    } catch (error: any) {
      if (job.cancelled) {
        job.status = 'cancelled'
        job.reject(new TaskCancelledError())
      } else {
        job.status = 'failed'
        job.error = error?.message || '任务失败'
        job.reject(new Error(job.error))
      }
    } finally {
      job.finishedAt = Date.now()
      job.updatedAt = job.finishedAt
      lastKey = job.modelKey
      activeJobs.delete(job)
      prune()
      emit()
      pump()
    }
  })()
}

function pump(): void {
  while (true) {
    const job = pickNext()
    if (!job) return
    startJob(job)
  }
}

export function enqueueTask<T>(spec: TaskSpec<T>): Promise<T> {
  return enqueueTaskWithId(spec).done
}

export function enqueueTaskWithId<T>(spec: TaskSpec<T>): { id: number; done: Promise<T> } {
  const id = ++sequence
  const job: TaskJob = {
    id,
    kind: spec.kind,
    label: spec.label,
    detail: spec.detail || '',
    status: 'queued',
    progress: 0,
    priority: spec.priority,
    resource: spec.resource,
    modelKey: spec.modelKey,
    individualId: spec.individualId ?? null,
    assetId: spec.assetId ?? null,
    projectId: spec.projectId ?? null,
    castId: spec.castId ?? null,
    sessionId: spec.sessionId ?? null,
    shotId: spec.shotId == null ? null : Number(spec.shotId),
    goalId: spec.goalId ?? null,
    jobRef: spec.jobRef ? String(spec.jobRef) : null,
    payload: spec.payload,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    startedAt: null,
    finishedAt: null,
    error: null,
    cancellable: true,
    run: spec.run,
    cancel: spec.cancel,
    controller: new AbortController(),
    resolve: () => {},
    reject: () => {},
    cancelled: false
  }
  const promise = new Promise<T>((resolve, reject) => {
    job.resolve = resolve as (value: unknown) => void
    job.reject = reject
  })
  jobs.push(job)
  emit()
  void pump()
  return { id, done: promise }
}

export interface DurableTaskInput {
  kind: DurableTaskKind
  label: string
  detail?: string
  priority?: TaskPriority
  resource?: TaskResource
  modelKey?: string
  projectId?: number | null
  shotId?: number | null
  sessionId?: string | null
  goalId?: string | null
  payload: Record<string, unknown>
}

export function enqueueDurableTask(input: DurableTaskInput): { id: number; done: Promise<unknown> } {
  const payload = JSON.parse(JSON.stringify(input.payload)) as Record<string, unknown>
  const kind = input.kind
  return enqueueTaskWithId({
    kind,
    label: input.label,
    detail: input.detail || '',
    priority: input.priority || 'interactive',
    resource: input.resource || 'ffmpeg',
    modelKey: input.modelKey || (kind === 'edit-render' ? 'ffmpeg:render' : 'ffmpeg:mixdown'),
    projectId: input.projectId ?? null,
    shotId: input.shotId ?? null,
    sessionId: input.sessionId ?? null,
    goalId: input.goalId ?? null,
    payload,
    run: durableJobRun(kind, payload)
  })
}

export function cancelTask(id: number): boolean {
  const job = jobs.find(item => item.id === id)
  if (!job) return false
  if (job.status === 'queued') {
    job.cancelled = true
    job.status = 'cancelled'
    job.finishedAt = Date.now()
    job.updatedAt = job.finishedAt
    // 排队任务的远端作业可能已提交，取消时必须同步通知外部，否则仍会占用算力
    try { job.cancel?.() } catch {}
    job.reject(new TaskCancelledError())
    prune()
    emit()
    return true
  }
  if (job.status !== 'running') return false
  job.cancelled = true
  job.updatedAt = Date.now()
  job.controller.abort()
  try { job.cancel?.() } catch {}
  return true
}

export function cancelTasks(predicate: (task: TaskView) => boolean): number {
  let count = 0
  for (const job of [...jobs]) {
    if (!predicate(view(job))) continue
    if (cancelTask(job.id)) count++
  }
  return count
}

export function clearFinishedTasks(): void {
  for (let index = jobs.length - 1; index >= 0; index--) {
    if (jobs[index].status !== 'queued' && jobs[index].status !== 'running') jobs.splice(index, 1)
  }
  emit()
}

export function cancelAllTasks(): void {
  for (const job of [...jobs]) {
    if (job.status === 'queued' || job.status === 'running') cancelTask(job.id)
  }
}