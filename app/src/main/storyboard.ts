import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { LibraryDB } from './db'
import type { SettingsState } from '../shared/types'
import type { ShotPromptState, StoryboardShotState, StoryboardState } from '../shared/storyboard'
import type { TaskWorkspaceManager } from './task-workspace'
import { resolveFfmpegPath } from './components'
import { extractShotVideoFrames, probeVideoMedia, syncNativeAudioClips } from './shot-frames'
import { computeDialogueTrim, detectSpeechWindow } from './audio-speech-window'
import { nativeAudioRelPath } from './timeline'
import { castRefRel, shotDisplayNumbers, type AiOutlineBundle, type AiOutlineShot } from '../shared/ai'
// @ts-ignore - 与产线共用同一份镜头参考角色判定
import { shotReferenceRoleIds } from '../shared/prompt/references.mjs'
// @ts-ignore - 与产线共用同一份连续性承接判定
import { normalizeContinuityForShot } from '../shared/prompt/continuity.mjs'
import { normalizePromptProfile } from '../shared/prompt/video-prompt.mjs'
import { dialogueSignature } from '../shared/prompt/prompt-doc.mjs'
import { writeFileAtomic } from './atomic-write'

export interface PromptGateEntry {
  promptHash?: string
  dialogueHash?: string
  contractHash?: string
  profile?: string
  audioMode?: string
  auditOk?: boolean
  reviewed?: boolean
  issues?: string[]
}

export function promptHashOf(text: string): string {
  return crypto.createHash('sha1').update(String(text ?? '').trim()).digest('hex').slice(0, 24)
}

function contractHashOf(shot: { beforeState?: string; afterState?: string; must?: string[]; forbid?: string[] } | undefined): string {
  const beforeState = String(shot?.beforeState || '').trim()
  const afterState = String(shot?.afterState || '').trim()
  const must = Array.isArray(shot?.must) ? shot!.must.map(item => String(item || '').trim()).filter(Boolean) : []
  const forbid = Array.isArray(shot?.forbid) ? shot!.forbid.map(item => String(item || '').trim()).filter(Boolean) : []
  return promptHashOf(JSON.stringify({ beforeState, afterState, must, forbid }))
}

const emptyContractHash = contractHashOf(undefined)

function shotRoleSignature(cast: any[], shot: any): string {
  const list = Array.isArray(cast) ? cast : []
  const byId = new Map(list.map(role => [String(role?.id ?? ''), role]))
  return shotReferenceRoleIds(list, shot)
    .map(id => byId.get(String(id)))
    .filter(Boolean)
    .map(role => {
      const refs = (Array.isArray(role.refs) ? role.refs : []).map((ref: unknown) => castRefRel(ref as any)).filter(Boolean).sort()
      return [String(role.id ?? ''), String(role.kind || ''), String(role.name || ''), ...refs, String(role.voiceRel || '')].join('|')
    })
    .join('\n')
}

export interface ShotChainInfo {
  continuity: 'chain' | 'match' | 'cut'
  dependsOn: number | null
}

/** 按场次顺序计算每镜的承接方式与依赖的上一镜；chain/match 依赖同场上一镜，cut 或首镜不依赖。 */
export function shotChainMap(bundle: Pick<AiOutlineBundle, 'nodes' | 'shots'>): Map<number, ShotChainInfo> {
  const display = shotDisplayNumbers(bundle.nodes, bundle.shots)
  const nodesById = new Map(bundle.nodes.map(node => [Number(node.id), node]))
  const ordered = [...bundle.shots].sort((a, b) => {
    const da = display.get(Number(a.outlineId))
    const db = display.get(Number(b.outlineId))
    return (da?.episodeNumber || 0) - (db?.episodeNumber || 0)
      || (da?.sceneNumber || 0) - (db?.sceneNumber || 0)
      || (da?.shotNumber || 0) - (db?.shotNumber || 0)
      || Number(a.outlineId) - Number(b.outlineId)
  })
  const byScene = new Map<number, AiOutlineShot[]>()
  for (const shot of ordered) {
    const node = nodesById.get(Number(shot.outlineId))
    const sceneId = node?.parentId == null ? 0 : Number(node.parentId)
    if (!byScene.has(sceneId)) byScene.set(sceneId, [])
    byScene.get(sceneId)!.push(shot)
  }
  const map = new Map<number, ShotChainInfo>()
  for (const list of byScene.values()) {
    list.forEach((shot, index) => {
      const continuity = normalizeContinuityForShot(shot, index) as 'chain' | 'match' | 'cut'
      const previous = index > 0 ? list[index - 1] : null
      map.set(Number(shot.outlineId), {
        continuity,
        dependsOn: continuity !== 'cut' && previous ? Number(previous.outlineId) : null
      })
    })
  }
  return map
}

