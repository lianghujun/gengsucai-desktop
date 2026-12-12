import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, shot, stubOpenDialog } from '../../support/demo'
import { detail, firstAsset } from '../../support/library'
import { DEMO_ROOT } from '../../support/paths'

async function makeImages(window: any, testInfo: any): Promise<string[]> {
  const image = await firstAsset(window, 'image', asset => asset.name.includes('pic01'))
  const record = await detail(window, image.id)
  const files: string[] = []
  for (const [index, name] of ['batch-a', 'batch-b'].entries()) {
    const dir = testInfo.outputPath(name)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${name}.png`)
    fs.writeFileSync(file, Buffer.concat([fs.readFileSync(path.join(DEMO_ROOT, '梗素材库', record.relPath)), Buffer.from(`batch-${index}`)]))
    files.push(file)
  }
  return files
}

test('@suite-individual 批量导入选择：两张图片先询问一个个体还是多个个体', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const files = await makeImages(window, testInfo)
  await stubOpenDialog(app, files)
  await window.locator('.module', { hasText: '素材库' }).click()
  await window.waitForTimeout(400)
  await window.click('.lib-cat:has-text("个体")')
  await window.waitForTimeout(400)
  await window.locator('.toolbar-right .lib-import').click()
  await expect(window.locator('.dialog')).toHaveCount(1)
  await expect(window.locator('.ui-dialog-desc')).toContainText('2 张图片')
  await expect(window.locator('.dialog .btn', { hasText: '合并为一个' })).toHaveCount(1)
  await expect(window.locator('.dialog .btn', { hasText: '每张各建一个' })).toHaveCount(1)
  await shot(window, testInfo, 'batch-import-choice.png')
  await window.locator('.dialog .btn', { hasText: '取消' }).click()
  await expect(window.locator('.dialog')).toHaveCount(0)
})

test('@suite-individual 批量导入选择：每张图片建立独立个体', async ({ app, window }, testInfo) => {
  test.setTimeout(180_000)
  await openDemoLibrary(app, window)
  const files = await makeImages(window, testInfo)
  await stubOpenDialog(app, files)
  await window.locator('.module', { hasText: '素材库' }).click()
  await window.waitForTimeout(400)
  await window.click('.lib-cat:has-text("个体")')
  await window.waitForTimeout(400)
  try {
    await window.locator('.toolbar-right .lib-import').click()
    await expect(window.locator('.dialog')).toHaveCount(1)
    await window.locator('.dialog .btn', { hasText: '每张各建一个' }).click()
    await expect.poll(async () => {
      const rows = await window.evaluate(() => window.api.individualsList())
      return rows.filter((row: any) => /^batch-[ab]$/.test(row.name)).length
    }, { timeout: 150_000 }).toBe(2)
    const names = await window.evaluate(() => window.api.individualsList().then((rows: any[]) => rows.map(row => row.name)))
    expect(names).toContain('batch-a')
    expect(names).toContain('batch-b')
    await expect(window.locator('.all-card', { hasText: 'batch-a' })).toHaveCount(1)
    await expect(window.locator('.all-card', { hasText: 'batch-b' })).toHaveCount(1)
    await shot(window, testInfo, 'batch-import-multiple.png')
  } finally {
    const ids = await window.evaluate(async () => {
      const rows = await window.api.individualsList()
      return rows.filter((row: any) => /^batch-[ab]$/.test(row.name)).map((row: any) => row.id)
    })
    for (const id of ids) await window.evaluate(individualId => window.api.individualDelete(individualId), id).catch(() => {})
  }
})