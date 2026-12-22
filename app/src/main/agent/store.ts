import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { LibraryDB } from '../db'
import type { AgentAttachment, AgentAutoOrigin, AgentCompactionView, AgentContextUsage, AgentGoalRunView, AgentGoalStatus, AgentGoalView, AgentHistory, AgentMessageView, AgentQueueItemView, AgentRef, AgentResumeView, AgentSessionUsage, AgentSessionView, AgentToolCallView, AgentTurnView } from '../../shared/agent'
import { mediaUrl } from '../../shared/media-url'
import { AGENT_TRUNCATED_MESSAGE } from '../../shared/agent'
import { ARTIFACT_LIMITS, CONTEXT_LIMITS, TURN_LIMITS } from './limits'
import { estimateTokens } from './tokens'
import { parseJson } from '../json-util'

interface EventRow {
  id: number
  turn_id: string
  seq: number
  kind: string
  payload_json: string
  created_at: string
  project_id: number
  provider: string
  model: string | null
  status: string
  started_at: string
  finished_at: string | null
  error: string | null
}

export interface AgentUsageLedger {
  turnId: string
  projectId: number
  sessionId: string
  systemTokens: number
  toolTokens: number
  summaryTokens: number
  messageTokens: number
  usedTokens: number
  peakTokens: number
  providerInputTokens: number | null
  providerOutputTokens: number | null
  budget: number
  steps: number
  compacted: boolean
  createdAt: string
}

function parseAgentOrigin(value: unknown): AgentAutoOrigin | undefined {
  return value === 'background' || value === 'auto_continue' || value === 'goal' || value === 'resume' ? value : undefined
}

function backfillPreviewUrls(toolCalls: any[], root: string): any[] {
  for (const call of toolCalls) {
    const result = call?.result
    if (call?.name !== 'shot_result_add' || !result || typeof result !== 'object') continue
    if (!result.relPath) continue
    const abs = path.join(root, String(result.relPath))
    if (!Array.isArray(result.previewUrls)) result.previewUrls = [mediaUrl(abs)]
    if (!result.bytes && fs.existsSync(abs)) result.bytes = fs.statSync(abs).size
  }
  return toolCalls
}

export class AgentStore {
  private restartGoals: Array<{ projectId: number; sessionId: string; updatedAt: string }> = []
  constructor(private lib: LibraryDB) {
    this.recoverInterrupted()
    this.recoverGoals()
  }

  takeRestartGoals(): Array<{ projectId: number; sessionId: string; updatedAt: string }> {
    const goals = this.restartGoals
    this.restartGoals = []
    return goals
  }

  private recoverGoals(): void {
    const rows = this.lib.db.prepare("SELECT project_id, session_id, updated_at FROM ai_agent_goals WHERE status = 'running' OR (status = 'paused' AND error = '应用重启中断')").all() as any[]
    this.restartGoals = rows.map(row => ({ projectId: Number(row.project_id), sessionId: String(row.session_id), updatedAt: String(row.updated_at || '') }))
    const now = new Date().toISOString()
    this.lib.db.prepare("UPDATE ai_agent_goals SET status = 'paused', error = COALESCE(error, '应用重启中断'), updated_at = ? WHERE status = 'running'")
      .run(now)
    this.lib.db.prepare("UPDATE ai_agent_goal_runs SET status = 'failed', error = COALESCE(error, '应用重启中断'), finished_at = ? WHERE status = 'running'")
      .run(now)
  }

  private recoverInterrupted(): void {
    const rows = this.lib.db.prepare("SELECT id, session_id, project_id, status FROM ai_agent_turns WHERE status = 'running'").all() as { id: string; session_id: string; project_id: number; status: string }[]
    for (const turn of rows) {
      const hasAssistant = this.lib.db.prepare("SELECT 1 FROM ai_agent_events WHERE turn_id = ? AND kind = 'assistant' LIMIT 1").get(turn.id)
      if (!hasAssistant) {
        const events = this.lib.db.prepare('SELECT kind, payload_json FROM ai_agent_events WHERE turn_id = ? ORDER BY seq, id').all(turn.id) as { kind: string; payload_json: string }[]
        const calls = new Map<string, AgentToolCallView>()
        const steps: Array<{ kind: 'tool'; id: string }> = []
        for (const event of events) {
          const payload = parseJson<any>(event.payload_json, {})
          if (event.kind === 'tool_call' && payload.id) {
            const id = String(payload.id)
            calls.set(id, { id, name: String(payload.name || ''), args: payload.args && typeof payload.args === 'object' ? payload.args : {} })
            steps.push({ kind: 'tool', id })
          } else if (event.kind === 'tool_result' && payload.id && calls.has(String(payload.id))) {
            const call = calls.get(String(payload.id))!
            call.summary = payload.summary ? String(payload.summary) : call.summary
            call.error = payload.error ? String(payload.error) : call.error
          }
        }
        for (const call of calls.values()) {
          if (!call.summary && !call.error) call.summary = '随应用重启中断'
        }
        this.append(turn.id, 'assistant', {
          content: '上一轮执行因应用重启中断；中断前的工具过程已保留。',
          thinking: [],
          toolCalls: steps.map(step => calls.get(step.id)).filter(Boolean),
          steps,
          interrupted: true
        })
      }
      this.finish(turn.id, 'failed', '应用重启中断')
    }
  }

