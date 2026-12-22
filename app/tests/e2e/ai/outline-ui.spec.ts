import fs from 'node:fs'
import path from 'node:path'
import { unzipSync } from 'fflate'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, stubOpenDialog } from '../../support/demo'
import { createImageProject } from '../../support/project'
import { DEMO_ROOT } from '../../support/paths'

test('@suite-workspace-outline @workspace-ui ai-outline-ui-check：大纲树、单页镜头与剧本写回', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 }))
  const video = sources.items.find((item: any) => item.kind === 'image')
  expect(video).toBeTruthy()
  const name = `大纲界面-${Date.now()}`
  const { projectId } = await createImageProject(window, `大纲界面-${Date.now()}`, 1)

  try {
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(500)
    await window.locator('.ai-ow').waitFor()
    const outline = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(outline.shots.length).toBeGreaterThan(0)
    expect(await window.locator('.ai-ow-shot').count()).toBe(outline.shots.length)
    expect(await window.locator('.ai-ow-episode').count()).toBeGreaterThan(0)
    expect(await window.locator('.ai-ow-scene').count()).toBeGreaterThan(0)
    expect(await window.locator('.ai-ow-shot .shot-dot').count()).toBe(outline.shots.length)
    expect(await window.locator('.ai-ow-shot .ow-node-delete').count()).toBe(outline.shots.length)
    expect(await window.locator('.ai-ow-shot .lock').count()).toBe(0)
    expect(await window.locator('.ai-ow-episode .ow-ep-main span').first().textContent()).toContain('镜头')

    await window.locator('.ai-ow-shot').first().click()
    await window.locator('.ai-ow-shotbar').waitFor()
    await expect(window.locator('.ow-card', { hasText: '帧序列' })).toBeVisible()
    await expect(window.locator('.ow-card').filter({ has: window.locator('.ow-card-head b', { hasText: '剧本' }) })).toBeVisible()
    await expect(window.locator('.ow-detail-empty', { hasText: '未引用角色' })).toBeVisible()
    await expect(window.locator('.ow-detail-empty', { hasText: '还没有音频' })).toBeVisible()

    const prompt = `大纲界面测试：${Date.now()}，角色A在街道回头。`
    const editor = window.locator('.ow-script-editor .ow-prompt-section-text').first()
    await editor.fill(prompt)
    await editor.blur()
    await window.waitForTimeout(500)
    const changed = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    const selectedId = await window.locator('.ai-ow-shot.on').getAttribute('data-outline-id')
    const shotId = Number(selectedId)
    expect(changed.shots.find((item: any) => item.outlineId === shotId).positivePrompt).toBe(`# 画面\n${prompt}\n\n# 环境声\n\n# 配乐`)

    await editor.fill('参考 ')
    await editor.pressSequentially('/')
    await window.locator('.ow-ref-palette').waitFor()
    const refSearch = window.locator('.ow-ref-palette-head input')
    await refSearch.press('ArrowDown')
    await expect(window.locator('.ow-ref-palette button.on')).toHaveCount(1)
    await refSearch.press('Enter')
    await editor.blur()
    await window.waitForTimeout(500)
    const refOutline = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(refOutline.shots.find((item: any) => item.outlineId === shotId).refs.length).toBeGreaterThan(0)
    expect(await window.locator('.ow-script-editor .ow-ref-chip').count()).toBeGreaterThan(0)
    expect(await window.locator('.ow-ref-chips').count()).toBe(0)
    await editor.click()
    await window.waitForTimeout(300)
    expect(await window.locator('.ow-script-editor .ow-ref-chip').count()).toBeGreaterThan(0)

    const deleteButton = window.locator('.ai-ow-shot.on .ow-node-delete')
    await expect(deleteButton).toHaveCSS('opacity', '0')
    await window.locator('.ai-ow-shot.on').hover()
    await expect(deleteButton).toHaveCSS('opacity', '1')
    const demoAssets = path.join(DEMO_ROOT, '梗素材库', 'assets')
    const imageFile = fs.readdirSync(demoAssets, { recursive: true }).map(entry => String(entry)).find(file => file.toLowerCase().endsWith('.png') || file.toLowerCase().endsWith('.jpg') || file.toLowerCase().endsWith('.jpeg') || file.toLowerCase().endsWith('.webp'))!
    await stubOpenDialog(app, path.join(demoAssets, imageFile))
    await window.locator('.ow-frame.add').click()
    await window.waitForTimeout(500)
    const withKeyframe = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(withKeyframe.shots.find((item: any) => item.outlineId === shotId).keyframes.length).toBeGreaterThan(0)
    await window.screenshot({ path: testInfo.outputPath('ai-outline.png') })

    const scene = outline.nodes.find((node: any) => node.kind === 'scene')
    const shotNodes = outline.nodes.filter((node: any) => node.kind === 'shot' && node.parentId === scene.id).sort((a: any, b: any) => a.sort - b.sort)
    expect(shotNodes.length).toBeGreaterThan(1)
    const [firstNode, secondNode] = shotNodes
    await window.locator(`.ai-ow-shot[data-outline-id="${firstNode.id}"]`).dragTo(window.locator(`.ai-ow-shot[data-outline-id="${secondNode.id}"]`))
    await window.waitForTimeout(3000)
    const reordered = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    const afterOrder = reordered.nodes.filter((node: any) => node.kind === 'shot' && node.parentId === scene.id).sort((a: any, b: any) => a.sort - b.sort)
    expect(afterOrder[0].id).toBe(secondNode.id)
    expect(afterOrder[1].id).toBe(firstNode.id)


    const planned = await window.evaluate(({ id, parentId }) => (window as any).api.aiOutlineApply(id, {
      nodes: [{ parentId, kind: 'shot', sort: 99, title: '计划镜头：雨夜回头', synopsis: '补一个计划镜头', sourceKind: 'planned' }]
    }), { id: projectId, parentId: scene.id })
    const plannedShot = planned.shots.find((item: any) => item.sourceAssetId == null)
    expect(plannedShot).toBeTruthy()
    const scriptSaved = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(scriptSaved.project.script).toContain(`[shot:${plannedShot.outlineId}]`)
    const output = testInfo.outputPath('pack')
    fs.mkdirSync(output, { recursive: true })
    await app.evaluate(({ dialog }, dir) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: `${dir}\\outline-pack.zip` })
    }, output)
    const pack = await window.evaluate(id => (window as any).api.aiPack(id), projectId)
    expect(pack?.fileCount).toBeGreaterThan(5)
    const entries = unzipSync(new Uint8Array(fs.readFileSync(path.join(output, 'outline-pack.zip'))))
    const manifest = JSON.parse(Buffer.from(entries['manifest.json']).toString('utf8'))
    expect(manifest.project.id).toBe(projectId)
    expect(entries['script.md']).toBeTruthy()
    expect(Buffer.from(entries['script.md']).toString('utf8')).toContain(`[shot:${plannedShot.outlineId}]`)
    expect(JSON.parse(Buffer.from(entries['project.json']).toString('utf8')).script).toContain(`[shot:${plannedShot.outlineId}]`)
    const plannedJson = Object.entries(entries).filter(([key]) => /\/shot\.json$/.test(key)).map(([, data]) => JSON.parse(Buffer.from(data).toString('utf8'))).find((item: any) => item.outlineId === plannedShot.outlineId)
    expect(plannedJson?.planned).toBe(true)
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})
test('@suite-workspace-outline @workspace-ui outline-delete-actions-check：镜头与角色卡片悬停删除', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 }))
  const video = sources.items.find((item: any) => item.kind === 'image')
  expect(video).toBeTruthy()
  const project = await window.evaluate(({ id, name }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { id: video.id, name: `删除按钮-${Date.now()}` })
  const projectId = project.project.id
  try {
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(500)
    await window.locator('.ai-ow-shot').first().waitFor()
    const count = await window.locator('.ai-ow-shot').count()
    expect(count).toBeGreaterThan(0)
    const last = window.locator('.ai-ow-shot').last()
    const lastId = Number(await last.getAttribute('data-outline-id'))
    const shotDel = window.locator(`.ai-ow-shot[data-outline-id="${lastId}"] .ow-node-delete`)
    await expect(shotDel).toHaveCSS('opacity', '0')
    await last.hover()
    await expect(shotDel).toHaveCSS('opacity', '1')
    await shotDel.click()
    await expect(shotDel).toHaveClass(/pending/)
    await expect(window.locator('.ai-ow-shot')).toHaveCount(count)
    await shotDel.click()
    await expect(window.locator('.ai-ow-shot')).toHaveCount(count - 1)
    const afterShot = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(afterShot.shots.some((item: any) => item.outlineId === lastId)).toBe(false)

    await window.locator('.ow-fb-seg-btn', { hasText: '角色' }).click()
    const roleName = `测试角色${Date.now()}`
    await window.locator('.ow-cast-add-card').click()
    await window.locator('.ow-modal .ow-cast-form input').fill(roleName)
    await window.locator('.ow-modal footer button', { hasText: '创建角色' }).click()
    const row = window.locator('.ow-cast-rail-row', { hasText: roleName }).first()
    await row.waitFor()
    const dot = row.locator('.ow-cast-map-dot')
    await expect(dot).toHaveCount(1)
    await expect(dot).not.toHaveClass(/on/)
    const castDel = row.locator('.ow-cast-delete')
    await expect(castDel).toHaveCSS('opacity', '0')
    await row.hover()
    await expect(castDel).toHaveCSS('opacity', '1')
    await castDel.click()
    await expect(window.locator('.ow-cast-rail-row', { hasText: roleName })).toHaveCount(0)
    const afterCast = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(afterCast.cast.some((item: any) => item.name === roleName)).toBe(false)
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})

test('@suite-workspace-outline @workspace-ui outline-scene-add-check：新增场次与集/场选中高亮', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 }))
  const video = sources.items.find((item: any) => item.kind === 'image')
  const project = await window.evaluate(({ id, name }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { id: video.id, name: `场次按钮-${Date.now()}` })
  const projectId = project.project.id
  try {
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(400)
    await window.locator('.ai-ow-shot').first().click()
    await expect(window.locator('.ai-ow-episode-head.on')).toHaveCount(1)
    await expect(window.locator('.ai-ow-scene-head.on')).toHaveCount(1)
    const before = await window.locator('.ai-ow-scene').count()
    await window.locator('.ow-scene-add-card').first().click()
    await expect(window.locator('.ai-ow-scene')).toHaveCount(before + 1)
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})