/** 下游镜头生成时所依据的上一镜尾帧标识；上一镜重新采用结果会抽出新尾帧，使下游结果随之过期。 */
export function shotUpstreamSignature(bundle: Pick<AiOutlineBundle, 'nodes' | 'shots'>, shot: { outlineId: number }, chainMap?: Map<number, ShotChainInfo>): string {
  const chain = (chainMap || shotChainMap(bundle)).get(Number(shot.outlineId))
  if (!chain || chain.dependsOn == null) return ''
  const upstream = bundle.shots.find(item => Number(item.outlineId) === Number(chain.dependsOn))
  if (!upstream) return ''
  return `${chain.dependsOn}|${String(upstream.lastRel || '')}`
}

export function shotContentFingerprint(shot: { positivePrompt?: string; dialogueLines?: any[]; continuity?: string | null; beforeState?: string; afterState?: string; must?: string[]; forbid?: string[] }, cast: any[], upstream = ''): string {
  const parts = [
    String(shot?.positivePrompt || '').trim(),
    dialogueSignature(shot?.dialogueLines || [], { cast: cast || [] }),
    String(shot?.continuity || ''),
    shotRoleSignature(cast, shot)
  ]
  const beforeState = String(shot?.beforeState || '').trim()
  const afterState = String(shot?.afterState || '').trim()
  const must = Array.isArray(shot?.must) ? shot!.must.map(item => String(item || '').trim()).filter(Boolean) : []
  const forbid = Array.isArray(shot?.forbid) ? shot!.forbid.map(item => String(item || '').trim()).filter(Boolean) : []
  if (beforeState || afterState || must.length || forbid.length) {
    parts.push(`contract:${beforeState}\n${afterState}\n${must.join('|')}\n${forbid.join('|')}`)
  }
  if (upstream) parts.push(`upstream:${upstream}`)
  return promptHashOf(parts.join('\n'))
}

export function shotReviewFingerprint(shot: { positivePrompt?: string; dialogueLines?: any[]; continuity?: string | null; durationMs?: number; beforeState?: string; afterState?: string; must?: string[]; forbid?: string[] }, cast: any[], upstream = ''): string {
  return promptHashOf([
    shotContentFingerprint(shot, cast, upstream),
    String(Number(shot?.durationMs) || 0)
  ].join('\n'))
}

function readJsonFile(file: string): any {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

function newestFile(handles: { id: string; dir: string }[], rel: string): { id: string; file: string; mtimeMs: number } | null {
  let best: { id: string; file: string; mtimeMs: number } | null = null
  for (const handle of handles) {
    const file = path.join(handle.dir, rel)
    try {
      const stat = fs.statSync(file)
      if (!stat.isFile()) continue
      if (!best || stat.mtimeMs > best.mtimeMs) best = { id: handle.id, file, mtimeMs: stat.mtimeMs }
    } catch {}
  }
  return best
}

function collectPlanKeys(node: any, out: Map<number, string>): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const item of node) collectPlanKeys(item, out); return }
  if (Array.isArray(node.shots)) {
    for (const shot of node.shots) {
      const id = Number(shot?.outlineId)
      const key = String(shot?.key || '').trim()
      if (Number.isInteger(id) && id > 0 && key && !out.has(id)) out.set(id, key)
    }
  }
  for (const key of ['episodes', 'scenes']) if (Array.isArray(node[key])) collectPlanKeys(node[key], out)
}

