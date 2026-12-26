import type { ToolModuleKey } from '../../shared/tool-modules'

const TOOL_MODULE_MEMBERS: Record<Exclude<ToolModuleKey, 'other'>, string[]> = {
  library: [
    'library_search', 'library_import', 'library_delete', 'library_update', 'library_cover_set',
    'library_cover_clear', 'library_convert', 'analyze_elements', 'individual_search', 'individual_create',
    'individual_voice_list', 'individual_voice_set', 'individual_voice_clear', 'individual_voice_download',
    'image_compose_sheet'
  ],
  production: [
    'project_get', 'project_update', 'project_pack', 'beat_audit', 'beat_save', 'beat_map',
    'plan_draft_save', 'plan_preview', 'plan_apply', 'outline_apply', 'outline_shot_update', 'shot_progress',
    'cast_add', 'cast_remove', 'cast_precipitate', 'cast_asset_import', 'cast_ref_remove',
    'cast_voice_set', 'cast_voice_prompt', 'cast_voice_generate', 'cast_voice_clear', 'cast_voice_download',
    'shot_prompt_history', 'shot_prompt_restore', 'shot_prompt_approve', 'shot_frame_apply',
    'shot_result_add', 'shot_result_adopt', 'shot_result_reject', 'shot_result_remove',
    'shot_audio_track_add', 'shot_audio_track_remove', 'shot_retime'
  ],
  assembly: [
    'edit_get', 'edit_update', 'edit_shot_split', 'edit_validate', 'edit_output_set', 'edit_render',
    'edit_undo', 'edit_redo', 'edit_media_import', 'edit_overlay_add', 'edit_overlay_update', 'edit_overlay_remove',
    'frame_grab', 'review_get', 'review_run', 'review_generate', 'review_decide', 'shot_audit', 'shot_restructure',
    'timeline_get', 'timeline_clip_add', 'timeline_clip_update', 'timeline_clip_split', 'timeline_clip_merge',
    'timeline_clip_unlink', 'timeline_clip_remove', 'timeline_master_set', 'timeline_undo', 'timeline_redo',
    'timeline_mixdown', 'sound_library_list', 'sound_library_import', 'sound_library_fetch', 'sound_library_remove'
  ],
  series: [
    'series_list', 'series_get', 'series_create', 'series_update', 'series_assign', 'series_move',
    'series_cast_save', 'series_cast_remove', 'series_cast_import', 'series_cast_copy', 'series_cast_ref_import',
    'series_cast_ref_remove', 'series_cast_voice_set', 'series_cast_voice_clear'
  ],
  media: ['media_route_list', 'media_generate', 'media_status'],
  workspace: [
    'workspace_list', 'workspace_read', 'workspace_find', 'workspace_write', 'workspace_cleanup', 'workspace_run',
    'project_export_asset', 'project_render'
  ],
  web: ['web_search', 'web_open'],
  backup: ['db_backup_list', 'db_backup_create'],
  agent: [
    'mcp_search', 'mcp_call', 'mcp_enable', 'mcp_request_install', 'skill_search', 'skill_load', 'skill_scripts',
    'skill_read', 'skill_install', 'skill_enable', 'skill_run_script', 'agent_delegate', 'turn_schedule',
    'goal_extend', 'goal_pause', 'goal_cancel', 'tasks_list', 'task_cancel', 'artifact_slice', 'deliverable_note',
    'tool_load', 'ui_action', 'ask_user_question'
  ]
}

const moduleByTool = new Map<string, ToolModuleKey>()
for (const [module, names] of Object.entries(TOOL_MODULE_MEMBERS) as [Exclude<ToolModuleKey, 'other'>, string[]][]) {
  for (const name of names) moduleByTool.set(name, module)
}

export function toolModuleKey(name: string): ToolModuleKey {
  return moduleByTool.get(name) || 'other'
}
