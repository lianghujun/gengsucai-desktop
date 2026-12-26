import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { nativeImage } from 'electron'
import { DatabaseSync } from 'node:sqlite'
import type {
  IndividualKind, IndividualInput, IndividualRecord, IndividualStatus, IndividualRef,
  IndividualView, IndividualViewKind, IndividualVoice, IndividualVoiceSource, IndividualVoiceSpec
} from '../shared/types'
import { cleanDescription, cleanTraits, parseTraits } from './traits'
import { copyVoiceToDir } from './voice-export'

const VIEW_KINDS: IndividualViewKind[] = ['head', 'front', 'back', 'side']
const KINDS = new Set<IndividualKind>(['individual', 'prop'])

const SCHEMA = `
CREATE TABLE IF NOT EXISTS individuals (
  id INTEGER PRIMARY KEY, uuid TEXT UNIQUE NOT NULL, name TEXT NOT NULL, alias TEXT DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'individual', description TEXT DEFAULT '', description_locked INTEGER NOT NULL DEFAULT 0, traits_locked INTEGER NOT NULL DEFAULT 0,
  voice_spec_locked INTEGER NOT NULL DEFAULT 0, voice_locked INTEGER NOT NULL DEFAULT 0, views_locked INTEGER NOT NULL DEFAULT 0,
  traits_json TEXT DEFAULT '[]', rights TEXT DEFAULT '',
  voice_json TEXT, analysis_at TEXT, analysis_model TEXT, locked INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS individual_views (
  id INTEGER PRIMARY KEY, individual_id INTEGER NOT NULL, kind TEXT NOT NULL,
  rel_path TEXT NOT NULL, source TEXT DEFAULT 'manual', sha256 TEXT, width INTEGER, height INTEGER,
  bytes INTEGER, version INTEGER DEFAULT 1, locked INTEGER DEFAULT 0, generation_json TEXT, created_at TEXT,
  UNIQUE(individual_id, kind)
);
CREATE TABLE IF NOT EXISTS individual_refs (
  id INTEGER PRIMARY KEY, individual_id INTEGER NOT NULL, rel_path TEXT NOT NULL,
  source_name TEXT, is_primary INTEGER DEFAULT 0, width INTEGER, height INTEGER, bytes INTEGER, created_at TEXT
);
CREATE TABLE IF NOT EXISTS individual_voices (
  individual_id INTEGER PRIMARY KEY, rel_path TEXT NOT NULL, duration_ms INTEGER, bytes INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual', note TEXT, created_at TEXT, updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_individuals_updated ON individuals(updated_at DESC);
`

function now(): string {
  return new Date().toISOString()
}

function sha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

export function wavDurationMs(file: string): number | null {
  if (path.extname(file).toLowerCase() !== '.wav') return null
  const fd = fs.openSync(file, 'r')
  try {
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
    fs.closeSync(fd)
  }
}

export class IndividualDB {
  readonly root: string
  readonly db: DatabaseSync

