import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { aiProjectTypeInfo } from '../shared/ai'
import type {
  AiEditBundle,
  AiOutlineBundle,
  AiReviewCoverage,
  AiReviewDecision,
  AiReviewFinding,
  AiReviewKind,
  AiReviewRun,
  AiReviewScope,
  AiReviewSeverity,
  AiReviewStatus
} from '../shared/ai'
import type { SettingsState } from '../shared/types'
import type { EditStore } from './edit'
import type { TimelineStore } from './timeline'
import { resolveAnalysisRuntime } from './analysis'
import { qcFindings } from './qc'
import { runGenerateChecks, type GenerateReviewShot } from './review-generate'
import { reviewImages } from './vlm'
import { parseList } from './json-util'
import { shotLabel } from './shot-label'
import { shotReviewFingerprint, shotUpstreamSignature } from './storyboard'

interface ReviewRow {
  id: number
  project_id: number
  session_id: string | null
  kind: string
  edit_version: number
  model: string | null
  findings_json: string
  warnings_json: string
  coverage_json?: string
  created_at: string
}

const SEVERITIES: AiReviewSeverity[] = ['blocking', 'important', 'suggestion']
const STATUSES: AiReviewStatus[] = ['open', 'waived', 'fixed']

function severity(value: unknown): AiReviewSeverity {
  return SEVERITIES.includes(value as AiReviewSeverity) ? value as AiReviewSeverity : 'suggestion'
}

function status(value: unknown): AiReviewStatus {
  return STATUSES.includes(value as AiReviewStatus) ? value as AiReviewStatus : 'open'
}

function findingKey(source: 'rule' | 'qc' | 'vision', index: number, code: string, shotId: number | null): string {
  return `${source}:${code}:${shotId ?? 'sequence'}:${index}`
}

function charCount(text: string): number {
  return text.replace(/\s+/g, '').length
}

function clock(ms: number): string {
  const tenths = Math.max(0, Math.round(ms / 100))
  const minutes = Math.floor(tenths / 600)
  const seconds = (tenths - minutes * 600) / 10
  return `${minutes}:${seconds.toFixed(1).padStart(4, '0')}`
}

