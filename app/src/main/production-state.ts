import fs from 'node:fs'
import path from 'node:path'
import type { LibraryDB } from './db'
import type { AiEditRenderFreshness, AiReviewFinding, AiReviewRun, RenderSettings, SubtitleStyle } from '../shared/ai'
import { castRefRel, isGroupCastRole, shotDisplayNumbers, type AiOutlineBundle, type AiOutlineShot, type AiSceneState } from '../shared/ai'
import { shotReferenceRoleIds } from '../shared/prompt/references.mjs'
import { promptHashOf, readStoryboardState, shotChainMap, shotContentFingerprint, shotReviewFingerprint, shotUpstreamSignature } from './storyboard'
import { buildDialogueTimeline, type DialogueTimeline } from './dialogue-timeline'
import { getTasks } from './tasks'
import type { TaskWorkspaceManager } from './task-workspace'

export type ShotProductionStage = 'prompt' | 'assets' | 'waiting' | 'generate' | 'select' | 'review' | 'ready'

export interface ProductionBlocker {
  code: string
  message: string
  tool: string | null
  shotId?: number | null
}

export interface ProductionNextAction {
  tool: string
  action: string
  detail: string
  shotId?: number | null
}

export interface ProductionFindingView {
  key: string
  severity: AiReviewFinding['severity']
  code: string
  source: AiReviewFinding['source']
  title: string
  evidence: string
  suggestion: string
}

export interface ShotReviewState {
  status: 'none' | 'pending' | 'passed' | 'recheck' | 'rejected'
  runId: number | null
  resultId: number | null
  blocking: number
  important: number
  findings: ProductionFindingView[]
}

export interface ShotContractView {
  promptChars: number
  promptState: string
  negativePrompt: string
  audioNote: string
  beforeState: string
  afterState: string
  must: string[]
  forbid: string[]
  sceneState: AiSceneState | null
  continuity: 'chain' | 'match' | 'cut'
  dependsOn: number[]
  durationMs: number
  dialogue: { id: string; castId: string; speaker: string; text: string; startMs: number | null; overlap: boolean }[]
  dialogueTiming: DialogueTimeline
  sceneRole: { id: string; name: string; hasRef: boolean } | null
  characters: { id: string; name: string; hasRef: boolean; hasVoice: boolean; group: boolean }[]
  missingRefs: string[]
  missingVoices: string[]
}

export interface ShotProductionState {
  outlineId: number
  label: string
  sceneId: number | null
  sceneTitle: string
  stage: ShotProductionStage
  contract: ShotContractView
  dependsOn: number[]
  blockers: ProductionBlocker[]
  next: ProductionNextAction | null
  result: {
    adoptedResultId: number | null
    videoCount: number
    pendingCount: number
    fileExists: boolean
    activeTasks: { id: number; label: string; status: string; detail: string; jobRef: string | null }[]
  }
  review: ShotReviewState
}

export interface ProductionNextGroup {
  tool: string
  action: string
  detail: string
  shotIds: number[]
  count: number
}

export interface ProductionSceneState {
  sceneId: number | null
  title: string
  environment: string | null
  sceneState: AiSceneState | null
  shotIds: number[]
  total: number
  ready: number
  stage: ShotProductionStage
  readyToGenerate: number[]
  nextShotId: number | null
  nextTool: string | null
}

export interface ProductionRenderView {
  relPath: string
  createdAt: string
  durationMs: number
  editVersion: number
  stale: boolean
  reasons: string[]
}

export interface ProductionRenderState {
  final: ProductionRenderView | null
  preview: ProductionRenderView | null
}

export interface ProductionRiskGroup {
  kind: 'generate' | 'edit'
  code: string
  source: AiReviewFinding['source']
  severity: AiReviewFinding['severity']
  title: string
  suggestion: string
  runId: number
  shotIds: number[]
  findingKeys: string[]
  count: number
}

export interface ProductionDeliveryState {
  ready: boolean
  finalRelPath: string | null
  editReviewRunId: number | null
  blocking: number
  important: number
}

export interface ProductionState {
  stage: 'plan' | 'prompt' | 'assets' | 'waiting' | 'generate' | 'select' | 'review' | 'edit' | 'done'
  counts: Record<ShotProductionStage, number>
  readyToGenerate: number[]
  activeVideoTaskCount: number
  nextActions: ProductionNextGroup[]
  scenes: ProductionSceneState[]
  render: ProductionRenderState
  delivery: ProductionDeliveryState
  softRisks: ProductionRiskGroup[]
  shots: ShotProductionState[]
}

