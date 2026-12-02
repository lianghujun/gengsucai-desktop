import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { unzipSync } from 'fflate'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, shot, stubOpenDialog } from '../../support/demo'
import { analysis, detail, firstAsset, openAnalysis } from '../../support/library'
import { MODEL_ENABLED } from '../../support/env'
import { DEMO_ROOT } from '../../support/paths'
import { copyTree } from '../../support/files'

const IND_MEDIA = path.join(process.env.USERPROFILE || '', '个体库', 'media')

async function tempImage(app: any, window: any, testInfo: any, name: string): Promise<string> {
  const image = await firstAsset(window, 'image', asset => asset.name.includes('pic01'))
  const record = await detail(window, image.id)
  const target = testInfo.outputPath(name)
  fs.writeFileSync(target, Buffer.concat([fs.readFileSync(path.join(DEMO_ROOT, '梗素材库', record.relPath)), Buffer.from(`individual:${name}`)]))
  return target
}

test('individual-check：新建个体、四视图与视图锁定', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const name = `测试个体-${Date.now()}`
  const record = await window.evaluate(n => (window as any).api.individualCreate({
    name: n, alias: '手工导入示例', entityType: 'animal',
    description: '橘色虎斑 · 圆脸 · 白手套', traits: []
  }), name)
  let id: number | null = record.id
  try {
    for (const kind of ['head', 'front', 'back', 'side']) {
      const file = await tempImage(app, window, testInfo, `${kind}.png`)
      await stubOpenDialog(app, file)
      await window.evaluate(args => (window as any).api.individualImportView(args.id, args.kind), { id, kind })
      await window.waitForTimeout(400)
    }
    await window.reload()
    await window.waitForLoadState('domcontentloaded')
    await window.waitForTimeout(1200)
    await window.click('.module:has-text("个体库")')
    await window.waitForTimeout(500)
    await window.locator('.ind-card', { hasText: name }).first().click()
    await window.waitForTimeout(400)
    expect(await window.locator('.ind-big-img img').count()).toBe(4)
    await window.locator('.ind-view-actions .lock-btn').first().click()
    await window.waitForTimeout(300)
    expect((await window.locator('.ind-view-actions .lock-btn').first().getAttribute('class'))?.includes('on')).toBe(true)
    await shot(window, testInfo, 'individual-live.png')
  } finally {
    if (id != null) await window.evaluate(individualId => (window as any).api.individualDelete(individualId), id).catch(() => {})
  }
})

test('individual-extra-check：参考图导入与整体锁定', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const name = `参考图个体-${Date.now()}`
  const record = await window.evaluate(n => (window as any).api.individualCreate({
    name: n, alias: '', entityType: 'person', description: '参考图导入测试', traits: []
  }), name)
  try {
    const first = await tempImage(app, window, testInfo, 'ref1.png')
    const second = await tempImage(app, window, testInfo, 'ref2.png')
    await stubOpenDialog(app, [first, second])
    const imported = await window.evaluate(id => (window as any).api.individualImportRefs(id), record.id)
    expect(imported.count).toBe(2)
    expect(imported.record.refs.length).toBe(2)
    const primary = imported.record.refs.find((ref: any) => ref.primary)
    const other = imported.record.refs.find((ref: any) => !ref.primary)
    expect(primary && other).toBeTruthy()
    const promoted = await window.evaluate(args => (window as any).api.individualSetPrimaryRef(args.id, args.refId), { id: record.id, refId: other.id })
    expect(promoted.refs.find((ref: any) => ref.id === other.id).primary).toBe(true)
    const pruned = await window.evaluate(args => (window as any).api.individualDeleteRef(args.id, args.refId), { id: record.id, refId: other.id })
    expect(pruned.refs.length).toBe(1)
    expect(pruned.refs[0].id).toBe(primary.id)
    expect(pruned.refs[0].primary).toBe(true)
    const locked = await window.evaluate(id => (window as any).api.individualUpdate(id, { locked: true }), record.id)
    expect(locked.status).toBe('locked')
  } finally {
    await window.evaluate(id => (window as any).api.individualDelete(id), record.id).catch(() => {})
  }
})

