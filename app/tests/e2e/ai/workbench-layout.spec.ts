import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test.use({ agentFake: true })

test('@suite-workspace-outline @workspace-ui workbench-layout-check：工作台为默认视图、对话居中、无项目列表页', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.aiSources())
  const video = sources.find((item: any) => item.kind === 'image')
  const name = `工作台布局-${Date.now()}`
  const project = await window.evaluate(({ name, id }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { name, id: video.id })
  const projectId = project.project.id
  const secondName = `工作台第二-${Date.now()}`
  const second = await window.evaluate(({ name, id }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { name: secondName, id: video.id })
  const secondId = second.project.id
  try {
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await expect(window.locator('.ai-workspace')).toBeVisible({ timeout: 15000 })
    await expect(window.locator('.ai-ow-workbench')).toContainText(secondName)
    await expect(window.locator('.ai-project-row')).toHaveCount(0)
    await expect(window.locator('.ai-ow-agent .agent-panel')).toBeVisible()
    await expect(window.locator('.ai-ow-agent .agent-editor')).toBeVisible()
    if (await window.locator('.ai-ow-siderail').count()) await window.locator('.ai-siderail-btn[title="详情"]').click()
    await expect(window.locator('.ow-side-collapse')).toBeVisible()
    await window.locator('.ow-side-collapse').click()
    await expect(window.locator('.ai-ow-siderail')).toBeVisible()
    await expect(window.locator('.ai-ow-sidepane')).toBeHidden()
    await window.screenshot({ path: testInfo.outputPath('workbench-side-collapsed.png') })
    await window.locator('.ai-siderail-btn[title="详情"]').click()
    await expect(window.locator('.ow-side-collapse')).toBeVisible()
    await expect(window.locator('.ow-side-tabs')).toContainText('详情')
    await window.locator('.ow-side-tabs button', { hasText: '工作区' }).click()
    await expect(window.locator('.ai-ow-sidepane .agent-workspace')).toBeVisible()
    await expect(window.locator('.ai-ow-sidepane .agent-ws-empty')).toContainText('本会话还没有工作区文件')
    const sideBox = await window.locator('.ai-ow-sidepane').boundingBox()
    if (sideBox) await window.screenshot({ path: testInfo.outputPath('workbench-workspace.png'), clip: sideBox })
    await window.locator('.ow-side-tabs button', { hasText: '详情' }).click()
    await expect(window.locator('.ow-side-tabs button.on', { hasText: '详情' })).toBeVisible()

    const order = await window.evaluate(() => Array.from(document.querySelector('.ai-ow-main')?.children || []).map(node => node.className))
    const rail = order.findIndex(name => name.includes('ai-ow-rail'))
    const agent = order.findIndex(name => name.includes('ai-ow-agent'))
    const center = order.findIndex(name => name.includes('ai-ow-center'))
    expect(rail).toBeGreaterThanOrEqual(0)
    expect(agent).toBeGreaterThan(rail)
    expect(center).toBeGreaterThan(agent)

    await window.locator('.ai-ow-workbench').click()
    await expect(window.locator('.ai-ow-switcher')).toBeVisible()
    await expect(window.locator('.ai-ow-switcher')).toContainText(secondName)
    await expect(window.locator('.ai-ow-switcher')).toContainText(name)
    await window.locator('.ai-ow-switcher button', { hasText: name }).click()
    await expect(window.locator('.ai-ow-workbench')).toContainText(name, { timeout: 10000 })
    await expect(window.locator('.ai-ws-actions [title="删除工作台"]')).toHaveCount(1)
    await expect(window.locator('.ai-ow-agent .agent-session-new')).toBeVisible()
    await window.evaluate(async () => {
      const boot = await (window as any).api.bootstrap()
      await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, activeModelId: 'fake-model', autonomy: 'full' } })
    })

    await window.locator('.ai-ow-agent .agent-editor').fill('渲染测试')
    await window.locator('.ai-ow-agent .agent-send').click()
    await expect(window.locator('.ai-ow-agent .agent-bubble .agent-markdown').last()).toContainText('渲染测试', { timeout: 20000 })
    await window.locator('.ai-ow-agent .agent-session-new').click()
    await expect(window.locator('.ai-ow-agent .agent-session-tab.on')).toContainText('新会话')

    await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForSelector('.right-dock', { timeout: 5000 })
    await expect(window.locator('.main')).toBeVisible()
    await expect(window.locator('.ai-view-shell')).toBeHidden()
    await window.screenshot({ path: testInfo.outputPath('library-view-switch.png') })
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await expect(window.locator('.ai-ow-workbench')).toContainText(name, { timeout: 10000 })
    await expect(window.locator('.ai-view-shell')).toBeVisible()
    await expect(window.locator('.main')).toBeHidden()

    await window.locator('.ai-ow-workbench').click()
    await window.locator('.ai-ow-switcher button', { hasText: '新建工作台' }).click()
    await expect(window.locator('.ai-modal')).toBeVisible()
    await window.locator('.ai-modal .ai-x').first().click()
    await window.locator('.ai-ws-actions [title="删除工作台"]').click()
    await expect(window.locator('.ai-confirm')).toContainText(name)
    await window.locator('.ai-confirm .btn', { hasText: '取消' }).click()

    await window.waitForTimeout(300)
    await window.screenshot({ path: testInfo.outputPath('workbench-center.png') })
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
    await window.evaluate(id => (window as any).api.aiDelete(id), secondId).catch(() => {})
  }
})