import path from 'node:path'
import fs from 'node:fs'
import type { ToolChangeSet, ToolContext, ToolEntityRef, ToolResult, ToolSpec } from './tools'
import type { AiTimelineLane } from '../../shared/ai'
import { renderMixdown } from '../timeline-mix'
import { resolveFfmpegPath } from '../components'
import { mediaUrl } from '../../shared/media-url'

const LANES: AiTimelineLane[] = ['dialogue', 'ambient', 'music', 'sfx']
const LANE_LABEL: Record<AiTimelineLane, string> = { dialogue: '台词', ambient: '背景', music: '音乐', sfx: '音效' }

function obj(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false }
}

function clipEntity(id: number, label?: string): ToolEntityRef {
  return label ? { kind: 'clip', id, label } : { kind: 'clip', id }
}

function changed(created: ToolEntityRef[] = [], updated: ToolEntityRef[] = [], deleted: ToolEntityRef[] = []): ToolChangeSet | undefined {
  return created.length || updated.length || deleted.length ? { created, updated, deleted } : undefined
}

function bundleData(ctx: ToolContext) {
  const bundle = ctx.db.timeline.getBundle(ctx.projectId)
  return {
    durationMs: bundle.durationMs,
    state: bundle.state,
    history: bundle.history,
    spans: bundle.spans,
    clips: bundle.clips.map(clip => ({
      id: clip.id,
      lane: clip.lane,
      name: clip.name,
      startMs: clip.startMs,
      inMs: clip.inMs,
      outMs: clip.outMs,
      durationMs: Math.max(0, Math.round((clip.outMs - clip.inMs) / (clip.playbackRate || 1))),
      playbackRate: clip.playbackRate,
      gainDb: clip.gainDb,
      fadeInMs: clip.fadeInMs,
      fadeOutMs: clip.fadeOutMs,
      muted: clip.muted,
      automation: clip.automation,
      sourceKind: clip.sourceKind,
      sourceTrackId: clip.sourceTrackId,
      anchorOutlineId: clip.anchorOutlineId,
      anchorOffsetMs: clip.anchorOffsetMs,
      splitGroup: clip.splitGroup,
      missing: clip.missing
    }))
  }
}

function laneName(value: unknown): AiTimelineLane | null {
  return LANES.includes(value as AiTimelineLane) ? value as AiTimelineLane : null
}

function clipLabel(ctx: ToolContext, id: number): string | undefined {
  return ctx.db.timeline.clips(ctx.projectId).find(clip => clip.id === id)?.name
}

