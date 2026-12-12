import { test, expect } from '@playwright/test'
import { integerDeviceZoom } from '../../src/main/display-scale'

test('display-scale：页面缩放映射到整数设备像素比', async () => {
  for (const scale of [1, 1.05, 1.15, 1.25, 1.5, 1.75, 2]) {
    const zoom = integerDeviceZoom(scale)
    expect(Math.abs(scale * zoom - Math.round(scale * zoom))).toBeLessThan(1e-9)
    expect([1, 2]).toContain(Math.round(scale * zoom))
  }
  expect(integerDeviceZoom(1)).toBe(1)
  expect(integerDeviceZoom(1.5)).toBeCloseTo(4 / 3, 8)
  expect(integerDeviceZoom(2)).toBe(1)
})
