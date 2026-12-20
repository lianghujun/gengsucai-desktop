import type { LibraryDB } from './db'
import type { SettingsState, CapabilityList } from '../shared/types'
import { activeAgentModel, type AgentModelConfig } from '../shared/agent'
import {
  EMPTY_MEDIA_LOCKS,
  normalizeMediaDefaults,
  normalizeVideoPromptProfile,
  videoAudioModeForRoute,
  videoPromptProfileForProtocol,
  type MediaKind,
  type MediaRouteLocks,
  type MediaRouteSnapshot,
  type MediaRouteView
} from '../shared/media'
import {
  shotDisplayLabel,
  shotDisplayNumbers,
  type AgentProjectConfigImpact,
  type AgentProjectConfigPatch,
  type AgentProjectConfigPreview,
  type AgentProjectConfigUpdateResult,
  type AgentProjectConfigView,
  type AiProjectSummary,
  type AiVideoAudioMode,
  type AiVideoPromptProfile
} from '../shared/ai'
import { buildMediaRoutes, mediaRouteSnapshot } from './agent/media-routes'
import { invalidateProjectPromptGates, readStoryboardState } from './storyboard'
import type { TaskWorkspaceManager } from './task-workspace'

export interface ResolvedProjectConfig {
  view: AgentProjectConfigView
  row: AiProjectSummary | null
  routes: MediaRouteView[]
  videoRoute: MediaRouteView | null
  locks: MediaRouteLocks
  chatModelId: string | null
  chatModel: AgentModelConfig | null
  videoPromptProfile: AiVideoPromptProfile
  videoAudioMode: AiVideoAudioMode | ''
}

interface ProjectConfigPlan {
  current: ResolvedProjectConfig
  next: ResolvedProjectConfig
  dbPatch: {
    chatModelId: string
    imageRouteId: string
    videoRouteId: string
    audioRouteId: string
    videoPromptProfile: string
    videoAudioMode: string
  }
  changed: boolean
  videoRouteChanged: boolean
  profileChanged: boolean
  audioModeChanged: boolean
  promptConfigChanged: boolean
}

const ROUTE_KIND_LABEL: Record<MediaKind, string> = { image: '生图', video: '视频', audio: '配音' }

function routeById(routes: MediaRouteView[], kind: MediaKind, id: string | null): MediaRouteView | null {
  if (!id) return null
  return routes.find(route => route.id === id && route.kind === kind) || null
}

function routesFor(settings: SettingsState, capabilities: CapabilityList | null): MediaRouteView[] {
  return buildMediaRoutes(settings, capabilities)
}

function resolveLibraryConfig(settings: SettingsState, routes: MediaRouteView[]): ResolvedProjectConfig {
  const model = activeAgentModel(settings.agent)
  const chatModelId = model?.id || null
  const ready = Boolean(chatModelId)
  const issues = ready ? [] : ['未配置或未启用对话模型']
  const view: AgentProjectConfigView = {
    projectId: 0,
    chatModelId,
    chatModelName: model?.name || '未配置模型',
    modelReady: ready,
    modelIssue: ready ? '' : '未配置或未启用对话模型',
    imageRouteId: null,
    videoRouteId: null,
    audioRouteId: null,
    videoRouteName: '',
    videoRouteAvailable: false,
    videoIssue: '',
    videoPromptProfile: 'generic',
    videoAudioMode: '',
    audioModeSelectable: false,
    ready,
    issues,
    signature: chatModelId || ''
  }
  return {
    view,
    row: null,
    routes,
    videoRoute: null,
    locks: { ...EMPTY_MEDIA_LOCKS },
    chatModelId,
    chatModel: model?.id ? model : null,
    videoPromptProfile: 'generic',
    videoAudioMode: ''
  }
}

