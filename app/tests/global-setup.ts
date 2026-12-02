import fs from 'node:fs'
import { BASELINE_DEMO, BASELINE_ROOT, BASELINE_SETTINGS, DEMO_ROOT, SETTINGS_FILE } from './support/paths'
import { copyTree } from './support/files'

export default async function globalSetup(): Promise<void> {
  fs.rmSync(BASELINE_ROOT, { recursive: true, force: true })
  fs.mkdirSync(BASELINE_ROOT, { recursive: true })
  copyTree(DEMO_ROOT, BASELINE_DEMO)
  if (fs.existsSync(SETTINGS_FILE)) fs.copyFileSync(SETTINGS_FILE, BASELINE_SETTINGS)
}