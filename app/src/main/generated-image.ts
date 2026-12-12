import { createHash } from 'node:crypto'
import type { LibraryDB } from './db'

export interface SavedGenerated {
  assetId: number
  relPath: string
  parentAssetId: number | null
  reused: boolean
}

export function saveGeneratedDataUrl(db: LibraryDB, raw: string, title: string, parentAssetId: number | null): SavedGenerated {
  const match = /^data:image\/([a-z0-9+.-]+);base64,(.+)$/i.exec(String(raw || ''))
  if (!match) throw new Error('图片数据格式无效')
  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase()
  if (!['png', 'jpg', 'webp'].includes(ext)) throw new Error('只支持 PNG/JPG/WebP')
  const parent = parentAssetId == null ? null : Number(parentAssetId)
  if (parent != null) {
    const row = db.db.prepare('SELECT kind, parent_asset_id FROM assets WHERE id = ?').get(parent) as any
    if (!row || row.kind !== 'image') throw new Error('父场景不存在或不是图片')
    if (row.parent_asset_id != null) throw new Error('变体不能再挂变体')
  }
  const buffer = Buffer.from(match[2], 'base64')
  const sha = createHash('sha256').update(buffer).digest('hex')
  const existing = db.db.prepare('SELECT id, rel_path, parent_asset_id FROM assets WHERE sha256 = ?').get(sha) as any
  if (existing) {
    if (parent != null && Number(existing.parent_asset_id) !== parent) throw new Error('相同图片已在素材库，不能重复保存')
    return { assetId: Number(existing.id), relPath: String(existing.rel_path), parentAssetId: existing.parent_asset_id == null ? null : Number(existing.parent_asset_id), reused: true }
  }
  const safeTitle = String(title || '生成图片').slice(0, 120)
  const saved = db.saveGeneratedImage(buffer, ext, parent, safeTitle)
  return { assetId: saved.id, relPath: saved.relPath, parentAssetId: parent, reused: false }
}