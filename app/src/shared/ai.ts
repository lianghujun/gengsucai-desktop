import type { Kind } from './types'

export type AiTargetModel =
  | 'kling-4.0-keyframes'
  | 'kling-4.0-omni'
  | 'veo-3.1'
  | 'seedance-2.5'
  | 'minimax-h3'
  | 'generic'

export type AiPlatform = 'jimeng' | 'kling' | 'vidu' | 'hailuo' | 'generic'

export interface AiPlatformInfo {
  key: AiPlatform
  name: string
  model: AiTargetModel
  note: string
}

export const AI_PLATFORMS: AiPlatformInfo[] = [
  { key: 'jimeng', name: '即梦 AI', model: 'seedance-2.5', note: 'Seedance 2.5 参数模板' },
  { key: 'kling', name: '可灵 AI', model: 'kling-4.0-keyframes', note: 'Kling 4.0 关键帧模板' },
  { key: 'vidu', name: 'Vidu', model: 'generic', note: '通用参数；提交前按站点限制核对' },
  { key: 'hailuo', name: '海螺 AI', model: 'minimax-h3', note: 'MiniMax H3 首尾帧模板' },
  { key: 'generic', name: '通用', model: 'generic', note: '全部字段保留，交给其他工具' }
]

export const AI_ASPECT_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9'] as const

export type AiResolution = '720P' | '1080P'

export const AI_DEFAULT_RESOLUTION: AiResolution = '720P'

export interface AiResolutionOption {
  value: AiResolution
  label: string
}

export const AI_RESOLUTION_OPTIONS: AiResolutionOption[] = [
  { value: '720P', label: '720P' },
  { value: '1080P', label: '1080P' }
]

export function normalizeAiResolution(value: string | null | undefined, fallback: AiResolution = AI_DEFAULT_RESOLUTION): AiResolution {
  const raw = String(value || '').trim()
  if (/^1080p$/i.test(raw)) return '1080P'
  if (/^720p$/i.test(raw)) return '720P'
  const legacy = /^(\d+(?:\.\d+)?)M$/i.exec(raw)
  if (legacy) return Number(legacy[1]) >= 1.25 ? '1080P' : '720P'
  if (/^4k$/i.test(raw)) return '1080P'
  return fallback
}

export function aiResolutionShortEdge(value: string | null | undefined): number {
  return normalizeAiResolution(value) === '1080P' ? 1080 : 720
}

export function aiFrameSize(aspectRatio: string | null | undefined, resolution: string | null | undefined): { width: number; height: number } {
  const [aw, ah] = String(aspectRatio || '16:9').split(':').map(Number)
  const ratio = aw > 0 && ah > 0 ? aw / ah : 16 / 9
  const short = aiResolutionShortEdge(resolution)
  const long = Math.max(256, Math.min(4096, Math.round((short * Math.max(ratio, 1 / ratio)) / 8) * 8))
  return ratio >= 1 ? { width: long, height: short } : { width: short, height: long }
}

export type AiProjectType = 'short-drama' | 'film' | 'animation' | 'advertising' | 'graphic' | 'ecommerce'

export interface AiProjectTypeInfo {
  key: AiProjectType
  name: string
}

export const AI_PROJECT_TYPES: AiProjectTypeInfo[] = [
  { key: 'short-drama', name: '短剧漫剧' },
  { key: 'film', name: '影视作品' },
  { key: 'animation', name: '动画动漫' },
  { key: 'advertising', name: '广告营销' },
  { key: 'graphic', name: '平面设计' },
  { key: 'ecommerce', name: '电商' }
]

import { isPromptDocument, hasPromptTokens, normalizePromptForStorage, parsePromptDoc, promptDocPlainText, promptDocSegments, promptTagRefs, resolvePromptDocContext, serializePromptDoc, summaryTagsForPrompt } from './prompt/prompt-doc.mjs'

export { isPromptDocument, hasPromptTokens, normalizePromptForStorage, parsePromptDoc, promptDocPlainText, promptDocSegments, promptTagRefs, resolvePromptDocContext, serializePromptDoc, summaryTagsForPrompt }

export const DEFAULT_AI_PROJECT_TYPE: AiProjectType = 'short-drama'

export function aiPlatformInfo(key: string | null | undefined): AiPlatformInfo {
  return AI_PLATFORMS.find(item => item.key === key) || AI_PLATFORMS[0]
}

export interface ComposeProjectScriptOptions {
  formatShotPrompt?: (shot: any, bundle: any) => string
}

export function composeProjectScript(bundle: any, options: ComposeProjectScriptOptions = {}): string {
  const cast = new Map<string, any>((bundle?.cast || []).map((role: any) => [role.id, role]))
  const shots = new Map<number, any>((bundle?.shots || []).map((shot: any) => [shot.outlineId, shot]))
  const nodes: any[] = bundle?.nodes || []
  const children = (parentId: number, kind: string) => nodes.filter(node => node.parentId === parentId && node.kind === kind).sort((a, b) => a.sort - b.sort)
  const token = (kind: string, id: string | number) => `[${kind}:${id}]`
  const lines: string[] = [`# ${bundle?.project?.name || '未命名项目'}`]
  if (bundle?.project?.note) lines.push('', String(bundle.project.note))
  const episodes = nodes.filter(node => node.kind === 'episode').sort((a, b) => a.sort - b.sort)
  const skipEpisodeHeading = episodes.length === 1
    && String(episodes[0].title || '').trim() === String(bundle?.project?.name || '').trim()
  for (const episode of episodes) {
    if (!skipEpisodeHeading) lines.push('', `## ${episode.title}`)
    for (const scene of children(episode.id, 'scene')) {
      lines.push('', `### ${scene.title}`)
      if (scene.synopsis) lines.push('', String(scene.synopsis))
      let shotNumber = 0
      for (const node of children(scene.id, 'shot')) {
        const shot = shots.get(node.id)
        if (!shot) continue
        shotNumber += 1
        const seconds = Math.max(1, Math.round(Number(shot.durationMs || 0) / 1000))
        lines.push('', `#### 第 ${shotNumber} 镜 · ${seconds}s ${token('shot', shot.outlineId)}`)
        const promptText = options.formatShotPrompt
          ? options.formatShotPrompt(shot, bundle)
          : (shot.positivePrompt ? promptDocPlainText(String(shot.positivePrompt), { cast: bundle?.cast || [], dialogueLines: shot.dialogueLines || [] }) : '')
        if (promptText) lines.push('', promptText)
        const dialogue = Array.isArray(shot.dialogueLines) ? shot.dialogueLines : (Array.isArray(shot.dialogue) ? shot.dialogue : [])
        if (dialogue.length) {
          lines.push('', '对白：')
          for (const line of dialogue) {
            const name = cast.get(String(line.castId || ''))?.name || line.castId || '画外'
            lines.push(`- ${name} ${token('cast', line.castId)}：${line.text || ''}`)
          }
        }
        const refs = (shot.refs || []).map((ref: any) => `${cast.get(String(ref.id || ''))?.name || ref.id} ${token('cast', ref.id)}`)
        if (refs.length) lines.push('', `参考：${refs.join('、')}`)
      }
    }
  }
  return lines.join('\n').trim()
}

