import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'
import { AgentStore } from '../../src/main/agent/store'
import { AgentRuntime, providerInputTokens } from '../../src/main/agent/runtime'
import { DEFAULT_AGENT_SETTINGS } from '../../src/shared/agent'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

function setup(tag: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `gengshipin-${tag}-`))
  const db = new LibraryDB(root, dict)
  const settings: any = {
    agent: {
      ...DEFAULT_AGENT_SETTINGS,
      autonomy: 'full',
      activeModelId: 'fake-model',
      models: [{
        id: 'fake-model', name: '测试模型', api: 'openai', baseUrl: '', model: 'fake',
        keyCipher: null, contextWindow: 2048, maxOutputTokens: 4096, vision: false
      }]
    },
    taskWorkspace: { root: null, retentionDays: 7, quotaMb: 512, readDirs: [] }
  }
  const runtime = new AgentRuntime({
    getLibrary: () => ({ root, db, name: tag }),
    getIndividuals: () => null,
    getSettings: () => settings,
    getCapabilities: () => null,
    getPlatforms: () => null,
    getTaskWorkspace: () => null,
    getSkillRoot: () => path.join(root, 'skills'),
    onEvent: () => {}
  })
  return {
    root,
    db,
    runtime,
    close() {
      try { db.db.close() } catch {}
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }
}

test('@suite-fast agent-compaction：自动用模型重写抽取摘要', async () => {
  const previous = process.env.GENGSHIPIN_AGENT_FAKE
  process.env.GENGSHIPIN_AGENT_FAKE = '1'
  const ctx = setup('auto-compaction')
  try {
    for (let index = 0; index < 4; index += 1) {
      await ctx.runtime.run(0, { content: `第${index}轮：` + '测试内容。'.repeat(150) })
    }
    await expect.poll(() => ctx.runtime.history(0).summary || '', { timeout: 10000 }).toContain('模型摘要')
    const history = ctx.runtime.history(0)
    expect(history.compactions.length).toBeGreaterThan(0)
    const latest = history.compactions[history.compactions.length - 1]
    expect(latest.summary).toContain('模型摘要')
    expect(latest.model).toBe('fake-model')
    const ledger = new AgentStore(ctx.db).latestUsage(0, history.sessionId)
    expect(ledger?.systemTokens).toBeGreaterThan(0)
    expect(ledger?.toolTokens).toBeGreaterThan(0)
    expect(ledger?.steps).toBeGreaterThan(0)
  } finally {
    if (previous === undefined) delete process.env.GENGSHIPIN_AGENT_FAKE
    else process.env.GENGSHIPIN_AGENT_FAKE = previous
    ctx.close()
  }
})

test('@suite-fast agent-compaction：长会话压缩最新事件而不是最早事件', () => {
  const ctx = setup('latest-window')
  try {
    const store = new AgentStore(ctx.db)
    const session = store.createSession(0)
    const early = store.createTurn(0, session.id, 'fake', 'fake')
    for (let index = 0; index < 500; index += 1) store.append(early, 'tool_result', { id: `t${index}`, summary: '短结果' })
    const earlyMax = Number((ctx.db.db.prepare('SELECT MAX(id) AS id FROM ai_agent_events WHERE turn_id = ?').get(early) as any).id)
    const recent = store.createTurn(0, session.id, 'fake', 'fake')
    for (let index = 0; index < 40; index += 1) {
      store.append(recent, index % 2 ? 'assistant' : 'user', { content: '长会话内容。'.repeat(800) })
    }
    expect(store.compact(0, session.id, 4096, 0.65)).toBe(true)
    const row = store.summaryRow(0, session.id)
    expect(row?.toEventId || 0).toBeGreaterThan(earlyMax)
    expect((store.context(0, session.id, 4096).messages || []).length).toBeLessThan(40)
  } finally {
    ctx.close()
  }
})

