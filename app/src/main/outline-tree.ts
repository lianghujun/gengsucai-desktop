function num(value: unknown, fallback = 0): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

export function walkOutlineShots(nodes: any[], visitShot: (id: number, node: any) => void): Set<number> {
  const children = new Map<number | null, any[]>()
  for (const node of nodes) {
    const parent = node.parent_id == null ? null : Number(node.parent_id)
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent)!.push(node)
  }
  for (const list of children.values()) list.sort((a, b) => num(a.sort) - num(b.sort) || Number(a.id) - Number(b.id))
  const visited = new Set<number>()
  const visit = (parent: number | null) => {
    for (const node of children.get(parent) || []) {
      if (node.kind === 'shot') {
        const id = Number(node.id)
        if (visited.has(id)) continue
        visited.add(id)
        visitShot(id, node)
      } else {
        visit(Number(node.id))
      }
    }
  }
  visit(null)
  return visited
}
