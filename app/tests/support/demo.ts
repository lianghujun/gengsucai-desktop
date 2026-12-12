import fs from 'node:fs'
import path from 'node:path'
import type { ElectronApplication, Page, TestInfo } from '@playwright/test'
import { BASELINE_DEMO, DEMO_ROOT } from './paths'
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
    const demoLib = path.join(DEMO_ROOT, '梗素材库')
    const demoIndividuals = path.join(demoLib, 'individuals')
    const baselineIndividuals = path.join(BASELINE_DEMO, '梗素材库', 'individuals')
    if (fs.existsSync(demoIndividuals) && !fs.existsSync(baselineIndividuals)) {
      fs.rmSync(demoIndividuals, { recursive: true, force: true })
    }
    for (const side of ['library.db-wal', 'library.db-shm']) {
      fs.rmSync(path.join(demoLib, side), { force: true })
    }
    copyTree(BASELINE_DEMO, DEMO_ROOT)
  }
}