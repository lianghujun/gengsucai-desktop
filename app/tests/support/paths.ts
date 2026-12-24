import path from 'node:path'

export const APP_ROOT = path.resolve(__dirname, '../..')
export const DEMO_ROOT = path.resolve(APP_ROOT, '../演示库')
export const SETTINGS_FILE = path.join(process.env.APPDATA || '', '梗视频', 'settings.json')
export const BASELINE_ROOT = path.join(APP_ROOT, 'tests', '.baseline')
export const BASELINE_DEMO = path.join(BASELINE_ROOT, 'demo')
export const BASELINE_SETTINGS = path.join(BASELINE_ROOT, 'settings.json')