function planKeyMap(plan: any): Map<number, string> {
  const map = new Map<number, string>()
  collectPlanKeys(plan, map)
  return map
}

function promptStateFor(prompt: string, hash: string, entry: PromptGateEntry | undefined, profile: string, audioMode: string, dialogueHash: string, contractHash: string): ShotPromptState {
  if (!prompt) return 'todo'
  if (!entry) return 'review'
  if (String(entry.promptHash || '') !== hash) return 'rewrite'
  if (entry.dialogueHash && String(entry.dialogueHash) !== dialogueHash) return 'rewrite'
  if (String(entry.contractHash || emptyContractHash) !== contractHash) return 'rewrite'
  const entryProfile = entry.profile === 'freevideo-h3' || entry.profile === 'generic' ? entry.profile : 'generic'
  if (entryProfile !== profile || String(entry.audioMode || '') !== audioMode) return 'rewrite'
  if (entry.auditOk !== true) return 'rewrite'
  if (entry.reviewed === true) return 'passed'
  if (entry.reviewed === false && Array.isArray(entry.issues) && entry.issues.length) return 'rewrite'
  return 'review'
}

export function readStoryboardState(db: LibraryDB, workspaces: TaskWorkspaceManager | null, projectId: number): StoryboardState {
  const handles = workspaces ? workspaces.workspacesForProject(projectId).map(item => ({ id: item.id, dir: item.dir })) : []
  const gateFile = newestFile(handles, 'out/reports/prompt-gate.json')
  const planFile = newestFile(handles, 'out/production.json')
  const gate = gateFile ? readJsonFile(gateFile.file) : null
  const gateShots: Record<string, PromptGateEntry> = gate && typeof gate.shots === 'object' && gate.shots ? gate.shots : {}
  const plan = planFile ? readJsonFile(planFile.file) : null
  const mappedKeys = planKeyMap(plan)
  const bundle = db.getAiOutlineBundle(projectId)
  const projectProfile = normalizePromptProfile(bundle?.project.videoPromptProfile, '')
  const profile = projectProfile || normalizePromptProfile(plan?.promptProfile, 'generic')
  const audioMode = [bundle?.project.videoAudioMode, plan?.audioMode].find(value => value === 'native') || ''
  const shots = bundle?.shots || []
  const display = shotDisplayNumbers(bundle?.nodes || [], shots)
  const results = db.projectShotResultRows(projectId)
  const resultByShot = new Map<number, any[]>()
  const historyRows = db.db.prepare('SELECT outline_id, COUNT(*) AS count FROM ai_outline_prompt_history WHERE project_id = ? GROUP BY outline_id').all(projectId) as any[]
  const historyCounts = new Map<number, number>(historyRows.map((row: any) => [Number(row.outline_id), Number(row.count) || 0]))
  for (const row of results) {
    const id = Number(row.outline_id)
    if (!resultByShot.has(id)) resultByShot.set(id, [])
    resultByShot.get(id)!.push(row)
  }
  const states: StoryboardShotState[] = shots.map(shot => {
    const outlineId = Number(shot.outlineId)
    const prompt = String(shot.positivePrompt || '').trim()
    const hash = promptHashOf(prompt)
    const dialogueHash = promptHashOf(dialogueSignature(shot.dialogueLines || [], { cast: bundle?.cast || [] }))
    const contractHash = contractHashOf(shot)
    const num = display.get(outlineId)
    const fallbackKey = num ? `E${num.episodeNumber || 1}S${num.sceneNumber || 1}K${num.shotNumber}` : ''
    const shotKey = mappedKeys.get(outlineId) || fallbackKey
    const entry = shotKey ? gateShots[shotKey] : undefined
    const videoRows = (resultByShot.get(outlineId) || []).filter((row: any) => String(row.kind) === 'video' && Number(row.rejected) !== 1)
    const adopted = videoRows.find((row: any) => Number(row.adopted) === 1)
    return {
      outlineId,
      shotKey,
      promptHash: hash,
      promptState: promptStateFor(prompt, hash, entry, profile, audioMode, dialogueHash, contractHash),
      auditOk: entry?.auditOk === true,
      reviewed: entry?.reviewed === true,
      issues: Array.isArray(entry?.issues) ? entry!.issues!.map(item => String(item)).filter(Boolean).slice(0, 6) : [],
      hasGateEntry: Boolean(entry),
      promptHistoryCount: historyCounts.get(outlineId) || 0,
      adoptedResultId: adopted ? Number(adopted.id) : null,
      videoCount: videoRows.length,
      activeCandidateCount: videoRows.length,
      pendingCandidateCount: videoRows.filter((row: any) => Number(row.adopted) !== 1).length
    }
  })
  return {
    projectId,
    workspaceId: gateFile?.id || planFile?.id || handles[0]?.id || null,
    gateUpdatedAt: gate?.updatedAt ? String(gate.updatedAt) : null,
    shots: states
  }
}

