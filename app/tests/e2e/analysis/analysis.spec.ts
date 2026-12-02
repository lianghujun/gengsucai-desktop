import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, shot } from '../../support/demo'
import {
  CORE_GROUPS, allAssets, analysis, detail, firstAsset, openAnalysis, openAsset, openSettings
} from '../../support/library'
import { MODEL_ENABLED } from '../../support/env'

async function runAndWait(window: any, id: number, timeout = 360_000): Promise<any> {
  const started = Date.now()
  await window.evaluate(assetId => (window as any).api.runAnalysis(assetId, true), id)
  let bundle: any = null
  while (Date.now() - started < timeout) {
    await window.waitForTimeout(1000)
    bundle = await analysis(window, id)
    if (bundle?.run && ['done', 'partial', 'failed'].includes(bundle.run.status)) break
  }
  return bundle
}

test('@model media-analysis-check：图片与文本分析产生标签和摘要', async ({ app, window }, testInfo) => {
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  await window.evaluate(() => (window as any).api.updateSettings({ autoAnalyze: false, quality: 'standard' }))
  const image = await firstAsset(window, 'image', asset => asset.name === 'court_red.png')
  const text = await firstAsset(window, 'text')
  const imageRun = await runAndWait(window, image.id)
  expect(['done', 'partial']).toContain(imageRun.run.status)
  const textRun = await runAndWait(window, text.id)
  expect(['done', 'partial']).toContain(textRun.run.status)

  await openAsset(window, image)
  expect(await window.locator('.facets .t').count()).toBeGreaterThan(0)
  await expect(window.locator('.ai-summary')).toHaveCount(1)
  await shot(window, testInfo, 'image-analysis.png')
})

test('@model cat-reanalyze-check：图片重新分析产生元数据与摘要', async ({ app, window }) => {
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  await window.evaluate(() => (window as any).api.updateSettings({ autoAnalyze: false, quality: 'standard' }))
  const image = await firstAsset(window, 'image', asset => asset.name.includes('tplv'))
  const bundle = await runAndWait(window, image.id)
  expect(['done', 'partial']).toContain(bundle.run.status)
  const record = await detail(window, image.id)
  expect(record.tags.length).toBeGreaterThan(0)
  await openAsset(window, image)
  expect(await window.locator('.facets .t').count()).toBeGreaterThan(0)
})

test('frame-click-check：点击帧开灯箱，拖动帧条不开灯箱', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  await openAsset(window, video)
  const strip = window.locator('.frame-strip')
  await expect(strip).toBeVisible()
  await strip.locator('img').first().click()
  await expect(window.locator('.lightbox-mask')).toHaveCount(1)
  await window.locator('.lb-close').click()
  await expect(window.locator('.lightbox-mask')).toHaveCount(0)

  const box = await strip.boundingBox()
  expect(box).toBeTruthy()
  await window.mouse.move((box as any).x + (box as any).width - 8, (box as any).y + 10)
  await window.mouse.down()
  await window.mouse.move((box as any).x + 20, (box as any).y + 10, { steps: 6 })
  await window.mouse.up()
  await window.waitForTimeout(300)
  await expect(window.locator('.lightbox-mask')).toHaveCount(0)
  expect(await strip.evaluate(element => element.scrollLeft)).toBeGreaterThan(0)
  await strip.locator('img').first().click()
  await expect(window.locator('.lightbox-mask')).toHaveCount(1)
})

test('summary-frame-check：摘要编辑、锁定只读与帧条拖动', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const image = await firstAsset(window, 'image', asset => asset.name.includes('tplv'))
  await openAsset(window, image)
  let record = await detail(window, image.id)
  const original = record.aiSummary || ''
  const wasLocked = !!record.aiSummaryLocked
  if (wasLocked) {
    await window.locator('.ai-head .lock-btn').click()
    await window.waitForTimeout(400)
  }
  await expect(window.locator('.summary-text')).toHaveCount(1)
  await window.locator('.summary-text').fill('摘要编辑测试')
  await window.locator('.ai-actions .mini.primary').click()
  await window.waitForTimeout(500)
  record = await detail(window, image.id)
  expect(record.aiSummary).toBe('摘要编辑测试')

  await window.locator('.ai-head .lock-btn').click()
  await window.waitForTimeout(400)
  record = await detail(window, image.id)
  expect(record.aiSummaryLocked).toBe(true)
  await expect(window.locator('.summary-text')).toHaveCount(0)
  await expect(window.locator('.ai-summary p')).toContainText('摘要编辑测试')

  await window.locator('.ai-head .lock-btn').click()
  await window.waitForTimeout(300)
  await window.locator('.summary-text').fill(original)
  await window.locator('.ai-actions .mini.primary').click()
  await window.waitForTimeout(400)
  if (wasLocked) await window.locator('.ai-head .lock-btn').click()
  await shot(window, testInfo, 'summary-single.png')

  const video = await firstAsset(window, 'video')
  await openAsset(window, video)
  const strip = window.locator('.frame-strip')
  const before = await strip.evaluate(element => element.scrollLeft)
  const box = await strip.boundingBox()
  expect(box).toBeTruthy()
  await window.mouse.move((box as any).x + (box as any).width - 8, (box as any).y + 10)
  await window.mouse.down()
  await window.mouse.move((box as any).x + 20, (box as any).y + 10, { steps: 6 })
  await window.mouse.up()
  await window.waitForTimeout(300)
  expect(await strip.evaluate(element => element.scrollLeft)).toBeGreaterThan(before)
  await expect(window.locator('.lightbox-mask')).toHaveCount(0)
})

