import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'

const dict: Dictionary = { version: 1, groups: [], technical: [] }
const DAY = 24 * 60 * 60 * 1000

test('@suite-fast project-file-sweep：无人引用的项目文件先标记，重新引用取消标记，超过保留期才删除', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-project-sweep-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const projectId = db.createAiProject({ name: '延迟清除', assetIds: [] })
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episode.nodes.find(node => node.kind === 'episode')!.id, title: '第1场', sort: 0 }] })!
    const outline = db.applyOutline(projectId, { nodes: [{ kind: 'shot', parentId: scene.nodes.find(node => node.kind === 'scene')!.id, title: '镜头1', sourceKind: 'planned', sort: 0 }] })!
    const shotId = outline.shots[0].outlineId

    const frameRel = `ai-projects/${projectId}/frames/first.png`
    const staleRel = `ai-projects/${projectId}/frames/stale.png`
    for (const rel of [frameRel, staleRel]) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
      fs.writeFileSync(path.join(root, rel), Buffer.from('fake-png'))
    }
    db.updateOutlineShot(projectId, shotId, { firstRel: frameRel })

    const now = Date.now()
    expect(db.sweepProjectFiles(7, now)).toMatchObject({ marked: 1, removed: 0 })
    expect(fs.existsSync(path.join(root, staleRel))).toBe(true)

    db.updateOutlineShot(projectId, shotId, { lastRel: staleRel })
    expect(db.sweepProjectFiles(7, now).marked).toBe(0)
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM ai_project_orphan_files').get()?.n).toBe(0)

    db.updateOutlineShot(projectId, shotId, { lastRel: null })
    db.sweepProjectFiles(7, now)
    expect(db.sweepProjectFiles(7, now + 3 * DAY).removed).toBe(0)
    expect(db.sweepProjectFiles(7, now + 8 * DAY).removed).toBe(1)
    expect(fs.existsSync(path.join(root, staleRel))).toBe(false)
    expect(fs.existsSync(path.join(root, frameRel))).toBe(true)

    const orphanRel = db.saveShotResultFile(projectId, Buffer.from('orphan'), 'png')
    const orphanId = db.addShotResult({ projectId, outlineId: 999999, kind: 'image', relPath: orphanRel })
    expect(db.sweepProjectFiles(7, now + 9 * DAY).marked).toBe(1)
    expect(db.sweepProjectFiles(7, now + 17 * DAY).removed).toBe(1)
    expect(fs.existsSync(path.join(root, orphanRel))).toBe(false)
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM ai_shot_results WHERE id = ?').get(orphanId)?.n).toBe(0)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast project-file-sweep：删除镜头结果立即清掉胶片条，巡检回收无主胶片条', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-strip-sweep-'))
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

    db.sweepProjectFiles(7)
    expect(fs.existsSync(stale)).toBe(false)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})