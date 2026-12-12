import path from 'node:path'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, shot } from '../../support/demo'
import { openSettings } from '../../support/library'

test('@suite-settings capability-overview-check：能力页、真实扫描与外部能力列表', async ({ app, window, appErrors }, testInfo) => {
  await openDemoLibrary(app, window)
  await openSettings(window, '能力总览')
  await expect(window.locator('.cap-page')).toBeVisible()
  await expect(window.locator('.cap-row').first()).toBeVisible()
  const builtinRow = window.locator('.cap-row', { hasText: '应用工具' })
  await builtinRow.click()
  await expect(window.locator('.tool-drawer')).toBeVisible()
  await expect(window.locator('.tool-drawer .tool-item').first()).toBeVisible()
  await expect(window.locator('.tool-drawer .tool-item input')).toHaveCount(0)
  const builtinList = await window.evaluate(() => (window as any).api.capabilitiesList())
  await expect(window.locator('.tool-drawer .tool-item')).toHaveCount(builtinList.builtinTools.length)
  await window.locator('.tool-drawer .icon-btn').click()
  await expect(window.locator('.tool-drawer')).toHaveCount(0)
  await shot(window, testInfo, 'capability-overview.png')

  const scan = await window.evaluate(() => (window as any).api.capabilitiesScan())
  expect(Array.isArray(scan.mcp)).toBe(true)
  expect(Array.isArray(scan.skills)).toBe(true)
  expect(scan.mcp.length + scan.skills.length).toBeGreaterThan(0)

  await window.getByRole('button', { name: /扫描本地/ }).click()
  await expect(window.locator('.ui-dialog.cap-modal')).toBeVisible()
  await expect(window.locator('.cap-scan-item').first()).toBeVisible()
  await shot(window, testInfo, 'capability-scan.png')
  await window.getByRole('button', { name: '关闭' }).click()
  await expect(window.locator('.ui-dialog.cap-modal')).toHaveCount(0)

  await window.locator('.set-item', { hasText: 'MCP 服务器' }).click()
  await expect(window.locator('.cap-page')).toBeVisible()
  await shot(window, testInfo, 'capability-mcp.png')
  await window.getByRole('button', { name: /添加 MCP/ }).click()
  await expect(window.locator('.ui-dialog.cap-modal')).toBeVisible()
  await window.getByRole('button', { name: '关闭' }).click()

  await window.locator('.set-item', { hasText: '技能' }).click()
  await expect(window.locator('.cap-page')).toContainText('大纲整理')
  const installed = await window.evaluate(() => (window as any).api.capabilitiesList())
  expect(installed.skills.some((skill: any) => skill.source === 'builtin')).toBe(true)
  await expect(window.locator('.cap-row')).toHaveCount(installed.skills.length)
  await shot(window, testInfo, 'capability-skills.png')
  const skillRow = window.locator('.cap-row', { hasText: '大纲整理' })
  await skillRow.focus()
  await window.keyboard.press('Shift+F10')
  await expect(window.locator('.ui-menu-content')).toBeVisible()
  await window.keyboard.press('Escape')
  await window.waitForTimeout(100)
  await skillRow.focus()
  await window.keyboard.press('Enter')
  await expect(window.locator('.ui-dialog.skill-drawer')).toBeVisible()
  await expect(window.locator('.skill-drawer-body')).not.toBeEmpty()
  await shot(window, testInfo, 'capability-skill-body.png')
  await window.locator('.skill-drawer-head .icon-btn').click()
  await expect(window.locator('.ui-dialog.skill-drawer')).toHaveCount(0)
  await expect(skillRow).toContainText('已启用')
  await expect(skillRow).not.toContainText('加载')
  await window.evaluate(() => (window as any).api.setTheme('dark'))
  await window.waitForTimeout(300)
  await shot(window, testInfo, 'capability-skills-dark.png')
  await window.evaluate(() => (window as any).api.setTheme('light'))

  await window.locator('.set-item', { hasText: '调用记录' }).click()
  await expect(window.locator('.cap-audit')).toBeVisible()
  await shot(window, testInfo, 'capability-audit.png')

  const request = await window.evaluate(() => (window as any).api.capabilitiesRequestInstall('skill', '1password'))
  expect(request.requiresApproval).toBe(true)
  await expect(window.locator('.cap-install-dialog')).toBeVisible()
  await shot(window, testInfo, 'capability-install-request.png')
  await window.getByRole('button', { name: '拒绝' }).click()
  await expect(window.locator('.cap-install-dialog')).toHaveCount(0)


  const inline = await window.evaluate(() => (window as any).api.capabilitiesRequestInstall('mcp', 'inline-probe', { command: 'C:/probe/python.exe', args: ['-B', '-m', 'freevideo_engine.agent.mcp'], cwd: 'C:/probe' }))
  expect((inline as any).inline).toBe(true)
  await expect(window.locator('.cap-install-dialog')).toBeVisible()
  await expect(window.locator('.cap-install-dialog')).toContainText('C:/probe/python.exe')
  await expect(window.locator('.cap-install-dialog')).toContainText('-B -m freevideo_engine.agent.mcp')
  await shot(window, testInfo, 'capability-inline-install.png')
  await window.getByRole('button', { name: '拒绝' }).click()
  await expect(window.locator('.cap-install-dialog')).toHaveCount(0)

  const fakeId = 'mcp-fake-test'
  try {
    const config = {
      id: fakeId, name: 'fake-mcp-test', transport: 'stdio',
      command: process.execPath, args: [path.join(process.cwd(), 'tests', 'fixtures', 'fake-mcp.js')],
      cwd: process.cwd(), env: {}, url: null, sourcePath: 'test'
    }
    await window.evaluate(cfg => (window as any).api.capabilitiesInstallMcp([cfg]), config)
    await window.evaluate(id => (window as any).api.capabilitiesUpdateMcp(id, { enabled: true, allowWrite: true }), fakeId)
    const loaded = await window.evaluate(id => (window as any).api.capabilitiesLoadMcp(id), fakeId)
    expect(loaded.tools.map((tool: any) => tool.name)).toEqual(expect.arrayContaining(['read_file', 'write_file']))
    const called = await window.evaluate(id => (window as any).api.capabilitiesCall(id, 'read_file', { path: 'sample.txt' }), fakeId)
    expect(called.text).toContain('sample.txt')
    const pendingWrite = window.evaluate(id => (window as any).api.capabilitiesCall(id, 'write_file', { path: 'sample.txt' }), fakeId)
    await expect(window.locator('.cap-install-dialog')).toContainText('允许外部能力调用？')
    await window.getByRole('button', { name: '允许本次' }).click()
    const written = await pendingWrite
    expect(written.text).toContain('sample.txt')

    await window.evaluate(id => (window as any).api.capabilitiesUpdateMcp(id, { enabledTools: ['read_file', 'query_credits'] }), fakeId)
    const denied = await window.evaluate(id => (window as any).api.capabilitiesCall(id, 'write_file', { path: 'blocked.txt' }), fakeId)
      .then(() => '', (error: any) => String(error?.message || error))
    expect(denied).toContain('工具未启用')
    const allowed = await window.evaluate(id => (window as any).api.capabilitiesCall(id, 'read_file', { path: 'sample.txt' }), fakeId)
    expect(allowed.text).toContain('sample.txt')
    const scoped = await window.evaluate(() => (window as any).api.capabilitiesList())
    expect(scoped.mcpServers.find((server: any) => server.id === fakeId).enabledTools).toEqual(['read_file', 'query_credits'])

    await window.evaluate(id => (window as any).api.capabilitiesUpdateMcp(id, { enabledTools: [] }), fakeId)
    const none = await window.evaluate(id => (window as any).api.capabilitiesCall(id, 'read_file', { path: 'sample.txt' }), fakeId)
      .then(() => '', (error: any) => String(error?.message || error))
    expect(none).toContain('工具未启用')
    await window.evaluate(id => (window as any).api.capabilitiesUpdateMcp(id, { enabledTools: null }), fakeId)

    const audit = await window.evaluate(() => (window as any).api.capabilitiesAudit(20))
    expect(audit.some((event: any) => String(event.capabilityId).includes('fake-mcp-test'))).toBe(true)
    await window.evaluate(id => (window as any).api.capabilitiesUnloadMcp(id), fakeId)

    const list = await window.evaluate(() => (window as any).api.capabilitiesList())
    const builtin = list.skills.find((skill: any) => skill.source === 'builtin')
    expect(builtin).toBeTruthy()
    const skill = await window.evaluate(id => (window as any).api.capabilitiesLoadSkill(id), builtin.id)
    expect(skill.text.length).toBeGreaterThan(20)
  } finally {
    await window.evaluate(id => (window as any).api.capabilitiesRemoveMcp(id), fakeId).catch(() => {})
  }

  expect(appErrors).toEqual([])
})