export function invalidateProjectPromptGates(workspaces: TaskWorkspaceManager | null, projectId: number, reason: string, shotKeys?: string[]): number {
  if (!workspaces) return 0
  const targetKeys = Array.isArray(shotKeys) && shotKeys.length ? new Set(shotKeys) : null
  const handles = workspaces.workspacesForProject(projectId)
  const seen = new Set<string>()
  const now = new Date().toISOString()
  let entries = 0
  for (const handle of handles) {
    for (const rel of ['out/reports/prompt-gate.json', 'reports/prompt-gate.json']) {
      const file = path.join(handle.dir, rel)
      const key = path.resolve(file).toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      if (!fs.existsSync(file)) continue
      const gate = readJsonFile(file)
      if (!gate || typeof gate !== 'object' || !gate.shots || typeof gate.shots !== 'object' || Array.isArray(gate.shots)) continue
      let touched = false
      for (const [shotKey, entry] of Object.entries(gate.shots as Record<string, any>)) {
        if (!entry || typeof entry !== 'object') continue
        if (targetKeys && !targetKeys.has(shotKey)) continue
        gate.shots[shotKey] = {
          ...entry,
          auditOk: false,
          reviewed: false,
          issues: [reason],
          invalidatedAt: now,
          invalidatedReason: reason,
          updatedAt: now
        }
        entries += 1
        touched = true
      }
      if (!touched) continue
      try {
        writeFileAtomic(file, JSON.stringify({ version: 1, ...gate, updatedAt: now }, null, 2) + '\n')
      } catch {}
    }
  }
  return entries
}

export interface ApprovePromptOutcome {
  outlineId: number
  shotKey: string
  promptHash: string
  workspaceId: string
  gatePath: string
  state: StoryboardState
}