test('@suite-fast agent-compaction：上下文用量统计不再截断到最近 200 条', () => {
  const ctx = setup('usage-all-events')
  try {
    const store = new AgentStore(ctx.db)
    const session = store.createSession(0)
    const turn = store.createTurn(0, session.id, 'fake', 'fake')
    for (let index = 0; index < 300; index += 1) {
      store.append(turn, index % 2 ? 'assistant' : 'user', { content: `第${index}条：` + '短句测试。'.repeat(20) })
    }
    expect(store.usage(0, session.id, 200000).usedTokens).toBeGreaterThan(24000)
    expect(store.context(0, session.id, 200000).messages.length).toBe(300)
  } finally {
    ctx.close()
  }
})

test('@suite-fast agent-compaction：基线与请求用量计入上下文，输出型用量不当成 prompt', () => {
  const ctx = setup('reserved-usage')
  try {
    const store = new AgentStore(ctx.db)
    const session = store.createSession(0)
    const turn = store.createTurn(0, session.id, 'fake', 'fake')
    for (let index = 0; index < 8; index += 1) {
      store.append(turn, index % 2 ? 'assistant' : 'user', { content: '测试内容。'.repeat(40) })
    }
    const plain = store.usage(0, session.id, 10000)
    const withReserved = store.usage(0, session.id, 10000, 6000)
    expect(withReserved.usedTokens - plain.usedTokens).toBe(6000)
    expect(store.compact(0, session.id, 10000, 0.65, false, 6000)).toBe(true)
    expect(providerInputTokens({ completion_tokens: 1300, total_tokens: 1300 })).toBe(0)
    expect(providerInputTokens({ prompt_tokens: 21000, completion_tokens: 900 })).toBe(21000)
  } finally {
    ctx.close()
  }
})

test('@suite-fast agent-compaction：每回合用量账本可写入、读取并按会话删除', () => {
  const ctx = setup('usage-ledger')
  try {
    const store = new AgentStore(ctx.db)
    const session = store.createSession(0)
    const turn = store.createTurn(0, session.id, 'fake', 'fake')
    store.append(turn, 'user', { content: '测试内容。'.repeat(20) })
    const parts = store.usageParts(0, session.id)
    store.saveUsage({
      turnId: turn, projectId: 0, sessionId: session.id,
      systemTokens: 1000, toolTokens: 300,
      summaryTokens: parts.summaryTokens, messageTokens: parts.messageTokens,
      usedTokens: 1300 + parts.summaryTokens + parts.messageTokens,
      peakTokens: 2000, providerInputTokens: null, providerOutputTokens: 50,
      budget: 10000, steps: 2, compacted: false, createdAt: new Date().toISOString()
    })
    expect(store.latestUsage(0, session.id)).toMatchObject({
      systemTokens: 1000, toolTokens: 300, steps: 2, compacted: false, providerOutputTokens: 50,
      usedTokens: 1300 + parts.summaryTokens + parts.messageTokens
    })
    store.deleteSession(0, session.id)
    expect(store.latestUsage(0, session.id)).toBeNull()
  } finally {
    ctx.close()
  }
})

test('@suite-fast agent-compaction：旧摘要结果不会覆盖更新的摘要', () => {
  const ctx = setup('summary-version')
  try {
    const store = new AgentStore(ctx.db)
    const session = store.createSession(0)
    const insert = ctx.db.db.prepare(`
      INSERT INTO ai_agent_summaries(project_id, session_id, from_event_id, to_event_id, level, summary, tokens, model, created_at)
      VALUES(0, ?, ?, ?, 1, ?, 10, 'local-extractive', ?)
    `)
    insert.run(session.id, 1, 2, '第一版抽取摘要内容', new Date().toISOString())
    const older = store.summaryRow(0, session.id)!
    insert.run(session.id, 3, 4, '第二版抽取摘要内容', new Date().toISOString())
    expect(store.updateSummaryVersioned(0, session.id, older.id, older.toEventId, '过期模型摘要', 'fake-model')).toBe(false)
    const latest = store.summaryRow(0, session.id)!
    expect(store.updateSummaryVersioned(0, session.id, latest.id, latest.toEventId, '最新模型摘要', 'fake-model')).toBe(true)
    expect(store.summaryRow(0, session.id)?.summary).toBe('最新模型摘要')
  } finally {
    ctx.close()
  }
})