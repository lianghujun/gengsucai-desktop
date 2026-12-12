import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

export type TaskKind = 'analysis' | 'individual-import' | 'ai-keyframe' | 'self-check' | 'agent-job'
export type TaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
export type TaskPriority = 'interactive' | 'background'
export type TaskResource = 'llm' | 'comfy'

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
  sessionId: string | null
  createdAt: number
  updatedAt: number
  startedAt: number | null
  finishedAt: number | null
  error: string | null
  jobRef: string | null
  cancellable: boolean
}

export interface TaskContext {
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
  sessionId?: string | null
  jobRef?: string | null
  run: (ctx: TaskContext) => Promise<T>
  cancel?: () => void
}

interface TaskJob extends TaskView {
  run: (ctx: TaskContext) => Promise<unknown>
  cancel?: () => void
  controller: AbortController
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  cancelled: boolean
}

const jobs: TaskJob[] = []
let sequence = 0
let active: TaskJob | null = null
let lastKey = ''
let lastResource: TaskResource | null = null
let listener: ((tasks: TaskView[]) => void) | null = null
let resourceHook: ((from: TaskResource, to: TaskResource) => void | Promise<void>) | null = null

function view(job: TaskJob): TaskView {
  return {
    id: job.id, kind: job.kind, label: job.label, detail: job.detail, status: job.status,
    progress: job.progress, priority: job.priority, resource: job.resource, modelKey: job.modelKey,
    individualId: job.individualId, assetId: job.assetId, projectId: job.projectId, sessionId: job.sessionId,
    createdAt: job.createdAt, updatedAt: job.updatedAt,
    startedAt: job.startedAt, finishedAt: job.finishedAt, error: job.error,
    jobRef: job.jobRef,
    cancellable: job.status === 'queued' || job.status === 'running'
  }
}

function snapshot(): TaskView[] {
  return jobs.map(view)
}

let persistTimer: NodeJS.Timeout | null = null
const TEST_HIDDEN = process.env.GENGSucai_TEST_HIDDEN === '1'

function taskFile(): string {
  return path.join(app.getPath('userData'), 'task-queue.json')
}

function schedulePersist(): void {
  if (TEST_HIDDEN || persistTimer) return
  persistTimer = setTimeout(() => {
    persistTimer = null
    try {
      const rows = snapshot().slice(0, 60).map(item => ({ ...item, cancellable: false }))
      fs.mkdirSync(path.dirname(taskFile()), { recursive: true })
      fs.writeFileSync(taskFile(), JSON.stringify(rows, null, 2), 'utf8')
    } catch {}
  }, 700)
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
      const job: TaskJob = {
        id: Number(item.id), kind: item.kind, label: String(item.label || ''), detail: String(item.detail || ''),
        status: interrupted ? 'failed' : item.status, progress: Number(item.progress) || 0,
        priority: item.priority === 'interactive' ? 'interactive' : 'background',
        resource: item.resource === 'comfy' ? 'comfy' : 'llm', modelKey: String(item.modelKey || ''),
        individualId: item.individualId ?? null, assetId: item.assetId ?? null,
        projectId: Number.isFinite(Number(item.projectId)) ? Number(item.projectId) : null,
        sessionId: item.sessionId ? String(item.sessionId) : null,
        createdAt: Number(item.createdAt) || now, updatedAt: Number(item.updatedAt) || (item.finishedAt ? Number(item.finishedAt) : now),
        startedAt: item.startedAt ?? null,
        finishedAt: interrupted ? now : item.finishedAt ?? null,
        error: interrupted ? '应用退出，任务已中断' : item.error || null,
        jobRef: item.jobRef ? String(item.jobRef) : null,
        cancellable: false,
        run: async () => undefined,
        controller: new AbortController(),
        resolve: () => {}, reject: () => {}, cancelled: false
      }
      jobs.push(job)
      sequence = Math.max(sequence, job.id)
    }
    jobs.sort((a, b) => b.id - a.id)
    emit()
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

function priorityRank(priority: TaskPriority): number {
  return priority === 'interactive' ? 0 : 1
}

function pickNext(): TaskJob | null {
  const queued = jobs.filter(job => job.status === 'queued')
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
  const finished = jobs.filter(job => job.status !== 'queued' && job.status !== 'running')
  if (finished.length <= 40) return
  for (const job of finished.slice(0, finished.length - 40)) {
    const index = jobs.indexOf(job)
    if (index >= 0) jobs.splice(index, 1)
  }
}

async function pump(): Promise<void> {
  if (active) return
  const job = pickNext()
  if (!job) return
  active = job
  if (lastResource && lastResource !== job.resource) {
    try { await resourceHook?.(lastResource, job.resource) } catch {}
  }
  lastResource = job.resource
  job.status = 'running'
  job.startedAt = Date.now()
  job.updatedAt = job.startedAt
  emit()
  const context: TaskContext = {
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
      job.reject(new Error('已取消'))
    } else {
      job.status = 'done'
      job.progress = 100
      job.resolve(result)
    }
  } catch (error: any) {
    if (job.cancelled) {
      job.status = 'cancelled'
      job.reject(new Error('已取消'))
    } else {
      job.status = 'failed'
      job.error = error?.message || '任务失败'
      job.reject(new Error(job.error))
    }
  } finally {
    job.finishedAt = Date.now()
    job.updatedAt = job.finishedAt
    lastKey = job.modelKey
    active = null
    prune()
    emit()
    void pump()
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
    sessionId: spec.sessionId ?? null,
    jobRef: spec.jobRef ? String(spec.jobRef) : null,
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

export function cancelTask(id: number): boolean {
  const job = jobs.find(item => item.id === id)
  if (!job) return false
  if (job.status === 'queued') {
    job.cancelled = true
    job.status = 'cancelled'
    job.finishedAt = Date.now()
    job.updatedAt = job.finishedAt
    job.reject(new Error('已取消'))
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