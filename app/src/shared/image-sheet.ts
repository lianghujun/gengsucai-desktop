import type { IndividualViewKind } from './types'

export const SHEET_VIEW_ORDER: IndividualViewKind[] = ['head', 'front', 'side', 'back']

export const SHEET_VIEW_LABELS: Record<IndividualViewKind, string> = {
  head: '头部特写',
  front: '正面',
  side: '侧面',
  back: '背面'
}

export const IMAGE_SHEET_LIMITS = {
  minImages: 2,
  maxImages: 8,
  minHeight: 512,
  maxHeight: 2048,
  defaultHeight: 1080,
  maxWidth: 3840,
  gap: 8,
  maxSourceBytes: 40 * 1024 * 1024
} as const

export function normalizeSheetViews(input: unknown): IndividualViewKind[] {
  if (input == null || (Array.isArray(input) && !input.length)) return [...SHEET_VIEW_ORDER]
  if (!Array.isArray(input)) throw new Error('views 需要是视图槽位数组')
  const picked: IndividualViewKind[] = []
  for (const value of input) {
    if (!SHEET_VIEW_ORDER.includes(value as IndividualViewKind)) {
      throw new Error(`视图槽位只能是 ${SHEET_VIEW_ORDER.join('、')}`)
    }
    const kind = value as IndividualViewKind
    if (!picked.includes(kind)) picked.push(kind)
  }
  if (!picked.length) throw new Error('至少选择一个视图槽位')
  return picked
}

export interface SheetSourceSize {
  label: string
  width: number
  height: number
}

export interface SheetLayoutPart {
  label: string
  width: number
  height: number
}

export interface SheetLayout {
  width: number
  height: number
  gap: number
  parts: SheetLayoutPart[]
}

export function layoutSheet(sources: SheetSourceSize[], height: number, widths?: number[]): SheetLayout {
  const targetHeight = Math.round(Number(height))
  if (!Number.isFinite(targetHeight) || targetHeight < IMAGE_SHEET_LIMITS.minHeight || targetHeight > IMAGE_SHEET_LIMITS.maxHeight) {
    throw new Error(`拼合高度取 ${IMAGE_SHEET_LIMITS.minHeight}–${IMAGE_SHEET_LIMITS.maxHeight}`)
  }
  if (sources.length < IMAGE_SHEET_LIMITS.minImages || sources.length > IMAGE_SHEET_LIMITS.maxImages) {
    throw new Error(`拼合图片数量取 ${IMAGE_SHEET_LIMITS.minImages}–${IMAGE_SHEET_LIMITS.maxImages} 张`)
  }
  if (widths != null) {
    if (!Array.isArray(widths) || widths.length !== sources.length) {
      throw new Error(`widths 需要与图片数量一致（${sources.length} 个）`)
    }
    if (widths.some(value => !Number.isFinite(value) || value <= 0)) throw new Error('widths 每项需要是大于 0 的数字')
  }
  const natural = sources.map(source => {
    if (!(source.width > 0) || !(source.height > 0)) throw new Error(`「${source.label}」尺寸无效`)
    return targetHeight * source.width / source.height
  })
  const total = natural.reduce((sum, value) => sum + value, 0)
  const parts = sources.map((source, index) => {
    const ratio = widths ? widths[index] / widths.reduce((sum, value) => sum + value, 0) : natural[index] / total
    return {
      label: source.label,
      width: Math.max(1, Math.round(total * ratio)),
      height: targetHeight
    }
  })
  const width = parts.reduce((sum, part) => sum + part.width, 0) + IMAGE_SHEET_LIMITS.gap * (parts.length - 1)
  if (width > IMAGE_SHEET_LIMITS.maxWidth) {
    throw new Error(`联合参考图宽度 ${width} 超过 ${IMAGE_SHEET_LIMITS.maxWidth}；请降低 height 或减少图片`)
  }
  return { width, height: targetHeight, gap: IMAGE_SHEET_LIMITS.gap, parts }
}