export function aiProjectTypeInfo(key: string | null | undefined): AiProjectTypeInfo {
  return AI_PROJECT_TYPES.find(item => item.key === key) || AI_PROJECT_TYPES[0]
}

export interface AiModelProfile {
  key: AiTargetModel
  name: string
  mode: string
  note: string
  minDurationMs: number
  maxDurationMs: number
  durationsMs: number[] | null
  maxKeyframes: number
  maxRefs: number
}

export const AI_TARGET_MODELS: AiModelProfile[] = [
  {
    key: 'kling-4.0-keyframes', name: 'Kling 4.0', mode: '关键帧',
    note: '3–30 秒 · 最多 10 个首/中/尾关键帧',
    minDurationMs: 3000, maxDurationMs: 30000, durationsMs: null, maxKeyframes: 10, maxRefs: 0
  },
  {
    key: 'kling-4.0-omni', name: 'Kling 4.0', mode: '全能参考',
    note: '3–30 秒 · 最多 15 项图/视频/主体/音色',
    minDurationMs: 3000, maxDurationMs: 30000, durationsMs: null, maxKeyframes: 0, maxRefs: 15
  },
  {
    key: 'veo-3.1', name: 'Veo 3.1', mode: '首尾帧',
    note: '仅 4 / 6 / 8 秒 · 首帧 + 可选尾帧 · 最多 3 参考图',
    minDurationMs: 4000, maxDurationMs: 8000, durationsMs: [4000, 6000, 8000], maxKeyframes: 2, maxRefs: 3
  },
  {
    key: 'seedance-2.5', name: 'Seedance 2.5', mode: '首尾成对',
    note: '4–30 秒 · 首尾帧成对 · 多参考',
    minDurationMs: 4000, maxDurationMs: 30000, durationsMs: null, maxKeyframes: 2, maxRefs: 9
  },
  {
    key: 'minimax-h3', name: 'MiniMax H3', mode: '首尾 + 音频',
    note: '1–15 秒 · 首尾帧 · 多参考 · audio_url 口型',
    minDurationMs: 1000, maxDurationMs: 15000, durationsMs: null, maxKeyframes: 2, maxRefs: 6
  },
  {
    key: 'generic', name: '通用', mode: '无模型限制',
    note: '全部字段保留 · 交给表格 / Agent / 其他工具',
    minDurationMs: 0, maxDurationMs: 0, durationsMs: null, maxKeyframes: 999, maxRefs: 999
  }
]

export const DEFAULT_AI_TARGET_MODEL: AiTargetModel = 'kling-4.0-keyframes'

export function aiModelProfile(key: string | null | undefined): AiModelProfile {
  return AI_TARGET_MODELS.find(m => m.key === key) || AI_TARGET_MODELS[0]
}

export type AiProjectAssetRole = 'source' | 'reference'

export type AiVideoPromptProfile = 'freevideo-h3' | 'generic'
export type AiVideoAudioMode = 'native'

export interface AiProjectSummary {
  id: number
  name: string
  projectType: AiProjectType
  targetModel: AiTargetModel
  aspectRatio: string | null
  resolution: string | null
  note: string | null
  chatModelId: string
  imageRouteId: string | null
  videoRouteId: string | null
  audioRouteId: string | null
  videoPromptProfile: AiVideoPromptProfile | ''
  videoAudioMode: AiVideoAudioMode | ''
  script?: string | null
  seriesId?: number | null
  episodeNo?: number | null
  createdAt: string
  updatedAt: string
  assetCount: number
  shotCount: number
}

export interface AiProjectAsset {
  id: number
  projectId: number
  assetId: number
  role: AiProjectAssetRole
  sort: number
  kind: Kind
  name: string
  title: string | null
  relPath: string
  sourceRelPath?: string | null
  sha256: string | null
  url: string | null
  thumbUrl: string | null
}

export interface AiKeyframe {
  rel: string
  url: string | null
  tsMs: number | null
}

export type AiCastKind = 'role' | 'prop' | 'scene'

export interface AiCastRef {
  relPath: string
  url?: string | null
  view?: AiCastView | null
  sheet?: boolean
}

export type AiCastView = 'head' | 'front' | 'side' | 'back'

export function castRefRel(ref: string | AiCastRef | null | undefined): string {
  if (!ref) return ''
  return typeof ref === 'string' ? ref : String(ref.relPath || '')
}

export function isGroupCastRole(role: { name?: unknown; description?: unknown; kind?: unknown } | null | undefined): boolean {
  if (!role) return false
  if (role.kind && String(role.kind) !== 'role') return false
  const name = String(role.name || '')
  const description = String(role.description || '')
  return /群声|群像|群演|背景板/.test(name) || /群像|群演|背景板/.test(description)
}

export function pickShotCastRef(roleKind: string | null | undefined, refs: (string | AiCastRef)[] | null | undefined, explicitView?: string | null): string {
  const items = (Array.isArray(refs) ? refs : [])
    .map(ref => ({
      relPath: castRefRel(ref),
      view: typeof ref === 'string' ? '' : String(ref?.view || ''),
      sheet: typeof ref === 'object' && ref !== null && (ref as AiCastRef).sheet === true
    }))
    .filter(item => item.relPath && !item.sheet)
  if (!items.length) return ''
  if (roleKind === 'scene' || roleKind === 'prop') return items[0].relPath
  const wanted = String(explicitView || '').trim()
  const order = ['head', 'front', 'side', 'back'].includes(wanted) ? [wanted, 'front', 'head', ''] : ['front', 'head', '']
  for (const target of order) {
    const hit = target ? items.find(item => item.view === target) : items.find(item => !item.view)
    if (hit) return hit.relPath
  }
  return items[0].relPath
}

