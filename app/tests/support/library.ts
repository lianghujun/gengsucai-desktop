import type { Page } from 'playwright'
import { expect } from '@playwright/test'

export type Asset = { id: number; name: string; kind: 'image' | 'video' | 'text'; [key: string]: any }

export const CORE_GROUPS = [
  'scene_space', 'scene_place', 'subject', 'action', 'emotion', 'camera_azimuth', 'camera_height',
  'camera_size', 'camera_motion', 'style', 'color_hue', 'color_tone', 'light_source', 'light_direction',
  'composition', 'era_scale', 'region', 'urban_rural', 'headcount', 'time_of_day', 'weather', 'narrative',
  'theme', 'authenticity'
]

export async function allAssets(window: Page): Promise<Asset[]> {
  const result = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 200 }))
  return result.items as Asset[]
}

export async function firstAsset(window: Page, kind?: Asset['kind'], match?: (asset: Asset) => boolean): Promise<Asset> {
  const asset = (await allAssets(window)).find(item => (!kind || item.kind === kind) && (!match || match(item)))
  expect(asset, `演示库缺少 ${kind || '素材'}`).toBeTruthy()
  return asset as Asset
}

export async function openAsset(window: Page, asset: Asset): Promise<void> {
  if (!(await window.locator('.search input').isVisible())) {
    await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForTimeout(500)
  }
  await window.locator('.search input').fill(asset.name)
  await window.waitForTimeout(700)
  const name = window.locator('.card .fname').first()
  if (await name.count()) await name.click()
  else await window.locator('.card').first().click({ position: { x: 8, y: 8 } })
  await window.waitForTimeout(1000)
}

export async function openAnalysis(window: Page, asset: Asset): Promise<void> {
  await openAsset(window, asset)
  await window.locator('.analysis-card .btn', { hasText: '查看分镜剧本' }).click()
  await window.waitForSelector('.screenplay')
  await window.waitForTimeout(500)
}

export async function detail(window: Page, id: number): Promise<any> {
  return window.evaluate(assetId => (window as any).api.detail(assetId), id)
}

export async function analysis(window: Page, id: number): Promise<any> {
  return window.evaluate(assetId => (window as any).api.getAnalysis(assetId), id)
}

export async function openSettings(window: Page, item: string): Promise<void> {
  await window.click('.rail-user .gear')
  await window.waitForSelector('.settings')
  await window.locator('.set-item', { hasText: item }).first().click()
  await window.waitForTimeout(600)
}