import fs from 'node:fs'
import path from 'node:path'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface FileLoggerOptions {
  dir: string
  maxBytes?: number
  retentionDays?: number
  maxFiles?: number
  now?: () => Date
}

const SECRET_KEY = /(api[-_]?key|token|secret|password|authorization|cookie|credential)/i
const ROTATED = /^app-\d{8}-\d{6}-\d{3}\.log$/

function stamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}-${String(date.getMilliseconds()).padStart(3, '0')}`
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
}

function clean(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return value.slice(0, 1000)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Error) return { name: value.name, message: value.message.slice(0, 1000) }
  if (depth >= 4) return '[depth]'
  if (Array.isArray(value)) return value.slice(0, 20).map(item => clean(item, depth + 1))
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
      out[key] = SECRET_KEY.test(key) ? '[redacted]' : clean(item, depth + 1)
    }
    return out
  }
  return String(value).slice(0, 1000)
}

export class FileLogger {
  readonly dir: string
  private readonly activePath: string
  private readonly maxBytes: number
  private readonly retentionDays: number
  private readonly maxFiles: number
  private readonly now: () => Date

  constructor(options: FileLoggerOptions) {
    this.dir = options.dir
    this.activePath = path.join(this.dir, 'app.log')
    this.maxBytes = Math.max(64 * 1024, options.maxBytes ?? 5 * 1024 * 1024)
    this.retentionDays = Math.max(1, options.retentionDays ?? 14)
    this.maxFiles = Math.max(1, options.maxFiles ?? 30)
    this.now = options.now ?? (() => new Date())
    fs.mkdirSync(this.dir, { recursive: true })
    this.prune()
  }

  write(level: LogLevel, scope: string, message: string, data?: unknown): void {
    const now = this.now()
    const entry: Record<string, unknown> = {
      t: now.toISOString(),
      level,
      scope: String(scope || 'app').slice(0, 60),
      msg: String(message || '').slice(0, 2000)
    }
    if (data !== undefined) entry.data = clean(data)
    const line = `${JSON.stringify(entry)}\n`
    this.rotateIfNeeded(Buffer.byteLength(line), now)
    try { fs.appendFileSync(this.activePath, line) } catch {}
  }

  private rotateIfNeeded(incomingBytes: number, now: Date): void {
    let stat: fs.Stats
    try { stat = fs.statSync(this.activePath) } catch { return }
    if (!stat.isFile() || stat.size === 0) return
    const dayChanged = dayKey(stat.mtime) !== dayKey(now)
    const tooLarge = stat.size + incomingBytes > this.maxBytes
    if (!dayChanged && !tooLarge) return
    const target = path.join(this.dir, `app-${stamp(now)}.log`)
    try { fs.renameSync(this.activePath, target) } catch { return }
    this.prune(now)
  }

  private prune(now = this.now()): void {
    let names: string[]
    try { names = fs.readdirSync(this.dir) } catch { return }
    const rotated: Array<{ name: string; mtime: number }> = []
    for (const name of names) {
      if (!ROTATED.test(name)) continue
      try { rotated.push({ name, mtime: fs.statSync(path.join(this.dir, name)).mtimeMs }) } catch {}
    }
    rotated.sort((a, b) => b.mtime - a.mtime)
    const expireBefore = now.getTime() - this.retentionDays * 24 * 60 * 60 * 1000
    rotated.forEach((file, index) => {
      if (index < this.maxFiles && file.mtime >= expireBefore) return
      try { fs.rmSync(path.join(this.dir, file.name), { force: true }) } catch {}
    })
  }
}

let current: FileLogger | null = null

export function initAppLogger(dir: string): FileLogger {
  current = new FileLogger({ dir })
  return current
}

export function appLog(level: LogLevel, scope: string, message: string, data?: unknown): void {
  current?.write(level, scope, message, data)
}

export function appLogDir(): string {
  return current?.dir || ''
}

export function appLogWrite(level: unknown, scope: unknown, message: unknown, data?: unknown): boolean {
  if (!current) return false
  const normalized: LogLevel = level === 'debug' || level === 'warn' || level === 'error' ? level : 'info'
  current.write(normalized, String(scope || 'renderer'), String(message || ''), data)
  return true
}