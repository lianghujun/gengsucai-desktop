import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, shot } from '../../support/demo'
import { analysis, firstAsset, openAnalysis, openAsset, openSettings } from '../../support/library'
import { MODEL_ENABLED, PACKAGED_ENABLED, PACKAGED_EXE } from '../../support/env'

test('bell-inline-check：通知铃铛固定在底栏内', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const geometry = await window.evaluate(() => {
    const bell = document.querySelector('.notice-bell') as HTMLElement | null
    const footer = document.querySelector('.statusbar') as HTMLElement | null
    return {
      bell: bell ? bell.getBoundingClientRect().toJSON() : null,
      footer: footer ? footer.getBoundingClientRect().toJSON() : null,
      inFooter: !!(bell && footer && footer.contains(bell)),
      visible: !!bell && bell.offsetWidth > 0
    }
  })
  expect(geometry.visible).toBe(true)
  expect(geometry.inFooter).toBe(true)
  expect((geometry.bell as any).bottom).toBeLessThanOrEqual((geometry.footer as any).bottom + 1)
  await shot(window, testInfo, 'bell-inline.png')
})

test('notifications-check：导出通知、抽屉、清理与偏好保存', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  const output = testInfo.outputPath('exports')
  fs.mkdirSync(output, { recursive: true })
  await app.evaluate(({ dialog }, dir) => {
    dialog.showSaveDialog = async (_w, options) => {
      const base = options && options.defaultPath ? String(options.defaultPath).split(/[\\/]/).pop() : 'export.md'
      return { canceled: false, filePath: `${dir}\\${base}` }
    }
  }, output)
  await openAnalysis(window, video)
  await expect(window.locator('.notice-bell')).toBeVisible()
  await expect(window.locator('.sp-toast')).toHaveCount(0)
  await window.locator('.sp-actions .btn', { hasText: '导出 Markdown' }).click()
  await window.waitForTimeout(600)
  expect(await window.locator('.notice-dot').count()).toBeGreaterThan(0)
  await window.waitForTimeout(3200)
  await expect(window.locator('.toast')).toHaveCount(0)

  await window.locator('.notice-bell').click()
  await window.waitForSelector('.notice-drawer')
  await window.waitForTimeout(300)
  const cards = await window.locator('.notice-card').count()
  expect(cards).toBeGreaterThan(0)
  await window.locator('.notice-del').first().click()
  await window.waitForTimeout(200)
  expect(await window.locator('.notice-card').count()).toBe(cards - 1)
  const clear = window.locator('.notice-head .mini', { hasText: '全部清除' })
  if (await clear.isEnabled()) await clear.click()
  await window.waitForTimeout(200)
  await expect(window.locator('.notice-empty')).toBeVisible()
  await window.locator('.notice-head .icon-btn').click()
  await expect(window.locator('.notice-drawer')).toHaveCount(0)
  await shot(window, testInfo, 'notifications.png')
  await window.locator('.sp-actions .icon-btn', { hasText: '✕' }).click()
  await window.waitForTimeout(400)

  await openSettings(window, '通知')
  const switches = window.locator('.set-ctl .switch input')
  await expect(switches).toHaveCount(2)
  const backgroundBefore = await switches.nth(0).isChecked()
  const soundBefore = await switches.nth(1).isChecked()
  await window.locator('.set-ctl .switch').nth(0).click()
  await window.locator('.set-ctl .switch').nth(1).click()
  await window.waitForTimeout(400)
  const boot = await window.evaluate(() => (window as any).api.bootstrap())
  expect(boot.settings.notifications.background).toBe(!backgroundBefore)
  expect(boot.settings.notifications.sound).toBe(!soundBefore)
  const shown = await app.evaluate(async ({ BrowserWindow }) => {
    const target = BrowserWindow.getAllWindows()[0]
    const wasVisible = target.isVisible()
    target.hide()
    const result = await target.webContents.executeJavaScript(`window.api.systemNotify({title:'后台测试',body:'测试'})`)
    if (wasVisible) target.show()
    return result
  })
  expect(typeof shown).toBe('boolean')
})

