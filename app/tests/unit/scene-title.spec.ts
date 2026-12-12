import { test, expect } from '@playwright/test'
import { normalizeSceneTitle, hasSceneSuffix } from '../../src/main/asset-title'

test('scene-title-normalize：场景标题去掉季节与天气后缀', async () => {
  const cases: [string, string][] = [
    ['u=3239057376,652746566&fm=253&app=120&f=JPEG.jpg · 冬', 'u=3239057376,652746566&fm=253&app=120&f=JPEG.jpg'],
    ['import-3.png · 秋', 'import-3.png'],
    ['街头-雪天', '街头'],
    ['上海 · 雨夜', '上海'],
    ['场景（冬）', '场景'],
    ['场景 春季', '场景'],
    ['image.png·阴天', 'image.png'],
    ['场景归并-夏.png', '场景归并.png'],
    ['场景（冬）.png', '场景.png'],
    ['雨夜', '雨夜'],
    ['snow_grey.png', 'snow_grey.png']
  ]
  for (const [input, output] of cases) expect(normalizeSceneTitle(input)).toBe(output)
  expect(hasSceneSuffix('场景 · 夏')).toBe(true)
  expect(hasSceneSuffix('场景')).toBe(false)
})