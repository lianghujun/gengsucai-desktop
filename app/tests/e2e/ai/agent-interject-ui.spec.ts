import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test.use({ agentFake: true })

test('@suite-agent-chat @agent-core agent-interject-ui：插话立即打断当前生成，保留已生成内容并继续本轮', async ({ app, window, appErrors }) => {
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
  await expect(window.locator('.agent-editor')).toHaveAttribute('data-placeholder', /Enter 立即打断/)
  const interjection = window.locator('.agent-live-interjection', { hasText: '长测试：插话后先做这一步' })
  await expect(interjection).toHaveCount(0)

  await window.locator('.agent-editor').fill('长测试：插话后先做这一步')
  await window.locator('.agent-editor').press('Enter')
  await expect(interjection).toHaveCount(1)
  await expect(window.locator('.agent-queue-row')).toHaveCount(0)

  const userData = await app.evaluate(({ app }) => app.getPath('userData'))
  const logText = fs.readFileSync(path.join(userData, 'logs', 'app.log'), 'utf8')
  expect(logText).toContain('打断当前生成并插话')

  await expect.poll(async () => {
    const history = await window.evaluate(() => (window as any).api.agentHistory(0))
    return history.messages.some((message: any) => message.role === 'user' && message.content.includes('插话后先做这一步'))
      && history.messages.some((message: any) => message.role === 'assistant' && (message.thinking || []).some((line: string) => line.includes('正在等待本轮结果')))
  }, { timeout: 15000 }).toBe(true)

  await window.locator('.agent-send').click()
  await expect.poll(async () => {
    const active = await window.evaluate(() => (window as any).api.agentActive())
    return active.length
  }, { timeout: 15000 }).toBe(0)
  await expect(window.locator('.agent-stream')).toHaveCount(0)
  expect(appErrors).toEqual([])
})
