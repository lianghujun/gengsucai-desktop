import fs from 'node:fs'
import path from 'node:path'
import { inputFile } from './input-file'
import { readImageSize } from '../../shared/image-meta'
import type { AiSeriesSummary } from '../../shared/ai'
import type { ToolChangeSet, ToolContext, ToolEntityRef, ToolResult, ToolSpec } from './tools'

function obj(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false }
}

function entity(kind: ToolEntityRef['kind'], id: number | string, label?: string): ToolEntityRef {
  return label ? { kind, id, label } : { kind, id }
}

function changed(created: ToolEntityRef[] = [], updated: ToolEntityRef[] = [], deleted: ToolEntityRef[] = []): ToolChangeSet | undefined {
  return created.length || updated.length || deleted.length ? { created, updated, deleted } : undefined
}

function episodeLine(item: { projectId: number; name: string; episodeNo: number | null; shots: number; videoShots: number; blocking: number; renders: number }): string {
  return `#${item.projectId} ${item.episodeNo ? `第${item.episodeNo}集 ` : ''}${item.name}（${item.videoShots}/${item.shots} 镜有视频${item.blocking ? ` · 阻断 ${item.blocking}` : ''}${item.renders ? ` · 渲染 ${item.renders}` : ''}）`
}

function resolveSeries(ctx: ToolContext, args: any): AiSeriesSummary {
  const id = Number(args?.seriesId) || 0
  if (id) {
    const series = ctx.db.series.get(id)
    if (!series) throw new Error(`系列 ${id} 不存在`)
    return series
  }
  const current = ctx.projectId ? ctx.db.series.projectSeries(ctx.projectId) : null
  if (!current) throw new Error('当前项目没有归属系列；请传 seriesId，或先把项目归入系列')
  return current
}

function findCast(series: AiSeriesSummary, castId: string) {
  const cast = series.cast.find(item => item.id === castId)
  if (!cast) throw new Error(`系列角色不存在。可用角色：${series.cast.map(item => `${item.name}（${item.id}）`).slice(0, 20).join('、') || '无'}`)
  return cast
}

function assetAbs(ctx: ToolContext, assetId: number): string {
  const source = ctx.material || ctx.db
  const abs = source.assetAbsPath(Number(assetId))
  if (!abs || !fs.existsSync(abs)) throw new Error(`素材 ${assetId} 不存在`)
  return abs
}

function imageAbs(ctx: ToolContext, args: any): string {
  if (args.assetId != null) return assetAbs(ctx, Number(args.assetId))
  const abs = inputFile(ctx, args.filePath, '参考图片')
  if (!/\.(png|jpe?g|webp)$/i.test(abs)) throw new Error('只接受 png/jpg/webp 图片')
  return abs
}

function voiceAbs(ctx: ToolContext, args: any): string {
  if (args.individualId != null) {
    if (!ctx.individuals) throw new Error('个体库未打开')
    const person = ctx.individuals.get(Number(args.individualId))
    const rel = person?.voice?.relPath
    if (!rel) throw new Error('该个体没有音色参考音频')
    const abs = path.join(ctx.individuals.mediaRoot(), rel)
    if (!fs.existsSync(abs)) throw new Error('音色参考音频文件不存在')
    return abs
  }
  const abs = inputFile(ctx, args.filePath, '音色参考音频')
  if (!/\.(wav|mp3|m4a|aac|flac|ogg|opus)$/i.test(abs)) throw new Error('音色参考需要音频文件')
  return abs
}

