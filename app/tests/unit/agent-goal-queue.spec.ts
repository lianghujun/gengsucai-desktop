import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'
import { AgentRuntime } from '../../src/main/agent/runtime'
import { AgentStore } from '../../src/main/agent/store'
import { DEFAULT_AGENT_SETTINGS } from '../../src/shared/agent'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

function setup(tag: string, chat?: (req: any) => Promise<any>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `gengshipin-${tag}-`))
  const db = new LibraryDB(root, dict)
  const settings: any = { agent: { ...DEFAULT_AGENT_SETTINGS, autonomy: 'full' }, taskWorkspace: { root: null, retentionDays: 7, quotaMb: 512, readDirs: [] } }
  let onEvent: (projectId: number, event: any) => void = () => {}
  const runtime = new AgentRuntime({
    getLibrary: () => ({ root, db, name: tag }),
    getWorkbench: () => ({ root, db, name: tag }),
    getIndividuals: () => null,
    getSettings: () => settings,
    getCapabilities: () => null,
    getPlatforms: () => null,
    getTaskWorkspace: () => null,
    getSkillRoot: () => path.join(root, 'skills'),
    ...(chat ? { chat } : {}),
    onEvent: (projectId, event) => onEvent(projectId, event)
  })
  return {
    root,
    db,
    runtime,
    setListener(fn: (projectId: number, event: any) => void) { onEvent = fn },
    close() {
      try { db.db.close() } catch {}
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }
}

test('@suite-fast agent-goal-queue：插话先排队，本轮结束后自动应用', async () => {
  const previous = process.env.GENGSHIPIN_AGENT_FAKE
  process.env.GENGSHIPIN_AGENT_FAKE = '1'
  const ctx = setup('queue')
  try {
    const running = ctx.runtime.run(0, { content: '排队测试：先执行慢任务' })
    await new Promise(resolve => setTimeout(resolve, 120))
    ctx.runtime.queueAdd(0, null, { content: '排队插话：第二步做这个' })
    expect(ctx.runtime.queue(0).map(item => item.content)).toEqual(['排队插话：第二步做这个'])
    await running
    await expect.poll(() => ctx.runtime.history(0).turns.length, { timeout: 5000 }).toBe(2)
    const history = ctx.runtime.history(0)
    expect(history.messages.some(message => message.role === 'user' && message.content.includes('排队插话'))).toBe(true)
    expect(history.queue || []).toEqual([])
  } finally {
    if (previous === undefined) delete process.env.GENGSHIPIN_AGENT_FAKE
    else process.env.GENGSHIPIN_AGENT_FAKE = previous
    ctx.close()
  }
})

test('@suite-fast agent-goal-queue：队列项可以立即插话并移出队列', async () => {
  const previous = process.env.GENGSHIPIN_AGENT_FAKE
  process.env.GENGSHIPIN_AGENT_FAKE = '1'
  const ctx = setup('queue-send')
  try {
    const interjections: string[] = []
    ctx.setListener((_projectId, event) => {
      if (event?.type === 'interjection') interjections.push(String(event.content || ''))
    })
    const running = ctx.runtime.run(0, { content: '排队测试：先执行慢任务' })
    await new Promise(resolve => setTimeout(resolve, 120))
    ctx.runtime.queueAdd(0, null, { content: '队列第一条：先查素材' })
    ctx.runtime.queueAdd(0, null, { content: '队列第二条：再改镜头' })
    const first = ctx.runtime.queue(0)[0]
    const result = ctx.runtime.queueSend(0, null, first.id)
    expect(result.queued).toBe(true)
    expect(ctx.runtime.queue(0).map(item => item.content)).toEqual(['队列第二条：再改镜头'])
    expect(interjections).toContain('队列第一条：先查素材')
    await running
    await expect.poll(() => ctx.runtime.history(0).turns.length, { timeout: 5000 }).toBe(2)
    const history = ctx.runtime.history(0)
    expect(history.messages.some(message => message.role === 'user' && message.content.includes('队列第一条'))).toBe(true)
    expect(history.messages.some(message => message.role === 'user' && message.content.includes('队列第二条'))).toBe(true)
    expect(history.queue || []).toEqual([])
  } finally {
    if (previous === undefined) delete process.env.GENGSHIPIN_AGENT_FAKE
    else process.env.GENGSHIPIN_AGENT_FAKE = previous
    ctx.close()
  }
})

test('@suite-fast agent-goal-queue：目标模式按推进次数上限续跑并结束', async () => {
  const previous = process.env.GENGSHIPIN_AGENT_FAKE
  process.env.GENGSHIPIN_AGENT_FAKE = '1'
  let calls = 0
  const ctx = setup('goal', async () => {
    calls += 1
    await new Promise(resolve => setTimeout(resolve, 300))
    return calls % 2 === 1
      ? { content: '', thinking: [], toolCalls: [{ id: `goal-update-${calls}`, name: 'project_update', arguments: { patch: { note: `推进 ${calls}` } } }], provider: 'openai', model: 'unit', usage: null }
      : { content: '本轮推进完成。', thinking: [], toolCalls: [], provider: 'openai', model: 'unit', usage: null }
  })
  try {
    const projectId = ctx.db.createAiProject({ name: '目标测试' })
    const goal = ctx.runtime.startGoal(projectId, { objective: '目标补齐分镜', maxTurns: 2 })
    expect(goal.status).toBe('running')
    await expect.poll(() => ctx.runtime.activeProjects().length, { timeout: 3000 }).toBe(1)
    ctx.runtime.queueAdd(projectId, null, { content: '目标插话合并：第二步做这个' })
    await expect.poll(() => ctx.runtime.goal(projectId)?.turnsUsed, { timeout: 20000 }).toBe(2)
    const latest = ctx.runtime.goal(projectId)!
    expect(latest.status).toBe('paused')
    expect(String(latest.error || '')).toContain('推进上限')
    expect(latest.turnsUsed).toBe(2)
    const history = ctx.runtime.history(projectId)
    expect(history.turns.length).toBe(2)
    expect(history.messages.some(message => message.role === 'user' && message.content.includes('目标插话合并'))).toBe(true)
    expect(history.queue || []).toEqual([])
  } finally {
    if (previous === undefined) delete process.env.GENGSHIPIN_AGENT_FAKE
    else process.env.GENGSHIPIN_AGENT_FAKE = previous
    ctx.close()
  }
})

