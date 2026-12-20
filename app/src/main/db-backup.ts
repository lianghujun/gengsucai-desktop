import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { appLog } from './logger'

export type DbBackupScope = 'library' | 'workbench'
export type DbBackupKind = 'auto' | 'manual' | 'pre-restore'

export interface DbBackupFile {
  name: string
  file: string
  kind: DbBackupKind
  size: number
  mtime: number
}

const BACKUP_NAME = /^(auto|manual|pre-restore)-\d{8}-\d{6}(?:-\d{3})?(?:-\d+)?\.db$/
const KEEP_COUNT: Record<DbBackupKind, number> = { auto: 5, manual: 3, 'pre-restore': 3 }
const AUTO_INTERVAL_MS = 24 * 60 * 60 * 1000

function timestamp(now = new Date()): string {
  const pad = (value: number, length = 2) => String(value).padStart(length, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`
}

function backupDir(root: string): string {
  return path.join(root, 'backup')
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

export function listDbBackups(root: string): DbBackupFile[] {
  const dir = backupDir(root)
  let names: string[]
  try { names = fs.readdirSync(dir) } catch { return [] }
  const out: DbBackupFile[] = []
  for (const name of names) {
    const match = BACKUP_NAME.exec(name)
    if (!match) continue
    const file = path.join(dir, name)
    try {
      const stat = fs.statSync(file)
      if (!stat.isFile() || !stat.size) continue
      out.push({ name, file, kind: match[1] as DbBackupKind, size: stat.size, mtime: stat.mtimeMs })
    } catch {}
  }
  return out.sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name))
}

function pruneDbBackups(root: string, kind: DbBackupKind): void {
  const list = listDbBackups(root).filter(item => item.kind === kind)
  for (const old of list.slice(KEEP_COUNT[kind])) {
    try {
      fs.rmSync(old.file, { force: true })
    } catch (error: any) {
      appLog('warn', 'db', '清理旧数据库备份失败', { name: old.name, error: String(error?.message || error) })
    }
  }
}

export function checkpointDb(db: DatabaseSync, mode: 'PASSIVE' | 'TRUNCATE' = 'PASSIVE'): void {
  try { db.exec(`PRAGMA wal_checkpoint(${mode});`) } catch (error: any) {
    appLog('warn', 'db', 'WAL 检查点失败', { mode, error: String(error?.message || error) })
  }
}

export function createDbBackup(db: DatabaseSync, root: string, kind: DbBackupKind, scope: DbBackupScope): DbBackupFile {
  const dir = backupDir(root)
  fs.mkdirSync(dir, { recursive: true })
  const base = `${kind}-${timestamp()}`
  let name = `${base}.db`
  let target = path.join(dir, name)
  let suffix = 1
  while (fs.existsSync(target)) {
    name = `${base}-${suffix++}.db`
    target = path.join(dir, name)
  }
  db.exec(`VACUUM INTO ${sqlString(target)}`)
  const stat = fs.statSync(target)
  pruneDbBackups(root, kind)
  appLog('info', 'db', '已创建数据库备份', { scope, kind, name, bytes: stat.size })
  return { name, file: target, kind, size: stat.size, mtime: stat.mtimeMs }
}

export function ensureAutoBackup(db: DatabaseSync, root: string, scope: DbBackupScope): DbBackupFile | null {
  const newest = listDbBackups(root).find(item => item.kind === 'auto')
  if (newest && Date.now() - newest.mtime < AUTO_INTERVAL_MS) return null
  try {
    return createDbBackup(db, root, 'auto', scope)
  } catch (error: any) {
    appLog('error', 'db', '自动数据库备份失败', { scope, error: String(error?.message || error) })
    return null
  }
}

export function validateBackupFile(file: string): boolean {
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(file)
    const row = db.prepare('PRAGMA quick_check(1)').get() as Record<string, unknown> | undefined
    const value = row ? String(Object.values(row)[0] ?? '') : ''
    return value === 'ok'
  } catch {
    return false
  } finally {
    try { db?.close() } catch {}
  }
}
