import type { CapabilityManager } from '../capabilities/manager'
import type { ToolChangeSet, ToolContext, ToolEntityKind, ToolEntityRef } from './tools'

export function obj(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false }
}

export function changed(created: ToolEntityRef[] = [], updated: ToolEntityRef[] = [], deleted: ToolEntityRef[] = []): ToolChangeSet | undefined {
  return created.length || updated.length || deleted.length ? { created, updated, deleted } : undefined
}

export function entity(kind: ToolEntityKind, id: number | string, label?: string): ToolEntityRef {
  return label ? { kind, id, label } : { kind, id }
}

export function shotEntity(id: number, label?: string): ToolEntityRef {
  return entity('shot', id, label)
}

export function clipEntity(id: number | string, label?: string): ToolEntityRef {
  return entity('clip', id, label)
}

export function requireCapabilities(ctx: ToolContext): asserts ctx is ToolContext & { capabilities: CapabilityManager } {
  if (!ctx.capabilities) throw new Error('能力管理器未就绪')
}
