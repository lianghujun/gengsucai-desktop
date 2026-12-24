import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeDir } from '../support/files'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'
import { buildSrt, chooseVideoEncoder } from '../../src/main/edit-render'
import { transitionFromDirection } from '../../src/shared/ai'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

function writeWav(file: string): void {
  const rate = 8000
  const samples = rate
  const data = Buffer.alloc(44 + samples * 2)
  data.write('RIFF', 0)
  data.writeUInt32LE(36 + samples * 2, 4)
  data.write('WAVE', 8)
  data.write('fmt ', 12)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(1, 22)
  data.writeUInt32LE(rate, 24)
  data.writeUInt32LE(rate * 2, 28)
  data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36)
  data.writeUInt32LE(samples * 2, 40)
  fs.writeFileSync(file, data)
}

function seedShot(db: LibraryDB, projectId: number): number {  let outline = db.applyOutline(projectId, { nodes: [{ parentId: null, kind: 'episode', sort: 0, title: '第1集' }] })!
  const episodeId = outline.nodes.find(node => node.kind === 'episode')!.id
  outline = db.applyOutline(projectId, { nodes: [{ parentId: episodeId, kind: 'scene', sort: 0, title: '第1场' }] })!
  const sceneId = outline.nodes.find(node => node.kind === 'scene')!.id
  outline = db.applyOutline(projectId, { nodes: [{ parentId: sceneId, kind: 'shot', sort: 0, title: '测试镜' }] })!
  const outlineId = outline.shots[0].outlineId
  db.updateOutlineShot(projectId, outlineId, { durationMs: 3000, dialogue: [{ text: '你好世界' }] as any, firstRel: 'frames/first.png' })
  return outlineId
}

