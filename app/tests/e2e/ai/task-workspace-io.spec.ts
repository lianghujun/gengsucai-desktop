import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

function toolCall(id: string, name: string, args: Record<string, unknown>): string {
  return JSON.stringify({ index: 0, id, function: { name, arguments: JSON.stringify(args) } })
}

test('@suite-task-workspace 任务工作区：读写、只读授权目录、导出与入库', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-refs-'))
  const readDir = path.join(parent, 'refs')
  fs.mkdirSync(readDir, { recursive: true })
  fs.writeFileSync(path.join(readDir, 'note.txt'), '授权目录只读内容')

  let assetId = 0
  const longText = Array.from({ length: 800 }, (_, index) => `line ${index} 角色${index % 7} 的台词内容`).join('\n')
  const firstPageBytes = Buffer.byteLength(longText.slice(0, 200), 'utf8')
  const lastLineOffset = Buffer.byteLength(longText.split('\n').slice(0, 799).join('\n'), 'utf8') + 1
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
      if (toolCount === 0) send({ tool_calls: [JSON.parse(toolCall('call-write', 'workspace_write', { path: 'out/note.txt', content: '工作区文本' }))] })
      else if (toolCount === 1) send({ tool_calls: [JSON.parse(toolCall('call-read', 'workspace_read', { path: 'out/note.txt' }))] })
      else if (toolCount === 2) send({ tool_calls: [JSON.parse(toolCall('call-source', 'workspace_read', { path: 'source/refs/note.txt' }))] })
      else if (toolCount === 3) send({ tool_calls: [JSON.parse(toolCall('call-source-write', 'workspace_write', { path: 'source/refs/hack.txt', content: 'x' }))] })
      else if (toolCount === 4) send({ tool_calls: [JSON.parse(toolCall('call-list', 'workspace_list', { area: 'out' }))] })
      else if (toolCount === 5) send({ tool_calls: [JSON.parse(toolCall('call-long-write', 'workspace_write', { path: 'out/long.txt', content: longText }))] })
      else if (toolCount === 6) send({ tool_calls: [JSON.parse(toolCall('call-page-1', 'workspace_read', { path: 'out/long.txt', maxChars: 200 }))] })
      else if (toolCount === 7) send({ tool_calls: [JSON.parse(toolCall('call-page-2', 'workspace_read', { path: 'out/long.txt', maxChars: 200, offset: firstPageBytes }))] })
      else if (toolCount === 8) send({ tool_calls: [JSON.parse(toolCall('call-find', 'workspace_find', { path: 'out/long.txt', pattern: 'line 799' }))] })
      else if (toolCount === 9) send({ tool_calls: [JSON.parse(toolCall('call-find-read', 'workspace_read', { path: 'out/long.txt', maxChars: 200, offset: lastLineOffset }))] })
      else if (toolCount === 10) send({ tool_calls: [JSON.parse(toolCall('call-find-dir', 'workspace_find', { path: 'out', pattern: '角色3' }))] })
      else if (toolCount === 11) send({ tool_calls: [JSON.parse(toolCall('call-export', 'project_export_asset', { assetIds: [assetId] }))] })
      else if (toolCount === 12) send({ tool_calls: [JSON.parse(toolCall('call-import', 'library_import', { paths: ['out/note.txt'] }))] })
      else send({ content: '读写完成' })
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
    assetId = await window.evaluate(async ({ origin, readDir }) => {
      const api = (window as any).api
      const boot = await api.bootstrap()
      const model = { id: 'workspace-mock', name: '工作区测试', api: 'openai', baseUrl: origin, model: 'mock-chat', keyCipher: null, contextWindow: 32768, maxOutputTokens: 4096 }
      await api.updateSettings({
        agent: { ...boot.settings.agent, activeModelId: 'workspace-mock', autonomy: 'full', models: [...boot.settings.agent.models, model] },
        taskWorkspace: { ...boot.settings.taskWorkspace, readDirs: [readDir] }
      })
      await api.agentSetKey('workspace-mock', 'test-key')
      await api.taskWorkspaceCleanup('all')
      const listed = await api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 1 })
      return listed.items[0]?.id || 0
    }, { origin, readDir: path.resolve(readDir) })
    expect(assetId).toBeGreaterThan(0)

    await window.locator('.agent-editor').fill('读写并导出入库')
    await window.locator('.agent-send').click()
    await expect(window.locator('.agent-markdown').last()).toContainText('读写完成', { timeout: 30000 })

    const history = await window.evaluate(() => (window as any).api.agentHistory(0))
    const calls: any[] = (history.messages || []).flatMap((item: any) => item.toolCalls || [])
    const call = (id: string) => calls.find(item => item.id === id)

    expect(call('call-write')?.result?.path).toBe('out/note.txt')
    expect(call('call-read')?.result?.text).toBe('工作区文本')
    expect(call('call-read')?.result?.eof).toBe(true)
    expect(call('call-source')?.result?.text).toContain('授权目录只读内容')
    expect(String(call('call-source-write')?.error || '')).toContain('只读')
    expect(fs.existsSync(path.join(readDir, 'hack.txt'))).toBe(false)
    expect((call('call-list')?.result?.items || []).some((item: any) => item.path === 'out/note.txt')).toBe(true)
    const page1 = call('call-page-1')?.result
    const page2 = call('call-page-2')?.result
    expect(page1?.text).toBe(longText.slice(0, 200))
    expect(page1?.eof).toBe(false)
    expect(page1?.nextOffset).toBe(firstPageBytes)
    expect(page2?.offset).toBe(firstPageBytes)
    expect(page2?.text).toBe(longText.slice(200, 400))
    const found = call('call-find')?.result
    expect(found?.matches?.[0]?.line).toBe(800)
    expect(found?.matches?.[0]?.offset).toBe(lastLineOffset)
    expect(found?.matches?.[0]?.text).toContain('line 799')
    expect(String(call('call-find-read')?.result?.text || '')).toContain('line 799')
    const foundDir = call('call-find-dir')?.result
    expect(foundDir?.matches?.length).toBeGreaterThan(0)
    expect(foundDir?.matches?.every((item: any) => item.path === 'out/long.txt')).toBe(true)

    const exported = call('call-export')?.result?.items || []
    expect(exported).toHaveLength(1)
    expect(String(exported[0].path)).toMatch(/^in\//)
    const info = await window.evaluate(() => (window as any).api.taskWorkspaceInfo())
    const workspaceDir = path.join(info.root, fs.readdirSync(info.root).find(name => name.startsWith('ws-')) || '')
    expect(fs.existsSync(path.join(workspaceDir, String(exported[0].path).replace(/\//g, path.sep)))).toBe(true)

    const imported = call('call-import')?.result
    expect(imported?.imported).toBe(1)
    const created = await window.evaluate(id => (window as any).api.detail(id), imported.items[0].assetId)
    expect(created?.id).toBe(imported.items[0].assetId)

    const audit = await window.evaluate(() => (window as any).api.capabilitiesAudit(100))
    const events = audit.filter((event: any) => String(event.capabilityId || '').startsWith('workspace.'))
    expect(events.filter((event: any) => event.status === 'ok').length).toBeGreaterThanOrEqual(6)
    expect(events.some((event: any) => event.status === 'error')).toBe(true)
  } finally {
    await window.evaluate(() => (window as any).api.taskWorkspaceCleanup('all')).catch(() => {})
    await new Promise<void>(resolve => server.close(() => resolve()))
    fs.rmSync(parent, { recursive: true, force: true })
  }
  expect(appErrors).toEqual([])
})
