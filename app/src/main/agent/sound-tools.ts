import type { ToolChangeSet, ToolEntityRef, ToolResult, ToolSpec } from './tools'
import type { SoundAsset, SoundKind } from '../../shared/ai'
import { scanComponents } from '../components'
import { fetchKenneyCc0Sounds, fetchOpenCc0Tracks } from '../sound-catalog'

const KINDS = ['music', 'ambience', 'sfx', 'voice'] as const
const LABEL: Record<(typeof KINDS)[number], string> = { music: '音乐', ambience: '氛围', sfx: '音效', voice: '人声' }

function obj(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false }
}

function soundRef(asset: SoundAsset): ToolEntityRef {
  return { kind: 'sound', id: asset.id, label: asset.name }
}

function changedFor(created: SoundAsset[] = [], deleted: SoundAsset[] = []): ToolChangeSet | undefined {
  if (!created.length && !deleted.length) return undefined
  return { created: created.map(soundRef), updated: [], deleted: deleted.map(soundRef) }
}

export const SOUND_TOOLS: ToolSpec[] = [
  {
    name: 'sound_library_list',
    description: '列出声音素材库：音乐、氛围、音效、人声，含时长、类型、标签、许可与文件相对路径。给时间线加声音前先查库，优先复用已有素材。',
    permission: 'read',
    inputSchema: obj({
      query: { type: 'string', description: '按名称或标签筛选，可省略' },
      kind: { type: 'string', enum: [...KINDS] }
    }),
    async run(ctx, args) {
      const query = typeof args.query === 'string' ? args.query : ''
      const kind = typeof args.kind === 'string' && KINDS.includes(args.kind as any) ? args.kind as (typeof KINDS)[number] : null
      let list = ctx.db.sound.list(query)
      if (kind) list = list.filter(item => item.kind === kind)
      const lines = list.slice(0, 30).map(item => `#${item.id} ${item.name}（${LABEL[item.kind]} · ${(item.durationMs / 1000).toFixed(1)}s${item.tags.length ? ` · ${item.tags.join('/')}` : ''}）`)
      return {
        summary: list.length ? `声音库 ${list.length} 条${kind ? `（${LABEL[kind]}）` : ''}：${lines.slice(0, 6).join('；')}${list.length > 6 ? ' …' : ''}` : '声音库为空；先在成片工作台的声音时间线导入音频。',
        data: list
      }
    }
  },
  {
    name: 'sound_library_import',
    description: '把本地音频文件导入声音素材库（按内容哈希去重）：传文件绝对路径或会话工作区相对路径，支持 wav/mp3/m4a/aac/flac/ogg/opus/aiff/wma。可指定导入后的类型与附加标签；重复文件会跳过。',
    permission: 'write',
    inputSchema: obj({
      filePaths: { type: 'array', items: { type: 'string' }, description: '音频文件路径列表' },
      kind: { type: 'string', enum: [...KINDS], description: '导入后的声音类型，默认保留原类型（音乐）' },
      tags: { type: 'array', items: { type: 'string' }, description: '附加标签' }
    }, ['filePaths']),
    async run(ctx, args) {
      const paths = (Array.isArray(args.filePaths) ? args.filePaths : []).map(item => String(item || '').trim()).filter(Boolean)
      if (!paths.length) throw new Error('需要 filePaths')
      const kind = typeof args.kind === 'string' && KINDS.includes(args.kind as SoundKind) ? args.kind as SoundKind : null
      const extraTags = (Array.isArray(args.tags) ? args.tags : []).map(item => String(item || '').trim()).filter(Boolean)
      let ffprobe: string | null = null
      try {
        const report = await scanComponents(ctx.settings)
        ffprobe = report.active.ffprobe
      } catch {}
      const imported = await ctx.db.sound.importFiles(paths, ffprobe)
      const created = imported.added.map(asset => {
        if (!kind && !extraTags.length) return asset
        return ctx.db.sound.update(asset.id, {
          kind: kind || asset.kind,
          tags: [...asset.tags, ...extraTags]
        })
      })
      return {
        summary: imported.added.length
          ? `已导入 ${imported.added.length} 条声音${imported.skipped ? `，跳过 ${imported.skipped} 条（已存在或格式不支持）` : ''}。`
          : `没有新导入的声音${imported.skipped ? `，跳过 ${imported.skipped} 条（已存在或格式不支持）` : ''}。`,
        data: { added: created, skipped: imported.skipped },
        changed: changedFor(created)
      } as ToolResult
    }
  },
  {
    name: 'sound_library_fetch',
    description: '在线按需下载 CC0 声音并入库：sfx 为 Kenney 音效包，tracks 为 OpenGameArt 音乐与氛围（含许可与作者信息）。下载后按内容哈希去重，已存在的条目只刷新元数据。',
    permission: 'write',
    inputSchema: obj({
      source: { type: 'string', enum: ['sfx', 'tracks'], description: 'sfx=Kenney 音效，tracks=音乐与氛围' }
    }, ['source']),
    async run(ctx, args) {
      const source = String(args.source || '')
      if (source !== 'sfx' && source !== 'tracks') throw new Error('source 需为 sfx 或 tracks')
      let ffprobe: string | null = null
      try {
        const report = await scanComponents(ctx.settings)
        ffprobe = report.active.ffprobe
      } catch {}
      const result = source === 'sfx'
        ? await fetchKenneyCc0Sounds(ctx.db.sound, ffprobe)
        : await fetchOpenCc0Tracks(ctx.db.sound, ffprobe)
      const origin = ('packs' in result ? result.packs : result.sources).join(' / ')
      return {
        summary: result.added.length
          ? `已从 ${origin} 导入 ${result.added.length} 条 CC0 声音${result.skipped ? `，跳过 ${result.skipped} 条已存在` : ''}。`
          : `没有新增声音${result.skipped ? `，${result.skipped} 条已存在` : ''}（${origin}）。`,
        data: result,
        changed: changedFor(result.added)
      } as ToolResult
    }
  },
  {
    name: 'sound_library_remove',
    description: '从声音素材库删除一条声音（同时删除库中文件）。时间线加入声音时已复制副本进项目，删除不影响已用片段；仅极少数仍引用库文件的旧片段会拒绝删除，需先移除片段。',
    permission: 'destructive',
    inputSchema: obj({
      soundId: { type: 'integer', description: '声音素材编号，来自 sound_library_list' }
    }, ['soundId']),
    async run(ctx, args) {
      const id = Number(args.soundId)
      const asset = ctx.db.sound.get(id)
      if (!asset) throw new Error(`声音素材 ${id} 不存在`)
      const result = ctx.db.sound.remove(id)
      if (!result.removed) throw new Error(`声音素材 ${id} 未能删除`)
      return {
        summary: `已删除声音「${asset.name}」。`,
        data: { removed: true },
        changed: changedFor([], [asset])
      } as ToolResult
    }
  }
]
