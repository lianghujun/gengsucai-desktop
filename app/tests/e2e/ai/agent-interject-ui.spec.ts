import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test.use({ agentFake: true })

test('@suite-agent-chat @agent-core agent-interject-ui：插话先入队，可编辑、排序并手动送达', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
  await window.waitForSelector('.right-dock', { timeout: 5000 })
  if (await window.locator('.dock-rail').count()) await window.locator('.dock-rail-btn[title="AI 对话"]').click()
  await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
  await window.evaluate(async () => {
    const boot = await (window as any).api.bootstrap()
    await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, activeModelId: 'fake-model', autonomy: 'full' } })
  })
  await window.locator('.agent-editor').fill('长测试：请执行一个长任务')
  await window.locator('.agent-send').click()
  await expect(window.locator('.agent-interject')).toHaveCount(0)
  await expect(window.locator('.agent-editor')).toHaveAttribute('data-placeholder', /Enter 加入队列/)

  await window.locator('.agent-editor').fill('插话测试：先做这一步')
  await window.locator('.agent-editor').press('Enter')
  await expect(window.locator('.agent-queue-row')).toHaveCount(1)
  await expect(window.locator('.toast')).toHaveCount(0)
  const userData = await app.evaluate(({ app }) => app.getPath('userData'))
  const logText = fs.readFileSync(path.join(userData, 'logs', 'app.log'), 'utf8')
  expect(logText).toContain('加入插话队列')

  await window.locator('.agent-editor').fill('第二条插话')
  await window.locator('.agent-editor').press('Enter')
  await expect(window.locator('.agent-queue-row')).toHaveCount(2)

  await window.locator('.agent-queue-row').first().locator('[title="编辑插话"]').click()
  await window.locator('.agent-queue-edit').fill('插话测试：编辑后的步骤')
  await window.locator('.agent-queue-row').first().locator('button', { hasText: '保存' }).click()
  await expect(window.locator('.agent-queue-row').first()).toContainText('编辑后的步骤')

  await window.locator('.agent-queue-row').nth(1).dragTo(window.locator('.agent-queue-row').first())
  await expect(window.locator('.agent-queue-row').first()).toContainText('第二条插话')

  await window.locator('.agent-queue-row').first().locator('button', { hasText: '插话' }).click()
  await expect(window.locator('.agent-queue-row')).toHaveCount(1)

  await expect.poll(async () => {
    const active = await window.evaluate(() => (window as any).api.agentActive())
    return active.length
  }, { timeout: 25000 }).toBe(0)

  const history = await window.evaluate(() => (window as any).api.agentHistory(0))
  expect(history.messages.some((message: any) => message.role === 'user' && message.content.includes('第二条插话'))).toBe(true)
  expect(history.messages.some((message: any) => message.role === 'user' && message.content.includes('编辑后的步骤'))).toBe(true)
  await expect(window.locator('.agent-queue-row')).toHaveCount(0)
  await expect(window.locator('.agent-stream')).toHaveCount(0)
  expect(appErrors).toEqual([])
})
