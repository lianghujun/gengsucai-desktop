import type { IndividualEntityType, IndividualRecord } from '../../shared/types'

const TYPE_LABEL: Record<IndividualEntityType, string> = {
  person: '人物',
  animal: '动物',
  virtual: '虚拟角色',
  mascot: '吉祥物',
  prop: '道具',
  other: '其他'
}

const TECHNICAL_KEYS = new Set(['codec', 'resolution', 'aspect_ratio'])

function resolutionOf(width: number | null, height: number | null): string | null {
  if (!width || !height) return null
  const long = Math.max(width, height)
  const short = Math.min(width, height)
  if (long >= 3840 || short >= 2160) return '4K'
  if (long >= 1920 || short >= 1080) return '1080P'
  if (long >= 1280 || short >= 720) return '720P'
  return null
}

function aspectOf(width: number | null, height: number | null): string | null {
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

function codecOf(sourceName: string | null): string | null {
  const ext = (sourceName || '').split('.').pop()?.toLowerCase()
  if (ext === 'png') return 'PNG'
  if (ext === 'jpg' || ext === 'jpeg') return 'JPEG'
  if (ext === 'webp') return 'WebP'
  return null
}

export function individualMatchesFilters(item: IndividualRecord, selections: Record<string, string>): boolean {
  const ref = item.refs.find(entry => entry.primary) || item.refs[0] || null
  const text = [
    item.name,
    item.alias,
    item.description,
    TYPE_LABEL[item.entityType],
    ...item.traits.flatMap(trait => [trait.key, trait.value])
  ].join(' ').toLowerCase()
  for (const [key, value] of Object.entries(selections)) {
    if (!value) continue
    if (TECHNICAL_KEYS.has(key)) {
      if (key === 'resolution') {
        if (resolutionOf(ref?.width ?? null, ref?.height ?? null) !== value) return false
      } else if (key === 'aspect_ratio') {
        if (aspectOf(ref?.width ?? null, ref?.height ?? null) !== value) return false
      } else if (key === 'codec') {
        if (codecOf(ref?.sourceName ?? null) !== value) return false
      } else {
        return false
      }
      continue
    }
    if (!text.includes(value.toLowerCase())) return false
  }
  return true
}