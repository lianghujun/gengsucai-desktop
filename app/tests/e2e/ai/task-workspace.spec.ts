import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, shot } from '../../support/demo'

const PAGE_HTML = '<html><body style="margin:0;background:#fff"><h1 style="font-family:sans-serif">工作区渲染</h1></body></html>'

function toolCall(id: string, name: string, args: Record<string, unknown>): string {
  return JSON.stringify({ index: 0, id, function: { name, arguments: JSON.stringify(args) } })
}

test('@suite-task-workspace 任务工作区：写入、渲染、越界拒绝、审批清理与审计', async ({ app, window, appErrors }, testInfo) => {
  await openDemoLibrary(app, window)
  let cleanupStep = 0
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/chat/completions') { res.writeHead(404).end(); return }
    let body = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      let payload: any = {}
      try { payload = JSON.parse(body) } catch {}
      const messages: any[] = Array.isArray(payload.messages) ? payload.messages : []
      const toolCount = messages.filter(item => item.role === 'tool').length
      const lastUser = [...messages].reverse().find(item => item.role === 'user')
      const cleanupTurn = String(lastUser?.content || '').includes('清理')
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const send = (delta: Record<string, unknown>) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)
      if (cleanupTurn) {
        cleanupStep += 1
        if (cleanupStep === 1) send({ tool_calls: [JSON.parse(toolCall('call-clean', 'workspace_cleanup', { scope: 'session' }))] })
        else send({ content: '已清理' })
      } else if (toolCount === 0) {
        send({ tool_calls: [JSON.parse(toolCall('call-write', 'workspace_write', { path: 'out/page.html', content: PAGE_HTML }))] })
      } else if (toolCount === 1) {
        send({ tool_calls: [JSON.parse(toolCall('call-render', 'project_render', { path: 'out/page.html', output: 'out/page.png', width: 640, height: 360 }))] })
      } else if (toolCount === 2) {
        send({ tool_calls: [JSON.parse(toolCall('call-escape', 'workspace_write', { path: '../escape.txt', content: 'x' }))] })
      } else {
        send({ content: '完成' })
      }
      res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
      res.write('data: [DONE]\n\n')
      res.end()
    })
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
      const model = { id: 'workspace-mock', name: '工作区测试', api: 'openai', baseUrl: origin, model: 'mock-chat', keyCipher: null, contextWindow: 32768, maxOutputTokens: 4096 }
      await (window as any).api.updateSettings({
        agent: { ...boot.settings.agent, activeModelId: 'workspace-mock', autonomy: 'full', models: [...boot.settings.agent.models, model] }
      })
      await (window as any).api.agentSetKey('workspace-mock', 'test-key')
      await (window as any).api.taskWorkspaceCleanup('all')
    }, origin)

    await window.locator('.agent-editor').fill('写一个页面并渲染成图片')
    await window.locator('.agent-send').click()
    await expect(window.locator('.agent-markdown').last()).toContainText('完成', { timeout: 20000 })

    const cards = window.locator('.agent-workspace-files .agent-message-attachment-file')
    await expect(cards).toHaveCount(2, { timeout: 8000 })
    await expect(cards.nth(0)).toContainText('page.html')
    await expect(cards.nth(1)).toContainText('page.png')
    await shot(window, testInfo, 'agent-workspace-files.png')
    await cards.nth(0).click()
    await expect(window.locator('.dock-tabs button.on', { hasText: '工作区' })).toBeVisible()
    await expect(window.locator('.agent-ws-row.on')).toContainText('page.html')
    await expect(window.locator('.agent-ws-text pre')).toBeVisible()
    await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()

    const info = await window.evaluate(() => (window as any).api.taskWorkspaceInfo())
    expect(info.count).toBe(1)
    expect(info.bytes).toBeGreaterThan(0)
    const dirs = fs.readdirSync(info.root).filter(name => name.startsWith('ws-'))
    expect(dirs).toHaveLength(1)
    const workspaceDir = path.join(info.root, dirs[0])
    expect(fs.existsSync(path.join(workspaceDir, 'out', 'page.html'))).toBe(true)
    const png = path.join(workspaceDir, 'out', 'page.png')
    expect(fs.existsSync(png)).toBe(true)
    expect(fs.statSync(png).size).toBeGreaterThan(0)
    const header = fs.readFileSync(png).subarray(0, 24)
    expect(header.subarray(1, 4).toString('ascii')).toBe('PNG')
    expect(header.readUInt32BE(16)).toBe(640)
    expect(header.readUInt32BE(20)).toBe(360)
    expect(fs.existsSync(path.join(info.root, 'escape.txt'))).toBe(false)

    const history = await window.evaluate(() => (window as any).api.agentHistory(0))
    const calls: any[] = (history.messages || []).flatMap((item: any) => item.toolCalls || [])
    const rendered = calls.find(call => call.id === 'call-render')
    expect(rendered?.result?.width).toBe(640)
    expect(rendered?.result?.height).toBe(360)
    const escape = calls.find(call => call.id === 'call-escape')
    expect(String(escape?.error || '')).toContain('路径越界')

    const audit = await window.evaluate(() => (window as any).api.capabilitiesAudit(100))
    const workspaceEvents = audit.filter((event: any) => String(event.capabilityId || '').startsWith('workspace.'))
    expect(workspaceEvents.some((event: any) => event.status === 'ok')).toBe(true)
    expect(workspaceEvents.some((event: any) => event.status === 'error')).toBe(true)

    await window.locator('.agent-editor').fill('清理工作区')
    await window.locator('.agent-send').click()
    await expect(window.locator('.agent-approval')).toHaveCount(1, { timeout: 8000 })
    await window.getByRole('button', { name: '允许本次' }).click()
    await expect(window.locator('.agent-markdown').last()).toContainText('已清理', { timeout: 15000 })
    expect(fs.existsSync(png)).toBe(false)

    const after = await window.evaluate(() => (window as any).api.taskWorkspaceCleanup('all'))
    expect(after.removed).toBe(1)
    const emptied = await window.evaluate(() => (window as any).api.taskWorkspaceInfo())
    expect(emptied.count).toBe(0)
  } finally {
    await window.evaluate(() => (window as any).api.taskWorkspaceCleanup('all')).catch(() => {})
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  expect(appErrors).toEqual([])
})