  sessions(projectId: number): AgentSessionView[] {
    const rows = this.lib.db.prepare(`
      SELECT s.*, COALESCE(u.turns, 0) AS usage_turns, COALESCE(u.used, 0) AS usage_used
      FROM ai_agent_sessions s
      LEFT JOIN (
        SELECT session_id, COUNT(*) AS turns, SUM(used_tokens) AS used
        FROM ai_agent_usage WHERE project_id = ? GROUP BY session_id
      ) u ON u.session_id = s.id
      WHERE s.project_id = ?
      ORDER BY s.updated_at DESC, s.created_at DESC
    `).all(projectId, projectId) as any[]
    return rows.map(row => ({
      id: row.id,
      projectId: row.project_id,
      title: row.title || '新会话',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      usage: { turns: Number(row.usage_turns || 0), usedTokens: Number(row.usage_used || 0) }
    }))
  }

  createSession(projectId: number, title = '新会话'): AgentSessionView {
    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    this.lib.db.prepare('INSERT INTO ai_agent_sessions(id, project_id, title, created_at, updated_at) VALUES(?,?,?,?,?)').run(id, projectId, title, now, now)
    return { id, projectId, title, createdAt: now, updatedAt: now, usage: { turns: 0, usedTokens: 0 } }
  }

  sessionUsage(projectId: number, sessionId: string, limit = 50): AgentSessionUsage {
    const rows = this.lib.db.prepare(`
      SELECT turn_id, system_tokens, tool_tokens, summary_tokens, message_tokens, used_tokens, peak_tokens,
        provider_input_tokens, provider_output_tokens, steps, compacted, created_at
      FROM ai_agent_usage WHERE project_id = ? AND session_id = ?
      ORDER BY created_at DESC, turn_id DESC
    `).all(projectId, sessionId) as any[]
    const sum = (pick: (row: any) => number) => rows.reduce((acc, row) => acc + (Number(pick(row)) || 0), 0)
    return {
      turns: rows.length,
      systemTokens: sum(row => row.system_tokens),
      toolTokens: sum(row => row.tool_tokens),
      summaryTokens: sum(row => row.summary_tokens),
      messageTokens: sum(row => row.message_tokens),
      usedTokens: sum(row => row.used_tokens),
      providerInputTokens: sum(row => row.provider_input_tokens),
      providerOutputTokens: sum(row => row.provider_output_tokens),
      peakTokens: rows.reduce((max, row) => Math.max(max, Number(row.peak_tokens) || 0), 0),
      steps: sum(row => row.steps),
      compacted: rows.filter(row => Number(row.compacted) === 1).length,
      recent: rows.slice(0, Math.max(1, Math.min(200, Number(limit) || 50))).map(row => ({
        turnId: String(row.turn_id || ''),
        createdAt: String(row.created_at || ''),
        usedTokens: Number(row.used_tokens || 0),
        peakTokens: Number(row.peak_tokens || 0),
        providerInputTokens: row.provider_input_tokens == null ? null : Number(row.provider_input_tokens),
        providerOutputTokens: row.provider_output_tokens == null ? null : Number(row.provider_output_tokens),
        steps: Number(row.steps || 0),
        compacted: Number(row.compacted) === 1
      }))
    }
  }

  sessionExists(projectId: number, sessionId: string): boolean {
    return !!this.lib.db.prepare('SELECT 1 FROM ai_agent_sessions WHERE id = ? AND project_id = ?').get(sessionId, projectId)
  }

  emptySession(projectId: number): string | null {
    const row = this.lib.db.prepare(`
      SELECT s.id FROM ai_agent_sessions s
      WHERE s.project_id = ? AND NOT EXISTS (
        SELECT 1 FROM ai_agent_turns t WHERE t.session_id = s.id AND t.project_id = s.project_id
      )
      ORDER BY s.created_at DESC LIMIT 1
    `).get(projectId) as { id: string } | undefined
    return row?.id || null
  }

  deleteSession(projectId: number, sessionId: string): boolean {
    if (!this.sessionExists(projectId, sessionId)) return false
    this.lib.db.exec('BEGIN')
    try {
      this.lib.db.prepare('DELETE FROM ai_agent_artifacts WHERE turn_id IN (SELECT id FROM ai_agent_turns WHERE project_id = ? AND session_id = ?)').run(projectId, sessionId)
      this.lib.db.prepare('DELETE FROM ai_agent_events WHERE turn_id IN (SELECT id FROM ai_agent_turns WHERE project_id = ? AND session_id = ?)').run(projectId, sessionId)
      this.lib.db.prepare('DELETE FROM ai_agent_undo WHERE turn_id IN (SELECT id FROM ai_agent_turns WHERE project_id = ? AND session_id = ?)').run(projectId, sessionId)
      this.lib.db.prepare('DELETE FROM ai_agent_summaries WHERE project_id = ? AND session_id = ?').run(projectId, sessionId)
      this.lib.db.prepare('DELETE FROM ai_agent_goals WHERE project_id = ? AND session_id = ?').run(projectId, sessionId)
      this.lib.db.prepare('DELETE FROM ai_agent_goal_runs WHERE project_id = ? AND session_id = ?').run(projectId, sessionId)
      this.lib.db.prepare('DELETE FROM ai_agent_queue WHERE project_id = ? AND session_id = ?').run(projectId, sessionId)
      this.lib.db.prepare('DELETE FROM ai_agent_checkpoints WHERE project_id = ? AND session_id = ?').run(projectId, sessionId)
      this.lib.db.prepare('DELETE FROM ai_agent_usage WHERE project_id = ? AND session_id = ?').run(projectId, sessionId)
      this.lib.review.deleteBySession(projectId, sessionId)
      this.lib.db.prepare('DELETE FROM ai_agent_turns WHERE project_id = ? AND session_id = ?').run(projectId, sessionId)
      this.lib.db.prepare('DELETE FROM ai_agent_sessions WHERE id = ? AND project_id = ?').run(sessionId, projectId)
      this.lib.db.exec('COMMIT')
      return true
    } catch (error) {
      this.lib.db.exec('ROLLBACK')
      throw error
    }
  }

