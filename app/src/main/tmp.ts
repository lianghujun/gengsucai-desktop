import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

const ROOT_NAME = 'gengshipin'
const LEGACY_ROOTS = ['gengsucai']
const LEGACY_PREFIXES = ['gengshipin-', 'gengsucai-']
const MAX_AGE_MS = 24 * 60 * 60 * 1000

/** 应用临时目录根：系统临时目录下的 gengshipin/。保持 ASCII，外部进程对非 ASCII 路径不可靠。 */
export function tmpBase(): string {
  return app.getPath('temp')
}

export function tmpRoot(base: string = tmpBase()): string {
  return path.join(base, ROOT_NAME)
}

export function ensureTmpRoot(base: string = tmpBase()): string {
  const root = tmpRoot(base)
  fs.mkdirSync(root, { recursive: true })
  return root
}

export function makeTmpDir(prefix: string, base: string = tmpBase()): string {
  return fs.mkdtempSync(path.join(ensureTmpRoot(base), prefix))
}

export function tmpFile(name: string, base: string = tmpBase()): string {
  return path.join(ensureTmpRoot(base), name)
}

function measure(target: string): number {
  let stat: fs.Stats
  try { stat = fs.statSync(target) } catch { return 0 }
  if (stat.isFile()) return stat.size
  let total = 0
  let entries: fs.Dirent[]
  try { entries = fs.readdirSync(target, { withFileTypes: true }) } catch { return 0 }
  for (const entry of entries) total += measure(path.join(target, entry.name))
  return total
}

/**
 * 启动巡检：清掉超过 24 小时未修改的残留。
 * 覆盖 gengshipin/ 与旧版 gengsucai/ 内条目，以及系统临时目录中历史前缀条目。
 */
export function sweepTmp(base: string = tmpBase(), now: number = Date.now(), maxAgeMs: number = MAX_AGE_MS): { removed: number; freedBytes: number } {
  let removed = 0
  let freedBytes = 0
  const expired = (target: string): boolean => {
    try { return now - fs.statSync(target).mtimeMs > maxAgeMs } catch { return false }
  }
  const drop = (target: string): void => {
    const bytes = measure(target)
    try { fs.rmSync(target, { recursive: true, force: true }) } catch { return }
    removed += 1
    freedBytes += bytes
  }
  for (const root of [tmpRoot(base), ...LEGACY_ROOTS.map(name => path.join(base, name))]) {
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        const target = path.join(root, entry.name)
        if (expired(target)) drop(target)
      }
    } catch {}
  }
  try {
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!LEGACY_PREFIXES.some(prefix => entry.name.startsWith(prefix))) continue
      const target = path.join(base, entry.name)
      if (expired(target)) drop(target)
    }
  } catch {}
  return { removed, freedBytes }
}
