import fs from 'node:fs'
import path from 'node:path'
import { test } from '@playwright/test'
import type { AgentHistory } from '../../src/shared/agent'
import type { EvalContext, EvalSeed } from './types'
import { CASES } from './cases'
import { cleanup, createContext, createRuntime } from './support/fixture'
import { projectFiles, toolCalls, writeCalls } from './support/assertions'

// 默认评测不调用真实模型或平台：对话由用例脚本注入，图片、视频与语音均为本地夹具。
interface Result {
  id: string
  title: string
  stage: string
  status: 'passed' | 'failed'
  error?: string
  elapsedMs: number
  toolCalls: number
  writeCalls: number
  failedCalls: number
  projectFiles: number
}

const results: Result[] = []

function metrics(ctx: EvalContext, seed: EvalSeed, history: AgentHistory, elapsedMs: number): Omit<Result, 'status'> {
  const calls = toolCalls(history)
  return {
    id: ctx.id,
    title: CASES.find(item => item.id === ctx.id)?.title || ctx.id,
    stage: CASES.find(item => item.id === ctx.id)?.stage || '',
    elapsedMs,
    toolCalls: calls.length,
    writeCalls: writeCalls(history).length,
    failedCalls: calls.filter(call => call.error).length,
    projectFiles: projectFiles(ctx, seed.projectId).length
  }
}

for (const item of CASES) {
  test(`@suite-eval ${item.id}：${item.title}`, async ({}, testInfo) => {
    const started = Date.now()
    const ctx = createContext(item.id)
    let seed: EvalSeed | null = null
    let history: AgentHistory | null = null
    try {
      seed = await item.setup(ctx)
      const runtime = createRuntime(ctx, item.steps(seed, ctx), seed)
      history = await runtime.run(seed.projectId, { content: item.prompt })
      await item.assert(ctx, seed, history)
      results.push({ ...metrics(ctx, seed, history, Date.now() - started), status: 'passed' })
    } catch (error: any) {
      const partial: any = { ...(seed ? metrics(ctx, seed, history || { messages: [] } as any, Date.now() - started) : {
        id: item.id, title: item.title, stage: item.stage, elapsedMs: Date.now() - started,
        toolCalls: 0, writeCalls: 0, failedCalls: 0, projectFiles: 0
      }), status: 'failed', error: String(error?.message || error) }
      results.push(partial)
      if (history) await testInfo.attach(`${item.id}-history.json`, {
        body: Buffer.from(JSON.stringify(history, null, 2)), contentType: 'application/json'
      })
      throw error
    } finally {
      cleanup(ctx)
    }
  })
}

test.afterAll(() => {
  const dir = path.resolve(process.cwd(), 'tests', '.artifacts')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'eval-report.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    total: results.length,
    passed: results.filter(item => item.status === 'passed').length,
    failed: results.filter(item => item.status === 'failed').length,
    results
  }, null, 2))
  const lines = [
    '# 制片流水线 Agent 评测',
    '',
    `生成时间：${new Date().toISOString()}`,
    `通过：${results.filter(item => item.status === 'passed').length}/${results.length}`,
    '',
    '| 用例 | 阶段 | 结果 | 工具调用 | 写调用 | 失败调用 | 耗时 | 项目文件 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |'
  ]
  for (const item of results) {
    lines.push(`| ${item.id} | ${item.stage} | ${item.status === 'passed' ? '通过' : '失败'} | ${item.toolCalls} | ${item.writeCalls} | ${item.failedCalls} | ${item.elapsedMs}ms | ${item.projectFiles} |`)
  }
  fs.writeFileSync(path.join(dir, 'eval-report.md'), lines.join('\n'))
})