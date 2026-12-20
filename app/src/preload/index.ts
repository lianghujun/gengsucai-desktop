import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { QueryReq, SettingsState, LibraryCounts } from '../shared/types'
import type { AiProjectCreateInput, AiProjectPatch, AiOutlineApplyInput, AiOutlineShotPatch, AiProjectCastInput, AiTimelineClipInput, AiTimelineClipPatch, AiTimelineMasterPatch, AiEditPatch, SoundAssetPatch, AgentProjectConfigPatch } from '../shared/ai'
import type { AgentGoalStartInput, AgentQuestionAnswer, AgentSendInput } from '../shared/agent'

const api = {
  bootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  tasksList: () => ipcRenderer.invoke('tasks:list'),
  cancelTask: (id: number) => ipcRenderer.invoke('tasks:cancel', id),
  clearFinishedTasks: () => ipcRenderer.invoke('tasks:clear'),
  onTasksChanged: (cb: (tasks: unknown) => void) => {
    const fn = (_e: unknown, tasks: unknown) => cb(tasks)
    ipcRenderer.on('tasks:changed', fn)
    return () => ipcRenderer.removeListener('tasks:changed', fn)
  },
  onProjectFilesSwept: (cb: (result: { removed: number; freedBytes: number }) => void) => {
    const fn = (_e: unknown, result: { removed: number; freedBytes: number }) => cb(result)
    ipcRenderer.on('maintenance:project-files', fn)
    return () => ipcRenderer.removeListener('maintenance:project-files', fn)
  },
  query: (req: QueryReq) => ipcRenderer.invoke('assets:query', req),
  assetCounts: (): Promise<LibraryCounts> => ipcRenderer.invoke('assets:counts'),
  detail: (id: number) => ipcRenderer.invoke('assets:detail', id),
  deleteAsset: (id: number) => ipcRenderer.invoke('assets:delete', id),
  replaceAssetImage: (id: number) => ipcRenderer.invoke('assets:replace-image', id),
  setAssetCover: (id: number) => ipcRenderer.invoke('assets:cover-set', id),
  clearAssetCover: (id: number) => ipcRenderer.invoke('assets:cover-clear', id),
  saveGeneratedImage: (input: { image: string; title?: string; parentAssetId?: number | null }) => ipcRenderer.invoke('assets:save-generated', input),
  importFiles: (kind?: 'image' | 'text') => ipcRenderer.invoke('assets:import', kind),
  importPaths: (paths: string[]) => ipcRenderer.invoke('assets:import-paths', paths),
  pathForFile: (file: any): string => {
    try { return webUtils.getPathForFile(file) } catch { return '' }
  },
  pickLibrary: (mode: 'create' | 'open') => ipcRenderer.invoke('library:pick', mode),
  capabilitiesList: () => ipcRenderer.invoke('capabilities:list'),
  capabilitiesScan: () => ipcRenderer.invoke('capabilities:scan'),
  capabilitiesInstallMcp: (items: unknown[]) => ipcRenderer.invoke('capabilities:install-mcp', items),
  capabilitiesInstallSkills: (items: unknown[]) => ipcRenderer.invoke('capabilities:install-skills', items),
  capabilitiesInstallSkillDir: (dir: string) => ipcRenderer.invoke('capabilities:install-skill-dir', dir),
  capabilitiesUpdateMcp: (id: string, patch: unknown) => ipcRenderer.invoke('capabilities:update-mcp', id, patch),
  capabilitiesRemoveMcp: (id: string) => ipcRenderer.invoke('capabilities:remove-mcp', id),
  capabilitiesUpdateSkill: (id: string, patch: unknown) => ipcRenderer.invoke('capabilities:update-skill', id, patch),
  capabilitiesRemoveSkill: (id: string) => ipcRenderer.invoke('capabilities:remove-skill', id),
  capabilitiesLoadMcp: (id: string) => ipcRenderer.invoke('capabilities:load-mcp', id),
  capabilitiesOAuthStart: (id: string, openBrowser = true) => ipcRenderer.invoke('capabilities:oauth-start', id, openBrowser),
  capabilitiesOAuthStatus: (id: string) => ipcRenderer.invoke('capabilities:oauth-status', id),
  capabilitiesOAuthClear: (id: string) => ipcRenderer.invoke('capabilities:oauth-clear', id),
  capabilitiesUnloadMcp: (id: string) => ipcRenderer.invoke('capabilities:unload-mcp', id),
  capabilitiesLoadSkill: (id: string) => ipcRenderer.invoke('capabilities:load-skill', id),
  capabilitiesUnloadSkill: (id: string) => ipcRenderer.invoke('capabilities:unload-skill', id),
  capabilitiesCall: (id: string, tool: string, args?: Record<string, unknown>) => ipcRenderer.invoke('capabilities:call', id, tool, args),
  capabilitiesRequestInstall: (kind: 'mcp' | 'skill', name: string, config?: unknown) => ipcRenderer.invoke('capabilities:request-install', kind, name, config),
  capabilitiesApproveCall: (requestId: string, allow: boolean) => ipcRenderer.invoke('capabilities:approve-call', requestId, allow),
  capabilitiesApproveInstall: (requestId: string) => ipcRenderer.invoke('capabilities:approve-install', requestId),
  capabilitiesDenyInstall: (requestId: string) => ipcRenderer.invoke('capabilities:deny-install', requestId),
  capabilitiesSkillText: (id: string) => ipcRenderer.invoke('capabilities:skill-text', id),
  capabilitiesSkillResource: (id: string, relPath: string) => ipcRenderer.invoke('capabilities:skill-resource', id, relPath),
  onCapabilityToolApproval: (cb: (request: any) => void) => {
    const fn = (_e: unknown, request: any) => cb(request)
    ipcRenderer.on('capabilities:tool-approval-request', fn)
    return () => ipcRenderer.removeListener('capabilities:tool-approval-request', fn)
  },
  onAgentUiAction: (cb: (action: any) => void) => {
    const fn = (_e: unknown, action: any) => cb(action)
    ipcRenderer.on('agent:ui-action', fn)
    return () => ipcRenderer.removeListener('agent:ui-action', fn)
  },
  onCapabilityInstallRequest: (cb: (request: any) => void) => {
    const fn = (_e: unknown, request: any) => cb(request)
    ipcRenderer.on('capabilities:install-request', fn)
    return () => ipcRenderer.removeListener('capabilities:install-request', fn)
  },
  capabilitiesToolApprovals: () => ipcRenderer.invoke('capabilities:tool-approvals'),
  capabilitiesClearToolApproval: (id: number) => ipcRenderer.invoke('capabilities:clear-tool-approval', id),
  taskWorkspaceInfo: () => ipcRenderer.invoke('task-workspace:info'),
  taskWorkspaceList: (sessionId: string) => ipcRenderer.invoke('task-workspace:list', sessionId),
  taskWorkspaceRead: (sessionId: string, rel: string, maxChars?: number) => ipcRenderer.invoke('task-workspace:read', sessionId, rel, maxChars),
  taskWorkspacePickRoot: () => ipcRenderer.invoke('task-workspace:pick-root'),
  taskWorkspacePickReadDir: () => ipcRenderer.invoke('task-workspace:pick-read-dir'),
  taskWorkspaceOpen: () => ipcRenderer.invoke('task-workspace:open'),
  taskWorkspaceCleanup: (scope: 'expired' | 'all') => ipcRenderer.invoke('task-workspace:cleanup', scope),
  taskWorkspaceEndSession: (sessionId: string) => ipcRenderer.invoke('task-workspace:end-session', sessionId),
  taskWorkspaceReveal: (sessionId: string, rel: string) => ipcRenderer.invoke('task-workspace:reveal', sessionId, rel),
  taskWorkspaceCopyPath: (sessionId: string, rel: string) => ipcRenderer.invoke('task-workspace:copy-path', sessionId, rel),
  projectWorkspaceList: (projectId: number) => ipcRenderer.invoke('project-workspace:list', projectId),
  projectWorkspaceRead: (projectId: number, rel: string, maxChars?: number) => ipcRenderer.invoke('project-workspace:read', projectId, rel, maxChars),
  projectWorkspaceReveal: (projectId: number, rel: string) => ipcRenderer.invoke('project-workspace:reveal', projectId, rel),
  projectWorkspaceCopyPath: (projectId: number, rel: string) => ipcRenderer.invoke('project-workspace:copy-path', projectId, rel),
  setSetting: (key: string, value: string) => ipcRenderer.invoke('settings:set', key, value),
  setTheme: (mode: string) => ipcRenderer.invoke('theme:set', mode),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  closeResolve: (action: 'hide' | 'quit', remember: boolean) =>
    ipcRenderer.invoke('app:close-resolve', action, remember),
  reveal: (id: number) => ipcRenderer.invoke('assets:reveal', id),
  copyPath: (id: number) => ipcRenderer.invoke('assets:copy-path', id),
  copyText: (id: number) => ipcRenderer.invoke('assets:copy-text', id),
  addTag: (assetId: number, groupKey: string, value: string) => ipcRenderer.invoke('tags:add', assetId, groupKey, value),
  removeTag: (assetId: number, groupKey: string, value: string) => ipcRenderer.invoke('tags:remove', assetId, groupKey, value),
  updateSettings: (patch: Partial<SettingsState>) => ipcRenderer.invoke('settings:update', patch),
  licenseNotes: () => ipcRenderer.invoke('settings:license-notes'),
  systemNotify: (payload: { title: string; body: string }) => ipcRenderer.invoke('notify:system', payload),
  logWrite: (level: 'debug' | 'info' | 'warn' | 'error', scope: string, message: string, data?: unknown) => ipcRenderer.invoke('log:write', level, scope, message, data),
  logOpen: () => ipcRenderer.invoke('log:open'),
  dbBackupList: () => ipcRenderer.invoke('db-backup:list'),
  dbBackupCreate: () => ipcRenderer.invoke('db-backup:create'),
  dbBackupRestore: (scope: string, name: string) => ipcRenderer.invoke('db-backup:restore', scope, name),
  dbBackupReveal: (scope: string, name: string) => ipcRenderer.invoke('db-backup:reveal', scope, name),
  scanComponents: () => ipcRenderer.invoke('components:scan'),
  downloadCatalog: () => ipcRenderer.invoke('components:catalog'),
  downloadComponent: (id: string) => ipcRenderer.invoke('components:download', id),
  cancelDownload: (id: string) => ipcRenderer.invoke('components:cancel', id),
  pickComponentDir: (kind: 'engine' | 'extra') => ipcRenderer.invoke('components:pick-dir', kind),
  selfCheck: () => ipcRenderer.invoke('system:self-check'),
  selectComponent: (patch: { ffmpegPath?: string | null }) => ipcRenderer.invoke('components:select', patch),
  setSummaryLocked: (assetId: number, locked: boolean) => ipcRenderer.invoke('analysis:summary-lock', assetId, locked),
  individualsList: () => ipcRenderer.invoke('individuals:list'),
  individualStorage: () => ipcRenderer.invoke('individuals:storage'),
  individualGet: (id: number) => ipcRenderer.invoke('individuals:get', id),
  individualCopyPath: (id: number) => ipcRenderer.invoke('individuals:copy-path', id),
  individualReveal: (id: number) => ipcRenderer.invoke('individuals:reveal', id),
  individualCreate: (input: any) => ipcRenderer.invoke('individuals:create', input),
  individualUpdate: (id: number, patch: any) => ipcRenderer.invoke('individuals:update', id, patch),
  individualVoiceImport: (id: number) => ipcRenderer.invoke('individuals:voice-import', id),
  individualVoiceClear: (id: number) => ipcRenderer.invoke('individuals:voice-clear', id),
  individualDelete: (id: number) => ipcRenderer.invoke('individuals:delete', id),
  individualImportView: (id: number, kind: string) => ipcRenderer.invoke('individuals:import-view', id, kind),
  individualDeleteView: (id: number, kind: string) => ipcRenderer.invoke('individuals:delete-view', id, kind),
  individualSaveGeneratedView: (input: { image: string; individualId: number; slot: string; title?: string; replace?: boolean }) => ipcRenderer.invoke('individuals:save-generated-view', input),
  individualSaveGeneratedRef: (input: { image: string; individualId: number }) => ipcRenderer.invoke('individuals:save-generated-ref', input),
  individualPickImages: () => ipcRenderer.invoke('individuals:pick-images'),
  individualExpandImages: (paths: string[]) => ipcRenderer.invoke('individuals:expand-images', paths),
  individualImportRefs: (id: number) => ipcRenderer.invoke('individuals:import-refs', id),
  individualSetPrimaryRef: (id: number, refId: number) => ipcRenderer.invoke('individuals:set-primary-ref', id, refId),
  individualDeleteRef: (id: number, refId: number) => ipcRenderer.invoke('individuals:delete-ref', id, refId),
  individualImport: (id: number | null, files: string[], forcedType?: string) => ipcRenderer.invoke('individuals:import', id, files, forcedType),
  generationStatus: (force?: boolean) => ipcRenderer.invoke('generation:status', !!force),
  pickComfyDir: () => ipcRenderer.invoke('generation:pick-dir'),
  pickComfyPython: () => ipcRenderer.invoke('generation:pick-python'),
  pickQwenDir: () => ipcRenderer.invoke('generation:qwen-pick'),
  setSummaryText: (assetId: number, text: string | null) => ipcRenderer.invoke('analysis:set-summary', assetId, text),
  aiProjects: () => ipcRenderer.invoke('ai:projects'),
  aiSources: () => ipcRenderer.invoke('ai:sources'),
  aiCreate: (input: AiProjectCreateInput) => ipcRenderer.invoke('ai:create', input),
  aiImportLocal: () => ipcRenderer.invoke('ai:import-local'),
  aiGet: (id: number) => ipcRenderer.invoke('ai:get', id),
  aiOutline: (id: number) => ipcRenderer.invoke('ai:outline', id),
  aiShotResults: (projectId: number, outlineId: number) => ipcRenderer.invoke('ai:shot-results', projectId, outlineId),
  aiShotResultCounts: (projectId: number) => ipcRenderer.invoke('ai:shot-result-counts', projectId),
  aiShotResultsDelete: (projectId: number, ids: number[]) => ipcRenderer.invoke('ai:shot-results-delete', projectId, ids),
  aiStoryboardState: (projectId: number) => ipcRenderer.invoke('ai:storyboard-state', projectId),
  aiPromptRestore: (projectId: number, outlineId: number) => ipcRenderer.invoke('ai:prompt-restore', projectId, outlineId),
  aiPromptApprove: (projectId: number, outlineId: number) => ipcRenderer.invoke('ai:prompt-approve', projectId, outlineId),
  aiShotResultAdopt: (projectId: number, outlineId: number, resultId: number) => ipcRenderer.invoke('ai:shot-result-adopt', projectId, outlineId, resultId),
  aiShotResultReject: (projectId: number, ids: number[], rejected: boolean) => ipcRenderer.invoke('ai:shot-result-reject', projectId, ids, rejected),
  aiOutlineApply: (id: number, input: AiOutlineApplyInput) => ipcRenderer.invoke('ai:outline-apply', id, input),
  aiOutlineShotUpdate: (id: number, outlineId: number, patch: AiOutlineShotPatch) => ipcRenderer.invoke('ai:outline-shot-update', id, outlineId, patch),
  aiCastPrecipitate: (id: number, castId: string) => ipcRenderer.invoke('ai:cast-precipitate', id, castId),
  aiCastVoiceFromIndividual: (id: number, castId: string, individualId: number) => ipcRenderer.invoke('ai:cast-voice-individual', id, castId, individualId),
  aiCastVoiceImport: (id: number, castId: string) => ipcRenderer.invoke('ai:cast-voice-import', id, castId),
  aiCastVoiceSet: (id: number, castId: string, assetId: number | null) => ipcRenderer.invoke('ai:cast-voice-set', id, castId, assetId),
  aiCastRefImport: (id: number, castId: string) => ipcRenderer.invoke('ai:cast-ref-import', id, castId),
  aiCastRefIndividual: (id: number, castId: string, individualId: number, kind: string, key: string) => ipcRenderer.invoke('ai:cast-ref-individual', id, castId, individualId, kind, key),
  aiCastRefAdd: (id: number, castId: string, assetId: number) => ipcRenderer.invoke('ai:cast-ref-add', id, castId, assetId),
  aiCastRefsRemove: (id: number, castId: string, relPaths: string[]) => ipcRenderer.invoke('ai:cast-refs-remove', id, castId, relPaths),
  aiCastRefRemove: (id: number, castId: string, relPath: string) => ipcRenderer.invoke('ai:cast-ref-remove', id, castId, relPath),
  aiCastAdd: (id: number, input: AiProjectCastInput) => ipcRenderer.invoke('ai:cast-add', id, input),
  pickAudioFile: () => ipcRenderer.invoke('audio:pick'),
  pickImageFiles: () => ipcRenderer.invoke('images:pick'),
  aiKeyframeImport: (id: number, outlineId: number, files: string[]) => ipcRenderer.invoke('ai:keyframe-import', id, outlineId, files),
  aiAudioTracks: (id: number, outlineId: number) => ipcRenderer.invoke('ai:audio-track-list', id, outlineId),
  aiAudioTrackAdd: (id: number, outlineId: number, track: 'dialogue' | 'ambient' | 'music' | 'sfx', filePath: string, castIds?: string[]) => ipcRenderer.invoke('ai:audio-track-add', id, outlineId, track, filePath, castIds),
  aiAudioTrackCast: (id: number, trackId: number, castIds: string[]) => ipcRenderer.invoke('ai:audio-track-cast', id, trackId, castIds),
  aiAudioTrackRemove: (id: number, trackId: number) => ipcRenderer.invoke('ai:audio-track-remove', id, trackId),
  timelineGet: (id: number) => ipcRenderer.invoke('timeline:get', id),
  timelineClipAdd: (id: number, input: AiTimelineClipInput) => ipcRenderer.invoke('timeline:add-clip', id, input),
  timelineClipUpdate: (id: number, clipId: number, patch: AiTimelineClipPatch) => ipcRenderer.invoke('timeline:update-clip', id, clipId, patch),
  timelineClipRemove: (id: number, clipId: number) => ipcRenderer.invoke('timeline:remove-clip', id, clipId),
  timelineUnlinkNative: (id: number, clipId: number) => ipcRenderer.invoke('timeline:unlink-native', id, clipId),
  timelineClipSplit: (id: number, clipId: number, atMs: number) => ipcRenderer.invoke('timeline:split-clip', id, clipId, atMs),
  timelineClipDuplicate: (id: number, clipId: number) => ipcRenderer.invoke('timeline:duplicate-clip', id, clipId),
  timelineClipMerge: (id: number, clipId: number, otherId?: number) => ipcRenderer.invoke('timeline:merge-clip', id, clipId, otherId),
  timelineState: (id: number, patch: AiTimelineMasterPatch) => ipcRenderer.invoke('timeline:state', id, patch),
  timelineUndo: (id: number) => ipcRenderer.invoke('timeline:undo', id),
  timelineRedo: (id: number) => ipcRenderer.invoke('timeline:redo', id),
  timelineMixdown: (id: number, options?: { mode?: 'project' | 'folder' }) => ipcRenderer.invoke('timeline:mixdown', id, options),
  timelineRecordClip: (id: number, lane: 'dialogue' | 'ambient' | 'music' | 'sfx', data: ArrayBuffer, startMs: number) => ipcRenderer.invoke('timeline:record-clip', id, lane, data, startMs),
  aiEditGet: (id: number) => ipcRenderer.invoke('edit:get', id),
  aiEditPatch: (id: number, patch: AiEditPatch) => ipcRenderer.invoke('edit:patch', id, patch),
  aiEditValidate: (id: number) => ipcRenderer.invoke('edit:validate', id),
  aiEditRender: (id: number, options?: { preview?: boolean; coverMs?: number; shotIds?: number[]; fromMs?: number; toMs?: number }) => ipcRenderer.invoke('edit:render', id, options),
  aiEditImport: (id: number, kind: 'video' | 'image') => ipcRenderer.invoke('edit:import-media', id, kind),
  aiEditReveal: (id: number, rel: string) => ipcRenderer.invoke('edit:reveal', id, rel),
  aiEditLuts: (id: number, action?: 'import') => ipcRenderer.invoke('edit:luts', id, action),
  aiEditLutText: (id: number, name: string) => ipcRenderer.invoke('edit:lut-text', id, name),
  aiEditStripFrames: (id: number, outlineId: number) => ipcRenderer.invoke('edit:strip-frames', id, outlineId),
  aiEditStripClipFrames: (id: number, clipId: string) => ipcRenderer.invoke('edit:strip-clip-frames', id, clipId),
  soundList: (query?: string) => ipcRenderer.invoke('sound:list', query),
  soundImport: () => ipcRenderer.invoke('sound:import'),
  soundImportFiles: (files: string[]) => ipcRenderer.invoke('sound:import-files', files),
  soundImportFolder: () => ipcRenderer.invoke('sound:import-folder'),
  soundSaveRecording: (data: ArrayBuffer, name?: string) => ipcRenderer.invoke('sound:save-recording', data, name),
  soundFetchCc0: () => ipcRenderer.invoke('sound:fetch-cc0'),
  soundFetchTracks: () => ipcRenderer.invoke('sound:fetch-tracks'),
  soundUpdate: (id: number, patch: SoundAssetPatch) => ipcRenderer.invoke('sound:update', id, patch),
  soundRemove: (id: number) => ipcRenderer.invoke('sound:remove', id),
  seriesList: () => ipcRenderer.invoke('series:list'),
  seriesCreate: (name: string, note?: string) => ipcRenderer.invoke('series:create', name, note),
  seriesUpdate: (id: number, patch: { name?: string; note?: string; worldview?: string; visual?: string }) => ipcRenderer.invoke('series:update', id, patch),
  seriesRemove: (id: number) => ipcRenderer.invoke('series:remove', id),
  seriesAssign: (projectId: number, seriesId: number | null, episodeNo?: number | null) => ipcRenderer.invoke('series:assign', projectId, seriesId, episodeNo),
  seriesMove: (projectId: number, direction: 'up' | 'down') => ipcRenderer.invoke('series:move', projectId, direction),
  seriesCastSave: (id: number, input: unknown) => ipcRenderer.invoke('series:cast-save', id, input),
  seriesCastRemove: (id: number, castId: string) => ipcRenderer.invoke('series:cast-remove', id, castId),
  seriesCastRefImport: (id: number, castId: string) => ipcRenderer.invoke('series:cast-ref-import', id, castId),
  seriesCastRefsRemove: (id: number, castId: string, relPaths: string[]) => ipcRenderer.invoke('series:cast-refs-remove', id, castId, relPaths),
  seriesCastVoiceImport: (id: number, castId: string) => ipcRenderer.invoke('series:cast-voice-import', id, castId),
  seriesCastVoiceClear: (id: number, castId: string) => ipcRenderer.invoke('series:cast-voice-clear', id, castId),
  aiCastUsage: (id: number, castId: string) => ipcRenderer.invoke('ai:cast-usage', id, castId),
  aiCastRemove: (id: number, castId: string, force?: boolean) => ipcRenderer.invoke('ai:cast-remove', id, castId, force),
  aiUpdate: (id: number, patch: AiProjectPatch) => ipcRenderer.invoke('ai:update', id, patch),
  aiDelete: (id: number) => ipcRenderer.invoke('ai:delete', id),
  aiAddAssets: (id: number, assetIds: number[], origins?: ('material' | 'workbench')[]) => ipcRenderer.invoke('ai:add-assets', id, assetIds, origins),
  aiPack: (id: number) => ipcRenderer.invoke('ai:pack', id),
  agentTest: (modelId?: string) => ipcRenderer.invoke('agent:test', modelId),
  agentSend: (projectId: number, input: AgentSendInput) => ipcRenderer.invoke('agent:send', projectId, input),
  agentQueue: (projectId: number, sessionId?: string) => ipcRenderer.invoke('agent:queue', projectId, sessionId),
  agentQueueAdd: (projectId: number, sessionId: string | null, input: AgentSendInput) => ipcRenderer.invoke('agent:queue-add', projectId, sessionId, input),
  agentQueueUpdate: (projectId: number, sessionId: string | null, id: string, patch: { content?: string; refs?: any[]; attachments?: any[] }) => ipcRenderer.invoke('agent:queue-update', projectId, sessionId, id, patch),
  agentQueueRemove: (projectId: number, sessionId: string | null, id: string) => ipcRenderer.invoke('agent:queue-remove', projectId, sessionId, id),
  agentQueueSend: (projectId: number, sessionId: string | null, id: string) => ipcRenderer.invoke('agent:queue-send', projectId, sessionId, id),
  agentQueueReorder: (projectId: number, sessionId: string | null, ids: string[]) => ipcRenderer.invoke('agent:queue-reorder', projectId, sessionId, ids),
  agentGoalStart: (projectId: number, input: AgentGoalStartInput) => ipcRenderer.invoke('agent:goal-start', projectId, input),
  agentGoalPause: (projectId: number, sessionId?: string) => ipcRenderer.invoke('agent:goal-pause', projectId, sessionId),
  agentGoalResume: (projectId: number, sessionId?: string) => ipcRenderer.invoke('agent:goal-resume', projectId, sessionId),
  agentGoalCancel: (projectId: number, sessionId?: string) => ipcRenderer.invoke('agent:goal-cancel', projectId, sessionId),
  agentGoalUpdate: (projectId: number, objective: string, sessionId?: string) => ipcRenderer.invoke('agent:goal-update', projectId, objective, sessionId),
  agentAnswerQuestion: (projectId: number, callId: string, answer: AgentQuestionAnswer, sessionId?: string) => ipcRenderer.invoke('agent:answer-question', projectId, callId, answer, sessionId),
  agentResume: (projectId: number, sessionId?: string, turnId?: string) => ipcRenderer.invoke('agent:resume', projectId, sessionId, turnId),
  agentActive: () => ipcRenderer.invoke('agent:active'),
  agentHistory: (projectId: number, sessionId?: string, before?: number) => ipcRenderer.invoke('agent:history', projectId, sessionId, before),
  agentNewSession: (projectId: number) => ipcRenderer.invoke('agent:new-session', projectId),
  agentDeleteSession: (projectId: number, sessionId: string) => ipcRenderer.invoke('agent:delete-session', projectId, sessionId),
  agentMediaRoutes: (projectId: number) => ipcRenderer.invoke('agent:media-routes', projectId),
  agentPromptJobSubmit: (projectId: number, shotIds: number[]) => ipcRenderer.invoke('agent:prompt-job-submit', projectId, shotIds),
  projectConfigGet: (projectId: number) => ipcRenderer.invoke('project-config:get', projectId),
  projectConfigPreview: (projectId: number, patch: AgentProjectConfigPatch) => ipcRenderer.invoke('project-config:preview', projectId, patch),
  projectConfigUpdate: (projectId: number, patch: AgentProjectConfigPatch) => ipcRenderer.invoke('project-config:update', projectId, patch),
  platformsList: () => ipcRenderer.invoke('platforms:list'),
  mediaRouteList: () => ipcRenderer.invoke('media:routes'),
  platformsTest: (id: string) => ipcRenderer.invoke('platforms:test', id),
  platformsQuota: (id: string) => ipcRenderer.invoke('platforms:quota', id),
  platformsSetKey: (id: string, key: string) => ipcRenderer.invoke('platforms:set-key', id, key),
  platformsSubmit: (id: string, input: Record<string, unknown>) => ipcRenderer.invoke('platforms:submit', id, input),
  platformsStatus: (id: string, taskId: string) => ipcRenderer.invoke('platforms:status', id, taskId),
  platformsSaveResult: (id: string, taskId: string, title?: string) => ipcRenderer.invoke('platforms:save-result', id, taskId, title),
  platformsTasks: (limit?: number) => ipcRenderer.invoke('platforms:tasks', limit),
  agentCompress: (projectId: number, sessionId?: string) => ipcRenderer.invoke('agent:compress', projectId, sessionId),
  agentCancel: (projectId: number) => ipcRenderer.invoke('agent:cancel', projectId),
  agentApprove: (projectId: number, callId: string, allow: boolean, scope?: 'once' | 'project' | 'always') => ipcRenderer.invoke('agent:approve', projectId, callId, allow, scope),
  agentResolveRef: (kind: 'asset' | 'individual', id: number) => ipcRenderer.invoke('agent:resolve-ref', kind, id),
  agentUndo: (projectId: number, turnId: string) => ipcRenderer.invoke('agent:undo', projectId, turnId),
  agentSetKey: (modelId: string, key: string) => ipcRenderer.invoke('agent:set-key', modelId, key),
  agentClearKey: (modelId: string) => ipcRenderer.invoke('agent:clear-key', modelId),
  onAgentEvent: (cb: (event: unknown) => void) => {
    const fn = (_e: unknown, event: unknown) => cb(event)
    ipcRenderer.on('agent:event', fn)
    return () => ipcRenderer.removeListener('agent:event', fn)
  },
  writeClipboard: (text: string) => ipcRenderer.invoke('clipboard:write', text),
  onCloseRequest: (cb: () => void) => {
    const fn = () => cb()
    ipcRenderer.on('app:close-request', fn)
    return () => ipcRenderer.removeListener('app:close-request', fn)
  },
  onTheme: (cb: (theme: 'light' | 'dark') => void) => {
    const fn = (_e: unknown, theme: 'light' | 'dark') => cb(theme)
    ipcRenderer.on('theme:changed', fn)
    return () => ipcRenderer.removeListener('theme:changed', fn)
  },
  onWindowState: (cb: (s: { maximized: boolean }) => void) => {
    const fn = (_e: unknown, s: { maximized: boolean }) => cb(s)
    ipcRenderer.on('window:state', fn)
    return () => ipcRenderer.removeListener('window:state', fn)
  },
  onLibraryChanged: (cb: (info: unknown) => void) => {
    const fn = (_e: unknown, info: unknown) => cb(info)
    ipcRenderer.on('library:changed', fn)
    return () => ipcRenderer.removeListener('library:changed', fn)
  },
  onLibraryOpenError: (cb: (message: string) => void) => {
    const fn = (_e: unknown, message: string) => cb(message)
    ipcRenderer.on('library:open-error', fn)
    return () => ipcRenderer.removeListener('library:open-error', fn)
  },
  onAnalysisEvent: (cb: (ev: unknown) => void) => {
    const fn = (_e: unknown, ev: unknown) => cb(ev)
    ipcRenderer.on('analysis:event', fn)
    return () => ipcRenderer.removeListener('analysis:event', fn)
  },
  onDownloadChanged: (cb: (states: unknown) => void) => {
    const fn = (_e: unknown, states: unknown) => cb(states)
    ipcRenderer.on('components:download', fn)
    return () => ipcRenderer.removeListener('components:download', fn)
  },
  onSettingsChanged: (cb: (s: SettingsState) => void) => {
    const fn = (_e: unknown, s: SettingsState) => cb(s)
    ipcRenderer.on('settings:changed', fn)
    return () => ipcRenderer.removeListener('settings:changed', fn)
  }
}

contextBridge.exposeInMainWorld('api', api)

