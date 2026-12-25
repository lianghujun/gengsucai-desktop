import path from 'node:path'
import { utilityProcess } from 'electron'
import type { SettingsState } from '../shared/types'
import { registerDurableExecutor, TaskCancelledError, type TaskContext } from './tasks'
import { resolveFfmpegPath } from './components'
import { mediaUrl } from '../shared/media-url'
import type { EditRenderPayload, MixdownPayload } from './commands/render'
import type { AiEditRenderResult } from '../shared/ai'
import { isFullRender } from './edit-render-state'

type WorkerMessage =
  | { type: 'progress'; progress?: number; detail?: string }
  | { type: 'result'; result?: unknown }
  | { type: 'error'; message?: string; cancelled?: boolean }

type WorkerRunSpec =
  | { kind: 'edit-render'; ffmpeg: string; payload: EditRenderPayload }
  | { kind: 'timeline-mixdown'; ffmpeg: string; payload: MixdownPayload }

function runRenderWorker(spec: WorkerRunSpec, ctx: TaskContext): Promise<unknown> {
  if (ctx.signal.aborted) return Promise.reject(new TaskCancelledError('任务已取消'))
  const worker = utilityProcess.fork(path.join(__dirname, 'render-worker.js'), [], {
    serviceName: spec.kind === 'edit-render' ? '梗视频渲染' : '梗视频混音',
    stdio: 'ignore'
  })
  return new Promise((resolve, reject) => {
    let settled = false
    let stopped = false
    let killTimer: NodeJS.Timeout | null = null

    const stop = () => {
      if (stopped) return
      stopped = true
      try { worker.kill() } catch {}
    }
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      if (killTimer) clearTimeout(killTimer)
      ctx.signal.removeEventListener('abort', onAbort)
      stop()
      fn()
    }
    const onAbort = () => {
      try { worker.postMessage({ type: 'cancel' }) } catch {}
      killTimer = setTimeout(() => finish(() => reject(new TaskCancelledError('任务已取消'))), 5000)
    }
    ctx.signal.addEventListener('abort', onAbort, { once: true })
    worker.once('spawn', () => {
      if (settled || ctx.signal.aborted) return
      try {
        worker.postMessage({ type: 'run', kind: spec.kind, ffmpeg: spec.ffmpeg, payload: spec.payload })
      } catch (error: any) {
        finish(() => reject(new Error(`启动执行器失败：${error?.message || error}`)))
      }
    })
    worker.on('message', (message: WorkerMessage) => {
      if (!message || typeof message !== 'object') return
      if (message.type === 'progress') {
        ctx.update(Number(message.progress) || 0, message.detail)
        return
      }
      if (message.type === 'result') {
        finish(() => resolve(message.result))
        return
      }
      if (message.type === 'error') {
        finish(() => reject(message.cancelled || ctx.signal.aborted
          ? new TaskCancelledError('任务已取消')
          : new Error(message.message || '执行器返回错误')))
      }
    })
    worker.once('exit', code => {
      finish(() => reject(ctx.signal.aborted
        ? new TaskCancelledError('任务已取消')
        : new Error(`执行器异常退出（退出码 ${code}）`)))
    })
  })
}

export function registerRenderJobExecutors(deps: {
  getSettings: () => SettingsState
  recordEditRender?: (payload: EditRenderPayload, result: AiEditRenderResult) => void
}): void {
  registerDurableExecutor('edit-render', async ctx => {
    const payload = ctx.payload as unknown as EditRenderPayload
    const ffmpeg = await resolveFfmpegPath(deps.getSettings())
    if (!ffmpeg) throw new Error('未找到 FFmpeg，请先在设置中登记')
    ctx.update(1, '准备渲染')
    const result = await runRenderWorker({ kind: 'edit-render', ffmpeg, payload }, ctx) as AiEditRenderResult & { absPath: string }
    if (isFullRender(payload.options)) {
      try { deps.recordEditRender?.(payload, result) } catch {}
    }
    return { ...result, url: mediaUrl(result.absPath) }
  })

  registerDurableExecutor('timeline-mixdown', async ctx => {
    const payload = ctx.payload as unknown as MixdownPayload
    const ffmpeg = await resolveFfmpegPath(deps.getSettings())
    if (!ffmpeg) throw new Error('未找到 FFmpeg，请先在设置中登记')
    ctx.update(1, '准备混音导出')
    const result = await runRenderWorker({ kind: 'timeline-mixdown', ffmpeg, payload }, ctx) as { absPath: string; relPath: string | null }
    return { ...result, url: result.relPath ? mediaUrl(path.join(payload.root, result.relPath)) : null }
  })
}
