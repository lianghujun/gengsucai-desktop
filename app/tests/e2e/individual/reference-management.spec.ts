import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, shot, stubOpenDialog } from '../../support/demo'
import { detail, firstAsset } from '../../support/library'
import { DEMO_ROOT } from '../../support/paths'

test('@suite-individual 参考图管理：单独新建入口、主参考切换与删除', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const name = `参考图管理-${Date.now()}`
  const record = await window.evaluate(n => (window as any).api.individualCreate({
    name: n, alias: '', entityType: 'person', description: '参考图管理测试', traits: []
  }), name)
  try {
    const image = await firstAsset(window, 'image', asset => asset.name.includes('pic01'))
    const source = await detail(window, image.id)
    const refs: string[] = []
    for (const index of [1, 2]) {
      const file = testInfo.outputPath(`ref-${index}.png`)
      fs.writeFileSync(file, Buffer.concat([fs.readFileSync(path.join(DEMO_ROOT, '梗视频库', source.relPath)), Buffer.from(`ref-${index}`)]))
      refs.push(file)
    }
    await stubOpenDialog(app, refs)
    await window.evaluate(id => (window as any).api.individualImportRefs(id), record.id)

    await window.reload()
    await window.waitForLoadState('domcontentloaded')
    await window.waitForTimeout(1200)
    await window.click('.lib-cat:has-text("个体")')
    await window.waitForTimeout(500)
    await window.locator('.all-card', { hasText: name }).first().click()
    await window.waitForTimeout(500)

    await expect(window.locator('.toolbar-right .lib-import')).toHaveAttribute('aria-label', '新建个体')
    await expect(window.locator('.ind-detail-actions')).toHaveCount(0)
    const refActions = window.locator('.ind-ref-actions .ind-ref-act')
    await expect(refActions).toHaveCount(3)
    await expect(refActions.first()).toHaveAttribute('aria-label', '编辑资料')
    await expect(refActions.nth(1)).toHaveAttribute('aria-label', '补充并解析')
    await expect(refActions.nth(2)).toHaveAttribute('aria-label', '删除参考图')
    const starBox = await window.locator('.ind-ref-pick').boundingBox()
    const actionBox = await refActions.first().boundingBox()
    expect(starBox!.x).toBeLessThan(actionBox!.x)
    await window.locator('.ind-ref-top').hover()
    await expect(refActions.first()).toHaveCSS('opacity', '1')
    await shot(window, testInfo, 'references-actions.png')
    await expect(window.locator('.ind-ref-slide')).toHaveCount(1)
    await expect(window.locator('.ind-ref-dot')).toHaveCount(2)
    await expect(window.locator('.ind-ref-dot.on')).toHaveCount(1)
    await shot(window, testInfo, 'references-before.png')

    await window.locator('.ind-ref-dot').nth(1).click()
    await window.locator('.ind-ref-pick').click()
    await expect(window.locator('.ind-ref-dot')).toHaveCount(2)
    const promoted = await window.evaluate(id => (window as any).api.individualGet(id), record.id)
    const primaryId = promoted.refs.find((ref: any) => ref.primary).id
    expect(promoted.refs.filter((ref: any) => ref.primary).length).toBe(1)
    await window.locator('.ind-ref-dot').nth(1).click()
    await window.locator('.ind-ref-del').click()
    await expect(window.locator('.ind-confirm')).toHaveCount(1)
    await window.locator('.ind-confirm .ind-btn.danger').click()
    await expect(window.locator('.ind-ref-dot')).toHaveCount(0)
    const after = await window.evaluate(id => (window as any).api.individualGet(id), record.id)
    expect(after.refs.length).toBe(1)
    expect(after.refs[0].id).toBe(primaryId)
    expect(after.refs[0].primary).toBe(true)
    await shot(window, testInfo, 'references-after.png')
  } finally {
    await window.evaluate(id => (window as any).api.individualDelete(id), record.id).catch(() => {})
  }
})