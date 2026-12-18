import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

test('@suite-fast project-audio-tracks：台词轨与背景声轨添加、删除、随镜头删除', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-audio-tracks-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const projectId = db.createAiProject({ name: '双轨', assetIds: [] })
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const episodeId = episode.nodes.find(node => node.kind === 'episode')!.id
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episodeId, title: '第1场', sort: 0 }] })!
    const sceneId = scene.nodes.find(node => node.kind === 'scene')!.id
    const shot = db.applyOutline(projectId, { nodes: [{ kind: 'shot', parentId: sceneId, title: '镜头1', sourceKind: 'planned', sort: 0 }] })!
    const shotId = shot.shots[0].outlineId
    const dialogueFile = path.join(root, 'dialogue.wav')
    const ambientFile = path.join(root, 'ambient.wav')
    fs.writeFileSync(dialogueFile, Buffer.from('dialogue'))
    fs.writeFileSync(ambientFile, Buffer.from('ambient'))
    const withDialogue = db.addShotAudioTrack(projectId, shotId, 'dialogue', dialogueFile, ['c1', 'c2', 'c1'])!
    expect(withDialogue.length).toBe(1)
    expect(withDialogue[0].track).toBe('dialogue')
    expect(withDialogue[0].castIds).toEqual(['c1', 'c2'])
    expect(fs.existsSync(path.join(root, withDialogue[0].relPath))).toBe(true)
    const dialogueId = withDialogue[0].id
    expect(db.setShotAudioTrackCast(projectId, dialogueId, ['c2'])?.[0].castIds).toEqual(['c2'])
    const withAmbient = db.addShotAudioTrack(projectId, shotId, 'ambient', ambientFile)!
    expect(withAmbient.length).toBe(2)
    expect(withAmbient.find(row => row.track === 'ambient')!.castIds).toEqual([])
    expect(db.removeShotAudioTrack(projectId, dialogueId)).toBe(true)
    const afterRemove = db.listShotAudioTracks(projectId, shotId)
    expect(afterRemove.length).toBe(1)
    expect(afterRemove[0].track).toBe('ambient')
    expect(fs.existsSync(path.join(root, withDialogue[0].relPath))).toBe(true)
    const ambientRel = afterRemove[0].relPath
    db.applyOutline(projectId, { removeNodeIds: [shotId] })
    expect(db.listShotAudioTracks(projectId, shotId).length).toBe(0)
    expect(fs.existsSync(path.join(root, ambientRel))).toBe(true)
    const now = Date.now()
    expect(db.sweepProjectFiles(7, now).marked).toBe(2)
    expect(db.sweepProjectFiles(7, now + 8 * 24 * 60 * 60 * 1000).removed).toBe(2)
    expect(fs.existsSync(path.join(root, ambientRel))).toBe(false)
    expect(fs.existsSync(path.join(root, withDialogue[0].relPath))).toBe(false)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
