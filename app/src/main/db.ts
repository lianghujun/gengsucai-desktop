import { DatabaseSync } from 'node:sqlite'
import crypto from 'node:crypto'
import { nativeImage } from 'electron'
import { resolutionLabel, guessAspect } from './media'
import { readImageSize } from './image-meta'
import { normalizeSceneTitle } from './asset-title'
import { TimelineStore } from './timeline'
import { EditStore } from './edit'
import { ProjectHistory } from './history'
import { inTransaction } from './sql-tx'
import { parseJson } from './json-util'
import { ReviewStore } from './review'
import { SoundStore } from './sound'
import { SeriesStore, syncDefaultEpisodeTitle } from './series'
import { appLog } from './logger'
import { checkpointDb } from './db-backup'
import { writeFileAtomic } from './atomic-write'
import { readScriptTitle } from './text-encoding'
import fs from 'node:fs'
import path from 'node:path'
import type {
  AssetDetail, AssetItem, FilterOption, Kind, QueryReq, QueryRes, SortKey, TraitItem, TypeTab,
  AnalysisRunInfo, RunStatus, AnalysisStatus, AssetVariant
} from '../shared/types'
import type {
  AiProjectSummary, AiProjectAsset, AiProjectBundle,
  AiProjectCreateInput, AiProjectPatch, AiSourceAsset, AiCastRole,
  AiOutlineNode, AiOutlineShot, AiOutlineBundle, AiOutlineApplyInput, AiOutlineShotPatch,
  AiProjectCastInput, AiCastRef, AiCastView, AiTimelineLane, AiCastVoice
} from '../shared/ai'
import { DEFAULT_AI_TARGET_MODEL, AI_TARGET_MODELS, AI_PROJECT_TYPES, DEFAULT_AI_PROJECT_TYPE, aiProjectTypeInfo, composeProjectScript, normalizeAiResolution, castRefRel, isGroupCastRole, normalizeCastVoice, normalizeShotRefs, isPromptDocument, hasPromptTokens, normalizePromptForStorage, promptTagRefs } from '../shared/ai'
import { normalizeBeatLevel } from './agent/beat-sheet'
import { cleanDescription, cleanTraits, parseTraits } from './traits'

function parseCastVoice(raw: unknown): AiCastVoice | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try { return normalizeCastVoice(JSON.parse(raw)) } catch { return null }
}

function legacyCastVoice(raw: string): AiCastVoice | null {
  const parts = String(raw || '').split('·').map(item => item.trim()).filter(Boolean)
  if (!parts.length) return null
  return normalizeCastVoice({
    gender: parts[0] || null,
    age: parts[1] || null,
    effect: parts.length >= 4 ? parts[3] : parts.length === 3 ? parts[2] : null
  })
}

export interface BeatSheetUnitRecord {
  id: string
  line: number | null
  level: string
  text: string
  shots: string[]
  note: string
  evidence: string
}

