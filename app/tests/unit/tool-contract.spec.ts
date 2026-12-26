import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeDir } from '../support/files'
import { test, expect } from '@playwright/test'
import { LibraryDB } from '../../src/main/db'
import { IndividualDB } from '../../src/main/individuals'
import { TOOLS } from '../../src/main/agent/tools'


function writeWav(file: string, seconds = 3): void {
  const rate = 16000
  const bytes = rate * 2 * seconds
  const buffer = Buffer.alloc(44 + bytes)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + bytes, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(rate, 24)
  buffer.writeUInt32LE(rate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(bytes, 40)
  fs.writeFileSync(file, buffer)
}

function writePng(file: string, width: number, height: number): void {
  const buffer = Buffer.alloc(33)
  buffer.writeUInt32BE(0x89504e47, 0)
  buffer.writeUInt32BE(0x0d0a1a0a, 4)
  buffer.writeUInt32BE(13, 8)
  buffer.write('IHDR', 12)
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  fs.writeFileSync(file, buffer)
}

test('@suite-fast tool-contract：写工具返回 changed 与 meta，读工具不伪造变更', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-tool-contract-'))
  let db: any = null
  let individuals: any = null
  try {
    db = new LibraryDB(root)
    const projectId = db.createAiProject({ name: '工具契约', assetIds: [] })
    individuals = new IndividualDB(path.join(root, 'individuals'))
    const ctx: any = { db, projectId, refs: [], settings: { agent: { models: [], activeModelId: '' }, mediaChannels: [] }, individuals, enqueueAnalysis: (input: any) => ({ queuedAssets: (input.assetIds || []).length, queuedIndividuals: (input.individualIds || []).length }) }
    const tool = (name: string) => TOOLS.find(item => item.name === name)!
    const episode = await tool('outline_apply').run(ctx, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })
    expect(episode.changed?.created[0]).toMatchObject({ kind: 'episode', label: '第1集' })
    expect(episode.meta).toMatchObject({ total: 2, created: 1 })
    expect(episode.data).toMatchObject({ episodes: 2, scenes: 0, shots: 0 })
    const episodeId = Number(episode.changed!.created[0].id)
    const scene = await tool('outline_apply').run(ctx, { nodes: [{ kind: 'scene', parentId: episodeId, title: '第1场', sort: 0, synopsis: '主角回屋', environment: '雨夜旧客厅，暖黄顶灯' }] })
    const sceneId = Number(scene.changed!.created[0].id)
    const shot = await tool('outline_apply').run(ctx, { nodes: [{ kind: 'shot', parentId: sceneId, sourceKind: 'planned', sort: 0 }] })
    const shotId = Number(shot.changed!.created[0].id)
    const shotUpdate = await tool('outline_shot_update').run(ctx, { outlineId: shotId, patch: { positivePrompt: '雨夜回头' } })
    expect(shotUpdate.changed?.updated[0]).toMatchObject({ kind: 'shot', id: shotId })
    const read = await tool('project_get').run(ctx, {})
    expect(read.data.shots).toBeUndefined()
    expect(read.data.counts).toMatchObject({ episodes: 2, scenes: 1, shots: 1 })
    expect(JSON.stringify(read.data)).not.toContain('firstAbs')
    const full = await tool('project_get').run(ctx, { sections: ['shots', 'script', 'cast'] })
    expect(full.data.shots[0]).toMatchObject({ outlineId: shotId, positivePrompt: '雨夜回头' })
    expect(full.data.shots[0]).toMatchObject({ outlineId: shotId, firstAbs: null, lastAbs: null })
    expect(typeof full.data.project.script).toBe('string')
    const outlineFull = await tool('project_get').run(ctx, { sections: ['outline'] })
    expect(outlineFull.data.nodes.find((item: any) => item.id === sceneId)).toMatchObject({ synopsis: '主角回屋', environment: '雨夜旧客厅，暖黄顶灯' })
    const readiness = await tool('project_get').run(ctx, { sections: ['readiness'] })
    expect(readiness.data.readiness[0]).toMatchObject({ shotsMissingPrompt: [] })
    expect(readiness.data.readiness[0].shotsMissingRefs[0].gaps.join('')).toContain('定场图')
    expect(read.data.project.targetModel).toBeUndefined()
    expect(read.data.cast.find((item: any) => item.id === `scene:${sceneId}`)).toMatchObject({ refsCount: 0, hasVoice: false })
    const projectUpdate = await tool('project_update').run(ctx, { patch: { name: '改名项目' } })
    expect(projectUpdate.changed?.updated[0]).toMatchObject({ kind: 'project', id: projectId })
    const cast = await tool('cast_add').run(ctx, { castId: 'manual-1', name: '角色B' })
    expect(cast.changed?.created[0]).toMatchObject({ kind: 'cast', id: 'manual-1', label: '角色B' })
    const prop = await tool('cast_add').run(ctx, { castId: 'manual-prop', name: '道具B', kind: 'prop' })
    expect(prop.data.kind).toBe('prop')
    await tool('cast_add').run(ctx, { castId: 'view-role', name: '角色C' })
    const landscape = path.join(root, 'landscape.png')
    writePng(landscape, 200, 100)
    await expect(tool('cast_asset_import').run(ctx, { castId: 'view-role', filePath: landscape, view: 'head' })).rejects.toThrow(/竖图/)
    const portrait = path.join(root, 'portrait.png')
    writePng(portrait, 800, 1000)
    const viewRef = await tool('cast_asset_import').run(ctx, { castId: 'view-role', filePath: portrait, view: 'head' })
    expect(viewRef.data.refs.at(-1)).toMatchObject({ view: 'head' })
    const removedRef = await tool('cast_ref_remove').run(ctx, { castId: 'view-role', relPaths: [viewRef.data.relPath as string] })
    expect(removedRef.data).toMatchObject({ castId: 'view-role', removed: 1 })
    expect(removedRef.changed?.updated[0]).toMatchObject({ kind: 'cast', id: 'view-role' })
    const person = individuals.create({ name: '声音个体', alias: '', kind: 'individual', description: '', traits: [] })
    const wav = path.join(root, 'voice.wav')
    writeWav(wav, 3)
    const voice = await tool('individual_voice_set').run(ctx, { individualId: person.id, filePath: wav, source: 'voicebox' })
    expect(voice.changed?.updated[0]).toMatchObject({ kind: 'individual', id: person.id })
    expect(voice.data.voice?.durationMs).toBeGreaterThan(2800)
    expect(voice.data.voice?.source).toBe('voicebox')
    const voices = await tool('individual_voice_list').run(ctx, { individualId: person.id })
    expect(voices.data.items[0].voice?.source).toBe('voicebox')
    const castVoiceFile = path.join(root, 'cast-voice.wav')
    writeWav(castVoiceFile, 2)
    await expect(tool('cast_voice_set').run(ctx, { castId: 'manual-1' })).rejects.toThrow(/cast_voice_clear/)
    const castVoice = await tool('cast_voice_set').run(ctx, { castId: 'manual-1', filePath: castVoiceFile })
    expect(castVoice.data.voiceRel).toContain('cast-voices/manual-1/')
    const castVoiceCleared = await tool('cast_voice_clear').run(ctx, { castId: 'manual-1' })
    expect(castVoiceCleared.data.voiceRel).toBeNull()
    const removed = await tool('cast_remove').run(ctx, { castId: 'manual-1' })
    expect(removed.changed?.deleted[0]).toMatchObject({ kind: 'cast', id: 'manual-1' })
    const deleted = await tool('outline_apply').run(ctx, { removeNodeIds: [shotId] })
    expect(deleted.changed?.deleted[0]).toMatchObject({ kind: 'shot', id: shotId })
    const insert = (sha: string) => db.insertAsset({
      sha256: sha, relPath: sha.slice(0, 2) + '.png', originalName: sha.slice(0, 4) + '.png', kind: 'image', mime: 'image/png',
      bytes: 3, width: 1, height: 1, resolution: '1x1', aspectRatio: '1:1', title: '分析素材' + sha.slice(0, 4)
    })
    const analyze = await tool('analyze_elements').run(ctx, { assetIds: [insert('c'.repeat(64)), insert('d'.repeat(64))] })
    expect(analyze.meta).toMatchObject({ total: 2 })
    expect(analyze.changed).toBeUndefined()
  } finally {
    try { individuals?.db?.close() } catch {}
    try { db?.db?.close() } catch {}
    removeDir(root)
  }
})