test('@suite-fast content-pipeline：装配版本、审片决策、声音库与系列台账', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-content-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const projectId = db.createAiProject({ name: '流水线测试', assetIds: [] })
    fs.mkdirSync(path.join(root, 'frames'), { recursive: true })
    fs.writeFileSync(path.join(root, 'frames', 'first.png'), 'placeholder')
    const outlineId = seedShot(db, projectId)

    const bundle = db.edit.getBundle(projectId)
    expect(bundle.shots.length).toBe(1)
    expect(bundle.shots[0].outlineId).toBe(outlineId)
    expect(bundle.shots[0].durationMs).toBe(3000)
    expect(bundle.shots[0].subtitle).toBe('你好世界')

    const next = db.edit.patch(projectId, {
      baseVersion: bundle.version,
      shots: [{ outlineId, inMs: 500, outMs: 2500, subtitle: '你好' }]
    })
    expect(next.version).toBe(bundle.version + 1)
    expect(db.edit.patch(projectId, { baseVersion: next.version }).version).toBe(next.version)
    expect(next.shots[0].durationMs).toBe(2000)
    expect(next.shots[0].subtitle).toBe('你好')
    expect(() => db!.edit.patch(projectId, { baseVersion: bundle.version, shots: [{ outlineId, inMs: 0, outMs: 1000 }] })).toThrow()

    const sceneId = db.getAiOutlineBundle(projectId)!.nodes.find(node => node.kind === 'scene')!.id
    db.applyOutline(projectId, { nodes: [{ parentId: sceneId, kind: 'shot', sort: 1, title: '第二镜' }] })
    const secondShotId = db.getAiOutlineBundle(projectId)!.shots.find(shot => shot.outlineId !== outlineId)!.outlineId
    db.updateOutlineShot(projectId, secondShotId, { durationMs: 4000 })
    const transitionBase = db.edit.getBundle(projectId)
    expect(transitionBase.shots.find(shot => shot.outlineId === secondShotId)?.transition).toBe('cut')
    const transitionNext = db.edit.patch(projectId, { baseVersion: transitionBase.version, shots: [{ outlineId: secondShotId, transition: 'dissolve', transitionMs: 600 }] })
    expect(transitionNext.shots.find(shot => shot.outlineId === secondShotId)).toMatchObject({ transition: 'dissolve', transitionMs: 600 })
    expect(db.getAiOutlineBundle(projectId)!.shots.find(shot => shot.outlineId === secondShotId)!.direction?.transition)
      .toMatchObject({ type: 'dissolve', durationMs: 600 })
    const firstEdge = db.edit.patch(projectId, { baseVersion: transitionNext.version, shots: [{ outlineId, transition: 'cut', transitionMs: 200 }] })
    expect(firstEdge.shots.find(shot => shot.outlineId === outlineId)?.transition).toBe('fade')
    expect(db.getAiOutlineBundle(projectId)!.shots.find(shot => shot.outlineId === outlineId)!.direction?.transition ?? null).toBeNull()

    expect(transitionFromDirection({ transition: { type: 'dissolve', durationMs: 600 } })).toEqual({ type: 'dissolve', durationMs: 600 })
    expect(transitionFromDirection({ transition: { type: '硬切' } })).toBeNull()
    expect(transitionFromDirection({ transition: { type: '没有这种转场' } })).toBeNull()

    const srtBundle = {
      shots: [
        { durationMs: 1000, inMs: 0, outMs: 1000, subtitle: 'A', transition: 'fade', dialogue: [{ text: 'x', startMs: 0 }] },
        { durationMs: 1000, inMs: 0, outMs: 1000, subtitle: 'B', transition: 'dissolve', dialogue: [{ text: 'x', startMs: 0 }] },
        { durationMs: 1000, inMs: 0, outMs: 1000, subtitle: 'C', transition: 'cut', dialogue: [] }
      ]
    } as any
    expect(buildSrt(srtBundle, true).events.map(item => item.startMs)).toEqual([80, 1080, 2060])
    expect(buildSrt(srtBundle, false).events.map(item => item.startMs)).toEqual([80, 1080, 2060])
    expect(chooseVideoEncoder(' V....D libopenh264    OpenH264 H.264 encoder')).toBe('libopenh264')
    expect(chooseVideoEncoder(' V....D libx264    libx264 H.264 encoder')).toBe('libx264')

    const settings = { agent: { models: [], analysisModelId: '' }, tagThreshold: 0, requiredGroups: [] } as any
    const basic = await db.review.run(projectId, settings)
    expect(basic.model).toBeNull()
    expect(basic.warnings.length).toBe(0)
    const review = await db.review.run(projectId, settings, undefined, { vision: true })
    expect(review.findings.some(item => item.code === 'still-frame')).toBe(true)
    expect(review.warnings.length).toBeGreaterThan(0)
    const finding = review.findings[0]
    expect(() => db!.review.decide(projectId, review.id, finding.key, 'waived', '')).toThrow()
    const decided = db.review.decide(projectId, review.id, finding.key, 'waived', '有意使用静帧')
    expect(decided.decisions[0]).toMatchObject({ findingKey: finding.key, status: 'waived', reason: '有意使用静帧' })

    const wav = path.join(root, 'sample.wav')
    writeWav(wav)
    const imported = await db.sound.importFiles([wav], null)
    expect(imported.added.length).toBe(1)
    expect(imported.added[0].durationMs).toBe(1000)
    const duplicate = await db.sound.importFiles([wav], null)
    expect(duplicate.added.length).toBe(0)
    expect(duplicate.skipped).toBe(1)

    const sound = imported.added[0]
    const clip = db.timeline.addClip(projectId, { lane: 'music', sourceRelPath: sound.relPath, sourceDurationMs: sound.durationMs })
    expect(clip.sourceRelPath.startsWith(`ai-projects/${projectId}/timeline/`)).toBe(true)
    expect(fs.existsSync(path.join(root, clip.sourceRelPath))).toBe(true)
    expect(fs.readFileSync(path.join(root, clip.sourceRelPath)).equals(fs.readFileSync(wav))).toBe(true)
    expect(db.sound.remove(sound.id).removed).toBe(true)
    db.timeline.removeClip(projectId, clip.id)

    const series = db.series.create('测试系列')
    const secondId = db.createAiProject({ name: '第二集', assetIds: [] })
    db.series.assign(projectId, series.id, 1)
    db.series.assign(secondId, series.id, 2)
    db.addProjectCast(projectId, { castId: 'role-a', name: '林澈', kind: 'role', description: '主角' })
    const refFile = path.join(root, 'role.png')
    fs.writeFileSync(refFile, 'placeholder')
    db.addProjectCastRef(projectId, 'role-a', refFile)
    const voiceFile = path.join(root, 'role.wav')
    writeWav(voiceFile)
    db.setProjectCastVoice(projectId, 'role-a', voiceFile)
    expect(db.series.importCast(series.id, projectId)).toEqual({ created: 1, skipped: 0 })
    expect(db.series.importCast(series.id, projectId)).toEqual({ created: 0, skipped: 1 })
    expect(db.series.applyCast(secondId, series.id)).toBe(1)
    const copiedCast = db.db.prepare("SELECT refs_json, voice_rel FROM ai_project_cast WHERE project_id = ? AND name = '林澈'").get(secondId) as any
    const copiedRefs = JSON.parse(copiedCast.refs_json)
    expect(copiedRefs[0].relPath.startsWith(`ai-projects/${secondId}/cast-refs/`)).toBe(true)
    expect(fs.existsSync(path.join(root, copiedRefs[0].relPath))).toBe(true)
    expect(String(copiedCast.voice_rel).startsWith(`ai-projects/${secondId}/cast-voices/`)).toBe(true)
    expect(fs.existsSync(path.join(root, String(copiedCast.voice_rel)))).toBe(true)
    const outsider = db.createAiProject({ name: '系列外', assetIds: [] })
    expect(() => db!.series.applyCast(outsider, series.id)).toThrow(/不属于该系列/)
    const summary = db.series.get(series.id)!
    expect(summary.episodes.map(item => item.episodeNo)).toEqual([1, 2])
    expect(summary.cast).toEqual([expect.objectContaining({ id: 'role-a', name: '林澈', episodes: 2, voiceOwned: true })])
    const snap = db.snapshotAiProject(projectId) as any
    const snapVersion = Number(snap.editDoc?.version || 0)
    db.edit.patch(projectId, { baseVersion: db.edit.getBundle(projectId).version, shots: [{ outlineId, subtitle: '快照后' }] })
    await db.review.run(projectId, settings)
    expect(db.restoreAiProjectSnapshot(projectId, snap)).toBe(true)
    expect(db.edit.getBundle(projectId).version).toBe(snapVersion)
    expect((db.db.prepare('SELECT COUNT(*) AS n FROM ai_review_runs WHERE project_id = ?').get(projectId) as any).n).toBe(Array.isArray(snap.reviews) ? snap.reviews.length : 0)
    expect(db.series.remove(series.id)).toBe(true)
    expect(db.series.get(series.id)).toBeNull()
  } finally {
    try { db?.db?.close() } catch {}
    removeDir(root)
  }
})
