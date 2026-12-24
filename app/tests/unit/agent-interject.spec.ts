import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'
import { AgentRuntime } from '../../src/main/agent/runtime'
import { DEFAULT_AGENT_SETTINGS } from '../../src/shared/agent'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

test('@suite-fast agent-interject：取消后保留中断的思维链', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-cancel-'))
  const previous = process.env.GENGSHIPIN_AGENT_FAKE
  process.env.GENGSHIPIN_AGENT_FAKE = '1'
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const settings: any = { agent: { ...DEFAULT_AGENT_SETTINGS, autonomy: 'full' }, taskWorkspace: { root: null, retentionDays: 7, quotaMb: 512, readDirs: [] } }
    const runtime = new AgentRuntime({
      getLibrary: () => ({ root, db: db!, name: '取消测试' }),
      getIndividuals: () => null,
      getSettings: () => settings,
      getCapabilities: () => null,
      getPlatforms: () => null,
      getTaskWorkspace: () => null,
      getSkillRoot: () => path.join(root, 'skills')
    })
    const running = runtime.run(0, { content: '慢测试：等待并取消' })
    await new Promise(resolve => setTimeout(resolve, 800))
    expect(runtime.cancel(0)).toBe(true)
    await expect(running).rejects.toThrow('已取消')
    const history = runtime.history(0)
    expect(history.turns[0].status).toBe('cancelled')
    const assistant = history.messages.find(message => message.role === 'assistant')
    expect(assistant?.interrupted).toBe(true)
    expect(assistant?.steps?.length).toBeGreaterThan(0)
  } finally {
    if (previous === undefined) delete process.env.GENGSHIPIN_AGENT_FAKE
    else process.env.GENGSHIPIN_AGENT_FAKE = previous
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast agent-interject：运行中可插话，后台活跃列表可查', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-interject-'))
  const previous = process.env.GENGSHIPIN_AGENT_FAKE
  process.env.GENGSHIPIN_AGENT_FAKE = '1'
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const settings: any = {
      agent: { ...DEFAULT_AGENT_SETTINGS, autonomy: 'full' },
      taskWorkspace: { root: null, retentionDays: 7, quotaMb: 512, readDirs: [] }
    }
    const runtime = new AgentRuntime({
      getLibrary: () => ({ root, db: db!, name: '插话测试' }),
      getIndividuals: () => null,
      getSettings: () => settings,
      getCapabilities: () => null,
      getPlatforms: () => null,
      getTaskWorkspace: () => null,
      getSkillRoot: () => path.join(root, 'skills')
    })
    const running = runtime.run(0, { content: '慢测试：请执行一个慢任务' })
    await new Promise(resolve => setTimeout(resolve, 800))
    expect(runtime.activeProjects().map(item => item.projectId)).toContain(0)
    expect(runtime.interject(0, { content: '插话测试：先做这一步' }).queued).toBe(true)
    const history = await running
    expect(history.messages.some(message => message.role === 'user' && message.content.includes('插话测试'))).toBe(true)
    expect(history.messages.some(message => message.role === 'assistant' && message.content)).toBe(true)
    expect(runtime.activeProjects()).toEqual([])
  } finally {
    if (previous === undefined) delete process.env.GENGSHIPIN_AGENT_FAKE
    else process.env.GENGSHIPIN_AGENT_FAKE = previous
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})