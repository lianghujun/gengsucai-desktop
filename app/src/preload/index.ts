import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { QueryReq, SettingsState } from '../shared/types'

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
  query: (req: QueryReq) => ipcRenderer.invoke('assets:query', req),
  detail: (id: number) => ipcRenderer.invoke('assets:detail', id),
  deleteAsset: (id: number) => ipcRenderer.invoke('assets:delete', id),
  importFiles: () => ipcRenderer.invoke('assets:import'),
  importPaths: (paths: string[]) => ipcRenderer.invoke('assets:import-paths', paths),
  pathForFile: (file: any): string => {
    try { return webUtils.getPathForFile(file) } catch { return '' }
  },
  probe: (p: { id: number; durationMs: number | null; width: number | null; height: number | null; poster?: string | null }) =>
    ipcRenderer.invoke('assets:probe', p),
  pickLibrary: (mode: 'create' | 'open') => ipcRenderer.invoke('library:pick', mode),
  libraryInfo: () => ipcRenderer.invoke('library:info'),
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
  promptPreview: () => ipcRenderer.invoke('settings:prompt-preview'),
  systemNotify: (payload: { title: string; body: string }) => ipcRenderer.invoke('notify:system', payload),
  scanComponents: () => ipcRenderer.invoke('components:scan'),
  downloadCatalog: () => ipcRenderer.invoke('components:catalog'),
  downloadComponent: (id: string) => ipcRenderer.invoke('components:download', id),
  cancelDownload: (id: string) => ipcRenderer.invoke('components:cancel', id),
  pickComponentDir: (kind: 'ffmpeg' | 'engine' | 'model' | 'extra') => ipcRenderer.invoke('components:pick-dir', kind),
  pickTierSource: (id: string) => ipcRenderer.invoke('components:pick-tier-source', id),
  selfCheck: () => ipcRenderer.invoke('system:self-check'),
  selectComponent: (patch: Partial<SettingsState>) => ipcRenderer.invoke('components:select', patch),
  getAnalysis: (assetId: number) => ipcRenderer.invoke('analysis:get', assetId),
  runAnalysis: (assetId: number, force?: boolean) => ipcRenderer.invoke('analysis:run', assetId, !!force),
  cancelAnalysis: (assetId: number) => ipcRenderer.invoke('analysis:cancel', assetId),
  updateShot: (assetId: number, shotId: number, patch: { semantic?: Record<string, string[]>; description?: string | null; confidence?: number | null; lock?: string[] }) =>
    ipcRenderer.invoke('analysis:update-shot', assetId, shotId, patch),
  setSummaryLocked: (assetId: number, locked: boolean) => ipcRenderer.invoke('analysis:summary-lock', assetId, locked),
  setAnalysisLocks: (assetId: number, patch: { structure?: boolean; metadata?: boolean; audio?: boolean; summary?: boolean }) =>
    ipcRenderer.invoke('analysis:set-locks', assetId, patch),
  mergeRoles: (assetId: number, from: string, to: string) => ipcRenderer.invoke('analysis:merge-roles', assetId, from, to),
  individualsList: () => ipcRenderer.invoke('individuals:list'),
  individualStorage: () => ipcRenderer.invoke('individuals:storage'),
  individualGet: (id: number) => ipcRenderer.invoke('individuals:get', id),
  individualCreate: (input: any) => ipcRenderer.invoke('individuals:create', input),
  individualUpdate: (id: number, patch: any) => ipcRenderer.invoke('individuals:update', id, patch),
  individualDelete: (id: number) => ipcRenderer.invoke('individuals:delete', id),
  individualImportView: (id: number, kind: string) => ipcRenderer.invoke('individuals:import-view', id, kind),
  individualDeleteView: (id: number, kind: string) => ipcRenderer.invoke('individuals:delete-view', id, kind),
  individualLockView: (id: number, kind: string, locked: boolean) => ipcRenderer.invoke('individuals:lock-view', id, kind, locked),
  individualPickImages: () => ipcRenderer.invoke('individuals:pick-images'),
  individualExpandImages: (paths: string[]) => ipcRenderer.invoke('individuals:expand-images', paths),
  individualImportRefs: (id: number) => ipcRenderer.invoke('individuals:import-refs', id),
  individualSetPrimaryRef: (id: number, refId: number) => ipcRenderer.invoke('individuals:set-primary-ref', id, refId),
  individualDeleteRef: (id: number, refId: number) => ipcRenderer.invoke('individuals:delete-ref', id, refId),
  individualAnalyzeImport: (id: number | null, files: string[]) => ipcRenderer.invoke('individuals:analyze-import', id, files),
  generationStatus: (force?: boolean) => ipcRenderer.invoke('generation:status', !!force),
  generationInfo: (individualId: number) => ipcRenderer.invoke('generation:info', individualId),
  generationRun: (req: any) => ipcRenderer.invoke('generation:run', req),
  generationCancel: () => ipcRenderer.invoke('generation:cancel'),
  pickComfyDir: () => ipcRenderer.invoke('generation:pick-dir'),
  pickComfyPython: () => ipcRenderer.invoke('generation:pick-python'),
  pickQwenDir: () => ipcRenderer.invoke('generation:qwen-pick'),
  onGenerationProgress: (cb: (p: any) => void) => {
    const fn = (_e: unknown, p: any) => cb(p)
    ipcRenderer.on('generation:progress', fn)
    return () => ipcRenderer.removeListener('generation:progress', fn)
  },
  onIndividualAnalyzeProgress: (cb: (p: { id: number; name: string; stage: string; done: number; total: number; file: string }) => void) => {
    const fn = (_e: unknown, p: any) => cb(p)
    ipcRenderer.on('individuals:analyze-progress', fn)
    return () => ipcRenderer.removeListener('individuals:analyze-progress', fn)
  },
  setSummaryText: (assetId: number, text: string | null) => ipcRenderer.invoke('analysis:set-summary', assetId, text),
  setNote: (assetId: number, note: string | null) => ipcRenderer.invoke('assets:set-note', assetId, note),
  exportAnalysis: (assetId: number, format: 'json' | 'markdown' | 'zip') => ipcRenderer.invoke('analysis:export', assetId, format),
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

export type PreloadApi = typeof api