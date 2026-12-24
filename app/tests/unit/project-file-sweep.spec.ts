import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

test('@suite-fast project-file-sweep：无引用项目文件立即清理，引用与结果记录保留', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-project-sweep-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const projectId = db.createAiProject({ name: '立即清理', assetIds: [] })
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episode.nodes.find(node => node.kind === 'episode')!.id, title: '第1场', sort: 0 }] })!
    const outline = db.applyOutline(projectId, { nodes: [{ kind: 'shot', parentId: scene.nodes.find(node => node.kind === 'scene')!.id, title: '镜头1', sourceKind: 'planned', sort: 0 }] })!
    const shotId = outline.shots[0].outlineId

    const frameRel = `ai-projects/${projectId}/frames/first.png`
    fs.mkdirSync(path.dirname(path.join(root, frameRel)), { recursive: true })
    fs.writeFileSync(path.join(root, frameRel), Buffer.from('fake-png'))
    db.updateOutlineShot(projectId, shotId, { firstRel: frameRel })

    expect(db.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ai_project_orphan_files'").get()).toBeUndefined()

    const staleRel = `ai-projects/${projectId}/frames/stale.png`
    fs.mkdirSync(path.dirname(path.join(root, staleRel)), { recursive: true })
    fs.writeFileSync(path.join(root, staleRel), Buffer.from('fake-png'))
    expect(db.cleanupProjectFiles(projectId)).toMatchObject({ removed: 1 })
    expect(fs.existsSync(path.join(root, staleRel))).toBe(false)
    expect(fs.existsSync(path.join(root, frameRel))).toBe(true)

    const lastRel = `ai-projects/${projectId}/frames/last.png`
    fs.writeFileSync(path.join(root, lastRel), Buffer.from('fake-png'))
    db.updateOutlineShot(projectId, shotId, { lastRel })
    expect(fs.existsSync(path.join(root, lastRel))).toBe(true)
    db.updateOutlineShot(projectId, shotId, { lastRel: null })
    expect(fs.existsSync(path.join(root, lastRel))).toBe(false)
    expect(fs.existsSync(path.join(root, frameRel))).toBe(true)

    const historyRel = `ai-projects/${projectId}/audio/history.wav`
    fs.mkdirSync(path.dirname(path.join(root, historyRel)), { recursive: true })
    fs.writeFileSync(path.join(root, historyRel), Buffer.from('fake-wav'))
    db.history.record(projectId, '测试历史', JSON.stringify({ audio: historyRel }))
    expect(db.cleanupProjectFiles(projectId).removed).toBe(0)
    expect(fs.existsSync(path.join(root, historyRel))).toBe(true)
    db.db.prepare('DELETE FROM ai_project_history WHERE project_id = ?').run(projectId)
    expect(db.cleanupProjectFiles(projectId)).toMatchObject({ removed: 1 })
    expect(fs.existsSync(path.join(root, historyRel))).toBe(false)

    const orphanRel = db.saveShotResultFile(projectId, Buffer.from('orphan'), 'png')
    const orphanId = db.addShotResult({ projectId, outlineId: 999999, kind: 'image', relPath: orphanRel })
    expect(db.cleanupProjectFiles(projectId)).toMatchObject({ removed: 1 })
    expect(fs.existsSync(path.join(root, orphanRel))).toBe(false)
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM ai_shot_results WHERE id = ?').get(orphanId)?.n).toBe(0)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast project-file-sweep：删除镜头结果立即清掉胶片条，巡检回收无主胶片条', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-strip-sweep-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const projectId = db.createAiProject({ name: '胶片条', assetIds: [] })
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episode.nodes.find(node => node.kind === 'episode')!.id, title: '第1场', sort: 0 }] })!
    const outline = db.applyOutline(projectId, { nodes: [{ kind: 'shot', parentId: scene.nodes.find(node => node.kind === 'scene')!.id, title: '镜头1', sourceKind: 'planned', sort: 0 }] })!
    const shotId = outline.shots[0].outlineId
    const rel = db.saveShotResultFile(projectId, Buffer.from('fake-video'), 'png')
    const resultId = db.addShotResult({ projectId, outlineId: shotId, kind: 'image', relPath: rel })
    const stripsRoot = path.join(root, `ai-projects/${projectId}/strips`)
    const owned = path.join(stripsRoot, `${resultId}-0-4`)
    const stale = path.join(stripsRoot, `${resultId + 100}-0-4`)
    for (const dir of [owned, stale]) {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, '0.jpg'), Buffer.from('jpg'))
    }

    expect(db.deleteShotResults(projectId, [resultId])).toBe(1)
    expect(fs.existsSync(owned)).toBe(false)

    db.cleanupProjectFiles()
    expect(fs.existsSync(stale)).toBe(false)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})