function renderView(freshness: AiEditRenderFreshness | null): ProductionRenderView | null {
  if (!freshness) return null
  const { record } = freshness
  return {
    relPath: record.relPath,
    createdAt: record.createdAt,
    durationMs: record.durationMs,
    editVersion: record.editVersion,
    stale: freshness.stale,
    reasons: freshness.reasons
  }
}

function refUsable(root: string, ref: unknown): boolean {
  if (ref && typeof ref === 'object' && (ref as any).sheet === true) return false
  const rel = castRefRel(ref as any)
  if (!rel) return false
  const abs = path.join(root, rel)
  return fs.existsSync(abs) && fs.statSync(abs).isFile()
}

function roleHasUsableRef(root: string, role: any): boolean {
  return (Array.isArray(role?.refs) ? role.refs : []).some((ref: unknown) => refUsable(root, ref))
}

function roleHasUsableVoice(root: string, role: any): boolean {
  if (!role?.voiceRel) return false
  const abs = path.join(root, String(role.voiceRel))
  return fs.existsSync(abs) && fs.statSync(abs).isFile()
}

function sceneRolesFor(bundle: AiOutlineBundle, shot: AiOutlineShot): any[] {
  const roles: any[] = []
  const node = bundle.nodes.find(item => Number(item.id) === Number(shot.outlineId))
  const sceneRole = node?.parentId == null
    ? null
    : bundle.cast.find(role => role.kind === 'scene' && Number(role.sceneNodeId) === Number(node.parentId))
  if (sceneRole) roles.push(sceneRole)
  for (const ref of Array.isArray(shot.refs) ? shot.refs : []) {
    if (ref?.kind !== 'cast' || !ref.id) continue
    const role = bundle.cast.find(item => String(item.id) === String(ref.id))
    if (role?.kind === 'scene' && !roles.some(item => String(item.id) === String(role.id))) roles.push(role)
  }
  return roles
}

function charactersFor(bundle: AiOutlineBundle, shot: AiOutlineShot): any[] {
  return shotReferenceRoleIds(bundle.cast, shot)
    .map(id => bundle.cast.find(role => String(role.id) === String(id)))
    .filter((role): role is any => Boolean(role && role.kind !== 'scene' && role.kind !== 'prop'))
}

function taskBrief(task: any) {
  return {
    id: Number(task.id),
    label: String(task.label || ''),
    status: String(task.status || ''),
    detail: String(task.detail || ''),
    jobRef: task.jobRef ? String(task.jobRef) : null
  }
}

function reviewFindingsFor(run: AiReviewRun, outlineId: number): { open: ProductionFindingView[]; blocking: number; important: number } {
  const decisions = new Map(run.decisions.map(item => [item.findingKey, item.status]))
  const open = run.findings
    .filter(item => Number(item.shotId) === Number(outlineId))
    .filter(item => {
      const status = decisions.get(item.key) || 'open'
      return status !== 'waived' && status !== 'fixed'
    })
    .filter(item => item.severity === 'blocking' || item.severity === 'important')
    .map(item => ({
      key: item.key,
      severity: item.severity,
      code: item.code,
      source: item.source,
      title: item.title,
      evidence: item.evidence,
      suggestion: item.suggestion
    }))
  return {
    open,
    blocking: open.filter(item => item.severity === 'blocking').length,
    important: open.filter(item => item.severity === 'important').length
  }
}

function reviewStateFor(runs: AiReviewRun[], outlineId: number, resultId: number | null, fingerprint: string): { state: ShotReviewState; covered: boolean; run: AiReviewRun | null } {
  const none: ShotReviewState = { status: 'none', runId: null, resultId, blocking: 0, important: 0, findings: [] }
  if (resultId == null) return { state: none, covered: false, run: null }
  const run = runs.find(item => item.coverage?.some(entry => Number(entry.outlineId) === outlineId && Number(entry.resultId) === resultId && entry.fingerprint === fingerprint)) || null
  if (!run) return { state: { ...none, status: 'pending' }, covered: false, run: null }
  const { open, blocking, important } = reviewFindingsFor(run, outlineId)
  const status = blocking > 0 ? 'rejected' : important > 0 ? 'recheck' : 'passed'
  return {
    state: { status, runId: run.id, resultId, blocking, important, findings: open },
    covered: true,
    run
  }
}