test('multi-meta-check：字典多选标记与分镜多值编辑', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  await openSettings(window, '任务提示词')
  await window.locator('.set-item', { hasText: '任务提示词' }).first().click()
  await window.locator('.prompt-head .mini', { hasText: '查看内置提示词' }).first().click()
  await window.waitForSelector('.prompt-pre')
  const preview = await window.locator('.prompt-pre').first().innerText()
  expect(preview).toContain('机位-方位（可多选）')
  expect(preview).toContain('机位-高度（可多选）')
  expect(preview).toContain('机位-景别（可多选）')

  const video = await firstAsset(window, 'video')
  await openAnalysis(window, video)
  const trigger = window.locator('.sp-table tbody tr').first().locator('.multi-sel')
  await trigger.click()
  await expect(window.locator('.multi-pop')).toHaveCount(1)
  await window.locator('.multi-pop .popt:not(.on)').first().click()
  await window.locator('.multi-pop .popt:not(.on)').first().click()
  await window.keyboard.press('Escape')
  await window.waitForTimeout(400)
  const bundle = await analysis(window, video.id)
  expect((bundle.shots[0].semantic.camera_size || []).length).toBeGreaterThanOrEqual(2)
  await shot(window, testInfo, 'multi-size.png')
})

test('multi-pick-check：多选值与镜头语义同步增删', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  await openAnalysis(window, video)
  const trigger = window.locator('.sp-table tbody tr').first().locator('.multi-sel')
  await trigger.click()
  await window.locator('.multi-pop .popt', { hasText: '远景' }).click()
  await window.waitForTimeout(800)
  let bundle = await analysis(window, video.id)
  expect(bundle.shots[0].semantic.camera_size || []).toContain('远景')
  await window.locator('.multi-pop .popt', { hasText: '远景' }).click()
  await window.waitForTimeout(800)
  bundle = await analysis(window, video.id)
  expect(bundle.shots[0].semantic.camera_size || []).not.toContain('远景')
})

test('tag-source-check：人工与 AI 标签来源区分并同步筛选区', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const image = await firstAsset(window, 'image', asset => asset.name.includes('tplv'))
  await window.evaluate(id => (window as any).api.addTag(id, 'emotion', '紧张'), image.id)
  const record = await detail(window, image.id)
  expect(record.tags.filter((tag: any) => tag.source === 'manual').length).toBeGreaterThan(0)
  await openAsset(window, image)
  expect(await window.locator('.facets .t.manual').count()).toBeGreaterThan(0)
  const manualBefore = await window.locator('.facets .t.manual').count()
  await window.locator('.facets .t.manual .rm').first().click()
  await window.waitForTimeout(500)
  expect(await window.locator('.facets .t.manual').count()).toBeLessThan(manualBefore)
})

test('quality-check：视觉档位切换后扫描到对应模型', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  for (const quality of ['standard', 'fine', 'fast'] as const) {
    await window.evaluate(q => (window as any).api.updateSettings({ quality: q }), quality)
    const report = await window.evaluate(() => (window as any).api.scanComponents())
    expect(report.active.model).toBeTruthy()
  }
  await window.evaluate(() => (window as any).api.updateSettings({ quality: 'standard' }))
})

