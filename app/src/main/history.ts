import type { DatabaseSync } from 'node:sqlite'
import { inTransaction } from './sql-tx'

export interface HistoryLabel {
  label: string
  at: string
}

export interface HistorySnapshotSide {
  historySnapshot(projectId: number): string
  restoreHistory(projectId: number, json: string): void
}

export interface HistoryScope {
  shots?: number[]
  shotFields?: ('direction' | 'duration' | 'dialogue')[]
  tracks?: 'all' | number[]
}

export interface HistoryStoreLink {
  record(projectId: number, label: string, editBefore?: string, scope?: HistoryScope): void
  undo(projectId: number): boolean
  redo(projectId: number): boolean
  labels(projectId: number): { undo: HistoryLabel[]; redo: HistoryLabel[] }
}

const HISTORY_LIMIT = 60

interface ExtraShotState {
  outlineId: number
  direction: string
  durationMs: number
  dialogue: string
}

interface ExtraState {
  shots: ExtraShotState[]
  tracks: Record<string, any>[]
}

function now(): string {
  return new Date().toISOString()
}

function parseExtra(raw: unknown): ExtraState | null {
  const text = String(raw ?? '').trim()
  if (!text || text === '{}') return null
  try {
    const value = JSON.parse(text)
    if (!value || typeof value !== 'object') return null
    return {
      shots: Array.isArray(value.shots) ? value.shots : [],
      tracks: Array.isArray(value.tracks) ? value.tracks : []
    }
  } catch {
    throw new Error('编辑历史里的镜头/音轨快照已损坏')
  }
}

function parseScope(raw: unknown): HistoryScope {
  const text = String(raw ?? '').trim()
  if (!text || text === '{}') return {}
  try {
    const value = JSON.parse(text)
    if (!value || typeof value !== 'object') return {}
    return {
      shots: Array.isArray(value.shots) ? value.shots.map(Number).filter((id: number) => Number.isFinite(id)) : undefined,
      shotFields: Array.isArray(value.shotFields) ? value.shotFields.filter((field: any) => field === 'direction' || field === 'duration' || field === 'dialogue') : undefined,
      tracks: value.tracks === 'all' ? 'all' : Array.isArray(value.tracks) ? value.tracks.map(Number).filter((id: number) => Number.isFinite(id)) : undefined
    }
  } catch {
    return {}
  }
}

function shotSignature(shot: ExtraShotState | undefined): string {
  if (!shot) return ''
  return JSON.stringify([Number(shot.outlineId), String(shot.direction ?? ''), Number(shot.durationMs) || 0, String(shot.dialogue ?? '')])
}