  ensureSession(projectId: number, sessionId?: string | null): string {
    const requested = sessionId ? this.lib.db.prepare('SELECT id FROM ai_agent_sessions WHERE id = ? AND project_id = ?').get(sessionId, projectId) : null
    if (requested) return sessionId as string
    const latest = this.lib.db.prepare('SELECT id FROM ai_agent_sessions WHERE project_id = ? ORDER BY updated_at DESC, created_at DESC LIMIT 1').get(projectId) as { id: string } | undefined
    if (latest) return latest.id
    return this.createSession(projectId).id
  }

  sessionOfTurn(turnId: string): string | null {
    const row = this.lib.db.prepare('SELECT session_id FROM ai_agent_turns WHERE id = ?').get(turnId) as { session_id: string } | undefined
    return row?.session_id || null
  }

  renameSession(projectId: number, sessionId: string, title: string): void {
    this.lib.db.prepare('UPDATE ai_agent_sessions SET title = ?, updated_at = ? WHERE id = ? AND project_id = ?').run(title.slice(0, TURN_LIMITS.sessionTitleChars), new Date().toISOString(), sessionId, projectId)
  }

  touchSession(projectId: number, sessionId: string): void {
    this.lib.db.prepare('UPDATE ai_agent_sessions SET updated_at = ? WHERE id = ? AND project_id = ?').run(new Date().toISOString(), sessionId, projectId)
  }

  createTurn(projectId: number, sessionId: string, provider: string, model: string | null): string {
    const id = crypto.randomUUID()
    this.lib.db.prepare(`
      INSERT INTO ai_agent_turns(id, project_id, session_id, status, provider, model, started_at, finished_at, error)
      VALUES(?,?,?,'running', ?, ?, ?, NULL, NULL)
    `).run(id, projectId, sessionId, provider, model, new Date().toISOString())
    this.touchSession(projectId, sessionId)
    return id
  }

  append(turnId: string, kind: string, payload: unknown, seq?: number): number {
    const row = this.lib.db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM ai_agent_events WHERE turn_id = ?').get(turnId) as { seq: number }
    const next = seq ?? Number(row?.seq || 0) + 1
    this.lib.db.prepare(`
      INSERT INTO ai_agent_events(turn_id, seq, kind, payload_json, created_at) VALUES(?,?,?,?,?)
    `).run(turnId, next, kind, JSON.stringify(payload ?? null), new Date().toISOString())
    return next
  }

  finish(turnId: string, status: 'done' | 'incomplete' | 'failed' | 'cancelled' | 'paused', error?: string | null): void {
    this.lib.db.prepare('UPDATE ai_agent_turns SET status = ?, finished_at = ?, error = ? WHERE id = ?')
      .run(status, new Date().toISOString(), error || null, turnId)
  }

  private latestRows(projectId: number, sessionId: string, limit = CONTEXT_LIMITS.eventPageSize, before?: number): EventRow[] {
    const filter = before && before > 0 ? 'AND e.id < ?' : ''
    const params = before && before > 0 ? [projectId, sessionId, before, limit] : [projectId, sessionId, limit]
    return this.lib.db.prepare(`
      SELECT * FROM (
        SELECT e.*, t.project_id, t.provider, t.model, t.status, t.started_at, t.finished_at, t.error
        FROM ai_agent_events e JOIN ai_agent_turns t ON t.id = e.turn_id
        WHERE t.project_id = ? AND t.session_id = ? ${filter} ORDER BY e.id DESC LIMIT ?
      ) ORDER BY id ASC
    `).all(...params) as unknown as EventRow[]
  }

  private rowsAfter(projectId: number, sessionId: string, afterId: number): EventRow[] {
    return this.lib.db.prepare(`
      SELECT e.*, t.project_id, t.provider, t.model, t.status, t.started_at, t.finished_at, t.error
      FROM ai_agent_events e JOIN ai_agent_turns t ON t.id = e.turn_id
      WHERE t.project_id = ? AND t.session_id = ? AND e.id > ?
      ORDER BY e.id ASC
    `).all(projectId, sessionId, afterId) as unknown as EventRow[]
  }

  saveUndo(turnId: string, projectId: number, snapshot: unknown): void {
    this.lib.db.prepare('INSERT OR REPLACE INTO ai_agent_undo(turn_id, project_id, snapshot_json, created_at) VALUES(?,?,?,?)')
      .run(turnId, projectId, JSON.stringify(snapshot), new Date().toISOString())
  }

  getUndo(turnId: string): any | null {
    const row = this.lib.db.prepare('SELECT snapshot_json FROM ai_agent_undo WHERE turn_id = ?').get(turnId) as { snapshot_json: string } | undefined
    return row ? parseJson(row.snapshot_json, null) : null
  }

  hasUndo(turnId: string): boolean {
    return !!this.lib.db.prepare('SELECT 1 FROM ai_agent_undo WHERE turn_id = ?').get(turnId)
  }

  clearUndo(turnId: string): void {
    this.lib.db.prepare('DELETE FROM ai_agent_undo WHERE turn_id = ?').run(turnId)
  }

  goal(projectId: number, sessionId: string): AgentGoalView | null {
    const row = this.lib.db.prepare('SELECT * FROM ai_agent_goals WHERE project_id = ? AND session_id = ? ORDER BY updated_at DESC, created_at DESC LIMIT 1').get(projectId, sessionId) as any
    if (!row) return null
    return { ...goalView(row), runs: this.goalRuns(String(row.id)) }
  }