export interface AiCastVoice {
  prompt?: string | null
}

export function normalizeCastVoice(input: unknown): AiCastVoice | null {
  if (!input || typeof input !== 'object') return null
  const pick = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
  const prompt = pick((input as AiCastVoice).prompt)
  const legacy: Array<[string, unknown]> = [
    ['性别', (input as any).gender],
    ['年龄', (input as any).age],
    ['效果', (input as any).effect],
    ['口音', (input as any).accent]
  ]
  const needs = legacy.map(([label, value]) => [label, pick(value)] as const).filter(([, value]) => value)
  const text = prompt || (needs.length ? `选声要求：${needs.map(([label, value]) => `${label}：${value}`).join('；')}` : '')
  return text ? { prompt: text } : null
}

export interface AiCastRole {
  id: string
  name: string
  description: string | null
  assetIds: number[]
  kind?: AiCastKind | null
  sceneNodeId?: number | null
  voiceSpec?: AiCastVoice | null
  voiceRel?: string | null
  voiceUrl?: string | null
  refs?: (string | AiCastRef)[]
}

export interface AiShotDialogueLine {
  id: string
  castId: string
  speaker: string
  text: string
  emotion?: string | null
  instruct?: string | null
  startMs?: number | null
  overlap?: boolean
}

export interface AiShotTransition {
  type?: 'cut' | 'dissolve' | 'fade' | string | null
  durationMs?: number | null
}

export interface AiShotDirection {
  transition?: AiShotTransition | null
}


export interface AiProjectBundle {
  project: AiProjectSummary
  assets: AiProjectAsset[]
}

export type AiOutlineKind = 'episode' | 'scene' | 'shot'
export type AiOutlineSourceKind = 'image' | 'planned' | 'text'

export interface AiOutlineRef {
  kind: 'cast' | 'sound' | 'keyframe' | 'file'
  id: string
  label: string
  offset?: number
}

export interface AiSceneState {
  space?: string | null
  blocking?: string | null
  wardrobe?: string | null
  props?: string | null
  lighting?: string | null
  time?: string | null
}

export interface AiOutlineNode {
  id: number
  projectId: number
  parentId: number | null
  kind: AiOutlineKind
  sort: number
  title: string
  synopsis: string
  environment?: string | null
  sceneState?: AiSceneState | null
  sourceAssetId: number | null
  sourceKind: AiOutlineSourceKind
  refs: AiOutlineRef[]
  createdAt: string
  updatedAt: string
}

export interface AiOutlineShot {
  outlineId: number
  sourceKind?: AiOutlineSourceKind
  projectId: number
  sourceAssetId: number | null
  durationMs: number
  firstRel: string | null
  firstUrl: string | null
  lastRel: string | null
  lastUrl: string | null
  keyframes: AiKeyframe[]
  positivePrompt: string
  negativePrompt: string
  audioNote: string
  beforeState: string
  afterState: string
  must: string[]
  forbid: string[]
  dialogueLines: AiShotDialogueLine[]
  direction: AiShotDirection
  continuity?: 'chain' | 'match' | 'cut' | null
  refs: AiOutlineRef[]
  createdAt: string
  updatedAt: string
}

export interface AiOutlineBundle {
  project: AiProjectSummary
  assets: AiProjectAsset[]
  cast: AiCastRole[]
  nodes: AiOutlineNode[]
  shots: AiOutlineShot[]
}

export interface AiOutlineNodeInput {
  id?: number
  parentId?: number | null
  kind: AiOutlineKind
  sort?: number
  title?: string
  synopsis?: string
  environment?: string
  sceneState?: AiSceneState | null
  sourceAssetId?: number | null
  sourceKind?: AiOutlineSourceKind
  refs?: AiOutlineRef[]
}

export interface AiOutlineShotPatch {
  durationMs?: number
  firstRel?: string | null
  lastRel?: string | null
  keyframes?: { rel: string; tsMs: number | null }[]
  positivePrompt?: string | null
  negativePrompt?: string | null
  audioNote?: string | null
  beforeState?: string | null
  afterState?: string | null
  must?: string[]
  forbid?: string[]
  dialogue?: AiShotDialogueLine[]
  direction?: AiShotDirection
  continuity?: 'chain' | 'match' | 'cut' | null
  refs?: AiOutlineRef[]
  locked?: boolean
}

export interface AiOutlineApplyInput {
  nodes?: AiOutlineNodeInput[]
  removeNodeIds?: number[]
  dryRun?: boolean
}

export interface AiProjectCastInput {
  castId: string
  name: string
  description?: string | null
  kind?: 'role' | 'prop' | 'scene'
  voiceSpec?: AiCastVoice | null
}

export interface AiSourceAsset {
  id: number
  origin?: 'material' | 'workbench'
  kind: Kind
  name: string
  title: string | null
  relPath: string
  sha256: string
  url: string | null
  thumbUrl: string | null
  width: number | null
  height: number | null
  resolution: string | null
  analysisStatus: string | null
}

export interface AiProjectCreateInput {
  name?: string | null
  projectType?: AiProjectType
  targetModel?: AiTargetModel
  assetIds: number[]
  assetOrigins?: ('material' | 'workbench')[]
  seriesId?: number | null
  episodeNo?: number | null
}

export interface AiProjectPatch {
  name?: string
  projectType?: AiProjectType
  targetModel?: AiTargetModel
  aspectRatio?: string | null
  resolution?: string | null
  note?: string | null
}

export interface AgentProjectConfigView {
  projectId: number
  chatModelId: string | null
  chatModelName: string
  modelReady: boolean
  modelIssue: string
  imageRouteId: string | null
  videoRouteId: string | null
  audioRouteId: string | null
  videoRouteName: string
  videoRouteAvailable: boolean
  videoIssue: string
  videoPromptProfile: AiVideoPromptProfile
  videoAudioMode: AiVideoAudioMode | ''
  ready: boolean
  issues: string[]
  signature: string
}

