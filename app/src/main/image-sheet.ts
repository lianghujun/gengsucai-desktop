import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { nativeImage } from 'electron'
import { IMAGE_SHEET_LIMITS, layoutSheet, type SheetLayout } from '../shared/image-sheet'
import { renderTaskWorkspaceHtml } from './task-workspace-render'
import { tmpFile } from './tmp'

export interface SheetImageSource {
  abs: string
  label: string
}

export interface ComposedSheet extends SheetLayout {
  bytes: number
}

function mimeOf(file: string): string {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  throw new Error(`「${path.basename(file)}」不是 png/jpg/webp 图片`)
}

function measureImageFile(file: string, label = path.basename(file)): { label: string; width: number; height: number; mime: string } {
  const stat = fs.statSync(file)
  if (!stat.isFile()) throw new Error(`「${label}」不是文件`)
  if (stat.size > IMAGE_SHEET_LIMITS.maxSourceBytes) throw new Error(`「${label}」超过 40MB`)
  const image = nativeImage.createFromPath(file)
  if (image.isEmpty()) throw new Error(`「${label}」无法读取，请换一张 png/jpg/webp 图片`)
  const size = image.getSize()
  return { label, width: size.width, height: size.height, mime: mimeOf(file) }
}

function measure(source: SheetImageSource): { label: string; width: number; height: number; mime: string } {
  return measureImageFile(source.abs, source.label)
}

export async function composeImageSheet(opts: {
  sources: SheetImageSource[]
  outAbs: string
  height: number
  widths?: number[]
  signal?: AbortSignal
}): Promise<ComposedSheet> {
  if (opts.signal?.aborted) throw new Error('已取消')
  const measured = opts.sources.map(measure)
  const layout = layoutSheet(measured, opts.height, opts.widths)
  const images = measured.map((item, index) => {
    const data = fs.readFileSync(opts.sources[index].abs).toString('base64')
    return { ...item, href: `data:${item.mime};base64,${data}` }
  })
  const tags = images.map((item, index) => `<img src="${item.href}" width="${layout.parts[index].width}" height="${layout.height}" alt="">`).join('')
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;overflow:hidden;background:#000}
.sheet{display:flex;gap:${layout.gap}px;width:${layout.width}px;height:${layout.height}px;background:#000}
.sheet img{display:block;flex:none;object-fit:contain}
</style></head><body><div class="sheet">${tags}</div></body></html>`
  const temp = tmpFile(`image-sheet-${process.pid}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.html`)
  fs.writeFileSync(temp, html, 'utf8')
  try {
    const rendered = await renderTaskWorkspaceHtml(temp, opts.outAbs, {
      width: layout.width,
      height: layout.height,
      timeoutMs: 45000
    })
    if (opts.signal?.aborted) throw new Error('已取消')
    return { ...layout, width: rendered.width, height: rendered.height, bytes: rendered.bytes }
  } finally {
    try { fs.rmSync(temp, { force: true }) } catch {}
  }
}