  constructor(root: string) {
    this.root = root
    fs.mkdirSync(path.join(root, 'media', 'views'), { recursive: true })
    fs.mkdirSync(path.join(root, 'media', 'refs'), { recursive: true })
    fs.mkdirSync(path.join(root, 'media', 'voices'), { recursive: true })
    this.db = new DatabaseSync(path.join(root, 'individuals.db'))
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec(SCHEMA)
    const cols = new Set((this.db.prepare('PRAGMA table_info(individuals)').all() as any[]).map(c => c.name))
    if (!cols.has('kind')) {
      this.db.exec("ALTER TABLE individuals ADD COLUMN kind TEXT NOT NULL DEFAULT 'individual'")
      if (cols.has('entity_type')) this.db.exec("UPDATE individuals SET kind = CASE WHEN entity_type = 'prop' THEN 'prop' ELSE 'individual' END")
    }
    if (cols.has('entity_type')) {
      try { this.db.exec('ALTER TABLE individuals DROP COLUMN entity_type') } catch {}
    }
    if (!cols.has('rights')) this.db.exec("ALTER TABLE individuals ADD COLUMN rights TEXT DEFAULT ''")
    if (!cols.has('voice_json')) this.db.exec('ALTER TABLE individuals ADD COLUMN voice_json TEXT')
    if (!cols.has('description_locked')) this.db.exec('ALTER TABLE individuals ADD COLUMN description_locked INTEGER NOT NULL DEFAULT 0')
    if (!cols.has('traits_locked')) this.db.exec('ALTER TABLE individuals ADD COLUMN traits_locked INTEGER NOT NULL DEFAULT 0')
    if (!cols.has('voice_spec_locked')) this.db.exec('ALTER TABLE individuals ADD COLUMN voice_spec_locked INTEGER NOT NULL DEFAULT 0')
    if (!cols.has('voice_locked')) this.db.exec('ALTER TABLE individuals ADD COLUMN voice_locked INTEGER NOT NULL DEFAULT 0')
    if (!cols.has('views_locked')) this.db.exec('ALTER TABLE individuals ADD COLUMN views_locked INTEGER NOT NULL DEFAULT 0')
    if (!cols.has('analysis_at')) this.db.exec('ALTER TABLE individuals ADD COLUMN analysis_at TEXT')
    if (!cols.has('analysis_model')) this.db.exec('ALTER TABLE individuals ADD COLUMN analysis_model TEXT')
    const viewCols = new Set((this.db.prepare('PRAGMA table_info(individual_views)').all() as any[]).map(c => c.name))
    if (!viewCols.has('generation_json')) this.db.exec('ALTER TABLE individual_views ADD COLUMN generation_json TEXT')
    const refCols = new Set((this.db.prepare('PRAGMA table_info(individual_refs)').all() as any[]).map(c => c.name))
    if (!refCols.has('is_primary')) this.db.exec('ALTER TABLE individual_refs ADD COLUMN is_primary INTEGER DEFAULT 0')
    if (!refCols.has('width')) this.db.exec('ALTER TABLE individual_refs ADD COLUMN width INTEGER')
    if (!refCols.has('height')) this.db.exec('ALTER TABLE individual_refs ADD COLUMN height INTEGER')
    if (!refCols.has('bytes')) this.db.exec('ALTER TABLE individual_refs ADD COLUMN bytes INTEGER')
  }

  mediaRoot(): string {
    return path.join(this.root, 'media')
  }

  private views(id: number): IndividualView[] {
    const rows = this.db.prepare('SELECT * FROM individual_views WHERE individual_id = ?').all(id) as any[]
    const map = new Map(rows.map(r => [r.kind, r]))
    return VIEW_KINDS.flatMap(kind => {
      const r = map.get(kind)
      if (!r) return []
      return [{
        kind,
        url: null,
        relPath: r.rel_path,
        source: r.source === 'generated' ? 'generated' : 'manual',
        width: r.width, height: r.height, bytes: r.bytes,
        version: r.version || 1
      } as IndividualView]
    })
  }

  private statusOf(views: IndividualView[]): IndividualStatus {
    return views.length >= VIEW_KINDS.length ? 'draft' : 'missing'
  }

  private refs(id: number): IndividualRef[] {
    const rows = this.db.prepare(
      'SELECT id, rel_path, source_name, is_primary, width, height, bytes FROM individual_refs WHERE individual_id = ? ORDER BY is_primary DESC, id DESC'
    ).all(id) as any[]
    if (rows.length && !rows.some(r => !!r.is_primary)) {
      const primary = rows.pop()
      primary.is_primary = 1
      rows.unshift(primary)
    }
    return rows.map(r => ({
      id: r.id,
      url: null,
      relPath: r.rel_path,
      sourceName: r.source_name || null,
      primary: !!r.is_primary,
      width: r.width ?? null,
      height: r.height ?? null,
      bytes: r.bytes ?? null
    }))
  }

