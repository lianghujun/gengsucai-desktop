import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '../../fixtures/electron'
import { shot } from '../../support/demo'
import { openSettings } from '../../support/library'

test('@suite-task-workspace 任务工作区设置页：字段、占用与清理全部二次确认', async ({ window, appErrors }, testInfo) => {
  await window.locator('.module', { hasText: '素材库' }).click()
  await expect(window.locator('.library-global-bar')).toBeVisible()
  await expect(window.locator('.rail-user')).toHaveCount(0)
  await openSettings(window, '任务工作区')
  await window.waitForTimeout(600)

  const labels = await window.$$eval('.set-panel .set-label', elements => elements.map(element => element.textContent?.trim() || ''))
  expect(labels.filter(Boolean)).toEqual(['根目录', '保留天数', '单工作区配额', '只读授权目录', '当前占用'])

  const pageText = await window.locator('.set-panel').innerText()
  expect(pageText).not.toContain('ws-')
  expect(pageText).not.toContain('sessionId')
  expect(pageText).not.toContain('完全访问')

  await window.locator('.set-panel .param-num').first().fill('14')
  await window.locator('.set-panel .param-num').first().dispatchEvent('change')
  await window.waitForTimeout(400)
  const settings = await window.evaluate(() => (window as any).api.bootstrap().then((boot: any) => boot.settings.taskWorkspace))
  expect(settings.retentionDays).toBe(14)

  const info = await window.evaluate(() => (window as any).api.taskWorkspaceInfo())
  const seeded = path.join(info.root, 'ws-20260101000000-abcdef')
  fs.mkdirSync(path.join(seeded, 'out'), { recursive: true })
  fs.writeFileSync(path.join(seeded, 'out', 'note.txt'), 'seed')
  fs.writeFileSync(path.join(seeded, 'manifest.json'), JSON.stringify({ id: 'ws-20260101000000-abcdef', sessionId: 'seed', projectId: 0, createdAt: new Date().toISOString(), lastActiveAt: new Date().toISOString() }))

  await window.click('.set-item:has-text("任务工作区")')
  await window.waitForTimeout(600)
  await expect(window.locator('.set-panel')).toContainText('1 个工作区')
  await shot(window, testInfo, 'settings-task-workspace.png')

  await window.getByRole('button', { name: '清理全部' }).click()
  await expect(window.locator('.cap-modal')).toHaveCount(1)
  await expect(window.locator('.cap-modal')).toContainText('素材库不受影响')
  await window.locator('.cap-modal').getByRole('button', { name: '取消' }).click()
  await expect(window.locator('.cap-modal')).toHaveCount(0)
  expect(fs.existsSync(seeded)).toBe(true)

  await window.getByRole('button', { name: '清理全部' }).click()
  await window.locator('.cap-modal').getByRole('button', { name: '清理全部' }).click()
  await window.waitForTimeout(600)
  expect(fs.existsSync(seeded)).toBe(false)
  await expect(window.locator('.set-panel')).toContainText('0 个工作区')

  await window.click('.set-item:has-text("外观")')
  await window.waitForTimeout(300)
  await window.locator('.th-opt', { hasText: '暗黑' }).first().click()
  await window.waitForTimeout(400)
  await window.click('.set-item:has-text("任务工作区")')
  await window.waitForTimeout(600)
  await shot(window, testInfo, 'settings-task-workspace-dark.png')
  await window.click('.set-item:has-text("外观")')
  await window.waitForTimeout(300)
  await window.locator('.th-opt', { hasText: '明亮' }).first().click()
  await window.waitForTimeout(300)
  await window.evaluate(() => (window as any).api.updateSettings({ taskWorkspace: { root: null, retentionDays: 7, quotaMb: 512, readDirs: [] } }))
  expect(appErrors).toEqual([])
})
