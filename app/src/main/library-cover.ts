import fs from 'node:fs'
import path from 'node:path'
import type { LibraryDB } from './db'

const COVER_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'bmp'])

export function setLibraryCover(db: LibraryDB, assetId: number, sourceFile: string): { rel: string; abs: string; oldRel: string | null } {
  const detail = db.detail(assetId)
  if (!detail) throw new Error('素材不存在')
  if (detail.kind !== 'text') throw new Error('只能为剧本设置封面')
  if (detail.coverLocked) throw new Error('封面已锁定，请先解锁')
  const source = path.resolve(String(sourceFile || ''))
  if (!source || !fs.existsSync(source) || !fs.statSync(source).isFile()) throw new Error('封面图片不存在')
  const ext = path.extname(source).slice(1).toLowerCase()
  if (!COVER_EXTS.has(ext)) throw new Error('不支持的封面图片格式')
  const dir = path.join(db.root, 'covers')
  fs.mkdirSync(dir, { recursive: true })
  const target = path.join(dir, `${assetId}-${Date.now()}.${ext}`)
  const oldRel = db.assetCoverRel(assetId)
  fs.copyFileSync(source, target)
  const rel = path.relative(db.root, target).split(path.sep).join('/')
  try {
    db.setAssetCover(assetId, rel)
  } catch (error) {
    fs.rmSync(target, { force: true })
    throw error
  }
  if (oldRel && oldRel !== rel) fs.rmSync(path.join(db.root, oldRel), { force: true })
  return { rel, abs: target, oldRel }
}

export function clearLibraryCover(db: LibraryDB, assetId: number): { cleared: boolean; oldRel: string | null } {
  const detail = db.detail(assetId)
  if (!detail) throw new Error('素材不存在')
  if (detail.kind !== 'text') throw new Error('只能移除剧本封面')
  if (detail.coverLocked) throw new Error('封面已锁定，请先解锁')
  const oldRel = db.assetCoverRel(assetId)
  if (!oldRel) return { cleared: false, oldRel: null }
  db.setAssetCover(assetId, null)
  fs.rmSync(path.join(db.root, oldRel), { force: true })
  return { cleared: true, oldRel }
}
