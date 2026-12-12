import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

async function createImageProject(window: any, name: string): Promise<{ projectId: number; imageId: number }> {
  const sources = await window.evaluate(() => (window as any).api.aiSources())
  const image = sources.find((item: any) => item.kind === 'image')
  expect(image).toBeTruthy()
  const project = await window.evaluate(({ name, id }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { name, id: image.id })
  return { projectId: project.project.id, imageId: image.id }
}

test('@suite-library-assets @asset-remove ai-asset-delete-key-check：选中素材后 Delete 键移除且保留库文件', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const name = `Delete移除-${Date.now()}`
  const { projectId, imageId } = await createImageProject(window, name)
  try {
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(500)
    await window.locator('.ai-shot-item').first().click()
    await window.keyboard.press('Delete')
    await window.waitForTimeout(250)
    await window.keyboard.press('Delete')
    await window.waitForTimeout(600)
    const outline = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(outline.shots.some((shot: any) => shot.sourceAssetId === imageId)).toBe(false)
    const found = await window.evaluate(id => {
      const result = (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 })
      return result.then((data: any) => data.items.some((item: any) => item.id === id))
    }, imageId)
    expect(found).toBe(true)
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId)
  }
})