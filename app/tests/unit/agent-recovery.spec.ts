import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'
import { AgentRuntime } from '../../src/main/agent/runtime'
import { AgentStore } from '../../src/main/agent/store'
import type { ProviderReply, ProviderRequest } from '../../src/main/agent/provider'
import { DEFAULT_AGENT_SETTINGS } from '../../src/shared/agent'
import { TURN_LIMITS } from '../../src/main/agent/limits'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

function setup(tag: string, chat: (req: ProviderRequest) => Promise<ProviderReply>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `gengshipin-${tag}-`))
  const db = new LibraryDB(root, dict)
  const settings: any = {
    agent: {
      ...DEFAULT_AGENT_SETTINGS,
      autonomy: 'full',
      activeModelId: 'unit-model',
      models: [{ id: 'unit-model', name: '单测模型', api: 'openai', baseUrl: 'http://unit.invalid', model: 'unit', keyCipher: null, contextWindow: 32000, maxOutputTokens: 2048, vision: false }]
    },
    taskWorkspace: { root: null, retentionDays: 7, quotaMb: 512, readDirs: [] }
  }
  const runtime = new AgentRuntime({
    getLibrary: () => ({ root, db, name: tag }),
    getWorkbench: () => ({ root, db, name: tag }),
    getIndividuals: () => null,
    getSettings: () => settings,
    getCapabilities: () => null,
    getPlatforms: () => null,
    getTaskWorkspace: () => null,
    getSkillRoot: () => path.join(root, 'skills'),
    chat,
    onEvent: () => {}
  })
  return {
    runtime,
    db,
    close() {
      try { db.db.close() } catch {}
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }
}

function reply(content: string, toolCalls: ProviderReply['toolCalls'] = []): ProviderReply {
  return { content, thinking: [], toolCalls, provider: 'openai', model: 'unit', usage: { input: 10, output: 5 } }
}

test('@suite-fast agent-recovery：失败后从最后一个成功工具继续，不重放已完成步骤', async () => {
  let calls = 0
  const ctx = setup('checkpoint', async req => {
    if (req.messages.some(item => item.role === 'system' && String(item.content).includes('上下文压缩器'))) return reply('摘要')
    calls += 1
    if (calls === 1) return reply('', [{ id: 'call-search', name: 'library_search', arguments: { keyword: '' } }])
    if (calls === 2) throw new Error('测试中断')
    return reply('断点继续完成')
  })
  try {
    await expect(ctx.runtime.run(0, { content: '先检索素材' })).rejects.toThrow('测试中断')
    const failed = ctx.runtime.history(0)
    expect(failed.resume?.turnId).toBeTruthy()
    expect(failed.turns.at(-1)?.status).toBe('failed')

    expect(ctx.runtime.resumeTurn(0, failed.sessionId, failed.resume!.turnId)).toBe(true)
    await expect.poll(() => ctx.runtime.history(0, failed.sessionId).turns.at(-1)?.status, { timeout: 5000 }).toBe('done')
    const done = ctx.runtime.history(0, failed.sessionId)
    expect(done.messages.at(-1)?.content).toContain('断点继续完成')
    expect(done.resume).toBeFalsy()
  } finally {
    ctx.close()
  }
})

test('@suite-fast agent-recovery：计划模式注入先计划再执行的系统约束', async () => {
  let system = ''
  const ctx = setup('plan-mode', async req => {
    if (req.messages.some(item => item.role === 'system' && String(item.content).includes('上下文压缩器'))) return reply('摘要')
    system = req.messages.filter(item => item.role === 'system').map(item => String(item.content)).join('\n')
    return reply('计划已执行')
  })
  try {
    await ctx.runtime.run(0, { content: '整理素材', planMode: true })
    expect(system).toContain('本回合为计划模式')
    expect(system).toContain('turn_schedule')
  } finally {
    ctx.close()
  }
})