export interface AgentProjectConfigPatch {
  chatModelId?: string | null
  imageRouteId?: string | null
  videoRouteId?: string | null
  audioRouteId?: string | null
}

export interface AgentProjectConfigImpact {
  shots: number
  promptShots: number
  reviewedShots: number
  labels: string[]
  needsConfirm: boolean
}

export interface AgentProjectConfigPreview {
  current: AgentProjectConfigView
  next: AgentProjectConfigView
  videoRouteChanged: boolean
  profileChanged: boolean
  promptConfigChanged: boolean
  impact: AgentProjectConfigImpact
}

export interface AgentProjectConfigUpdateResult {
  config: AgentProjectConfigView
  media: import('./media').MediaRouteSnapshot
  changed: boolean
  invalidated: number
}

export type AiTimelineLane = 'dialogue' | 'ambient' | 'music' | 'sfx'

export type AiEditTransition = 'cut' | 'dissolve' | 'fade' | 'wipeleft' | 'wiperight' | 'slideleft' | 'slideright' | 'zoomin'

export type AiEditColor = 'none' | 'warm' | 'cool' | 'mono'

export type AiEditAudioMode = 'mix' | 'native' | 'mute'

export type AiEditMotion = 'none' | 'pushin' | 'pullout' | 'panleft' | 'panright'

export type AiEditSpeedCurve = 'none' | 'up' | 'down'

export interface AiEditEffects {
  speed: number
  zoom: number
  zoomX: number
  zoomY: number
  brightness: number
  contrast: number
  saturation: number
  motion: AiEditMotion
  speedCurve: AiEditSpeedCurve
  lut: string
  color: AiEditColor
  fill: boolean
}

export interface AiEditSubtitleCue {
  startMs: number
}

export interface AiEditSegment {
  id: string
  takeResultId: number | null
  inMs: number
  outMs: number
  transition: AiEditTransition
  transitionMs: number
  subtitle: string
  subtitleSource?: string | null
  effects: AiEditEffects
  audio: AiEditAudioMode
  subtitleTiming: AiEditSubtitleCue[] | null
}

export interface AiEditShot extends AiEditSegment {
  outlineId: number
  startMs: number
  segments: AiEditSegment[]
  hidden?: boolean
}

export interface AiEditFreeClip {
  id: string
  startMs: number
  takeResultId: number | null
  inMs: number
  outMs: number
  transition: AiEditTransition
  transitionMs: number
  subtitle: string
  effects: AiEditEffects
  audio: AiEditAudioMode
  label: string
  sourceOutlineId: number | null
}

export const DEFAULT_EDIT_EFFECTS: AiEditEffects = { speed: 1, zoom: 1, zoomX: 0, zoomY: 0, brightness: 0, contrast: 0, saturation: 0, motion: 'none', speedCurve: 'none', lut: '', color: 'none', fill: false }

export type AiEditOverlayKind = 'video' | 'image' | 'text'

export interface AiEditOverlayKeyframe {
  tMs: number
  xPct: number
  yPct: number
  widthPct: number
  opacity: number
  fontPct: number
}

export interface AiEditOverlay {
  id: string
  kind: AiEditOverlayKind
  track: number
  startMs: number
  endMs: number
  takeResultId: number | null
  relPath: string | null
  inMs: number
  text: string
  xPct: number
  yPct: number
  widthPct: number
  opacity: number
  fontPct: number
  color: string
  fadeInMs: number
  fadeOutMs: number
  keyframes: AiEditOverlayKeyframe[]
}

export type SubtitlePosition = 'bottom' | 'middle' | 'top'

export interface SubtitleStyle {
  sizePct: number
  bottomPct: number
  font: string
  stroke: number
  position: SubtitlePosition
  color: string
}

export type RenderPreset = 'project' | 'landscape1080' | 'vertical1080' | 'landscape720' | 'square1080'
export type RenderQuality = 'small' | 'standard' | 'high'

export interface RenderSettings {
  burnSubtitles: boolean
  previewFull: boolean
  preset: RenderPreset
  quality: RenderQuality
  cover: boolean
}

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = { sizePct: 4.5, bottomPct: 7, font: '', stroke: 2, position: 'bottom', color: '#FFFFFF' }
export const SUBTITLE_FONTS: string[] = ['', 'Microsoft YaHei', 'SimHei', 'SimSun', 'KaiTi', 'Arial']
export const DEFAULT_RENDER_SETTINGS: RenderSettings = { burnSubtitles: true, previewFull: false, preset: 'project', quality: 'standard', cover: false }
export const RENDER_PRESETS: RenderPreset[] = ['project', 'landscape1080', 'vertical1080', 'landscape720', 'square1080']
export const RENDER_PRESET_SIZE: Record<Exclude<RenderPreset, 'project'>, { width: number; height: number }> = {
  landscape1080: { width: 1920, height: 1080 },
  vertical1080: { width: 1080, height: 1920 },
  landscape720: { width: 1280, height: 720 },
  square1080: { width: 1080, height: 1080 }
}
export const RENDER_QUALITIES: RenderQuality[] = ['small', 'standard', 'high']
export const RENDER_QUALITY_CRF: Record<RenderQuality, { final: number; preview: number }> = {
  small: { final: 28, preview: 34 },
  standard: { final: 22, preview: 28 },
  high: { final: 18, preview: 24 }
}
export const SUBTITLE_SIZE_RANGE = { min: 2, max: 10 }
export const SUBTITLE_BOTTOM_RANGE = { min: 1, max: 80 }
export const SUBTITLE_STROKE_RANGE = { min: 0, max: 5 }

export function normalizeRenderSettings(input: Partial<RenderSettings> | null | undefined, fallback: RenderSettings = DEFAULT_RENDER_SETTINGS): RenderSettings {
  return {
    burnSubtitles: input?.burnSubtitles === undefined ? fallback.burnSubtitles : input.burnSubtitles === true,
    previewFull: input?.previewFull === undefined ? fallback.previewFull : input.previewFull === true,
    preset: RENDER_PRESETS.includes(input?.preset as RenderPreset) ? input?.preset as RenderPreset : fallback.preset,
    quality: RENDER_QUALITIES.includes(input?.quality as RenderQuality) ? input?.quality as RenderQuality : fallback.quality,
    cover: input?.cover === undefined ? fallback.cover : input.cover === true
  }
}

