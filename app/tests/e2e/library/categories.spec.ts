import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'
import { firstAsset } from '../../support/library'

test('@suite-library-ui library-categories-check：分类入口与每库个体', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  expect(await window.locator('.lib-cat').count()).toBeGreaterThanOrEqual(6)
  const storage = await window.evaluate(() => (window as any).api.individualStorage())
  expect(storage?.path || '').toContain('individuals')

  const name = `道具测试-${Date.now()}`
  const prop = await window.evaluate(n => (window as any).api.individualCreate({
    name: n, alias: '', entityType: 'prop', description: '木质画架', traits: []
  }), name)
  try {
    await window.locator('.lib-cat', { hasText: '道具' }).click()
    await window.waitForTimeout(400)
    await expect(window.locator('.all-grid')).toHaveCount(1)
    expect(await window.locator('.all-card', { hasText: name }).count()).toBe(1)
    await window.locator('.lib-cat', { hasText: '个体' }).click()
    await window.waitForTimeout(300)
    expect(await window.locator('.all-card', { hasText: name }).count()).toBe(0)
    await window.locator('.lib-cat', { hasText: '场景' }).click()
    await window.waitForTimeout(500)
    expect(await window.locator('.lib-current').textContent()).toContain('场景')
  } finally {
    await window.evaluate(id => (window as any).api.individualDelete(id), prop.id).catch(() => {})
  }
})