test('@suite-fast tool-contract：library_delete 删除子变体记录与文件，跳过不存在的编号', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-library-delete-'))
  let db: any = null
  try {
    db = new LibraryDB(root)
    const projectId = db.createAiProject({ name: '删素材', assetIds: [] })
    const put = (sha: string) => {
      const dir = path.join(root, 'assets', sha.slice(0, 2))
      fs.mkdirSync(dir, { recursive: true })
      const abs = path.join(dir, sha + '.png')
      fs.writeFileSync(abs, Buffer.from('png'))
      return { abs, rel: path.relative(root, abs).split(path.sep).join('/') }
    }
    const parentSha = 'a'.repeat(64)
    const childSha = 'b'.repeat(64)
    const parent = put(parentSha)
    const child = put(childSha)
    const thumbDir = path.join(root, 'thumbs', parentSha.slice(0, 2))
    const thumb = path.join(thumbDir, parentSha + '.jpg')
    fs.mkdirSync(thumbDir, { recursive: true })
    fs.writeFileSync(thumb, Buffer.from('thumb'))
    const analysisDir = path.join(root, 'analysis', parentSha)
    fs.mkdirSync(analysisDir, { recursive: true })
    const asset = (sha: string, relPath: string, parentAssetId: number | null) => db.insertAsset({
      sha256: sha, relPath, originalName: sha.slice(0, 4) + '.png', kind: 'image', mime: 'image/png',
      bytes: 3, width: 1, height: 1, resolution: '1x1', aspectRatio: '1:1', title: '素材' + sha.slice(0, 4), parentAssetId
    })
    const parentId = asset(parentSha, parent.rel, null)
    const childId = asset(childSha, child.rel, parentId)
    const tool = TOOLS.find(item => item.name === 'library_delete')!
    const ctx: any = { db, projectId, refs: [], settings: {} }
    const result = await tool.run(ctx, { assetIds: [parentId, 999999] })
    expect(result.data.deleted.map((item: any) => item.id)).toEqual([parentId])
    expect(result.data.skipped).toEqual([999999])
    expect(result.changed?.deleted.map((item: any) => item.id)).toEqual([parentId])
    expect(db.detail(parentId)).toBeNull()
    expect(db.detail(childId)).toBeNull()
    expect(fs.existsSync(parent.abs)).toBe(false)
    expect(fs.existsSync(child.abs)).toBe(false)
    expect(fs.existsSync(thumb)).toBe(false)
    expect(fs.existsSync(analysisDir)).toBe(false)
  } finally {
    try { db?.db?.close() } catch {}
    removeDir(root)
  }
})