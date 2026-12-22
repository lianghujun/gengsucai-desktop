import type { CapabilityManager } from '../capabilities/manager'
import type { ToolChangeSet, ToolContext, ToolEntityKind, ToolEntityRef } from './tools'
import { isGroupCastRole } from '../../shared/ai'

export { isGroupCastRole }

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

export function castDescriptionWarnings(description: unknown, kind: string = 'role', name: string = ''): string[] {
  if (kind !== 'role') return []
  const text = String(description || '')
  const warnings: string[] = []
  if (/内层服装[:：]/.test(text) && !/外层服装[:：]/.test(text)) {
    warnings.push('角色描述写了内层服装但没有外层服装槽；只有一层时写「外层服装：无（仅内层）」，不留空。')
  }
  if (isGroupCastRole({ name, description: text, kind })) {
    const count = '\\d+|[一二两三四五六七八九十]+'
    const missing: string[] = []
    if (!new RegExp(`(?:${count})\\s*男`).test(text) || !new RegExp(`(?:${count})\\s*女`).test(text)) missing.push('几男几女')
    if (!/中国|东亚|华人|亚裔|亚洲|欧美|欧裔|白人|非洲|黑人|拉美|混血/.test(text)) missing.push('族裔')
    if (!/(?:岁|年龄)/.test(text) || !/从左到右|从左往右|自左向右|从左至右/.test(text)) missing.push('从左到右的整体顺序（含年龄大小）')
    if (missing.length) warnings.push(`群像角色描述需写清几男几女、族裔，并按从左到右顺序逐人介绍性别、年龄、外貌与服装；缺少：${missing.join('、')}。`)
  }
  return warnings
}

export function requireCapabilities(ctx: ToolContext): asserts ctx is ToolContext & { capabilities: CapabilityManager } {
  if (!ctx.capabilities) throw new Error('能力管理器未就绪')
}
