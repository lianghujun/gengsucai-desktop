import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('@suite-workspace-outline @workspace-ui episode-add-check：新增剧集卡片', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.aiSources())
  const video = sources.find((item: any) => item.kind === 'image')
  const name = `新增剧集-${Date.now()}`
  const project = await window.evaluate(({ name, id }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { name, id: video.id })
  const projectId = project.project.id
  try {
    const before = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    const beforeEpisodes = before.nodes.filter((node: any) => node.kind === 'episode').length
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(500)
    await window.locator('.ai-ow-episode').first().waitFor()
    expect(await window.locator('.ai-ow-episode').count()).toBe(beforeEpisodes)
    await window.locator('.ow-ep-add-card').click()
    await window.waitForTimeout(500)
    const after = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(after.nodes.filter((node: any) => node.kind === 'episode').length).toBe(beforeEpisodes + 1)
    expect(await window.locator('.ai-ow-episode').count()).toBe(beforeEpisodes + 1)
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId)
  }
})
test('@suite-workspace-outline @workspace-ui shot-add-card-check：场次内新增镜头卡片与勾选', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.aiSources())
  const video = sources.find((item: any) => item.kind === 'image')
  const name = `新增镜头-${Date.now()}`
  const project = await window.evaluate(({ name, id }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { name, id: video.id })
  const projectId = project.project.id
  try {
    const before = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    const beforeEpisodes = before.nodes.filter((node: any) => node.kind === 'episode').length
    const beforeScenes = before.nodes.filter((node: any) => node.kind === 'scene').length
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(500)
    await window.locator('.ow-shot-add-card').first().waitFor()
    expect(await window.locator('.ow-scene-label').first()).toContainText('第')
    expect(await window.locator('.ow-shot-add-card').count()).toBe(beforeScenes)
    const beforeShots = await window.evaluate(id => (window as any).api.aiOutline(id), projectId).then((b: any) => b.nodes.filter((node: any) => node.kind === 'shot').length)
    await window.locator('.ow-shot-add-card').first().click()
    await window.waitForTimeout(500)
    const after = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(after.nodes.filter((node: any) => node.kind === 'shot').length).toBe(beforeShots + 1)
    expect(await window.locator('.ow-shot-grip').count()).toBeGreaterThanOrEqual(beforeEpisodes + beforeScenes)
    expect(await window.locator('.ai-shot-item .ow-row-check').count()).toBeGreaterThanOrEqual(beforeShots + 1)
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId)
  }
})