test('@suite-fast agent-recovery：只读子 Agent 独立调查后把结论交回主回合', async () => {
  let calls = 0
  const ctx = setup('subagent', async req => {
    const system = req.messages.filter(item => item.role === 'system').map(item => String(item.content)).join('\n')
    if (system.includes('上下文压缩器')) return reply('摘要')
    calls += 1
    if (system.includes('你是只读子 Agent')) return reply('调查结论：素材里有 2 张图片')
    if (calls === 1) return reply('', [{ id: 'call-delegate', name: 'agent_delegate', arguments: { task: '调查素材数量' } }])
    return reply('已汇总：素材里有 2 张图片')
  })
  try {
    const history = await ctx.runtime.run(0, { content: '先调查再回答' })
    expect(history.messages.some(message => message.toolCalls?.some(call => call.name === 'agent_delegate' && String(call.summary || '').includes('2 张图片')))).toBe(true)
    expect(history.messages.at(-1)?.content).toContain('已汇总')
  } finally {
    ctx.close()
  }
})

test('@suite-fast agent-recovery：同轮只读工具并行执行并按调用顺序回填', async () => {
  let calls = 0
  const ctx = setup('parallel-read', async req => {
    if (req.messages.some(item => item.role === 'system' && String(item.content).includes('上下文压缩器'))) return reply('摘要')
    calls += 1
    if (calls === 1) {
      return reply('', [
        { id: 'call-a', name: 'library_search', arguments: { keyword: '甲' } },
        { id: 'call-b', name: 'individual_search', arguments: { keyword: '乙' } }
      ])
    }
    return reply('两项检索都已完成')
  })
  try {
    const history = await ctx.runtime.run(0, { content: '同时检索素材与个体' })
    const tools = history.messages.at(-1)?.toolCalls || []
    expect(tools.map(call => call.name)).toEqual(['library_search', 'individual_search'])
    expect(tools[0].result ?? tools[0].summary).toBeTruthy()
    expect(tools[1].result ?? tools[1].summary).toBeTruthy()
    expect(history.messages.at(-1)?.content).toContain('两项检索都已完成')
  } finally {
    ctx.close()
  }
})

test('@suite-fast agent-recovery：应用重启把运行中回合标为中断并保留断点', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-restart-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    let store = new AgentStore(db)
    const session = store.createSession(0, '中断恢复')
    const turn = store.createTurn(0, session.id, 'local', 'fake')
    store.append(turn, 'user', { content: '检索素材' })
    store.append(turn, 'tool_call', { id: 'call-1', name: 'library_search', args: {} })
    store.saveCheckpoint(turn, 0, session.id, '回合进行中', {
      version: 1,
      sessionId: session.id,
      goalId: null,
      messages: [{ role: 'user', content: '检索素材' }],
      failures: [],
      callCounts: [],
      pendingQuestion: null
    })
    expect(store.history(0, session.id).turns.at(-1)?.status).toBe('running')

    store = new AgentStore(db)
    const recovered = store.history(0, session.id)
    expect(recovered.turns.at(-1)?.status).toBe('failed')
    expect(recovered.resume?.turnId).toBe(turn)
    expect(recovered.messages.at(-1)?.interrupted).toBe(true)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast agent-recovery：提问超时暂停回合，回答后从断点恢复', async () => {
  const previous = process.env.GENGSHIPIN_QUESTION_TIMEOUT_MS
  process.env.GENGSHIPIN_QUESTION_TIMEOUT_MS = '220'
  let calls = 0
  const ctx = setup('question-resume', async req => {
    if (req.messages.some(item => item.role === 'system' && String(item.content).includes('上下文压缩器'))) return reply('摘要')
    calls += 1
    if (calls === 1) {
      return reply('', [{
        id: 'call-question',
        name: 'ask_user_question',
        arguments: { question: '选哪个方案？', options: [{ label: '方案A' }, { label: '方案B' }] }
      }])
    }
    return reply('已根据回答继续')
  })
  try {
    const paused = await ctx.runtime.run(0, { content: '需要我选择方案' })
    expect(paused.turns.at(-1)?.status).toBe('paused')
    expect(paused.resume?.question?.request.question).toBe('选哪个方案？')
    expect(ctx.runtime.answerQuestion(0, paused.resume!.question!.callId, { answer: '方案A', selected: ['方案A'], other: '' }, paused.sessionId)).toBe(true)
    await expect.poll(() => ctx.runtime.history(0, paused.sessionId).turns.at(-1)?.status, { timeout: 5000 }).toBe('done')
    const done = ctx.runtime.history(0, paused.sessionId)
    expect(done.messages.at(-1)?.content).toContain('已根据回答继续')
    expect(done.resume).toBeFalsy()
  } finally {
    if (previous === undefined) delete process.env.GENGSHIPIN_QUESTION_TIMEOUT_MS
    else process.env.GENGSHIPIN_QUESTION_TIMEOUT_MS = previous
    ctx.close()
  }
})