function resolveProjectRow(projectId: number, row: AiProjectSummary, settings: SettingsState, routes: MediaRouteView[]): ResolvedProjectConfig {
  const models = settings.agent?.models || []
  const storedModelId = String(row.chatModelId || '').trim()
  let model = storedModelId ? models.find(item => item.id === storedModelId && item.enabled !== false) || null : null
  if (!model) model = activeAgentModel(settings.agent)
  const chatModelId = model?.id || null
  const modelReady = Boolean(chatModelId)
  const modelIssue = modelReady ? '' : '未配置或未启用对话模型'
  const imageRouteId = row.imageRouteId || null
  const videoRouteId = row.videoRouteId || null
  const audioRouteId = row.audioRouteId || null
  const videoRoute = routeById(routes, 'video', videoRouteId)
  let videoIssue = ''
  if (!videoRouteId) videoIssue = '未选择视频通道'
  else if (!videoRoute) videoIssue = `视频通道已不存在（${videoRouteId}）`
  else if (!videoRoute.available) videoIssue = `视频通道「${videoRoute.name}」不可用：${videoRoute.reason || '未配置'}`
  const cachedProfile = normalizeVideoPromptProfile(row.videoPromptProfile, '') || 'generic'
  const videoPromptProfile: AiVideoPromptProfile = videoRoute ? videoPromptProfileForProtocol(videoRoute.protocol) : cachedProfile
  const audioModeSelectable = videoRoute?.capabilities?.nativeAudio === true
  let videoAudioMode: AiVideoAudioMode | '' = ''
  if (videoRoute) videoAudioMode = videoAudioModeForRoute(audioModeSelectable, row.videoAudioMode)
  else {
    const cachedMode = String(row.videoAudioMode || '').trim()
    videoAudioMode = cachedMode === 'native' || cachedMode === 'post' ? cachedMode : ''
  }
  const locks: MediaRouteLocks = { image: imageRouteId, video: videoRouteId, audio: audioRouteId }
  const issues = [modelIssue, videoIssue].filter(Boolean)
  const view: AgentProjectConfigView = {
    projectId,
    chatModelId,
    chatModelName: model?.name || '未配置模型',
    modelReady,
    modelIssue,
    imageRouteId,
    videoRouteId,
    audioRouteId,
    videoRouteName: videoRoute?.name || (videoRouteId ? '通道已不存在' : ''),
    videoRouteAvailable: Boolean(videoRoute?.available),
    videoIssue,
    videoPromptProfile,
    videoAudioMode,
    audioModeSelectable,
    ready: modelReady && !videoIssue,
    issues,
    signature: [chatModelId || '', imageRouteId || '', videoRouteId || '', audioRouteId || '', videoPromptProfile, videoAudioMode].join('|')
  }
  return {
    view,
    row,
    routes,
    videoRoute,
    locks,
    chatModelId,
    chatModel: model?.id ? model : null,
    videoPromptProfile,
    videoAudioMode
  }
}

export function resolveProjectConfig(db: LibraryDB, projectId: number, settings: SettingsState, capabilities: CapabilityList | null): ResolvedProjectConfig {
  const routes = routesFor(settings, capabilities)
  if (!projectId) return resolveLibraryConfig(settings, routes)
  const row = db.getAiProject(projectId)
  if (!row) throw new Error('项目不存在')
  return resolveProjectRow(projectId, row, settings, routes)
}

export function ensureProjectConfigSynced(db: LibraryDB, projectId: number, settings: SettingsState, capabilities: CapabilityList | null): ResolvedProjectConfig {
  const resolved = resolveProjectConfig(db, projectId, settings, capabilities)
  if (projectId && resolved.row && resolved.row.videoRouteId && resolved.videoRoute) {
    if (resolved.row.videoPromptProfile !== resolved.videoPromptProfile || resolved.row.videoAudioMode !== resolved.videoAudioMode) {
      db.updateAiProjectRuntimeConfig(projectId, {
        videoPromptProfile: resolved.videoPromptProfile,
        videoAudioMode: resolved.videoAudioMode
      })
    }
  }
  return resolved
}

export function projectRouteLocks(db: LibraryDB | null | undefined, projectId: number): MediaRouteLocks {
  if (!db || !projectId) return { ...EMPTY_MEDIA_LOCKS }
  const row = db.getAiProject(projectId)
  return { image: row?.imageRouteId || null, video: row?.videoRouteId || null, audio: row?.audioRouteId || null }
}

export function projectMediaSnapshot(settings: SettingsState, capabilities: CapabilityList | null, locks: MediaRouteLocks): MediaRouteSnapshot {
  return mediaRouteSnapshot(settings, capabilities, locks)
}

export function syncAllProjectConfigs(db: LibraryDB, settings: SettingsState, capabilities: CapabilityList | null): void {
  for (const project of db.listAiProjects()) {
    try { ensureProjectConfigSynced(db, project.id, settings, capabilities) } catch {}
  }
}

export function initializeProjectConfig(db: LibraryDB, projectId: number, settings: SettingsState, capabilities: CapabilityList | null): AgentProjectConfigView | null {
  const row = db.getAiProject(projectId)
  if (!row) return null
  const routes = routesFor(settings, capabilities)
  if (!row.videoRouteId) {
    const defaults = normalizeMediaDefaults(settings.media)
    const preferred = routeById(routes, 'video', defaults.video)
    const fallback = preferred || routes.find(route => route.kind === 'video' && route.available) || null
    if (fallback) {
      const nextRow = { ...row, videoRouteId: fallback.id }
      const resolved = resolveProjectRow(projectId, nextRow, settings, routes)
      db.updateAiProjectRuntimeConfig(projectId, {
        videoRouteId: fallback.id,
        videoPromptProfile: resolved.videoPromptProfile,
        videoAudioMode: resolved.videoAudioMode || ''
      })
    }
  }
  return ensureProjectConfigSynced(db, projectId, settings, capabilities).view
}

