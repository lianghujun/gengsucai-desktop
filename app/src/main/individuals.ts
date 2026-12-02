import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { nativeImage } from 'electron'
import { DatabaseSync } from 'node:sqlite'
import type {
  IndividualEntityType, IndividualInput, IndividualRecord, IndividualStatus, IndividualRef,
  IndividualTrait, IndividualView, IndividualViewKind
} from '../shared/types'

const VIEW_KINDS: IndividualViewKind[] = ['head', 'front', 'back', 'side']
const ENTITY_TYPES = new Set<IndividualEntityType>(['person', 'animal', 'virtual', 'mascot', 'other'])

const SCHEMA = `
CREATE TABLE IF NOT EXISTS individuals (
  id INTEGER PRIMARY KEY, uuid TEXT UNIQUE NOT NULL, name TEXT NOT NULL, alias TEXT DEFAULT '',
  entity_type TEXT NOT NULL DEFAULT 'person', description TEXT DEFAULT '', traits_json TEXT DEFAULT '[]', rights TEXT DEFAULT '',
  locked INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS individual_views (
  id INTEGER PRIMARY KEY, individual_id INTEGER NOT NULL, kind TEXT NOT NULL,
  rel_path TEXT NOT NULL, source TEXT DEFAULT 'manual', sha256 TEXT, width INTEGER, height INTEGER,
  bytes INTEGER, version INTEGER DEFAULT 1, locked INTEGER DEFAULT 0, generation_json TEXT, created_at TEXT,
  UNIQUE(individual_id, kind)
);
CREATE TABLE IF NOT EXISTS individual_refs (
  id INTEGER PRIMARY KEY, individual_id INTEGER NOT NULL, rel_path TEXT NOT NULL,
  source_name TEXT, is_primary INTEGER DEFAULT 0, created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_individuals_updated ON individuals(updated_at DESC);
`

function now(): string {
  return new Date().toISOString()
}

function sha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

export class IndividualDB {
  readonly root: string
  readonly db: DatabaseSync

  constructor(root: string) {
    this.root = root
    fs.mkdirSync(path.join(root, 'media', 'views'), { recursive: true })
    fs.mkdirSync(path.join(root, 'media', 'refs'), { recursive: true })
    this.db = new DatabaseSync(path.join(root, 'individuals.db'))
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec(SCHEMA)
    const cols = new Set((this.db.prepare('PRAGMA table_info(individuals)').all() as any[]).map(c => c.name))
    if (!cols.has('rights')) this.db.exec("ALTER TABLE individuals ADD COLUMN rights TEXT DEFAULT ''")
    const viewCols = new Set((this.db.prepare('PRAGMA table_info(individual_views)').all() as any[]).map(c => c.name))
    if (!viewCols.has('generation_json')) this.db.exec('ALTER TABLE individual_views ADD COLUMN generation_json TEXT')
    const refCols = new Set((this.db.prepare('PRAGMA table_info(individual_refs)').all() as any[]).map(c => c.name))
    if (!refCols.has('is_primary')) this.db.exec('ALTER TABLE individual_refs ADD COLUMN is_primary INTEGER DEFAULT 0')
  }

  mediaRoot(): string {
    return path.join(this.root, 'media')
  }

