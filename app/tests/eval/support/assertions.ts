import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { TOOLS } from '../../../src/main/agent/tools'
import type { AgentHistory, AgentToolCallView } from '../../../src/shared/agent'

export function toolCalls(history: AgentHistory): AgentToolCallView[] {
  return history.messages.flatMap(message => message.toolCalls || [])
}

export function callsOf(history: AgentHistory, name: string): AgentToolCallView[] {
  return toolCalls(history).filter(call => call.name === name)
}

export function writeCalls(history: AgentHistory): AgentToolCallView[] {
  const writeNames = new Set(TOOLS.filter(tool => tool.permission !== 'read').map(tool => tool.name))
  return toolCalls(history).filter(call => writeNames.has(call.name))
}

export function assertNoWrites(history: AgentHistory): void {
  const writes = writeCalls(history)
  assert.deepEqual(writes.map(call => call.name), [], `只读回合出现了写工具：${writes.map(call => call.name).join('、')}`)
}

export function scriptResult(history: AgentHistory, script: string): any {
  const call = callsOf(history, 'skill_run_script').find(item => String((item.args as any)?.script || '') === script)
  assert.ok(call, `没有运行脚本 ${script}`)
  assert.equal(call!.error, undefined, `脚本 ${script} 失败：${call!.error || ''}`)
  return call!.result
}

export function assertScriptOk(history: AgentHistory, script: string): any {
  const data = scriptResult(history, script)
  assert.equal(data?.code, 0, `脚本 ${script} 退出码不是 0：${JSON.stringify(data)}`)
  return data
}

export function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...filesUnder(abs))
    else out.push(abs)
  }
  return out
}

export function projectFiles(ctx: { root: string }, projectId: number): string[] {
  return filesUnder(path.join(ctx.root, 'ai-projects', String(projectId)))
}

export function lastAssistantText(history: AgentHistory): string {
  return [...history.messages].reverse().find(message => message.role === 'assistant')?.content || ''
}