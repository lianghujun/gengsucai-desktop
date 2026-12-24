import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

test('@suite-fast project-audio-tracks：背景与音乐轨添加、删除、随镜头删除', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-audio-tracks-'))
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
    const ambientFile = path.join(root, 'ambient.wav')
    const musicFile = path.join(root, 'music.wav')
    fs.writeFileSync(ambientFile, Buffer.from('ambient'))
    fs.writeFileSync(musicFile, Buffer.from('music'))
    const withAmbient = db.addShotAudioTrack(projectId, shotId, 'ambient', ambientFile)!
    expect(withAmbient.length).toBe(1)
    expect(withAmbient[0].track).toBe('ambient')
    expect(fs.existsSync(path.join(root, withAmbient[0].relPath))).toBe(true)
    const ambientId = withAmbient[0].id
    const withMusic = db.addShotAudioTrack(projectId, shotId, 'music', musicFile)!
    expect(withMusic.length).toBe(2)
    expect(withMusic.find(row => row.track === 'music')).toBeTruthy()
    expect(db.removeShotAudioTrack(projectId, ambientId)).toBe(true)
    const afterRemove = db.listShotAudioTracks(projectId, shotId)
    expect(afterRemove.length).toBe(1)
    expect(afterRemove[0].track).toBe('music')
    expect(fs.existsSync(path.join(root, withAmbient[0].relPath))).toBe(true)
    const musicRel = afterRemove[0].relPath
    db.applyOutline(projectId, { removeNodeIds: [shotId] })
    expect(db.listShotAudioTracks(projectId, shotId).length).toBe(0)
    expect(fs.existsSync(path.join(root, musicRel))).toBe(true)
    expect(db.cleanupProjectFiles(projectId).removed).toBe(0)
    db.db.prepare('DELETE FROM ai_project_history WHERE project_id = ?').run(projectId)
    expect(db.cleanupProjectFiles(projectId).removed).toBe(2)
    expect(fs.existsSync(path.join(root, musicRel))).toBe(false)
    expect(fs.existsSync(path.join(root, withAmbient[0].relPath))).toBe(false)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
