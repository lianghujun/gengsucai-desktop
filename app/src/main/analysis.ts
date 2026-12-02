import fs from 'node:fs'
import path from 'node:path'
import { nativeImage } from 'electron'
import { zipSync } from 'fflate'
import { LibraryDB, readDictionary } from './db'
import { scanComponents } from './components'
import { probeMedia, detectShots, extractFrame, composeContactSheet, aspectLabel, resolutionLabel } from './ffmpeg'
import {
  ensureEngine, analyzeFrame, analyzeText, summarizeVideo, refineScript, reconcileRoles, aggregateTags, engineInfo,
  PROMPT_VERSION, SCHEMA_VERSION, type EngineRuntime, type ScriptRefineResult
} from './vlm'
import { runAudioPipeline } from './audio'
import { enqueueTask, cancelTasks, getTasks, type TaskPriority } from './tasks'
import type {
  AnalysisBundle, AnalysisEvent, AnalysisStatus, AssetDetail, QualityTier, SettingsState, ShotRow,
  TranscriptSegment, AudioEvent, SceneRow
} from '../shared/types'

export interface LibRef { root: string; db: LibraryDB; name: string }

type Emit = (ev: AnalysisEvent) => void

const controllers = new Map<number, AbortController>()
let activeRun: { db: LibraryDB; id: number } | null = null

export function analysisActive(): boolean {
  return getTasks().some(task => task.kind === 'analysis' && (task.status === 'queued' || task.status === 'running'))
}

export function enqueueAnalysis(lib: LibRef, assetId: number, settings: SettingsState, emit: Emit, force = false, priority: TaskPriority = 'background'): void {
  if (getTasks().some(task => task.kind === 'analysis' && task.assetId === assetId && (task.status === 'queued' || task.status === 'running'))) return
  const name = lib.db.detail(assetId)?.name || `素材 ${assetId}`
  const controller = new AbortController()
  const task = enqueueTask({
    kind: 'analysis',
    label: `分析 ${name}`,
    detail: '素材分析',
    priority,
    resource: 'llm',
    modelKey: `llm:${settings.quality}`,
    assetId,
    run: async context => {
      controllers.set(assetId, controller)
      try {
        await analyzeAsset(
          lib, assetId, settings,
          event => { context.update(event.progress, event.stage); emit(event) },
          force, controller.signal
        )
      } catch (err: any) {
        const msg = err?.message || '分析失败'
        const run = lib.db.latestRun(assetId)
        if (run && run.status === 'running') {
          lib.db.updateRun(run.id, { status: 'failed', error: msg, finished: true })
        } else {
          lib.db.createRun(assetId)
          const latest = lib.db.latestRun(assetId)
          if (latest) lib.db.updateRun(latest.id, { status: 'failed', error: msg, finished: true })
        }
        emit({ assetId, status: 'failed', stage: '失败', progress: 100, error: msg })
        throw err
      } finally {
        controllers.delete(assetId)
      }
    },
    cancel: () => controller.abort()
  })
  task.catch(() => {})
}

export function isAnalysisActive(assetId: number): boolean {
  return controllers.has(assetId) || getTasks().some(task => task.kind === 'analysis' && task.assetId === assetId && (task.status === 'queued' || task.status === 'running'))
}

export function cancelAnalysis(assetId: number): boolean {
  return cancelTasks(task => task.kind === 'analysis' && task.assetId === assetId) > 0
}

export function resetAnalysis(): void {
  for (const controller of controllers.values()) controller.abort()
  controllers.clear()
  cancelTasks(task => task.kind === 'analysis')
}

function progress(emit: Emit, assetId: number, status: AnalysisStatus, stage: string, pct: number, error: string | null = null): void {
  const p = Math.round(pct)
  if (activeRun) activeRun.db.updateRun(activeRun.id, { stage, progress: p, status: status === 'running' ? 'running' : undefined, error })
  emit({ assetId, status, stage, progress: p, error })
}

function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
}

export function analysisDir(root: string, sha: string): string {
  return path.join(root, 'analysis', sha)
}

function shotlistPayload(lib: LibRef, assetId: number, detail: AssetDetail, bundle: AnalysisBundle) {
  const shots = bundle.shots.map(s => ({
    index: s.idx,
    startMs: s.startMs,
    endMs: s.endMs,
    durationMs: s.endMs - s.startMs,
    frame: s.frameRel,
    shotSize: (s.semantic.camera_size || []).join('、') || null,
    shotSizes: s.semantic.camera_size || [],
    cameraMotion: (s.semantic.camera_motion || []).join('、') || null,
    description: s.description,
    characters: s.characters,
    confidence: s.confidence,
    tech: s.tech,
    semantic: s.semantic
  }))
  const firstTech = bundle.shots[0]?.tech
  return {
    schema: 'shotlist/v1',
    generatedAt: new Date().toISOString(),
    asset: {
      sha256: (lib.db.assetRow(assetId) || {} as any).sha256,
      name: detail.name,
      title: detail.title,
      durationMs: detail.durationMs,
      resolution: detail.resolution,
      fps: detail.fps,
      width: firstTech?.width ?? null,
      height: firstTech?.height ?? null
    },
    analysis: bundle.run ? {
      id: bundle.run.id,
      engine: bundle.run.engine,
      engineVersion: bundle.run.engineVersion,
      model: bundle.run.model,
      quant: bundle.run.quant,
      schemaVer: SCHEMA_VERSION,
      promptVer: PROMPT_VERSION,
      finishedAt: bundle.run.finishedAt
    } : null,
    summary: bundle.aiSummary,
    cast: bundle.cast,
    scenes: bundle.scenes.map(s => ({
      index: s.idx, startMs: s.startMs, endMs: s.endMs,
      location: s.location, timeOfDay: s.timeOfDay, summary: s.summary, characters: s.characters
    })),
    shots,
    transcript: bundle.transcript.map(t => ({
      startMs: t.startMs, endMs: t.endMs, speaker: t.speaker, text: t.text, kind: t.kind, confidence: t.confidence
    })),
    audio: bundle.audio.map(a => ({
      startMs: a.startMs, endMs: a.endMs, kind: a.kind, label: a.label, confidence: a.confidence
    }))
  }
}

