import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('@suite-library-ui right-dock-check：右侧栏页签、折叠与素材详情切换', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  await window.locator('.gn-item[title="素材库"]').click()
  await expect(window.locator('.all-card').first()).toBeVisible()
  await window.locator('.all-card').first().click()
  await expect(window.locator('.asset-page')).toBeVisible()
  await expect(window.locator('.right-dock')).toBeVisible()
  if (await window.locator('.dock-rail').isVisible()) {
    await window.locator('.dock-rail-btn[title="AI 对话"]').click()
  }
  await expect(window.locator('.dock-tabs button')).toHaveCount(2)
  await expect(window.locator('.dock-tabs button', { hasText: 'AI 对话' })).toHaveClass(/on/)

  await expect(window.locator('.agent-panel')).toHaveCount(1)
  await expect(window.locator('.agent-empty b')).toHaveText('素材库助手')
  await window.locator('.dock-tabs button', { hasText: '工作区' }).click()
  await expect(window.locator('.dock-tabs button', { hasText: '工作区' })).toHaveClass(/on/)
  await expect(window.locator('.agent-workspace')).toBeVisible()

  await window.locator('.dock-collapse').click()
  await expect(window.locator('.right-dock')).toHaveClass(/collapsed/)
  await expect(window.locator('.dock-rail-btn')).toHaveCount(2)
  await expect(window.locator('.agent-workspace')).toBeHidden()
})
