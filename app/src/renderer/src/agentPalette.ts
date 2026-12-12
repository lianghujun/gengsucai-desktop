export interface PaletteItem {
  kind: string
  id: string
  label: string
  type: string
}

export function resolveRecentPaletteItems(recent: readonly PaletteItem[], groups: Record<string, readonly PaletteItem[] | undefined>): PaletteItem[] {
  const live = new Map<string, PaletteItem>()
  for (const items of Object.values(groups)) {
    for (const item of items || []) live.set(`${item.kind}:${item.id}`, item)
  }
  return recent.flatMap(item => {
    const found = live.get(`${item.kind}:${item.id}`)
    return found ? [found] : []
  })
}
