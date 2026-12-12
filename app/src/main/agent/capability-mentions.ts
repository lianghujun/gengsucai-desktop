import type { AgentRef } from '../../shared/agent'
import type { CapabilityList } from '../../shared/types'

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function withCapabilityMentions(text: string, refs: AgentRef[], caps: CapabilityList | null): AgentRef[] {
  if (!caps) return refs
  const lower = text.toLowerCase()
  const hit = (name: string): boolean => {
    const value = name.trim().toLowerCase()
    if (value.length < 3) return false
    if (/^[a-z0-9 _.-]+$/i.test(value)) {
      const escaped = escapeRegExp(value)
      return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(text)
    }
    return lower.includes(value)
  }
  const next = [...refs]
  const seen = new Set(next.map(ref => `${ref.kind}:${ref.id}`))
  const add = (kind: 'mcp' | 'skill', id: string, label: string) => {
    const key = `${kind}:${id}`
    if (seen.has(key)) return
    seen.add(key)
    next.push({ kind, id, label } as AgentRef)
  }
  for (const server of caps.mcpServers || []) {
    if (hit(server.name) || hit(server.id)) add('mcp', server.id, server.name)
  }
  for (const skill of caps.skills || []) {
    if (hit(skill.name) || hit(skill.id) || hit(skill.slug || '')) add('skill', skill.id, skill.name)
  }
  return next
}