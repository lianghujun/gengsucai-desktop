import crypto from 'node:crypto'
import type {
  AiEditBundle,
  AiEditRenderFreshness,
  AiEditRenderRecord,
  AiEditRenderResult,
  AiTimelineBundle,
  RenderSettings,
  SubtitleStyle
} from '../shared/ai'

export interface EditRenderSettingsContext {
  subtitle?: SubtitleStyle
  render?: RenderSettings
}

export interface EditRenderProjectContext {
  aspectRatio?: string | null
  resolution?: string | null
}

export interface RenderRecordPayload {
  projectId: number
  options: {
    preview?: boolean
    preset?: string
    quality?: string
    fps?: number
    crf?: number
    shotIds?: number[]
    fromMs?: number
    toMs?: number
    coverMs?: number
    subtitleStyle?: SubtitleStyle
    render?: RenderSettings
  }
  snapshot: {
    bundle: AiEditBundle
    timeline: AiTimelineBundle
    project: { aspectRatio: string | null; resolution: string | null }
  }
}

function digest(value: unknown): string {
  return crypto.createHash('sha1').update(JSON.stringify(value)).digest('hex')
}

function finiteOrNull(value: unknown): number | null {
  if (value == null) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function editFingerprint(bundle: AiEditBundle): string {
  return digest({
    fps: bundle.fps,
    shots: bundle.shots.map(shot => ({
      outlineId: shot.outlineId,
      startMs: shot.startMs,
      hidden: shot.hidden === true,
      transition: shot.transition,
      transitionMs: shot.transitionMs,
      takeResultId: shot.takeResultId,
      inMs: shot.inMs,
      outMs: shot.outMs,
      subtitle: shot.subtitle,
      subtitleTiming: shot.subtitleTiming ?? null,
      effects: shot.effects,
      audio: shot.audio,
      segments: shot.segments.map(segment => ({
        id: segment.id,
        takeResultId: segment.takeResultId,
        inMs: segment.inMs,
        outMs: segment.outMs,
        transition: segment.transition,
        transitionMs: segment.transitionMs,
        subtitle: segment.subtitle,
        subtitleTiming: segment.subtitleTiming ?? null,
        effects: segment.effects,
        audio: segment.audio
      })),
      takes: shot.takes.map(take => ({ resultId: take.resultId, kind: take.kind, relPath: take.relPath })),
      dialogue: shot.dialogue,
      firstRel: shot.firstRel,
      lastRel: shot.lastRel,
      sourceDurationMs: shot.sourceDurationMs
    })),
    clips: bundle.clips.map(clip => ({
      id: clip.id,
      startMs: clip.startMs,
      takeResultId: clip.takeResultId,
      inMs: clip.inMs,
      outMs: clip.outMs,
      transition: clip.transition,
      transitionMs: clip.transitionMs,
      subtitle: clip.subtitle,
      effects: clip.effects,
      audio: clip.audio,
      label: clip.label,
      sourceOutlineId: clip.sourceOutlineId,
      takeRel: clip.take?.relPath ?? null
    })),
    overlays: bundle.overlays.map(overlay => ({
      id: overlay.id,
      kind: overlay.kind,
      track: overlay.track,
      startMs: overlay.startMs,
      endMs: overlay.endMs,
      takeResultId: overlay.takeResultId,
      relPath: overlay.relPath,
      inMs: overlay.inMs,
      text: overlay.text,
      xPct: overlay.xPct,
      yPct: overlay.yPct,
      widthPct: overlay.widthPct,
      opacity: overlay.opacity,
      fontPct: overlay.fontPct,
      color: overlay.color,
      fadeInMs: overlay.fadeInMs,
      fadeOutMs: overlay.fadeOutMs,
      keyframes: overlay.keyframes
    }))
  })
}

export function timelineFingerprint(timeline: AiTimelineBundle): string {
  return digest({
    durationMs: timeline.durationMs,
    spans: timeline.spans.map(span => [span.outlineId, span.startMs, span.endMs, span.durationMs]),
    state: timeline.state,
    clips: timeline.clips.map(clip => ({
      id: clip.id,
      lane: clip.lane,
      name: clip.name,
      sourceKind: clip.sourceKind,
      sourceRelPath: clip.sourceRelPath,
      sourceTrackId: clip.sourceTrackId,
      playbackRate: clip.playbackRate,
      anchorOutlineId: clip.anchorOutlineId,
      anchorOffsetMs: clip.anchorOffsetMs,
      startMs: clip.startMs,
      inMs: clip.inMs,
      outMs: clip.outMs,
      sourceDurationMs: clip.sourceDurationMs,
      gainDb: clip.gainDb,
      fadeInMs: clip.fadeInMs,
      fadeOutMs: clip.fadeOutMs,
      muted: clip.muted,
      automation: clip.automation,
      splitGroup: clip.splitGroup,
      missing: clip.missing
    }))
  })
}

export function outputFingerprint(input: {
  settings?: EditRenderSettingsContext | null
  project?: EditRenderProjectContext | null
}): string {
  return digest({
    subtitle: input.settings?.subtitle ?? null,
    render: input.settings?.render ?? null,
    project: {
      aspectRatio: input.project?.aspectRatio ?? null,
      resolution: input.project?.resolution ?? null
    }
  })
}

export function isFullRender(options: { shotIds?: number[]; fromMs?: number; toMs?: number }): boolean {
  const hasShots = Array.isArray(options.shotIds) && options.shotIds.length > 0
  const from = finiteOrNull(options.fromMs)
  const to = finiteOrNull(options.toMs)
  const hasRange = (from != null && from > 0) || (to != null && to > 0)
  return !hasShots && !hasRange
}

export function buildEditRenderRecord(payload: RenderRecordPayload, result: AiEditRenderResult): AiEditRenderRecord {
  const { bundle, timeline, project } = payload.snapshot
  const preview = result.preview === true
  return {
    kind: preview ? 'preview' : 'final',
    relPath: result.relPath,
    srtRelPath: result.srtRelPath,
    coverRelPath: result.coverRelPath ?? null,
    durationMs: result.durationMs,
    shots: result.shots,
    editVersion: bundle.version,
    editFingerprint: editFingerprint(bundle),
    timelineFingerprint: timelineFingerprint(timeline),
    outputFingerprint: outputFingerprint({
      settings: { subtitle: payload.options.subtitleStyle, render: payload.options.render },
      project
    }),
    options: {
      preview,
      preset: String(payload.options.preset || ''),
      quality: String(payload.options.quality || ''),
      fps: finiteOrNull(payload.options.fps),
      crf: finiteOrNull(payload.options.crf),
      coverMs: finiteOrNull(payload.options.coverMs)
    },
    warnings: Array.isArray(result.warnings) ? result.warnings : [],
    createdAt: new Date().toISOString()
  }
}

export function renderFreshness(
  record: AiEditRenderRecord,
  current: {
    editVersion: number
    editFingerprint: string
    timelineFingerprint: string
    outputFingerprint: string | null
  },
  fileExists: boolean
): AiEditRenderFreshness {
  const reasons: string[] = []
  if (record.editVersion !== current.editVersion) {
    reasons.push(`剪辑已改动（渲染基于 v${record.editVersion}，当前 v${current.editVersion}）`)
  } else if (record.editFingerprint !== current.editFingerprint) {
    reasons.push('剪辑内容与成片不一致')
  }
  if (record.timelineFingerprint !== current.timelineFingerprint) reasons.push('声音时间线或混音已改动')
  if (current.outputFingerprint && record.outputFingerprint !== current.outputFingerprint) reasons.push('输出设置、画幅或渲染参数已变更')
  if (!fileExists) reasons.push(`输出文件不存在：${record.relPath}`)
  return { record, stale: reasons.length > 0, reasons, fileExists }
}
