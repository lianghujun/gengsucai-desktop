import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

function listen(handler: http.RequestListener): Promise<{ server: http.Server; port: number }> {
  return new Promise(resolve => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      resolve({ server, port: typeof address === 'object' && address ? address.port : 0 })
    })
  })
}

test('@suite-settings-platform @agent-models agent-remote-check：OpenAI 兼容与 Anthropic 远程连接', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const requests: { url: string; auth: string; body: any }[] = []
  const { server, port } = await listen((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      requests.push({ url: req.url || '', auth: String(req.headers.authorization || req.headers['x-api-key'] || ''), body: body ? JSON.parse(body) : null })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      if (req.url?.includes('/v1/messages')) {
        res.end(JSON.stringify({ content: [{ type: 'text', text: '可用' }], usage: { input_tokens: 3, output_tokens: 2 } }))
      } else {
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '可用' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } }))
      }
    })
  })
  try {
    const openaiModel = { id: 'test-openai', name: 'OpenAI 测试', api: 'openai', baseUrl: `http://127.0.0.1:${port}`, model: 'test-model', keyCipher: null, contextWindow: 8000 }
    await window.evaluate(model => (window as any).api.updateSettings({ agent: { models: [model], activeModelId: model.id } }), openaiModel)
    await window.evaluate(() => (window as any).api.agentSetKey('test-openai', 'test-remote-key'))
    const openai = await window.evaluate(() => (window as any).api.agentTest())
    expect(openai.content).toContain('可用')
    expect(requests.some(item => item.url.endsWith('/chat/completions') && item.auth.startsWith('Bearer '))).toBe(true)

    const anthropicModel = { id: 'test-anthropic', name: 'Anthropic 测试', api: 'anthropic', baseUrl: `http://127.0.0.1:${port}`, model: 'test-model', keyCipher: null, contextWindow: 8000 }
    await window.evaluate(model => (window as any).api.updateSettings({ agent: { models: [model], activeModelId: model.id } }), anthropicModel)
    await window.evaluate(() => (window as any).api.agentSetKey('test-anthropic', 'test-remote-key'))
    const anthropic = await window.evaluate(() => (window as any).api.agentTest())
    expect(anthropic.content).toContain('可用')
    expect(requests.some(item => item.url.endsWith('/v1/messages') && item.auth === 'test-remote-key')).toBe(true)
  } finally {
    await window.evaluate(() => (window as any).api.agentClearKey('test-openai')).catch(() => {})
    await window.evaluate(() => (window as any).api.agentClearKey('test-anthropic')).catch(() => {})
    server.close()
  }
})