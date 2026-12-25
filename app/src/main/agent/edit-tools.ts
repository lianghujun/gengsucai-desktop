import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { ToolResult, ToolSpec } from './tools'
import { changed, clipEntity, obj } from './tool-helpers'
import { mediaUrl } from '../../shared/media-url'
import { resolveFfmpegPath } from '../components'
import { grabFrame } from '../edit-render'
import { editUpdateCommand } from '../commands/edit'
import { submitEditRenderCommand } from '../commands/render'
import { cancelTask } from '../tasks'
import { EDIT_SUBTITLE_TIMING_MAX } from '../../shared/ai'

const EFFECTS_SCHEMA = obj({
  speed: { type: 'number', description: '0.25–4，默认 1；2 为二倍速' },
  zoom: { type: 'number', description: '1–3，画面放大倍数' },
  zoomX: { type: 'number', description: '-50–50，放大取景中心横向偏移（百分比）' },
  zoomY: { type: 'number', description: '-50–50，放大取景中心纵向偏移（百分比）' },
  brightness: { type: 'number', description: '-100–100，亮度百分比，0 为原样' },
  contrast: { type: 'number', description: '-100–100，对比度百分比，0 为原样' },
  saturation: { type: 'number', description: '-100–100，饱和度百分比，-100 去色，0 为原样' },
  motion: { type: 'string', enum: ['none', 'pushin', 'pullout', 'panleft', 'panright'], description: '整段运镜：none 固定、pushin 推近、pullout 拉远、panleft 画面左移、panright 画面右移' },
  speedCurve: { type: 'string', enum: ['none', 'up', 'down'], description: '变速曲线：none 匀速、up 渐快（0.6→1.4 倍）、down 渐慢，平均速度仍由 speed 决定、时长不变' },
  lut: { type: 'string', description: '项目内 3D LUT 文件名（.cube）；空字符串表示不用，只影响渲染成片' },
  color: { type: 'string', enum: ['none', 'warm', 'cool', 'mono'] },
  fill: { type: 'boolean', description: '画幅：false 默认按比例适配、比例不符时留边；true 放大裁切填满画布（会裁掉边缘）' }
})

const SEGMENT_SCHEMA = obj({
  id: { type: 'string', description: '已有片段编号；新增片段可省略' },
  takeResultId: { type: ['integer', 'null'] },
  inMs: { type: 'integer' },
  outMs: { type: 'integer' },
  transition: { type: 'string', enum: ['cut', 'dissolve', 'fade', 'wipeleft', 'wiperight', 'slideleft', 'slideright', 'zoomin'] },
  transitionMs: { type: 'integer' },
  subtitle: { type: 'string' },
  effects: EFFECTS_SCHEMA,
  audio: { type: 'string', enum: ['mix', 'native'], description: 'mix=只用声音时间线；native=保留该段视频原生声，混音自动压低' },
  subtitleTiming: {
    type: ['array', 'null'],
    maxItems: EDIT_SUBTITLE_TIMING_MAX,
    items: obj({ startMs: { type: 'integer' } }, ['startMs']),
    description: '逐句字幕起点（相对本段，按字幕行顺序）；null 表示按台词起点或时长自动分配'
  }
})

const OVERLAY_KEYFRAME_SCHEMA = obj({
  tMs: { type: 'integer', description: '相对叠加层起点的毫秒，0 到叠加时长之间' },
  xPct: { type: 'number' },
  yPct: { type: 'number' },
  widthPct: { type: 'number', description: '视频/图片层宽度；文字层忽略动画宽度' },
  opacity: { type: 'number' },
  fontPct: { type: 'number', description: '文字字号（短边百分比），文字层动画用' }
}, ['tMs'])

