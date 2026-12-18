import fs from 'node:fs'
import path from 'node:path'
import type { ToolContext } from './tools'
import { allowsOutsideFiles } from './policy'

function insideRoot(abs: string, root: string): boolean {
  if (!root) return false
  const rel = path.relative(path.resolve(root), abs)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function canReadAbsolute(ctx: ToolContext, abs: string): boolean {
  if (!ctx.currentTool) return true
  const autonomy = ctx.settings?.agent?.autonomy
  if (autonomy === 'full' || allowsOutsideFiles(ctx.currentTool)) return true
  const roots: string[] = []
  if (ctx.taskWorkspace) {
    const handle = ctx.taskWorkspace.locate(ctx.sessionId)
    if (handle) roots.push(handle.dir)
  }
  for (const dir of ctx.settings?.extraDirs || []) roots.push(dir)
  for (const dir of ctx.settings?.taskWorkspace?.readDirs || []) roots.push(dir)
  if (ctx.db?.root) roots.push(ctx.db.root)
  if (ctx.material?.root) roots.push(ctx.material.root)
  if (ctx.individuals) {
    try { roots.push(ctx.individuals.mediaRoot()) } catch {}
  }
  return roots.some(root => insideRoot(abs, root))
}

export function inputFile(ctx: ToolContext, value: unknown, label: string): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) throw new Error(`${label}不能为空`)
  if (path.isAbsolute(raw)) {
    const abs = path.resolve(raw)
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new Error(`${label}不存在：${raw}。脚本返回的路径应直接复制；工作区文件请传相对路径（如 out/audio/xxx.wav）。`)
    }
    if (!canReadAbsolute(ctx, abs)) {
      throw new Error(`${label}路径不在会话工作区或已登记授权目录：${raw}。请先复制到工作区/授权目录，或切换到完全访问档。`)
    }
    return abs
  }
  if (!ctx.taskWorkspace) {
    throw new Error(`${label}需要工作区相对路径（${raw}），但当前没有任务工作区；请传绝对路径。`)
  }
  const handle = ctx.taskWorkspace.ensure(ctx.sessionId, ctx.projectId)
  const candidates = /^(in|out|tmp|source)[\\/]/i.test(raw) ? [raw] : [raw, `out/${raw}`, `in/${raw}`, `tmp/${raw}`]
  for (const candidate of candidates) {
    try {
      const resolved = ctx.taskWorkspace.pathOf(handle, candidate, 'read')
      if (fs.existsSync(resolved.abs) && fs.statSync(resolved.abs).isFile()) return resolved.abs
    } catch {}
  }
  const dirRaw = raw.replace(/\\/g, '/').split('/').slice(0, -1).join('/')
  let nearby = ''
  if (dirRaw) {
    try {
      const listed = ctx.taskWorkspace.pathOf(handle, dirRaw, 'read')
      if (fs.existsSync(listed.abs) && fs.statSync(listed.abs).isDirectory()) {
        const names = fs.readdirSync(listed.abs).filter(name => /\.(jpe?g|png|webp|wav|mp3|mp4)$/i.test(name)).slice(-6)
        if (names.length) nearby = `。该目录最近文件：${names.join('、')}`
      }
    } catch {}
  }
  throw new Error(`${label}不在工作区：${raw}。可写区域是 in/、out/、tmp/；脚本 cwd 是 out/，请传脚本返回的路径或 out/… 相对路径${nearby}。`)
}
