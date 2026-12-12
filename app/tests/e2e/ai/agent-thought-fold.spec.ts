import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('@suite-agent-chat @agent-core agent-thought-fold-check：思维链支持 Markdown、折叠和复制', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const longThinking = '## 推理\n\n- 第一步：读取项目\n- 第二步：核对镜头\n\n' + '这是一段很长的思维链内容。'.repeat(40)
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') return res.writeHead(404).end()
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { reasoning_content: longThinking, content: '完成。' } }] }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as any).port}`
  const sources = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 }))
  const video = sources.items.find((item: any) => item.kind === 'image')
  const project = await window.evaluate(({ id, name }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { id: video.id, name: `思维折叠-${Date.now()}` })
  const projectId = project.project.id
  try {
    await window.evaluate(async origin => {
      const boot = await (window as any).api.bootstrap()
      const model = { id: 'thought-mock', name: '思维测试', api: 'openai', baseUrl: origin, model: 'mock', keyCipher: null, contextWindow: 32768, maxOutputTokens: 4096 }
      await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, models: [...boot.settings.agent.models, model], activeModelId: 'thought-mock' } })
      await (window as any).api.agentSetKey('thought-mock', 'test-key')
    }, origin)
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(400)
    await window.locator('.agent-editor').fill('解释思维')
    await window.locator('.agent-send').click()
    await window.locator('.agent-process').waitFor()
    await expect(window.locator('.agent-thought').first()).toContainText('推理')
    await window.locator('.agent-thought').first().click()
    await expect(window.locator('.agent-thought-full .agent-markdown h2')).toContainText('推理')
    await window.locator('.agent-thought').first().click()
    await expect(window.locator('.agent-thought-full')).toHaveCount(0)
    await window.locator('.agent-process-copy').click()
    const copied = await app.evaluate(({ clipboard }) => clipboard.readText())
    expect(copied).toContain('这是一段很长的思维链内容')
    expect(copied).toContain('## 推理')
    expect(copied).toContain('- 第一步：读取项目')
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})
