import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { app } from 'electron'
import type { SettingsState, TaskWorkspaceInfo, TaskWorkspaceSettings } from '../shared/types'
import { WORKSPACE_SEARCH_LIMITS } from './agent/limits'
import { writeFileAtomic } from './atomic-write'

export type WorkspaceArea = 'in' | 'out' | 'tmp' | 'source'

export interface WorkspaceHandle {
  id: string
  dir: string
  sessionId: string
  projectId: number
}

export interface WorkspaceFileEntry {
  path: string
  bytes: number
  modifiedAt: string
}

export interface WorkspaceUsage {
  bytes: number
  files: number
}

export interface WorkspaceReadResult {
  path: string
  text: string
  bytes: number
  offset: number
  nextOffset: number
  eof: boolean
  truncated: boolean
}

export interface WorkspaceSearchMatch {
  path: string
  line: number
  column: number
  offset: number
  text: string
}

export interface WorkspaceSearchResult {
  matches: WorkspaceSearchMatch[]
  scope: string
  filesTotal: number
  filesScanned: number
  filesMatched: number
  skipped: number
  truncated: boolean
  stoppedByMaxResults: boolean
  maxResults: number
}

export interface WorkspaceSearchOptions {
  path?: string
  pattern: string
  regex?: boolean
  caseSensitive?: boolean
  maxResults?: number
  signal?: AbortSignal
  allowOutside?: boolean
}

interface WorkspaceManifest {
  id: string
  sessionId: string
  projectId: number
  createdAt: string
  lastActiveAt: string
}

const WRITE_AREAS: WorkspaceArea[] = ['in', 'out', 'tmp']
const MAX_FILES = 5000
const MAX_LIST = 500
const MAX_DEPTH = 6
const SOURCE_DEPTH = 2
const SOURCE_LIST = 200

function stamp(): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

function normalizeRel(rel: string): string[] {
  const raw = String(rel || '').trim().replace(/\\/g, '/')
  if (!raw) throw new Error('路径为空')
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) throw new Error('只接受相对路径')
  const segments = raw.split('/').filter(segment => segment && segment !== '.')
  if (!segments.length) throw new Error('路径为空')
  if (segments.some(segment => segment === '..')) throw new Error('路径越界')
  return segments
}

function walk(dir: string, prefix: string, depth: number, limit: number, out: WorkspaceFileEntry[]): void {
  if (out.length >= limit || depth > MAX_DEPTH) return
  let entries: fs.Dirent[]
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
  for (const entry of entries) {
    if (out.length >= limit) return
    const abs = path.join(dir, entry.name)
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      walk(abs, rel, depth + 1, limit, out)
      continue
    }
    if (!entry.isFile()) continue
    try {
      const stat = fs.statSync(abs)
      out.push({ path: rel, bytes: stat.size, modifiedAt: stat.mtime.toISOString() })
    } catch {}
  }
}

function measure(dir: string): WorkspaceUsage {
  const entries: WorkspaceFileEntry[] = []
  walk(dir, '', 0, Number.MAX_SAFE_INTEGER, entries)
  return { bytes: entries.reduce((sum, item) => sum + item.bytes, 0), files: entries.length }
}

function continuation(byte: number): boolean {
  return (byte & 0xc0) === 0x80
}

function utf8Start(buffer: Buffer, start: number): number {
  let at = start
  for (let guard = 0; at < buffer.length && guard < 4 && continuation(buffer[at]); guard += 1) at += 1
  return at
}

function utf8End(buffer: Buffer, length: number): number {
  let end = length
  let probe = end - 1
  while (probe >= 0 && continuation(buffer[probe])) probe -= 1
  if (probe < 0) return end
  const lead = buffer[probe]
  const needed = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1
  if (end - probe < needed) end = probe
  return end
}

function snippet(line: string, index: number, length: number): string {
  const start = Math.max(0, index - WORKSPACE_SEARCH_LIMITS.snippetBefore)
  const end = Math.min(line.length, index + length + WORKSPACE_SEARCH_LIMITS.snippetAfter)
  const text = line.slice(start, end).replace(/[\r\n\t]+/g, ' ').trim()
  return (start > 0 ? '…' : '') + text + (end < line.length ? '…' : '')
}