export function normalizeSubtitleStyle(input: Partial<SubtitleStyle> | null | undefined): SubtitleStyle {
  const clamp = (value: unknown, min: number, max: number, fallback: number) => {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback
  }
  return {
    sizePct: Math.round(clamp(input?.sizePct, SUBTITLE_SIZE_RANGE.min, SUBTITLE_SIZE_RANGE.max, DEFAULT_SUBTITLE_STYLE.sizePct) * 10) / 10,
    bottomPct: Math.round(clamp(input?.bottomPct, SUBTITLE_BOTTOM_RANGE.min, SUBTITLE_BOTTOM_RANGE.max, DEFAULT_SUBTITLE_STYLE.bottomPct) * 10) / 10,
    font: SUBTITLE_FONTS.includes(String(input?.font || '')) ? String(input?.font || '') : DEFAULT_SUBTITLE_STYLE.font,
    stroke: Math.round(clamp(input?.stroke, SUBTITLE_STROKE_RANGE.min, SUBTITLE_STROKE_RANGE.max, DEFAULT_SUBTITLE_STYLE.stroke)),
    position: input?.position === 'middle' || input?.position === 'top' ? input.position : DEFAULT_SUBTITLE_STYLE.position,
    color: /^#[0-9a-fA-F]{6}$/.test(String(input?.color || '')) ? String(input?.color).toUpperCase() : DEFAULT_SUBTITLE_STYLE.color
  }
}

export const AI_EDIT_SCHEMA = 'gengshipin-edit/v2' as const

export function normalizeAiEditSchema(value: unknown): 'gengshipin-edit/v1' | typeof AI_EDIT_SCHEMA | null {
  if (typeof value !== 'string') return null
  const match = /^(?:gengshipin|gengsucai)-edit\/(v1|v2)$/.exec(value)
  if (!match) return null
  return match[1] === 'v1' ? 'gengshipin-edit/v1' : AI_EDIT_SCHEMA
}

export function isAiEditSchema(value: unknown): boolean {
  return normalizeAiEditSchema(value) !== null
}

export function isAiEditSchemaV1(value: unknown): boolean {
  return normalizeAiEditSchema(value) === 'gengshipin-edit/v1'
}

export function isAiEditSchemaV2(value: unknown): boolean {
  return normalizeAiEditSchema(value) === AI_EDIT_SCHEMA
}

export interface AiEditDocument {
  schema: typeof AI_EDIT_SCHEMA
  projectId: number
  version: number
  fps: number
  shots: AiEditShot[]
  clips: AiEditFreeClip[]
  overlays: AiEditOverlay[]
  updatedAt: string
}

export interface AiEditTake {
  resultId: number
  kind: 'video' | 'image'
  url: string | null
  relPath: string
  createdAt: string
}

export interface AiEditDialogueCue {
  text: string
  startMs: number | null
}

export interface AiEditSegmentView extends AiEditSegment {
  durationMs: number
  sourceDurationMs: number
  take: AiEditTake | null
}

export interface AiEditShotView extends AiEditShot {
  dialogue: AiEditDialogueCue[]
  title: string
  durationMs: number
  sourceDurationMs: number
  hasVideo: boolean
  firstRel: string | null
  firstUrl: string | null
  lastRel: string | null
  takes: AiEditTake[]
  segmentViews: AiEditSegmentView[]
}

export interface AiEditOverlayView extends AiEditOverlay {
  url: string | null
}

export interface AiEditFreeClipView extends AiEditFreeClip {
  durationMs: number
  sourceDurationMs: number
  take: AiEditTake | null
  imgUrl: string | null
}

const EDIT_TRANSITIONS: AiEditTransition[] = ['cut', 'dissolve', 'fade', 'wipeleft', 'wiperight', 'slideleft', 'slideright', 'zoomin']
const EDIT_COLORS: AiEditColor[] = ['none', 'warm', 'cool', 'mono']
const EDIT_MOTIONS: AiEditMotion[] = ['none', 'pushin', 'pullout', 'panleft', 'panright']

function clampNumber(value: unknown, min: number, max: number, fallback: number, digits = 0): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  const clamped = Math.max(min, Math.min(max, parsed))
  return digits > 0 ? Math.round(clamped * 10 ** digits) / 10 ** digits : Math.round(clamped)
}

export function normalizeEditEffects(value: unknown, fallback: AiEditEffects = DEFAULT_EDIT_EFFECTS): AiEditEffects {
  const input = value && typeof value === 'object' ? value as Partial<AiEditEffects> : {}
  return {
    speed: clampNumber(input.speed, 0.25, 4, fallback.speed, 2),
    zoom: clampNumber(input.zoom, 1, 3, fallback.zoom, 2),
    zoomX: clampNumber(input.zoomX, -50, 50, fallback.zoomX, 1),
    zoomY: clampNumber(input.zoomY, -50, 50, fallback.zoomY, 1),
    brightness: clampNumber(input.brightness, -100, 100, fallback.brightness ?? 0, 0),
    contrast: clampNumber(input.contrast, -100, 100, fallback.contrast ?? 0, 0),
    saturation: clampNumber(input.saturation, -100, 100, fallback.saturation ?? 0, 0),
    motion: EDIT_MOTIONS.includes(input.motion as AiEditMotion) ? input.motion as AiEditMotion : fallback.motion || 'none',
    speedCurve: input.speedCurve === 'up' || input.speedCurve === 'down' ? input.speedCurve : 'none',
    lut: typeof input.lut === 'string' ? input.lut.replace(/[\/]/g, '').slice(0, 120) : fallback.lut || '',
    color: EDIT_COLORS.includes(input.color as AiEditColor) ? input.color as AiEditColor : fallback.color,
    fill: input.fill === true
  }
}

export function normalizeEditAudio(value: unknown, fallback: AiEditAudioMode = 'mix'): AiEditAudioMode {
  return value === 'native' || value === 'mute' || value === 'mix' ? value : fallback
}

export const EDIT_SUBTITLE_TIMING_MAX = 200

export function normalizeSubtitleTiming(value: unknown): AiEditSubtitleCue[] | null {
  if (!Array.isArray(value)) return null
  const cues = value.map(item => {
    const startMs = Number((item as any)?.startMs)
    return Number.isFinite(startMs) && startMs >= 0 ? { startMs: Math.round(startMs) } : null
  })
  return cues.some(Boolean) ? cues as AiEditSubtitleCue[] : null
}