function stageFromBlockers(blockers: ProductionBlocker[]): ShotProductionStage {
  const codes = new Set(blockers.map(item => item.code))
  if (codes.has('prompt-missing') || codes.has('prompt-invalid') || codes.has('dialogue-timing')) return 'prompt'
  if (codes.has('refs-missing') || codes.has('voice-missing')) return 'assets'
  if (codes.has('dependency')) return 'waiting'
  if (codes.has('generating') || codes.has('no-video-result') || codes.has('result-missing-file') || codes.has('result-outdated')) return 'generate'
  if (codes.has('candidate-unadopted')) return 'select'
  if (codes.has('review-pending') || codes.has('review-blocking') || codes.has('review-important')) return 'review'
  return 'ready'
}

function buildShotBase(
  db: LibraryDB,
  bundle: AiOutlineBundle,
  shot: AiOutlineShot,
  display: { label: string; sceneId: number | null; sceneTitle: string },
  promptState: { promptState: string; issues: string[] },
  activeByShot: Map<number, any[]>,
  resultRowsByShot: Map<number, any[]>,
  reviewRuns: AiReviewRun[],
  upstreamSig: string,
  continuity: 'chain' | 'match' | 'cut'
): { state: ShotProductionState } {
  const root = db.root
  const prompt = String(shot.positivePrompt || '').trim()
  const dialogue = (Array.isArray(shot.dialogueLines) ? shot.dialogueLines : []).map(line => ({
    id: String(line.id || ''),
    castId: String(line.castId || ''),
    speaker: String(line.speaker || ''),
    text: String(line.text || ''),
    startMs: line.startMs != null && Number.isFinite(Number(line.startMs)) ? Number(line.startMs) : null,
    overlap: line.overlap === true
  }))
  const roleById = new Map(bundle.cast.map(role => [String(role.id), role]))
  const sceneRoles = sceneRolesFor(bundle, shot)
  const characters = charactersFor(bundle, shot)
  const sceneRole = sceneRoles[0] || null
  const missingRefs: string[] = []
  if (!sceneRoles.length) missingRefs.push('缺少场景定场图（场次未绑定场景）')
  else if (!sceneRoles.some(role => roleHasUsableRef(root, role))) {
    for (const role of sceneRoles) missingRefs.push(`场景「${String(role.name || role.id)}」（${String(role.id)}）暂无定场图，请先补齐再生成`)
  }
  for (const role of characters) {
    if (!roleHasUsableRef(root, role)) missingRefs.push(`人物「${String(role.name || role.id)}」（${String(role.id)}）暂无参考图，请先补齐再生成`)
  }
  const speakingIds = [...new Set(dialogue.map(line => line.castId).filter(Boolean))]
  const missingVoices = speakingIds
    .map(id => roleById.get(id))
    .filter((role): role is any => Boolean(role && role.kind !== 'scene' && role.kind !== 'prop' && !isGroupCastRole(role)))
    .filter(role => !roleHasUsableVoice(root, role))
    .map(role => String(role.name || role.id))
  const dialogueTiming = buildDialogueTimeline(dialogue, Number(shot.durationMs) || 0)
  const resultRows = (resultRowsByShot.get(shot.outlineId) || []).filter(row => String(row.kind) === 'video' && Number(row.rejected) !== 1)
  const adopted = resultRows.find(row => Number(row.adopted) === 1) || null
  const pending = resultRows.filter(row => Number(row.adopted) !== 1)
  const contentFingerprint = shotContentFingerprint(shot, bundle.cast, upstreamSig)
  const storedHash = adopted ? String(adopted.prompt_hash || '') : ''
  const promptHash = promptHashOf(String(shot.positivePrompt || '').trim())
  let fileExists = false
  let resultIssue: 'missing-file' | 'outdated' | null = null
  if (adopted) {
    const abs = path.join(root, String(adopted.rel_path || ''))
    fileExists = Boolean(adopted.rel_path) && fs.existsSync(abs)
    if (!fileExists) resultIssue = 'missing-file'
    else if (storedHash && storedHash !== contentFingerprint && storedHash !== promptHash) resultIssue = 'outdated'
  }
  const needsGeneration = !adopted || resultIssue != null
  const blockers: ProductionBlocker[] = []
  if (!prompt) {
    blockers.push({ code: 'prompt-missing', message: '缺少镜头业务提示词', tool: 'outline_shot_update' })
  } else if (promptState.promptState === 'rewrite') {
    blockers.push({
      code: 'prompt-invalid',
      message: `提示词审读失效${promptState.issues.length ? `：${promptState.issues.slice(0, 2).join('；')}` : ''}；改好提示词并自检后用 shot_prompt_approve 登记审读`,
      tool: 'outline_shot_update'
    })
  }
  if (dialogueTiming.issues.length && needsGeneration) {
    blockers.push({
      code: 'dialogue-timing',
      message: `台词时轴预估超出镜头：${dialogueTiming.issues.slice(0, 2).map(item => item.message).join('；')}；生成前调整台词时点、镜头时长或拆镜`,
      tool: 'outline_shot_update'
    })
  }
  if (missingRefs.length) {
    blockers.push({
      code: 'refs-missing',
      message: `视频生成缺少必需参考：${missingRefs.join('；')}`,
      tool: 'media_generate'
    })
  }
  if (missingVoices.length) {
    blockers.push({
      code: 'voice-missing',
      message: `单人说话角色缺可用音色参考：${missingVoices.join('、')}`,
      tool: 'cast_voice_set'
    })
  }
  const activeTasks = activeByShot.get(shot.outlineId) || []
  if (activeTasks.length) {
    blockers.push({
      code: 'generating',
      message: `视频任务进行中：${activeTasks.map(task => `${task.label}(${task.status === 'running' ? '生成中' : task.status === 'queued' ? '排队中' : task.status})`).join('、')}`,
      tool: 'shot_progress'
    })
  }
  let review: ShotReviewState = { status: 'none', runId: null, resultId: adopted ? Number(adopted.id) : null, blocking: 0, important: 0, findings: [] }
  if (!adopted) {
    if (pending.length) {
      blockers.push({
        code: 'candidate-unadopted',
        message: `有 ${pending.length} 条视频候选尚未采用（#${pending.map(row => Number(row.id)).join('、#')}）`,
        tool: 'shot_result_adopt'
      })
    } else {
      blockers.push({ code: 'no-video-result', message: '还没有视频结果', tool: 'media_generate' })
    }
  } else if (resultIssue === 'missing-file') {
    blockers.push({
      code: 'result-missing-file',
      message: `已采用视频文件不存在：${String(adopted.rel_path || '')}`,
      tool: 'media_generate'
    })
  } else if (resultIssue === 'outdated') {
    blockers.push({
      code: 'result-outdated',
      message: `已采用结果 #${Number(adopted.id)} 由旧提示词/台词/承接/参考/音色或上一镜尾帧生成，与当前镜头要求不一致；先重新生成再审片`,
      tool: 'media_generate'
    })
  } else {
    const reviewed = reviewStateFor(reviewRuns, shot.outlineId, Number(adopted.id), shotReviewFingerprint(shot, bundle.cast, upstreamSig))
    review = reviewed.state
    if (review.status === 'pending') {
      blockers.push({
        code: 'review-pending',
        message: `已采用结果 #${Number(adopted.id)} 尚未按当前提示词/台词/承接审片`,
        tool: 'review_generate'
      })
    } else if (review.status === 'rejected') {
      blockers.push({
        code: 'review-blocking',
        message: `审片阻断 ${review.blocking} 项：${review.findings.filter(item => item.severity === 'blocking').map(item => `${item.title}（${item.evidence}）`).join('；')}`,
        tool: 'media_generate'
      })
    } else if (review.status === 'recheck') {
      blockers.push({
        code: 'review-important',
        message: `审片有 ${review.important} 项重要发现待复核：${review.findings.filter(item => item.severity === 'important').map(item => item.title).join('；')}`,
        tool: 'review_decide'
      })
    }
  }
  const continuityValue = continuity
  const stage = stageFromBlockers(blockers)
  const state: ShotProductionState = {
    outlineId: shot.outlineId,
    label: display.label,
    sceneId: display.sceneId,
    sceneTitle: display.sceneTitle,
    stage,
    contract: {
      promptChars: String(shot.positivePrompt || '').length,
      promptState: promptState.promptState,
      negativePrompt: String(shot.negativePrompt || ''),
      audioNote: String(shot.audioNote || ''),
      beforeState: String(shot.beforeState || ''),
      afterState: String(shot.afterState || ''),
      must: Array.isArray(shot.must) ? shot.must : [],
      forbid: Array.isArray(shot.forbid) ? shot.forbid : [],
      sceneState: bundle.nodes.find(node => node.id === Number(display.sceneId))?.sceneState || null,
      continuity: continuityValue,
      dependsOn: [],
      durationMs: Number(shot.durationMs) || 0,
      dialogue,
      dialogueTiming,
      sceneRole: sceneRole ? { id: String(sceneRole.id), name: String(sceneRole.name || sceneRole.id), hasRef: roleHasUsableRef(root, sceneRole) } : null,
      characters: characters.map(role => ({
        id: String(role.id),
        name: String(role.name || role.id),
        hasRef: roleHasUsableRef(root, role),
        hasVoice: roleHasUsableVoice(root, role),
        group: isGroupCastRole(role)
      })),
      missingRefs,
      missingVoices
    },
    dependsOn: [],
    blockers,
    next: null,
    result: {
      adoptedResultId: adopted ? Number(adopted.id) : null,
      videoCount: resultRows.length,
      pendingCount: pending.length,
      fileExists,
      activeTasks: activeTasks.map(taskBrief)
    },
    review
  }
  return { state }
}

