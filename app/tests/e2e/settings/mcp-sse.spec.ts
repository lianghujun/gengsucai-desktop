import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('@suite-settings mcp-sse-check：SSE 端点、工具发现与调用', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  let stream: http.ServerResponse | null = null
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/sse') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
      res.write('event: endpoint\ndata: /message\n\n')
      stream = res
      req.on('close', () => { if (stream === res) stream = null })
      return
    }
    if (req.method === 'POST' && req.url === '/message') {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        res.writeHead(202).end('ok')
        let payload: any = null
        try { payload = JSON.parse(body) } catch { return }
        if (payload?.id == null) return
        const send = (result: unknown) => stream?.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: payload.id, result })}\n\n`)
        if (payload.method === 'initialize') send({ protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'sse-fake', version: '1.0.0' } })
        else if (payload.method === 'tools/list') send({ tools: [{ name: 'read_note', description: '读取测试记录', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } }] })
        else if (payload.method === 'tools/call') send({ content: [{ type: 'text', text: JSON.stringify({ tool: payload.params?.name, args: payload.params?.arguments || {} }) }, { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }] })
        else send({})
      })
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as any).port
  const id = `mcp-sse-${Date.now()}`
  try {
    const config = {
      id, name: 'sse-fake-test', transport: 'sse',
      command: null, args: [], cwd: null, env: {}, url: `http://127.0.0.1:${port}/sse`, sourcePath: 'test'
    }
    await window.evaluate(cfg => (window as any).api.capabilitiesInstallMcp([cfg]), config)
    await window.evaluate(capId => (window as any).api.capabilitiesUpdateMcp(capId, { enabled: true }), id)
    const loaded = await window.evaluate(capId => (window as any).api.capabilitiesLoadMcp(capId), id)
    expect(loaded.tools.map((tool: any) => tool.name)).toContain('read_note')
    const called = await window.evaluate(capId => (window as any).api.capabilitiesCall(capId, 'read_note', { id: 'n-1' }), id)
    expect(called.text).toContain('read_note')
    expect(called.text).toContain('n-1')
    expect((called.data as any)?._media?.length).toBe(1)
    await window.evaluate(capId => (window as any).api.capabilitiesUnloadMcp(capId), id)
  } finally {
    await window.evaluate(capId => (window as any).api.capabilitiesRemoveMcp(capId), id).catch(() => {})
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  expect(appErrors).toEqual([])
})