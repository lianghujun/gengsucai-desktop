process.env.GENGSHIPIN_AGENT_FAKE = '1'
import path from 'node:path'
import { test, expect } from '../../fixtures/electron'

import { openDemoLibrary } from '../../support/demo'

test.use({ agentFake: true })

test('@suite-settings-platform @agent-core platform-mcp-check：平台 MCP 工具、额度查询与 Agent 调用', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  const fakeId = `platform-mcp-${Date.now()}`
  try {
    const config = {
      id: fakeId, name: 'platform-fake-mcp', transport: 'stdio',
      command: process.execPath, args: [path.join(process.cwd(), 'tests', 'fixtures', 'fake-mcp.js')],
      cwd: process.cwd(), env: {}, url: null, sourcePath: 'test'
    }
    await window.evaluate(cfg => (window as any).api.capabilitiesInstallMcp([cfg]), config)
    await window.evaluate(id => (window as any).api.capabilitiesUpdateMcp(id, { enabled: true }), fakeId)
    await window.evaluate(id => (window as any).api.capabilitiesLoadMcp(id), fakeId)
    await window.evaluate(async id => {
      const boot = await (window as any).api.bootstrap()
      await (window as any).api.updateSettings({
        platforms: boot.settings.platforms.map((item: any) => item.id === 'minimax'
          ? { ...item, enabled: true, mode: 'mcp', mcpServerId: id }
          : item)
      })
    }, fakeId)
    const list = await window.evaluate(() => (window as any).api.platformsList())
    const minimax = list.find((item: any) => item.id === 'minimax')
    expect(minimax.connected).toBe(true)
    const quota = await window.evaluate(() => (window as any).api.platformsQuota('minimax'))
    expect(quota.supported).toBe(true)
    expect(quota.text).toContain('1234')

    if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForSelector('.right-dock', { timeout: 5000 })
    if (await window.locator('.dock-rail').count()) await window.locator('.dock-rail-btn[title="AI 对话"]').click()
    await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
    await window.evaluate(async () => {
      const boot = await (window as any).api.bootstrap()
      await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, activeModelId: 'fake-model', autonomy: 'full' } })
    })
    await window.locator('.agent-editor').fill('平台调用测试')
    await window.locator('.agent-send').click()
    await window.waitForTimeout(5000)
    const debug = await window.evaluate(() => ({ tools: [...document.querySelectorAll('.agent-tool-row')].map(e => e.textContent?.trim()?.slice(0, 120)), msgs: [...document.querySelectorAll('.agent-msg')].map(e => e.textContent?.trim()?.slice(0, 100)), toasts: [...document.querySelectorAll('.toast')].map(e => e.textContent) }))
    process.stdout.write(JSON.stringify(debug) + '\n')
    await expect(window.getByText('调用平台工具', { exact: true })).toHaveCount(1)
    await expect(window.locator('.agent-tool-row', { hasText: 'platform.txt' })).toHaveCount(1)
  } finally {
    await window.evaluate(id => (window as any).api.capabilitiesUnloadMcp(id), fakeId).catch(() => {})
    await window.evaluate(id => (window as any).api.capabilitiesRemoveMcp(id), fakeId).catch(() => {})
  }
  expect(appErrors).toEqual([])
})
