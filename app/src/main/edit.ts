import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type {
  AiEditBundle,
  AiEditDocument,
  AiEditFreeClip,
  AiEditFreeClipPatch,
  AiEditFreeClipView,
  AiEditOverlay,
  AiEditOverlayKeyframe,
  AiEditOverlayPatch,
  AiEditOverlayView,
  AiEditPatch,
  AiEditSegment,
  AiEditSegmentPatch,
  AiEditSegmentView,
  AiEditShot,
  AiEditShotPatch,
  AiEditShotView,
  AiEditTake,
  AiEditTransition,
  AiEditValidation
} from '../shared/ai'
import {
  AI_EDIT_SCHEMA,
  DEFAULT_EDIT_EFFECTS,
  EDIT_SUBTITLE_TIMING_MAX,
  isAiEditSchemaV1,
  isAiEditSchemaV2,
  normalizeAiEditSchema,
  normalizeEditAudio,
  normalizeEditEffects,
  normalizeEditTransition,
  normalizeSubtitleTiming,
  normalizeTransitionMs,
  transitionFromDirection
} from '../shared/ai'
import { mediaUrl } from '../shared/media-url'
import type { HistoryStoreLink } from './history'
import type { TimelineStore } from './timeline'
import { inTransaction } from './sql-tx'
import { walkOutlineShots } from './outline-tree'
import { editFingerprint, outputFingerprint, renderFreshness, timelineFingerprint, type EditRenderSettingsContext } from './edit-render-state'
import type { AiEditRenderFreshness, AiEditRenderRecord, AiEditRenderState } from '../shared/ai'

interface ShotMeta {
  outlineId: number
  title: string
  durationMs: number
  firstRel: string | null
  lastRel: string | null
  dialogue: string
  cues: { text: string; startMs: number | null }[]
  transition: { type: AiEditTransition; durationMs: number } | null
}

const MIN_SEGMENT_MS = 500
const MIN_CLIP_MS = 100
const MAX_CLIPS = 200
const MAX_OVERLAYS = 24
const MAX_OVERLAY_KEYFRAMES = 24
const UNDO_LIMIT = 30
const OVERLAY_TRACK_MAX = 3

function now(): string {
  return new Date().toISOString()
}

function num(value: unknown, fallback = 0): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function dialogueText(raw: unknown): string {
  return dialogueCues(raw).map(cue => cue.text).join('\n')
}

function dialogueCues(raw: unknown): { text: string; startMs: number | null }[] {
  try {
    const list = JSON.parse(String(raw || '[]'))
    if (!Array.isArray(list)) return []
    return list.map((line: any) => {
      const text = String(line?.text || '').trim()
      const startMs = Number(line?.startMs)
      return { text, startMs: Number.isFinite(startMs) && startMs >= 0 ? Math.round(startMs) : null }
    }).filter(cue => cue.text)
  } catch {
    return []
  }
}

function segmentId(outlineId: number, index: number): string {
  return `s${outlineId}-${index + 1}`
}

function segmentDurationMs(segment: AiEditSegment): number {
  const speed = clamp(num(segment.effects?.speed, 1) || 1, 0.25, 4)
  return Math.max(0, Math.round((segment.outMs - segment.inMs) / speed))
}

function shotDurationMs(shot: AiEditShot): number {
  if (shot.hidden) return 0
  return shot.segments.reduce((sum, segment) => sum + segmentDurationMs(segment), 0)
}

function applyStarts(shots: AiEditShot[]): AiEditShot[] {
  const list = shots.map((shot, index) => ({ shot, index, start: Math.max(0, Math.round(num(shot.startMs))) }))
  list.sort((a, b) => a.start - b.start || a.index - b.index)
  let cursor = 0
  return list.map(entry => {
    const startMs = Math.max(entry.start, cursor)
    const next = { ...entry.shot, startMs }
    cursor = startMs + shotDurationMs(next)
    return next
  })
}

export class EditStore {
  private historyLink: HistoryStoreLink | null = null

