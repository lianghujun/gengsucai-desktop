import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeDir } from '../support/files'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

test('@suite-fast scene-cast：场景角色随场次同步，参考图为拷贝，手工场景角色可新增', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-scene-cast-'))
  let db: any = null
  let individuals: any = null
  try {
    db = new LibraryDB(root, dict)
    const projectId = db.createAiProject({ name: '场景角色', assetIds: [] })
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const episodeId = episode.nodes.find(node => node.kind === 'episode')!.id
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episodeId, title: '卧室床上', synopsis: '清晨', sort: 0 }] })!
    const sceneNodeId = scene.nodes.find(node => node.kind === 'scene')!.id
    const sceneCastId = `scene:${sceneNodeId}`

    const created = scene.cast.find(role => role.id === sceneCastId)!
    expect(created.kind).toBe('scene')
    expect(created.name).toBe('卧室床上')
    expect(created.sceneNodeId).toBe(sceneNodeId)

    const renamed = db.applyOutline(projectId, { nodes: [{ id: sceneNodeId, kind: 'scene', title: '卧室地板', sort: 0 }] })!
    expect(renamed.cast.find(role => role.id === sceneCastId)!.name).toBe('卧室地板')

    const refImage = path.join(root, 'ref.png')
    fs.writeFileSync(refImage, Buffer.from('fake-png'))
    const bound = db.addProjectCastRef(projectId, sceneCastId, refImage)!
    expect(bound.cast.find(role => role.id === sceneCastId)!.refs.length).toBe(1)

    db.addProjectCast(projectId, { castId: 'manual-role', name: '路人' })
    const manual = db.addProjectCastRef(projectId, 'manual-role', refImage)!
    expect(manual.cast.find(role => role.id === 'manual-role')!.refs.length).toBe(1)

    db.addProjectCast(projectId, { castId: 'manual-scene', name: '手工场景', kind: 'scene' })
    expect(() => db.addProjectCast(projectId, { castId: 'scene:999999', name: '伪造', kind: 'scene' })).toThrow()
    db.applyOutline(projectId, { removeNodeIds: [sceneNodeId] })
    const after = db.getAiOutlineBundle(projectId)!
    expect(after.cast.some(role => role.id === sceneCastId)).toBe(false)
  } finally {
    try { db?.db?.close() } catch {}
    removeDir(root)
  }
})