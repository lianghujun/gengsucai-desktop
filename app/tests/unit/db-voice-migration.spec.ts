import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'
import { removeDir } from '../support/files'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

test('@suite-fast db-migration：旧 voice_spec 折进 voiceSpec.prompt 并删除旧列', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-voice-migration-'))
  let db: any = null
  try {
    db = new LibraryDB(root, dict)
    const projectId = db.createAiProject({ name: '音色迁移', assetIds: [] })
    db.db.exec('ALTER TABLE ai_project_cast ADD COLUMN voice_spec TEXT')
    const now = new Date().toISOString()
    db.db.prepare("INSERT INTO ai_project_cast(project_id, cast_id, name, description, voice_spec, source, removed, sort, kind, created_at, updated_at) VALUES(?,?,?,?,?,'manual',0,0,'role',?,?)")
      .run(projectId, 'c1', '主角', null, '女 · 22–30 · 主角 · 电话听筒', now, now)
    db.db.close()

    db = new LibraryDB(root, dict)
    const bundle = db.getAiOutlineBundle(projectId)
    expect(bundle.cast[0].voiceSpec).toEqual({ prompt: '选声要求：性别：女；年龄：22–30；效果：电话听筒' })
    const columns = (db.db.prepare('PRAGMA table_info(ai_project_cast)').all() as { name: string }[]).map(item => item.name)
    expect(columns).not.toContain('voice_spec')
  } finally {
    try { db?.db?.close() } catch {}
    removeDir(root)
  }
})
