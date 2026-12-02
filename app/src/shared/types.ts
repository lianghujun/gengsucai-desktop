export type Kind = 'image' | 'video' | 'text'
export type TypeTab = '全部' | '视频' | '图片' | '文字'
export type SortKey = 'default' | 'era_detail' | 'headcount'
export type ThemeMode = 'light' | 'dark' | 'auto'
export type CloseMode = 'ask' | 'hide' | 'quit'
export type QualityTier = 'fast' | 'standard' | 'fine' | 'ultra'

export const DEFAULT_REQUIRED_GROUPS = [
  'scene_space', 'scene_place', 'subject', 'action', 'emotion', 'camera_azimuth', 'camera_height',
  'camera_size', 'camera_motion', 'style', 'color_hue', 'color_tone', 'light_source', 'light_direction',
  'composition', 'era_scale', 'region', 'urban_rural', 'headcount', 'time_of_day', 'weather',
  'narrative', 'theme', 'authenticity'
]

export const DEFAULT_TAG_THRESHOLD = 0.6

export interface NotificationPrefs {
  background: boolean
  sound: boolean
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = { background: true, sound: false }

export interface PromptExtras {
  frame: string
  text: string
  summary: string
  script: string
}

export const DEFAULT_PROMPT_EXTRAS: PromptExtras = { frame: '', text: '', summary: '', script: '' }

export type GenerationSlot = 'head' | 'front' | 'back' | 'side'

export interface GenerationPromptPair {
  positive: string
  negative: string
}

export type GenerationPrompts = Record<GenerationSlot, GenerationPromptPair>
export type LegacyGenerationPrompts = Record<GenerationSlot, string>

export const QUALITY_TIERS: QualityTier[] = ['fast', 'standard', 'fine', 'ultra']

export const VISION_TIER_LABELS: Record<QualityTier, string> = {
  fast: 'Qwen3-VL-2B',
  standard: 'Qwen3-VL-4B',
  fine: 'Qwen3-VL-8B',
  ultra: 'Qwen3-VL-30B-A3B'
}

export const ASR_TIER_LABELS: Record<QualityTier, string> = {
  fast: 'whisper base',
  standard: 'whisper small',
  fine: 'whisper medium',
  ultra: 'whisper large-v3'
}

export const DEFAULT_GENERATION_PROMPTS: GenerationPrompts = {
  head: {
    positive: '以图1为参考，画同一个主体。同一主体，同一外观。紧凑的头部特写：头部占据画面大部分，从头顶到下巴下方，正对镜头；保持头部造型、配色与覆盖物一致。画面只有一个主体，背景干净单一、便于抠图。',
    negative: '手持物、抓握动作、道具、配件、麦克风、包、伞；场景、杂乱背景、文字、水印；多余人物、重复头部、裁掉头顶、歪头、侧脸、改变外貌或配色。'
  },
  front: {
    positive: '以图1为参考，画同一个主体。全身正面视图：主体正对镜头，完整入画；保持主体体型、配色、服装或覆盖物一致，未画到的部位使用简洁统一的补全；肢体自然垂放。画面只有一个主体，背景干净单一、便于抠图。',
    negative: '手持物、抓握动作、道具、配件、麦克风、包、伞；场景、杂乱背景、文字、水印；多余人物、裁切身体、缺肢、重复主体、改变外貌或配色。'
  },
  back: {
    positive: '以图1为参考，画同一个主体。将图1中的同一个主体整个身体转过 180 度，完全背对镜头。头部、躯干和双腿一起转过去，后脑勺、颈部背面、背部、衣服或覆盖物背面、臀部和脚后跟朝向镜头；头和身体方向一致，只展示背面；保持主体体型、配色、服装或覆盖物一致；肢体自然垂放。画面只有一个主体，背景干净单一、便于抠图。',
    negative: '脸、胸口、衣服前襟、前面的扣子、衣领开口；身体仍朝前、头身方向不一致；手持物、抓握动作、道具、配件；场景、杂乱背景、文字、水印；多余人物、重复主体、改变外貌或配色。'
  },
  side: {
    positive: '以图1为参考，画同一个主体。将图1中的同一个主体完全转向画面一侧，呈现 90 度正侧面；正面特征朝向那一侧，只能看见一侧，近侧遮住远侧；保持主体体型、配色、服装或覆盖物一致；肢体自然垂放。画面只有一个主体，背景干净单一、便于抠图。',
    negative: '正脸、双脸、回头、身体仍朝前；手持物、抓握动作、道具、配件；场景、杂乱背景、文字、水印；多余人物、重复主体、改变外貌或配色。'
  }
}

export const PREVIOUS4_GENERATION_PROMPTS: LegacyGenerationPrompts = {
  head: '同一主体，同一外观。紧凑的头部特写：头部占据画面大部分，从头顶到下巴下方，正对镜头；保持头部造型、配色与覆盖物一致。纯净浅色背景，柔和均匀布光，清晰对焦。',
  front: '全身正面视图：主体正对镜头，完整入画。',
  back: '将图1中的同一个主体整个身体转过 180 度，完全背对镜头。头部、躯干和双腿一起转过去，后脑勺、颈部背面、背部、衣服或覆盖物背面、臀部和脚后跟朝向镜头。头和身体方向一致，只展示背面。',
  side: '将图1中的同一个主体完全转向画面一侧，呈现 90 度正侧面。正面特征朝向那一侧，只能看见一侧，近侧遮住远侧。'
}

const PREVIOUS_SPLIT_GENERATION_PROMPTS: LegacyGenerationPrompts = {
  head: '以图1为参考，画同一个主体。同一主体，同一外观。紧凑的头部特写：头部占据画面大部分，从头顶到下巴下方，正对镜头；保持头部造型、配色与覆盖物一致。不要画出图1中的手持物、道具和配件（如麦克风、包、伞），肢体自然垂放。画面只有一个主体，背景干净单一、便于抠图，无场景、无其他主体、无文字、无水印。',
  front: '以图1为参考，画同一个主体。全身正面视图：主体正对镜头，完整入画；保持主体体型、配色、服装或覆盖物一致，未画到的部位使用简洁统一的补全。不要画出图1中的手持物、道具和配件（如麦克风、包、伞），肢体自然垂放。画面只有一个主体，背景干净单一、便于抠图，无场景、无其他主体、无文字、无水印。',
  back: '以图1为参考，画同一个主体。将图1中的同一个主体整个身体转过 180 度，完全背对镜头。头部、躯干和双腿一起转过去，后脑勺、颈部背面、背部、衣服或覆盖物背面、臀部和脚后跟朝向镜头；头和身体方向一致，只展示背面。保持主体体型、配色、服装或覆盖物一致。不要画出图1中的手持物、道具和配件（如麦克风、包、伞），肢体自然垂放。画面只有一个主体，背景干净单一、便于抠图，无场景、无其他主体、无文字、无水印。',
  side: '以图1为参考，画同一个主体。将图1中的同一个主体完全转向画面一侧，呈现 90 度正侧面；正面特征朝向那一侧，只能看见一侧，近侧遮住远侧。保持主体体型、配色、服装或覆盖物一致。不要画出图1中的手持物、道具和配件（如麦克风、包、伞），肢体自然垂放。画面只有一个主体，背景干净单一、便于抠图，无场景、无其他主体、无文字、无水印。'
}

export const OLD_GENERATION_PROMPTS: LegacyGenerationPrompts[] = [
  PREVIOUS_SPLIT_GENERATION_PROMPTS,
  PREVIOUS4_GENERATION_PROMPTS,
  {
    head: '头部特写：画面只包含头部、颈部与肩部，正对镜头，头顶到五官完整；画面下缘停在肩线，其余为干净背景。',
    front: '全身正面视图：主体正对镜头，完整入画。',
    back: '把图1中的主体整体旋转 180 度，完全背对镜头：画面只看到主体的后脑勺或顶部背面、背部、覆盖物背面、腿后侧和脚跟。',
    side: '把图1中的主体整体旋转 90 度，呈正侧面：画面只看到主体一侧的面部或头部轮廓、一侧肩背、一侧身体和腿，另一侧被挡住。'
  },
  {
    head: '头部特写：画面只保留头部、颈部与肩部，正对镜头，完整露出头顶与五官；不出现躯干、手臂、腿或脚，下半部分不要生成身体。',
    front: '全身正面视图：主体正对镜头，完整入画。',
    back: '把主体整体转向背面：头、躯干和双腿一起转过去，完全背对镜头；只看到背面与衣服后片，不要露出正面，也不要出现正面的领口、前襟或胸口图案。',
    side: '把主体整体转向画面一侧 90 度：呈现正侧面，正面朝向那一侧，另一侧被遮住；不要露出完整正面。'
  },
  {
    head: '头部特写，只保留头部与颈部，正对镜头，完整露出头顶与五官；不要出现全身、腿或脚。',
    front: '全身正面视图：主体正对镜头，完整入画。',
    back: '把主体整体转向背面：头、躯干和双腿一起转过去，完全背对镜头；只看到背面，不要露出正面。',
    side: '把主体整体转向画面一侧 90 度：呈现正侧面，正面朝向那一侧，另一侧被遮住；不要露出完整正面。'
  },
  {
    head: '头部特写，只保留头部与颈部，正对镜头，完整露出头顶与五官；不要出现全身、腿或脚。',
    front: '全身正面视图，主体正对镜头，完整入画。',
    back: '全身背面视图，主体背对镜头，完整入画。',
    side: '全身侧面视图，主体侧对镜头，完整入画。'
  }
]

export interface AnalysisOptions {
  maxShots: number
  sceneThreshold: number
  minShotMs: number
  longShotMs: number
  splitChunkMs: number
  fallbackMs: number
  frameWidth: number
}

export const DEFAULT_ANALYSIS_OPTIONS: AnalysisOptions = {
  maxShots: 400,
  sceneThreshold: 0.3,
  minShotMs: 500,
  longShotMs: 12000,
  splitChunkMs: 8000,
  fallbackMs: 6000,
  frameWidth: 768
}

export interface InferenceOptions {
  autoMemory: boolean
  gpuLayers: number
  contextSize: number
  kvType: 'f16' | 'q8_0'
  kvOffload: boolean
  useMmap: boolean
}

export const DEFAULT_INFERENCE_OPTIONS: InferenceOptions = {
  autoMemory: true,
  gpuLayers: 99,
  contextSize: 8192,
  kvType: 'f16',
  kvOffload: true,
  useMmap: true
}

export interface FilterOption {
  key: string
  name: string
  values: string[]
  kind: 'tag' | 'field'
}

export interface TagRef {
  group: string
  name: string
  source?: 'manual' | 'ai'
}

export interface AssetItem {
  id: number
  kind: Kind
  name: string
  title: string | null
  note: string | null
  url: string | null
  thumbUrl: string | null
  resolution: string | null
  fps: number | null
  bytes: number | null
  durationMs: number | null
  tags: TagRef[]
  analysisStatus?: AnalysisStatus | null
}

export type AnalysisStatus = 'pending' | 'running' | 'done' | 'failed' | 'partial'

export interface AssetDetail extends AssetItem {
  relPath: string
  container: string | null
  codec: string | null
  aspectRatio: string | null
  colorSpace: string | null
  bitrateKbps: number | null
  audio: string | null
  importedAt: string
  text: string | null
  source: string | null
  tc: string | null
  aiSummary: string | null
  aiSummaryLocked: boolean
  lockStructure: boolean
  lockMetadata: boolean
  lockAudio: boolean
  shotCount: number
}

export interface QueryReq {
  type: TypeTab
  filters: { key: string; value: string }[]
  keyword?: string
  sort: SortKey
  page: number
  pageSize: number
}

export interface QueryRes {
  total: number
  items: AssetItem[]
}

export interface SettingsState {
  themeMode: ThemeMode
  closeMode: CloseMode
  lastLibrary: string | null
  ffmpegDir: string | null
  engineDir: string | null
  modelDir: string | null
  extraDirs: string[]
  serviceUrl: string | null
  ffmpegPath: string | null
  llamaPath: string | null
  modelPath: string | null
  mmprojPath: string | null
  whisperPath: string | null
  asrModelPath: string | null
  comfyDir: string | null
  comfyPython: string | null
  comfyPort: number
  comfyAutoStart: boolean
  comfyAutoDetect: boolean
  comfyIdleMinutes: number
  autoAnalyze: boolean
  quality: QualityTier
  individualQuality: QualityTier
  asrTier: QualityTier
  qwenModelDir: string | null
  bgModel: string | null
  tierSources: Record<string, string>
  requiredGroups: string[]
  tagThreshold: number
  filterOrder: string[]
  analysisOptions: AnalysisOptions
  inference: InferenceOptions
  promptExtras: PromptExtras
  generationPrompts: GenerationPrompts
  notifications: NotificationPrefs
}

export interface BootstrapState {
  settings: SettingsState
  theme: 'light' | 'dark'
  library: LibraryInfo | null
  filters: FilterOption[]
  groups: FilterOption[]
}

export interface LibraryInfo {
  path: string
  name: string
  count: number
}

export interface ImportResult {
  imported: number
  duplicated: number
  failed: { file: string; reason: string }[]
  ids: number[]
}

export type ComponentKind = 'ffmpeg' | 'llama' | 'model' | 'whisper' | 'asr' | 'service'

export interface DetectedComponent {
  id: string
  kind: ComponentKind
  label: string
  path: string | null
  version: string | null
  source: 'system' | 'managed' | 'custom' | 'external'
  sizeBytes: number | null
  valid: boolean
  issues: string[]
  detail: Record<string, string | number | null>
}

export interface TierStatus {
  tier: QualityTier
  model: string | null
  path: string | null
  installed: boolean
}

export interface TierSelection {
  selected: QualityTier
  effective: string | null
  fallback: boolean
  tiers: TierStatus[]
  path: string | null
  mmprojPath: string | null
}

export interface ComponentsReport {
  ffmpeg: DetectedComponent[]
  llama: DetectedComponent[]
  models: DetectedComponent[]
  whisper: DetectedComponent[]
  asrModels: DetectedComponent[]
  services: DetectedComponent[]
  tiers: { vision: TierSelection; individual: TierSelection; asr: TierSelection }
  active: {
    ffmpeg: string | null
    ffprobe: string | null
    llama: string | null
    model: string | null
    mmproj: string | null
    whisper: string | null
    asrModel: string | null
    serviceUrl: string | null
  }
  scannedAt: string
}

export type DownloadStatus = 'idle' | 'queued' | 'downloading' | 'verifying' | 'installing' | 'done' | 'error'

export interface DownloadState {
  id: string
  label: string
  status: DownloadStatus
  received: number
  total: number
  speed: number
  error: string | null
  dest: string | null
}

export interface ShotTech {
  width: number | null
  height: number | null
  fps: number | null
  codec: string | null
  bitrateKbps: number | null
}

export interface ShotRow {
  id: number
  idx: number
  startMs: number
  endMs: number
  frameRel: string | null
  frameUrl: string | null
  tech: ShotTech
  semantic: Record<string, string[]>
  description: string | null
  characters: string[]
  confidence: number | null
  lockedFields: string[]
}

export type RunStatus = 'pending' | 'running' | 'done' | 'failed' | 'partial'

export interface AnalysisRunInfo {
  id: number
  assetId: number
  status: RunStatus
  stage: string | null
  engine: string | null
  engineVersion: string | null
  model: string | null
  quant: string | null
  quality: QualityTier | null
  schemaVer: number
  promptVer: number
  progress: number
  startedAt: string | null
  finishedAt: string | null
  error: string | null
}

export interface SceneRow {
  id: number
  idx: number
  startMs: number
  endMs: number
  location: string | null
  timeOfDay: string | null
  summary: string | null
  characters: string[]
  confidence: number | null
}

export type SpokenKind = 'dialogue' | 'narration'

export interface CastRole {
  id: string
  name: string
  description: string | null
}

export interface TranscriptSegment {
  id: number
  startMs: number
  endMs: number
  speaker: string | null
  text: string
  kind: SpokenKind | null
  confidence: number | null
}

export interface AudioEvent {
  id: number
  startMs: number
  endMs: number
  kind: 'speech' | 'music' | 'ambient' | 'silence'
  label: string | null
  confidence: number | null
}

export interface AnalysisBundle {
  assetId: number
  kind: Kind
  run: AnalysisRunInfo | null
  shots: ShotRow[]
  scenes: SceneRow[]
  transcript: TranscriptSegment[]
  audio: AudioEvent[]
  cast: CastRole[]
  aiSummary: string | null
  aiSummaryLocked: boolean
}

export interface AnalysisEvent {
  assetId: number
  status: RunStatus
  stage: string | null
  progress: number
  error: string | null
}
export type IndividualEntityType = 'person' | 'animal' | 'virtual' | 'mascot' | 'other'
export type IndividualViewKind = 'head' | 'front' | 'back' | 'side'
export type IndividualStatus = 'missing' | 'draft' | 'locked'

export interface IndividualView {
  kind: IndividualViewKind
  url: string | null
  relPath: string
  source: 'manual' | 'generated'
  width: number | null
  height: number | null
  bytes: number | null
  locked: boolean
  version: number
  generation?: Record<string, unknown> | null
}

export interface IndividualTrait {
  key: string
  value: string
}

export interface IndividualRef {
  id: number
  url: string | null
  relPath: string
  sourceName: string | null
  primary: boolean
}

export interface IndividualRecord {
  id: number
  uuid: string
  name: string
  alias: string
  entityType: IndividualEntityType
  description: string
  traits: IndividualTrait[]
  rights: string
  views: IndividualView[]
  refs: IndividualRef[]
  status: IndividualStatus
  createdAt: string
  updatedAt: string
}

export interface IndividualInput {
  name: string
  alias: string
  entityType: IndividualEntityType
  description: string
  traits: IndividualTrait[]
  rights?: string
}
