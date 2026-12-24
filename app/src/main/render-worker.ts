import { renderEdit } from './edit-render'
import { renderMixdownFromBundle } from './timeline-mix'
import type { EditRenderPayload, MixdownPayload } from './commands/render'

type WorkerMessage =
  | { type: 'run'; kind: 'edit-render'; ffmpeg: string; payload: EditRenderPayload }
  | { type: 'run'; kind: 'timeline-mixdown'; ffmpeg: string; payload: MixdownPayload }
  | { type: 'cancel' }

const port = process.parentPort
if (!port) process.exit(1)

let controller: AbortController | null = null
let started = false

port.on('message', event => {
  const message = event?.data as WorkerMessage | undefined
  if (!message) return
  if (message.type === 'cancel') {
    controller?.abort()
    return
  }
  if (message.type !== 'run' || started) return
  started = true
  const current = new AbortController()
  controller = current
  void (async () => {
    try {
      if (message.kind === 'edit-render') {
        const payload = message.payload
        const options = payload.options
        const result = await renderEdit(payload.root, Number(payload.projectId), payload.snapshot, {
          ffmpeg: message.ffmpeg,
          preview: options.preview,
          subtitleStyle: options.subtitleStyle,
          render: options.render,
          preset: options.preset,
          quality: options.quality,
          fps: options.fps,
          crf: options.crf,
          shotIds: options.shotIds,
          fromMs: options.fromMs,
          toMs: options.toMs,
          coverMs: options.coverMs,
          signal: current.signal,
          onProgress: (progress, detail) => port.postMessage({ type: 'progress', progress, detail })
        })
        port.postMessage({ type: 'result', result })
      } else {
        const payload = message.payload
        const result = await renderMixdownFromBundle(payload.timeline, payload.root, Number(payload.projectId), message.ffmpeg, {
          outDir: payload.outDir,
          signal: current.signal
        })
        port.postMessage({ type: 'result', result })
      }
    } catch (error: any) {
      port.postMessage({ type: 'error', message: error?.message || String(error), cancelled: current.signal.aborted })
    }
  })()
})