function applyRoutePatch(row: AiProjectSummary, kind: MediaKind, value: unknown, routes: MediaRouteView[]): void {
  let id: string | null = null
  if (value !== null && value !== undefined && String(value).trim()) {
    id = String(value).trim()
    const route = routeById(routes, kind, id)
    if (!route) throw new Error(`${ROUTE_KIND_LABEL[kind]}通道不存在：${id}`)
  }
  if (kind === 'video' && !id) throw new Error('视频通道必须选择具体通道，不能改为自动')
  if (kind === 'image') row.imageRouteId = id
  else if (kind === 'video') row.videoRouteId = id
  else row.audioRouteId = id
}

function planProjectConfigUpdate(db: LibraryDB, projectId: number, patch: AgentProjectConfigPatch, settings: SettingsState, capabilities: CapabilityList | null): ProjectConfigPlan {
  if (!projectId) throw new Error('素材库没有项目配置；请在项目内设置')
  const routes = routesFor(settings, capabilities)
  const current = resolveProjectConfig(db, projectId, settings, capabilities)
  const row = current.row!
  const nextRow: AiProjectSummary = { ...row }
  const input = patch && typeof patch === 'object' ? patch : {}
  if (input.chatModelId !== undefined) {
    const id = input.chatModelId == null ? '' : String(input.chatModelId).trim()
    if (id) {
      const model = (settings.agent?.models || []).find(item => item.id === id && item.enabled !== false)
      if (!model) throw new Error(`对话模型不存在或未启用：${id}`)
    }
    nextRow.chatModelId = id
  }
  if (input.imageRouteId !== undefined) applyRoutePatch(nextRow, 'image', input.imageRouteId, routes)
  if (input.videoRouteId !== undefined) applyRoutePatch(nextRow, 'video', input.videoRouteId, routes)
  if (input.audioRouteId !== undefined) applyRoutePatch(nextRow, 'audio', input.audioRouteId, routes)
  if (input.videoAudioMode !== undefined) {
    const mode = String(input.videoAudioMode || '').trim()
    if (mode && mode !== 'native' && mode !== 'post') throw new Error('声音模式只能是 native 或 post')
    nextRow.videoAudioMode = mode === 'native' || mode === 'post' ? mode : ''
  }
  const next = resolveProjectRow(projectId, nextRow, settings, routes)
  if (input.videoAudioMode !== undefined) {
    if (!next.videoRoute) throw new Error('先选择视频通道，再设置声音模式')
    if (input.videoAudioMode === 'native' && !next.videoRoute.capabilities?.nativeAudio) {
      throw new Error(`视频通道「${next.videoRoute.name}」不支持原生带声，只能使用先静音后配音`)
    }
  }
  const videoRouteChanged = (current.view.videoRouteId || '') !== (next.view.videoRouteId || '')
  const profileChanged = current.videoPromptProfile !== next.videoPromptProfile
  const audioModeChanged = String(current.videoAudioMode || '') !== String(next.videoAudioMode || '')
  const promptConfigChanged = videoRouteChanged || profileChanged || audioModeChanged
  if (next.videoRoute) {
    nextRow.videoPromptProfile = next.videoPromptProfile
    nextRow.videoAudioMode = next.videoAudioMode || ''
  } else if (row.videoRouteId) {
    nextRow.videoPromptProfile = next.videoPromptProfile
  }
  const dbPatch = {
    chatModelId: nextRow.chatModelId || '',
    imageRouteId: nextRow.imageRouteId || '',
    videoRouteId: nextRow.videoRouteId || '',
    audioRouteId: nextRow.audioRouteId || '',
    videoPromptProfile: nextRow.videoPromptProfile || '',
    videoAudioMode: nextRow.videoRoute ? (nextRow.videoAudioMode || '') : (next.videoAudioMode || '')
  }
  const changed = dbPatch.chatModelId !== (row.chatModelId || '')
    || dbPatch.imageRouteId !== (row.imageRouteId || '')
    || dbPatch.videoRouteId !== (row.videoRouteId || '')
    || dbPatch.audioRouteId !== (row.audioRouteId || '')
    || dbPatch.videoPromptProfile !== (row.videoPromptProfile || '')
    || dbPatch.videoAudioMode !== (row.videoAudioMode || '')
  return { current, next, dbPatch, changed, videoRouteChanged, profileChanged, audioModeChanged, promptConfigChanged }
}

