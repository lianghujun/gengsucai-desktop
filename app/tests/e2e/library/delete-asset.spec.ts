import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, shot } from '../../support/demo'
import { allAssets, detail, firstAsset, openAsset } from '../../support/library'
import { DEMO_ROOT } from '../../support/paths'

test('@suite-library-assets 删除素材：确认后移除记录、源文件与分析产物', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const image = await firstAsset(window, 'image', asset => asset.name.includes('pic01'))
  const record = await detail(window, image.id)
  const file = testInfo.outputPath(`删除测试-${Date.now()}.png`)
  fs.writeFileSync(file, Buffer.concat([fs.readFileSync(path.join(DEMO_ROOT, '梗视频库', record.relPath)), Buffer.from('delete-asset-test')]))
  const imported = await window.evaluate(p => (window as any).api.libraryImport({ target: 'scene', files: [p] }), file)
  expect(imported.imported).toBe(1)
  const assetId = imported.ids[0] as number

  await window.reload()
  await window.waitForLoadState('domcontentloaded')
  await window.waitForTimeout(1200)
  const created = (await allAssets(window)).find(asset => asset.id === assetId)
  expect(created).toBeTruthy()
  await openAsset(window, created as any)
  const before = await detail(window, assetId)
  const source = path.join(DEMO_ROOT, '梗视频库', before.relPath)
  expect(fs.existsSync(source)).toBe(true)

  await window.locator('.detail-head-actions .icon-btn[title="更多操作"]').click()
    await window.locator('.ui-menu-item', { hasText: '删除素材' }).click()
  await expect(window.locator('.dialog')).toHaveCount(1)
  await shot(window, testInfo, 'delete-asset-confirm.png')
  await window.locator('.dialog .btn', { hasText: '删除' }).click()
  await expect(window.locator('.dialog')).toHaveCount(0)
  await expect.poll(async () => (await allAssets(window)).some(asset => asset.id === assetId)).toBe(false)
  expect(fs.existsSync(source)).toBe(false)
})