test('prompts-check：补充指令保存、预览合成与恢复默认', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  await openSettings(window, '任务提示词')
  await window.locator('.set-item', { hasText: '任务提示词' }).first().click()
  await window.waitForTimeout(500)
  await expect(window.locator('.prompt-card')).toHaveCount(4)
  await expect(window.locator('.prompt-input')).toHaveCount(4)
  await window.locator('.prompt-input').first().fill('测试补充：画面有人物时优先描述手部动作')
  await window.locator('.prompt-head-text').first().click()
  await window.waitForTimeout(600)
  let boot = await window.evaluate(() => (window as any).api.bootstrap())
  expect(boot.settings.promptExtras.frame).toBe('测试补充：画面有人物时优先描述手部动作')

  await window.locator('.prompt-head .mini', { hasText: '查看内置提示词' }).first().click()
  await window.waitForSelector('.prompt-pre')
  const preview = await window.locator('.prompt-pre').first().innerText()
  expect(preview).toContain('测试补充')
  expect(preview).toContain('字段与候选值：')
  await window.locator('.prompt-head .mini', { hasText: '恢复默认' }).first().click()
  await window.waitForTimeout(600)
  boot = await window.evaluate(() => (window as any).api.bootstrap())
  expect(boot.settings.promptExtras.frame).toBe('')
  expect(appErrors).toEqual([])
})

test('@model rules-check：置信阈值与必填组影响标签写入', async ({ app, window }, testInfo) => {
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  const image = await firstAsset(window, 'image', asset => asset.name.includes('tplv'))
  await window.evaluate(core => (window as any).api.updateSettings({
    autoAnalyze: false, quality: 'standard', requiredGroups: core, tagThreshold: 1.0
  }), CORE_GROUPS)
  await runAndWait(window, image.id)
  const first = await detail(window, image.id)
  await window.evaluate(core => (window as any).api.updateSettings({ tagThreshold: 0.6, requiredGroups: core }), CORE_GROUPS)
  await runAndWait(window, image.id)
  const second = await detail(window, image.id)
  expect(second.tags.length).toBeGreaterThanOrEqual(first.tags.length)

  await openSettings(window, '元数据规则')
  expect(await window.locator('.req-item').count()).toBeGreaterThanOrEqual(CORE_GROUPS.length)
  expect(await window.locator('.req-item input:checked').count()).toBe(CORE_GROUPS.length)
  expect(await window.locator('.th-range').inputValue()).toBe('0.6')
  await shot(window, testInfo, 'analysis-rules.png')
})

test('@model params-check：切镜参数限制镜头数并回显设置', async ({ app, window }, testInfo) => {
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  await window.evaluate(() => (window as any).api.updateSettings({ autoAnalyze: false, analysisOptions: { maxShots: 2 } }))
  await window.evaluate(id => (window as any).api.setAnalysisLocks(id, { metadata: true, audio: true, summary: true }), video.id)
  const bundle = await runAndWait(window, video.id, 600_000)
  expect(['done', 'partial']).toContain(bundle.run.status)
  expect(bundle.shots.length).toBeLessThanOrEqual(2)

  await openSettings(window, '切镜与抽帧')
  const values = await window.locator('.param-num').evaluateAll(elements => elements.map(element => (element as HTMLInputElement).value))
  expect(values.length).toBeGreaterThanOrEqual(6)
  expect(values[0]).toBe('2')
  await shot(window, testInfo, 'analysis-params.png')
  await window.evaluate(() => (window as any).api.updateSettings({ analysisOptions: { maxShots: 400, sceneThreshold: 0.3, minShotMs: 500, longShotMs: 12000, splitChunkMs: 8000, fallbackMs: 6000, frameWidth: 768 } }))
})

test('@model summary-only-check：只解锁摘要时保留镜头与声音', async ({ app, window }) => {
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'video')
  const before = await analysis(window, video.id)
  await window.evaluate(id => (window as any).api.setAnalysisLocks(id, { structure: true, metadata: true, audio: true, summary: false }), video.id)
  const after = await runAndWait(window, video.id, 300_000)
  expect(['done', 'partial']).toContain(after.run.status)
  expect(after.shots.length).toBe(before.shots.length)
  expect(after.audio.length).toBe(before.audio.length)
  expect(String(after.aiSummary || '').length).toBeGreaterThan(0)
})

test('@model infer-auto-check：自动内存策略与视觉分析联动', async ({ app, window }) => {
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  await openSettings(window, '运行组件')
  const auto = window.locator('.set-row', { hasText: '自动内存策略' }).locator('.switch input')
  await expect(auto).toBeChecked()
  await expect(window.locator('.set-row', { hasText: '自动内存策略' }).locator('.param-num')).toHaveCount(0)

  const image = await firstAsset(window, 'image', asset => asset.name.includes('tplv'))
  await window.evaluate(() => (window as any).api.updateSettings({ autoAnalyze: false }))
  const bundle = await runAndWait(window, image.id)
  expect(['done', 'partial']).toContain(bundle.run.status)
})