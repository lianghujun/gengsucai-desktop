import { test, expect } from '@playwright/test'
import { IMAGE_SHEET_LIMITS, layoutSheet, normalizeSheetViews } from '../../src/shared/image-sheet'

test('@suite-fast image-sheet：四视图默认顺序与等高联排布局', () => {
  expect(normalizeSheetViews(undefined)).toEqual(['head', 'front', 'side', 'back'])
  expect(normalizeSheetViews(['side', 'head', 'side'])).toEqual(['side', 'head'])
  expect(() => normalizeSheetViews(['top'])).toThrow('视图槽位')

  const layout = layoutSheet([
    { label: '头部特写', width: 1024, height: 1280 },
    { label: '正面', width: 832, height: 1472 },
    { label: '侧面', width: 832, height: 1472 },
    { label: '背面', width: 832, height: 1472 }
  ], 1080)
  expect(layout.parts.map(part => part.label)).toEqual(['头部特写', '正面', '侧面', '背面'])
  expect(layout.parts.map(part => part.width)).toEqual([864, 610, 610, 610])
  expect(layout.height).toBe(1080)
  expect(layout.width).toBe(864 + 610 * 3 + IMAGE_SHEET_LIMITS.gap * 3)
  expect(() => layoutSheet([
    { label: '正面', width: 832, height: 1472 },
    { label: '侧面', width: 832, height: 1472 },
    { label: '背面', width: 832, height: 1472 },
    { label: '第四面', width: 832, height: 1472 }
  ], 2048)).toThrow('超过 3840')

  const equal = layoutSheet([
    { label: '头部特写', width: 1024, height: 1280 },
    { label: '正面', width: 832, height: 1472 },
    { label: '侧面', width: 832, height: 1472 },
    { label: '背面', width: 832, height: 1472 }
  ], 1080, [1, 1, 1, 1])
  expect(equal.parts.map(part => part.width)).toEqual([674, 674, 674, 674])
  expect(() => layoutSheet([
    { label: '头部特写', width: 1024, height: 1280 },
    { label: '正面', width: 832, height: 1472 }
  ], 1080, [1])).toThrow('一致')
})