import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'
import { AgentRuntime } from '../../src/main/agent/runtime'
import { AGENT_TRUNCATED_MESSAGE, DEFAULT_AGENT_SETTINGS } from '../../src/shared/agent'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

test('@suite-fast agent-truncation：输出达到上限时回合标记未完成并可重试', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-truncation-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const settings: any = { agent: { ...DEFAULT_AGENT_SETTINGS, autonomy: 'full' }, taskWorkspace: { root: null, retentionDays: 7, quotaMb: 512, readDirs: [] } }
    const events: Array<Record<string, unknown>> = []
    const runtime = new AgentRuntime({
      getLibrary: () => ({ root, db: db!, name: '截断测试' }),
      getIndividuals: () => null,
      getSettings: () => settings,
      getCapabilities: () => null,
      getPlatforms: () => null,
      getTaskWorkspace: () => null,
      getSkillRoot: () => path.join(root, 'skills'),
      onEvent: (_projectId, event) => events.push(event),
      chat: async () => ({ content: '正在继续前面的计划，', thinking: [], toolCalls: [], provider: 'openai', model: 'test-model', usage: null, finishReason: 'length' })
    })
    const history = await runtime.run(0, { content: '执行一个长任务' })
    const assistant = [...history.messages].reverse().find(message => message.role === 'assistant')
    expect(assistant?.truncated).toBe(true)
    expect(assistant?.content).toContain('正在继续前面的计划')
    expect(history.turns.at(-1)?.status).toBe('incomplete')
    expect(events.some(event => event.type === 'incomplete' && event.message === AGENT_TRUNCATED_MESSAGE)).toBe(true)
    expect(events.some(event => event.type === 'done')).toBe(false)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
