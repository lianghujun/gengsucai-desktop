import fs from 'node:fs'
import path from 'node:path'
import { unzipSync } from 'fflate'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, shot, stubOpenDialog } from '../../support/demo'
import { allAssets, analysis, detail, firstAsset, openAnalysis, openAsset, openSettings } from '../../support/library'
import { MODEL_ENABLED } from '../../support/env'
import { DEMO_ROOT } from '../../support/paths'

test('ui-check：启动后基础外壳与素材列表可用', async ({ app, window }) => {
  const visible = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())
  expect(visible).toBe(false)
  await openDemoLibrary(app, window)
  await expect(window.locator('.rail')).toHaveCount(1)
  await expect(window.locator('.settings')).toHaveCount(0)
  await expect(window.locator('.titlebar')).toBeVisible()
  await expect(window.locator('.search input')).toBeVisible()
  expect(await window.locator('.card').count()).toBeGreaterThan(0)
  await expect(window.locator('.dialog')).toHaveCount(0)
})

test('ui-feature-check：视频详情、分镜页签、灯箱与导出', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  await openAsset(window, video)
  await expect(window.locator('.analysis-card')).toHaveCount(1)
  expect(await window.locator('.frame-strip img').count()).toBeGreaterThan(0)
  await openAnalysis(window, video)
  expect(await window.locator('.sp-table tbody tr').count()).toBeGreaterThan(0)

  await window.locator('.sp-tabs span', { hasText: '声音' }).click()
  await window.locator('.sp-tabs span', { hasText: '抽帧' }).click()
  await window.waitForTimeout(500)
  expect(await window.locator('.sp-frames figure').count()).toBeGreaterThan(0)
  await window.locator('.sp-frames figure').first().click()
  await expect(window.locator('.lightbox-img')).toHaveCount(1)
  await window.locator('.lb-close').click()
  await window.locator('.sp-tabs span', { hasText: '摘要' }).click()
  await shot(window, testInfo, 'video-detail.png')

  const exportDir = testInfo.outputPath('exports')
  fs.mkdirSync(exportDir, { recursive: true })
  await app.evaluate(({ dialog }, dir) => {
    dialog.showSaveDialog = async (_w, options) => {
      const base = options && options.defaultPath ? String(options.defaultPath).split(/[\\/]/).pop() : 'export.zip'
      return { canceled: false, filePath: `${dir}\\${base}` }
    }
  }, exportDir)

  const zipPath = await window.evaluate(id => (window as any).api.exportAnalysis(id, 'zip'), video.id)
  expect(zipPath && fs.existsSync(zipPath)).toBe(true)
  const entries = unzipSync(new Uint8Array(fs.readFileSync(zipPath as string)))
  expect(Object.keys(entries)).toContain('shots.json')
  expect(Object.keys(entries)).toContain('screenplay.md')
  const json = JSON.parse(Buffer.from(entries['shots.json']).toString('utf8'))
  expect(json.shots.length).toBeGreaterThan(0)

  const markdown = await window.evaluate(id => (window as any).api.exportAnalysis(id, 'markdown'), video.id)
  expect(markdown && fs.existsSync(markdown)).toBe(true)

  const before = await analysis(window, video.id)
  const first = before.shots[0]
  await window.evaluate(async id => {
    const bundle = await (window as any).api.getAnalysis(id)
    await (window as any).api.updateShot(id, bundle.shots[0].id, { description: '人工修订-迁移', lock: ['description'] })
  }, video.id)
  const locked = await analysis(window, video.id)
  expect(locked.shots[0].lockedFields).toContain('description')
  await window.evaluate(async args => {
    const bundle = await (window as any).api.getAnalysis(args.id)
    await (window as any).api.updateShot(args.id, bundle.shots[0].id, { description: args.description, lock: [] })
  }, { id: video.id, description: first.description || '' })
})