  goalRuns(goalId: string): AgentGoalRunView[] {
    const rows = this.lib.db.prepare(`
      SELECT * FROM ai_agent_goal_runs WHERE goal_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?
    `).all(goalId, TURN_LIMITS.goalRunsView) as any[]
    return rows.reverse().map(row => ({
      id: String(row.id),
      status: String(row.status || 'running') as AgentGoalRunView['status'],
      tokens: Number(row.tokens || 0),
      error: normalizeStoredError(row.error),
      startedAt: String(row.started_at),
      finishedAt: row.finished_at ? String(row.finished_at) : null
    }))
  }

  startGoalRun(goalId: string, projectId: number, sessionId: string, turnId: string): string {
    const id = crypto.randomUUID()
    this.lib.db.prepare(`
      INSERT INTO ai_agent_goal_runs(id, goal_id, project_id, session_id, turn_id, status, tokens, started_at, finished_at)
      VALUES(?,?,?,?,?,'running',0,?,NULL)
    `).run(id, goalId, projectId, sessionId, turnId, new Date().toISOString())
    this.lib.db.prepare(`
      DELETE FROM ai_agent_goal_runs WHERE goal_id = ? AND rowid NOT IN (
        SELECT rowid FROM ai_agent_goal_runs WHERE goal_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?
      )
    `).run(goalId, goalId, TURN_LIMITS.goalRunsKeep)
    return id
  }

  finishGoalRun(id: string, status: AgentGoalRunView['status'], tokens: number, error: string | null): void {
    this.lib.db.prepare(`
      UPDATE ai_agent_goal_runs SET status = ?, tokens = ?, error = ?, finished_at = ? WHERE id = ?
    `).run(status, Math.max(0, Math.floor(tokens)), error, new Date().toISOString(), id)
  }

  addGoalUsage(goalId: string, tokens: number): void {
    if (tokens <= 0) return
    this.lib.db.prepare('UPDATE ai_agent_goals SET used_tokens = used_tokens + ?, updated_at = ? WHERE id = ?')
      .run(Math.floor(tokens), new Date().toISOString(), goalId)
  }

  resetGoalBudget(goalId: string): void {
    const now = new Date().toISOString()
    this.lib.db.prepare("UPDATE ai_agent_goals SET used_tokens = 0, budget_started_at = ?, stop_reason = NULL, error = NULL, updated_at = ? WHERE id = ?")
      .run(now, now, goalId)
  }

  createGoal(projectId: number, sessionId: string, objective: string, maxTurns: number, limitMs: number, tokenBudget: number): AgentGoalView {
    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    this.lib.db.prepare(`
      INSERT INTO ai_agent_goals(id, project_id, session_id, objective, max_turns, turns_used, limit_ms, token_budget, used_tokens, stop_reason, budget_started_at, status, error, created_at, updated_at)
      VALUES(?,?,?,?,?,0,?,?,0,NULL,?,'running',NULL,?,?)
    `).run(id, projectId, sessionId, objective, maxTurns, limitMs, tokenBudget, now, now, now)
    return this.goal(projectId, sessionId)!
  }

  updateGoal(id: string, patch: { status?: AgentGoalStatus; turnsUsed?: number; maxTurns?: number; error?: string | null; stopReason?: 'time_budget' | 'token_budget' | null; objective?: string }): AgentGoalView | null {
    const row = this.lib.db.prepare('SELECT * FROM ai_agent_goals WHERE id = ?').get(id) as any
    if (!row) return null
    const status = patch.status ?? row.status
    const turnsUsed = patch.turnsUsed === undefined ? row.turns_used : patch.turnsUsed
    const maxTurns = patch.maxTurns === undefined ? row.max_turns : patch.maxTurns
    const error = patch.error === undefined ? row.error : patch.error
    const stopReason = patch.stopReason === undefined ? row.stop_reason : patch.stopReason
    const objective = patch.objective === undefined ? row.objective : patch.objective
    this.lib.db.prepare('UPDATE ai_agent_goals SET objective = ?, max_turns = ?, status = ?, turns_used = ?, error = ?, stop_reason = ?, updated_at = ? WHERE id = ?')
      .run(objective, maxTurns, status, turnsUsed, error, stopReason, new Date().toISOString(), id)
    return this.goal(row.project_id, row.session_id)
  }

  queue(projectId: number, sessionId: string): AgentQueueItemView[] {
    const rows = this.lib.db.prepare('SELECT * FROM ai_agent_queue WHERE project_id = ? AND session_id = ? ORDER BY sort ASC, created_at ASC').all(projectId, sessionId) as any[]
    return rows.map(row => ({
      id: row.id,
      content: String(row.content || ''),
      refs: parseJson<AgentRef[]>(row.refs_json, []),
      attachments: parseJson<AgentAttachment[]>(row.attachments_json, []),
      createdAt: row.created_at
    }))
  }

  addQueueItem(projectId: number, sessionId: string, item: { content: string; refs: AgentRef[]; attachments: AgentAttachment[] }): AgentQueueItemView {
    const id = crypto.randomUUID()
    const row = this.lib.db.prepare('SELECT COALESCE(MAX(sort), 0) AS sort FROM ai_agent_queue WHERE project_id = ? AND session_id = ?').get(projectId, sessionId) as { sort: number }
    this.lib.db.prepare(`
      INSERT INTO ai_agent_queue(id, project_id, session_id, content, refs_json, attachments_json, sort, created_at)
      VALUES(?,?,?,?,?,?,?,?)
    `).run(id, projectId, sessionId, item.content, JSON.stringify(item.refs || []), JSON.stringify(item.attachments || []), Number(row?.sort || 0) + 1, new Date().toISOString())
    return this.queue(projectId, sessionId).find(entry => entry.id === id)!
  }

