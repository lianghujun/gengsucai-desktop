import { resolveFfmpegPath } from '../components'
import { invalidateProjectPromptGates, readStoryboardState } from '../storyboard'
import type { ToolContext, ToolResult, ToolSpec } from './tools'
import { changed, obj } from './tool-helpers'

function voiceboxTranscriber(ctx: ToolContext): ((file: string, signal?: AbortSignal) => Promise<{ text: string; model?: string } | null>) | undefined {
  if (!ctx.capabilities) return undefined
  const channel = (ctx.settings?.mediaChannels || []).find(item => item.enabled && item.protocol === 'voicebox' && item.mcpServerId)
  const serverId = channel?.mcpServerId
  if (!serverId) return undefined
  return async (file, signal) => {
    if (signal?.aborted) throw new Error('已取消')
    const result = await ctx.capabilities!.callMcp(serverId, 'voicebox_transcribe', { audio_path: file, language: 'zh' }, {
      projectId: ctx.projectId,
      turnId: ctx.turnId,
      autonomy: ctx.settings.agent?.autonomy
    })
    if (result.isError) throw new Error(String(result.text || '').trim() || '本地转写失败')
    const data: any = result.data || {}
    return { text: String(data.text ?? '').trim(), ...(data.model ? { model: String(data.model) } : {}) }
  }
}

function summaryLine(kind: string, run: { summary: { blocking: number; openBlocking: number; important: number; suggestion: number } }): string {
  return `${kind}：阻断 ${run.summary.blocking}（未处理 ${run.summary.openBlocking}）· 重要 ${run.summary.important} · 建议 ${run.summary.suggestion}`
}