/** 通过审读：把当前提示词、台词、契约哈希登记到工作区 prompt-gate.json，写入 auditOk/reviewed 并标记来源。 */
export function approveShotPrompt(db: LibraryDB, workspaces: TaskWorkspaceManager | null, projectId: number, outlineId: number, reviewedBy: 'manual' | 'agent' = 'manual'): ApprovePromptOutcome {
  const state = readStoryboardState(db, workspaces, projectId)
  const shotState = state.shots.find(item => Number(item.outlineId) === Number(outlineId))
  if (!shotState) throw new Error(`镜头 ${outlineId} 不存在`)
  const bundle = db.getAiOutlineBundle(projectId)
  const shot = bundle?.shots.find(item => Number(item.outlineId) === Number(outlineId))
  const prompt = String(shot?.positivePrompt || '').trim()
  if (!prompt) throw new Error('提示词为空，不能通过审读')
  if (!shotState.shotKey) throw new Error('镜头缺少分镜编号，无法写入审读记录')
  const handles = workspaces ? workspaces.workspacesForProject(projectId) : []
  let handle = handles.find(item => item.id === state.workspaceId) || handles[0] || null
  if (!handle && workspaces) {
    let sessionId = ''
    try {
      const row = db.db.prepare('SELECT id FROM ai_agent_sessions WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1').get(projectId) as any
      sessionId = String(row?.id || '')
    } catch {}
    if (sessionId) handle = workspaces.ensure(sessionId, projectId)
  }
  if (!handle) throw new Error('还没有任务工作区，无法写入提示词审读记录；请先打开 Agent 会话')
  const gateFile = path.join(handle.dir, 'out', 'reports', 'prompt-gate.json')
  const exists = fs.existsSync(gateFile)
  const existing = exists ? readJsonFile(gateFile) : null
  if (exists && (!existing || typeof existing !== 'object')) throw new Error('提示词审读记录文件损坏，无法写入')
  const gate = existing && typeof existing === 'object' ? existing : { version: 1, shots: {} }
  const shots = gate.shots && typeof gate.shots === 'object' && !Array.isArray(gate.shots) ? gate.shots : {}
  const hash = promptHashOf(prompt)
  const dialogueHash = promptHashOf(dialogueSignature(shot?.dialogueLines || [], { cast: bundle?.cast || [] }))
  const contractHash = contractHashOf(shot)
  const prev = shots[shotState.shotKey] && typeof shots[shotState.shotKey] === 'object' ? shots[shotState.shotKey] : {}
  const now = new Date().toISOString()
  const planFile = newestFile(handles.map(item => ({ id: item.id, dir: item.dir })), 'out/production.json')
  const plan = planFile ? readJsonFile(planFile.file) : null
  const projectProfile = normalizePromptProfile(bundle?.project.videoPromptProfile, '')
  const profile = projectProfile || normalizePromptProfile(plan?.promptProfile, 'generic')
  const audioMode = [bundle?.project.videoAudioMode, plan?.audioMode].find(value => value === 'native') || ''
  shots[shotState.shotKey] = {
    ...prev,
    promptHash: hash,
    dialogueHash,
    contractHash,
    profile,
    audioMode,
    auditOk: true,
    reviewed: true,
    issues: [],
    updatedAt: now,
    reviewedAt: now,
    reviewedBy
  }
  const nextGate = { version: 1, ...gate, shots, updatedAt: now }
  fs.mkdirSync(path.dirname(gateFile), { recursive: true })
  const tmpFile = `${gateFile}.tmp`
  fs.writeFileSync(tmpFile, JSON.stringify(nextGate, null, 2) + String.fromCharCode(10), 'utf8')
  fs.renameSync(tmpFile, gateFile)
  return {
    outlineId: Number(outlineId),
    shotKey: shotState.shotKey,
    promptHash: hash,
    workspaceId: handle.id,
    gatePath: gateFile,
    state: readStoryboardState(db, workspaces, projectId)
  }
}

export interface AdoptVideoOutcome {
  resultId: number
  outlineId: number
  relPath: string
  platform: string | null
  durationMs: number
  firstRel: string | null
  lastRel: string | null
  trimmed: { inMs: number; outMs: number } | null
  warnings: string[]
}

