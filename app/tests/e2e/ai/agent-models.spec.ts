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

test('@suite-agent-media @agent-models agent-model-settings-check：外部模型接入与 Agent 模型选择', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const { server, port } = await listen((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '可用' }, finish_reason: 'stop' }] }))
    })
  })
  let projectId = 0
  try {
    await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForTimeout(300)
    await window.locator('.lib-settings').click()
    await window.waitForTimeout(400)
    await window.locator('.set-item', { hasText: 'AI 助手' }).click()
    await window.waitForTimeout(300)

    await window.locator('.agent-model-head .btn.primary', { hasText: '添加模型' }).click()
    const modal = window.locator('.agent-model-modal')
    await modal.locator('label', { hasText: '显示名称' }).locator('input').fill('百度测试')
    await modal.locator('label', { hasText: '接口协议' }).locator('.ui-select-trigger').click()
    await window.locator('.ui-select-item', { hasText: 'OpenAI 兼容' }).click()
    await modal.locator('label', { hasText: '接口地址' }).locator('input').fill(`http://127.0.0.1:${port}`)
    await modal.locator('label', { hasText: 'Model ID' }).locator('input').fill('test-model')
    await modal.locator('label', { hasText: 'API 密钥' }).locator('input').fill('test-model-key')
    await modal.locator('label', { hasText: '上下文窗口' }).locator('.ui-select-trigger').click()
    await expect(window.getByRole('option', { name: '使用默认值（128K）', exact: true })).toBeVisible()
    await expect(window.getByRole('option', { name: '512K', exact: true })).toBeVisible()
    await window.getByRole('option', { name: '256K', exact: true }).click()
    await modal.locator('label', { hasText: '单次输出上限' }).locator('.ui-select-trigger').click()
    await expect(window.getByRole('option', { name: '8K', exact: true })).toBeVisible()
    await expect(window.getByRole('option', { name: '128K', exact: true })).toBeVisible()
    await window.getByRole('option', { name: '8K', exact: true }).click()
    await modal.locator('footer .btn', { hasText: '校验并保存' }).click()
    await window.waitForTimeout(700)
    await expect(window.locator('.agent-model-card', { hasText: '百度测试' })).toHaveCount(1)
    await expect(window.locator('.agent-model-card', { hasText: '百度测试' })).toContainText('256K 上下文 · 8K 输出')
    await window.screenshot({ path: testInfo.outputPath('agent-settings.png') })

    const video = (await window.evaluate(() => (window as any).api.aiSources())).find((item: any) => item.kind === 'image')
    const name = `模型选择-${Date.now()}`
    await window.evaluate(({ name, id }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { name, id: video.id })
    const project = (await window.evaluate(() => (window as any).api.aiProjects())).find((item: any) => item.name === name)
    projectId = project.id
    await window.locator('.set-back').click()
    await window.waitForTimeout(400)
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(500)
    await window.locator('.agent-panel').waitFor()
    await window.locator('.agent-provider').click()
    const options = await window.locator('.agent-model-option b').allTextContents()
    expect(options).toContain('百度')
    expect(options).toContain('百度测试')
    await window.locator('.agent-model-option', { hasText: '百度测试' }).click()
    await window.locator('.agent-context-trigger').click()
    await expect(window.locator('.agent-context-meta')).toContainText('0 / 256k tokens')
    await window.evaluate(async () => {
      const api = (window as any).api
      const boot = await api.bootstrap()
      const models = boot.settings.agent.models.map((model: any) => model.name === '百度测试' ? { ...model, contextWindow: 512000 } : model)
      await api.updateSettings({ agent: { ...boot.settings.agent, models } })
    })
    await expect(window.locator('.agent-context-meta')).toContainText('0 / 512k tokens')
    await window.screenshot({ path: testInfo.outputPath('agent-models.png') })
  } finally {
    if (projectId) await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
    server.close()
  }
})