function nextForShot(state: ShotProductionState): ProductionNextAction | null {
  const first = state.blockers[0]
  if (!first) return null
  const shotId = state.outlineId
  if (first.code === 'prompt-missing') return { tool: 'outline_shot_update', action: '补写镜头业务提示词', detail: `${state.label} 缺少 positivePrompt`, shotId }
  if (first.code === 'prompt-invalid') return { tool: 'outline_shot_update', action: '重写提示词并重新审读', detail: first.message, shotId }
  if (first.code === 'dialogue-timing') return { tool: 'outline_shot_update', action: '调整台词时点或镜头时长', detail: first.message, shotId }
  if (first.code === 'refs-missing') return { tool: 'media_generate', action: '补齐场景定场图与角色参考图', detail: first.message, shotId }
  if (first.code === 'voice-missing') return { tool: 'cast_voice_set', action: '给说话角色绑定音色参考', detail: first.message, shotId }
  if (first.code === 'generating') return { tool: 'shot_progress', action: '等待视频任务回传', detail: first.message, shotId }
  if (first.code === 'no-video-result') return { tool: 'media_generate', action: '提交该镜视频生成', detail: `${state.label} 提示词与参考齐备，可提交 media_generate`, shotId }
  if (first.code === 'result-missing-file') return { tool: 'media_generate', action: '重新生成或重新登记视频结果', detail: first.message, shotId }
  if (first.code === 'result-outdated') return { tool: 'media_generate', action: '按当前提示词/台词/承接/上一镜尾帧重新生成', detail: first.message, shotId }
  if (first.code === 'candidate-unadopted') return { tool: 'shot_result_adopt', action: '审看候选并采用一条', detail: first.message, shotId }
  if (first.code === 'review-pending') return { tool: 'review_generate', action: '按当前提示词与台词运行生成审查', detail: first.message, shotId }
  if (first.code === 'review-blocking') return { tool: 'media_generate', action: '按审片阻断修改后重新生成', detail: first.message, shotId }
  if (first.code === 'review-important') return { tool: 'review_decide', action: '复核重要项并修复或豁免', detail: first.message, shotId }
  if (first.code === 'dependency' && first.shotId != null) {
    return { tool: String(first.tool || 'shot_progress'), action: '先完成承接上一镜', detail: first.message, shotId: Number(first.shotId) }
  }
  return null
}

