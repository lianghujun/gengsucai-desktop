import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { spawn, execFile } from 'node:child_process'
import { app } from 'electron'
import type { DiscoveredSkill, SkillConfig } from '../../shared/types'

function idOf(dir: string): string {
  return 'skill-' + crypto.createHash('sha1').update(path.resolve(dir)).digest('hex').slice(0, 12)
}

const SKILL_META_BYTES = 64 * 1024
const SKILL_TEXT_BYTES = 512 * 1024
const SKILL_RESOURCE_BYTES = 1024 * 1024
const SKILL_MANIFEST_BYTES = 1024 * 1024
const SKILL_RESOURCE_LIST_MAX = 500
const SKILL_RESOURCE_DEPTH_MAX = 4
const SKILL_SCAN_LIMIT = 500

function readText(file: string, max = SKILL_META_BYTES): string {
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.alloc(max)
    const bytes = fs.readSync(fd, buf, 0, max, 0)
    return buf.slice(0, bytes).toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
}

function readFullText(file: string, max: number, label: string): string {
  const size = fs.statSync(file).size
  const limit = max >= 1024 * 1024 ? `${max / (1024 * 1024)}MB` : `${Math.ceil(max / 1024)}KB`
  const actual = `${Math.ceil(size / 1024)}KB`
  if (size > max) throw new Error(`${label}超过 ${limit}（当前 ${actual}）`)
  return fs.readFileSync(file, 'utf8')
}

function parseFrontmatter(text: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!match) return {}
  const result: Record<string, string> = {}
  let current = ''
  for (const raw of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(raw)
    if (pair) {
      current = pair[1]
      result[current] = pair[2].trim()
    } else if (current && /^\s+/.test(raw)) {
      result[current] = (result[current] ? result[current] + '\n' : '') + raw.trim()
    }
  }
  return result
}

export function skillFile(dir: string): string | null {
  for (const name of ['SKILL.md', 'skill.md', 'Skill.md']) {
    const file = path.join(dir, name)
    if (fs.existsSync(file)) return file
  }
  return null
}

export function parseSkill(dir: string, builtin = false): DiscoveredSkill | null {
  const file = skillFile(dir)
  if (!file) return null
  try {
    const text = readText(file, SKILL_META_BYTES)
    const meta = parseFrontmatter(text)
    const version = (meta.version || metadataValue(meta.metadata, 'version') || meta.metadata?.match(/"version"\s*:\s*"([^"]+)"/)?.[1] || null) as string | null
    const slug = (meta.name || path.basename(dir)).trim()
    const display = metadataValue(meta.metadata, 'displayName') || metadataValue(meta.metadata, 'title') || slug || path.basename(dir)
    return {
      id: idOf(dir),
      name: display.trim().slice(0, 120),
      slug,
      description: (meta.description || '').replace(/\s+/g, ' ').trim().slice(0, 500),
      version,
      dir: path.resolve(dir),
      sourcePath: path.resolve(file),
      hasScripts: fs.existsSync(path.join(dir, 'scripts')),
      builtin
    }
  } catch {
    return null
  }
}