const FREE_CLIP_SCHEMA = obj({
  id: { type: 'string', description: '已有帧段编号；省略为新增' },
  startMs: { type: 'integer', description: '主轨绝对起点毫秒；与其他块重叠时渲染按起点顺序顺延' },
  takeResultId: { type: ['integer', 'null'], description: '帧段使用的镜头生成结果（新增必填）' },
  inMs: { type: 'integer', description: '素材入点毫秒' },
  outMs: { type: 'integer', description: '素材出点毫秒' },
  label: { type: 'string', description: '展示名，例如“副本 · 第6镜”' },
  sourceOutlineId: { type: ['integer', 'null'], description: '来源镜头；省略时按 takeResultId 反推' },
  transition: { type: 'string', enum: ['cut', 'dissolve', 'fade', 'wipeleft', 'wiperight', 'slideleft', 'slideright', 'zoomin'] },
  transitionMs: { type: 'integer' },
  subtitle: { type: 'string' },
  effects: EFFECTS_SCHEMA,
  audio: { type: 'string', enum: ['mix', 'native'] }
})

const OVERLAY_SCHEMA = obj({
  id: { type: 'string', description: '已有叠加层编号；省略为新增' },
  kind: { type: 'string', enum: ['video', 'image', 'text'] },
  track: { type: 'integer', description: '1–3，数字越大越靠上层' },
  startMs: { type: 'integer' },
  endMs: { type: 'integer' },
  takeResultId: { type: ['integer', 'null'], description: '复用项目内镜头结果作为叠加素材' },
  relPath: { type: 'string', description: '项目/工作区内视频或图片相对路径；与 takeResultId 二选一。本机素材先用 edit_media_import 导入' },
  inMs: { type: 'integer', description: '视频叠加素材的入点' },
  text: { type: 'string', description: '文字叠加内容' },
  xPct: { type: 'number', description: '中心横向位置 0–100' },
  yPct: { type: 'number', description: '中心纵向位置 0–100' },
  widthPct: { type: 'number', description: '画面宽度百分比 5–100' },
  opacity: { type: 'number', description: '0.05–1' },
  fontPct: { type: 'number', description: '文字字号，短边百分比 2–20' },
  color: { type: 'string', description: '文字颜色 #RRGGBB' },
  fadeInMs: { type: 'integer' },
  fadeOutMs: { type: 'integer' },
  keyframes: {
    type: ['array', 'null'],
    maxItems: 24,
    items: OVERLAY_KEYFRAME_SCHEMA,
    description: '动画关键帧（按 tMs 自动排序）：传数组即整体替换；传 null 或 [] 清除动画。没有关键帧时用上面的静态位置/尺寸/透明度'
  }
})

