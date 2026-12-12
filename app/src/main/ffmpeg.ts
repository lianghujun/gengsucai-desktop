import { spawn } from 'node:child_process'

interface SpawnResult { code: number | null; stdout: string; stderr: string }

function spawnRun(cmd: string, args: string[], opts: { timeoutMs?: number; signal?: AbortSignal; onStdout?: (s: string) => void; onStderr?: (s: string) => void } = {}): Promise<SpawnResult> {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const finish = (r: SpawnResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      resolve(r)
    }
    const onAbort = () => { try { child.kill() } catch {}; if (!settled) { settled = true; clearTimeout(timer); reject(new Error('已取消')) } }
    const timer = setTimeout(() => { try { child.kill() } catch {}; finish({ code: null, stdout, stderr: stderr + '\n[timeout]' }) }, opts.timeoutMs || 60000)
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', d => { const s = String(d); stdout += s; opts.onStdout?.(s) })
    child.stderr?.on('data', d => { const s = String(d); stderr += s; opts.onStderr?.(s) })
    child.on('error', err => finish({ code: null, stdout, stderr: stderr + String(err) }))
    child.on('close', code => finish({ code, stdout, stderr }))
  })
}

export function aspectLabel(w: number | null, h: number | null): string | null {
  if (!w || !h) return null
  const r = w / h
  const known: [number, string][] = [[16 / 9, '16:9'], [9 / 16, '9:16'], [1, '1:1'], [4 / 3, '4:3'], [3 / 2, '3:2'], [2.35, '2.35:1'], [2.39, '2.39:1']]
  let best: string | null = null
  let diff = 0.08
  for (const [v, label] of known) {
    const d = Math.abs(r - v)
    if (d < diff) { diff = d; best = label }
  }
  return best
}

export function resolutionLabel(w: number | null, h: number | null): string | null {
  if (!w || !h) return null
  const short = Math.min(w, h)
  if (short >= 2000) return '4K'
  if (short >= 1000) return '1080P'
  if (short >= 700) return '720P'
  return short + 'P'
}