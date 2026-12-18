import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'
import { createImageProject } from '../../support/project'

test('@suite-workspace-outline @workspace-ui assembly-ui-check：成片装配台序列、预览、入出点与时间线', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const { projectId } = await createImageProject(window, `成片装配-${Date.now()}`, 1)
  try {
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.locator('.ai-ow-shot').first().waitFor()
    await window.locator('.mini.icon-only[title^="成片工作台"]').click()

    await expect(window.locator('.asm')).toBeVisible()
    await expect(window.locator('.asm-row')).toHaveCount(await window.locator('.ai-ow-shot').count())
    await expect(window.locator('.asm-monitor')).toBeVisible()
    await expect(window.locator('.mix-workbench')).toBeVisible()
    await expect(window.locator('.mix-workbench .tbtn.play')).toBeVisible()
    await expect(window.locator('.asm-insp')).toBeVisible()
    await expect(window.locator('.asm-sec-head', { hasText: '选条' })).toBeVisible()
    await expect(window.locator('.asm-sec-head', { hasText: '入出点' })).toBeVisible()

    const before = await window.locator('.asm-row small').first().textContent()
    await expect(window.locator('.asm-btn.primary', { hasText: 'AI 审片剪辑' })).toBeVisible()

    await window.getByRole('button', { name: '审片', exact: true }).click()
    const review = window.locator('.asm-review')
    await expect(review).toBeVisible()
    await expect(review.locator('.asm-review-stats')).toContainText('阻断')
    const finding = review.locator('.asm-finding').first()
    await expect(finding).toBeVisible()
    await finding.locator('.asm-link-btn', { hasText: '豁免' }).click()
    await finding.locator('.asm-waive input').fill('测试：有意使用静帧定格')
    await finding.locator('.asm-link-btn', { hasText: '确认豁免' }).click()
    await expect(finding.locator('.asm-finding-state')).toHaveText('已豁免')
    await window.screenshot({ path: testInfo.outputPath('assembly-review.png') })
    await window.keyboard.press('Escape')
    await expect(review).toHaveCount(0)
    await expect(window.locator('.asm')).toBeVisible()

    await window.screenshot({ path: testInfo.outputPath('assembly-ui.png') })
    await window.locator('.asm-close').click()
    await expect(window.locator('.asm')).toHaveCount(0)
    await window.locator('.mini.icon-only[title^="成片工作台"]').click()
    await expect(window.locator('.asm-row small').first()).toHaveText(before || '')
    await window.locator('.asm-close').click()
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})
