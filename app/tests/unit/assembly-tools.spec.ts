import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'
import { TOOLS } from '../../src/main/agent/tools'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

test('@suite-fast assembly-tools：逐镜审计空镜/时长/连续性，并合并相邻镜头后要求重生', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-assembly-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const projectId = db.createAiProject({ name: '导演审校', assetIds: [] })
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const episodeId = episode.nodes.find(node => node.kind === 'episode')!.id
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episodeId, title: '第1场', sort: 0 }] })!
    const sceneId = scene.nodes.find(node => node.kind === 'scene')!.id
    const outline = db.applyOutline(projectId, { nodes: [
      { kind: 'shot', parentId: sceneId, title: '打电话', sort: 0 },
      { kind: 'shot', parentId: sceneId, title: '走到窗边', sort: 1 },
      { kind: 'shot', parentId: sceneId, title: '补位镜头', sort: 2 }
    ] })!
    const [first, second, empty] = outline.shots.map(shot => shot.outlineId)
    db.updateOutlineShot(projectId, first, {
      durationMs: 3000,
      positivePrompt: '主角把电话放下，转身揉脖子',
      dialogue: [{ id: 'd1', castId: 'c1', speaker: '主角', text: '这件事我不会再管了，你们自己看着办吧。' }]
    })
    db.updateOutlineShot(projectId, second, { durationMs: 1000, positivePrompt: '主角走到窗边伸懒腰' })
    db.updateOutlineShot(projectId, empty, { durationMs: 1200, positivePrompt: '' })
    db.addShotResult({ projectId, outlineId: first, kind: 'video', relPath: 'ai-projects/x/first.mp4' })
    db.updateOutlineShot(projectId, first, { lastRel: 'frames/tail-1.png' })
    db.updateOutlineShot(projectId, second, { lastRel: 'frames/tail-2.png' })
    db.edit.getBundle(projectId)

    const ctx: any = {
      db,
      projectId,
      refs: [],
      settings: {},
      sessionId: 's1',
      turnId: 't1',
      signal: new AbortController().signal,
      mediaLocks: new Map()
    }
    const tool = (name: string) => TOOLS.find(item => item.name === name)!

    const audit = await tool('shot_audit').run(ctx, {})
    const data = audit.data as any
    const codes = data.findings.map((item: any) => item.code)
    expect(codes).toContain('empty-shot')
    expect(codes).toContain('merge-candidate')
    expect(codes).toContain('dialogue-dense')
    expect(codes).toContain('scene-state-missing')
    expect(codes).toContain('shot-contract-missing')
    const rhythm = data.shots.find((item: any) => item.outlineId === first)
    expect(rhythm.dialogueChars).toBeGreaterThan(10)
    const emptyShots = data.findings.filter((item: any) => item.code === 'empty-shot').map((item: any) => item.shotId)
    expect(emptyShots).toEqual(expect.arrayContaining([second, empty]))
    const emptyFinding = data.findings.find((item: any) => item.code === 'empty-shot' && item.shotId === empty)
    expect(emptyFinding).toBeTruthy()
    const relink = data.findings.find((item: any) => item.code === 'continuity-break' || item.code === 'continuity-unverified')
    expect(relink).toBeTruthy()
    db.applyOutline(projectId, { nodes: [{ id: sceneId, kind: 'scene', sceneState: { space: '客厅', blocking: '主角靠窗', wardrobe: '家居服', props: '电话', lighting: '夜灯', time: '夜' } }] })
    for (const id of [first, second]) {
      db.updateOutlineShot(projectId, id, { beforeState: '镜前', afterState: '镜后', must: ['主体'], forbid: ['文字'] })
    }
    const auditFilled = await tool('shot_audit').run(ctx, {})
    expect((auditFilled.data as any).findings.some((item: any) => item.code === 'scene-state-missing')).toBe(false)
    expect((auditFilled.data as any).findings.some((item: any) => item.code === 'shot-contract-missing')).toBe(false)
    const merged = await tool('shot_restructure').run(ctx, {
      operations: [{ action: 'merge', outlineId: second, intoOutlineId: first }]
    })
    const mergedData = merged.data as any
    expect(mergedData.merged).toHaveLength(1)
    expect(mergedData.needsRegeneration).toContain(first)
    const outlineAfter = db.getAiOutlineBundle(projectId)!
    const target = outlineAfter.shots.find(shot => shot.outlineId === first)!
    expect(target.durationMs).toBe(4000)
    expect(target.lastRel).toBe('frames/tail-2.png')
    expect(target.dialogueLines).toHaveLength(1)
    expect(outlineAfter.shots.some(shot => shot.outlineId === second)).toBe(false)
    expect(db.edit.getBundle(projectId).shots.some(shot => shot.outlineId === second)).toBe(false)
    expect(db.shotResults(projectId, first)).toHaveLength(0)

    db.deleteAiProject(projectId)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