export const EDIT_TOOLS: ToolSpec[] = [
  {
    name: 'edit_get',
    description: '读取项目成片装配：镜头顺序、每个镜头的选条、入出点、转场、字幕、可用生成结果、总时长与版本，并返回 renders（最近终版/预览成片记录及 stale、reasons、fileExists：剪辑、声音时间线/混音或输出设置变动后旧成片标为过期，需重新渲染再交付）。改剪辑前先用它对齐现状。默认生成的字幕跟随镜头台词自动更新，手动改过的字幕固定不变（subtitleSource 为 null）。拆分后的原镜头默认隐藏、不计入主轨；includeHidden=true 时一并返回（hidden 标记），用于还原或核对。',
    permission: 'read',
    inputSchema: obj({ includeHidden: { type: 'boolean', description: '一并返回被拆分隐藏的镜头' } }),
    async run(ctx, args) {
      const bundle = ctx.db.edit.getBundle(ctx.projectId, { includeHidden: args.includeHidden === true })
      const renders = ctx.db.edit.renderState(ctx.projectId, { subtitle: ctx.settings.subtitle, render: ctx.settings.render })
      const hidden = bundle.shots.filter(shot => shot.hidden).length
      const renderBrief = renders.final
        ? `终版成片${renders.final.stale ? `已过期（${renders.final.reasons.slice(0, 2).join('；')}）` : '为最新'}`
        : '尚无终版成片'
      return {
        summary: `成片装配 v${bundle.version} · ${bundle.shots.length - hidden} 镜${hidden ? ` · 隐藏 ${hidden} 镜` : ''} · ${(bundle.totalMs / 1000).toFixed(1)}s · ${renderBrief}`,
        data: { ...bundle, renders }
      }
    }
  },
  {
    name: 'edit_update',
    description: '修改成片装配：按 outlineId 更新成片起点、选条、入出点、转场（硬切/叠化/淡入/划像/推拉/变焦）、字幕、逐句字幕时间、片段效果（变速与变速曲线、放大取景与运镜、亮度/对比/饱和、LUT、色调）与原生声开关；一个镜头可提交 segments 数组拆成多段，每段独立选条、入出点、转场、字幕与效果。startMs 决定镜头在成片里的绝对位置，可留黑场、可重排；与其他镜头重叠时按起点顺序顺延。clips 管理主轨上的独立帧段（如复制出的帧段）：带 id 修改/无 id 新增，removeClipIds 删除，帧段与镜头分段互不影响。全片字幕样式（字号/距底/描边/字体/颜色/位置）属于输出设置，用 edit_output_set 改。转场会同步回镜头调度。必须带 baseVersion；版本不一致会拒绝，先 edit_get。reset=true 时按当前大纲重建默认剪辑（叠加层保留、帧段清空）。hidden 用于拆分后的原镜头：true 退出主轨，false 还原（配合 removeClipIds 清理拆出的帧段）。',
    permission: 'write',
    inputSchema: obj({
      baseVersion: { type: 'integer' },
      reset: { type: 'boolean' },
      clips: {
        type: 'array',
        items: FREE_CLIP_SCHEMA,
        description: '独立帧段增改；无 id 为新帧段（需 takeResultId）'
      },
      removeClipIds: {
        type: 'array',
        items: { type: 'string' },
        description: '要删除的帧段编号'
      },
      shots: {
        type: 'array',
        items: obj({
          outlineId: { type: 'integer' },
          startMs: { type: 'integer', description: '成片起点毫秒，允许留黑场与调整顺序；重叠时按起点顺序顺延' },
          takeResultId: { type: ['integer', 'null'] },
          inMs: { type: 'integer' },
          outMs: { type: 'integer' },
          transition: { type: 'string', enum: ['cut', 'dissolve', 'fade', 'wipeleft', 'wiperight', 'slideleft', 'slideright', 'zoomin'] },
          transitionMs: { type: 'integer', description: '叠化/淡入/划像时长，100–1500ms；硬切忽略' },
          subtitle: { type: 'string', description: '本镜字幕文本，换行分段；空字符串表示不显示字幕。手动写入后固定，不再随台词自动更新' },
          effects: EFFECTS_SCHEMA,
          audio: { type: 'string', enum: ['mix', 'native'] },
          subtitleTiming: {
            type: ['array', 'null'],
            maxItems: EDIT_SUBTITLE_TIMING_MAX,
            items: obj({ startMs: { type: 'integer' } }, ['startMs'])
          },
          segments: {
            type: ['array', 'null'],
            items: SEGMENT_SCHEMA,
            description: '把一个镜头拆成多段时提交完整数组；null 或省略表示按单段处理'
          },
          hidden: { type: 'boolean', description: 'true 退出主轨（拆分后），false 还原' }
        }, ['outlineId'])
      }
    }),
    async run(ctx, args) {
      const result = await editUpdateCommand({
        db: ctx.db,
        settings: ctx.settings,
        projectId: ctx.projectId,
        patch: {
          baseVersion: args.baseVersion == null ? undefined : Number(args.baseVersion),
          reset: args.reset === true,
          shots: Array.isArray(args.shots) ? args.shots as any : undefined,
          clips: Array.isArray(args.clips) ? args.clips as any : undefined,
          removeClipIds: Array.isArray(args.removeClipIds) ? args.removeClipIds.map(String) : undefined
        },
        requireBaseVersion: true,
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      const bundle = result.bundle
      return {
        summary: `成片装配已更新到 v${bundle.version}：${bundle.shots.length} 镜${bundle.clips.length ? `、${bundle.clips.length} 个独立帧段` : ''}，${(bundle.totalMs / 1000).toFixed(1)}s。${result.warnings.length ? `（${result.warnings.length} 条提醒）` : ''}`,
        data: bundle,
        warnings: result.warnings.length ? result.warnings : undefined,
        changed: result.changed
      } as ToolResult
    }
  },
  {
    name: 'edit_validate',
    description: '校验成片装配：选条与文件是否存在、缺视频/首帧（不阻断，列在 missing 并提醒将渲染为空镜黑场）、入出点、转场限制与整片未剪辑提醒。返回 error/warning/missing；有 error 不能渲染。',
    permission: 'read',
    inputSchema: obj({}),
    async run(ctx) {
      const result = ctx.db.edit.validate(ctx.projectId)
      return {
        summary: result.ready ? `成片装配可渲染${result.warnings.length ? `，${result.warnings.length} 条提醒` : ''}` : `成片装配有 ${result.errors.length} 个阻断项`,
        data: result,
        warnings: result.warnings.length ? result.warnings : undefined
      }
    }
  },
  {
    name: 'edit_output_set',
    description: '输出设置：字幕样式（字号/距底/描边/字体/颜色/位置）、画面预设、画质档、烧录字幕、预览分辨率、封面帧。立即保存，影响之后所有项目的预览与成片；封面时间在渲染时用 coverMs 指定。对应成片工作台右侧「输出」栏。',
    permission: 'write',
    inputSchema: obj({
      subtitleSizePct: { type: 'number', description: '字幕字号，短边百分比 2–10' },
      subtitleBottomPct: { type: 'number', description: '字幕距底，高度百分比 1–80' },
      subtitleStroke: { type: 'number', description: '字幕描边宽度 0–5' },
      subtitleFont: { type: 'string', description: '字幕字体：Microsoft YaHei / SimHei / SimSun / KaiTi / Arial；空字符串表示默认' },
      subtitleColor: { type: 'string', description: '字幕颜色，#RRGGBB' },
      subtitlePosition: { type: 'string', enum: ['bottom', 'middle', 'top'], description: '字幕位置：底部/中间/顶部（距底参数只对底部生效）' },
      preset: { type: 'string', enum: ['project', 'landscape1080', 'vertical1080', 'landscape720', 'square1080'] },
      quality: { type: 'string', enum: ['small', 'standard', 'high'] },
      burnSubtitles: { type: 'boolean' },
      previewFull: { type: 'boolean' },
      cover: { type: 'boolean', description: '开启后 renderVideo 请求里带 coverMs 时导出封面帧' }
    }),
    async run(ctx, args) {
      if (!ctx.updateSettings) throw new Error('当前环境不支持修改输出设置')
      const subtitle: Record<string, unknown> = {}
      if (args.subtitleSizePct !== undefined) subtitle.sizePct = Number(args.subtitleSizePct)
      if (args.subtitleBottomPct !== undefined) subtitle.bottomPct = Number(args.subtitleBottomPct)
      if (args.subtitleStroke !== undefined) subtitle.stroke = Number(args.subtitleStroke)
      if (args.subtitleFont !== undefined) subtitle.font = String(args.subtitleFont)
      if (args.subtitleColor !== undefined) subtitle.color = String(args.subtitleColor)
      if (args.subtitlePosition !== undefined) subtitle.position = String(args.subtitlePosition)
      const render: Record<string, unknown> = {}
      if (args.preset !== undefined) render.preset = String(args.preset)
      if (args.quality !== undefined) render.quality = String(args.quality)
      if (args.burnSubtitles !== undefined) render.burnSubtitles = args.burnSubtitles === true
      if (args.previewFull !== undefined) render.previewFull = args.previewFull === true
      if (args.cover !== undefined) render.cover = args.cover === true
      if (!Object.keys(subtitle).length && !Object.keys(render).length) throw new Error('没有要修改的输出参数')
      const next = ctx.updateSettings({
        ...(Object.keys(subtitle).length ? { subtitle: subtitle as any } : {}),
        ...(Object.keys(render).length ? { render: render as any } : {})
      })
      return {
        summary: `输出设置已更新：字幕 ${next.subtitle.sizePct}% / 距底 ${next.subtitle.bottomPct}% / 描边 ${next.subtitle.stroke} / ${next.subtitle.font || '默认字体'} / ${next.subtitle.color} / ${next.subtitle.position === 'bottom' ? '底部' : next.subtitle.position === 'top' ? '顶部' : '中间'}；画面 ${next.render.preset}、画质 ${next.render.quality}${next.render.cover ? '、导出封面' : ''}${next.render.burnSubtitles ? '' : '、不烧字幕'}。`,
        data: { subtitle: next.subtitle, render: next.render },
        changed: changed([], [{ kind: 'project', id: ctx.projectId }])
      } as ToolResult
    }
  },
  {
    name: 'edit_render',
    description: '按当前成片装配渲染 MP4 与 SRT。preview=true 输出预览（默认半分辨率），preview=false 输出终版。提交前校验装配，校验通过后作为可恢复任务进入任务队列，在独立执行进程中渲染，可在任务队列查看进度或取消，应用重启后按提交时的装配快照重新执行。完整渲染会复用未改动镜头的转码缓存（仅重转改过的镜头），完成后记为最近预览/终版输出；之后改动剪辑、声音时间线/混音或输出设置，旧成片会在 edit_get/shot_progress 中标记过期，需重新渲染再交付；只渲染指定镜头或区间不更新成片记录。分辨率与画质默认取全局导出设置（preset/quality），可单独覆盖；可只渲染指定镜头或时间区间，可覆盖帧率，可顺带导出封面帧。字幕样式、是否烧录与文字叠加同样取自全局设置。使用镜头选中的视频结果；没有视频时用首帧静帧；视频和首帧都没有时按该镜时长渲染空镜黑场并给出提醒。会套用声音时间线音频与标记为 native 的原生声。',
    permission: 'write',
    inputSchema: obj({
      preview: { type: 'boolean' },
      preset: { type: 'string', enum: ['project', 'landscape1080', 'vertical1080', 'landscape720', 'square1080'], description: '输出尺寸：project=跟随项目；其余为固定尺寸' },
      quality: { type: 'string', enum: ['small', 'standard', 'high'], description: '画质档：省空间/标准/高清' },
      shotIds: { type: 'array', items: { type: 'integer' }, description: '只渲染这些镜头（按装配顺序），用于单镜/分组快速预览' },
      fromMs: { type: 'integer', description: '区间起点（成片时间）' },
      toMs: { type: 'integer', description: '区间终点（成片时间）' },
      fps: { type: 'integer', description: '覆盖帧率 12–60；省略用装配帧率' },
      crf: { type: 'integer', description: 'H.264 画质 0–51，越小越清晰；省略按 quality 档' },
      coverMs: { type: 'integer', description: '额外导出该时间点的封面 PNG' }
    }),
    async run(ctx, args) {
      const preview = args.preview !== false
      const job = submitEditRenderCommand({
        db: ctx.db,
        projectId: ctx.projectId,
        options: {
          preview,
          preset: args.preset == null ? undefined : String(args.preset) as any,
          quality: args.quality == null ? undefined : String(args.quality) as any,
          fps: args.fps == null ? undefined : Number(args.fps),
          crf: args.crf == null ? undefined : Number(args.crf),
          shotIds: Array.isArray(args.shotIds) ? args.shotIds.map(Number) : undefined,
          fromMs: args.fromMs == null ? undefined : Number(args.fromMs),
          toMs: args.toMs == null ? undefined : Number(args.toMs),
          coverMs: args.coverMs == null ? undefined : Number(args.coverMs)
        },
        settings: ctx.settings,
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId },
        sessionId: ctx.sessionId
      })
      const onAbort = () => { cancelTask(job.jobId) }
      if (ctx.signal.aborted) cancelTask(job.jobId)
      else ctx.signal.addEventListener('abort', onAbort, { once: true })
      try {
        const result = await job.done
        const coverUrl = result.coverRelPath ? mediaUrl(path.join(ctx.db.root, result.coverRelPath)) : null
        return {
          summary: `${preview ? '预览' : '成片'}已渲染：${result.relPath}（${result.shots} 镜，${(result.durationMs / 1000).toFixed(1)}s）${result.coverRelPath ? '，封面已导出' : ''}${result.warnings.length ? `；${result.warnings.length} 条提醒` : ''}`,
          data: { ...result, coverUrl },
          warnings: result.warnings.length ? result.warnings : undefined,
          changed: changed([
            { kind: 'artifact', id: result.relPath, label: preview ? '成片预览' : '成片' },
            ...(result.coverRelPath ? [{ kind: 'artifact' as const, id: result.coverRelPath, label: '封面' }] : [])
          ])
        } as ToolResult
      } finally {
        ctx.signal.removeEventListener('abort', onAbort)
      }
    }
  },
  {
    name: 'edit_undo',
    description: '撤销最近一次成片工作台修改，成片装配（镜头、入出点、转场、字幕、分段、效果、叠加层）与混音（音频片段、总输出）共用同一条历史。',
    permission: 'write',
    inputSchema: obj({}),
    async run(ctx) {
      const bundle = ctx.db.edit.undo(ctx.projectId)
      return {
        summary: `已撤销剪辑修改；当前 v${bundle.version}，${bundle.shots.length} 镜。`,
        data: bundle,
        changed: changed([], [{ kind: 'project', id: ctx.projectId }])
      } as ToolResult
    }
  },
  {
    name: 'edit_redo',
    description: '重做最近一次撤销的成片工作台修改（装配与混音共用同一条历史）。',
    permission: 'write',
    inputSchema: obj({}),
    async run(ctx) {
      const bundle = ctx.db.edit.redo(ctx.projectId)
      return {
        summary: `已重做剪辑修改；当前 v${bundle.version}，${bundle.shots.length} 镜。`,
        data: bundle,
        changed: changed([], [{ kind: 'project', id: ctx.projectId }])
      } as ToolResult
    }
  },
  {
    name: 'edit_media_import',
    description: '把本机（或会话工作区）的视频/图片复制进项目 ai-projects/<id>/imports，返回 relPath 与应用内地址，供 edit_overlay_add 的 relPath 使用。用于把外部素材叠进成片，不依赖镜头生成结果；复制后删除原文件不影响项目。',
    permission: 'write',
    inputSchema: obj({
      files: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'string' }, description: '媒体文件绝对路径，或会话工作区相对路径' }
    }, ['files']),
    async run(ctx, args) {
      const list = (Array.isArray(args.files) ? args.files : []).map((item: unknown) => String(item || '').trim()).filter(Boolean)
      if (!list.length) throw new Error('需要 files 数组')
      const dir = `ai-projects/${ctx.projectId}/imports`
      fs.mkdirSync(path.join(ctx.db.root, dir), { recursive: true })
      const files: { kind: 'video' | 'image'; relPath: string; url: string; name: string }[] = []
      for (const raw of list) {
        let filePath = raw
        if (!path.isAbsolute(filePath)) {
          if (!ctx.taskWorkspace) throw new Error('相对路径需要会话工作区；请传绝对路径')
          const handle = ctx.taskWorkspace.ensure(ctx.sessionId, ctx.projectId)
          filePath = path.resolve(handle.dir, raw)
          if (!filePath.startsWith(path.resolve(handle.dir) + path.sep)) throw new Error('工作区路径越界')
        }
        if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) throw new Error(`文件不存在：${raw}`)
        const ext = path.extname(filePath).toLowerCase()
        const kind: 'video' | 'image' | null = /\.(mp4|mov|webm|mkv|m4v|avi)$/.test(ext)
          ? 'video'
          : /\.(png|jpe?g|webp|bmp)$/.test(ext) ? 'image' : null
        if (!kind) throw new Error(`只接受视频或图片：${raw}`)
        if (fs.statSync(filePath).size > 2 * 1024 * 1024 * 1024) throw new Error(`文件超过 2GB：${raw}`)
        const base = path.basename(filePath, path.extname(filePath)).replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 40) || 'media'
        const relPath = `${dir}/${crypto.randomUUID().slice(0, 8)}-${base}${ext}`
        fs.copyFileSync(filePath, path.join(ctx.db.root, relPath))
        files.push({ kind, relPath, url: mediaUrl(path.join(ctx.db.root, relPath)), name: path.basename(filePath) })
      }
      return {
        summary: `已导入 ${files.length} 个媒体到项目：${files.slice(0, 3).map(file => file.name).join('、')}${files.length > 3 ? ' 等' : ''}。`,
        data: { files },
        changed: changed([], [{ kind: 'project', id: ctx.projectId }])
      } as ToolResult
    }
  },
  {
    name: 'edit_overlay_add',
    description: '添加画面叠加层（批量）：文字、图片或视频，按时间窗叠在主画面上，用于片头/片尾卡、标题、下三分之一、水印、画中画。track 越大越靠上层。本机素材先用 edit_media_import 导入再传 relPath。可用 keyframes 做位置/尺寸/透明度动画。',
    permission: 'write',
    inputSchema: obj({
      overlays: { type: 'array', minItems: 1, maxItems: 12, items: OVERLAY_SCHEMA }
    }, ['overlays']),
    async run(ctx, args) {
      const list = Array.isArray(args.overlays) ? args.overlays : []
      if (!list.length) throw new Error('需要 overlays 数组')
      const result = await editUpdateCommand({
        db: ctx.db,
        settings: ctx.settings,
        projectId: ctx.projectId,
        patch: { overlays: list.map((item: any) => ({ ...item, id: undefined })) },
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      return {
        summary: `已添加 ${list.length} 个叠加层；当前 ${result.bundle.overlays.length} 个。`,
        data: result.bundle,
        warnings: result.warnings.length ? result.warnings : undefined,
        changed: result.changed
      } as ToolResult
    }
  },
  {
    name: 'edit_overlay_update',
    description: '修改已有叠加层（批量）：按 id 更新起止、轨道 1–3、位置、尺寸、透明度、文字、淡入淡出与动画关键帧（传数组整体替换，传 null 清除）。',
    permission: 'write',
    inputSchema: obj({
      overlays: { type: 'array', minItems: 1, maxItems: 12, items: OVERLAY_SCHEMA }
    }, ['overlays']),
    async run(ctx, args) {
      const list = Array.isArray(args.overlays) ? args.overlays : []
      if (!list.length) throw new Error('需要 overlays 数组')
      for (const item of list as any[]) if (!item.id) throw new Error('edit_overlay_update 需要每个叠加层带 id')
      const result = await editUpdateCommand({
        db: ctx.db,
        settings: ctx.settings,
        projectId: ctx.projectId,
        patch: { overlays: list },
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      return {
        summary: `已更新 ${list.length} 个叠加层；当前 ${result.bundle.overlays.length} 个。`,
        data: result.bundle,
        warnings: result.warnings.length ? result.warnings : undefined,
        changed: result.changed
      } as ToolResult
    }
  },
  {
    name: 'edit_overlay_remove',
    description: '删除叠加层（批量）。',
    permission: 'write',
    inputSchema: obj({
      ids: { type: 'array', minItems: 1, maxItems: 24, items: { type: 'string' } }
    }, ['ids']),
    async run(ctx, args) {
      const ids = (Array.isArray(args.ids) ? args.ids : []).map(String).filter(Boolean)
      if (!ids.length) throw new Error('需要 ids')
      const result = await editUpdateCommand({
        db: ctx.db,
        settings: ctx.settings,
        projectId: ctx.projectId,
        patch: { removeOverlayIds: ids },
        actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
      })
      return {
        summary: `已删除 ${ids.length} 个叠加层；当前 ${result.bundle.overlays.length} 个。`,
        data: result.bundle,
        warnings: result.warnings.length ? result.warnings : undefined,
        changed: result.changed
      } as ToolResult
    }
  },
  {
    name: 'frame_grab',
    description: '从镜头结果或指定视频抽一帧 PNG（任意毫秒），用于核对入出点、转场衔接与画面细节。写到项目 renders 目录。',
    permission: 'read',
    inputSchema: obj({
      takeResultId: { type: 'integer', description: '指定生成结果编号' },
      shotId: { type: 'integer', description: '指定镜头编号，默认取该镜最新视频结果' },
      relPath: { type: 'string', description: '直接指定项目内视频相对路径' },
      atMs: { type: 'integer', description: '抽帧时间点（源视频时间）' }
    }, ['atMs']),
    async run(ctx, args) {
      const ffmpeg = await resolveFfmpegPath(ctx.settings)
      if (!ffmpeg) throw new Error('未找到 FFmpeg，请先在设置中登记')
      const result = await grabFrame(ctx.db.db, ctx.db.root, ctx.projectId, {
        ffmpeg,
        takeResultId: args.takeResultId == null ? undefined : Number(args.takeResultId),
        shotId: args.shotId == null ? undefined : Number(args.shotId),
        relPath: args.relPath == null ? undefined : String(args.relPath),
        atMs: Number(args.atMs)
      })
      return {
        summary: `已抽帧：${result.relPath}`,
        data: { ...result, url: mediaUrl(result.absPath) },
        changed: changed([{ kind: 'artifact', id: result.relPath, label: '抽帧' }])
      } as ToolResult
    }
  },
  {
    name: 'edit_shot_split',
    description: '把主轨上的一个镜头按切点拆成多个独立帧段（不改变分镜）：原镜头退出主轨（hidden），切出的帧段各自独立可移动/删除。cuts 为相对镜头起点的毫秒（1–2 个，升序，每段至少 0.5 秒）；返回新增帧段编号。还原用 edit_update（hidden:false + removeClipIds）。',
    permission: 'write',
    inputSchema: obj({
      outlineId: { type: 'integer' },
      cuts: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'integer' }, description: '相对镜头起点的切点毫秒，升序' }
    }, ['outlineId', 'cuts']),
    async run(ctx, args) {
      const cuts = (Array.isArray(args.cuts) ? args.cuts : []).map((value: unknown) => Number(value)).filter((value: number) => Number.isInteger(value))
      const result = ctx.db.edit.splitShotToClips(ctx.projectId, Number(args.outlineId), cuts)
      const created = result.clipIds.map(id => clipEntity(id))
      return {
        summary: `已把镜头 ${Number(args.outlineId)} 拆成 ${result.clipIds.length} 个独立帧段，原镜头已退出主轨（分镜不变）。`,
        data: { bundle: result.bundle, clipIds: result.clipIds },
        changed: changed(created, [{ kind: 'project', id: ctx.projectId }])
      } as ToolResult
    }
  },

]
