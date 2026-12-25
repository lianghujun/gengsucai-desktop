import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeDir } from '../support/files'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'
import { buildSrt, chooseVideoEncoder } from '../../src/main/edit-render'
import { editFingerprint, outputFingerprint, timelineFingerprint } from '../../src/main/edit-render-state'
import { readStoryboardState, shotChainMap, shotContentFingerprint, shotUpstreamSignature } from '../../src/main/storyboard'
import { computeDialogueTrim, dialogueSpeechIssues, parseSilenceDetect } from '../../src/main/audio-speech-window'
import { dialogueExpectedSpeechMs } from '../../src/main/dialogue-timeline'
import { transitionFromDirection } from '../../src/shared/ai'
import { buildProductionState } from '../../src/main/production-state'
import { TOOLS } from '../../src/main/agent/tools'
import { TaskWorkspaceManager } from '../../src/main/task-workspace'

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
  outline = db.applyOutline(projectId, { nodes: [{ parentId: episodeId, kind: 'scene', sort: 0, title: '第1场', sceneState: { space: '旧书店', lighting: '暖黄灯', time: '冬夜' } }] })!
  const sceneId = outline.nodes.find(node => node.kind === 'scene')!.id
  outline = db.applyOutline(projectId, { nodes: [{ parentId: sceneId, kind: 'shot', sort: 0, title: '测试镜' }] })!
  const outlineId = outline.shots[0].outlineId
  db.updateOutlineShot(projectId, outlineId, {
    positivePrompt: '# 画面\n镜头测试',
    durationMs: 3000,
    dialogue: [{ text: '你好世界' }] as any,
    firstRel: 'frames/first.png',
    negativePrompt: '不要水印',
    audioNote: '雨声持续',
    beforeState: '他站在柜台后抬头',
    afterState: '他把书推到客人面前',
    must: ['暖黄灯', '旧书店柜台'],
    forbid: ['画面文字', '额外人物']
  })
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

    const seededScene = db.getAiOutlineBundle(projectId)!.nodes.find(node => node.kind === 'scene')!
    expect(seededScene.sceneState).toMatchObject({ space: '旧书店', lighting: '暖黄灯', time: '冬夜', blocking: null })
    expect(buildProductionState(db, projectId).scenes[0].sceneState).toMatchObject({ space: '旧书店', lighting: '暖黄灯', time: '冬夜' })
    const contractState = buildProductionState(db, projectId).shots[0].contract
    expect(contractState).toMatchObject({
      negativePrompt: '不要水印',
      audioNote: '雨声持续',
      beforeState: '他站在柜台后抬头',
      afterState: '他把书推到客人面前',
      must: ['暖黄灯', '旧书店柜台'],
      forbid: ['画面文字', '额外人物'],
      sceneState: { space: '旧书店', lighting: '暖黄灯', time: '冬夜' }
    })
    db.savePlanDraft(projectId, { shots: [{ key: 'E1S1K1', sceneId: seededScene.id, durationMs: 3000, positivePrompt: '草稿一', beforeState: '镜前一', afterState: '镜后一', must: ['柜台'], forbid: ['字幕'] }] })
    db.savePlanDraft(projectId, { shots: [{ key: 'E1S1K1', positivePrompt: '草稿二' }] })
    expect(db.getPlanDraft(projectId)!.shots[0]).toMatchObject({ positivePrompt: '草稿二', beforeState: '镜前一', afterState: '镜后一', must: ['柜台'], forbid: ['字幕'] })
    db.savePlanDraft(projectId, { shots: [{ key: 'E1S1K2', sceneId: seededScene.id, durationMs: 3000, positivePrompt: '草稿三', beforeState: '只写镜前' }] })
    const preview = await TOOLS.find(item => item.name === 'plan_preview')!.run({ db, projectId, settings: {} } as any, {})
    expect((preview.data as any).warnings.some((text: string) => text.includes('镜头契约不完整'))).toBe(true)
    const workspaces = new TaskWorkspaceManager({ getSettings: () => ({ taskWorkspace: { root: path.join(root, 'ws') } }) as any })
    workspaces.ensure('s1', projectId)
    const approved = await TOOLS.find(item => item.name === 'shot_prompt_approve')!.run(
      { db, projectId, taskWorkspace: workspaces, settings: {}, sessionId: 's1', turnId: 't1' } as any,
      { outlineIds: [outlineId] }
    )
    expect((approved.data as any).shots[0]).toMatchObject({ outlineId, promptState: 'passed' })
    const gateEntry = JSON.parse(fs.readFileSync(path.join(workspaces.ensure('s1', projectId).dir, 'out', 'reports', 'prompt-gate.json'), 'utf8')).shots[(approved.data as any).shots[0].shotKey]
    expect(gateEntry.reviewedBy).toBe('agent')
    db.updateOutlineShot(projectId, outlineId, { must: ['暖黄灯', '旧书店柜台', '新增约束'] })
    expect(readStoryboardState(db, workspaces, projectId).shots.find(shot => shot.outlineId === outlineId)!.promptState).toBe('rewrite')
    db.updateOutlineShot(projectId, outlineId, { must: ['暖黄灯', '旧书店柜台'] })
    expect(readStoryboardState(db, workspaces, projectId).shots.find(shot => shot.outlineId === outlineId)!.promptState).toBe('passed')
    const bundle = db.edit.getBundle(projectId)
    expect(bundle.shots.length).toBe(1)
    expect(bundle.shots[0].outlineId).toBe(outlineId)
    expect(bundle.shots[0].durationMs).toBe(3000)
    expect(bundle.shots[0].subtitle).toBe('你好世界')

    db.updateOutlineShot(projectId, outlineId, { dialogue: [{ text: '新台词' }] as any })
    const synced = db.edit.getBundle(projectId)
    expect(synced.shots[0].subtitle).toBe('新台词')
    const next = db.edit.patch(projectId, {
      baseVersion: synced.version,
      shots: [{ outlineId, inMs: 500, outMs: 2500, subtitle: '你好' }]
    })
    expect(next.version).toBe(synced.version + 1)
    expect(db.edit.patch(projectId, { baseVersion: next.version }).version).toBe(next.version)
    expect(next.shots[0].durationMs).toBe(2000)
    expect(next.shots[0].subtitle).toBe('你好')
    db.updateOutlineShot(projectId, outlineId, { dialogue: [{ text: '新台词二' }] as any })
    expect(db.edit.getBundle(projectId).shots[0].subtitle).toBe('你好')
    expect(() => db!.edit.patch(projectId, { baseVersion: synced.version, shots: [{ outlineId, inMs: 0, outMs: 1000 }] })).toThrow()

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
    db.updateOutlineShot(projectId, secondShotId, { durationMs: 2000 })
    db.edit.patch(projectId, { baseVersion: db.edit.getBundle(projectId).version, shots: [{ outlineId: secondShotId, transitionMs: 1500 }] })

    const renderProject = db.db.prepare('SELECT aspect_ratio, resolution FROM ai_projects WHERE id = ?').get(projectId) as any
    const renderBundle = db.edit.getBundle(projectId)
    const fakeRender = {
      kind: 'final' as const,
      relPath: `ai-projects/${projectId}/renders/final-fake.mp4`,
      srtRelPath: `ai-projects/${projectId}/renders/final-fake.srt`,
      coverRelPath: null,
      durationMs: renderBundle.totalMs,
      shots: renderBundle.shots.length,
      editVersion: renderBundle.version,
      editFingerprint: editFingerprint(renderBundle),
      timelineFingerprint: timelineFingerprint(db.timeline.getBundle(projectId)),
      outputFingerprint: outputFingerprint({ settings: {}, project: { aspectRatio: renderProject.aspect_ratio, resolution: renderProject.resolution } }),
      options: { preview: false, preset: 'project', quality: 'standard', fps: null, crf: null, coverMs: null },
      warnings: [],
      createdAt: new Date().toISOString()
    }
    fs.mkdirSync(path.dirname(path.join(root, fakeRender.relPath)), { recursive: true })
    fs.writeFileSync(path.join(root, fakeRender.relPath), 'placeholder')
    db.edit.recordRender(projectId, fakeRender)
    expect(db.edit.renderState(projectId, {})?.final).toMatchObject({ stale: false, fileExists: true, reasons: [] })
    db.edit.patch(projectId, { baseVersion: renderBundle.version, shots: [{ outlineId, subtitle: '渲染后改动' }] })
    const staleRender = db.edit.renderState(projectId, {})?.final
    expect(staleRender?.stale).toBe(true)
    expect(staleRender?.reasons.some(text => text.includes('剪辑已改动'))).toBe(true)

    const chainBundle = db.getAiOutlineBundle(projectId)!
    const chain = shotChainMap(chainBundle)
    expect(chain.get(outlineId)).toMatchObject({ continuity: 'cut', dependsOn: null })
    expect(chain.get(secondShotId)).toMatchObject({ continuity: 'match', dependsOn: outlineId })
    const secondShot = chainBundle.shots.find(shot => shot.outlineId === secondShotId)!
    db.updateOutlineShot(projectId, outlineId, { lastRel: 'ai-projects/frames/last-old.png' })
    const oldUpstream = shotUpstreamSignature(db.getAiOutlineBundle(projectId)!, secondShot)
    db.updateOutlineShot(projectId, outlineId, { lastRel: 'ai-projects/frames/last-new.png' })
    const newUpstream = shotUpstreamSignature(db.getAiOutlineBundle(projectId)!, secondShot)
    expect(oldUpstream).not.toBe(newUpstream)
    expect(shotContentFingerprint(secondShot, [], oldUpstream)).not.toBe(shotContentFingerprint(secondShot, [], newUpstream))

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
    const noCueSrt = { shots: [{ durationMs: 3000, inMs: 0, outMs: 3000, subtitle: '你好世界', transition: 'cut', dialogue: [] }] } as any
    const noCueEvent = buildSrt(noCueSrt, true).events[0]
    expect(noCueEvent.startMs).toBe(60)
    expect(noCueEvent.endMs).toBeLessThan(1500)
    const speechWindow = parseSilenceDetect('silence_start: 0.02\nsilence_end: 1.2 | silence_duration: 1.18\nsilence_start: 4.5\nsilence_end: 6.0 | silence_duration: 1.5\n', 6000)!
    expect(speechWindow).toMatchObject({ leadingSilenceMs: 1200, trailingSilenceMs: 1500, speechStartMs: 1200, speechEndMs: 4500 })
    expect(computeDialogueTrim(speechWindow, 6000, { head: true, tail: true })).toEqual({ inMs: 1000, outMs: 4750 })
    expect(computeDialogueTrim(speechWindow, 6000, { head: false, tail: true })).toEqual({ inMs: 0, outMs: 4750 })
    expect(computeDialogueTrim(speechWindow, 6000, { head: true, tail: false })).toEqual({ inMs: 1000, outMs: 6000 })
    expect(computeDialogueTrim(speechWindow, 6000, { head: false, tail: false })).toBeNull()
    expect(dialogueExpectedSpeechMs([{ text: '你好世界' }, { text: '再见', overlap: true }, { text: '' }])).toBe(720)
    expect(dialogueExpectedSpeechMs([{ text: '你好世界' }, { text: '再见' }])).toBe(1320)
    expect(dialogueSpeechIssues({ durationMs: 6000, leadingSilenceMs: 2200, trailingSilenceMs: 2300, speechStartMs: 2200, speechEndMs: 3700, speechMs: 1500 }, 2000, 6000).map(item => item.code)).toEqual(['gen-speech-late', 'gen-speech-trail'])
    expect(dialogueSpeechIssues({ ...speechWindow, leadingSilenceMs: 200, speechStartMs: 200, trailingSilenceMs: 250, speechEndMs: 5750, speechMs: 5550 }, 3000, 6000)).toEqual([])
    expect(chooseVideoEncoder(' V....D libopenh264    OpenH264 H.264 encoder')).toBe('libopenh264')
    expect(chooseVideoEncoder(' V....D libx264    libx264 H.264 encoder')).toBe('libx264')

    const settings = { agent: { models: [], analysisModelId: '' }, tagThreshold: 0, requiredGroups: [] } as any
    const basic = await db.review.run(projectId, settings)
    expect(basic.model).toBeNull()
    expect(basic.warnings.length).toBe(0)
    expect(basic.findings.some(item => item.code === 'transition-long' && item.shotId === secondShotId)).toBe(true)
    const review = await db.review.run(projectId, settings, undefined, { vision: true })
    expect(review.findings.some(item => item.code === 'still-frame')).toBe(true)
    expect(review.warnings.length).toBeGreaterThan(0)
    const finding = review.findings[0]
    expect(() => db!.review.decide(projectId, review.id, finding.key, 'waived', '')).toThrow()
    const delivery = buildProductionState(db, projectId).delivery
    expect(delivery).toMatchObject({ ready: false, finalRelPath: null, editReviewRunId: review.id })
    expect(delivery.important).toBeGreaterThan(0)
    const softBefore = buildProductionState(db, projectId).softRisks
    expect(softBefore.some(group => group.code === 'still-frame' && group.findingKeys.includes(finding.key) && group.shotIds.includes(outlineId))).toBe(true)
    expect(() => db!.review.decideMany(projectId, review.id, [finding.key, 'not-exist'], 'waived', '批量豁免')).toThrow(/审片项不存在/)
    expect(buildProductionState(db, projectId).softRisks.some(group => group.code === 'still-frame')).toBe(true)
    const decided = db.review.decide(projectId, review.id, finding.key, 'waived', '有意使用静帧')
    expect(decided.decisions[0]).toMatchObject({ findingKey: finding.key, status: 'waived', reason: '有意使用静帧' })
    expect(buildProductionState(db, projectId).softRisks.some(group => group.findingKeys.includes(finding.key))).toBe(false)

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
    db.updateOutlineShot(projectId, outlineId, { beforeState: '快照后改动', must: ['错误契约'] })
    db.edit.patch(projectId, { baseVersion: db.edit.getBundle(projectId).version, shots: [{ outlineId, subtitle: '快照后' }] })
    await db.review.run(projectId, settings)
    expect(db.restoreAiProjectSnapshot(projectId, snap)).toBe(true)
    expect((db.db.prepare('SELECT scene_space, scene_time FROM ai_outline_nodes WHERE id = ?').get(sceneId) as any)).toMatchObject({ scene_space: '旧书店', scene_time: '冬夜' })
    expect((db.db.prepare('SELECT before_state, after_state, must_json, forbid_json FROM ai_outline_shots WHERE outline_id = ?').get(outlineId) as any)).toMatchObject({
      before_state: '他站在柜台后抬头',
      after_state: '他把书推到客人面前'
    })
    expect(JSON.parse((db.db.prepare('SELECT must_json FROM ai_outline_shots WHERE outline_id = ?').get(outlineId) as any).must_json)).toEqual(['暖黄灯', '旧书店柜台'])
    expect(db.edit.getBundle(projectId).version).toBe(snapVersion)
    expect((db.db.prepare('SELECT COUNT(*) AS n FROM ai_review_runs WHERE project_id = ?').get(projectId) as any).n).toBe(Array.isArray(snap.reviews) ? snap.reviews.length : 0)
    expect(db.series.remove(series.id)).toBe(true)
    expect(db.series.get(series.id)).toBeNull()
  } finally {
    try { db?.db?.close() } catch {}
    removeDir(root)
  }
})
