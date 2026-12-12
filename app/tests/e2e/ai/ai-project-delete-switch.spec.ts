import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('@suite-workspace-project @project-core ai-project-delete-switch：删除当前工作台后自动打开下一个项目', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  const video = await window.evaluate(async () => {
    const result = await (window as any).api.query({ type: '图片', filters: [], sort: 'default', page: 1, pageSize: 1 })
    return result.items[0]
  })
  expect(video?.id).toBeTruthy()
  const stamp = Date.now()
  const first = await window.evaluate(({ id, name }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { id: video.id, name: `自动切换-A-${stamp}` })
  const second = await window.evaluate(({ id, name }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { id: video.id, name: `自动切换-B-${stamp}` })
  const firstId = first.project.id
  const secondId = second.project.id
  try {
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(600)
    await window.locator('.ai-ow-title-row').waitFor()
    if (!(await window.locator('.ai-ow-title b').innerText()).includes(`自动切换-B-${stamp}`)) {
      await window.locator('.ai-project-row', { hasText: `自动切换-B-${stamp}` }).click()
      await window.locator('.ai-ow-title-row').waitFor()
    }
    await expect(window.locator('.ai-ow-title b')).toContainText(`自动切换-B-${stamp}`)
    await window.locator('.mini[title="删除工作台"]').click()
    await expect(window.locator('.ai-confirm')).toBeVisible()
    await window.locator('.ai-confirm .btn.danger').click()
    await expect(window.locator('.ai-ow-title b')).toContainText(`自动切换-A-${stamp}`, { timeout: 10000 })
    expect(appErrors).toEqual([])
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), secondId).catch(() => {})
    await window.evaluate(id => (window as any).api.aiDelete(id), firstId).catch(() => {})
  }
})