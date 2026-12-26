export const TOOL_MODULE_LABELS = {
  library: '素材库',
  production: '制片工作台',
  assembly: '成片工作台',
  series: '系列化',
  media: '媒体生成',
  workspace: '工作区',
  web: '联网',
  backup: '数据维护',
  agent: '助手与能力',
  other: '其他'
} as const

export type ToolModuleKey = keyof typeof TOOL_MODULE_LABELS

export const TOOL_MODULE_ORDER: ToolModuleKey[] = [
  'library', 'production', 'assembly', 'series', 'media', 'workspace', 'web', 'backup', 'agent', 'other'
]
