import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('@suite-agent-chat @agent-core agent-stream-check：远程模型流式输出与 Markdown', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/chat/completions') {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
        res.write('data: {"choices":[{"delta":{"reasoning_content":"先确认问题"}}]}\n\n')
        res.write('data: {"choices":[{"delta":{"content":"# 流式回答"}}]}\n\n')
        res.write('data: {"choices":[{"delta":{"content":"\\n\\n这是 **增量** 输出。"}}]}\n\n')
        res.write('data: [DONE]\n\n')
        res.end()
      })
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as any).port}`
  try {
    if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForSelector('.right-dock', { timeout: 5000 })
    if (await window.locator('.dock-rail').count()) await window.locator('.dock-rail-btn[title="AI 对话"]').click()
    await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
    await window.evaluate(async origin => {
      const boot = await (window as any).api.bootstrap()
      const model = { id: 'stream-mock', name: '流式测试', api: 'openai', baseUrl: origin, model: 'mock-chat', keyCipher: null, contextWindow: 32768, maxOutputTokens: 4096 }
      await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, autonomy: 'full', models: [...boot.settings.agent.models, model], activeModelId: 'stream-mock' } })
      await (window as any).api.agentSetKey('stream-mock', 'test-key')
    }, origin)
    await window.locator('.agent-editor').fill('请流式回答')
    await window.locator('.agent-send').click()
    await window.waitForTimeout(2500)
    await expect(window.locator('.agent-bubble .agent-markdown h1')).toContainText('流式回答')
    await expect(window.locator('.agent-bubble .agent-markdown')).toContainText('增量')
    await expect(window.locator('.agent-process')).toHaveCount(1)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  expect(appErrors).toEqual([])
})
