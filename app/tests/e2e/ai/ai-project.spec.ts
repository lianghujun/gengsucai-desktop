import fs from 'node:fs'
import path from 'node:path'
import { unzipSync } from 'fflate'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, stubOpenDialog } from '../../support/demo'
import { firstAsset, openAsset } from '../../support/library'
import { DEMO_ROOT } from '../../support/paths'
import { copyTree } from '../../support/files'
import { firstImageSource } from '../../support/project'

test('@suite-workspace-project @project-core ai-project-check：一级入口、新建项目与镜头持久化', async ({ app, window, appErrors }, testInfo) => {
  await openDemoLibrary(app, window)
  await window.locator('.module', { hasText: 'AI 工作台' }).click()
  await window.waitForTimeout(700)
  expect(await window.locator('.ai-page').count()).toBe(1)

  const name = `AI 项目-${Date.now()}`
  await window.locator('.ai-empty-list .btn.primary').click()
  await window.locator('.ai-modal').waitFor()
  await window.locator('.ai-field input').fill(name)
  const { index } = await firstImageSource(window)
  await window.locator('.ai-source-row').nth(index).click()
  await window.locator('.ai-modal-foot .btn.primary').click()
  await window.locator('.ai-workspace').waitFor()
  await window.waitForTimeout(500)

  expect(await window.locator('.ai-shot-item').count()).toBe(1)
  let projectId = 0
  try {
    const projects = await window.evaluate(() => (window as any).api.aiProjects())
    const project = projects.find((p: any) => p.name === name)
    expect(project).toBeTruthy()
    projectId = project.id

    const initial = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(initial.shots.length).toBe(1)
    expect(String(initial.shots[0].firstRel).startsWith(`ai-projects/${projectId}/frames/`)).toBe(true)
    expect(initial.shots[0].lastRel).toBeNull()

    await expect(window.locator('.ow-card-head b', { hasText: '台词' })).toHaveCount(1)
    await expect(window.locator('.ow-card-head b', { hasText: '调度' })).toHaveCount(1)
    const prompt = '测试提示词：角色A在黄昏街道完成壁画，侧光，纪实自然。'
    await window.locator('.ow-script-editor .ow-prompt-section-text').first().fill(prompt)
    await window.locator('.ow-script-editor .ow-prompt-section-text').first().blur()
    await window.waitForTimeout(500)
    const selectedOutline = Number(await window.locator('.ai-ow-shot.on').getAttribute('data-outline-id'))
    let bundle = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(bundle.shots.find((item: any) => item.outlineId === selectedOutline).positivePrompt).toBe(`# 画面\n${prompt}\n\n# 环境声\n\n# 配乐`)

    await window.locator('.ow-frame-actions button', { hasText: '从项目帧选择' }).click()
    await window.locator('.ui-menu-item', { hasText: '设为首帧' }).click()
    await window.locator('.ai-frame-option').first().click()
    await window.locator('.ai-frame-modal .ai-modal-foot .btn.primary').click()
    await window.waitForTimeout(500)
    bundle = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(bundle.shots.find((item: any) => item.outlineId === selectedOutline).firstRel).toBeTruthy()

    await window.locator('.ai-ws-actions button[title="设置"]').click()
    await expect(window.locator('.settings')).toBeVisible()
    await window.locator('.settings .set-back').click()
    await window.locator('.ai-workspace').waitFor()

    await window.locator('.ai-ws-actions .mini', { hasText: '项目设置' }).click()
    await window.locator('.ai-settings-modal').waitFor()
    const nameField = window.locator('.ai-settings-modal .ai-spec-row .ui-field').first()
    const originalName = (await window.evaluate(() => (window as any).api.aiProjects())).find((p: any) => p.id === projectId).name
    await nameField.fill('改名验证项目')
    await nameField.blur()
    await window.waitForTimeout(400)
    const renamed = await window.evaluate(() => (window as any).api.aiProjects())
    expect(renamed.find((p: any) => p.id === projectId).name).toBe('改名验证项目')
    await nameField.fill(originalName)
    await nameField.blur()
    await window.waitForTimeout(400)
    await window.locator('.ai-settings-modal .ai-x').click()
    await window.waitForTimeout(400)

    const output = testInfo.outputPath('ai-pack')
    fs.mkdirSync(output, { recursive: true })
    await app.evaluate(({ dialog }, dir) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: `${dir}\\ai-pack.zip` })
    }, output)
    const pack = await window.evaluate(id => (window as any).api.aiPack(id), projectId)
    expect(pack?.fileCount).toBeGreaterThan(8)
    expect(fs.existsSync(path.join(output, 'ai-pack.zip'))).toBe(true)
    const entries = unzipSync(new Uint8Array(fs.readFileSync(path.join(output, 'ai-pack.zip'))))
    const manifest = JSON.parse(Buffer.from(entries['manifest.json']).toString('utf8'))
    expect(manifest.schema).toBe('gengshipin-ai-pack/v1')
    expect(manifest.project.id).toBe(projectId)
    expect(entries['project.json']).toBeTruthy()
    expect(entries['shotlist.csv']).toBeTruthy()
    expect(entries['storyboard.md']).toBeTruthy()
    expect(entries['profiles/generic/submit.json']).toBeTruthy()
    expect(Object.keys(entries).some(key => /^shots\/S\d+\/shot\.json$/.test(key))).toBe(true)
    expect(Object.keys(entries).some(key => /^shots\/S\d+\/first\./.test(key))).toBe(true)
    expect(Object.keys(entries).some(key => /^sources\/images\/A\d+\./.test(key))).toBe(true)
    expect(Object.keys(entries).some(key => /^(audio|clips)\//.test(key))).toBe(false)
    await window.screenshot({ path: testInfo.outputPath('ai-workspace.png') })

    await window.reload()
    await window.waitForLoadState('domcontentloaded')
    await window.waitForTimeout(900)
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(700)
    const listed = await window.evaluate(() => (window as any).api.aiProjects())
    expect(listed.some((item: any) => item.name === name)).toBe(true)
    await expect(window.locator('.ai-ow-workbench')).toContainText(name)
    expect(appErrors).toEqual([])
    await window.screenshot({ path: testInfo.outputPath('ai-project.png') })
  } finally {
    if (projectId) await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})

