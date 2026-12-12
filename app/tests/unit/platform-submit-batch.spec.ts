import { test, expect } from '@playwright/test'
import { TOOLS } from '../../src/main/agent/tools'

function fakePlatforms(failPrompt = '') {
  const calls: Array<{ prompt: string }> = []
  let active = 0
  let peak = 0
  const submit = async (_platform: string, input: any) => {
    active += 1
    peak = Math.max(peak, active)
    try {
      await new Promise(resolve => setTimeout(resolve, 30))
      if (failPrompt && input.prompt.includes(failPrompt)) throw new Error('模拟平台失败')
      calls.push({ prompt: input.prompt })
      return { platform: 'bailian', taskId: `task-${calls.length}`, state: 'succeeded', urls: [], message: null, raw: {} }
    } finally {
      active -= 1
    }
  }
  return { calls, submit, peak: () => peak }
}

function context(platforms: any) {
  return { db: null, platforms, projectId: 0, sessionId: 'session-batch', turnId: 'turn-batch', settings: {}, refs: [], taskWorkspace: null } as any
}

test('@suite-fast platform-submit-batch：同一视图多角色一次提交并按并发上限执行', async () => {
  const platforms = fakePlatforms()
  const tool = TOOLS.find(item => item.name === 'platform_submit')!
  const batch = Array.from({ length: 6 }, (_, index) => ({
    label: `角色${index + 1} 正面`,
    prompt: `角色${index + 1} 正面`,
    referenceUrls: [`https://cdn.example.com/ref-${index + 1}.png`]
  }))
  const result = await tool.run(context(platforms), { platform: 'bailian', kind: 'image', aspectRatio: '9:16', batch })
  expect(platforms.calls).toHaveLength(6)
  expect(platforms.peak()).toBeGreaterThan(1)
  expect(platforms.peak()).toBeLessThanOrEqual(3)
  expect(result.summary).toContain('成功 6')
  expect(result.changed?.created).toHaveLength(6)
  expect((result.data as any).count).toBe(6)
})

test('@suite-fast platform-submit-batch：单个任务失败不拖垮整批', async () => {
  const platforms = fakePlatforms('第2个')
  const tool = TOOLS.find(item => item.name === 'platform_submit')!
  const batch = [
    { label: '第1个', prompt: '第1个 正面', referenceUrls: ['https://cdn.example.com/1.png'] },
    { label: '第2个', prompt: '第2个 正面', referenceUrls: ['https://cdn.example.com/2.png'] },
    { label: '第3个', prompt: '第3个 正面', referenceUrls: ['https://cdn.example.com/3.png'] }
  ]
  const result = await tool.run(context(platforms), { platform: 'bailian', kind: 'image', batch })
  expect(result.summary).toContain('成功 2')
  expect(result.summary).toContain('失败 1')
  expect(result.warnings?.[0]).toContain('第 2 个任务')
  expect(result.changed?.created).toHaveLength(2)
})
