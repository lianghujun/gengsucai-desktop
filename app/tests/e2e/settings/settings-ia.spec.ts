import { test, expect } from '../../fixtures/electron'
import { shot } from '../../support/demo'

test('设置按业务四组展示，档位与模型入口可达', async ({ window, appErrors }, testInfo) => {
  await window.click('.rail-user .gear')
  await window.waitForTimeout(500)

  const groups = await window.$$eval('.set-group', elements => elements.map(element => element.textContent?.trim() || ''))
  expect(groups.join(' | ')).toContain('通用')
  expect(groups.join(' | ')).toContain('素材库')
  expect(groups.join(' | ')).toContain('主体库')
  expect(groups.join(' | ')).toContain('运行与模型')

  const nav = await window.$$eval('.set-item', elements => elements.map(element => element.textContent?.trim() || ''))
  expect(nav.length).toBeGreaterThan(10)

  await window.click('.set-item:has-text("识别模型")')
  await window.waitForTimeout(700)
  await shot(window, testInfo, 'settings-recognize.png')
  const tiers = await window.$$eval('.tier b', elements => elements.map(element => element.textContent?.trim() || ''))
  expect(tiers.some(text => text.includes('Qwen3-VL-4B'))).toBe(true)

  await window.click('.set-item:has-text("四视图生成")')
  await window.waitForTimeout(700)
  await shot(window, testInfo, 'settings-views.png')

  await window.click('.set-item:has-text("模型登记")')
  await window.waitForTimeout(700)
  await shot(window, testInfo, 'settings-registry.png')

  expect(appErrors).toEqual([])
})