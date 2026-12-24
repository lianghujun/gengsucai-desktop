import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeDir } from '../support/files'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'

function dict(version: number, groups: Dictionary['groups']): Dictionary {
  return { version, groups, technical: [] }
}

test('@suite-fast dictionary-reconcile：字典移除项停用并清理，恢复后旧引用可复用', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-dict-'))
    let db1: any = null, db2: any = null, db3: any = null
  try {
    const v1 = dict(1, [
      { key: 'weather', name: '天气', multi: true, applies: [], values: ['晴', '雨', '雪', '雾'] },
      { key: 'scene', name: '场景', multi: true, applies: [], values: ['室内', '室外'] }
    ])
    db1 = new LibraryDB(root, v1)
    db1.db.prepare("INSERT INTO assets(rel_path, original_name, kind, imported_at, title) VALUES('a.png', 'a.png', 'image', ?, '测试素材')").run(new Date().toISOString())
    const tagId = (name: string) => (db1.db.prepare('SELECT id FROM tags WHERE name = ?').get(name) as { id: number }).id
    const add = db1.db.prepare("INSERT INTO asset_tags(asset_id, tag_id, source) VALUES(1, ?, 'manual')")
    add.run(tagId('晴'))
    add.run(tagId('雪'))
    add.run(tagId('室外'))
    expect(db1.addTag(1, 'weather', '雪')).toBe(true)

    const v2 = dict(2, [
      { key: 'weather', name: '天气', multi: true, applies: [], values: ['晴', '雨', '冰雹'] }
    ])
    db2 = new LibraryDB(root, v2)
    const filters = db2.filters()
    const weather = filters.find(item => item.key === 'weather')
    expect(weather?.values).toContain('冰雹')
    expect(weather?.values).not.toContain('雪')
    expect(filters.some(item => item.key === 'scene')).toBe(false)
    const snow = db2.db.prepare("SELECT active FROM tags WHERE name = '雪'").get() as { active: number }
    expect(snow.active).toBe(0)
    const fog = db2.db.prepare("SELECT 1 FROM tags WHERE name = '雾'").get()
    expect(fog).toBeFalsy()
    const scene = db2.db.prepare("SELECT active FROM tag_groups WHERE key = 'scene'").get() as { active: number }
    expect(scene.active).toBe(0)
    expect(db2.addTag(1, 'weather', '雪')).toBe(false)
    const stale = db2.query({ type: '全部', filters: [{ key: 'weather', value: '雪' }], sort: 'default', page: 1, pageSize: 10 })
    expect(stale.total).toBe(0)
    const fresh = db2.query({ type: '全部', filters: [{ key: 'weather', value: '晴' }], sort: 'default', page: 1, pageSize: 10 })
    expect(fresh.total).toBe(1)
    expect(fresh.items[0].tags.map(tag => tag.name)).toEqual(['晴'])

    const v3 = dict(3, [
      { key: 'weather', name: '天气', multi: true, applies: [], values: ['晴', '雨', '雪'] }
    ])
    db3 = new LibraryDB(root, v3)
    const restored = db3.db.prepare("SELECT active FROM tags WHERE name = '雪'").get() as { active: number }
    expect(restored.active).toBe(1)
    expect(db3.addTag(1, 'weather', '雪')).toBe(true)
    const restoredQuery = db3.query({ type: '全部', filters: [{ key: 'weather', value: '雪' }], sort: 'default', page: 1, pageSize: 10 })
    expect(restoredQuery.total).toBe(1)
    expect(restoredQuery.items[0].tags.map(tag => tag.name).sort()).toEqual(['晴', '雪'])
  } finally {
    for (const db of [db1, db2, db3]) { try { db?.db?.close() } catch {} }
    removeDir(root)
  }
})