export class ProjectHistory implements HistoryStoreLink {
  constructor(
    private readonly db: DatabaseSync,
    private readonly edit: HistorySnapshotSide,
    private readonly timeline: HistorySnapshotSide
  ) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ai_project_history (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        label TEXT NOT NULL,
        edit_before TEXT NOT NULL,
        timeline_before TEXT NOT NULL,
        edit_after TEXT,
        timeline_after TEXT,
        state_before TEXT NOT NULL DEFAULT '{}',
        state_after TEXT,
        scope_json TEXT NOT NULL DEFAULT '{}',
        redo INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_project_history ON ai_project_history(project_id, redo, seq);
    `)
    const cols = new Set((this.db.prepare('PRAGMA table_info(ai_project_history)').all() as { name: string }[]).map(row => row.name))
    if (!cols.has('state_before')) this.db.exec("ALTER TABLE ai_project_history ADD COLUMN state_before TEXT NOT NULL DEFAULT '{}'")
    if (!cols.has('state_after')) this.db.exec('ALTER TABLE ai_project_history ADD COLUMN state_after TEXT')
    if (!cols.has('scope_json')) this.db.exec("ALTER TABLE ai_project_history ADD COLUMN scope_json TEXT NOT NULL DEFAULT '{}'")
  }

  private captureState(projectId: number): ExtraState {
    const shots = (this.db.prepare(
      'SELECT outline_id, direction_json, duration_ms, dialogue_json FROM ai_outline_shots WHERE project_id = ? ORDER BY outline_id'
    ).all(projectId) as any[]).map(row => ({
      outlineId: Number(row.outline_id),
      direction: String(row.direction_json ?? ''),
      durationMs: Number(row.duration_ms) || 0,
      dialogue: String(row.dialogue_json ?? '')
    }))
    const tracks = this.db.prepare('SELECT * FROM ai_shot_audio_tracks WHERE project_id = ? ORDER BY id').all(projectId) as Record<string, any>[]
    return { shots, tracks: tracks.map(row => ({ ...row })) }
  }

  private restoreExtra(projectId: number, beforeRaw: unknown, afterRaw: unknown, scope: HistoryScope, target: 'before' | 'after'): void {
    if (!scope.shots?.length && scope.tracks === undefined) return
    const before = parseExtra(beforeRaw)
    const after = parseExtra(afterRaw)
    if (!before && !after) return
    const b: ExtraState = before || { shots: [], tracks: [] }
    const a: ExtraState = after || { shots: [], tracks: [] }
    if (scope.shots?.length) {
      const fields = new Set<'direction' | 'duration' | 'dialogue'>(scope.shotFields?.length ? scope.shotFields : ['direction', 'duration', 'dialogue'])
      const beforeShots = new Map(b.shots.map(shot => [Number(shot.outlineId), shot]))
      const afterShots = new Map(a.shots.map(shot => [Number(shot.outlineId), shot]))
      for (const outlineId of new Set(scope.shots.map(Number))) {
        const bs = beforeShots.get(outlineId)
        const as = afterShots.get(outlineId)
        if (!bs || !as || shotSignature(bs) === shotSignature(as)) continue
        const source = target === 'before' ? bs : as
        const sets: string[] = []
        const values: any[] = []
        if (fields.has('direction') && String(bs.direction ?? '') !== String(as.direction ?? '')) { sets.push('direction_json = ?'); values.push(String(source.direction ?? '')) }
        if (fields.has('duration') && (Number(bs.durationMs) || 0) !== (Number(as.durationMs) || 0)) { sets.push('duration_ms = ?'); values.push(Number(source.durationMs) || 0) }
        if (fields.has('dialogue') && String(bs.dialogue ?? '') !== String(as.dialogue ?? '')) { sets.push('dialogue_json = ?'); values.push(String(source.dialogue ?? '')) }
        if (!sets.length) continue
        this.db.prepare(`UPDATE ai_outline_shots SET ${sets.join(', ')}, updated_at = ? WHERE project_id = ? AND outline_id = ?`)
          .run(...values, now(), projectId, outlineId)
      }
    }
    if (scope.tracks === undefined) return
    const allowed = scope.tracks === 'all' ? null : new Set(scope.tracks.map(Number))
    const beforeTracks = new Map(b.tracks.map(row => [Number(row.id), row]))
    const afterTracks = new Map(a.tracks.map(row => [Number(row.id), row]))
    const trackIds = new Set<number>([...beforeTracks.keys(), ...afterTracks.keys()])
    const insertTrack = this.db.prepare(`INSERT INTO ai_shot_audio_tracks(id, project_id, outline_id, track, name, rel_path, cast_ids, volume, created_at)
      VALUES(?,?,?,?,?,?,?,?,?)`)
    for (const id of trackIds) {
      if (allowed && !allowed.has(id)) continue
      const bt = beforeTracks.get(id)
      const at = afterTracks.get(id)
      if (JSON.stringify(bt ?? null) === JSON.stringify(at ?? null)) continue
      const source = target === 'before' ? bt : at
      this.db.prepare('DELETE FROM ai_shot_audio_tracks WHERE id = ? AND project_id = ?').run(id, projectId)
      if (!source) continue
      insertTrack.run(
        id, projectId, Number(source.outline_id), String(source.track), String(source.name ?? ''),
        String(source.rel_path), String(source.cast_ids ?? '[]'), Number(source.volume ?? 1), String(source.created_at)
      )
    }
  }

  record(projectId: number, label: string, editBefore?: string, scope?: HistoryScope): void {
    inTransaction(this.db, () => {
      const edit = editBefore === undefined ? this.edit.historySnapshot(projectId) : editBefore
      const timeline = this.timeline.historySnapshot(projectId)
      const state = JSON.stringify(this.captureState(projectId))
      this.db.prepare(`
        INSERT INTO ai_project_history(project_id, label, edit_before, timeline_before, state_before, scope_json, redo, created_at)
        VALUES(?,?,?,?,?,?,0,?)
      `).run(projectId, String(label || '修改').slice(0, 60), edit, timeline, state, JSON.stringify(scope || {}), now())
      this.db.prepare('DELETE FROM ai_project_history WHERE project_id = ? AND redo = 1').run(projectId)
      this.db.prepare(`
        DELETE FROM ai_project_history
        WHERE project_id = ? AND redo = 0 AND seq NOT IN (
          SELECT seq FROM ai_project_history WHERE project_id = ? AND redo = 0 ORDER BY seq DESC LIMIT ${HISTORY_LIMIT}
        )
      `).run(projectId, projectId)
    })
  }

  labels(projectId: number): { undo: HistoryLabel[]; redo: HistoryLabel[] } {
    const rows = this.db.prepare('SELECT label, created_at, redo FROM ai_project_history WHERE project_id = ? ORDER BY seq ASC').all(projectId) as any[]
    const map = (row: any): HistoryLabel => ({ label: String(row.label || '修改'), at: String(row.created_at || '') })
    return {
      undo: rows.filter(row => Number(row.redo) === 0).map(map),
      redo: rows.filter(row => Number(row.redo) === 1).reverse().map(map)
    }
  }

  undo(projectId: number): boolean {
    return inTransaction(this.db, () => {
      const row = this.db.prepare(
        'SELECT * FROM ai_project_history WHERE project_id = ? AND redo = 0 ORDER BY seq DESC LIMIT 1'
      ).get(projectId) as any
      if (!row) return false
      const editAfter = this.edit.historySnapshot(projectId)
      const timelineAfter = this.timeline.historySnapshot(projectId)
      const stateAfter = JSON.stringify(this.captureState(projectId))
      const scope = parseScope(row.scope_json)
      this.restoreExtra(projectId, row.state_before, stateAfter, scope, 'before')
      this.timeline.restoreHistory(projectId, String(row.timeline_before || ''))
      this.edit.restoreHistory(projectId, String(row.edit_before || ''))
      this.db.prepare('UPDATE ai_project_history SET redo = 1, edit_after = ?, timeline_after = ?, state_after = ? WHERE seq = ?')
        .run(editAfter, timelineAfter, stateAfter, Number(row.seq))
      return true
    })
  }

  redo(projectId: number): boolean {
    return inTransaction(this.db, () => {
      const row = this.db.prepare(
        'SELECT * FROM ai_project_history WHERE project_id = ? AND redo = 1 ORDER BY seq ASC LIMIT 1'
      ).get(projectId) as any
      if (!row || row.edit_after == null || row.timeline_after == null) return false
      const scope = parseScope(row.scope_json)
      this.restoreExtra(projectId, row.state_before, row.state_after, scope, 'after')
      this.timeline.restoreHistory(projectId, String(row.timeline_after))
      this.edit.restoreHistory(projectId, String(row.edit_after))
      this.db.prepare('UPDATE ai_project_history SET redo = 0, edit_after = NULL, timeline_after = NULL, state_after = NULL WHERE seq = ?')
        .run(Number(row.seq))
      return true
    })
  }
}
