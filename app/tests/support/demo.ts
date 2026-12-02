import fs from 'node:fs'
import path from 'node:path'
import type { ElectronApplication, Page, TestInfo } from '@playwright/test'
import { BASELINE_DEMO, BASELINE_SETTINGS, DEMO_ROOT, SETTINGS_FILE } from './paths'
import { copyTree } from './files'

export async function stubOpenDialog(app: ElectronApplication, filePaths: string | string[]): Promise<void> {
  await app.evaluate(async ({ dialog }, p) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: Array.isArray(p) ? p : [p] })
  }, filePaths)
}

export async function openDemoLibrary(app: ElectronApplication, page: Page): Promise<void> {
  await stubOpenDialog(app, pathToDemoLibrary())
  await page.evaluate(() => (window as any).api.pickLibrary('open'))
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(1200)
}

export function pathToDemoLibrary(): string {
  return path.join(DEMO_ROOT, '梗素材库')
}

export async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.screenshot({ path: testInfo.outputPath(name) })
}

export function restoreBaseline(): void {
  if (fs.existsSync(BASELINE_DEMO)) {
    copyTree(BASELINE_DEMO, DEMO_ROOT)
  }
  if (fs.existsSync(BASELINE_SETTINGS)) {
    fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true })
    fs.copyFileSync(BASELINE_SETTINGS, SETTINGS_FILE)
  } else {
    fs.rmSync(SETTINGS_FILE, { force: true })
  }
}