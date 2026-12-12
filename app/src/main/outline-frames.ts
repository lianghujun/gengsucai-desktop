import fs from 'node:fs'
import path from 'node:path'
import { nativeImage } from 'electron'
import type { LibraryDB } from './db'
import type { IndividualDB } from './individuals'
import type { SettingsState } from '../shared/types'
import type { AiOutlineBundle, AiOutlineShot } from '../shared/ai'
import { aiFrameSize } from '../shared/ai'
import { generateQwenFrame, type GenerationProgress } from './generation'

export interface OutlineFrameGenerateInput {
  outlineId: number
  target: 'first' | 'last'
  referenceRel?: string | null
  roleIndividualId?: number | null
  prompt?: string | null
  negative?: string | null
  seed?: number | null
  width?: number | null
  height?: number | null
}

export interface OutlineFrameGenerateResult {
  bundle: AiOutlineBundle
  relPath: string
  generation: Record<string, unknown>
}

interface FrameReference {
  kind: 'canvas' | 'character' | 'prop'
  rel: string
  abs: string
  castId: string | null
  label: string
}

type ViewKind = 'head' | 'front' | 'side' | 'back'

function inside(root: string, rel: string): string | null {
  const abs = path.resolve(root, rel)
  const base = path.resolve(root)
  return abs === base || abs.startsWith(base + path.sep) ? abs : null
}

function frameSize(project: { aspectRatio: string | null; resolution: string | null }): { width: number; height: number } {
  return aiFrameSize(project.aspectRatio, project.resolution)
}

function viewForShot(shot: AiOutlineShot): ViewKind {
  const direction = shot.direction || {}
  const text = [direction.shotSize, direction.camera, direction.movement, shot.positivePrompt, shot.title].filter(Boolean).join(' ')
  if (/背面|背身|后脑|背影|正后方/.test(text)) return 'back'
  if (/侧面|侧身|侧脸|侧拍|侧角|过肩|反打/.test(text)) return 'side'
  if (/特写|近景|中近|头部|面部|脸部/.test(text)) return 'head'
  return 'front'
}

function individualReference(individuals: IndividualDB, individualId: number, view: ViewKind): FrameReference | null {
  const person = individuals.get(individualId)
  if (!person) return null
  const order: ViewKind[] = [view, 'front', 'head', 'side', 'back']
  for (const kind of order) {
    const item = person.views.find(entry => entry.kind === kind)
    if (!item?.relPath) continue
    return { kind: 'character', rel: item.relPath, abs: '', castId: String(individualId), label: person.name || String(individualId) }
  }
  const ref = person.refs.find(item => item.primary) || person.refs[0]
  return ref?.relPath
    ? { kind: 'character', rel: ref.relPath, abs: '', castId: String(individualId), label: person.name || String(individualId) }
    : null
}

interface CastRefItem {
  rel: string
  view: ViewKind | null
  sheet: boolean | null
}

function castRefItems(lib: LibraryDB, raw: string): CastRefItem[] {
  let list: any[] = []
  try {
    const parsed = JSON.parse(raw || '[]')
    list = Array.isArray(parsed) ? parsed : []
  } catch {}
  const out: CastRefItem[] = []
  for (const item of list) {
    const rel = typeof item === 'string' ? item : String(item?.relPath || '')
    if (!rel) continue
    const view = item?.view === 'head' || item?.view === 'front' || item?.view === 'side' || item?.view === 'back' ? item.view as ViewKind : null
    const sheet = typeof item?.sheet === 'boolean' ? item.sheet : null
    out.push({ rel, view, sheet })
  }
  return out
}

function isSheetRef(lib: LibraryDB, item: CastRefItem): boolean {
  if (item.sheet != null) return item.sheet
  const abs = inside(lib.root, item.rel)
  if (!abs || !fs.existsSync(abs)) return false
  const size = nativeImage.createFromPath(abs).getSize()
  if (!size.width || !size.height) return false
  return size.width / size.height >= 0.95
}

function castReference(lib: LibraryDB, projectId: number, castId: string, view: ViewKind): FrameReference | null {
  const row = lib.db.prepare('SELECT cast_id, name, kind, refs_json FROM ai_project_cast WHERE project_id = ? AND cast_id = ? AND removed = 0').get(projectId, castId) as
    { cast_id: string; name: string; kind: string; refs_json: string } | undefined
  if (!row) return null
  const items = castRefItems(lib, row.refs_json)
  if (!items.length) return null
  const kind = row.kind === 'scene' ? 'canvas' : row.kind === 'prop' ? 'prop' : 'character'
  let pick: CastRefItem | null = null
  if (kind === 'character') {
    const singles = items.filter(item => !isSheetRef(lib, item))
    const order: Array<ViewKind | null> = view === 'head' ? ['head', 'front', null] : view === 'front' ? ['front', 'head', null] : view === 'side' ? ['side', 'front', null] : ['back', 'front', null]
    for (const target of order) {
      const hit = target === null ? singles.find(item => !item.view) : singles.find(item => item.view === target)
      if (hit) { pick = hit; break }
    }
  } else {
    pick = items[0]
  }
  if (!pick) return null
  return {
    kind,
    rel: pick.rel,
    abs: '',
    castId: row.cast_id,
    label: row.name || row.cast_id
  }
}

