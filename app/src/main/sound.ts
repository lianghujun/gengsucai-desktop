import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { DatabaseSync } from 'node:sqlite'
import type { SoundAsset, SoundAssetPatch, SoundImportResult, SoundKind } from '../shared/ai'
import { wavDurationMs } from './timeline'

const run = promisify(execFile)
const KINDS: SoundKind[] = ['music', 'ambience', 'sfx', 'voice']
const AUDIO_EXT = /\.(wav|mp3|m4a|aac|flac|ogg|opus|aiff|wma)$/i
const MAX_BYTES = 200 * 1024 * 1024

interface SoundRow {
  id: number
  name: string
  kind: string
  rel_path: string
  sha256: string
  duration_ms: number
  bytes: number
  license: string
  tags_json: string
  loop: number
  created_at: string
  updated_at: string
}

function kind(value: unknown, fallback: SoundKind = 'music'): SoundKind {
  return KINDS.includes(value as SoundKind) ? value as SoundKind : fallback
}

function tags(value: unknown): string[] {
  if (Array.isArray(value)) return [...new Set(value.map(item => String(item).trim()).filter(Boolean))].slice(0, 12)
  return String(value || '').split(/[,，;；/]/).map(item => item.trim()).filter(Boolean).slice(0, 12)
}

async function probeDuration(file: string, ffprobe: string | null): Promise<number> {
  const wav = wavDurationMs(file)
  if (wav && wav > 0) return wav
  if (!ffprobe) return 0
  try {
    const { stdout } = await run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { timeout: 10000, windowsHide: true })
    const seconds = Number(String(stdout).trim())
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 0
  } catch {
    return 0
  }
}

function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(file)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

export class SoundStore {
  constructor(private readonly db: DatabaseSync, private readonly root: string) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sound_assets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'music',
        rel_path TEXT NOT NULL,
        sha256 TEXT NOT NULL UNIQUE,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        bytes INTEGER NOT NULL DEFAULT 0,
        license TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        loop INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sound_assets_kind ON sound_assets(kind, id DESC);
    `)
  }

  private shape(row: SoundRow): SoundAsset {
    const rel = String(row.rel_path || '')
    const abs = rel ? path.join(this.root, rel) : ''
    let tagList: string[] = []
    try {
      const parsed = JSON.parse(String(row.tags_json || '[]'))
      if (Array.isArray(parsed)) tagList = parsed.map(item => String(item))
    } catch {}
    return {
      id: Number(row.id),
      name: String(row.name || ''),
      kind: kind(row.kind),
      relPath: rel,
      url: abs && fs.existsSync(abs) ? `media://local/?p=${encodeURIComponent(abs)}` : null,
      durationMs: Number(row.duration_ms) || 0,
      bytes: Number(row.bytes) || 0,
      license: String(row.license || ''),
      tags: tagList,
      loop: row.loop === 1,
      createdAt: String(row.created_at || ''),
      updatedAt: String(row.updated_at || '')
    }
  }

  list(query = ''): SoundAsset[] {
    const q = String(query || '').trim()
    const rows = q
      ? this.db.prepare("SELECT * FROM sound_assets WHERE name LIKE ? OR tags_json LIKE ? ORDER BY id DESC").all(`%${q}%`, `%${q}%`)
      : this.db.prepare('SELECT * FROM sound_assets ORDER BY id DESC').all()
    return (rows as SoundRow[]).map(row => this.shape(row))
  }

  get(id: number): SoundAsset | null {
    const row = this.db.prepare('SELECT * FROM sound_assets WHERE id = ?').get(id) as SoundRow | undefined
    return row ? this.shape(row) : null
  }

  findByRel(relPath: string): SoundAsset | null {
    const row = this.db.prepare('SELECT * FROM sound_assets WHERE rel_path = ?').get(relPath) as SoundRow | undefined
    return row ? this.shape(row) : null
  }

  async importFiles(files: string[], ffprobe: string | null): Promise<SoundImportResult> {
    const added: SoundAsset[] = []
    let skipped = 0
    for (const raw of Array.isArray(files) ? files : []) {
      const source = path.resolve(String(raw || ''))
      if (!source || !AUDIO_EXT.test(source) || !fs.existsSync(source)) { skipped++; continue }
      const stat = fs.statSync(source)
      if (!stat.isFile() || stat.size > MAX_BYTES) { skipped++; continue }
      const sha = await hashFile(source)
      const ext = path.extname(source).toLowerCase()
      const rel = `sounds/${sha}${ext}`
      const abs = path.join(this.root, rel)
      if (!fs.existsSync(abs)) {
        fs.mkdirSync(path.dirname(abs), { recursive: true })
        await fs.promises.copyFile(source, abs)
      }
      const existing = this.db.prepare('SELECT * FROM sound_assets WHERE sha256 = ?').get(sha) as SoundRow | undefined
      if (existing) {
        if (!existing.duration_ms) {
          const durationMs = await probeDuration(abs, ffprobe)
          if (durationMs) this.db.prepare('UPDATE sound_assets SET duration_ms = ?, updated_at = ? WHERE id = ?').run(durationMs, new Date().toISOString(), existing.id)
        }
        skipped++
        continue
      }
      const base = path.basename(source, path.extname(source)).trim().slice(0, 120) || '音频'
      const durationMs = await probeDuration(abs, ffprobe)
      const now = new Date().toISOString()
      const result = this.db.prepare(`
        INSERT INTO sound_assets(name, kind, rel_path, sha256, duration_ms, bytes, license, tags_json, loop, created_at, updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)
      `).run(base, 'music', rel, sha, durationMs, stat.size, '', '[]', 0, now, now)
      const created = this.get(Number(result.lastInsertRowid))
      if (created) added.push(created)
    }
    return { added, skipped }
  }

  update(id: number, patch: SoundAssetPatch): SoundAsset {
    const row = this.db.prepare('SELECT * FROM sound_assets WHERE id = ?').get(id) as SoundRow | undefined
    if (!row) throw new Error('声音不存在')
    const current = this.shape(row)
    const name = patch.name === undefined ? current.name : (String(patch.name || '').trim().slice(0, 120) || current.name)
    const nextKind = patch.kind === undefined ? current.kind : kind(patch.kind, current.kind)
    const license = patch.license === undefined ? current.license : String(patch.license || '').trim().slice(0, 120)
    const nextTags = patch.tags === undefined ? current.tags : tags(patch.tags)
    const loop = patch.loop === undefined ? current.loop : patch.loop === true
    this.db.prepare('UPDATE sound_assets SET name = ?, kind = ?, license = ?, tags_json = ?, loop = ?, updated_at = ? WHERE id = ?')
      .run(name, nextKind, license, JSON.stringify(nextTags), loop ? 1 : 0, new Date().toISOString(), id)
    const next = this.get(id)
    if (!next) throw new Error('声音不存在')
    return next
  }

  remove(id: number): { removed: boolean; used: number } {
    const row = this.db.prepare('SELECT * FROM sound_assets WHERE id = ?').get(id) as SoundRow | undefined
    if (!row) return { removed: false, used: 0 }
    const used = this.db.prepare('SELECT COUNT(*) AS n FROM ai_timeline_clips WHERE source_rel_path = ?').get(row.rel_path) as { n: number }
    const count = Number(used?.n || 0)
    if (count > 0) throw new Error(`该声音已被 ${count} 个混音片段使用，先从时间线移除再删`)
    this.db.prepare('DELETE FROM sound_assets WHERE id = ?').run(id)
    try { fs.rmSync(path.join(this.root, row.rel_path), { force: true }) } catch {}
    return { removed: true, used: 0 }
  }
}