export function normalizeEditTransition(value: unknown, fallback: AiEditTransition = 'cut'): AiEditTransition {
  const text = String(value ?? '').trim().toLowerCase()
  return EDIT_TRANSITIONS.includes(text as AiEditTransition) ? text as AiEditTransition : fallback
}

export function normalizeTransitionMs(value: unknown, fallback = 350): number {
  const parsed = Number(value)
  return Math.max(100, Math.min(1500, Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : fallback))
}

export function transitionFromDirection(direction: AiShotDirection | null | undefined): { type: AiEditTransition; durationMs: number } | null {
  const transition = direction?.transition
  if (!transition) return null
  const legacy = transition as AiShotTransition & { in?: string | null; out?: string | null }
  const source = String(transition.type || legacy.in || legacy.out || '').trim().toLowerCase()
  if (!EDIT_TRANSITIONS.includes(source as AiEditTransition)) return null
  const type = source as AiEditTransition
  return { type, durationMs: normalizeTransitionMs(transition.durationMs) }
}

export interface ShotDisplayNumber {
  episodeNumber: number
  sceneNumber: number
  shotNumber: number
  label: string
}

export function shotDisplayLabel(info: ShotDisplayNumber | null | undefined): string {
  if (!info) return ''
  const parts: string[] = []
  if (info.episodeNumber > 0) parts.push(`第 ${info.episodeNumber} 集`)
  if (info.sceneNumber > 0) parts.push(`第 ${info.sceneNumber} 场`)
  if (info.shotNumber > 0) parts.push(`第 ${info.shotNumber} 镜`)
  return parts.join(' · ')
}

export function shotDisplayNumbers(nodes: any[], shots: any[]): Map<number, ShotDisplayNumber> {
  const list = Array.isArray(nodes) ? nodes : []
  const episodeOrder = new Map<number, number>()
  for (const node of list) {
    if (node?.kind !== 'episode') continue
    const id = Number(node.id)
    if (Number.isInteger(id) && !episodeOrder.has(id)) episodeOrder.set(id, episodeOrder.size)
  }
  const parentOf = new Map<number, number | null>()
  const sceneParent = new Map<number, number | null>()
  for (const node of list) {
    const id = Number(node.id)
    if (!Number.isInteger(id)) continue
    const parent = node.parentId == null ? null : Number(node.parentId)
    if (node.kind === 'shot') parentOf.set(id, parent)
    if (node.kind === 'scene') sceneParent.set(id, parent)
  }
  const sceneOrder = new Map<number, number>()
  const sceneCount = new Map<number | null, number>()
  for (const node of list) {
    if (node?.kind !== 'scene') continue
    const id = Number(node.id)
    if (!Number.isInteger(id) || sceneOrder.has(id)) continue
    const scope = sceneParent.get(id) ?? null
    const order = (sceneCount.get(scope) ?? 0) + 1
    sceneCount.set(scope, order)
    sceneOrder.set(id, order)
  }
  const counts = new Map<number | null, number>()
  const result = new Map<number, ShotDisplayNumber>()
  for (const shot of Array.isArray(shots) ? shots : []) {
    const outlineId = Number(shot?.outlineId)
    if (!Number.isInteger(outlineId)) continue
    const parent = parentOf.get(outlineId) ?? null
    const shotNumber = (counts.get(parent) ?? 0) + 1
    counts.set(parent, shotNumber)
    const sceneNumber = parent == null ? 0 : sceneOrder.get(parent) ?? 0
    const episode = sceneNumber ? sceneParent.get(parent) ?? null : null
    const episodeNumber = episode == null ? 0 : (episodeOrder.get(episode) ?? 0) + 1
    result.set(outlineId, {
      episodeNumber,
      sceneNumber,
      shotNumber,
      label: episodeNumber
        ? `第${episodeNumber}集第${sceneNumber}场第${shotNumber}镜`
        : sceneNumber ? `第${sceneNumber}场第${shotNumber}镜` : `第${shotNumber}镜`
    })
  }
  return result
}

export interface AiEditBundle {
  projectId: number
  version: number
  fps: number
  totalMs: number
  updatedAt: string
  shots: AiEditShotView[]
  clips: AiEditFreeClipView[]
  overlays: AiEditOverlayView[]
}

export interface AiEditSegmentPatch {
  id?: string
  takeResultId?: number | null
  inMs?: number
  outMs?: number
  transition?: AiEditTransition
  transitionMs?: number
  subtitle?: string
  effects?: Partial<AiEditEffects> | null
  audio?: AiEditAudioMode
  subtitleTiming?: AiEditSubtitleCue[] | null
}

export interface AiEditShotPatch extends AiEditSegmentPatch {
  outlineId: number
  startMs?: number
  segments?: AiEditSegmentPatch[] | null
  hidden?: boolean
}

export interface AiEditOverlayPatch {
  id?: string
  kind?: AiEditOverlayKind
  track?: number
  startMs?: number
  endMs?: number
  takeResultId?: number | null
  relPath?: string | null
  inMs?: number
  text?: string
  xPct?: number
  yPct?: number
  widthPct?: number
  opacity?: number
  fontPct?: number
  color?: string
  fadeInMs?: number
  fadeOutMs?: number
  keyframes?: AiEditOverlayKeyframe[] | null
}

export interface AiEditFreeClipPatch {
  id?: string
  startMs?: number
  takeResultId?: number | null
  inMs?: number
  outMs?: number
  transition?: AiEditTransition
  transitionMs?: number
  subtitle?: string
  effects?: Partial<AiEditEffects> | null
  audio?: AiEditAudioMode
  label?: string
  sourceOutlineId?: number | null
}

export interface AiEditPatch {
  baseVersion?: number
  reset?: boolean
  shots?: AiEditShotPatch[]
  clips?: AiEditFreeClipPatch[]
  removeClipIds?: string[]
  overlays?: AiEditOverlayPatch[]
  removeOverlayIds?: string[]
}

export interface AiEditValidation {
  ready: boolean
  errors: string[]
  warnings: string[]
  missing: string[]
}

export interface AiEditRenderResult {
  relPath: string
  absPath: string
  url: string
  srtRelPath: string
  durationMs: number
  shots: number
  warnings: string[]
  preview: boolean
  coverRelPath?: string | null
}