  updateQueueItem(id: string, patch: { content?: string; refs?: AgentRef[]; attachments?: AgentAttachment[] }): boolean {
    const row = this.lib.db.prepare('SELECT * FROM ai_agent_queue WHERE id = ?').get(id)
    if (!row) return false
    const current = row as any
    this.lib.db.prepare('UPDATE ai_agent_queue SET content = ?, refs_json = ?, attachments_json = ? WHERE id = ?').run(
      patch.content === undefined ? current.content : String(patch.content),
      JSON.stringify(patch.refs === undefined ? parseJson(current.refs_json, []) : patch.refs),
      JSON.stringify(patch.attachments === undefined ? parseJson(current.attachments_json, []) : patch.attachments),
      id
    )
    return true
  }

  removeQueueItem(id: string): { projectId: number; sessionId: string } | null {
    const row = this.lib.db.prepare('SELECT project_id, session_id FROM ai_agent_queue WHERE id = ?').get(id) as { project_id: number; session_id: string } | undefined
    if (!row) return null
    this.lib.db.prepare('DELETE FROM ai_agent_queue WHERE id = ?').run(id)
    return { projectId: row.project_id, sessionId: row.session_id }
  }

  reorderQueue(projectId: number, sessionId: string, ids: string[]): void {
    const order = new Map(ids.map((id, index) => [String(id), index + 1]))
    const rows = this.lib.db.prepare('SELECT id FROM ai_agent_queue WHERE project_id = ? AND session_id = ?').all(projectId, sessionId) as { id: string }[]
    const update = this.lib.db.prepare('UPDATE ai_agent_queue SET sort = ? WHERE id = ?')
    for (const row of rows) update.run(order.get(row.id) ?? 0, row.id)
  }

  drainQueue(projectId: number, sessionId: string): AgentQueueItemView[] {
    const items = this.queue(projectId, sessionId)
    if (items.length) this.lib.db.prepare('DELETE FROM ai_agent_queue WHERE project_id = ? AND session_id = ?').run(projectId, sessionId)
    return items
  }

  latestSummary(projectId: number, sessionId: string): string | null {
    const row = this.lib.db.prepare('SELECT summary FROM ai_agent_summaries WHERE project_id = ? AND session_id = ? ORDER BY id DESC LIMIT 1').get(projectId, sessionId) as { summary: string } | undefined
    return row?.summary || null
  }

  saveCheckpoint(turnId: string, projectId: number, sessionId: string, reason: string, payload: unknown): boolean {
    let json = ''
    try { json = JSON.stringify(payload) } catch { return false }
    if (!json || Buffer.byteLength(json) > TURN_LIMITS.checkpointMaxBytes) return false
    this.lib.db.prepare(`
      INSERT OR REPLACE INTO ai_agent_checkpoints(turn_id, project_id, session_id, reason, payload_json, created_at)
      VALUES(?,?,?,?,?,?)
    `).run(turnId, projectId, sessionId, reason.slice(0, 300), json, new Date().toISOString())
    return true
  }

  checkpoint(projectId: number, turnId: string): { turnId: string; reason: string; createdAt: string; payload: any } | null {
    const row = this.lib.db.prepare('SELECT * FROM ai_agent_checkpoints WHERE project_id = ? AND turn_id = ?').get(projectId, turnId) as any
    if (!row) return null
    const payload = parseJson<any>(row.payload_json, null)
    if (!payload || typeof payload !== 'object') return null
    return { turnId: String(row.turn_id), reason: String(row.reason || ''), createdAt: String(row.created_at), payload }
  }

  latestCheckpoint(projectId: number, sessionId: string): { turnId: string; reason: string; createdAt: string; payload: any } | null {
    const row = this.lib.db.prepare('SELECT * FROM ai_agent_checkpoints WHERE project_id = ? AND session_id = ? ORDER BY created_at DESC LIMIT 1').get(projectId, sessionId) as any
    if (!row) return null
    const payload = parseJson<any>(row.payload_json, null)
    if (!payload || typeof payload !== 'object') return null
    return { turnId: String(row.turn_id), reason: String(row.reason || ''), createdAt: String(row.created_at), payload }
  }

  clearSessionCheckpoints(projectId: number, sessionId: string): void {
    this.lib.db.prepare('DELETE FROM ai_agent_checkpoints WHERE project_id = ? AND session_id = ?').run(projectId, sessionId)
  }

  private resumeView(projectId: number, sessionId: string): AgentResumeView | null {
    const checkpoint = this.latestCheckpoint(projectId, sessionId)
    if (!checkpoint) return null
    const question = checkpoint.payload?.pendingQuestion
    return {
      turnId: checkpoint.turnId,
      reason: checkpoint.reason,
      createdAt: checkpoint.createdAt,
      question: question && question.callId && question.request
        ? { callId: String(question.callId), request: question.request }
        : null
    }
  }