function searchMatcher(pattern: string, regex: boolean, caseSensitive: boolean): (line: string) => { index: number; length: number } | null {
  if (regex) {
    const expression = new RegExp(pattern, caseSensitive ? 'g' : 'gi')
    return line => {
      expression.lastIndex = 0
      const found = expression.exec(line)
      return found ? { index: found.index, length: found[0].length || 1 } : null
    }
  }
  const alternatives = pattern.split(/[|｜]/).map(part => part.trim()).filter(Boolean)
  if (alternatives.length > 1) {
    const needles = alternatives.map(part => (caseSensitive ? part : part.toLowerCase()))
    return line => {
      const hay = caseSensitive ? line : line.toLowerCase()
      let bestIndex = -1
      let bestLength = 0
      for (const needle of needles) {
        const index = hay.indexOf(needle)
        if (index >= 0 && (bestIndex < 0 || index < bestIndex)) {
          bestIndex = index
          bestLength = needle.length
        }
      }
      return bestIndex >= 0 ? { index: bestIndex, length: bestLength } : null
    }
  }
  const needle = caseSensitive ? pattern : pattern.toLowerCase()
  return line => {
    const index = (caseSensitive ? line : line.toLowerCase()).indexOf(needle)
    return index >= 0 ? { index, length: pattern.length } : null
  }
}

export class TaskWorkspaceManager {
  private index = new Map<string, string>()
  private indexRoot = ''

  constructor(private deps: { getSettings: () => SettingsState }) {}

  private settings(): TaskWorkspaceSettings {
    return this.deps.getSettings().taskWorkspace
  }

  defaultRoot(): string {
    return path.join(app.getPath('userData'), 'task-workspaces')
  }

  root(): string {
    const custom = this.settings().root
    return custom ? path.resolve(custom) : this.defaultRoot()
  }