export interface AiEditRenderRecord {
  kind: 'preview' | 'final'
  relPath: string
  srtRelPath: string
  coverRelPath: string | null
  durationMs: number
  shots: number
  editVersion: number
  editFingerprint: string
  timelineFingerprint: string
  outputFingerprint: string
  options: {
    preview: boolean
    preset: string
    quality: string
    fps: number | null
    crf: number | null
    coverMs: number | null
  }
  warnings: string[]
  createdAt: string
}

export interface AiEditRenderFreshness {
  record: AiEditRenderRecord
  stale: boolean
  reasons: string[]
  fileExists: boolean
}

export interface AiEditRenderState {
  final: AiEditRenderFreshness | null
  preview: AiEditRenderFreshness | null
}


export interface AiTimelineShotSpan {
  outlineId: number
  title: string
  startMs: number
  endMs: number
  durationMs: number
}

export interface AiTimelineGainPoint {
  tMs: number
  gainDb: number
}

export function normalizeGainPoints(input: unknown): AiTimelineGainPoint[] {
  if (!Array.isArray(input)) return []
  const points = input.slice(0, 16).map(item => {
    const tMs = Math.max(0, Math.round(Number((item as any)?.tMs) || 0))
    const gainDb = Math.max(-60, Math.min(12, Math.round(Number((item as any)?.gainDb) || 0)))
    return { tMs, gainDb }
  })
  return points.sort((a, b) => a.tMs - b.tMs)
}

export function gainAt(points: AiTimelineGainPoint[], tMs: number): number {
  if (!points.length) return 0
  if (tMs <= points[0].tMs) return points[0].gainDb
  for (let index = 1; index < points.length; index += 1) {
    const prev = points[index - 1]
    const next = points[index]
    if (tMs <= next.tMs) {
      const span = next.tMs - prev.tMs
      return span <= 0 ? next.gainDb : Math.round(prev.gainDb + (next.gainDb - prev.gainDb) * ((tMs - prev.tMs) / span))
    }
  }
  return points[points.length - 1].gainDb
}

export interface AiTimelineClip {
  id: number
  projectId: number
  lane: AiTimelineLane
  name: string
  sourceKind: 'track' | 'file' | 'native'
  sourceRelPath: string
  sourceTrackId: number | null
  playbackRate: number
  anchorOutlineId: number | null
  anchorOffsetMs: number
  startMs: number
  inMs: number
  outMs: number
  sourceDurationMs: number
  gainDb: number
  fadeInMs: number
  fadeOutMs: number
  muted: boolean
  automation: AiTimelineGainPoint[]
  splitGroup: string | null
  url: string | null
  missing: boolean
  createdAt: string
  updatedAt: string
}

export interface AiTimelineState {
  masterGainDb: number
  loudnessNorm: boolean
  laneMuted: Record<AiTimelineLane, boolean>
}

export interface AiTimelineHistoryEntry {
  label: string
  at: string
}

export interface AiTimelineBundle {
  projectId: number
  durationMs: number
  spans: AiTimelineShotSpan[]
  clips: AiTimelineClip[]
  state: AiTimelineState
  history: { undo: AiTimelineHistoryEntry[]; redo: AiTimelineHistoryEntry[] }
}

export interface AiTimelineClipInput {
  lane?: AiTimelineLane
  name?: string
  sourceTrackId?: number | null
  sourceRelPath?: string
  filePath?: string
  sourceDurationMs?: number
  anchorOutlineId?: number | null
  anchorOffsetMs?: number
  startMs?: number
  inMs?: number
  outMs?: number
  gainDb?: number
  fadeInMs?: number
  fadeOutMs?: number
  muted?: boolean
  automation?: AiTimelineGainPoint[]
}

export interface AiTimelineClipPatch {
  name?: string
  lane?: AiTimelineLane
  startMs?: number
  inMs?: number
  outMs?: number
  sourceDurationMs?: number
  anchorOutlineId?: number | null
  anchorOffsetMs?: number
  gainDb?: number
  fadeInMs?: number
  fadeOutMs?: number
  muted?: boolean
  automation?: AiTimelineGainPoint[]
}

export interface AiTimelineMasterPatch {
  masterGainDb?: number
  loudnessNorm?: boolean
  laneMuted?: Partial<Record<AiTimelineLane, boolean>>
}


export type AiReviewKind = 'generate' | 'edit'

export type AiReviewSeverity = 'blocking' | 'important' | 'suggestion'
export type AiReviewStatus = 'open' | 'waived' | 'fixed'

export interface AiReviewFinding {
  key: string
  severity: AiReviewSeverity
  code: string
  check: string
  shotId: number | null
  title: string
  evidence: string
  suggestion: string
  confidence: number
  source: 'rule' | 'qc' | 'vision'
}

export interface AiReviewDecision {
  findingKey: string
  status: AiReviewStatus
  reason: string
  updatedAt: string
}

export interface AiReviewCoverage {
  outlineId: number
  resultId: number | null
  fingerprint?: string | null
}

export interface AiReviewRun {
  id: number
  projectId: number
  sessionId: string | null
  sessionTitle: string | null
  kind: AiReviewKind
  editVersion: number
  stale: boolean
  model: string | null
  createdAt: string
  findings: AiReviewFinding[]
  decisions: AiReviewDecision[]
  warnings: string[]
  coverage: AiReviewCoverage[]
  summary: { blocking: number; important: number; suggestion: number; openBlocking: number }
}

export type AiReviewScope = 'targeted' | 'full'

export interface AiPromptHistoryEntry {
  id: number
  outlineId: number
  positivePrompt: string
  createdAt: string
}

export interface AiArchiveBeatUnit {
  id: string
  line: number | null
  level: string
  text: string
  shots: string[]
  note: string
  evidence: string
}

export interface AiProjectArchive {
  projectId: number
  sourceScript: { text: string; chars: number; updatedAt: string | null }
  beats: { revision: number; updatedAt: string; units: AiArchiveBeatUnit[] } | null
  reviewRuns: AiReviewRun[]
}

export type SoundKind = 'music' | 'ambience' | 'sfx' | 'voice'

