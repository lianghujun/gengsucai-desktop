import { test, expect } from '../../fixtures/electron'
import { shot } from '../../support/demo'

test('运行组件用圆点选择，不可用候选可展开且圆点冻结', async ({ window }, testInfo) => {
  await window.click('.rail-user .gear')
  await window.waitForTimeout(500)
  await window.click('.set-item:has-text("运行组件")')
  await window.waitForTimeout(800)

  const reveal = window.locator('.reveal').first()
  await expect(reveal).toContainText('展开不可用候选')
  await expect(window.locator('.comp .dot.frozen')).toHaveCount(0)

  await reveal.click()
  await expect(reveal).toContainText('收起不可用候选')
  await expect(window.locator('.comp .dot.frozen').first()).toBeVisible()
  const frozenCount = await window.locator('.comp .dot.frozen').count()
  expect(frozenCount).toBeGreaterThan(0)
  await shot(window, testInfo, 'runtime-unavailable-expanded.png')

  await reveal.click()
  await expect(window.locator('.comp .dot.frozen')).toHaveCount(0)
  await expect(window.locator('button:has-text("使用")')).toHaveCount(0)
})

test('ComfyUI 空闲释放默认 1 分钟并可修改', async ({ window }) => {
  await window.click('.rail-user .gear')
  await window.waitForTimeout(500)
  await window.click('.set-item:has-text("运行组件")')
  await window.waitForTimeout(800)
  const input = window.locator('.set-row', { hasText: '空闲释放' }).locator('input.param-num')
  await expect(input).toHaveValue('1')
  await input.fill('2')
  await input.press('Tab')
  await window.waitForTimeout(500)
  const boot = await window.evaluate(() => window.api.bootstrap())
  expect((boot as any).settings.comfyIdleMinutes).toBe(2)
})