test('@suite-fast agent-recovery：长回合超过事件页后仍保留本轮用户消息', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-history-user-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const store = new AgentStore(db)
    const session = store.createSession(0, '长回合')
    const turnId = store.createTurn(0, session.id, 'openai', 'unit')
    store.append(turnId, 'user', { content: '长回合的原始请求', refs: [], attachments: [] })
    for (let index = 0; index < 205; index += 1) store.append(turnId, 'tool_result', { id: `call-${index}`, name: 'library_search', summary: '结果' })
    store.append(turnId, 'assistant', { content: '完成', thinking: [], toolCalls: [] })
    const history = store.history(0, session.id)
    expect(history.messages.some(message => message.role === 'user' && message.content === '长回合的原始请求')).toBe(true)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})


test('@suite-fast agent-recovery：目标模式在单轮步数上限后自动开始下一轮', async () => {
  const original = TURN_LIMITS.maxSteps
  ;(TURN_LIMITS as any).maxSteps = 3
  let calls = 0
  const ctx = setup('goal-step-continue', async req => {
    if (req.messages.some(item => item.role === 'system' && String(item.content).includes('上下文压缩器'))) return reply('摘要')
    calls += 1
    if (calls <= 3) return reply('', [{ id: `step-${calls}`, name: 'library_search', arguments: { keyword: '测试' } }])
    if (calls % 2 === 0) return reply('', [{ id: `step-${calls}`, name: 'project_update', arguments: { patch: { note: `推进 ${calls}` } } }])
    return reply('阶段完成')
  })
  try {
    const projectId = ctx.db.createAiProject({ name: '跨轮执行' })
    ctx.runtime.startGoal(projectId, { objective: '跨轮执行', maxTurns: 2, limitMs: 7200000, tokenBudget: 20000000 })
    await expect.poll(() => ctx.runtime.history(projectId).goal?.status, { timeout: 5000 }).toBe('paused')
    const history = ctx.runtime.history(projectId)
    expect(history.turns.length).toBeGreaterThanOrEqual(2)
    expect(history.goal?.turnsUsed).toBe(2)
  } finally {
    ;(TURN_LIMITS as any).maxSteps = original
    ctx.close()
  }
})

test('@suite-fast agent-recovery：项目写入后同参只读调用重新计数', async () => {
  let step = 0
  const ctx = setup('loop-reset', async req => {
    if (req.messages.some(item => item.role === 'system' && String(item.content).includes('上下文压缩器'))) return reply('摘要')
    step += 1
    if (step > 13) return reply('完成')
    if (step % 2 === 1) return reply('', [{ id: `read-${step}`, name: 'library_search', arguments: { keyword: '同参' } }])
    return reply('', [{ id: `write-${step}`, name: 'project_update', arguments: { patch: { name: `循环项目${step}` } } }])
  })
  const projectId = ctx.db.createAiProject({ name: '循环项目', assetIds: [] })
  try {
    const history = await ctx.runtime.run(projectId, { content: '循环测试' })
    expect(history.messages.at(-1)?.content).toContain('完成')
  } finally {
    ctx.close()
  }
})

