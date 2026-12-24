import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test as base, _electron } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { APP_ROOT, SETTINGS_FILE, BASELINE_SETTINGS } from '../support/paths'
import { restoreBaseline } from '../support/demo'

type Fixtures = {
  app: ElectronApplication
  window: Page
  appErrors: string[]
}

type Options = {
  freshSettings: boolean
  executablePath: string | undefined
  agentFake: boolean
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
  agentFake: [false, { option: true }],

  appErrors: async ({}, use) => {
    const errors: string[] = []
    await use(errors)
  },

  app: async ({ freshSettings, executablePath, agentFake, appErrors }, use) => {
    const auditRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-e2e-'))
    const auditUserData = path.join(auditRoot, 'appData', '梗视频')
    fs.mkdirSync(auditUserData, { recursive: true })
    if (!freshSettings && fs.existsSync(BASELINE_SETTINGS)) fs.copyFileSync(BASELINE_SETTINGS, path.join(auditUserData, 'settings.json'))
    const app = await _electron.launch({
      args: executablePath ? [] : ['.'],
      cwd: APP_ROOT,
      executablePath: executablePath || undefined,
      env: {
        ...(process.env as Record<string, string>),
        GENGSHIPIN_TEST_HIDDEN: '1',
        GENGSHIPIN_VISUAL_AUDIT_ROOT: auditRoot,
        GENGSHIPIN_AGENT_FAKE: agentFake ? '1' : '0',
        E2E_AGENT_FAKE: agentFake ? '1' : '0'
      }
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
    try { fs.rmSync(auditRoot, { recursive: true, force: true }) } catch {}
  },

  window: async ({ app }, use) => {
    const window = await app.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await window.waitForTimeout(1400)
    await use(window)
  }
})

export { expect } from '@playwright/test'