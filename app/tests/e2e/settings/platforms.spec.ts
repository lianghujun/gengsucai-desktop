import { test, expect } from '../../fixtures/electron'
import { openSettings } from '../../support/library'

test('@suite-settings-platform platforms-check：平台接入页与 CLI/API 状态检测', async ({ window }) => {
  await window.evaluate(async () => {
    const boot = await (window as any).api.bootstrap()
    await (window as any).api.updateSettings({
      platforms: boot.settings.platforms.map((item: any) => item.id === 'kling'
        ? { ...item, enabled: true, mode: 'cli', cliCommand: 'node' }
        : item)
    })
  })
  await openSettings(window, '平台接入')
  await expect(window.locator('.platform-card')).toHaveCount(5)
  await expect(window.locator('.platform-card', { hasText: '百炼' })).toContainText('API')
  await expect(window.locator('.platform-card', { hasText: '可灵' })).toContainText('官方 CLI')
  const status = await window.evaluate(() => (window as any).api.platformsTest('kling'))
  expect(status.installed).toBe(true)
  expect(status.state).toBe('login-required')
  expect(String(status.detail).toLowerCase()).toContain('node')
})
