import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test.use({ agentFake: true })

test('@suite-agent-chat @agent-core agent-attachment-check：粘贴图片与文本显示为附件卡片', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  await window.evaluate(() => (window as any).api.updateSettings({ agent: { activeModelId: 'fake-model' } }))
  const sources = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 }))
  const video = sources.items.find((item: any) => item.kind === 'image')
  const project = await window.evaluate(({ id, name }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { id: video.id, name: `附件-${Date.now()}` })
  const projectId = project.project.id
  try {
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(400)
    await window.locator('.agent-editor').waitFor()
    await window.evaluate(() => {
      const editor = document.querySelector('.agent-editor') as HTMLElement
      const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ioAAAAASUVORK5CYII='), c => c.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'paste.png', { type: 'image/png' }))
      const dt2 = new DataTransfer()
      dt2.items.add(new File(['附件正文内容'], 'note.txt', { type: 'text/plain' }))
      editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
      editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt2, bubbles: true, cancelable: true }))
    })
    await window.waitForTimeout(500)
    expect(await window.locator('.agent-draft-attachment.image').count()).toBe(1)
    expect(await window.locator('.agent-draft-file', { hasText: 'note.txt' }).count()).toBe(1)
    expect(await window.evaluate(() => (document.querySelector('.agent-editor') as HTMLElement).querySelectorAll('img').length)).toBe(0)
    const float = await window.locator('.agent-draft-float').boundingBox()
    const floatStyle = await window.locator('.agent-draft-float').evaluate(el => ({ bg: getComputedStyle(el).backgroundColor, z: getComputedStyle(el).zIndex }))
    expect(floatStyle.bg).not.toBe('rgba(0, 0, 0, 0)')
    expect(floatStyle.z).toBe('8')
    if (float) await window.screenshot({ path: testInfo.outputPath('attachment-float.png'), clip: float })
    await window.locator('.agent-editor').fill('看看附件')
    await window.locator('.agent-send').click()
    await window.waitForTimeout(2500)
    expect(await window.locator('.agent-message-attachment-image').count()).toBe(1)
    expect(await window.locator('.agent-message-attachment-file', { hasText: 'note.txt' }).count()).toBe(1)
    const history = await window.evaluate(id => (window as any).api.agentHistory(id), projectId)
    expect(history.messages[0].attachments?.length).toBe(2)
    const box = await window.locator('.agent-chat').boundingBox()
    if (box) await window.screenshot({ path: testInfo.outputPath('attachments.png'), clip: box })
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})
