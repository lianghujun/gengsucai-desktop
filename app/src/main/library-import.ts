import fs from 'node:fs'
import path from 'node:path'
import type { ImportResult, Kind } from '../shared/types'
import type { LibraryDB } from './db'
import { hashFile } from './hash-file'
import { guessAspect, processImage, resolutionLabel } from './media'
import { readScriptTitle } from './text-encoding'

export const EXT_KIND: Record<string, Kind> = {
  jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', gif: 'image', bmp: 'image',
  txt: 'text', md: 'text'
}

export const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp',
  mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm', avi: 'video/x-msvideo',
  wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg',
  txt: 'text/plain', md: 'text/markdown'
}

export const IND_IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'])

export function kindOfFile(file: string): Kind | null {
  return EXT_KIND[path.extname(file).slice(1).toLowerCase()] || null
}

export function expandImportPaths(paths: string[], opts: { kind?: Kind } = {}): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (p: string) => {
    const ext = path.extname(p).slice(1).toLowerCase()
    const kind = EXT_KIND[ext]
    if (!kind || (opts.kind && kind !== opts.kind)) return
    const key = p.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(p)
  }
  const walk = (dir: string, depth: number) => {
    if (depth > 8 || out.length >= 5000) return
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p, depth + 1)
      else if (e.isFile()) add(p)
      if (out.length >= 5000) return
    }
  }
  for (const p of paths) {
    try {
      const st = fs.statSync(p)
      if (st.isDirectory()) walk(p, 0)
      else if (st.isFile()) add(p)
    } catch {}
  }
  return out
}

export function expandIndividualImages(paths: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (p: string) => {
    const ext = path.extname(p).slice(1).toLowerCase()
    if (!IND_IMAGE_EXT.has(ext)) return
    const key = p.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(p)
  }
  const walk = (dir: string, depth: number) => {
    if (depth > 6 || out.length >= 60) return
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p, depth + 1)
      else if (e.isFile()) add(p)
      if (out.length >= 60) return
    }
  }
  for (const p of paths) {
    try {
      const st = fs.statSync(p)
      if (st.isDirectory()) walk(p, 0)
      else if (st.isFile()) add(p)
    } catch {}
  }
  return out
}

export function deriveIndividualName(files: string[]): string {
  const file = files[0] || ''
  let name = path.basename(file, path.extname(file)).trim()
  if (!name || /^\d+$/.test(name) || /^[0-9a-f]{16,}$/i.test(name)) name = path.basename(path.dirname(file)).trim()
  if (/^[0-9a-f]{16,}$/i.test(name)) name = ''
  return name.slice(0, 40) || '新建个体'
}

export interface LibraryFileImportResult extends ImportResult {
  created: number[]
}

export async function importFilesInto(
  target: { root: string; db: LibraryDB } | null,
  files: string[],
  opts: { onlyKind?: Kind } = {}
): Promise<LibraryFileImportResult> {
  const out: LibraryFileImportResult = { imported: 0, duplicated: 0, failed: [], ids: [], created: [] }
  if (!target) return out
  for (const file of files) {
    try {
      const ext = path.extname(file).slice(1).toLowerCase()
      const kind = EXT_KIND[ext]
      if (!kind) { out.failed.push({ file, reason: '不支持的类型' }); continue }
      if (opts.onlyKind && kind !== opts.onlyKind) {
        out.failed.push({ file, reason: opts.onlyKind === 'image' ? '不是图片' : '不是剧本' })
        continue
      }
      const stat = fs.statSync(file)
      if (!stat.isFile()) { out.failed.push({ file, reason: '不是文件' }); continue }
      const sha = await hashFile(file)
      const reused = target.db.findBySha(sha)
      if (reused) { out.duplicated++; out.ids.push(Number(reused.id)); continue }
      const dir = path.join(target.root, 'assets', sha.slice(0, 2))
      fs.mkdirSync(dir, { recursive: true })
      const dest = path.join(dir, sha + '.' + ext)
      const tmp = path.join(target.root, '.import-' + sha)
      fs.copyFileSync(file, tmp)
      fs.renameSync(tmp, dest)
      const rel = path.relative(target.root, dest).split(path.sep).join('/')
      let width: number | null = null
      let height: number | null = null
      if (kind === 'image') {
        const info = processImage(dest, sha, path.join(target.root, 'thumbs'))
        width = info.width
        height = info.height
      }
      const title = kind === 'text' ? readScriptTitle(file, path.basename(file)) : path.basename(file)
      const id = target.db.insertAsset({
        sha256: sha, relPath: rel, originalName: path.basename(file), kind,
        mime: MIME[ext] || 'application/octet-stream', bytes: stat.size,
        width, height, resolution: resolutionLabel(width, height),
        aspectRatio: guessAspect(width, height), title
      })
      out.imported++
      out.ids.push(id)
      out.created.push(id)
    } catch (err: any) {
      out.failed.push({ file, reason: err?.message || '导入失败' })
    }
  }
  return out
}