function metadataValue(metadata: string | undefined, key: string): string {
  if (!metadata) return ''
  const match = new RegExp('^\\s*' + key + ':\\s*(.*)$', 'm').exec(metadata)
  return match ? match[1].trim().replace(/^["']|["']$/g, '') : ''
}

const SKILL_STANDARD_DIRS = ['inputs', 'outputs', 'scripts', 'prompts', 'references', 'assets']
const SKILL_DOC_EXTS: Record<string, RegExp> = {
  inputs: /\.(md|json)$/i,
  outputs: /\.(md|json)$/i,
  prompts: /\.md$/i,
  references: /\.md$/i
}

function skillSubdirIssues(dir: string, name: string): string[] {
  const root = path.join(dir, name)
  const entries = fs.readdirSync(root, { withFileTypes: true })
  const issues: string[] = []
  if (name === 'assets') return issues
  if (name === 'scripts') {
    const manifestFile = path.join(root, 'manifest.json')
    if (!fs.existsSync(manifestFile)) issues.push('scripts/ 缺少 manifest.json')
    for (const entry of entries) {
      if (entry.isDirectory()) issues.push(`scripts/ 不允许子目录：${entry.name}`)
      else if (entry.name !== 'manifest.json' && !/\.(c|m)?js$/i.test(entry.name)) issues.push(`scripts/ 存在非 Node 脚本文件：${entry.name}`)
    }
    if (fs.existsSync(manifestFile)) {
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
        const list = Array.isArray(manifest?.scripts) ? manifest.scripts : null
        if (!list) issues.push('scripts/manifest.json 缺少 scripts 数组')
        for (const [index, item] of (list || []).entries()) {
          const id = String(item?.id || `#${index + 1}`)
          for (const field of ['id', 'name', 'description', 'entry', 'input', 'output']) {
            if (!String(item?.[field] || '').trim()) issues.push(`脚本 ${id} 缺少 ${field}`)
          }
          const timeout = Number(item?.timeoutMs)
          if (!Number.isFinite(timeout) || timeout < 1000 || timeout > 300000) issues.push(`脚本 ${id} 的 timeoutMs 必须在 1000–300000 之间`)
          const entry = String(item?.entry || '')
          if (entry) {
            if (!entry.startsWith('scripts/')) issues.push(`脚本 ${id} 的 entry 必须以 scripts/ 开头`)
            const target = path.resolve(dir, entry)
            if (!inside(dir, target)) issues.push(`脚本 ${id} 的 entry 越出技能目录`)
            else if (!fs.existsSync(target) || !fs.statSync(target).isFile()) issues.push(`脚本 ${id} 的入口不存在：${entry}`)
            else if (!/\.(c|m)?js$/i.test(target)) issues.push(`脚本 ${id} 不是 Node 脚本：${entry}`)
          }
        }
      } catch {
        issues.push('scripts/manifest.json 不是有效 JSON')
      }
    }
    return issues
  }
  const pattern = SKILL_DOC_EXTS[name]
  if (!pattern) return issues
  for (const entry of entries) {
    if (entry.isDirectory()) issues.push(`${name}/ 不允许子目录：${entry.name}`)
    else if (!pattern.test(entry.name)) issues.push(`${name}/ 存在不符合约定的文件：${entry.name}`)
  }
  return issues
}

function skillTextFiles(dir: string, file: string): string[] {
  const files = [file]
  const walk = (target: string) => {
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(target, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(target, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'assets') continue
        walk(full)
      } else if (/\.(md|json|txt|(c|m)?js)$/i.test(entry.name)) files.push(full)
    }
  }
  walk(dir)
  return files
}

export function skillSpecIssues(dir: string): string[] {
  const file = skillFile(dir)
  if (!file) return ['缺少 SKILL.md']
  const text = fs.readFileSync(file, 'utf8')
  const meta = parseFrontmatter(text)
  const issues: string[] = []
  const slug = String(meta.name || '').trim()
  if (!slug) issues.push('缺少 name')
  else {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) issues.push(`name 必须是 kebab-case：${slug}`)
    if (slug !== path.basename(dir)) issues.push(`目录名 ${path.basename(dir)} 与 name ${slug} 不一致`)
  }
  if (!String(meta.description || '').trim()) issues.push('缺少 description')
  else if (String(meta.description).length > 1024) issues.push('description 超过 1024 字符')
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
  if (body.split(/\r?\n/).length > 500) issues.push('SKILL.md 正文超过 500 行')
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'SKILL.md') continue
    if (!entry.isDirectory() || !SKILL_STANDARD_DIRS.includes(entry.name)) {
      issues.push(`存在非标准顶层条目：${entry.name}`)
      continue
    }
    issues.push(...skillSubdirIssues(dir, entry.name))
  }
  if (slug && slug !== 'production-pipeline') {
    for (const target of skillTextFiles(dir, file)) {
      const content = fs.readFileSync(target, 'utf8')
      if (/制片流水线|视频制作流水线|production-pipeline/.test(content)) {
        issues.push(`子技能不得提及视频制作流水线：${path.relative(dir, target)}`)
      }
    }
  }
  return issues
}