test('merge-ui-check：角色合并同步镜头、场次与摘要', async ({ app, window }, testInfo) => {
  const root = testInfo.outputPath('merge-lib')
  copyTree(path.join(DEMO_ROOT, '梗素材库'), path.join(root, '梗素材库'))
  const dbFile = path.join(root, '梗素材库', 'library.db')
  fs.rmSync(`${dbFile}-wal`, { force: true })
  fs.rmSync(`${dbFile}-shm`, { force: true })
  const db = new DatabaseSync(dbFile)
  const row = db.prepare("select id, cast_json from assets where kind = 'video'").get() as any
  const cast = JSON.parse(row.cast_json)
  cast.push({ id: '角色B', name: '路人', description: '街边驻足观看的游客，外观与角色A不同' })
  db.prepare('update assets set cast_json = ? where id = ?').run(JSON.stringify(cast), row.id)
  db.prepare('update scenes set characters_json = ? where asset_id = ?').run(JSON.stringify(['角色A', '角色B']), row.id)
  db.prepare('update shots set characters_json = ? where asset_id = ?').run(JSON.stringify(['角色A', '角色B']), row.id)
  db.close()

  await stubOpenDialog(app, path.join(root, '梗素材库'))
  await window.evaluate(() => (window as any).api.pickLibrary('open'))
  await window.reload()
  await window.waitForLoadState('domcontentloaded')
  await window.waitForTimeout(1200)
  const video = await firstAsset(window, 'video')
  await openAnalysis(window, video)
  await window.locator('.sp-tabs span', { hasText: '场次' }).click()
  const before = await window.locator('.cast-item').count()
  expect(before).toBe(2)
  await window.locator('.cast-item .merge-sel').first().selectOption('角色B')
  await window.locator('.merge-confirm .mini.primary').click()
  await window.waitForTimeout(800)
  expect(await window.locator('.cast-item').count()).toBe(1)
  const after = await analysis(window, video.id)
  expect(after.cast.length).toBe(1)
  expect(after.cast[0].id).toBe('角色B')
  expect(after.shots[0].characters.join(',')).toBe('角色B')
  expect(String(after.scenes[0].summary || '')).not.toContain('角色A')
})

test('@model cast-refine-check：角色与场次描述一致并导出 Markdown', async ({ app, window }, testInfo) => {
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  await window.evaluate(id => (window as any).api.setAnalysisLocks(id, { structure: false, metadata: false, audio: false, summary: false }), video.id)
  await window.evaluate(id => (window as any).api.runAnalysis(id, true), video.id)
  const started = Date.now()
  let bundle: any = null
  while (Date.now() - started < 300_000) {
    await window.waitForTimeout(1000)
    bundle = await analysis(window, video.id)
    if (bundle?.run && ['done', 'partial', 'failed'].includes(bundle.run.status)) break
  }
  expect(['done', 'partial']).toContain(bundle?.run?.status)
  expect(bundle.shots.length).toBeGreaterThan(0)
  expect(bundle.scenes.length).toBeGreaterThan(0)
  const record = await detail(window, video.id)
  expect(record.tags.length).toBeGreaterThan(0)
  await shot(window, testInfo, 'cast-refine.png')
})

test('export-transcript-check：导出包含台词、声音与场次', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  const output = testInfo.outputPath('exports')
  fs.mkdirSync(output, { recursive: true })
  await app.evaluate(({ dialog }, dir) => {
    dialog.showSaveDialog = async (_w, options) => {
      const base = options && options.defaultPath ? String(options.defaultPath).split(/[\\/]/).pop() : 'export.zip'
      return { canceled: false, filePath: `${dir}\\${base}` }
    }
  }, output)
  const zipPath = await window.evaluate(id => (window as any).api.exportAnalysis(id, 'zip'), video.id)
  expect(zipPath && fs.existsSync(zipPath)).toBe(true)
  const entries = unzipSync(new Uint8Array(fs.readFileSync(zipPath as string)))
  const bundle = JSON.parse(Buffer.from(entries['shots.json']).toString('utf8'))
  expect(bundle.transcript.length).toBeGreaterThan(0)
  expect(bundle.audio.length).toBeGreaterThan(0)
  expect(bundle.scenes.length).toBeGreaterThan(0)
  expect(bundle.asset.width).toBeGreaterThan(0)
  const screenplay = JSON.parse(Buffer.from(entries['screenplay.json']).toString('utf8'))
  expect(screenplay.transcript.length).toBeGreaterThan(0)
  expect(screenplay.audio.length).toBeGreaterThan(0)
  const markdown = Buffer.from(entries['screenplay.md']).toString('utf8')
  expect(markdown).toContain('背景声')
  expect(markdown).toContain('台词 / 旁白')
})