  private load(): void {
    const root = this.root()
    if (this.indexRoot === root) return
    this.indexRoot = root
    this.index.clear()
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('ws-')) continue
      const manifest = this.readManifest(path.join(root, entry.name))
      if (manifest && !this.index.has(manifest.sessionId)) this.index.set(manifest.sessionId, manifest.id)
    }
  }

  /** 列出某项目的工作区，按最后活跃时间与 out 文件时间取新到旧。 */
  workspacesForProject(projectId: number): WorkspaceHandle[] {
    const root = this.root()
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { return [] }
    const found: { handle: WorkspaceHandle; score: number }[] = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('ws-')) continue
      const dir = path.join(root, entry.name)
      const manifest = this.readManifest(dir)
      if (!manifest || Number(manifest.projectId) !== Number(projectId)) continue
      let score = Date.parse(manifest.lastActiveAt) || 0
      for (const rel of ['out/reports/prompt-gate.json', 'out/production.json']) {
        try { score = Math.max(score, fs.statSync(path.join(dir, rel)).mtimeMs) } catch {}
      }
      found.push({ handle: { id: manifest.id, dir, sessionId: manifest.sessionId, projectId: manifest.projectId }, score })
    }
    found.sort((a, b) => b.score - a.score)
    return found.map(item => item.handle)
  }

  private readManifest(dir: string): WorkspaceManifest | null {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
      if (typeof raw?.id !== 'string' || typeof raw?.sessionId !== 'string') return null
      return {
        id: raw.id,
        sessionId: raw.sessionId,
        projectId: Number(raw.projectId) || 0,
        createdAt: String(raw.createdAt || new Date().toISOString()),
        lastActiveAt: String(raw.lastActiveAt || raw.createdAt || new Date().toISOString())
      }
    } catch {
      return null
    }
  }

  private writeManifest(dir: string, manifest: WorkspaceManifest): void {
    writeFileAtomic(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  }

  ensure(sessionId: string, projectId: number): WorkspaceHandle {
    const id0 = String(sessionId || '').trim()
    if (!id0) throw new Error('缺少会话标识')
    this.load()
    const root = this.root()
    fs.mkdirSync(root, { recursive: true })
    let id = this.index.get(id0)
    let dir = id ? path.join(root, id) : ''
    const existing = dir ? this.readManifest(dir) : null
    if (!existing) {
      if (id) this.index.delete(id0)
      id = `ws-${stamp()}-${crypto.randomBytes(3).toString('hex')}`
      dir = path.join(root, id)
      for (const area of WRITE_AREAS) fs.mkdirSync(path.join(dir, area), { recursive: true })
      const now = new Date().toISOString()
      this.writeManifest(dir, { id, sessionId: id0, projectId, createdAt: now, lastActiveAt: now })
      this.index.set(id0, id)
      return { id, dir, sessionId: id0, projectId }
    }
    this.writeManifest(dir, { ...existing, projectId, lastActiveAt: new Date().toISOString() })
    return { id: existing.id, dir, sessionId: id0, projectId }
  }

  private sourceDirs(): Map<string, string> {
    const map = new Map<string, string>()
    for (const dir of this.settings().readDirs) {
      const base = path.basename(dir).replace(/[\\/]/g, '-') || 'dir'
      let name = base
      let n = 2
      while (map.has(name)) name = `${base}-${n++}`
      map.set(name, path.resolve(dir))
    }
    return map
  }

  private cage(base: string, target: string): void {
    const realBase = fs.realpathSync(base)
    const missing: string[] = []
    let probe = target
    while (!fs.existsSync(probe)) {
      missing.unshift(path.basename(probe))
      const parent = path.dirname(probe)
      if (parent === probe) break
      probe = parent
    }
    const realProbe = fs.realpathSync(probe)
    const realTarget = missing.length ? path.join(realProbe, ...missing) : realProbe
    if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) throw new Error('路径越界')
  }

  private resolve(handle: WorkspaceHandle, rel: string, mode: 'read' | 'write', allowOutside = false): { abs: string; rel: string; area: WorkspaceArea; outside?: boolean } {
    if (allowOutside && path.isAbsolute(rel)) {
      const abs = path.resolve(rel)
      if (mode === 'read' && (!fs.existsSync(abs) || !fs.statSync(abs).isFile())) throw new Error('文件不存在')
      return { abs, rel: abs, area: 'out', outside: true }
    }
    const segments = normalizeRel(rel)
    const area = segments[0] as WorkspaceArea
    if (!['in', 'out', 'tmp', 'source'].includes(area)) throw new Error('路径必须以 in/、out/、tmp/ 或 source/ 开头')
    if (mode === 'write' && area === 'source') throw new Error('授权目录只读')
    let base: string
    let rest: string[]
    if (area === 'source') {
      const name = segments[1]
      if (!name) throw new Error('授权目录缺少名称')
      const dir = this.sourceDirs().get(name)
      if (!dir) throw new Error(`未登记的授权目录：${name}`)
      if (!fs.existsSync(dir)) throw new Error(`授权目录不存在：${name}`)
      base = dir
      rest = segments.slice(2)
    } else {
      base = path.join(handle.dir, area)
      rest = segments.slice(1)
    }
    if (!rest.length) throw new Error('路径缺少文件名')
    const abs = path.join(base, ...rest)
    this.cage(base, abs)
    return { abs, rel: segments.join('/'), area }
  }

  pathOf(handle: WorkspaceHandle, rel: string, mode: 'read' | 'write' = 'read', allowOutside = false): { abs: string; rel: string; area: WorkspaceArea; outside?: boolean } {
    return this.resolve(handle, rel, mode, allowOutside)
  }

  absPath(handle: WorkspaceHandle, rel: string): string {
    const segments = normalizeRel(rel)
    const area = segments[0]
    if (WRITE_AREAS.includes(area as any) && segments.length === 1) return path.join(handle.dir, area)
    if (area === 'source' && segments.length === 2) {
      const dir = this.sourceDirs().get(segments[1])
      if (!dir) throw new Error(`未登记的授权目录：${segments[1]}`)
      return dir
    }
    return this.pathOf(handle, rel, 'read').abs
  }

  usage(handle: WorkspaceHandle): WorkspaceUsage {
    let bytes = 0
    let files = 0
    for (const area of WRITE_AREAS) {
      const usage = measure(path.join(handle.dir, area))
      bytes += usage.bytes
      files += usage.files
    }
    return { bytes, files }
  }

  assertQuota(handle: WorkspaceHandle, addBytes: number, addFiles: number): void {
    const usage = this.usage(handle)
    const quotaBytes = this.settings().quotaMb * 1024 * 1024
    if (usage.files + addFiles > MAX_FILES) throw new Error(`工作区文件数超过上限 ${MAX_FILES}`)
    if (usage.bytes + addBytes > quotaBytes) throw new Error(`工作区容量超过上限 ${this.settings().quotaMb}MB`)
  }

  list(handle: WorkspaceHandle, area?: string): { items: WorkspaceFileEntry[]; truncated: boolean } {
    const target = area && area !== 'all' ? area : null
    if (target && !['in', 'out', 'tmp', 'source'].includes(target)) throw new Error('未知区域')
    const out: WorkspaceFileEntry[] = []
    if (!target || target !== 'source') {
      for (const name of WRITE_AREAS) {
        if (target && target !== name) continue
        const entries: WorkspaceFileEntry[] = []
        walk(path.join(handle.dir, name), '', 0, MAX_LIST, entries)
        for (const item of entries) out.push({ ...item, path: `${name}/${item.path}` })
      }
    }
    if (!target || target === 'source') {
      for (const [name, dir] of this.sourceDirs()) {
        const entries: WorkspaceFileEntry[] = []
        walk(dir, '', 0, SOURCE_LIST, entries)
        for (const item of entries) {
          if (item.path.split('/').length - 1 > SOURCE_DEPTH) continue
          out.push({ ...item, path: `source/${name}/${item.path}` })
        }
      }
    }
    return { items: out.slice(0, MAX_LIST), truncated: out.length > MAX_LIST }
  }

  read(handle: WorkspaceHandle, rel: string, maxChars = 12000, offset = 0, allowOutside = false): WorkspaceReadResult {
    const { abs, rel: normalized } = this.resolve(handle, rel, 'read', allowOutside)
    const stat = fs.statSync(abs)
    if (!stat.isFile()) throw new Error('不是文件')
    const total = stat.size
    const limit = Math.max(200, Math.min(20000, Math.round(maxChars) || 12000))
    let start = Math.max(0, Math.min(total, Math.floor(Number(offset) || 0)))
    const fd = fs.openSync(abs, 'r')
    try {
      if (start > 0 && start < total) {
        const probe = Buffer.alloc(4)
        const read = fs.readSync(fd, probe, 0, probe.length, start)
        start += utf8Start(probe.subarray(0, read), 0)
      }
      const wanted = Math.max(64, Math.min(1024 * 1024, limit * 4 + 8))
      const buffer = Buffer.alloc(Math.min(wanted, Math.max(0, total - start)))
      const read = buffer.length ? fs.readSync(fd, buffer, 0, buffer.length, start) : 0
      const end = utf8End(buffer, read)
      if (buffer.subarray(0, end).includes(0)) throw new Error('不是文本文件')
      let text = buffer.subarray(0, end).toString('utf8')
      let bom = 0
      if (start === 0 && text.charCodeAt(0) === 0xfeff) {
        text = text.slice(1)
        bom = 3
      }
      let clipped = false
      if (text.length > limit) {
        text = text.slice(0, limit)
        if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1)
        clipped = true
      }
      const nextOffset = start + bom + Buffer.byteLength(text, 'utf8')
      return {
        path: normalized,
        text,
        bytes: total,
        offset: start,
        nextOffset,
        eof: nextOffset >= total,
        truncated: clipped || nextOffset < total
      }
    } finally {
      fs.closeSync(fd)
    }
  }

  private searchTargets(handle: WorkspaceHandle, rel?: string, allowOutside = false): { abs: string; rel: string }[] {
    if (!rel) {
      return ['in', 'out', 'tmp'].map(area => ({ abs: path.join(handle.dir, area), rel: area }))
    }
    if (allowOutside && path.isAbsolute(rel)) return [{ abs: path.resolve(rel), rel }]
    const segments = normalizeRel(rel)
    const area = segments[0] as WorkspaceArea
    if (!['in', 'out', 'tmp', 'source'].includes(area)) throw new Error('路径必须以 in/、out/、tmp/ 或 source/ 开头')
    if (area === 'source') {
      if (segments.length === 1) return [...this.sourceDirs()].map(([name, dir]) => ({ abs: dir, rel: `source/${name}` }))
      const name = segments[1]
      const dir = this.sourceDirs().get(name)
      if (!dir) throw new Error(`未登记的授权目录：${name}`)
      if (!fs.existsSync(dir)) throw new Error(`授权目录不存在：${name}`)
      const rest = segments.slice(2)
      return [{ abs: path.join(dir, ...rest), rel: segments.join('/') }]
    }
    const base = path.join(handle.dir, area)
    const rest = segments.slice(1)
    return [{ abs: rest.length ? path.join(base, ...rest) : base, rel: segments.join('/') }]
  }

  private collectSearchFiles(targets: { abs: string; rel: string }[], maxFiles: number): { files: { abs: string; rel: string }[]; skipped: number; truncated: boolean; filesTotal: number } {
    const files: { abs: string; rel: string }[] = []
    let skipped = 0
    let truncated = false
    let scannedBytes = 0
    let filesTotal = 0
    const visit = (abs: string, rel: string, depth: number) => {
      if (truncated || files.length >= maxFiles) {
        truncated = true
        return
      }
      let entries: fs.Dirent[]
      try { entries = fs.readdirSync(abs, { withFileTypes: true }) } catch { return }
      for (const entry of entries) {
        if (files.length >= maxFiles) {
          truncated = true
          return
        }
        if (entry.isSymbolicLink()) continue
        const childAbs = path.join(abs, entry.name)
        const childRel = `${rel}/${entry.name}`
        if (entry.isDirectory()) {
          if (depth < 6) visit(childAbs, childRel, depth + 1)
          continue
        }
        if (!entry.isFile()) continue
        filesTotal += 1
        let size = 0
        try { size = fs.statSync(childAbs).size } catch { skipped += 1; continue }
        if (size > WORKSPACE_SEARCH_LIMITS.maxFileBytes || scannedBytes + size > WORKSPACE_SEARCH_LIMITS.maxScannedBytes) {
          skipped += 1
          continue
        }
        scannedBytes += size
        files.push({ abs: childAbs, rel: childRel })
      }
    }
    for (const target of targets) {
      let stat: fs.Stats
      try { stat = fs.statSync(target.abs) } catch { continue }
      if (stat.isFile()) {
        filesTotal += 1
        if (stat.size > WORKSPACE_SEARCH_LIMITS.maxFileBytes) { skipped += 1; continue }
        files.push(target)
        continue
      }
      if (stat.isDirectory()) visit(target.abs, target.rel, 0)
    }
    return { files, skipped, truncated, filesTotal }
  }

  private async searchFile(file: { abs: string; rel: string }, matcher: (line: string) => { index: number; length: number } | null, remaining: number, signal?: AbortSignal): Promise<{ matches: WorkspaceSearchMatch[]; binary: boolean; limited: boolean }> {
    const matches: WorkspaceSearchMatch[] = []
    const buffer = await fs.promises.readFile(file.abs)
    if (buffer.includes(0)) return { matches, binary: true, limited: false }
    const text = buffer.toString('utf8')
    let cursor = 0
    let lineNumber = 0
    let byteOffset = 0
    while (cursor < text.length) {
      if (signal?.aborted) throw new Error('已取消')
      const newline = text.indexOf('\n', cursor)
      const hasNewline = newline >= 0
      let line = text.slice(cursor, hasNewline ? newline : text.length)
      const lineOffset = byteOffset
      let lineBytes = Buffer.byteLength(line, 'utf8')
      if (hasNewline) lineBytes += 1
      if (line.endsWith('\r')) line = line.slice(0, -1)
      lineNumber += 1
      const found = matcher(line)
      if (found) {
        matches.push({ path: file.rel, line: lineNumber, column: found.index + 1, offset: lineOffset, text: snippet(line, found.index, found.length) })
        if (matches.length >= remaining) return { matches, binary: false, limited: true }
      }
      if (!hasNewline) break
      cursor = newline + 1
      byteOffset += lineBytes
    }
    return { matches, binary: false, limited: false }
  }

  async search(handle: WorkspaceHandle, options: WorkspaceSearchOptions): Promise<WorkspaceSearchResult> {
    const pattern = String(options.pattern || '')
    if (!pattern) throw new Error('搜索词为空')
    if (pattern.length > WORKSPACE_SEARCH_LIMITS.maxPatternChars) throw new Error(`搜索词超过 ${WORKSPACE_SEARCH_LIMITS.maxPatternChars} 字`)
    const matcher = searchMatcher(pattern, !!options.regex, !!options.caseSensitive)
    const maxResults = Math.max(1, Math.min(WORKSPACE_SEARCH_LIMITS.maxResults, Math.round(Number(options.maxResults) || WORKSPACE_SEARCH_LIMITS.defaultResults)))
    const scope = String(options.path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') || 'in/out/tmp'
    const collected = this.collectSearchFiles(this.searchTargets(handle, options.path, options.allowOutside === true), WORKSPACE_SEARCH_LIMITS.maxFiles)
    const matches: WorkspaceSearchMatch[] = []
    let filesScanned = 0
    let filesMatched = 0
    let skipped = collected.skipped
    let truncated = collected.truncated
    let stoppedByMaxResults = false
    for (const file of collected.files) {
      if (options.signal?.aborted) throw new Error('已取消')
      if (matches.length >= maxResults) {
        truncated = true
        stoppedByMaxResults = true
        break
      }
      filesScanned += 1
      let result: { matches: WorkspaceSearchMatch[]; binary: boolean; limited: boolean }
      try {
        result = await this.searchFile(file, matcher, maxResults - matches.length, options.signal)
      } catch (error) {
        if (options.signal?.aborted) throw error
        skipped += 1
        continue
      }
      if (result.binary) {
        skipped += 1
        continue
      }
      if (result.matches.length) filesMatched += 1
      matches.push(...result.matches)
      if (result.limited) {
        truncated = true
        stoppedByMaxResults = true
      }
    }
    return {
      matches,
      scope,
      filesTotal: collected.filesTotal,
      filesScanned,
      filesMatched,
      skipped,
      truncated,
      stoppedByMaxResults,
      maxResults
    }
  }

  write(handle: WorkspaceHandle, rel: string, content: string, allowOutside = false): { path: string; bytes: number } {
    return this.writeBuffer(handle, rel, Buffer.from(String(content ?? ''), 'utf8'), allowOutside)
  }

  writeBuffer(handle: WorkspaceHandle, rel: string, buffer: Buffer, allowOutside = false): { path: string; bytes: number } {
    const { abs, rel: normalized, outside } = this.resolve(handle, rel, 'write', allowOutside)
    const exists = fs.existsSync(abs)
    if (!outside) this.assertQuota(handle, buffer.length - (exists ? fs.statSync(abs).size : 0), exists ? 0 : 1)
    writeFileAtomic(abs, buffer)
    return { path: normalized, bytes: buffer.length }
  }

  exportFile(handle: WorkspaceHandle, rel: string, source: string): { path: string; bytes: number } {
    const stat = fs.statSync(source)
    if (!stat.isFile()) throw new Error('源不是文件')
    const { abs, rel: normalized } = this.resolve(handle, rel, 'write')
    const exists = fs.existsSync(abs)
    this.assertQuota(handle, stat.size - (exists ? fs.statSync(abs).size : 0), exists ? 0 : 1)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.copyFileSync(source, abs)
    return { path: normalized, bytes: stat.size }
  }

  private clearAreas(dir: string, areas: WorkspaceArea[]): { removed: number; freedBytes: number } {
    let removed = 0
    let freedBytes = 0
    for (const area of areas) {
      const target = path.join(dir, area)
      let entries: fs.Dirent[]
      try { entries = fs.readdirSync(target, { withFileTypes: true }) } catch { continue }
      for (const entry of entries) {
        const abs = path.join(target, entry.name)
        try {
          if (entry.isDirectory()) {
            const usage = measure(abs)
            removed += usage.files
            freedBytes += usage.bytes
            fs.rmSync(abs, { recursive: true, force: true })
          } else {
            removed += 1
            freedBytes += fs.statSync(abs).size
            fs.rmSync(abs, { force: true })
          }
        } catch {}
      }
    }
    return { removed, freedBytes }
  }

  clear(handle: WorkspaceHandle, areas: WorkspaceArea[] = WRITE_AREAS): { removed: number; freedBytes: number } {
    return this.clearAreas(handle.dir, areas)
  }

  /** 中间产物：只清 tmp/，in/ 与 out/ 保留到保留天数。 */
  clearTmp(handle: WorkspaceHandle): { removed: number; freedBytes: number } {
    return this.clearAreas(handle.dir, ['tmp'])
  }

  clearTmpBySession(sessionId: string): { removed: number; freedBytes: number } {
    const handle = this.locate(String(sessionId || ''))
    return handle ? this.clearTmp(handle) : { removed: 0, freedBytes: 0 }
  }

  clearAllTmp(): { removed: number; freedBytes: number } {
    let removed = 0
    let freedBytes = 0
    for (const item of this.eachWorkspace()) {
      const result = this.clearAreas(item.dir, ['tmp'])
      removed += result.removed
      freedBytes += result.freedBytes
    }
    return { removed, freedBytes }
  }

  locate(sessionId: string): WorkspaceHandle | null {
    this.load()
    const id = this.index.get(String(sessionId || ''))
    if (!id) return null
    const dir = path.join(this.root(), id)
    if (!fs.existsSync(dir)) return null
    return { id, dir, sessionId: String(sessionId), projectId: 0 }
  }

  private eachWorkspace(): { dir: string; manifest: WorkspaceManifest | null }[] {
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(this.root(), { withFileTypes: true }) } catch { return [] }
    const out: { dir: string; manifest: WorkspaceManifest | null }[] = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('ws-')) continue
      const dir = path.join(this.root(), entry.name)
      out.push({ dir, manifest: this.readManifest(dir) })
    }
    return out
  }

  sweep(now = Date.now()): { removed: number; freedBytes: number } {
    this.load()
    const days = this.settings().retentionDays
    const deadline = now - days * 24 * 60 * 60 * 1000
    let removed = 0
    let freedBytes = 0
    for (const item of this.eachWorkspace()) {
      const expired = !item.manifest || Date.parse(item.manifest.lastActiveAt) < deadline
      if (!expired) continue
      const usage = measure(item.dir)
      try { fs.rmSync(item.dir, { recursive: true, force: true }) } catch { continue }
      removed += 1
      freedBytes += usage.bytes
      if (item.manifest) this.index.delete(item.manifest.sessionId)
    }
    return { removed, freedBytes }
  }

  cleanupAll(): { removed: number; freedBytes: number } {
    this.load()
    let removed = 0
    let freedBytes = 0
    for (const item of this.eachWorkspace()) {
      const usage = measure(item.dir)
      try { fs.rmSync(item.dir, { recursive: true, force: true }) } catch { continue }
      removed += 1
      freedBytes += usage.bytes
      if (item.manifest) this.index.delete(item.manifest.sessionId)
    }
    return { removed, freedBytes }
  }

  info(): TaskWorkspaceInfo {
    this.load()
    let count = 0
    let bytes = 0
    for (const item of this.eachWorkspace()) {
      count += 1
      bytes += measure(item.dir).bytes
    }
    return { root: this.root(), defaultRoot: this.defaultRoot(), count, bytes }
  }

  /** 技能脚本工作目录：当前会话工作区的 out/。 */
  scriptDir(sessionId: string, projectId: number): string {
    return path.join(this.ensure(sessionId, projectId).dir, 'out')
  }
}