  history(projectId: number, sessionId?: string | null, before?: number): AgentHistory {
    const activeSessionId = this.ensureSession(projectId, sessionId)
    const sessions = this.sessions(projectId)
    const rows = this.lib.db.prepare(`SELECT * FROM ai_agent_turns WHERE project_id = ? AND session_id = ? ORDER BY started_at DESC LIMIT ${CONTEXT_LIMITS.sessionTurnPageSize}`).all(projectId, activeSessionId) as any[]
    const turns: AgentTurnView[] = rows.reverse().map(row => ({
      id: row.id,
      projectId: row.project_id,
      status: row.status,
      provider: row.provider,
      model: row.model,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      error: normalizeStoredError(row.error)
    }))
    const events = this.latestRows(projectId, activeSessionId, CONTEXT_LIMITS.eventPageSize, before)
    const oldestId = events[0]?.id || 0
    const hasMore = oldestId > 0 && !!this.lib.db.prepare('SELECT 1 FROM ai_agent_events e JOIN ai_agent_turns t ON t.id = e.turn_id WHERE t.project_id = ? AND t.session_id = ? AND e.id < ? LIMIT 1').get(projectId, activeSessionId, oldestId)
    const turnIds = [...new Set(events.map(event => event.turn_id))]
    let displayEvents = events
    if (turnIds.length) {
      const placeholders = turnIds.map(() => '?').join(',')
      const userEvents = this.lib.db.prepare(`
        SELECT e.*, t.project_id, t.provider, t.model, t.status, t.started_at, t.finished_at, t.error
        FROM ai_agent_events e JOIN ai_agent_turns t ON t.id = e.turn_id
        WHERE e.turn_id IN (${placeholders}) AND e.kind = 'user' ORDER BY e.id ASC
      `).all(...turnIds) as unknown as EventRow[]
      const present = new Set(events.map(event => event.id))
      displayEvents = [...userEvents.filter(event => !present.has(event.id)), ...events].sort((a, b) => a.id - b.id)
    }
    const compactionRows = this.lib.db.prepare('SELECT id, summary, tokens, model, created_at FROM ai_agent_summaries WHERE project_id = ? AND session_id = ? ORDER BY id ASC').all(projectId, activeSessionId) as any[]
    const compactions: AgentCompactionView[] = compactionRows.map(row => ({ id: Number(row.id), summary: row.summary || '', tokens: Number(row.tokens || 0), model: row.model ? String(row.model) : '', createdAt: row.created_at }))
    const messages: AgentMessageView[] = []
    for (const event of displayEvents) {
      if (event.kind === 'user') {
        const payload = parseJson<any>(event.payload_json, {})
        const origin = parseAgentOrigin(payload.origin)
        messages.push({
          id: event.id,
          turnId: event.turn_id,
          role: 'user',
          content: String(payload.content || ''),
          ...(origin ? { origin } : {}),
          refs: Array.isArray(payload.refs) ? payload.refs : [],
          attachments: Array.isArray(payload.attachments) ? payload.attachments : [],
          thinking: [],
          toolCalls: [],
          createdAt: event.created_at
        })
      } else if (event.kind === 'assistant') {
        const payload = parseJson<any>(event.payload_json, {})
        messages.push({
          id: event.id,
          turnId: event.turn_id,
          role: 'assistant',
          content: String(payload.content || ''),
          refs: [],
          thinking: Array.isArray(payload.thinking) ? payload.thinking.map(String) : [],
          toolCalls: Array.isArray(payload.toolCalls) ? backfillPreviewUrls(payload.toolCalls, this.lib.root) : [],
          steps: Array.isArray(payload.steps) ? payload.steps : undefined,
          interrupted: payload.interrupted === true,
          truncated: payload.truncated === true,
          undoAvailable: this.hasUndo(event.turn_id),
          createdAt: event.created_at
        })
      }
    }
    return { sessionId: activeSessionId, sessions, compactions, contextUsage: { usedTokens: 0, budget: 0, percent: 0 }, turns, messages, summary: this.latestSummary(projectId, activeSessionId), hasMore, cursor: oldestId, goal: this.goal(projectId, activeSessionId), queue: this.queue(projectId, activeSessionId), resume: this.resumeView(projectId, activeSessionId) }
  }

  context(projectId: number, sessionId: string, budget: number = CONTEXT_LIMITS.defaultBudget, compactAt: number = CONTEXT_LIMITS.compactAt, reserved: number = 0): { summary: string | null; messages: { role: 'user' | 'assistant'; content: string }[] } {
    const summaryRow = this.summaryRow(projectId, sessionId)
    const selected: { role: 'user' | 'assistant'; content: string }[] = []
    const summary = summaryRow?.summary ? summaryRow.summary.slice(0, CONTEXT_LIMITS.summaryInjectChars) : null
    const coveredTo = summaryRow?.toEventId || 0
    const pending = this.rowsAfter(projectId, sessionId, coveredTo).filter(row => row.kind === 'user' || row.kind === 'assistant')
    let used = estimateTokens(summary || '')
    const limit = Math.max(CONTEXT_LIMITS.minBudgetFloor, Math.floor(budget * Math.max(CONTEXT_LIMITS.minCompactAt, Math.min(CONTEXT_LIMITS.maxCompactAt, compactAt))) - Math.max(0, reserved))
    for (let index = pending.length - 1; index >= 0; index -= 1) {
      const row = pending[index]
      const message = eventMessage(row)!
      const attachmentNote = (message.attachments || []).map(a => `[附件:${a.name}]`).join(' ')
      const digest = toolDigest(message)
      const text = (attachmentNote ? `${message.content}\n${attachmentNote}` : message.content) + digest
      const cost = Math.max(1, estimateTokens(text) + 4)
      if (selected.length >= 2 && used + cost > limit) break
      used += cost
      selected.unshift({ role: row.kind as 'user' | 'assistant', content: text })
    }
    return { summary, messages: selected }
  }