export const REVIEW_TOOLS: ToolSpec[] = [
  {
    name: 'review_get',
    description: '读取项目审片记录：kind=edit 为剪辑审查（怎么剪），kind=generate 为生成审查（生成的视频是否符合镜头要求）；不传 runId 取该类型最近一次，传 runId 取指定记录（项目档案「审片」里可见的各次记录）。返回阻断/重要/建议项、检查项、证据、修法、豁免记录、统计、coverage（生成审查覆盖的镜头→采用结果编号）与 stale（剪辑审查后装配又被修改则为 true，需重新 review_run）；没有记录时返回空。',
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
      const staleNote = run.stale ? ` · 记录已过期（基于装配 v${run.editVersion}）` : ''
      const warnings = [...run.warnings, ...(run.stale ? ['成片装配已修改，当前剪辑审查已过期；重新运行 review_run'] : [])]
      return {
        summary: `${summaryLine(actualKind, run)}${staleNote}`,
        data: run,
        warnings: warnings.length ? warnings : undefined
      }
    }
  },
  {
    name: 'review_run',
    description: '运行剪辑审查（只管怎么剪）：检查缺素材、静帧入片、镜头过短/过长、字幕超速/稀疏/缺字幕、转场违规（非硬切转场不短于相邻较短镜头会被渲染截短判重要；超过相邻较短镜头一半或覆盖第一句台词显式起点判建议）、整片无音频、混音与剪辑时长不一致、黑场、画幅、清晰度、跨镜重复画面与衔接连贯（dHash）；vision=true 时把 dHash 报警的衔接（上一镜尾帧→下一镜首帧）与规则标红的镜头送分析模型定向复核；scope=full 时逐对相邻镜分批送模型跑全片衔接审，调用次数多；视觉审片批次失败时写重要项 `vision-incomplete`，不把未审当作通过（需重跑审查或按理由豁免）。',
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
    description: '运行生成审查（核对生成的视频是否符合生成段要求），在镜头结果登记后、进剪辑前使用。检查项：结果存在可解码、是否视频、时长与分镜一致、画幅、清晰度、黑场、音轨有无与台词镜头音量（带台词但无音轨或几乎静音判阻断，台词镜头音量偏低判重要），台词时长覆盖（silencedetect 检测到的有效语音明显短于台词估算时提醒可能漏读或截断，开口过晚或收尾静音过长时提醒核对停顿/留白），以及视觉模型核对场景/人物/动作与情绪/站位与室内外关系/可读文字/画质（带上场次状态表的空间/站位/服装/道具/光线/时间作连续性依据，并核对镜头契约 beforeState/afterState/must/forbid 的必须项、禁止项与镜前镜后状态，明显违背用 gen-contract-mismatch 报告；配好 VoiceBox 通道时用本地 Whisper 转写，把转写文字与分镜台词一起交给视觉模型判断是否明显漏读、截断、说错或替换，由模型决定是否给 `gen-dialogue-mismatch`，不做代码 bigram/关键词覆盖率判断；同音误识或转写缺失可能误判，需听审确认；有台词时核对说话人入画和可见口部是否处于说话状态，明显不符给 `gen-lip-mismatch`，只按采样帧粗判）；段内允许多个连续切镜，不把内部切镜判废。每次把 coverage（镜头→采用结果+提示词/台词/承接指纹）写入记录，shot_progress 只认覆盖当前采用结果且指纹与当前镜头一致的审片；改提示词、台词或承接后旧审片自动失效需重审；不做多人声纹分离与逐字口型对时。帧图长边压到 768 再发，每批最多 3 镜。shotIds 省略时审查全部镜头；知道各主体方位时可按镜头传 expectations。存在阻断项的镜头判定为判废，先按阻断项修改提示词、时长或通道后重生成；视觉审查批次失败时按涉及镜头写重要项 `gen-vision-incomplete`，不把未审查当作通过（需重跑审查或按理由豁免）。',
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
        sessionId: ctx.sessionId,
        transcribe: voiceboxTranscriber(ctx)
      })
      const shotsWithBlocking = new Set(run.findings.filter(item => item.severity === 'blocking').map(item => item.shotId).filter(id => id != null))
      const shotsWithImportant = new Set(run.findings.filter(item => item.severity === 'important').map(item => item.shotId).filter(id => id != null))
      const total = shots.length ? shots.length : ctx.db.edit.getBundle(ctx.projectId).shots.length
      const rejected = shotsWithBlocking.size
      const review = [...shotsWithImportant].filter(id => !shotsWithBlocking.has(id)).length
      const passed = Math.max(0, total - rejected - review)
      let invalidatedNote = ''
      if (shotsWithBlocking.size && ctx.taskWorkspace) {
        const storyboard = readStoryboardState(ctx.db, ctx.taskWorkspace, ctx.projectId)
        const keys = storyboard.shots
          .filter(item => shotsWithBlocking.has(Number(item.outlineId)) && item.shotKey)
          .map(item => item.shotKey)
        const reason = `生成审查阻断：${run.findings.filter(item => item.severity === 'blocking' && item.shotId != null).slice(0, 2).map(item => item.title).join('；')}`
        const invalidated = keys.length ? invalidateProjectPromptGates(ctx.taskWorkspace, ctx.projectId, reason, keys) : 0
        if (invalidated) invalidatedNote = `；已把 ${invalidated} 镜提示词审读标记为待复核，改好提示词/契约并重新登记审读后再生成`
      }
      const warnings = [...run.warnings]
      if (invalidatedNote) warnings.push(invalidatedNote.replace(/^；/, ''))
      return {
        summary: `生成审查完成：判废 ${rejected} 镜 · 需复核 ${review} 镜 · 通过 ${passed} 镜；阻断 ${run.summary.blocking} · 重要 ${run.summary.important} · 建议 ${run.summary.suggestion}${run.model ? ` · 视觉模型 ${run.model}` : ' · 本地检查'}${invalidatedNote}`,
        data: run,
        warnings: warnings.length ? warnings : undefined,
        changed: changed([{ kind: 'project', id: ctx.projectId }])
      } as ToolResult
    }
  },
  {
    name: 'review_decide',
    description: '记录审片项处理结果（两类审片通用）：fixed 表示已修复，waived 表示带理由豁免，open 恢复未处理。豁免必须写 reason。支持 findingKey 单条或 findingKeys 批量处理同一审片记录；批量整批校验后写入，任一 key 不存在则不写入。',
    permission: 'write',
    inputSchema: obj({
      runId: { type: 'integer' },
      findingKey: { type: 'string' },
      findingKeys: { type: 'array', items: { type: 'string' }, description: '批量处理的审片项 key；与 findingKey 可同用' },
      status: { type: 'string', enum: ['open', 'waived', 'fixed'] },
      reason: { type: 'string' }
    }, ['runId', 'status']),
    async run(ctx, args) {
      const single = args.findingKey != null ? String(args.findingKey).trim() : ''
      const batch = Array.isArray(args.findingKeys) ? args.findingKeys.map(value => String(value || '').trim()) : []
      const keys = [...new Set([single, ...batch].filter(Boolean))]
      if (!keys.length) throw new Error('缺少 findingKey 或 findingKeys')
      const run = keys.length === 1
        ? ctx.db.review.decide(ctx.projectId, Number(args.runId), keys[0], args.status as any, String(args.reason || ''))
        : ctx.db.review.decideMany(ctx.projectId, Number(args.runId), keys, args.status as any, String(args.reason || ''))
      return {
        summary: keys.length > 1 ? `已批量标记 ${keys.length} 个审片项为 ${String(args.status)}。` : `审片项已标记为 ${String(args.status)}。`,
        data: run,
        changed: changed([], [{ kind: 'project', id: ctx.projectId }])
      } as ToolResult
    }
  }
]
