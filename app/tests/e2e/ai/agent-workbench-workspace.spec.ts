import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test.use({ agentFake: true })

test('@suite-agent-chat @workspace-ui agent-workbench-workspace：工作台附件可进入右侧工作区并预览', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  await window.evaluate(async () => {
    const boot = await (window as any).api.bootstrap()
    await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, activeModelId: 'fake-model', autonomy: 'full' } })
  })
  const sources = await window.evaluate(() => (window as any).api.aiSources())
  const video = sources.find((item: any) => item.kind === 'image')
  const project = await window.evaluate(({ name, id }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { name: `工作区面板-${Date.now()}`, id: video.id })
  const projectId = project.project.id
  try {
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await expect(window.locator('.ai-workspace')).toBeVisible({ timeout: 15000 })
    await window.locator('.ai-ow-agent .agent-panel').evaluate(panel => {
      const transfer = new DataTransfer()
      transfer.items.add(new File(['工作台附件正文'], 'workbench-note.txt', { type: 'text/plain' }))
      panel.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    })
    await expect(window.locator('.ai-ow-agent .agent-draft-file')).toContainText('workbench-note.txt')
    await window.locator('.ai-ow-agent .agent-editor').fill('查看附件')
    await window.locator('.ai-ow-agent .agent-send').click()
    const attachment = window.locator('.ai-ow-agent .agent-message-attachments .agent-message-attachment-file', { hasText: 'workbench-note.txt' })
    await expect(attachment).toBeVisible({ timeout: 10000 })
    await attachment.click()
    await expect(window.locator('.ow-side-tabs button.on', { hasText: '工作区' })).toBeVisible()
    await expect(window.locator('.ai-ow-sidepane .agent-workspace')).toBeVisible({ timeout: 10000 })
    await expect(window.locator('.ai-ow-sidepane .agent-ws-row.on')).toContainText('workbench-note')
    await expect(window.locator('.ai-ow-sidepane .agent-ws-text pre')).toContainText('工作台附件正文', { timeout: 10000 })
    expect(appErrors).toEqual([])
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})