  compact(projectId: number, sessionId: string, budget: number = CONTEXT_LIMITS.defaultBudget, compactAt: number = CONTEXT_LIMITS.compactAt, force: boolean = false, reserved: number = 0): boolean {
    const latest = this.summaryRow(projectId, sessionId)
    const coveredTo = latest?.toEventId || 0
    const summaryTokens = estimateTokens(latest?.summary ? latest.summary.slice(0, CONTEXT_LIMITS.summaryInjectChars) : '')
    const conversational = this.rowsAfter(projectId, sessionId, coveredTo).filter(event => event.kind === 'user' || event.kind === 'assistant')
    const costs = conversational.map(eventCost)
    const total = Math.max(0, reserved) + summaryTokens + costs.reduce((sum, cost) => sum + cost, 0)
    if (!force && total < budget * compactAt) return false
    const available = Math.max(CONTEXT_LIMITS.minKeepFloor, Math.floor(budget * compactAt) - Math.max(0, reserved) - summaryTokens)
    const keepBudget = Math.max(CONTEXT_LIMITS.minKeepFloor, Math.floor(available * CONTEXT_LIMITS.compactionKeepFactor))
    const minKeep = force ? 0 : CONTEXT_LIMITS.compactKeepMinMessages
    let keep = 0
    let keptTokens = 0
    for (let index = conversational.length - 1; index >= 0; index -= 1) {
      if (keep >= minKeep && keptTokens + costs[index] > keepBudget) break
      keep += 1
      keptTokens += costs[index]
    }
    const older = conversational.slice(0, conversational.length - keep)
    const toEventId = older[older.length - 1]?.id
    if (!toEventId || older.length < (force ? 1 : 2) || (latest && latest.toEventId >= toEventId)) return false
    const fromEventId = older[0]?.id || toEventId
    const lines: string[] = []
    for (const event of older) {
      const payload = parseJson<any>(event.payload_json, {})
      const text = String(payload.content || '').replace(/\s+/g, ' ').trim()
      if (text) lines.push((event.kind === 'user' ? '用户：' : '助手：') + text.slice(0, CONTEXT_LIMITS.summaryLineChars))
    }
    const summary = [latest?.summary || '', ...lines.slice(-CONTEXT_LIMITS.summaryTailLines)].filter(Boolean).join('\n').slice(-CONTEXT_LIMITS.summaryMaxChars)
    if (!summary) return false
    this.lib.db.prepare(`
      INSERT INTO ai_agent_summaries(project_id, session_id, from_event_id, to_event_id, level, summary, tokens, model, created_at)
      VALUES(?,?,?,?,?,?,?,?,?)
    `).run(projectId, sessionId, fromEventId, toEventId, 1, summary, Math.max(1, estimateTokens(summary)), 'local-extractive', new Date().toISOString())
    return true
  }

  summaryRow(projectId: number, sessionId: string): { id: number; toEventId: number; summary: string; model: string } | null {
    const row = this.lib.db.prepare(`
      SELECT id, to_event_id, summary, model FROM ai_agent_summaries
      WHERE project_id = ? AND session_id = ? ORDER BY id DESC LIMIT 1
    `).get(projectId, sessionId) as any
    if (!row) return null
    return {
      id: Number(row.id),
      toEventId: Number(row.to_event_id || 0),
      summary: String(row.summary || ''),
      model: String(row.model || '')
    }
  }

  updateSummaryVersioned(projectId: number, sessionId: string, id: number, toEventId: number, summary: string, model: string): boolean {
    const result = this.lib.db.prepare(`
      UPDATE ai_agent_summaries SET summary = ?, tokens = ?, model = ?
      WHERE id = ? AND to_event_id = ?
        AND id = (SELECT id FROM ai_agent_summaries WHERE project_id = ? AND session_id = ? ORDER BY id DESC LIMIT 1)
    `).run(summary, Math.max(1, estimateTokens(summary)), model, id, toEventId, projectId, sessionId)
    return Number(result.changes) > 0
  }

  usageParts(projectId: number, sessionId: string): { summaryTokens: number; messageTokens: number } {
    const summaryRow = this.summaryRow(projectId, sessionId)
    const summaryTokens = estimateTokens(summaryRow?.summary ? summaryRow.summary.slice(0, CONTEXT_LIMITS.summaryInjectChars) : '')
    const coveredTo = summaryRow?.toEventId || 0
    const pending = this.rowsAfter(projectId, sessionId, coveredTo).filter(row => row.kind === 'user' || row.kind === 'assistant')
    return { summaryTokens, messageTokens: pending.reduce((sum, row) => sum + eventCost(row), 0) }
  }

  usage(projectId: number, sessionId: string, budget: number, reserved = 0, breakdown?: { system: number; tools: number }): AgentContextUsage {
    const parts = this.usageParts(projectId, sessionId)
    const usedTokens = Math.max(0, reserved) + parts.summaryTokens + parts.messageTokens
    const safeBudget = Math.max(CONTEXT_LIMITS.usageBudgetFloor, budget)
    const usage: AgentContextUsage = { usedTokens, budget: safeBudget, percent: Math.min(100, Math.round(usedTokens / safeBudget * 100)) }
    if (breakdown) {
      usage.breakdown = {
        system: Math.max(0, breakdown.system),
        tools: Math.max(0, breakdown.tools),
        summary: parts.summaryTokens,
        messages: parts.messageTokens
      }
    }
    return usage
  }

