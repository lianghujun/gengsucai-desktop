import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'
import { AgentRuntime } from '../../src/main/agent/runtime'
import type { ProviderReply, ProviderRequest } from '../../src/main/agent/provider'
import { DEFAULT_AGENT_SETTINGS } from '../../src/shared/agent'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

function setup(tag: string, chat: (req: ProviderRequest) => Promise<ProviderReply>, agentPatch: Record<string, unknown> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `gengshipin-${tag}-`))
  const db = new LibraryDB(root, dict)
  const settings: any = {
    agent: {
      ...DEFAULT_AGENT_SETTINGS,
      autonomy: 'full',
      activeModelId: 'unit-model',
      models: [{ id: 'unit-model', name: '单测模型', api: 'openai', baseUrl: 'http://unit.invalid', model: 'unit', keyCipher: null, contextWindow: 32000, maxOutputTokens: 2048, vision: false }],
      ...agentPatch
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
    chat,
    onEvent: () => {}
  })
  return {
    runtime,
    close() {
      try { db.db.close() } catch {}
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }
}

function reply(content: string, toolCalls: ProviderReply['toolCalls'] = []): ProviderReply {
  return { content, thinking: [], toolCalls, provider: 'openai', model: 'unit', usage: { input: 10, output: 5 } }
}

function systemText(req: ProviderRequest): string {
  return req.messages.filter(item => item.role === 'system').map(item => String(item.content)).join('\n')
}

test('@suite-fast agent-subagent：多个只读子 Agent 可并行，且不能继续委派', async () => {
  let parentCalls = 0
  let subActive = 0
  let maxSubActive = 0
  const subTools = new Set<string>()
  const ctx = setup('subagent-parallel', async req => {
    const system = systemText(req)
    if (system.includes('上下文压缩器')) return reply('摘要')
    if (system.includes('你是只读子 Agent')) {
      for (const tool of req.tools) subTools.add(tool.name)
      subActive += 1
      maxSubActive = Math.max(maxSubActive, subActive)
      await new Promise(resolve => setTimeout(resolve, 80))
      subActive -= 1
      return reply('子结论')
    }
    parentCalls += 1
    if (parentCalls === 1) {
      return reply('', [
        { id: 'delegate-a', name: 'agent_delegate', arguments: { task: '调查 A' } },
        { id: 'delegate-b', name: 'agent_delegate', arguments: { task: '调查 B' } }
      ])
    }
    return reply('两项调查完成')
  })
  try {
    const history = await ctx.runtime.run(0, { content: '并行调查' })
    const calls = history.messages.at(-1)?.toolCalls || []
    expect(maxSubActive).toBe(2)
    expect(calls.filter(call => call.name === 'agent_delegate')).toHaveLength(2)
    expect(calls.every(call => !call.error)).toBe(true)
    expect(subTools.has('agent_delegate')).toBe(false)
    expect(history.messages.at(-1)?.content).toContain('两项调查完成')
  } finally {
    ctx.close()
  }
})

test('@suite-fast agent-subagent：每回合上限拒绝多余委派，并发上限让其余排队', async () => {
  let parentCalls = 0
  let subStarts = 0
  let subActive = 0
  let maxSubActive = 0
  const ctx = setup('subagent-cap', async req => {
    const system = systemText(req)
    if (system.includes('上下文压缩器')) return reply('摘要')
    if (system.includes('你是只读子 Agent')) {
      subStarts += 1
      subActive += 1
      maxSubActive = Math.max(maxSubActive, subActive)
      await new Promise(resolve => setTimeout(resolve, 40))
      subActive -= 1
      return reply('子结论')
    }
    parentCalls += 1
    if (parentCalls === 1) {
      return reply('', [
        { id: 'delegate-1', name: 'agent_delegate', arguments: { task: '调查 1' } },
        { id: 'delegate-2', name: 'agent_delegate', arguments: { task: '调查 2' } },
        { id: 'delegate-3', name: 'agent_delegate', arguments: { task: '调查 3' } },
        { id: 'delegate-4', name: 'agent_delegate', arguments: { task: '调查 4' } },
        { id: 'delegate-5', name: 'agent_delegate', arguments: { task: '调查 5' } }
      ])
    }
    return reply('完成')
  }, { subagentMaxPerTurn: 2, subagentMaxConcurrent: 1 })
  try {
    const history = await ctx.runtime.run(0, { content: '并行调查三个任务' })
    const calls = history.messages.at(-1)?.toolCalls || []
    const failed = calls.filter(call => call.name === 'agent_delegate' && call.error)
    expect(subStarts).toBe(2)
    expect(maxSubActive).toBe(1)
    expect(failed).toHaveLength(3)
    expect(failed.every(call => String(call.error).includes('上限 2') && !String(call.error).includes('同类失败'))).toBe(true)
    expect(history.messages.at(-1)?.content).toContain('完成')
  } finally {
    ctx.close()
  }
})

test('@suite-fast agent-subagent：达到步数上限时返回明确的未完成结论', async () => {
  let parentCalls = 0
  let subCalls = 0
  const ctx = setup('subagent-step-limit', async req => {
    const system = systemText(req)
    if (system.includes('上下文压缩器')) return reply('摘要')
    if (system.includes('你是只读子 Agent')) {
      subCalls += 1
      return reply('', [{ id: `search-${subCalls}`, name: 'library_search', arguments: { keyword: '测试' } }])
    }
    parentCalls += 1
    if (parentCalls === 1) return reply('', [{ id: 'delegate', name: 'agent_delegate', arguments: { task: '一直调查' } }])
    return reply('收到未完成结论')
  })
  try {
    const history = await ctx.runtime.run(0, { content: '执行长调查' })
    const call = (history.messages.at(-1)?.toolCalls || []).find(item => item.name === 'agent_delegate')
    const data = (call?.result || {}) as { steps?: number; limitHit?: boolean }
    expect(subCalls).toBe(24)
    expect(data.limitHit).toBe(true)
    expect(data.steps).toBe(24)
    expect(String(call?.summary || '')).toContain('24 步上限')
  } finally {
    ctx.close()
  }
})