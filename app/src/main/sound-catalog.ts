import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app } from 'electron'
import { unzipSync } from 'fflate'
import type { SoundImportResult, SoundKind } from '../shared/ai'
import type { SoundStore } from './sound'

interface CatalogEntry {
  pack: string
  file: string
  name: string
  tags: string[]
}

interface TrackEntry {
  file: string
  url: string
  name: string
  kind: SoundKind
  tags: string[]
  author: string
  loop: boolean
}

export interface SoundCatalog {
  packs: { slug: string; title: string }[]
  sfx: CatalogEntry[]
  tracks: TrackEntry[]
}

const SOUND_KINDS: SoundKind[] = ['music', 'ambience', 'sfx', 'voice']

function textList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(item => String(item || '').trim()).filter(Boolean) : []
}

// 在线目录是随安装包分发的数据文件；改清单不需要改代码，重启生效。
export function loadSoundCatalog(): SoundCatalog {
  const file = path.join(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'), '声音目录.json')
  let raw: any
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    throw new Error(`读取声音目录失败：${file}`)
  }
  const packs = (Array.isArray(raw?.packs) ? raw.packs : [])
    .map((pack: any) => ({ slug: String(pack?.slug || '').trim(), title: String(pack?.title || '').trim() }))
    .filter((pack: any) => pack.slug && pack.title)
  const packSlugs = new Set(packs.map((pack: any) => pack.slug))
  const sfx = (Array.isArray(raw?.sfx) ? raw.sfx : [])
    .map((item: any) => ({
      pack: String(item?.pack || '').trim(),
      file: String(item?.file || '').trim(),
      name: String(item?.name || '').trim(),
      tags: textList(item?.tags)
    }))
    .filter((item: any) => packSlugs.has(item.pack) && item.file && item.name)
  const tracks = (Array.isArray(raw?.tracks) ? raw.tracks : [])
    .map((item: any) => ({
      file: String(item?.file || '').trim(),
      url: String(item?.url || '').trim(),
      name: String(item?.name || '').trim(),
      kind: (SOUND_KINDS.includes(item?.kind) ? item.kind : 'music') as SoundKind,
      tags: textList(item?.tags),
      author: String(item?.author || '').trim(),
      loop: item?.loop === true
    }))
    .filter((item: any) => item.file && item.name && item.author && item.url.startsWith('https://'))
  if (!packs.length || !sfx.length) throw new Error(`声音目录缺少音效包或音效条目：${file}`)
  return { packs, sfx, tracks }
}

const PACK_LIMIT = 10 * 1024 * 1024
const TRACK_LIMIT = 20 * 1024 * 1024
const TRACK_CHUNK_SIZE = 512 * 1024
const TRACK_PARALLEL = 4
const DOWNLOAD_TIMEOUT_MS = 30000
const TRACK_TIMEOUT_MS = 60000

export interface SoundCatalogResult extends SoundImportResult {
  packs: string[]
  missing: number
}

export interface TrackCatalogResult extends SoundImportResult {
  sources: string[]
  missing: number
}

async function resolvePackUrl(slug: string): Promise<string> {
  const id = Buffer.from(`assets/${slug}`, 'utf8').toString('hex')
  const response = await fetch(`https://kenney.nl/download-link/${id}`, {
    headers: { Referer: `https://kenney.nl/assets/${slug}`, 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
  })
  if (!response.ok) throw new Error(`获取音效包 ${slug} 失败：HTTP ${response.status}`)
  const data = await response.json() as { url?: string }
  const url = String(data?.url || '')
  if (!url.startsWith('https://kenney.nl/')) throw new Error(`音效包 ${slug} 下载地址异常`)
  return url
}

async function downloadPack(slug: string): Promise<Record<string, Uint8Array>> {
  const url = await resolvePackUrl(slug)
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`下载音效包 ${slug} 失败：HTTP ${response.status}`)
  const declared = Number(response.headers.get('content-length') || 0)
  if (declared > PACK_LIMIT) throw new Error(`音效包 ${slug} 超过大小限制`)
  const buffer = new Uint8Array(await response.arrayBuffer())
  if (buffer.byteLength > PACK_LIMIT) throw new Error(`音效包 ${slug} 超过大小限制`)
  return unzipSync(buffer)
}

