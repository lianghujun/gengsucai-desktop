export type TaskKind = 'analysis' | 'individual-import' | 'generation' | 'self-check'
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
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
  error: string | null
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
    individualId: job.individualId, assetId: job.assetId, createdAt: job.createdAt,
    startedAt: job.startedAt, finishedAt: job.finishedAt, error: job.error,
    cancellable: (job.status === 'queued' || job.status === 'running') && (job.status === 'queued' || !!job.cancel)
  }
}

function snapshot(): TaskView[] {
  return jobs.map(view)
}

function emit(): void {
  listener?.(snapshot())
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
  emit()
  const context: TaskContext = {
    signal: job.controller.signal,
    update(progress, detail) {
      if (job.status !== 'running') return
      job.progress = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)))
      if (detail != null) job.detail = String(detail).slice(0, 160)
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
    lastKey = job.modelKey
    active = null
    prune()
    emit()
    void pump()
  }
}

export function enqueueTask<T>(spec: TaskSpec<T>): Promise<T> {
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
    createdAt: Date.now(),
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
  return promise
}

export function cancelTask(id: number): boolean {
  const job = jobs.find(item => item.id === id)
  if (!job) return false
  if (job.status === 'queued') {
    job.cancelled = true
    job.status = 'cancelled'
    job.finishedAt = Date.now()
    job.reject(new Error('已取消'))
    prune()
    emit()
    return true
  }
  if (job.status !== 'running') return false
  if (!job.cancel) return false
  job.cancelled = true
  job.controller.abort()
  try { job.cancel() } catch {}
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