function emptyImpact(): AgentProjectConfigImpact {
  return { shots: 0, promptShots: 0, reviewedShots: 0, labels: [], needsConfirm: false }
}

function projectPromptImpact(db: LibraryDB, workspaces: TaskWorkspaceManager | null, projectId: number): AgentProjectConfigImpact {
  const bundle = db.getAiOutlineBundle(projectId)
  if (!bundle) return emptyImpact()
  const state = workspaces ? readStoryboardState(db, workspaces, projectId) : null
  const stateById = new Map((state?.shots || []).map(item => [Number(item.outlineId), item]))
  const display = shotDisplayNumbers(bundle.nodes || [], bundle.shots)
  const labels: string[] = []
  const seen = new Set<number>()
  let promptShots = 0
  let reviewedShots = 0
  for (const shot of bundle.shots) {
    const id = Number(shot.outlineId)
    const hasPrompt = Boolean(String(shot.positivePrompt || '').trim())
    const shotState = stateById.get(id)
    const hasGate = Boolean(shotState?.hasGateEntry)
    const reviewed = Boolean(shotState?.reviewed || shotState?.promptState === 'passed')
    if (hasPrompt) promptShots += 1
    if (hasGate || reviewed) reviewedShots += 1
    if ((hasPrompt || hasGate || reviewed) && !seen.has(id)) {
      seen.add(id)
      labels.push(shotDisplayLabel(display.get(id)) || `镜头 ${id}`)
    }
  }
  return { shots: labels.length, promptShots, reviewedShots, labels, needsConfirm: labels.length > 0 }
}

export function previewProjectConfigUpdate(
  db: LibraryDB,
  projectId: number,
  patch: AgentProjectConfigPatch,
  settings: SettingsState,
  capabilities: CapabilityList | null,
  workspaces: TaskWorkspaceManager | null
): AgentProjectConfigPreview {
  const plan = planProjectConfigUpdate(db, projectId, patch, settings, capabilities)
  const impact = plan.promptConfigChanged ? projectPromptImpact(db, workspaces, projectId) : emptyImpact()
  impact.needsConfirm = plan.promptConfigChanged && impact.shots > 0
  return {
    current: plan.current.view,
    next: plan.next.view,
    videoRouteChanged: plan.videoRouteChanged,
    profileChanged: plan.profileChanged,
    audioModeChanged: plan.audioModeChanged,
    promptConfigChanged: plan.promptConfigChanged,
    impact
  }
}

export function applyProjectConfigUpdate(
  db: LibraryDB,
  projectId: number,
  patch: AgentProjectConfigPatch,
  settings: SettingsState,
  capabilities: CapabilityList | null,
  workspaces: TaskWorkspaceManager | null
): AgentProjectConfigUpdateResult {
  const plan = planProjectConfigUpdate(db, projectId, patch, settings, capabilities)
  if (plan.changed) {
    db.updateAiProjectRuntimeConfig(projectId, plan.dbPatch)
  } else if (plan.next.videoRoute) {
    db.updateAiProjectRuntimeConfig(projectId, {
      videoPromptProfile: plan.next.videoPromptProfile,
      videoAudioMode: plan.next.videoAudioMode || ''
    })
  }
  let invalidated = 0
  if (plan.promptConfigChanged) {
    const changes: string[] = []
    if (plan.videoRouteChanged) changes.push(`视频通道「${plan.current.view.videoRouteName || '未选择'}」→「${plan.next.view.videoRouteName || '未选择'}」`)
    if (plan.profileChanged) changes.push(`提示词格式 ${plan.current.videoPromptProfile}→${plan.next.videoPromptProfile}`)
    if (plan.audioModeChanged) changes.push(`声音模式 ${plan.current.videoAudioMode || '未设置'}→${plan.next.videoAudioMode || '未设置'}`)
    const reason = `项目制作配置已变更（${changes.join('、') || '视频配置变更'}），旧提示词审读记录已失效，需按新配置重写并重新审读`
    invalidated = invalidateProjectPromptGates(workspaces, projectId, reason)
    const saved = ensureProjectConfigSynced(db, projectId, settings, capabilities)
    return {
      config: saved.view,
      media: projectMediaSnapshot(settings, capabilities, saved.locks),
      changed: plan.changed || invalidated > 0,
      invalidated
    }
  }
  const saved = ensureProjectConfigSynced(db, projectId, settings, capabilities)
  return {
    config: saved.view,
    media: projectMediaSnapshot(settings, capabilities, saved.locks),
    changed: plan.changed,
    invalidated
  }
}