export const TIMELINE_TOOLS: ToolSpec[] = [
  {
    name: 'timeline_get',
    description: '读取项目声音时间线：镜头在时间线上的顺序与时长、各轨片段（台词/背景/音乐/音效）的起止、入出点、播放速率、增益、淡入淡出、静音、音量自动化点、来源类型（sourceKind 为 native 即视频原生声链接片段）与总输出状态。改声音前先用它对齐现状。',
    permission: 'read',
    inputSchema: obj({}),
    async run(ctx) {
      const data = bundleData(ctx)
      return {
        summary: `时间线 ${(data.durationMs / 1000).toFixed(1)}s · ${data.clips.length} 个片段 · 总输出 ${data.state.masterGainDb > 0 ? '+' : ''}${data.state.masterGainDb} dB${data.state.loudnessNorm ? ' · 已归一' : ''}`,
        data
      }
    }
  },
  {
    name: 'timeline_clip_add',
    description: '往时间线添加音频片段：可加入声音素材库中的音频（soundId，先用 sound_library_list 查）、本地/工作区音频文件，或把已登记的镜头音轨（sourceTrackId，来自 shot_audio_track_add）放入时间线。库内声音与本地文件会复制进项目 timeline 目录，之后删除库条目或原文件都不影响片段。可指定轨道、名称与起点；绑定镜头时用 anchorOutlineId 与 anchorOffsetMs，镜头重排后自动跟随。',
    permission: 'write',
    inputSchema: obj({
      lane: { type: 'string', enum: [...LANES] },
      name: { type: 'string' },
      soundId: { type: 'integer', description: '声音素材库编号；与 filePath、sourceTrackId 三选一' },
      filePath: { type: 'string', description: '音频文件绝对路径或工作区相对路径；与 soundId、sourceTrackId 三选一' },
      sourceTrackId: { type: 'integer', description: '镜头音轨编号；与 soundId、filePath 三选一' },
      anchorOutlineId: { type: 'integer' },
      anchorOffsetMs: { type: 'integer', description: '相对镜头起点的毫秒偏移，默认 0' },
      startMs: { type: 'integer', description: '未绑定镜头时的绝对起点毫秒' },
      inMs: { type: 'integer' },
      outMs: { type: 'integer' },
      gainDb: { type: 'number' },
      fadeInMs: { type: 'integer' },
      fadeOutMs: { type: 'integer' },
      muted: { type: 'boolean' }
    }, []),
    async run(ctx, args) {
      const trackId = args.sourceTrackId == null ? null : Number(args.sourceTrackId)
      const soundId = args.soundId == null ? null : Number(args.soundId)
      let filePath = typeof args.filePath === 'string' ? args.filePath.trim() : ''
      if (!trackId && !soundId && !filePath) throw new Error('需要 soundId、filePath 或 sourceTrackId')
      const sound = soundId ? ctx.db.sound.get(soundId) : null
      if (soundId && !sound) throw new Error(`声音素材 ${soundId} 不存在`)
      if (filePath) {
        if (!path.isAbsolute(filePath)) {
          if (!ctx.taskWorkspace) throw new Error('相对路径需要会话工作区；请传绝对路径')
          const handle = ctx.taskWorkspace.ensure(ctx.sessionId, ctx.projectId)
          filePath = path.resolve(handle.dir, filePath)
          if (!filePath.startsWith(path.resolve(handle.dir) + path.sep)) throw new Error('工作区路径越界')
        }
        if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) throw new Error(`音频文件不存在：${args.filePath}`)
        if (!/\.(wav|mp3|m4a|aac|flac|ogg|opus)$/i.test(filePath)) throw new Error('只接受音频文件（wav/mp3/m4a/aac/flac/ogg/opus）')
        if (fs.statSync(filePath).size > 100 * 1024 * 1024) throw new Error('音频文件超过 100MB')
      }
      const clip = ctx.db.timeline.addClip(ctx.projectId, {
        lane: laneName(args.lane) || undefined,
        name: args.name ? String(args.name) : sound?.name,
        sourceRelPath: sound?.relPath,
        sourceDurationMs: sound?.durationMs || undefined,
        filePath: filePath || undefined,
        sourceTrackId: trackId,
        anchorOutlineId: args.anchorOutlineId == null ? undefined : Number(args.anchorOutlineId),
        anchorOffsetMs: args.anchorOffsetMs == null ? undefined : Number(args.anchorOffsetMs),
        startMs: args.startMs == null ? undefined : Number(args.startMs),
        inMs: args.inMs == null ? undefined : Number(args.inMs),
        outMs: args.outMs == null ? undefined : Number(args.outMs),
        gainDb: args.gainDb == null ? undefined : Number(args.gainDb),
        fadeInMs: args.fadeInMs == null ? undefined : Number(args.fadeInMs),
        fadeOutMs: args.fadeOutMs == null ? undefined : Number(args.fadeOutMs),
        muted: args.muted === true
      })
      return {
        summary: `已添加片段「${clip.name}」（${LANE_LABEL[clip.lane]}）于 ${(clip.startMs / 1000).toFixed(2)}s，片段编号 ${clip.id}。`,
        data: { clip, bundle: bundleData(ctx) },
        changed: changed([clipEntity(clip.id, clip.name)])
      } as ToolResult
    }
  },
  {
    name: 'timeline_clip_update',
    description: '修改已有时间线片段：轨道、名称、起点、入出点、增益、淡入淡出、静音、音量自动化点。绑定镜头的片段改 startMs 会换算为镜头内偏移。源为视频原生声的链接片段（sourceKind=native）位置与入出点随视频，只能改增益、淡入淡出、静音与自动化；要移动、分开、复制或删除前先用 timeline_clip_unlink 解除链接。',
    permission: 'write',
    inputSchema: obj({
      clipId: { type: 'integer' },
      lane: { type: 'string', enum: [...LANES] },
      name: { type: 'string' },
      startMs: { type: 'integer' },
      anchorOutlineId: { type: 'integer' },
      anchorOffsetMs: { type: 'integer' },
      inMs: { type: 'integer' },
      outMs: { type: 'integer' },
      gainDb: { type: 'number' },
      fadeInMs: { type: 'integer' },
      fadeOutMs: { type: 'integer' },
      muted: { type: 'boolean' },
      automation: {
        type: 'array',
        description: '音量自动化点（相对片段起点；空数组清除）。1–16 个，tMs 秒内时间×1000，gainDb -60–12；点之间线性插值',
        items: {
          type: 'object',
          properties: { tMs: { type: 'integer' }, gainDb: { type: 'number' } },
          required: ['tMs', 'gainDb'],
          additionalProperties: false
        }
      }
    }, ['clipId']),
    async run(ctx, args) {
      const id = Number(args.clipId)
      const patch: Record<string, unknown> = {}
      if (args.lane !== undefined) patch.lane = laneName(args.lane) || undefined
      if (args.name !== undefined) patch.name = String(args.name)
      if (args.startMs !== undefined) patch.startMs = Number(args.startMs)
      if (args.anchorOutlineId !== undefined) patch.anchorOutlineId = args.anchorOutlineId == null ? null : Number(args.anchorOutlineId)
      if (args.anchorOffsetMs !== undefined) patch.anchorOffsetMs = Number(args.anchorOffsetMs)
      if (args.inMs !== undefined) patch.inMs = Number(args.inMs)
      if (args.outMs !== undefined) patch.outMs = Number(args.outMs)
      if (args.gainDb !== undefined) patch.gainDb = Number(args.gainDb)
      if (args.fadeInMs !== undefined) patch.fadeInMs = Number(args.fadeInMs)
      if (args.fadeOutMs !== undefined) patch.fadeOutMs = Number(args.fadeOutMs)
      if (args.muted !== undefined) patch.muted = args.muted === true
      if (Array.isArray(args.automation)) patch.automation = (args.automation as any[]).map(point => ({ tMs: Number(point?.tMs) || 0, gainDb: Number(point?.gainDb) || 0 }))
      if (!Object.keys(patch).length) throw new Error('没有要修改的字段')
      const clip = ctx.db.timeline.updateClip(ctx.projectId, id, patch as any)
      return {
        summary: `片段 ${id}「${clip.name}」已更新。`,
        data: { clip, bundle: bundleData(ctx) },
        changed: changed([], [clipEntity(clip.id, clip.name)])
      } as ToolResult
    }
  },
  {
    name: 'timeline_clip_split',
    description: '在指定时间点把一个片段分成两段，两段之间允许分别移动；两段同源、同轨且首尾相接时可再合并。时间点须落在片段内部。原生声链接片段需先 timeline_clip_unlink。',
    permission: 'write',
    inputSchema: obj({
      clipId: { type: 'integer' },
      atMs: { type: 'integer', description: '分割点的绝对时间（毫秒）' }
    }, ['clipId', 'atMs']),
    async run(ctx, args) {
      const id = Number(args.clipId)
      const label = clipLabel(ctx, id)
      const clips = ctx.db.timeline.splitClip(ctx.projectId, id, Number(args.atMs))
      const [left, right] = clips
      return {
        summary: `片段「${label || id}」已在 ${(Number(args.atMs) / 1000).toFixed(2)}s 分开。`,
        data: { clips, bundle: bundleData(ctx) },
        changed: changed([clipEntity(right.id, right.name)], [clipEntity(left.id, left.name)])
      } as ToolResult
    }
  },
  {
    name: 'timeline_clip_merge',
    description: '把分开后的相邻片段合并回一段：要求同分开组、同轨、同来源、播放速率一致、时间线首尾相接且增益与静音一致。',
    permission: 'write',
    inputSchema: obj({
      clipId: { type: 'integer' },
      otherClipId: { type: 'integer', description: '可省略，默认找同组相邻的另一段' }
    }, ['clipId']),
    async run(ctx, args) {
      const id = Number(args.clipId)
      const otherId = args.otherClipId == null ? undefined : Number(args.otherClipId)
      const before = ctx.db.timeline.clips(ctx.projectId).filter(clip => clip.id === id || clip.id === otherId).map(clip => clipEntity(clip.id, clip.name))
      const clip = ctx.db.timeline.mergeClips(ctx.projectId, id, otherId)
      return {
        summary: `已合并为片段 ${clip.id}「${clip.name}」。`,
        data: { clip, bundle: bundleData(ctx) },
        changed: changed([clipEntity(clip.id, clip.name)], [], before)
      } as ToolResult
    }
  },
  {
    name: 'timeline_clip_unlink',
    description: '解除视频原生声片段与视频的链接：片段保留为独立音频片段（继续引用抽取的原声 WAV），可自由移动、裁剪、分开、复制或删除；对应镜头的该段声音模式改为混音，不再直接播视频原生声。之后要把镜头改回原生声，用 edit_update 改该段 audio 为 native。',
    permission: 'write',
    inputSchema: obj({ clipId: { type: 'integer' } }, ['clipId']),
    async run(ctx, args) {
      const id = Number(args.clipId)
      const clip = ctx.db.timeline.clips(ctx.projectId).find(item => item.id === id)
      if (!clip) throw new Error('片段不存在')
      ctx.db.edit.releaseNativeAudio(ctx.projectId, id, 'unlink')
      const next = ctx.db.timeline.clips(ctx.projectId).find(item => item.id === id)
      return {
        summary: `原生声片段「${clip.name}」已解除与视频的链接，成为独立音频片段。`,
        data: { clip: next, bundle: bundleData(ctx) },
        changed: changed([], [clipEntity(id, clip.name)])
      } as ToolResult
    }
  },
  {
    name: 'timeline_clip_remove',
    description: '从时间线删除片段（不删除镜头音轨本身）。视频原生声链接片段删除时，对应镜头的该段声音模式改为混音。误删可用 timeline_undo 恢复。',
    permission: 'write',
    inputSchema: obj({ clipId: { type: 'integer' } }, ['clipId']),
    async run(ctx, args) {
      const id = Number(args.clipId)
      const clip = clipLabel(ctx, id)
      const target = ctx.db.timeline.clips(ctx.projectId).find(item => item.id === id)
      if (!target) throw new Error('片段不存在')
      if (target.sourceKind === 'native') ctx.db.edit.releaseNativeAudio(ctx.projectId, id, 'remove')
      else ctx.db.timeline.removeClip(ctx.projectId, id)
      return {
        summary: `片段「${clip || id}」已删除。`,
        data: bundleData(ctx),
        changed: changed([], [], [clipEntity(id, clip)])
      } as ToolResult
    }
  },
  {
    name: 'timeline_master_set',
    description: '设置混音总输出：masterGainDb 为最终混音整体电平（-60～+12 dB，0 为基准），loudnessNorm 开启后合并/导出统一到 -16 LUFS（不改变片段相对音量），laneMuted 单独静音某条轨道。',
    permission: 'write',
    inputSchema: obj({
      masterGainDb: { type: 'number' },
      loudnessNorm: { type: 'boolean' },
      laneMuted: {
        type: 'object',
        properties: {
          dialogue: { type: 'boolean' },
          ambient: { type: 'boolean' },
          music: { type: 'boolean' },
          sfx: { type: 'boolean' }
        },
        additionalProperties: false
      }
    }),
    async run(ctx, args) {
      const patch: Record<string, unknown> = {}
      if (args.masterGainDb !== undefined) patch.masterGainDb = Number(args.masterGainDb)
      if (args.loudnessNorm !== undefined) patch.loudnessNorm = args.loudnessNorm === true
      if (args.laneMuted && typeof args.laneMuted === 'object') patch.laneMuted = args.laneMuted
      if (!Object.keys(patch).length) throw new Error('没有要修改的总输出参数')
      const state = ctx.db.timeline.setState(ctx.projectId, patch as any)
      return {
        summary: `总输出 ${state.masterGainDb > 0 ? '+' : ''}${state.masterGainDb} dB${state.loudnessNorm ? ' · 已归一' : ''}；静音轨：${LANES.filter(lane => state.laneMuted[lane]).map(lane => LANE_LABEL[lane]).join('、') || '无'}。`,
        data: { state, bundle: bundleData(ctx) },
        changed: changed([], [{ kind: 'project', id: ctx.projectId }])
      } as ToolResult
    }
  },
  {
    name: 'timeline_undo',
    description: '撤销最近一次成片工作台修改，混音（片段增删改、分开、合并、总输出、静音/归一）与成片装配共用同一条历史。',
    permission: 'write',
    inputSchema: obj({}),
    async run(ctx) {
      const bundle = ctx.db.timeline.undo(ctx.projectId)
      if (!bundle) throw new Error('没有可撤销的修改')
      return {
        summary: `已撤销；当前 ${bundle.clips.length} 个片段。`,
        data: bundleData(ctx),
        changed: changed([], [{ kind: 'project', id: ctx.projectId }])
      } as ToolResult
    }
  },
  {
    name: 'timeline_redo',
    description: '重做最近一次被撤销的成片工作台修改（装配与混音共用同一条历史）。',
    permission: 'write',
    inputSchema: obj({}),
    async run(ctx) {
      const bundle = ctx.db.timeline.redo(ctx.projectId)
      if (!bundle) throw new Error('没有可重做的修改')
      return {
        summary: `已重做；当前 ${bundle.clips.length} 个片段。`,
        data: bundleData(ctx),
        changed: changed([], [{ kind: 'project', id: ctx.projectId }])
      } as ToolResult
    }
  },
  {
    name: 'timeline_mixdown',
    description: '按当前时间线、片段增益与淡入淡出、静音轨、总输出与归一开关导出混音 WAV 到项目 mixes 目录，返回相对路径与应用内地址。需要设置里已登记 FFmpeg。',
    permission: 'write',
    inputSchema: obj({}),
    async run(ctx) {
      const ffmpeg = await resolveFfmpegPath(ctx.settings)
      if (!ffmpeg) throw new Error('未找到 FFmpeg，请先在设置中登记')
      const result = await renderMixdown(ctx.db.timeline, ctx.db.root, ctx.projectId, ffmpeg)
      const rel = result.relPath || ''
      const url = rel ? mediaUrl(path.join(ctx.db.root, rel)) : null
      const where = rel || result.absPath
      return {
        summary: `混音已导出：${where}（${result.clipCount} 个片段）。`,
        data: { ...result, url },
        changed: changed([{ kind: 'artifact', id: where, label: '混音 WAV' }])
      } as ToolResult
    }
  }
]
