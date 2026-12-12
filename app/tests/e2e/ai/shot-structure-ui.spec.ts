import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'
import { firstImageSource } from '../../support/project'

test('@project-core shot-structure-ui：镜头台词与调度区可见可添加', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  await window.locator('.module', { hasText: 'AI 工作台' }).click()
  await window.waitForTimeout(600)
  const name = `镜头结构-${Date.now()}`
  await window.locator('.ai-empty-list .btn.primary').click()
  await window.locator('.ai-modal').waitFor()
  await window.locator('.ai-field input').fill(name)
  const { index } = await firstImageSource(window)
  await window.locator('.ai-source-row').nth(index).click()
  await window.locator('.ai-modal-foot .btn.primary').click()
  await window.locator('.ai-workspace').waitFor()
  await window.waitForTimeout(500)

  let projectId = 0
  try {
    const projects = await window.evaluate(() => (window as any).api.aiProjects())
    projectId = projects.find((project: any) => project.name === name).id

    await expect(window.locator('.ow-card-head b', { hasText: '台词' })).toHaveCount(1)
    await expect(window.locator('.ow-card-head b', { hasText: '调度' })).toHaveCount(1)
    await expect(window.locator('.ow-card-head b', { hasText: '剧本' })).toHaveCount(1)

    const dialogueCard = window.locator('.ow-card', { hasText: '台词' }).first()
    const before = await dialogueCard.locator('.ow-dialogue-row').count()
    await dialogueCard.locator('button', { hasText: '+ 添加' }).click()
    await window.waitForTimeout(300)
    await expect(dialogueCard.locator('.ow-dialogue-row')).toHaveCount(before + 1)

    const directionCard = window.locator('.ow-card', { hasText: '调度' }).first()
    await directionCard.locator('button', { hasText: '+ 添加动作' }).click()
    await window.waitForTimeout(300)
    await expect(directionCard.locator('.ow-action-row')).toHaveCount(1)
    await window.screenshot({ path: testInfo.outputPath('shot-structure-ui.png') })
  } finally {
    if (projectId) await window.evaluate(id => (window as any).api.aiDelete(id), projectId)
  }
})