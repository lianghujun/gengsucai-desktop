import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

function toolCall(id: string, query: string): Record<string, unknown> {
  return { index: 0, id, function: { name: 'library_search', arguments: JSON.stringify({ query }) } }
}

test('@suite-agent-chat @agent-core agent-live-status：分段过程只让最后一组保持正在处理', async ({ app, window, appErrors }, testInfo) => {
  await openDemoLibrary(app, window)
  let toolCount = 0
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') return res.writeHead(404).end()
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      const payload = JSON.parse(raw)
      const count = (Array.isArray(payload.messages) ? payload.messages : []).filter((item: any) => item.role === 'tool').length
      toolCount = count
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const send = (delta: Record<string, unknown>) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)
      const finish = () => {
        res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
        res.write('data: [DONE]\n\n')
        res.end()
      }
      if (count === 0) {
        send({ content: '第一段', tool_calls: [toolCall('live-1', '猫')] })
        finish()
        return
      }
      if (count === 1) {
        send({ content: '第二段', tool_calls: [toolCall('live-2', '狗')] })
        finish()
        return
      }
      setTimeout(() => {
        send({ content: '完成' })
        finish()
      }, 1200)
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as any).port}`
  try {
    await window.evaluate(async origin => {
      const api = (window as any).api
      const boot = await api.bootstrap()
      const model = { id: 'live-status-mock', name: '过程状态测试', api: 'openai', baseUrl: origin, model: 'mock-chat', keyCipher: null, contextWindow: 32768, maxOutputTokens: 4096 }
      await api.updateSettings({ agent: { ...boot.settings.agent, activeModelId: 'live-status-mock', autonomy: 'full', models: [...boot.settings.agent.models, model] } })
      await api.agentSetKey('live-status-mock', 'test-key')
    }, origin)
    if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForSelector('.right-dock', { timeout: 5000 })
    if (await window.locator('.dock-rail').count()) await window.locator('.dock-rail-btn[title="AI 对话"]').click()
    await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
    await window.locator('.agent-editor').fill('过程状态测试')
    await window.locator('.agent-send').click()

    const headers = window.locator('.agent-process.live .agent-process-head b')
    await expect(headers).toHaveCount(2, { timeout: 15000 })
    await expect(headers).toHaveText(['已处理', '正在处理'])
    await expect(window.locator('.agent-process.live .agent-process-spinner')).toHaveCount(1)
    const streamBox = await window.locator('.agent-stream').boundingBox()
    if (streamBox) await window.screenshot({ path: testInfo.outputPath('live-process-status.png'), clip: streamBox })
    await expect(window.locator('.agent-markdown').last()).toContainText('完成', { timeout: 10000 })
    expect(toolCount).toBe(2)
    expect(appErrors).toEqual([])
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})