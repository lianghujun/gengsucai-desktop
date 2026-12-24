import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { BASELINE_DEMO, BASELINE_ROOT, BASELINE_SETTINGS, DEMO_ROOT, SETTINGS_FILE } from './support/paths'
import { copyTree } from './support/files'

export default async function globalSetup(): Promise<void> {
  fs.rmSync(BASELINE_ROOT, { recursive: true, force: true })
  fs.mkdirSync(BASELINE_ROOT, { recursive: true })
  copyTree(DEMO_ROOT, BASELINE_DEMO)
  const demoDb = path.join(BASELINE_DEMO, '梗视频库', 'library.db')
  if (fs.existsSync(demoDb)) {
    const db = new DatabaseSync(demoDb)
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
    for (const { name } of tables) {
      if (name.startsWith('ai_') || ['tool_approvals', 'platform_tasks'].includes(name)) db.exec(`DELETE FROM ${name}`)
    }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    db.close()
    for (const side of ['library.db-wal', 'library.db-shm']) fs.rmSync(path.join(BASELINE_DEMO, '梗视频库', side), { force: true })
  }
  if (fs.existsSync(SETTINGS_FILE)) {
    const settings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'))
    settings.lastLibrary = path.join(DEMO_ROOT, '梗视频库')
    for (const skill of settings.capabilities?.skills || []) skill.loaded = false
    fs.writeFileSync(BASELINE_SETTINGS, JSON.stringify(settings, null, 2))
  }
}