test('download-merge-check：模型登记不再把已安装资源重复列为下载', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  await openSettings(window, '模型登记')
  const visionRows = window.locator('.comp-list').first().locator('.comp')
  expect(await visionRows.count()).toBe(4)
  const labels = await visionRows.locator('.comp-main b').allTextContents()
  expect(labels.some(label => label.includes('8B'))).toBe(true)
  const actions = await visionRows.locator('.comp-side button').allTextContents()
  expect(actions.every(action => /修改|下载|下载中/.test(action))).toBe(true)
  expect(actions.filter(action => action === '修改').length + actions.filter(action => action === '下载').length).toBe(4)
  await shot(window, testInfo, 'download-merge.png')
})

test('script-consistency-check：全锁时隐藏重新分析，场次移出技术信息', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  await window.evaluate(id => (window as any).api.setAnalysisLocks(id, { structure: true, metadata: true, audio: true, summary: true }), video.id)
  await openAnalysis(window, video)
  expect(await window.getByRole('button', { name: '重新分析' }).count()).toBe(0)
  const tabs = await window.locator('.sp-tabs span').allTextContents()
  expect(tabs.join(' ')).toContain('场次')
  expect(tabs.join(' ')).toContain('声音')
  expect(tabs.join(' ')).toContain('技术信息')
  const roles = await window.locator('.sp-table tbody tr td:nth-child(4)').allTextContents()
  expect(roles.some(text => text.trim().length > 0)).toBe(true)
  await window.locator('.sp-tabs span', { hasText: '场次' }).click()
  await window.waitForTimeout(300)
  expect(await window.locator('.scene-card').count()).toBeGreaterThan(0)
  await window.locator('.sp-tabs span', { hasText: '声音' }).click()
  await window.waitForTimeout(300)
  expect(await window.locator('.sp-sound .sound-row').count()).toBeGreaterThan(0)
  await window.locator('.sp-tabs span', { hasText: '技术信息' }).click()
  await window.waitForTimeout(300)
  expect(await window.locator('.sp-tech', { hasText: '场次' }).count()).toBe(0)
  await shot(window, testInfo, 'script-consistency.png')
})

test.describe('打包版', () => {
  test.use({ executablePath: PACKAGED_EXE || undefined })

  test('@packaged packaged-modules-check：打包版模块入口与主体库', async ({ app, window }, testInfo) => {
  test.skip(!PACKAGED_ENABLED || !PACKAGED_EXE, '设置 E2E_PACKAGED=1 和 E2E_PACKAGED_EXE 后运行')
  await openDemoLibrary(app, window)
  const modules = await window.locator('.module').allTextContents()
  expect(modules.join(' ')).not.toContain('热点')
  await window.locator('.module', { hasText: '个体库' }).click()
  await window.waitForTimeout(500)
  await expect(window.locator('.individual-page')).toHaveCount(1)
  await shot(window, testInfo, 'packaged-modules.png')
  })

  test('@packaged @model packaged-feature-check：打包版扫描组件并完成图片分析', async ({ app, window }) => {
  test.skip(!PACKAGED_ENABLED || !PACKAGED_EXE, '设置 E2E_PACKAGED=1 和 E2E_PACKAGED_EXE 后运行')
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  const report = await window.evaluate(() => (window as any).api.scanComponents())
  expect(report.ffmpeg.length).toBeGreaterThan(0)
  expect(report.models.length).toBeGreaterThan(0)
  const image = await firstAsset(window, 'image')
  const started = Date.now()
  await window.evaluate(id => (window as any).api.runAnalysis(id, true), image.id)
  let bundle: any = null
  while (Date.now() - started < 360_000) {
    await window.waitForTimeout(2000)
    bundle = await analysis(window, image.id)
    if (bundle?.run && ['done', 'partial', 'failed'].includes(bundle.run.status)) break
  }
  expect(['done', 'partial']).toContain(bundle?.run?.status)
  })
})