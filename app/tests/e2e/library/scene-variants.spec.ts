import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, shot, stubOpenDialog } from '../../support/demo'
import { DEMO_ROOT } from '../../support/paths'
import { copyTree } from '../../support/files'

test('@suite-library-assets scene-variant-check：变体归属场景、主列表排除与级联删除', async ({ app, window }, testInfo) => {
  const root = testInfo.outputPath('variant-lib')
  copyTree(path.join(DEMO_ROOT, '梗素材库'), path.join(root, '梗素材库'))
  const dbFile = path.join(root, '梗素材库', 'library.db')
  fs.rmSync(`${dbFile}-wal`, { force: true })
  fs.rmSync(`${dbFile}-shm`, { force: true })
  const db = new DatabaseSync(dbFile)
  const cols = db.prepare('PRAGMA table_info(assets)').all() as { name: string }[]
  if (!cols.some(col => col.name === 'parent_asset_id')) db.exec('ALTER TABLE assets ADD COLUMN parent_asset_id INTEGER')
  const rows = db.prepare("select id, title from assets where kind = 'image' order by id limit 2").all() as any[]
  db.prepare('update assets set parent_asset_id = ? where id = ?').run(rows[0].id, rows[1].id)
  db.close()

  await stubOpenDialog(app, path.join(root, '梗素材库'))
  await window.evaluate(() => (window as any).api.pickLibrary('open'))
  await window.reload()
  await window.waitForLoadState('domcontentloaded')
  await window.waitForTimeout(1200)

  const parent = await window.evaluate(id => (window as any).api.detail(id), rows[0].id)
  expect(parent.variants.length).toBe(1)
  expect(parent.variants[0].id).toBe(rows[1].id)
  const listing = await window.evaluate(name => (window as any).api.query({ type: '图片', filters: [], keyword: name, sort: 'default', page: 1, pageSize: 50 }), parent.name)
  expect(listing.items.some((item: any) => item.id === rows[1].id)).toBe(false)

  await window.locator('.all-card').filter({ hasText: parent.name.slice(0, 6) }).first().click()
  await window.waitForTimeout(500)
  await expect(window.locator('.variant-card')).toHaveCount(1)
  await shot(window, testInfo, 'scene-variant.png')

  await window.evaluate(id => (window as any).api.deleteAsset(id), rows[0].id)
  expect(await window.evaluate(id => (window as any).api.detail(id), rows[0].id)).toBeNull()
  expect(await window.evaluate(id => (window as any).api.detail(id), rows[1].id)).toBeNull()
})