  private voiceSpec(raw: unknown): IndividualVoiceSpec | null {
    if (!raw) return null
    let value: any = raw
    if (typeof raw === 'string') {
      try { value = JSON.parse(raw) } catch { return null }
    }
    if (!value || typeof value !== 'object') return null
    const pick = (item: unknown) => (typeof item === 'string' ? item.trim() : '')
    const prompt = pick(value.prompt)
    const needs = [
      ['性别', pick(value.gender)],
      ['年龄', pick(value.age)],
      ['效果', pick(value.effect)],
      ['口音', pick(value.accent)]
    ].filter(([, item]) => item) as Array<[string, string]>
    const text = prompt || (needs.length ? `选声要求：${needs.map(([label, item]) => `${label}：${item}`).join('；')}` : '')
    return text ? { prompt: text } : null
  }

  private voice(id: number): IndividualVoice | null {
    const row = this.db.prepare('SELECT * FROM individual_voices WHERE individual_id = ?').get(id) as any
    if (!row) return null
    const source: IndividualVoiceSource = row.source === 'voicebox' || row.source === 'generated' ? row.source : 'manual'
    return {
      url: null,
      relPath: row.rel_path,
      durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
      bytes: Number(row.bytes) || 0,
      source,
      note: row.note || null,
      createdAt: row.created_at || row.updated_at || ''
    }
  }

  private record(row: any): IndividualRecord {
    const views = this.views(row.id)
    const refs = this.refs(row.id)
    const isProp = row.kind === 'prop'
    return {
      id: row.id,
      uuid: row.uuid,
      name: row.name,
      alias: row.alias || '',
      kind: KINDS.has(row.kind) ? row.kind : 'individual',
      description: row.description || '',
      descriptionLocked: !!row.description_locked,
      traitsLocked: !!row.traits_locked,
      voiceSpecLocked: !isProp && !!row.voice_spec_locked,
      voiceLocked: !isProp && !!row.voice_locked,
      viewsLocked: !!row.views_locked,
      traits: parseTraits(row.traits_json),
      analysisAt: row.analysis_at || null,
      analysisModel: row.analysis_model || null,
      rights: row.rights || '',
      views,
      refs,
      voice: isProp ? null : this.voice(row.id),
      voiceSpec: isProp ? null : this.voiceSpec(row.voice_json),
      status: this.statusOf(views),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }
  }

  list(): IndividualRecord[] {
    return (this.db.prepare('SELECT * FROM individuals ORDER BY updated_at DESC, id DESC').all() as any[])
      .map(r => this.record(r))
  }

  get(id: number): IndividualRecord | null {
    const row = this.db.prepare('SELECT * FROM individuals WHERE id = ?').get(id) as any
    return row ? this.record(row) : null
  }

  create(input: IndividualInput): IndividualRecord {
    const uuid = crypto.randomUUID()
    const ts = now()
    const isProp = input.kind === 'prop'
    const res = this.db.prepare(`
      INSERT INTO individuals(uuid,name,alias,kind,description,description_locked,traits_locked,voice_spec_locked,voice_locked,views_locked,traits_json,rights,voice_json,locked,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)
    `).run(uuid, input.name.trim().slice(0, 120), input.alias.trim().slice(0, 120), isProp ? 'prop' : 'individual', cleanDescription(input.description), input.descriptionLocked ? 1 : 0, input.traitsLocked ? 1 : 0, isProp ? 0 : (input.voiceSpecLocked ? 1 : 0), isProp ? 0 : (input.voiceLocked ? 1 : 0), input.viewsLocked ? 1 : 0, JSON.stringify(cleanTraits(input.traits || [])), (input.rights || '').trim().slice(0, 400), !isProp && this.voiceSpec(input.voiceSpec) ? JSON.stringify(this.voiceSpec(input.voiceSpec)) : null, ts, ts)
    return this.get(Number(res.lastInsertRowid))!
  }

