import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, shot } from '../../support/demo'

const PAGE_HTML = '<html><body style="margin:0;background:#fff"><h1 style="font-family:sans-serif">中间产物</h1></body></html>'

function toolCall(id: string, name: string, args: Record<string, unknown>): string {
  return JSON.stringify({ index: 0, id, function: { name, arguments: JSON.stringify(args) } })
}

test('@suite-task-workspace 会话结束清理：默认渲染落 tmp/，结束会话后清空 tmp、保留 out', async ({ app, window, appErrors }, testInfo) => {
  await openDemoLibrary(app, window)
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
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const send = (delta: Record<string, unknown>) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)
      if (toolCount === 0) {
        send({ tool_calls: [JSON.parse(toolCall('call-write', 'workspace_write', { path: 'out/page.html', content: PAGE_HTML }))] })
      } else if (toolCount === 1) {
        send({ tool_calls: [JSON.parse(toolCall('call-default', 'project_render', { path: 'out/page.html' }))] })
      } else if (toolCount === 2) {
        send({ tool_calls: [JSON.parse(toolCall('call-keep', 'project_render', { path: 'out/page.html', output: 'out/keep.png', width: 480, height: 320 }))] })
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
      const model = { id: 'tmp-mock', name: '中间产物测试', api: 'openai', baseUrl: origin, model: 'mock-chat', keyCipher: null, contextWindow: 32768, maxOutputTokens: 4096 }
      await (window as any).api.updateSettings({
        agent: { ...boot.settings.agent, activeModelId: 'tmp-mock', autonomy: 'full', models: [...boot.settings.agent.models, model] }
      })
      await (window as any).api.agentSetKey('tmp-mock', 'test-key')
      await (window as any).api.taskWorkspaceCleanup('all')
    }, origin)

    await window.locator('.agent-editor').fill('渲染两张图，一张留底')
    await window.locator('.agent-send').click()
    await expect(window.locator('.agent-markdown').last()).toContainText('完成', { timeout: 20000 })

    const info = await window.evaluate(() => (window as any).api.taskWorkspaceInfo())
    const dirs = fs.readdirSync(info.root).filter(name => name.startsWith('ws-'))
    expect(dirs).toHaveLength(1)
    const workspace = path.join(info.root, dirs[0])
    const tmpPng = path.join(workspace, 'tmp', 'page.png')
    const keepPng = path.join(workspace, 'out', 'keep.png')
    expect(fs.existsSync(tmpPng)).toBe(true)
    expect(fs.existsSync(keepPng)).toBe(true)
    expect(fs.existsSync(path.join(workspace, 'out', 'page.html'))).toBe(true)

    const history = await window.evaluate(() => (window as any).api.agentHistory(0))
    const sid = String(history.sessionId || '')
    expect(sid).toBeTruthy()
    const calls: any[] = (history.messages || []).flatMap((item: any) => item.toolCalls || [])
    const kept = calls.find(call => call.id === 'call-keep')
    expect(kept?.result?.width).toBe(480)
    expect(kept?.result?.height).toBe(320)
    await shot(window, testInfo, 'workspace-tmp-before.png')

    await window.locator('.agent-session-new').click()
    await expect(window.locator('.agent-empty')).toBeVisible({ timeout: 8000 })
    await expect.poll(() => fs.existsSync(tmpPng), { timeout: 8000 }).toBe(false)
    expect(fs.readdirSync(path.join(workspace, 'tmp'))).toEqual([])
    expect(fs.existsSync(keepPng)).toBe(true)
    expect(fs.existsSync(path.join(workspace, 'out', 'page.html'))).toBe(true)

    const revealed = await window.evaluate(id => (window as any).api.taskWorkspaceReveal(id, 'tmp/page.png'), sid)
    expect(revealed).toBe(false)

    await window.locator('.notice-bell').click()
    await expect(window.locator('.notice-drawer')).toContainText('已清理会话中间产物', { timeout: 8000 })
    await window.locator('.notice-head .icon-btn').click()

    const after = await window.evaluate(() => (window as any).api.taskWorkspaceInfo())
    expect(after.count).toBe(1)
  } finally {
    await window.evaluate(() => (window as any).api.taskWorkspaceCleanup('all')).catch(() => {})
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  expect(appErrors).toEqual([])
})
