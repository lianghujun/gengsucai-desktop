import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, shot, stubOpenDialog } from '../../support/demo'
import { detail, firstAsset } from '../../support/library'
import { DEMO_ROOT } from '../../support/paths'

async function tempImage(app: any, window: any, testInfo: any, name: string): Promise<string> {
  const image = await firstAsset(window, 'image', asset => asset.name.includes('pic01'))
  const record = await detail(window, image.id)
  const target = testInfo.outputPath(name)
  fs.writeFileSync(target, Buffer.concat([fs.readFileSync(path.join(DEMO_ROOT, '梗视频库', record.relPath)), Buffer.from(`individual:${name}`)]))
  return target
}

test('@suite-individual individual-check：新建个体与四视图手动导入', async ({ app, window }, testInfo) => {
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
    await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForTimeout(400)
    await window.click('.lib-cat:has-text("个体")')
    await window.waitForTimeout(500)
    await window.locator('.all-card', { hasText: name }).first().click()
    await window.waitForTimeout(400)
    expect(await window.locator('.ind-big-img img').count()).toBe(4)
    await expect(window.locator('.ind-description')).toContainText('橘色虎斑')
    await shot(window, testInfo, 'individual-live.png')
  } finally {
    if (id != null) await window.evaluate(individualId => (window as any).api.individualDelete(individualId), id).catch(() => {})
  }
})

test('@suite-individual individual-extra-check：参考图导入与主参考切换', async ({ app, window }, testInfo) => {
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
  } finally {
    await window.evaluate(id => (window as any).api.individualDelete(id), record.id).catch(() => {})
  }
})
