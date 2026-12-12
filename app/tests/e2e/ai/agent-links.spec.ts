import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

function messageText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.filter((part: any) => part?.type === 'text').map((part: any) => String(part.text || '')).join('\n')
  return ''
}

test('@suite-agent-chat @agent-core agent-links：回答内素材、个体与工作区链接在右栏打开', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  let assetId = 0
  let individualId = 0
  const individualName = `链接个体-${Date.now()}`
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') return res.writeHead(404).end()
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      const payload = JSON.parse(raw)
      const messages: any[] = Array.isArray(payload.messages) ? payload.messages : []
      const userText = messages.filter(item => item.role === 'user').map(item => messageText(item.content)).join('\n')
      const workspacePath = [...userText.matchAll(/任务工作区 (in\/[^\n（]+)/g)].map(match => match[1]).find(path => path.includes('note')) || ''
      const content = [
        `[看素材](asset:${assetId})`,
        `[看个体](individual:${individualId})`,
        workspacePath ? `[看附件](workspace:${encodeURIComponent(workspacePath)})` : ''
      ].filter(Boolean).join('\n\n')
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
      res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as any).port}`
  try {
    const ids = await window.evaluate(async ({ origin, individualName }) => {
      const api = (window as any).api
      const listing = await api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 })
      const individual = await api.individualCreate({ name: individualName, alias: '', entityType: 'person', description: '链接测试用', traits: [], rights: '' })
      const asset = listing.items.find((item: any) => item.kind === 'image') || listing.items[0]
      const boot = await api.bootstrap()
      const model = { id: 'link-mock', name: '链接测试', api: 'openai', baseUrl: origin, model: 'mock', keyCipher: null, contextWindow: 32768, maxOutputTokens: 4096 }
      await api.updateSettings({ agent: { ...boot.settings.agent, models: [...boot.settings.agent.models, model], activeModelId: 'link-mock', autonomy: 'full' } })
      await api.agentSetKey('link-mock', 'test-key')
      return { assetId: asset?.id || 0, individualId: individual?.id || 0 }
    }, { origin, individualName })
    assetId = ids.assetId
    individualId = ids.individualId
    expect(assetId).toBeGreaterThan(0)
    expect(individualId).toBeGreaterThan(0)

    if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForSelector('.right-dock', { timeout: 5000 })
    if (await window.locator('.dock-rail').count()) await window.locator('.dock-rail-btn[title="AI 对话"]').click()
    await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
    await window.locator('.agent-panel').evaluate(panel => {
      const transfer = new DataTransfer()
      transfer.items.add(new File(['链接附件正文'], 'link-note.txt', { type: 'text/plain' }))
      panel.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    })
    await expect(window.locator('.agent-draft-file')).toContainText('link-note.txt')
    await window.locator('.agent-editor').fill('链接测试')
    await window.locator('.agent-send').click()

    const assetLink = window.locator('.agent-markdown a[data-ref-kind="asset"]').last()
    const individualLink = window.locator('.agent-markdown a[data-ref-kind="individual"]').last()
    const workspaceLink = window.locator('.agent-markdown a[data-ref-kind="workspace"]').last()
    await expect(assetLink).toBeVisible({ timeout: 15000 })
    await expect(workspaceLink).toBeVisible()

    await assetLink.click()
    await expect(window.locator('.dock-tabs button.on', { hasText: '详情' })).toBeVisible()
    await expect(window.locator('.right-dock .detail-title')).toBeVisible({ timeout: 10000 })
    await expect(window.locator('.md-media-dialog:visible')).toHaveCount(0)

    await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
    await individualLink.click()
    await expect(window.locator('.dock-tabs button.on', { hasText: '详情' })).toBeVisible()
    await expect(window.locator('.right-dock .ind-detail')).toBeVisible({ timeout: 10000 })

    await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
    await workspaceLink.click()
    await expect(window.locator('.dock-tabs button.on', { hasText: '工作区' })).toBeVisible()
    await expect(window.locator('.agent-workspace')).toBeVisible({ timeout: 10000 })
    await expect(window.locator('.agent-ws-row.on')).toContainText('link-note')
    await expect(window.locator('.agent-ws-text pre')).toContainText('链接附件正文')
    expect(appErrors).toEqual([])
  } finally {
    if (individualId) await window.evaluate(id => (window as any).api.individualDelete(id), individualId).catch(() => {})
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})