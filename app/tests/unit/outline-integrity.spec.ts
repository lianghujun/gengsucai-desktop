import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeDir } from '../support/files'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

test('@suite-fast outline-integrity：大纲层级校验与删除不回写', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-outline-integrity-'))
  let db: any = null
  let individuals: any = null
  try {
    db = new LibraryDB(root, dict)
    const projectId = db.createAiProject({ name: '大纲完整性', assetIds: [] })
    expect(db.getAiProject(projectId).aspectRatio).toBe('16:9')
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })
    const episodeId = episode!.nodes.find(node => node.kind === 'episode')!.id
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episodeId, title: '第1场', sort: 0 }] })
    const sceneId = scene!.nodes.find(node => node.kind === 'scene')!.id
    expect(() => db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: null, title: '无父场次' }] })).toThrow('场次与镜头必须有父节点')
    expect(() => db.applyOutline(projectId, { nodes: [{ kind: 'shot', parentId: episodeId, title: '层级错误', sourceKind: 'planned' }] })).toThrow('大纲层级不合法')
    expect(() => db.applyOutline(projectId, { nodes: [{ kind: 'shot', parentId: 999999, title: '不存在父节点', sourceKind: 'planned' }] })).toThrow('大纲父节点不存在')
    const shot = db.applyOutline(projectId, { nodes: [{ kind: 'shot', parentId: sceneId, title: '镜头1', sourceKind: 'planned', sort: 0 }] })
    const shotId = shot!.shots[0].outlineId
    db.applyOutline(projectId, { removeNodeIds: [shotId] })
    const after = db.getAiOutlineBundle(projectId)!
    expect(after.shots.some(item => item.outlineId === shotId)).toBe(false)
  } finally {
    try { db?.db?.close() } catch {}
    removeDir(root)
  }
})