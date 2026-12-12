import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'
import { createImageProject, firstImageSource } from '../../support/project'

test('@suite-workspace-project @project-core ai-project-isolation-check：源素材删除后项目快照仍可用', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const { source: image } = await firstImageSource(window)
  const { projectId } = await createImageProject(window, `项目隔离-${Date.now()}`, 1)
  try {
    const before = await window.evaluate(id => (window as any).api.aiGet(id), projectId)
    expect(before.assets.length).toBe(1)
    const outlineBefore = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(outlineBefore.shots.length).toBe(2)
    const firstRel = outlineBefore.shots[0].firstRel
    expect(String(firstRel).startsWith(`ai-projects/${projectId}/frames/`)).toBe(true)

    await window.evaluate(id => (window as any).api.deleteAsset(id), image.id)
    await window.waitForTimeout(500)

    const after = await window.evaluate(id => (window as any).api.aiGet(id), projectId)
    expect(after.assets.length).toBe(1)
    const outlineAfter = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(outlineAfter.shots.length).toBe(outlineBefore.shots.length)
    expect(outlineAfter.shots[0].firstRel).toBe(firstRel)
    expect(outlineAfter.shots[0].firstUrl).toBeTruthy()
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})
test('@suite-workspace-project @project-core ai-project-isolation-add-check：删除镜头后新增素材不会回填旧源镜头', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const { projectId } = await createImageProject(window, `项目增量隔离-${Date.now()}`, 1)
  const sources = await window.evaluate(() => (window as any).api.aiSources())
  const image = sources.filter((item: any) => item.kind === 'image')[1]
  try {
    const outline = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(outline.shots.length).toBeGreaterThan(1)
    const removed = outline.shots[0]
    await window.evaluate(({ id, outlineId }) => (window as any).api.aiOutlineApply(id, { removeNodeIds: [outlineId] }), { id: projectId, outlineId: removed.outlineId })
    const afterDelete = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(afterDelete.shots.length).toBe(outline.shots.length - 1)
    expect(afterDelete.shots.some((shot: any) => shot.outlineId === removed.outlineId)).toBe(false)

    await window.evaluate(({ id, assetId }) => (window as any).api.aiAddAssets(id, [assetId]), { id: projectId, assetId: image.id })
    const afterAdd = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(afterAdd.shots.length).toBe(outline.shots.length)
    expect(afterAdd.shots.some((shot: any) => shot.outlineId === removed.outlineId)).toBe(false)
    expect(afterAdd.shots.some((shot: any) => shot.sourceKind === 'image')).toBe(true)
    const afterBundle = await window.evaluate(id => (window as any).api.aiGet(id), projectId)
    expect(afterBundle.assets.some((asset: any) => asset.sha256 === image.sha256)).toBe(true)
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})