  update(id: number, patch: Partial<IndividualInput>): IndividualRecord | null {
    const row = this.db.prepare('SELECT * FROM individuals WHERE id = ?').get(id) as any
    if (!row) return null
    const traits = patch.traits !== undefined ? JSON.stringify(cleanTraits(patch.traits)) : row.traits_json
    const parsedVoiceSpec = this.voiceSpec(patch.voiceSpec)
    const voiceSpec = patch.voiceSpec !== undefined
      ? (parsedVoiceSpec ? JSON.stringify(parsedVoiceSpec) : null)
      : row.voice_json
    const nextKind = patch.kind && KINDS.has(patch.kind) ? patch.kind : row.kind
    if ((nextKind === 'prop') !== (row.kind === 'prop')) throw new Error('个体与道具不能通过编辑互转')
    if (nextKind === 'prop' && (patch.voiceSpec !== undefined || patch.voiceSpecLocked !== undefined || patch.voiceLocked !== undefined)) {
      throw new Error('道具不需要音色参考与造声提示词')
    }
    const nextLocked = patch.descriptionLocked !== undefined ? (patch.descriptionLocked ? 1 : 0) : Number(row.description_locked || 0)
    const nextTraitsLocked = patch.traitsLocked !== undefined ? (patch.traitsLocked ? 1 : 0) : Number(row.traits_locked || 0)
    const nextVoiceSpecLocked = patch.voiceSpecLocked !== undefined ? (patch.voiceSpecLocked ? 1 : 0) : Number(row.voice_spec_locked || 0)
    const nextVoiceLocked = patch.voiceLocked !== undefined ? (patch.voiceLocked ? 1 : 0) : Number(row.voice_locked || 0)
    const nextViewsLocked = patch.viewsLocked !== undefined ? (patch.viewsLocked ? 1 : 0) : Number(row.views_locked || 0)
    const nextDescription = patch.description !== undefined ? cleanDescription(patch.description) : (row.description || '')
    if (patch.description !== undefined && row.description_locked && patch.descriptionLocked !== false && nextDescription !== (row.description || '')) throw new Error('描述已锁定，请先解锁')
    if (patch.traits !== undefined && row.traits_locked && patch.traitsLocked !== false) throw new Error('特征已锁定，请先解锁')
    if (patch.voiceSpec !== undefined && row.voice_spec_locked && patch.voiceSpecLocked !== false) {
      const oldPrompt = this.voiceSpec(row.voice_json)?.prompt || ''
      const nextPrompt = parsedVoiceSpec?.prompt || ''
      if (nextPrompt !== oldPrompt) throw new Error('造声提示词已锁定，请先解锁')
    }
    this.db.prepare(`
      UPDATE individuals SET name=?, alias=?, kind=?, description=?, description_locked=?, traits_locked=?, voice_spec_locked=?, voice_locked=?, views_locked=?, traits_json=?, rights=?, voice_json=?, updated_at=? WHERE id=?
    `).run(
      patch.name !== undefined ? patch.name.trim().slice(0, 120) : row.name,
      patch.alias !== undefined ? patch.alias.trim().slice(0, 120) : row.alias,
      nextKind,
      nextDescription,
      nextLocked,
      nextTraitsLocked,
      nextVoiceSpecLocked,
      nextVoiceLocked,
      nextViewsLocked,
      traits,
      patch.rights !== undefined ? patch.rights.trim().slice(0, 400) : (row.rights || ''),
      voiceSpec,
      now(),
      id
    )
    return this.get(id)
  }

  markAnalyzed(id: number, model: string): void {
    this.db.prepare('UPDATE individuals SET analysis_at = ?, analysis_model = ?, updated_at = ? WHERE id = ?').run(now(), model, now(), id)
  }

  convertKind(id: number, target: IndividualKind): IndividualRecord | null {
    const row = this.db.prepare('SELECT uuid, kind FROM individuals WHERE id = ?').get(id) as any
    if (!row) return null
    if (!KINDS.has(target)) throw new Error('无效的分类')
    if (row.kind === target) return this.get(id)
    if (target === 'prop') {
      this.db.prepare('DELETE FROM individual_voices WHERE individual_id = ?').run(id)
      this.db.prepare("UPDATE individuals SET kind = 'prop', voice_json = NULL, voice_spec_locked = 0, voice_locked = 0, updated_at = ? WHERE id = ?").run(now(), id)
      try { fs.rmSync(path.join(this.mediaRoot(), 'voices', String(row.uuid)), { recursive: true, force: true }) } catch {}
    } else {
      this.db.prepare("UPDATE individuals SET kind = 'individual', updated_at = ? WHERE id = ?").run(now(), id)
    }
    return this.get(id)
  }

