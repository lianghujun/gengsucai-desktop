import fs from 'node:fs'
import { test as base, _electron } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { APP_ROOT, SETTINGS_FILE } from '../support/paths'
import { restoreBaseline } from '../support/demo'

type Fixtures = {
  app: ElectronApplication
  window: Page
  appErrors: string[]
}

type Options = {
  freshSettings: boolean
  executablePath: string | undefined
}

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function closeElectron(app: ElectronApplication, proc: ReturnType<ElectronApplication['process']>): Promise<void> {
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await delay(400)
  await Promise.race([app.close().catch(() => {}), delay(5000)])
  if (proc && proc.exitCode === null) {
    try { proc.kill() } catch {}
  }
  await delay(500)
}

async function restoreWithRetry(): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      restoreBaseline()
      return
    } catch {
      await delay(500)
    }
  }
  throw new Error('演示库或设置恢复失败：文件仍被占用')
}

export const test = base.extend<Fixtures & Options>({
  freshSettings: [false, { option: true }],
  executablePath: [undefined, { option: true }],

  appErrors: async ({}, use) => {
    const errors: string[] = []
    await use(errors)
  },

  app: async ({ freshSettings, executablePath, appErrors }, use) => {
    if (freshSettings) fs.rmSync(SETTINGS_FILE, { force: true })
    const app = await _electron.launch({
      args: executablePath ? [] : ['.'],
      cwd: APP_ROOT,
      executablePath: executablePath || undefined,
      env: { ...(process.env as Record<string, string>), GENGSucai_TEST_HIDDEN: '1' }
    })
    const proc = app.process()
    const attach = (page: Page) => {
      page.on('pageerror', error => appErrors.push(String(error)))
      page.on('console', message => {
        if (message.type() === 'error') appErrors.push(message.text())
      })
    }
    app.on('window', attach)
    attach(await app.firstWindow())

    await use(app)

    await closeElectron(app, proc)
    await restoreWithRetry()
  },

  window: async ({ app }, use) => {
    const window = await app.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await window.waitForTimeout(1400)
    await use(window)
  }
})

export { expect } from '@playwright/test'