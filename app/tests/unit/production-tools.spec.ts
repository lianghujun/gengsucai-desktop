import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB } from '../../src/main/db'
import { IndividualDB } from '../../src/main/individuals'
import { AgentStore } from '../../src/main/agent/store'
import { TOOLS } from '../../src/main/agent/tools'
import { shotContentFingerprint } from '../../src/main/storyboard'
import { cleanup, createContext, seedProject } from '../eval/support/fixture'


test('@suite-fast production-tools：镜头音轨回填与个体建卡', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-production-tools-'))
  let db: LibraryDB | null = null
  let individuals: IndividualDB | null = null
  try {
    db = new LibraryDB(root)
    individuals = new IndividualDB(path.join(root, 'individuals'))
    const projectId = db.createAiProject({ name: '流水线工具', assetIds: [] })
    db.addProjectCast(projectId, { castId: 'role-1', name: '店员' })
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const episodeId = episode.nodes.find(node => node.kind === 'episode')!.id
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episodeId, title: '第1场', sort: 0 }] })
    const sceneId = scene!.nodes.find(node => node.kind === 'scene')!.id
    const shot = db.applyOutline(projectId, { nodes: [{ kind: 'shot', parentId: sceneId, title: '镜头1', sourceKind: 'planned', sort: 0 }] })
    const shotId = shot!.shots[0].outlineId

    const voiceFile = path.join(root, 'line.wav')
    fs.writeFileSync(voiceFile, Buffer.from('RIFFxxxxWAVEdata-line'))

    const ctx: any = { db, individuals, projectId, refs: [], settings: {}, sessionId: 's1', turnId: 't1' }
    const tool = (name: string) => TOOLS.find(item => item.name === name)!

    const track = await tool('shot_audio_track_add').run(ctx, { outlineId: shotId, track: 'ambient', filePath: voiceFile })
    expect(track.changed?.updated[0]).toMatchObject({ kind: 'shot', id: shotId })
    expect((track.data as any).tracks[0].track).toBe('ambient')
    expect(fs.existsSync(path.join(root, (track.data as any).tracks[0].relPath))).toBe(true)
    const removedTrack = await tool('shot_audio_track_remove').run(ctx, { trackId: (track.data as any).tracks[0].id })
    expect((removedTrack.data as any).tracks).toHaveLength(0)
    expect(removedTrack.changed?.updated[0]).toMatchObject({ kind: 'shot', id: shotId })

    await expect(tool('shot_audio_track_add').run(ctx, { outlineId: shotId, track: 'ambient', filePath: path.join(root, 'missing.wav') })).rejects.toThrow()

    const created = await tool('individual_create').run(ctx, { name: '店员小林', kind: 'individual', description: '夜班店员' })
    expect(created.changed?.created[0]).toMatchObject({ kind: 'individual' })
    const individualId = Number(created.changed!.created[0].id)
    expect((created.data as any).name).toBe('店员小林')
    expect(individuals.get(individualId)?.kind).toBe('individual')

    db.deleteAiProject(projectId)
  } finally {
    try { db?.db.close() } catch {}
    try { individuals?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast production-tools：角色图复制为项目参考，人工写回首帧只留项目', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-cast-import-'))
  let db: LibraryDB | null = null
  let individuals: IndividualDB | null = null
  try {
    db = new LibraryDB(root)
    individuals = new IndividualDB(path.join(root, 'individuals'))
    const projectId = db.createAiProject({ name: '参考图复制', assetIds: [] })
    db.addProjectCast(projectId, { castId: 'role-1', name: '店员' })
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const episodeId = episode.nodes.find(node => node.kind === 'episode')!.id
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episodeId, title: '第1场', sort: 0 }] })!
    const sceneId = scene.nodes.find(node => node.kind === 'scene')!.id
    const shot = db.applyOutline(projectId, { nodes: [{ kind: 'shot', parentId: sceneId, title: '镜头1', sourceKind: 'planned', sort: 0 }] })!
    const shotId = shot.shots[0].outlineId

    const image = path.join(root, 'sheet.png')
    fs.writeFileSync(image, Buffer.from('fake-png'))
    const importFiles = async (files: string[]) => {
      const ids: number[] = []
      for (const file of files) {
        const saved = db!.saveGeneratedImage(fs.readFileSync(file), 'png', null, path.basename(file))
        ids.push(saved.id)
      }
      return { imported: ids.length, duplicated: 0, failed: [] as { file: string; reason: string }[], ids }
    }
    const ctx: any = { db, individuals, projectId, refs: [], settings: {}, sessionId: 's1', turnId: 't3', importFiles, taskWorkspace: null }
    const tool = (name: string) => TOOLS.find(item => item.name === name)!

    const before = db.count()
    const bound = await tool('cast_asset_import').run(ctx, { castId: 'role-1', filePath: image })
    const data = bound.data as any
    expect(data.relPath).toBeTruthy()
    expect(db.count()).toBe(before)
    expect((data.refs || []).length).toBe(1)
    const bundle = db.getAiOutlineBundle(projectId)!
    expect((bundle.cast.find(item => item.id === 'role-1')?.refs || []).length).toBe(1)

    const frame = path.join(root, 'first.png')
    fs.writeFileSync(frame, Buffer.from('fake-frame'))
    const applied = await tool('shot_frame_apply').run(ctx, { outlineId: shotId, slot: 'first', filePath: frame })
    const rel = (applied.data as any).relPath as string
    expect(rel).toMatch(new RegExp(`^ai-projects/${projectId}/frames/`))
    expect(fs.existsSync(path.join(root, rel))).toBe(true)
    expect(db.count()).toBe(before)
  } finally {
    try { db?.db.close() } catch {}
    try { individuals?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast production-tools：工作区相对路径回填', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-workspace-path-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root)
    const projectId = db.createAiProject({ name: '工作区路径', assetIds: [] })
    db.addProjectCast(projectId, { castId: 'role-1', name: '店员' })
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const episodeId = episode.nodes.find(node => node.kind === 'episode')!.id
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episodeId, title: '第1场', sort: 0 }] })!
    const sceneId = scene.nodes.find(node => node.kind === 'scene')!.id
    const shot = db.applyOutline(projectId, { nodes: [{ kind: 'shot', parentId: sceneId, title: '镜头1', sourceKind: 'planned', sort: 0 }] })!
    const shotId = shot.shots[0].outlineId
    const frameRel = `ai-projects/${projectId}/frames/first.png`
    db.updateOutlineShot(projectId, shotId, { firstRel: frameRel })

    const workspaceRoot = path.join(root, 'ws')
    const handle = { id: 'ws-1', dir: workspaceRoot, sessionId: 's1', projectId }
    const taskWorkspace: any = {
      ensure: () => handle,
      write: (_handle: unknown, rel: string, content: string) => {
        const abs = path.join(workspaceRoot, rel)
        fs.mkdirSync(path.dirname(abs), { recursive: true })
        fs.writeFileSync(abs, content)
        return { path: rel, bytes: Buffer.byteLength(content) }
      },
      pathOf: (_handle: unknown, rel: string) => ({ abs: path.join(workspaceRoot, rel), rel, area: rel.split('/')[0] })
    }
    const ctx: any = {
      db, individuals: null, projectId, refs: [], settings: {}, sessionId: 's1', turnId: 't2',
      taskWorkspace, signal: new AbortController().signal
    }
    const tool = (name: string) => TOOLS.find(item => item.name === name)!

    const wav = path.join(workspaceRoot, 'out', 'audio', 'line.wav')
    fs.mkdirSync(path.dirname(wav), { recursive: true })
    fs.writeFileSync(wav, Buffer.from('RIFFxxxxWAVEdata-line'))
    const track = await tool('shot_audio_track_add').run(ctx, { outlineId: shotId, track: 'ambient', filePath: 'audio/line.wav' })
    expect((track.data as any).tracks[0].track).toBe('ambient')

    await expect(tool('shot_audio_track_add').run(ctx, { outlineId: shotId, track: 'ambient', filePath: 'audio/missing.wav' }))
      .rejects.toThrow(/工作区/)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast production-tools：镜头结果（图片/视频）只登记进项目结果目录，不进素材表', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-shot-result-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root)
    const projectId = db.createAiProject({ name: '结果登记', assetIds: [] })
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episode.nodes.find(node => node.kind === 'episode')!.id, title: '第1场', sort: 0 }] })!
    const sceneId = scene.nodes.find(node => node.kind === 'scene')!.id
    const outline = db.applyOutline(projectId, { nodes: [
      { kind: 'shot', parentId: sceneId, title: '镜头1', sourceKind: 'planned', sort: 0 },
      { kind: 'shot', parentId: sceneId, title: '镜头2', sourceKind: 'planned', sort: 1 }
    ] })!
    const first = outline.shots[0].outlineId
    const second = outline.shots[1].outlineId
    const clip = path.join(root, 'clip.mp4')
    fs.writeFileSync(clip, Buffer.from('fake-mp4'))
    const still = path.join(root, 'still.png')
    fs.writeFileSync(still, Buffer.from('fake-png'))
    const ctx: any = { db, projectId, refs: [], settings: {}, sessionId: 's1', turnId: 't1', importFiles: async () => { throw new Error('镜头结果不得导入素材库') }, taskWorkspace: null }
    const tool = TOOLS.find(item => item.name === 'shot_result_add')!

    const before = db.count()
    const one = await tool.run(ctx, { outlineId: first, kind: 'video', filePath: clip }) as any
    expect(one.data.relPath).toMatch(new RegExp(`^ai-projects/${projectId}/results/.+\\.mp4$`))
    expect(fs.existsSync(path.join(root, one.data.relPath))).toBe(true)
    expect(db.count()).toBe(before)
    expect(db.shotResults(projectId, first)).toHaveLength(1)
    expect(db.edit.getBundle(projectId).shots.find(shot => shot.outlineId === first)?.takeResultId).toBe(one.data.resultId)
    const again = await tool.run(ctx, { outlineId: first, kind: 'video', filePath: clip }) as any
    const firstTakes = db.shotResults(projectId, first)
    expect(firstTakes).toHaveLength(1)
    expect(firstTakes[0].id).toBe(again.data.resultId)
    expect(db.edit.getBundle(projectId).shots.find(shot => shot.outlineId === first)?.takeResultId).toBe(again.data.resultId)
    const two = await tool.run(ctx, { outlineId: second, kind: 'video', filePath: clip }) as any
    expect(two.data.relPath).toBe(one.data.relPath)
    expect(db.edit.getBundle(projectId).shots.find(shot => shot.outlineId === second)?.takeResultId).toBe(two.data.resultId)

    const image = await tool.run(ctx, { outlineId: second, kind: 'image', filePath: still }) as any
    expect(image.data.relPath).toMatch(new RegExp(`^ai-projects/${projectId}/results/.+\\.png$`))
    expect(image.data.assetId).toBeUndefined()
    expect(db.count()).toBe(before)
    await expect(tool.run(ctx, { outlineId: first, kind: 'image', filePath: clip })).rejects.toThrow(/只接受/)

    const libraryImage = db.saveGeneratedImage(Buffer.from('library-png'), 'png', null, '素材库图片')
    const legacy = db.addShotResult({ projectId, outlineId: first, kind: 'image', relPath: libraryImage.relPath })
    expect(db.deleteShotResults(projectId, [legacy])).toBe(1)
    expect(db.detail(libraryImage.id)).toBeTruthy()
    expect(fs.existsSync(path.join(root, libraryImage.relPath))).toBe(true)

    expect(db.deleteShotResults(projectId, [again.data.resultId])).toBe(1)
    expect(fs.existsSync(path.join(root, one.data.relPath))).toBe(true)
    expect(db.deleteShotResults(projectId, [two.data.resultId])).toBe(1)
    expect(fs.existsSync(path.join(root, one.data.relPath))).toBe(false)

    const kept = await tool.run(ctx, { outlineId: second, kind: 'video', filePath: clip, keepExisting: true, adopt: false }) as any
    const rejectTool = TOOLS.find(item => item.name === 'shot_result_reject')!
    expect((await rejectTool.run(ctx, { ids: [kept.data.resultId] }) as any).data.changed).toBe(1)
    expect((await rejectTool.run(ctx, { ids: [kept.data.resultId] }) as any).data.changed).toBe(0)
    expect((await rejectTool.run(ctx, { ids: [kept.data.resultId], rejected: false }) as any).data.changed).toBe(1)
    const adoptTool = TOOLS.find(item => item.name === 'shot_result_adopt')!
    const adopted = await adoptTool.run(ctx, { resultId: kept.data.resultId }) as any
    expect(adopted.data.outlineId).toBe(second)
    const fallback = await tool.run(ctx, { outlineId: second, kind: 'video', filePath: clip, keepExisting: true, adopt: false }) as any
    const removeTool = TOOLS.find(item => item.name === 'shot_result_remove')!
    const removed = await removeTool.run(ctx, { ids: [kept.data.resultId, 999999] }) as any
    expect(removed.data).toMatchObject({ removed: 1, outlineIds: [second], adoptedFallbacks: [{ outlineId: second, resultId: fallback.data.resultId }] })
    expect(removed.changed?.deleted.map(item => item.id)).toEqual([kept.data.resultId])
    expect(removed.changed?.updated.map(item => item.id)).toEqual([second])
    expect(db.shotResults(projectId, second).find((row: any) => Number(row.id) === Number(fallback.data.resultId))?.adopted).toBe(1)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast production-tools：镜头进度表列出首尾帧与结果（含孤立结果），多镜头修改一次解除首帧引用', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-shot-progress-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root)
    const projectId = db.createAiProject({ name: '镜头进度', assetIds: [] })
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episode.nodes.find(node => node.kind === 'episode')!.id, title: '第1场', sort: 0 }] })!
    const sceneId = scene!.nodes.find(node => node.kind === 'scene')!.id
    const outline = db.applyOutline(projectId, { nodes: ['镜头1', '镜头2', '镜头3'].map((title, sort) => ({ kind: 'shot', parentId: sceneId, title, sourceKind: 'planned', sort })) })!
    const [first, second, third] = outline!.shots.map(shot => shot.outlineId)
    const frameRel = `ai-projects/${projectId}/frames/first.png`
    fs.mkdirSync(path.dirname(path.join(root, frameRel)), { recursive: true })
    fs.writeFileSync(path.join(root, frameRel), Buffer.from('fake-png'))
    db.updateOutlineShot(projectId, first, { firstRel: frameRel })
    db.updateOutlineShot(projectId, second, { lastRel: `ai-projects/${projectId}/frames/gone.png` })
    const videoId = db.addShotResult({ projectId, outlineId: first, kind: 'video', relPath: 'ai-projects/1/results/a.mp4' })
    const removedImageId = db.addShotResult({ projectId, outlineId: third, kind: 'image', relPath: 'ai-projects/1/results/b.png' })
    db.applyOutline(projectId, { removeNodeIds: [third] })
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM ai_shot_results WHERE id = ?').get(removedImageId)?.n).toBe(0)
    const orphanId = db.addShotResult({ projectId, outlineId: 999999, kind: 'image', relPath: 'ai-projects/1/results/orphan.png' })
    const ctx: any = { db, projectId, refs: [], settings: {}, sessionId: 's1', turnId: 't1', taskWorkspace: null }
    const tool = (name: string) => TOOLS.find(item => item.name === name)!

    const progress = await tool('shot_progress').run(ctx, {})
    expect(progress.data).toMatchObject({
      shots: [
        { outlineId: first, episodeNumber: 1, sceneNumber: 1, shotNumber: 1, label: '第1集第1场第1镜', scene: '第1场', firstFrame: true, lastFrame: false, results: [{ id: videoId, kind: 'video' }], resultCounts: { image: 0, video: 1 }, activeTasks: [], stage: 'prompt', next: { tool: 'outline_shot_update', shotId: first } },
        { outlineId: second, episodeNumber: 1, sceneNumber: 1, shotNumber: 2, label: '第1集第1场第2镜', scene: '第1场', firstFrame: false, lastFrame: 'missing', results: [], resultCounts: { image: 0, video: 0 }, activeTasks: [], stage: 'prompt', dependsOn: [first] }
      ],
      orphanResults: [{ id: orphanId, outlineId: 999999, kind: 'image' }],
      activeTasks: [],
      pipeline: { stage: 'prompt', counts: { prompt: 2 }, readyToGenerate: [] }
    })

    const cleared = await tool('outline_shot_update').run(ctx, { outlineIds: [first, second, first], patch: { firstRel: null, lastRel: null } })
    expect(cleared.changed?.updated.map(item => item.id)).toEqual([first, second])
    expect(fs.existsSync(path.join(root, frameRel))).toBe(false)
    expect((await tool('shot_progress').run(ctx, {})).data).toMatchObject({ shots: [{ firstFrame: false, lastFrame: false }, { firstFrame: false, lastFrame: false }] })

    await expect(tool('outline_shot_update').run(ctx, { outlineIds: [first, third], patch: { durationMs: 1200 } })).rejects.toThrow(new RegExp(`镜头 ${third} 不存在`))
    await expect(tool('outline_shot_update').run(ctx, { outlineId: first, patch: { title: '改名' } })).rejects.toThrow('分镜没有名称')
    expect(db.getAiOutlineBundle(projectId)?.shots.map(shot => (shot as any).title || '')).toEqual(['', ''])
    const blockerCodes = async (outlineId: number) => {
      const progress = await tool('shot_progress').run(ctx, {})
      return (progress.data.shots.find((item: any) => item.outlineId === outlineId)?.blockers || []).map((item: any) => item.code)
    }
    db.updateOutlineShot(projectId, first, { durationMs: 900, dialogue: [{ text: '这是一句明显超过镜头时长的测试台词内容' }] as any })
    expect(await blockerCodes(first)).toContain('dialogue-timing')
    const fakeVideoRel = db.saveShotResultFile(projectId, Buffer.from('fake-video'), 'mp4')
    const firstShot = db.getAiOutlineBundle(projectId)!.shots.find(shot => shot.outlineId === first)!
    db.addShotResult({ projectId, outlineId: first, kind: 'video', relPath: fakeVideoRel, adopted: true, promptHash: shotContentFingerprint(firstShot, []) })
    expect(await blockerCodes(first)).not.toContain('dialogue-timing')
    db.updateOutlineShot(projectId, first, { dialogue: [{ text: '换成另一句同样很长的测试台词触发重新生成' }] as any })
    expect(await blockerCodes(first)).toContain('dialogue-timing')
    db.updateOutlineShot(projectId, first, { durationMs: 4000 })
    const trimmed = db.edit.replaceShotVideo(projectId, first, videoId, 4000, 'mix', { inMs: 600, outMs: 3400 })
    expect(trimmed.shots.find(shot => shot.outlineId === first)).toMatchObject({ inMs: 600, outMs: 3400, durationMs: 2800 })
    expect(trimmed.shots.find(shot => shot.outlineId === second)?.startMs).toBe(2800)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast production-tools：素材入库回执只把新建素材记为已创建', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-library-import-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root)
    const reused = db.saveGeneratedImage(Buffer.from('fake-reused'), 'png', null, '已有素材')
    const fresh = db.saveGeneratedImage(Buffer.from('fake-fresh'), 'png', null, '新建素材')
    const files = ['a.png', 'b.png'].map(name => {
      const file = path.join(root, name)
      fs.writeFileSync(file, Buffer.from('fake-png'))
      return file
    })
    const importFiles = async () => ({ imported: 1, duplicated: 1, failed: [], ids: [reused.id, fresh.id], created: [fresh.id] })
    const ctx: any = { db, projectId: 0, refs: [], settings: {}, sessionId: 's1', turnId: 't1', importFiles }
    const tool = TOOLS.find(item => item.name === 'library_import')!

    const fromPaths = await tool.run(ctx, { paths: files }) as any
    expect(fromPaths.changed.created).toEqual([{ kind: 'asset', id: fresh.id }])
    expect(fromPaths.data).toMatchObject({ imported: 1, duplicated: 1 })

    const dataUrl = `data:image/png;base64,${Buffer.from('fake-png').toString('base64')}`
    const first = await tool.run(ctx, { dataUrls: [dataUrl] }) as any
    expect(first.changed.created).toEqual([{ kind: 'asset', id: first.data.items[0].id }])
    expect(first.data.imported).toBe(1)
    const again = await tool.run(ctx, { dataUrls: [dataUrl] }) as any
    expect(again.changed).toBeUndefined()
    expect(again.data).toMatchObject({ imported: 0, duplicated: 1 })
    expect(again.data.items[0].id).toBe(first.data.items[0].id)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast production-tools：删镜头连带删除结果与音轨记录，撤销恢复记录且文件保留', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-shot-delete-undo-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root)
    const projectId = db.createAiProject({ name: '删除与撤销', assetIds: [] })
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episode.nodes.find(node => node.kind === 'episode')!.id, title: '第1场', sort: 0 }] })!
    const outline = db.applyOutline(projectId, { nodes: [{ kind: 'shot', parentId: scene.nodes.find(node => node.kind === 'scene')!.id, title: '镜头1', sourceKind: 'planned', sort: 0 }] })!
    const shotId = outline.shots[0].outlineId

    const resultRel = db.saveShotResultFile(projectId, Buffer.from('result'), 'png')
    db.addShotResult({ projectId, outlineId: shotId, kind: 'image', relPath: resultRel })
    const voiceFile = path.join(root, 'line.wav')
    fs.writeFileSync(voiceFile, Buffer.from('RIFFxxxxWAVEdata-line'))
    db.addShotAudioTrack(projectId, shotId, 'ambient', voiceFile)
    const [track] = db.listShotAudioTracks(projectId, shotId)

    const snapshot = JSON.parse(JSON.stringify(db.snapshotAiProject(projectId)))
    const undo = new AgentStore(db)
    const turnId = 'turn-delete-undo'
    undo.saveUndo(turnId, projectId, snapshot)
    db.applyOutline(projectId, { removeNodeIds: [shotId] })
    expect(db.shotResults(projectId, shotId)).toHaveLength(0)
    expect(db.listShotAudioTracks(projectId, shotId)).toHaveLength(0)
    expect(fs.existsSync(path.join(root, resultRel))).toBe(true)
    expect(fs.existsSync(path.join(root, track.relPath))).toBe(true)

    const laterRel = db.saveShotResultFile(projectId, Buffer.from('later'), 'png')
    db.addShotResult({ projectId, outlineId: shotId, kind: 'image', relPath: laterRel })
    expect(db.restoreAiProjectSnapshot(projectId, snapshot)).toBe(true)
    undo.clearUndo(turnId)
    db.cleanupProjectFiles(projectId)
    expect(db.shotResults(projectId, shotId).map(row => row.rel_path).sort()).toEqual([resultRel, laterRel].sort())
    expect(db.listShotAudioTracks(projectId, shotId).map(row => row.id)).toEqual([track.id])
    expect(db.getAiOutlineBundle(projectId)?.shots.some(shot => shot.outlineId === shotId)).toBe(true)
    expect(fs.existsSync(path.join(root, resultRel))).toBe(true)
    expect(fs.existsSync(path.join(root, track.relPath))).toBe(true)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast production-tools：角色只有一张参考图时可生成镜头视频', async () => {
  const ctx = createContext('video-ref-gate')
  try {
    const seed = seedProject(ctx)
    ;(ctx as any).projectId = seed.projectId
    ;(ctx as any).mediaLocks = { image: null, video: null, audio: null }
    ctx.settings.mediaChannels[0].protocol = 'freevideo'
    ctx.db.updateOutlineShot(seed.projectId, seed.shotIds[0], {
      positivePrompt: 'integrated_multimodal_description: Close shot of a man in a night shop; the man (S1) says: <d>[Chinese] 你来了。</d>\n\noverall_soundscape: Quiet shop ambience.\n\nnon_diegetic_music: N/A'
    })
    ctx.db.updateAiProjectRuntimeConfig(seed.projectId, { videoRouteId: 'mcp:eval-media:video' })
    ctx.fakeMediaAvailable = true
    const bundle = ctx.db.getAiOutlineBundle(seed.projectId)!
    const sceneCast = bundle.cast.find(role => role.kind === 'scene' && Number((role as any).sceneNodeId) === Number(seed.sceneId))!
    ctx.db.addProjectCastRef(seed.projectId, sceneCast.id, seed.files.portraitAlt)
    ctx.db.addProjectCastRef(seed.projectId, 'c1', seed.files.portrait, { view: 'front' })
    ctx.db.setProjectCastVoice(seed.projectId, 'c1', seed.files.audio)
    const tool = TOOLS.find(item => item.name === 'media_generate')!
    const run = await tool.run(ctx as any, {
      kind: 'video',
      shotId: seed.shotIds[0],
      routeId: 'mcp:eval-media:video'
    })
    expect((run.data as any).taskId).toBe('eval-task-1')
    expect(ctx.submittedMedia.some(call => call.tool === 'generate_video')).toBe(true)
  } finally {
    cleanup(ctx)
  }
})
