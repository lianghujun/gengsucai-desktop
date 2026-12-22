import { resolveFfmpegPath } from '../components'
import type { ToolResult, ToolSpec } from './tools'
import { changed, obj } from './tool-helpers'

function summaryLine(kind: string, run: { summary: { blocking: number; openBlocking: number; important: number; suggestion: number } }): string {
  return `${kind}：阻断 ${run.summary.blocking}（未处理 ${run.summary.openBlocking}）· 重要 ${run.summary.important} · 建议 ${run.summary.suggestion}`
}

export const REVIEW_TOOLS: ToolSpec[] = [
  {
    name: 'review_get',
    description: '读取项目审片记录：kind=edit 为剪辑审查（怎么剪），kind=generate 为生成审查（生成的视频是否符合镜头要求）；不传 runId 取该类型最近一次，传 runId 取指定记录（项目档案「审片」里可见的各次记录）。返回阻断/重要/建议项、检查项、证据、修法、豁免记录与统计；没有记录时返回空。',
    permission: 'read',
    inputSchema: obj({
      kind: { type: 'string', enum: ['edit', 'generate'] },
      runId: { type: 'integer', description: '指定审片记录 id；省略取该类型最近一次' }
    }),
    async run(ctx, args) {
      const kind = args.kind === 'generate' ? 'generate' : 'edit'
      const run = args.runId != null
        ? ctx.db.review.get(ctx.projectId, Number(args.runId))
        : ctx.db.review.getLatest(ctx.projectId, kind)
      if (!run) {
        if (args.runId != null) throw new Error('审片记录不存在')
        return { summary: `还没有${kind === 'generate' ? '生成审查' : '剪辑审查'}记录；先运行 ${kind === 'generate' ? 'review_generate' : 'review_run'}。`, data: null }
      }
      const actualKind = run.kind === 'generate' ? '生成审查' : '剪辑审查'
      return {
        summary: `${summaryLine(actualKind, run)}`,
        data: run,
        warnings: run.warnings.length ? run.warnings : undefined
      }
    }
  },
  {
    name: 'review_run',
    description: '运行剪辑审查（只管怎么剪）：检查缺素材、静帧入片、镜头过短/过长、字幕超速/稀疏/缺字幕、转场违规、整片无音频、混音与剪辑时长不一致、黑场、画幅、清晰度、跨镜重复画面与衔接连贯（dHash）；vision=true 时把 dHash 报警的衔接（上一镜尾帧→下一镜首帧）与规则标红的镜头送分析模型定向复核；scope=full 时逐对相邻镜分批送模型跑全片衔接审，调用次数多。',
    permission: 'write',
    inputSchema: obj({ vision: { type: 'boolean' }, scope: { type: 'string', enum: ['targeted', 'full'] } }),
    async run(ctx, args) {
      const scope = args.scope === 'full' ? 'full' : 'targeted'
      const run = await ctx.db.review.run(ctx.projectId, ctx.settings, ctx.signal, { vision: args.vision === true || scope === 'full', scope, sessionId: ctx.sessionId })
      return {
        summary: `剪辑审查完成：阻断 ${run.summary.blocking}（未处理 ${run.summary.openBlocking}）· 重要 ${run.summary.important} · 建议 ${run.summary.suggestion}${run.model ? ` · 视觉模型 ${run.model}` : ' · 本地检查'}`,
        data: run,
        warnings: run.warnings.length ? run.warnings : undefined,
        changed: changed([{ kind: 'project', id: ctx.projectId }])
      } as ToolResult
    }
  },
  {
    name: 'review_generate',
    description: '运行生成审查（核对生成的视频是否符合生成段要求），在镜头结果登记后、进剪辑前使用。检查项：结果存在可解码、是否视频、时长与分镜一致、画幅、清晰度、黑场，以及视觉模型核对场景/人物/动作与情绪/站位与室内外关系/可读文字/画质；段内允许多个连续切镜，不把内部切镜判废。帧图长边压到 768 再发，每批最多 3 镜。shotIds 省略时审查全部镜头；知道各主体方位时可按镜头传 expectations。存在阻断项的镜头判定为判废，先按阻断项修改提示词或时长后重生成。',
    permission: 'write',
    inputSchema: obj({
      shotIds: { type: 'array', items: { type: 'integer' } },
      shots: {
        type: 'array',
        items: obj({
          outlineId: { type: 'integer' },
          expectations: {
            type: 'array',
            items: obj({
              label: { type: 'string' },
              expected: { type: 'string', enum: ['左', '中', '右', '画外'] }
            }, ['label', 'expected'])
          }
        }, ['outlineId'])
      }
    }),
    async run(ctx, args) {
      const ids = (Array.isArray(args.shotIds) ? args.shotIds : []).map((value: unknown) => Number(value)).filter((value: number) => Number.isInteger(value))
      const expectations = Array.isArray(args.shots) ? args.shots as any[] : []
      const shots = ids.length
        ? ids.map(outlineId => {
          const hit = expectations.find(item => Number(item?.outlineId) === outlineId)
          return { outlineId, expectations: Array.isArray(hit?.expectations) ? hit.expectations : undefined }
        })
        : expectations.map(item => ({ outlineId: Number(item?.outlineId), expectations: Array.isArray(item?.expectations) ? item.expectations : undefined })).filter(item => Number.isInteger(item.outlineId))
      const ffmpeg = await resolveFfmpegPath(ctx.settings)
      const run = await ctx.db.review.run(ctx.projectId, ctx.settings, ctx.signal, {
        kind: 'generate',
        shots,
        ffmpeg,
        sessionId: ctx.sessionId
      })
      const shotsWithBlocking = new Set(run.findings.filter(item => item.severity === 'blocking').map(item => item.shotId).filter(id => id != null))
      const shotsWithImportant = new Set(run.findings.filter(item => item.severity === 'important').map(item => item.shotId).filter(id => id != null))
      const total = shots.length ? shots.length : ctx.db.edit.getBundle(ctx.projectId).shots.length
      const rejected = shotsWithBlocking.size
      const review = [...shotsWithImportant].filter(id => !shotsWithBlocking.has(id)).length
      const passed = Math.max(0, total - rejected - review)
      return {
        summary: `生成审查完成：判废 ${rejected} 镜 · 需复核 ${review} 镜 · 通过 ${passed} 镜；阻断 ${run.summary.blocking} · 重要 ${run.summary.important} · 建议 ${run.summary.suggestion}${run.model ? ` · 视觉模型 ${run.model}` : ' · 本地检查'}`,
        data: run,
        warnings: run.warnings.length ? run.warnings : undefined,
        changed: changed([{ kind: 'project', id: ctx.projectId }])
      } as ToolResult
    }
  },
  {
    name: 'review_decide',
    description: '记录审片项处理结果（两类审片通用）：fixed 表示已修复，waived 表示带理由豁免，open 恢复未处理。豁免必须写 reason。',
    permission: 'write',
    inputSchema: obj({
      runId: { type: 'integer' },
      findingKey: { type: 'string' },
      status: { type: 'string', enum: ['open', 'waived', 'fixed'] },
      reason: { type: 'string' }
    }, ['runId', 'findingKey', 'status']),
    async run(ctx, args) {
      const run = ctx.db.review.decide(ctx.projectId, Number(args.runId), String(args.findingKey), args.status as any, String(args.reason || ''))
      return {
        summary: `审片项已标记为 ${String(args.status)}。`,
        data: run,
        changed: changed([], [{ kind: 'project', id: ctx.projectId }])
      } as ToolResult
    }
  }
]
