import { test, expect } from '../../fixtures/electron'
import { shot } from '../../support/demo'

test('四视图生成对话框显示 Qwen-Image 2.1 与默认尺寸', async ({ window, appErrors }, testInfo) => {
  const created = await window.evaluate(() => (window as any).api.individualCreate({
    name: '对话框测试个体',
    alias: '',
    entityType: 'person',
    description: '测试用人物',
    traits: []
  }))
  try {
    await window.reload()
    await window.waitForLoadState('domcontentloaded')
    await window.waitForTimeout(1400)
    await window.click('.module:has-text("个体库")')
    await window.waitForTimeout(1200)
    await window.locator('.ind-card', { hasText: '对话框测试个体' }).first().click()
    await window.waitForTimeout(800)
    await window.click('.ind-gen-open')
    await window.waitForFunction(
      () => (document.querySelector('.gen-body')?.textContent || '').includes('Qwen-Image 2.1'),
      null,
      { timeout: 45_000 }
    )
    const body = (await window.textContent('.gen-body')) || ''
    const sizes = await window.$$eval('.gen-size input', elements => elements.map(element => (element as HTMLInputElement).value))
    await shot(window, testInfo, 'generation-dialog.png')

    expect(body).toContain('Qwen-Image 2.1')
    expect(body).not.toContain('Z-Image')
    expect(sizes[0]).toBe('832')
    expect(sizes[1]).toBe('1472')
    expect(appErrors).toEqual([])
  } finally {
    await window.evaluate(id => (window as any).api.individualDelete(id), created.id).catch(() => {})
  }
})