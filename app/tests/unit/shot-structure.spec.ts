import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { LibraryDB, type Dictionary } from '../../src/main/db'
import { TOOLS, shotCastRefPaths } from '../../src/main/agent/tools'
import { castRefRel } from '../../src/shared/ai'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

test('@suite-fast shot-structure：镜头提示词是唯一画面来源，direction 只留转场', async () => {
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
    expect(Object.keys(directionSchema)).toEqual(['transition'])
    const updated = await tool.run(ctx, {
      outlineId: shotId,
      patch: {
        durationMs: 6000,
        positivePrompt: '近景。小满 3/4 侧对镜头，左前景床边，伸手摸手机；视线看向手机屏幕。冷白顶光，清晨渐暗。',
        dialogue: [
          { id: 'L1', castId: 'role-1', speaker: '小满', text: '再睡五分钟。', emotion: '困倦' },
          { id: 'L2', castId: 'role-2', speaker: '手机', text: '电量不足。', emotion: '电子音' }
        ],
        direction: {
          transition: { type: 'cut', durationMs: 300 }
        }
      }
    })
    expect(updated.changed?.updated[0]).toMatchObject({ kind: 'shot', id: shotId })

    const bundle = db.getAiOutlineBundle(projectId)!
    const stored = bundle.shots.find(item => item.outlineId === shotId)!
    expect(stored.dialogueLines.map(line => line.text)).toEqual(['再睡五分钟。', '电量不足。'])
    expect(stored.direction.transition?.type).toBe('cut')
    expect(Object.keys(stored.direction)).toEqual(['transition'])
    expect(stored.positivePrompt).toContain('伸手摸手机')
    expect(stored.direction.transition?.durationMs).toBe(300)

    db.updateOutlineShot(projectId, shotId, { positivePrompt: '改过的提示词' })
    const next = db.getAiOutlineBundle(projectId)!.shots.find(item => item.outlineId === shotId)!
    expect(next.positivePrompt).toContain('改过的提示词')
    expect(next.positivePrompt).not.toContain('台词：')
    expect(next.dialogueLines.map(line => line.text)).toEqual(['再睡五分钟。', '电量不足。'])

    db.deleteAiProject(projectId)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
test('@suite-fast shot-structure：按镜头 refs 的视图分别取角色参考', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-shot-views-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const projectId = db.createAiProject({ name: '过肩', assetIds: [] })
    db.addProjectCast(projectId, { castId: 'c1', name: '边学道' })
    db.addProjectCast(projectId, { castId: 'c2', name: '宋明' })
    const write = (name: string) => {
      const file = path.join(root, name)
      fs.writeFileSync(file, name)
      return file
    }
    db.addProjectCastRef(projectId, 'c1', write('c1-front.png'), { view: 'front' })
    db.addProjectCastRef(projectId, 'c1', write('c1-back.png'), { view: 'back' })
    db.addProjectCastRef(projectId, 'c2', write('c2-front.png'), { view: 'front' })
    db.addProjectCastRef(projectId, 'c2', write('c2-back.png'), { view: 'back' })
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const episodeId = episode.nodes.find(node => node.kind === 'episode')!.id
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episodeId, title: '第1场', sort: 0 }] })!
    const sceneId = scene.nodes.find(node => node.kind === 'scene')!.id
    const created = db.applyOutline(projectId, { nodes: [{ kind: 'shot', parentId: sceneId, title: '过肩', sort: 0 }] })!
    const outlineId = created.shots[0].outlineId
    db.updateOutlineShot(projectId, outlineId, {
      refs: [
        { kind: 'cast', id: 'c1', label: '边学道', view: 'back' },
        { kind: 'cast', id: 'c2', label: '宋明', view: 'front' }
      ],
      positivePrompt: '过肩。边学道的肩膀与后脑在画面左前景，宋明在画面右面朝画面左。'
    })
    const bundle = db.getAiOutlineBundle(projectId)!
    const shot = bundle.shots.find(item => item.outlineId === outlineId)!
    const rel = (castId: string, view: string) => castRefRel(bundle.cast.find(role => role.id === castId)!.refs.find(ref => typeof ref === 'object' && ref.view === view))
    const refs = shotCastRefPaths({ db } as any, bundle, shot)
    expect(refs).toEqual([path.join(root, rel('c1', 'back')), path.join(root, rel('c2', 'front'))])

    db.deleteAiProject(projectId)
  } finally {
    try { db?.db.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast shot-structure：帧生成自动参考按场景、人物视图与道具排序', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-shot-refs-'))
  let db: LibraryDB | null = null
  try {
    db = new LibraryDB(root, dict)
    const projectId = db.createAiProject({ name: '参考图', assetIds: [] })
    db.addProjectCast(projectId, { castId: 'role-1', name: '小满' })
    db.addProjectCast(projectId, { castId: 'scene-1', name: '客厅', kind: 'scene' })
    db.addProjectCast(projectId, { castId: 'prop-1', name: '手机', kind: 'prop' })
    const write = (name: string) => {
      const file = path.join(root, name)
      fs.writeFileSync(file, name)
      return file
    }
    db.addProjectCastRef(projectId, 'scene-1', write('scene.png'))
    db.addProjectCastRef(projectId, 'role-1', write('front.png'), { view: 'front' })
    db.addProjectCastRef(projectId, 'role-1', write('head.png'), { view: 'head' })
    db.addProjectCastRef(projectId, 'prop-1', write('phone.png'))
    const episode = db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
    const episodeId = episode.nodes.find(node => node.kind === 'episode')!.id
    const scene = db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episodeId, title: '第1场', sort: 0 }] })!
    const sceneId = scene.nodes.find(node => node.kind === 'scene')!.id
    const created = db.applyOutline(projectId, { nodes: [{ kind: 'shot', parentId: sceneId, title: '近景', sort: 0 }] })!
    const outlineId = created.shots[0].outlineId
    db.updateOutlineShot(projectId, outlineId, {
      direction: { shotSize: '近景' } as any,
      refs: [
        { kind: 'cast', id: 'role-1', label: '小满', view: 'head' },
        { kind: 'cast', id: 'prop-1', label: '手机' },
        { kind: 'cast', id: 'scene-1', label: '客厅' }
      ]
    })
    const bundle = db.getAiOutlineBundle(projectId)!
    const shot = bundle.shots.find(item => item.outlineId === outlineId)!
    const castRefs = (castId: string) => bundle.cast.find(item => item.id === castId)!.refs || []
    const sceneRel = castRefRel(castRefs('scene-1')[0])
    const headRel = castRefRel(castRefs('role-1').find(ref => typeof ref === 'object' && ref.view === 'head'))
    const frontRel = castRefRel(castRefs('role-1').find(ref => typeof ref === 'object' && ref.view === 'front'))
    const propRel = castRefRel(castRefs('prop-1')[0])
    const refs = shotCastRefPaths({ db } as any, bundle, shot)
    expect(refs).toEqual([sceneRel, headRel, propRel].map(rel => path.join(root, rel)))

    db.updateOutlineShot(projectId, outlineId, { refs: [], dialogue: [{ id: 'l1', castId: 'role-1', text: '你好' }] as any })
    const fallback = db.getAiOutlineBundle(projectId)!
    const fallbackShot = fallback.shots.find(item => item.outlineId === outlineId)!
    expect(shotCastRefPaths({ db } as any, fallback, fallbackShot)).toContain(path.join(root, frontRel))
  } finally {
    try { db?.db?.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
