import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, shot } from '../../support/demo'
import { allAssets, analysis, detail, firstAsset, openAnalysis, openAsset } from '../../support/library'
import { MODEL_ENABLED } from '../../support/env'
import { DEMO_ROOT } from '../../support/paths'

test('filter-drag-check：筛选器可拖动排序并持久化', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const titles = () => window.locator('.filter-wrap .msel').evaluateAll(elements => elements.slice(0, 6).map(element => element.getAttribute('title')))
  const before = await titles()
  expect(before.length).toBeGreaterThanOrEqual(4)
  const from = window.locator('.filter-wrap').nth(0)
  const to = window.locator('.filter-wrap').nth(3)
  const a = await from.boundingBox()
  const b = await to.boundingBox()
  expect(a && b).toBeTruthy()
  await window.mouse.move((a as any).x + (a as any).width / 2, (a as any).y + (a as any).height / 2)
  await window.mouse.down()
  await window.waitForTimeout(350)
  await window.mouse.move((b as any).x + (b as any).width / 2, (b as any).y + (b as any).height / 2, { steps: 8 })
  await window.waitForTimeout(150)
  await window.mouse.up()
  await window.waitForTimeout(800)
  const after = await titles()
  const settings = await window.evaluate(async () => (await (window as any).api.bootstrap()).settings)
  expect(after).not.toEqual(before)
  expect(settings.filterOrder.length).toBeGreaterThan(0)
  await shot(window, testInfo, 'filter-order.png')

  await window.locator('.filter-wrap .msel').first().click()
  await window.waitForTimeout(300)
  expect(await window.locator('.pop').count()).toBeGreaterThan(0)
  await window.keyboard.press('Escape')
  await window.evaluate(() => (window as any).api.updateSettings({ filterOrder: [] }))
})

test('drag-path-check：文件夹导入与重复去重', async ({ app, window, appErrors }, testInfo) => {
  await openDemoLibrary(app, window)
  const image = await firstAsset(window, 'image', asset => asset.name.includes('pic01'))
  const record = await detail(window, image.id)
  const folder = testInfo.outputPath('drag-folder')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'unique.png'), Buffer.concat([fs.readFileSync(path.join(DEMO_ROOT, '梗素材库', record.relPath)), Buffer.from('drag-path-unique')]))
  fs.writeFileSync(path.join(folder, 'unique.txt'), '拖入路径测试文本')
  await window.evaluate(() => (window as any).api.updateSettings({ autoAnalyze: false }))

  const before = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 200 }))
  const first = await window.evaluate(p => (window as any).api.importPaths([p]), folder)
  const second = await window.evaluate(p => (window as any).api.importPaths([p]), folder)
  const after = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 200 }))
  expect(first.imported).toBe(2)
  expect(second.imported).toBe(0)
  expect(second.duplicated).toBe(2)
  expect(after.total - before.total).toBe(2)
  expect(appErrors).toEqual([])
})

test('detail-lightbox-check：详情帧灯箱的按钮、键盘与边界', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  await openAsset(window, video)
  const frames = window.locator('.frame-strip img')
  const total = await frames.count()
  expect(total).toBeGreaterThanOrEqual(3)
  await frames.first().click()
  await expect(window.locator('.lightbox-mask')).toHaveCount(1)
  const cap = async () => (await window.locator('.lb-cap').innerText()).replace(/\s+/g, ' ')
  expect(await cap()).toContain(`1 / ${total}`)
  expect(await window.locator('.lb-arrow').first().isDisabled()).toBe(true)
  await window.locator('.lb-arrow').nth(1).click()
  expect(await cap()).toContain(`2 / ${total}`)
  await window.keyboard.press('ArrowRight')
  expect(await cap()).toContain(`3 / ${total}`)
  await window.keyboard.press('ArrowLeft')
  expect(await cap()).toContain(`2 / ${total}`)
  await window.keyboard.press('Escape')
  await expect(window.locator('.lightbox-mask')).toHaveCount(0)
  await expect(window.locator('.screenplay')).toHaveCount(0)
})

test('lightbox-nav-check：分镜抽帧灯箱左右切换', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  await openAnalysis(window, video)
  await window.locator('.sp-tabs span', { hasText: '抽帧' }).click()
  const figures = window.locator('.sp-frames figure')
  const total = await figures.count()
  expect(total).toBeGreaterThanOrEqual(3)
  await figures.first().click()
  await expect(window.locator('.lightbox-mask')).toHaveCount(1)
  const source0 = await window.locator('.lightbox-img').getAttribute('src')
  expect(await window.locator('.lb-arrow').first().isDisabled()).toBe(true)
  await window.locator('.lb-arrow').nth(1).click()
  const source1 = await window.locator('.lightbox-img').getAttribute('src')
  expect(source1).not.toBe(source0)
  await window.keyboard.press('ArrowRight')
  expect(await window.locator('.lb-cap').innerText()).toContain('3 /')
  await window.keyboard.press('ArrowLeft')
  expect(await window.locator('.lb-cap').innerText()).toContain('2 /')
})

