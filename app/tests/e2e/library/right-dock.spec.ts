import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('@suite-library-ui right-dock-check：右侧栏页签、折叠与素材详情切换', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForSelector('.right-dock', { timeout: 5000 })
  if (await window.locator('.dock-rail').count()) {
    await window.locator('.dock-rail-btn[title="详情"]').click()
    await window.waitForTimeout(300)
  }
  await expect(window.locator('.dock-tabs button')).toHaveCount(3)
  await window.locator('.dock-tabs button', { hasText: '详情' }).click()
  await expect(window.locator('.dock-tabs button', { hasText: '详情' })).toHaveClass(/on/)

  await window.locator('.all-card').first().click()
  await window.waitForTimeout(500)
  await expect(window.locator('.dock-tabs button', { hasText: '详情' })).toHaveClass(/on/)
  expect(await window.locator('.detail, .ind-detail').count()).toBeGreaterThan(0)

  await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
  await expect(window.locator('.agent-panel')).toHaveCount(1)
  await expect(window.locator('.agent-empty b')).toHaveText('素材库助手')
  await expect(window.locator('.agent-auto')).toHaveCount(0)
  await expect(window.locator('.dock-tabs button', { hasText: 'AI 对话' })).toHaveClass(/on/)
  await window.locator('.dock-tabs button', { hasText: '工作区' }).click()
  await expect(window.locator('.dock-tabs button', { hasText: '工作区' })).toHaveClass(/on/)
  await expect(window.locator('.agent-workspace')).toBeVisible()

  await window.locator('.dock-collapse').click()
  await expect(window.locator('.dock-rail-btn')).toHaveCount(3)
  await expect(window.locator('.main')).toHaveClass(/dock-collapsed/)
})
