import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { ToolResult, ToolSpec } from './tools'
import { WORKSPACE_RUN_LIMITS } from './limits'

const SAFE_ENV = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramData', 'NUMBER_OF_PROCESSORS']
const DENY = /^(format|diskpart|mkfs|mkfs\.\w+|shutdown|bcdedit|vssadmin|reg|sc|net)$/i
const MAX_STDOUT = WORKSPACE_RUN_LIMITS.maxStdoutChars
const MAX_STDERR = WORKSPACE_RUN_LIMITS.maxStderrChars

function obj(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false }
}

function safeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of SAFE_ENV) {
    const value = process.env[key]
    if (typeof value === 'string') env[key] = value
  }
  return env
}

function checkArgv(command: string, args: string[]): void {
  if (!command || command.includes('\u0000') || command.includes('\n') || command.includes('\r')) throw new Error('命令无效')
  if (args.length > WORKSPACE_RUN_LIMITS.maxArgs || args.some(arg => arg.includes('\u0000') || arg.includes('\n') || arg.includes('\r'))) throw new Error('参数无效')
  if (DENY.test(path.basename(command).replace(/\.exe$/i, ''))) throw new Error('该命令在安全策略中被拒绝')
  for (const arg of args) {
    const token = arg.trim().replace(/^["']|["']$/g, '')
    if (DENY.test(token)) throw new Error(`参数「${token}」在安全策略中被拒绝`)
  }
}

function clip(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  return { text: text.slice(0, max) + '\n…（输出已截断）', truncated: true }
}

function runArgv(opts: {
  command: string
  args: string[]
  cwd: string
  timeoutMs: number
  signal: AbortSignal
}): Promise<{ code: number | null; stdout: string; stderr: string; truncated: boolean }> {
  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let truncated = false
    let settled = false
    const child = spawn(opts.command, opts.args, { cwd: opts.cwd, env: safeEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const kill = () => {
      try { child.kill() } catch {}
      if (process.platform === 'win32' && child.pid) {
        try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch {}
      }
    }
    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal.removeEventListener('abort', onAbort)
      resolve({ code, stdout, stderr, truncated })
    }
    const onAbort = () => { kill(); finish(null) }
    const timer = setTimeout(() => { kill(); finish(null) }, opts.timeoutMs)
    opts.signal.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', chunk => {
      stdout += String(chunk)
      if (stdout.length > MAX_STDOUT * 2) { stdout = stdout.slice(0, MAX_STDOUT * 2); truncated = true }
    })
    child.stderr?.on('data', chunk => {
      stderr += String(chunk)
      if (stderr.length > MAX_STDERR * 2) { stderr = stderr.slice(0, MAX_STDERR * 2); truncated = true }
    })
    child.on('error', error => { stderr += String(error?.message || error); finish(null) })
    child.on('close', code => finish(code))
  })
}

export const WORKSPACE_RUN_TOOL: ToolSpec = {
  name: 'workspace_run',
  description: '在当前会话工作区内直接执行一个程序（argv 形式，不经 shell）。cwd 限 in/out/tmp；每次询问和自动审批档会要求批准，完全访问档直接执行。适合跑 node/python/ffmpeg/自定义脚本。',
  permission: 'destructive',
  inputSchema: obj({
    command: { type: 'string', description: '可执行文件或命令名' },
    args: { type: 'array', items: { type: 'string' }, maxItems: WORKSPACE_RUN_LIMITS.maxArgs },
    cwdArea: { type: 'string', enum: ['in', 'out', 'tmp'] },
    timeoutMs: { type: 'integer', minimum: WORKSPACE_RUN_LIMITS.minTimeoutMs, maximum: WORKSPACE_RUN_LIMITS.maxTimeoutMs }
  }, ['command']),
  async run(ctx, args) {
    if (!ctx.taskWorkspace) throw new Error('工作区未就绪')
    const command = String(args.command || '').trim()
    const argv = Array.isArray(args.args) ? args.args.map((value: unknown) => String(value)) : []
    checkArgv(command, argv)
    const area = args.cwdArea === 'in' || args.cwdArea === 'tmp' ? String(args.cwdArea) : 'out'
    const handle = ctx.taskWorkspace.ensure(ctx.sessionId, ctx.projectId)
    const cwd = path.join(handle.dir, area)
    fs.mkdirSync(cwd, { recursive: true })
    const timeoutMs = Math.max(WORKSPACE_RUN_LIMITS.minTimeoutMs, Math.min(WORKSPACE_RUN_LIMITS.maxTimeoutMs, Number(args.timeoutMs) || WORKSPACE_RUN_LIMITS.defaultTimeoutMs))
    const auditId = ctx.db.recordCapabilityEvent({ projectId: ctx.projectId, turnId: ctx.turnId, capabilityId: 'workspace.run', permission: 'destructive', status: 'running' })
    try {
      const result = await runArgv({ command, args: argv, cwd, timeoutMs, signal: ctx.signal })
      const out = clip(result.stdout, MAX_STDOUT)
      const err = clip(result.stderr, MAX_STDERR)
      const truncated = result.truncated || out.truncated || err.truncated
      if (auditId) ctx.db.updateCapabilityEvent(auditId, result.code === 0 ? 'ok' : 'error', result.code === 0 ? null : `退出码 ${result.code}`)
      return {
        summary: `${path.basename(command)} 退出码 ${result.code ?? '超时/取消'}${out.text ? ' · ' + out.text.split('\n')[0].slice(0, WORKSPACE_RUN_LIMITS.summaryChars) : ''}`,
        data: {
          command,
          args: argv,
          cwd,
          exitCode: result.code,
          stdout: out.text,
          stderr: err.text,
          truncated
        },
        meta: { truncated }
      } as ToolResult
    } catch (error: any) {
      if (auditId) ctx.db.updateCapabilityEvent(auditId, 'error', String(error?.message || error).slice(0, WORKSPACE_RUN_LIMITS.auditErrorChars))
      throw error
    }
  }
}