import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('@suite-workspace-outline @workspace-ui workbench-add-source：添加素材支持预览、多选与右下加入', async ({ app, window, appErrors }, testInfo) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.aiSources())
  const video = sources.find((item: any) => item.kind === 'image')
  const project = await window.evaluate(({ name, id }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { name: `添加素材-${Date.now()}`, id: video.id })
  const projectId = project.project.id
  try {
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await expect(window.locator('.ai-workspace')).toBeVisible({ timeout: 15000 })
    await window.locator('.ai-ws-actions [title="添加素材"]').click()
    const modal = window.locator('.ai-modal').filter({ hasText: '添加素材' })
    await expect(modal).toBeVisible()
    const rows = modal.locator('.ow-source')
    await expect(rows.first()).toBeVisible()
    expect(await modal.locator('.ow-source img, .ow-source-glyph').count()).toBeGreaterThan(0)
    await rows.nth(0).click()
    await rows.nth(1).click()
    await expect(modal.locator('.ow-source.on')).toHaveCount(2)
    await expect(modal.locator('.ow-check-box.on')).toHaveCount(2)
    await expect(modal.locator('.ow-source-foot')).toContainText('2 已选')
    const footer = await modal.locator('.ow-source-foot').boundingBox()
    const action = await modal.locator('.ow-source-foot .btn.primary').boundingBox()
    expect(footer).toBeTruthy()
    expect(action).toBeTruthy()
    expect(action!.x).toBeGreaterThan(footer!.x + footer!.width / 2)
    await window.screenshot({ path: testInfo.outputPath('add-source-modal.png') })
    await modal.locator('.ai-x').click()
    expect(appErrors).toEqual([])
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})