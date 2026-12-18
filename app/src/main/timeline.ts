import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { normalizeGainPoints } from '../shared/ai'
import type {
  AiTimelineBundle, AiTimelineClip, AiTimelineClipInput, AiTimelineClipPatch, AiTimelineGainPoint, AiTimelineLane,
  AiTimelineMasterPatch, AiTimelineShotSpan, AiTimelineState
} from '../shared/ai'
import type { HistoryStoreLink } from './history'
import { inTransaction } from './sql-tx'

const LANES: AiTimelineLane[] = ['dialogue', 'ambient', 'music', 'sfx']
const MIN_CLIP_MS = 150
const MAX_UNDO = 50
const MIN_MASTER_DB = -60
const MAX_MASTER_DB = 12

function gainAt(points: AiTimelineGainPoint[], tMs: number): number {
  if (!points.length) return 0
  if (tMs <= points[0].tMs) return points[0].gainDb
  for (let index = 1; index < points.length; index += 1) {
    const prev = points[index - 1]
    const next = points[index]
    if (tMs <= next.tMs) {
      const span = next.tMs - prev.tMs
      return span <= 0 ? next.gainDb : Math.round(prev.gainDb + (next.gainDb - prev.gainDb) * ((tMs - prev.tMs) / span))
    }
  }
  return points[points.length - 1].gainDb
}

interface TimelineSnapshot {
  clips: any[]
  state: { masterGainDb: number; loudnessNorm: boolean; laneMuted: Record<string, boolean> }
}

