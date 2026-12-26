import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('@suite-library-ui library-categories-check：分类入口与每库个体', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  await window.locator('.gn-item[title="素材库"]').click()
  await expect(window.locator('.lib-tabs button')).toHaveCount(5)
  await expect(window.locator('.lib-tabs button', { hasText: '全部' })).toHaveClass(/on/)
  const storage = await window.evaluate(() => (window as any).api.individualStorage())
  expect(storage?.path || '').toContain('individuals')

  const name = `道具测试-${Date.now()}`
  const prop = await window.evaluate(n => (window as any).api.individualCreate({
    name: n, alias: '', kind: 'prop', description: '木质画架', traits: []
  }), name)
  try {
    await window.locator('.lib-tabs button', { hasText: '道具' }).click()
    await expect(window.locator('.all-card', { hasText: name })).toHaveCount(1)
    await window.locator('.lib-tabs button', { hasText: '个体' }).click()
    await expect(window.locator('.all-card', { hasText: name })).toHaveCount(0)
    await window.locator('.lib-tabs button', { hasText: '场景' }).click()
    await expect(window.locator('.lib-tabs button', { hasText: '场景' })).toHaveClass(/on/)
    await expect(window.locator('.all-card', { hasText: name })).toHaveCount(0)
  } finally {
    await window.evaluate(id => (window as any).api.individualDelete(id), prop.id).catch(() => {})
  }
})
