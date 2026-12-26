import type { AssetItem, IndividualRecord, MaterialCard, MaterialQueryReq, MaterialQueryRes, TypeTab } from '../shared/types'
import type { LibraryDB } from './db'
import type { IndividualDB } from './individuals'

const TECHNICAL_KEYS = new Set(['resolution', 'aspect_ratio'])

function resolutionOf(width: number | null | undefined, height: number | null | undefined): string | null {
  if (!width || !height) return null
  const long = Math.max(width, height)
  const short = Math.min(width, height)
  if (long >= 3840 || short >= 2160) return '4K'
  if (long >= 1920 || short >= 1080) return '1080P'
  if (long >= 1280 || short >= 720) return '720P'
  return null
}

function aspectOf(width: number | null | undefined, height: number | null | undefined): string | null {
  if (!width || !height) return null
  const ratio = width / height
  const candidates: [number, string][] = [[16 / 9, '16:9'], [9 / 16, '9:16'], [1, '1:1']]
  let best: string | null = null
  let diff = 0.08
  for (const [value, label] of candidates) {
    const current = Math.abs(ratio - value)
    if (current < diff) { diff = current; best = label }
  }
  return best
}

function individualText(item: IndividualRecord): string {
  return [
    item.name,
    item.alias,
    item.description,
    item.kind === 'prop' ? '道具' : '个体',
    ...item.traits.flatMap(trait => [trait.key, trait.value])
  ].join(' ').toLowerCase()
}

function individualMatchesFilters(item: IndividualRecord, selections: Record<string, string>): boolean {
  const ref = item.refs.find(entry => entry.primary) || item.refs[0] || null
  const text = individualText(item)
  for (const [key, value] of Object.entries(selections)) {
    if (!value) continue
    if (TECHNICAL_KEYS.has(key)) {
      if (key === 'resolution') {
        if (resolutionOf(ref?.width, ref?.height) !== value) return false
      } else if (key === 'aspect_ratio') {
        if (aspectOf(ref?.width, ref?.height) !== value) return false
      } else {
        return false
      }
      continue
    }
    if (!text.includes(value.toLowerCase())) return false
  }
  return true
}

function individualImage(item: IndividualRecord): string | null {
  const ref = item.refs.find(entry => entry.primary) || item.refs[0]
  if (ref?.url) return ref.url
  const view = item.views.find(entry => entry.kind === 'head')
    || item.views.find(entry => entry.kind === 'front')
    || item.views[0]
  return view?.url || null
}

export interface MaterialQueryDeps {
  lib: { root: string; db: LibraryDB } | null
  individualsDb: IndividualDB | null
  decorateAsset: (item: AssetItem) => AssetItem
  decorateIndividual: (record: IndividualRecord) => IndividualRecord
}

export function queryMaterials(deps: MaterialQueryDeps, req: MaterialQueryReq): MaterialQueryRes {
  const category = req?.category
  const keyword = String(req?.keyword || '').trim()
  const selections: Record<string, string> = {}
  for (const item of Array.isArray(req?.filters) ? req.filters : []) {
    if (item && typeof item.key === 'string' && typeof item.value === 'string' && item.value) selections[item.key] = item.value
  }
  const cards: MaterialCard[] = []

  if (deps.lib && category !== 'individual' && category !== 'prop') {
    const type: TypeTab = category === 'scene' ? '图片' : category === 'script' ? '文字' : '全部'
    const res = deps.lib.db.query({
      type,
      filters: Array.isArray(req?.filters) ? req.filters : [],
      keyword,
      sort: 'default',
      page: 1,
      pageSize: 100000
    })
    for (const raw of res.items) {
      const item = deps.decorateAsset({ ...raw })
      const kind = item.kind === 'text' ? 'script' : 'scene'
      cards.push({
        id: item.id,
        kind,
        title: item.title || item.name || (kind === 'script' ? '未命名剧本' : '未命名场景'),
        url: item.url,
        thumbUrl: item.thumbUrl,
        coverUrl: item.coverUrl || null,
        resolution: item.resolution,
        bytes: item.bytes,
        refs: 0,
        analysisStatus: item.analysisStatus || null,
        updatedAt: item.importedAt || ''
      })
    }
  }

  if (deps.individualsDb && category !== 'scene' && category !== 'script') {
    const needle = keyword.toLowerCase()
    const rows = deps.individualsDb.list()
    for (const raw of rows) {
      if (category === 'individual' && raw.kind !== 'individual') continue
      if (category === 'prop' && raw.kind !== 'prop') continue
      if (needle && !individualText(raw).includes(needle)) continue
      if (!individualMatchesFilters(raw, selections)) continue
      const record = deps.decorateIndividual(raw)
      cards.push({
        id: record.id,
        kind: record.kind === 'prop' ? 'prop' : 'individual',
        title: record.name || (record.kind === 'prop' ? '未命名道具' : '未命名个体'),
        url: individualImage(record),
        thumbUrl: null,
        coverUrl: null,
        resolution: null,
        bytes: null,
        refs: record.refs.length,
        analysisStatus: null,
        updatedAt: record.updatedAt || ''
      })
    }
  }

  cards.sort((a, b) => {
    const left = a.updatedAt || ''
    const right = b.updatedAt || ''
    if (left !== right) return right.localeCompare(left)
    if (a.id !== b.id) return b.id - a.id
    return a.kind.localeCompare(b.kind)
  })

  const pageSize = Math.max(1, Math.min(500, Math.floor(Number(req?.pageSize) || 24)))
  const page = Math.max(1, Math.floor(Number(req?.page) || 1))
  const start = (page - 1) * pageSize
  return { total: cards.length, items: cards.slice(start, start + pageSize) }
}