function screenplayMarkdown(detail: AssetDetail, bundle: AnalysisBundle): string {
  const lines: string[] = []
  const roleName = new Map(bundle.cast.map(r => [r.id, r.name]))
  const castText = (ids: string[]) => ids.map(id => roleName.has(id) ? `${id}（${roleName.get(id)}）` : id).join('、')
  const spokenLabel = (kind: string | null) => kind === 'narration' ? '旁白' : kind === 'dialogue' ? '台词' : '未分类'
  lines.push(`# ${detail.title || detail.name}`)
  lines.push('')
  lines.push(`- 素材：${detail.name}`)
  if (detail.durationMs) lines.push(`- 时长：${fmtDur(detail.durationMs)}`)
  if (bundle.run?.model) lines.push(`- 模型：${bundle.run.model}${bundle.run.quant ? ' · ' + bundle.run.quant : ''}`)
  lines.push('')
  if (bundle.aiSummary) {
    lines.push('## 内容摘要')
    lines.push('')
    lines.push(bundle.aiSummary)
    lines.push('')
  }
  if (bundle.cast.length) {
    lines.push('## 角色表')
    lines.push('')
    for (const r of bundle.cast) lines.push(`- ${r.id} · ${r.name}${r.description ? '：' + r.description : ''}`)
    lines.push('')
  }
  if (bundle.scenes.length) {
    lines.push('## 场次')
    lines.push('')
    for (const s of bundle.scenes) {
      lines.push(`### 第 ${s.idx} 场 · ${fmtDur(s.startMs)} - ${fmtDur(s.endMs)}`)
      lines.push('')
      if (s.location || s.timeOfDay) lines.push(`- 地点/时间：${[s.location, s.timeOfDay].filter(Boolean).join(' · ')}`)
      if (s.characters.length) lines.push(`- 角色：${castText(s.characters)}`)
      if (s.summary) lines.push(`- 摘要：${s.summary}`)
      lines.push('')
    }
  }
  lines.push('## 分镜表')
  lines.push('')
  lines.push('| # | 时间码 | 时长 | 角色 | 景别 | 运镜 | 画面 | 台词 |')
  lines.push('|---|---|---|---|---|---|---|---|')
  const transcript = bundle.transcript
  for (const s of bundle.shots) {
    const dlg = transcript.filter(t => t.startMs != null && t.startMs >= s.startMs && t.startMs < s.endMs).map(t => t.text).join(' ')
    lines.push(`| ${s.idx} | ${fmtDur(s.startMs)} - ${fmtDur(s.endMs)} | ${fmtDur(s.endMs - s.startMs)} | ${escapeCell(castText(s.characters))} | ${(s.semantic.camera_size || []).join('、')} | ${(s.semantic.camera_motion || []).join('、')} | ${escapeCell(s.description || '')} | ${escapeCell(dlg)} |`)
  }
  lines.push('')
  if (transcript.length) {
    lines.push('## 台词 / 旁白')
    lines.push('')
    for (const t of transcript) {
      const who = t.speaker ? `${castText([t.speaker])}：` : ''
      lines.push(`- ${fmtDur(t.startMs)} [${spokenLabel(t.kind)}] ${who}${t.text}`)
    }
    lines.push('')
  }
  if (bundle.audio.length) {
    lines.push('## 背景声')
    lines.push('')
    for (const a of bundle.audio.filter(a => a.kind === 'music' || a.kind === 'ambient')) {
      lines.push(`- ${fmtDur(a.startMs)} - ${fmtDur(a.endMs)} ${audioLabel(a.kind)}${a.label && a.label !== audioLabel(a.kind) ? '：' + a.label : ''}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

function audioLabel(k: string): string {
  return k === 'speech' ? '台词' : k === 'music' ? '音乐' : k === 'ambient' ? '背景音' : '静音'
}

function escapeCell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function fmtDur(ms: number | null): string {
  if (ms == null) return '--:--'
  const s = Math.max(0, Math.round(ms / 1000))
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0')
}

function buildScenes(shots: ShotRow[]): { idx: number; startMs: number; endMs: number; location: string | null; timeOfDay: string | null; summary: string | null; characters: string[]; confidence: number | null }[] {
  if (!shots.length) return []
  const keyOf = (s: ShotRow) => [
    (s.semantic.scene_place || [])[0] || '',
    (s.semantic.scene_space || [])[0] || '',
    (s.semantic.time_of_day || [])[0] || '',
    (s.semantic.era_scale || [])[0] || ''
  ].join('|')
  const groups: ShotRow[][] = []
  let cur: ShotRow[] = [shots[0]]
  for (let i = 1; i < shots.length; i++) {
    const prev = shots[i - 1]
    const same = keyOf(prev) === keyOf(shots[i]) && keyOf(shots[i]).replace(/\|/g, '') !== ''
    if (same && cur.length < 12) cur.push(shots[i])
    else { groups.push(cur); cur = [shots[i]] }
  }
  groups.push(cur)
  return groups.map((g, i) => {
    const first = g[0]
    return {
      idx: i + 1,
      startMs: first.startMs,
      endMs: g[g.length - 1].endMs,
      location: [(first.semantic.scene_space || [])[0], (first.semantic.scene_place || [])[0]].filter(Boolean).join(' · ') || null,
      timeOfDay: (first.semantic.time_of_day || [])[0] || null,
      summary: g.map(s => s.description).filter(Boolean).slice(0, 2).join('；').slice(0, 160) || null,
      characters: [],
      confidence: first.confidence
    }
  })
}

function scenesFromModel(refined: ScriptRefineResult, shots: ShotRow[]): {
  scenes: { idx: number; startMs: number; endMs: number; location: string | null; timeOfDay: string | null; summary: string | null; characters: string[]; confidence: number | null }[]
  groups: ShotRow[][]
  props: { space: string; place: string; time: string }[]
} | null {
  if (!refined.scenes.length || !shots.length) return null
  const ordered = [...shots].sort((a, b) => a.startMs - b.startMs)
  const pos = new Map(ordered.map((s, i) => [s.idx, i]))
  const used = new Set<number>()
  const parts: { rows: ShotRow[]; model: ScriptRefineResult['scenes'][number] }[] = []
  for (const r of refined.scenes) {
    const rows = r.shots.map(i => shots.find(s => s.idx === i)).filter((s): s is ShotRow => !!s).sort((a, b) => a.startMs - b.startMs)
    if (!rows.length || rows.some(s => used.has(s.idx))) return null
    const indexes = rows.map(s => pos.get(s.idx)!)
    if (indexes[indexes.length - 1] - indexes[0] + 1 !== indexes.length) return null
    for (const s of rows) used.add(s.idx)
    parts.push({ rows, model: r })
  }
  if (used.size !== shots.length) return null
  parts.sort((a, b) => a.rows[0].startMs - b.rows[0].startMs)
  const groups = parts.map(p => p.rows)
  const props = parts.map(p => {
    const first = p.rows[0]
    return {
      space: p.model.space || (first.semantic.scene_space || [])[0] || '',
      place: p.model.place || (first.semantic.scene_place || [])[0] || '',
      time: p.model.timeOfDay || (first.semantic.time_of_day || [])[0] || ''
    }
  })
  const scenes = parts.map((p, i) => {
    const first = p.rows[0]
    const last = p.rows[p.rows.length - 1]
    const { space, place, time } = props[i]
    return {
      idx: i + 1,
      startMs: first.startMs,
      endMs: last.endMs,
      location: [space, place].filter(Boolean).join(' · ') || null,
      timeOfDay: time || null,
      summary: p.model.summary || null,
      characters: p.model.characters,
      confidence: first.confidence
    }
  })
  return { scenes, groups, props }
}

function applyTags(db: LibraryDB, assetId: number, tags: Record<string, string[]>): void {
  db.clearAiTags(assetId)
  for (const [group, values] of Object.entries(tags)) {
    for (const v of values) db.addAutoTag(assetId, group, v)
  }
}

async function analyzeVideo(
  lib: LibRef,
  assetId: number,
  settings: SettingsState,
  emit: Emit,
  force: boolean,
  signal: AbortSignal,
  runId: number,
  priorShots: ShotRow[],
  priorTranscript: TranscriptSegment[],
  priorAudio: AudioEvent[],
  priorScenes: SceneRow[]
): Promise<void> {
  const detail = lib.db.detail(assetId)
  const row = lib.db.assetRow(assetId)
  if (!detail || !row) throw new Error('素材不存在')
  const locks = lib.db.assetLocks(assetId)

  const structureReuse = locks.structure && priorShots.length > 0 &&
    priorShots.every(s => !!s.frameRel && fs.existsSync(path.join(lib.root, s.frameRel)))
  const report = await scanComponents(settings)
  const ffmpeg = settings.ffmpegPath || report.active.ffmpeg
  const ffprobe = report.active.ffprobe
  const needProbe = !structureReuse || !detail.durationMs
  const needFfmpeg = !structureReuse || !locks.audio
  if (needFfmpeg && !ffmpeg) throw new Error('没有可用的 FFmpeg/ffprobe，请先在设置 → 存储中检测或下载')
  if (needProbe && !ffprobe) throw new Error('没有可用的 ffprobe，请先在设置 → 存储中检测或下载')

  let durationMs = detail.durationMs
  let probed: any = null
  if (needProbe) {
    progress(emit, assetId, 'running', '读取媒体信息', 4)
    const probe = await probeMedia(ffprobe, path.join(lib.root, row.relPath))
    probed = probe
    lib.db.updateAssetProbe(assetId, {
      durationMs: probe.durationMs, width: probe.width, height: probe.height, fps: probe.fps,
      container: probe.container, codec: probe.codec,
      resolution: resolutionLabel(probe.width, probe.height), aspectRatio: aspectLabel(probe.width, probe.height),
      bitrateKbps: probe.bitrateKbps, colorSpace: probe.colorSpace,
      audioChannels: probe.audioChannels, audioSampleRate: probe.audioSampleRate
    })
    durationMs = probe.durationMs
  }
  if (!durationMs) throw new Error('无法读取视频时长')

  const dir = analysisDir(lib.root, row.sha256)
  const framesDir = path.join(dir, 'frames')
  const dictionary = lib.db.dict
  let shots: ShotRow[] = []
  let tech: ShotRow['tech']

  if (structureReuse) {
    progress(emit, assetId, 'running', '复用分镜与抽帧', 26)
    tech = priorShots[0].tech
    lib.db.db.prepare('DELETE FROM frames WHERE asset_id = ?').run(assetId)
    fs.mkdirSync(framesDir, { recursive: true })
    const copied = priorShots.map(s => ({
      idx: s.idx, startMs: s.startMs, endMs: s.endMs, frameRel: s.frameRel, tech: s.tech,
      semantic: locks.metadata ? s.semantic : {},
      description: locks.metadata ? s.description : null,
      characters: locks.metadata ? s.characters : [],
      confidence: locks.metadata ? s.confidence : null,
      lockedFields: s.lockedFields
    }))
    const shotIds = lib.db.insertShots(runId, assetId, copied)
    for (let i = 0; i < copied.length; i++) {
      const s = copied[i]
      if (!s.frameRel) continue
      try {
        const st = fs.statSync(path.join(lib.root, s.frameRel))
        const mid = Math.max(s.startMs, Math.round((s.startMs + s.endMs) / 2))
        lib.db.insertFrame(assetId, shotIds[i], s.frameRel, mid, 'key', s.tech.width, s.tech.height, st.size)
      } catch {}
    }
    shots = lib.db.getShots(assetId)
    progress(emit, assetId, 'running', '分镜已锁定', 30)
  } else {
    progress(emit, assetId, 'running', '检测镜头', 10)
    const spans = await detectShots({
      ffmpeg: ffmpeg!, file: path.join(lib.root, row.relPath), durationMs,
      options: settings.analysisOptions,
      signal, onProgress: p => progress(emit, assetId, 'running', '检测镜头', 10 + p * 0.15)
    })
    if (!spans.length) throw new Error('没有检测到可用镜头')
    lib.db.db.prepare('DELETE FROM frames WHERE asset_id = ?').run(assetId)
    fs.rmSync(framesDir, { recursive: true, force: true })
    fs.mkdirSync(framesDir, { recursive: true })
    tech = {
      width: probed?.width ?? null, height: probed?.height ?? null, fps: probed?.fps ?? detail.fps ?? null,
      codec: probed?.codec ?? detail.codec ?? null, bitrateKbps: probed?.bitrateKbps ?? detail.bitrateKbps ?? null
    }
    const shotIds = lib.db.insertShots(runId, assetId, spans.map(s => ({
      idx: s.index, startMs: s.startMs, endMs: s.endMs, frameRel: null,
      tech, semantic: {}, description: null, confidence: null
    })))
    progress(emit, assetId, 'running', '抽取代表帧', 26)
    for (let i = 0; i < spans.length; i++) {
      if (signal.aborted) throw new Error('已取消')
      const span = spans[i]
      const mid = Math.max(span.startMs, Math.round((span.startMs + span.endMs) / 2))
      const name = `shot-${String(span.index).padStart(4, '0')}.jpg`
      const outAbs = path.join(framesDir, name)
      const ok = await extractFrame({ ffmpeg: ffmpeg!, file: path.join(lib.root, row.relPath), tsMs: mid, outAbs, width: settings.analysisOptions.frameWidth, signal })
      if (ok) {
        const rel = path.relative(lib.root, outAbs).split(path.sep).join('/')
        const st = fs.statSync(outAbs)
        lib.db.insertFrame(assetId, shotIds[i], rel, mid, 'key', tech.width, tech.height, st.size)
        lib.db.setShotFrame(shotIds[i], rel)
      }
      progress(emit, assetId, 'running', '抽取代表帧', 26 + ((i + 1) / spans.length) * 4)
    }
    shots = lib.db.getShots(assetId)
    if (locks.metadata) {
      for (const s of shots) {
        const prior = priorShots.find(p => p.idx === s.idx)
        if (prior) {
          lib.db.updateShot(assetId, s.id, { semantic: prior.semantic, description: prior.description, confidence: prior.confidence, lock: prior.lockedFields })
          lib.db.setShotCharacters(s.id, prior.characters || [])
        }
      }
      shots = lib.db.getShots(assetId)
    }
  }

  let engine: EngineRuntime | null = null
  let engineError: string | null = null
  let vlmFailed = 0
  if (!locks.metadata) {
    try {
      engine = await ensureEngine(settings, report, signal)
    } catch (e: any) {
      engineError = e?.message || '视觉模型不可用'
    }
    if (engine) {
      const info = engineInfo(engine)
      const quant = (/(Q\d(?:_[A-Z0-9]+)+|F16|BF16|F32|Q8_0)/i.exec(info.model) || [])[1] || null
      const enginePath = settings.llamaPath || report.active.llama
      lib.db.updateRun(runId, {
        engine: info.label,
        engineVersion: enginePath ? path.basename(enginePath) : (engine.external ? '外部服务' : null),
        model: info.model,
        quant
      })
      for (let i = 0; i < shots.length; i++) {
        if (signal.aborted) throw new Error('已取消')
        const s = shots[i]
        const frameAbs = s.frameRel ? path.join(lib.root, s.frameRel) : null
        if (!frameAbs || !fs.existsSync(frameAbs)) { vlmFailed++; continue }
        try {
          const res = await analyzeFrame(engine, dictionary, frameAbs, 'video', signal, { requiredGroups: settings.requiredGroups, extraInstructions: settings.promptExtras?.frame })
          if (!res.description && !Object.keys(res.semantic).length) { vlmFailed++; continue }
          const prior = priorShots.find(p => p.idx === s.idx)
          if (prior && prior.lockedFields.length) {
            const semantic = { ...res.semantic }
            for (const key of prior.lockedFields) {
              if (key === 'description') continue
              if (prior.semantic[key]?.length) semantic[key] = prior.semantic[key]
              else delete semantic[key]
            }
            const description = prior.lockedFields.includes('description') ? prior.description : (res.description || null)
            lib.db.updateShot(assetId, s.id, { semantic, description, confidence: prior.confidence ?? res.confidence, lock: prior.lockedFields })
          } else {
            lib.db.setShotSemantic(s.id, res.semantic, res.description || null, res.confidence)
          }
        } catch {
          vlmFailed++
        }
        progress(emit, assetId, 'running', '视觉语义标注', 30 + ((i + 1) / shots.length) * 50)
      }
      shots = lib.db.getShots(assetId)
      applyTags(lib.db, assetId, aggregateTags(shots.map(s => ({ semantic: s.semantic, confidence: s.confidence })), settings.tagThreshold))
    } else {
      lib.db.updateRun(runId, { engine: '未配置', error: engineError })
    }
  }

  if (!locks.summary) {
    let sumEngine: EngineRuntime | null = engine
    if (!sumEngine && !engineError && shots.some(s => s.description)) {
      try { sumEngine = await ensureEngine(settings, report, signal) } catch {}
    }
    if (sumEngine) {
      if (!engine) {
        const info = engineInfo(sumEngine)
        const quant = (/(Q\d(?:_[A-Z0-9]+)+|F16|BF16|F32|Q8_0)/i.exec(info.model) || [])[1] || null
        const enginePath = settings.llamaPath || report.active.llama
        lib.db.updateRun(runId, {
          engine: info.label,
          engineVersion: enginePath ? path.basename(enginePath) : (sumEngine.external ? '外部服务' : null),
          model: info.model,
          quant
        })
      }
      progress(emit, assetId, 'running', '生成摘要', 84)
      const summary = await summarizeVideo(sumEngine, shots.map(s => ({ description: s.description, semantic: s.semantic, startMs: s.startMs })), { name: detail.name, durationMs }, dictionary, signal, settings.promptExtras?.summary)
      if (summary) lib.db.setAiSummary(assetId, summary, engineInfo(sumEngine).model)
    }
  }

  if (locks.audio) {
    progress(emit, assetId, 'running', '复用台词与背景音', 88)
    lib.db.replaceTranscript(assetId, runId, priorTranscript.map(t => ({ startMs: t.startMs, endMs: t.endMs, speaker: t.speaker, text: t.text, kind: t.kind, confidence: t.confidence })))
    lib.db.replaceAudioEvents(assetId, runId, priorAudio.map(a => ({ startMs: a.startMs, endMs: a.endMs, kind: a.kind, label: a.label, confidence: a.confidence })))
  } else {
    progress(emit, assetId, 'running', '分析声音', 88)
    try {
      if (ffmpeg) {
        const audio = await runAudioPipeline({ lib, assetId, runId, settings, report, signal, ffmpeg })
        lib.db.replaceTranscript(assetId, runId, audio.transcript.map(t => ({ startMs: t.startMs, endMs: t.endMs, speaker: t.speaker, text: t.text, kind: null, confidence: t.confidence })))
        lib.db.replaceAudioEvents(assetId, runId, audio.events.map(a => ({ startMs: a.startMs, endMs: a.endMs, kind: a.kind, label: a.label, confidence: a.confidence })))
      } else {
        lib.db.replaceTranscript(assetId, runId, priorTranscript.map(t => ({ startMs: t.startMs, endMs: t.endMs, speaker: t.speaker, text: t.text, kind: t.kind, confidence: t.confidence })))
        lib.db.replaceAudioEvents(assetId, runId, priorAudio.map(a => ({ startMs: a.startMs, endMs: a.endMs, kind: a.kind, label: a.label, confidence: a.confidence })))
      }
    } catch {
      lib.db.replaceTranscript(assetId, runId, priorTranscript.map(t => ({ startMs: t.startMs, endMs: t.endMs, speaker: t.speaker, text: t.text, kind: t.kind, confidence: t.confidence })))
      lib.db.replaceAudioEvents(assetId, runId, priorAudio.map(a => ({ startMs: a.startMs, endMs: a.endMs, kind: a.kind, label: a.label, confidence: a.confidence })))
    }
  }

  let finalScenes = buildScenes(shots)
  if (locks.metadata && priorScenes.length) {
    finalScenes = priorScenes.map(s => ({
      idx: s.idx, startMs: s.startMs, endMs: s.endMs, location: s.location,
      timeOfDay: s.timeOfDay, summary: s.summary, characters: s.characters, confidence: s.confidence
    }))
  }
  if (!locks.metadata && engine && shots.some(s => s.description)) {
    progress(emit, assetId, 'running', '整理角色与场次', 92)
    const transcriptNow = lib.db.getTranscript(assetId)
    let sheet: { file: string; shots: number[] } | undefined
    if (ffmpeg) {
      const sampled = shots.filter(s => s.frameRel && fs.existsSync(path.join(lib.root, s.frameRel)))
      const step = Math.max(1, Math.ceil(sampled.length / 9))
      const frames = sampled.filter((_, i) => i % step === 0).slice(0, 9)
      if (frames.length >= 2) {
        const sheetFile = path.join(dir, `.contact-${runId}.jpg`)
        const ok = await composeContactSheet({
          ffmpeg,
          files: frames.map(s => path.join(lib.root, s.frameRel!)),
          out: sheetFile,
          cols: 3,
          signal
        })
        if (ok) sheet = { file: sheetFile, shots: frames.map(s => s.idx) }
      }
    }
    try {
      const refined = await refineScript(engine, {
        shots: shots.map(s => ({ idx: s.idx, startMs: s.startMs, description: s.description, semantic: s.semantic })),
        transcript: transcriptNow.map(t => ({ startMs: t.startMs, text: t.text })),
        sheet
      }, signal, settings.promptExtras?.script)
      if (refined) {
        const preChars = new Map(refined.shots.map(s => [s.index, s.characters]))
        if (refined.cast.length > 1 && sheet) {
          const labels = sheet.shots.map(idx => `镜头${idx}（${(preChars.get(idx) || []).join('、') || '无角色'}）`)
          const pairs = await reconcileRoles(engine, sheet.file, labels, signal)
          if (pairs.length) {
            const co = new Set<string>()
            for (const s of refined.shots) {
              for (let i = 0; i < s.characters.length; i++) {
                for (let j = i + 1; j < s.characters.length; j++) co.add([s.characters[i], s.characters[j]].sort().join('|'))
              }
            }
            const raw = new Map<string, string>()
            for (const p of pairs) {
              if (co.has([p.from, p.to].sort().join('|'))) continue
              raw.set(p.from, p.to)
            }
            const resolve = (id: string): string => {
              let cur = id
              for (let i = 0; i < 8 && raw.has(cur); i++) cur = raw.get(cur)!
              return cur
            }
            const flat = new Map<string, string>()
            for (const from of raw.keys()) {
              const to = resolve(from)
              if (to !== from) flat.set(from, to)
            }
            if (flat.size) {
              const remap = (id: string) => flat.get(id) || id
              const rewrite = (text: string) => {
                let out = text
                for (const [from, to] of flat) out = out.replace(new RegExp(from + '(?![A-Z0-9])', 'g'), to)
                return out
              }
              refined.cast = refined.cast.filter(r => !flat.has(r.id))
              for (const s of refined.shots) {
                s.characters = [...new Set(s.characters.map(remap))]
                s.description = rewrite(s.description)
              }
              for (const s of refined.scenes) {
                s.characters = [...new Set(s.characters.map(remap))]
                s.summary = rewrite(s.summary)
              }
              for (const s of refined.spoken) if (s.speaker) s.speaker = remap(s.speaker)
            }
          }
        }
        lib.db.setCast(assetId, refined.cast)
        const shotsNow = lib.db.getShots(assetId)
        const shotChars = new Map(refined.shots.map(s => [s.index, s.characters]))
        const shotDesc = new Map(refined.shots.map(s => [s.index, s.description]))
        for (const s of shotsNow) {
          const chars = shotChars.get(s.idx)
          if (chars) lib.db.setShotCharacters(s.id, chars)
          const desc = shotDesc.get(s.idx)
          if (desc && desc !== s.description) lib.db.setShotDescription(s.id, desc)
        }
        const ai = scenesFromModel(refined, lib.db.getShots(assetId))
        if (ai) {
          finalScenes = ai.scenes
          for (let i = 0; i < ai.groups.length; i++) {
            const { space, place, time } = ai.props[i]
            for (const row of ai.groups[i]) {
              const semantic = { ...row.semantic }
              const set = (key: string, value: string | undefined) => {
                if (!value || row.lockedFields.includes(key)) return
                semantic[key] = [value]
              }
              set('scene_space', space)
              set('scene_place', place)
              set('time_of_day', time)
              lib.db.updateShot(assetId, row.id, { semantic })
            }
          }
          shots = lib.db.getShots(assetId)
          applyTags(lib.db, assetId, aggregateTags(shots.map(s => ({ semantic: s.semantic, confidence: s.confidence })), settings.tagThreshold))
        }
        const spoken = new Map(refined.spoken.map(s => [s.index - 1, s]))
        for (let i = 0; i < transcriptNow.length; i++) {
          const r = spoken.get(i)
          if (r) lib.db.updateTranscriptAnnotation(transcriptNow[i].id, r.kind, r.speaker)
        }
        shots = lib.db.getShots(assetId)
      }
    } catch (e: any) {
      if (signal.aborted) throw e
    } finally {
      if (sheet) fs.rmSync(sheet.file, { force: true })
    }
  }
  const characterShots = lib.db.getShots(assetId)
  finalScenes = finalScenes.map(sc => {
    const characters: string[] = []
    const descriptions: string[] = []
    for (const s of characterShots) {
      if (s.startMs < sc.startMs || s.startMs >= sc.endMs) continue
      for (const id of s.characters) if (!characters.includes(id)) characters.push(id)
      if (s.description) descriptions.push(s.description)
    }
    let summary = sc.summary
    if (characters.length && (!summary || !characters.every(id => summary!.includes(id)))) {
      const picked: string[] = []
      for (const id of characters) {
        const d = descriptions.find(x => x.includes(id))
        if (d && !picked.includes(d)) picked.push(d)
      }
      if (!picked.length) picked.push(...descriptions.slice(0, 2))
      const fallback = picked.join('；').slice(0, 240)
      if (fallback) summary = fallback
    }
    return { ...sc, characters, summary }
  })
  lib.db.replaceScenes(runId, assetId, finalScenes)

  progress(emit, assetId, 'running', '整理分镜', 96)
  const freshDetail = lib.db.detail(assetId)!
  const bundle = lib.db.getBundle(assetId)!
  writeJson(path.join(dir, 'shots.json'), shotlistPayload(lib, assetId, freshDetail, bundle))
  writeJson(path.join(dir, 'screenplay.json'), {
    schema: 'screenplay/v1',
    asset: { sha256: row.sha256, name: freshDetail.name, durationMs: freshDetail.durationMs },
    cast: bundle.cast,
    scenes: bundle.scenes,
    shots: bundle.shots.map(s => ({ index: s.idx, startMs: s.startMs, endMs: s.endMs, frame: s.frameRel, semantic: s.semantic, description: s.description, characters: s.characters, confidence: s.confidence })),
    transcript: bundle.transcript,
    audio: bundle.audio
  })

  const metaOk = locks.metadata || !!engine
  const status: AnalysisStatus = vlmFailed > 0 || !metaOk ? 'partial' : 'done'
  const error = !metaOk ? engineError : vlmFailed ? `${vlmFailed} 个镜头语义标注失败` : null
  lib.db.updateRun(runId, { status, stage: '完成', progress: 100, finished: true, error })
  emit({ assetId, status, stage: '完成', progress: 100, error })
}

async function analyzeImage(lib: LibRef, assetId: number, settings: SettingsState, emit: Emit, runId: number, signal: AbortSignal): Promise<void> {
  const detail = lib.db.detail(assetId)
  const row = lib.db.assetRow(assetId)
  if (!detail || !row) throw new Error('素材不存在')
  const locks = lib.db.assetLocks(assetId)
  if (locks.metadata && locks.summary) {
    lib.db.updateRun(runId, { status: 'done', stage: '完成', progress: 100, finished: true })
    emit({ assetId, status: 'done', stage: '已锁定，跳过', progress: 100, error: null })
    return
  }
  const report = await scanComponents(settings)
  let engine: EngineRuntime | null = null
  let engineError: string | null = null
  try { engine = await ensureEngine(settings, report, signal) } catch (e: any) { engineError = e?.message || '视觉模型不可用' }
  if (!engine) {
    lib.db.updateRun(runId, { status: 'partial', stage: '完成', progress: 100, finished: true, error: engineError, engine: '未配置' })
    emit({ assetId, status: 'partial', stage: '完成', progress: 100, error: engineError })
    return
  }
  progress(emit, assetId, 'running', '视觉语义标注', 20)
  const abs = path.join(lib.root, row.relPath)
  const dir = analysisDir(lib.root, row.sha256)
  let input = abs
  try {
    const img = nativeImage.createFromPath(abs)
    if (!img.isEmpty()) {
      const resized = img.resize({ width: 768, quality: 'good' })
      input = path.join(dir, 'image-768.jpg')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(input, resized.toJPEG(82))
    }
  } catch {}
  const res = await analyzeFrame(engine, lib.db.dict, input, 'image', signal, { requiredGroups: settings.requiredGroups, extraInstructions: settings.promptExtras?.frame })
  if (input !== abs) { try { fs.rmSync(input, { force: true }) } catch {} }
  if (!res.description && !Object.keys(res.semantic).length) throw new Error('模型没有返回有效标注')
  const info = engineInfo(engine)
  const quant = (/(Q\d(?:_[A-Z0-9]+)+|F16|BF16|F32|Q8_0)/i.exec(info.model) || [])[1] || null
  const enginePath = settings.llamaPath || report.active.llama
  lib.db.updateRun(runId, { engine: info.label, engineVersion: enginePath ? path.basename(enginePath) : (engine.external ? '外部服务' : null), model: info.model, quant, status: 'running' })
  const tags: Record<string, string[]> = {}
  if (!locks.metadata && res.confidence >= settings.tagThreshold) for (const [k, v] of Object.entries(res.semantic)) tags[k] = v
  if (!locks.metadata) applyTags(lib.db, assetId, tags)
  const summary = res.description || res.summary || ''
  if (!locks.summary && summary) lib.db.setAiSummary(assetId, summary, info.model)
  const outDir = analysisDir(lib.root, row.sha256)
  if (!locks.metadata) writeJson(path.join(outDir, 'image.json'), { schema: 'image-analysis/v1', description: summary, semantic: res.semantic, confidence: res.confidence, model: info.model })
  lib.db.updateRun(runId, { status: 'done', stage: '完成', progress: 100, finished: true })
  emit({ assetId, status: 'done', stage: '完成', progress: 100, error: null })
}

async function analyzeTextAsset(lib: LibRef, assetId: number, settings: SettingsState, emit: Emit, runId: number, signal: AbortSignal): Promise<void> {
  const detail = lib.db.detail(assetId)
  if (!detail) throw new Error('素材不存在')
  const locks = lib.db.assetLocks(assetId)
  if (locks.metadata && locks.summary) {
    lib.db.updateRun(runId, { status: 'done', stage: '完成', progress: 100, finished: true })
    emit({ assetId, status: 'done', stage: '已锁定，跳过', progress: 100, error: null })
    return
  }
  const report = await scanComponents(settings)
  let engine: EngineRuntime | null = null
  let engineError: string | null = null
  try { engine = await ensureEngine(settings, report, signal) } catch (e: any) { engineError = e?.message || '视觉模型不可用' }
  progress(emit, assetId, 'running', '文本标注', 20)
  const res = await analyzeText(engine, lib.db.dict, detail.text || detail.title || '', signal, { requiredGroups: settings.requiredGroups, extraInstructions: settings.promptExtras?.text })
  if (engine) {
    const info = engineInfo(engine)
    const quant = (/(Q\d(?:_[A-Z0-9]+)+|F16|BF16|F32|Q8_0)/i.exec(info.model) || [])[1] || null
    const enginePath = settings.llamaPath || report.active.llama
    lib.db.updateRun(runId, { engine: info.label, engineVersion: enginePath ? path.basename(enginePath) : (engine.external ? '外部服务' : null), model: info.model, quant, status: 'running' })
    const tags: Record<string, string[]> = {}
    if (!locks.metadata && res.confidence >= settings.tagThreshold) for (const [k, v] of Object.entries(res.semantic)) tags[k] = v
    if (!locks.metadata) applyTags(lib.db, assetId, tags)
    if (!locks.summary && res.description) lib.db.setAiSummary(assetId, res.description, info.model)
    const row = lib.db.assetRow(assetId)
    if (!locks.metadata && row) writeJson(path.join(analysisDir(lib.root, row.sha256), 'text.json'), { schema: 'text-analysis/v1', description: res.description, semantic: res.semantic, confidence: res.confidence, model: info.model })
    lib.db.updateRun(runId, { status: 'done', stage: '完成', progress: 100, finished: true })
    emit({ assetId, status: 'done', stage: '完成', progress: 100, error: null })
  } else {
    if (!locks.summary && res.description) lib.db.setAiSummary(assetId, res.description, '规则')
    lib.db.updateRun(runId, { status: 'partial', stage: '完成', progress: 100, finished: true, error: engineError, engine: '未配置' })
    emit({ assetId, status: 'partial', stage: '完成', progress: 100, error: engineError })
  }
}

export async function analyzeAsset(lib: LibRef, assetId: number, settings: SettingsState, emit: Emit, force: boolean, signal: AbortSignal): Promise<void> {
  const row = lib.db.assetRow(assetId)
  if (!row) throw new Error('素材不存在')
  const latest = lib.db.latestRun(assetId)
  if (!force && latest && latest.status === 'done') {
    emit({ assetId, status: 'done', stage: '已是最新', progress: 100, error: null })
    return
  }
  const priorShots = lib.db.getShots(assetId)
  const priorTranscript = lib.db.getTranscript(assetId)
  const priorAudio = lib.db.getAudioEvents(assetId)
  const priorScenes = lib.db.getScenes(assetId)
  const runId = lib.db.createRun(assetId, { quality: settings.quality })
  activeRun = { db: lib.db, id: runId }
  emit({ assetId, status: 'running', stage: '准备', progress: 2, error: null })
  lib.db.updateRun(runId, { stage: '准备', progress: 2 })
  try {
    if (row.kind === 'video') await analyzeVideo(lib, assetId, settings, emit, force, signal, runId, priorShots, priorTranscript, priorAudio, priorScenes)
    else if (row.kind === 'image') await analyzeImage(lib, assetId, settings, emit, runId, signal)
    else await analyzeTextAsset(lib, assetId, settings, emit, runId, signal)
  } catch (e: any) {
    const msg = e?.message || '分析失败'
    const run = lib.db.getRun(runId)
    if (run && run.status === 'running') lib.db.updateRun(runId, { status: 'failed', stage: '失败', progress: 100, error: msg, finished: true })
    emit({ assetId, status: 'failed', stage: '失败', progress: 100, error: msg })
    throw e
  } finally {
    activeRun = null
  }
}

export function getExportPayload(lib: LibRef, assetId: number): { base: string; json: string; markdown: string; zip: Buffer; kind: string } | null {
  const detail = lib.db.detail(assetId)
  const bundle = lib.db.getBundle(assetId)
  const row = lib.db.assetRow(assetId)
  if (!detail || !bundle || !row) return null
  const base = (detail.title || detail.name || 'asset').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)
  const payload = shotlistPayload(lib, assetId, detail, bundle)
  const json = JSON.stringify(payload, null, 2)
  const markdown = screenplayMarkdown(detail, bundle)
  const screenplay = {
    schema: 'screenplay/v1',
    generatedAt: payload.generatedAt,
    asset: payload.asset,
    summary: payload.summary,
    analysis: payload.analysis,
    scenes: payload.scenes,
    shots: payload.shots.map(s => ({
      index: s.index, startMs: s.startMs, endMs: s.endMs, frame: s.frame,
      shotSize: s.shotSize, cameraMotion: s.cameraMotion, description: s.description,
      confidence: s.confidence, semantic: s.semantic
    })),
    transcript: payload.transcript,
    audio: payload.audio
  }
  const screenplayJson = JSON.stringify(screenplay, null, 2)
  const files: Record<string, Uint8Array> = {}
  const enc = new TextEncoder()
  files['manifest.json'] = enc.encode(JSON.stringify({
    schema: 'gengsucai-export/v1', generatedAt: new Date().toISOString(),
    asset: { sha256: row.sha256, name: detail.name },
    files: ['shots.json', 'screenplay.json', 'screenplay.md', 'frames/']
  }, null, 2))
  files['shots.json'] = enc.encode(json)
  files['screenplay.json'] = enc.encode(screenplayJson)
  files['screenplay.md'] = enc.encode(markdown)
  for (const s of bundle.shots) {
    if (!s.frameRel) continue
    const abs = path.join(lib.root, s.frameRel)
    try {
      files['frames/' + path.basename(s.frameRel)] = new Uint8Array(fs.readFileSync(abs))
    } catch {}
  }
  const zip = Buffer.from(zipSync(files, { level: 6 }))
  return { base, json, markdown, zip, kind: detail.kind }
}