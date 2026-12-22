import { test, expect } from '@playwright/test'
import { AI_ASPECT_RATIOS, AI_RESOLUTION_OPTIONS, aiFrameSize, normalizeAiResolution } from '../../src/shared/ai'

test('@suite-fast ai-formats：画幅与分辨率分开度量', () => {
  expect(AI_ASPECT_RATIOS).toContain('21:9')
  expect(AI_ASPECT_RATIOS).toContain('3:2')
  expect(AI_ASPECT_RATIOS).toContain('2:3')
  expect(AI_ASPECT_RATIOS.length).toBe(8)
  expect(AI_RESOLUTION_OPTIONS.map(item => item.value)).toEqual(['720P', '1080P'])
  expect(normalizeAiResolution('2M')).toBe('1080P')
  expect(normalizeAiResolution('0.5M')).toBe('720P')
  expect(normalizeAiResolution('4K')).toBe('1080P')
  expect(normalizeAiResolution('1080p')).toBe('1080P')
  expect(aiFrameSize('9:16', '720P')).toEqual({ width: 720, height: 1280 })
  expect(aiFrameSize(undefined, '720P')).toEqual({ width: 1280, height: 720 })
  expect(aiFrameSize('16:9', '1080P')).toEqual({ width: 1920, height: 1080 })
  expect(aiFrameSize('21:9', '1080P')).toEqual({ width: 2520, height: 1080 })
})