test('lock-icon-check：锁定使用图标而非勾选框文案', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const image = await firstAsset(window, 'image', asset => asset.name.includes('tplv'))
  await openAsset(window, image)
  expect(await window.locator('.lock-row .lock-btn').count()).toBeGreaterThan(0)
  await expect(window.locator('.lock-row input')).toHaveCount(0)
  await expect(window.getByText('锁定：')).toHaveCount(0)
  const meta = window.locator('.lock-row .lock-btn').first()
  const before = await meta.getAttribute('class')
  await meta.click()
  await window.waitForTimeout(300)
  const after = await meta.getAttribute('class')
  expect(after).not.toBe(before)
  await meta.click()
  await window.waitForTimeout(300)

  const summary = window.locator('.ai-head .lock-btn')
  await expect(summary).toHaveCount(1)
  const locked = (await summary.getAttribute('class'))?.includes('on')
  await summary.click()
  await window.waitForTimeout(300)
  expect(await window.locator('.summary-text').count()).toBe(locked ? 1 : 0)
  await shot(window, testInfo, 'lock-icons.png')
})

test('order-lock-check：筛选顺序与全锁隐藏重新分析', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const titles = () => window.locator('.filter-wrap .msel').evaluateAll(elements => elements.slice(0, 5).map(element => element.getAttribute('title')))
  const before = await titles()
  const from = await window.locator('.filter-wrap').nth(0).boundingBox()
  const to = await window.locator('.filter-wrap').nth(3).boundingBox()
  expect(from && to).toBeTruthy()
  await window.mouse.move((from as any).x + (from as any).width / 2, (from as any).y + (from as any).height / 2)
  await window.mouse.down()
  await window.waitForTimeout(300)
  await window.mouse.move((to as any).x + (to as any).width / 2, (to as any).y + (to as any).height / 2, { steps: 8 })
  await window.mouse.up()
  await window.waitForTimeout(600)
  const after = await titles()
  const settings = await window.evaluate(async () => (await (window as any).api.bootstrap()).settings)
  expect(after).not.toEqual(before)
  expect(settings.filterOrder.length).toBeGreaterThan(0)
  await window.evaluate(() => (window as any).api.updateSettings({ filterOrder: [] }))

  const image = await firstAsset(window, 'image', asset => asset.name.includes('tplv'))
  await window.evaluate(id => (window as any).api.setAnalysisLocks(id, { metadata: true, summary: true }), image.id)
  await openAsset(window, image)
  await expect(window.getByText('全部分析层已锁定')).toHaveCount(1)
  expect(await window.getByRole('button', { name: '重新分析' }).count()).toBe(0)
  await window.evaluate(id => (window as any).api.setAnalysisLocks(id, { metadata: false, summary: false }), image.id)
})

test('@model locks-check：全锁复用、元数据解锁触发分析', async ({ app, window }, testInfo) => {
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  const before = await analysis(window, video.id)
  const started = Date.now()
  await window.evaluate(id => (window as any).api.setAnalysisLocks(id, { structure: true, metadata: true, audio: true, summary: true }), video.id)
  await window.evaluate(id => (window as any).api.runAnalysis(id, true), video.id)
  let bundle: any = null
  while (Date.now() - started < 120_000) {
    await window.waitForTimeout(500)
    bundle = await analysis(window, video.id)
    if (bundle?.run && ['done', 'partial', 'failed'].includes(bundle.run.status)) break
  }
  expect(bundle?.run?.status).toBe('done')
  expect(bundle.shots.length).toBe(before.shots.length)
  expect(bundle.aiSummary).toBe(before.aiSummary)
  await shot(window, testInfo, 'locks-all.png')
})

test('@model structure-lock-check：锁分镜+抽帧时复用镜头结构', async ({ app, window }, testInfo) => {
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  const before = await analysis(window, video.id)
  const started = Date.now()
  await window.evaluate(id => (window as any).api.setAnalysisLocks(id, { structure: true, metadata: false, audio: true, summary: true }), video.id)
  await window.evaluate(id => (window as any).api.runAnalysis(id, true), video.id)
  let bundle: any = null
  while (Date.now() - started < 180_000) {
    await window.waitForTimeout(1000)
    bundle = await analysis(window, video.id)
    if (bundle?.run && ['done', 'partial', 'failed'].includes(bundle.run.status)) break
  }
  const frames = bundle.shots.filter((shot: any) => shot.frameRel).length
  expect(bundle?.run?.status).toBe('done')
  expect(bundle.shots.length).toBe(before.shots.length)
  expect(frames).toBeGreaterThan(0)
  expect(bundle.aiSummary).toBe(before.aiSummary)
  expect(bundle.audio.length).toBe(before.audio.length)
  await shot(window, testInfo, 'structure-lock.png')
})

test('layout-stable-check：分镜页各页签播放器宽度稳定且页面不横向溢出', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  await openAnalysis(window, video)
  for (const width of [1100, 1280, 1440, 1920, 2560, 3840]) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 1000), width)
    await window.waitForTimeout(300)
    const widths: number[] = []
    for (const label of ['分镜表', '声音', '抽帧', '技术信息']) {
      await window.locator('.sp-tabs span', { hasText: label }).click()
      await window.waitForTimeout(180)
      widths.push(await window.evaluate(() => Math.round(document.querySelector('.sp-player')!.getBoundingClientRect().width)))
    }
    const overflow = await window.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1)
    expect(overflow).toBeLessThanOrEqual(0)
  }
})