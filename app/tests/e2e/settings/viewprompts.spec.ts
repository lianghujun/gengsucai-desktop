import { test, expect } from '../../fixtures/electron'
import { shot } from '../../support/demo'

test('主体库任务提示词与四视图生成页分离', async ({ window, appErrors }, testInfo) => {
  await window.click('.rail-user .gear')
  await window.waitForTimeout(500)

  await window.locator('.set-item:has-text("任务提示词")').nth(1).click()
  await window.waitForTimeout(600)
  const promptTextareas = await window.$$eval('.gen-prompts textarea', elements => elements.map(element => element.value.length))
  const directions = await window.locator('.gen-dir').allTextContents()
  await shot(window, testInfo, 'settings-viewprompts.png')
  expect(promptTextareas.length).toBe(8)
  expect(directions.filter(text => text === '正向')).toHaveLength(4)
  expect(directions.filter(text => text === '负向')).toHaveLength(4)
  expect(promptTextareas.every(length => length > 0)).toBe(true)
  const positive = window.locator('.gen-prompt-view').first().locator('textarea').first()
  await positive.fill('测试修改：保存验证')
  await positive.press('Tab')
  await window.waitForTimeout(600)
  const saved = await window.evaluate(() => window.api.bootstrap())
  expect((saved as any).settings.generationPrompts.head.positive).toBe('测试修改：保存验证')

  const front = window.locator('.gen-prompt-view').nth(1).locator('textarea').first()
  await front.fill('测试修改：正面保存验证')
  await front.press('Tab')
  await window.waitForTimeout(600)
  const savedTwo = await window.evaluate(() => window.api.bootstrap())
  expect((savedTwo as any).settings.generationPrompts.head.positive).toBe('测试修改：保存验证')
  expect((savedTwo as any).settings.generationPrompts.front.positive).toBe('测试修改：正面保存验证')

  await window.click('.set-item:has-text("四视图生成")')
  await window.waitForTimeout(600)
  const viewTextareas = await window.locator('.gen-prompts textarea').count()
  const navs = await window.$$eval('.set-item', elements => elements.map(element => element.textContent?.trim() || ''))
  await shot(window, testInfo, 'settings-views2.png')
  expect(viewTextareas).toBe(0)
  expect(navs).toContain('任务提示词')

  expect(appErrors).toEqual([])
})