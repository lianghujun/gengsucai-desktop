import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test.use({ agentFake: true })

test('@suite-agent-chat @agent-core agent-file-drop：拖拽文件到聊天区作为附件并可查看工作区', async ({ app, window, appErrors }, testInfo) => {
  await openDemoLibrary(app, window)
  await window.evaluate(async () => {
    const boot = await (window as any).api.bootstrap()
    await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, activeModelId: 'fake-model', autonomy: 'full' } })
  })
  if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
  await window.waitForSelector('.right-dock', { timeout: 5000 })
  if (await window.locator('.dock-rail').count()) await window.locator('.dock-rail-btn[title="AI 对话"]').click()
  await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
  await window.locator('.agent-panel').evaluate(panel => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['拖拽测试'], 'note.txt', { type: 'text/plain' }))
    panel.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(window.locator('.agent-drop-overlay')).toContainText('松开添加为附件')
  await window.locator('.agent-panel').evaluate(panel => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['拖拽测试'], 'note.txt', { type: 'text/plain' }))
    panel.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(window.locator('.agent-drop-overlay')).toHaveCount(0)
  await expect(window.locator('.agent-draft-file')).toContainText('note.txt')
  await window.locator('.agent-editor').fill('查看附件')
  await window.locator('.agent-send').click()
  const attachment = window.locator('.agent-message-attachments .agent-message-attachment-file', { hasText: 'note.txt' })
  await expect(attachment).toBeVisible({ timeout: 10000 })
  await attachment.click()
  await expect(window.locator('.dock-tabs button.on', { hasText: '工作区' })).toBeVisible()
  await expect(window.locator('.agent-workspace')).toBeVisible({ timeout: 10000 })
  await expect(window.locator('.agent-ws-row.on')).toContainText('note')
  await expect(window.locator('.agent-ws-text pre')).toContainText('拖拽测试', { timeout: 10000 })
  const box = await window.locator('.right-dock').boundingBox()
  if (box) await window.screenshot({ path: testInfo.outputPath('workspace-pane.png'), clip: box })
  expect(appErrors).toEqual([])
})