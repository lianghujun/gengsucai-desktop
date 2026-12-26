import type { TraitItem } from '../shared/types'

const MAX_TRAITS = 40

export function parseTraits(raw: unknown): TraitItem[] {
  let value: unknown = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) } catch { return [] }
  }
  if (!Array.isArray(value)) return []
  const out: TraitItem[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const key = String((item as any).key ?? '').trim()
    const val = String((item as any).value ?? '').trim()
    if (!key) continue
    out.push({ key, value: val })
    if (out.length >= MAX_TRAITS) break
  }
  return out
}

export function cleanTraits(items: unknown): TraitItem[] {
  if (!Array.isArray(items)) return []
  const map = new Map<string, string>()
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const key = String((item as any).key ?? '').trim().slice(0, 40)
    if (!key) continue
    const value = String((item as any).value ?? '').trim().slice(0, 400)
    map.set(key, value)
    if (map.size >= MAX_TRAITS) break
  }
  return [...map.entries()].map(([key, value]) => ({ key, value }))
}

export function cleanDescription(value: unknown): string {
  return String(value ?? '').trim().slice(0, 4000)
}
