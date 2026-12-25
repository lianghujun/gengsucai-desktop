import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { mediaUrl } from '../shared/media-url'
import { normalizeCastVoice, normalizeSeriesVisualText } from '../shared/ai'
import type { AiCastRef, AiSeriesCast, AiSeriesEpisode, AiSeriesSummary } from '../shared/ai'
import { parseList } from './json-util'

interface SeriesRow {
  id: number
  name: string
  note: string
  worldview: string
  visual_json: string
  visual_text: string
  cast_seeded: number
  created_at: string
  updated_at: string
}

interface SeriesCastRow {
  series_id: number
  cast_id: string
  name: string
  description: string | null
  voice_json: string | null
  voice_rel: string | null
  refs_json: string
  sort: number
  kind: string
  created_at: string
  updated_at: string
}

export interface SeriesCastInput {
  castId?: string
  name: string
  kind?: 'role' | 'prop'
  description?: string | null
  voiceSpec?: unknown
}

function parseObject(raw: unknown): Record<string, unknown> {
  try {
    const value = JSON.parse(String(raw || '{}'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function refRel(item: string | AiCastRef): string {
  return typeof item === 'string' ? item : String(item?.relPath || '')
}

function safeSegment(value: string, fallback = 'cast'): string {
  const text = String(value || '').replace(/[^\w.-]+/g, '_').replace(/^[._-]+|[._-]+$/g, '').slice(0, 60)
  return text || fallback
}

function fileHash(abs: string): string {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex')
  } catch {
    return ''
  }
}

export function syncDefaultEpisodeTitle(db: DatabaseSync, projectId: number): void {
  const project = db.prepare('SELECT episode_no FROM ai_projects WHERE id = ?').get(projectId) as { episode_no: number | null } | undefined
  const episodeNo = Number(project?.episode_no) || 0
  if (episodeNo < 1) return
  const episodes = db.prepare("SELECT id, title FROM ai_outline_nodes WHERE project_id = ? AND kind = 'episode'").all(projectId) as { id: number; title: string | null }[]
  if (episodes.length !== 1) return
  const current = String(episodes[0].title || '').trim()
  if (!current || !/^第\s*\d+\s*集$/.test(current)) return
  const next = `第 ${episodeNo} 集`
  if (current === next) return
  db.prepare('UPDATE ai_outline_nodes SET title = ?, updated_at = ? WHERE id = ?').run(next, new Date().toISOString(), episodes[0].id)
}

export class SeriesStore {
  constructor(private readonly db: DatabaseSync, private readonly root: string) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ai_series (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `)
    const cols = new Set((this.db.prepare('PRAGMA table_info(ai_series)').all() as { name: string }[]).map(column => column.name))
    if (!cols.has('worldview')) this.db.exec("ALTER TABLE ai_series ADD COLUMN worldview TEXT NOT NULL DEFAULT ''")
    if (!cols.has('visual_json')) this.db.exec("ALTER TABLE ai_series ADD COLUMN visual_json TEXT NOT NULL DEFAULT '{}'")
    if (!cols.has('visual_text')) {
      this.db.exec("ALTER TABLE ai_series ADD COLUMN visual_text TEXT NOT NULL DEFAULT ''")
      const legacy = this.db.prepare("SELECT id, visual_json FROM ai_series WHERE visual_text = '' AND visual_json NOT IN ('', '{}')").all() as { id: number; visual_json: string }[]
      const backfill = this.db.prepare('UPDATE ai_series SET visual_text = ? WHERE id = ?')
      for (const row of legacy) backfill.run(normalizeSeriesVisualText(parseObject(row.visual_json)), row.id)
    }
    if (!cols.has('cast_seeded')) this.db.exec('ALTER TABLE ai_series ADD COLUMN cast_seeded INTEGER NOT NULL DEFAULT 0')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ai_series_cast (
        series_id INTEGER NOT NULL,
        cast_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        voice_json TEXT,
        voice_rel TEXT,
        refs_json TEXT NOT NULL DEFAULT '[]',
        sort INTEGER NOT NULL DEFAULT 0,
        kind TEXT NOT NULL DEFAULT 'role',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(series_id, cast_id)
      );
    `)
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_ai_series_cast_series ON ai_series_cast(series_id, sort)')
    const projectCols = this.db.prepare('PRAGMA table_info(ai_projects)').all() as { name: string }[]
    if (!projectCols.some(column => column.name === 'series_id')) this.db.exec('ALTER TABLE ai_projects ADD COLUMN series_id INTEGER')
    if (!projectCols.some(column => column.name === 'episode_no')) this.db.exec('ALTER TABLE ai_projects ADD COLUMN episode_no INTEGER')
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_ai_projects_series ON ai_projects(series_id, episode_no)')
    this.seedCastFromProjects()
  }

  private now(): string {
    return new Date().toISOString()
  }

  private seriesRoot(seriesId: number): string {
    return path.join(this.root, 'ai-series', String(seriesId))
  }

  private episodeBlocking(projectId: number): number {
    const run = this.db.prepare('SELECT id, findings_json, edit_version FROM ai_review_runs WHERE project_id = ? AND kind = ? ORDER BY id DESC LIMIT 1').get(projectId, 'edit') as { id: number; findings_json: string; edit_version: number } | undefined
    if (!run) return 0
    const current = this.db.prepare('SELECT version FROM ai_edit_docs WHERE project_id = ?').get(projectId) as { version: number } | undefined
    if (Number(run.edit_version) !== Number(current?.version || 0)) return 0
    const decisions = new Map((this.db.prepare('SELECT finding_key, status FROM ai_review_decisions WHERE project_id = ? AND run_id = ?').all(projectId, run.id) as { finding_key: string; status: string }[])
      .map(row => [String(row.finding_key), String(row.status)]))
    return parseList<any>(run.findings_json).filter(item => item?.severity === 'blocking' && (decisions.get(String(item?.key)) || 'open') === 'open').length
  }

  private renders(projectId: number): number {
    try {
      return fs.readdirSync(path.join(this.root, 'ai-projects', String(projectId), 'renders')).filter(name => /\.mp4$/i.test(name)).length
    } catch {
      return 0
    }
  }

  private episodes(seriesId: number): AiSeriesEpisode[] {
    const rows = this.db.prepare('SELECT id, name, episode_no FROM ai_projects WHERE series_id = ? ORDER BY COALESCE(episode_no, 9999), id').all(seriesId) as { id: number; name: string; episode_no: number | null }[]
    return rows.map(row => {
      const shots = this.db.prepare('SELECT COUNT(*) AS n FROM ai_outline_shots WHERE project_id = ?').get(row.id) as { n: number }
      const results = this.db.prepare("SELECT outline_id, rel_path FROM ai_shot_results WHERE project_id = ? AND kind = 'video'").all(row.id) as { outline_id: number; rel_path: string }[]
      const ready = new Set<number>()
      for (const result of results) {
        if (ready.has(Number(result.outline_id))) continue
        if (fs.existsSync(path.join(this.root, String(result.rel_path || '')))) ready.add(Number(result.outline_id))
      }
      const edit = this.db.prepare('SELECT version FROM ai_edit_docs WHERE project_id = ?').get(row.id) as { version: number } | undefined
      const cover = this.db.prepare('SELECT first_rel FROM ai_outline_shots WHERE project_id = ? AND first_rel IS NOT NULL ORDER BY outline_id LIMIT 1').get(row.id) as { first_rel: string } | undefined
      const coverAbs = cover?.first_rel ? path.join(this.root, cover.first_rel) : ''
      return {
        projectId: Number(row.id),
        name: String(row.name || ''),
        episodeNo: row.episode_no == null ? null : Number(row.episode_no),
        shots: Number(shots?.n || 0),
        videoShots: ready.size,
        blocking: this.episodeBlocking(row.id),
        editVersion: Number(edit?.version || 0),
        renders: this.renders(row.id),
        coverUrl: coverAbs && fs.existsSync(coverAbs) ? mediaUrl(coverAbs) : null
      }
    })
  }

  private projectCoverage(episodes: AiSeriesEpisode[]): Map<string, { projects: Set<number>; avatarRel: string; description: string | null; voiceJson: string | null; voiceRel: string; kind: 'role' | 'prop' }> {
    const coverage = new Map<string, { projects: Set<number>; avatarRel: string; description: string | null; voiceJson: string | null; voiceRel: string; kind: 'role' | 'prop' }>()
    if (!episodes.length) return coverage
    const ids = episodes.map(item => item.projectId)
    const rows = this.db.prepare(`
      SELECT project_id, name, refs_json, description, voice_json, voice_rel, kind FROM ai_project_cast
      WHERE removed = 0 AND kind <> 'scene' AND project_id IN (${ids.map(() => '?').join(',')})
      ORDER BY project_id, sort, cast_id
    `).all(...ids) as { project_id: number; name: string; refs_json: string; description: string | null; voice_json: string | null; voice_rel: string | null; kind: string }[]
    for (const row of rows) {
      const name = String(row.name || '')
      if (!name) continue
      let entry = coverage.get(name)
      if (!entry) {
        entry = { projects: new Set(), avatarRel: '', description: row.description ?? null, voiceJson: row.voice_json ?? null, voiceRel: '', kind: row.kind === 'prop' ? 'prop' : 'role' }
        coverage.set(name, entry)
      }
      entry.projects.add(Number(row.project_id))
      if (!entry.voiceRel && row.voice_rel) {
        entry.voiceRel = row.voice_rel
        entry.voiceJson = row.voice_json ?? entry.voiceJson
      }
      if (entry.avatarRel) continue
      const refs = parseList<any>(row.refs_json)
      const pick = refs.find(item => typeof item === 'object' && item?.view === 'front' && !item?.sheet)
        || refs.find(item => typeof item === 'object' && item?.view === 'head' && !item?.sheet)
        || refs.find(item => typeof item === 'object' && !item?.sheet)
        || refs[0]
      const rel = pick ? refRel(pick) : ''
      if (rel && fs.existsSync(path.join(this.root, rel))) entry.avatarRel = rel
    }
    return coverage
  }

  private castRefs(row: SeriesCastRow): AiCastRef[] {
    return parseList<any>(row.refs_json)
      .map((item: any) => {
        const rel = refRel(item)
        if (!rel) return null
        const ref: AiCastRef = { relPath: rel }
        if (typeof item === 'object' && item?.view) ref.view = item.view
        if (typeof item === 'object' && item?.sheet) ref.sheet = true
        const abs = path.join(this.root, rel)
        if (fs.existsSync(abs)) ref.url = mediaUrl(abs)
        return ref
      })
      .filter((ref): ref is AiCastRef => Boolean(ref))
  }

  private castDefinitions(seriesId: number, episodes: AiSeriesEpisode[]): AiSeriesCast[] {
    const coverage = this.projectCoverage(episodes)
    const rows = this.db.prepare('SELECT * FROM ai_series_cast WHERE series_id = ? ORDER BY sort, cast_id').all(seriesId) as unknown as SeriesCastRow[]
    const seen = new Set<string>()
    const cast: AiSeriesCast[] = rows.map(row => {
      const name = String(row.name || '')
      seen.add(name)
      const refs = this.castRefs(row)
      const ownAvatar = refs.find(ref => ref.view === 'front' && !ref.sheet)?.url
        || refs.find(ref => ref.view === 'head' && !ref.sheet)?.url
        || refs.find(ref => !ref.sheet)?.url
        || null
      const coverageEntry = coverage.get(name)
      const fallbackAvatar = coverageEntry?.avatarRel ? mediaUrl(path.join(this.root, coverageEntry.avatarRel)) : null
      const voiceRel = row.voice_rel || coverageEntry?.voiceRel || null
      const voiceAbs = voiceRel ? path.join(this.root, voiceRel) : ''
      return {
        id: String(row.cast_id),
        name,
        kind: row.kind === 'prop' ? 'prop' : 'role',
        description: row.description ?? null,
        voiceSpec: normalizeCastVoice(parseObject(row.voice_json)),
        voiceRel,
        voiceUrl: voiceAbs && fs.existsSync(voiceAbs) ? mediaUrl(voiceAbs) : null,
        voiceOwned: Boolean(row.voice_rel),
        refs,
        episodes: coverageEntry?.projects.size || 0,
        avatarUrl: ownAvatar || fallbackAvatar
      }
    })
    for (const [name, entry] of coverage) {
      if (seen.has(name)) continue
      cast.push({
        id: `sc-auto-${crypto.createHash('sha1').update(name).digest('hex').slice(0, 10)}`,
        name,
        kind: entry.kind,
        description: entry.description,
        voiceSpec: normalizeCastVoice(parseObject(entry.voiceJson)),
        voiceRel: entry.voiceRel || null,
        voiceUrl: entry.voiceRel && fs.existsSync(path.join(this.root, entry.voiceRel)) ? mediaUrl(path.join(this.root, entry.voiceRel)) : null,
        voiceOwned: false,
        refs: [],
        episodes: entry.projects.size,
        avatarUrl: entry.avatarRel ? mediaUrl(path.join(this.root, entry.avatarRel)) : null
      })
    }
    return cast.sort((a, b) => b.episodes - a.episodes || a.name.localeCompare(b.name))
  }

  private shape(row: SeriesRow): AiSeriesSummary {
    const episodes = this.episodes(row.id)
    return {
      id: Number(row.id),
      name: String(row.name || ''),
      note: String(row.note || ''),
      worldview: String(row.worldview || ''),
      visual: String(row.visual_text || ''),
      createdAt: String(row.created_at || ''),
      updatedAt: String(row.updated_at || ''),
      episodes,
      cast: this.castDefinitions(row.id, episodes)
    }
  }

  private getRow(id: number): SeriesRow | null {
    return (this.db.prepare('SELECT * FROM ai_series WHERE id = ?').get(id) as unknown as SeriesRow | undefined) || null
  }

  private getCastRow(seriesId: number, castId: string): SeriesCastRow | null {
    return (this.db.prepare('SELECT * FROM ai_series_cast WHERE series_id = ? AND cast_id = ?').get(seriesId, castId) as unknown as SeriesCastRow | undefined) || null
  }

  list(): AiSeriesSummary[] {
    return (this.db.prepare('SELECT * FROM ai_series ORDER BY id DESC').all() as unknown as SeriesRow[]).map(row => this.shape(row))
  }

  get(id: number): AiSeriesSummary | null {
    const row = this.getRow(id)
    return row ? this.shape(row) : null
  }

  projectSeries(projectId: number): AiSeriesSummary | null {
    const project = this.db.prepare('SELECT series_id FROM ai_projects WHERE id = ?').get(projectId) as { series_id: number | null } | undefined
    return project?.series_id ? this.get(Number(project.series_id)) : null
  }

  brief(seriesId: number): { id: number; name: string; episodeCount: number; worldview: string; visual: AiSeriesSummary['visual']; cast: { id: string; name: string }[] } | null {
    const row = this.getRow(seriesId)
    if (!row) return null
    const episodeCount = (this.db.prepare('SELECT COUNT(*) AS n FROM ai_projects WHERE series_id = ?').get(seriesId) as { n: number }).n
    const cast = (this.db.prepare('SELECT cast_id, name FROM ai_series_cast WHERE series_id = ? ORDER BY sort, cast_id').all(seriesId) as { cast_id: string; name: string }[])
      .map(item => ({ id: String(item.cast_id), name: String(item.name) }))
    return {
      id: Number(row.id),
      name: String(row.name || ''),
      episodeCount: Number(episodeCount || 0),
      worldview: String(row.worldview || ''),
      visual: String(row.visual_text || ''),
      cast
    }
  }

  create(name: string, note = ''): AiSeriesSummary {
    const clean = String(name || '').trim().slice(0, 80)
    if (!clean) throw new Error('系列名不能为空')
    const now = this.now()
    const result = this.db.prepare('INSERT INTO ai_series(name, note, created_at, updated_at) VALUES(?,?,?,?)').run(clean, String(note || '').slice(0, 500), now, now)
    const created = this.get(Number(result.lastInsertRowid))
    if (!created) throw new Error('系列创建失败')
    return created
  }

  update(id: number, patch: { name?: string; note?: string; worldview?: string; visual?: unknown }): AiSeriesSummary {
    const row = this.getRow(id)
    if (!row) throw new Error('系列不存在')
    const name = patch.name === undefined ? row.name : String(patch.name || '').trim().slice(0, 80)
    if (!name) throw new Error('系列名不能为空')
    const note = patch.note === undefined ? row.note : String(patch.note || '').slice(0, 500)
    const worldview = patch.worldview === undefined ? String(row.worldview || '') : String(patch.worldview || '').trim().slice(0, 4000)
    const visualText = patch.visual === undefined ? String(row.visual_text || '') : normalizeSeriesVisualText(patch.visual)
    this.db.prepare('UPDATE ai_series SET name = ?, note = ?, worldview = ?, visual_text = ?, updated_at = ? WHERE id = ?').run(name, note, worldview, visualText, this.now(), id)
    const next = this.get(id)
    if (!next) throw new Error('系列不存在')
    return next
  }

  remove(id: number): boolean {
    const row = this.getRow(id)
    if (!row) return false
    this.db.exec('BEGIN')
    try {
      this.db.prepare('UPDATE ai_projects SET series_id = NULL, episode_no = NULL WHERE series_id = ?').run(id)
      this.db.prepare('DELETE FROM ai_series_cast WHERE series_id = ?').run(id)
      this.db.prepare('DELETE FROM ai_series WHERE id = ?').run(id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    try { fs.rmSync(this.seriesRoot(id), { recursive: true, force: true }) } catch {}
    return true
  }

  assign(projectId: number, seriesId: number | null, episodeNo?: number | null): AiSeriesSummary | null {
    const project = this.db.prepare('SELECT id FROM ai_projects WHERE id = ?').get(projectId)
    if (!project) throw new Error('项目不存在')
    if (seriesId == null) {
      this.db.prepare('UPDATE ai_projects SET series_id = NULL, episode_no = NULL WHERE id = ?').run(projectId)
      return null
    }
    const series = this.getRow(seriesId)
    if (!series) throw new Error('系列不存在')
    let no: number
    if (episodeNo == null) {
      const max = this.db.prepare('SELECT MAX(episode_no) AS n FROM ai_projects WHERE series_id = ?').get(seriesId) as { n: number | null }
      no = Number(max?.n || 0) + 1
    } else {
      no = Math.max(1, Math.round(Number(episodeNo) || 1))
    }
    this.db.prepare('UPDATE ai_projects SET series_id = ?, episode_no = ? WHERE id = ?').run(seriesId, no, projectId)
    this.db.prepare('UPDATE ai_series SET updated_at = ? WHERE id = ?').run(this.now(), seriesId)
    syncDefaultEpisodeTitle(this.db, projectId)
    return this.get(seriesId)
  }

  move(projectId: number, direction: 'up' | 'down'): AiSeriesSummary {
    const project = this.db.prepare('SELECT series_id FROM ai_projects WHERE id = ?').get(projectId) as { series_id: number | null } | undefined
    if (!project) throw new Error('项目不存在')
    const seriesId = Number(project.series_id) || 0
    if (!seriesId) throw new Error('项目不属于系列')
    const rows = this.db.prepare('SELECT id FROM ai_projects WHERE series_id = ? ORDER BY COALESCE(episode_no, 9999), id').all(seriesId) as { id: number }[]
    const index = rows.findIndex(row => Number(row.id) === Number(projectId))
    const target = index + (direction === 'up' ? -1 : 1)
    if (index < 0 || target < 0 || target >= rows.length) {
      const current = this.get(seriesId)
      if (!current) throw new Error('系列不存在')
      return current
    }
    ;[rows[index], rows[target]] = [rows[target], rows[index]]
    this.db.exec('BEGIN')
    try {
      const update = this.db.prepare('UPDATE ai_projects SET episode_no = ?, updated_at = ? WHERE id = ?')
      const now = this.now()
      rows.forEach((row, position) => update.run(position + 1, now, Number(row.id)))
      this.db.prepare('UPDATE ai_series SET updated_at = ? WHERE id = ?').run(now, seriesId)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    for (const row of rows) syncDefaultEpisodeTitle(this.db, Number(row.id))
    const next = this.get(seriesId)
    if (!next) throw new Error('系列不存在')
    return next
  }

  castSave(seriesId: number, input: SeriesCastInput): AiSeriesSummary {
    if (!this.getRow(seriesId)) throw new Error('系列不存在')
    const name = String(input.name || '').trim().slice(0, 80)
    if (!name) throw new Error('角色名不能为空')
    const kind = input.kind === 'prop' ? 'prop' : 'role'
    const castId = String(input.castId || '').trim()
      || `sc-${crypto.createHash('sha1').update(`${seriesId}:${name}:${Date.now()}:${crypto.randomUUID()}`).digest('hex').slice(0, 10)}`
    const existing = this.getCastRow(seriesId, castId)
    const now = this.now()
    const description = input.description === undefined ? existing?.description ?? null : String(input.description || '').trim().slice(0, 2000) || null
    const voiceJson = input.voiceSpec === undefined
      ? existing?.voice_json ?? null
      : (() => {
          const voice = normalizeCastVoice(input.voiceSpec)
          return voice ? JSON.stringify(voice) : null
        })()
    if (existing) {
      this.db.prepare('UPDATE ai_series_cast SET name = ?, kind = ?, description = ?, voice_json = ?, updated_at = ? WHERE series_id = ? AND cast_id = ?')
        .run(name, kind, description, voiceJson, now, seriesId, castId)
    } else {
      const max = this.db.prepare('SELECT COALESCE(MAX(sort), -1) AS n FROM ai_series_cast WHERE series_id = ?').get(seriesId) as { n: number }
      this.db.prepare('INSERT INTO ai_series_cast(series_id, cast_id, name, description, voice_json, voice_rel, refs_json, sort, kind, created_at, updated_at) VALUES(?,?,?,?,?,NULL,\'[]\',?,?,?,?)')
        .run(seriesId, castId, name, description, voiceJson, Number(max.n) + 1, kind, now, now)
    }
    this.db.prepare('UPDATE ai_series SET cast_seeded = 1, updated_at = ? WHERE id = ?').run(now, seriesId)
    const next = this.get(seriesId)
    if (!next) throw new Error('系列不存在')
    return next
  }

  castRemove(seriesId: number, castId: string): AiSeriesSummary {
    const row = this.getCastRow(seriesId, castId)
    if (!row) throw new Error('角色不存在')
    this.db.prepare('DELETE FROM ai_series_cast WHERE series_id = ? AND cast_id = ?').run(seriesId, castId)
    try {
      fs.rmSync(path.join(this.seriesRoot(seriesId), 'cast-refs', safeSegment(castId)), { recursive: true, force: true })
      for (const ref of parseList<any>(row.refs_json)) {
        const rel = refRel(ref)
        if (rel.startsWith(`ai-series/${seriesId}/cast-refs/`)) fs.rmSync(path.join(this.root, rel), { force: true })
        if (rel.startsWith(`ai-series/${seriesId}/cast-voices/`)) fs.rmSync(path.join(this.root, rel), { force: true })
      }
      if (row.voice_rel && row.voice_rel.startsWith(`ai-series/${seriesId}/cast-voices/`)) fs.rmSync(path.join(this.root, row.voice_rel), { force: true })
    } catch {}
    const next = this.get(seriesId)
    if (!next) throw new Error('系列不存在')
    return next
  }

  castRefAdd(seriesId: number, castId: string, sourceAbs: string, view?: 'head' | 'front' | 'side' | 'back' | null): AiSeriesSummary {
    const row = this.getCastRow(seriesId, castId)
    if (!row) throw new Error('角色不存在')
    if (!sourceAbs || !fs.existsSync(sourceAbs)) throw new Error('参考图片不存在')
    const ext = (path.extname(sourceAbs) || '.png').toLowerCase()
    if (!/\.(png|jpe?g|webp)$/i.test(ext)) throw new Error('只接受 png/jpg/webp 图片')
    const dir = path.join(this.seriesRoot(seriesId), 'cast-refs', safeSegment(castId))
    fs.mkdirSync(dir, { recursive: true })
    const fileName = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}${ext}`
    fs.copyFileSync(sourceAbs, path.join(dir, fileName))
    const rel = `ai-series/${seriesId}/cast-refs/${safeSegment(castId)}/${fileName}`
    const refs = parseList<any>(row.refs_json)
    const entry: AiCastRef = { relPath: rel }
    if (view) entry.view = view
    refs.push(entry)
    this.db.prepare('UPDATE ai_series_cast SET refs_json = ?, updated_at = ? WHERE series_id = ? AND cast_id = ?')
      .run(JSON.stringify(refs), this.now(), seriesId, castId)
    const next = this.get(seriesId)
    if (!next) throw new Error('系列不存在')
    return next
  }

  castRefRemove(seriesId: number, castId: string, relPaths: string[]): AiSeriesSummary {
    const row = this.getCastRow(seriesId, castId)
    if (!row) throw new Error('角色不存在')
    const remove = new Set(relPaths.map(String))
    const refs = parseList<any>(row.refs_json).filter(item => !remove.has(refRel(item)))
    this.db.prepare('UPDATE ai_series_cast SET refs_json = ?, updated_at = ? WHERE series_id = ? AND cast_id = ?')
      .run(JSON.stringify(refs), this.now(), seriesId, castId)
    for (const rel of remove) {
      if (rel.startsWith(`ai-series/${seriesId}/cast-refs/`)) {
        try { fs.rmSync(path.join(this.root, rel), { force: true }) } catch {}
      }
    }
    const next = this.get(seriesId)
    if (!next) throw new Error('系列不存在')
    return next
  }

  castVoiceSet(seriesId: number, castId: string, sourceAbs: string): AiSeriesSummary {
    const row = this.getCastRow(seriesId, castId)
    if (!row) throw new Error('角色不存在')
    if (!sourceAbs || !fs.existsSync(sourceAbs)) throw new Error('音色参考音频不存在')
    const dir = path.join(this.seriesRoot(seriesId), 'cast-voices', safeSegment(castId))
    fs.mkdirSync(dir, { recursive: true })
    const ext = (path.extname(sourceAbs) || '.wav').toLowerCase()
    const fileName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`
    const abs = path.join(dir, fileName)
    fs.copyFileSync(sourceAbs, abs)
    const rel = `ai-series/${seriesId}/cast-voices/${safeSegment(castId)}/${fileName}`
    try {
      this.db.prepare('UPDATE ai_series_cast SET voice_rel = ?, updated_at = ? WHERE series_id = ? AND cast_id = ?')
        .run(rel, this.now(), seriesId, castId)
    } catch (error) {
      try { fs.rmSync(abs, { force: true }) } catch {}
      throw error
    }
    if (row.voice_rel && row.voice_rel !== rel && row.voice_rel.startsWith(`ai-series/${seriesId}/cast-voices/`)) {
      try { fs.rmSync(path.join(this.root, row.voice_rel), { force: true }) } catch {}
    }
    const next = this.get(seriesId)
    if (!next) throw new Error('系列不存在')
    return next
  }

  castVoiceClear(seriesId: number, castId: string): AiSeriesSummary {
    const row = this.getCastRow(seriesId, castId)
    if (!row) throw new Error('角色不存在')
    this.db.prepare('UPDATE ai_series_cast SET voice_rel = NULL, updated_at = ? WHERE series_id = ? AND cast_id = ?')
      .run(this.now(), seriesId, castId)
    if (row.voice_rel && row.voice_rel.startsWith(`ai-series/${seriesId}/cast-voices/`)) {
      try { fs.rmSync(path.join(this.root, row.voice_rel), { force: true }) } catch {}
    }
    const next = this.get(seriesId)
    if (!next) throw new Error('系列不存在')
    return next
  }

  private copyRefsToProject(projectId: number, castId: string, sourceRefs: AiCastRef[]): AiCastRef[] {
    const dir = path.join(this.root, 'ai-projects', String(projectId), 'cast-refs', safeSegment(castId))
    const copied: AiCastRef[] = []
    sourceRefs.forEach((item, index) => {
      const sourceAbs = path.join(this.root, refRel(item))
      if (!fs.existsSync(sourceAbs)) return
      fs.mkdirSync(dir, { recursive: true })
      const ext = (path.extname(sourceAbs) || '.png').toLowerCase()
      const fileName = `${Date.now()}-${index}-${crypto.randomUUID().slice(0, 8)}${ext}`
      fs.copyFileSync(sourceAbs, path.join(dir, fileName))
      const ref: AiCastRef = { relPath: `ai-projects/${projectId}/cast-refs/${safeSegment(castId)}/${fileName}` }
      if (item.view) ref.view = item.view
      if (item.sheet) ref.sheet = true
      copied.push(ref)
    })
    return copied
  }

  applyCast(projectId: number, seriesId: number, castIds?: string[]): number {
    const project = this.db.prepare('SELECT id, series_id FROM ai_projects WHERE id = ?').get(projectId) as { id: number; series_id: number | null } | undefined
    if (!project) throw new Error('项目不存在')
    if (Number(project.series_id) !== Number(seriesId)) throw new Error('项目不属于该系列')
    const wanted = castIds?.length ? new Set(castIds) : null
    const rows = (this.db.prepare('SELECT * FROM ai_series_cast WHERE series_id = ? ORDER BY sort, cast_id').all(seriesId) as unknown as SeriesCastRow[])
      .filter(row => !wanted || wanted.has(String(row.cast_id)))
    let touched = 0
    for (const row of rows) {
      const existing = this.db.prepare('SELECT * FROM ai_project_cast WHERE project_id = ? AND name = ? ORDER BY removed, cast_id LIMIT 1').get(projectId, row.name) as any
        || this.db.prepare('SELECT * FROM ai_project_cast WHERE project_id = ? AND cast_id = ?').get(projectId, row.cast_id) as any
      const refs = this.castRefs(row)
      if (existing) {
        const currentRefs = parseList<AiCastRef>(existing.refs_json)
        const hashes = new Set(currentRefs.map(item => fileHash(path.join(this.root, refRel(item)))).filter(Boolean))
        const newRefs = refs.filter(item => {
          const hash = fileHash(path.join(this.root, refRel(item)))
          if (!hash) return false
          if (hashes.has(hash)) return false
          hashes.add(hash)
          return true
        })
        const copied = this.copyRefsToProject(projectId, String(existing.cast_id), newRefs)
        const mergedRefs = [...currentRefs, ...copied]
        const description = row.description || existing.description || null
        const voiceJson = row.voice_json || existing.voice_json || null
        let voiceRel: string | null = existing.voice_rel || null
        if (!voiceRel && row.voice_rel) {
          const sourceAbs = path.join(this.root, row.voice_rel)
          if (fs.existsSync(sourceAbs)) {
            const dir = path.join(this.root, 'ai-projects', String(projectId), 'cast-voices', safeSegment(String(existing.cast_id)))
            fs.mkdirSync(dir, { recursive: true })
            const ext = (path.extname(sourceAbs) || '.wav').toLowerCase()
            const fileName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`
            fs.copyFileSync(sourceAbs, path.join(dir, fileName))
            voiceRel = `ai-projects/${projectId}/cast-voices/${safeSegment(String(existing.cast_id))}/${fileName}`
          }
        }
        this.db.prepare('UPDATE ai_project_cast SET name = ?, kind = ?, description = ?, voice_json = ?, voice_rel = ?, refs_json = ?, removed = 0, updated_at = ? WHERE project_id = ? AND cast_id = ?')
          .run(row.name, row.kind === 'prop' ? 'prop' : existing.kind || 'role', description, voiceJson, voiceRel, JSON.stringify(mergedRefs), this.now(), projectId, existing.cast_id)
        touched += 1
        continue
      }
      const copied = this.copyRefsToProject(projectId, String(row.cast_id), refs)
      let voiceRel: string | null = null
      if (row.voice_rel) {
        const sourceAbs = path.join(this.root, row.voice_rel)
        if (fs.existsSync(sourceAbs)) {
          const dir = path.join(this.root, 'ai-projects', String(projectId), 'cast-voices', safeSegment(String(row.cast_id)))
          fs.mkdirSync(dir, { recursive: true })
          const ext = (path.extname(sourceAbs) || '.wav').toLowerCase()
          const fileName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`
          fs.copyFileSync(sourceAbs, path.join(dir, fileName))
          voiceRel = `ai-projects/${projectId}/cast-voices/${safeSegment(String(row.cast_id))}/${fileName}`
        }
      }
      const max = this.db.prepare('SELECT COALESCE(MAX(sort), -1) AS n FROM ai_project_cast WHERE project_id = ?').get(projectId) as { n: number }
      this.db.prepare('INSERT INTO ai_project_cast(project_id, cast_id, name, description, voice_json, voice_rel, refs_json, source, removed, sort, kind, scene_node_id, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,0,?,?,NULL,?,?)')
        .run(projectId, row.cast_id, row.name, row.description ?? null, row.voice_json ?? null, voiceRel, JSON.stringify(copied), 'series', Number(max.n) + 1, row.kind === 'prop' ? 'prop' : 'role', this.now(), this.now())
      touched += 1
    }
    const definedNames = new Set(rows.map(row => row.name))
    if (!wanted) {
      const targetNames = new Set((this.db.prepare("SELECT name FROM ai_project_cast WHERE project_id = ? AND removed = 0 AND kind <> 'scene'").all(projectId) as { name: string }[]).map(row => String(row.name)))
      const siblings = this.db.prepare(`
        SELECT pc.* FROM ai_project_cast pc
        JOIN ai_projects p ON p.id = pc.project_id
        WHERE p.series_id = ? AND pc.project_id <> ? AND pc.removed = 0 AND pc.kind <> 'scene'
        ORDER BY COALESCE(p.episode_no, 9999) DESC, p.id DESC, pc.sort, pc.cast_id
      `).all(seriesId, projectId) as any[]
      for (const row of siblings) {
        const name = String(row.name || '')
        if (!name || definedNames.has(name) || targetNames.has(name)) continue
        let castId = String(row.cast_id || `sc-${crypto.createHash('sha1').update(name).digest('hex').slice(0, 10)}`)
        if (this.db.prepare('SELECT 1 FROM ai_project_cast WHERE project_id = ? AND cast_id = ?').get(projectId, castId)) {
          castId = `sc-${crypto.createHash('sha1').update(`${projectId}:${name}`).digest('hex').slice(0, 10)}`
        }
        const refs: AiCastRef[] = parseList<any>(row.refs_json).map((item: any) => {
          const rel = refRel(item)
          if (!rel) return null
          const ref: AiCastRef = { relPath: rel }
          if (typeof item === 'object' && item?.view) ref.view = item.view
          if (typeof item === 'object' && item?.sheet) ref.sheet = true
          return ref
        }).filter((ref: AiCastRef | null): ref is AiCastRef => Boolean(ref))
        const copied = this.copyRefsToProject(projectId, castId, refs)
        let voiceRel: string | null = null
        if (row.voice_rel) {
          const sourceAbs = path.join(this.root, String(row.voice_rel))
          if (fs.existsSync(sourceAbs)) {
            const dir = path.join(this.root, 'ai-projects', String(projectId), 'cast-voices', safeSegment(castId))
            fs.mkdirSync(dir, { recursive: true })
            const ext = (path.extname(sourceAbs) || '.wav').toLowerCase()
            const fileName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`
            fs.copyFileSync(sourceAbs, path.join(dir, fileName))
            voiceRel = `ai-projects/${projectId}/cast-voices/${safeSegment(castId)}/${fileName}`
          }
        }
        const max = this.db.prepare('SELECT COALESCE(MAX(sort), -1) AS n FROM ai_project_cast WHERE project_id = ?').get(projectId) as { n: number }
        this.db.prepare('INSERT INTO ai_project_cast(project_id, cast_id, name, description, voice_json, voice_rel, refs_json, source, removed, sort, kind, scene_node_id, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,0,?,?,NULL,?,?)')
          .run(projectId, castId, name, row.description ?? null, row.voice_json ?? null, voiceRel, JSON.stringify(copied), 'series', Number(max.n) + 1, row.kind === 'prop' ? 'prop' : 'role', this.now(), this.now())
        targetNames.add(name)
        touched += 1
      }
    }
    if (touched) this.db.prepare('UPDATE ai_projects SET updated_at = ? WHERE id = ?').run(this.now(), projectId)
    return touched
  }

  importCast(seriesId: number, projectId: number): { created: number; skipped: number } {
    if (!this.getRow(seriesId)) throw new Error('系列不存在')
    const rows = this.db.prepare("SELECT cast_id, name, description, voice_json, voice_rel, refs_json, kind FROM ai_project_cast WHERE project_id = ? AND removed = 0 AND kind <> 'scene' ORDER BY sort, cast_id").all(projectId) as any[]
    const known = new Set((this.db.prepare('SELECT name FROM ai_series_cast WHERE series_id = ?').all(seriesId) as { name: string }[]).map(row => row.name))
    let created = 0
    let skipped = 0
    for (const row of rows) {
      const name = String(row.name || '')
      if (!name || known.has(name)) { skipped += 1; continue }
      const summary = this.castSave(seriesId, {
        castId: String(row.cast_id || ''),
        name,
        kind: row.kind === 'prop' ? 'prop' : 'role',
        description: row.description ?? null,
        voiceSpec: parseObject(row.voice_json)
      })
      const saved = summary.cast.find(item => item.name === name)
      if (saved) {
        for (const ref of parseList<any>(row.refs_json)) {
          const abs = path.join(this.root, refRel(ref))
          if (!fs.existsSync(abs)) continue
          this.castRefAdd(seriesId, saved.id, abs, ref?.view || null)
        }
        const voiceAbs = row.voice_rel ? path.join(this.root, String(row.voice_rel)) : ''
        if (voiceAbs && fs.existsSync(voiceAbs)) this.castVoiceSet(seriesId, saved.id, voiceAbs)
      }
      known.add(name)
      created += 1
    }
    return { created, skipped }
  }

  private seedCastFromProjects(): void {
    const rows = this.db.prepare('SELECT * FROM ai_series WHERE cast_seeded = 0').all() as unknown as SeriesRow[]
    for (const row of rows) {
      const projects = this.db.prepare('SELECT id FROM ai_projects WHERE series_id = ? ORDER BY COALESCE(episode_no, 9999), id').all(row.id) as { id: number }[]
      if (!projects.length) continue
      for (const project of projects) this.importCast(row.id, Number(project.id))
      this.db.prepare('UPDATE ai_series SET cast_seeded = 1 WHERE id = ?').run(row.id)
    }
  }
}