  constructor(
    private readonly db: DatabaseSync,
    private readonly root: string,
    private readonly timeline: TimelineStore
  ) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ai_edit_docs (
        project_id INTEGER PRIMARY KEY,
        version INTEGER NOT NULL DEFAULT 0,
        doc_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `)
    const cols = this.db.prepare('PRAGMA table_info(ai_edit_docs)').all() as { name: string }[]
    if (!cols.some(column => column.name === 'undo_json')) this.db.exec("ALTER TABLE ai_edit_docs ADD COLUMN undo_json TEXT NOT NULL DEFAULT '[]'")
    if (!cols.some(column => column.name === 'redo_json')) this.db.exec("ALTER TABLE ai_edit_docs ADD COLUMN redo_json TEXT NOT NULL DEFAULT '[]'")
    if (!cols.some(column => column.name === 'render_json')) this.db.exec('ALTER TABLE ai_edit_docs ADD COLUMN render_json TEXT')
    this.migrateLegacySchemas()
  }

  private migrateLegacySchemas(): void {
    const fixDoc = (raw: string): string | null => {
      if (!raw.includes('gengsucai-edit/')) return null
      try {
        const doc = JSON.parse(raw)
        const schema = normalizeAiEditSchema(doc?.schema)
        if (!schema || schema === doc.schema) return null
        return JSON.stringify({ ...doc, schema })
      } catch {
        return null
      }
    }
    const fixStack = (raw: string): string | null => {
      if (!raw.includes('gengsucai-edit/')) return null
      let stack: unknown
      try { stack = JSON.parse(raw) } catch { return null }
      if (!Array.isArray(stack)) return null
      let changed = false
      const next = stack.map(item => {
        if (typeof item !== 'string') return item
        const fixed = fixDoc(item)
        if (!fixed) return item
        changed = true
        return fixed
      })
      return changed ? JSON.stringify(next) : null
    }
    try {
      const rows = this.db.prepare('SELECT project_id, doc_json, undo_json, redo_json FROM ai_edit_docs').all() as { project_id: number; doc_json: string; undo_json: string; redo_json: string }[]
      const updates: { id: number; doc?: string; undo?: string; redo?: string }[] = []
      for (const row of rows) {
        const doc = fixDoc(String(row.doc_json || ''))
        const undo = fixStack(String(row.undo_json || '[]'))
        const redo = fixStack(String(row.redo_json || '[]'))
        if (doc || undo || redo) updates.push({ id: Number(row.project_id), doc: doc || undefined, undo: undo || undefined, redo: redo || undefined })
      }
      if (updates.length) {
        inTransaction(this.db, () => {
          for (const item of updates) {
            if (item.doc) this.db.prepare('UPDATE ai_edit_docs SET doc_json = ? WHERE project_id = ?').run(item.doc, item.id)
            if (item.undo) this.db.prepare('UPDATE ai_edit_docs SET undo_json = ? WHERE project_id = ?').run(item.undo, item.id)
            if (item.redo) this.db.prepare('UPDATE ai_edit_docs SET redo_json = ? WHERE project_id = ?').run(item.redo, item.id)
          }
        })
      }
    } catch {}
    try {
      const rows = this.db.prepare('SELECT seq, edit_before, edit_after FROM ai_project_history').all() as { seq: number; edit_before: string; edit_after: string | null }[]
      for (const row of rows) {
        const before = row.edit_before ? fixDoc(row.edit_before) : null
        const after = row.edit_after ? fixDoc(row.edit_after) : null
        if (!before && !after) continue
        this.db.prepare('UPDATE ai_project_history SET edit_before = ?, edit_after = ? WHERE seq = ?')
          .run(before || row.edit_before, after || row.edit_after, row.seq)
      }
    } catch {}
  }

  setHistory(link: HistoryStoreLink | null): void {
    this.historyLink = link
  }

  historySnapshot(projectId: number): string {
    const row = this.db.prepare('SELECT doc_json FROM ai_edit_docs WHERE project_id = ?').get(projectId) as { doc_json: string } | undefined
    return row ? String(row.doc_json || '') : ''
  }

  restoreHistory(projectId: number, json: string): void {
    inTransaction(this.db, () => {
      if (!json) {
        this.db.prepare('DELETE FROM ai_edit_docs WHERE project_id = ?').run(projectId)
        this.db.prepare('UPDATE ai_projects SET updated_at = ? WHERE id = ?').run(now(), projectId)
        this.timeline.syncNativeClips(projectId)
        this.timeline.reanchor(projectId)
        return
      }
      let doc: AiEditDocument
      try {
        doc = JSON.parse(json)
      } catch {
        throw new Error('剪辑历史记录已损坏')
      }
      if (!isAiEditSchemaV2(doc?.schema) || !Array.isArray(doc.shots)) throw new Error('剪辑历史记录已损坏')
      const current = this.read(projectId)
      const next: AiEditDocument = {
        ...doc,
        projectId,
        version: current ? current.version + 1 : Number(doc.version || 0) + 1,
        clips: Array.isArray(doc.clips) ? doc.clips : [],
        overlays: Array.isArray(doc.overlays) ? doc.overlays : [],
        updatedAt: now()
      }
      this.write(next)
    })
  }

  private shotMeta(projectId: number): Map<number, ShotMeta> {
    const rows = this.db.prepare(`
      SELECT outline_id, title, duration_ms, first_rel, last_rel, dialogue_json, direction_json
      FROM ai_outline_shots WHERE project_id = ?
    `).all(projectId) as any[]
    return new Map(rows.map(row => {
      let direction: any = null
      try { direction = JSON.parse(String(row.direction_json || '{}')) } catch {}
      return [Number(row.outline_id), {
        outlineId: Number(row.outline_id),
        title: String(row.title || ''),
        durationMs: Math.max(0, num(row.duration_ms)),
        firstRel: row.first_rel ? String(row.first_rel) : null,
        lastRel: row.last_rel ? String(row.last_rel) : null,
        dialogue: dialogueText(row.dialogue_json),
        cues: dialogueCues(row.dialogue_json),
        transition: transitionFromDirection(direction)
      }]
    }))
  }

  outlineShotOrder(projectId: number): number[] {
    const nodes = this.db.prepare('SELECT id, parent_id, kind, sort FROM ai_outline_nodes WHERE project_id = ?').all(projectId) as any[]
    const order: number[] = []
    const visited = walkOutlineShots(nodes, id => order.push(id))
    for (const node of nodes) {
      if (node.kind !== 'shot') continue
      const id = Number(node.id)
      if (visited.has(id)) continue
      visited.add(id)
      order.push(id)
    }
    return order
  }

  private orderedShotIds(projectId: number): number[] {
    return this.outlineShotOrder(projectId)
  }

  private results(projectId: number, outlineId: number): any[] {
    return this.db.prepare('SELECT id, kind, rel_path, created_at FROM ai_shot_results WHERE project_id = ? AND outline_id = ? ORDER BY id DESC')
      .all(projectId, outlineId) as any[]
  }

  private defaultTake(projectId: number, outlineId: number): number | null {
    const rows = this.results(projectId, outlineId)
    return rows.find(row => row.kind === 'video')?.id ?? rows.find(row => row.kind === 'image')?.id ?? null
  }

  private resultRow(projectId: number, resultId: number): any | null {
    return this.db.prepare('SELECT id, outline_id, kind, rel_path FROM ai_shot_results WHERE project_id = ? AND id = ?').get(projectId, resultId) as any || null
  }

  private normalizeTake(projectId: number, outlineId: number, value: unknown, fallback: number | null): number | null {
    if (value === null) return null
    if (value === undefined) return fallback
    const result = this.results(projectId, outlineId).find(row => Number(row.id) === Number(value))
    if (!result) throw new Error(`镜头 ${outlineId} 的生成结果 ${value} 不存在`)
    return Number(result.id)
  }

  private normalizeSegment(
    projectId: number,
    outlineId: number,
    raw: unknown,
    index: number,
    fallback: AiEditSegment | null,
    sourceDuration: number
  ): AiEditSegment {
    const input = raw && typeof raw === 'object' ? raw as Partial<AiEditSegment> : {}
    const base = fallback || {
      id: segmentId(outlineId, index),
      takeResultId: this.defaultTake(projectId, outlineId),
      inMs: 0,
      outMs: sourceDuration,
      transition: index === 0 ? 'cut' as AiEditTransition : 'cut' as AiEditTransition,
      transitionMs: 350,
      subtitle: '',
      subtitleSource: null,
      effects: { ...DEFAULT_EDIT_EFFECTS },
      audio: 'mix' as const,
      subtitleTiming: null
    }
    const inMs = clamp(Math.round(num(input.inMs, base.inMs)), 0, Math.max(0, sourceDuration - MIN_SEGMENT_MS))
    const outMs = clamp(Math.round(num(input.outMs, base.outMs)), MIN_SEGMENT_MS, sourceDuration)
    return {
      id: String(input.id || base.id || segmentId(outlineId, index)).slice(0, 64),
      takeResultId: this.normalizeTake(projectId, outlineId, input.takeResultId, base.takeResultId),
      inMs,
      outMs: Math.max(inMs + MIN_SEGMENT_MS, outMs) <= sourceDuration ? Math.max(inMs + MIN_SEGMENT_MS, outMs) : sourceDuration,
      transition: normalizeEditTransition(input.transition, base.transition),
      transitionMs: normalizeTransitionMs(input.transitionMs ?? base.transitionMs),
      subtitle: input.subtitle === undefined ? base.subtitle : String(input.subtitle).slice(0, 4000),
      subtitleSource: input.subtitleSource === undefined
        ? base.subtitleSource
        : input.subtitleSource === null ? null : String(input.subtitleSource).slice(0, 4000),
      effects: input.effects === undefined ? base.effects : normalizeEditEffects(input.effects, base.effects),
      audio: normalizeEditAudio(input.audio, base.audio),
      subtitleTiming: input.subtitleTiming === undefined ? base.subtitleTiming : normalizeSubtitleTiming(input.subtitleTiming)
    }
  }

  private syncSegmentSubtitle(segment: AiEditSegment, dialogue: string): AiEditSegment {
    if (segment.subtitleSource === undefined) {
      return segment.subtitle && segment.subtitle === dialogue
        ? { ...segment, subtitleSource: dialogue }
        : { ...segment, subtitleSource: null }
    }
    if (segment.subtitleSource === null) return segment
    if (segment.subtitle !== segment.subtitleSource) return { ...segment, subtitleSource: null }
    if (dialogue === segment.subtitleSource) return segment
    return { ...segment, subtitle: dialogue, subtitleSource: dialogue }
  }

  private normalizeShot(
    projectId: number,
    outlineId: number,
    raw: unknown,
    index: number,
    meta: ShotMeta | undefined,
    fallback: AiEditShot | null
  ): AiEditShot {
    const sourceDuration = Math.max(MIN_SEGMENT_MS, meta?.durationMs || 4000)
    const input = raw && typeof raw === 'object' ? raw as Partial<AiEditShot> : {}
    const rawSegments = Array.isArray(input.segments) && input.segments.length
      ? input.segments
      : [{
          takeResultId: input.takeResultId ?? fallback?.segments?.[0]?.takeResultId ?? this.defaultTake(projectId, outlineId),
          inMs: input.inMs ?? fallback?.segments?.[0]?.inMs ?? 0,
          outMs: input.outMs ?? fallback?.segments?.[0]?.outMs ?? sourceDuration,
          transition: input.transition ?? fallback?.segments?.[0]?.transition ?? (index === 0 ? 'fade' : (meta?.transition?.type ?? 'cut')),
          transitionMs: input.transitionMs ?? fallback?.segments?.[0]?.transitionMs ?? (meta?.transition?.durationMs ?? 350),
          subtitle: input.subtitle ?? fallback?.segments?.[0]?.subtitle ?? (meta?.dialogue || ''),
          subtitleSource: input.subtitleSource ?? fallback?.segments?.[0]?.subtitleSource ?? (meta?.dialogue || null),
          effects: input.effects ?? fallback?.segments?.[0]?.effects,
          audio: input.audio ?? fallback?.segments?.[0]?.audio ?? 'mix',
          subtitleTiming: input.subtitleTiming ?? fallback?.segments?.[0]?.subtitleTiming ?? null
        }]
    const used = new Set<string>()
    const dialogue = meta?.dialogue || ''
    const segments = rawSegments.map((segment, segmentIndex) => {
      const normalized = this.normalizeSegment(projectId, outlineId, segment, segmentIndex, fallback?.segments?.[segmentIndex] || null, sourceDuration)
      const next = this.syncSegmentSubtitle(normalized, dialogue)
      let id = next.id || segmentId(outlineId, segmentIndex)
      if (used.has(id)) id = `${segmentId(outlineId, segmentIndex)}-${segmentIndex + 1}`
      used.add(id)
      return { ...next, id }
    })
    const first = segments[0]
    return {
      ...first,
      outlineId,
      hidden: input.hidden === undefined ? !!fallback?.hidden : !!input.hidden,
      startMs: Math.max(0, Math.round(num(input.startMs, fallback?.startMs ?? 0))),
      segments,
      transition: first.transition,
      subtitle: first.subtitle,
      subtitleSource: first.subtitleSource,
      takeResultId: first.takeResultId,
      inMs: first.inMs,
      outMs: first.outMs,
      effects: first.effects,
      audio: first.audio,
      subtitleTiming: first.subtitleTiming
    }
  }

  private derive(projectId: number): AiEditDocument {
    const metas = this.shotMeta(projectId)
    const shots = this.orderedShotIds(projectId).map((outlineId, index) => {
      const meta = metas.get(outlineId)
      const durationMs = Math.max(MIN_SEGMENT_MS, meta?.durationMs || 4000)
      return this.normalizeShot(projectId, outlineId, {
        takeResultId: this.defaultTake(projectId, outlineId),
        inMs: 0,
        outMs: durationMs,
        transition: index === 0 ? 'fade' : (meta?.transition?.type ?? 'cut'),
        transitionMs: meta?.transition?.durationMs ?? 350,
        subtitle: meta?.dialogue || '',
        subtitleSource: meta?.dialogue || null
      }, index, meta, null)
    })
    return {
      schema: AI_EDIT_SCHEMA,
      projectId,
      version: 0,
      fps: 24,
      shots: applyStarts(shots),
      clips: [],
      overlays: [],
      updatedAt: now()
    }
  }

  private read(projectId: number): AiEditDocument | null {
    const row = this.db.prepare('SELECT doc_json FROM ai_edit_docs WHERE project_id = ?').get(projectId) as { doc_json: string } | undefined
    if (!row) return null
    try {
      const doc = JSON.parse(row.doc_json)
      if (!isAiEditSchemaV2(doc?.schema) || !Array.isArray(doc.shots)) return null
      return {
        ...doc,
        schema: AI_EDIT_SCHEMA,
        shots: doc.shots as AiEditShot[],
        clips: Array.isArray(doc.clips) ? doc.clips as AiEditFreeClip[] : [],
        overlays: Array.isArray(doc.overlays) ? doc.overlays as AiEditOverlay[] : []
      } as AiEditDocument
    } catch {
      return null
    }
  }

  private readLegacy(projectId: number): AiEditDocument | null {
    const row = this.db.prepare('SELECT doc_json FROM ai_edit_docs WHERE project_id = ?').get(projectId) as { doc_json: string } | undefined
    if (!row) return null
    try {
      const doc = JSON.parse(row.doc_json)
      if (!isAiEditSchemaV1(doc?.schema) || !Array.isArray(doc.shots)) return null
      return { ...doc, schema: AI_EDIT_SCHEMA, clips: [], overlays: [] } as AiEditDocument
    } catch {
      return null
    }
  }

  private write(doc: AiEditDocument, options: { pushUndo?: string | null; clearRedo?: boolean } = {}): AiEditDocument {
    return inTransaction(this.db, () => {
      const next = { ...doc, updatedAt: now() }
      const row = this.db.prepare('SELECT undo_json, redo_json FROM ai_edit_docs WHERE project_id = ?').get(next.projectId) as { undo_json?: string; redo_json?: string } | undefined
      let undo = String(row?.undo_json || '[]')
      if (options.pushUndo) {
        try {
          const stack = JSON.parse(undo)
          stack.push(options.pushUndo)
          undo = JSON.stringify(Array.isArray(stack) ? stack.slice(-UNDO_LIMIT) : [])
        } catch {
          undo = JSON.stringify([options.pushUndo])
        }
      }
      const redo = options.clearRedo === false ? String(row?.redo_json || '[]') : '[]'
      this.db.prepare(`
        INSERT INTO ai_edit_docs(project_id, version, doc_json, undo_json, redo_json, updated_at)
        VALUES(?,?,?,?,?,?)
        ON CONFLICT(project_id) DO UPDATE SET version = excluded.version, doc_json = excluded.doc_json, undo_json = excluded.undo_json, redo_json = excluded.redo_json, updated_at = excluded.updated_at
      `).run(next.projectId, next.version, JSON.stringify(next), undo, redo, next.updatedAt)
      this.db.prepare('UPDATE ai_projects SET updated_at = ? WHERE id = ?').run(next.updatedAt, next.projectId)
      this.timeline.syncNativeClips(next.projectId)
      this.timeline.reanchor(next.projectId)
      return next
    })
  }

  private sanitizeStored(projectId: number, shot: AiEditShot): AiEditShot {
    const ids = new Set(this.results(projectId, Number(shot.outlineId)).map(row => Number(row.id)))
    const fix = (value: unknown): number | null => value == null ? null : (ids.has(Number(value)) ? Number(value) : null)
    const segments = Array.isArray(shot.segments) ? shot.segments.map(segment => ({ ...segment, takeResultId: fix(segment.takeResultId) })) : undefined
    return { ...shot, takeResultId: fix(shot.takeResultId), segments } as AiEditShot
  }

  private reconcile(projectId: number, doc: AiEditDocument): AiEditDocument {
    const metas = this.shotMeta(projectId)
    const order = this.orderedShotIds(projectId)
    const outlineSet = new Set(order)
    const orderIndex = new Map(order.map((outlineId, index) => [outlineId, index]))
    const existing = doc.shots
      .filter(shot => outlineSet.has(Number(shot.outlineId)))
      .map(raw => this.sanitizeStored(projectId, raw))
      .map(shot => this.normalizeShot(projectId, Number(shot.outlineId), shot, orderIndex.get(Number(shot.outlineId)) ?? 0, metas.get(Number(shot.outlineId)), shot))
    const have = new Set(existing.map(shot => Number(shot.outlineId)))
    let cursor = existing.reduce((max, shot) => Math.max(max, shot.startMs + shotDurationMs(shot)), 0)
    for (const outlineId of order) {
      if (have.has(outlineId)) continue
      const meta = metas.get(outlineId)
      const shot = this.normalizeShot(projectId, outlineId, { startMs: cursor }, orderIndex.get(outlineId) ?? 0, meta, null)
      cursor += shotDurationMs(shot)
      existing.push(shot)
    }
    const shots = applyStarts(existing).map((shot, index) => {
      const segments = shot.segments.map((segment, segmentIndex) => {
        if (index === 0 && segmentIndex === 0 && segment.transition === 'cut') return { ...segment, transition: 'fade' as AiEditTransition }
        return segment
      })
      const first = segments[0]
      return {
        ...shot,
        segments,
        transition: first.transition,
        takeResultId: first.takeResultId,
        inMs: first.inMs,
        outMs: first.outMs,
        subtitle: first.subtitle,
        subtitleSource: first.subtitleSource,
        effects: first.effects,
        audio: first.audio,
        subtitleTiming: first.subtitleTiming
      }
    })
    const overlays = (Array.isArray(doc.overlays) ? doc.overlays : []).map(overlay => this.normalizeOverlay(projectId, overlay, overlay)).filter((overlay): overlay is AiEditOverlay => !!overlay)
    const clips = this.normalizeClips(projectId, doc.clips, metas)
    const changed = JSON.stringify({ shots, overlays, clips }) !== JSON.stringify({ shots: doc.shots, overlays: doc.overlays, clips: doc.clips })
    return changed ? { ...doc, shots, overlays, clips, version: doc.version + 1 } : doc
  }

  private normalizeKeyframes(raw: unknown, fallback: AiEditOverlayKeyframe[] | undefined, spanMs: number, base: { xPct: number; yPct: number; widthPct: number; opacity: number; fontPct: number }): AiEditOverlayKeyframe[] {
    const source = Array.isArray(raw) ? raw : raw === undefined ? (fallback || []) : []
    const seen = new Set<number>()
    const list: AiEditOverlayKeyframe[] = []
    for (const item of source.slice(0, MAX_OVERLAY_KEYFRAMES)) {
      const tMs = clamp(Math.round(num((item as any)?.tMs)), 0, Math.max(0, spanMs))
      if (seen.has(tMs)) continue
      seen.add(tMs)
      list.push({
        tMs,
        xPct: clamp(Math.round(num((item as any)?.xPct, base.xPct)), 0, 100),
        yPct: clamp(Math.round(num((item as any)?.yPct, base.yPct)), 0, 100),
        widthPct: clamp(Math.round(num((item as any)?.widthPct, base.widthPct)), 5, 100),
        opacity: clamp(Math.round(num((item as any)?.opacity, base.opacity) * 100) / 100, 0.05, 1),
        fontPct: clamp(Math.round(num((item as any)?.fontPct, base.fontPct) * 10) / 10, 2, 20)
      })
    }
    return list.sort((a, b) => a.tMs - b.tMs)
  }

  private normalizeOverlay(projectId: number, raw: unknown, fallback?: Partial<AiEditOverlay> | null): AiEditOverlay | null {
    const input = raw && typeof raw === 'object' ? raw as Partial<AiEditOverlay> : {}
    const kind = input.kind === 'video' || input.kind === 'image' || input.kind === 'text'
      ? input.kind
      : (fallback?.kind || 'text')
    const startMs = Math.max(0, Math.round(num(input.startMs, fallback?.startMs ?? 0)))
    const endMs = Math.max(startMs + 200, Math.round(num(input.endMs, fallback?.endMs ?? startMs + 3000)))
    let takeResultId: number | null = fallback?.takeResultId ?? null
    if (input.takeResultId !== undefined) {
      takeResultId = null
      if (input.takeResultId != null) {
        const row = this.resultRow(projectId, Number(input.takeResultId))
        if (!row) throw new Error(`叠加素材 ${input.takeResultId} 不存在`)
        takeResultId = Number(row.id)
      }
    }
    const relPath = input.relPath === undefined ? (fallback?.relPath ?? null) : (input.relPath ? String(input.relPath).replace(/\\/g, '/') : null)
    const text = input.text === undefined ? String(fallback?.text || '') : String(input.text).slice(0, 500)
    if (kind === 'text' && !text.trim()) return null
    if (kind !== 'text' && !takeResultId && !relPath) return null
    const xPct = clamp(Math.round(num(input.xPct, fallback?.xPct ?? 50)), 0, 100)
    const yPct = clamp(Math.round(num(input.yPct, fallback?.yPct ?? (kind === 'text' ? 85 : 50))), 0, 100)
    const widthPct = clamp(Math.round(num(input.widthPct, fallback?.widthPct ?? (kind === 'text' ? 80 : 35))), 5, 100)
    const opacity = clamp(Math.round(num(input.opacity, fallback?.opacity ?? 1) * 100) / 100, 0.05, 1)
    const fontPct = clamp(Math.round(num(input.fontPct, fallback?.fontPct ?? 5) * 10) / 10, 2, 20)
    const keyframes = this.normalizeKeyframes(input.keyframes, fallback?.keyframes, endMs - startMs, { xPct, yPct, widthPct, opacity, fontPct })
    return {
      id: String(input.id || fallback?.id || `ov-${crypto.randomUUID().slice(0, 8)}`).slice(0, 64),
      kind,
      track: clamp(Math.round(num(input.track, fallback?.track ?? 1)), 1, OVERLAY_TRACK_MAX),
      startMs,
      endMs,
      takeResultId,
      relPath,
      inMs: Math.max(0, Math.round(num(input.inMs, fallback?.inMs ?? 0))),
      text,
      xPct,
      yPct,
      widthPct,
      opacity,
      fontPct,
      color: String(input.color || fallback?.color || '#FFFFFF').slice(0, 16),
      fadeInMs: clamp(Math.round(num(input.fadeInMs, fallback?.fadeInMs ?? 0)), 0, 2000),
      fadeOutMs: clamp(Math.round(num(input.fadeOutMs, fallback?.fadeOutMs ?? 0)), 0, 2000),
      keyframes
    }
  }

  private normalizeClip(projectId: number, raw: unknown, fallback: AiEditFreeClip | null, metas: Map<number, ShotMeta>): AiEditFreeClip | null {
    const input = raw && typeof raw === 'object' ? raw as Partial<AiEditFreeClip> : {}
    let takeResultId: number | null = fallback?.takeResultId ?? null
    if (input.takeResultId !== undefined) {
      takeResultId = null
      if (input.takeResultId != null) {
        const row = this.resultRow(projectId, Number(input.takeResultId))
        if (!row) throw new Error(`帧段素材 ${input.takeResultId} 不存在`)
        takeResultId = Number(row.id)
        if (input.sourceOutlineId === undefined && fallback?.sourceOutlineId == null) input.sourceOutlineId = Number(row.outline_id)
      }
    }
    if (takeResultId == null) return null
    const sourceOutlineId = input.sourceOutlineId === undefined
      ? (fallback?.sourceOutlineId ?? null)
      : (input.sourceOutlineId == null ? null : Number(input.sourceOutlineId))
    const sourceDuration = Math.max(MIN_CLIP_MS * 2, metas.get(Number(sourceOutlineId))?.durationMs || 0)
    const inMs = Math.max(0, Math.round(num(input.inMs, fallback?.inMs ?? 0)))
    const outMs = Math.min(sourceDuration, Math.max(inMs + MIN_CLIP_MS, Math.round(num(input.outMs, fallback?.outMs ?? sourceDuration))))
    return {
      id: String(input.id || fallback?.id || `fc-${crypto.randomUUID().slice(0, 8)}`).slice(0, 64),
      startMs: Math.max(0, Math.round(num(input.startMs, fallback?.startMs ?? 0))),
      takeResultId,
      inMs,
      outMs,
      transition: normalizeEditTransition(input.transition, fallback?.transition ?? 'cut'),
      transitionMs: normalizeTransitionMs(input.transitionMs ?? fallback?.transitionMs),
      subtitle: input.subtitle === undefined ? String(fallback?.subtitle || '') : String(input.subtitle).slice(0, 4000),
      effects: input.effects === undefined ? { ...(fallback?.effects || DEFAULT_EDIT_EFFECTS) } : normalizeEditEffects(input.effects, fallback?.effects || DEFAULT_EDIT_EFFECTS),
      audio: normalizeEditAudio(input.audio, fallback?.audio ?? 'mix'),
      label: String(input.label === undefined ? (fallback?.label || '') : input.label).slice(0, 120),
      sourceOutlineId: sourceOutlineId == null ? null : Math.round(sourceOutlineId)
    }
  }

  private normalizeClips(projectId: number, list: unknown, metas: Map<number, ShotMeta>): AiEditFreeClip[] {
    if (!Array.isArray(list)) return []
    const used = new Set<string>()
    const out: AiEditFreeClip[] = []
    for (const raw of list.slice(0, MAX_CLIPS)) {
      let next: AiEditFreeClip | null = null
      try { next = this.normalizeClip(projectId, raw, raw && typeof raw === 'object' ? raw as AiEditFreeClip : null, metas) } catch { next = null }
      if (!next) continue
      let id = next.id || `fc-${crypto.randomUUID().slice(0, 8)}`
      if (used.has(id)) id = `fc-${crypto.randomUUID().slice(0, 8)}`
      used.add(id)
      out.push({ ...next, id })
    }
    return out
  }

  private loadStoredOrDerive(projectId: number): AiEditDocument {
    const stored = this.read(projectId) || this.readLegacy(projectId)
    if (stored) return stored
    const row = this.db.prepare('SELECT 1 FROM ai_edit_docs WHERE project_id = ?').get(projectId)
    if (row) throw new Error('剪辑文档已损坏或版本不受支持；请用编辑历史恢复，或重建成片装配')
    return this.derive(projectId)
  }

  private ensure(projectId: number): AiEditDocument {
    const stored = this.loadStoredOrDerive(projectId)
    const next = this.reconcile(projectId, stored)
    if (!this.read(projectId) || next.version !== stored.version) return this.write(next, { clearRedo: true })
    return next
  }

  takeSelections(projectId: number): Map<number, number | null> {
    const doc = this.loadStoredOrDerive(projectId)
    return new Map(doc.shots.map(shot => [
      Number(shot.outlineId),
      shot.takeResultId == null ? null : Number(shot.takeResultId)
    ]))
  }

  getBundle(projectId: number, options?: { includeHidden?: boolean }): AiEditBundle {
    const doc = this.ensure(projectId)
    const metas = this.shotMeta(projectId)
    const shots: AiEditShotView[] = doc.shots.filter(shot => options?.includeHidden || !shot.hidden).map(shot => {
      const outlineId = Number(shot.outlineId)
      const meta = metas.get(outlineId)
      const rows = this.results(projectId, outlineId)
      const takes: AiEditTake[] = rows.map(row => ({
        resultId: Number(row.id),
        kind: row.kind === 'image' ? 'image' : 'video',
        url: mediaUrl(path.join(this.root, String(row.rel_path))),
        relPath: String(row.rel_path),
        createdAt: String(row.created_at || '')
      }))
      const sourceDurationMs = Math.max(MIN_SEGMENT_MS, meta?.durationMs || Math.max(MIN_SEGMENT_MS, shot.outMs))
      const segmentViews: AiEditSegmentView[] = shot.segments.map(segment => {
        const take = takes.find(item => item.resultId === Number(segment.takeResultId)) || null
        return {
          ...segment,
          durationMs: Math.max(0, segment.outMs - segment.inMs),
          sourceDurationMs,
          take
        }
      })
      const selected = takes.find(take => take.resultId === Number(shot.takeResultId)) || null
      return {
        ...shot,
        outlineId,
        takeResultId: selected?.resultId ?? null,
        inMs: clamp(Math.round(num(shot.inMs)), 0, Math.max(0, sourceDurationMs - MIN_SEGMENT_MS)),
        outMs: clamp(Math.round(num(shot.outMs, sourceDurationMs)), MIN_SEGMENT_MS, sourceDurationMs),
        transition: normalizeEditTransition(shot.transition),
        transitionMs: normalizeTransitionMs(shot.transitionMs),
        subtitle: String(shot.subtitle || ''),
        effects: normalizeEditEffects(shot.effects),
        dialogue: meta?.cues || [],
        title: String(meta?.title || ''),
        durationMs: shot.segments.reduce((sum, segment) => sum + segmentDurationMs(segment), 0),
        sourceDurationMs,
        hasVideo: segmentViews.some(segment => segment.take?.kind === 'video'),
        firstRel: meta?.firstRel || null,
        firstUrl: meta?.firstRel ? mediaUrl(path.join(this.root, meta.firstRel)) : null,
        lastRel: meta?.lastRel || null,
        takes,
        segmentViews
      }
    })
    const overlays: AiEditOverlayView[] = doc.overlays.map(overlay => {
      const rel = overlay.relPath
        || (overlay.takeResultId != null ? this.resultRow(projectId, overlay.takeResultId)?.rel_path : null)
        || null
      return {
        ...overlay,
        relPath: rel,
        url: rel && fs.existsSync(path.join(this.root, rel)) ? mediaUrl(path.join(this.root, rel)) : null
      }
    })
    const clips: AiEditFreeClipView[] = doc.clips.map(clip => {
      const row = clip.takeResultId != null ? this.resultRow(projectId, clip.takeResultId) : null
      const take: AiEditTake | null = row
        ? {
            resultId: Number(row.id),
            kind: row.kind === 'image' ? 'image' : 'video',
            url: mediaUrl(path.join(this.root, String(row.rel_path))),
            relPath: String(row.rel_path),
            createdAt: ''
          }
        : null
      const meta = clip.sourceOutlineId != null ? metas.get(Number(clip.sourceOutlineId)) : null
      const speed = clamp(num(clip.effects?.speed, 1) || 1, 0.25, 4)
      return {
        ...clip,
        effects: normalizeEditEffects(clip.effects),
        durationMs: Math.max(0, Math.round((clip.outMs - clip.inMs) / speed)),
        sourceDurationMs: Math.max(MIN_CLIP_MS, meta?.durationMs || clip.outMs),
        take,
        imgUrl: meta?.firstRel ? mediaUrl(path.join(this.root, meta.firstRel)) : take?.kind === 'image' ? take.url : null
      }
    })
    const shotsEnd = shots.reduce((max, shot) => Math.max(max, shot.startMs + shot.durationMs), 0)
    const clipsEnd = clips.reduce((max, clip) => Math.max(max, clip.startMs + clip.durationMs), 0)
    return {
      projectId,
      version: doc.version,
      fps: doc.fps,
      totalMs: Math.max(shotsEnd, clipsEnd),
      updatedAt: doc.updatedAt,
      shots,
      clips,
      overlays
    }
  }

  getRenderRecords(projectId: number): { final: AiEditRenderRecord | null; preview: AiEditRenderRecord | null } {
    const row = this.db.prepare('SELECT render_json FROM ai_edit_docs WHERE project_id = ?').get(projectId) as { render_json?: string | null } | undefined
    let saved: Record<string, any> = {}
    try {
      const parsed = JSON.parse(String(row?.render_json || '{}'))
      if (parsed && typeof parsed === 'object') saved = parsed
    } catch {}
    const pick = (kind: 'final' | 'preview'): AiEditRenderRecord | null => {
      const item = saved[kind]
      return item && typeof item === 'object' && typeof item.relPath === 'string' ? { ...item, kind } as AiEditRenderRecord : null
    }
    return { final: pick('final'), preview: pick('preview') }
  }

  recordRender(projectId: number, record: AiEditRenderRecord): void {
    this.ensure(projectId)
    const records = this.getRenderRecords(projectId)
    const next: Record<string, AiEditRenderRecord> = {}
    if (records.preview) next.preview = records.preview
    if (records.final) next.final = records.final
    next[record.kind === 'final' ? 'final' : 'preview'] = record
    this.db.prepare('UPDATE ai_edit_docs SET render_json = ? WHERE project_id = ?').run(JSON.stringify(next), projectId)
  }

  renderState(projectId: number, settings?: EditRenderSettingsContext): AiEditRenderState {
    const records = this.getRenderRecords(projectId)
    if (!records.final && !records.preview) return { final: null, preview: null }
    const bundle = this.getBundle(projectId)
    const timeline = this.timeline.getBundle(projectId)
    const project = this.db.prepare('SELECT aspect_ratio, resolution FROM ai_projects WHERE id = ?').get(projectId) as { aspect_ratio?: string | null; resolution?: string | null } | undefined
    const current = {
      editVersion: bundle.version,
      editFingerprint: editFingerprint(bundle),
      timelineFingerprint: timelineFingerprint(timeline),
      outputFingerprint: settings
        ? outputFingerprint({ settings, project: { aspectRatio: project?.aspect_ratio ?? null, resolution: project?.resolution ?? null } })
        : null
    }
    const evaluate = (record: AiEditRenderRecord | null): AiEditRenderFreshness | null => record
      ? renderFreshness(record, current, Boolean(record.relPath) && fs.existsSync(path.join(this.root, record.relPath)))
      : null
    return { final: evaluate(records.final), preview: evaluate(records.preview) }
  }

  private applySegmentPatch(projectId: number, outlineId: number, segment: AiEditSegment, patch: AiEditSegmentPatch, sourceDuration: number): AiEditSegment {
    const next: AiEditSegment = { ...segment }
    if (patch.takeResultId !== undefined) next.takeResultId = this.normalizeTake(projectId, outlineId, patch.takeResultId, segment.takeResultId)
    if (patch.inMs !== undefined) next.inMs = clamp(Math.round(num(patch.inMs)), 0, Math.max(0, sourceDuration - MIN_SEGMENT_MS))
    if (patch.outMs !== undefined) next.outMs = clamp(Math.round(num(patch.outMs)), MIN_SEGMENT_MS, sourceDuration)
    if (next.outMs <= next.inMs) next.outMs = Math.min(sourceDuration, next.inMs + MIN_SEGMENT_MS)
    if (patch.transition !== undefined) next.transition = normalizeEditTransition(patch.transition, segment.transition)
    if (patch.transitionMs !== undefined) next.transitionMs = normalizeTransitionMs(patch.transitionMs)
    if (patch.subtitle !== undefined) {
      next.subtitle = String(patch.subtitle).slice(0, 4000)
      next.subtitleSource = null
    }
    if (patch.effects !== undefined) next.effects = patch.effects === null ? { ...DEFAULT_EDIT_EFFECTS } : normalizeEditEffects(patch.effects, segment.effects)
    if (patch.audio !== undefined) next.audio = normalizeEditAudio(patch.audio, segment.audio)
    if (patch.subtitleTiming !== undefined) next.subtitleTiming = normalizeSubtitleTiming(patch.subtitleTiming)
    return next
  }

  private applyShotPatch(projectId: number, shot: AiEditShot, patch: AiEditShotPatch, meta: ShotMeta | undefined): AiEditShot {
    const sourceDuration = Math.max(MIN_SEGMENT_MS, meta?.durationMs || 4000)
    let segments: AiEditSegment[]
    if (Array.isArray(patch.segments) && patch.segments.length) {
      const used = new Set<string>()
      segments = patch.segments.map((segmentPatch, index) => {
        const base = shot.segments[index] || shot.segments[0]
        const raw = { ...base, ...segmentPatch, id: segmentPatch.id ?? base.id }
        const next = this.applySegmentPatch(projectId, shot.outlineId, raw as AiEditSegment, segmentPatch, sourceDuration)
        let id = next.id || segmentId(shot.outlineId, index)
        if (used.has(id)) id = `${segmentId(shot.outlineId, index)}-${index + 1}`
        used.add(id)
        return { ...next, id }
      })
    } else {
      segments = shot.segments.map((segment, index) => index === 0
        ? this.applySegmentPatch(projectId, shot.outlineId, segment, patch, sourceDuration)
        : segment)
    }
    const first = segments[0]
    return {
      ...shot,
      hidden: patch.hidden === undefined ? !!shot.hidden : !!patch.hidden,
      startMs: patch.startMs === undefined ? shot.startMs : Math.max(0, Math.round(num(patch.startMs))),
      segments,
      takeResultId: first.takeResultId,
      inMs: first.inMs,
      outMs: first.outMs,
      transition: first.transition,
      transitionMs: first.transitionMs,
      subtitle: first.subtitle,
      subtitleSource: first.subtitleSource,
      effects: first.effects,
      audio: first.audio,
      subtitleTiming: first.subtitleTiming
    }
  }

  private sliceSegmentSubtitle(segment: AiEditSegment, fromSource: number, toSource: number): string {
    const lines = String(segment.subtitle || '').split(String.fromCharCode(10)).map(line => line.trim()).filter(Boolean)
    if (!lines.length) return ''
    const span = Math.max(1, Number(segment.outMs) - Number(segment.inMs))
    const startIndex = clamp(Math.floor(((fromSource - Number(segment.inMs)) / span) * lines.length), 0, lines.length - 1)
    const endIndex = clamp(Math.ceil(((toSource - Number(segment.inMs)) / span) * lines.length), startIndex + 1, lines.length)
    return lines.slice(startIndex, endIndex).join(String.fromCharCode(10))
  }

  splitShotToClips(projectId: number, outlineId: number, cuts: number[]): { bundle: AiEditBundle; clipIds: string[] } {
    const bundle = this.getBundle(projectId)
    const shot = bundle.shots.find(item => Number(item.outlineId) === Number(outlineId))
    if (!shot) throw new Error('镜头不在主轨上；可能已经拆分并隐藏')
    const origin = Number(shot.startMs) || 0
    const spans: { startMs: number; endMs: number; segment: AiEditSegment }[] = []
    let cursor = origin
    for (const segment of shot.segments) {
      const speed = clamp(num(segment.effects?.speed, 1) || 1, 0.25, 4)
      const duration = Math.max(0, Math.round((Number(segment.outMs) - Number(segment.inMs)) / speed))
      spans.push({ startMs: cursor, endMs: cursor + duration, segment })
      cursor += duration
    }
    const total = cursor - origin
    const points = Array.from(new Set(cuts.map(value => Math.round(Number(value))).filter(value => Number.isFinite(value)))).sort((a, b) => a - b)
    if (!points.length) throw new Error('至少需要一个切点（相对镜头起点的毫秒）')
    if (points.length > 2) throw new Error('一次最多两个切点')
    for (const point of points) {
      if (point < 100 || point > total - 100) throw new Error(`切点 ${point}ms 超出范围：镜头长 ${total}ms，两端至少留 100ms`)
    }
    const bounds = [0, ...points, total]
    for (let index = 0; index < bounds.length - 1; index += 1) {
      if (bounds[index + 1] - bounds[index] < 500) throw new Error('每个切段至少 0.5 秒')
    }
    const before = new Set((bundle.clips || []).map(clip => clip.id))
    const clips: any[] = []
    for (let index = 0; index < bounds.length - 1; index += 1) {
      const from = origin + bounds[index]
      const to = origin + bounds[index + 1]
      for (const span of spans) {
        const start = Math.max(span.startMs, from)
        const end = Math.min(span.endMs, to)
        if (end - start < 20) continue
        if (span.segment.takeResultId == null) throw new Error('镜头存在没有视频结果的分段，无法拆分')
        const speed = clamp(num(span.segment.effects?.speed, 1) || 1, 0.25, 4)
        const fromSource = Number(span.segment.inMs) + (start - span.startMs) * speed
        const toSource = Number(span.segment.inMs) + (end - span.startMs) * speed
        clips.push({
          takeResultId: Number(span.segment.takeResultId),
          startMs: start,
          inMs: Math.round(fromSource),
          outMs: Math.round(toSource),
          label: `镜头 ${outlineId} 第 ${index + 1} 段`,
          sourceOutlineId: Number(outlineId),
          subtitle: this.sliceSegmentSubtitle(span.segment, fromSource, toSource),
          effects: { ...span.segment.effects },
          transition: 'cut',
          transitionMs: 350,
          audio: span.segment.audio || 'mix'
        })
      }
    }
    if (clips.length < 2) throw new Error('切点没有产生可用帧段')
    const next = this.patch(projectId, { baseVersion: bundle.version, clips, shots: [{ outlineId: Number(outlineId), hidden: true }] })
    const clipIds = next.clips.filter(clip => !before.has(clip.id)).map(clip => clip.id)
    return { bundle: next, clipIds }
  }

  replaceShotVideo(projectId: number, outlineId: number, resultId: number, durationMs: number, audioMode?: 'mix' | 'native', trim?: { inMs?: number; outMs?: number } | null): AiEditBundle {
    const result = this.resultRow(projectId, resultId)
    if (!result || Number(result.outline_id) !== outlineId || result.kind !== 'video') {
      throw new Error(`镜头 ${outlineId} 的视频结果 ${resultId} 不存在`)
    }
    const current = this.ensure(projectId)
    const metas = this.shotMeta(projectId)
    const meta = metas.get(outlineId)
    const index = current.shots.findIndex(shot => Number(shot.outlineId) === outlineId)
    if (index < 0) return this.getBundle(projectId)
    const sourceDuration = Math.max(MIN_SEGMENT_MS, Math.round(num(durationMs, meta?.durationMs || 0)))
    const trimIn = clamp(Math.round(num(trim?.inMs, 0)), 0, Math.max(0, sourceDuration - MIN_SEGMENT_MS))
    const trimOut = clamp(Math.round(num(trim?.outMs, sourceDuration)), trimIn + MIN_SEGMENT_MS, sourceDuration)
    const nextShotDuration = trimOut - trimIn
    const oldShot = current.shots[index]
    const oldDuration = shotDurationMs(oldShot)
    const oldEnd = oldShot.startMs + oldDuration
    const delta = (oldShot.hidden ? 0 : nextShotDuration) - oldDuration
    const replaceMeta = meta ? { ...meta, durationMs: sourceDuration } : undefined
    const replacement = this.normalizeShot(projectId, outlineId, {
      takeResultId: resultId,
      inMs: trimIn,
      outMs: trimOut,
      startMs: oldShot.startMs,
      hidden: oldShot.hidden === true,
      transition: index === 0 ? 'fade' : (meta?.transition?.type ?? 'cut'),
      transitionMs: meta?.transition?.durationMs ?? 350,
      subtitle: meta?.dialogue || '',
      subtitleSource: meta?.dialogue || null,
      effects: { ...DEFAULT_EDIT_EFFECTS },
      audio: audioMode ?? oldShot.audio ?? 'mix',
      subtitleTiming: null
    }, index, replaceMeta, null)
    const nextShots = current.shots.map((shot, shotIndex) => {
      if (shotIndex === index) return replacement
      if (shotIndex > index && delta !== 0) return { ...shot, startMs: Math.max(0, Math.round(num(shot.startMs) + delta)) }
      return shot
    })
    const shots = applyStarts(nextShots)
    const clips = (current.clips || []).map(clip => {
      const start = num(clip.startMs)
      if (delta !== 0 && start >= oldEnd) return { ...clip, startMs: Math.max(0, Math.round(start + delta)) }
      return clip
    })
    const next: AiEditDocument = {
      ...current,
      version: current.version + 1,
      shots,
      clips,
      updatedAt: now()
    }
    inTransaction(this.db, () => {
      this.historyLink?.record(projectId, '替换镜头视频', JSON.stringify(current))
      this.timeline.followShotTrim(projectId, outlineId, { inMs: Number(oldShot.inMs) || 0, outMs: Number(oldShot.outMs) || 0 }, { inMs: trimIn, outMs: trimOut })
      this.write(next, { pushUndo: JSON.stringify({ ...current, undo: undefined }), clearRedo: true })
    })
    return this.getBundle(projectId)
  }

  // 原生声链接片段解除链接或删除时，对应分段改回混音，片段本身由时间线保留为独立音频或删除
  releaseNativeAudio(projectId: number, clipId: number, mode: 'unlink' | 'remove'): void {
    const clip = this.timeline.clips(projectId).find(item => item.id === clipId)
    if (!clip) throw new Error('片段不存在')
    if (clip.sourceKind !== 'native') throw new Error('只有与视频链接的原生声片段需要解除链接')
    const stored = this.read(projectId) || this.readLegacy(projectId)
    inTransaction(this.db, () => {
      this.historyLink?.record(projectId, mode === 'remove' ? '删除原生声片段' : '解除链接')
      if (mode === 'remove') this.timeline.removeClipRaw(projectId, clipId)
      else this.timeline.unlinkNativeClip(projectId, clipId)
      if (!stored || clip.anchorOutlineId == null) return
      const metas = this.shotMeta(projectId)
      const normalized = stored.shots.map((raw, index) => {
        const clean = this.sanitizeStored(projectId, raw)
        return this.normalizeShot(projectId, Number(raw.outlineId), clean, index, metas.get(Number(raw.outlineId)), clean)
      })
      const shotIndex = normalized.findIndex(shot => Number(shot.outlineId) === Number(clip.anchorOutlineId))
      if (shotIndex < 0) return
      const shot = normalized[shotIndex]
      let offset = 0
      let target = -1
      for (const [index, segment] of shot.segments.entries()) {
        const speed = clamp(num(segment.effects?.speed, 1) || 1, 0.25, 4)
        const duration = Math.max(0, Math.round((segment.outMs - segment.inMs) / speed))
        if (target < 0 && (Math.abs(offset - clip.anchorOffsetMs) <= 2 || (shot.segments.length === 1 && index === 0))) target = index
        offset += duration
      }
      if (target < 0) target = 0
      const segments = shot.segments.map((segment, index) => index === target ? { ...segment, audio: 'mix' as const } : segment)
      const nextShot = { ...shot, segments, audio: segments[0]?.audio || 'mix' }
      const shots = normalized.map((item, index) => index === shotIndex ? nextShot : item)
      this.write({ ...stored, shots, version: stored.version + 1, updatedAt: now() })
    })
  }

  setShotAudio(projectId: number, outlineId: number, audio: 'mix' | 'native'): boolean {
    const stored = this.read(projectId) || this.readLegacy(projectId)
    if (!stored) return false
    const metas = this.shotMeta(projectId)
    const normalized = stored.shots.map((raw, index) => {
      const clean = this.sanitizeStored(projectId, raw)
      return this.normalizeShot(projectId, Number(raw.outlineId), clean, index, metas.get(Number(raw.outlineId)), clean)
    })
    const index = normalized.findIndex(shot => Number(shot.outlineId) === outlineId)
    if (index < 0) return false
    const shot = normalized[index]
    if (shot.audio === audio && shot.segments.every(segment => segment.audio === audio)) return false
    const segments = shot.segments.map(segment => ({ ...segment, audio }))
    const nextShot = { ...shot, segments, audio }
    const nextShots = normalized.map((item, itemIndex) => itemIndex === index ? nextShot : item)
    this.write({ ...stored, shots: nextShots, version: stored.version + 1, updatedAt: now() })
    return true
  }

  syncOutlineLayout(projectId: number): boolean {
    const stored = this.read(projectId) || this.readLegacy(projectId)
    if (!stored) return false
    const metas = this.shotMeta(projectId)
    const order = this.outlineShotOrder(projectId)
    const orderSet = new Set(order)
    const byId = new Map(stored.shots.filter(shot => orderSet.has(Number(shot.outlineId))).map(shot => [Number(shot.outlineId), shot]))
    const videoShotIds = new Set((this.db.prepare("SELECT DISTINCT outline_id FROM ai_shot_results WHERE project_id = ? AND kind = 'video'").all(projectId) as any[]).map(row => Number(row.outline_id)))
    const oldStartById = new Map(stored.shots.map(shot => [Number(shot.outlineId), Math.round(num(shot.startMs))]))
    let cursor = 0
    const nextShots: AiEditShot[] = []
    order.forEach((outlineId, index) => {
      const meta = metas.get(outlineId)
      const existing = byId.get(outlineId)
      if (!existing) {
        const created = this.normalizeShot(projectId, outlineId, { startMs: cursor }, index, meta, null)
        nextShots.push(created)
        if (!created.hidden) cursor += shotDurationMs(created)
        return
      }
      const clean = this.sanitizeStored(projectId, existing)
      let normalized = this.normalizeShot(projectId, outlineId, clean, index, meta, clean)
      if (!normalized.hidden && !videoShotIds.has(outlineId) && normalized.segments.length === 1 && normalized.segments[0].takeResultId == null) {
        const duration = Math.max(MIN_SEGMENT_MS, meta?.durationMs || 4000)
        const seg = normalized.segments[0]
        if (seg.inMs !== 0 || seg.outMs !== duration) {
          normalized = { ...normalized, segments: [{ ...seg, inMs: 0, outMs: duration }], inMs: 0, outMs: duration }
        }
      }
      nextShots.push({ ...normalized, startMs: cursor })
      if (!normalized.hidden) cursor += shotDurationMs(normalized)
    })
    const newStartById = new Map(nextShots.map(shot => [Number(shot.outlineId), Math.round(num(shot.startMs))]))
    const clips = (stored.clips || []).map(clip => {
      const sourceId = clip.sourceOutlineId == null ? null : Number(clip.sourceOutlineId)
      if (sourceId == null) return clip
      const before = oldStartById.get(sourceId)
      const after = newStartById.get(sourceId)
      if (before == null || after == null || before === after) return clip
      return { ...clip, startMs: Math.max(0, Math.round(num(clip.startMs) + after - before)) }
    })
    const shots = applyStarts(nextShots)
    if (JSON.stringify({ shots, clips }) === JSON.stringify({ shots: stored.shots, clips: stored.clips || [] })) return false
    this.write({ ...stored, shots, clips, version: stored.version + 1, updatedAt: now() })
    return true
  }

  syncShotDuration(projectId: number, outlineId: number, durationMs: number): boolean {
    const stored = this.read(projectId) || this.readLegacy(projectId)
    if (!stored) return false
    const hasVideo = this.db.prepare("SELECT 1 AS ok FROM ai_shot_results WHERE project_id = ? AND outline_id = ? AND kind = 'video' LIMIT 1").get(projectId, outlineId)
    if (hasVideo) return false
    const metas = this.shotMeta(projectId)
    const index = stored.shots.findIndex(shot => Number(shot.outlineId) === outlineId)
    if (index < 0) return false
    const normalizedShots = stored.shots.map((raw, i) => {
      const clean = this.sanitizeStored(projectId, raw)
      return this.normalizeShot(projectId, Number(raw.outlineId), clean, i, metas.get(Number(raw.outlineId)), clean)
    })
    const shot = normalizedShots[index]
    if (shot.hidden || shot.segments.length !== 1 || shot.segments[0].takeResultId != null) return false
    const nextDuration = Math.max(MIN_SEGMENT_MS, Math.round(Number(durationMs) || 0))
    const oldDuration = shotDurationMs(shot)
    const nextShot = { ...shot, segments: [{ ...shot.segments[0], inMs: 0, outMs: nextDuration }], inMs: 0, outMs: nextDuration }
    const newDuration = shotDurationMs(nextShot)
    if (oldDuration === newDuration && shot.segments[0].inMs === 0 && shot.segments[0].outMs === nextDuration) return false
    const delta = newDuration - oldDuration
    const oldEnd = shot.startMs + oldDuration
    const shots = normalizedShots.map((item, i) => {
      if (i === index) return nextShot
      if (delta !== 0 && item.startMs >= oldEnd) return { ...item, startMs: Math.max(0, Math.round(item.startMs + delta)) }
      return item
    })
    const clips = (stored.clips || []).map(clip => {
      const start = num(clip.startMs)
      if (delta !== 0 && start >= oldEnd) return { ...clip, startMs: Math.max(0, Math.round(start + delta)) }
      return clip
    })
    this.write({ ...stored, shots: applyStarts(shots), clips, version: stored.version + 1, updatedAt: now() })
    return true
  }

  repairLegacyOutlineLayout(projectId: number): boolean {
    const key = `legacy_assembly_layout_v1_p${projectId}`
    if (this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key)) return false
    const changed = this.syncOutlineLayout(projectId)
    this.db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify({ at: now(), changed }))
    return changed
  }

  patch(projectId: number, input: AiEditPatch): AiEditBundle {
    if (Array.isArray(input.overlays)) {
      for (const overlay of input.overlays as any[]) {
        const keyframes = overlay?.keyframes
        if (Array.isArray(keyframes) && keyframes.length > MAX_OVERLAY_KEYFRAMES) {
          throw new Error(`叠加层关键帧最多 ${MAX_OVERLAY_KEYFRAMES} 个（当前 ${keyframes.length} 个）；请删减后再保存`)
        }
        if (typeof overlay?.text === 'string' && overlay.text.length > 500) {
          throw new Error(`叠加层文字最多 500 字（当前 ${overlay.text.length} 字）；请拆短后再保存`)
        }
      }
    }
    if (Array.isArray(input.clips)) {
      for (const clip of input.clips as any[]) {
        if (typeof clip?.subtitle === 'string' && clip.subtitle.length > 4000) {
          throw new Error(`帧段字幕最多 4000 字（当前 ${clip.subtitle.length} 字）；请拆短后再保存`)
        }
        if (typeof clip?.label === 'string' && clip.label.length > 120) {
          throw new Error(`帧段名称最多 120 字（当前 ${clip.label.length} 字）；请改短后再保存`)
        }
      }
    }
    if (Array.isArray(input.shots)) {
      for (const shot of input.shots as any[]) {
        if (typeof shot?.subtitle === 'string' && shot.subtitle.length > 4000) {
          throw new Error(`镜头字幕最多 4000 字（当前 ${shot.subtitle.length} 字）；请拆短后再保存`)
        }
        if (Array.isArray(shot?.subtitleTiming) && shot.subtitleTiming.length > EDIT_SUBTITLE_TIMING_MAX) {
          throw new Error(`镜头 ${shot?.outlineId ?? ''} 的逐句字幕时间最多 ${EDIT_SUBTITLE_TIMING_MAX} 条（当前 ${shot.subtitleTiming.length} 条）；请精简后再保存`)
        }
        if (Array.isArray(shot?.segments)) {
          for (const segment of shot.segments as any[]) {
            if (typeof segment?.subtitle === 'string' && segment.subtitle.length > 4000) {
              throw new Error(`分段字幕最多 4000 字（当前 ${segment.subtitle.length} 字）；请拆短后再保存`)
            }
            if (Array.isArray(segment?.subtitleTiming) && segment.subtitleTiming.length > EDIT_SUBTITLE_TIMING_MAX) {
              throw new Error(`镜头 ${shot?.outlineId ?? ''} 分段的逐句字幕时间最多 ${EDIT_SUBTITLE_TIMING_MAX} 条（当前 ${segment.subtitleTiming.length} 条）；请精简后再保存`)
            }
          }
        }
      }
    }
    const current = this.ensure(projectId)
    if (input.baseVersion != null && Number(input.baseVersion) !== current.version) {
      throw new Error(`剪辑版本已变化（当前 v${current.version}）；先重新读取再修改`)
    }
    const base = input.reset ? this.derive(projectId) : current
    const metas = this.shotMeta(projectId)
    const byId = new Map(base.shots.map(shot => [Number(shot.outlineId), shot]))
    const edgePatched = new Set<number>()
    if (!input.reset && Array.isArray(input.shots)) {
      for (const patch of input.shots) {
        const outlineId = Number(patch.outlineId)
        const shot = byId.get(outlineId)
        if (!shot) throw new Error(`镜头 ${outlineId} 不在当前剪辑时间线里`)
        byId.set(outlineId, this.applyShotPatch(projectId, shot, patch, metas.get(outlineId)))
        if (patch.transition !== undefined || patch.transitionMs !== undefined) edgePatched.add(outlineId)
      }
    }
    const shots = applyStarts(base.shots.map(shot => byId.get(Number(shot.outlineId)) || shot)).map((shot, index) => {
      const segments = shot.segments.map((segment, segmentIndex) => {
        if (index === 0 && segmentIndex === 0 && segment.transition === 'cut') return { ...segment, transition: 'fade' as AiEditTransition }
        return segment
      })
      const first = segments[0]
      return { ...shot, segments, takeResultId: first.takeResultId, inMs: first.inMs, outMs: first.outMs, transition: first.transition, transitionMs: first.transitionMs, subtitle: first.subtitle, subtitleSource: first.subtitleSource, effects: first.effects, audio: first.audio, subtitleTiming: first.subtitleTiming }
    })
    let overlays = (current.overlays || []).map(overlay => this.normalizeOverlay(projectId, overlay, overlay)).filter((overlay): overlay is AiEditOverlay => !!overlay)
    if (Array.isArray(input.removeOverlayIds) && input.removeOverlayIds.length) {
      const doomed = new Set(input.removeOverlayIds.map(String))
      overlays = overlays.filter(overlay => !doomed.has(overlay.id))
    }
    if (Array.isArray(input.overlays)) {
      for (const overlayPatch of input.overlays) {
        const patch = overlayPatch as AiEditOverlayPatch
        const id = patch.id ? String(patch.id) : ''
        const index = id ? overlays.findIndex(overlay => overlay.id === id) : -1
        if (index >= 0) {
          const next = this.normalizeOverlay(projectId, { ...overlays[index], ...patch }, overlays[index])
          if (next) overlays[index] = next
          else overlays.splice(index, 1)
        } else {
          const created = this.normalizeOverlay(projectId, patch, null)
          if (created) overlays.push(created)
        }
      }
    }
    if (overlays.length > MAX_OVERLAYS && (Array.isArray(input.overlays) || Array.isArray(input.removeOverlayIds))) {
      throw new Error(`叠加层最多 ${MAX_OVERLAYS} 个（当前尝试写入 ${overlays.length} 个）；请先删除不用的叠加层`)
    }
    let clips = (base.clips || []).map(clip => ({ ...clip }))
    let clipsAdded = 0
    let clipsRemoved = 0
    if (Array.isArray(input.removeClipIds) && input.removeClipIds.length) {
      const doomed = new Set(input.removeClipIds.map(String))
      const before = clips.length
      clips = clips.filter(clip => !doomed.has(clip.id))
      clipsRemoved += before - clips.length
    }
    if (Array.isArray(input.clips)) {
      for (const clipPatch of input.clips) {
        const patch = clipPatch as AiEditFreeClipPatch
        const id = patch.id ? String(patch.id) : ''
        const index = id ? clips.findIndex(clip => clip.id === id) : -1
        if (index >= 0) {
          const nextClip = this.normalizeClip(projectId, { ...clips[index], ...patch }, clips[index], metas)
          if (nextClip) clips[index] = nextClip
          else clips.splice(index, 1)
        } else {
          const created = this.normalizeClip(projectId, patch, null, metas)
          if (created) {
            clips.push(created)
            clipsAdded++
          }
        }
      }
    }
    if (clips.length > MAX_CLIPS) {
      throw new Error(`主轨独立帧段最多 ${MAX_CLIPS} 个（当前尝试写入 ${clips.length} 个）；请先删除不用的帧段`)
    }
    const changed = JSON.stringify({ shots, overlays, clips }) !== JSON.stringify({ shots: current.shots, overlays: current.overlays, clips: current.clips })
    if (!input.reset && !changed) return this.getBundle(projectId)
    let label = '调整装配'
    if (input.reset) {
      label = '重建成片'
    } else if (!(Array.isArray(input.shots) && input.shots.length)) {
      if (Array.isArray(input.removeOverlayIds) && input.removeOverlayIds.length) label = '删除叠加层'
      else if (Array.isArray(input.overlays) && input.overlays.length) {
        const existing = input.overlays.some(item => item && (item as any).id)
        const keyframes = input.overlays.some(item => item && Object.prototype.hasOwnProperty.call(item, 'keyframes'))
        label = keyframes ? '调整关键帧' : existing ? '修改叠加层' : '添加叠加层'
      } else if (clipsAdded) label = '添加帧段'
      else if (clipsRemoved) label = '删除帧段'
      else if (Array.isArray(input.clips) && input.clips.length) label = '调整帧段'
    } else if (!(Array.isArray(input.overlays) && input.overlays.length)) {
      label = '调整镜头'
    }
    const next: AiEditDocument = {
      ...base,
      version: current.version + 1,
      shots,
      clips,
      overlays,
      updatedAt: now()
    }
    inTransaction(this.db, () => {
      this.historyLink?.record(projectId, label, JSON.stringify(current), edgePatched.size ? { shots: [...edgePatched], shotFields: ['direction'] } : undefined)
      for (const [index, shot] of shots.entries()) {
        if (index > 0 && edgePatched.has(shot.outlineId)) this.writeBackTransition(projectId, shot.outlineId, shot.transition, shot.transitionMs)
      }
      if (!input.reset) {
        for (const shot of shots) {
          const prev = current.shots.find(item => Number(item.outlineId) === shot.outlineId)
          if (!prev || shot.hidden || prev.hidden || shot.segments.length > 1 || prev.segments.length > 1) continue
          if (prev.inMs === shot.inMs && prev.outMs === shot.outMs) continue
          this.timeline.followShotTrim(projectId, shot.outlineId, { inMs: prev.inMs, outMs: prev.outMs }, { inMs: shot.inMs, outMs: shot.outMs })
        }
      }
      this.write(next, { pushUndo: JSON.stringify({ ...current, undo: undefined }), clearRedo: true })
    })
    return this.getBundle(projectId)
  }

  undo(projectId: number): AiEditBundle {
    if (this.historyLink) {
      if (!this.historyLink.undo(projectId)) throw new Error('没有可撤销的剪辑操作')
      return this.getBundle(projectId)
    }
    const current = this.ensure(projectId)
    let stack: string[] = []
    try {
      stack = JSON.parse(String((this.db.prepare('SELECT undo_json FROM ai_edit_docs WHERE project_id = ?').get(projectId) as any)?.undo_json || '[]'))
    } catch {}
    if (!Array.isArray(stack) || !stack.length) throw new Error('没有可撤销的剪辑操作')
    const raw = stack.pop()!
    let restored: AiEditDocument
    try {
      restored = JSON.parse(raw)
    } catch {
      throw new Error('撤销记录已损坏')
    }
    const next: AiEditDocument = {
      ...restored,
      projectId,
      version: current.version + 1,
      clips: Array.isArray(restored.clips) ? restored.clips : [],
      overlays: Array.isArray(restored.overlays) ? restored.overlays : [],
      updatedAt: now()
    }
    inTransaction(this.db, () => {
      const redo = JSON.stringify([...(this.readRedo(projectId)), JSON.stringify({ ...current, undo: undefined })].slice(-UNDO_LIMIT))
      this.db.prepare('UPDATE ai_edit_docs SET undo_json = ?, redo_json = ? WHERE project_id = ?').run(JSON.stringify(stack), redo, projectId)
      this.write(next, { clearRedo: false })
    })
    return this.getBundle(projectId)
  }

  redo(projectId: number): AiEditBundle {
    if (this.historyLink) {
      if (!this.historyLink.redo(projectId)) throw new Error('没有可重做的剪辑操作')
      return this.getBundle(projectId)
    }
    const current = this.ensure(projectId)
    const stack = this.readRedo(projectId)
    if (!stack.length) throw new Error('没有可重做的剪辑操作')
    const raw = stack.pop()!
    let restored: AiEditDocument
    try {
      restored = JSON.parse(raw)
    } catch {
      throw new Error('重做记录已损坏')
    }
    const next: AiEditDocument = {
      ...restored,
      projectId,
      version: current.version + 1,
      clips: Array.isArray(restored.clips) ? restored.clips : [],
      overlays: Array.isArray(restored.overlays) ? restored.overlays : [],
      updatedAt: now()
    }
    let undo: string[] = []
    try {
      undo = JSON.parse(String((this.db.prepare('SELECT undo_json FROM ai_edit_docs WHERE project_id = ?').get(projectId) as any)?.undo_json || '[]'))
    } catch {}
    inTransaction(this.db, () => {
      undo.push(JSON.stringify({ ...current, undo: undefined }))
      this.db.prepare('UPDATE ai_edit_docs SET undo_json = ?, redo_json = ? WHERE project_id = ?').run(JSON.stringify(undo.slice(-UNDO_LIMIT)), JSON.stringify(stack), projectId)
      this.write(next, { clearRedo: false })
    })
    return this.getBundle(projectId)
  }

  private readRedo(projectId: number): string[] {
    try {
      const stack = JSON.parse(String((this.db.prepare('SELECT redo_json FROM ai_edit_docs WHERE project_id = ?').get(projectId) as any)?.redo_json || '[]'))
      return Array.isArray(stack) ? stack : []
    } catch {
      return []
    }
  }

  private writeBackTransition(projectId: number, outlineId: number, type: AiEditTransition, durationMs: number): void {
    const row = this.db.prepare('SELECT direction_json FROM ai_outline_shots WHERE project_id = ? AND outline_id = ?').get(projectId, outlineId) as { direction_json: string } | undefined
    if (!row) return
    let direction: any
    try {
      direction = JSON.parse(String(row.direction_json || '{}'))
    } catch {
      throw new Error(`镜头 ${outlineId} 的调度数据已损坏，无法同步转场`)
    }
    if (!direction || typeof direction !== 'object' || Array.isArray(direction)) {
      throw new Error(`镜头 ${outlineId} 的调度数据格式异常，无法同步转场`)
    }
    const next = {
      ...direction,
      transition: { ...(direction?.transition || {}), type, durationMs }
    }
    this.db.prepare('UPDATE ai_outline_shots SET direction_json = ?, updated_at = ? WHERE project_id = ? AND outline_id = ?')
      .run(JSON.stringify(next), now(), projectId, outlineId)
  }

  validate(projectId: number, scope?: { shotIds?: number[]; fromMs?: number; toMs?: number }): AiEditValidation {
    const bundle = this.getBundle(projectId)
    const errors: string[] = []
    const warnings: string[] = []
    const missing: string[] = []
    const wanted = Array.isArray(scope?.shotIds) && scope.shotIds.length ? new Set(scope.shotIds.map(Number)) : null
    const from = Math.max(0, Math.round(Number(scope?.fromMs) || 0))
    const toValue = Number(scope?.toMs)
    const to = Number.isFinite(toValue) && toValue > 0 ? Math.round(toValue) : null
    const hasRange = from > 0 || to != null
    const scoped = !!wanted || hasRange
    const inRange = (start: number, end: number) => !hasRange || ((to == null || start < to) && end > from)
    const shotIncluded = (shot: { outlineId: number; startMs: number; durationMs: number }) => {
      const start = Math.max(0, Number(shot.startMs) || 0)
      return (!wanted || wanted.has(Number(shot.outlineId))) && inRange(start, start + Math.max(0, Number(shot.durationMs) || 0))
    }
    const clipIncluded = (clip: { startMs: number; durationMs: number; sourceOutlineId?: number | null }) => {
      const start = Math.max(0, Number(clip.startMs) || 0)
      return (!wanted || wanted.has(Number(clip.sourceOutlineId ?? 0))) && inRange(start, start + Math.max(0, Number(clip.durationMs) || 0))
    }
    const includedRanges: { start: number; end: number }[] = []
    for (const [index, shot] of bundle.shots.entries()) {
      if (!shotIncluded(shot)) continue
      includedRanges.push({ start: Math.max(0, Number(shot.startMs) || 0), end: Math.max(0, Number(shot.startMs) || 0) + shot.durationMs })
      const label = `镜头 ${index + 1}`
      shot.segmentViews.forEach((segment, segmentIndex) => {
        const segmentLabel = shot.segmentViews.length > 1 ? `${label} 第 ${segmentIndex + 1} 段` : label
        if (segment.takeResultId != null && !segment.take) {
          errors.push(`${segmentLabel}：选中的生成结果已不存在`)
        } else if (segment.take && !fs.existsSync(path.join(this.root, segment.take.relPath))) {
          errors.push(`${segmentLabel}：选中的结果文件缺失`)
        } else if (!segment.take) {
          const firstAbs = segmentIndex === 0 && shot.firstRel ? path.join(this.root, shot.firstRel) : ''
          if (firstAbs && fs.existsSync(firstAbs)) {
            warnings.push(`${segmentLabel}：没有视频结果，成片将使用首帧静帧`)
          } else {
            warnings.push(`${segmentLabel}：没有视频结果或首帧，成片将渲染为空镜黑场`)
            if (!missing.includes(label)) missing.push(label)
          }
        } else if (segment.take.kind === 'image') {
          warnings.push(`${segmentLabel}：当前选用图片结果，成片将使用静帧`)
        }
        if (segment.outMs - segment.inMs < MIN_SEGMENT_MS) errors.push(`${segmentLabel}：入出点不足 0.5 秒`)
      })
    }
    for (const [index, clip] of bundle.clips.entries()) {
      if (!clipIncluded(clip)) continue
      includedRanges.push({ start: Math.max(0, Number(clip.startMs) || 0), end: Math.max(0, Number(clip.startMs) || 0) + clip.durationMs })
      const label = clip.label ? `帧段 ${clip.label}` : `帧段 ${index + 1}`
      if (!clip.take) errors.push(`${label}：生成结果已不存在`)
      else if (!fs.existsSync(path.join(this.root, clip.take.relPath))) errors.push(`${label}：结果文件缺失`)
      if (clip.outMs - clip.inMs < MIN_CLIP_MS) errors.push(`${label}：入出点不足 ${MIN_CLIP_MS}ms`)
    }
    for (const overlay of bundle.overlays) {
      const included = !scoped || includedRanges.some(range => overlay.endMs > range.start && overlay.startMs < range.end)
      if (!included) continue
      if (overlay.kind === 'text' && !overlay.text.trim()) errors.push(`文字叠加 ${overlay.id}：内容为空`)
      if (overlay.kind !== 'text' && !overlay.url) errors.push(`叠加素材 ${overlay.id}：文件缺失`)
      if (overlay.endMs <= overlay.startMs) errors.push(`叠加素材 ${overlay.id}：结束时间必须晚于开始时间`)
    }
    const slots = [
      ...bundle.shots.filter(shot => shotIncluded(shot)).map(shot => ({ start: Math.max(0, Number(shot.startMs) || 0), duration: shot.durationMs })),
      ...bundle.clips.filter(clip => clipIncluded(clip)).map(clip => ({ start: Math.max(0, Number(clip.startMs) || 0), duration: clip.durationMs }))
    ].sort((a, b) => a.start - b.start)
    for (let i = 1; i < slots.length; i++) {
      const end = slots[i - 1].start + slots[i - 1].duration
      const gap = slots[i].start - end
      if (gap >= 500) warnings.push(`主轨 ${(end / 1000).toFixed(2)}s–${(slots[i].start / 1000).toFixed(2)}s 有 ${(gap / 1000).toFixed(2)}s 黑场；如非有意留黑，把后面的镜头前移接上`)
    }
    if (!scoped) {
      const allCut = bundle.shots.every((shot, index) => index === 0 || shot.segmentViews.every((segment, segmentIndex) => (index === 0 && segmentIndex === 0) || segment.transition === 'cut'))
      const untouched = bundle.shots.filter(shot => shot.segmentViews.every(segment => segment.inMs === 0 && segment.outMs >= segment.sourceDurationMs - 1)).length
      if (allCut && untouched >= Math.ceil(bundle.shots.length * 0.8)) {
        warnings.push('装配几乎没有剪辑决策：绝大多数镜头整段直切；先按后期规范逐镜定入出点与转场再渲染')
      }
    }
    return { ready: errors.length === 0, errors, warnings, missing }
  }
}