  private viewRow(id: number, kind: IndividualViewKind): any {
    return this.db.prepare('SELECT * FROM individual_views WHERE individual_id = ? AND kind = ?').get(id, kind)
  }

  importView(id: number, kind: IndividualViewKind, src: string, opts: { source?: 'manual' | 'generated' } = {}): IndividualRecord | null {
    const person = this.db.prepare('SELECT uuid, views_locked FROM individuals WHERE id = ?').get(id) as any
    if (!person) return null
    if (person.views_locked) throw new Error('四视图已锁定，请先解锁')
    const old = this.viewRow(id, kind)
    const ext = (path.extname(src).toLowerCase() || '.jpg').replace(/[^.a-z0-9]/g, '')
    const hash = sha256(src)
    const dir = path.join(this.mediaRoot(), 'views', String(person.uuid))
    fs.mkdirSync(dir, { recursive: true })
    const name = `${kind}-${Date.now()}-${hash.slice(0, 8)}-${crypto.randomUUID().slice(0, 8)}${ext}`
    const dst = path.join(dir, name)
    fs.copyFileSync(src, dst)
    const img = typeof nativeImage?.createFromPath === 'function' ? nativeImage.createFromPath(dst) : null
    const size = img && !img.isEmpty() ? img.getSize() : { width: 0, height: 0 }
    const rel = path.relative(this.mediaRoot(), dst).split(path.sep).join('/')
    const version = (old?.version || 0) + 1
    const source = opts.source === 'generated' ? 'generated' : 'manual'
    this.db.prepare(`
      INSERT INTO individual_views(individual_id,kind,rel_path,source,sha256,width,height,bytes,version,locked,generation_json,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,0,NULL,?)
      ON CONFLICT(individual_id,kind) DO UPDATE SET rel_path=excluded.rel_path, source=excluded.source,
        sha256=excluded.sha256, width=excluded.width, height=excluded.height, bytes=excluded.bytes,
        version=excluded.version, created_at=excluded.created_at
    `).run(id, kind, rel, source, hash, size.width, size.height, fs.statSync(dst).size, version, now())
    if (old && old.rel_path && old.rel_path !== rel) {
      const oldAbs = path.join(this.mediaRoot(), old.rel_path)
      try { fs.rmSync(oldAbs, { force: true }) } catch {}
    }
    this.db.prepare('UPDATE individuals SET updated_at = ? WHERE id = ?').run(now(), id)
    return this.get(id)
  }

  importRefs(id: number, files: string[]): number {
    const person = this.db.prepare('SELECT uuid FROM individuals WHERE id = ?').get(id) as any
    if (!person) return 0
    const dir = path.join(this.mediaRoot(), 'refs', String(person.uuid))
    fs.mkdirSync(dir, { recursive: true })
    let count = 0
    let hasPrimary = !!this.db.prepare('SELECT 1 FROM individual_refs WHERE individual_id = ? AND is_primary = 1').get(id)
    for (const file of files) {
      try {
        const ext = (path.extname(file).toLowerCase() || '.jpg').replace(/[^.a-z0-9]/g, '')
        const dst = path.join(dir, `${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`)
        fs.copyFileSync(file, dst)
        const size = nativeImage.createFromPath(dst).getSize()
        const bytes = fs.statSync(dst).size
        this.db.prepare('INSERT INTO individual_refs(individual_id,rel_path,source_name,created_at,is_primary,width,height,bytes) VALUES(?,?,?,?,?,?,?,?)')
          .run(id, path.relative(this.mediaRoot(), dst).split(path.sep).join('/'), path.basename(file), now(), hasPrimary ? 0 : 1, size.width || null, size.height || null, bytes)
        hasPrimary = true
        count++
      } catch {}
    }
    if (count) this.db.prepare('UPDATE individuals SET updated_at = ? WHERE id = ?').run(now(), id)
    return count
  }