export const SERIES_TOOLS: ToolSpec[] = [
  {
    name: 'series_list',
    description: '读取系列化生产总览：系列、每集进度（镜头/有视频/审片阻断/成片数）与跨集角色台账。安排多集生产、检查连续性前先看它；单系列设定用 series_get。',
    permission: 'read',
    inputSchema: obj({}),
    async run(ctx) {
      const list = ctx.db.series.list()
      if (!list.length) return { summary: '还没有系列；可先用 series_create 建一个系列，再把各集归入。', data: [] }
      const lines = list.slice(0, 5).map(item => `《${item.name}》${item.episodes.length} 集`)
      return {
        summary: `系列 ${list.length} 个：${lines.join('；')}${list.length > 5 ? ' …' : ''}`,
        data: list.map(item => ({
          ...item,
          episodes: item.episodes.map(episode => ({ ...episode, line: episodeLine(episode) }))
        }))
      }
    }
  },
  {
    name: 'series_get',
    description: '读一个系列的设定与顺序：世界观、视觉基调、各集顺序与进度、系列角色卡（名称/设定/音色/参考图）。写剧本或跨集生成前先读，保持与系列一致。seriesId 省略时用当前项目所属系列。',
    permission: 'read',
    inputSchema: obj({
      seriesId: { type: 'integer', description: '系列编号；省略用当前项目所属系列' }
    }),
    async run(ctx, args) {
      const series = resolveSeries(ctx, args)
      return {
        summary: `《${series.name}》：${series.episodes.length} 集、${series.cast.length} 个系列角色${series.worldview ? '，有世界观设定' : ''}${series.visual ? '，有视觉基调' : ''}。`,
        data: {
          id: series.id,
          name: series.name,
          note: series.note,
          worldview: series.worldview,
          visual: series.visual,
          episodes: series.episodes.map(episode => ({ ...episode, line: episodeLine(episode) })),
          cast: series.cast.map(cast => ({
            id: cast.id,
            name: cast.name,
            kind: cast.kind,
            description: cast.description,
            voiceSpec: cast.voiceSpec,
            episodes: cast.episodes,
            refs: cast.refs,
            avatarUrl: cast.avatarUrl
          }))
        }
      }
    }
  },
  {
    name: 'series_create',
    description: '新建一个系列（剧名级容器），用于把多集项目归在一起并沉淀跨集设定（世界观、视觉基调、角色卡）。',
    permission: 'write',
    inputSchema: obj({
      name: { type: 'string' },
      note: { type: 'string' }
    }, ['name']),
    async run(ctx, args) {
      const created = ctx.db.series.create(String(args.name || ''), String(args.note || ''))
      return {
        summary: `已创建系列《${created.name}》，编号 ${created.id}。`,
        data: created,
        changed: changed([{ kind: 'project', id: ctx.projectId }])
      } as ToolResult
    }
  },
  {
    name: 'series_update',
    description: '改系列设定：世界观（worldview）与视觉基调（visual 一句话概括全剧影调与光线倾向，可随场景与时段变化；仅作背景铺垫，不直接作为镜头提示词）。只改系列设定，不改已建各集；需要对该项目生效用 series_cast_copy 或按计划字段写回。',
    permission: 'write',
    inputSchema: obj({
      seriesId: { type: 'integer', description: '系列编号；省略用当前项目所属系列' },
      name: { type: 'string' },
      note: { type: 'string' },
      worldview: { type: 'string', description: '世界观与长期设定，纯文本' },
      visual: {
        type: 'string',
        description: '一句话全剧影调概括，如“冷调写实偏青灰，夜戏更暗更硬，日戏自然光通透”'
      }
    }),
    async run(ctx, args) {
      const series = resolveSeries(ctx, args)
      const patch: { name?: string; note?: string; worldview?: string; visual?: unknown } = {}
      if (args.name !== undefined) patch.name = String(args.name || '')
      if (args.note !== undefined) patch.note = String(args.note || '')
      if (args.worldview !== undefined) patch.worldview = String(args.worldview || '')
      if (args.visual !== undefined) patch.visual = args.visual
      if (!Object.keys(patch).length) throw new Error('没有要修改的字段：name/note/worldview/visual 至少传一个')
      const next = ctx.db.series.update(series.id, patch)
      return {
        summary: `《${next.name}》设定已更新。`,
        data: { id: next.id, name: next.name, note: next.note, worldview: next.worldview, visual: next.visual },
        changed: changed([], [entity('series', next.id, next.name)])
      }
    }
  },
  {
    name: 'series_cast_save',
    description: '新增或修改系列角色卡（跨集设定）：名称、分类、设定描述、音色。castId 省略时新建。只写系列，不改已建各集；要让某集生效用 series_cast_copy。',
    permission: 'write',
    inputSchema: obj({
      seriesId: { type: 'integer', description: '系列编号；省略用当前项目所属系列' },
      castId: { type: 'string' },
      name: { type: 'string' },
      kind: { type: 'string', enum: ['role', 'prop'] },
      description: { type: 'string' },
      voiceSpec: {
        type: 'object',
        description: '角色音色，只存提示词。',
        properties: {
          prompt: { type: 'string' }
        }
      }
    }, ['name']),
    async run(ctx, args) {
      const series = resolveSeries(ctx, args)
      const next = ctx.db.series.castSave(series.id, {
        castId: args.castId == null ? undefined : String(args.castId),
        name: String(args.name || ''),
        kind: args.kind === 'prop' ? 'prop' : 'role',
        description: args.description === undefined ? undefined : String(args.description || ''),
        voiceSpec: args.voiceSpec
      })
      const saved = args.castId
        ? next.cast.find(item => item.id === String(args.castId))
        : next.cast.find(item => item.name === String(args.name).trim())
      return {
        summary: `《${next.name}》角色「${saved?.name || args.name}」已保存。`,
        data: saved || null,
        changed: changed([], [entity('cast', saved?.id || String(args.castId || ''), saved?.name)])
      }
    }
  },
  {
    name: 'series_cast_remove',
    description: '删除系列角色卡及其系列内参考图与音色文件；不删已建各集里的角色副本。',
    permission: 'destructive',
    inputSchema: obj({
      seriesId: { type: 'integer' },
      castId: { type: 'string' }
    }, ['castId']),
    async run(ctx, args) {
      const series = resolveSeries(ctx, args)
      const castId = String(args.castId || '')
      const cast = findCast(series, castId)
      const next = ctx.db.series.castRemove(series.id, castId)
      return {
        summary: `《${next.name}》角色「${cast.name}」已从系列移除。`,
        data: { id: castId },
        changed: changed([], [], [entity('cast', castId, cast.name)])
      }
    }
  },
  {
    name: 'series_cast_import',
    description: '把某一集已有的角色导入系列角色卡；只补缺失角色，不覆盖同名系列角色。用于把该项目新加的角色沉淀到系列。',
    permission: 'write',
    inputSchema: obj({
      seriesId: { type: 'integer' },
      projectId: { type: 'integer', description: '来源集；省略用当前项目' }
    }),
    async run(ctx, args) {
      const series = resolveSeries(ctx, args)
      const projectId = Number(args.projectId) || ctx.projectId
      const project = ctx.db.getAiProject(projectId)
      if (!project) throw new Error('来源项目不存在')
      if (Number(project.seriesId) !== series.id) throw new Error('来源项目不属于该系列；请传入该系列内的集')
      const result = ctx.db.series.importCast(series.id, projectId)
      const next = ctx.db.series.get(series.id)
      return {
        summary: `从「${project.name}」导入 ${result.created} 个角色${result.skipped ? `，跳过已存在 ${result.skipped} 个` : ''}。`,
        data: { created: result.created, skipped: result.skipped, cast: next?.cast || [] },
        changed: changed(result.created ? [entity('series', series.id, series.name)] : [])
      }
    }
  },
  {
    name: 'series_cast_copy',
    description: '把系列角色卡显式拷入某一集（项目）：补缺失角色，已有同名角色只补设定/参考图/音色，不删该项目原有内容。系列设定改动不会自动同步，跨集一致性靠这个工具。',
    permission: 'write',
    inputSchema: obj({
      seriesId: { type: 'integer' },
      projectId: { type: 'integer', description: '目标集；省略用当前项目' },
      castIds: { type: 'array', items: { type: 'string' }, maxItems: 50, description: '只拷这些系列角色；省略全部' }
    }),
    async run(ctx, args) {
      const series = resolveSeries(ctx, args)
      const projectId = Number(args.projectId) || ctx.projectId
      if (!projectId) throw new Error('缺少目标项目 projectId')
      const castIds = Array.isArray(args.castIds) ? args.castIds.map(String) : undefined
      const applied = ctx.db.series.applyCast(projectId, series.id, castIds)
      const project = ctx.db.getAiProject(projectId)
      return {
        summary: applied
          ? `已把 ${applied} 个系列角色拷入「${project?.name || projectId}」。`
          : '系列没有可拷贝的角色卡；先用 series_cast_save 或 series_cast_import 建立。',
        data: { applied },
        changed: applied ? changed([], [entity('project', projectId, project?.name)]) : undefined
      }
    }
  },
  {
    name: 'series_cast_ref_import',
    description: '给系列角色卡加参考图：本地/工作区图片（filePath）或素材编号（assetId），复制进系列目录。人物视图用 view=head/front/side/back；头部 4:5，正/侧/背 9:16，横图方图不标 view。',
    permission: 'write',
    inputSchema: obj({
      seriesId: { type: 'integer' },
      castId: { type: 'string' },
      filePath: { type: 'string' },
      assetId: { type: ['integer', 'null'] },
      view: { type: 'string', enum: ['head', 'front', 'side', 'back'] }
    }, ['castId']),
    async run(ctx, args) {
      const series = resolveSeries(ctx, args)
      const castId = String(args.castId || '')
      const cast = findCast(series, castId)
      const abs = imageAbs(ctx, args)
      const view = args.view === 'head' || args.view === 'front' || args.view === 'side' || args.view === 'back' ? args.view : null
      const warnings: string[] = []
      if (view) {
        const size = readImageSize(fs.readFileSync(abs))
        if (!size || !size.width || !size.height) throw new Error('无法读取参考图尺寸；请换一张 png/jpg/webp 图片')
        if (size.width >= size.height) throw new Error(`「${cast.name}」的${view}需要竖图；横图或方图不标 view`)
        const target = view === 'head' ? 4 / 5 : 9 / 16
        const ratio = size.width / size.height
        if (Math.abs(ratio - target) / target > 0.1) warnings.push(`${size.width}×${size.height} 与推荐比例偏差较大。`)
      }
      const next = ctx.db.series.castRefAdd(series.id, castId, abs, view)
      return {
        summary: `「${cast.name}」的系列参考图已加入。`,
        data: next.cast.find(item => item.id === castId) || null,
        warnings: warnings.length ? warnings : undefined,
        changed: changed([], [entity('cast', castId, cast.name)])
      }
    }
  },
  {
    name: 'series_cast_ref_remove',
    description: '移除系列角色卡的参考图（relPaths），只删系列目录副本，不动项目内副本。',
    permission: 'write',
    inputSchema: obj({
      seriesId: { type: 'integer' },
      castId: { type: 'string' },
      relPaths: { type: 'array', items: { type: 'string' }, maxItems: 50 }
    }, ['castId', 'relPaths']),
    async run(ctx, args) {
      const series = resolveSeries(ctx, args)
      const castId = String(args.castId || '')
      const cast = findCast(series, castId)
      const list = Array.isArray(args.relPaths) ? args.relPaths.map(String) : []
      if (!list.length) throw new Error('没有要移除的参考图')
      const next = ctx.db.series.castRefRemove(series.id, castId, list)
      return {
        summary: `「${cast.name}」的系列参考图已移除 ${list.length} 张。`,
        data: next.cast.find(item => item.id === castId) || null,
        changed: changed([], [entity('cast', castId, cast.name)])
      }
    }
  },
  {
    name: 'series_cast_voice_set',
    description: '设置系列角色卡音色参考音频：个体音色（individualId）或本地/工作区音频（filePath），复制进系列目录。用作跨集音色锁定；2–15 秒干净单人。',
    permission: 'write',
    inputSchema: obj({
      seriesId: { type: 'integer' },
      castId: { type: 'string' },
      individualId: { type: ['integer', 'null'] },
      filePath: { type: 'string' }
    }, ['castId']),
    async run(ctx, args) {
      const series = resolveSeries(ctx, args)
      const castId = String(args.castId || '')
      const cast = findCast(series, castId)
      if (args.individualId == null && !args.filePath) throw new Error('音色来源不能为空：传 individualId 或 filePath')
      const abs = voiceAbs(ctx, args)
      const next = ctx.db.series.castVoiceSet(series.id, castId, abs)
      return {
        summary: `「${cast.name}」的系列音色参考已设置。`,
        data: next.cast.find(item => item.id === castId) || null,
        changed: changed([], [entity('cast', castId, cast.name)])
      }
    }
  },
  {
    name: 'series_cast_voice_clear',
    description: '清除系列角色卡的音色参考音频；不动已建各集里的音色副本。',
    permission: 'write',
    inputSchema: obj({
      seriesId: { type: 'integer' },
      castId: { type: 'string' }
    }, ['castId']),
    async run(ctx, args) {
      const series = resolveSeries(ctx, args)
      const castId = String(args.castId || '')
      const cast = findCast(series, castId)
      const next = ctx.db.series.castVoiceClear(series.id, castId)
      return {
        summary: `「${cast.name}」的系列音色参考已清除。`,
        data: next.cast.find(item => item.id === castId) || null,
        changed: changed([], [entity('cast', castId, cast.name)])
      }
    }
  },
  {
    name: 'series_move',
    description: '调整系列内集的先后顺序：direction=up/down 与相邻集交换，并把集号按新顺序重排。集号即系列内顺序。',
    permission: 'write',
    inputSchema: obj({
      projectId: { type: 'integer', description: '要移动的集；省略用当前项目' },
      direction: { type: 'string', enum: ['up', 'down'] }
    }, ['direction']),
    async run(ctx, args) {
      const projectId = Number(args.projectId) || ctx.projectId
      if (!projectId) throw new Error('缺少项目 projectId')
      const next = ctx.db.series.move(projectId, args.direction === 'down' ? 'down' : 'up')
      const episode = next.episodes.find(item => item.projectId === projectId)
      return {
        summary: `《${next.name}》顺序已调整：${next.episodes.map(item => `第${item.episodeNo ?? '?'}集 ${item.name}`).join('；')}。`,
        data: next.episodes,
        changed: changed([], [entity('project', projectId, episode?.name), entity('series', next.id, next.name)])
      }
    }
  },
  {
    name: 'series_assign',
    description: '把项目（集）归入系列并设定集号；seriesId 传 null 表示移出系列。集号省略时自动取下一集号，集号即系列内顺序。',
    permission: 'write',
    inputSchema: obj({
      projectId: { type: 'integer' },
      seriesId: { type: ['integer', 'null'] },
      episodeNo: { type: ['integer', 'null'] }
    }, ['projectId', 'seriesId']),
    async run(ctx, args) {
      const projectId = Number(args.projectId)
      const seriesId = args.seriesId == null ? null : Number(args.seriesId)
      const series = ctx.db.series.assign(projectId, seriesId, args.episodeNo == null ? null : Number(args.episodeNo))
      return {
        summary: series
          ? `项目 ${projectId} 已归入《${series.name}》第 ${series.episodes.find(item => item.projectId === projectId)?.episodeNo ?? '?'} 集。`
          : `项目 ${projectId} 已移出系列。`,
        data: series,
        changed: changed([], [{ kind: 'project', id: projectId }])
      } as ToolResult
    }
  }
]