export async function fetchKenneyCc0Sounds(store: SoundStore, ffprobe: string | null): Promise<SoundCatalogResult> {
  const catalog = loadSoundCatalog()
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-sound-'))
  try {
    const files = new Map<string, string>()
    const packs: string[] = []
    for (const pack of catalog.packs) {
      const entries = await downloadPack(pack.slug)
      packs.push(pack.title)
      for (const entry of catalog.sfx.filter(item => item.pack === pack.slug)) {
        const bytes = entries[entry.file]
        if (!bytes) continue
        const target = path.join(tmp, `${entry.pack}-${path.basename(entry.file)}`)
        fs.writeFileSync(target, bytes)
        files.set(`${entry.pack}:${path.basename(entry.file)}`, target)
      }
    }
    if (!files.size) throw new Error('音效包里没有找到可导入的音频')
    const imported = await store.importFiles([...files.values()], ffprobe)
    const existing = new Map(store.list('').map(asset => [asset.name, asset]))
    for (const entry of catalog.sfx) {
      const key = `${entry.pack}-${path.basename(entry.file, path.extname(entry.file))}`
      const asset = existing.get(key)
      if (!asset) continue
      const packTitle = catalog.packs.find(pack => pack.slug === entry.pack)?.title || entry.pack
      store.update(asset.id, {
        name: entry.name,
        kind: 'sfx',
        license: `CC0 1.0 · Kenney ${packTitle}`,
        tags: ['Kenney', 'CC0', ...entry.tags]
      })
    }
    return { added: imported.added, skipped: imported.skipped, packs, missing: catalog.sfx.length - files.size }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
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

async function fetchChunk(url: string, start: number, end: number): Promise<Uint8Array> {
  let lastError: unknown = null
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { Range: `bytes=${start}-${end}` },
        signal: AbortSignal.timeout(TRACK_TIMEOUT_MS)
      })
      if (response.status !== 206) throw new Error(`HTTP ${response.status}`)
      const buffer = new Uint8Array(await response.arrayBuffer())
      if (buffer.byteLength !== end - start + 1) throw new Error('分片不完整')
      return buffer
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('分片下载失败')
}

async function downloadTrack(entry: TrackEntry, target: string): Promise<void> {
  const head = await fetch(entry.url, { method: 'HEAD', signal: AbortSignal.timeout(TRACK_TIMEOUT_MS) })
  if (!head.ok) throw new Error(`下载 ${entry.name} 失败：HTTP ${head.status}`)
  const size = Number(head.headers.get('content-length') || 0)
  if (!size) throw new Error(`下载 ${entry.name} 失败：文件大小未知`)
  if (size > TRACK_LIMIT) throw new Error(`${entry.name} 超过大小限制`)
  const starts: number[] = []
  for (let start = 0; start < size; start += TRACK_CHUNK_SIZE) starts.push(start)
  const parts = new Array<Uint8Array>(starts.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < starts.length) {
      const index = next++
      const start = starts[index]
      const end = Math.min(start + TRACK_CHUNK_SIZE, size) - 1
      parts[index] = await fetchChunk(entry.url, start, end)
    }
  }
  await Promise.all(Array.from({ length: Math.min(TRACK_PARALLEL, starts.length) }, worker))
  fs.writeFileSync(target, Buffer.concat(parts.map(part => Buffer.from(part)), size))
}

export async function fetchOpenCc0Tracks(store: SoundStore, ffprobe: string | null): Promise<TrackCatalogResult> {
  const catalog = loadSoundCatalog()
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-track-'))
  try {
    const downloads: { entry: TrackEntry; file: string }[] = []
    for (const entry of catalog.tracks) {
      const target = path.join(tmp, entry.file)
      await downloadTrack(entry, target)
      downloads.push({ entry, file: target })
    }
    const imported = await store.importFiles(downloads.map(item => item.file), ffprobe)
    for (const { entry, file } of downloads) {
      const sha = await hashFile(file)
      const asset = store.findByRel(`sounds/${sha}${path.extname(file).toLowerCase()}`)
      if (!asset) continue
      store.update(asset.id, {
        name: entry.name,
        kind: entry.kind,
        license: `CC0 1.0 · ${entry.author}`,
        tags: ['CC0', entry.author, ...entry.tags],
        loop: entry.loop
      })
    }
    return {
      added: imported.added,
      skipped: imported.skipped,
      sources: [...new Set(catalog.tracks.map(entry => entry.author))],
      missing: catalog.tracks.length - downloads.length
    }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  }
}