export function defaultSkillDirs(): string[] {
  const home = os.homedir()
  const names = [
    '.qoder-cn/skills', '.qoder/skills', '.claude/skills', '.agents/skills', '.codex/skills',
    '.cursor/skills', '.kimi/skills', '.trae/skills', '.continue/skills', '.lingma/skills',
    '.lmstudio/skills', '.openclaw/skills', '.codebuddy/skills', '.dsh/skills', '.kiro/skills',
    '.mnemon/skills', '.ghcp-appmod/skills'
  ]
  const dirs = names.map(name => path.join(home, name)).filter(dir => fs.existsSync(dir))
  const candidates = [
    path.join(app.getPath('userData'), 'skills'),
    path.join(process.resourcesPath || '', 'skills'),
    path.join(app.getAppPath(), 'resources', 'skills'),
    path.join(process.cwd(), 'skills')
  ]
  for (const dir of candidates) if (fs.existsSync(dir)) dirs.push(dir)
  return [...new Set(dirs.map(dir => path.resolve(dir)))]
}

export function scanSkillDir(dir: string, builtin = false): DiscoveredSkill[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter(item => item.isDirectory() || item.isSymbolicLink())
      .slice(0, SKILL_SCAN_LIMIT)
      .map(item => parseSkill(path.join(dir, item.name), builtin))
      .filter((item): item is DiscoveredSkill => !!item)
  } catch {
    return []
  }
}

export function asSkillConfig(item: DiscoveredSkill, existing?: SkillConfig): SkillConfig {
  return {
    id: existing?.id || item.id,
    name: existing?.name || item.name,
    slug: existing?.slug || item.slug,
    description: existing?.description || item.description,
    version: existing?.version ?? item.version,
    dir: existing?.dir || item.dir,
    source: item.builtin ? 'builtin' : (existing?.source || 'scan'),
    enabled: existing?.enabled !== false,
    loaded: existing?.loaded === true,
    hasScripts: existing?.hasScripts ?? item.hasScripts,
    allowedTools: existing?.allowedTools || []
  }
}

export function readSkillText(config: SkillConfig): string {
  const file = skillFile(config.dir)
  if (!file) throw new Error('技能缺少 SKILL.md')
  return readFullText(file, SKILL_TEXT_BYTES, '技能说明')
}

export function readSkillResource(config: SkillConfig, relPath: string): string {
  const root = path.resolve(config.dir)
  const target = path.resolve(root, relPath)
  if (target !== root && !target.startsWith(root + path.sep)) throw new Error('技能路径越界')
  if (!fs.statSync(target).isFile()) throw new Error('技能资源不是文件')
  return readFullText(target, SKILL_RESOURCE_BYTES, '技能资源')
}

export function scanSkillResources(config: SkillConfig, max = SKILL_RESOURCE_LIST_MAX, maxDepth = SKILL_RESOURCE_DEPTH_MAX): { files: string[]; truncated: boolean } {
  const files: string[] = []
  let truncated = false
  const walk = (dir: string, prefix: string, depth: number) => {
    if (truncated) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    } catch {
      return
    }
    for (const item of entries) {
      if (item.name.startsWith('.')) continue
      const rel = path.join(prefix, item.name)
      if (item.isDirectory()) {
        if (depth >= maxDepth) {
          truncated = true
          return
        }
        walk(path.join(dir, item.name), rel, depth + 1)
      } else if (item.name !== 'SKILL.md') {
        if (files.length >= max) {
          truncated = true
          return
        }
        files.push(rel)
      }
      if (truncated) return
    }
  }
  walk(config.dir, '', 0)
  return { files, truncated }
}

