import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'
import { AgentStore } from '../../src/main/agent/store'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

test('@suite-fast agent-sessions：删除会话清空事件并复用未对话的空会话', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-sessions-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const store = new AgentStore(db)
    const active = store.createSession(0, '要删除的会话')
    const empty = store.createSession(0, '新会话')
    const turn = store.createTurn(0, active.id, 'local', 'fake')
    store.append(turn, 'user', { content: '旧消息' })
    store.saveUndo(turn, 0, { old: true })
    const artifact = store.storeArtifact(turn, 'project_get', 'json', { text: '字'.repeat(30000) })!
    expect(artifact).toMatchObject({ chars: 30011, bytes: 90011 })
    expect(store.artifactSlice(artifact.id, 0, 0, 5)).toEqual({ text: '{"tex', total: 30011 })
    db.db.prepare("INSERT INTO ai_agent_summaries(project_id, session_id, from_event_id, to_event_id, summary, tokens, model, created_at) VALUES(0,?,1,1,'摘要',1,'fake',?)").run(active.id, new Date().toISOString())

    expect(store.emptySession(0)).toBe(empty.id)
    expect(store.deleteSession(0, active.id)).toBe(true)
    expect(store.sessionExists(0, active.id)).toBe(false)
    expect(store.sessionExists(0, empty.id)).toBe(true)
    expect(store.emptySession(0)).toBe(empty.id)
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM ai_agent_events WHERE turn_id = ?').get(turn)?.n).toBe(0)
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM ai_agent_artifacts WHERE turn_id = ?').get(turn)?.n).toBe(0)
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM ai_agent_undo WHERE turn_id = ?').get(turn)?.n).toBe(0)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})