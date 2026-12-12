import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='

test('@suite-agent-tools @agent-core agent-approval-flow-check：智能确认暂停敏感工具并在允许后继续', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/chat/completions') {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        let payload: any = {}
        try { payload = JSON.parse(body) } catch {}
        const hasTool = Array.isArray(payload.messages) && payload.messages.some((m: any) => m.role === 'tool')
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        if (!hasTool) {
          res.write(`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-image","function":{"name":"library_import","arguments":"{\\"dataUrls\\":[\\"data:image/png;base64,${PNG_B64}\\"],\\"title\\":\\"审批测试图片\\"}"}}]}}]}\n\n`)
        } else {
          res.write('data: {"choices":[{"delta":{"content":"图片已保存。"}}]}\n\n')
        }
        res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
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
    await window.evaluate(async () => {
      for (const item of await (window as any).api.capabilitiesToolApprovals()) {
        if (item.tool === 'library_import') await (window as any).api.capabilitiesClearToolApproval(item.id)
      }
    })
    if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForSelector('.right-dock', { timeout: 5000 })
    if (await window.locator('.dock-rail').count()) await window.locator('.dock-rail-btn[title="AI 对话"]').click()
    await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
    await window.evaluate(async () => {
      for (const item of await (window as any).api.capabilitiesToolApprovals()) {
        if (item.tool === 'library_import') await (window as any).api.capabilitiesClearToolApproval(item.id)
      }
    })
    await window.waitForTimeout(300)
    await window.evaluate(async origin => {
      const boot = await (window as any).api.bootstrap()
      const model = { id: 'approval-mock', name: '确认测试', api: 'openai', baseUrl: origin, model: 'mock-chat', keyCipher: null, contextWindow: 32768, maxOutputTokens: 4096 }
      await (window as any).api.updateSettings({
        agent: {
          ...boot.settings.agent,
          activeModelId: 'approval-mock',
          autonomy: 'smart',
          models: [...boot.settings.agent.models, model],
        }
      })
      await (window as any).api.agentSetKey('approval-mock', 'test-key')
    }, origin)
    await window.locator('.right-dock .agent-editor').fill('请保存一张测试图片')
    await window.locator('.right-dock .agent-send').click()
    await expect(window.locator('.agent-approval')).toHaveCount(1, { timeout: 8000 })
    await window.getByRole('button', { name: '本项目允许' }).click()
    await expect(window.locator('.right-dock .agent-markdown')).toContainText('图片已保存', { timeout: 8000 })
    await expect(window.locator('.right-dock').getByText('导入素材', { exact: true })).toHaveCount(1)
    const approvals = await window.evaluate(() => (window as any).api.capabilitiesToolApprovals())
    const approval = approvals.find((item: any) => item.tool === 'library_import' && item.scope === 'project')
    expect(approval).toBeTruthy()
    const left = await window.evaluate(id => (window as any).api.capabilitiesClearToolApproval(id), approval.id)
    expect(left.some((item: any) => item.id === approval.id)).toBe(false)
  } finally {
    await window.evaluate(async () => {
      for (const item of await (window as any).api.capabilitiesToolApprovals()) {
        if (item.tool === 'library_import') await (window as any).api.capabilitiesClearToolApproval(item.id)
      }
    }).catch(() => {})
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  expect(appErrors).toEqual([])
})
