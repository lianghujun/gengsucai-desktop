import type { AgentAutonomy } from '../../shared/agent'

export const WRITE_TOOLS = new Set([
  'outline_apply', 'outline_shot_update', 'project_update', 'cast_add', 'cast_remove',
  'shot_audio_track_add', 'library_import', 'cast_asset_import', 'shot_frame_apply', 'shot_result_add',
  'individual_create', 'individual_voice_set', 'individual_voice_clear', 'project_pack',
  'cast_ref_remove', 'cast_voice_set', 'cast_voice_clear', 'shot_result_remove', 'skill_enable',
  'image_compose_sheet'
])

// 删除类工具不进入撤销快照，但任何档位（完全访问除外）执行前都要审批
export const DESTRUCTIVE_TOOLS = new Set(['library_delete'])

const COMMAND_TOOLS = new Set(['workspace_run', 'skill_run_script', 'mcp_enable', 'mcp_request_install', 'skill_install'])
const FILE_OUTSIDE_TOOLS = new Set([
  'workspace_cleanup', 'project_export_asset', 'project_render', 'project_pack',
  'library_import', 'cast_asset_import', 'individual_voice_set', 'cast_voice_set', 'image_compose_sheet'
])
const NETWORK_TOOLS = new Set([
  'web_search', 'web_open', 'mcp_call', 'platform_submit', 'platform_status', 'platform_quota', 'platform_call', 'shot_result_add'
])
const ASK_EVERY_TIME = new Set([...COMMAND_TOOLS, ...FILE_OUTSIDE_TOOLS, ...NETWORK_TOOLS])
const AUTO_RISK = new Set([
  ...WRITE_TOOLS, ...COMMAND_TOOLS, ...FILE_OUTSIDE_TOOLS,
  ...[...NETWORK_TOOLS].filter(name => name !== 'mcp_call'),
  'workspace_cleanup'
])

export interface ApprovalInput {
  name: string
  args: Record<string, unknown>
  autonomy: AgentAutonomy
}

export function isWriteTool(name: string): boolean {
  return WRITE_TOOLS.has(name)
}

export function deletesOutlineNodes(input: ApprovalInput): boolean {
  const ids = input.args?.removeNodeIds
  return input.name === 'outline_apply' && Array.isArray(ids) && ids.length > 0
}

export function needsApproval(input: ApprovalInput): boolean {
  if (input.autonomy === 'full') return false
  if (DESTRUCTIVE_TOOLS.has(input.name)) return true
  if (deletesOutlineNodes(input)) return true
  if (input.autonomy === 'chat') return ASK_EVERY_TIME.has(input.name)
  return AUTO_RISK.has(input.name)
}