  setPrimaryRef(id: number, refId: number): IndividualRecord | null {
    const ref = this.db.prepare('SELECT id FROM individual_refs WHERE id = ? AND individual_id = ?').get(refId, id)
    if (!ref) return this.get(id)
    this.db.prepare('UPDATE individual_refs SET is_primary = 0 WHERE individual_id = ?').run(id)
    this.db.prepare('UPDATE individual_refs SET is_primary = 1 WHERE id = ? AND individual_id = ?').run(refId, id)
    this.db.prepare('UPDATE individuals SET updated_at = ? WHERE id = ?').run(now(), id)
    return this.get(id)
  }

  deleteRef(id: number, refId: number): IndividualRecord | null {
    const ref = this.db.prepare('SELECT rel_path, is_primary FROM individual_refs WHERE id = ? AND individual_id = ?').get(refId, id) as any
    if (!ref) return this.get(id)
    this.db.prepare('DELETE FROM individual_refs WHERE id = ? AND individual_id = ?').run(refId, id)
    try { fs.rmSync(path.join(this.mediaRoot(), String(ref.rel_path)), { force: true }) } catch {}
    if (ref.is_primary) {
      const next = this.db.prepare('SELECT id FROM individual_refs WHERE individual_id = ? ORDER BY id DESC LIMIT 1').get(id) as any
      if (next) this.db.prepare('UPDATE individual_refs SET is_primary = 1 WHERE id = ?').run(next.id)
    }
    this.db.prepare('UPDATE individuals SET updated_at = ? WHERE id = ?').run(now(), id)
    return this.get(id)
  }

  deleteView(id: number, kind: IndividualViewKind): IndividualRecord | null {
    const person = this.db.prepare('SELECT views_locked FROM individuals WHERE id = ?').get(id) as any
    if (!person) return null
    if (person.views_locked) throw new Error('四视图已锁定，请先解锁')
    const old = this.viewRow(id, kind)
    if (!old) return this.get(id)
    this.db.prepare('DELETE FROM individual_views WHERE individual_id = ? AND kind = ?').run(id, kind)
    try { fs.rmSync(path.join(this.mediaRoot(), old.rel_path), { force: true }) } catch {}
    this.db.prepare('UPDATE individuals SET updated_at = ? WHERE id = ?').run(now(), id)
    return this.get(id)
  }

  setVoice(id: number, src: string, opts: { source?: IndividualVoiceSource; note?: string | null; spec?: IndividualVoiceSpec | null } = {}): IndividualRecord | null {
    const person = this.db.prepare('SELECT uuid, kind, voice_locked, voice_spec_locked, voice_json FROM individuals WHERE id = ?').get(id) as any
    if (!person) return null
    if (person.kind === 'prop') throw new Error('道具不需要音色参考与造声提示词')
    if (person.voice_locked) throw new Error('音色参考已锁定，请先解锁')
    if (opts.spec !== undefined && person.voice_spec_locked) {
      const oldPrompt = this.voiceSpec(person.voice_json)?.prompt || ''
      const nextPrompt = this.voiceSpec(opts.spec)?.prompt || ''
      if (nextPrompt !== oldPrompt) throw new Error('造声提示词已锁定，请先解锁')
    }
    if (!/\.(wav|mp3|m4a|flac|ogg|opus)$/i.test(src)) throw new Error('只接受音频文件（wav/mp3/m4a/flac/ogg/opus）')
    const durationMs = wavDurationMs(src)
    const ext = (path.extname(src).toLowerCase() || '.wav').replace(/[^.a-z0-9]/g, '')
    const dir = path.join(this.mediaRoot(), 'voices', String(person.uuid))
    fs.mkdirSync(dir, { recursive: true })
    const dst = path.join(dir, `voice-${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`)
    fs.copyFileSync(src, dst)
    const rel = path.relative(this.mediaRoot(), dst).split(path.sep).join('/')
    const old = this.db.prepare('SELECT rel_path FROM individual_voices WHERE individual_id = ?').get(id) as any
    const source: IndividualVoiceSource = opts.source === 'voicebox' || opts.source === 'generated' ? opts.source : 'manual'
    const ts = now()
    this.db.prepare(`
      INSERT INTO individual_voices(individual_id, rel_path, duration_ms, bytes, source, note, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(individual_id) DO UPDATE SET rel_path=excluded.rel_path, duration_ms=excluded.duration_ms,
        bytes=excluded.bytes, source=excluded.source, note=excluded.note, updated_at=excluded.updated_at
    `).run(id, rel, durationMs, fs.statSync(dst).size, source, opts.note || null, ts, ts)
    if (old?.rel_path && old.rel_path !== rel) {
      try { fs.rmSync(path.join(this.mediaRoot(), old.rel_path), { force: true }) } catch {}
    }
    if (opts.spec !== undefined) {
      const spec = this.voiceSpec(opts.spec)
      this.db.prepare('UPDATE individuals SET voice_json = ? WHERE id = ?').run(spec ? JSON.stringify(spec) : null, id)
    }
    this.db.prepare('UPDATE individuals SET updated_at = ? WHERE id = ?').run(ts, id)
    return this.get(id)
  }

