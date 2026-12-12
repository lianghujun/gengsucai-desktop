import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('@suite-agent-tools @agent-core agent-approval-delete-check：本次允许后执行破坏性大纲删除', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 }))
  const video = sources.items.find((item: any) => item.kind === 'image')
  const project = await window.evaluate(({ id, name }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { id: video.id, name: `审批删除-${Date.now()}` })
  const projectId = project.project.id
  const outline = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
  const target = outline.shots.find((shot: any) => shot.outlineId != null)
  expect(target).toBeTruthy()
  let calls = 0
  const server = http.createServer((req, res) => {
    if (req.method === 'POST') {
      req.resume()
      req.on('end', () => {
        calls++
        const message = calls === 1
          ? { content: '', tool_calls: [{ id: 'del-1', type: 'function', function: { name: 'outline_apply', arguments: JSON.stringify({ nodes: [{ id: target.outlineId, kind: 'shot' }], removeNodeIds: [target.outlineId] }) } }] }
          : { content: '已删除该镜头。' }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 10, completion_tokens: 10 } }))
      })
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as any).port}`
  try {
    await window.evaluate(async origin => {
      const boot = await (window as any).api.bootstrap()
      const model = { id: 'approval-mock', name: '审批测试', api: 'openai', baseUrl: origin, model: 'mock-chat', keyCipher: null, contextWindow: 32768, maxOutputTokens: 4096 }
      await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, autonomy: 'smart', models: [...boot.settings.agent.models, model], activeModelId: 'approval-mock' } })
      await (window as any).api.agentSetKey('approval-mock', 'test-key')
    }, origin)
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(400)
    await window.locator('.agent-editor').waitFor()
    await window.locator('.agent-editor').fill('删除这个镜头')
    await window.locator('.agent-send').click()
    await window.locator('.agent-approval').waitFor()
    expect(await window.locator('.agent-editor').innerText()).toBe('')
    await expect(window.locator('.agent-approval-head')).toContainText('删除大纲节点')
    await window.locator('.agent-approval-actions .mini', { hasText: '允许本次' }).click()
    await expect.poll(async () => {
      const next = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
      return next.shots.some((shot: any) => shot.outlineId === target.outlineId)
    }, { timeout: 20000 }).toBe(false)
    await window.locator('.agent-process-head').first().click()
    await expect(window.locator('.agent-process')).toContainText('已删除 1 个大纲节点')
    await expect(window.locator('.agent-process')).not.toContainText('破坏性操作')
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})
