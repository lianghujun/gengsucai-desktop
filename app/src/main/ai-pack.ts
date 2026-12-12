import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { zipSync } from 'fflate'
import type { LibraryDB } from './db'
import { aiModelProfile, aiPlatformInfo, aiProjectTypeInfo, castRefRel } from '../shared/ai'
import type { AiOutlineShot } from '../shared/ai'

export interface AiPackResult {
  base: string
  zip: Buffer
  fileCount: number
  bytes: number
  warnings: string[]
}

interface PackFile {
  path: string
  bytes: number
  sha256: string
  data: Uint8Array
}

interface PackShot {
  outlineId: number
  title: string
  episode: string
  scene: string
  planned: boolean
  sourceName: string
  durationMs: number
  firstRel: string | null
  lastRel: string | null
  keyframes: { rel: string; tsMs: number | null }[]
  positivePrompt: string
  negativePrompt: string
  audioNote: string
  dialogueLines: any[]
  direction: any
  refs: any[]
  castNames: string[]
}

const encoder = new TextEncoder()

function safeName(name: string): string {
  return (name || 'ai-project').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60) || 'ai-project'
}

function readInside(root: string, rel: string | null): Buffer | null {
  if (!rel) return null
  const abs = path.resolve(root, rel)
  const base = path.resolve(root)
  if (abs !== base && !abs.startsWith(base + path.sep)) return null
  try { return fs.readFileSync(abs) } catch { return null }
}

function extOf(rel: string | null): string {
  const ext = rel ? path.extname(rel).toLowerCase() : ''
  return ext || '.png'
}

