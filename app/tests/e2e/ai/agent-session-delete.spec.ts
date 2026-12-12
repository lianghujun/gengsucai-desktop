import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test.use({ agentFake: true })

test('@suite-agent-chat @agent-core agent-session-delete：删除当前会话并复用未对话空会话', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
  await window.waitForSelector('.right-dock', { timeout: 5000 })
  if (await window.locator('.dock-rail').count()) await window.locator('.dock-rail-btn[title="AI 对话"]').click()
  await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
  await window.evaluate(async () => {
    const boot = await (window as any).api.bootstrap()
    await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, activeModelId: 'fake-model', autonomy: 'full' } })
  })
  await window.locator('.agent-session-new').click()
  await window.locator('.agent-session-new').click()
  const before = await window.evaluate(() => (window as any).api.agentHistory(0))
  expect(before.sessions.filter((item: any) => item.title === '新会话').length).toBeGreaterThanOrEqual(2)
  const emptyId = before.sessions.find((item: any) => item.id !== before.sessionId && item.title === '新会话')?.id
  await expect(window.locator('.agent-session-tab.on .agent-session-close')).toHaveCSS('opacity', '1')
  const inactive = window.locator('.agent-session-tab:not(.on)').first()
  await expect(inactive.locator('.agent-session-close')).toHaveCSS('opacity', '0')
  await inactive.hover()
  await expect(inactive.locator('.agent-session-close')).toHaveCSS('opacity', '1')
  await window.locator('.agent-editor').fill('会话删除测试')
  await window.locator('.agent-send').click()
  await expect(window.locator('.agent-msg.assistant').last()).toBeVisible({ timeout: 20000 })
  const used = await window.evaluate(() => (window as any).api.agentHistory(0))
  const usedId = used.sessionId
  await window.locator('.agent-session-tab.on .agent-session-close').click()
  await expect.poll(async () => {
    const current = await window.evaluate(() => (window as any).api.agentHistory(0))
    return {
      sessionId: current.sessionId,
      hasOld: current.sessions.some((item: any) => item.id === usedId)
    }
  }, { timeout: 10000 }).toMatchObject({ sessionId: emptyId, hasOld: false })
  const next = await window.evaluate(() => (window as any).api.agentHistory(0))
  expect(next.messages).toEqual([])
  expect(appErrors).toEqual([])
})