function resolveReference(lib: LibraryDB, ref: FrameReference | null): FrameReference | null {
  if (!ref?.rel) return null
  const abs = inside(lib.root, ref.rel)
  return abs && fs.existsSync(abs) ? { ...ref, abs } : null
}

function shotReferences(lib: LibraryDB, projectId: number, shot: AiOutlineShot, view: ViewKind): FrameReference[] {
  const out: FrameReference[] = []
  const seen = new Set<string>()
  const add = (ref: FrameReference | null) => {
    const resolved = resolveReference(lib, ref)
    if (!resolved || seen.has(resolved.abs)) return
    seen.add(resolved.abs)
    out.push(resolved)
  }
  for (const item of Array.isArray(shot.refs) ? shot.refs : []) {
    if (item?.kind !== 'cast' || !item.id) continue
    const ref = castReference(lib, projectId, String(item.id), view)
    if (ref?.kind === 'canvas') add(ref)
  }
  return out
}

function characterReferences(lib: LibraryDB, projectId: number, shot: AiOutlineShot, view: ViewKind, explicit: FrameReference | null): FrameReference[] {
  const out: FrameReference[] = []
  const seen = new Set<string>()
  const add = (ref: FrameReference | null) => {
    const resolved = resolveReference(lib, ref)
    if (!resolved || seen.has(resolved.abs)) return
    seen.add(resolved.abs)
    out.push(resolved)
  }
  add(explicit)
  for (const item of Array.isArray(shot.refs) ? shot.refs : []) {
    if (item?.kind !== 'cast' || !item.id) continue
    const ref = castReference(lib, projectId, String(item.id), view)
    if (ref?.kind !== 'canvas') add(ref)
  }
  return out
}

function stripScreenplay(text: string, shot: AiOutlineShot, names: Record<string, string>): string {
  let out = String(text || '')
  for (const line of shot.dialogueLines || []) {
    const speaker = names[line.castId] || line.speaker || line.castId
    const dialogue = String(line.text || '').trim()
    if (dialogue) out = out.split(dialogue).join('')
    if (speaker) out = out.split(`${speaker}：`).join('')
  }
  return out
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^(备注|目的|轴线|起手|落点|反应|调度|转场)[：:]/.test(line))
    .join('\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

function visualPrompt(shot: AiOutlineShot, names: Record<string, string>): string {
  const direction = shot.direction || {}
  const framing = [direction.shotSize, direction.camera, direction.movement].filter(Boolean).join('，')
  const blocking = [
    direction.blocking ? `站位：${direction.blocking}` : '',
    direction.facing ? `朝向：${direction.facing}` : '',
    direction.eyeline ? `视线：${direction.eyeline}` : '',
    direction.interaction ? `互动：${direction.interaction}` : ''
  ].filter(Boolean).join('；')
  const lighting = direction.lighting || {}
  const light = [lighting.keyLight, lighting.timeOfDay, lighting.change].filter(Boolean).join('，')
  const actions = (direction.actions || [])
    .filter(item => item?.action)
    .map(item => `${names[item.castId] || item.castId}：${item.action}`)
  return [framing, blocking, light ? `光线：${light}` : '', actions.length ? `动作：${actions.join('；')}` : '']
    .filter(Boolean)
    .join('\n')
}

function previousShotRel(bundle: AiOutlineBundle, shot: AiOutlineShot): string | null {
  const node = bundle.nodes.find(item => item.id === shot.outlineId)
  if (!node || node.parentId == null) return null
  const siblings = bundle.nodes
    .filter(item => item.parentId === node.parentId)
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.id - b.id)
  const index = siblings.findIndex(item => item.id === node.id)
  if (index <= 0) return null
  return bundle.shots.find(item => item.outlineId === siblings[index - 1].id)?.lastRel || null
}

function referenceHint(refs: FrameReference[]): string {
  if (!refs.length) return ''
  const labels = refs.map((ref, index) => {
    if (ref.kind === 'canvas') return `参考图${index + 1}是画面底图与场景空间`
    if (ref.kind === 'prop') return `参考图${index + 1}是道具「${ref.label}」的外观`
    return `参考图${index + 1}是人物「${ref.label}」的形象`
  })
  return `${labels.join('；')}。参考图只锁定身份、道具与场景特征，按文字描述自然重构人物动作、朝向与构图，不照搬参考图排版；人物参考只提供单视图。`
}

