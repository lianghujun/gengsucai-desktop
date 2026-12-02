import { nativeImage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

export interface ImageMeta {
  width: number | null
  height: number | null
  thumbPath: string | null
}

export function processImage(absPath: string, sha: string, thumbsDir: string): ImageMeta {
  try {
    const img = nativeImage.createFromPath(absPath)
    if (img.isEmpty()) return { width: null, height: null, thumbPath: null }
    const size = img.getSize()
    const dir = path.join(thumbsDir, sha.slice(0, 2))
    fs.mkdirSync(dir, { recursive: true })
    const out = path.join(dir, sha + '.jpg')
    const resized = img.resize({ width: 512, quality: 'good' })
    fs.writeFileSync(out, resized.toJPEG(82))
    return { width: size.width, height: size.height, thumbPath: out }
  } catch {
    return { width: null, height: null, thumbPath: null }
  }
}

export function guessAspect(w: number | null, h: number | null): string | null {
  if (!w || !h) return null
  const r = w / h
  const known: [number, string][] = [[16 / 9, '16:9'], [9 / 16, '9:16'], [1, '1:1'], [4 / 3, '4:3'], [3 / 2, '3:2']]
  let best: string | null = null
  let diff = 0.08
  for (const [v, label] of known) {
    const d = Math.abs(r - v)
    if (d < diff) { diff = d; best = label }
  }
  return best
}

export function resolutionLabel(w: number | null, h: number | null): string | null {
  if (!w || !h) return null
  const short = Math.min(w, h)
  if (short >= 2000) return '4K'
  if (short >= 1000) return '1080P'
  if (short >= 700) return '720P'
  return short + 'P'
}

export function sniffVideoCodec(file: string): string | null {
  try {
    const stat = fs.statSync(file)
    const size = Math.min(2_000_000, stat.size)
    const fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(size)
    fs.readSync(fd, buf, 0, size, 0)
    fs.closeSync(fd)
    const s = buf.toString('latin1')
    if (/avc1|avc3/.test(s)) return 'H.264'
    if (/hvc1|hev1/.test(s)) return 'H.265'
    if (/av01/.test(s)) return 'AV1'
    if (/vp09|vp08/.test(s)) return 'VP9'
    if (/mp4v/.test(s)) return 'MPEG-4'
    return null
  } catch {
    return null
  }
}