interface HistoryEntry {
  label: string
  at: string
  snap: TimelineSnapshot
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function num(value: unknown, fallback = 0): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function bool(value: unknown): boolean {
  return value === true || value === 1 || value === '1'
}

function lane(value: unknown, fallback: AiTimelineLane = 'dialogue'): AiTimelineLane {
  return LANES.includes(value as AiTimelineLane) ? value as AiTimelineLane : fallback
}

function trackDisplayName(_track: any, span: { title: string }): string {
  return span.title || '镜头'
}

function playbackRateOf(value: unknown): number {
  return clamp(num(value, 1) || 1, 0.25, 4)
}

function timelineDurationMs(inMs: number, outMs: number, rate: number): number {
  return Math.max(0, Math.round(Math.max(0, outMs - inMs) / playbackRateOf(rate)))
}

export function nativeAudioRelPath(projectId: number, resultId: number): string {
  return `ai-projects/${projectId}/timeline/native-${resultId}.wav`
}

export function wavDurationMs(file: string): number | null {
  if (path.extname(file).toLowerCase() !== '.wav') return null
  let fd: number | null = null
  try {
    fd = fs.openSync(file, 'r')
    const size = fs.fstatSync(fd).size
    const buffer = Buffer.alloc(Math.min(size, 1024 * 1024))
    fs.readSync(fd, buffer, 0, buffer.length, 0)
    if (buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return null
    let offset = 12
    let byteRate = 0
    let dataBytes = 0
    while (offset + 8 <= buffer.length) {
      const id = buffer.toString('ascii', offset, offset + 4)
      const length = buffer.readUInt32LE(offset + 4)
      if (id === 'fmt ' && offset + 16 <= buffer.length) byteRate = buffer.readUInt32LE(offset + 16)
      if (id === 'data') {
        dataBytes = Math.min(length, size - offset - 8)
        break
      }
      offset += 8 + length + (length % 2)
    }
    if (!byteRate || !dataBytes) return null
    return Math.round((dataBytes / byteRate) * 1000)
  } catch {
    return null
  } finally {
    if (fd != null) {
      try { fs.closeSync(fd) } catch {}
    }
  }
}

export class TimelineStore {
  private historyLink: HistoryStoreLink | null = null

  constructor(private readonly db: DatabaseSync, private readonly root: string) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ai_timeline_clips (
        id INTEGER PRIMARY KEY,
        project_id INTEGER NOT NULL,
        lane TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        source_kind TEXT NOT NULL DEFAULT 'file',
        source_rel_path TEXT NOT NULL,
        source_track_id INTEGER,
        playback_rate REAL NOT NULL DEFAULT 1,
        anchor_outline_id INTEGER,
        anchor_offset_ms INTEGER NOT NULL DEFAULT 0,
        start_ms INTEGER NOT NULL DEFAULT 0,
        in_ms INTEGER NOT NULL DEFAULT 0,
        out_ms INTEGER NOT NULL DEFAULT 0,
        source_duration_ms INTEGER NOT NULL DEFAULT 0,
        gain_db REAL NOT NULL DEFAULT 0,
        fade_in_ms INTEGER NOT NULL DEFAULT 0,
        fade_out_ms INTEGER NOT NULL DEFAULT 0,
        muted INTEGER NOT NULL DEFAULT 0,
        split_group TEXT,
        gain_points_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ai_timeline_clips_project ON ai_timeline_clips(project_id, lane, id);
      CREATE INDEX IF NOT EXISTS idx_ai_timeline_clips_track ON ai_timeline_clips(project_id, source_track_id);
      CREATE TABLE IF NOT EXISTS ai_timeline_state (
        project_id INTEGER PRIMARY KEY,
        master_gain_db REAL NOT NULL DEFAULT 0,
        loudness_norm INTEGER NOT NULL DEFAULT 0,
        lane_muted_json TEXT NOT NULL DEFAULT '{}',
        undo_json TEXT NOT NULL DEFAULT '[]',
        redo_json TEXT NOT NULL DEFAULT '[]',
        tracks_synced INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
    `)
    const cols = this.db.prepare('PRAGMA table_info(ai_timeline_state)').all() as { name: string }[]
    if (!cols.some(column => column.name === 'tracks_synced')) {
      this.db.exec('ALTER TABLE ai_timeline_state ADD COLUMN tracks_synced INTEGER NOT NULL DEFAULT 0')
    }
    const clipCols = this.db.prepare('PRAGMA table_info(ai_timeline_clips)').all() as { name: string }[]
    if (!clipCols.some(column => column.name === 'gain_points_json')) {
      this.db.exec("ALTER TABLE ai_timeline_clips ADD COLUMN gain_points_json TEXT NOT NULL DEFAULT '[]'")
    }
    if (!clipCols.some(column => column.name === 'playback_rate')) {
      this.db.exec('ALTER TABLE ai_timeline_clips ADD COLUMN playback_rate REAL NOT NULL DEFAULT 1')
    }
    this.db.exec(`UPDATE ai_timeline_clips
      SET name = COALESCE((SELECT COALESCE(s.title, '镜头')
        FROM ai_shot_audio_tracks t LEFT JOIN ai_outline_shots s ON s.outline_id = t.outline_id AND s.project_id = t.project_id
        WHERE t.id = ai_timeline_clips.source_track_id AND t.project_id = ai_timeline_clips.project_id), name)
      WHERE source_kind = 'track' AND source_track_id IS NOT NULL AND (
        name = (SELECT t2.name FROM ai_shot_audio_tracks t2 WHERE t2.id = ai_timeline_clips.source_track_id)
        OR name = (SELECT COALESCE(s2.title, '镜头') || ' · ' || CASE t3.track WHEN 'ambient' THEN '背景' ELSE '台词' END
          FROM ai_shot_audio_tracks t3 LEFT JOIN ai_outline_shots s2 ON s2.outline_id = t3.outline_id AND s2.project_id = t3.project_id
          WHERE t3.id = ai_timeline_clips.source_track_id AND t3.project_id = ai_timeline_clips.project_id)
      )`)
    this.migrateLibraryClips()
  }

  // 旧版本片段直接引用声音库文件；改为拷贝式后一次性迁入项目 timeline 目录。
  private migrateLibraryClips(): void {
    let rows: { id: number; project_id: number; source_rel_path: string }[] = []
    try {
      rows = this.db.prepare("SELECT id, project_id, source_rel_path FROM ai_timeline_clips WHERE substr(source_rel_path, 1, 7) = 'sounds/'").all() as any[]
    } catch {
      return
    }
    for (const row of rows) {
      const source = path.join(this.root, String(row.source_rel_path || ''))
      if (!fs.existsSync(source)) continue
      const rel = this.copySource(Number(row.project_id), source)
      this.db.prepare('UPDATE ai_timeline_clips SET source_rel_path = ?, updated_at = ? WHERE id = ?').run(rel, this.now(), Number(row.id))
    }
  }

  private now(): string {
    return new Date().toISOString()
  }

  private ensureState(projectId: number): void {
    this.db.prepare('INSERT OR IGNORE INTO ai_timeline_state(project_id, updated_at) VALUES(?,?)').run(projectId, this.now())
  }

  private touchProject(projectId: number): void {
    this.db.prepare('UPDATE ai_projects SET updated_at = ? WHERE id = ?').run(this.now(), projectId)
  }

  private stateRow(projectId: number): any {
    this.ensureState(projectId)
    return this.db.prepare('SELECT * FROM ai_timeline_state WHERE project_id = ?').get(projectId)
  }

  state(projectId: number): AiTimelineState {
    const row = this.stateRow(projectId)
    const muted = (() => {
      try {
        const value = JSON.parse(String(row.lane_muted_json || '{}'))
        return value && typeof value === 'object' ? value : {}
      } catch {
        return {}
      }
    })()
    return {
      masterGainDb: clamp(num(row.master_gain_db), MIN_MASTER_DB, MAX_MASTER_DB),
      loudnessNorm: bool(row.loudness_norm),
      laneMuted: Object.fromEntries(LANES.map(item => [item, bool((muted as any)[item])])) as Record<AiTimelineLane, boolean>
    }
  }

  private history(projectId: number): { undo: HistoryEntry[]; redo: HistoryEntry[] } {
    const row = this.stateRow(projectId)
    return {
      undo: this.readHistory(row.undo_json),
      redo: this.readHistory(row.redo_json)
    }
  }

  private readHistory(raw: unknown): HistoryEntry[] {
    try {
      const list = JSON.parse(String(raw || '[]'))
      return Array.isArray(list) ? list.filter(item => item && item.snap && Array.isArray(item.snap.clips)).slice(-MAX_UNDO) : []
    } catch {
      return []
    }
  }

  private writeHistory(projectId: number, undo: HistoryEntry[], redo: HistoryEntry[]): void {
    this.db.prepare('UPDATE ai_timeline_state SET undo_json = ?, redo_json = ?, updated_at = ? WHERE project_id = ?')
      .run(JSON.stringify(undo.slice(-MAX_UNDO)), JSON.stringify(redo.slice(-MAX_UNDO)), this.now(), projectId)
  }

  private snapshot(projectId: number): TimelineSnapshot {
    return {
      clips: this.db.prepare('SELECT * FROM ai_timeline_clips WHERE project_id = ? ORDER BY id').all(projectId),
      state: this.state(projectId)
    }
  }

  private recordUndo(projectId: number, label: string, snapshot?: TimelineSnapshot): void {
    if (this.historyLink) {
      this.historyLink.record(projectId, label)
      return
    }
    const history = this.history(projectId)
    history.undo.push({ label, at: this.now(), snap: snapshot || this.snapshot(projectId) })
    this.writeHistory(projectId, history.undo, [])
  }

  setHistory(link: HistoryStoreLink | null): void {
    this.historyLink = link
  }

  historySnapshot(projectId: number): string {
    return JSON.stringify(this.snapshot(projectId))
  }

  restoreHistory(projectId: number, json: string): void {
    let snap: TimelineSnapshot
    try {
      snap = JSON.parse(json)
    } catch {
      throw new Error('混音历史记录已损坏')
    }
    if (!snap || !Array.isArray(snap.clips) || !snap.state) throw new Error('混音历史记录已损坏')
    inTransaction(this.db, () => {
      this.restore(projectId, snap)
      this.touchProject(projectId)
    })
  }

  private restore(projectId: number, snap: TimelineSnapshot): void {
    inTransaction(this.db, () => {
      const trackIds = new Set((this.db.prepare('SELECT id FROM ai_shot_audio_tracks WHERE project_id = ?').all(projectId) as any[]).map(row => Number(row.id)))
      this.db.prepare('DELETE FROM ai_timeline_clips WHERE project_id = ?').run(projectId)
      const insert = this.db.prepare(`INSERT INTO ai_timeline_clips(
        project_id, lane, name, source_kind, source_rel_path, source_track_id, playback_rate, anchor_outline_id,
        anchor_offset_ms, start_ms, in_ms, out_ms, source_duration_ms, gain_db, fade_in_ms, fade_out_ms,
        muted, split_group, gain_points_json, created_at, updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      for (const row of snap.clips) {
        if (row.source_track_id != null && !trackIds.has(Number(row.source_track_id))) continue
        insert.run(
          projectId, lane(row.lane), row.name || '', row.source_kind || 'file', row.source_rel_path,
          row.source_track_id ?? null, playbackRateOf(row.playback_rate), row.anchor_outline_id ?? null, num(row.anchor_offset_ms), num(row.start_ms),
          num(row.in_ms), num(row.out_ms), num(row.source_duration_ms), num(row.gain_db), num(row.fade_in_ms),
          num(row.fade_out_ms), bool(row.muted) ? 1 : 0, row.split_group ?? null, row.gain_points_json || '[]',
          row.created_at || this.now(), row.updated_at || this.now()
        )
      }
      this.ensureState(projectId)
      this.db.prepare('UPDATE ai_timeline_state SET master_gain_db = ?, loudness_norm = ?, lane_muted_json = ?, updated_at = ? WHERE project_id = ?')
        .run(clamp(num(snap.state.masterGainDb), MIN_MASTER_DB, MAX_MASTER_DB), snap.state.loudnessNorm ? 1 : 0,
          JSON.stringify(snap.state.laneMuted || {}), this.now(), projectId)
    })
  }

  undo(projectId: number): AiTimelineBundle | null {
    if (this.historyLink) {
      if (!this.historyLink.undo(projectId)) return null
      return this.getBundle(projectId)
    }
    return inTransaction(this.db, () => {
      const history = this.history(projectId)
      const entry = history.undo.pop()
      if (!entry) return null
      history.redo.push({ label: entry.label, at: this.now(), snap: this.snapshot(projectId) })
      this.restore(projectId, entry.snap)
      this.writeHistory(projectId, history.undo, history.redo)
      this.touchProject(projectId)
      return this.getBundle(projectId)
    })
  }

  redo(projectId: number): AiTimelineBundle | null {
    if (this.historyLink) {
      if (!this.historyLink.redo(projectId)) return null
      return this.getBundle(projectId)
    }
    return inTransaction(this.db, () => {
      const history = this.history(projectId)
      const entry = history.redo.pop()
      if (!entry) return null
      history.undo.push({ label: entry.label, at: this.now(), snap: this.snapshot(projectId) })
      this.restore(projectId, entry.snap)
      this.writeHistory(projectId, history.undo, history.redo)
      this.touchProject(projectId)
      return this.getBundle(projectId)
    })
  }

  private clipFromRow(row: any): AiTimelineClip {
    const rel = String(row.source_rel_path || '')
    const abs = rel ? path.join(this.root, rel) : ''
    return {
      id: Number(row.id),
      projectId: Number(row.project_id),
      lane: lane(row.lane),
      name: String(row.name || ''),
      sourceKind: row.source_kind === 'track' || row.source_kind === 'native' ? row.source_kind : 'file',
      sourceRelPath: rel,
      sourceTrackId: row.source_track_id == null ? null : Number(row.source_track_id),
      playbackRate: playbackRateOf(row.playback_rate),
      anchorOutlineId: row.anchor_outline_id == null ? null : Number(row.anchor_outline_id),
      anchorOffsetMs: num(row.anchor_offset_ms),
      startMs: num(row.start_ms),
      inMs: num(row.in_ms),
      outMs: num(row.out_ms),
      sourceDurationMs: num(row.source_duration_ms),
      gainDb: num(row.gain_db),
      fadeInMs: num(row.fade_in_ms),
      fadeOutMs: num(row.fade_out_ms),
      muted: bool(row.muted),
      automation: (() => {
        try { return normalizeGainPoints(JSON.parse(String(row.gain_points_json || '[]'))) } catch { return [] }
      })(),
      splitGroup: row.split_group || null,
      url: abs && fs.existsSync(abs) ? `media://local/?p=${encodeURIComponent(abs)}` : null,
      missing: !abs || !fs.existsSync(abs),
      createdAt: String(row.created_at || ''),
      updatedAt: String(row.updated_at || '')
    }
  }

  clips(projectId: number): AiTimelineClip[] {
    return (this.db.prepare('SELECT * FROM ai_timeline_clips WHERE project_id = ? ORDER BY start_ms, id').all(projectId) as any[]).map(row => this.clipFromRow(row))
  }

  spans(projectId: number): AiTimelineShotSpan[] {
    const nodes = this.db.prepare('SELECT id, parent_id, kind, sort, title FROM ai_outline_nodes WHERE project_id = ?').all(projectId) as any[]
    const shots = new Map<number, any>((this.db.prepare('SELECT outline_id, title, duration_ms FROM ai_outline_shots WHERE project_id = ?').all(projectId) as any[]).map(row => [Number(row.outline_id), row]))
    const editLayout = new Map<number, { startMs: number; durationMs: number }>()
    const docRow = this.db.prepare('SELECT doc_json FROM ai_edit_docs WHERE project_id = ?').get(projectId) as { doc_json: string } | undefined
    if (docRow) {
      try {
        const doc = JSON.parse(String(docRow.doc_json || '{}'))
        if (String(doc?.schema || '').startsWith('gengsucai-edit/') && Array.isArray(doc.shots)) {
          let cursor = 0
          for (const shot of doc.shots) {
            const segments = Array.isArray(shot?.segments) && shot.segments.length ? shot.segments : [shot]
            let duration = 0
            for (const segment of segments) {
              const speed = Math.max(0.25, Math.min(4, num(segment?.effects?.speed) || 1))
              duration += Math.round(Math.max(0, num(segment?.outMs) - num(segment?.inMs)) / speed)
            }
            if (duration <= 0) continue
            const startMs = Math.max(cursor, Math.round(num(shot?.startMs, cursor)))
            editLayout.set(Number(shot?.outlineId), { startMs, durationMs: duration })
            cursor = startMs + duration
          }
        }
      } catch {}
    }
    const durationOf = (id: number, fallback: unknown): number => {
      const edited = editLayout.get(id)
      return edited ? edited.durationMs : Math.max(0, num(fallback))
    }
    const children = new Map<number | null, any[]>()
    for (const node of nodes) {
      const parent = node.parent_id == null ? null : Number(node.parent_id)
      if (!children.has(parent)) children.set(parent, [])
      children.get(parent)!.push(node)
    }
    for (const list of children.values()) list.sort((a, b) => num(a.sort) - num(b.sort) || Number(a.id) - Number(b.id))
    const result: AiTimelineShotSpan[] = []
    const visited = new Set<number>()
    const visit = (parent: number | null) => {
      for (const node of children.get(parent) || []) {
        if (node.kind === 'shot') {
          const id = Number(node.id)
          if (visited.has(id)) continue
          visited.add(id)
          const shot = shots.get(id)
          result.push({
            outlineId: id,
            title: String(shot?.title || node.title || ''),
            startMs: 0,
            endMs: 0,
            durationMs: durationOf(id, shot?.duration_ms)
          })
        } else {
          visit(Number(node.id))
        }
      }
    }
    visit(null)
    for (const [id, row] of shots) {
      if (visited.has(id)) continue
      result.push({ outlineId: id, title: String(row.title || ''), startMs: 0, endMs: 0, durationMs: durationOf(id, row.duration_ms) })
    }
    if (editLayout.size) {
      let tail = 0
      for (const layout of editLayout.values()) tail = Math.max(tail, layout.startMs + layout.durationMs)
      for (const span of result) {
        const layout = editLayout.get(span.outlineId)
        if (layout) {
          span.startMs = layout.startMs
          span.endMs = layout.startMs + layout.durationMs
          span.durationMs = layout.durationMs
        } else {
          span.startMs = tail
          span.endMs = tail + span.durationMs
          tail = span.endMs
        }
      }
      result.sort((a, b) => a.startMs - b.startMs || a.outlineId - b.outlineId)
    } else {
      let cursor = 0
      for (const span of result) {
        span.startMs = cursor
        span.endMs = cursor + span.durationMs
        cursor = span.endMs
      }
    }
    return result
  }

  private syncTracks(projectId: number, spans: AiTimelineShotSpan[]): void {
    const references = new Set((this.db.prepare('SELECT source_track_id FROM ai_timeline_clips WHERE project_id = ? AND source_track_id IS NOT NULL').all(projectId) as any[]).map(row => Number(row.source_track_id)))
    const tracks = this.db.prepare('SELECT id, outline_id, track, name, rel_path FROM ai_shot_audio_tracks WHERE project_id = ? ORDER BY id').all(projectId) as any[]
    const spanMap = new Map(spans.map(span => [span.outlineId, span]))
    for (const track of tracks) {
      const trackId = Number(track.id)
      if (references.has(trackId)) continue
      const span = spanMap.get(Number(track.outline_id))
      if (!span) continue
      const abs = path.join(this.root, String(track.rel_path || ''))
      const duration = wavDurationMs(abs) || span.durationMs || 3000
      const now = this.now()
      this.db.prepare(`INSERT INTO ai_timeline_clips(
        project_id, lane, name, source_kind, source_rel_path, source_track_id, anchor_outline_id, anchor_offset_ms,
        start_ms, in_ms, out_ms, source_duration_ms, gain_db, fade_in_ms, fade_out_ms, muted, created_at, updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        projectId, lane(track.track), trackDisplayName(track, span),
        'track', track.rel_path, trackId, span.outlineId, 0, span.startMs, 0, duration, duration,
        0, 0, 0, 0, now, now
      )
      references.add(trackId)
    }
  }

  // 视频原生声以链接片段形式落在台词轨：几何完全由装配镜头分段派生，只保留增益、淡入淡出、静音与自动化
  syncNativeClips(projectId: number): void {
    const docRow = this.db.prepare('SELECT doc_json FROM ai_edit_docs WHERE project_id = ?').get(projectId) as { doc_json: string } | undefined
    if (!docRow) {
      this.db.prepare("DELETE FROM ai_timeline_clips WHERE project_id = ? AND source_kind = 'native'").run(projectId)
      return
    }
    let doc: any
    try {
      doc = JSON.parse(String(docRow.doc_json || '{}'))
    } catch {
      return
    }
    if (!String(doc?.schema || '').startsWith('gengsucai-edit/') || !Array.isArray(doc.shots)) return
    const metas = new Map<number, { title: string; durationMs: number }>()
    for (const row of this.db.prepare('SELECT outline_id, title, duration_ms FROM ai_outline_shots WHERE project_id = ?').all(projectId) as any[]) {
      metas.set(Number(row.outline_id), { title: String(row.title || ''), durationMs: Math.round(num(row.duration_ms)) })
    }
    const results = new Map<number, string>()
    for (const row of this.db.prepare("SELECT id, rel_path FROM ai_shot_results WHERE project_id = ? AND kind = 'video'").all(projectId) as any[]) {
      results.set(Number(row.id), String(row.rel_path || ''))
    }
    const desired = new Map<string, {
      outlineId: number
      anchorOffsetMs: number
      startMs: number
      inMs: number
      outMs: number
      sourceDurationMs: number
      sourceRelPath: string
      name: string
      playbackRate: number
    }>()
    for (const shot of doc.shots) {
      if (!shot || shot.hidden) continue
      const outlineId = Number(shot.outlineId)
      if (!Number.isFinite(outlineId)) continue
      const meta = metas.get(outlineId)
      const title = (meta?.title || '').trim() || `镜头 ${outlineId}`
      const segments = Array.isArray(shot.segments) && shot.segments.length ? shot.segments : [shot]
      const shotStart = Math.max(0, Math.round(num(shot.startMs)))
      let offset = 0
      for (const [segmentIndex, segment] of segments.entries()) {
        const speed = playbackRateOf(segment?.effects?.speed ?? 1)
        const segIn = Math.max(0, Math.round(num(segment?.inMs)))
        const segOut = Math.max(0, Math.round(num(segment?.outMs)))
        const duration = timelineDurationMs(segIn, segOut, speed)
        const audio = String(segment?.audio ?? shot?.audio ?? 'mix')
        if (audio === 'native' && segOut > segIn) {
          const resultId = Number(segment?.takeResultId ?? shot?.takeResultId)
          const resultRel = results.get(resultId)
          const wavRel = nativeAudioRelPath(projectId, resultId)
          const wavAbs = path.join(this.root, wavRel)
          if (resultRel && Number.isFinite(resultId) && fs.existsSync(wavAbs)) {
            const wavMs = wavDurationMs(wavAbs) || 0
            const sourceDurationMs = Math.max(wavMs, segOut, meta?.durationMs || 0)
            const name = `${title} · 原声${segments.length > 1 ? ` · 第 ${segmentIndex + 1} 段` : ''}`.slice(0, 160)
            desired.set(`${outlineId}:${offset}`, {
              outlineId,
              anchorOffsetMs: offset,
              startMs: shotStart + offset,
              inMs: segIn,
              outMs: segOut,
              sourceDurationMs,
              sourceRelPath: wavRel,
              name,
              playbackRate: speed
            })
          }
        }
        offset += duration
      }
    }
    const nativeRows = this.db.prepare("SELECT * FROM ai_timeline_clips WHERE project_id = ? AND source_kind = 'native'").all(projectId) as any[]
    const existing = new Map<string, any>()
    for (const row of nativeRows) {
      if (row.anchor_outline_id == null) continue
      existing.set(`${Number(row.anchor_outline_id)}:${Math.round(num(row.anchor_offset_ms))}`, row)
    }
    const touched = new Set<number>()
    inTransaction(this.db, () => {
      const now = this.now()
      const insert = this.db.prepare(`INSERT INTO ai_timeline_clips(
        project_id, lane, name, source_kind, source_rel_path, source_track_id, playback_rate, anchor_outline_id, anchor_offset_ms,
        start_ms, in_ms, out_ms, source_duration_ms, gain_db, fade_in_ms, fade_out_ms, muted, created_at, updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      const update = this.db.prepare(`UPDATE ai_timeline_clips SET lane = 'dialogue', name = ?, source_rel_path = ?, source_track_id = NULL,
        playback_rate = ?, anchor_outline_id = ?, anchor_offset_ms = ?, start_ms = ?, in_ms = ?, out_ms = ?, source_duration_ms = ?, updated_at = ?
        WHERE id = ? AND project_id = ?`)
      for (const [key, item] of desired) {
        const row = existing.get(key)
        if (row) {
          touched.add(Number(row.id))
          const same = String(row.name || '') === item.name
            && String(row.source_rel_path || '') === item.sourceRelPath
            && String(row.lane) === 'dialogue'
            && row.source_track_id == null
            && Math.abs(playbackRateOf(row.playback_rate) - item.playbackRate) < 0.001
            && num(row.start_ms) === item.startMs
            && num(row.in_ms) === item.inMs
            && num(row.out_ms) === item.outMs
            && num(row.source_duration_ms) === item.sourceDurationMs
            && num(row.anchor_offset_ms) === item.anchorOffsetMs
          if (same) continue
          update.run(item.name, item.sourceRelPath, item.playbackRate, item.outlineId, item.anchorOffsetMs,
            item.startMs, item.inMs, item.outMs, item.sourceDurationMs, now, Number(row.id), projectId)
        } else {
          insert.run(projectId, 'dialogue', item.name, 'native', item.sourceRelPath, null, item.playbackRate, item.outlineId, item.anchorOffsetMs,
            item.startMs, item.inMs, item.outMs, item.sourceDurationMs, 0, 0, 0, 0, now, now)
        }
      }
      const remove = this.db.prepare('DELETE FROM ai_timeline_clips WHERE id = ? AND project_id = ?')
      for (const row of nativeRows) {
        if (!touched.has(Number(row.id))) remove.run(Number(row.id), projectId)
      }
    })
  }

  unlinkNativeClip(projectId: number, id: number): void {
    const row = this.db.prepare('SELECT id, source_kind FROM ai_timeline_clips WHERE id = ? AND project_id = ?').get(id, projectId) as any
    if (!row) throw new Error('片段不存在')
    if (String(row.source_kind) !== 'native') throw new Error('只有与视频链接的原生声片段需要解除链接')
    this.db.prepare("UPDATE ai_timeline_clips SET source_kind = 'file', anchor_outline_id = NULL, anchor_offset_ms = 0, updated_at = ? WHERE id = ? AND project_id = ?")
      .run(this.now(), id, projectId)
  }

  removeClipRaw(projectId: number, id: number): void {
    this.db.prepare('DELETE FROM ai_timeline_clips WHERE id = ? AND project_id = ?').run(id, projectId)
  }

  addTrackClip(projectId: number, trackId: number): void {
    const exists = this.db.prepare('SELECT id FROM ai_timeline_clips WHERE project_id = ? AND source_track_id = ?').get(projectId, trackId)
    if (exists) return
    const track = this.db.prepare('SELECT id, outline_id, track, name, rel_path FROM ai_shot_audio_tracks WHERE id = ? AND project_id = ?').get(trackId, projectId) as any
    if (!track) return
    const span = this.spanFor(projectId, Number(track.outline_id))
    if (!span) return
    const abs = path.join(this.root, String(track.rel_path || ''))
    const duration = wavDurationMs(abs) || span.durationMs || 3000
    const now = this.now()
    this.db.prepare(`INSERT INTO ai_timeline_clips(
      project_id, lane, name, source_kind, source_rel_path, source_track_id, anchor_outline_id, anchor_offset_ms,
      start_ms, in_ms, out_ms, source_duration_ms, gain_db, fade_in_ms, fade_out_ms, muted, created_at, updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      projectId, lane(track.track), trackDisplayName(track, span),
      'track', track.rel_path, trackId, span.outlineId, 0, span.startMs, 0, duration, duration,
      0, 0, 0, 0, now, now
    )
  }

  dropTrackClips(projectId: number, trackId: number): void {
    this.db.prepare('DELETE FROM ai_timeline_clips WHERE project_id = ? AND source_track_id = ?').run(projectId, trackId)
  }

  dropTrackClipsByOutline(projectId: number, outlineId: number): void {
    this.db.prepare('DELETE FROM ai_timeline_clips WHERE project_id = ? AND source_track_id IN (SELECT id FROM ai_shot_audio_tracks WHERE project_id = ? AND outline_id = ?)')
      .run(projectId, projectId, outlineId)
  }

  private duration(spans: AiTimelineShotSpan[], clips: AiTimelineClip[]): number {
    let end = spans.length ? spans[spans.length - 1].endMs : 0
    for (const clip of clips) end = Math.max(end, clip.startMs + timelineDurationMs(clip.inMs, clip.outMs, clip.playbackRate))
    return Math.max(1000, end)
  }

  getBundle(projectId: number): AiTimelineBundle {
    const spans = this.spans(projectId)
    const stateRow = this.stateRow(projectId)
    if (!bool(stateRow.tracks_synced)) {
      this.syncTracks(projectId, spans)
      this.db.prepare('UPDATE ai_timeline_state SET tracks_synced = 1 WHERE project_id = ?').run(projectId)
    }
    this.syncNativeClips(projectId)
    this.reanchor(projectId)
    const clips = this.clips(projectId)
    const history = this.history(projectId)
    const labels = this.historyLink ? this.historyLink.labels(projectId) : null
    return {
      projectId,
      durationMs: this.duration(spans, clips),
      spans,
      clips,
      state: this.state(projectId),
      history: labels || {
        undo: history.undo.map(({ label, at }) => ({ label, at })),
        redo: history.redo.map(({ label, at }) => ({ label, at }))
      }
    }
  }

  private spanFor(projectId: number, outlineId: number | null): AiTimelineShotSpan | null {
    if (outlineId == null) return null
    return this.spans(projectId).find(span => span.outlineId === outlineId) || null
  }

  private spanAt(projectId: number, ms: number): AiTimelineShotSpan | null {
    const spans = this.spans(projectId)
    if (!spans.length) return null
    return spans.find(span => ms >= span.startMs && ms < span.endMs) || (ms >= spans[spans.length - 1].endMs ? spans[spans.length - 1] : null)
  }

  private copySource(projectId: number, filePath: string): string {
    const source = path.resolve(filePath)
    if (!fs.existsSync(source) || !fs.statSync(source).isFile()) throw new Error('音频文件不存在')
    if (fs.statSync(source).size > 100 * 1024 * 1024) throw new Error('音频文件超过 100MB')
    const ext = (path.extname(source) || '.wav').toLowerCase().replace(/[^.a-z0-9]/g, '')
    const sha = crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex')
    const rel = `ai-projects/${projectId}/timeline/${sha}${ext}`
    const abs = path.join(this.root, rel)
    if (!fs.existsSync(abs)) {
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.copyFileSync(source, abs)
    }
    return rel
  }

  addClip(projectId: number, input: AiTimelineClipInput): AiTimelineClip {
    let rel = String(input.sourceRelPath || '').replace(/\\/g, '/')
    let sourceKind: 'track' | 'file' = 'file'
    let sourceTrackId: number | null = input.sourceTrackId == null ? null : Number(input.sourceTrackId)
    let fallbackName = ''
    let trackLane: AiTimelineLane | null = null
    let anchorOutlineId = input.anchorOutlineId == null ? null : Number(input.anchorOutlineId)
    if (sourceTrackId != null) {
      const track = this.db.prepare('SELECT id, outline_id, track, name, rel_path FROM ai_shot_audio_tracks WHERE id = ? AND project_id = ?').get(sourceTrackId, projectId) as any
      if (!track) throw new Error('镜头音轨不存在')
      rel = String(track.rel_path || '')
      sourceKind = 'track'
      fallbackName = String(track.name || '')
      trackLane = lane(track.track)
      if (input.anchorOutlineId === undefined) anchorOutlineId = Number(track.outline_id)
    } else if (!rel) {
      if (!input.filePath) throw new Error('缺少音频来源')
      rel = this.copySource(projectId, String(input.filePath))
    }
    if (!sourceTrackId && rel.startsWith('sounds/')) {
      try {
        const library = this.db.prepare('SELECT name FROM sound_assets WHERE rel_path = ?').get(rel) as { name?: string } | undefined
        if (library?.name) fallbackName = String(library.name)
      } catch {}
      const source = path.join(this.root, rel)
      if (fs.existsSync(source)) rel = this.copySource(projectId, source)
    }
    const abs = path.join(this.root, rel)
    if (!fs.existsSync(abs)) throw new Error('音频文件不存在')
    const probed = wavDurationMs(abs)
    const sourceDurationMs = Math.max(0, Math.round(num(input.sourceDurationMs, probed || 0)))
    const span = this.spanFor(projectId, anchorOutlineId)
    const anchorOffsetMs = Math.max(0, Math.round(num(input.anchorOffsetMs)))
    let startMs = Math.max(0, Math.round(num(input.startMs, span ? span.startMs + anchorOffsetMs : 0)))
    if (span) startMs = span.startMs + anchorOffsetMs
    let outMs = Math.round(num(input.outMs, sourceDurationMs || (span ? span.durationMs : 0)))
    if (sourceDurationMs > 0) outMs = Math.min(outMs, sourceDurationMs)
    if (outMs <= 0) outMs = Math.min(3000, Math.max(MIN_CLIP_MS, span?.durationMs || 3000))
    const inMs = clamp(Math.round(num(input.inMs)), 0, Math.max(0, outMs - MIN_CLIP_MS))
    const clipLane = lane(input.lane, trackLane || 'music')
    const name = String(input.name || fallbackName || path.basename(rel) || (clipLane === 'dialogue' ? '台词' : '音频')).trim().slice(0, 160)
    const now = this.now()
    return inTransaction(this.db, () => {
      this.recordUndo(projectId, '添加片段')
      const result = this.db.prepare(`INSERT INTO ai_timeline_clips(
        project_id, lane, name, source_kind, source_rel_path, source_track_id, anchor_outline_id, anchor_offset_ms,
        start_ms, in_ms, out_ms, source_duration_ms, gain_db, fade_in_ms, fade_out_ms, muted, created_at, updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        projectId, clipLane, name, sourceKind, rel, sourceTrackId, anchorOutlineId, anchorOffsetMs,
        startMs, inMs, outMs, sourceDurationMs, clamp(Math.round(num(input.gainDb)), -60, 12),
        clamp(Math.round(num(input.fadeInMs)), 0, 2000), clamp(Math.round(num(input.fadeOutMs)), 0, 2000),
        input.muted ? 1 : 0, now, now
      )
      this.touchProject(projectId)
      const row = this.db.prepare('SELECT * FROM ai_timeline_clips WHERE id = ?').get(Number(result.lastInsertRowid))
      return this.clipFromRow(row)
    })
  }

  duplicateClip(projectId: number, id: number): void {
    const row = this.db.prepare('SELECT * FROM ai_timeline_clips WHERE project_id = ? AND id = ?').get(projectId, id) as any
    if (!row) throw new Error('片段不存在')
    if (String(row.source_kind) === 'native') throw new Error('原生声片段与视频链接：先解除链接再复制')
    const rate = playbackRateOf(row.playback_rate)
    const dur = Math.max(MIN_CLIP_MS, timelineDurationMs(num(row.in_ms), num(row.out_ms), rate))
    const newStart = num(row.start_ms) + dur
    const laneName = String(row.lane)
    inTransaction(this.db, () => {
      this.recordUndo(projectId, '复制片段')
      const others = this.db.prepare(`SELECT id, start_ms, in_ms, out_ms, playback_rate, anchor_outline_id, anchor_offset_ms FROM ai_timeline_clips
        WHERE project_id = ? AND lane = ? AND id != ? AND source_kind != 'native' ORDER BY start_ms`).all(projectId, laneName, row.id) as any[]
      const update = this.db.prepare('UPDATE ai_timeline_clips SET start_ms = ?, anchor_offset_ms = ?, updated_at = ? WHERE id = ? AND project_id = ?')
      let boundary = newStart + dur
      for (const other of others) {
        const start = num(other.start_ms)
        if (start < newStart) continue
        if (start >= boundary) break
        const len = Math.max(MIN_CLIP_MS, timelineDurationMs(num(other.in_ms), num(other.out_ms), playbackRateOf(other.playback_rate)))
        const anchor = other.anchor_outline_id == null ? null : Number(other.anchor_outline_id)
        let offset = num(other.anchor_offset_ms)
        if (anchor != null) {
          const span = this.spanFor(projectId, anchor)
          if (span) offset = boundary - span.startMs
        }
        update.run(boundary, Math.max(0, Math.round(offset)), this.now(), Number(other.id), projectId)
        boundary += len
      }
      const anchor = row.anchor_outline_id == null ? null : Number(row.anchor_outline_id)
      let anchorOffset = num(row.anchor_offset_ms)
      if (anchor != null) {
        const span = this.spanFor(projectId, anchor)
        if (span) anchorOffset = newStart - span.startMs
      }
      const now = this.now()
      this.db.prepare(`INSERT INTO ai_timeline_clips(
        project_id, lane, name, source_kind, source_rel_path, source_track_id, playback_rate, anchor_outline_id, anchor_offset_ms,
        start_ms, in_ms, out_ms, source_duration_ms, gain_db, fade_in_ms, fade_out_ms, muted, split_group, gain_points_json, created_at, updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        projectId, laneName, String(row.name || ''), String(row.source_kind || 'file'), String(row.source_rel_path || ''),
        row.source_track_id ?? null, rate, anchor, Math.max(0, Math.round(anchorOffset)),
        newStart, num(row.in_ms), num(row.out_ms), num(row.source_duration_ms), num(row.gain_db),
        num(row.fade_in_ms), num(row.fade_out_ms), num(row.muted) ? 1 : 0, null, String(row.gain_points_json || '[]'), now, now
      )
      this.touchProject(projectId)
    })
  }

  followShotTrim(projectId: number, outlineId: number, prev: { inMs: number; outMs: number }, next: { inMs: number; outMs: number }): void {
    const rows = this.db.prepare(`SELECT id, in_ms, out_ms, source_duration_ms FROM ai_timeline_clips
      WHERE project_id = ? AND lane = 'dialogue' AND anchor_outline_id = ? AND source_kind != 'native'`).all(projectId, outlineId) as any[]
    const update = this.db.prepare('UPDATE ai_timeline_clips SET in_ms = ?, out_ms = ?, updated_at = ? WHERE id = ? AND project_id = ?')
    const delta = next.inMs - prev.inMs
    for (const row of rows) {
      const out = num(row.out_ms)
      const source = num(row.source_duration_ms)
      // 只跟随仍覆盖整条镜头音频的片段；用户在工作台里单独裁过的保持原样。
      if (num(row.in_ms) !== prev.inMs || out !== Math.min(prev.outMs, source)) continue
      const inMs = Math.max(0, Math.min(num(row.in_ms) + delta, out - MIN_CLIP_MS))
      const outMs = Math.max(inMs + MIN_CLIP_MS, Math.min(out, next.outMs))
      if (inMs === num(row.in_ms) && outMs === out) continue
      update.run(inMs, outMs, this.now(), Number(row.id), projectId)
    }
  }

  updateClip(projectId: number, id: number, patch: AiTimelineClipPatch): AiTimelineClip {
    const row = this.db.prepare('SELECT * FROM ai_timeline_clips WHERE id = ? AND project_id = ?').get(id, projectId) as any
    if (!row) throw new Error('片段不存在')
    const clip = this.clipFromRow(row)
    if (clip.sourceKind === 'native' && ['lane', 'startMs', 'inMs', 'outMs', 'sourceDurationMs', 'anchorOutlineId', 'anchorOffsetMs'].some(key => (patch as any)[key] !== undefined)) {
      throw new Error('原生声片段与视频链接：位置和入出点随视频；先解除链接再调整')
    }
    const nextLane = patch.lane === undefined ? clip.lane : lane(patch.lane, clip.lane)
    const nextName = patch.name === undefined ? clip.name : (String(patch.name || '').trim().slice(0, 160) || clip.name)
    const sourceDurationMs = patch.sourceDurationMs === undefined ? clip.sourceDurationMs : Math.max(0, Math.round(num(patch.sourceDurationMs)))
    let anchorOutlineId = patch.anchorOutlineId === undefined ? clip.anchorOutlineId : (patch.anchorOutlineId == null ? null : Number(patch.anchorOutlineId))
    let anchorOffsetMs = patch.anchorOffsetMs === undefined ? clip.anchorOffsetMs : Math.max(0, Math.round(num(patch.anchorOffsetMs)))
    let startMs = patch.startMs === undefined ? clip.startMs : Math.max(0, Math.round(num(patch.startMs)))
    const span = this.spanFor(projectId, anchorOutlineId)
    if (span) {
      if (patch.anchorOffsetMs !== undefined) startMs = span.startMs + anchorOffsetMs
      else if (patch.startMs !== undefined) {
        const target = this.spanAt(projectId, startMs) || span
        anchorOutlineId = target.outlineId
        anchorOffsetMs = Math.max(0, startMs - target.startMs)
        startMs = target.startMs + anchorOffsetMs
      } else startMs = span.startMs + anchorOffsetMs
    } else if (patch.anchorOutlineId !== undefined && anchorOutlineId != null) {
      throw new Error('镜头不存在')
    }
    let inMs = patch.inMs === undefined ? clip.inMs : Math.max(0, Math.round(num(patch.inMs)))
    let outMs = patch.outMs === undefined ? clip.outMs : Math.max(MIN_CLIP_MS, Math.round(num(patch.outMs)))
    if (sourceDurationMs > 0) outMs = Math.min(outMs, sourceDurationMs)
    inMs = clamp(inMs, 0, Math.max(0, outMs - MIN_CLIP_MS))
    const duration = Math.max(1, timelineDurationMs(inMs, outMs, clip.playbackRate))
    const gainDb = patch.gainDb === undefined ? clip.gainDb : clamp(Math.round(num(patch.gainDb)), -60, 12)
    const fadeInMs = patch.fadeInMs === undefined ? clip.fadeInMs : clamp(Math.round(num(patch.fadeInMs)), 0, Math.min(2000, Math.floor(duration / 2)))
    const fadeOutMs = patch.fadeOutMs === undefined ? clip.fadeOutMs : clamp(Math.round(num(patch.fadeOutMs)), 0, Math.min(2000, Math.floor(duration / 2)))
    const muted = patch.muted === undefined ? clip.muted : bool(patch.muted)
    const automation = patch.automation === undefined ? clip.automation : normalizeGainPoints(patch.automation)
    return inTransaction(this.db, () => {
      this.recordUndo(projectId, '调整片段')
      this.db.prepare(`UPDATE ai_timeline_clips SET lane = ?, name = ?, anchor_outline_id = ?, anchor_offset_ms = ?, start_ms = ?,
        in_ms = ?, out_ms = ?, source_duration_ms = ?, gain_db = ?, fade_in_ms = ?, fade_out_ms = ?, muted = ?, gain_points_json = ?, updated_at = ?
        WHERE id = ? AND project_id = ?`).run(
        nextLane, nextName, anchorOutlineId, anchorOffsetMs, startMs, inMs, outMs, sourceDurationMs,
        gainDb, fadeInMs, fadeOutMs, muted ? 1 : 0, JSON.stringify(automation), this.now(), id, projectId
      )
      this.touchProject(projectId)
      return this.clipFromRow(this.db.prepare('SELECT * FROM ai_timeline_clips WHERE id = ?').get(id))
    })
  }

  removeClip(projectId: number, id: number): void {
    const row = this.db.prepare('SELECT id FROM ai_timeline_clips WHERE id = ? AND project_id = ?').get(id, projectId)
    if (!row) throw new Error('片段不存在')
    inTransaction(this.db, () => {
      this.recordUndo(projectId, '删除片段')
      this.db.prepare('DELETE FROM ai_timeline_clips WHERE id = ? AND project_id = ?').run(id, projectId)
      this.touchProject(projectId)
    })
  }

  splitClip(projectId: number, id: number, atMs: number): AiTimelineClip[] {
    const row = this.db.prepare('SELECT * FROM ai_timeline_clips WHERE id = ? AND project_id = ?').get(id, projectId) as any
    if (!row) throw new Error('片段不存在')
    const clip = this.clipFromRow(row)
    if (clip.sourceKind === 'native') throw new Error('原生声片段与视频链接：先解除链接再分开')
    const rate = clip.playbackRate
    const end = clip.startMs + timelineDurationMs(clip.inMs, clip.outMs, rate)
    const at = Math.round(num(atMs))
    if (at <= clip.startMs + 120 || at >= end - 120) throw new Error('播放头不在片段内部')
    const group = clip.splitGroup || `sg-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`
    const splitIn = clip.inMs + Math.round((at - clip.startMs) * rate)
    return inTransaction(this.db, () => {
      this.recordUndo(projectId, '分开片段')
      const splitOffset = at - clip.startMs
      const leftPoints = clip.automation.length
        ? [...clip.automation.filter(point => point.tMs < splitOffset), { tMs: splitOffset, gainDb: gainAt(clip.automation, splitOffset) }]
        : []
      const rightPoints = clip.automation.length
        ? [{ tMs: 0, gainDb: gainAt(clip.automation, splitOffset) }, ...clip.automation.filter(point => point.tMs > splitOffset).map(point => ({ tMs: point.tMs - splitOffset, gainDb: point.gainDb }))]
        : []
      this.db.prepare('UPDATE ai_timeline_clips SET out_ms = ?, fade_out_ms = 0, split_group = ?, gain_points_json = ?, updated_at = ? WHERE id = ? AND project_id = ?')
        .run(splitIn, group, JSON.stringify(normalizeGainPoints(leftPoints)), this.now(), id, projectId)
      const now = this.now()
      const right = this.db.prepare(`INSERT INTO ai_timeline_clips(
        project_id, lane, name, source_kind, source_rel_path, source_track_id, playback_rate, anchor_outline_id, anchor_offset_ms,
        start_ms, in_ms, out_ms, source_duration_ms, gain_db, fade_in_ms, fade_out_ms, muted, split_group, gain_points_json, created_at, updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        projectId, clip.lane, clip.name, clip.sourceKind, row.source_rel_path, clip.sourceTrackId, rate,
        clip.anchorOutlineId, clip.anchorOutlineId == null ? clip.anchorOffsetMs : clip.anchorOffsetMs + (at - clip.startMs),
        at, splitIn, clip.outMs, clip.sourceDurationMs, clip.gainDb, 0, clip.fadeOutMs, clip.muted ? 1 : 0, group,
        JSON.stringify(normalizeGainPoints(rightPoints)), now, now
      )
      this.touchProject(projectId)
      return [this.clipFromRow(this.db.prepare('SELECT * FROM ai_timeline_clips WHERE id = ?').get(id)), this.clipFromRow(this.db.prepare('SELECT * FROM ai_timeline_clips WHERE id = ?').get(Number(right.lastInsertRowid)))]
    })
  }

  private mergeCandidates(projectId: number, id: number, otherId?: number): { left: AiTimelineClip; right: AiTimelineClip } | null {
    const clip = this.clips(projectId).find(item => item.id === id)
    if (!clip) throw new Error('片段不存在')
    const all = this.clips(projectId)
    let other: AiTimelineClip | undefined
    if (otherId != null) other = all.find(item => item.id === otherId)
    else other = all.find(item => {
      if (item.id === clip.id || item.lane !== clip.lane || item.sourceTrackId !== clip.sourceTrackId) return false
      if (!clip.splitGroup || item.splitGroup !== clip.splitGroup) return false
      return item.startMs === clip.startMs + timelineDurationMs(clip.inMs, clip.outMs, clip.playbackRate)
    }) || all.find(item => {
      if (item.id === clip.id || item.lane !== clip.lane || item.sourceTrackId !== clip.sourceTrackId) return false
      if (!clip.splitGroup || item.splitGroup !== clip.splitGroup) return false
      return clip.startMs === item.startMs + timelineDurationMs(item.inMs, item.outMs, item.playbackRate)
    })
    if (!other) return null
    const [left, right] = clip.startMs <= other.startMs ? [clip, other] : [other, clip]
    if (!left.splitGroup || left.splitGroup !== right.splitGroup) throw new Error('片段不属于同一分开组')
    if (left.lane !== right.lane) throw new Error('轨道不同，无法合并')
    if (left.sourceTrackId !== right.sourceTrackId) throw new Error('来源不同，无法合并')
    if (!left.sourceRelPath || left.sourceRelPath !== right.sourceRelPath) throw new Error('来源文件不同，无法合并')
    if (left.gainDb !== right.gainDb || left.muted !== right.muted) throw new Error('增益或静音状态不同，无法合并')
    if (Math.abs(left.playbackRate - right.playbackRate) > 0.001) throw new Error('播放速率不同，无法合并')
    if (Math.abs(left.startMs + timelineDurationMs(left.inMs, left.outMs, left.playbackRate) - right.startMs) > 1) throw new Error('片段在时间线上不相邻')
    if (Math.abs(left.outMs - right.inMs) > 1) throw new Error('源文件不连续')
    return { left, right }
  }

  mergeClips(projectId: number, id: number, otherId?: number): AiTimelineClip {
    const target = this.clips(projectId).find(item => item.id === id)
    if (target?.sourceKind === 'native') throw new Error('原生声片段与视频链接：先解除链接再合并')
    if (otherId != null) {
      const other = this.clips(projectId).find(item => item.id === otherId)
      if (other?.sourceKind === 'native') throw new Error('原生声片段与视频链接：先解除链接再合并')
    }
    const pair = this.mergeCandidates(projectId, id, otherId)
    if (!pair) throw new Error('没有可合并的相邻片段')
    const { left, right } = pair
    return inTransaction(this.db, () => {
      this.recordUndo(projectId, '合并片段')
      this.db.prepare('UPDATE ai_timeline_clips SET out_ms = ?, fade_out_ms = ?, split_group = ?, updated_at = ? WHERE id = ? AND project_id = ?')
        .run(right.outMs, right.fadeOutMs, this.clips(projectId).some(item => item.id !== left.id && item.id !== right.id && item.splitGroup === left.splitGroup) ? left.splitGroup : null, this.now(), left.id, projectId)
      this.db.prepare('DELETE FROM ai_timeline_clips WHERE id = ? AND project_id = ?').run(right.id, projectId)
      this.touchProject(projectId)
      return this.clipFromRow(this.db.prepare('SELECT * FROM ai_timeline_clips WHERE id = ?').get(left.id))
    })
  }

  setState(projectId: number, patch: AiTimelineMasterPatch, label = '调整总输出'): AiTimelineState {
    const state = this.state(projectId)
    const next: AiTimelineState = {
      masterGainDb: patch.masterGainDb === undefined ? state.masterGainDb : clamp(Math.round(num(patch.masterGainDb)), MIN_MASTER_DB, MAX_MASTER_DB),
      loudnessNorm: patch.loudnessNorm === undefined ? state.loudnessNorm : bool(patch.loudnessNorm),
      laneMuted: { ...state.laneMuted }
    }
    if (patch.laneMuted && typeof patch.laneMuted === 'object') {
      for (const key of LANES) if (patch.laneMuted[key] !== undefined) next.laneMuted[key] = bool(patch.laneMuted[key])
    }
    if (next.masterGainDb === state.masterGainDb && next.loudnessNorm === state.loudnessNorm && LANES.every(key => next.laneMuted[key] === state.laneMuted[key])) return state
    return inTransaction(this.db, () => {
      this.recordUndo(projectId, label)
      this.db.prepare('UPDATE ai_timeline_state SET master_gain_db = ?, loudness_norm = ?, lane_muted_json = ?, updated_at = ? WHERE project_id = ?')
        .run(next.masterGainDb, next.loudnessNorm ? 1 : 0, JSON.stringify(next.laneMuted), this.now(), projectId)
      this.touchProject(projectId)
      return next
    })
  }

  reanchor(projectId: number): void {
    const spans = new Map(this.spans(projectId).map(span => [span.outlineId, span]))
    const rows = this.db.prepare('SELECT id, anchor_outline_id, anchor_offset_ms, start_ms FROM ai_timeline_clips WHERE project_id = ? AND anchor_outline_id IS NOT NULL').all(projectId) as any[]
    const update = this.db.prepare('UPDATE ai_timeline_clips SET start_ms = ?, updated_at = ? WHERE id = ? AND project_id = ?')
    const clear = this.db.prepare('UPDATE ai_timeline_clips SET anchor_outline_id = NULL, updated_at = ? WHERE id = ? AND project_id = ?')
    const now = this.now()
    for (const row of rows) {
      const span = spans.get(Number(row.anchor_outline_id))
      if (!span) clear.run(now, Number(row.id), projectId)
      else {
        const nextStart = span.startMs + Math.max(0, num(row.anchor_offset_ms))
        if (nextStart !== num(row.start_ms)) update.run(nextStart, now, Number(row.id), projectId)
      }
    }
  }

  removeShotClips(projectId: number, outlineId: number): void {
    this.db.prepare('DELETE FROM ai_timeline_clips WHERE project_id = ? AND (anchor_outline_id = ? OR source_track_id IN (SELECT id FROM ai_shot_audio_tracks WHERE project_id = ? AND outline_id = ?))')
      .run(projectId, outlineId, projectId, outlineId)
  }

  referencedFiles(projectId: number): string[] {
    return (this.db.prepare('SELECT source_rel_path FROM ai_timeline_clips WHERE project_id = ?').all(projectId) as any[])
      .map(row => String(row.source_rel_path || '')).filter(Boolean)
  }

  exportSnapshot(projectId: number): { clips: any[]; state: AiTimelineState } {
    return this.snapshot(projectId)
  }

  restoreSnapshot(projectId: number, snap: any): void {
    if (!snap || !Array.isArray(snap.clips)) return
    inTransaction(this.db, () => {
      this.db.prepare('DELETE FROM ai_timeline_clips WHERE project_id = ?').run(projectId)
      const insert = this.db.prepare(`INSERT INTO ai_timeline_clips(
        id, project_id, lane, name, source_kind, source_rel_path, source_track_id, playback_rate, anchor_outline_id,
        anchor_offset_ms, start_ms, in_ms, out_ms, source_duration_ms, gain_db, fade_in_ms, fade_out_ms,
        muted, split_group, created_at, updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      for (const row of snap.clips) {
        insert.run(
          row.id, projectId, lane(row.lane), row.name || '', row.source_kind || 'file', row.source_rel_path,
          row.source_track_id ?? null, playbackRateOf(row.playback_rate), row.anchor_outline_id ?? null, num(row.anchor_offset_ms), num(row.start_ms),
          num(row.in_ms), num(row.out_ms), num(row.source_duration_ms), num(row.gain_db), num(row.fade_in_ms),
          num(row.fade_out_ms), bool(row.muted) ? 1 : 0, row.split_group ?? null, row.created_at || this.now(), row.updated_at || this.now()
        )
      }
      if (snap.state) {
        this.ensureState(projectId)
        this.db.prepare('UPDATE ai_timeline_state SET master_gain_db = ?, loudness_norm = ?, lane_muted_json = ?, tracks_synced = 1, updated_at = ? WHERE project_id = ?')
          .run(clamp(num(snap.state.masterGainDb), MIN_MASTER_DB, MAX_MASTER_DB), snap.state.loudnessNorm ? 1 : 0,
            JSON.stringify(snap.state.laneMuted || {}), this.now(), projectId)
      }
    })
  }

  deleteProject(projectId: number): void {
    this.db.prepare('DELETE FROM ai_timeline_clips WHERE project_id = ?').run(projectId)
    this.db.prepare('DELETE FROM ai_timeline_state WHERE project_id = ?').run(projectId)
  }
}
