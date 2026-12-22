import fs from 'node:fs'
import path from 'node:path'
import type { ToolContext, ToolSpec } from './tools'
import { obj } from './tool-helpers'
import type { WorkspaceHandle, TaskWorkspaceManager } from '../task-workspace'
import { renderTaskWorkspaceHtml } from '../task-workspace-render'
import { mediaUrl } from '../../shared/media-url'

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`
}

function safeName(title: string): string {
  return title.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60) || '素材'
}

function handleOf(ctx: ToolContext): { manager: TaskWorkspaceManager; handle: WorkspaceHandle } {
  if (!ctx.taskWorkspace) throw new Error('工作区未就绪')
  return { manager: ctx.taskWorkspace, handle: ctx.taskWorkspace.ensure(ctx.sessionId, ctx.projectId) }
}

function fullAccess(ctx: ToolContext): boolean {
  return ctx.settings.agent?.autonomy === 'full'
}

export const WORKSPACE_TOOLS: ToolSpec[] = [
  {
    name: 'workspace_list',
    description: '列出当前会话工作区文件。in/、out/、tmp/ 可读写；source/<目录名>/… 为设置中登记的只读授权目录。',
    permission: 'read',
    inputSchema: obj({ area: { type: 'string', enum: ['in', 'out', 'tmp', 'source'] } }),
    async run(ctx, args) {
      const { manager, handle } = handleOf(ctx)
      const listed = manager.list(handle, args.area ? String(args.area) : undefined)
      const usage = manager.usage(handle)
      return {
        summary: `工作区有 ${listed.items.length} 个文件，占用 ${sizeLabel(usage.bytes)}${listed.truncated ? '（仅列出前 500 个）' : ''}。`,
        data: { items: listed.items, truncated: listed.truncated, usedBytes: usage.bytes, quotaBytes: ctx.settings.taskWorkspace.quotaMb * 1024 * 1024 },
        warnings: listed.truncated ? ['工作区文件超过 500 个，本次只列出前 500 个；请用 workspace_find 或 area 缩小范围'] : undefined
      }
    }
  },
  {
    name: 'workspace_read',
    description: '分页读取文本文件。path 可为工作区相对路径；完全访问档也可传绝对路径读取工作区外文件。offset 是起始字节位置，首次为 0。',
    permission: 'read',
    inputSchema: obj({
      path: { type: 'string' },
      maxChars: { type: 'integer', minimum: 200, maximum: 20000 },
      offset: { type: 'integer', minimum: 0 }
    }, ['path']),
    async run(ctx, args) {
      const { manager, handle } = handleOf(ctx)
      const result = manager.read(handle, String(args.path || ''), Number(args.maxChars) || 12000, Number(args.offset) || 0, fullAccess(ctx))
      return {
        summary: `已读取 ${result.path}（${sizeLabel(result.bytes)}，${result.offset}–${result.nextOffset} 字节）${result.eof ? '，已到末尾' : '，还有后续'}。`,
        data: result
      }
    }
  },
  {
    name: 'workspace_find',
    description: '在文本文件或目录中按字面文本或正则查找；非正则模式下 pattern 含 | 或 ｜ 时按多个字面候选词任一命中（词间不要加空格；要按字面匹配 | 请用 regex=true 并转义）。path 省略时搜索 in/、out/、tmp/，完全访问档可传绝对路径。结果返回搜索范围 scope、范围内可搜索文件总数 filesTotal、实际扫描数 filesScanned、命中文件/条数与是否因 maxResults 提前停止（stoppedByMaxResults）；只看命中文件不代表范围内只有这些文件。',
    permission: 'read',
    inputSchema: obj({
      pattern: { type: 'string' },
      path: { type: 'string' },
      regex: { type: 'boolean' },
      caseSensitive: { type: 'boolean' },
      maxResults: { type: 'integer', minimum: 1, maximum: 200 }
    }, ['pattern']),
    async run(ctx, args) {
      const { manager, handle } = handleOf(ctx)
      const result = await manager.search(handle, {
        pattern: String(args.pattern || ''),
        path: args.path ? String(args.path) : undefined,
        regex: args.regex === true,
        caseSensitive: args.caseSensitive === true,
        maxResults: Number(args.maxResults) || undefined,
        signal: ctx.signal,
        allowOutside: fullAccess(ctx)
      })
      const scannedNote = result.stoppedByMaxResults
        ? `命中达到上限 ${result.maxResults}，只扫描了范围内 ${result.filesTotal} 个可搜索文件中的 ${result.filesScanned} 个`
        : result.truncated
          ? `范围文件超过收集上限，只扫描了可搜索文件中的 ${result.filesScanned} 个`
          : `扫描了范围内全部 ${result.filesScanned} 个可搜索文件`
      const warnings: string[] = []
      if (result.stoppedByMaxResults) warnings.push(`命中达到 maxResults=${result.maxResults} 后提前停止，后续文件未扫描；要确认全部命中请缩小 path、写更精确的词或提高 maxResults`)
      else if (result.truncated) warnings.push('范围内文件数超过单次搜索上限，后续文件未扫描；请缩小 path 或按子目录搜索')
      if (result.skipped) warnings.push(`${result.skipped} 个文件因二进制、体积或读取失败未搜索`)
      return {
        summary: `在 ${result.scope} 范围查「${String(args.pattern || '')}」：${scannedNote}，${result.filesMatched} 个文件共 ${result.matches.length} 处匹配${result.matches.length === 0 && result.filesScanned > 0 ? '（范围内已扫描文件均无匹配）' : ''}。`,
        data: result,
        warnings: warnings.length ? warnings : undefined
      }
    }
  },
  {
    name: 'workspace_write',
    description: '写入文本文件。普通档只允许 in/、out/、tmp/ 相对路径；完全访问档可直接写绝对路径。',
    permission: 'write',
    inputSchema: obj({
      path: { type: 'string' },
      content: { type: 'string' }
    }, ['path', 'content']),
    async run(ctx, args) {
      const { manager, handle } = handleOf(ctx)
      const content = String(args.content ?? '')
      if (content.length > 200000) throw new Error('内容超过 200000 字')
      const result = manager.write(handle, String(args.path || ''), content, fullAccess(ctx))
      return {
        summary: `已写入工作区文件 ${result.path}（${sizeLabel(result.bytes)}）。`,
        data: result
      }
    }
  },
  {
    name: 'project_export_asset',
    description: '把素材库素材，或当前项目内的文件（镜头首尾帧、角色参考图，用项目相对路径 relPaths），复制到当前会话工作区，供脚本或生成使用。导出角色参考图时文件名带角色名与视图（如 角色名-head.jpg），返回项带 castId/castName/kind/view，便于直接对应 references。',
    permission: 'write',
    inputSchema: obj({
      assetIds: { type: 'array', items: { type: 'integer' }, maxItems: 100 },
      relPaths: { type: 'array', items: { type: 'string' }, maxItems: 100, description: '项目内相对路径，如 ai-projects/12/frames/frame-3-first-....png' },
      area: { type: 'string', enum: ['in', 'out', 'tmp'] }
    }),
    async run(ctx, args) {
      const { manager, handle } = handleOf(ctx)
      const area = args.area === 'out' || args.area === 'tmp' ? String(args.area) : 'in'
      const ids = (Array.isArray(args.assetIds) ? args.assetIds : [])
        .map((value: unknown) => Number(value))
        .filter((value: number) => Number.isInteger(value) && value > 0)
        .slice(0, 100)
      const rels = (Array.isArray(args.relPaths) ? args.relPaths : [])
        .map((value: unknown) => String(value || '').trim())
        .filter(Boolean)
        .slice(0, 100)
      if (!ids.length && !rels.length) throw new Error('缺少素材 ID 或项目内相对路径')
      const projectPrefix = `ai-projects/${ctx.projectId}/`
      const castMeta = new Map<string, { castId: string; castName: string; kind: string; view: string }>()
      try {
        const bundle = ctx.projectId ? ctx.db.getAiOutlineBundle(ctx.projectId) : null
        for (const role of bundle?.cast || []) {
          for (const ref of Array.isArray(role.refs) ? role.refs : []) {
            const rel = typeof ref === 'string' ? ref : String((ref as any)?.relPath || '')
            if (!rel) continue
            castMeta.set(rel.replace(/\\/g, '/'), {
              castId: String(role.id),
              castName: String(role.name || role.id),
              kind: String(role.kind || 'role'),
              view: typeof ref === 'object' && ref ? String((ref as any).view || '') : ''
            })
          }
        }
      } catch {}
      const items: { assetId?: number; source: string; path: string; bytes: number; castId?: string; castName?: string; kind?: string; view?: string | null; previewUrls?: string[] }[] = []
      const skipped: { assetId?: number; relPath?: string; reason: string }[] = []
      for (const id of ids) {
        const source = ctx.db.assetAbsPath(id)
        if (!source || !fs.existsSync(source)) { skipped.push({ assetId: id, reason: '素材文件不存在' }); continue }
        const title = ctx.db.detail(id)?.title || '素材'
        const ext = path.extname(source)
        const base = safeName(String(title))
        let name = `${base}${ext}`
        let n = 2
        while (fs.existsSync(path.join(handle.dir, area, name))) name = `${base}-${n++}${ext}`
        try {
          const saved = manager.exportFile(handle, `${area}/${name}`, source)
          items.push({ assetId: id, source: path.basename(source), path: saved.path, bytes: saved.bytes, previewUrls: [mediaUrl(path.join(handle.dir, saved.path))] })
        } catch (error: any) {
          skipped.push({ assetId: id, reason: String(error?.message || '导出失败') })
        }
      }
      for (const rel of rels) {
        const normalized = rel.replace(/\\/g, '/').replace(/^\.\//, '')
        if (path.isAbsolute(rel) || normalized.split('/').includes('..') || !normalized.startsWith(projectPrefix)) {
          skipped.push({ relPath: rel, reason: `只接受当前项目内相对路径（${projectPrefix}…）` })
          continue
        }
        const source = path.join(ctx.db.root, ...normalized.split('/'))
        if (!fs.existsSync(source)) { skipped.push({ relPath: normalized, reason: '项目文件不存在' }); continue }
        const ext = path.extname(source)
        const meta = castMeta.get(normalized)
        const semanticBase = meta ? `${meta.castName}${meta.view ? `-${meta.view}` : ''}` : path.basename(source, ext)
        const base = safeName(semanticBase)
        let name = `${base}${ext}`
        let n = 2
        while (fs.existsSync(path.join(handle.dir, area, name))) name = `${base}-${n++}${ext}`
        try {
          const saved = manager.exportFile(handle, `${area}/${name}`, source)
          items.push({
            source: normalized,
            path: saved.path,
            bytes: saved.bytes,
            ...(meta ? { castId: meta.castId, castName: meta.castName, kind: meta.kind, view: meta.view || null } : {}),
            previewUrls: [mediaUrl(path.join(handle.dir, saved.path))]
          })
        } catch (error: any) {
          skipped.push({ relPath: normalized, reason: String(error?.message || '导出失败') })
        }
      }
      return {
        summary: `已导出 ${items.length} 个项目/素材文件到工作区${skipped.length ? `，${skipped.length} 个跳过` : ''}。`,
        data: { items, skipped },
        warnings: skipped.length ? skipped.map(item => `${item.assetId != null ? `素材 ${item.assetId}` : item.relPath}：${item.reason}`) : undefined
      }
    }
  },
  {
    name: 'project_render',
    description: '把工作区内的 HTML 离屏渲染为 PNG。默认写入 tmp/（中间产物，会话结束自动清空）；需要保留的产物请把 output 指定到 out/ 下。渲染不联网，不加载外部资源。',
    permission: 'write',
    inputSchema: obj({
      path: { type: 'string' },
      output: { type: 'string' },
      width: { type: 'integer', minimum: 320, maximum: 3840 },
      height: { type: 'integer', minimum: 240, maximum: 3840 }
    }, ['path']),
    async run(ctx, args) {
      const { manager, handle } = handleOf(ctx)
      const input = manager.pathOf(handle, String(args.path || ''), 'read', fullAccess(ctx))
      if (!/\.(html?|svg)$/i.test(input.abs)) throw new Error('只支持渲染 HTML 或 SVG 文件')
      const outRel = args.output
        ? String(args.output)
        : `tmp/${path.basename(input.abs).replace(/\.(html?|svg)$/i, '')}.png`
      const output = manager.pathOf(handle, outRel, 'write', fullAccess(ctx))
      if (!/\.png$/i.test(output.abs)) throw new Error('输出必须是 PNG 文件')
      const width = Number(args.width) || 1280
      const height = Number(args.height) || 720
      const rendered = await renderTaskWorkspaceHtml(input.abs, output.abs, { width, height, timeoutMs: 30000 })
      return {
        summary: `已渲染 ${input.rel} 为 ${output.rel}（${rendered.width}×${rendered.height}，${sizeLabel(rendered.bytes)}）。`,
        data: { path: output.rel, width: rendered.width, height: rendered.height, bytes: rendered.bytes, previewUrls: [mediaUrl(output.abs)] }
      }
    }
  },
  {
    name: 'workspace_cleanup',
    description: '清空当前会话工作区中的全部文件。只影响本会话工作区，不影响素材库。',
    permission: 'destructive',
    inputSchema: obj({ scope: { type: 'string', enum: ['session'] } }),
    async run(ctx, args) {
      const { manager, handle } = handleOf(ctx)
      if (args.scope && String(args.scope) !== 'session') throw new Error('只支持清理当前会话工作区')
      const result = manager.clear(handle)
      return {
        summary: `已清空当前工作区，删除 ${result.removed} 个文件，释放 ${sizeLabel(result.freedBytes)}。`,
        data: result
      }
    }
  }
]