export interface SoundAsset {
  id: number
  name: string
  kind: SoundKind
  relPath: string
  url: string | null
  durationMs: number
  bytes: number
  license: string
  tags: string[]
  loop: boolean
  createdAt: string
  updatedAt: string
}

export interface SoundAssetPatch {
  name?: string
  kind?: SoundKind
  license?: string
  tags?: string[]
  loop?: boolean
}

export interface SoundImportResult {
  added: SoundAsset[]
  skipped: number
}

export interface AiSeriesEpisode {
  projectId: number
  name: string
  episodeNo: number | null
  shots: number
  videoShots: number
  blocking: number
  editVersion: number
  renders: number
  coverUrl: string | null
}

export function normalizeSeriesVisualText(input: unknown): string {
  if (typeof input === 'string') return input.trim().slice(0, 600)
  if (!input || typeof input !== 'object') return ''
  const source = input as Record<string, unknown>
  const fields: [string, string][] = [
    ['风格', 'style'],
    ['色调', 'palette'],
    ['主光', 'keyLight'],
    ['补光', 'fill'],
    ['实用光源', 'practicals'],
    ['色温', 'colorTemp'],
    ['对比', 'contrast'],
    ['调色', 'grade']
  ]
  return fields
    .map(([label, key]) => {
      const value = String(source[key] ?? '').trim()
      return value ? `${label} ${value}` : ''
    })
    .filter(Boolean)
    .join('；')
    .slice(0, 600)
}

export interface AiSeriesCast {
  id: string
  name: string
  kind: 'role' | 'prop'
  description: string | null
  voiceSpec: AiCastVoice | null
  voiceRel: string | null
  voiceUrl: string | null
  voiceOwned: boolean
  refs: AiCastRef[]
  episodes: number
  avatarUrl: string | null
}

export interface AiSeriesSummary {
  id: number
  name: string
  note: string
  worldview: string
  visual: string
  createdAt: string
  updatedAt: string
  episodes: AiSeriesEpisode[]
  cast: AiSeriesCast[]
}

export function normalizeShotRefs(
  text: string,
  refs: unknown,
  cast: { id: string; name?: string | null; kind?: string }[] = [],
  options: { autoBindCharacters?: boolean } = {}
): AiOutlineRef[] {
  const prompt = String(text || '')
  const entries = (Array.isArray(refs) ? refs : []).filter((ref: any) => ref && typeof ref === 'object' && ref.id)
  const roleById = new Map((Array.isArray(cast) ? cast : []).map(role => [String(role.id), role]))
  const labelOf = (ref: any) => String(ref.label || roleById.get(String(ref.id))?.name || ref.id || '').trim()
  const explicitAnchored = entries.length > 0 && entries.every((ref: any) => Number.isFinite(Number(ref.offset)))
  const anchors: { kind: string; id: string; label: string; offset: number; extra?: Record<string, unknown> }[] = []
  const loose: AiOutlineRef[] = []
  const candidates: { kind: string; id: string; label: string; extra?: Record<string, unknown> }[] = []
  const boundIds = new Set<string>()
  const pushAnchor = (ref: any, label: string, offset: number) => {
    const extra = ref.view ? { view: ref.view } : {}
    anchors.push({ kind: String(ref.kind || 'cast'), id: String(ref.id), label, offset, extra })
  }
  for (const raw of entries) {
    const kind = String(raw.kind || 'cast')
    const id = String(raw.id)
    const label = labelOf(raw)
    const offset = Number(raw.offset)
    const validAnchor = Number.isInteger(offset) && offset >= 0 && label && prompt.slice(offset, offset + label.length) === label
    if (validAnchor) {
      pushAnchor({ ...raw, kind, id }, label, offset)
      boundIds.add(id)
      continue
    }
    if (kind === 'cast') {
      candidates.push({ kind, id, label, extra: raw.view ? { view: raw.view } : undefined })
      boundIds.add(id)
      continue
    }
    const next: AiOutlineRef = { kind: kind as AiOutlineRef['kind'], id, label }
    if (Number.isInteger(offset) && offset >= 0) next.offset = offset
    if (raw.view) (next as any).view = raw.view
    loose.push(next)
  }
  if (options.autoBindCharacters && !explicitAnchored) {
    for (const role of Array.isArray(cast) ? cast : []) {
      const id = String(role.id || '')
      const name = String(role.name || '').trim()
      if (!id || !name || boundIds.has(id) || !prompt.includes(name)) continue
      boundIds.add(id)
      candidates.push({ kind: 'cast', id, label: name })
    }
  }
  const matches: { kind: string; id: string; label: string; offset: number; extra?: Record<string, unknown> }[] = []
  for (const candidate of candidates) {
    if (!candidate.label) continue
    let from = 0
    while (from <= prompt.length - candidate.label.length) {
      const at = prompt.indexOf(candidate.label, from)
      if (at < 0) break
      matches.push({ ...candidate, offset: at })
      from = at + candidate.label.length
    }
  }
  matches.sort((a, b) => a.offset - b.offset || b.label.length - a.label.length)
  let cursor = -1
  const seen = new Set(anchors.map(item => `${item.kind}:${item.id}:${item.offset}`))
  for (const match of matches) {
    if (match.offset < cursor) continue
    const key = `${match.kind}:${match.id}:${match.offset}`
    if (seen.has(key)) continue
    seen.add(key)
    anchors.push(match)
    cursor = match.offset + match.label.length
  }
  if (candidates.length && !matches.length) {
    for (const candidate of candidates) {
      if (!candidate.label) {
        const next: AiOutlineRef = { kind: candidate.kind as AiOutlineRef['kind'], id: candidate.id, label: candidate.id }
        if (candidate.extra) Object.assign(next, candidate.extra)
        loose.push(next)
      }
    }
  }
  anchors.sort((a, b) => a.offset - b.offset || b.label.length - a.label.length)
  const result: AiOutlineRef[] = anchors.map(item => {
    const next: AiOutlineRef = { kind: item.kind as AiOutlineRef['kind'], id: item.id, label: item.label, offset: item.offset }
    if (item.extra) Object.assign(next, item.extra)
    return next
  })
  const looseSeen = new Set<string>()
  for (const item of loose) {
    const key = `${item.kind}:${item.id}:${item.label}`
    if (looseSeen.has(key)) continue
    looseSeen.add(key)
    result.push(item)
  }
  return result
}