  setVoiceSpec(id: number, spec: IndividualVoiceSpec | null): IndividualRecord | null {
    const row = this.db.prepare('SELECT id, kind, voice_spec_locked FROM individuals WHERE id = ?').get(id) as any
    if (!row) return null
    if (row.kind === 'prop') throw new Error('道具不需要音色参考与造声提示词')
    if (row.voice_spec_locked) throw new Error('造声提示词已锁定，请先解锁')
    const voiceSpec = this.voiceSpec(spec)
    this.db.prepare('UPDATE individuals SET voice_json = ?, updated_at = ? WHERE id = ?')
      .run(voiceSpec ? JSON.stringify(voiceSpec) : null, now(), id)
    return this.get(id)
  }

  clearVoice(id: number): IndividualRecord | null {
    const person = this.db.prepare('SELECT kind, voice_locked FROM individuals WHERE id = ?').get(id) as any
    if (!person) return null
    if (person.kind === 'prop') throw new Error('道具不需要音色参考与造声提示词')
    if (person.voice_locked) throw new Error('音色参考已锁定，请先解锁')
    const old = this.db.prepare('SELECT rel_path FROM individual_voices WHERE individual_id = ?').get(id) as any
    this.db.prepare('DELETE FROM individual_voices WHERE individual_id = ?').run(id)
    if (old?.rel_path) {
      try { fs.rmSync(path.join(this.mediaRoot(), old.rel_path), { force: true }) } catch {}
    }
    this.db.prepare('UPDATE individuals SET updated_at = ? WHERE id = ?').run(now(), id)
    return this.get(id)
  }

  downloadVoice(id: number, dir: string): { path: string; bytes: number } | null {
    const person = this.db.prepare('SELECT name, kind FROM individuals WHERE id = ?').get(id) as any
    if (!person) return null
    if (person.kind === 'prop') throw new Error('道具不需要音色参考与造声提示词')
    const voice = this.db.prepare('SELECT rel_path FROM individual_voices WHERE individual_id = ?').get(id) as any
    if (!voice?.rel_path) throw new Error('该个体还没有音色参考音频')
    return copyVoiceToDir(path.join(this.mediaRoot(), String(voice.rel_path)), String(person.name || ''), dir)
  }

  delete(id: number): void {
    const person = this.db.prepare('SELECT uuid FROM individuals WHERE id = ?').get(id) as any
    if (!person) return
    this.db.prepare('DELETE FROM individual_views WHERE individual_id = ?').run(id)
    this.db.prepare('DELETE FROM individual_refs WHERE individual_id = ?').run(id)
    this.db.prepare('DELETE FROM individual_voices WHERE individual_id = ?').run(id)
    this.db.prepare('DELETE FROM individuals WHERE id = ?').run(id)
    try {
      fs.rmSync(path.join(this.mediaRoot(), 'views', String(person.uuid)), { recursive: true, force: true })
      fs.rmSync(path.join(this.mediaRoot(), 'refs', String(person.uuid)), { recursive: true, force: true })
      fs.rmSync(path.join(this.mediaRoot(), 'voices', String(person.uuid)), { recursive: true, force: true })
    } catch {}
  }
}