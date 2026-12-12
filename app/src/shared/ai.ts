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

export const DEFAULT_AI_PROJECT_TYPE: AiProjectType = 'short-drama'

export function aiPlatformInfo(key: string | null | undefined): AiPlatformInfo {
  return AI_PLATFORMS.find(item => item.key === key) || AI_PLATFORMS[0]
}

export function composeProjectScript(bundle: any): string {
  const cast = new Map<string, any>((bundle?.cast || []).map((role: any) => [role.id, role]))
  const shots = new Map<number, any>((bundle?.shots || []).map((shot: any) => [shot.outlineId, shot]))
  const nodes: any[] = bundle?.nodes || []
  const children = (parentId: number, kind: string) => nodes.filter(node => node.parentId === parentId && node.kind === kind).sort((a, b) => a.sort - b.sort)
  const token = (kind: string, id: string | number) => `[${kind}:${id}]`
  const lines: string[] = [`# ${bundle?.project?.name || '未命名项目'}`]
  if (bundle?.project?.note) lines.push('', String(bundle.project.note))
  const groups: [string, string][] = [['人物', 'role'], ['道具', 'prop'], ['场景', 'scene']]
  const castRows = groups.filter(([, kind]) => (bundle?.cast || []).some((role: any) => role.kind === kind))
  if (castRows.length) {
    lines.push('', '## 角色')
    for (const [label, kind] of castRows) {
      lines.push('', `### ${label}`)
      for (const role of (bundle?.cast || []).filter((item: any) => item.kind === kind)) {
        lines.push(`- ${role.name || role.id} ${token('cast', role.id)}：${role.description || ''}`.trimEnd())
      }
    }
  }
  for (const episode of nodes.filter(node => node.kind === 'episode').sort((a, b) => a.sort - b.sort)) {
    lines.push('', `## ${episode.title}`)
    for (const scene of children(episode.id, 'scene')) {
      lines.push('', `### ${scene.title}`)
      if (scene.synopsis) lines.push('', String(scene.synopsis))
      for (const node of children(scene.id, 'shot')) {
        const shot = shots.get(node.id)
        if (!shot) continue
        const seconds = Math.max(1, Math.round(Number(shot.durationMs || 0) / 1000))
        lines.push('', `#### ${shot.title || node.title} · ${seconds}s ${token('shot', shot.outlineId)}`)
        if (shot.positivePrompt) lines.push('', String(shot.positivePrompt))
        const dialogue = Array.isArray(shot.dialogueLines) ? shot.dialogueLines : (Array.isArray(shot.dialogue) ? shot.dialogue : [])
        if (dialogue.length) {
          lines.push('', '对白：')
          for (const line of dialogue) {
            const name = cast.get(String(line.castId || ''))?.name || line.castId || '画外'
            lines.push(`- ${name} ${token('cast', line.castId)}：${line.text || ''}`)
          }
        }
        const direction = shot.direction || {}
        const staging = [direction.shotSize, direction.camera, direction.movement].filter(Boolean)
        if (staging.length) lines.push('', `调度：${staging.join('，')}`)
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

export interface AiProjectSummary {
  id: number
  name: string
  projectType: AiProjectType
  targetModel: AiTargetModel
  aspectRatio: string | null
  resolution: string | null
  note: string | null
  script?: string | null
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

export interface AiCastVoice {
  url: string | null
  relPath: string
  durationMs: number | null
  source: string
}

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

export interface AiCastRole {
  id: string
  name: string
  description: string | null
  assetIds: number[]
  kind?: AiCastKind | null
  sceneNodeId?: number | null
  voiceSpec?: string | null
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

export interface AiShotLighting {
  keyLight?: string | null
  timeOfDay?: string | null
  change?: string | null
}

export interface AiShotTransition {
  in?: string | null
  out?: string | null
  type?: string | null
  durationMs?: number | null
}

export interface AiShotAction {
  castId: string
  action: string
}

export interface AiShotDirection {
  shotSize?: string | null
  camera?: string | null
  movement?: string | null
  facing?: string | null
  eyeline?: string | null
  blocking?: string | null
  interaction?: string | null
  lighting?: AiShotLighting | null
  transition?: AiShotTransition | null
  actions?: AiShotAction[]
  notes?: string | null
}

export function composeShotScript(
  direction: AiShotDirection | null | undefined,
  dialogue: AiShotDialogueLine[] | null | undefined,
  names: Record<string, string> = {}
): string {
  const dir = direction || {}
  const parts: string[] = []
  const framing = [dir.shotSize, dir.camera, dir.movement].filter(Boolean).join('，')
  if (framing) parts.push(framing)
  const blocking = [
    dir.blocking ? `站位 ${dir.blocking}` : '',
    dir.facing ? `朝向 ${dir.facing}` : '',
    dir.eyeline ? `视线 ${dir.eyeline}` : '',
    dir.interaction ? `互动 ${dir.interaction}` : ''
  ].filter(Boolean)
  if (blocking.length) parts.push(`调度：${blocking.join('；')}`)
  const lighting = dir.lighting || {}
  const lightText = [lighting.keyLight, lighting.timeOfDay, lighting.change].filter(Boolean).join('，')
  if (lightText) parts.push(`光线：${lightText}`)
  const transition = dir.transition || {}
  const edges: string[] = []
  if (transition.in) edges.push(`入 ${transition.in}${transition.durationMs ? ` ${transition.durationMs}ms` : ''}`)
  if (transition.type) edges.push(`类型 ${transition.type}`)
  if (transition.out) edges.push(`出 ${transition.out}`)
  if (edges.length) parts.push(`转场：${edges.join('；')}`)
  const actions = (dir.actions || [])
    .filter(item => item && item.action)
    .map(item => `${names[item.castId] || item.castId}：${item.action}`)
  if (actions.length) parts.push(`动作：${actions.join('；')}`)
  for (const line of dialogue || []) {
    const text = String(line.text || '').trim()
    if (!text) continue
    const speaker = names[line.castId] || line.speaker || line.castId
    parts.push(`${speaker}：${text}`)
  }
  if (dir.notes) parts.push(`备注：${dir.notes}`)
  return parts.join('\n')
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

export interface AiOutlineNode {
  id: number
  projectId: number
  parentId: number | null
  kind: AiOutlineKind
  sort: number
  title: string
  synopsis: string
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
  title: string
  durationMs: number
  firstRel: string | null
  firstUrl: string | null
  lastRel: string | null
  lastUrl: string | null
  keyframes: AiKeyframe[]
  positivePrompt: string
  negativePrompt: string
  audioNote: string
  dialogueLines: AiShotDialogueLine[]
  direction: AiShotDirection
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
  sourceAssetId?: number | null
  sourceKind?: AiOutlineSourceKind
  refs?: AiOutlineRef[]
}

export interface AiOutlineShotPatch {
  title?: string | null
  durationMs?: number
  firstRel?: string | null
  lastRel?: string | null
  keyframes?: { rel: string; tsMs: number | null }[]
  positivePrompt?: string | null
  negativePrompt?: string | null
  audioNote?: string | null
  dialogue?: AiShotDialogueLine[]
  direction?: AiShotDirection
  composeScript?: boolean
  refs?: AiOutlineRef[]
  locked?: boolean
}

export interface AiOutlineApplyInput {
  nodes?: AiOutlineNodeInput[]
  removeNodeIds?: number[]
}

export interface AiProjectCastInput {
  castId: string
  name: string
  description?: string | null
  kind?: 'role' | 'prop' | 'scene'
  voiceSpec?: string | null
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
}

export interface AiProjectPatch {
  name?: string
  projectType?: AiProjectType
  targetModel?: AiTargetModel
  aspectRatio?: string | null
  resolution?: string | null
  note?: string | null
}