export function listSkillResources(config: SkillConfig, max = SKILL_RESOURCE_LIST_MAX): string[] {
  return scanSkillResources(config, max).files
}

export interface SkillScriptView {
  id: string
  name: string
  description: string
  entry: string
  timeoutMs: number
  input?: string
  output?: string
}

export interface SkillScriptResult {
  stdout: string
  stderr: string
  code: number | null
  timedOut: boolean
}

export function skillScriptManifest(dir: string): SkillScriptView[] {
  const file = path.join(dir, 'scripts', 'manifest.json')
  if (!fs.existsSync(file)) return []
  try {
    const raw = JSON.parse(readFullText(file, SKILL_MANIFEST_BYTES, '技能脚本清单'))
    const list = Array.isArray(raw?.scripts) ? raw.scripts : []
    return list.map((item: any, index: number) => ({
      id: String(item?.id || 'script-' + (index + 1)).slice(0, 80),
      name: String(item?.name || item?.id || '脚本').slice(0, 120),
      description: String(item?.description || '').slice(0, 500),
      entry: String(item?.entry || '').slice(0, 500),
      timeoutMs: Math.max(1000, Math.min(300000, Number(item?.timeoutMs) || 60000)),
      ...(item?.input ? { input: String(item.input).slice(0, 800) } : {}),
      ...(item?.output ? { output: String(item.output).slice(0, 800) } : {})
    })).filter((item: SkillScriptView) => item.entry)
  } catch {
    return []
  }
}

function inside(root: string, file: string): boolean {
  const resolvedRoot = path.resolve(root)
  const resolved = path.resolve(file)
  return resolved === resolvedRoot || resolved.startsWith(resolvedRoot + path.sep)
}

function killTree(pid: number): void {
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {})
    return
  }
  try { process.kill(-pid, 'SIGKILL') } catch {}
}

export function runSkillScript(rootDir: string, script: SkillScriptView, args: unknown, signal?: AbortSignal, options?: { cwd?: string; env?: Record<string, string> }): Promise<SkillScriptResult> {
  const entry = path.resolve(rootDir, script.entry)
  if (!inside(rootDir, entry) || !fs.existsSync(entry)) return Promise.reject(new Error('技能脚本路径无效'))
  if (!/\.(c|m)?js$/i.test(entry)) return Promise.reject(new Error('目前只允许运行 Node 脚本（.js/.cjs/.mjs）'))
  const cwd = options?.cwd && fs.existsSync(options.cwd) ? path.resolve(options.cwd) : rootDir
  return new Promise((resolve, reject) => {
    const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1', SKILL_DIR: path.resolve(rootDir) }
    for (const key of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOME']) {
      const value = process.env[key]
      if (value) env[key] = value
    }
    for (const [key, value] of Object.entries(options?.env || {})) {
      if (value) env[key] = value
    }
    const child = spawn(process.execPath, [entry], {
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32'
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const append = (target: 'out' | 'err', chunk: Buffer) => {
      const text = chunk.toString('utf8')
      if (target === 'out') { if (stdout.length < 1024 * 1024) stdout += text }
      else if (stderr.length < 256 * 1024) stderr += text
    }
    child.stdout.on('data', chunk => append('out', chunk))
    child.stderr.on('data', chunk => append('err', chunk))
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      killTree(child.pid || 0)
      resolve({ stdout, stderr, code: null, timedOut: true })
    }, script.timeoutMs)
    const onAbort = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      killTree(child.pid || 0)
      resolve({ stdout, stderr, code: null, timedOut: false })
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.on('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(error)
    })
    child.on('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ stdout, stderr, code: typeof code === 'number' ? code : null, timedOut: false })
    })
    try {
      child.stdin.end(JSON.stringify(args ?? {}))
    } catch {
      try { child.stdin.end('{}') } catch {}
    }
  })
}
