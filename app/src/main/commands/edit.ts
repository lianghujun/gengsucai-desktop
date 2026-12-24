import path from 'node:path'
import type { LibraryDB } from '../db'
import type { SettingsState } from '../../shared/types'
import type { AiEditBundle, AiEditPatch } from '../../shared/ai'
import { resolveFfmpegPath } from '../components'
import { extractShotVideoFrames, syncNativeAudioClips } from '../shot-frames'
import { appLog } from '../logger'
import type { CommandActor, CommandChangeSet } from './types'

export interface EditUpdateResult {
  bundle: AiEditBundle
  changed: CommandChangeSet
  warnings: string[]
}

function actorLabel(actor?: CommandActor): string {
  return actor?.kind === 'agent' ? 'agent' : 'user'
}

function overlayLabel(overlay: AiEditBundle['overlays'][number]): string {
  if (overlay.kind === 'text') {
    const text = overlay.text.trim().replace(/\s+/g, ' ')
    return text ? `文字「${text.slice(0, 16)}${text.length > 16 ? '…' : ''}」` : '文字叠加'
  }
  return `${overlay.kind === 'image' ? '图片' : '视频'}叠加`
}

function editChanged(
  before: AiEditBundle | null,
  after: AiEditBundle,
  patch: AiEditPatch,
  clipsTouched: boolean
): CommandChangeSet {
  const shotsTouched = patch.reset === true || Array.isArray(patch.shots)
  const updated = shotsTouched
    ? after.shots.map(shot => ({ kind: 'shot' as const, id: shot.outlineId, label: `镜头 ${shot.outlineId}` }))
    : []
  const beforeOverlays = before?.overlays || []
  const beforeOverlayIds = new Set(beforeOverlays.map(overlay => overlay.id))
  const afterOverlayIds = new Set(after.overlays.map(overlay => overlay.id))
  const created = after.overlays
    .filter(overlay => !beforeOverlayIds.has(overlay.id))
    .map(overlay => ({ kind: 'overlay' as const, id: overlay.id, label: overlayLabel(overlay) }))
  const updatedOverlays = after.overlays
    .filter(overlay => beforeOverlayIds.has(overlay.id))
    .map(overlay => ({ kind: 'overlay' as const, id: overlay.id, label: overlayLabel(overlay) }))
  const deleted = beforeOverlays
    .filter(overlay => !afterOverlayIds.has(overlay.id))
    .map(overlay => ({ kind: 'overlay' as const, id: overlay.id, label: overlayLabel(overlay) }))
  const clipRefs = clipsTouched ? after.clips.map(clip => ({ kind: 'clip' as const, id: clip.id, label: clip.label || undefined })) : []
  return { created, updated: [...updated, ...updatedOverlays, ...clipRefs], deleted }
}

export async function editUpdateCommand(input: {
  db: LibraryDB
  settings: SettingsState
  projectId: number
  patch: AiEditPatch
  requireBaseVersion?: boolean
  actor?: CommandActor
}): Promise<EditUpdateResult> {
  const { db, settings, projectId, actor } = input
  const patch = input.patch || {}
  const row = db.db.prepare('SELECT id FROM ai_projects WHERE id = ?').get(projectId)
  if (!row) throw new Error('项目不存在')
  if (patch.reset !== true && input.requireBaseVersion && patch.baseVersion == null) {
    throw new Error('edit_update 必须带 baseVersion；先 edit_get 读取当前版本')
  }
  const store = db.edit
  const before = store.takeSelections(projectId)
  const touchesOverlays = Array.isArray(patch.overlays) || Array.isArray(patch.removeOverlayIds)
  const beforeBundle = touchesOverlays ? store.getBundle(projectId) : null
  const requested = new Map((patch.shots || [])
    .filter(shot => shot.takeResultId !== undefined && shot.takeResultId != null)
    .map(shot => [Number(shot.outlineId), Number(shot.takeResultId)]))
  const next = store.patch(projectId, patch)
  const switched = next.shots.filter(shot => {
    const current = shot.takeResultId == null ? null : Number(shot.takeResultId)
    return current != null && requested.get(shot.outlineId) === current && (before.get(shot.outlineId) ?? null) !== current
  })
  const hasNative = next.shots.some(shot => !shot.hidden && (shot.segments || []).some(segment => segment.audio === 'native'))
  const warnings: string[] = []
  if (switched.length || hasNative) {
    const ffmpeg = await resolveFfmpegPath(settings)
    for (const shot of switched) {
      const take = shot.takes.find(item => item.resultId === shot.takeResultId)
      if (!take || take.kind !== 'video') continue
      db.updateOutlineShot(projectId, shot.outlineId, { firstRel: null, lastRel: null })
      if (!ffmpeg) {
        const warning = `镜头 ${shot.outlineId} 切换 take 后未登记 FFmpeg，首尾帧已解除`
        warnings.push(warning)
        appLog('warn', 'edit', warning, { projectId, actor: actorLabel(actor) })
        continue
      }
      try {
        const extracted = await extractShotVideoFrames(db, ffmpeg, projectId, shot.outlineId, path.join(db.root, take.relPath))
        if (extracted.warnings.length) {
          warnings.push(...extracted.warnings.map(item => `镜头 ${shot.outlineId}：${item}`))
          appLog('warn', 'edit', '切换 take 后自动抽首尾帧不完整', { projectId, outlineId: shot.outlineId, actor: actorLabel(actor), warnings: extracted.warnings })
        }
      } catch (error: any) {
        const message = `镜头 ${shot.outlineId} 切换 take 后自动抽首尾帧失败：${error?.message || error}`
        warnings.push(message)
        appLog('warn', 'edit', '切换 take 后自动抽首尾帧失败', { projectId, outlineId: shot.outlineId, actor: actorLabel(actor), error: String(error?.message || error) })
      }
    }
    if (hasNative) {
      try {
        await syncNativeAudioClips(db, ffmpeg || '', projectId)
      } catch (error: any) {
        const message = `同步原生声时间线失败：${error?.message || error}`
        warnings.push(message)
        appLog('warn', 'edit', '同步原生声时间线失败', { projectId, actor: actorLabel(actor), error: String(error?.message || error) })
      }
    }
  }
  const bundle = switched.length || hasNative ? store.getBundle(projectId) : next
  const clipsTouched = Array.isArray(patch.clips) || Array.isArray(patch.removeClipIds)
  return {
    bundle,
    changed: editChanged(beforeBundle, bundle, patch, clipsTouched),
    warnings
  }
}