test('@suite-fast agent-recovery：工具缺少必填参数时回明确报错', async () => {
  let calls = 0
  const ctx = setup('missing-required', async req => {
    if (req.messages.some(item => item.role === 'system' && String(item.content).includes('上下文压缩器'))) return reply('摘要')
    calls += 1
    if (calls === 1) return reply('', [{ id: 'bad-read', name: 'workspace_read', arguments: { file: 'in/剧本01.txt' } }])
    return reply('已按正确参数重试')
  })
  try {
    const history = await ctx.runtime.run(0, { content: '读文件' })
    expect(JSON.stringify(history.messages)).toContain('缺少必填参数：path')
    expect(history.messages.at(-1)?.content).toContain('已按正确参数重试')
  } finally {
    ctx.close()
  }
})

test('@suite-fast agent-recovery：同参调用之间夹着其他工具时不按循环中止', async () => {
  let step = 0
  const ctx = setup('loop-interleaved', async req => {
    if (req.messages.some(item => item.role === 'system' && String(item.content).includes('上下文压缩器'))) return reply('摘要')
    step += 1
    if (step > 13) return reply('完成')
    if (step % 2 === 1) return reply('', [{ id: `lint-${step}`, name: 'library_search', arguments: { keyword: '同一批' } }])
    return reply('', [{ id: `other-${step}`, name: 'individual_search', arguments: { keyword: `另一批${step}` } }])
  })
  try {
    const history = await ctx.runtime.run(0, { content: '校验与修补交替' })
    expect(history.messages.at(-1)?.content).toContain('完成')
  } finally {
    ctx.close()
  }
})

test('@suite-fast agent-recovery：没有任何写入时同参只读调用仍中止', async () => {
  let step = 0
  const ctx = setup('loop-stop', async req => {
    if (req.messages.some(item => item.role === 'system' && String(item.content).includes('上下文压缩器'))) return reply('摘要')
    step += 1
    return reply('', [{ id: `read-${step}`, name: 'library_search', arguments: { keyword: '卡住' } }])
  })
  try {
    await expect(ctx.runtime.run(0, { content: '重复测试' })).rejects.toThrow(/相同参数调用第 6 次/)
  } finally {
    ctx.close()
  }
})

test('@suite-fast agent-recovery：恢复回合不继承上一轮同参计数', async () => {
  let calls = 0
  const ctx = setup('resume-loop-counts', async req => {
    if (req.messages.some(item => item.role === 'system' && String(item.content).includes('上下文压缩器'))) return reply('摘要')
    calls += 1
    if (calls <= 5) return reply('', [{ id: `read-${calls}`, name: 'library_search', arguments: { keyword: '恢复' } }])
    if (calls === 6) throw new Error('测试中断')
    if (calls === 7) return reply('', [{ id: 'resume-read', name: 'library_search', arguments: { keyword: '恢复' } }])
    return reply('恢复完成')
  })
  try {
    await expect(ctx.runtime.run(0, { content: '先跑到中断' })).rejects.toThrow('测试中断')
    const failed = ctx.runtime.history(0)
    expect(failed.resume?.turnId).toBeTruthy()
    expect(ctx.runtime.resumeTurn(0, failed.sessionId, failed.resume!.turnId)).toBe(true)
    await expect.poll(() => ctx.runtime.history(0, failed.sessionId).turns.at(-1)?.status, { timeout: 5000 }).toBe('done')
    expect(ctx.runtime.history(0, failed.sessionId).messages.at(-1)?.content).toContain('恢复完成')
  } finally {
    ctx.close()
  }
})