test('ui-scroll-check：详情预览固定、内容区独立滚动', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const image = await firstAsset(window, 'image', asset => asset.name.includes('tplv'))
  await openAsset(window, image)
  await expect(window.locator('.quote-title')).toBeVisible()
  const before = await window.locator('.big-thumb').boundingBox()
  const beforeScroll = await window.evaluate(() => {
    const body = document.querySelector('.detail-body') as HTMLElement
    return { sh: body.scrollHeight, ch: body.clientHeight }
  })
  await window.getByText(/查看全部维度/).click()
  await window.waitForTimeout(500)
  const after = await window.locator('.big-thumb').boundingBox()
  const afterScroll = await window.evaluate(() => {
    const body = document.querySelector('.detail-body') as HTMLElement
    return { sh: body.scrollHeight, ch: body.clientHeight }
  })
  expect(Math.abs((before?.height || 0) - (after?.height || 0))).toBeLessThanOrEqual(12)
  expect(afterScroll.sh).toBeGreaterThanOrEqual(afterScroll.ch)
  expect(afterScroll.sh).toBeGreaterThanOrEqual(beforeScroll.sh)
})

test('storage-shell-check：运行组件页使用统一设置外壳', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  await openSettings(window, '运行组件')
  await expect(window.locator('.storage-shell')).toHaveCount(1)
  expect(await window.locator('.storage-shell .comp-list').count()).toBeGreaterThan(0)
  await expect(window.locator('.set-back')).toBeVisible()
  await shot(window, testInfo, 'storage-shell.png')
})

test('storage-ui-check：运行组件结构、状态与不可用候选展开', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  await openSettings(window, '运行组件')
  expect(await window.locator('.use-chip').count()).toBeGreaterThanOrEqual(3)
  expect(await window.locator('.dir-row').count()).toBeGreaterThanOrEqual(3)
  expect(await window.locator('.comp-list .comp').count()).toBeGreaterThan(0)
  expect(await window.locator('.state-pill.on').count()).toBeGreaterThan(0)
  await shot(window, testInfo, 'storage-clean.png')

  const reveals = window.locator('.reveal')
  expect(await reveals.count()).toBeGreaterThan(0)
  for (let index = 0; index < await reveals.count(); index++) await reveals.nth(index).click()
  await window.waitForTimeout(400)
  expect(await window.locator('.comp .dot.frozen').count()).toBeGreaterThan(0)
  await shot(window, testInfo, 'storage-expanded.png')
})

test('library-name-check：素材库显示名统一取库根目录名', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const status = await window.locator('.statusbar').innerText()
  const rail = await window.locator('.rail-foot').innerText()
  expect(status).not.toContain('SQLite')
  expect(rail).toContain('梗素材库')
  const json = JSON.parse(fs.readFileSync(path.join(DEMO_ROOT, '梗素材库', 'library.json'), 'utf8'))
  expect(json.name).toBe('梗素材库')
})

test('library-error-check：打开无效目录不切换库并给出提示', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const before = await window.evaluate(async () => (await (window as any).api.libraryInfo())?.path)
  await stubOpenDialog(app, testInfo.outputPath('not-a-library'))
  const result = await window.evaluate(() => (window as any).api.pickLibrary('open'))
  await window.waitForTimeout(600)
  const after = await window.evaluate(async () => (await (window as any).api.libraryInfo())?.path)
  expect(result).toBeFalsy()
  expect(after).toBe(before)
  const toast = await window.locator('.toast').first().textContent({ timeout: 3000 }).catch(() => '')
  expect(String(toast)).toMatch(/library\.db|素材库|文件夹/)
  await shot(window, testInfo, 'library-error.png')
})

test('list-badges-check：网格与列表视图的徽标归属', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  await window.locator('.seg span[title="列表视图"]').click()
  await window.waitForTimeout(700)
  expect(await window.locator('.list-badges').count()).toBeGreaterThan(0)
  expect(await window.locator('.list-badges .lb').count()).toBeGreaterThan(0)
  await shot(window, testInfo, 'list-badges.png')
  await window.locator('.seg span[title="网格视图"]').click()
  await window.waitForTimeout(500)
  expect(await window.locator('.card').count()).toBeGreaterThan(0)
})

