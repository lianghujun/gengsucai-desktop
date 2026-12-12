import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeDir } from '../support/files'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

test('@suite-fast project-delete-cleanup：删除项目清理会话、产物、结果、能力与平台任务', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-project-delete-'))
  let db: any = null
  let individuals: any = null
  try {
    db = new LibraryDB(root, dict)
    const projectId = db.createAiProject({ name: '删除清理测试', assetIds: [] })
    const now = new Date().toISOString()
    db.db.prepare("INSERT INTO ai_agent_turns(id, project_id, status, provider, started_at) VALUES('turn-1', ?, 'done', 'test', ?)").run(projectId, now)
    db.db.prepare("INSERT INTO ai_agent_events(turn_id, seq, kind, payload_json, created_at) VALUES('turn-1', 1, 'test', '{}', ?)").run(now)
    db.db.prepare("INSERT INTO ai_agent_artifacts(turn_id, tool_name, kind, payload_json, bytes, created_at) VALUES('turn-1', 'tool', 'test', '{}', 2, ?)").run(now)
    db.db.prepare("INSERT INTO ai_agent_undo(turn_id, project_id, snapshot_json, created_at) VALUES('turn-1', ?, '{}', ?)").run(projectId, now)
    db.db.prepare("INSERT INTO ai_shot_results(project_id, outline_id, kind, rel_path, created_at) VALUES(?, 1, 'video', 'x.mp4', ?)").run(projectId, now)
    db.db.prepare("INSERT INTO capability_events(project_id, turn_id, capability_id, permission, status, started_at) VALUES(?, 'turn-1', 'mcp', 'read', 'done', ?)").run(projectId, now)
    db.db.prepare("INSERT INTO platform_tasks(platform, task_id, project_id, kind, created_at, updated_at) VALUES('kling', 'task-1', ?, 'video', ?, ?)").run(projectId, now, now)
    expect(db.deleteAiProject(projectId)).toBe(true)
    const count = (table: string, where = 'project_id = ?') => (db.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(projectId) as { n: number }).n
    expect(count('ai_agent_turns')).toBe(0)
    expect(count('ai_agent_events', 'turn_id = ?')).toBe(0)
    expect(count('ai_agent_artifacts', 'turn_id = ?')).toBe(0)
    expect(count('ai_agent_undo')).toBe(0)
    expect(count('ai_shot_results')).toBe(0)
    expect(count('capability_events')).toBe(0)
    expect(count('platform_tasks')).toBe(0)
  } finally {
    try { db?.db?.close() } catch {}
    removeDir(root)
  }
})