  saveUsage(entry: AgentUsageLedger): void {
    this.lib.db.prepare(`
      INSERT OR REPLACE INTO ai_agent_usage(
        turn_id, project_id, session_id, system_tokens, tool_tokens, summary_tokens, message_tokens,
        used_tokens, peak_tokens, provider_input_tokens, provider_output_tokens, budget, steps, compacted, created_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      entry.turnId, entry.projectId, entry.sessionId, entry.systemTokens, entry.toolTokens, entry.summaryTokens,
      entry.messageTokens, entry.usedTokens, entry.peakTokens, entry.providerInputTokens, entry.providerOutputTokens,
      entry.budget, entry.steps, entry.compacted ? 1 : 0, entry.createdAt
    )
  }

  latestUsage(projectId: number, sessionId: string): AgentUsageLedger | null {
    const row = this.lib.db.prepare(`
      SELECT * FROM ai_agent_usage WHERE project_id = ? AND session_id = ? ORDER BY created_at DESC LIMIT 1
    `).get(projectId, sessionId) as any
    if (!row) return null
    return {
      turnId: String(row.turn_id),
      projectId: Number(row.project_id),
      sessionId: String(row.session_id),
      systemTokens: Number(row.system_tokens || 0),
      toolTokens: Number(row.tool_tokens || 0),
      summaryTokens: Number(row.summary_tokens || 0),
      messageTokens: Number(row.message_tokens || 0),
      usedTokens: Number(row.used_tokens || 0),
      peakTokens: Number(row.peak_tokens || 0),
      providerInputTokens: row.provider_input_tokens == null ? null : Number(row.provider_input_tokens),
      providerOutputTokens: row.provider_output_tokens == null ? null : Number(row.provider_output_tokens),
      budget: Number(row.budget || 0),
      steps: Number(row.steps || 0),
      compacted: Number(row.compacted || 0) === 1,
      createdAt: String(row.created_at || '')
    }
  }

  storeArtifact(turnId: string, toolName: string, kind: string, payload: unknown): { id: number; bytes: number; chars: number; preview: string } | null {
    const text = JSON.stringify(payload ?? null)
    if (text.length <= ARTIFACT_LIMITS.inlineThresholdChars) return null
    const bytes = Buffer.byteLength(text)
    const sha = crypto.createHash('sha256').update(text).digest('hex')
    const result = this.lib.db.prepare(`
      INSERT INTO ai_agent_artifacts(turn_id, tool_name, kind, payload_json, bytes, sha256, created_at)
      VALUES(?,?,?,?,?,?,?)
    `).run(turnId, toolName, kind, text, bytes, sha, new Date().toISOString())
    return { id: Number(result.lastInsertRowid), bytes, chars: text.length, preview: text.slice(0, ARTIFACT_LIMITS.previewChars) }
  }

  artifactSlice(artifactId: number, projectId: number, offset: number = 0, length: number = ARTIFACT_LIMITS.sliceDefaultChars): { text: string; total: number } | null {
    const row = this.lib.db.prepare('SELECT a.payload_json FROM ai_agent_artifacts a JOIN ai_agent_turns t ON t.id = a.turn_id WHERE a.id = ? AND t.project_id = ?').get(artifactId, projectId) as { payload_json: string } | undefined
    if (!row?.payload_json) return null
    return { text: row.payload_json.slice(Math.max(0, offset), Math.max(0, offset) + Math.max(1, Math.min(ARTIFACT_LIMITS.sliceMaxChars, length))), total: row.payload_json.length }
  }
}

const DIGEST_CALLS = 12
const LEGACY_TRUNCATED_ERROR = '模型输出达到长度上限，本次回答未完成。可调高单次输出上限或降低思考强度后重试。'
function normalizeStoredError(value: unknown): string | null {
  if (value == null) return null
  const text = String(value)
  return text === LEGACY_TRUNCATED_ERROR ? AGENT_TRUNCATED_MESSAGE : text
}
function goalView(row: any): AgentGoalView {
  return {
    id: String(row.id),
    projectId: Number(row.project_id),
    sessionId: String(row.session_id),
    objective: String(row.objective || ''),
    maxTurns: Number(row.max_turns || 0),
    turnsUsed: Number(row.turns_used || 0),
    limitMs: Number(row.limit_ms || 0),
    tokenBudget: Number(row.token_budget || 0),
    usedTokens: Number(row.used_tokens || 0),
    status: String(row.status || 'paused') as AgentGoalStatus,
    stopReason: row.stop_reason === 'time_budget' || row.stop_reason === 'token_budget' ? row.stop_reason : null,
    error: normalizeStoredError(row.error),
    budgetStartedAt: String(row.budget_started_at || row.created_at || ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  }
}
function eventMessage(row: EventRow): { role: 'user' | 'assistant'; content: string; attachments?: any[]; toolCalls?: any[] } | null {
  if (row.kind !== 'user' && row.kind !== 'assistant') return null
  const payload = parseJson<any>(row.payload_json, {})
  return {
    role: row.kind,
    content: String(payload.content || ''),
    attachments: row.kind === 'user' && Array.isArray(payload.attachments) ? payload.attachments : undefined,
    toolCalls: row.kind === 'assistant' && Array.isArray(payload.toolCalls) ? payload.toolCalls : undefined
  }
}

function eventCost(row: EventRow): number {
  const message = eventMessage(row)
  if (!message) return 0
  const attachmentNote = (message.attachments || []).map(a => `[附件:${a.name}]`).join(' ')
  const text = (attachmentNote ? `${message.content}\n${attachmentNote}` : message.content) + toolDigest(message)
  return Math.max(1, estimateTokens(text) + 4)
}

function toolDigest(message: any): string {
  if (message?.role !== 'assistant' || !Array.isArray(message.toolCalls) || !message.toolCalls.length) return ''
  const lines = message.toolCalls.slice(-DIGEST_CALLS).map((call: any) => {
    const args = call?.args && typeof call.args === 'object' ? JSON.stringify(call.args) : ''
    const result = String(call?.error || call?.summary || '')
    return `${String(call?.name || 'tool')}(${args.slice(0, 60)}) → ${result.slice(0, 80)}`
  })
  return `\n[操作记录]\n${lines.join('\n')}`
}