export class ReviewStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly root: string,
    private readonly edit: EditStore,
    private readonly timeline: TimelineStore,
    private readonly outlineBundle: (projectId: number) => AiOutlineBundle | null = () => null
  ) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ai_review_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        session_id TEXT,
        kind TEXT NOT NULL DEFAULT 'edit',
        edit_version INTEGER NOT NULL,
        model TEXT,
        findings_json TEXT NOT NULL DEFAULT '[]',
        warnings_json TEXT NOT NULL DEFAULT '[]',
        coverage_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ai_review_decisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        run_id INTEGER NOT NULL,
        finding_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        reason TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        UNIQUE(project_id, run_id, finding_key)
      );
    `)
    const columns = (this.db.prepare('PRAGMA table_info(ai_review_runs)').all() as any[]).map(column => String(column.name))
    if (!columns.includes('kind')) {
      this.db.exec('DROP TABLE IF EXISTS ai_review_decisions; DROP TABLE IF EXISTS ai_review_runs;')
      this.db.exec(`
        CREATE TABLE ai_review_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL,
          session_id TEXT,
          kind TEXT NOT NULL DEFAULT 'edit',
          edit_version INTEGER NOT NULL,
          model TEXT,
          findings_json TEXT NOT NULL DEFAULT '[]',
          warnings_json TEXT NOT NULL DEFAULT '[]',
          coverage_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL
        );
        CREATE TABLE ai_review_decisions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL,
          run_id INTEGER NOT NULL,
          finding_key TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'open',
          reason TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL,
          UNIQUE(project_id, run_id, finding_key)
        );
      `)
    }
    const currentColumns = (this.db.prepare('PRAGMA table_info(ai_review_runs)').all() as any[]).map(column => String(column.name))
    if (!currentColumns.includes('session_id')) this.db.exec('ALTER TABLE ai_review_runs ADD COLUMN session_id TEXT')
    if (!currentColumns.includes('coverage_json')) this.db.exec("ALTER TABLE ai_review_runs ADD COLUMN coverage_json TEXT NOT NULL DEFAULT '[]'")
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_ai_review_runs_project ON ai_review_runs(project_id, kind, id DESC);')
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_ai_review_runs_session ON ai_review_runs(project_id, session_id, id DESC);')
  }

  private latestRow(projectId: number, runId?: number, kind?: AiReviewKind): ReviewRow | null {
    if (runId != null) {
      return (this.db.prepare('SELECT * FROM ai_review_runs WHERE project_id = ? AND id = ?').get(projectId, runId) as unknown as ReviewRow | undefined) || null
    }
    return (this.db.prepare('SELECT * FROM ai_review_runs WHERE project_id = ? AND kind = ? ORDER BY id DESC LIMIT 1').get(projectId, kind || 'edit') as unknown as ReviewRow | undefined) || null
  }

  private decisions(projectId: number, runId: number): AiReviewDecision[] {
    const rows = this.db.prepare('SELECT finding_key, status, reason, updated_at FROM ai_review_decisions WHERE project_id = ? AND run_id = ?').all(projectId, runId) as any[]
    return rows.map(row => ({
      findingKey: String(row.finding_key),
      status: status(row.status),
      reason: String(row.reason || ''),
      updatedAt: String(row.updated_at || '')
    }))
  }

  private shape(row: ReviewRow, currentEditVersion = this.edit.getBundle(row.project_id).version): AiReviewRun {
    const kind: AiReviewKind = row.kind === 'generate' ? 'generate' : 'edit'
    const findings = parseList<AiReviewFinding>(row.findings_json).map(item => ({
      ...item,
      severity: severity(item.severity)
    }))
    const decisions = this.decisions(row.project_id, row.id)
    const decisionMap = new Map(decisions.map(item => [item.findingKey, item.status]))
    const summary = {
      blocking: findings.filter(item => item.severity === 'blocking').length,
      important: findings.filter(item => item.severity === 'important').length,
      suggestion: findings.filter(item => item.severity === 'suggestion').length,
      openBlocking: findings.filter(item => item.severity === 'blocking' && (decisionMap.get(item.key) || 'open') === 'open').length
    }
    const sessionId = row.session_id || null
    const sessionTitle = sessionId
      ? String((this.db.prepare('SELECT title FROM ai_agent_sessions WHERE id = ? AND project_id = ?').get(sessionId, row.project_id) as { title?: string } | undefined)?.title || '')
      : ''
    return {
      id: row.id,
      projectId: row.project_id,
      sessionId,
      sessionTitle: sessionTitle || null,
      kind,
      editVersion: row.edit_version,
      stale: kind === 'edit' && Number(row.edit_version) !== currentEditVersion,
      model: row.model,
      createdAt: row.created_at,
      findings,
      decisions,
      warnings: parseList<string>(row.warnings_json),
      coverage: parseList<AiReviewCoverage>(row.coverage_json || '[]')
        .map(item => ({
          outlineId: Number(item?.outlineId),
          resultId: item?.resultId == null ? null : Number(item.resultId),
          fingerprint: item?.fingerprint == null ? null : String(item.fingerprint)
        }))
        .filter(item => Number.isInteger(item.outlineId) && item.outlineId > 0)
        .map(item => ({
          outlineId: item.outlineId,
          resultId: item.resultId != null && Number.isInteger(item.resultId) ? item.resultId : null,
          fingerprint: item.fingerprint || null
        })),
      summary
    }
  }

  getLatest(projectId: number, kind: AiReviewKind = 'edit'): AiReviewRun | null {
    const row = this.latestRow(projectId, undefined, kind)
    return row ? this.shape(row) : null
  }

  list(projectId: number, limit = 60): AiReviewRun[] {
    const rows = this.db.prepare('SELECT * FROM ai_review_runs WHERE project_id = ? ORDER BY id DESC LIMIT ?').all(projectId, Math.max(1, Math.min(200, Number(limit) || 60))) as unknown as ReviewRow[]
    const current = rows.length ? this.edit.getBundle(projectId).version : null
    return rows.map(row => this.shape(row, current ?? undefined))
  }

  get(projectId: number, runId: number): AiReviewRun | null {
    const row = this.latestRow(projectId, runId)
    return row ? this.shape(row) : null
  }

  private ruleFindings(projectId: number, bundle: AiEditBundle, warnings: string[]): AiReviewFinding[] {
    const out: AiReviewFinding[] = []
    let index = 0
    const checkOf: Record<string, string> = {
      'missing-material': '素材',
      'still-frame': '素材',
      'too-short': '时长',
      'duration-sparse': '时长',
      'silent-long': '时长',
      'speech-overflow': '字幕',
      'no-subtitle': '字幕',
      'no-audio': '声音',
      'audio-length': '声音',
      'transition-clamped': '转场',
      'transition-long': '转场',
      'transition-covers-dialogue': '转场'
    }
    const add = (severityValue: AiReviewSeverity, code: string, shotId: number | null, title: string, evidence: string, suggestion: string) => {
      out.push({
        key: findingKey('rule', index++, code, shotId),
        severity: severityValue,
        code,
        check: checkOf[code] || '剪辑',
        shotId,
        title,
        evidence,
        suggestion,
        confidence: 1,
        source: 'rule'
      })
    }
    let previousDurationMs = 0
    for (const [shotIndex, shot] of bundle.shots.entries()) {
      const label = shotLabel(shotIndex)
      if (shotIndex > 0 && shot.transition !== 'cut') {
        const shortSide = Math.min(previousDurationMs, shot.durationMs)
        if (shortSide > 0) {
          const span = Math.max(100, Math.min(Number(shot.transitionMs) || 350, 1500))
          if (span >= shortSide) {
            add('important', 'transition-clamped', shot.outlineId, label, `转场 ${shot.transition} ${span}ms 不短于相邻较短镜头 ${(shortSide / 1000).toFixed(1)}s，渲染会被截短到镜头内`, '缩短转场时长或改硬切，让转场落在相邻镜头之内')
          } else if (span > shortSide * 0.5) {
            add('suggestion', 'transition-long', shot.outlineId, label, `转场 ${shot.transition} ${span}ms 超过相邻较短镜头 ${(shortSide / 1000).toFixed(1)}s 的一半`, '确认转场节奏是否拖沓；需要更利落就缩短转场或改硬切')
          }
          const firstCue = shot.dialogue.find(cue => cue.startMs != null && Number.isFinite(Number(cue.startMs)) && Number(cue.startMs) >= 0)
          if (firstCue && Number(firstCue.startMs) < span) {
            add('suggestion', 'transition-covers-dialogue', shot.outlineId, label, `转场 ${span}ms 覆盖第一句台词起点 ${Number(firstCue.startMs)}ms`, '确认画面混合不遮口型或字幕起点；需要时缩短转场或改硬切')
          }
        }
      }
      const selected = shot.takes.find(take => take.resultId === shot.takeResultId)
      if (!selected && !shot.firstRel) {
        add('blocking', 'missing-material', shot.outlineId, label, '既没有选中的视频结果，也没有首帧', '先补视频结果或首帧，再参与审片')
        continue
      }
      if (!selected || selected.kind === 'image') {
        add('important', 'still-frame', shot.outlineId, label, '当前镜头使用图片/首帧静帧，成片不会有真实运动', '补一条视频结果，或确认这是有意使用的静帧')
      }
      if (shot.durationMs < 800) {
        add('important', 'too-short', shot.outlineId, label, `镜头只有 ${(shot.durationMs / 1000).toFixed(1)}s`, '延长镜头或删掉这一刀')
      }
      const text = shot.subtitle.replace(/\s+/g, '')
      if (text && charCount(text) / Math.max(0.5, shot.durationMs / 1000) > 4.8) {
        add('important', 'speech-overflow', shot.outlineId, label, `字幕 ${charCount(text)} 字 / ${(shot.durationMs / 1000).toFixed(1)}s，超过约 4.8 字/秒`, '延长镜头、删字或拆成两镜')
      } else if (text && charCount(text) / Math.max(0.5, shot.durationMs / 1000) < 1.4 && shot.durationMs > 5000) {
        add('suggestion', 'duration-sparse', shot.outlineId, label, `字幕 ${charCount(text)} 字 / ${(shot.durationMs / 1000).toFixed(1)}s，画面留白偏多`, '缩短镜头，或补动作与环境声撑住时长')
      } else if (!text && shot.durationMs > 8000) {
        add('suggestion', 'silent-long', shot.outlineId, label, `无台词镜头 ${(shot.durationMs / 1000).toFixed(1)}s`, '确认动作/环境叙事足够；否则缩短或增加切点')
      }
      if (!text) {
        add('suggestion', 'no-subtitle', shot.outlineId, label, '镜头没有字幕文本', '有台词时补字幕；纯视觉镜头可忽略')
      }
      previousDurationMs = shot.durationMs
    }
    const audio = this.timeline.getBundle(projectId)
    if (!audio.clips.some(clip => !clip.muted && !clip.missing && clip.outMs > clip.inMs)) {
      add('important', 'no-audio', null, '整片声音', '声音时间线没有可用的音频片段', '铺台词、环境或音乐；至少给一版可听的底')
    } else if (Math.abs(audio.durationMs - bundle.totalMs) > 200) {
      add('important', 'audio-length', null, '整片声音', `混音 ${(audio.durationMs / 1000).toFixed(2)}s 与剪辑 ${(bundle.totalMs / 1000).toFixed(2)}s 不一致`, '重新导出混音，或调整剪辑长度后复核')
    }
    return out
  }

  private async visionFindings(
    bundle: AiEditBundle,
    settings: SettingsState,
    findings: AiReviewFinding[],
    scope: AiReviewScope,
    signal?: AbortSignal,
    onProgress?: (done: number, total: number) => void
  ): Promise<{ findings: AiReviewFinding[]; model: string | null; warnings: string[] }> {
    let runtime
    try {
      runtime = resolveAnalysisRuntime(settings)
    } catch (error: any) {
      return { findings: [], model: null, warnings: [`未启用视觉审片：${error?.message || error}`] }
    }
    const frameOf = (shot: AiEditBundle['shots'][number]) => {
      const selected = shot.takes.find(take => take.resultId === shot.takeResultId)
      const headRel = selected?.kind === 'image' ? selected.relPath : shot.firstRel
      const head = headRel ? path.join(this.root, headRel) : ''
      const tail = shot.lastRel ? path.join(this.root, shot.lastRel) : ''
      return {
        head: head && fs.existsSync(head) ? head : '',
        tail: tail && fs.existsSync(tail) ? tail : ''
      }
    }
    type Unit = { kind: 'junction'; prevIndex: number; curIndex: number } | { kind: 'shot'; curIndex: number }
    const unitImages = (unit: Unit): number => {
      if (unit.kind === 'junction') return 2
      const frames = frameOf(bundle.shots[unit.curIndex])
      return (frames.head ? 1 : 0) + (frames.tail ? 1 : 0)
    }
    const flaggedJunctions = [...new Set(
      findings
        .filter(item => item.code === 'qc-continuity' && item.shotId != null)
        .map(item => bundle.shots.findIndex(shot => shot.outlineId === Number(item.shotId)))
        .filter(index => index > 0)
    )].sort((a, b) => a - b)
    const flaggedShots = [...new Set(
      findings
        .filter(item => item.shotId != null && ['qc-dark', 'qc-aspect', 'qc-duplicate'].includes(item.code))
        .map(item => bundle.shots.findIndex(shot => shot.outlineId === Number(item.shotId)))
        .filter(index => index >= 0)
    )].sort((a, b) => a - b)
    const junctionIndexes = scope === 'full'
      ? bundle.shots.map((_, index) => index).filter(index => index > 0)
      : flaggedJunctions
    const warnings: string[] = []
    const units: Unit[] = []
    const junctionDone = new Set<number>()
    let missingFrames = 0
    for (const curIndex of junctionIndexes) {
      if (!frameOf(bundle.shots[curIndex - 1]).tail || !frameOf(bundle.shots[curIndex]).head) {
        missingFrames++
        continue
      }
      units.push({ kind: 'junction', prevIndex: curIndex - 1, curIndex })
      junctionDone.add(curIndex)
    }
    if (scope === 'targeted') {
      for (const curIndex of flaggedShots) {
        if (junctionDone.has(curIndex)) continue
        const unit: Unit = { kind: 'shot', curIndex }
        if (!unitImages(unit)) {
          missingFrames++
          continue
        }
        units.push(unit)
      }
    }
    if (missingFrames) warnings.push(`${missingFrames} 个审片单位缺首帧或尾帧，已跳过`)
    if (!units.length) {
      warnings.push(
        scope === 'full'
          ? '没有可送审的衔接点；先补齐镜头首尾帧'
          : '定向复核没有命中：当前没有 dHash 报警的衔接或规则标红的镜头；需要全片语义核对请点「全片审」'
      )
      return { findings: [], model: null, warnings }
    }
    const scriptMap = new Map<number, string>(
      (this.db.prepare('SELECT outline_id, positive_prompt FROM ai_outline_shots WHERE project_id = ?').all(bundle.projectId) as any[])
        .map(row => [Number(row.outline_id), String(row.positive_prompt || '')])
    )
    const promptText = (value: string, limit: number): string => value.replace(/\n/g, ' / ').slice(0, limit) || '无'
    const batches: Unit[][] = []
    let batch: Unit[] = []
    let batchImages = 0
    for (const unit of units) {
      const size = unitImages(unit)
      if (batch.length >= 5 || batchImages + size > 10) {
        batches.push(batch)
        batch = []
        batchImages = 0
      }
      batch.push(unit)
      batchImages += size
    }
    if (batch.length) batches.push(batch)
    const typeRow = this.db.prepare('SELECT project_type FROM ai_projects WHERE id = ?').get(bundle.projectId) as any
    const typeName = aiProjectTypeInfo(typeRow?.project_type).name
    const system = [
      `你是${typeName}的审片员。只根据给出的静帧、镜头在成片中的时间轴位置、剧本与字幕判断，不要编造画面里没有的内容。`,
      '清单里有两类条目：衔接条目给上一镜尾帧与下一镜首帧，判断下一镜首帧是否承接上一镜尾帧的人物位置、朝向、动作与光线，以及上一镜尾帧是否完成了它自己剧本的收尾动作；单镜条目给同一镜的首帧与尾帧，判断是否与剧本明显冲突、首尾帧之间是否突变。',
      '输出严格 JSON：{"findings":[{"severity":"blocking|important|suggestion","code":"简短英文标识","shotId":镜头编号或 null,"evidence":"看到的具体证据","suggestion":"可执行的修法","confidence":0到1}]}',
      '衔接问题记到需要改的那一镜：上一镜收尾没完成记上一镜 shotId，下一镜承接不上记下一镜 shotId；单镜问题记该镜 shotId。',
      '画面内容和剧本或上一镜明显对不上时用 important 或 blocking；节奏、构图、表演选择、光色偏好用 suggestion；不要输出泛泛的“更好看”。',
      'shotId 必须使用条目里的 #编号；无法对应到具体镜头时用 null。'
    ].join('\n')
    const out: AiReviewFinding[] = []
    let findingIndex = 0
    let completed = 0
    let failedBatches = 0
    const failedNotes: string[] = []
    onProgress?.(0, batches.length)
    for (const [batchNo, chunk] of batches.entries()) {
      const files: string[] = []
      const lines = chunk.map(unit => {
        if (unit.kind === 'junction') {
          const prev = bundle.shots[unit.prevIndex]
          const cur = bundle.shots[unit.curIndex]
          const prevImage = files.push(frameOf(prev).tail)
          const curImage = files.push(frameOf(cur).head)
          const prevLabel = shotLabel(unit.prevIndex)
          const curLabel = shotLabel(unit.curIndex)
          return `衔接 ${unit.prevIndex + 1}→${unit.curIndex + 1}：上一镜 #${prev.outlineId}《${prevLabel}》 成片 ${clock(prev.startMs)}–${clock(prev.startMs + prev.durationMs)}，尾帧=图${prevImage}；下一镜 #${cur.outlineId}《${curLabel}》 成片 ${clock(cur.startMs)}–${clock(cur.startMs + cur.durationMs)}，首帧=图${curImage}；上一镜剧本：${promptText(scriptMap.get(prev.outlineId) || '', 200)}；下一镜剧本：${promptText(scriptMap.get(cur.outlineId) || '', 200)}；下一镜字幕：${promptText(cur.subtitle, 200)}`
        }
        const shot = bundle.shots[unit.curIndex]
        const frames = frameOf(shot)
        const headImage = frames.head ? files.push(frames.head) : 0
        const tailImage = frames.tail ? files.push(frames.tail) : 0
        const frameMap = [headImage ? `首帧=图${headImage}` : '', tailImage ? `尾帧=图${tailImage}` : ''].filter(Boolean).join('，')
        return `单镜 #${shot.outlineId}《${shotLabel(unit.curIndex)}》 成片 ${clock(shot.startMs)}–${clock(shot.startMs + shot.durationMs)}（${(shot.durationMs / 1000).toFixed(1)}s），${frameMap}；剧本：${promptText(scriptMap.get(shot.outlineId) || '', 240)}；字幕：${promptText(shot.subtitle, 240)}`
      })
      const user = `镜头清单（共 ${units.length} 个单位，本批 ${chunk.length} 个；成片总长 ${clock(bundle.totalMs)}；图片编号即消息中的图片顺序）：\n${lines.join('\n')}\n\n请审片并只输出 JSON。`
      try {
        const result = await reviewImages(runtime, system, user, files, signal)
        for (const item of result.findings) {
          const shotIndex = bundle.shots.findIndex(shot => shot.outlineId === item.shotId)
          out.push({
            key: findingKey('vision', findingIndex++, item.code, item.shotId),
            severity: item.severity,
            code: item.code,
            check: '视觉衔接',
            shotId: item.shotId,
            title: shotIndex >= 0 ? shotLabel(shotIndex) : '视觉审片',
            evidence: item.evidence,
            suggestion: item.suggestion,
            confidence: item.confidence,
            source: 'vision'
          })
        }
        completed++
        onProgress?.(completed, batches.length)
      } catch (error: any) {
        failedBatches += 1
        const reason = String(error?.message || error)
        failedNotes.push(`批次 ${batchNo + 1}/${batches.length}：${reason}`)
        warnings.push(`视觉审片批次 ${batchNo + 1}/${batches.length} 失败：${reason}`)
      }
    }
    if (failedBatches > 0) {
      out.push({
        key: findingKey('vision', findingIndex++, 'vision-incomplete', null),
        severity: 'important',
        code: 'vision-incomplete',
        check: '视觉衔接',
        shotId: null,
        title: '视觉审片未完成',
        evidence: `${failedBatches}/${batches.length} 个视觉审片批次失败：${failedNotes.slice(0, 2).join('；')}`,
        suggestion: '重新运行 review_run(vision=true) 完成视觉审片；如模型暂不可用，先解决模型连接或配置，不能把未审查当作通过',
        confidence: 1,
        source: 'vision'
      })
    }
    return { findings: out, model: runtime.name || runtime.model, warnings }
  }

  async run(
    projectId: number,
    settings: SettingsState,
    signal?: AbortSignal,
    options: {
      kind?: AiReviewKind
      vision?: boolean
      scope?: AiReviewScope
      shots?: GenerateReviewShot[]
      ffmpeg?: string
      sessionId?: string | null
      onProgress?: (done: number, total: number) => void
      transcribe?: (file: string, signal?: AbortSignal) => Promise<{ text: string; model?: string } | null>
    } = {}
  ): Promise<AiReviewRun> {
    const kind: AiReviewKind = options.kind === 'generate' ? 'generate' : 'edit'
    const bundle = this.edit.getBundle(projectId)
    const warnings: string[] = []
    let findings: AiReviewFinding[] = []
    let model: string | null = null
    let coverage: AiReviewCoverage[] = []
    if (kind === 'generate') {
      const generated = await runGenerateChecks({
        db: this.db,
        root: this.root,
        bundle,
        settings,
        ffmpeg: String(options.ffmpeg || ''),
        shots: options.shots,
        signal,
        onProgress: options.onProgress,
        transcribe: options.transcribe
      })
      findings = generated.findings
      model = generated.model
      warnings.push(...generated.warnings)
      const targetIds = Array.isArray(options.shots) && options.shots.length
        ? [...new Set(options.shots.map(item => Number(item?.outlineId)).filter(id => Number.isInteger(id) && id > 0))]
        : bundle.shots.map(shot => Number(shot.outlineId))
      const shotById = new Map(bundle.shots.map(shot => [Number(shot.outlineId), shot]))
      const outline = this.outlineBundle(projectId)
      const outlineShotById = new Map((outline?.shots || []).map(shot => [Number(shot.outlineId), shot]))
      const cast = outline?.cast || []
      coverage = targetIds.map(outlineId => {
        const shot = shotById.get(outlineId)
        const outlineShot = outlineShotById.get(outlineId)
        const resultId = shot && Number(shot.takeResultId) > 0 ? Number(shot.takeResultId) : null
        return { outlineId, resultId, fingerprint: outlineShot ? shotReviewFingerprint(outlineShot, cast, outline ? shotUpstreamSignature(outline, outlineShot) : '') : null }
      })
    } else {
      findings = this.ruleFindings(projectId, bundle, warnings)
      const project = this.db.prepare('SELECT aspect_ratio FROM ai_projects WHERE id = ?').get(projectId) as { aspect_ratio: string | null } | undefined
      const continuityByShot = new Map((this.db.prepare('SELECT outline_id, continuity FROM ai_outline_shots WHERE project_id = ?').all(projectId) as any[])
        .map(row => [Number(row.outline_id), row.continuity == null ? null : String(row.continuity)]))
      findings.push(...qcFindings(this.root, bundle, project?.aspect_ratio, continuityByShot))
      const scope: AiReviewScope = options.scope === 'full' ? 'full' : 'targeted'
      const vision = options.vision === true
        ? await this.visionFindings(bundle, settings, findings, scope, signal, options.onProgress)
        : { findings: [] as AiReviewFinding[], model: null as string | null, warnings: [] as string[] }
      warnings.push(...vision.warnings)
      const seen = new Set(findings.map(item => `${item.code}:${item.shotId ?? ''}`))
      for (const item of vision.findings) {
        const key = `${item.code}:${item.shotId ?? ''}`
        if (seen.has(key)) continue
        seen.add(key)
        findings.push(item)
      }
      model = vision.model
    }
    const result = this.db.prepare('INSERT INTO ai_review_runs(project_id, session_id, kind, edit_version, model, findings_json, warnings_json, coverage_json, created_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(projectId, options.sessionId ? String(options.sessionId) : null, kind, bundle.version, model, JSON.stringify(findings), JSON.stringify(warnings), JSON.stringify(coverage), new Date().toISOString())
    const runId = Number(result.lastInsertRowid || 0)
    const row = this.latestRow(projectId, runId)
    if (!row) throw new Error('审片记录写入失败')
    return this.shape(row, bundle.version)
  }

  deleteBySession(projectId: number, sessionId: string): number {
    const result = this.db.prepare('DELETE FROM ai_review_runs WHERE project_id = ? AND session_id = ?').run(projectId, sessionId)
    this.db.prepare('DELETE FROM ai_review_decisions WHERE project_id = ? AND run_id NOT IN (SELECT id FROM ai_review_runs WHERE project_id = ?)').run(projectId, projectId)
    return Number(result.changes || 0)
  }

  decideMany(projectId: number, runId: number, findingKeys: string[], decision: AiReviewStatus, reason = ''): AiReviewRun {
    const row = this.latestRow(projectId, runId)
    if (!row) throw new Error('审片记录不存在')
    const valid = new Set(parseList<AiReviewFinding>(row.findings_json).map(item => item.key))
    const keys = [...new Set((Array.isArray(findingKeys) ? findingKeys : []).map(key => String(key || '').trim()).filter(Boolean))]
    if (!keys.length) throw new Error('缺少要处理的审片项')
    const missing = keys.filter(key => !valid.has(key))
    if (missing.length) throw new Error(`审片项不存在：${missing.slice(0, 3).join('、')}`)
    const nextStatus = status(decision)
    if (nextStatus === 'waived' && !String(reason || '').trim()) throw new Error('豁免必须写明理由')
    const update = this.db.prepare(`
      INSERT INTO ai_review_decisions(project_id, run_id, finding_key, status, reason, updated_at)
      VALUES(?,?,?,?,?,?)
      ON CONFLICT(project_id, run_id, finding_key) DO UPDATE SET status = excluded.status, reason = excluded.reason, updated_at = excluded.updated_at
    `)
    this.db.exec('BEGIN')
    try {
      for (const key of keys) update.run(projectId, runId, key, nextStatus, String(reason || '').slice(0, 500), new Date().toISOString())
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch {}
      throw error
    }
    return this.shape(row)
  }

  decide(projectId: number, runId: number, findingKeyValue: string, decision: AiReviewStatus, reason = ''): AiReviewRun {
    const row = this.latestRow(projectId, runId)
    if (!row) throw new Error('审片记录不存在')
    const findings = parseList<AiReviewFinding>(row.findings_json)
    if (!findings.some(item => item.key === findingKeyValue)) throw new Error('审片项不存在')
    const nextStatus = status(decision)
    if (nextStatus === 'waived' && !String(reason || '').trim()) throw new Error('豁免必须写明理由')
    this.db.prepare(`
      INSERT INTO ai_review_decisions(project_id, run_id, finding_key, status, reason, updated_at)
      VALUES(?,?,?,?,?,?)
      ON CONFLICT(project_id, run_id, finding_key) DO UPDATE SET status = excluded.status, reason = excluded.reason, updated_at = excluded.updated_at
    `).run(projectId, runId, findingKeyValue, nextStatus, String(reason || '').slice(0, 500), new Date().toISOString())
    return this.shape(row)
  }
}
