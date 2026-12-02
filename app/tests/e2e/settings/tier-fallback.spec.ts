import { test, expect } from '../../fixtures/electron'

test('缺失档位明确报告实际回退', async ({ window }) => {
  const base = await window.evaluate(() => (window as any).api.scanComponents())
  expect(base.tiers.asr).toBeTruthy()
  expect(base.tiers.vision).toBeTruthy()

  await window.evaluate(() => (window as any).api.updateSettings({ asrTier: 'fine', quality: 'fine' }))
  const changed = await window.evaluate(() => (window as any).api.scanComponents())

  expect(changed.tiers.asr.fallback).toBeTruthy()
  expect(String(changed.tiers.asr.effective || '').toLowerCase()).toContain('small')
  expect(changed.tiers.vision.fallback).toBeTruthy()
  expect(String(changed.tiers.vision.effective || '')).toMatch(/4b/i)
})