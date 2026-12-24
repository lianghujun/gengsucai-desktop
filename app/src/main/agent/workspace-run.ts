import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { ToolResult, ToolSpec } from './tools'
import { obj } from './tool-helpers'
import { WORKSPACE_RUN_LIMITS } from './limits'
import { resolveFfmpegPath } from '../components'

const SAFE_ENV = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramData', 'NUMBER_OF_PROCESSORS']
const DENY = /^(format|diskpart|mkfs|mkfs\.\w+|shutdown|bcdedit|vssadmin|reg|sc|net)$/i
const MAX_STDOUT = WORKSPACE_RUN_LIMITS.maxStdoutChars
const MAX_STDERR = WORKSPACE_RUN_LIMITS.maxStderrChars

function safeEnv(pathPrepend?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of SAFE_ENV) {
    const value = process.env[key]
    if (typeof value === 'string') env[key] = value
  }
  if (pathPrepend) {
    const keys = Object.keys(env).filter(key => key.toLowerCase() === 'path')
    const current = keys.length ? String(env[keys[0]] || '') : ''
    const next = current ? `${pathPrepend}${path.delimiter}${current}` : pathPrepend
    for (const key of keys) env[key] = next
    if (!keys.length) env.PATH = next
  }
  return env
}

function checkArgv(command: string, args: string[]): void {
  if (!command || command.includes('\u0000') || command.includes('\n') || command.includes('\r')) throw new Error('命令无效')
  if (args.length > WORKSPACE_RUN_LIMITS.maxArgs || args.some(arg => arg.includes('\u0000'))) throw new Error('参数无效')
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
  pathPrepend?: string
}): Promise<{ code: number | null; stdout: string; stderr: string; truncated: boolean }> {
  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let truncated = false
    let settled = false
    const child = spawn(opts.command, opts.args, { cwd: opts.cwd, env: safeEnv(opts.pathPrepend), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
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
  description: '在当前会话工作区内直接执行一个程序（按 command + args 数组传参，不经 shell；没有 argv 字段）。必填 command 写程序名，args 写字符串数组，不要把整条命令行写进 command。cwd 由 cwdArea 指定（默认 out），文件路径相对它、写 out/… 或传授权目录内的绝对路径；args 可含换行等多行文本（如 node -e 脚本）。已登记的 ffmpeg/ffprobe 所在目录会自动加入 PATH（可直接用 ffprobe 核对媒体）。每次询问和自动审批档会要求批准，完全访问档直接执行。适合跑 node/python/ffmpeg/自定义脚本。',
  permission: 'destructive',
  inputSchema: obj({
    command: { type: 'string', description: '可执行文件或命令名（必填，例如 node、ffprobe、cmd；不是 argv 数组）' },
    args: { type: 'array', items: { type: 'string' }, maxItems: WORKSPACE_RUN_LIMITS.maxArgs, description: '传给程序的参数数组（字符串数组，例如 ["-version"]）' },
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
    let ffmpegDir = ''
    try {
      const ffmpeg = await resolveFfmpegPath(ctx.settings)
      if (ffmpeg) ffmpegDir = path.dirname(ffmpeg)
    } catch {}
    const result = await runArgv({ command, args: argv, cwd, timeoutMs, signal: ctx.signal, pathPrepend: ffmpegDir || undefined })
    const out = clip(result.stdout, MAX_STDOUT)
    const err = clip(result.stderr, MAX_STDERR)
    const truncated = result.truncated || out.truncated || err.truncated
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
  }
}