test('@model role-align-check：镜头角色注册与场次摘要覆盖', async ({ app, window }) => {
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  await window.evaluate(id => (window as any).api.setAnalysisLocks(id, { structure: false, metadata: false, audio: false, summary: false }), video.id)
  await window.evaluate(id => (window as any).api.runAnalysis(id, true), video.id)
  const started = Date.now()
  let bundle: any = null
  while (Date.now() - started < 300_000) {
    await window.waitForTimeout(1000)
    bundle = await analysis(window, video.id)
    if (bundle?.run && ['done', 'partial', 'failed'].includes(bundle.run.status)) break
  }
  expect(['done', 'partial']).toContain(bundle?.run?.status)
  const cast = new Set((bundle.cast || []).map((role: any) => role.id))
  for (const shot of bundle.shots) {
    for (const role of shot.characters || []) expect(cast.has(role)).toBe(true)
  }
  for (const scene of bundle.scenes) {
    for (const role of scene.characters || []) expect(cast.has(role)).toBe(true)
  }
})

test('role-ui-check：分镜与场次展示角色并导出', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  await openAnalysis(window, video)
  await window.locator('.sp-tabs span', { hasText: '场次' }).click()
  await window.waitForTimeout(400)
  expect(await window.locator('.scene-roles').count()).toBeGreaterThan(0)
  const output = testInfo.outputPath('roles-export')
  fs.mkdirSync(output, { recursive: true })
  await app.evaluate(({ dialog }, dir) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: `${dir}\\roles.md` })
  }, output)
  await window.locator('.sp-actions .btn', { hasText: '导出 Markdown' }).click()
  await window.waitForTimeout(800)
  const markdown = fs.readFileSync(path.join(output, 'roles.md'), 'utf8')
  expect(markdown).toMatch(/角色A（[^）]+）：/)
  expect(markdown).toMatch(/角色：角色A（/)
})

test('@model qwen-real-check：编辑式生成正面/侧面并输出透明 RGBA', async ({ app, window }, testInfo) => {
  test.setTimeout(360_000)
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  const ref = await tempImage(app, window, testInfo, 'qwen-ref.png')
  const name = `生成验收-${Date.now()}`
  const record = await window.evaluate(n => (window as any).api.individualCreate({
    name: n, alias: '', entityType: 'person', description: '女性歌手，黑色外套与灰色短裙。',
    traits: [{ key: '服装', value: '黑色外套、灰色短裙' }]
  }), name)
  try {
    await stubOpenDialog(app, ref)
    await window.evaluate(id => (window as any).api.individualImportRefs(id), record.id)
    const result = await window.evaluate(id => (window as any).api.generationRun({
      individualId: id, slots: ['front', 'side'], extraPrompt: '', seed: 20261203, width: 832, height: 1472
    }), record.id)
    expect(result?.failed || []).toEqual([])
    const views = result?.record?.views || []
    const front = views.find((view: any) => view.kind === 'front')
    const side = views.find((view: any) => view.kind === 'side')
    expect(front && side).toBeTruthy()
    const info = pngInfo(path.join(IND_MEDIA, side.relPath))
    expect(info.colorType).toBe(6)
    expect([info.width, info.height]).toEqual([832, 1472])
    expect(String(side.generation?.negativePrompt || '')).toContain('手持物')
    expect(String(side.generation?.effectivePrompt || '')).toContain('不要出现')
    expect(side.generation?.refs?.length).toBe(1)
  } finally {
    await window.evaluate(id => (window as any).api.individualDelete(id), record.id).catch(() => {})
  }
})