function normalizeCastRef(item: unknown): string | AiCastRef | null {
  if (typeof item === 'string') return item || null
  if (!item || typeof item !== 'object') return null
  const value = item as { relPath?: unknown; view?: unknown; sheet?: unknown }
  const relPath = String(value.relPath || '')
  if (!relPath) return null
  const view = value.view === 'head' || value.view === 'front' || value.view === 'side' || value.view === 'back' ? value.view : null
  return { relPath, view, sheet: value.sheet === true }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY,
  sha256 TEXT UNIQUE,
  rel_path TEXT NOT NULL,
  cover_rel TEXT,
  cover_locked INTEGER NOT NULL DEFAULT 0,
  original_name TEXT,
  kind TEXT NOT NULL,
  mime TEXT,
  bytes INTEGER,
  width INTEGER, height INTEGER,
  resolution TEXT,
  aspect_ratio TEXT,
  title TEXT, description TEXT, description_locked INTEGER DEFAULT 0, traits_locked INTEGER NOT NULL DEFAULT 0,
  traits_json TEXT NOT NULL DEFAULT '[]', source_url TEXT,
  imported_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS analysis_runs (
  id INTEGER PRIMARY KEY, asset_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  stage TEXT, engine TEXT, engine_version TEXT, model TEXT, quant TEXT,
  schema_ver INTEGER DEFAULT 2, prompt_ver INTEGER DEFAULT 1, progress REAL DEFAULT 0,
  started_at TEXT, finished_at TEXT, error TEXT
);
CREATE INDEX IF NOT EXISTS idx_assets_imported ON assets(imported_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_asset ON analysis_runs(asset_id, id DESC);
CREATE TABLE IF NOT EXISTS ai_projects (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  project_type TEXT NOT NULL DEFAULT 'short-drama',
  target_model TEXT NOT NULL DEFAULT 'kling-4.0-keyframes',
  aspect_ratio TEXT,
  resolution TEXT,
  note TEXT,
  source_script TEXT NOT NULL DEFAULT '',
  chat_model_id TEXT NOT NULL DEFAULT '',
  image_route_id TEXT NOT NULL DEFAULT '',
  video_route_id TEXT NOT NULL DEFAULT '',
  audio_route_id TEXT NOT NULL DEFAULT '',
  video_prompt_profile TEXT NOT NULL DEFAULT '',
  video_audio_mode TEXT NOT NULL DEFAULT '',
  snapshot_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_project_assets (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL,
  asset_id INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'source',
  sort INTEGER NOT NULL DEFAULT 0,
  title_override TEXT,
  note TEXT,
  asset_name TEXT,
  title TEXT,
  kind TEXT,
  sha256 TEXT,
  width INTEGER,
  height INTEGER,
  source_rel_path TEXT,
  UNIQUE(project_id, asset_id)
);
CREATE TABLE IF NOT EXISTS ai_outline_nodes (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL,
  parent_id INTEGER,
  kind TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL DEFAULT '',
  synopsis TEXT NOT NULL DEFAULT '',
  environment TEXT,
  scene_space TEXT,
  scene_blocking TEXT,
  scene_wardrobe TEXT,
  scene_props TEXT,
  scene_lighting TEXT,
  scene_time TEXT,
  source_asset_id INTEGER,
  source_kind TEXT NOT NULL DEFAULT 'planned',
  refs_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_outline_shots (
  outline_id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL,
  source_asset_id INTEGER,
  title TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  first_rel TEXT,
  last_rel TEXT,
  first_cleared INTEGER NOT NULL DEFAULT 0,
  last_cleared INTEGER NOT NULL DEFAULT 0,
  keyframes_json TEXT NOT NULL DEFAULT '[]',
  positive_prompt TEXT,
  negative_prompt TEXT,
  audio_note TEXT,
  before_state TEXT,
  after_state TEXT,
  must_json TEXT,
  forbid_json TEXT,
  script_refs_json TEXT NOT NULL DEFAULT '[]',
  description TEXT,
  characters_json TEXT NOT NULL DEFAULT '[]',
  dialogue TEXT,
  dialogue_json TEXT NOT NULL DEFAULT '[]',
  direction_json TEXT NOT NULL DEFAULT '{}',
  continuity TEXT,
  asset_name TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_outline_prompt_history (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL,
  outline_id INTEGER NOT NULL,
  positive_prompt TEXT NOT NULL,
  script_refs_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_outline_prompt_history_shot ON ai_outline_prompt_history(project_id, outline_id, id DESC);
CREATE TABLE IF NOT EXISTS ai_project_cast (
  project_id INTEGER NOT NULL,
  cast_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  voice_json TEXT,
  voice_rel TEXT,
  refs_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'analysis',
  removed INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'role',
  scene_node_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(project_id, cast_id)
);
CREATE TABLE IF NOT EXISTS ai_agent_turns (
  id TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL,
  status TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  error TEXT
);
CREATE TABLE IF NOT EXISTS ai_agent_events (
  id INTEGER PRIMARY KEY,
  turn_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_agent_sessions (
  id TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '新会话',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_agent_summaries (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL,
  from_event_id INTEGER NOT NULL,
  to_event_id INTEGER NOT NULL,
  level INTEGER NOT NULL DEFAULT 1,
  summary TEXT NOT NULL,
  tokens INTEGER,
  model TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_agent_usage (
  turn_id TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  system_tokens INTEGER NOT NULL DEFAULT 0,
  tool_tokens INTEGER NOT NULL DEFAULT 0,
  summary_tokens INTEGER NOT NULL DEFAULT 0,
  message_tokens INTEGER NOT NULL DEFAULT 0,
  used_tokens INTEGER NOT NULL DEFAULT 0,
  peak_tokens INTEGER NOT NULL DEFAULT 0,
  provider_input_tokens INTEGER,
  provider_output_tokens INTEGER,
  budget INTEGER NOT NULL DEFAULT 0,
  steps INTEGER NOT NULL DEFAULT 0,
  compacted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_agent_artifacts (
  id INTEGER PRIMARY KEY,
  turn_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT,
  bytes INTEGER NOT NULL,
  sha256 TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_project_assets_project ON ai_project_assets(project_id, sort);
CREATE INDEX IF NOT EXISTS idx_ai_outline_project ON ai_outline_nodes(project_id, parent_id, sort);
CREATE INDEX IF NOT EXISTS idx_ai_outline_shots_project ON ai_outline_shots(project_id);
CREATE INDEX IF NOT EXISTS idx_ai_project_cast_project ON ai_project_cast(project_id, sort);
CREATE INDEX IF NOT EXISTS idx_ai_agent_events_turn ON ai_agent_events(turn_id, seq);
CREATE INDEX IF NOT EXISTS idx_ai_agent_summaries_project ON ai_agent_summaries(project_id, id);
CREATE INDEX IF NOT EXISTS idx_ai_agent_usage_session ON ai_agent_usage(project_id, session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_agent_sessions_project ON ai_agent_sessions(project_id, updated_at);
CREATE TABLE IF NOT EXISTS ai_agent_undo (
  turn_id TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_agent_goals (
  id TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  objective TEXT NOT NULL,
  max_turns INTEGER NOT NULL DEFAULT 20,
  turns_used INTEGER NOT NULL DEFAULT 0,
  limit_ms INTEGER NOT NULL DEFAULT 0,
  token_budget INTEGER NOT NULL DEFAULT 0,
  used_tokens INTEGER NOT NULL DEFAULT 0,
  stop_reason TEXT,
  budget_started_at TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'running',
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_agent_goals_session ON ai_agent_goals(project_id, session_id, updated_at);
CREATE TABLE IF NOT EXISTS ai_agent_goal_runs (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL,
  project_id INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  turn_id TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  tokens INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_agent_goal_runs_goal ON ai_agent_goal_runs(goal_id, started_at);
CREATE TABLE IF NOT EXISTS ai_agent_queue (
  id TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  content TEXT NOT NULL,
  refs_json TEXT NOT NULL DEFAULT '[]',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_agent_queue_session ON ai_agent_queue(project_id, session_id, sort, created_at);
CREATE TABLE IF NOT EXISTS ai_agent_checkpoints (
  turn_id TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_agent_checkpoints_session ON ai_agent_checkpoints(project_id, session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_agent_artifacts_turn ON ai_agent_artifacts(turn_id, id);
CREATE TABLE IF NOT EXISTS platform_tasks (
  id INTEGER PRIMARY KEY,
  platform TEXT NOT NULL,
  task_id TEXT NOT NULL,
  project_id INTEGER,
  outline_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'video',
  input_json TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL DEFAULT 'submitted',
  urls_json TEXT NOT NULL DEFAULT '[]',
  paths_json TEXT NOT NULL DEFAULT '[]',
  message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(platform, task_id)
);
CREATE INDEX IF NOT EXISTS idx_platform_tasks_project ON platform_tasks(project_id, id DESC);
CREATE TABLE IF NOT EXISTS tool_approvals (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL DEFAULT 0,
  tool TEXT NOT NULL,
  scope TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, tool)
);
CREATE TABLE IF NOT EXISTS ai_shot_results (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL,
  outline_id INTEGER NOT NULL,
  platform TEXT,
  task_id TEXT,
  kind TEXT NOT NULL DEFAULT 'video',
  rel_path TEXT NOT NULL,
  adopted INTEGER NOT NULL DEFAULT 0,
  rejected INTEGER NOT NULL DEFAULT 0,
  prompt_hash TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER,
  batch_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_shot_results_shot ON ai_shot_results(project_id, outline_id, id DESC);
CREATE TABLE IF NOT EXISTS ai_shot_audio_tracks (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL,
  outline_id INTEGER NOT NULL,
  track TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  rel_path TEXT NOT NULL,
  cast_ids TEXT NOT NULL DEFAULT '[]',
  volume REAL NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_shot_audio_tracks ON ai_shot_audio_tracks(project_id, outline_id, track, id);
CREATE TABLE IF NOT EXISTS ai_project_beats (
  project_id INTEGER PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_beat_units (
  project_id INTEGER NOT NULL,
  unit_id TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  line INTEGER,
  level TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  shots_json TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  evidence TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY(project_id, unit_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_beat_units_project ON ai_beat_units(project_id, sort);
CREATE TABLE IF NOT EXISTS ai_plan_drafts (
  project_id INTEGER PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_plan_draft_scenes (
  project_id INTEGER NOT NULL,
  scene_key TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  outline_id INTEGER,
  title TEXT NOT NULL DEFAULT '',
  synopsis TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY(project_id, scene_key)
);
CREATE TABLE IF NOT EXISTS ai_plan_draft_shots (
  project_id INTEGER NOT NULL,
  shot_key TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  scene_ref TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  positive_prompt TEXT NOT NULL DEFAULT '',
  negative_prompt TEXT,
  audio_note TEXT,
  before_state TEXT,
  after_state TEXT,
  must_json TEXT,
  forbid_json TEXT,
  dialogue_json TEXT NOT NULL DEFAULT '[]',
  dialogue_set INTEGER NOT NULL DEFAULT 0,
  dialogue_texts_mode INTEGER NOT NULL DEFAULT 0,
  refs_json TEXT NOT NULL DEFAULT '[]',
  continuity TEXT,
  direction_json TEXT,
  first_rel TEXT,
  last_rel TEXT,
  keyframes_json TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(project_id, shot_key)
);
CREATE INDEX IF NOT EXISTS idx_ai_plan_draft_shots_project ON ai_plan_draft_shots(project_id, sort);
`

const TECH_COLUMNS: Record<string, string> = {
  resolution: 'resolution',
  aspect_ratio: 'aspect_ratio'
}
const TECH_FILTERS: FilterOption[] = [
  { key: 'resolution', name: '分辨率', values: ['4K', '1080P', '720P'], kind: 'field' },
  { key: 'aspect_ratio', name: '画幅', values: ['16:9', '9:16', '1:1'], kind: 'field' }
]

const KIND_BY_TAB: Record<string, Kind | null> = {
  全部: null, 图片: 'image', 文字: 'text'
}

const AI_PROJECT_TARGETS = new Set<string>(AI_TARGET_MODELS.map(m => m.key))
const AI_PROJECT_TYPE_KEYS = new Set<string>(AI_PROJECT_TYPES.map(item => item.key))

function ratioOf(width: number | null, height: number | null): string | null {
  if (!width || !height) return null
  const ratio = width / height
  const candidates: [number, string][] = [[9 / 16, '9:16'], [16 / 9, '16:9'], [1, '1:1'], [4 / 3, '4:3'], [3 / 4, '3:4']]
  let best = candidates[0]
  for (const item of candidates) {
    if (Math.abs(item[0] - ratio) < Math.abs(best[0] - ratio)) best = item
  }
  return Math.abs(best[0] - ratio) <= 0.08 ? best[1] : `${width}:${height}`
}

function contractItems(value: unknown): string[] {
  const out: string[] = []
  for (const item of Array.isArray(value) ? value : []) {
    const text = String(item ?? '').trim().slice(0, 300)
    if (text && !out.includes(text)) out.push(text)
    if (out.length >= 12) break
  }
  return out
}

export class LibraryDB {
  readonly db: DatabaseSync
  readonly root: string
  readonly timeline: TimelineStore
  readonly edit: EditStore
  readonly history: ProjectHistory
  readonly review: ReviewStore
  readonly sound: SoundStore
  readonly series: SeriesStore

  constructor(root: string) {
    this.root = root
    fs.mkdirSync(root, { recursive: true })
    this.db = new DatabaseSync(path.join(root, 'library.db'))
    this.db.exec('PRAGMA busy_timeout = 5000;')
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA wal_autocheckpoint = 1000;')
    this.checkIntegrity()
    this.db.exec(SCHEMA)
    this.migrateSchema()
    this.migrateScriptStorage()
    this.repairScriptTitles()
    this.migrateLegacyBeats()
    this.migrateBeatLevels()
    this.migrateAgentOrigins()
    this.cleanupDuplicateShotVideos()
    this.timeline = new TimelineStore(this.db, root)
    this.edit = new EditStore(this.db, root, this.timeline)
    this.history = new ProjectHistory(this.db, this.edit, this.timeline)
    this.edit.setHistory(this.history)
    this.timeline.setHistory(this.history)
    this.migrateShotResultAdoption()
    this.review = new ReviewStore(this.db, root, this.edit, this.timeline, projectId => this.getAiOutlineBundle(projectId))
    this.sound = new SoundStore(this.db, root)
    this.series = new SeriesStore(this.db, root)
    this.migrateEpisodeTitles()
    this.normalizeSceneLibrary()
    this.migrateProjectSnapshots()
  }

  private checkIntegrity(): void {
    try {
      const row = this.db.prepare('PRAGMA quick_check(1)').get() as Record<string, unknown> | undefined
      const result = row ? String(Object.values(row)[0] ?? '') : ''
      if (result && result !== 'ok') appLog('error', 'db', '数据库完整性检查异常', { root: this.root, result })
    } catch (error: any) {
      appLog('error', 'db', '数据库完整性检查失败', { root: this.root, error: String(error?.message || error) })
    }
  }

  private migrateAssetMaterials(names: Set<string>): void {
    const hasOldSummary = names.has('ai_summary')
    const hasOldNote = names.has('note')
    if (hasOldSummary || hasOldNote) {
      const summary = hasOldSummary ? "NULLIF(TRIM(COALESCE(ai_summary, '')), '')" : 'NULL'
      const note = hasOldNote ? "NULLIF(TRIM(COALESCE(note, '')), '')" : 'NULL'
      const merged = hasOldSummary && hasOldNote
        ? `CASE WHEN ${summary} IS NOT NULL AND ${note} IS NOT NULL AND ${summary} <> ${note} THEN ${summary} || char(10) || ${note} ELSE COALESCE(${summary}, ${note}) END`
        : `COALESCE(${summary}, ${note})`
      this.db.prepare(`UPDATE assets SET description = ${merged} WHERE TRIM(COALESCE(description, '')) = '' AND ${merged} IS NOT NULL`).run()
    }
    if (names.has('ai_summary_locked')) {
      this.db.exec('UPDATE assets SET description_locked = 1 WHERE ai_summary_locked = 1')
    }
    const assetTagTables = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('asset_tags', 'tags', 'tag_groups')").all() as { name: string }[]
    if (assetTagTables.length === 3) {
      const tagRows = this.db.prepare(`
        SELECT at.asset_id AS assetId, g.name AS groupName, t.name AS tagName
        FROM asset_tags at JOIN tags t ON t.id = at.tag_id JOIN tag_groups g ON g.id = t.group_id
        WHERE t.active = 1 AND g.active = 1
        ORDER BY at.asset_id, g.sort, t.sort
      `).all() as { assetId: number; groupName: string; tagName: string }[]
      const grouped = new Map<number, Map<string, string[]>>()
      for (const row of tagRows) {
        if (!grouped.has(row.assetId)) grouped.set(row.assetId, new Map())
        const groups = grouped.get(row.assetId)!
        const values = groups.get(row.groupName) || []
        if (!values.includes(row.tagName)) values.push(row.tagName)
        groups.set(row.groupName, values)
      }
      const select = this.db.prepare('SELECT traits_json FROM assets WHERE id = ?')
      const update = this.db.prepare('UPDATE assets SET traits_json = ? WHERE id = ?')
      for (const [assetId, groups] of grouped) {
        const existing = select.get(assetId) as { traits_json: string | null } | undefined
        if (!existing || parseTraits(existing.traits_json).length) continue
        const traits = [...groups.entries()].map(([key, values]) => ({ key, value: values.join(' / ') }))
        update.run(JSON.stringify(cleanTraits(traits)), assetId)
      }
    }
  }

  private migrateScriptStorage(): void {
    const exists = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'lines'").get()
    if (!exists) return
    const rows = this.db.prepare(`
      SELECT a.id, a.rel_path, l.text AS line_text
      FROM assets a LEFT JOIN lines l ON l.asset_id = a.id
      WHERE a.kind = 'text'
    `).all() as { id: number; rel_path: string; line_text: string | null }[]
    const root = path.resolve(this.root)
    let recovered = 0
    for (const row of rows) {
      if (!row.rel_path || row.line_text == null) continue
      const abs = path.resolve(root, row.rel_path)
      if (!abs.startsWith(root + path.sep) || fs.existsSync(abs)) continue
      try {
        writeFileAtomic(abs, row.line_text)
        this.db.prepare('UPDATE assets SET bytes = ? WHERE id = ?').run(Buffer.byteLength(row.line_text), row.id)
        recovered += 1
      } catch (error: any) {
        appLog('warn', 'db', '恢复剧本正文文件失败', { assetId: row.id, error: String(error?.message || error) })
      }
    }
    this.db.exec('DROP TABLE IF EXISTS lines')
    if (recovered) appLog('info', 'db', '剧本正文迁移到库内文件', { recovered })
  }

  private repairScriptTitles(): void {
    const root = path.resolve(this.root)
    const rows = this.db.prepare("SELECT id, rel_path, original_name, title FROM assets WHERE kind = 'text'").all() as { id: number; rel_path: string | null; original_name: string | null; title: string | null }[]
    let repaired = 0
    for (const row of rows) {
      const title = String(row.title || '')
      if (title && !title.includes('\uFFFD') && !/^[\s=\-_*#~·•—–]+$/.test(title)) continue
      if (!row.rel_path) continue
      const abs = path.resolve(root, row.rel_path)
      if (!abs.startsWith(root + path.sep) || !fs.existsSync(abs)) continue
      const next = readScriptTitle(abs, path.basename(row.original_name || row.rel_path))
      if (!next || next === title) continue
      this.db.prepare('UPDATE assets SET title = ? WHERE id = ?').run(next, row.id)
      repaired += 1
    }
    if (repaired) appLog('info', 'db', '修复剧本标题', { repaired })
  }

  private migrateSchema(): void {
    try {
      this.db.exec("UPDATE ai_outline_nodes SET title = '' WHERE kind = 'shot' AND title != ''")
      this.db.exec("UPDATE ai_outline_shots SET title = '' WHERE title != ''")
    } catch {}
    const cols = this.db.prepare('PRAGMA table_info(assets)').all() as { name: string }[]
    const names = new Set(cols.map(c => c.name))
    const add = (name: string, def: string) => {
      if (!names.has(name)) this.db.exec(`ALTER TABLE assets ADD COLUMN ${name} ${def}`)
    }
    add('description', 'TEXT')
    add('description_locked', 'INTEGER DEFAULT 0')
    add('traits_locked', 'INTEGER NOT NULL DEFAULT 0')
    add('traits_json', "TEXT NOT NULL DEFAULT '[]'")
    add('cover_rel', 'TEXT')
    add('cover_locked', 'INTEGER NOT NULL DEFAULT 0')
    add('parent_asset_id', 'INTEGER')
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_assets_parent ON assets(parent_asset_id)')
    const tableCols = (table: string) => new Set((this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(c => c.name))
    this.migrateAssetMaterials(names)
    const projectCols = tableCols('ai_projects')
    if (projectCols.has('platform')) {
      try { this.db.exec('ALTER TABLE ai_projects DROP COLUMN platform') } catch {}
    }
    for (const table of ['ai_shot_specs', 'ai_shot_order', 'ai_outline_removed_shots', 'shots', 'frames', 'transcript_segments', 'audio_events', 'ai_project_orphan_files']) this.db.exec(`DROP TABLE IF EXISTS ${table}`)
    this.db.exec('DROP TABLE IF EXISTS ai_cast_links')
    this.db.exec('DROP TABLE IF EXISTS ai_project_individuals')
    this.db.exec('DROP TABLE IF EXISTS capability_events')
    if (!projectCols.has('project_type')) this.db.exec("ALTER TABLE ai_projects ADD COLUMN project_type TEXT NOT NULL DEFAULT 'short-drama'")
    if (projectCols.has('script')) this.db.exec('ALTER TABLE ai_projects DROP COLUMN script')
    if (projectCols.has('script_updated_at')) this.db.exec('ALTER TABLE ai_projects DROP COLUMN script_updated_at')
    if (!projectCols.has('snapshot_version')) this.db.exec('ALTER TABLE ai_projects ADD COLUMN snapshot_version INTEGER NOT NULL DEFAULT 0')
    if (!projectCols.has('source_script')) this.db.exec("ALTER TABLE ai_projects ADD COLUMN source_script TEXT NOT NULL DEFAULT ''")
    if (!projectCols.has('chat_model_id')) this.db.exec("ALTER TABLE ai_projects ADD COLUMN chat_model_id TEXT NOT NULL DEFAULT ''")
    if (!projectCols.has('image_route_id')) this.db.exec("ALTER TABLE ai_projects ADD COLUMN image_route_id TEXT NOT NULL DEFAULT ''")
    if (!projectCols.has('video_route_id')) this.db.exec("ALTER TABLE ai_projects ADD COLUMN video_route_id TEXT NOT NULL DEFAULT ''")
    if (!projectCols.has('audio_route_id')) this.db.exec("ALTER TABLE ai_projects ADD COLUMN audio_route_id TEXT NOT NULL DEFAULT ''")
    if (!projectCols.has('video_prompt_profile')) this.db.exec("ALTER TABLE ai_projects ADD COLUMN video_prompt_profile TEXT NOT NULL DEFAULT ''")
    if (!projectCols.has('video_audio_mode')) this.db.exec("ALTER TABLE ai_projects ADD COLUMN video_audio_mode TEXT NOT NULL DEFAULT ''")
    const sessionColsForConfig = tableCols('ai_agent_sessions')
    if (sessionColsForConfig.has('model_id') || sessionColsForConfig.has('route_locks')) {
      const projectRows = this.db.prepare('SELECT id, chat_model_id, image_route_id, video_route_id, audio_route_id FROM ai_projects').all() as any[]
      const sessionQuery = this.db.prepare(`SELECT ${sessionColsForConfig.has('model_id') ? 'model_id' : 'NULL AS model_id'}, ${sessionColsForConfig.has('route_locks') ? 'route_locks' : 'NULL AS route_locks'} FROM ai_agent_sessions WHERE project_id = ? ORDER BY updated_at DESC, created_at DESC`)
      const updateProject = this.db.prepare('UPDATE ai_projects SET chat_model_id = ?, image_route_id = ?, video_route_id = ?, audio_route_id = ? WHERE id = ?')
      for (const project of projectRows) {
        let chatModelId = String(project.chat_model_id || '')
        let imageRouteId = String(project.image_route_id || '')
        let videoRouteId = String(project.video_route_id || '')
        let audioRouteId = String(project.audio_route_id || '')
        const sessionRows = sessionQuery.all(project.id) as { model_id: string | null; route_locks: string | null }[]
        for (const session of sessionRows) {
          if (!chatModelId && session.model_id && String(session.model_id).trim()) chatModelId = String(session.model_id).trim()
          if ((!imageRouteId || !videoRouteId || !audioRouteId) && session.route_locks) {
            try {
              const locks = JSON.parse(session.route_locks)
              if (locks && typeof locks === 'object') {
                const pick = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : ''
                if (!imageRouteId && pick(locks.image)) imageRouteId = pick(locks.image)
                if (!videoRouteId && pick(locks.video)) videoRouteId = pick(locks.video)
                if (!audioRouteId && pick(locks.audio)) audioRouteId = pick(locks.audio)
              }
            } catch {}
          }
          if (chatModelId && imageRouteId && videoRouteId && audioRouteId) break
        }
        if (chatModelId !== String(project.chat_model_id || '') || imageRouteId !== String(project.image_route_id || '') || videoRouteId !== String(project.video_route_id || '') || audioRouteId !== String(project.audio_route_id || '')) {
          updateProject.run(chatModelId, imageRouteId, videoRouteId, audioRouteId, project.id)
        }
      }
    }
    if (!tableCols('ai_project_assets').has('title_override')) this.db.exec('ALTER TABLE ai_project_assets ADD COLUMN title_override TEXT')
    if (!tableCols('ai_outline_nodes').has('environment')) this.db.exec('ALTER TABLE ai_outline_nodes ADD COLUMN environment TEXT')
    for (const column of ['scene_space', 'scene_blocking', 'scene_wardrobe', 'scene_props', 'scene_lighting', 'scene_time']) {
      if (!tableCols('ai_outline_nodes').has(column)) this.db.exec(`ALTER TABLE ai_outline_nodes ADD COLUMN ${column} TEXT`)
    }
    const assetSnapshotCols: [string, string][] = [
      ['asset_name', 'TEXT'], ['title', 'TEXT'], ['kind', 'TEXT'], ['sha256', 'TEXT'],
      ['width', 'INTEGER'], ['height', 'INTEGER'], ['source_rel_path', 'TEXT']
    ]
    for (const [name, def] of assetSnapshotCols) {
      if (!tableCols('ai_project_assets').has(name)) this.db.exec(`ALTER TABLE ai_project_assets ADD COLUMN ${name} ${def}`)
    }
    const shotSnapshotCols: [string, string][] = [
      ['description', 'TEXT'], ['characters_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['dialogue', 'TEXT'], ['dialogue_json', "TEXT NOT NULL DEFAULT '[]'"], ['direction_json', "TEXT NOT NULL DEFAULT '{}'"],
      ['continuity', 'TEXT'], ['asset_name', 'TEXT'],
      ['before_state', 'TEXT'], ['after_state', 'TEXT'], ['must_json', 'TEXT'], ['forbid_json', 'TEXT']
    ]
    for (const [name, def] of shotSnapshotCols) {
      if (!tableCols('ai_outline_shots').has(name)) this.db.exec(`ALTER TABLE ai_outline_shots ADD COLUMN ${name} ${def}`)
    }
    const draftShotCols = tableCols('ai_plan_draft_shots')
    for (const column of ['before_state', 'after_state', 'must_json', 'forbid_json']) {
      if (!draftShotCols.has(column)) this.db.exec(`ALTER TABLE ai_plan_draft_shots ADD COLUMN ${column} TEXT`)
    }
    for (const name of ['reference_rel', 'reference_kind']) {
      if (tableCols('ai_outline_shots').has(name)) { try { this.db.exec(`ALTER TABLE ai_outline_shots DROP COLUMN ${name}`) } catch {} }
    }
    if (!tableCols('ai_agent_turns').has('session_id')) this.db.exec("ALTER TABLE ai_agent_turns ADD COLUMN session_id TEXT NOT NULL DEFAULT ''")
    if (!tableCols('ai_agent_summaries').has('session_id')) this.db.exec("ALTER TABLE ai_agent_summaries ADD COLUMN session_id TEXT NOT NULL DEFAULT ''")
    if (!tableCols('ai_project_cast').has('kind')) this.db.exec("ALTER TABLE ai_project_cast ADD COLUMN kind TEXT NOT NULL DEFAULT 'role'")
    if (!tableCols('ai_project_cast').has('voice_json')) this.db.exec('ALTER TABLE ai_project_cast ADD COLUMN voice_json TEXT')
    if (tableCols('ai_project_cast').has('voice_spec')) {
      const legacyRows = this.db.prepare("SELECT project_id, cast_id, voice_spec FROM ai_project_cast WHERE voice_spec IS NOT NULL AND TRIM(voice_spec) <> '' AND (voice_json IS NULL OR voice_json = '')").all() as { project_id: number; cast_id: string; voice_spec: string }[]
      const setVoice = this.db.prepare('UPDATE ai_project_cast SET voice_json = ? WHERE project_id = ? AND cast_id = ?')
      for (const row of legacyRows) {
        const voice = legacyCastVoice(row.voice_spec)
        if (voice) setVoice.run(JSON.stringify(voice), row.project_id, row.cast_id)
      }
    }
    if (!tableCols('ai_project_cast').has('refs_json')) this.db.exec("ALTER TABLE ai_project_cast ADD COLUMN refs_json TEXT NOT NULL DEFAULT '[]'")
    if (!tableCols('ai_project_cast').has('voice_rel')) this.db.exec('ALTER TABLE ai_project_cast ADD COLUMN voice_rel TEXT')
    if (!tableCols('ai_project_cast').has('scene_node_id')) this.db.exec('ALTER TABLE ai_project_cast ADD COLUMN scene_node_id INTEGER')
    if (tableCols('ai_project_cast').has('reference_asset_id')) { try { this.db.exec('ALTER TABLE ai_project_cast DROP COLUMN reference_asset_id') } catch {} }
    const resultCols = tableCols('ai_shot_results')
    for (const [name, def] of [
      ['adopted', 'INTEGER NOT NULL DEFAULT 0'],
      ['rejected', 'INTEGER NOT NULL DEFAULT 0'],
      ['prompt_hash', "TEXT NOT NULL DEFAULT ''"],
      ['duration_ms', 'INTEGER'],
      ['batch_id', "TEXT NOT NULL DEFAULT ''"]
    ]) {
      if (!resultCols.has(name)) this.db.exec(`ALTER TABLE ai_shot_results ADD COLUMN ${name} ${def}`)
    }
    if (!tableCols('ai_shot_audio_tracks').has('name')) this.db.exec("ALTER TABLE ai_shot_audio_tracks ADD COLUMN name TEXT NOT NULL DEFAULT ''")
    if (!tableCols('ai_shot_audio_tracks').has('cast_ids')) this.db.exec("ALTER TABLE ai_shot_audio_tracks ADD COLUMN cast_ids TEXT NOT NULL DEFAULT '[]'")
    const goalCols = tableCols('ai_agent_goals')
    for (const [name, def] of [
      ['limit_ms', 'INTEGER NOT NULL DEFAULT 0'],
      ['token_budget', 'INTEGER NOT NULL DEFAULT 0'],
      ['used_tokens', 'INTEGER NOT NULL DEFAULT 0'],
      ['stop_reason', 'TEXT'],
      ['budget_started_at', "TEXT NOT NULL DEFAULT ''"]
    ]) {
      if (!goalCols.has(name)) this.db.exec(`ALTER TABLE ai_agent_goals ADD COLUMN ${name} ${def}`)
    }
    this.db.exec("UPDATE ai_agent_goals SET budget_started_at = created_at WHERE budget_started_at = ''")
    const legacyProjects = this.db.prepare("SELECT DISTINCT project_id FROM ai_agent_turns WHERE session_id = ''").all() as { project_id: number }[]
    const now = new Date().toISOString()
    for (const { project_id } of legacyProjects) {
      const sessionId = `legacy-${project_id}`
      this.db.prepare('INSERT OR IGNORE INTO ai_agent_sessions(id, project_id, title, created_at, updated_at) VALUES(?,?,?,?,?)').run(sessionId, project_id, '历史会话', now, now)
      this.db.prepare("UPDATE ai_agent_turns SET session_id = ? WHERE project_id = ? AND session_id = ''").run(sessionId, project_id)
      this.db.prepare("UPDATE ai_agent_summaries SET session_id = ? WHERE project_id = ? AND session_id = ''").run(sessionId, project_id)
    }
    this.db.exec("UPDATE ai_projects SET project_type = 'short-drama' WHERE project_type IS NULL OR project_type = ''")
    this.db.exec(`UPDATE ai_projects SET resolution = CASE
      WHEN UPPER(resolution) IN ('1080P', '4K', '1.5M', '2M') THEN '1080P'
      WHEN UPPER(resolution) IN ('720P', '0.5M', '0.75M', '1M') THEN '720P'
      ELSE resolution END
      WHERE resolution IS NOT NULL AND resolution NOT IN ('720P', '1080P')`)
    this.db.exec("UPDATE ai_projects SET resolution = '720P' WHERE resolution IS NULL OR resolution = ''")
    const sceneProjects = this.db.prepare("SELECT DISTINCT project_id FROM ai_outline_nodes WHERE kind = 'scene'").all() as { project_id: number }[]
    for (const row of sceneProjects) this.syncSceneCast(row.project_id)
    for (const table of ['ai_project_role_voices', 'ai_project_speaker_voices', 'ai_project_voice_bindings', 'scenes', 'smart_sets']) {
      this.db.exec(`DROP TABLE IF EXISTS ${table}`)
    }
    const dropColumn = (table: string, column: string) => {
      if (!tableCols(table).has(column)) return
      try { this.db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`) } catch {}
    }
    for (const column of ['ai_summary', 'ai_summary_locked', 'ai_summary_model', 'ai_summary_at', 'lock_structure', 'lock_metadata', 'note']) dropColumn('assets', column)
    for (const table of ['asset_tags', 'tags', 'tag_groups']) this.db.exec(`DROP TABLE IF EXISTS ${table}`)
    for (const column of ['duration_ms', 'container', 'codec', 'fps', 'bitrate_kbps', 'color_space', 'audio_channels', 'audio_sample_rate']) dropColumn('assets', column)
    dropColumn('ai_project_assets', 'duration_ms')
    for (const column of ['source_shot_id', 'shot_idx', 'scene_id', 'scene_idx', 'start_ms', 'end_ms', 'source_frame_rel', 'audio_cues_json', 'asset_kind', 'has_spec', 'locked']) dropColumn('ai_outline_shots', column)
    dropColumn('ai_outline_nodes', 'source_shot_id')
    dropColumn('assets', 'cast_json')
    dropColumn('ai_project_cast', 'speaker')
    dropColumn('ai_project_cast', 'voice_spec')
    dropColumn('ai_agent_sessions', 'image_model_id')
    dropColumn('ai_agent_sessions', 'model_id')
    dropColumn('ai_agent_sessions', 'route_locks')
    dropColumn('assets', 'lock_audio')
    dropColumn('analysis_runs', 'quality')
    try {
      const projects = this.db.prepare('SELECT id FROM ai_projects').all() as { id: number }[]
      for (const project of projects) fs.rmSync(path.join(this.root, 'ai-projects', String(project.id), 'voices'), { recursive: true, force: true })
    } catch {}
    this.db.exec("UPDATE ai_outline_nodes SET source_kind = 'planned' WHERE source_kind IN ('asset', 'analysis-shot', 'scene')")
    this.db.exec('DROP TABLE IF EXISTS asset_audio_tracks')
    this.db.exec(`
      UPDATE ai_outline_nodes SET source_asset_id = NULL WHERE source_asset_id IN (SELECT id FROM assets WHERE kind = 'video');
      UPDATE ai_outline_shots SET source_asset_id = NULL WHERE source_asset_id IN (SELECT id FROM assets WHERE kind = 'video');
      UPDATE assets SET parent_asset_id = NULL WHERE parent_asset_id IN (SELECT id FROM assets WHERE kind = 'video');
      DELETE FROM analysis_runs WHERE asset_id IN (SELECT id FROM assets WHERE kind = 'video');
      DELETE FROM ai_project_assets WHERE kind = 'video' OR asset_id IN (SELECT id FROM assets WHERE kind = 'video');
      DELETE FROM assets WHERE kind = 'video'
    `)
    const alwaysApprovals = this.db.prepare("SELECT tool, created_at FROM tool_approvals WHERE scope = 'always' AND project_id <> 0").all() as { tool: string; created_at: string }[]
    for (const row of alwaysApprovals) {
      this.db.prepare("INSERT INTO tool_approvals(project_id, tool, scope, created_at) VALUES(0, ?, 'always', ?) ON CONFLICT(project_id, tool) DO UPDATE SET scope = 'always', created_at = excluded.created_at")
        .run(row.tool, row.created_at)
    }
    this.db.exec("DELETE FROM tool_approvals WHERE scope = 'always' AND project_id <> 0")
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

  private normalizeSceneLibrary(): void {
    if (this.getMeta('scene_title_version') === '1') return
    const rows = this.db.prepare('SELECT id, title, parent_asset_id FROM assets WHERE kind = ? ORDER BY id').all('image') as { id: number; title: string | null; parent_asset_id: number | null }[]
    const rootByTitle = new Map<string, number>()
    for (const row of rows) {
      if (row.parent_asset_id != null || !row.title) continue
      const normalized = normalizeSceneTitle(row.title)
      if (normalized === row.title.trim() && !rootByTitle.has(normalized)) rootByTitle.set(normalized, row.id)
    }
    this.db.exec('BEGIN')
    try {
      for (const row of rows) {
        if (!row.title) continue
        const normalized = normalizeSceneTitle(row.title)
        if (row.parent_asset_id == null && normalized !== row.title.trim()) {
          const rootId = rootByTitle.get(normalized)
          if (rootId && rootId !== row.id) {
            this.db.prepare('UPDATE assets SET parent_asset_id = ? WHERE parent_asset_id = ?').run(rootId, row.id)
            this.db.prepare('UPDATE assets SET parent_asset_id = ?, title = ? WHERE id = ?').run(rootId, normalized, row.id)
          } else {
            this.db.prepare('UPDATE assets SET title = ? WHERE id = ?').run(normalized, row.id)
            rootByTitle.set(normalized, row.id)
          }
        } else if (normalized !== row.title.trim()) {
          this.db.prepare('UPDATE assets SET title = ? WHERE id = ?').run(normalized, row.id)
        }
      }
      this.setMeta('scene_title_version', '1')
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  filters(): FilterOption[] {
    return TECH_FILTERS.map(item => ({ ...item, values: [...item.values] }))
  }

  listAssetIds(kind: Kind): number[] {
    const rows = this.db.prepare('SELECT id FROM assets WHERE kind = ? AND parent_asset_id IS NULL ORDER BY id').all(kind) as { id: number }[]
    return rows.map(row => row.id)
  }

  count(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM assets WHERE parent_asset_id IS NULL').get() as { n: number }
    return row.n
  }

  findBySha(sha: string): { id: number } | undefined {
    return this.db.prepare('SELECT id FROM assets WHERE sha256 = ?').get(sha) as { id: number } | undefined
  }

  saveGeneratedImage(data: Buffer, ext: string, parentAssetId: number | null, title: string): { id: number; relPath: string } {
    const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png'
    const sha = crypto.createHash('sha256').update(data).digest('hex')
    const dir = path.join(this.root, 'assets', sha.slice(0, 2))
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(dir, sha + '.' + safeExt)
    fs.writeFileSync(target, data)
    const rel = path.relative(this.root, target).split(path.sep).join('/')
    let width: number | null = null
    let height: number | null = null
    try {
      const img = nativeImage.createFromPath(target)
      if (!img.isEmpty()) { const size = img.getSize(); width = size.width; height = size.height }
    } catch {}
    const thumbDir = path.join(this.root, 'thumbs', sha.slice(0, 2))
    try {
      const img = nativeImage.createFromPath(target)
      if (!img.isEmpty()) {
        fs.mkdirSync(thumbDir, { recursive: true })
        fs.writeFileSync(path.join(thumbDir, sha + '.jpg'), img.resize({ width: 512, quality: 'good' }).toJPEG(82))
      }
    } catch {}
    const id = this.insertAsset({
      sha256: sha, relPath: rel, originalName: title + '.' + safeExt, kind: 'image',
      mime: safeExt === 'jpg' || safeExt === 'jpeg' ? 'image/jpeg' : 'image/' + safeExt,
      bytes: data.length, width, height, resolution: resolutionLabel(width, height),
      aspectRatio: guessAspect(width, height), title, parentAssetId
    })
    return { id, relPath: rel }
  }

  insertAsset(a: {
    sha256: string; relPath: string; originalName: string; kind: Kind; mime: string
    bytes: number; width: number | null; height: number | null; resolution: string | null
    aspectRatio: string | null
    title: string | null; description?: string | null; traits?: TraitItem[]; parentAssetId?: number | null
  }): number {
    let title = a.title
    let parentAssetId = a.parentAssetId ?? null
    if (a.kind === 'image' && title) {
      const normalized = normalizeSceneTitle(title)
      if (normalized !== title.trim() && parentAssetId == null) {
        const root = this.db.prepare("SELECT id FROM assets WHERE kind = 'image' AND parent_asset_id IS NULL AND title = ? ORDER BY id LIMIT 1").get(normalized) as { id: number } | undefined
        if (root) parentAssetId = root.id
      }
      title = normalized
    }
    const res = this.db.prepare(`
      INSERT INTO assets(sha256, rel_path, original_name, kind, mime, bytes, width, height,
        resolution, aspect_ratio, title, description, traits_json, imported_at, parent_asset_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      a.sha256, a.relPath, a.originalName, a.kind, a.mime, a.bytes, a.width, a.height,
      a.resolution, a.aspectRatio, title, cleanDescription(a.description || '') || null, JSON.stringify(cleanTraits(a.traits || [])), new Date().toISOString(), parentAssetId
    )
    return Number(res.lastInsertRowid)
  }

  private buildWhere(req: QueryReq): { sql: string; params: (string | number)[] } {
    const clauses: string[] = []
    const params: (string | number)[] = []
    clauses.push('a.parent_asset_id IS NULL')
    const kind = KIND_BY_TAB[req.type as TypeTab]
    if (kind) { clauses.push('a.kind = ?'); params.push(kind) }
    if (req.keyword && req.keyword.trim()) {
      const k = '%' + req.keyword.trim() + '%'
      clauses.push('(a.original_name LIKE ? OR a.title LIKE ? OR a.description LIKE ? OR a.traits_json LIKE ?)')
      params.push(k, k, k, k)
    }
    for (const f of req.filters) {
      const col = TECH_COLUMNS[f.key]
      if (!col) continue
      clauses.push(`a.${col} = ?`)
      params.push(f.value)
    }
    return { sql: clauses.length ? 'WHERE ' + clauses.join(' AND ') : '', params }
  }

  query(req: QueryReq): QueryRes {
    const { sql: where, params } = this.buildWhere(req)
    const totalRow = this.db.prepare(`SELECT COUNT(*) AS n FROM assets a ${where}`).get(...params) as { n: number }
    const offset = Math.max(0, (req.page - 1) * req.pageSize)
    const rows = this.db.prepare(`
      SELECT a.id, a.kind, a.original_name, a.title, a.description, a.traits_json, a.rel_path, a.resolution,
             a.bytes, a.imported_at,
             (SELECT r.status FROM analysis_runs r WHERE r.asset_id = a.id ORDER BY r.id DESC LIMIT 1) AS analysis_status
      FROM assets a ${where}
      ORDER BY a.imported_at DESC, a.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, req.pageSize, offset) as any[]

    const items: AssetItem[] = rows.map(r => ({
      id: r.id,
      kind: r.kind,
      name: r.original_name || '',
      title: r.title,
      description: r.description || null,
      traits: parseTraits(r.traits_json),
      relPath: r.rel_path,
      url: null,
      thumbUrl: null,
      coverUrl: null,
      resolution: r.resolution,
      bytes: r.bytes,
      importedAt: r.imported_at || null,
      analysisStatus: r.analysis_status || null
    })) as AssetItem[]

    return { total: totalRow.n, items }
  }

  detail(id: number): AssetDetail | null {
    const r = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any
    if (!r) return null
    const runRow = this.db.prepare('SELECT id, status FROM analysis_runs WHERE asset_id = ? ORDER BY id DESC LIMIT 1').get(id) as
      { id: number; status: string } | undefined
    return {
      id: r.id,
      kind: r.kind,
      name: r.original_name || '',
      title: r.title,
      description: r.description || null,
      traits: parseTraits(r.traits_json),
      relPath: r.rel_path,
      url: null,
      thumbUrl: null,
      coverUrl: null,
      resolution: r.resolution,
      bytes: r.bytes,
      aspectRatio: r.aspect_ratio,
      importedAt: r.imported_at,
      text: null,
      descriptionLocked: !!r.description_locked,
      traitsLocked: !!r.traits_locked,
      coverLocked: !!r.cover_locked,
      hasCover: !!r.cover_rel && fs.existsSync(path.join(this.root, r.cover_rel)),
      parentId: r.parent_asset_id ?? null,
      variants: this.variants(id),
      analysisStatus: (runRow?.status as AnalysisStatus | undefined) || null
    }
  }

  setAssetCover(id: number, rel: string | null): boolean {
    const row = this.db.prepare('SELECT cover_locked FROM assets WHERE id = ?').get(id) as { cover_locked: number } | undefined
    if (!row) return false
    if (row.cover_locked) throw new Error('封面已锁定，请先解锁')
    return this.db.prepare('UPDATE assets SET cover_rel = ? WHERE id = ?').run(rel, id).changes > 0
  }

  assetCoverRel(id: number): string | null {
    const row = this.db.prepare('SELECT cover_rel FROM assets WHERE id = ?').get(id) as { cover_rel: string | null } | undefined
    return row?.cover_rel || null
  }

  setAssetTitle(id: number, title: string): { id: number; title: string } | null {
    const row = this.db.prepare('SELECT title, original_name FROM assets WHERE id = ?').get(id) as { title: string | null; original_name: string | null } | undefined
    if (!row) return null
    const next = title.trim()
    if (!next) throw new Error('名称不能为空')
    this.db.prepare('UPDATE assets SET title = ? WHERE id = ?').run(next, id)
    this.db.prepare("UPDATE ai_project_assets SET asset_name = ?, title = CASE WHEN title_override IS NULL OR title_override = '' THEN ? ELSE title END WHERE asset_id = ?").run(next, next, id)
    const prevTitle = row.title || ''
    const prevName = row.original_name || ''
    const syncShot = this.db.prepare('UPDATE ai_outline_shots SET asset_name = ? WHERE source_asset_id = ? AND asset_name = ?')
    if (prevTitle) syncShot.run(next, id, prevTitle)
    if (prevName && prevName !== prevTitle) syncShot.run(next, id, prevName)
    return { id, title: next }
  }

  updateAsset(id: number, patch: { name?: string; description?: string | null; descriptionLocked?: boolean; traitsLocked?: boolean; coverLocked?: boolean; traits?: TraitItem[] }): AssetDetail | null {
    const row = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any
    if (!row) return null
    if (patch.name !== undefined) this.setAssetTitle(id, patch.name)
    const nextLocked = patch.descriptionLocked !== undefined ? patch.descriptionLocked : !!row.description_locked
    if (patch.description !== undefined) {
      if (row.description_locked && patch.descriptionLocked !== false) throw new Error('描述已锁定，请先解锁')
      this.db.prepare('UPDATE assets SET description = ? WHERE id = ?').run(cleanDescription(patch.description) || null, id)
    }
    if (patch.descriptionLocked !== undefined) {
      this.db.prepare('UPDATE assets SET description_locked = ? WHERE id = ?').run(nextLocked ? 1 : 0, id)
    }
    const nextTraitsLocked = patch.traitsLocked !== undefined ? patch.traitsLocked : !!row.traits_locked
    if (patch.traits !== undefined) {
      if (row.traits_locked && patch.traitsLocked !== false) throw new Error('特征已锁定，请先解锁')
      this.db.prepare('UPDATE assets SET traits_json = ? WHERE id = ?').run(JSON.stringify(cleanTraits(patch.traits)), id)
    }
    if (patch.traitsLocked !== undefined) {
      this.db.prepare('UPDATE assets SET traits_locked = ? WHERE id = ?').run(nextTraitsLocked ? 1 : 0, id)
    }
    if (patch.coverLocked !== undefined) {
      if (row.kind !== 'text') throw new Error('只有剧本可以锁定封面')
      this.db.prepare('UPDATE assets SET cover_locked = ? WHERE id = ?').run(patch.coverLocked ? 1 : 0, id)
    }
    return this.detail(id)
  }

  setAssetScript(id: number, text: string): { text: string; bytes: number; relPath: string; sha256: string } {
    const row = this.db.prepare('SELECT id, kind, sha256, rel_path, original_name FROM assets WHERE id = ?').get(id) as any
    if (!row) throw new Error('素材不存在')
    if (row.kind !== 'text') throw new Error('只有剧本可以编辑正文')
    const buffer = Buffer.from(text, 'utf8')
    const sha = crypto.createHash('sha256').update(buffer).digest('hex')
    if (sha === row.sha256 && row.rel_path) {
      const abs = path.resolve(this.root, row.rel_path)
      if (abs.startsWith(path.resolve(this.root) + path.sep) && fs.existsSync(abs)) {
        return { text, bytes: buffer.length, relPath: row.rel_path, sha256: sha }
      }
    }
    const duplicate = this.db.prepare('SELECT id, title, original_name FROM assets WHERE sha256 = ? AND id <> ?').get(sha, id) as any
    if (duplicate) {
      const label = duplicate.title || duplicate.original_name || `剧本 ${duplicate.id}`
      throw new Error(`正文与已有剧本「${label}」相同`)
    }
    const root = path.resolve(this.root)
    const rawExt = path.extname(String(row.rel_path || row.original_name || '')).toLowerCase()
    const ext = rawExt === '.md' ? '.md' : '.txt'
    const relPath = `assets/${sha.slice(0, 2)}/${sha}${ext}`
    const abs = path.join(root, relPath)
    const existed = fs.existsSync(abs)
    if (!existed) writeFileAtomic(abs, buffer)
    try {
      this.db.prepare('UPDATE assets SET sha256 = ?, rel_path = ?, bytes = ? WHERE id = ?').run(sha, relPath, buffer.length, id)
    } catch (error) {
      if (!existed) { try { fs.rmSync(abs, { force: true }) } catch {} }
      throw error
    }
    const oldAbs = path.resolve(root, String(row.rel_path || ''))
    if (row.rel_path && oldAbs.startsWith(root + path.sep) && oldAbs !== abs) {
      try { fs.rmSync(oldAbs, { force: true }); fs.rmdirSync(path.dirname(oldAbs)) } catch {}
    }
    if (row.sha256 && row.sha256 !== sha) {
      fs.rmSync(path.join(root, 'analysis', row.sha256), { recursive: true, force: true })
    }
    return { text, bytes: buffer.length, relPath, sha256: sha }
  }

  setAssetDescription(id: number, text: string | null): void {
    this.db.prepare('UPDATE assets SET description = ? WHERE id = ? AND (description_locked IS NULL OR description_locked = 0)')
      .run(cleanDescription(text) || null, id)
  }

  setAssetTraits(id: number, traits: TraitItem[]): void {
    this.db.prepare('UPDATE assets SET traits_json = ? WHERE id = ? AND (traits_locked IS NULL OR traits_locked = 0)').run(JSON.stringify(cleanTraits(traits)), id)
  }

  setAssetDescriptionLocked(id: number, locked: boolean): void {
    this.db.prepare('UPDATE assets SET description_locked = ? WHERE id = ?').run(locked ? 1 : 0, id)
  }

  assetRow(id: number): { id: number; kind: Kind; sha256: string; relPath: string } | null {
    const r = this.db.prepare('SELECT id, kind, sha256, rel_path FROM assets WHERE id = ?').get(id) as any
    return r ? { id: r.id, kind: r.kind, sha256: r.sha256, relPath: r.rel_path } : null
  }

  createRun(assetId: number, opts: { engine?: string | null; engineVersion?: string | null; model?: string | null; quant?: string | null } = {}): number {
    const res = this.db.prepare(`
      INSERT INTO analysis_runs(asset_id, status, stage, engine, engine_version, model, quant, schema_ver, prompt_ver, progress, started_at)
      VALUES(?, 'running', '准备', ?, ?, ?, ?, 2, 1, 0, ?)
    `).run(assetId, opts.engine || null, opts.engineVersion || null, opts.model || null, opts.quant || null, new Date().toISOString())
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
      schemaVer: r.schema_ver || 2,
      promptVer: r.prompt_ver || 1,
      progress: Number(r.progress || 0),
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      error: r.error
    }
  }

  replaceAssetImage(id: number, p: { sha256: string; relPath: string; originalName: string; mime: string; bytes: number; width: number | null; height: number | null; resolution: string | null; aspectRatio: string | null }): { sha256: string; relPath: string } | null {
    const row = this.db.prepare('SELECT sha256, rel_path, kind FROM assets WHERE id = ?').get(id) as { sha256: string; rel_path: string; kind: string } | undefined
    if (!row || row.kind !== 'image') return null
    this.db.exec('BEGIN')
    try {
      this.deleteAnalysis(id)
      this.db.prepare('UPDATE assets SET sha256=?, rel_path=?, original_name=?, mime=?, bytes=?, width=?, height=?, resolution=?, aspect_ratio=?, description = CASE WHEN description_locked = 1 THEN description ELSE NULL END WHERE id=?')
        .run(p.sha256, p.relPath, p.originalName, p.mime, p.bytes, p.width, p.height, p.resolution, p.aspectRatio, id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return { sha256: row.sha256, relPath: row.rel_path }
  }

  assetAbsPath(id: number): string | null {
    const row = this.db.prepare('SELECT rel_path FROM assets WHERE id = ?').get(id) as { rel_path: string } | undefined
    return row ? path.join(this.root, row.rel_path) : null
  }

  variants(id: number): AssetVariant[] {
    const rows = this.db.prepare(`SELECT id, original_name, title, imported_at FROM assets WHERE parent_asset_id = ? ORDER BY imported_at DESC, id DESC`).all(id) as any[]
    return rows.map(r => ({ id: r.id, name: r.original_name || '', title: r.title || null, url: null, thumbUrl: null, importedAt: r.imported_at }))
  }

  deleteAsset(id: number): { sha256: string; relPath: string }[] | null {
    if (!this.db.prepare('SELECT 1 FROM assets WHERE id = ?').get(id)) return null
    const ids: number[] = []
    const walk = (assetId: number) => {
      ids.push(assetId)
      const children = this.db.prepare('SELECT id FROM assets WHERE parent_asset_id = ?').all(assetId) as { id: number }[]
      for (const child of children) walk(child.id)
    }
    walk(id)
    const rows = ids.map(assetId => {
      const row = this.db.prepare('SELECT sha256, rel_path FROM assets WHERE id = ?').get(assetId) as { sha256: string; rel_path: string }
      return { sha256: row.sha256, relPath: row.rel_path }
    })
    this.db.exec('BEGIN')
    try {
      for (const assetId of ids) {
        this.deleteAnalysis(assetId)
        this.db.prepare('DELETE FROM assets WHERE id = ?').run(assetId)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return rows
  }

  deleteAnalysis(assetId: number): void {
    this.db.prepare('DELETE FROM analysis_runs WHERE asset_id = ?').run(assetId)
    this.db.prepare('UPDATE assets SET description = NULL WHERE id = ? AND (description_locked IS NULL OR description_locked = 0)').run(assetId)
  }

  aiSourceCandidates(limit = 300): AiSourceAsset[] {
    const cap = Math.max(1, Math.min(500, Number(limit) || 300))
    const rows = this.db.prepare(`
      SELECT a.id, a.kind, a.original_name, a.title, a.rel_path, a.sha256, a.width, a.height,
             a.resolution,
             (SELECT r.status FROM analysis_runs r WHERE r.asset_id = a.id ORDER BY r.id DESC LIMIT 1) AS analysis_status
      FROM assets a
      WHERE a.kind IN ('image', 'text')
      ORDER BY a.imported_at DESC, a.id DESC
      LIMIT ?
    `).all(cap) as any[]
    return rows.map(r => ({
      id: r.id,
      kind: r.kind,
      name: r.original_name || '',
      title: r.title,
      relPath: r.rel_path,
      sha256: r.sha256 || '',
      url: null,
      thumbUrl: null,
      width: r.width,
      height: r.height,
      resolution: r.resolution,
      analysisStatus: r.analysis_status || null
    }))
  }

  private aiProjectSummary(row: any): AiProjectSummary {
    const assetCount = (this.db.prepare('SELECT COUNT(*) AS n FROM ai_project_assets WHERE project_id = ?').get(row.id) as { n: number }).n
    const shotCount = (this.db.prepare('SELECT COUNT(*) AS n FROM ai_outline_shots WHERE project_id = ?').get(row.id) as { n: number }).n
    return {
      id: row.id,
      name: row.name,
      projectType: aiProjectTypeInfo(row.project_type).key,
      targetModel: row.target_model || DEFAULT_AI_TARGET_MODEL,
      aspectRatio: row.aspect_ratio || null,
      resolution: row.resolution ? normalizeAiResolution(row.resolution) : null,
      note: row.note || null,
      chatModelId: row.chat_model_id || '',
      imageRouteId: row.image_route_id || null,
      videoRouteId: row.video_route_id || null,
      audioRouteId: row.audio_route_id || null,
      videoPromptProfile: row.video_prompt_profile === 'freevideo-h3' || row.video_prompt_profile === 'generic' ? row.video_prompt_profile : '',
      videoAudioMode: row.video_audio_mode === 'native' ? 'native' : '',
      script: null,
      seriesId: row.series_id ?? null,
      episodeNo: row.episode_no ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      assetCount,
      shotCount
    }
  }

  getAiProject(id: number): AiProjectSummary | null {
    const row = this.db.prepare('SELECT * FROM ai_projects WHERE id = ?').get(id) as any
    return row ? this.aiProjectSummary(row) : null
  }

  listAiProjects(): AiProjectSummary[] {
    const rows = this.db.prepare('SELECT * FROM ai_projects ORDER BY updated_at DESC, id DESC').all() as any[]
    return rows.map(r => this.aiProjectSummary(r))
  }

  createAiProject(input: AiProjectCreateInput): number {
    const ids = [...new Set((Array.isArray(input.assetIds) ? input.assetIds : []).filter(id => Number.isFinite(id)))]
    const rows = ids.length ? this.db.prepare(`
      SELECT id, kind, original_name, title, width, height, resolution
      FROM assets WHERE id IN (${ids.map(() => '?').join(',')}) AND kind IN ('image', 'text')
    `).all(...ids) as any[] : []
    const byId = new Map<number, any>(rows.map(r => [r.id, r]))
    const ordered = ids.map(id => byId.get(id)).filter(Boolean)
    const firstImage = ordered.find((asset: any) => asset.kind === 'image') || null
    const base = firstImage ? (firstImage.title || firstImage.original_name || 'AI 项目').replace(/\.[^.]+$/, '').trim() : 'AI 项目'
    const name = (input.name || '').trim() || (firstImage ? `${base} · AI 项目` : '未命名 AI 项目')
    const projectType = AI_PROJECT_TYPE_KEYS.has(input.projectType || '') ? input.projectType! : DEFAULT_AI_PROJECT_TYPE
    const target = AI_PROJECT_TARGETS.has(input.targetModel || '') ? input.targetModel! : DEFAULT_AI_TARGET_MODEL
    const aspect = firstImage ? ratioOf(firstImage.width, firstImage.height) : '16:9'
    const now = new Date().toISOString()
    let projectId = 0
    this.db.exec('BEGIN')
    try {
      const res = this.db.prepare(`
        INSERT INTO ai_projects(name, project_type, target_model, aspect_ratio, resolution, note, created_at, updated_at)
        VALUES(?,?,?,?,?,NULL,?,?)
      `).run(name, projectType, target, aspect, firstImage?.resolution ? normalizeAiResolution(firstImage.resolution) : '720P', now, now)
      projectId = Number(res.lastInsertRowid)
      if (ordered.length) {
        const add = this.db.prepare("INSERT INTO ai_project_assets(project_id, asset_id, role, sort, note, source_rel_path) VALUES(?,?,'source',?,NULL,(SELECT rel_path FROM assets WHERE assets.id = ?))")
        ordered.forEach((asset: any, index: number) => add.run(projectId, asset.id, index, asset.id))
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.fillProjectAssetMeta(projectId)
    this.ensureProjectOutline(projectId)
    this.snapshotProjectMedia(projectId)
    const seriesId = Number(input.seriesId) || 0
    let assignedSeriesId = 0
    if (seriesId) {
      this.series.assign(projectId, seriesId, input.episodeNo ?? null)
      assignedSeriesId = seriesId
    } else {
      const matched = this.series.list().find(item => item.name === name)
      const target = matched || this.series.create(name)
      this.series.assign(projectId, target.id, matched ? null : 1)
      assignedSeriesId = target.id
    }
    if (assignedSeriesId) this.series.applyCast(projectId, assignedSeriesId)
    return projectId
  }

  addAiProjectAssets(id: number, assetIds: number[]): AiProjectBundle | null {
    const project = this.db.prepare('SELECT id, aspect_ratio, resolution FROM ai_projects WHERE id = ?').get(id) as any
    if (!project) return null
    const ids = [...new Set((Array.isArray(assetIds) ? assetIds : []).filter(value => Number.isFinite(value)))]
    if (!ids.length) return this.getAiProjectBundle(id)
    const rows = this.db.prepare(`
      SELECT id, kind, width, height, resolution
      FROM assets WHERE id IN (${ids.map(() => '?').join(',')}) AND kind IN ('image', 'text')
    `).all(...ids) as any[]
    if (!rows.length) throw new Error('只支持图片或文本素材')
    const byId = new Map<number, any>(rows.map(row => [row.id, row]))
    const ordered = ids.map(assetId => byId.get(assetId)).filter(Boolean)
    const maxRow = this.db.prepare('SELECT COALESCE(MAX(sort), -1) AS maxSort FROM ai_project_assets WHERE project_id = ?').get(id) as { maxSort: number }
    this.db.exec('BEGIN')
    try {
      const add = this.db.prepare("INSERT OR IGNORE INTO ai_project_assets(project_id, asset_id, role, sort, note, source_rel_path) VALUES(?,?,'source',?,NULL,(SELECT rel_path FROM assets WHERE assets.id = ?))")
      let sort = Number(maxRow?.maxSort ?? -1) + 1
      for (const asset of ordered) add.run(id, asset.id, sort++, asset.id)
      const image = ordered.find((asset: any) => asset.kind === 'image')
      if (!project.aspect_ratio && image) {
        this.db.prepare('UPDATE ai_projects SET aspect_ratio = COALESCE(aspect_ratio, ?), resolution = COALESCE(resolution, ?) WHERE id = ?')
          .run(ratioOf(image.width, image.height), image.resolution ? normalizeAiResolution(image.resolution) : null, id)
      }
      this.db.prepare('UPDATE ai_projects SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.fillProjectAssetMeta(id)
    this.appendAssetShots(id, ordered.map((asset: any) => asset.id))
    this.snapshotProjectMedia(id)
    return this.getAiProjectBundle(id)
  }

  getAiProjectBundle(id: number): AiProjectBundle | null {
    const project = this.getAiProject(id)
    if (!project) return null
    const rows = this.db.prepare(`
      SELECT pa.id, pa.project_id, pa.asset_id, pa.role, pa.sort, pa.asset_name, pa.title, pa.title_override, pa.kind, pa.sha256, pa.source_rel_path
      FROM ai_project_assets pa WHERE pa.project_id = ? ORDER BY pa.sort, pa.id
    `).all(id) as any[]
    const assets: AiProjectAsset[] = rows.map(row => ({
      id: row.id,
      projectId: row.project_id,
      assetId: row.asset_id,
      role: row.role === 'reference' ? 'reference' : 'source',
      sort: row.sort,
      kind: (row.kind || 'image') as Kind,
      name: row.asset_name || '',
      title: row.title_override || row.title || null,
      relPath: '',
      sourceRelPath: row.source_rel_path || null,
      sha256: row.sha256 || null,
      url: null,
      thumbUrl: null
    }))
    return { project, assets }
  }

  private fillProjectAssetMeta(projectId?: number): void {
    const scope = projectId == null ? '' : ` AND project_id = ${Number(projectId)}`
    this.db.exec(`UPDATE ai_project_assets SET
      asset_name = COALESCE(asset_name, (SELECT COALESCE(title, original_name) FROM assets WHERE assets.id = ai_project_assets.asset_id)),
      title = COALESCE(title, (SELECT title FROM assets WHERE assets.id = ai_project_assets.asset_id)),
      kind = COALESCE(kind, (SELECT kind FROM assets WHERE assets.id = ai_project_assets.asset_id)),
      sha256 = COALESCE(sha256, (SELECT sha256 FROM assets WHERE assets.id = ai_project_assets.asset_id)),
      source_rel_path = COALESCE(source_rel_path, (SELECT rel_path FROM assets WHERE assets.id = ai_project_assets.asset_id))
      WHERE (asset_name IS NULL OR title IS NULL OR kind IS NULL)${scope}`)
  }

  private appendAssetShots(projectId: number, assetIds: number[]): void {
    const nodes = this.db.prepare('SELECT id, kind, parent_id, sort FROM ai_outline_nodes WHERE project_id = ?').all(projectId) as any[]
    if (!nodes.length) return
    const episode = nodes.find(node => node.kind === 'episode') || null
    const now = new Date().toISOString()
    const nodeIns = this.db.prepare('INSERT INTO ai_outline_nodes(project_id, parent_id, kind, sort, title, synopsis, source_asset_id, source_kind, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    const shotIns = this.db.prepare(`INSERT INTO ai_outline_shots(outline_id, project_id, source_asset_id, title, duration_ms, description, asset_name, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`)
    let scene = nodes.filter(node => node.kind === 'scene' && node.parent_id === (episode?.id ?? null)).sort((a, b) => a.sort - b.sort).pop() || null
    let sort = nodes.filter(node => node.kind === 'shot' && node.parent_id === (scene?.id ?? null)).reduce((max, node) => Math.max(max, Number(node.sort) || 0), -1) + 1
    for (const assetId of assetIds) {
      if (this.db.prepare('SELECT 1 FROM ai_outline_shots WHERE project_id = ? AND source_asset_id = ? LIMIT 1').get(projectId, assetId)) continue
      const asset = this.db.prepare('SELECT kind, title, original_name FROM assets WHERE id = ?').get(assetId) as any
      if (!asset || asset.kind !== 'image') continue
      if (!scene) {
        const sceneId = Number(nodeIns.run(projectId, episode?.id ?? null, 'scene', 0, '场 1', '', null, 'asset', now, now).lastInsertRowid)
        scene = { id: sceneId }
        sort = 0
      }
      const label = asset.title || asset.original_name || '图片镜头'
      const outlineId = Number(nodeIns.run(projectId, scene.id, 'shot', sort++, '', '', assetId, 'image', now, now).lastInsertRowid)
      shotIns.run(outlineId, projectId, assetId, '', 0, null, label, now, now)
    }
    this.syncSceneCast(projectId)
  }

  private snapshotProjectMedia(projectId: number): void {
    const rows = this.db.prepare('SELECT outline_id, source_asset_id, first_rel FROM ai_outline_shots WHERE project_id = ? AND first_rel IS NULL AND source_asset_id IS NOT NULL').all(projectId) as any[]
    const upd = this.db.prepare('UPDATE ai_outline_shots SET first_rel = ?, updated_at = ? WHERE outline_id = ?')
    for (const row of rows) {
      const asset = this.db.prepare('SELECT kind, rel_path FROM assets WHERE id = ?').get(row.source_asset_id) as { kind: string; rel_path: string } | undefined
      if (!asset || asset.kind !== 'image') continue
      const src = path.join(this.root, asset.rel_path)
      if (!fs.existsSync(src)) continue
      const ext = (path.extname(asset.rel_path) || '.jpg').toLowerCase()
      const rel = `ai-projects/${projectId}/frames/shot-${row.outline_id}-first${ext}`
      const dst = path.join(this.root, rel)
      fs.mkdirSync(path.dirname(dst), { recursive: true })
      try { fs.copyFileSync(src, dst) } catch { continue }
      upd.run(rel, new Date().toISOString(), row.outline_id)
    }
  }

  private ensureProjectOutline(projectId: number): void {
    if (this.db.prepare('SELECT 1 FROM ai_outline_nodes WHERE project_id = ? LIMIT 1').get(projectId)) return
    const bundle = this.getAiProjectBundle(projectId)
    if (!bundle) return
    const now = new Date().toISOString()
    const node = this.db.prepare('INSERT INTO ai_outline_nodes(project_id, parent_id, kind, sort, title, synopsis, source_asset_id, source_kind, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    const shot = this.db.prepare(`INSERT INTO ai_outline_shots(outline_id, project_id, source_asset_id, title, duration_ms, description, asset_name, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`)
    const episodeId = Number(node.run(projectId, null, 'episode', 0, '第 1 集', '', null, 'planned', now, now).lastInsertRowid)
    const images = bundle.assets.filter(asset => asset.kind === 'image')
    if (!images.length) return
    const sceneId = Number(node.run(projectId, episodeId, 'scene', 0, '场 1', '', null, 'planned', now, now).lastInsertRowid)
    images.forEach((asset, index) => {
      const label = asset.title || asset.name || `镜头 ${index + 1}`
      const outlineId = Number(node.run(projectId, sceneId, 'shot', index, '', '', asset.assetId, 'image', now, now).lastInsertRowid)
      shot.run(outlineId, projectId, asset.assetId, '', 0, null, label, now, now)
    })
    this.syncSceneCast(projectId)
  }

  private cleanupDuplicateShotVideos(): void {
    const rows = this.db.prepare("SELECT id, project_id, outline_id FROM ai_shot_results WHERE kind = 'video' ORDER BY outline_id ASC, id DESC").all() as any[]
    const keep = new Set<string>()
    const stale: number[] = []
    for (const row of rows) {
      const key = `${row.project_id}:${row.outline_id}`
      if (keep.has(key)) stale.push(Number(row.id))
      else keep.add(key)
    }
    if (!stale.length) return
    const remove = this.db.prepare('DELETE FROM ai_shot_results WHERE id = ?')
    for (const id of stale) remove.run(id)
  }

  private migrateAgentOrigins(): void {
    const rows = this.db.prepare("SELECT id, payload_json FROM ai_agent_events WHERE kind = 'user'").all() as { id: number; payload_json: string }[]
    if (!rows.length) return
    const update = this.db.prepare('UPDATE ai_agent_events SET payload_json = ? WHERE id = ?')
    for (const row of rows) {
      let payload: any
      try { payload = JSON.parse(row.payload_json) } catch { continue }
      if (!payload || typeof payload !== 'object' || typeof payload.origin === 'string') continue
      const content = String(payload.content || '')
      const origin = content.startsWith('【后台任务】') ? 'background'
        : content.startsWith('【自动续跑】') ? 'auto_continue'
        : content.startsWith('继续推进目标：') ? 'goal'
        : content.startsWith('继续执行上一回合（从断点恢复）') ? 'resume'
        : ''
      if (!origin) continue
      payload.origin = origin
      update.run(JSON.stringify(payload), row.id)
    }
  }

  private migrateProjectSnapshots(): void {
    const cols = (table: string) => new Set((this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(c => c.name))
    if (!cols('ai_project_assets').has('asset_name')) return
    this.fillProjectAssetMeta()
  }

  private migrateEpisodeTitles(): void {
    const rows = this.db.prepare('SELECT id FROM ai_projects WHERE episode_no IS NOT NULL AND episode_no > 0').all() as { id: number }[]
    for (const row of rows) syncDefaultEpisodeTitle(this.db, Number(row.id))
  }

  getAiOutlineBundle(projectId: number): AiOutlineBundle | null {
    const base = this.getAiProjectBundle(projectId)
    if (!base) return null
    const nodeRows = this.db.prepare('SELECT * FROM ai_outline_nodes WHERE project_id = ? ORDER BY parent_id, sort, id').all(projectId) as any[]
    const shotRows = this.db.prepare('SELECT * FROM ai_outline_shots WHERE project_id = ? ORDER BY outline_id').all(projectId) as any[]
    const castRows = this.db.prepare('SELECT * FROM ai_project_cast WHERE project_id = ? AND removed = 0 ORDER BY sort, cast_id').all(projectId) as any[]
    const cast: AiCastRole[] = castRows.map(row => ({
      id: row.cast_id,
      name: row.name || row.cast_id,
      description: row.description || null,
      assetIds: [] as number[],
      kind: (row.kind === 'scene' ? 'scene' : row.kind === 'prop' ? 'prop' : 'role') as 'role' | 'prop' | 'scene',
      sceneNodeId: row.scene_node_id ?? null,
      voiceSpec: parseCastVoice(row.voice_json),
      voiceRel: row.voice_rel ?? null,
      refs: parseJson<any[]>(row.refs_json, []).map(normalizeCastRef).filter((item): item is string | AiCastRef => Boolean(item))
    }))
    const castMeta = cast.map(role => ({ id: role.id, name: role.name, kind: role.kind }))
    const bundle = {
      project: base.project,
      assets: base.assets,
      cast,
      nodes: nodeRows.map(row => this.outlineNodeFromRow(row)),
      shots: shotRows.map(row => {
        const shot = this.outlineShotFromRow(row)
        const business = isPromptDocument(shot.positivePrompt) || hasPromptTokens(shot.positivePrompt)
        const refs = business
          ? promptTagRefs(shot.positivePrompt, { cast, dialogueLines: shot.dialogueLines }).casts
              .filter(item => !item.broken)
              .map(item => ({ kind: 'cast' as const, id: item.id, label: item.label }))
          : normalizeShotRefs(shot.positivePrompt, shot.refs, castMeta, { autoBindCharacters: true })
        return {
          ...shot,
          refs,
          sourceKind: nodeRows.find(node => node.id === row.outline_id)?.source_kind
        }
      })
    }
    bundle.project = { ...bundle.project, script: composeProjectScript(bundle) }
    return bundle
  }

  private outlineNodeFromRow(row: any): AiOutlineNode {
    return {
      id: row.id,
      projectId: row.project_id,
      parentId: row.parent_id ?? null,
      kind: row.kind,
      sort: row.sort ?? 0,
      title: row.kind === 'shot' ? '' : (row.title || ''),
      synopsis: row.synopsis || '',
      environment: row.environment || null,
      sceneState: row.kind === 'scene' ? {
        space: row.scene_space || null,
        blocking: row.scene_blocking || null,
        wardrobe: row.scene_wardrobe || null,
        props: row.scene_props || null,
        lighting: row.scene_lighting || null,
        time: row.scene_time || null
      } : null,
      sourceAssetId: row.source_asset_id ?? null,
      sourceKind: row.source_kind || 'planned',
      refs: parseJson<any[]>(row.refs_json, []),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }
  }

  private outlineShotFromRow(row: any): AiOutlineShot {
    return {
      outlineId: row.outline_id,
      projectId: row.project_id,
      sourceAssetId: row.source_asset_id ?? null,
      durationMs: row.duration_ms || 0,
      firstRel: row.first_rel || null,
      firstUrl: null,
      lastRel: row.last_rel || null,
      lastUrl: null,
      keyframes: parseJson<any[]>(row.keyframes_json, []),
      positivePrompt: row.positive_prompt || '',
      negativePrompt: row.negative_prompt || '',
      audioNote: row.audio_note || '',
      beforeState: row.before_state || '',
      afterState: row.after_state || '',
      must: parseJson<any[]>(row.must_json, []).map(item => String(item || '')).filter(Boolean),
      forbid: parseJson<any[]>(row.forbid_json, []).map(item => String(item || '')).filter(Boolean),
      dialogueLines: parseJson<any[]>(row.dialogue_json, []),
      direction: parseJson<any>(row.direction_json, {}),
      continuity: row.continuity === 'chain' || row.continuity === 'match' || row.continuity === 'cut' ? row.continuity : null,
      refs: parseJson<any[]>(row.script_refs_json, []),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }
  }

  deleteShotAudioTracks(projectId: number, outlineId: number): void {
    this.timeline.dropTrackClipsByOutline(projectId, outlineId)
    this.db.prepare('DELETE FROM ai_shot_audio_tracks WHERE project_id = ? AND outline_id = ?').run(projectId, outlineId)
  }

  updateAiProject(id: number, patch: AiProjectPatch): AiProjectSummary | null {
    const row = this.db.prepare('SELECT * FROM ai_projects WHERE id = ?').get(id) as any
    if (!row) return null
    const name = patch.name === undefined ? row.name : (String(patch.name).trim() || row.name)
    const projectType = patch.projectType !== undefined
      ? (AI_PROJECT_TYPE_KEYS.has(patch.projectType) ? patch.projectType : (row.project_type || DEFAULT_AI_PROJECT_TYPE))
      : (row.project_type || DEFAULT_AI_PROJECT_TYPE)
    const target = patch.targetModel !== undefined
      ? (AI_PROJECT_TARGETS.has(patch.targetModel) ? patch.targetModel : row.target_model || DEFAULT_AI_TARGET_MODEL)
      : (row.target_model || DEFAULT_AI_TARGET_MODEL)
    const aspect = patch.aspectRatio === undefined ? row.aspect_ratio : patch.aspectRatio
    const resolution = patch.resolution === undefined
      ? (row.resolution ? normalizeAiResolution(row.resolution) : null)
      : normalizeAiResolution(patch.resolution)
    const note = patch.note === undefined ? row.note : patch.note
    this.db.prepare('UPDATE ai_projects SET name = ?, project_type = ?, target_model = ?, aspect_ratio = ?, resolution = ?, note = ?, updated_at = ? WHERE id = ?')
      .run(name, projectType, target, aspect, resolution, note, new Date().toISOString(), id)
    return this.getAiProject(id)
  }

  updateAiProjectRuntimeConfig(id: number, patch: {
    chatModelId?: string
    imageRouteId?: string
    videoRouteId?: string
    audioRouteId?: string
    videoPromptProfile?: string
    videoAudioMode?: string
  }): AiProjectSummary | null {
    const row = this.db.prepare('SELECT * FROM ai_projects WHERE id = ?').get(id) as any
    if (!row) return null
    const pick = (value: string | undefined, fallback: string) => value === undefined ? fallback : value
    this.db.prepare(`
      UPDATE ai_projects SET chat_model_id = ?, image_route_id = ?, video_route_id = ?, audio_route_id = ?,
        video_prompt_profile = ?, video_audio_mode = ?, updated_at = ? WHERE id = ?
    `).run(
      pick(patch.chatModelId, row.chat_model_id || ''),
      pick(patch.imageRouteId, row.image_route_id || ''),
      pick(patch.videoRouteId, row.video_route_id || ''),
      pick(patch.audioRouteId, row.audio_route_id || ''),
      pick(patch.videoPromptProfile, row.video_prompt_profile || ''),
      pick(patch.videoAudioMode, row.video_audio_mode || ''),
      new Date().toISOString(),
      id
    )
    return this.getAiProject(id)
  }

  getProjectSourceScript(id: number): { text: string; chars: number; updatedAt: string | null } | null {
    const row = this.db.prepare('SELECT source_script, updated_at FROM ai_projects WHERE id = ?').get(id) as any
    if (!row) return null
    const text = String(row.source_script || '')
    return { text, chars: text.length, updatedAt: row.updated_at || null }
  }

  setProjectSourceScript(id: number, text: string): { text: string; chars: number; changed: boolean; updatedAt: string } | null {
    const row = this.db.prepare('SELECT source_script FROM ai_projects WHERE id = ?').get(id) as any
    if (!row) return null
    const next = String(text || '')
    const prev = String(row.source_script || '')
    const changed = next !== prev
    const now = new Date().toISOString()
    if (changed) this.db.prepare('UPDATE ai_projects SET source_script = ?, updated_at = ? WHERE id = ?').run(next, now, id)
    return { text: next, chars: next.length, changed, updatedAt: now }
  }

  getBeatSheet(projectId: number): { revision: number; updatedAt: string; units: BeatSheetUnitRecord[] } | null {
    const header = this.db.prepare('SELECT revision, updated_at FROM ai_project_beats WHERE project_id = ?').get(projectId) as { revision: number; updated_at: string } | undefined
    if (!header) return null
    const rows = this.db.prepare('SELECT * FROM ai_beat_units WHERE project_id = ? ORDER BY sort, unit_id').all(projectId) as any[]
    return {
      revision: Number(header.revision) || 1,
      updatedAt: header.updated_at || '',
      units: rows.map(row => ({
        id: String(row.unit_id || ''),
        line: row.line == null ? null : Number(row.line),
        level: String(row.level || ''),
        text: String(row.text || ''),
        shots: parseJson<any[]>(row.shots_json, []).map((item: any) => String(item ?? '')).filter(Boolean),
        note: String(row.note || ''),
        evidence: String(row.evidence || '')
      }))
    }
  }

  saveBeatSheet(projectId: number, units: any[]): { revision: number; updatedAt: string; count: number } {
    if (!this.db.prepare('SELECT 1 FROM ai_projects WHERE id = ?').get(projectId)) throw new Error('项目不存在')
    const header = this.db.prepare('SELECT revision FROM ai_project_beats WHERE project_id = ?').get(projectId) as { revision: number } | undefined
    const revision = header ? Number(header.revision || 0) + 1 : 1
    const now = new Date().toISOString()
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM ai_beat_units WHERE project_id = ?').run(projectId)
      const insert = this.db.prepare(`INSERT INTO ai_beat_units(project_id, unit_id, sort, line, level, text, shots_json, note, evidence, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)`)
      for (let index = 0; index < units.length; index += 1) {
        const raw = units[index] && typeof units[index] === 'object' ? units[index] : {}
        const id = String(raw.id ?? '').trim()
        if (!id) throw new Error(`第 ${index + 1} 个单元缺少 id`)
        const lineRaw = raw.line == null || raw.line === '' ? null : Number(raw.line)
        const line = lineRaw != null && Number.isInteger(lineRaw) ? lineRaw : null
        const shotsRaw = Array.isArray(raw.shots) ? raw.shots : raw.shots == null ? [] : [raw.shots]
        const shots = shotsRaw.map((value: any) => String(value ?? '').trim()).filter(Boolean)
        insert.run(
          projectId, id, index, line,
          normalizeBeatLevel(raw.level) || String(raw.level ?? '').trim(), String(raw.text ?? '').trim(),
          JSON.stringify(shots), String(raw.note ?? '').trim(), String(raw.evidence ?? '').trim(), now
        )
      }
      this.db.prepare(`INSERT INTO ai_project_beats(project_id, revision, updated_at) VALUES(?,?,?)
        ON CONFLICT(project_id) DO UPDATE SET revision = excluded.revision, updated_at = excluded.updated_at`).run(projectId, revision, now)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return { revision, updatedAt: now, count: units.length }
  }

  clearBeatSheet(projectId: number): boolean {
    const existed = Boolean(this.db.prepare('SELECT 1 FROM ai_project_beats WHERE project_id = ?').get(projectId))
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM ai_beat_units WHERE project_id = ?').run(projectId)
      this.db.prepare('DELETE FROM ai_project_beats WHERE project_id = ?').run(projectId)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return existed
  }

  private migrateLegacyBeats(): void {
    let projects: { id: number }[] = []
    try { projects = this.db.prepare('SELECT id FROM ai_projects').all() as { id: number }[] } catch { return }
    for (const project of projects) {
      if (this.db.prepare('SELECT 1 FROM ai_project_beats WHERE project_id = ?').get(project.id)) continue
      const rel = `ai-projects/${project.id}/beats.json`
      const abs = path.join(this.root, rel)
      if (!fs.existsSync(abs)) continue
      try {
        const parsed = JSON.parse(fs.readFileSync(abs, 'utf8'))
        const units = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.units) ? parsed.units : null
        if (!units) continue
        this.saveBeatSheet(project.id, units)
        fs.rmSync(abs, { force: true })
        appLog('info', 'db', '已迁移旧节拍工作单到 SQLite', { projectId: project.id, units: units.length })
      } catch (error: any) {
        appLog('warn', 'db', '旧节拍工作单迁移失败，保留原文件', { projectId: project.id, error: String(error?.message || error) })
      }
    }
  }

  private migrateBeatLevels(): void {
    try {
      const rows = this.db.prepare('SELECT project_id, unit_id, level FROM ai_beat_units').all() as { project_id: number; unit_id: string; level: string }[]
      const update = this.db.prepare('UPDATE ai_beat_units SET level = ? WHERE project_id = ? AND unit_id = ?')
      for (const row of rows) {
        const next = normalizeBeatLevel(row.level)
        if (next && next !== row.level) update.run(next, row.project_id, row.unit_id)
      }
    } catch {}
  }

  getPlanDraft(projectId: number): { revision: number; updatedAt: string; scenes: any[]; shots: any[] } | null {
    const header = this.db.prepare('SELECT revision, updated_at FROM ai_plan_drafts WHERE project_id = ?').get(projectId) as { revision: number; updated_at: string } | undefined
    if (!header) return null
    const sceneRows = this.db.prepare('SELECT * FROM ai_plan_draft_scenes WHERE project_id = ? ORDER BY sort, scene_key').all(projectId) as any[]
    const shotRows = this.db.prepare('SELECT * FROM ai_plan_draft_shots WHERE project_id = ? ORDER BY sort, shot_key').all(projectId) as any[]
    return {
      revision: Number(header.revision) || 1,
      updatedAt: header.updated_at || '',
      scenes: sceneRows.map(row => ({
        key: row.scene_key,
        ...(row.outline_id != null ? { sceneId: Number(row.outline_id) } : {}),
        title: row.title || '',
        synopsis: row.synopsis || ''
      })),
      shots: shotRows.map(row => {
        const shot: any = { key: row.shot_key }
        if (row.scene_ref) shot.scene = row.scene_ref
        shot.durationMs = Number(row.duration_ms) || 0
        if (row.positive_prompt) shot.positivePrompt = row.positive_prompt
        if (row.negative_prompt != null) shot.negativePrompt = row.negative_prompt
        if (row.audio_note != null) shot.audioNote = row.audio_note
        if (row.before_state != null) shot.beforeState = row.before_state
        if (row.after_state != null) shot.afterState = row.after_state
        if (row.must_json != null) shot.must = contractItems(parseJson(row.must_json, []))
        if (row.forbid_json != null) shot.forbid = contractItems(parseJson(row.forbid_json, []))
        if (row.continuity != null && row.continuity !== '') shot.continuity = row.continuity
        if (row.direction_json) {
          const direction = parseJson<any>(row.direction_json, null)
          if (direction != null) shot.direction = direction
        }
        if (row.first_rel != null) shot.firstRel = row.first_rel
        if (row.last_rel != null) shot.lastRel = row.last_rel
        const refs = parseJson<any[]>(row.refs_json, [])
        if (Array.isArray(refs) && refs.length) shot.refs = refs
        const keyframes = row.keyframes_json ? parseJson<any[]>(row.keyframes_json, []) : []
        if (Array.isArray(keyframes) && keyframes.length) shot.keyframes = keyframes
        if (Number(row.dialogue_set) === 1) {
          const dialogue = parseJson<any[]>(row.dialogue_json, [])
          if (Number(row.dialogue_texts_mode) === 1) shot.dialogueTexts = dialogue
          else shot.dialogue = dialogue
        }
        return shot
      })
    }
  }

  savePlanDraft(projectId: number, input: { scenes?: any[]; shots?: any[]; replace?: boolean; clear?: boolean }): { revision: number; updatedAt: string; counts: { scenes: number; shots: number }; savedScenes: string[]; savedShots: string[] } {
    const project = this.db.prepare('SELECT id FROM ai_projects WHERE id = ?').get(projectId)
    if (!project) throw new Error('项目不存在')
    if (input.clear === true) {
      this.db.exec('BEGIN')
      try {
        this.db.prepare('DELETE FROM ai_plan_draft_scenes WHERE project_id = ?').run(projectId)
        this.db.prepare('DELETE FROM ai_plan_draft_shots WHERE project_id = ?').run(projectId)
        this.db.prepare('DELETE FROM ai_plan_drafts WHERE project_id = ?').run(projectId)
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
      return { revision: 0, updatedAt: new Date().toISOString(), counts: { scenes: 0, shots: 0 }, savedScenes: [], savedShots: [] }
    }
    const rawScenes = Array.isArray(input.scenes) ? input.scenes : []
    const rawShots = Array.isArray(input.shots) ? input.shots : []
    if (!rawScenes.length && !rawShots.length) throw new Error('缺少 scenes 或 shots；清空草稿请传 clear=true')
    const header = this.db.prepare('SELECT revision FROM ai_plan_drafts WHERE project_id = ?').get(projectId) as { revision: number } | undefined
    const revision = header ? Number(header.revision || 0) + 1 : 1
    const now = new Date().toISOString()
    const has = (obj: any, key: string) => Object.prototype.hasOwnProperty.call(obj, key)
    const savedScenes: string[] = []
    const savedShots: string[] = []
    this.db.exec('BEGIN')
    try {
      if (input.replace === true) {
        this.db.prepare('DELETE FROM ai_plan_draft_scenes WHERE project_id = ?').run(projectId)
        this.db.prepare('DELETE FROM ai_plan_draft_shots WHERE project_id = ?').run(projectId)
      }
      let sceneSort = input.replace === true ? -1 : Number((this.db.prepare('SELECT MAX(sort) AS m FROM ai_plan_draft_scenes WHERE project_id = ?').get(projectId) as any)?.m ?? -1)
      const insertScene = this.db.prepare(`INSERT INTO ai_plan_draft_scenes(project_id, scene_key, sort, outline_id, title, synopsis, updated_at) VALUES(?,?,?,?,?,?,?)`)
      const updateScene = this.db.prepare(`UPDATE ai_plan_draft_scenes SET sort = ?, outline_id = ?, title = ?, synopsis = ?, updated_at = ? WHERE project_id = ? AND scene_key = ?`)
      for (const item of rawScenes) {
        if (!item || typeof item !== 'object') continue
        const raw: any = item
        const outlineOwn = has(raw, 'sceneId') || has(raw, 'id') || has(raw, 'outlineId')
        const outlineRaw = has(raw, 'sceneId') ? raw.sceneId : has(raw, 'id') ? raw.id : raw.outlineId
        const outlineId = outlineRaw != null && outlineRaw !== '' && Number.isFinite(Number(outlineRaw)) ? Number(outlineRaw) : null
        const key = String(raw.key ?? raw.sceneKey ?? '').trim() || (outlineId != null ? `#${outlineId}` : raw.title ? `title:${String(raw.title).trim()}` : '')
        if (!key) throw new Error('草稿场次缺少 key')
        const existing = this.db.prepare('SELECT * FROM ai_plan_draft_scenes WHERE project_id = ? AND scene_key = ?').get(projectId, key) as any
        const sort = existing ? Number(existing.sort) : (sceneSort += 1)
        const nextOutlineId = outlineOwn ? outlineId : (existing?.outline_id ?? null)
        const nextTitle = has(raw, 'title') ? String(raw.title ?? '') : (existing?.title ?? '')
        const nextSynopsis = has(raw, 'synopsis') ? String(raw.synopsis ?? '') : (existing?.synopsis ?? '')
        if (existing) updateScene.run(sort, nextOutlineId, nextTitle, nextSynopsis, now, projectId, key)
        else insertScene.run(projectId, key, sort, nextOutlineId, nextTitle, nextSynopsis, now)
        savedScenes.push(key)
      }
      let shotSort = input.replace === true ? -1 : Number((this.db.prepare('SELECT MAX(sort) AS m FROM ai_plan_draft_shots WHERE project_id = ?').get(projectId) as any)?.m ?? -1)
      const insertShot = this.db.prepare(`INSERT INTO ai_plan_draft_shots(project_id, shot_key, sort, scene_ref, duration_ms, positive_prompt, negative_prompt, audio_note, before_state, after_state, must_json, forbid_json, dialogue_json, dialogue_set, dialogue_texts_mode, refs_json, continuity, direction_json, first_rel, last_rel, keyframes_json, updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      const updateShot = this.db.prepare(`UPDATE ai_plan_draft_shots SET scene_ref = ?, duration_ms = ?, positive_prompt = ?, negative_prompt = ?, audio_note = ?, before_state = ?, after_state = ?, must_json = ?, forbid_json = ?, dialogue_json = ?, dialogue_set = ?, dialogue_texts_mode = ?, refs_json = ?, continuity = ?, direction_json = ?, first_rel = ?, last_rel = ?, keyframes_json = ?, updated_at = ? WHERE project_id = ? AND shot_key = ?`)
      for (const item of rawShots) {
        if (!item || typeof item !== 'object') continue
        const raw: any = item
        const key = String(raw.key ?? raw.shotKey ?? '').trim()
        if (!key) throw new Error('草稿镜头缺少 key')
        const existing = this.db.prepare('SELECT * FROM ai_plan_draft_shots WHERE project_id = ? AND shot_key = ?').get(projectId, key) as any
        const sort = existing ? Number(existing.sort) : (shotSort += 1)
        const sceneOwn = has(raw, 'sceneId') || has(raw, 'sceneKey') || has(raw, 'scene')
        const sceneRaw = has(raw, 'sceneId') ? raw.sceneId : has(raw, 'sceneKey') ? raw.sceneKey : raw.scene
        const sceneRef = sceneOwn ? (sceneRaw == null ? '' : String(sceneRaw)) : String(existing?.scene_ref ?? '')
        const durationMs = has(raw, 'durationMs') ? (Number.isFinite(Number(raw.durationMs)) && Number(raw.durationMs) > 0 ? Math.round(Number(raw.durationMs)) : 0) : Number(existing?.duration_ms ?? 0)
        const promptOwn = has(raw, 'positivePrompt') || has(raw, 'prompt')
        const positivePrompt = promptOwn ? String(has(raw, 'positivePrompt') ? raw.positivePrompt ?? '' : raw.prompt ?? '') : String(existing?.positive_prompt ?? '')
        const negativePrompt = has(raw, 'negativePrompt') ? (raw.negativePrompt == null ? null : String(raw.negativePrompt)) : (existing?.negative_prompt ?? null)
        const audioNote = has(raw, 'audioNote') ? (raw.audioNote == null ? null : String(raw.audioNote)) : (existing?.audio_note ?? null)
        const beforeState = has(raw, 'beforeState') ? (raw.beforeState == null ? null : String(raw.beforeState).slice(0, 2000)) : (existing?.before_state ?? null)
        const afterState = has(raw, 'afterState') ? (raw.afterState == null ? null : String(raw.afterState).slice(0, 2000)) : (existing?.after_state ?? null)
        const mustJson = has(raw, 'must') ? (raw.must == null ? null : JSON.stringify(contractItems(raw.must))) : (existing?.must_json ?? null)
        const forbidJson = has(raw, 'forbid') ? (raw.forbid == null ? null : JSON.stringify(contractItems(raw.forbid))) : (existing?.forbid_json ?? null)
        let dialogueJson = existing ? String(existing.dialogue_json ?? '[]') : '[]'
        let dialogueSet = existing ? Number(existing.dialogue_set ?? 0) : 0
        let dialogueMode = existing ? Number(existing.dialogue_texts_mode ?? 0) : 0
        if (has(raw, 'dialogue')) {
          dialogueJson = JSON.stringify(Array.isArray(raw.dialogue) ? raw.dialogue : [])
          dialogueSet = 1
          dialogueMode = 0
        } else if (has(raw, 'dialogueTexts')) {
          dialogueJson = JSON.stringify(Array.isArray(raw.dialogueTexts) ? raw.dialogueTexts.map((v: any) => String(v ?? '')) : [])
          dialogueSet = 1
          dialogueMode = 1
        }
        const refsJson = has(raw, 'refs') ? JSON.stringify(Array.isArray(raw.refs) ? raw.refs : []) : String(existing?.refs_json ?? '[]')
        const continuity = has(raw, 'continuity') ? (raw.continuity == null ? null : String(raw.continuity)) : (existing?.continuity ?? null)
        const directionJson = has(raw, 'direction') ? (raw.direction == null ? null : JSON.stringify(raw.direction)) : (existing?.direction_json ?? null)
        const firstRel = has(raw, 'firstRel') ? (raw.firstRel == null ? null : String(raw.firstRel)) : (existing?.first_rel ?? null)
        const lastRel = has(raw, 'lastRel') ? (raw.lastRel == null ? null : String(raw.lastRel)) : (existing?.last_rel ?? null)
        const keyframesJson = has(raw, 'keyframes') ? (raw.keyframes == null ? null : JSON.stringify(Array.isArray(raw.keyframes) ? raw.keyframes : [])) : (existing?.keyframes_json ?? null)
        if (existing) {
          updateShot.run(sceneRef, durationMs, positivePrompt, negativePrompt, audioNote, beforeState, afterState, mustJson, forbidJson, dialogueJson, dialogueSet, dialogueMode, refsJson, continuity, directionJson, firstRel, lastRel, keyframesJson, now, projectId, key)
        } else {
          insertShot.run(projectId, key, sort, sceneRef, durationMs, positivePrompt, negativePrompt, audioNote, beforeState, afterState, mustJson, forbidJson, dialogueJson, dialogueSet, dialogueMode, refsJson, continuity, directionJson, firstRel, lastRel, keyframesJson, now)
        }
        savedShots.push(key)
      }
      const counts = {
        scenes: Number((this.db.prepare('SELECT COUNT(*) AS n FROM ai_plan_draft_scenes WHERE project_id = ?').get(projectId) as any)?.n || 0),
        shots: Number((this.db.prepare('SELECT COUNT(*) AS n FROM ai_plan_draft_shots WHERE project_id = ?').get(projectId) as any)?.n || 0)
      }
      this.db.prepare(`INSERT INTO ai_plan_drafts(project_id, revision, updated_at) VALUES(?,?,?)
        ON CONFLICT(project_id) DO UPDATE SET revision = excluded.revision, updated_at = excluded.updated_at`).run(projectId, revision, now)
      this.db.exec('COMMIT')
      return { revision, updatedAt: now, counts, savedScenes, savedShots }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  deleteAiProject(id: number): boolean {
    const row = this.db.prepare('SELECT id FROM ai_projects WHERE id = ?').get(id)
    if (!row) return false
    this.db.exec('BEGIN')
    try {
      for (const table of ['ai_project_assets', 'ai_outline_nodes', 'ai_outline_shots', 'ai_outline_prompt_history', 'ai_project_cast', 'ai_shot_audio_tracks', 'ai_shot_results', 'ai_edit_docs', 'ai_project_history', 'ai_review_runs', 'ai_review_decisions', 'ai_project_beats', 'ai_beat_units', 'ai_plan_drafts', 'ai_plan_draft_scenes', 'ai_plan_draft_shots', 'ai_agent_undo', 'ai_agent_goals', 'ai_agent_goal_runs', 'ai_agent_queue', 'ai_agent_checkpoints', 'ai_agent_usage', 'platform_tasks', 'tool_approvals']) {
        try { this.db.prepare(`DELETE FROM ${table} WHERE project_id = ?`).run(id) } catch {}
      }
      const projectTurns = 'SELECT id FROM ai_agent_turns WHERE project_id = ?'
      this.db.prepare(`DELETE FROM ai_agent_artifacts WHERE turn_id IN (${projectTurns})`).run(id)
      this.db.prepare(`DELETE FROM ai_agent_events WHERE turn_id IN (${projectTurns})`).run(id)
      for (const table of ['ai_agent_turns', 'ai_agent_sessions', 'ai_agent_summaries']) {
        try { this.db.prepare(`DELETE FROM ${table} WHERE project_id = ?`).run(id) } catch {}
      }
      this.db.prepare('DELETE FROM ai_projects WHERE id = ?').run(id)
      this.timeline.deleteProject(id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    try { fs.rmSync(path.join(this.root, 'ai-projects', String(id)), { recursive: true, force: true }) } catch {}
    return true
  }

  applyOutline(projectId: number, input: AiOutlineApplyInput): AiOutlineBundle | null {
    const project = this.db.prepare('SELECT id FROM ai_projects WHERE id = ?').get(projectId)
    if (!project) return null
    const now = new Date().toISOString()
    const orderBefore = this.edit.outlineShotOrder(projectId)
    this.db.exec('BEGIN')
    const doomedResults: number[] = []
    try {
      const removeIds = Array.isArray(input.removeNodeIds) ? input.removeNodeIds.map(Number).filter(Number.isFinite) : []
      const doomed = new Set<number>(removeIds)
      if (removeIds.length) {
        const all = this.db.prepare('SELECT id, parent_id FROM ai_outline_nodes WHERE project_id = ?').all(projectId) as { id: number; parent_id: number | null }[]
        let grew = true
        while (grew) {
          grew = false
          for (const node of all) if (node.parent_id != null && doomed.has(node.parent_id) && !doomed.has(node.id)) { doomed.add(node.id); grew = true }
        }
        const delShot = this.db.prepare('DELETE FROM ai_outline_shots WHERE outline_id = ? AND project_id = ?')
        const delNode = this.db.prepare('DELETE FROM ai_outline_nodes WHERE id = ? AND project_id = ?')
        const delResults = this.db.prepare('DELETE FROM ai_shot_results WHERE project_id = ? AND outline_id = ?')
        for (const id of doomed) {
          this.deleteShotAudioTracks(projectId, id)
          this.timeline.removeShotClips(projectId, id)
          for (const row of this.db.prepare('SELECT id FROM ai_shot_results WHERE project_id = ? AND outline_id = ?').all(projectId, id) as { id: number }[]) doomedResults.push(Number(row.id))
          delResults.run(projectId, id)
          delShot.run(id, projectId)
          delNode.run(id, projectId)
        }
      }
      const nodes = Array.isArray(input.nodes) ? input.nodes : []
      const kinds = new Map<number, string>((this.db.prepare('SELECT id, kind FROM ai_outline_nodes WHERE project_id = ?').all(projectId) as { id: number; kind: string }[]).filter(row => !doomed.has(row.id)).map(row => [row.id, row.kind]))
      const sceneStateColumns: [string, string][] = [
        ['space', 'scene_space'], ['blocking', 'scene_blocking'], ['wardrobe', 'scene_wardrobe'],
        ['props', 'scene_props'], ['lighting', 'scene_lighting'], ['time', 'scene_time']
      ]
      const cleanSceneState = (value: unknown) => {
        if (value == null) return null
        const text = String(value).trim()
        return text ? text.slice(0, 2000) : null
      }
      const insert = this.db.prepare(`INSERT INTO ai_outline_nodes(project_id, parent_id, kind, sort, title, synopsis, environment, scene_space, scene_blocking, scene_wardrobe, scene_props, scene_lighting, scene_time, source_asset_id, source_kind, refs_json, created_at, updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      for (const node of nodes) {
        const kind = String(node.kind || 'shot')
        const sort = Number.isFinite(node.sort as number) ? Number(node.sort) : 0
        const existingKind = node.id != null ? kinds.get(Number(node.id)) : ''
        const title = kind === 'shot' || existingKind === 'shot' ? '' : String(node.title || '')
        const synopsis = String(node.synopsis || '')
        const environment = String(node.environment ?? '')
        const isScene = kind === 'scene' || existingKind === 'scene'
        const stateInput = isScene && node.sceneState && typeof node.sceneState === 'object' ? node.sceneState as Record<string, unknown> : null
        const stateForCreate = sceneStateColumns.map(([field]) => stateInput && stateInput[field] !== undefined ? cleanSceneState(stateInput[field]) : null)
        const refs = JSON.stringify(Array.isArray(node.refs) ? node.refs : [])
        const parentId = node.parentId == null ? null : Number(node.parentId)
        const sourceAssetId = node.sourceAssetId == null ? null : Number(node.sourceAssetId)
        const sourceKind = String(node.sourceKind || 'planned')
        if (node.id != null && !kinds.has(Number(node.id))) throw new Error('大纲节点不存在')
        if (node.id == null || node.parentId !== undefined) {
          if (kind === 'episode') {
            if (parentId != null) throw new Error('大纲层级不合法')
          } else {
            if (parentId == null) throw new Error('场次与镜头必须有父节点')
            const parentKind = kinds.get(parentId)
            if (!parentKind) throw new Error('大纲父节点不存在')
            const allowed = (kind === 'scene' && parentKind === 'episode') || (kind === 'shot' && parentKind === 'scene')
            if (!allowed) throw new Error('大纲层级不合法')
          }
        }
        if (node.id != null) {
          const sets: string[] = []
          const vals: any[] = []
          const put = (column: string, value: any) => { sets.push(`${column} = ?`); vals.push(value) }
          if (node.parentId !== undefined) put('parent_id', parentId)
          if (node.kind !== undefined) put('kind', kind)
          if (node.sort !== undefined) put('sort', sort)
          if (node.title !== undefined) put('title', title)
          if (node.synopsis !== undefined) put('synopsis', synopsis)
          if (node.environment !== undefined) put('environment', environment || null)
          if (node.sceneState !== undefined && isScene) {
            if (node.sceneState === null) {
              for (const [, column] of sceneStateColumns) put(column, null)
            } else if (typeof node.sceneState === 'object') {
              for (const [field, column] of sceneStateColumns) {
                const value = (node.sceneState as Record<string, unknown>)[field]
                if (value !== undefined) put(column, cleanSceneState(value))
              }
            }
          }
          if (node.refs !== undefined) put('refs_json', refs)
          if (node.sourceKind !== undefined) put('source_kind', sourceKind)
          if (node.sourceAssetId !== undefined) put('source_asset_id', sourceAssetId)
          if (sets.length) {
            put('updated_at', now)
            vals.push(Number(node.id), projectId)
            this.db.prepare(`UPDATE ai_outline_nodes SET ${sets.join(', ')} WHERE id = ? AND project_id = ?`).run(...vals)
          }
          kinds.set(Number(node.id), kind)
        } else {
          const res = insert.run(projectId, parentId, kind, sort, title, synopsis, environment || null, ...stateForCreate, sourceAssetId, sourceKind, refs, now, now)
          const newId = Number(res.lastInsertRowid)
          kinds.set(newId, kind)
          if (kind === 'shot') {
            this.db.prepare(`INSERT OR IGNORE INTO ai_outline_shots(outline_id, project_id, source_asset_id, title, duration_ms, created_at, updated_at)
              VALUES(?,?,?,?,?,?,?)`).run(newId, projectId, sourceAssetId, title, 0, now, now)
          }
        }
      }
      this.db.prepare('UPDATE ai_projects SET updated_at = ? WHERE id = ?').run(now, projectId)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    if (doomedResults.length) this.purgeResultStrips(projectId, doomedResults)
    this.syncSceneCast(projectId)
    const orderAfter = this.edit.outlineShotOrder(projectId)
    if (JSON.stringify(orderBefore) !== JSON.stringify(orderAfter)) this.edit.syncOutlineLayout(projectId)
    this.timeline.reanchor(projectId)
    if (Array.isArray(input.removeNodeIds) && input.removeNodeIds.length) this.cleanupProjectFiles(projectId)
    return this.getAiOutlineBundle(projectId)
  }

  updateOutlineShot(projectId: number, outlineId: number, patch: AiOutlineShotPatch): AiOutlineBundle | null {
    const row = this.db.prepare('SELECT * FROM ai_outline_shots WHERE outline_id = ? AND project_id = ?').get(outlineId, projectId) as any
    if (!row) return null
    const now = new Date().toISOString()
    const sets: string[] = []
    const values: any[] = []
    const put = (column: string, value: any) => { sets.push(`${column} = ?`); values.push(value) }
    if (patch.durationMs !== undefined) put('duration_ms', Number(patch.durationMs) || 0)
    if (patch.firstRel !== undefined) put('first_rel', patch.firstRel || null)
    if (patch.lastRel !== undefined) put('last_rel', patch.lastRel || null)
    if (patch.negativePrompt !== undefined) put('negative_prompt', String(patch.negativePrompt || ''))
    if (patch.audioNote !== undefined) put('audio_note', String(patch.audioNote || ''))
    if (patch.beforeState !== undefined) put('before_state', String(patch.beforeState || '').trim().slice(0, 2000))
    if (patch.afterState !== undefined) put('after_state', String(patch.afterState || '').trim().slice(0, 2000))
    if (patch.must !== undefined) put('must_json', JSON.stringify(contractItems(patch.must)))
    if (patch.forbid !== undefined) put('forbid_json', JSON.stringify(contractItems(patch.forbid)))
    if (patch.dialogue !== undefined) put('dialogue_json', JSON.stringify(Array.isArray(patch.dialogue) ? patch.dialogue : []))
    if (patch.direction !== undefined) {
      const transition = patch.direction && typeof patch.direction === 'object' ? (patch.direction as any).transition : null
      put('direction_json', JSON.stringify(transition && typeof transition === 'object' ? { transition } : {}))
    }
    if (patch.continuity !== undefined) {
      put('continuity', patch.continuity === 'chain' || patch.continuity === 'match' || patch.continuity === 'cut' ? patch.continuity : null)
    }
    const castRows = this.db.prepare('SELECT cast_id, name, kind FROM ai_project_cast WHERE project_id = ? AND removed = 0').all(projectId) as any[]
    const castMeta = castRows.map(role => ({ id: role.cast_id, name: role.name, kind: role.kind }))
    const nextDialogueLines = patch.dialogue !== undefined
      ? (Array.isArray(patch.dialogue) ? patch.dialogue : [])
      : parseJson<any[]>(row.dialogue_json, [])
    const rawNextPrompt = patch.positivePrompt !== undefined ? String(patch.positivePrompt || '') : String(row.positive_prompt || '')
    const prevPrompt = String(row.positive_prompt || '')
    const shouldNormalizePrompt = patch.positivePrompt !== undefined || patch.dialogue !== undefined
    const nextPositivePrompt = shouldNormalizePrompt
      ? normalizePromptForStorage(rawNextPrompt, { cast: castMeta, dialogueLines: nextDialogueLines })
      : rawNextPrompt
    const promptTouched = patch.positivePrompt !== undefined || nextPositivePrompt !== prevPrompt
    const rawRefs = patch.refs !== undefined
      ? (Array.isArray(patch.refs) ? patch.refs : [])
      : (promptTouched ? parseJson<any[]>(row.script_refs_json, []) : null)
    if (promptTouched) put('positive_prompt', nextPositivePrompt)
    let nextRefsJson: string | null = null
    const businessPrompt = isPromptDocument(nextPositivePrompt) || hasPromptTokens(nextPositivePrompt)
    if (businessPrompt && (promptTouched || patch.refs !== undefined)) {
      const derived = promptTagRefs(nextPositivePrompt, { cast: castMeta, dialogueLines: nextDialogueLines }).casts
        .filter(item => !item.broken)
        .map(item => ({ kind: 'cast' as const, id: item.id, label: item.label }))
      nextRefsJson = JSON.stringify(derived)
      put('script_refs_json', nextRefsJson)
    } else if (rawRefs !== null) {
      const anchored = rawRefs.length > 0 && rawRefs.every((ref: any) => Number.isFinite(Number(ref.offset)))
      const autoBindCharacters = patch.refs !== undefined ? (!anchored && rawRefs.length > 0) : true
      const normalized = normalizeShotRefs(nextPositivePrompt, rawRefs, castMeta, { autoBindCharacters })
      nextRefsJson = JSON.stringify(normalized)
      put('script_refs_json', nextRefsJson)
    }
    const prevRefsJson = String(row.script_refs_json || '[]')
    const promptChanged = promptTouched && nextPositivePrompt !== prevPrompt
    const refsChanged = nextRefsJson !== null && nextRefsJson !== prevRefsJson
    if ((promptChanged || refsChanged) && prevPrompt.trim()) {
      this.db.prepare('INSERT INTO ai_outline_prompt_history(project_id, outline_id, positive_prompt, script_refs_json, created_at) VALUES(?,?,?,?,?)').run(projectId, outlineId, prevPrompt, prevRefsJson, now)
      this.db.prepare('DELETE FROM ai_outline_prompt_history WHERE project_id = ? AND outline_id = ? AND id NOT IN (SELECT id FROM ai_outline_prompt_history WHERE project_id = ? AND outline_id = ? ORDER BY id DESC LIMIT 20)').run(projectId, outlineId, projectId, outlineId)
    }
    if (patch.keyframes !== undefined) put('keyframes_json', JSON.stringify(Array.isArray(patch.keyframes) ? patch.keyframes : []))
    if (sets.length) {
      put('updated_at', now)
      values.push(outlineId, projectId)
      this.db.prepare(`UPDATE ai_outline_shots SET ${sets.join(', ')} WHERE outline_id = ? AND project_id = ?`).run(...values)
    }
    this.db.prepare('UPDATE ai_projects SET updated_at = ? WHERE id = ?').run(now, projectId)
    if (patch.durationMs !== undefined) {
      try { this.edit.syncShotDuration(projectId, outlineId, Math.max(0, Number(patch.durationMs) || 0)) } catch {}
      this.timeline.reanchor(projectId)
    }
    if (patch.firstRel !== undefined || patch.lastRel !== undefined || patch.keyframes !== undefined) this.cleanupProjectFiles(projectId)
    return this.getAiOutlineBundle(projectId)
  }

  promptHistory(projectId: number, outlineId: number): { id: number; outlineId: number; positivePrompt: string; createdAt: string }[] {
    const rows = this.db.prepare('SELECT id, outline_id, positive_prompt, created_at FROM ai_outline_prompt_history WHERE project_id = ? AND outline_id = ? ORDER BY id DESC LIMIT 20').all(projectId, outlineId) as any[]
    return rows.map(row => ({
      id: Number(row.id),
      outlineId: Number(row.outline_id),
      positivePrompt: String(row.positive_prompt || ''),
      createdAt: String(row.created_at || '')
    }))
  }

  restoreOutlineShotPrompt(projectId: number, outlineId: number, historyId?: number): AiOutlineBundle | null {
    const row = this.db.prepare('SELECT * FROM ai_outline_shots WHERE outline_id = ? AND project_id = ?').get(outlineId, projectId) as any
    if (!row) throw new Error('镜头不存在')
    const previous = historyId == null
      ? this.db.prepare('SELECT id, positive_prompt, script_refs_json FROM ai_outline_prompt_history WHERE project_id = ? AND outline_id = ? ORDER BY id DESC LIMIT 1').get(projectId, outlineId) as any
      : this.db.prepare('SELECT id, positive_prompt, script_refs_json FROM ai_outline_prompt_history WHERE project_id = ? AND outline_id = ? AND id = ?').get(projectId, outlineId, Number(historyId)) as any
    if (!previous) throw new Error(historyId == null ? '没有可恢复的上一版提示词' : '这个历史版本已不存在')
    const now = new Date().toISOString()
    inTransaction(this.db, () => {
      const currentPrompt = String(row.positive_prompt || '')
      if (currentPrompt.trim()) {
        this.db.prepare('INSERT INTO ai_outline_prompt_history(project_id, outline_id, positive_prompt, script_refs_json, created_at) VALUES(?,?,?,?,?)')
          .run(projectId, outlineId, currentPrompt, String(row.script_refs_json || '[]'), now)
      }
      this.db.prepare('UPDATE ai_outline_shots SET positive_prompt = ?, script_refs_json = ?, updated_at = ? WHERE outline_id = ? AND project_id = ?')
        .run(String(previous.positive_prompt || ''), String(previous.script_refs_json || '[]'), now, outlineId, projectId)
      this.db.prepare('DELETE FROM ai_outline_prompt_history WHERE id = ? AND project_id = ?').run(Number(previous.id), projectId)
      this.db.prepare('DELETE FROM ai_outline_prompt_history WHERE project_id = ? AND outline_id = ? AND id NOT IN (SELECT id FROM ai_outline_prompt_history WHERE project_id = ? AND outline_id = ? ORDER BY id DESC LIMIT 20)')
        .run(projectId, outlineId, projectId, outlineId)
      this.db.prepare('UPDATE ai_projects SET updated_at = ? WHERE id = ?').run(now, projectId)
    })
    return this.getAiOutlineBundle(projectId)
  }

  getProjectCastUsage(projectId: number, castId: string): { shotRefs: number[] } {
    const rows = this.db.prepare('SELECT outline_id, script_refs_json FROM ai_outline_shots WHERE project_id = ?').all(projectId) as any[]
    const shotRefs: number[] = []
    for (const row of rows) {
      const refs = parseJson<any[]>(row.script_refs_json, [])
      if (refs.some(ref => ref?.kind === 'cast' && ref?.id === castId)) shotRefs.push(row.outline_id)
    }
    return { shotRefs }
  }

  removeProjectCast(projectId: number, castId: string, force = false): AiOutlineBundle | null {
    const row = this.db.prepare('SELECT kind FROM ai_project_cast WHERE project_id = ? AND cast_id = ?').get(projectId, castId) as { kind: string } | undefined
    if (!row) return null
    if (castId.startsWith('scene:')) throw new Error('场次自动生成的场景角色请在大纲删除对应场次')
    const usage = this.getProjectCastUsage(projectId, castId)
    if (!force && usage.shotRefs.length) throw new Error(`角色仍被 ${usage.shotRefs.length} 个镜头引用；请先移除引用。`)
    const now = new Date().toISOString()
    const rows = this.db.prepare('SELECT outline_id, script_refs_json FROM ai_outline_shots WHERE project_id = ?').all(projectId) as any[]
    const update = this.db.prepare('UPDATE ai_outline_shots SET script_refs_json = ?, updated_at = ? WHERE outline_id = ?')
    for (const row of rows) {
      const refs = parseJson<any[]>(row.script_refs_json, [])
      const next = refs.filter(ref => !(ref?.kind === 'cast' && ref?.id === castId))
      if (next.length !== refs.length) update.run(JSON.stringify(next), now, row.outline_id)
    }
    this.db.prepare('UPDATE ai_project_cast SET removed = 1, updated_at = ? WHERE project_id = ? AND cast_id = ?').run(now, projectId, castId)
    this.db.prepare('UPDATE ai_projects SET updated_at = ? WHERE id = ?').run(now, projectId)
    this.cleanupProjectFiles(projectId)
    return this.getAiOutlineBundle(projectId)
  }

  retimeShotAudio(projectId: number, outlineId: number, input: { durationMs: number; dialogue: any[]; sourceFile: string; castIds: string[] }): { trackId: number; tracks: any[] } {
    const row = this.db.prepare('SELECT outline_id FROM ai_outline_shots WHERE outline_id = ? AND project_id = ?').get(outlineId, projectId)
    if (!row) throw new Error(`镜头 ${outlineId} 不存在`)
    const ext = (path.extname(input.sourceFile) || '.wav').toLowerCase().replace(/[^.a-z0-9]/g, '')
    const rel = `ai-projects/${projectId}/audio/${outlineId}-dialogue-${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`
    const abs = path.join(this.root, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.copyFileSync(input.sourceFile, abs)
    const now = new Date().toISOString()
    const castIds = [...new Set(input.castIds.map(id => String(id || '').trim()).filter(Boolean))]
    try {
      return inTransaction(this.db, () => {
        const olds = this.db.prepare("SELECT id, rel_path FROM ai_shot_audio_tracks WHERE project_id = ? AND outline_id = ? AND track = 'dialogue'").all(projectId, outlineId) as { id: number; rel_path: string | null }[]
        this.history.record(projectId, '重排台词时点', undefined, { shots: [outlineId], shotFields: ['duration', 'dialogue'], tracks: 'all' })
        for (const old of olds) this.timeline.dropTrackClips(projectId, Number(old.id))
        this.db.prepare("DELETE FROM ai_shot_audio_tracks WHERE project_id = ? AND outline_id = ? AND track = 'dialogue'").run(projectId, outlineId)
        const result = this.db.prepare('INSERT INTO ai_shot_audio_tracks(project_id, outline_id, track, name, rel_path, cast_ids, created_at) VALUES(?,?,?,?,?,?,?)')
          .run(projectId, outlineId, 'dialogue', path.basename(input.sourceFile), rel, JSON.stringify(castIds), now)
        const trackId = Number(result.lastInsertRowid)
        this.timeline.addTrackClip(projectId, trackId)
        this.db.prepare('UPDATE ai_outline_shots SET duration_ms = ?, dialogue_json = ?, updated_at = ? WHERE outline_id = ? AND project_id = ?')
          .run(Math.max(0, Math.round(input.durationMs)), JSON.stringify(input.dialogue), now, outlineId, projectId)
        this.db.prepare('UPDATE ai_projects SET updated_at = ? WHERE id = ?').run(now, projectId)
        this.edit.syncShotDuration(projectId, outlineId, Math.max(0, Math.round(input.durationMs)))
        this.timeline.reanchor(projectId)
        return { trackId, tracks: this.listShotAudioTracks(projectId, outlineId) }
      })
    } catch (error) {
      try { fs.rmSync(abs, { force: true }) } catch {}
      throw error
    }
  }

  addShotAudioTrack(projectId: number, outlineId: number, track: Exclude<AiTimelineLane, 'dialogue'>, sourceFile: string): any[] {
    const ext = (path.extname(sourceFile) || '.wav').toLowerCase().replace(/[^.a-z0-9]/g, '')
    const rel = `ai-projects/${projectId}/audio/${outlineId}-${track}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`
    const abs = path.join(this.root, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.copyFileSync(sourceFile, abs)
    try {
      return inTransaction(this.db, () => {
        this.history.record(projectId, '新增音轨', undefined, { tracks: 'all' })
        const result = this.db.prepare("INSERT INTO ai_shot_audio_tracks(project_id, outline_id, track, name, rel_path, cast_ids, created_at) VALUES(?,?,?,?,?,'[]',?)")
          .run(projectId, outlineId, track, path.basename(sourceFile), rel, new Date().toISOString())
        this.timeline.addTrackClip(projectId, Number(result.lastInsertRowid))
        return this.listShotAudioTracks(projectId, outlineId)
      })
    } catch (error) {
      try { fs.rmSync(abs, { force: true }) } catch {}
      throw error
    }
  }

  listShotAudioTracks(projectId: number, outlineId: number): any[] {
    return this.db.prepare('SELECT id, project_id AS projectId, outline_id AS outlineId, track, name, rel_path AS relPath, volume, created_at AS createdAt FROM ai_shot_audio_tracks WHERE project_id = ? AND outline_id = ? ORDER BY id').all(projectId, outlineId) as any[]
  }

  addShotKeyframes(projectId: number, outlineId: number, files: string[]): AiOutlineBundle | null {
    const row = this.db.prepare('SELECT keyframes_json FROM ai_outline_shots WHERE outline_id = ? AND project_id = ?').get(outlineId, projectId) as { keyframes_json: string } | undefined
    if (!row) return null
    const list = parseJson<any[]>(row.keyframes_json, [])
    const stamp = Date.now()
    files.forEach((file, index) => {
      if (!fs.existsSync(file)) return
      const ext = (path.extname(file) || '.png').toLowerCase().replace(/[^.a-z0-9]/g, '')
      const rel = `ai-projects/${projectId}/frames/key-${outlineId}-${stamp}-${index}${ext}`
      const abs = path.join(this.root, rel)
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.copyFileSync(file, abs)
      list.push({ rel, tsMs: null })
    })
    const now = new Date().toISOString()
    this.db.prepare('UPDATE ai_outline_shots SET keyframes_json = ?, updated_at = ? WHERE outline_id = ? AND project_id = ?').run(JSON.stringify(list), now, outlineId, projectId)
    this.db.prepare('UPDATE ai_projects SET updated_at = ? WHERE id = ?').run(now, projectId)
    return this.getAiOutlineBundle(projectId)
  }

  removeShotAudioTrack(projectId: number, trackId: number): boolean {
    const row = this.db.prepare('SELECT rel_path FROM ai_shot_audio_tracks WHERE id = ? AND project_id = ?').get(trackId, projectId) as { rel_path: string } | undefined
    if (!row) return false
    const removed = inTransaction(this.db, () => {
      this.history.record(projectId, '删除音轨', undefined, { tracks: 'all' })
      this.timeline.dropTrackClips(projectId, trackId)
      this.db.prepare('DELETE FROM ai_shot_audio_tracks WHERE id = ? AND project_id = ?').run(trackId, projectId)
      return true
    })
    if (removed) this.cleanupProjectFiles(projectId)
    return removed
  }

  setProjectCastVoice(projectId: number, castId: string, sourceFile: string | null): AiOutlineBundle | null {
    const row = this.db.prepare('SELECT voice_rel FROM ai_project_cast WHERE project_id = ? AND cast_id = ? AND removed = 0').get(projectId, castId) as { voice_rel: string | null } | undefined
    if (!row) return null
    let rel: string | null = null
    if (sourceFile) {
      const ext = (path.extname(sourceFile) || '.wav').toLowerCase().replace(/[^.a-z0-9]/g, '')
      const safeCast = castId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40)
      rel = `ai-projects/${projectId}/cast-voices/${safeCast}/${Date.now()}${ext}`
      const abs = path.join(this.root, rel)
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.copyFileSync(sourceFile, abs)
    }
    this.db.prepare('UPDATE ai_project_cast SET voice_rel = ?, updated_at = ? WHERE project_id = ? AND cast_id = ?')
      .run(rel, new Date().toISOString(), projectId, castId)
    if (row.voice_rel !== rel) this.cleanupProjectFiles(projectId)
    return this.getAiOutlineBundle(projectId)
  }

  setProjectCastVoiceSpec(projectId: number, castId: string, spec: AiCastVoice | null): AiOutlineBundle | null {
    const row = this.db.prepare('SELECT voice_rel FROM ai_project_cast WHERE project_id = ? AND cast_id = ? AND removed = 0').get(projectId, castId)
    if (!row) return null
    const voice = normalizeCastVoice(spec)
    this.db.prepare('UPDATE ai_project_cast SET voice_json = ?, updated_at = ? WHERE project_id = ? AND cast_id = ?')
      .run(voice ? JSON.stringify(voice) : null, new Date().toISOString(), projectId, castId)
    return this.getAiOutlineBundle(projectId)
  }

  addShotResult(input: {
    projectId: number
    outlineId: number
    platform?: string | null
    taskId?: string | null
    kind: 'image' | 'video'
    relPath: string
    adopted?: boolean
    rejected?: boolean
    promptHash?: string | null
    durationMs?: number | null
    batchId?: string | null
  }): number {
    const result = this.db.prepare('INSERT INTO ai_shot_results(project_id, outline_id, platform, task_id, kind, rel_path, adopted, rejected, prompt_hash, duration_ms, batch_id, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        input.projectId,
        input.outlineId,
        input.platform ?? null,
        input.taskId ?? null,
        input.kind,
        input.relPath,
        input.adopted ? 1 : 0,
        input.rejected ? 1 : 0,
        input.promptHash || '',
        input.durationMs == null ? null : Math.round(Number(input.durationMs) || 0),
        input.batchId || '',
        new Date().toISOString()
      )
    return Number(result.lastInsertRowid || 0)
  }

  /** 旧库没有候选标记：把每个镜头当前装配使用的视频结果补记为已采用，其余按最新一条补记。 */
  private migrateShotResultAdoption(): void {
    if (this.db.prepare("SELECT value FROM meta WHERE key = 'shot_results_adoption_v1'").get()) return
    const projects = this.db.prepare('SELECT DISTINCT project_id FROM ai_shot_results').all() as { project_id: number }[]
    const mark = this.db.prepare('UPDATE ai_shot_results SET adopted = ? WHERE id = ? AND project_id = ?')
    for (const { project_id } of projects) {
      let selections: Map<number, number | null>
      try { selections = this.edit.takeSelections(project_id) } catch { selections = new Map() }
      const shots = this.db.prepare("SELECT DISTINCT outline_id FROM ai_shot_results WHERE project_id = ? AND kind = 'video'").all(project_id) as { outline_id: number }[]
      for (const { outline_id } of shots) {
        const rows = this.db.prepare("SELECT id FROM ai_shot_results WHERE project_id = ? AND outline_id = ? AND kind = 'video' ORDER BY id DESC").all(project_id, outline_id) as { id: number }[]
        if (!rows.length) continue
        const selected = Number(selections.get(Number(outline_id)) || 0)
        const adoptedId = rows.some(row => Number(row.id) === selected) ? selected : Number(rows[0].id)
        for (const row of rows) mark.run(Number(row.id) === adoptedId ? 1 : 0, row.id, project_id)
      }
    }
    this.db.prepare("INSERT INTO meta(key, value) VALUES('shot_results_adoption_v1', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run()
  }

  projectShotResultRows(projectId: number): any[] {
    return this.db.prepare('SELECT id, project_id, outline_id, platform, task_id, kind, rel_path, adopted, rejected, prompt_hash, duration_ms, batch_id, created_at FROM ai_shot_results WHERE project_id = ? ORDER BY id DESC').all(projectId) as any[]
  }

  adoptShotResultSelection(projectId: number, outlineId: number, resultId: number): boolean {
    const row = this.db.prepare("SELECT id FROM ai_shot_results WHERE project_id = ? AND outline_id = ? AND id = ? AND kind = 'video'").get(projectId, outlineId, resultId)
    if (!row) return false
    inTransaction(this.db, () => {
      this.db.prepare("UPDATE ai_shot_results SET adopted = 0 WHERE project_id = ? AND outline_id = ? AND kind = 'video'").run(projectId, outlineId)
      this.db.prepare('UPDATE ai_shot_results SET adopted = 1, rejected = 0 WHERE id = ? AND project_id = ?').run(resultId, projectId)
    })
    return true
  }

  rejectShotResult(projectId: number, resultId: number, rejected: boolean): boolean {
    const row = this.db.prepare("SELECT id, adopted FROM ai_shot_results WHERE project_id = ? AND id = ? AND kind = 'video'").get(projectId, resultId) as { id: number; adopted: number } | undefined
    if (!row) return false
    if (rejected && Number(row.adopted) === 1) throw new Error('已采用的候选不能标记为淘汰，请先采用其他候选')
    this.db.prepare('UPDATE ai_shot_results SET rejected = ? WHERE id = ? AND project_id = ?').run(rejected ? 1 : 0, resultId, projectId)
    return true
  }

  updateShotResultMeta(projectId: number, resultId: number, patch: { durationMs?: number | null; promptHash?: string | null; batchId?: string | null }): void {
    const row = this.db.prepare('SELECT id FROM ai_shot_results WHERE project_id = ? AND id = ?').get(projectId, resultId)
    if (!row) return
    if (patch.durationMs !== undefined) this.db.prepare('UPDATE ai_shot_results SET duration_ms = ? WHERE id = ? AND project_id = ?').run(patch.durationMs == null ? null : Math.round(Number(patch.durationMs) || 0), resultId, projectId)
    if (patch.promptHash !== undefined) this.db.prepare('UPDATE ai_shot_results SET prompt_hash = ? WHERE id = ? AND project_id = ?').run(String(patch.promptHash || ''), resultId, projectId)
    if (patch.batchId !== undefined) this.db.prepare('UPDATE ai_shot_results SET batch_id = ? WHERE id = ? AND project_id = ?').run(String(patch.batchId || ''), resultId, projectId)
  }

  /** 每批抽卡最多保留若干条未采用候选，已采用的不动；返回被清理的结果 id。 */
  pruneShotResultCandidates(projectId: number, outlineId: number, keepBatches = 2, keepUnadopted = 6): number[] {
    const rows = this.db.prepare("SELECT id, adopted, rejected, batch_id FROM ai_shot_results WHERE project_id = ? AND outline_id = ? AND kind = 'video' ORDER BY id DESC").all(projectId, outlineId) as { id: number; adopted: number; rejected: number; batch_id: string }[]
    const batches: string[] = []
    for (const row of rows) {
      if (Number(row.adopted) === 1) continue
      const key = String(row.batch_id || '')
      if (key && !batches.includes(key)) batches.push(key)
    }
    const staleBatches = new Set(batches.slice(Math.max(1, keepBatches)))
    const doomed: number[] = []
    const unadopted: number[] = []
    for (const row of rows) {
      const id = Number(row.id)
      if (Number(row.adopted) === 1 || Number(row.rejected) === 1) continue
      const batch = String(row.batch_id || '')
      if (batch && staleBatches.has(batch)) { doomed.push(id); continue }
      unadopted.push(id)
    }
    while (unadopted.length > Math.max(1, keepUnadopted)) {
      const id = unadopted.pop()
      if (id != null) doomed.push(id)
    }
    if (doomed.length) this.deleteShotResults(projectId, doomed)
    return doomed
  }

  saveShotResultFile(projectId: number, data: Buffer, ext: string): string {
    const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin'
    const sha = crypto.createHash('sha256').update(data).digest('hex')
    const rel = `ai-projects/${projectId}/results/${sha.slice(0, 32)}.${safeExt}`
    const target = path.join(this.root, rel)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    if (!fs.existsSync(target)) fs.writeFileSync(target, data)
    return rel
  }

  shotResults(projectId: number, outlineId: number): any[] {
    return this.db.prepare('SELECT * FROM ai_shot_results WHERE project_id = ? AND outline_id = ? ORDER BY id DESC').all(projectId, outlineId) as any[]
  }

  projectShotResults(projectId: number): { id: number; outline_id: number; kind: string }[] {
    return this.db.prepare('SELECT id, outline_id, kind FROM ai_shot_results WHERE project_id = ? ORDER BY id').all(projectId) as { id: number; outline_id: number; kind: string }[]
  }

  deleteShotResults(projectId: number, ids: number[]): number {
    const list = (Array.isArray(ids) ? ids : []).map(Number).filter(id => Number.isInteger(id) && id > 0)
    if (!list.length) return 0
    const rows = this.db.prepare(`SELECT id FROM ai_shot_results WHERE project_id = ? AND id IN (${list.map(() => '?').join(',')})`).all(projectId, ...list) as { id: number }[]
    for (const row of rows) this.db.prepare('DELETE FROM ai_shot_results WHERE id = ? AND project_id = ?').run(row.id, projectId)
    this.purgeResultStrips(projectId, rows.map(row => Number(row.id)))
    if (rows.length) this.cleanupProjectFiles(projectId)
    return rows.length
  }

  /** 胶片条是按结果重建的缓存；结果记录删除后立即清掉对应缓存目录，不等延迟清除。 */
  purgeResultStrips(projectId: number, resultIds: number[]): void {
    const ids = new Set((Array.isArray(resultIds) ? resultIds : []).map(Number).filter(id => Number.isInteger(id) && id > 0))
    if (!ids.size) return
    const stripsRoot = path.join(this.root, `ai-projects/${projectId}/strips`)
    let entries: fs.Dirent[] = []
    try { entries = fs.readdirSync(stripsRoot, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (!ids.has(Number(entry.name.split('-')[0]))) continue
      try { fs.rmSync(path.join(stripsRoot, entry.name), { recursive: true, force: true }) } catch {}
    }
  }

  shotResultCounts(projectId: number): { outlineId: number; count: number }[] {
    return this.db.prepare('SELECT outline_id AS outlineId, COUNT(*) AS count FROM ai_shot_results WHERE project_id = ? GROUP BY outline_id').all(projectId) as { outlineId: number; count: number }[]
  }

  /** 删除项目目录下不再被任何项目记录（含撤销历史与重做栈）引用的文件；被历史引用的文件保留到历史淘汰。 */
  cleanupProjectFiles(projectId?: number): { removed: number; freedBytes: number } {
    const projects = projectId == null
      ? this.db.prepare('SELECT id FROM ai_projects').all() as { id: number }[]
      : (this.db.prepare('SELECT id FROM ai_projects WHERE id = ?').get(Number(projectId)) ? [{ id: Number(projectId) }] : [])
    let removed = 0
    let freedBytes = 0
    for (const project of projects) {
      const pid = Number(project.id)
      const prefix = `ai-projects/${pid}/`
      const shotIds = new Set((this.db.prepare('SELECT outline_id FROM ai_outline_shots WHERE project_id = ?').all(pid) as { outline_id: number }[]).map(row => Number(row.outline_id)))
      const staleResults = this.db.prepare(`
        SELECT id FROM ai_shot_results
        WHERE project_id = ? AND outline_id NOT IN (SELECT outline_id FROM ai_outline_shots WHERE project_id = ?)
      `).all(pid, pid) as { id: number }[]
      if (staleResults.length) {
        const staleIds = staleResults.map(row => Number(row.id))
        const del = this.db.prepare('DELETE FROM ai_shot_results WHERE id = ? AND project_id = ?')
        for (const id of staleIds) del.run(id, pid)
        this.purgeResultStrips(pid, staleIds)
      }
      const refs = new Set<string>()
      const add = (rel: unknown) => {
        if (typeof rel !== 'string' || !rel) return
        const clean = rel.split(String.fromCharCode(92)).join('/')
        if (clean.startsWith(prefix)) refs.add(clean)
      }
      for (const row of this.db.prepare('SELECT first_rel, last_rel, keyframes_json FROM ai_outline_shots WHERE project_id = ?').all(pid) as any[]) {
        add(row.first_rel)
        add(row.last_rel)
        for (const keyframe of parseJson<any[]>(row.keyframes_json, [])) add(keyframe?.rel)
      }
      for (const row of this.db.prepare('SELECT outline_id, rel_path FROM ai_shot_results WHERE project_id = ?').all(pid) as any[]) {
        if (shotIds.has(Number(row.outline_id))) add(row.rel_path)
      }
      for (const row of this.db.prepare('SELECT rel_path FROM ai_shot_audio_tracks WHERE project_id = ?').all(pid) as any[]) add(row.rel_path)
      for (const rel of this.timeline.referencedFiles(pid)) add(rel)
      for (const row of this.db.prepare('SELECT refs_json, voice_rel FROM ai_project_cast WHERE project_id = ? AND removed = 0').all(pid) as any[]) {
        add(row.voice_rel)
        for (const item of parseJson<any[]>(row.refs_json, [])) add(castRefRel(normalizeCastRef(item)))
      }
      for (const row of this.db.prepare('SELECT source_rel_path FROM ai_project_assets WHERE project_id = ?').all(pid) as any[]) add(row.source_rel_path)
      for (const row of this.db.prepare('SELECT first_rel, last_rel, keyframes_json FROM ai_plan_draft_shots WHERE project_id = ?').all(pid) as any[]) {
        add(row.first_rel)
        add(row.last_rel)
        for (const keyframe of parseJson<any[]>(row.keyframes_json, [])) add(keyframe?.rel)
      }
      const collectFromJson = (raw: unknown) => {
        if (typeof raw !== 'string' || !raw.trim()) return
        const visit = (value: unknown) => {
          if (typeof value === 'string') { add(value); return }
          if (Array.isArray(value)) { for (const item of value) visit(item); return }
          if (value && typeof value === 'object') for (const item of Object.values(value as Record<string, unknown>)) visit(item)
        }
        const parsed = parseJson<unknown>(raw, undefined)
        if (parsed !== undefined) visit(parsed)
        else for (const match of raw.split(String.fromCharCode(92)).join('/').matchAll(/ai-projects\/\d+\/[A-Za-z0-9_./-]+/g)) add(match[0])
      }
      for (const row of this.db.prepare('SELECT edit_before, edit_after, timeline_before, timeline_after, state_before, state_after FROM ai_project_history WHERE project_id = ?').all(pid) as any[]) {
        collectFromJson(row.edit_before)
        collectFromJson(row.edit_after)
        collectFromJson(row.timeline_before)
        collectFromJson(row.timeline_after)
        collectFromJson(row.state_before)
        collectFromJson(row.state_after)
      }
      for (const row of this.db.prepare('SELECT doc_json, undo_json, redo_json FROM ai_edit_docs WHERE project_id = ?').all(pid) as any[]) {
        collectFromJson(row.doc_json)
        collectFromJson(row.undo_json)
        collectFromJson(row.redo_json)
      }
      for (const row of this.db.prepare('SELECT undo_json, redo_json FROM ai_timeline_state WHERE project_id = ?').all(pid) as any[]) {
        collectFromJson(row.undo_json)
        collectFromJson(row.redo_json)
      }
      for (const row of this.db.prepare('SELECT snapshot_json FROM ai_agent_undo WHERE project_id = ?').all(pid) as any[]) {
        collectFromJson(row.snapshot_json)
      }
      const files = new Set<string>()
      for (const dir of ['frames', 'results', 'audio', 'cast-voices', 'cast-refs', 'timeline', 'imports']) this.collectProjectFiles(`ai-projects/${pid}/${dir}`, files)
      for (const rel of files) {
        if (refs.has(rel)) continue
        const abs = path.join(this.root, rel)
        let bytes = 0
        try { bytes = fs.statSync(abs).size } catch {}
        try { fs.rmSync(abs, { force: true }) } catch { continue }
        removed += 1
        freedBytes += bytes
      }
      // 预览是可重渲产物：只保留最新一份（mp4 与其 srt）；终版、封面与抓帧不清理
      const previewRoot = `ai-projects/${pid}/renders`
      const previewFiles: string[] = []
      try {
        for (const entry of fs.readdirSync(path.join(this.root, previewRoot), { withFileTypes: true })) {
          if (entry.isFile() && /^preview-\d+\.(mp4|srt)$/.test(entry.name)) previewFiles.push(`${previewRoot}/${entry.name}`)
        }
      } catch {}
      const latestStamp = previewFiles.reduce((max, rel) => Math.max(max, Number(/preview-(\d+)/.exec(rel)?.[1] || 0)), 0)
      for (const rel of previewFiles) {
        if (Number(/preview-(\d+)/.exec(rel)?.[1] || 0) >= latestStamp) continue
        const abs = path.join(this.root, rel)
        let bytes = 0
        try { bytes = fs.statSync(abs).size } catch {}
        try { fs.rmSync(abs, { force: true }) } catch { continue }
        removed += 1
        freedBytes += bytes
      }
      const liveResults = new Set((this.db.prepare('SELECT id FROM ai_shot_results WHERE project_id = ?').all(pid) as { id: number }[]).map(row => String(row.id)))
      const stripsRoot = path.join(this.root, `ai-projects/${pid}/strips`)
      let stripEntries: fs.Dirent[] = []
      try { stripEntries = fs.readdirSync(stripsRoot, { withFileTypes: true }) } catch {}
      for (const entry of stripEntries) {
        if (!entry.isDirectory() || liveResults.has(entry.name.split('-')[0])) continue
        try { fs.rmSync(path.join(stripsRoot, entry.name), { recursive: true, force: true }) } catch {}
      }
    }
    return { removed, freedBytes }
  }

  private collectProjectFiles(dir: string, out: Set<string>, filter?: (rel: string) => boolean): void {
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(path.join(this.root, dir), { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) this.collectProjectFiles(rel, out, filter)
      else if (entry.isFile() && (!filter || filter(rel))) out.add(rel)
    }
  }

  savePlatformTask(record: any): any {
    const now = new Date().toISOString()
    this.db.prepare(`INSERT INTO platform_tasks(platform, task_id, project_id, outline_id, kind, input_json, state, urls_json, paths_json, message, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(platform, task_id) DO UPDATE SET project_id = excluded.project_id, outline_id = excluded.outline_id, kind = excluded.kind,
        input_json = excluded.input_json, state = excluded.state, urls_json = excluded.urls_json, paths_json = excluded.paths_json, message = excluded.message, updated_at = excluded.updated_at`)
      .run(record.platform, record.taskId, record.projectId ?? null, record.outlineId ?? null, record.kind || 'video',
        JSON.stringify(record.input || {}), record.state || 'submitted', JSON.stringify(record.urls || []), JSON.stringify(record.paths || []), record.message || null, now, now)
    return this.platformTask(record.platform, record.taskId)
  }

  platformTask(platform: string, taskId: string): any | null {
    const row = this.db.prepare('SELECT * FROM platform_tasks WHERE platform = ? AND task_id = ?').get(platform, taskId) as any
    if (!row) return null
    return {
      id: row.id, platform: row.platform, taskId: row.task_id, projectId: row.project_id, outlineId: row.outline_id, kind: row.kind,
      input: parseJson<any>(row.input_json, {}), state: row.state, urls: parseJson<string[]>(row.urls_json, []),
      paths: parseJson<string[]>(row.paths_json, []), message: row.message, createdAt: row.created_at, updatedAt: row.updated_at
    }
  }

  updatePlatformTask(platform: string, taskId: string, patch: { state?: string; urls?: string[]; paths?: string[]; message?: string | null }): any | null {
    const current = this.platformTask(platform, taskId)
    if (!current) return null
    this.db.prepare('UPDATE platform_tasks SET state = ?, urls_json = ?, paths_json = ?, message = ?, updated_at = ? WHERE platform = ? AND task_id = ?')
      .run(patch.state || current.state, JSON.stringify(patch.urls || current.urls), JSON.stringify(patch.paths || current.paths), patch.message ?? current.message, new Date().toISOString(), platform, taskId)
    return this.platformTask(platform, taskId)
  }

  platformTasks(limit = 20): any[] {
    const rows = this.db.prepare('SELECT * FROM platform_tasks ORDER BY id DESC LIMIT ?').all(Math.max(1, Number(limit) || 20)) as any[]
    return rows.map(row => ({
      id: row.id, platform: row.platform, taskId: row.task_id, projectId: row.project_id, outlineId: row.outline_id, kind: row.kind,
      state: row.state, urls: parseJson<string[]>(row.urls_json, []), paths: parseJson<string[]>(row.paths_json, []),
      message: row.message, createdAt: row.created_at, updatedAt: row.updated_at
    }))
  }

  toolApprovals(): any[] {
    return this.db.prepare('SELECT * FROM tool_approvals ORDER BY id').all() as any[]
  }

  toolApproved(projectId: number, tool: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM tool_approvals WHERE project_id IN (?, 0) AND tool = ?').get(projectId, tool)
  }

  saveToolApproval(projectId: number, tool: string, scope: string): void {
    const owner = scope === 'always' ? 0 : projectId
    this.db.prepare('INSERT INTO tool_approvals(project_id, tool, scope, created_at) VALUES(?,?,?,?) ON CONFLICT(project_id, tool) DO UPDATE SET scope = excluded.scope, created_at = excluded.created_at')
      .run(owner, tool, scope, new Date().toISOString())
  }

  clearToolApproval(id: number): any[] {
    this.db.prepare('DELETE FROM tool_approvals WHERE id = ?').run(id)
    return this.toolApprovals()
  }

  snapshotAiProject(projectId: number): Record<string, unknown> | null {
    const project = this.db.prepare('SELECT * FROM ai_projects WHERE id = ?').get(projectId) as any
    if (!project) return null
    return {
      project: {
        name: project.name, project_type: project.project_type, target_model: project.target_model,
        aspect_ratio: project.aspect_ratio, resolution: project.resolution, note: project.note,
        chat_model_id: project.chat_model_id || '', image_route_id: project.image_route_id || '',
        video_route_id: project.video_route_id || '', audio_route_id: project.audio_route_id || '',
        video_prompt_profile: project.video_prompt_profile || '', video_audio_mode: project.video_audio_mode || '',
        series_id: project.series_id ?? null, episode_no: project.episode_no ?? null
      },
      nodes: this.db.prepare('SELECT * FROM ai_outline_nodes WHERE project_id = ?').all(projectId),
      shots: this.db.prepare('SELECT * FROM ai_outline_shots WHERE project_id = ?').all(projectId),
      cast: this.db.prepare('SELECT * FROM ai_project_cast WHERE project_id = ?').all(projectId),
      results: this.db.prepare('SELECT * FROM ai_shot_results WHERE project_id = ?').all(projectId),
      tracks: this.db.prepare('SELECT * FROM ai_shot_audio_tracks WHERE project_id = ?').all(projectId),
      editDoc: this.db.prepare('SELECT * FROM ai_edit_docs WHERE project_id = ?').get(projectId) || null,
      reviews: this.db.prepare('SELECT * FROM ai_review_runs WHERE project_id = ?').all(projectId),
      decisions: this.db.prepare('SELECT * FROM ai_review_decisions WHERE project_id = ?').all(projectId),
      timeline: this.timeline.exportSnapshot(projectId)
    }
  }

  restoreAiProjectSnapshot(projectId: number, snapshot: any): boolean {
    if (!snapshot || typeof snapshot !== 'object') return false
    const project = snapshot.project
    if (!project) return false
    const now = new Date().toISOString()
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM ai_outline_nodes WHERE project_id = ?').run(projectId)
      this.db.prepare('DELETE FROM ai_outline_shots WHERE project_id = ?').run(projectId)
      this.db.prepare('DELETE FROM ai_project_cast WHERE project_id = ?').run(projectId)
      this.db.prepare(`UPDATE ai_projects SET name=?, project_type=?, target_model=?, aspect_ratio=?, resolution=?, note=?,
        chat_model_id=COALESCE(?, chat_model_id), image_route_id=COALESCE(?, image_route_id),
        video_route_id=COALESCE(?, video_route_id), audio_route_id=COALESCE(?, audio_route_id),
        video_prompt_profile=?, video_audio_mode=?, series_id=?, episode_no=?, updated_at=? WHERE id=?`)
        .run(project.name, project.project_type, project.target_model, project.aspect_ratio, project.resolution, project.note,
          project.chat_model_id ?? null, project.image_route_id ?? null, project.video_route_id ?? null, project.audio_route_id ?? null,
          project.video_prompt_profile ?? '', project.video_audio_mode ?? '', project.series_id ?? null, project.episode_no ?? null, now, projectId)
      const node = this.db.prepare('INSERT INTO ai_outline_nodes(id, project_id, parent_id, kind, sort, title, synopsis, environment, scene_space, scene_blocking, scene_wardrobe, scene_props, scene_lighting, scene_time, source_asset_id, source_kind, refs_json, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      for (const row of Array.isArray(snapshot.nodes) ? snapshot.nodes : []) {
        node.run(row.id, projectId, row.parent_id, row.kind, row.sort, row.title, row.synopsis, row.environment ?? null, row.scene_space ?? null, row.scene_blocking ?? null, row.scene_wardrobe ?? null, row.scene_props ?? null, row.scene_lighting ?? null, row.scene_time ?? null, row.source_asset_id, row.source_kind, row.refs_json, row.created_at, row.updated_at)
      }
      const shot = this.db.prepare('INSERT INTO ai_outline_shots(outline_id, project_id, source_asset_id, title, duration_ms, first_rel, last_rel, first_cleared, last_cleared, keyframes_json, positive_prompt, negative_prompt, audio_note, before_state, after_state, must_json, forbid_json, dialogue_json, direction_json, continuity, script_refs_json, description, characters_json, dialogue, asset_name, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      for (const row of Array.isArray(snapshot.shots) ? snapshot.shots : []) {
        shot.run(row.outline_id, projectId, row.source_asset_id, row.title, row.duration_ms, row.first_rel, row.last_rel, row.first_cleared ?? 0, row.last_cleared ?? 0, row.keyframes_json, row.positive_prompt, row.negative_prompt, row.audio_note, row.before_state ?? null, row.after_state ?? null, row.must_json ?? null, row.forbid_json ?? null, row.dialogue_json ?? '[]', row.direction_json ?? '{}', row.continuity ?? null, row.script_refs_json, row.description ?? null, row.characters_json ?? '[]', row.dialogue ?? null, row.asset_name ?? null, row.created_at, row.updated_at)
      }
      const cast = this.db.prepare('INSERT INTO ai_project_cast(project_id, cast_id, name, description, voice_json, voice_rel, refs_json, source, removed, sort, kind, scene_node_id, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      for (const row of Array.isArray(snapshot.cast) ? snapshot.cast : []) {
        const legacy = row.voice_spec ? legacyCastVoice(row.voice_spec) : null
        cast.run(projectId, row.cast_id, row.name, row.description, row.voice_json ?? (legacy ? JSON.stringify(legacy) : null), row.voice_rel ?? null, row.refs_json ?? '[]', row.source, row.removed, row.sort, row.kind || 'role', row.scene_node_id ?? null, row.created_at, row.updated_at)
      }
      this.db.prepare('DELETE FROM ai_edit_docs WHERE project_id = ?').run(projectId)
      const editDoc = snapshot.editDoc
      if (editDoc && typeof editDoc === 'object') {
        this.db.prepare('INSERT INTO ai_edit_docs(project_id, version, doc_json, updated_at, render_json) VALUES(?,?,?,?,?)')
          .run(projectId, Number(editDoc.version) || 0, String(editDoc.doc_json || ''), String(editDoc.updated_at || now), typeof editDoc.render_json === 'string' ? editDoc.render_json : null)
      }
      this.db.prepare('DELETE FROM ai_review_decisions WHERE project_id = ?').run(projectId)
      this.db.prepare('DELETE FROM ai_review_runs WHERE project_id = ?').run(projectId)
      const insertRun = this.db.prepare('INSERT INTO ai_review_runs(id, project_id, kind, edit_version, model, findings_json, warnings_json, coverage_json, created_at) VALUES(?,?,?,?,?,?,?,?,?)')
      for (const row of Array.isArray(snapshot.reviews) ? snapshot.reviews : []) {
        insertRun.run(row.id, projectId, row.kind === 'generate' ? 'generate' : 'edit', row.edit_version, row.model ?? null, row.findings_json ?? '[]', row.warnings_json ?? '[]', row.coverage_json ?? '[]', row.created_at)
      }
      const insertDecision = this.db.prepare('INSERT INTO ai_review_decisions(id, project_id, run_id, finding_key, status, reason, updated_at) VALUES(?,?,?,?,?,?,?)')
      for (const row of Array.isArray(snapshot.decisions) ? snapshot.decisions : []) {
        insertDecision.run(row.id, projectId, row.run_id, row.finding_key, row.status, row.reason ?? '', row.updated_at)
      }
      // 结果与音轨只补回本轮被删的记录，不删除本轮新增的行，也不动磁盘文件；id 被复用或同一条记录已存在时跳过或换新 id。
      const sameResult = this.db.prepare('SELECT 1 FROM ai_shot_results WHERE project_id = ? AND outline_id = ? AND kind = ? AND rel_path = ? AND created_at = ? LIMIT 1')
      const resultIdTaken = this.db.prepare('SELECT 1 FROM ai_shot_results WHERE id = ?')
      const insertResult = this.db.prepare('INSERT INTO ai_shot_results(id, project_id, outline_id, platform, task_id, kind, rel_path, created_at) VALUES(?,?,?,?,?,?,?,?)')
      const insertResultFresh = this.db.prepare('INSERT INTO ai_shot_results(project_id, outline_id, platform, task_id, kind, rel_path, created_at) VALUES(?,?,?,?,?,?,?)')
      for (const row of Array.isArray(snapshot.results) ? snapshot.results : []) {
        if (sameResult.get(projectId, row.outline_id, row.kind, row.rel_path, row.created_at)) continue
        if (resultIdTaken.get(row.id)) insertResultFresh.run(projectId, row.outline_id, row.platform ?? null, row.task_id ?? null, row.kind, row.rel_path, row.created_at)
        else insertResult.run(row.id, projectId, row.outline_id, row.platform ?? null, row.task_id ?? null, row.kind, row.rel_path, row.created_at)
      }
      const sameTrack = this.db.prepare('SELECT 1 FROM ai_shot_audio_tracks WHERE project_id = ? AND outline_id = ? AND track = ? AND rel_path = ? AND created_at = ? LIMIT 1')
      const trackIdTaken = this.db.prepare('SELECT 1 FROM ai_shot_audio_tracks WHERE id = ?')
      const insertTrack = this.db.prepare('INSERT INTO ai_shot_audio_tracks(id, project_id, outline_id, track, name, rel_path, cast_ids, volume, created_at) VALUES(?,?,?,?,?,?,?,?,?)')
      const insertTrackFresh = this.db.prepare('INSERT INTO ai_shot_audio_tracks(project_id, outline_id, track, name, rel_path, cast_ids, volume, created_at) VALUES(?,?,?,?,?,?,?,?)')
      for (const row of Array.isArray(snapshot.tracks) ? snapshot.tracks : []) {
        if (sameTrack.get(projectId, row.outline_id, row.track, row.rel_path, row.created_at)) continue
        const castIds = row.cast_ids ?? '[]'
        if (trackIdTaken.get(row.id)) insertTrackFresh.run(projectId, row.outline_id, row.track, row.name ?? '', row.rel_path, castIds, row.volume ?? 1, row.created_at)
        else insertTrack.run(row.id, projectId, row.outline_id, row.track, row.name ?? '', row.rel_path, castIds, row.volume ?? 1, row.created_at)
      }
      if (snapshot.timeline) this.timeline.restoreSnapshot(projectId, snapshot.timeline)
      for (const row of Array.isArray(snapshot.tracks) ? snapshot.tracks : []) {
        this.timeline.addTrackClip(projectId, Number(row.id))
      }
      this.db.exec('COMMIT')
      return true
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private syncSceneCast(projectId: number): void {
    const scenes = this.db.prepare("SELECT id, title, synopsis, environment, sort FROM ai_outline_nodes WHERE project_id = ? AND kind = 'scene' ORDER BY sort, id").all(projectId) as { id: number; title: string; synopsis: string | null; environment: string | null; sort: number }[]
    const now = new Date().toISOString()
    const ids = new Set(scenes.map(scene => `scene:${scene.id}`))
    const upsert = this.db.prepare(`
      INSERT INTO ai_project_cast(project_id, cast_id, name, description, source, removed, sort, kind, scene_node_id, created_at, updated_at)
      VALUES(?,?,?,?, 'manual', 0, ?, 'scene', ?, ?, ?)
      ON CONFLICT(project_id, cast_id) DO UPDATE SET name = excluded.name, description = excluded.description,
        sort = excluded.sort, scene_node_id = excluded.scene_node_id, removed = 0, updated_at = excluded.updated_at
    `)
    for (const scene of scenes) {
      upsert.run(projectId, `scene:${scene.id}`, scene.title || `场${scene.id}`, scene.environment || scene.synopsis || null, scene.sort, scene.id, now, now)
    }
    const rows = this.db.prepare("SELECT cast_id FROM ai_project_cast WHERE project_id = ? AND kind = 'scene'").all(projectId) as { cast_id: string }[]
    const remove = this.db.prepare('DELETE FROM ai_project_cast WHERE project_id = ? AND cast_id = ?')
    for (const row of rows) if (row.cast_id.startsWith('scene:') && !ids.has(row.cast_id)) remove.run(projectId, row.cast_id)
  }

  addProjectCastRef(projectId: number, castId: string, sourceFile: string, meta: { view?: AiCastView | null; sheet?: boolean } = {}): AiOutlineBundle | null {
    const row = this.db.prepare('SELECT refs_json, kind, name, description FROM ai_project_cast WHERE project_id = ? AND cast_id = ? AND removed = 0').get(projectId, castId) as { refs_json: string; kind: string; name: string | null; description: string | null } | undefined
    if (!row) return null
    const ext = (path.extname(sourceFile) || '.png').toLowerCase().replace(/[^.a-z0-9]/g, '')
    const safeCast = castId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40)
    const rel = `ai-projects/${projectId}/cast-refs/${safeCast}/${Date.now()}${ext}`
    const abs = path.join(this.root, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.copyFileSync(sourceFile, abs)
    const refs = (() => {
      try {
        const list = JSON.parse(row.refs_json || '[]')
        return Array.isArray(list) ? list.map(normalizeCastRef).filter((item): item is string | AiCastRef => Boolean(item)) : []
      } catch { return [] }
    })()
    const explicitView = meta.view === 'head' || meta.view === 'front' || meta.view === 'side' || meta.view === 'back' ? meta.view : null
    let sheet = meta.sheet === true
    if (!sheet && !explicitView && row.kind === 'role' && !isGroupCastRole(row)) {
      const size = readImageSize(fs.readFileSync(abs)) || { width: 0, height: 0 }
      if (size.width && size.height && size.width / size.height >= 0.95) sheet = true
    }
    refs.push({ relPath: rel, view: explicitView, sheet })
    this.db.prepare('UPDATE ai_project_cast SET refs_json = ?, updated_at = ? WHERE project_id = ? AND cast_id = ?')
      .run(JSON.stringify(refs), new Date().toISOString(), projectId, castId)
    return this.getAiOutlineBundle(projectId)
  }

  removeProjectCastRef(projectId: number, castId: string, relPath: string): AiOutlineBundle | null {
    const row = this.db.prepare('SELECT refs_json FROM ai_project_cast WHERE project_id = ? AND cast_id = ? AND removed = 0').get(projectId, castId) as { refs_json: string } | undefined
    if (!row) return null
    const refs = (() => {
      try {
        const list = JSON.parse(row.refs_json || '[]')
        return Array.isArray(list) ? list.map(normalizeCastRef).filter((item): item is string | AiCastRef => Boolean(item)) : []
      } catch { return [] }
    })().filter(item => castRefRel(item) !== relPath)
    this.db.prepare('UPDATE ai_project_cast SET refs_json = ?, updated_at = ? WHERE project_id = ? AND cast_id = ?')
      .run(JSON.stringify(refs), new Date().toISOString(), projectId, castId)
    this.cleanupProjectFiles(projectId)
    return this.getAiOutlineBundle(projectId)
  }

  addProjectCast(projectId: number, input: AiProjectCastInput): AiOutlineBundle | null {
    const project = this.db.prepare('SELECT id FROM ai_projects WHERE id = ?').get(projectId)
    if (!project) return null
    const castId = String(input.castId || `manual-${Date.now()}`)
    const existing = this.db.prepare('SELECT kind, voice_json FROM ai_project_cast WHERE project_id = ? AND cast_id = ?').get(projectId, castId) as { kind: string; voice_json: string | null } | undefined
    if (castId.startsWith('scene:')) {
      if (!existing) throw new Error('场次自动生成的场景角色不能手工新增；新增场景角色请换一个 castId')
      if (input.kind && input.kind !== 'scene') throw new Error('场次自动生成的场景角色不能改类别')
    }
    const kind = input.kind === 'prop' || input.kind === 'role' || input.kind === 'scene' ? input.kind : (existing?.kind || 'role')
    const voice = input.voiceSpec === undefined ? parseCastVoice(existing?.voice_json) : normalizeCastVoice(input.voiceSpec)
    const now = new Date().toISOString()
    this.db.prepare(`
      INSERT INTO ai_project_cast(project_id, cast_id, name, description, voice_json, source, removed, sort, kind, created_at, updated_at)
      VALUES(?,?,?,?,?,'manual',?,0,?,?,?)
      ON CONFLICT(project_id, cast_id) DO UPDATE SET name = excluded.name, description = excluded.description,
        voice_json = excluded.voice_json,
        removed = 0, kind = excluded.kind, updated_at = excluded.updated_at
    `).run(projectId, castId, input.name || castId, input.description || null, voice ? JSON.stringify(voice) : null, 0, kind, now, now)
    this.db.prepare('UPDATE ai_projects SET updated_at = ? WHERE id = ?').run(now, projectId)
    return this.getAiOutlineBundle(projectId)
  }

  private closed = false

  close(): void {
    if (this.closed) return
    this.closed = true
    checkpointDb(this.db, 'TRUNCATE')
    this.db.close()
  }
}
