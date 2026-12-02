import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import type {
  AssetDetail, AssetItem, FilterOption, Kind, QueryReq, QueryRes, SortKey, TagRef, TypeTab,
  AnalysisRunInfo, ShotRow, SceneRow, TranscriptSegment, AudioEvent, AnalysisBundle, CastRole, RunStatus, AnalysisStatus
} from '../shared/types'

export interface DictValue { name: string; alias?: string; note?: string }
export interface DictGroup {
  key: string; name: string; multi: boolean; applies: string[]
  values: (string | DictValue)[]
}
export interface DictTech {
  key: string; name: string; type: string; auto?: boolean
  values?: (string | number)[]
}
export interface Dictionary { version: number; groups: DictGroup[]; technical: DictTech[] }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY,
  sha256 TEXT UNIQUE,
  rel_path TEXT NOT NULL,
  original_name TEXT,
  kind TEXT NOT NULL,
  mime TEXT,
  bytes INTEGER,
  width INTEGER, height INTEGER,
  duration_ms INTEGER,
  container TEXT, codec TEXT, resolution TEXT,
  fps REAL, bitrate_kbps INTEGER,
  aspect_ratio TEXT, color_space TEXT,
  audio_channels INTEGER, audio_sample_rate INTEGER,
  title TEXT, note TEXT, source_url TEXT,
  ai_summary TEXT, ai_summary_locked INTEGER DEFAULT 0,
  lock_structure INTEGER DEFAULT 0, lock_metadata INTEGER DEFAULT 0, lock_audio INTEGER DEFAULT 0,
  imported_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tag_groups (
  id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  multi INTEGER NOT NULL DEFAULT 1, applies_to TEXT, sort INTEGER, builtin INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY, group_id INTEGER NOT NULL, name TEXT NOT NULL,
  alias TEXT, sort INTEGER, builtin INTEGER DEFAULT 1, active INTEGER DEFAULT 1,
  UNIQUE(group_id, name)
);
CREATE TABLE IF NOT EXISTS asset_tags (
  asset_id INTEGER, tag_id INTEGER, source TEXT DEFAULT 'manual', PRIMARY KEY(asset_id, tag_id)
);
CREATE TABLE IF NOT EXISTS lines (
  id INTEGER PRIMARY KEY, asset_id INTEGER, text TEXT NOT NULL,
  source TEXT, tc TEXT, note TEXT
);
CREATE TABLE IF NOT EXISTS smart_sets (
  id INTEGER PRIMARY KEY, name TEXT, query_json TEXT
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS analysis_runs (
  id INTEGER PRIMARY KEY, asset_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  stage TEXT, engine TEXT, engine_version TEXT, model TEXT, quant TEXT, quality TEXT,
  schema_ver INTEGER DEFAULT 2, prompt_ver INTEGER DEFAULT 1, progress REAL DEFAULT 0,
  started_at TEXT, finished_at TEXT, error TEXT
);
CREATE TABLE IF NOT EXISTS shots (
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL, asset_id INTEGER NOT NULL, idx INTEGER NOT NULL,
  start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, frame_rel TEXT,
  tech_json TEXT, semantic_json TEXT, description TEXT, characters_json TEXT, confidence REAL, locked_fields TEXT,
  UNIQUE(run_id, idx)
);
CREATE TABLE IF NOT EXISTS frames (
  id INTEGER PRIMARY KEY, asset_id INTEGER NOT NULL, shot_id INTEGER, rel_path TEXT NOT NULL,
  ts_ms INTEGER, role TEXT DEFAULT 'key', width INTEGER, height INTEGER, bytes INTEGER
);
CREATE TABLE IF NOT EXISTS scenes (
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL, asset_id INTEGER NOT NULL, idx INTEGER NOT NULL,
  start_ms INTEGER, end_ms INTEGER, location TEXT, time_of_day TEXT, summary TEXT, characters_json TEXT, confidence REAL
);
CREATE TABLE IF NOT EXISTS transcript_segments (
  id INTEGER PRIMARY KEY, asset_id INTEGER NOT NULL, run_id INTEGER, start_ms INTEGER, end_ms INTEGER,
  speaker TEXT, text TEXT NOT NULL, kind TEXT, confidence REAL
);
CREATE TABLE IF NOT EXISTS audio_events (
  id INTEGER PRIMARY KEY, asset_id INTEGER NOT NULL, run_id INTEGER, start_ms INTEGER, end_ms INTEGER,
  kind TEXT NOT NULL, label TEXT, confidence REAL
);
CREATE INDEX IF NOT EXISTS idx_asset_tags_tag ON asset_tags(tag_id, asset_id);
CREATE INDEX IF NOT EXISTS idx_assets_imported ON assets(imported_at DESC);
CREATE INDEX IF NOT EXISTS idx_lines_asset ON lines(asset_id);
CREATE INDEX IF NOT EXISTS idx_runs_asset ON analysis_runs(asset_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_shots_asset ON shots(asset_id, idx);
CREATE INDEX IF NOT EXISTS idx_shots_run ON shots(run_id, idx);
CREATE INDEX IF NOT EXISTS idx_frames_shot ON frames(shot_id);
CREATE INDEX IF NOT EXISTS idx_transcript_asset ON transcript_segments(asset_id, start_ms);
CREATE INDEX IF NOT EXISTS idx_audio_asset ON audio_events(asset_id, start_ms);
`

const TECH_COLUMNS: Record<string, string> = {
  container: 'container',
  codec: 'codec',
  resolution: 'resolution',
  aspect_ratio: 'aspect_ratio',
  color_space: 'color_space'
}
const TECH_FILTER_KEYS = Object.keys(TECH_COLUMNS)

const KIND_BY_TAB: Record<string, Kind | null> = {
  全部: null, 视频: 'video', 图片: 'image', 文字: 'text'
}

export class LibraryDB {
  readonly db: DatabaseSync
  readonly root: string
  readonly dict: Dictionary

  constructor(root: string, dict: Dictionary) {
    this.root = root
    this.dict = dict
    fs.mkdirSync(root, { recursive: true })
    this.db = new DatabaseSync(path.join(root, 'library.db'))
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec(SCHEMA)
    this.migrateSchema()
    this.seedDictionary()
  }

  private migrateSchema(): void {
    const cols = this.db.prepare('PRAGMA table_info(assets)').all() as { name: string }[]
    const names = new Set(cols.map(c => c.name))
    const add = (name: string, def: string) => {
      if (!names.has(name)) this.db.exec(`ALTER TABLE assets ADD COLUMN ${name} ${def}`)
    }
    add('ai_summary', 'TEXT')
    add('ai_summary_locked', 'INTEGER DEFAULT 0')
    add('ai_summary_model', 'TEXT')
    add('ai_summary_at', 'TEXT')
    add('lock_structure', 'INTEGER DEFAULT 0')
    add('lock_metadata', 'INTEGER DEFAULT 0')
    add('lock_audio', 'INTEGER DEFAULT 0')
    add('cast_json', 'TEXT')
    const atCols = this.db.prepare('PRAGMA table_info(asset_tags)').all() as { name: string }[]
    if (!new Set(atCols.map(c => c.name)).has('source')) {
      this.db.exec("ALTER TABLE asset_tags ADD COLUMN source TEXT DEFAULT 'manual'")
    }
    const tableCols = (table: string) => new Set((this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(c => c.name))
    if (!tableCols('shots').has('characters_json')) this.db.exec("ALTER TABLE shots ADD COLUMN characters_json TEXT DEFAULT '[]'")
    if (!tableCols('scenes').has('characters_json')) this.db.exec("ALTER TABLE scenes ADD COLUMN characters_json TEXT DEFAULT '[]'")
    if (!tableCols('transcript_segments').has('kind')) this.db.exec('ALTER TABLE transcript_segments ADD COLUMN kind TEXT')
    this.setMeta('schema_version', '2')
  }

  private getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined
    return row ? row.value : null
  }

  private setMeta(key: string, value: string): void {
    this.db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value)
  }

  private seedDictionary(): void {
    const version = String(this.dict.version)
    if (this.getMeta('dictionary_version') === version) return
    const insertGroup = this.db.prepare(
      'INSERT INTO tag_groups(key, name, multi, applies_to, sort, builtin) VALUES(?,?,?,?,?,1) ' +
      'ON CONFLICT(key) DO UPDATE SET name = excluded.name'
    )
    const getGroup = this.db.prepare('SELECT id FROM tag_groups WHERE key = ?')
    const insertTag = this.db.prepare(
      'INSERT INTO tags(group_id, name, alias, sort, builtin, active) VALUES(?,?,?,?,1,1) ' +
      'ON CONFLICT(group_id, name) DO UPDATE SET alias = excluded.alias'
    )
    const tx = this.db.prepare('SELECT 1')
    void tx
    this.db.exec('BEGIN')
    try {
      this.dict.groups.forEach((g, gi) => {
        insertGroup.run(g.key, g.name, g.multi ? 1 : 0, (g.applies || []).join(','), gi)
        const row = getGroup.get(g.key) as { id: number }
        g.values.forEach((v, vi) => {
          const name = typeof v === 'string' ? v : v.name
          const alias = typeof v === 'string' ? null : (v.alias ?? null)
          insertTag.run(row.id, name, alias, vi)
        })
      })
      this.setMeta('dictionary_version', version)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  filters(): FilterOption[] {
    const groups = this.db.prepare('SELECT key, name FROM tag_groups ORDER BY sort').all() as { key: string; name: string }[]
    const tagStmt = this.db.prepare('SELECT name FROM tags WHERE group_id = (SELECT id FROM tag_groups WHERE key = ?) AND active = 1 ORDER BY sort')
    const out: FilterOption[] = []
    for (const g of groups) {
      const vals = tagStmt.all(g.key) as { name: string }[]
      out.push({ key: g.key, name: g.name, values: vals.map(v => v.name), kind: 'tag' })
    }
    for (const key of TECH_FILTER_KEYS) {
      const t = this.dict.technical.find(x => x.key === key)
      if (!t || !t.values) continue
      out.push({ key, name: t.name, values: t.values.map(v => String(v)), kind: 'field' })
    }
    return out
  }

  count(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM assets').get() as { n: number }
    return row.n
  }

  findBySha(sha: string): { id: number } | undefined {
    return this.db.prepare('SELECT id FROM assets WHERE sha256 = ?').get(sha) as { id: number } | undefined
  }

  insertAsset(a: {
    sha256: string; relPath: string; originalName: string; kind: Kind; mime: string
    bytes: number; width: number | null; height: number | null; durationMs: number | null
    container: string | null; codec: string | null; resolution: string | null
    fps: number | null; bitrateKbps: number | null; aspectRatio: string | null
    colorSpace: string | null; audioChannels: number | null; audioSampleRate: number | null
    title: string | null; note: string | null
  }): number {
    const res = this.db.prepare(`
      INSERT INTO assets(sha256, rel_path, original_name, kind, mime, bytes, width, height,
        duration_ms, container, codec, resolution, fps, bitrate_kbps, aspect_ratio,
        color_space, audio_channels, audio_sample_rate, title, note, imported_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      a.sha256, a.relPath, a.originalName, a.kind, a.mime, a.bytes, a.width, a.height,
      a.durationMs, a.container, a.codec, a.resolution, a.fps, a.bitrateKbps, a.aspectRatio,
      a.colorSpace, a.audioChannels, a.audioSampleRate, a.title, a.note, new Date().toISOString()
    )
    return Number(res.lastInsertRowid)
  }

  insertLine(assetId: number, text: string, source: string | null, tc: string | null): void {
    this.db.prepare('INSERT INTO lines(asset_id, text, source, tc) VALUES(?,?,?,?)').run(assetId, text, source, tc)
  }

  private buildWhere(req: QueryReq): { sql: string; params: (string | number)[] } {
    const clauses: string[] = []
    const params: (string | number)[] = []
    const kind = KIND_BY_TAB[req.type as TypeTab]
    if (kind) { clauses.push('a.kind = ?'); params.push(kind) }
    if (req.keyword && req.keyword.trim()) {
      const k = '%' + req.keyword.trim() + '%'
      clauses.push('(a.original_name LIKE ? OR a.title LIKE ? OR a.note LIKE ?)')
      params.push(k, k, k)
    }
    for (const f of req.filters) {
      const col = TECH_COLUMNS[f.key]
      if (col) {
        clauses.push(`a.${col} = ?`)
        params.push(f.value)
      } else {
        clauses.push(`EXISTS (SELECT 1 FROM asset_tags x JOIN tags t ON t.id = x.tag_id JOIN tag_groups g ON g.id = t.group_id WHERE x.asset_id = a.id AND g.key = ? AND t.name = ?)`)
        params.push(f.key, f.value)
      }
    }
    return { sql: clauses.length ? 'WHERE ' + clauses.join(' AND ') : '', params }
  }

  private orderBy(sort: SortKey): string {
    if (sort === 'era_detail' || sort === 'headcount') {
      const gk = sort === 'era_detail' ? 'era_detail' : 'headcount'
      const sub = `(SELECT t.sort FROM asset_tags x JOIN tags t ON t.id = x.tag_id JOIN tag_groups g ON g.id = t.group_id WHERE x.asset_id = a.id AND g.key = '${gk}' LIMIT 1)`
      return `${sub} IS NULL, ${sub} ASC, a.id DESC`
    }
    return 'a.imported_at DESC, a.id DESC'
  }

  query(req: QueryReq): QueryRes {
    const { sql: where, params } = this.buildWhere(req)
    const totalRow = this.db.prepare(`SELECT COUNT(*) AS n FROM assets a ${where}`).get(...params) as { n: number }
    const offset = Math.max(0, (req.page - 1) * req.pageSize)
    const rows = this.db.prepare(`
      SELECT a.id, a.kind, a.original_name, a.title, a.note, a.rel_path, a.resolution,
             a.fps, a.bytes, a.duration_ms,
             (SELECT r.status FROM analysis_runs r WHERE r.asset_id = a.id ORDER BY r.id DESC LIMIT 1) AS analysis_status
      FROM assets a ${where}
      ORDER BY ${this.orderBy(req.sort)}
      LIMIT ? OFFSET ?
    `).all(...params, req.pageSize, offset) as any[]

    const items: AssetItem[] = rows.map(r => ({
      id: r.id,
      kind: r.kind,
      name: r.original_name || '',
      title: r.title,
      note: r.note,
      relPath: r.rel_path,
      url: null,
      thumbUrl: null,
      resolution: r.resolution,
      fps: r.fps,
      bytes: r.bytes,
      durationMs: r.duration_ms,
      tags: [],
      analysisStatus: r.analysis_status || null
    })) as AssetItem[]

    if (items.length) {
      const ids = items.map(i => i.id)
      const placeholders = ids.map(() => '?').join(',')
      const tagRows = this.db.prepare(`
        SELECT at.asset_id AS assetId, g.key AS groupKey, t.name AS name, at.source AS source
        FROM asset_tags at JOIN tags t ON t.id = at.tag_id JOIN tag_groups g ON g.id = t.group_id
        WHERE at.asset_id IN (${placeholders}) ORDER BY g.sort, t.sort
      `).all(...ids) as { assetId: number; groupKey: string; name: string; source?: string }[]
      const map = new Map<number, TagRef[]>()
      for (const t of tagRows) {
        if (!map.has(t.assetId)) map.set(t.assetId, [])
        map.get(t.assetId)!.push({ group: t.groupKey, name: t.name, source: t.source === 'ai' ? 'ai' : 'manual' })
      }
      for (const it of items) it.tags = map.get(it.id) || []
    }

    return { total: totalRow.n, items }
  }

  detail(id: number): AssetDetail | null {
    const r = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any
    if (!r) return null
    const tagRows = this.db.prepare(`
      SELECT g.key AS groupKey, t.name AS name, at.source AS source
      FROM asset_tags at JOIN tags t ON t.id = at.tag_id JOIN tag_groups g ON g.id = t.group_id
      WHERE at.asset_id = ? ORDER BY g.sort, t.sort
    `).all(id) as { groupKey: string; name: string; source?: string }[]
    const line = this.db.prepare('SELECT text, source, tc FROM lines WHERE asset_id = ?').get(id) as
      { text: string; source: string | null; tc: string | null } | undefined
    const audio = r.audio_channels ? `${r.audio_channels}ch / ${Math.round((r.audio_sample_rate || 0) / 1000)}kHz` : null
    const runRow = this.db.prepare('SELECT id, status FROM analysis_runs WHERE asset_id = ? ORDER BY id DESC LIMIT 1').get(id) as
      { id: number; status: string } | undefined
    const shotCount = runRow
      ? (this.db.prepare('SELECT COUNT(*) AS n FROM shots WHERE run_id = ?').get(runRow.id) as { n: number }).n
      : 0
    return {
      id: r.id,
      kind: r.kind,
      name: r.original_name || '',
      title: r.title,
      note: r.note,
      relPath: r.rel_path,
      url: null,
      thumbUrl: null,
      resolution: r.resolution,
      fps: r.fps,
      bytes: r.bytes,
      durationMs: r.duration_ms,
      tags: tagRows.map(t => ({ group: t.groupKey, name: t.name, source: t.source === 'ai' ? 'ai' : 'manual' })),
      container: r.container,
      codec: r.codec,
      aspectRatio: r.aspect_ratio,
      colorSpace: r.color_space,
      bitrateKbps: r.bitrate_kbps,
      audio,
      importedAt: r.imported_at,
      text: line ? line.text : (r.kind === 'text' ? r.title : null),
      source: line ? line.source : null,
      tc: line ? line.tc : null,
      aiSummary: r.ai_summary || null,
      aiSummaryLocked: !!r.ai_summary_locked,
      lockStructure: !!r.lock_structure,
      lockMetadata: !!r.lock_metadata,
      lockAudio: !!r.lock_audio,
      shotCount,
      analysisStatus: (runRow?.status as AnalysisStatus | undefined) || null
    }
  }

  addTag(assetId: number, groupKey: string, value: string): boolean {
    const g = this.db.prepare('SELECT id, multi FROM tag_groups WHERE key = ?').get(groupKey) as { id: number; multi: number } | undefined
    if (!g) return false
    const t = this.db.prepare('SELECT id FROM tags WHERE group_id = ? AND name = ?').get(g.id, value) as { id: number } | undefined
    if (!t) return false
    if (!g.multi) {
      this.db.prepare('DELETE FROM asset_tags WHERE asset_id = ? AND tag_id IN (SELECT id FROM tags WHERE group_id = ?)').run(assetId, g.id)
    }
    this.db.prepare("INSERT INTO asset_tags(asset_id, tag_id, source) VALUES(?, ?, 'manual') ON CONFLICT(asset_id, tag_id) DO UPDATE SET source = 'manual'").run(assetId, t.id)
    return true
  }

  addAutoTag(assetId: number, groupKey: string, value: string): boolean {
    const g = this.db.prepare('SELECT id, multi FROM tag_groups WHERE key = ?').get(groupKey) as { id: number; multi: number } | undefined
    if (!g) return false
    const t = this.db.prepare('SELECT id FROM tags WHERE group_id = ? AND name = ?').get(g.id, value) as { id: number } | undefined
    if (!t) return false
    if (!g.multi) {
      const existing = this.db.prepare('SELECT 1 FROM asset_tags WHERE asset_id = ? AND tag_id IN (SELECT id FROM tags WHERE group_id = ?) LIMIT 1').get(assetId, g.id)
      if (existing) return false
    }
    this.db.prepare("INSERT OR IGNORE INTO asset_tags(asset_id, tag_id, source) VALUES(?, ?, 'ai')").run(assetId, t.id)
    return true
  }

  clearAiTags(assetId: number): void {
    this.db.prepare("DELETE FROM asset_tags WHERE asset_id = ? AND source = 'ai'").run(assetId)
  }

  removeTag(assetId: number, groupKey: string, value: string): boolean {
    const g = this.db.prepare('SELECT id FROM tag_groups WHERE key = ?').get(groupKey) as { id: number } | undefined
    if (!g) return false
    const t = this.db.prepare('SELECT id FROM tags WHERE group_id = ? AND name = ?').get(g.id, value) as { id: number } | undefined
    if (!t) return false
    this.db.prepare('DELETE FROM asset_tags WHERE asset_id = ? AND tag_id = ?').run(assetId, t.id)
    return true
  }

  assetRow(id: number): { id: number; kind: Kind; sha256: string; relPath: string; durationMs: number | null } | null {
    const r = this.db.prepare('SELECT id, kind, sha256, rel_path, duration_ms FROM assets WHERE id = ?').get(id) as any
    return r ? { id: r.id, kind: r.kind, sha256: r.sha256, relPath: r.rel_path, durationMs: r.duration_ms } : null
  }

  createRun(assetId: number, opts: { engine?: string | null; engineVersion?: string | null; model?: string | null; quant?: string | null; quality?: string | null } = {}): number {
    const res = this.db.prepare(`
      INSERT INTO analysis_runs(asset_id, status, stage, engine, engine_version, model, quant, quality, schema_ver, prompt_ver, progress, started_at)
      VALUES(?, 'running', '准备', ?, ?, ?, ?, ?, 2, 1, 0, ?)
    `).run(assetId, opts.engine || null, opts.engineVersion || null, opts.model || null, opts.quant || null, opts.quality || null, new Date().toISOString())
    return Number(res.lastInsertRowid)
  }

  updateRun(id: number, patch: { status?: RunStatus; stage?: string | null; progress?: number; error?: string | null; finished?: boolean; engine?: string | null; engineVersion?: string | null; model?: string | null; quant?: string | null }): void {
    const sets: string[] = []
    const params: any[] = []
    if (patch.status !== undefined) { sets.push('status = ?'); params.push(patch.status) }
    if (patch.stage !== undefined) { sets.push('stage = ?'); params.push(patch.stage) }
    if (patch.progress !== undefined) { sets.push('progress = ?'); params.push(Math.max(0, Math.min(100, patch.progress))) }
    if (patch.error !== undefined) { sets.push('error = ?'); params.push(patch.error) }
    if (patch.engine !== undefined) { sets.push('engine = ?'); params.push(patch.engine) }
    if (patch.engineVersion !== undefined) { sets.push('engine_version = ?'); params.push(patch.engineVersion) }
    if (patch.model !== undefined) { sets.push('model = ?'); params.push(patch.model) }
    if (patch.quant !== undefined) { sets.push('quant = ?'); params.push(patch.quant) }
    if (patch.finished) { sets.push('finished_at = ?'); params.push(new Date().toISOString()) }
    if (!sets.length) return
    params.push(id)
    this.db.prepare(`UPDATE analysis_runs SET ${sets.join(', ')} WHERE id = ?`).run(...params)
  }

  latestRun(assetId: number): AnalysisRunInfo | null {
    const row = this.db.prepare('SELECT * FROM analysis_runs WHERE asset_id = ? ORDER BY id DESC LIMIT 1').get(assetId) as any
    return row ? this.mapRun(row) : null
  }

  getRun(id: number): AnalysisRunInfo | null {
    const row = this.db.prepare('SELECT * FROM analysis_runs WHERE id = ?').get(id) as any
    return row ? this.mapRun(row) : null
  }

  private mapRun(r: any): AnalysisRunInfo {
    return {
      id: r.id,
      assetId: r.asset_id,
      status: r.status,
      stage: r.stage,
      engine: r.engine,
      engineVersion: r.engine_version,
      model: r.model,
      quant: r.quant,
      quality: r.quality,
      schemaVer: r.schema_ver || 2,
      promptVer: r.prompt_ver || 1,
      progress: Number(r.progress || 0),
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      error: r.error
    }
  }

  insertShots(runId: number, assetId: number, shots: { idx: number; startMs: number; endMs: number; frameRel: string | null; tech: unknown; semantic: unknown; description: string | null; characters?: string[]; confidence: number | null; lockedFields?: string[] }[]): number[] {
    const stmt = this.db.prepare(`
      INSERT INTO shots(run_id, asset_id, idx, start_ms, end_ms, frame_rel, tech_json, semantic_json, description, characters_json, confidence, locked_fields)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
    `)
    const ids: number[] = []
    this.db.exec('BEGIN')
    try {
      for (const s of shots) {
        const res = stmt.run(runId, assetId, s.idx, s.startMs, s.endMs, s.frameRel, JSON.stringify(s.tech || {}), JSON.stringify(s.semantic || {}), s.description, JSON.stringify(s.characters || []), s.confidence, JSON.stringify(s.lockedFields || []))
        ids.push(Number(res.lastInsertRowid))
      }
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    return ids
  }

  insertFrame(assetId: number, shotId: number | null, relPath: string, tsMs: number, role: 'key' | 'evidence', width: number | null, height: number | null, bytes: number | null): number {
    const res = this.db.prepare('INSERT INTO frames(asset_id, shot_id, rel_path, ts_ms, role, width, height, bytes) VALUES(?,?,?,?,?,?,?,?)')
      .run(assetId, shotId, relPath, tsMs, role, width, height, bytes)
    return Number(res.lastInsertRowid)
  }

  getShots(assetId: number): ShotRow[] {
    const run = this.latestRun(assetId)
    if (!run) return []
    const rows = this.db.prepare('SELECT * FROM shots WHERE run_id = ? ORDER BY idx').all(run.id) as any[]
    return rows.map(r => ({
      id: r.id,
      idx: r.idx,
      startMs: r.start_ms,
      endMs: r.end_ms,
      frameRel: r.frame_rel,
      frameUrl: null,
      tech: this.safeJson(r.tech_json, {}),
      semantic: this.safeJson(r.semantic_json, {}),
      description: r.description,
      characters: this.safeJson(r.characters_json, []),
      confidence: r.confidence,
      lockedFields: this.safeJson(r.locked_fields, [])
    }))
  }

  getScenes(assetId: number): SceneRow[] {
    const run = this.latestRun(assetId)
    if (!run) return []
    const rows = this.db.prepare('SELECT * FROM scenes WHERE run_id = ? ORDER BY idx').all(run.id) as any[]
    return rows.map(r => ({
      id: r.id, idx: r.idx, startMs: r.start_ms, endMs: r.end_ms,
      location: r.location, timeOfDay: r.time_of_day, summary: r.summary,
      characters: this.safeJson(r.characters_json, []), confidence: r.confidence
    }))
  }

  getTranscript(assetId: number): TranscriptSegment[] {
    const run = this.latestRun(assetId)
    const rows = this.db.prepare('SELECT * FROM transcript_segments WHERE asset_id = ? AND (run_id IS NULL OR run_id = ?) ORDER BY start_ms').all(assetId, run?.id ?? -1) as any[]
    return rows.map(r => ({
      id: r.id, startMs: r.start_ms, endMs: r.end_ms, speaker: r.speaker, text: r.text, kind: r.kind || null, confidence: r.confidence
    }))
  }

  getAudioEvents(assetId: number): AudioEvent[] {
    const run = this.latestRun(assetId)
    const rows = this.db.prepare('SELECT * FROM audio_events WHERE asset_id = ? AND (run_id IS NULL OR run_id = ?) ORDER BY start_ms').all(assetId, run?.id ?? -1) as any[]
    return rows.map(r => ({
      id: r.id, startMs: r.start_ms, endMs: r.end_ms, kind: r.kind, label: r.label, confidence: r.confidence
    }))
  }

  getBundle(assetId: number): AnalysisBundle | null {
    const a = this.db.prepare('SELECT kind, ai_summary, ai_summary_locked, cast_json FROM assets WHERE id = ?').get(assetId) as any
    if (!a) return null
    const run = this.latestRun(assetId)
    return {
      assetId,
      kind: a.kind,
      run,
      shots: this.getShots(assetId),
      scenes: this.getScenes(assetId),
      transcript: this.getTranscript(assetId),
      audio: this.getAudioEvents(assetId),
      cast: this.safeJson(a.cast_json, []),
      aiSummary: a.ai_summary || null,
      aiSummaryLocked: !!a.ai_summary_locked
    }
  }

  setCast(assetId: number, cast: CastRole[]): void {
    this.db.prepare('UPDATE assets SET cast_json = ? WHERE id = ?').run(JSON.stringify(cast), assetId)
  }

  mergeRoles(assetId: number, from: string, to: string): boolean {
    if (!from || !to || from === to) return false
    const asset = this.db.prepare('SELECT cast_json FROM assets WHERE id = ?').get(assetId) as any
    if (!asset) return false
    const cast: CastRole[] = this.safeJson(asset.cast_json, [])
    if (!cast.some(r => r.id === from) || !cast.some(r => r.id === to)) return false
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const rewrite = (text: string | null): string | null => {
      if (text == null) return null
      let out = text.replace(new RegExp(escaped + '(?![A-Z0-9])', 'g'), to)
        const dup = new RegExp('(' + to + ')(?:、|与|和|及|,|，|[ ]+)(?:' + to + ')', 'g')
      for (let i = 0; i < 3; i++) out = out.replace(dup, '$1')
      return out
    }
    const run = this.latestRun(assetId)
    this.db.exec('BEGIN')
    try {
      this.db.prepare('UPDATE assets SET cast_json = ? WHERE id = ?')
        .run(JSON.stringify(cast.filter(r => r.id !== from)), assetId)
      if (run) {
        for (const row of this.db.prepare('SELECT id, characters_json, description FROM shots WHERE run_id = ?').all(run.id) as any[]) {
          const chars: string[] = [...new Set(this.safeJson(row.characters_json, []).map((c: string) => c === from ? to : c))]
          this.db.prepare('UPDATE shots SET characters_json = ?, description = ? WHERE id = ?')
            .run(JSON.stringify(chars), rewrite(row.description), row.id)
        }
        for (const row of this.db.prepare('SELECT id, characters_json, summary FROM scenes WHERE run_id = ?').all(run.id) as any[]) {
          const chars: string[] = [...new Set(this.safeJson(row.characters_json, []).map((c: string) => c === from ? to : c))]
          this.db.prepare('UPDATE scenes SET characters_json = ?, summary = ? WHERE id = ?')
            .run(JSON.stringify(chars), rewrite(row.summary), row.id)
        }
        for (const row of this.db.prepare('SELECT id, speaker FROM transcript_segments WHERE asset_id = ? AND (run_id IS NULL OR run_id = ?)').all(assetId, run.id) as any[]) {
          if (row.speaker === from) this.db.prepare('UPDATE transcript_segments SET speaker = ? WHERE id = ?').run(to, row.id)
        }
      }
      this.db.exec('COMMIT')
      return true
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  setShotCharacters(shotId: number, characters: string[]): void {
    this.db.prepare('UPDATE shots SET characters_json = ? WHERE id = ?').run(JSON.stringify(characters), shotId)
  }

  setShotDescription(shotId: number, description: string): void {
    this.db.prepare('UPDATE shots SET description = ? WHERE id = ?').run(description, shotId)
  }

  updateTranscriptAnnotation(id: number, kind: string | null, speaker: string | null): void {
    this.db.prepare('UPDATE transcript_segments SET kind = ?, speaker = ? WHERE id = ?').run(kind, speaker, id)
  }

  updateShot(assetId: number, shotId: number, patch: { semantic?: Record<string, string[]>; description?: string | null; confidence?: number | null; lock?: string[] }): boolean {
    const row = this.db.prepare('SELECT * FROM shots WHERE id = ? AND asset_id = ?').get(shotId, assetId) as any
    if (!row) return false
    const locked: string[] = this.safeJson(row.locked_fields, [])
    for (const k of patch.lock || []) if (!locked.includes(k)) locked.push(k)
    const semantic = patch.semantic !== undefined ? patch.semantic : this.safeJson(row.semantic_json, {})
    const desc = patch.description !== undefined ? patch.description : row.description
    const conf = patch.confidence !== undefined ? patch.confidence : row.confidence
    this.db.prepare('UPDATE shots SET semantic_json = ?, description = ?, confidence = ?, locked_fields = ? WHERE id = ?')
      .run(JSON.stringify(semantic), desc, conf, JSON.stringify(locked), shotId)
    return true
  }

  setShotSemantic(shotId: number, semantic: Record<string, string[]>, description: string | null, confidence: number | null): void {
    this.db.prepare('UPDATE shots SET semantic_json = ?, description = ?, confidence = ? WHERE id = ?')
      .run(JSON.stringify(semantic), description, confidence, shotId)
  }

  setShotFrame(shotId: number, frameRel: string | null): void {
    this.db.prepare('UPDATE shots SET frame_rel = ? WHERE id = ?').run(frameRel, shotId)
  }

  replaceScenes(runId: number, assetId: number, scenes: { idx: number; startMs: number; endMs: number; location: string | null; timeOfDay: string | null; summary: string | null; characters?: string[]; confidence: number | null }[]): void {
    this.db.prepare('DELETE FROM scenes WHERE run_id = ?').run(runId)
    const stmt = this.db.prepare('INSERT INTO scenes(run_id, asset_id, idx, start_ms, end_ms, location, time_of_day, summary, characters_json, confidence) VALUES(?,?,?,?,?,?,?,?,?,?)')
    this.db.exec('BEGIN')
    try {
      for (const s of scenes) stmt.run(runId, assetId, s.idx, s.startMs, s.endMs, s.location, s.timeOfDay, s.summary, JSON.stringify(s.characters || []), s.confidence)
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }

  replaceTranscript(assetId: number, runId: number, segs: { startMs: number | null; endMs: number | null; speaker: string | null; text: string; kind?: string | null; confidence: number | null }[]): void {
    this.db.prepare('DELETE FROM transcript_segments WHERE asset_id = ?').run(assetId)
    const stmt = this.db.prepare('INSERT INTO transcript_segments(asset_id, run_id, start_ms, end_ms, speaker, text, kind, confidence) VALUES(?,?,?,?,?,?,?,?)')
    this.db.exec('BEGIN')
    try {
      for (const s of segs) stmt.run(assetId, runId, s.startMs, s.endMs, s.speaker, s.text, s.kind || null, s.confidence)
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }

  replaceAudioEvents(assetId: number, runId: number, events: { startMs: number | null; endMs: number | null; kind: AudioEvent['kind']; label: string | null; confidence: number | null }[]): void {
    this.db.prepare('DELETE FROM audio_events WHERE asset_id = ?').run(assetId)
    const stmt = this.db.prepare('INSERT INTO audio_events(asset_id, run_id, start_ms, end_ms, kind, label, confidence) VALUES(?,?,?,?,?,?,?)')
    this.db.exec('BEGIN')
    try {
      for (const e of events) stmt.run(assetId, runId, e.startMs, e.endMs, e.kind, e.label, e.confidence)
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }

  setAiSummary(assetId: number, text: string | null, model: string | null): void {
    this.db.prepare('UPDATE assets SET ai_summary = ?, ai_summary_model = ?, ai_summary_at = ? WHERE id = ? AND (ai_summary_locked IS NULL OR ai_summary_locked = 0)')
      .run(text, model, new Date().toISOString(), assetId)
  }

  setAiSummaryManual(assetId: number, text: string | null): boolean {
    const res = this.db.prepare("UPDATE assets SET ai_summary = ?, ai_summary_model = '人工', ai_summary_at = ? WHERE id = ? AND (ai_summary_locked IS NULL OR ai_summary_locked = 0)")
      .run(text, new Date().toISOString(), assetId)
    return Number(res.changes) > 0
  }

  setAiSummaryLocked(assetId: number, locked: boolean): void {
    this.db.prepare('UPDATE assets SET ai_summary_locked = ? WHERE id = ?').run(locked ? 1 : 0, assetId)
  }

  setAnalysisLocks(assetId: number, patch: { structure?: boolean; metadata?: boolean; audio?: boolean; summary?: boolean }): void {
    const sets: string[] = []
    const params: any[] = []
    if (patch.structure !== undefined) { sets.push('lock_structure = ?'); params.push(patch.structure ? 1 : 0) }
    if (patch.metadata !== undefined) { sets.push('lock_metadata = ?'); params.push(patch.metadata ? 1 : 0) }
    if (patch.audio !== undefined) { sets.push('lock_audio = ?'); params.push(patch.audio ? 1 : 0) }
    if (patch.summary !== undefined) { sets.push('ai_summary_locked = ?'); params.push(patch.summary ? 1 : 0) }
    if (!sets.length) return
    params.push(assetId)
    this.db.prepare(`UPDATE assets SET ${sets.join(', ')} WHERE id = ?`).run(...params)
  }

  assetLocks(assetId: number): { structure: boolean; metadata: boolean; audio: boolean; summary: boolean } {
    const r = this.db.prepare('SELECT lock_structure, lock_metadata, lock_audio, ai_summary_locked FROM assets WHERE id = ?').get(assetId) as any
    return {
      structure: !!r?.lock_structure,
      metadata: !!r?.lock_metadata,
      audio: !!r?.lock_audio,
      summary: !!r?.ai_summary_locked
    }
  }

  updateAssetProbe(id: number, p: { durationMs?: number | null; width?: number | null; height?: number | null; fps?: number | null; container?: string | null; codec?: string | null; resolution?: string | null; aspectRatio?: string | null; bitrateKbps?: number | null; colorSpace?: string | null; audioChannels?: number | null; audioSampleRate?: number | null }): void {
    this.db.prepare(`UPDATE assets SET
      duration_ms = COALESCE(?, duration_ms), width = COALESCE(?, width), height = COALESCE(?, height),
      fps = COALESCE(?, fps), container = COALESCE(?, container), codec = COALESCE(?, codec),
      resolution = COALESCE(?, resolution), aspect_ratio = COALESCE(?, aspect_ratio),
      bitrate_kbps = COALESCE(?, bitrate_kbps), color_space = COALESCE(?, color_space),
      audio_channels = COALESCE(?, audio_channels), audio_sample_rate = COALESCE(?, audio_sample_rate)
      WHERE id = ?`).run(
      p.durationMs, p.width, p.height, p.fps, p.container, p.codec, p.resolution, p.aspectRatio,
      p.bitrateKbps, p.colorSpace, p.audioChannels, p.audioSampleRate, id
    )
  }

  deleteAsset(id: number): { sha256: string; relPath: string } | null {
    const row = this.db.prepare('SELECT sha256, rel_path FROM assets WHERE id = ?').get(id) as { sha256: string; rel_path: string } | undefined
    if (!row) return null
    this.db.exec('BEGIN')
    try {
      this.deleteAnalysis(id)
      this.db.prepare('DELETE FROM asset_tags WHERE asset_id = ?').run(id)
      this.db.prepare('DELETE FROM lines WHERE asset_id = ?').run(id)
      this.db.prepare('DELETE FROM assets WHERE id = ?').run(id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return { sha256: row.sha256, relPath: row.rel_path }
  }

  deleteAnalysis(assetId: number): void {
    this.db.prepare('DELETE FROM shots WHERE asset_id = ?').run(assetId)
    this.db.prepare('DELETE FROM frames WHERE asset_id = ?').run(assetId)
    this.db.prepare('DELETE FROM scenes WHERE asset_id = ?').run(assetId)
    this.db.prepare('DELETE FROM transcript_segments WHERE asset_id = ?').run(assetId)
    this.db.prepare('DELETE FROM audio_events WHERE asset_id = ?').run(assetId)
    this.db.prepare('DELETE FROM analysis_runs WHERE asset_id = ?').run(assetId)
    this.db.prepare('UPDATE assets SET ai_summary = NULL, ai_summary_model = NULL, ai_summary_at = NULL WHERE id = ? AND (ai_summary_locked IS NULL OR ai_summary_locked = 0)').run(assetId)
  }

  private safeJson<T>(raw: unknown, fallback: T): T {
    if (typeof raw !== 'string' || !raw) return fallback
    try { return JSON.parse(raw) as T } catch { return fallback }
  }

  close(): void {
    this.db.close()
  }
}

export function readDictionary(file: string): Dictionary {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}
