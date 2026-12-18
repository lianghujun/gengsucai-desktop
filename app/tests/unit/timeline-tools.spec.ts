import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'
import { TOOLS } from '../../src/main/agent/tools'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

function silentWav(file: string, seconds: number): void {
  const rate = 8000
  const data = Buffer.alloc(rate * seconds * 2)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  fs.writeFileSync(file, Buffer.concat([header, data]))
}

test('@suite-fast timeline：混音片段增改分合、镜头锚定与总输出撤销', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-timeline-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const projectId = db.createAiProject({ name: '混音自检', assetIds: [] })
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const episodeId = episode.nodes.find(node => node.kind === 'episode')!.id
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episodeId, title: '第1场', sort: 0 }] })!
    const sceneId = scene!.nodes.find(node => node.kind === 'scene')!.id
    const two = db.applyOutline(projectId, { nodes: [
      { kind: 'shot', parentId: sceneId, title: '第1镜', sort: 0 },
      { kind: 'shot', parentId: sceneId, title: '第2镜', sort: 1 }
    ] })!
    const first = two.shots[0].outlineId
    db.updateOutlineShot(projectId, first, { durationMs: 3000 })
    db.updateOutlineShot(projectId, two.shots[1].outlineId, { durationMs: 4000 })

    const voice = path.join(root, 'line.wav')
    silentWav(voice, 2)
    const uiActions: any[] = []
    const ctx: any = {
      db,
      projectId,
      refs: [],
      settings: {},
      sessionId: 's1',
      turnId: 't1',
      uiAction: (action: any) => uiActions.push(action)
    }
    const tool = (name: string) => TOOLS.find(item => item.name === name)!

    const track = await tool('shot_audio_track_add').run(ctx, { outlineId: first, track: 'dialogue', filePath: voice })
    expect(track.data.tracks[0].track).toBe('dialogue')
    await tool('shot_audio_track_add').run(ctx, { outlineId: first, track: 'music', filePath: voice })
    const musicClip = db.timeline.clips(projectId).find(clip => clip.sourceTrackId != null && clip.lane === 'music')!
    expect(musicClip.anchorOutlineId).toBe(first)
    const laneShift = await tool('timeline_clip_update').run(ctx, { clipId: musicClip.id, lane: 'sfx' })
    expect((laneShift.data as any).clip.lane).toBe('sfx')
    await tool('timeline_clip_update').run(ctx, { clipId: musicClip.id, lane: 'music' })

    const added = await tool('timeline_clip_add').run(ctx, { lane: 'music', filePath: voice, name: '铺底', startMs: 500 })
    const clipId = Number((added.data as any).clip.id)
    expect(added.changed?.created[0]).toMatchObject({ kind: 'clip', id: clipId })

    const read = await tool('timeline_get').run(ctx, {})
    const clips = (read.data as any).clips
    expect(clips.some((clip: any) => clip.id === clipId && clip.durationMs === 2000)).toBe(true)
    const trackClip = clips.find((clip: any) => clip.sourceTrackId != null)
    expect(trackClip.name).toBe('第1镜')
    expect(trackClip.startMs).toBe(0)

    const split = await tool('timeline_clip_split').run(ctx, { clipId, atMs: 1500 })
    expect(split.changed?.created).toHaveLength(1)
    expect(split.changed?.updated).toHaveLength(1)
    const merged = await tool('timeline_clip_merge').run(ctx, { clipId })
    expect((merged.data as any).clip.outMs).toBe(2000)

    const master = await tool('timeline_master_set').run(ctx, { masterGainDb: 3, loudnessNorm: true })
    expect((master.data as any).state).toMatchObject({ masterGainDb: 3, loudnessNorm: true })
    const undo = await tool('timeline_undo').run(ctx, {})
    expect((undo.data as any).state).toMatchObject({ masterGainDb: 0, loudnessNorm: false })

    db.applyOutline(projectId, { nodes: [{ id: first, sort: 1 }, { id: two.shots[1].outlineId, sort: 0 }] })
    const after = await tool('timeline_get').run(ctx, {})
    const moved = (after.data as any).clips.find((clip: any) => clip.sourceTrackId != null)
    expect(moved.startMs).toBe(4000)

    db.timeline.updateClip(projectId, moved.id, { startMs: 1000 })
    const rebound = db.timeline.clips(projectId).find(clip => clip.id === moved.id)!
    expect(rebound.startMs).toBe(1000)
    expect(rebound.anchorOutlineId).toBe(two.shots[1].outlineId)

    db.applyOutline(projectId, { nodes: [{ id: first, sort: 0 }, { id: two.shots[1].outlineId, sort: 1 }] })
    const followed = db.timeline.clips(projectId).find(clip => clip.id === moved.id)!
    expect(followed.startMs).toBe(4000)

    const editVersion = db.edit.getBundle(projectId).version
    db.edit.patch(projectId, { baseVersion: editVersion, shots: [{ outlineId: first, inMs: 0, outMs: 1500 }] })
    const trimmed = db.timeline.getBundle(projectId)
    expect(trimmed.spans[0].durationMs).toBe(1500)
    expect(trimmed.spans[1].startMs).toBe(3000)
    expect(trimmed.clips.find(clip => clip.id === moved.id)?.startMs).toBe(4000)

    await tool('ui_action').run(ctx, { action: 'mix', projectId, clipId })
    expect(uiActions[0]).toMatchObject({ action: 'mix', projectId, clipId })

    db.deleteAiProject(projectId)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
