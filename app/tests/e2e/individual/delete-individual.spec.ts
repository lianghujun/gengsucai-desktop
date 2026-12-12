import { test, expect } from '../../fixtures/electron'
import { shot } from '../../support/demo'

test('@suite-individual 删除个体：确认后移除个体及其文件', async ({ app, window }, testInfo) => {
  const name = `删除个体-${Date.now()}`
  const record = await window.evaluate(n => (window as any).api.individualCreate({
    name: n, alias: '', entityType: 'person', description: '删除链路测试', traits: []
  }), name)
  try {
    await window.reload()
    await window.waitForLoadState('domcontentloaded')
    await window.waitForTimeout(1200)
    await window.click('.lib-cat:has-text("个体")')
    await window.waitForTimeout(500)
    const card = window.locator('.all-card', { hasText: name }).first()
    await expect(card).toBeVisible()
    await card.click()
    await window.waitForTimeout(400)
    await window.locator('.ind-detail-more').click()
    await window.locator('.ui-menu-item', { hasText: '删除个体' }).click()
    await expect(window.locator('.ind-confirm')).toHaveCount(1)
    await shot(window, testInfo, 'delete-individual-confirm.png')
    await window.locator('.ind-confirm .ind-btn.danger').click()
    await expect(window.locator('.ind-confirm')).toHaveCount(0)
    await expect.poll(async () => (await window.evaluate(id => (window as any).api.individualGet(id), record.id))).toBeNull()
    await expect(window.locator('.all-card', { hasText: name })).toHaveCount(0)
  } finally {
    await window.evaluate(id => (window as any).api.individualDelete(id), record.id).catch(() => {})
  }
})