function sha256(data: Uint8Array | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

function csv(value: unknown): string {
  const text = String(value ?? '').replace(/"/g, '""')
  return `"${text}"`
}

export function buildAiPack(lib: LibraryDB, projectId: number): AiPackResult | null {
  const outline = lib.getAiOutlineBundle(projectId)
  if (!outline) return null
  const model = aiModelProfile(outline.project.targetModel)
  const files = new Map<string, PackFile>()
  const warnings: string[] = []

  const put = (rel: string, data: Uint8Array | Buffer) => {
    const bytesData = data instanceof Uint8Array ? data : new Uint8Array(data)
    const copy = new Uint8Array(bytesData)
    files.set(rel, { path: rel, bytes: copy.byteLength, sha256: sha256(copy), data: copy })
  }
  const putText = (rel: string, text: string) => put(rel, encoder.encode(text))

  const nodes = new Map<number, any>(outline.nodes.map(node => [node.id, node]))
  const titleOf = (id: number | null): string => (id == null ? '' : String(nodes.get(id)?.title || ''))
  const castNames = (shot: AiOutlineShot): string[] => (shot.refs || [])
    .filter((ref: any) => ref?.kind === 'cast')
    .map((ref: any) => outline.cast.find(role => role.id === String(ref.id))?.name || String(ref.label || ref.id))
  const shots: PackShot[] = outline.shots.map(item => {
    const node = nodes.get(item.outlineId)
    const scene = node ? nodes.get(node.parentId) : null
    return {
      outlineId: item.outlineId,
      title: item.title || node?.title || `镜头 ${item.outlineId}`,
      episode: scene ? titleOf(scene.parentId) : '',
      scene: scene ? scene.title || '' : '',
      planned: item.sourceAssetId == null,
      sourceName: item.sourceAssetId == null ? '' : (outline.assets.find(asset => asset.assetId === item.sourceAssetId)?.title || outline.assets.find(asset => asset.assetId === item.sourceAssetId)?.name || ''),
      durationMs: item.durationMs || 0,
      firstRel: item.firstRel,
      lastRel: item.lastRel,
      keyframes: item.keyframes || [],
      positivePrompt: item.positivePrompt || '',
      negativePrompt: item.negativePrompt || '',
      audioNote: item.audioNote || '',
      dialogueLines: item.dialogueLines || [],
      direction: item.direction || {},
      refs: item.refs || [],
      castNames: castNames(item)
    }
  })

  const shotRows = shots.map(shot => {
    const dir = `shots/S${String(shot.outlineId).padStart(4, '0')}`
    const firstData = readInside(lib.root, shot.firstRel)
    const lastData = readInside(lib.root, shot.lastRel)
    if (firstData) put(`${dir}/first${extOf(shot.firstRel)}`, firstData)
    else warnings.push(`${dir} 首帧未设置`)
    if (firstData && shot.firstRel) {
      const meta = readInside(lib.root, shot.firstRel + '.json')
      if (meta) put(`${dir}/first.generation.json`, meta)
    }
    if (lastData) put(`${dir}/last${extOf(shot.lastRel)}`, lastData)
    if (lastData && shot.lastRel) {
      const meta = readInside(lib.root, shot.lastRel + '.json')
      if (meta) put(`${dir}/last.generation.json`, meta)
    }

    const keyframeEntries = shot.keyframes.map((frame, index) => {
      const data = readInside(lib.root, frame.rel)
      if (!data) {
        warnings.push(`${dir} 关键帧 ${frame.rel} 文件缺失`)
        return { rel: frame.rel, tsMs: frame.tsMs }
      }
      const target = `${dir}/keyframes/k${String(index + 1).padStart(2, '0')}${extOf(frame.rel)}`
      put(target, data)
      return { rel: target, tsMs: frame.tsMs }
    })

    putText(`${dir}/shot.json`, JSON.stringify({
      schema: 'gengsucai-ai-shot/v1',
      outlineId: shot.outlineId,
      planned: shot.planned,
      episode: shot.episode,
      scene: shot.scene,
      source: { name: shot.sourceName },
      durationMs: shot.durationMs,
      title: shot.title,
      cast: shot.castNames,
      dialogueLines: shot.dialogueLines,
      direction: shot.direction,
      audioNote: shot.audioNote,
      frames: {
        first: firstData ? `${dir}/first${extOf(shot.firstRel)}` : null,
        last: lastData ? `${dir}/last${extOf(shot.lastRel)}` : null,
        keyframes: keyframeEntries
      },
      prompts: { positive: shot.positivePrompt, negative: shot.negativePrompt }
    }, null, 2))
    putText(`${dir}/dialogue.json`, JSON.stringify(shot.dialogueLines, null, 2))
    putText(`${dir}/direction.json`, JSON.stringify(shot.direction, null, 2))

    return {
      outlineId: shot.outlineId,
      episode: shot.episode,
      scene: shot.scene,
      durationMs: shot.durationMs,
      title: shot.title,
      cast: shot.castNames.join('、'),
      first: firstData ? `${dir}/first${extOf(shot.firstRel)}` : '',
      last: lastData ? `${dir}/last${extOf(shot.lastRel)}` : '',
      positive: shot.positivePrompt,
      negative: shot.negativePrompt,
      dir
    }
  })

  for (const asset of outline.assets) {
    const data = readInside(lib.root, asset.sourceRelPath || asset.relPath)
    if (asset.kind === 'image') {
      if (data) put(`sources/images/A${asset.assetId}${extOf(asset.sourceRelPath || asset.relPath)}`, data)
      else warnings.push(`图片素材 A${asset.assetId} 文件缺失`)
    } else if (asset.kind === 'text') {
      if (data) put(`sources/scripts/A${asset.assetId}${extOf(asset.sourceRelPath || asset.relPath)}`, data)
      else warnings.push(`剧本素材 A${asset.assetId} 文件缺失`)
    }
  }

  const platform = aiPlatformInfo('generic')
  const projectType = aiProjectTypeInfo(outline.project.projectType)
  putText('project.json', JSON.stringify({
    schema: 'gengsucai-ai-project/v1',
    id: outline.project.id,
    name: outline.project.name,
    platform: { key: platform.key, name: platform.name, note: platform.note },
    projectType: { key: projectType.key, name: projectType.name },
    targetModel: outline.project.targetModel,
    model: { name: model.name, mode: model.mode, note: model.note },
    aspectRatio: outline.project.aspectRatio,
    resolution: outline.project.resolution,
    createdAt: outline.project.createdAt,
    updatedAt: outline.project.updatedAt,
    sources: outline.assets.map(asset => ({
      assetId: asset.assetId,
      role: asset.role,
      kind: asset.kind,
      name: asset.title || asset.name,
      sha256: asset.sha256,
      relPath: asset.sourceRelPath || asset.relPath
    })),
    characters: outline.cast.map(role => {
      const refs = role.refs || []
      const preferred = refs.find(ref => typeof ref !== 'string' && !ref.sheet && ref.view === 'front')
        || refs.find(ref => typeof ref !== 'string' && !ref.sheet)
        || refs[0]
      return {
        castId: role.id,
        kind: role.kind || 'role',
        name: role.name,
        description: role.description,
        sceneNodeId: role.sceneNodeId ?? null,
        voiceSpec: role.voiceSpec ?? null,
        referenceRel: preferred ? castRefRel(preferred) || null : null
      }
    }),
    script: outline.project.script || '',
    outline: {
      episodes: outline.nodes.filter(node => node.kind === 'episode').length,
      scenes: outline.nodes.filter(node => node.kind === 'scene').length,
      shots: outline.shots.length,
      planned: outline.shots.filter(item => item.sourceAssetId == null).length
    },
    limits: {
      minDurationMs: model.minDurationMs,
      maxDurationMs: model.maxDurationMs,
      durationsMs: model.durationsMs,
      maxKeyframes: model.maxKeyframes,
      maxRefs: model.maxRefs
    }
  }, null, 2))

  const usedNames = new Set<string>()
  for (const role of outline.cast) {
    const refs = (role.refs || []).map(ref => castRefRel(ref)).filter(Boolean)
    if (!refs.length && !role.voiceRel) continue
    let dirName = safeName(role.id || role.name)
    let suffix = 2
    while (usedNames.has(dirName)) dirName = safeName(role.id || role.name) + '-' + suffix++
    usedNames.add(dirName)
    const dir = `characters/${dirName}`
    refs.forEach((rel, index) => {
      const data = readInside(lib.root, rel)
      if (data) put(`${dir}/ref-${String(index + 1).padStart(2, '0')}${extOf(rel)}`, data)
      else warnings.push(`角色 ${role.name} 的参考图文件缺失`)
    })
    if (role.voiceRel) {
      const data = readInside(lib.root, role.voiceRel)
      if (data) put(`${dir}/voice${extOf(role.voiceRel)}`, data)
      else warnings.push(`角色 ${role.name} 的音色参考音频文件缺失`)
    }
    putText(`${dir}/character.json`, JSON.stringify({
      schema: 'gengsucai-ai-character/v1',
      castId: role.id,
      castName: role.name,
      kind: role.kind || 'role',
      description: role.description,
      voiceSpec: role.voiceSpec ?? null,
      refs
    }, null, 2))
  }

  const csvHeader = ['outlineId', 'episode', 'scene', 'durationMs', 'title', 'cast', 'first', 'last', 'positive', 'negative', 'dir']
  const csvLines = [csvHeader.join(',')]
  for (const row of shotRows) {
    csvLines.push([row.outlineId, row.episode, row.scene, row.durationMs, row.title, row.cast, row.first, row.last, row.positive, row.negative, row.dir].map(csv).join(','))
  }
  putText('shotlist.csv', csvLines.join('\r\n'))

  const storyboard = [
    `# ${outline.project.name}`,
    '',
    `目标模型：${model.name} · ${model.mode}`,
    `画幅：${outline.project.aspectRatio || '未定'} · 分辨率：${outline.project.resolution || '未定'}`,
    `镜头：${shotRows.length} · 素材：${outline.assets.length}`,
    '',
    ...shotRows.flatMap(row => [
      `## ${row.episode ? row.episode + ' · ' : ''}${row.scene ? row.scene + ' · ' : ''}${row.title}`,
      '',
      `- 时长：${(row.durationMs / 1000).toFixed(1)}s`,
      `- 角色：${row.cast || '未引用'}`,
      `- 首帧：${row.first || '缺失'}`,
      `- 尾帧：${row.last || '缺失'}`,
      '',
      `正向提示词：${row.positive || '未填写'}`,
      '',
      `负向提示词：${row.negative || '未填写'}`,
      ''
    ])
  ].join('\n')
  if (outline.project.script) putText('script.md', outline.project.script)
  putText('storyboard.md', storyboard)

  putText(`profiles/${platform.key}/submit.json`, JSON.stringify({
    schema: 'gengsucai-ai-submit/v1',
    platform: { key: platform.key, name: platform.name, note: platform.note },
    projectType: { key: projectType.key, name: projectType.name },
    targetModel: outline.project.targetModel,
    model: { name: model.name, mode: model.mode, note: model.note },
    shots: shotRows.map(row => ({
      outlineId: row.outlineId,
      durationMs: row.durationMs,
      first: row.first || null,
      last: row.last || null,
      positive: row.positive,
      negative: row.negative,
      cast: row.cast
    }))
  }, null, 2))

  putText('README.md', [
    `# ${outline.project.name} · AI 素材包`,
    '',
    '这个包由梗素材从项目大纲生成，包含镜头规格、首尾帧、提示词和目标模型提交参数。',
    '',
    '## 目录',
    '',
    '- `project.json`：项目、来源、模型限制',
    '- `shotlist.csv`：镜头级可编辑清单',
    '- `storyboard.md`：人读分镜剧本',
    '- `script.md`：项目整体剧本',
    '- `shots/`：每镜 shot.json、first、last、关键帧',
    '- `sources/`：图片素材原图与剧本文件',
    '- `characters/`：角色参考图与音色参考',
    '- `profiles/`：目标平台提交参数',
    '- `manifest.json`：文件索引与校验和',
    '',
    '## 当前边界',
    '',
    '- 导出包只记录来源路径与 SHA，不改变素材库原文件。',
    ''
  ].join('\n'))

  putText('manifest.json', JSON.stringify({
    schema: 'gengsucai-ai-pack/v1',
    generatedAt: new Date().toISOString(),
    project: { id: outline.project.id, name: outline.project.name, projectType: outline.project.projectType, targetModel: outline.project.targetModel },
    warnings,
    files: [...files.values()].map(file => ({ path: file.path, bytes: file.bytes, sha256: file.sha256 }))
  }, null, 2))

  const zipFiles: Record<string, Uint8Array> = {}
  let bytes = 0
  for (const [rel, file] of files) {
    zipFiles[rel] = file.data
    bytes += file.bytes
  }
  const zip = Buffer.from(zipSync(zipFiles, { level: 6 }))
  return { base: safeName(outline.project.name), zip, fileCount: files.size, bytes, warnings }
}
