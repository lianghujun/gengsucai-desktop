import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'
import { TOOLS } from '../../src/main/agent/tools'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

test('@suite-fast shot-structure：台词与调度写入不自动合成镜头剧本，界面合成仍可用', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-shot-structure-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const projectId = db.createAiProject({ name: '结构化镜头', assetIds: [] })
    db.addProjectCast(projectId, { castId: 'role-1', name: '小满' })
    db.addProjectCast(projectId, { castId: 'role-2', name: '手机' })
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const episodeId = episode.nodes.find(node => node.kind === 'episode')!.id
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episodeId, title: '第1场', sort: 0 }] })!
    const sceneId = scene.nodes.find(node => node.kind === 'scene')!.id
    const shot = db.applyOutline(projectId, { nodes: [{ kind: 'shot', parentId: sceneId, title: '镜头1', sourceKind: 'planned', sort: 0 }] })!
    const shotId = shot.shots[0].outlineId

    const ctx: any = { db, projectId, refs: [], settings: {} }
    const tool = TOOLS.find(item => item.name === 'outline_shot_update')!
    const directionSchema = (tool.inputSchema as any).properties.patch.properties.direction.properties
    expect(Object.keys(directionSchema)).toEqual(expect.arrayContaining(['facing', 'eyeline', 'blocking', 'interaction']))
    const updated = await tool.run(ctx, {
      outlineId: shotId,
      patch: {
        durationMs: 6000,
        dialogue: [
          { id: 'L1', castId: 'role-1', speaker: '小满', text: '再睡五分钟。', emotion: '困倦' },
          { id: 'L2', castId: 'role-2', speaker: '手机', text: '电量不足。', emotion: '电子音' }
        ],
        direction: {
          shotSize: '近景',
          camera: '平视',
          movement: '固定',
          facing: '小满 3/4 侧对镜头',
          eyeline: '看向手机屏幕',
          blocking: '左前景，床边',
          interaction: '伸手摸手机',
          lighting: { keyLight: '冷白顶光', timeOfDay: '清晨', change: '渐暗' },
          transition: { in: 'cut', out: 'fade', type: '硬切', durationMs: 300 },
          actions: [
            { castId: 'role-1', action: '伸手摸手机' },
            { castId: 'role-2', action: '屏幕亮起' }
          ],
          notes: '轴线在床右侧'
        }
      }
    })
    expect(updated.changed?.updated[0]).toMatchObject({ kind: 'shot', id: shotId })

    const bundle = db.getAiOutlineBundle(projectId)!
    const stored = bundle.shots.find(item => item.outlineId === shotId)!
    expect(stored.dialogueLines.map(line => line.text)).toEqual(['再睡五分钟。', '电量不足。'])
    expect(stored.direction.facing).toBe('小满 3/4 侧对镜头')
    expect(stored.direction.eyeline).toBe('看向手机屏幕')
    expect(stored.direction.blocking).toBe('左前景，床边')
    expect(stored.direction.interaction).toBe('伸手摸手机')
    expect(stored.direction.lighting?.change).toBe('渐暗')
    expect(stored.direction.transition?.out).toBe('fade')
    expect(stored.direction.actions?.length).toBe(2)
    expect(stored.positivePrompt).toBe('')

    db.updateOutlineShot(projectId, shotId, { composeScript: true })
    const composed = db.getAiOutlineBundle(projectId)!.shots.find(item => item.outlineId === shotId)!
    expect(composed.positivePrompt).toContain('小满：再睡五分钟。')
    expect(composed.positivePrompt).toContain('手机：电量不足。')
    expect(composed.positivePrompt).toContain('光线：冷白顶光，清晨，渐暗')
    expect(composed.positivePrompt).toContain('转场：入 cut 300ms；类型 硬切；出 fade')
    expect(composed.positivePrompt).toContain('小满：伸手摸手机')

    db.deleteAiProject(projectId)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})