test('button-state-check：详情操作按钮与分析状态一致', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  await openAsset(window, video)
  const state = await window.locator('.an-state').textContent()
  expect(String(state).trim().length).toBeGreaterThan(0)
  expect(await window.locator('.an-actions button').count()).toBeGreaterThan(0)
  expect(await window.locator('.lock-row').count()).toBeGreaterThan(0)

  const image = await firstAsset(window, 'image', asset => asset.name.includes('pic01'))
  await openAsset(window, image)
  await expect(window.locator('.quote-title')).toBeVisible()
  await expect(window.locator('.analysis-card')).toHaveCount(1)
})

test('@model import-progress-check：导入进度显示百分比与多资源计数', async ({ app, window, appErrors }, testInfo) => {
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  const demoImagePath = await demoAssetPath(window, 'image', asset => asset.name.includes('pic01'))
  const imports = [1, 2, 3].map(index => {
    const target = testInfo.outputPath(`import-${index}.png`)
    fs.writeFileSync(target, Buffer.concat([fs.readFileSync(demoImagePath), Buffer.alloc(8 * 1024 * 1024, index)]))
    return target
  })
  await app.evaluate(({ dialog }, payload) => {
    dialog.showOpenDialog = async (_w, options) => {
      if (options && String(options.title || '').includes('导入')) return { canceled: false, filePaths: payload.imports }
      return { canceled: false, filePaths: [payload.demo] }
    }
  }, { demo: DEMO_ROOT, imports })
  await window.evaluate(() => (window as any).api.updateSettings({ autoAnalyze: true }))

  await window.locator('.title-actions .btn', { hasText: '导入' }).click()
  await window.waitForSelector('.import-progress', { timeout: 15_000 })
  await window.locator('.import-progress').hover()
  const tip = await window.locator('.ip-tip').textContent()
  expect(String(tip)).toMatch(/%|资源\s+\d+\s*\/\s*\d+/)
  await window.waitForSelector('.import-progress', { state: 'detached', timeout: 120_000 })
  expect(appErrors).toEqual([])
})

async function demoAssetPath(window: any, kind?: 'image' | 'video', match?: (asset: any) => boolean): Promise<string> {
  const asset = await firstAsset(window, kind, match)
  const record = await detail(window, asset.id)
  expect(record.relPath).toBeTruthy()
  return path.join(DEMO_ROOT, '梗素材库', record.relPath)
}

test('@model auto-import-check：新库导入后自动分析并结束', async ({ app, window, appErrors }, testInfo) => {
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  const demoImagePath = await demoAssetPath(window, 'image', asset => asset.name.includes('pic01'))
  const image = testInfo.outputPath('auto.png')
  fs.writeFileSync(image, Buffer.concat([fs.readFileSync(demoImagePath), Buffer.from('unique-auto-import')]))
  await app.evaluate(({ dialog }, payload) => {
    dialog.showOpenDialog = async (_w, options) => {
      if (options && String(options.title || '').includes('导入')) return { canceled: false, filePaths: payload.imports }
      return { canceled: false, filePaths: [payload.demo] }
    }
  }, { demo: DEMO_ROOT, imports: [image] })
  await window.evaluate(() => (window as any).api.updateSettings({ autoAnalyze: true, quality: 'standard' }))
  await window.locator('.title-actions .btn', { hasText: '导入' }).click()
  await window.waitForFunction(() => document.querySelectorAll('.card').length > 0, null, { timeout: 60_000 })
  const id = await window.evaluate(async () => {
    const result = await (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 200 })
    return result.items.find((item: any) => item.name.includes('auto'))?.id ?? result.items[0].id
  })
  const started = Date.now()
  let bundle: any = null
  while (Date.now() - started < 360_000) {
    await window.waitForTimeout(2000)
    bundle = await analysis(window, id)
    if (bundle?.run && ['done', 'partial', 'failed'].includes(bundle.run.status)) break
  }
  expect(bundle?.run?.status).toBeTruthy()
  expect(['done', 'partial']).toContain(bundle.run.status)
  expect(appErrors).toEqual([])
})