test('@model batch-turn-check：四视图整批生成与默认抠图档位', async ({ app, window }, testInfo) => {
  test.setTimeout(360_000)
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  const ref = await tempImage(app, window, testInfo, 'batch-ref.png')
  const name = `整批转位-${Date.now()}`
  const record = await window.evaluate(n => (window as any).api.individualCreate({
    name: n, alias: '', entityType: 'person', description: '女性歌手，黑色外套与灰色短裙。',
    traits: [{ key: '服装', value: '黑色外套、灰色短裙' }]
  }), name)
  try {
    await stubOpenDialog(app, ref)
    await window.evaluate(id => (window as any).api.individualImportRefs(id), record.id)
    const result = await window.evaluate(id => (window as any).api.generationRun({
      individualId: id, slots: ['front', 'back', 'side', 'head'], extraPrompt: '', seed: 888690386, width: 832, height: 1472
    }), record.id)
    expect(result?.failed || []).toEqual([])
    const status = await window.evaluate(() => (window as any).api.generationStatus(true))
    expect(status?.profile?.bgModel).toBe('BiRefNet-HR-matting')
    for (const view of result?.record?.views || []) {
      const info = pngInfo(path.join(IND_MEDIA, view.relPath))
      expect([info.width, info.height]).toEqual(view.kind === 'head' ? [1024, 1280] : [832, 1472])
      expect(info.colorType).toBe(6)
    }
    const back = result.record.views.find((view: any) => view.kind === 'back')
    const side = result.record.views.find((view: any) => view.kind === 'side')
    expect(String(back?.generation?.prompt || '')).toContain('身体转过 180 度')
    expect(String(side?.generation?.prompt || '')).toContain('完全转向画面一侧')
  } finally {
    await window.evaluate(id => (window as any).api.individualDelete(id), record.id).catch(() => {})
  }
})

test('@model ffprompt-check：自定义视角提示词进入生成记录', async ({ app, window }, testInfo) => {
  test.setTimeout(360_000)
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  const ref = await tempImage(app, window, testInfo, 'ff-ref.png')
  const name = `提示词对照-${Date.now()}`
  const prompts = {
    head: '同一个人，同一张脸和头发。紧凑的头部特写：脸部占据大部分，正对镜头，纯净浅色背景。',
    front: '全身正面视图：主体正对镜头，完整入画。',
    back: '将图1中的同一个人整个身体转过180度，完全背对镜头。只展示衣服背面。',
    side: '将图1中的同一个人完全转向画面左边，呈现90度正侧面。'
  }
  await window.evaluate(value => (window as any).api.updateSettings({ generationPrompts: value }), prompts)
  const record = await window.evaluate(n => (window as any).api.individualCreate({
    name: n, alias: '', entityType: 'person', description: '女性歌手，黑色外套与灰色短裙。',
    traits: [{ key: '服装', value: '黑色外套、灰色短裙' }]
  }), name)
  try {
    await stubOpenDialog(app, ref)
    await window.evaluate(id => (window as any).api.individualImportRefs(id), record.id)
    const first = await window.evaluate(id => (window as any).api.generationRun({
      individualId: id, slots: ['front', 'back', 'side'], extraPrompt: '', seed: 888690386, width: 832, height: 1472
    }), record.id)
    expect(first?.failed || []).toEqual([])
    const back = first.record.views.find((view: any) => view.kind === 'back')
    expect(back?.generation?.prompt).toContain('只展示衣服背面')
    const head = await window.evaluate(id => (window as any).api.generationRun({
      individualId: id, slots: ['head'], extraPrompt: '', seed: 888690386, width: 1024, height: 1280
    }), record.id)
    expect(head?.failed || []).toEqual([])
    const recordAfter = await window.evaluate(id => (window as any).api.individualGet(id), record.id)
    expect(recordAfter.views.some((view: any) => view.kind === 'head')).toBe(true)
  } finally {
    await window.evaluate(id => (window as any).api.individualDelete(id), record.id).catch(() => {})
  }
})

function pngInfo(file: string): { width: number; height: number; colorType: number } {
  const buffer = fs.readFileSync(file)
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20), colorType: buffer[25] }
}