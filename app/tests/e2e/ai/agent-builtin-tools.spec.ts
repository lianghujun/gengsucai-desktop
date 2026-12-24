process.env.GENGSHIPIN_AGENT_FAKE = '1'

import { test, expect } from '../../fixtures/electron'
import path from 'node:path'
import { openDemoLibrary } from '../../support/demo'

test.use({ agentFake: true })

test('@suite-agent-tools agent-builtin-run：素材库助手可执行终端命令', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  await window.evaluate(() => (window as any).api.updateSettings({ agent: { activeModelId: 'fake-model', autonomy: 'full' } }))
  const history = await window.evaluate(() => (window as any).api.agentSend(0, { content: '终端测试' }))
  const calls = (history as any).messages.flatMap((message: any) => message.toolCalls || [])
  const run = calls.find((call: any) => call.name === 'workspace_run')
  expect(run).toBeTruthy()
  expect(run.error).toBeFalsy()
  expect(String(run.summary || '')).toContain('退出码 0')
  expect(appErrors).toEqual([])
})

test('@suite-agent-tools agent-builtin-ui：助手可切换界面到运行组件页', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  await window.evaluate(() => (window as any).api.updateSettings({ agent: { activeModelId: 'fake-model', autonomy: 'full' } }))
  await window.evaluate(() => (window as any).api.agentSend(0, { content: '界面测试' }))
  await expect(window.locator('.settings')).toBeVisible({ timeout: 10000 })
  await expect(window.locator('.set-item.on, .set-item', { hasText: '运行组件' }).first()).toBeVisible()
  await expect(window.locator('.storage-shell')).toHaveCount(1)
})
test('@suite-agent-tools agent-builtin-mcp-loop：批准内联安装后由助手启用并启动', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  await window.evaluate(() => (window as any).api.updateSettings({ agent: { activeModelId: 'fake-model', autonomy: 'full' } }))
  const config = { command: process.execPath, args: [path.join(process.cwd(), 'tests', 'fixtures', 'fake-mcp.js')] }
  const request = await window.evaluate(cfg => (window as any).api.capabilitiesRequestInstall('mcp', 'fake-loop', cfg), config)
  expect((request as any).inline).toBe(true)
  await expect(window.locator('.cap-install-dialog')).toBeVisible()
  await window.getByRole('button', { name: '允许安装' }).click()
  await expect(window.locator('.cap-install-dialog')).toHaveCount(0)
  const list = await window.evaluate(() => (window as any).api.capabilitiesList())
  const installed = (list as any).mcpServers.find((item: any) => item.name === 'fake-loop')
  expect(installed?.enabled).toBe(false)
  const history = await window.evaluate(() => (window as any).api.agentSend(0, { content: '能力启用测试' }))
  const call = (history as any).messages.flatMap((message: any) => message.toolCalls || []).find((item: any) => item.name === 'mcp_enable')
  expect(String(call?.summary || '')).toContain('已启用并启动')
  const after = await window.evaluate(() => (window as any).api.capabilitiesList())
  const running = (after as any).mcpServers.find((item: any) => item.name === 'fake-loop')
  expect(running?.running).toBe(true)
  await window.evaluate(id => (window as any).api.capabilitiesRemoveMcp(id), running.id)
})

test('@suite-agent-tools agent-builtin-http-install-ui：内联远程 HTTP MCP 不经扫描并可注册', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  await window.evaluate(() => (window as any).api.updateSettings({ agent: { activeModelId: 'fake-model', autonomy: 'full' } }))
  const pending = window.evaluate(() => (window as any).api.agentSend(0, { content: '远程安装测试' }))
  await expect(window.locator('.cap-install-dialog')).toBeVisible()
  await expect(window.locator('.cap-install-dialog')).toContainText('HTTP（远程地址）')
  await expect(window.locator('.cap-install-dialog')).toContainText('127.0.0.1:17493/mcp')
  await expect(window.locator('.cap-install-dialog')).toContainText('X-Voicebox-Client-Id（值不显示）')
  await window.screenshot({ path: testInfo.outputPath('install-http-dialog.png') })
  await window.locator('.cap-install-dialog .dialog-actions .btn.primary').click()
  await expect(window.locator('.cap-install-dialog')).toHaveCount(0)
  const history = await pending
  const call = (history as any).messages.flatMap((message: any) => message.toolCalls || []).find((item: any) => item.name === 'mcp_request_install')
  expect(String(call?.summary || '')).toContain('已安装 voicebox-ui')
  const list = await window.evaluate(() => (window as any).api.capabilitiesList())
  const server = (list as any).mcpServers.find((item: any) => item.name === 'voicebox-ui')
  expect(server?.enabled).toBe(false)
  expect(server?.transport).toBe('http')
  expect(server?.url).toBe('http://127.0.0.1:17493/mcp')
  expect(server?.headers?.['X-Voicebox-Client-Id']).toBe('claude-code')
  await window.evaluate(id => (window as any).api.capabilitiesRemoveMcp(id), server.id)
})

test('@suite-agent-tools agent-builtin-install-ui：助手发起内联安装后批准可关闭并注册', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  await window.evaluate(() => (window as any).api.updateSettings({ agent: { activeModelId: 'fake-model', autonomy: 'full' } }))
  const pending = window.evaluate(() => (window as any).api.agentSend(0, { content: '内联安装界面测试' }))
  await expect(window.locator('.cap-install-dialog')).toBeVisible()
  await window.screenshot({ path: testInfo.outputPath('install-dialog.png') })
  const toast = await window.locator('.toast, .toast-item, .tst').allInnerTexts().catch(() => [])
  void toast
  await window.locator('.cap-install-dialog .dialog-actions .btn.primary').click()
  await window.waitForTimeout(800)
  const error = await window.locator('.toast').allInnerTexts().catch(() => [])
  console.log('[probe] toast', JSON.stringify(error))
  await expect(window.locator('.cap-install-dialog')).toHaveCount(0)
  const history = await pending
  const call = (history as any).messages.flatMap((message: any) => message.toolCalls || []).find((item: any) => item.name === 'mcp_request_install')
  expect(String(call?.summary || '')).toContain('已安装 inline-ui-test')
  const list = await window.evaluate(() => (window as any).api.capabilitiesList())
  const server = (list as any).mcpServers.find((item: any) => item.name === 'inline-ui-test')
  expect(server?.enabled).toBe(false)
  await window.evaluate(id => (window as any).api.capabilitiesRemoveMcp(id), server.id)
})