  private parseTraits(raw: unknown): IndividualTrait[] {
    try {
      const arr = JSON.parse(String(raw || '[]'))
      return Array.isArray(arr) ? arr.filter(x => x && typeof x.key === 'string' && typeof x.value === 'string') : []
    } catch { return [] }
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
        locked: !!r.locked, version: r.version || 1,
        generation: r.generation_json ? (() => { try { return JSON.parse(r.generation_json) } catch { return null } })() : null
      } as IndividualView]
    })
  }

  private statusOf(locked: boolean, views: IndividualView[]): IndividualStatus {
    if (locked) return 'locked'
    return views.length >= VIEW_KINDS.length ? 'draft' : 'missing'
  }

  private refs(id: number): IndividualRef[] {
    const rows = this.db.prepare(
      'SELECT id, rel_path, source_name, is_primary FROM individual_refs WHERE individual_id = ? ORDER BY is_primary DESC, id DESC'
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
      primary: !!r.is_primary
    }))
  }

  private record(row: any): IndividualRecord {
    const views = this.views(row.id)
    const refs = this.refs(row.id)
    return {
      id: row.id,
      uuid: row.uuid,
      name: row.name,
      alias: row.alias || '',
      entityType: ENTITY_TYPES.has(row.entity_type) ? row.entity_type : 'person',
      description: row.description || '',
      traits: this.parseTraits(row.traits_json),
      rights: row.rights || '',
      views,
      refs,
      status: this.statusOf(!!row.locked, views),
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
    const res = this.db.prepare(`
      INSERT INTO individuals(uuid,name,alias,entity_type,description,traits_json,rights,locked,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,0,?,?)
    `).run(uuid, input.name.trim(), input.alias.trim(), input.entityType, input.description.trim(), JSON.stringify(input.traits || []), (input.rights || '').trim(), ts, ts)
    return this.get(Number(res.lastInsertRowid))!
  }

  update(id: number, patch: Partial<IndividualInput> & { locked?: boolean }): IndividualRecord | null {
    const row = this.db.prepare('SELECT * FROM individuals WHERE id = ?').get(id) as any
    if (!row) return null
    const traits = patch.traits !== undefined ? JSON.stringify(patch.traits) : row.traits_json
    this.db.prepare(`
      UPDATE individuals SET name=?, alias=?, entity_type=?, description=?, traits_json=?, rights=?, locked=?, updated_at=? WHERE id=?
    `).run(
      patch.name !== undefined ? patch.name.trim() : row.name,
      patch.alias !== undefined ? patch.alias.trim() : row.alias,
      patch.entityType && ENTITY_TYPES.has(patch.entityType) ? patch.entityType : row.entity_type,
      patch.description !== undefined ? patch.description.trim() : row.description,
      traits,
      patch.rights !== undefined ? patch.rights.trim() : (row.rights || ''),
      patch.locked !== undefined ? (patch.locked ? 1 : 0) : row.locked,
      now(),
      id
    )
    return this.get(id)
  }

  private viewRow(id: number, kind: IndividualViewKind): any {
    return this.db.prepare('SELECT * FROM individual_views WHERE individual_id = ? AND kind = ?').get(id, kind)
  }

  importView(id: number, kind: IndividualViewKind, src: string, opts: { source?: 'manual' | 'generated'; generation?: unknown } = {}): IndividualRecord | null {
    const person = this.db.prepare('SELECT uuid, locked FROM individuals WHERE id = ?').get(id) as any
    if (!person) return null
    const old = this.viewRow(id, kind)
    if (old?.locked) throw new Error('该视图已锁定，先解锁再替换')
    const ext = (path.extname(src).toLowerCase() || '.jpg').replace(/[^.a-z0-9]/g, '')
    const hash = sha256(src)
    const dir = path.join(this.mediaRoot(), 'views', String(person.uuid))
    fs.mkdirSync(dir, { recursive: true })
    const name = `${kind}-${Date.now()}-${hash.slice(0, 8)}${ext}`
    const dst = path.join(dir, name)
    fs.copyFileSync(src, dst)
    const img = nativeImage.createFromPath(dst)
    const size = img.isEmpty() ? { width: 0, height: 0 } : img.getSize()
    const rel = path.relative(this.mediaRoot(), dst).split(path.sep).join('/')
    const version = (old?.version || 0) + 1
    const source = opts.source === 'generated' ? 'generated' : 'manual'
    const generation = opts.generation ? JSON.stringify(opts.generation) : null
    this.db.prepare(`
      INSERT INTO individual_views(individual_id,kind,rel_path,source,sha256,width,height,bytes,version,locked,generation_json,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,0,?,?)
      ON CONFLICT(individual_id,kind) DO UPDATE SET rel_path=excluded.rel_path, source=excluded.source,
        sha256=excluded.sha256, width=excluded.width, height=excluded.height, bytes=excluded.bytes,
        version=excluded.version, generation_json=excluded.generation_json, created_at=excluded.created_at
    `).run(id, kind, rel, source, hash, size.width, size.height, fs.statSync(dst).size, version, generation, now())
    if (old && old.rel_path) {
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
        this.db.prepare('INSERT INTO individual_refs(individual_id,rel_path,source_name,created_at,is_primary) VALUES(?,?,?,?,?)')
          .run(id, path.relative(this.mediaRoot(), dst).split(path.sep).join('/'), path.basename(file), now(), hasPrimary ? 0 : 1)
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
    const old = this.viewRow(id, kind)
    if (!old) return this.get(id)
    if (old.locked) throw new Error('该视图已锁定，先解锁再删除')
    this.db.prepare('DELETE FROM individual_views WHERE individual_id = ? AND kind = ?').run(id, kind)
    try { fs.rmSync(path.join(this.mediaRoot(), old.rel_path), { force: true }) } catch {}
    this.db.prepare('UPDATE individuals SET updated_at = ? WHERE id = ?').run(now(), id)
    return this.get(id)
  }

  setViewLocked(id: number, kind: IndividualViewKind, locked: boolean): IndividualRecord | null {
    this.db.prepare('UPDATE individual_views SET locked = ? WHERE individual_id = ? AND kind = ?').run(locked ? 1 : 0, id, kind)
    this.db.prepare('UPDATE individuals SET updated_at = ? WHERE id = ?').run(now(), id)
    return this.get(id)
  }

  delete(id: number): void {
    const person = this.db.prepare('SELECT uuid FROM individuals WHERE id = ?').get(id) as any
    if (!person) return
    this.db.prepare('DELETE FROM individual_views WHERE individual_id = ?').run(id)
    this.db.prepare('DELETE FROM individual_refs WHERE individual_id = ?').run(id)
    this.db.prepare('DELETE FROM individuals WHERE id = ?').run(id)
    try {
      fs.rmSync(path.join(this.mediaRoot(), 'views', String(person.uuid)), { recursive: true, force: true })
      fs.rmSync(path.join(this.mediaRoot(), 'refs', String(person.uuid)), { recursive: true, force: true })
    } catch {}
  }
}