test('@suite-workspace-project @project-core ai-image-project-check：图片素材建立单镜头项目', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  await window.locator('.module', { hasText: 'AI 工作台' }).click()
  await window.waitForTimeout(600)
  const sources = await window.evaluate(() => (window as any).api.aiSources())
  const image = sources.find((item: any) => item.kind === 'image')
  expect(image).toBeTruthy()
  const name = `图片 AI 项目-${Date.now()}`
  let projectId = 0
  try {
    const created = await window.evaluate(({ sourceId, name }) => (window as any).api.aiCreate({
      name, targetModel: 'generic', assetIds: [sourceId]
    }), { sourceId: image.id, name })
    projectId = created.project.id
    const outline = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(outline.shots.length).toBe(1)
    expect(outline.shots[0].sourceKind).toBe('image')
    expect(String(outline.shots[0].firstRel).startsWith(`ai-projects/${projectId}/frames/`)).toBe(true)
    expect(outline.shots[0].positivePrompt).toBe('')
    await window.reload()
    await window.waitForLoadState('domcontentloaded')
    await window.waitForTimeout(900)
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(600)
    await window.locator('.ai-workspace').waitFor()
    expect(await window.locator('.ai-shot-item').count()).toBe(1)
    expect(await window.locator('.ai-shot-toolbar').textContent()).toContain('第 1 镜')
  } finally {
    if (projectId) await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})
test('@suite-workspace-project @pack-core ai-script-source-check：剧本文本可作为项目来源并随包导出', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.aiSources())
  const text = sources.find((item: any) => item.kind === 'text')
  expect(text).toBeTruthy()
  const name = `剧本来源-${Date.now()}`
  let projectId = 0
  try {
    const bundle = await window.evaluate(({ name, sourceId }) => (window as any).api.aiCreate({
      name, projectType: 'short-drama', assetIds: [sourceId]
    }), { name, sourceId: text.id })
    projectId = bundle.project.id
    expect(bundle.assets.length).toBe(1)
    expect(bundle.assets[0].kind).toBe('text')
    const output = testInfo.outputPath('script-pack')
    fs.mkdirSync(output, { recursive: true })
    await app.evaluate(({ dialog }, dir) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: `${dir}\\script-pack.zip` })
    }, output)
    const pack = await window.evaluate(id => (window as any).api.aiPack(id), projectId)
    const entries = unzipSync(new Uint8Array(fs.readFileSync(path.join(output, 'script-pack.zip'))))
    expect(Object.keys(entries).some(key => /^sources\/scripts\/A\d+\./.test(key))).toBe(true)
  } finally {
    if (projectId) await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})

test('@suite-workspace-project @workspace-ui ai-spec-ui-check：项目规格界面编辑', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const video = (await window.evaluate(() => (window as any).api.aiSources())).find((item: any) => item.kind === 'image')
  const name = `规格界面-${Date.now()}`
  let projectId = 0
  try {
    const bundle = await window.evaluate(({ name, sourceId }) => (window as any).api.aiCreate({
      name, projectType: 'short-drama', assetIds: [sourceId]
    }), { name, sourceId: video.id })
    projectId = bundle.project.id
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(500)
    await window.locator('.ai-workspace').waitFor()
    expect(await window.locator('.ai-ws-head .ui-select-trigger').count()).toBe(0)
    await expect(window.locator('.ai-ow-title span')).toContainText('角')
    await window.locator('.ai-ws-actions .mini', { hasText: '项目设置' }).click()
    await window.locator('.ai-settings-modal').waitFor()
    expect(await window.locator('.ai-settings-modal .ai-spec-row').count()).toBe(4)
    expect(await window.locator('.ai-settings-modal .mini', { hasText: '管理角色映射' }).count()).toBe(0)
    await expect(window.locator('.ai-settings-modal .ai-kv', { hasText: '集 / 场 / 镜 / 角' })).toHaveCount(1)
    await window.locator('.ai-spec-row', { hasText: '类型' }).locator('.ui-select-trigger').click()
    await window.locator('.ui-select-item', { hasText: '动画动漫' }).click()
    await window.waitForTimeout(300)
    await window.locator('.ai-spec-row', { hasText: '画幅' }).locator('.ui-select-trigger').click()
    await window.locator('.ui-select-item', { hasText: '16:9' }).click()
    await window.waitForTimeout(400)
    await window.locator('.ai-spec-row', { hasText: '分辨率' }).locator('.ui-select-trigger').click()
    const resolutionOptions = window.locator('.ui-select-item')
    await expect(resolutionOptions).toHaveCount(2)
    await expect(resolutionOptions.nth(0)).toContainText('720P')
    await expect(resolutionOptions.nth(1)).toContainText('1080P')
    await window.locator('.ui-select-item', { hasText: '1080P' }).click()
    await window.waitForTimeout(400)
    const projects = await window.evaluate(() => (window as any).api.aiProjects())
    const project = projects.find((item: any) => item.id === projectId)
    expect(project.projectType).toBe('animation')
    expect(project.aspectRatio).toBe('16:9')
    expect(project.resolution).toBe('1080P')
  } finally {
    if (projectId) await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})