export function buildProductionState(db: LibraryDB, projectId: number, options: { workspaces?: TaskWorkspaceManager | null; settings?: { subtitle?: SubtitleStyle; render?: RenderSettings } } = {}): ProductionState {
  const bundle = db.getAiOutlineBundle(projectId)
  if (!bundle || !bundle.shots.length) {
    return {
      stage: 'plan',
      counts: { prompt: 0, assets: 0, waiting: 0, generate: 0, select: 0, review: 0, ready: 0 },
      readyToGenerate: [],
      activeVideoTaskCount: 0,
      nextActions: [{ tool: 'outline_apply', action: '建立场次与镜头', detail: '项目还没有镜头，先建场次与镜头', shotIds: [], count: 1 }],
      scenes: [],
      render: { final: null, preview: null },
      delivery: { ready: false, finalRelPath: null, editReviewRunId: null, blocking: 0, important: 0 },
      softRisks: [],
      shots: []
    }
  }
  const stateBundle = readStoryboardState(db, options.workspaces || null, projectId)
  const promptByShot = new Map(stateBundle.shots.map(item => [Number(item.outlineId), item]))
  const display = shotDisplayNumbers(bundle.nodes, bundle.shots)
  const nodesById = new Map(bundle.nodes.map(node => [Number(node.id), node]))
  const orderedShots = [...bundle.shots].sort((a, b) => {
    const da = display.get(Number(a.outlineId))
    const dbDisplay = display.get(Number(b.outlineId))
    return (da?.episodeNumber || 0) - (dbDisplay?.episodeNumber || 0)
      || (da?.sceneNumber || 0) - (dbDisplay?.sceneNumber || 0)
      || (da?.shotNumber || 0) - (dbDisplay?.shotNumber || 0)
      || Number(a.outlineId) - Number(b.outlineId)
  })
  const chainMap = shotChainMap(bundle)
  const shotById = new Map(bundle.shots.map(shot => [Number(shot.outlineId), shot]))
  const activeTasks = getTasks()
    .filter(task => (task.status === 'running' || task.status === 'queued')
      && task.kind === 'agent-job'
      && String(task.label || '').startsWith('视频生成')
      && task.shotId != null
      && (task.projectId === projectId || task.projectId == null))
  const activeByShot = new Map<number, any[]>()
  for (const task of activeTasks) {
    const shotId = Number(task.shotId)
    if (!Number.isInteger(shotId)) continue
    activeByShot.set(shotId, [...(activeByShot.get(shotId) || []), task])
  }
  const resultRowsByShot = new Map<number, any[]>()
  for (const row of db.projectShotResultRows(projectId)) {
    const shotId = Number(row.outline_id)
    resultRowsByShot.set(shotId, [...(resultRowsByShot.get(shotId) || []), row])
  }
  const reviewRuns = db.review.list(projectId, 80).filter(run => run.kind === 'generate')

  const states = new Map<number, ShotProductionState>()
  for (const shot of orderedShots) {
    const info = display.get(shot.outlineId)
    const node = nodesById.get(Number(shot.outlineId))
    const sceneTitle = node?.parentId == null ? '' : String(nodesById.get(Number(node.parentId))?.title || '')
    const sceneId = node?.parentId == null ? null : Number(node.parentId)
    const promptInfo = promptByShot.get(shot.outlineId)
    const chain = chainMap.get(Number(shot.outlineId))
    const built = buildShotBase(
      db,
      bundle,
      shot,
      { label: info?.label || `镜头 ${shot.outlineId}`, sceneId, sceneTitle },
      {
        promptState: promptInfo?.promptState || 'todo',
        issues: Array.isArray(promptInfo?.issues) ? promptInfo.issues : []
      },
      activeByShot,
      resultRowsByShot,
      reviewRuns,
      shotUpstreamSignature(bundle, shot, chainMap),
      chain?.continuity || 'cut'
    )
    states.set(shot.outlineId, built.state)
  }
  for (const shot of orderedShots) {
    const state = states.get(shot.outlineId)!
    const chain = chainMap.get(Number(shot.outlineId))
    if (!chain || chain.dependsOn == null) {
      state.contract.dependsOn = []
      state.dependsOn = []
      continue
    }
    const previousShot = shotById.get(Number(chain.dependsOn))
    if (!previousShot) continue
    const previous = states.get(previousShot.outlineId)
    const previousReady = Boolean(previous && previous.blockers.length === 0)
    state.contract.dependsOn = [previousShot.outlineId]
    state.dependsOn = [previousShot.outlineId]
    if (!previousReady && previous) {
      const previousNext = nextForShot(previous)
      state.blockers.push({
        code: 'dependency',
        message: `承接上一镜「${previous.label}」尚未就绪（${previous.stage}）；先完成上一镜，或把本镜 continuity 改为 cut 独立生成`,
        tool: previousNext?.tool || 'shot_progress',
        shotId: previousShot.outlineId
      })
      state.stage = stageFromBlockers(state.blockers)
    }
  }
  for (const state of states.values()) {
    state.stage = stageFromBlockers(state.blockers)
    state.next = nextForShot(state)
  }
  const shots = orderedShots.map(shot => states.get(shot.outlineId)!)
  const counts: Record<ShotProductionStage, number> = { prompt: 0, assets: 0, waiting: 0, generate: 0, select: 0, review: 0, ready: 0 }
  for (const shot of shots) counts[shot.stage] += 1
  const readyToGenerate = shots
    .filter(shot => shot.stage === 'generate' && shot.blockers.every(item => item.code === 'no-video-result'))
    .map(shot => shot.outlineId)
  const groups = new Map<string, ProductionNextGroup>()
  for (const shot of shots) {
    const action = shot.stage === 'ready' ? null : shot.next
    if (!action) continue
    const key = `${action.tool}|${action.action}`
    const existing = groups.get(key)
    if (existing) {
      existing.detail = existing.detail
      if (action.shotId != null && !existing.shotIds.includes(action.shotId)) existing.shotIds.push(action.shotId)
      existing.count = existing.shotIds.length
    } else {
      groups.set(key, {
        tool: action.tool,
        action: action.action,
        detail: action.detail,
        shotIds: action.shotId != null ? [action.shotId] : [],
        count: action.shotId != null ? 1 : shots.filter(shot => shot.next?.tool === action.tool && shot.next?.action === action.action).length
      })
    }
  }
  const nextActions = [...groups.values()].sort((a, b) => b.count - a.count)
  const editRenders = db.edit.renderState(projectId, options.settings)
  const render: ProductionRenderState = { final: renderView(editRenders.final), preview: renderView(editRenders.preview) }
  const editRunRaw = db.review.getLatest(projectId, 'edit')
  const editRunFresh = editRunRaw && !editRunRaw.stale ? editRunRaw : null
  const openEditFindings = (() => {
    if (!editRunFresh) return []
    const decided = new Map(editRunFresh.decisions.map(item => [item.findingKey, item.status]))
    return editRunFresh.findings.filter(item => {
      const decision = decided.get(item.key) || 'open'
      return decision !== 'waived' && decision !== 'fixed'
    })
  })()
  const editBlocking = openEditFindings.filter(item => item.severity === 'blocking').length
  const editImportant = openEditFindings.filter(item => item.severity === 'important').length
  const delivery: ProductionDeliveryState = {
    ready: counts.ready === shots.length && Boolean(render.final && !render.final.stale) && Boolean(editRunFresh) && editBlocking === 0 && editImportant === 0,
    finalRelPath: render.final && !render.final.stale ? render.final.relPath : null,
    editReviewRunId: editRunFresh?.id ?? null,
    blocking: editBlocking,
    important: editImportant
  }
  let stage: ProductionState['stage'] = 'edit'
  if (counts.ready === shots.length) {
    if (delivery.ready) {
      stage = 'done'
      nextActions.length = 0
    } else {
      stage = 'edit'
      nextActions.unshift({ tool: 'edit_get', action: '进入成片剪辑与导出', detail: '全部镜头已就绪，可读取成片装配并渲染', shotIds: [], count: 1 })
      if (render.final && render.final.stale) {
        nextActions.unshift({
          tool: 'edit_render',
          action: '重渲染终版成片',
          detail: `终版成片已过期：${render.final.reasons.slice(0, 2).join('；')}；先重新渲染再交付`,
          shotIds: [],
          count: 1
        })
      } else if (!render.final) {
        nextActions.unshift({
          tool: 'edit_render',
          action: '渲染终版成片',
          detail: '尚无终版成片；确认剪辑后用 edit_render preview=false 渲染',
          shotIds: [],
          count: 1
        })
      } else if (!editRunFresh) {
        nextActions.unshift({
          tool: 'review_run',
          action: '审查当前成片',
          detail: '终版成片与当前剪辑、混音和输出设置一致，可做交付前审查',
          shotIds: [],
          count: 1
        })
      } else {
        nextActions.unshift({
          tool: 'review_get',
          action: '处理成片审查未结项',
          detail: `成片审查还有阻断 ${editBlocking} 项、重要 ${editImportant} 项未处理；按发现修改后重渲染，保留项用 review_decide 豁免`,
          shotIds: [],
          count: 1
        })
      }
    }
  } else if (counts.prompt > 0) stage = 'prompt'
  else if (counts.assets > 0) stage = 'assets'
  else if (counts.waiting > 0) stage = 'waiting'
  else if (counts.generate > 0) stage = 'generate'
  else if (counts.select > 0) stage = 'select'
  else stage = 'review'
  const severityRank: Record<AiReviewFinding['severity'], number> = { blocking: 3, important: 2, suggestion: 1 }
  const riskGroups = new Map<string, ProductionRiskGroup>()
  const collectRisks = (kind: 'generate' | 'edit', run: AiReviewRun | null, onlyShotId?: number) => {
    if (!run) return
    const decided = new Map(run.decisions.map(item => [item.findingKey, item.status]))
    for (const finding of run.findings) {
      if (onlyShotId != null && finding.shotId != null && Number(finding.shotId) !== onlyShotId) continue
      const decision = decided.get(finding.key) || 'open'
      if (decision === 'waived' || decision === 'fixed') continue
      if (finding.severity === 'blocking' && finding.source !== 'vision') continue
      const key = `${kind}:${run.id}:${finding.code}`
      const shotId = finding.shotId != null ? Number(finding.shotId) : null
      const existing = riskGroups.get(key)
      if (existing) {
        existing.count += 1
        if (!existing.findingKeys.includes(finding.key)) existing.findingKeys.push(finding.key)
        if (shotId != null && !existing.shotIds.includes(shotId)) existing.shotIds.push(shotId)
        if (severityRank[finding.severity] > severityRank[existing.severity]) {
          existing.severity = finding.severity
          existing.source = finding.source
          existing.title = finding.title
          existing.suggestion = finding.suggestion
        }
      } else {
        riskGroups.set(key, {
          kind,
          code: finding.code,
          source: finding.source,
          severity: finding.severity,
          title: finding.title,
          suggestion: finding.suggestion,
          runId: run.id,
          shotIds: shotId != null ? [shotId] : [],
          findingKeys: [finding.key],
          count: 1
        })
      }
    }
  }
  const runsById = new Map(reviewRuns.map(run => [Number(run.id), run]))
  for (const shot of shots) {
    if (shot.review.runId == null) continue
    collectRisks('generate', runsById.get(Number(shot.review.runId)) || null, Number(shot.outlineId))
  }
  collectRisks('edit', editRunFresh)
  const softRisks = [...riskGroups.values()].sort((a, b) => severityRank[b.severity] - severityRank[a.severity] || b.count - a.count || a.code.localeCompare(b.code))
  const sceneGroups = new Map<string, { sceneId: number | null; title: string; list: ShotProductionState[] }>()
  for (const shot of shots) {
    const key = shot.sceneId == null ? 'none' : String(shot.sceneId)
    if (!sceneGroups.has(key)) sceneGroups.set(key, { sceneId: shot.sceneId, title: shot.sceneTitle, list: [] })
    sceneGroups.get(key)!.list.push(shot)
  }
  const scenes: ProductionSceneState[] = [...sceneGroups.values()].map(group => {
    const ready = group.list.filter(shot => shot.stage === 'ready').length
    const pending = group.list.find(shot => shot.stage !== 'ready') || null
    const sceneNode = group.sceneId == null ? null : nodesById.get(Number(group.sceneId)) || null
    return {
      sceneId: group.sceneId,
      title: group.title,
      environment: sceneNode?.environment || null,
      sceneState: sceneNode?.sceneState || null,
      shotIds: group.list.map(shot => shot.outlineId),
      total: group.list.length,
      ready,
      stage: ready === group.list.length ? 'ready' : (pending?.stage || 'prompt'),
      readyToGenerate: group.list.filter(shot => shot.stage === 'generate' && shot.blockers.every(item => item.code === 'no-video-result')).map(shot => shot.outlineId),
      nextShotId: pending ? pending.outlineId : null,
      nextTool: pending?.next?.tool || null
    }
  })
  return {
    stage,
    counts,
    readyToGenerate,
    activeVideoTaskCount: activeTasks.length,
    nextActions,
    scenes,
    render,
    delivery,
    softRisks,
    shots
  }
}

export function shotGenerationGate(db: LibraryDB, projectId: number, outlineId: number, options: { explicitFrames?: boolean; workspaces?: TaskWorkspaceManager | null } = {}): { ok: boolean; message: string; state: ShotProductionState | null } {
  const state = buildProductionState(db, projectId, { workspaces: options.workspaces })
  const shot = state.shots.find(item => Number(item.outlineId) === Number(outlineId)) || null
  if (!shot) return { ok: false, message: '镜头不存在', state: null }
  const gateCodes = ['generating', 'prompt-missing', 'prompt-invalid', 'dialogue-timing', 'refs-missing', 'voice-missing', 'review-blocking']
  if (!options.explicitFrames) gateCodes.push('dependency')
  for (const code of gateCodes) {
    const blocker = shot.blockers.find(item => item.code === code)
    if (blocker) return { ok: false, message: blocker.message, state: shot }
  }
  return { ok: true, message: '', state: shot }
}