/** 采用某个视频候选：切换装配 take、按时长重排该镜片段、处理原生声并重抽首尾帧；已采用候选才更新镜头时长与首尾帧。 */
export async function adoptShotVideoResult(
  db: LibraryDB,
  settings: SettingsState,
  projectId: number,
  outlineId: number,
  resultId: number
): Promise<AdoptVideoOutcome> {
  const row = db.shotResults(projectId, outlineId).find((item: any) => Number(item.id) === Number(resultId) && String(item.kind) === 'video')
  if (!row || Number(row.rejected) === 1) throw new Error(`镜头 ${outlineId} 的视频候选项 ${resultId} 不存在`)
  const videoAbs = path.join(db.root, String(row.rel_path))
  if (!fs.existsSync(videoAbs)) throw new Error('候选视频文件不存在，无法采用')
  const warnings: string[] = []
  let ffmpegPath = ''
  try { ffmpegPath = await resolveFfmpegPath(settings) } catch {}
  let probedDuration = 0
  let hasAudio = false
  if (ffmpegPath) {
    const probe = await probeVideoMedia(ffmpegPath, videoAbs)
    if (probe.available && !probe.ok) throw new Error(`候选视频无法读取或已损坏：${probe.error || '视频校验失败'}`)
    if (probe.ok) {
      probedDuration = probe.durationMs || 0
      hasAudio = probe.hasAudio === true
      if (!probe.durationMs) warnings.push('探测不到视频时长，已按登记时长采用')
      if (probe.hasAudio == null) warnings.push('无法判断视频是否带音频流，已按混音模式采用')
    } else {
      warnings.push('未找到可用的视频探测工具，无法校验候选视频完整性；已按登记时长与混音模式采用')
    }
  }
  const bundle = db.getAiOutlineBundle(projectId)
  const shot = bundle?.shots.find(item => Number(item.outlineId) === Number(outlineId))
  const storedDuration = Number(row.duration_ms) || 0
  const durationMs = probedDuration > 0 ? probedDuration : storedDuration > 0 ? storedDuration : Math.max(500, Math.round(Number(shot?.durationMs) || 0))
  if (probedDuration > 0 || !storedDuration) db.updateShotResultMeta(projectId, resultId, { durationMs })
  if (!db.adoptShotResultSelection(projectId, outlineId, resultId)) throw new Error('切换采用候选失败')
  const audioMode = hasAudio ? 'native' as const : 'mix' as const
  let trimmed: { inMs: number; outMs: number } | null = null
  const hasDialogue = Array.isArray(shot?.dialogueLines) && shot.dialogueLines.length > 0
  if (ffmpegPath && audioMode === 'native' && hasDialogue && shot && durationMs >= 1200) {
    const chainMap = shotChainMap(bundle!)
    const dependsUpstream = (chainMap.get(Number(outlineId))?.dependsOn ?? null) != null
    const referencedByDownstream = [...chainMap.values()].some(item => item.dependsOn === Number(outlineId))
    try {
      const speechWindow = await detectSpeechWindow(ffmpegPath, videoAbs, durationMs)
      trimmed = computeDialogueTrim(speechWindow, durationMs, { head: !dependsUpstream, tail: !referencedByDownstream })
    } catch {
      trimmed = null
    }
  }
  try {
    db.updateOutlineShot(projectId, outlineId, {
      ...(probedDuration > 0 ? { durationMs: probedDuration } : {}),
      firstRel: null,
      lastRel: null
    })
  } catch (error: any) {
    warnings.push(`更新镜头时长失败：${error?.message || error}`)
  }
  try {
    db.edit.replaceShotVideo(projectId, outlineId, resultId, durationMs, audioMode, trimmed)
    if (audioMode === 'native' && ffmpegPath) {
      await syncNativeAudioClips(db, ffmpegPath, projectId)
      const wavAbs = path.join(db.root, nativeAudioRelPath(projectId, resultId))
      if (!fs.existsSync(wavAbs) || fs.statSync(wavAbs).size <= 256) {
        warnings.push('视频带音频流，但原生声 WAV 抽取失败；成片渲染仍会从视频取声，混音导出可能缺少该镜原生声')
      }
    }
  } catch (error: any) {
    warnings.push(`视频候选已采用，但同步成片装配失败：${error?.message || error}`)
  }
  let firstRel: string | null = null
  let lastRel: string | null = null
  if (!ffmpegPath) {
    warnings.push('未登记 FFmpeg，候选已采用但没有自动抽首尾帧，音频按混音模式处理；旧首尾帧引用已解除')
  } else {
    try {
      const extracted = await extractShotVideoFrames(db, ffmpegPath, projectId, outlineId, videoAbs)
      firstRel = extracted.firstRel
      lastRel = extracted.lastRel
      warnings.push(...extracted.warnings)
    } catch (error: any) {
      warnings.push(`自动抽首尾帧失败：${error?.message || error}`)
    }
  }
  return {
    resultId,
    outlineId,
    relPath: String(row.rel_path),
    platform: row.platform ? String(row.platform) : null,
    durationMs,
    firstRel,
    lastRel,
    trimmed,
    warnings
  }
}