export async function generateOutlineFrame(
  lib: LibraryDB,
  settings: SettingsState,
  projectId: number,
  input: OutlineFrameGenerateInput,
  emit: (progress: GenerationProgress) => void,
  opts: { individuals?: IndividualDB | null } = {}
): Promise<OutlineFrameGenerateResult> {
  const bundle = lib.getAiOutlineBundle(projectId)
  if (!bundle) throw new Error('项目不存在')
  const shot = bundle.shots.find(item => item.outlineId === input.outlineId)
  if (!shot) throw new Error('镜头不在项目大纲中')
  const size = frameSize(bundle.project)
  const width = Math.max(256, Math.min(2048, Number(input.width) || size.width))
  const height = Math.max(256, Math.min(2048, Number(input.height) || size.height))
  const names = Object.fromEntries((bundle.cast || []).map(role => [role.id, role.name]))
  const view = viewForShot(shot)
  const explicit = opts.individuals && input.roleIndividualId != null
    ? individualReference(opts.individuals, Number(input.roleIndividualId), view)
    : null
  const characters = characterReferences(lib, projectId, shot, view, explicit)
  const sceneRefs = shotReferences(lib, projectId, shot, view)

  const explicitRel = String(input.referenceRel || '').trim()
  const firstRel = input.target === 'last' ? String(shot.firstRel || '').trim() : ''
  const continuityRel = input.target === 'first' && !explicitRel ? previousShotRel(bundle, shot) : null
  const canvasRel = explicitRel || firstRel || continuityRel || ''
  const canvas = canvasRel
    ? (() => {
        const abs = inside(lib.root, canvasRel)
        return abs && fs.existsSync(abs)
          ? { kind: 'canvas' as const, rel: canvasRel, abs, castId: null, label: input.target === 'last' ? '首帧' : continuityRel ? '上一镜尾帧' : '画面底图' }
          : null
      })()
    : null
  const refs = [canvas, ...(canvas ? [] : sceneRefs), ...characters]
  const seen = new Set<string>()
  const ordered = refs.filter((ref): ref is FrameReference => {
    if (!ref || seen.has(ref.abs)) return false
    seen.add(ref.abs)
    return true
  }).slice(0, 8)

  const rawPrompt = String(input.prompt || shot.positivePrompt || '').trim()
  const cleaned = stripScreenplay(rawPrompt, shot, names)
  const fallback = visualPrompt(shot, names)
  const staging = shot.direction || {}
  const staged = [staging.facing, staging.eyeline, staging.blocking, staging.interaction].some(value => String(value || '').trim())
  const stagingNote = staged ? '' : '按剧本里的人物关系安排站位、朝向、视线与互动，让人物自然处在场景中。'
  const prompt = [cleaned || fallback || shot.title || '按剧本生成该镜头画面', stagingNote, referenceHint(ordered)].filter(Boolean).join('\n')
  const negative = String(input.negative ?? shot.negativePrompt ?? '').trim()
  const seed = input.seed == null || String(input.seed) === '' ? null : Math.max(0, Math.floor(Number(input.seed)))
  if (input.target === 'last' && !canvas) {
    throw new Error('尾帧需要首帧或底图作参考；请先准备首帧，或显式传入参考图')
  }
  const prefix = `gengsucai/outline/${projectId}/${input.outlineId}-${input.target}-${Date.now()}`
  const result = await generateQwenFrame(settings, {
    prompt,
    negative,
    seed,
    width,
    height,
    refs: ordered.map(ref => ref.abs),
    prefix
  }, emit)
  const stamp = new Date()
  const file = `O${input.outlineId}-${input.target}-${stamp.getTime()}.png`
  const relPath = path.join('ai-projects', String(projectId), 'frames', file)
  const absPath = inside(lib.root, relPath)
  if (!absPath) throw new Error('生成文件路径无效')
  fs.mkdirSync(path.dirname(absPath), { recursive: true })
  fs.writeFileSync(absPath, result.image)
  const generation = {
    schema: 'gengsucai-outline-frame/v2',
    target: input.target,
    provider: 'local-qwen',
    prompt: result.prompt,
    negativePrompt: result.negative,
    effectivePrompt: result.effectivePrompt,
    seed: result.seed,
    width: result.width,
    height: result.height,
    requestedWidth: width,
    requestedHeight: height,
    roleIndividualId: input.roleIndividualId ?? null,
    view,
    canvasRel: canvas?.rel ?? null,
    continuityRel,
    references: ordered.map(ref => ({ kind: ref.kind, rel: ref.rel, castId: ref.castId, label: ref.label })),
    promptId: result.promptId,
    generatedAt: stamp.toISOString()
  }
  fs.writeFileSync(absPath + '.json', JSON.stringify(generation, null, 2))
  const next = lib.updateOutlineShot(projectId, input.outlineId, input.target === 'first' ? { firstRel: relPath } : { lastRel: relPath })
  if (!next) throw new Error('关键帧写回失败')
  return { bundle: next, relPath, generation }
}