test('@suite-fast agent-goal-queue：目标可以取消', async () => {
  const previous = process.env.GENGSHIPIN_AGENT_FAKE
  process.env.GENGSHIPIN_AGENT_FAKE = '1'
  const ctx = setup('goal-cancel')
  try {
    ctx.runtime.startGoal(0, { objective: '慢测试：目标取消测试', maxTurns: 0 })
    await expect.poll(() => ctx.runtime.activeProjects().length, { timeout: 3000 }).toBe(1)
    ctx.runtime.cancelGoal(0)
    await expect.poll(() => ctx.runtime.goal(0)?.status, { timeout: 6000 }).toBe('cancelled')
    expect(ctx.runtime.activeProjects()).toEqual([])
  } finally {
    if (previous === undefined) delete process.env.GENGSHIPIN_AGENT_FAKE
    else process.env.GENGSHIPIN_AGENT_FAKE = previous
    ctx.close()
  }
})

test('@suite-fast agent-goal-queue：目标预算用尽后暂停并留下运行记录', async () => {
  const previous = process.env.GENGSHIPIN_AGENT_FAKE
  process.env.GENGSHIPIN_AGENT_FAKE = '1'
  const ctx = setup('goal-budget')
  try {
    ctx.runtime.startGoal(0, { objective: '目标预算测试', maxTurns: 5, limitMs: 0, tokenBudget: 1 })
    await expect.poll(() => ctx.runtime.goal(0)?.status, { timeout: 8000 }).toBe('paused')
    const goal = ctx.runtime.goal(0)!
    expect(goal.stopReason).toBe('token_budget')
    expect(goal.usedTokens).toBeGreaterThan(0)
    expect(goal.runs?.length).toBe(1)
    expect(goal.runs?.[0].status).toBe('completed')
    expect(goal.runs?.[0].tokens).toBeGreaterThan(0)
    expect(ctx.runtime.activeProjects()).toEqual([])
  } finally {
    if (previous === undefined) delete process.env.GENGSHIPIN_AGENT_FAKE
    else process.env.GENGSHIPIN_AGENT_FAKE = previous
    ctx.close()
  }
})

test('@suite-fast agent-goal-queue：有目标或后台任务的会话不可删，已删会话的后台结果不串到新会话', async () => {
  const ctx = setup('session-delete-guard')
  try {
    const sessionA = ctx.runtime.newSession(0).sessionId
    const sessionB = ctx.runtime.newSession(0).sessionId
    const store = new AgentStore(ctx.db)
    const goal = store.createGoal(0, sessionA, '测试目标', 1, 60000, 1000)
    expect(() => ctx.runtime.deleteSession(0, sessionA)).toThrow(/先取消目标/)
    store.updateGoal(goal.id, { status: 'cancelled', error: '已取消目标' })
    const next = ctx.runtime.deleteSession(0, sessionA)
    expect(next.sessionId).toBe(sessionB)
    ;(ctx.runtime as any).deliverBackground(0, sessionA, '图片生成', '已完成 out/a.jpg', null)
    await new Promise(resolve => setTimeout(resolve, 100))
    const history = ctx.runtime.history(0, sessionB)
    expect(history.turns).toHaveLength(0)
    expect(history.messages.some(message => String(message.content).includes('后台任务'))).toBe(false)
  } finally {
    ctx.close()
  }
})

test('@suite-fast agent-goal-queue：提问工具暂停回合并接收用户回答', async () => {
  const previous = process.env.GENGSHIPIN_AGENT_FAKE
  process.env.GENGSHIPIN_AGENT_FAKE = '1'
  const ctx = setup('question')
  let questionEvent: any = null
  ctx.setListener((_projectId, event) => {
    if (event?.type === 'question') questionEvent = event
  })
  try {
    const running = ctx.runtime.run(0, { content: '提问测试' })
    await expect.poll(() => questionEvent?.call?.id, { timeout: 3000 }).toBeTruthy()
    expect(questionEvent.call.question).toContain('存储边界')
    expect(questionEvent.call.options.length).toBe(2)
    expect(ctx.runtime.answerQuestion(0, questionEvent.call.id, { selected: ['独立存储'], other: '', answer: '独立存储' })).toBe(true)
    const history = await running
    expect(history.messages.some(message => message.role === 'assistant' && message.content.includes('收到你的选择'))).toBe(true)
  } finally {
    if (previous === undefined) delete process.env.GENGSHIPIN_AGENT_FAKE
    else process.env.GENGSHIPIN_AGENT_FAKE = previous
    ctx.close()
  }
})
