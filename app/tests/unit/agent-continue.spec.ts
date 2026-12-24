import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'
import { AgentRuntime } from '../../src/main/agent/runtime'
import { DEFAULT_AGENT_SETTINGS } from '../../src/shared/agent'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

test('@suite-fast agent-continue：回合结束后的自动续跑会启动新回合', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-continue-'))
  const previous = process.env.GENGSHIPIN_AGENT_FAKE
  process.env.GENGSHIPIN_AGENT_FAKE = '1'
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const settings: any = { agent: { ...DEFAULT_AGENT_SETTINGS, autonomy: 'full' }, taskWorkspace: { root: null, retentionDays: 7, quotaMb: 512, readDirs: [] } }
    const runtime = new AgentRuntime({
      getLibrary: () => ({ root, db: db!, name: '续跑测试' }),
      getIndividuals: () => null,
      getSettings: () => settings,
      getCapabilities: () => null,
      getPlatforms: () => null,
      getTaskWorkspace: () => null,
      getSkillRoot: () => path.join(root, 'skills')
    })
    const first = await runtime.run(0, { content: '续跑测试：完成后继续下一步' })
    expect(first.messages.some(message => message.role === 'assistant')).toBe(true)
    await expect.poll(async () => {
      const history = runtime.history(0)
      return {
        turns: history.turns.length,
        continued: history.messages.some(message => message.role === 'user' && message.content.includes('【自动续跑】'))
      }
    }, { timeout: 5000 }).toMatchObject({ turns: 2, continued: true })
  } finally {
    if (previous === undefined) delete process.env.GENGSHIPIN_AGENT_FAKE
    else process.env.GENGSHIPIN_AGENT_FAKE = previous
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})