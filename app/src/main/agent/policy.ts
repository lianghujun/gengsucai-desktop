import type { AgentAutonomy } from '../../shared/agent'

export const WRITE_TOOLS = new Set([
  'outline_apply', 'outline_shot_update', 'project_update', 'cast_add', 'cast_remove',
  'shot_audio_track_add', 'shot_audio_track_remove', 'shot_retime', 'library_import', 'library_update', 'library_cover_set', 'library_cover_clear', 'cast_precipitate', 'cast_asset_import', 'shot_frame_apply', 'shot_result_add',
  'individual_create', 'individual_voice_set', 'individual_voice_clear', 'individual_voice_download', 'project_pack',
  'cast_ref_remove', 'cast_voice_set', 'cast_voice_prompt', 'cast_voice_clear', 'cast_voice_download', 'shot_result_remove', 'skill_enable',
  'image_compose_sheet',
  'timeline_clip_add', 'timeline_clip_update', 'timeline_clip_split', 'timeline_clip_merge',
  'timeline_clip_unlink', 'timeline_clip_remove', 'timeline_master_set', 'timeline_undo', 'timeline_redo', 'timeline_mixdown',
  'edit_update', 'edit_render', 'review_run', 'review_generate', 'review_decide', 'shot_restructure',
  'edit_undo', 'edit_redo', 'edit_output_set', 'edit_media_import', 'edit_shot_split',
  'edit_overlay_add', 'edit_overlay_update', 'edit_overlay_remove',
  'sound_library_import', 'sound_library_fetch',
  'workspace_write',
  'series_create', 'series_update', 'series_cast_save', 'series_cast_import', 'series_cast_copy',
  'series_cast_ref_import', 'series_cast_ref_remove', 'series_cast_voice_set', 'series_cast_voice_clear',
  'series_move', 'series_assign'
])

// 破坏性工具在任何档位（完全访问除外）执行前都要审批；仍进入写工具快照的可在回合内撤销
export const DESTRUCTIVE_TOOLS = new Set(['library_delete', 'library_convert', 'cast_remove', 'series_cast_remove', 'shot_restructure', 'sound_library_remove'])

const COMMAND_TOOLS = new Set(['workspace_run', 'skill_run_script', 'mcp_enable', 'mcp_request_install', 'skill_install'])
const FILE_OUTSIDE_TOOLS = new Set([
  'workspace_cleanup', 'project_export_asset', 'project_render', 'project_pack',
  'library_import', 'library_cover_set', 'cast_precipitate', 'cast_asset_import', 'individual_voice_set', 'individual_voice_download', 'cast_voice_set', 'cast_voice_download', 'image_compose_sheet',
  'timeline_clip_add', 'sound_library_import', 'edit_media_import', 'series_cast_ref_import', 'series_cast_voice_set',
  'shot_audio_track_add', 'shot_retime', 'shot_frame_apply', 'db_backup_create'
])
const NETWORK_TOOLS = new Set([
  'web_search', 'web_open', 'mcp_call', 'media_generate', 'shot_result_add', 'sound_library_fetch', 'review_generate',
  'cast_voice_prompt', 'cast_voice_generate'
])
const CROSS_PROJECT_TOOLS = new Set(['series_create', 'series_assign', 'series_cast_copy', 'series_cast_import'])
const ASK_EVERY_TIME = new Set([...COMMAND_TOOLS, ...FILE_OUTSIDE_TOOLS, ...NETWORK_TOOLS, ...CROSS_PROJECT_TOOLS])
const AUTO_RISK = new Set([
  ...WRITE_TOOLS, ...COMMAND_TOOLS, ...FILE_OUTSIDE_TOOLS, ...CROSS_PROJECT_TOOLS,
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

export function allowsOutsideFiles(name: string): boolean {
  return FILE_OUTSIDE_TOOLS.has(name) || NETWORK_TOOLS.has(name)
}

export function deletesOutlineNodes(input: ApprovalInput): boolean {
  const ids = input.args?.removeNodeIds
  return input.name === 'outline_apply' && Array.isArray(ids) && ids.length > 0
}

export function needsApproval(input: ApprovalInput): boolean {
  if (input.autonomy === 'full') return false
  // 自增预算属于自我放权，任何非完全访问档位都要用户确认
  if (input.name === 'goal_extend') return true
  if (DESTRUCTIVE_TOOLS.has(input.name)) return true
  if (deletesOutlineNodes(input)) return true
  if (input.name === 'review_run' && (input.args?.vision === true || input.args?.scope === 'full')) return true
  if (input.autonomy === 'chat') return ASK_EVERY_TIME.has(input.name)
  return AUTO_RISK.has(input.name)
}