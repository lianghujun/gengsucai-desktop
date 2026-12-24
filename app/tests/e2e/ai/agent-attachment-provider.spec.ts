import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

function toolCall(id: string, name: string, args: Record<string, unknown>): Record<string, unknown> {
  return { index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
}

function messageText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.filter((part: any) => part?.type === 'text').map((part: any) => String(part.text || '')).join('\n')
  return ''
}

test('@suite-agent-chat @agent-core agent-attachment-provider-check：图片走多模态、文本注入正文并落工作区', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  let lastBody: any = null
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') return res.writeHead(404).end()
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      lastBody = JSON.parse(raw)
      const messages: any[] = Array.isArray(lastBody.messages) ? lastBody.messages : []
      const toolCount = messages.filter(item => item.role === 'tool').length
      const userText = messages.filter(item => item.role === 'user').map(item => messageText(item.content)).join('\n')
      const attached = [...userText.matchAll(/任务工作区 (in\/[^\n（]+)/g)].map(match => match[1]).find(path => path.includes('俗人'))
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const send = (delta: Record<string, unknown>) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)
      if (toolCount === 0 && attached) send({ tool_calls: [toolCall('call-find-attachment', 'workspace_find', { path: attached, pattern: '长文本', maxResults: 2 })] })
      else send({ content: '收到附件。' })
      res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as any).port}`
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-attachment-'))
  const bigFile = path.join(tmp, '《俗人回档》.txt')
  fs.writeFileSync(bigFile, '长文本'.repeat(800000), 'utf8')
  try {
    const history = await window.evaluate(async ({ origin, bigFile, bigSize }) => {
      const boot = await (window as any).api.bootstrap()
      const model = { id: 'attachment-mock', name: '附件测试', api: 'openai', baseUrl: origin, model: 'mock', keyCipher: null, contextWindow: 32768, maxOutputTokens: 4096 }
      await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, models: [...boot.settings.agent.models, model], activeModelId: 'attachment-mock' } })
      await (window as any).api.agentSetKey('attachment-mock', 'test-key')
      return await (window as any).api.agentSend(0, { content: '看图', attachments: [
        { id: 'a1', kind: 'image', name: 'a.png', mime: 'image/png', size: 68, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' },
        { id: 'a2', kind: 'text', name: 'a.txt', mime: 'text/plain', size: 7, text: '文本内容' },
        { id: 'a3', kind: 'text', name: '《俗人回档》.txt', mime: 'text/plain', size: bigSize, sourcePath: bigFile }
      ] })
    }, { origin, bigFile, bigSize: fs.statSync(bigFile).size })
    expect(lastBody).toBeTruthy()
    const user = [...lastBody.messages].reverse().find((item: any) => item.role === 'user')
    expect(Array.isArray(user.content)).toBe(true)
    expect(user.content.some((part: any) => part.type === 'image_url' && part.image_url.url.startsWith('data:image/png'))).toBe(true)
    const text = user.content.find((part: any) => part.type === 'text').text
    expect(text).toContain('文本内容')
    expect(text).toContain('任务工作区 in/a.txt')
    expect(text).toContain('任务工作区 in/《俗人回档》.txt')
    expect(text).toContain('workspace_read')
    const toolMessage = [...lastBody.messages].reverse().find((item: any) => item.role === 'tool')
    expect(toolMessage).toBeTruthy()
    const toolData = JSON.parse(toolMessage.content)
    expect(toolData.tool).toBe('workspace_find')
    expect(toolData.data.filesScanned).toBe(1)
    expect(toolData.data.matches?.[0]?.offset).toBe(0)
    expect(toolData.data.matches?.[0]?.text).toContain('长文本')
    const info = await window.evaluate(() => (window as any).api.taskWorkspaceInfo())
    const dir = fs.readdirSync(info.root)
      .filter(name => name.startsWith('ws-'))
      .map(name => path.join(info.root, name))
      .find(dir => {
        try { return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).sessionId === history.sessionId } catch { return false }
      })
    expect(dir).toBeTruthy()
    expect(fs.readFileSync(path.join(dir!, 'in', 'a.txt'), 'utf8')).toBe('文本内容')
    expect(fs.existsSync(path.join(dir!, 'in', 'a.png'))).toBe(true)
    expect(fs.statSync(path.join(dir!, 'in', '《俗人回档》.txt')).size).toBe(fs.statSync(bigFile).size)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
