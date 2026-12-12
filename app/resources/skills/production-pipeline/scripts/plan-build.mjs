import fs from 'node:fs'
import path from 'node:path'
import {
  castMap,
  exitJson,
  normalizeResolution,
  readArgs,
  readJson,
  stripDialogueLines,
  visualPromptFromDirection,
  writeJson
} from './lib.mjs'

const args = await readArgs()
const planPath = path.resolve(args.planPath || 'production.json')
const projectCandidates = args.projectPath
  ? [path.resolve(args.projectPath)]
  : [path.resolve('../tmp/project.json'), path.resolve('tmp/project.json'), path.resolve('out/tmp/project.json')]
const projectPath = projectCandidates.find(file => fs.existsSync(file))
if (!projectPath) {
  exitJson({
    ok: false,
    error: `项目快照不存在：任务工作区的 tmp/project.json 还没有生成，请先把项目快照导出到任务工作区的 tmp/project.json；已查找：${projectCandidates.join('、')}`
  }, 1)
}
const snapshot = readJson(projectPath)
if (!snapshot?.project) {
  exitJson({ ok: false, error: '项目快照缺少 project 字段；请重新导出项目快照。' }, 1)
}
const existing = readJson(planPath, null)
const defaults = args.defaults && typeof args.defaults === 'object' ? args.defaults : {}

const warnings = []
const plan = buildPlan(snapshot, existing, defaults, warnings)
const result = audit(plan)
writeJson(planPath, plan)
exitJson({
  ok: true,
  path: planPath,
  stats: result.stats,
  missing: result.missing,
  warnings: [...warnings, ...result.warnings]
})

function buildPlan(project, existingPlan, fallback, warn) {
  const projectInfo = project.project || {}
  const oldShots = new Map()
  for (const shot of flattenExisting(existingPlan)) {
    const key = shot.outlineId != null ? `id:${shot.outlineId}` : `key:${shot.key}`
    oldShots.set(key, shot)
  }
  const oldCast = castMap(existingPlan)
  const bindings = new Map()
  for (const binding of project.voiceBindings || []) bindings.set(String(binding.castId || ''), binding)

  const cast = []
  const castIds = new Set()
  for (const item of project.cast || []) {
    const id = String(item.id || '')
    if (!id) continue
    castIds.add(id)
    const old = oldCast.get(id) || {}
    cast.push({
      id,
      name: String(item.name || old.name || id),
      kind: item.kind === 'scene' ? 'scene' : 'character',
      description: item.description || old.description || '',
      appearance: old.appearance || item.description || '',
      voice: old.voice || '',
      voiceSpec: old.voiceSpec || item.voiceSpec || voiceSpecFor(bindings.get(id), item.name || id),
      individualId: item.individualId ?? old.individualId ?? null
    })
  }
  for (const item of existingPlan?.cast || []) {
    if (!castIds.has(String(item.id || ''))) cast.push(item)
  }

  const nodes = Array.isArray(project.nodes) ? project.nodes : []
  const shotsById = new Map()
  for (const shot of project.shots || []) shotsById.set(Number(shot.outlineId), shot)
  const children = new Map()
  for (const node of nodes) {
    const parent = node.parentId == null ? 0 : Number(node.parentId)
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent).push(node)
  }
  for (const list of children.values()) list.sort(bySort)
  const episodes = children.get(0)?.filter(node => node.kind === 'episode') || []
  const looseScenes = children.get(0)?.filter(node => node.kind === 'scene') || []
  if (!episodes.length && looseScenes.length) {
    episodes.push({ id: 0, kind: 'episode', title: '第一集', sort: 0 })
    children.set(0, [episodes[0], ...looseScenes])
  }
  if (!episodes.length) episodes.push({ id: 0, kind: 'episode', title: '第一集', sort: 0 })

  const sceneRoles = (project.cast || []).filter(item => item.kind === 'scene')
  const characterRoles = new Map((project.cast || []).filter(item => item.kind !== 'scene').map(item => [String(item.id), item]))
  const usedDialogueIds = new Set()
  let previous = null
  let episodesOut = []
  let episodeIndex = 0
  for (const episodeNode of episodes) {
    const episodeKey = `E${++episodeIndex}`
    const oldEpisode = findOldEpisode(existingPlan, episodeKey)
    let sceneNodes = episodeNode.id ? (children.get(Number(episodeNode.id)) || []).filter(node => node.kind === 'scene') : looseScenes
    const directShots = episodeNode.id ? (children.get(Number(episodeNode.id)) || []).filter(node => node.kind === 'shot') : []
    if (!sceneNodes.length && directShots.length) sceneNodes = [{ id: 0, kind: 'scene', title: '第一场', sort: 0 }]
    if (!sceneNodes.length) continue
    const scenesOut = []
    let sceneIndex = 0
    for (const sceneNode of sceneNodes) {
      const sceneKey = `${episodeKey}S${++sceneIndex}`
      const oldScene = findOldScene(existingPlan, sceneKey)
      const shotNodes = sceneNode.id ? (children.get(Number(sceneNode.id)) || []).filter(node => node.kind === 'shot') : directShots
      if (!shotNodes.length) continue
      const shotsOut = []
      let shotIndex = 0
      for (const shotNode of shotNodes) {
        const shotKey = `${sceneKey}K${++shotIndex}`
        const data = shotsById.get(Number(shotNode.id)) || {}
        const old = oldShots.get(`id:${shotNode.id}`) || oldShots.get(`key:${shotKey}`) || {}
        const direction = data.direction || {}
        const names = Object.fromEntries((project.cast || []).map(item => [String(item.id), String(item.name || item.id)]))
        const dialogue = dialogueFor(data.dialogueLines, old.dialogue, shotKey, usedDialogueIds)
        const visual = visualPromptFromDirection(direction, names)
        const grammar = [
          old.purpose ? `镜头目的：${old.purpose}` : '',
          old.coverage ? `景别/职能：${old.coverage}` : '',
          old.axis ? `轴线：${old.axis}` : '',
          old.startState ? `起手：${old.startState}` : '',
          old.endState ? `落点：${old.endState}` : '',
          old.reaction ? `反应：${old.reaction}` : ''
        ].filter(Boolean).join('；')
        const positive = String(data.positivePrompt || '')
        const sceneTone = sceneToneLine(oldScene)
        const videoPrompt = old.video?.prompt || [sceneTone, grammar, visual].filter(Boolean).join('\n') || stripDialogueLines(positive, dialogue, names)
        const shot = {
          key: shotKey,
          outlineId: Number(shotNode.id) || null,
          title: String(shotNode.title || data.title || old.title || ''),
          durationSec: durationOf(data.durationMs, old.durationSec),
          action: old.action || '',
          purpose: old.purpose || '',
          coverage: old.coverage || direction.shotSize || '',
          axis: old.axis || '',
          startState: old.startState || '',
          endState: old.endState || '',
          reaction: old.reaction || '',
          beat: old.beat || '',
          dialogueAction: old.dialogueAction || '',
          subtext: old.subtext || '',
          axisChangeReason: old.axisChangeReason || '',
          shotSize: direction.shotSize || old.shotSize || '',
          camera: direction.camera || old.camera || '',
          movement: direction.movement || old.movement || '',
          facing: direction.facing || old.facing || '',
          eyeline: direction.eyeline || old.eyeline || '',
          blocking: direction.blocking || old.blocking || '',
          interaction: direction.interaction || old.interaction || '',
          lighting: direction.lighting || old.lighting || {},
          transition: direction.transition || old.transition || {},
          actions: Array.isArray(direction.actions) && direction.actions.length ? direction.actions : (old.actions || []),
          dialogue,
          screenplay: positive || old.screenplay || '',
          video: {
            prompt: videoPrompt,
            references: old.video?.references?.length ? old.video.references : referencesFor(dialogue, direction.actions, sceneNode, sceneRoles)
          },
          firstFrame: data.firstRel ? { ...(isPlainObject(old.firstFrame) ? old.firstFrame : {}), existing: data.firstRel } : (old.firstFrame || null),
          lastFrame: data.lastRel ? { ...(isPlainObject(old.lastFrame) ? old.lastFrame : {}), existing: data.lastRel } : (old.lastFrame || null),
          continuity: old.continuity || inferContinuity(previous, data, sceneNode),
          chainFrom: old.chainFrom || null,
          entrance: old.entrance === true,
          production: old.production || null
        }
        if (shot.firstFrame?.people && Array.isArray(shot.firstFrame.people) && shot.firstFrame.people.length > 3) {
          warn(`${shotKey} 首帧人物 ${shot.firstFrame.people.length} 人，超过单图人物建议上限 3 人；请拆镜`)
        }
        if (shot.continuity === 'chain' && !previous) warn(`${shotKey} 是连镜但前面没有镜头；将退回独立首帧`)
        shotsOut.push(shot)
        previous = { key: shotKey, shot, sceneNode }
      }
      scenesOut.push({
        key: sceneKey,
        title: String(sceneNode.title || ''),
        sceneCastId: oldSceneCast(existingPlan, sceneKey) || sceneRoleFor(sceneNode, sceneRoles)?.id || '',
        synopsis: String(sceneNode.synopsis || ''),
        purpose: oldScene?.purpose || '',
        valueIn: oldScene?.valueIn || '',
        valueOut: oldScene?.valueOut || '',
        turn: oldScene?.turn || '',
        entry: oldScene?.entry || '',
        exit: oldScene?.exit || '',
        tone: oldScene?.tone || '',
        tempo: oldScene?.tempo || '',
        targetDurationSec: Number(oldScene?.targetDurationSec) || 0,
        look: oldScene?.look || null,
        space: oldScene?.space || null,
        wardrobe: oldScene?.wardrobe || null,
        shots: shotsOut
      })
    }
    if (!scenesOut.length) continue
    episodesOut.push({
      key: episodeKey,
      title: String(episodeNode.title || ''),
      synopsis: String(episodeNode.synopsis || ''),
      goal: oldEpisode?.goal || '',
      hook: oldEpisode?.hook || '',
      conflict: oldEpisode?.conflict || '',
      turn: oldEpisode?.turn || '',
      climax: oldEpisode?.climax || '',
      endingHook: oldEpisode?.endingHook || '',
      handoffState: oldEpisode?.handoffState || '',
      setupPayoff: Array.isArray(oldEpisode?.setupPayoff) ? oldEpisode.setupPayoff : [],
      scenes: scenesOut
    })
  }

  if (!episodesOut.length) {
    if (Array.isArray(existingPlan?.episodes) && existingPlan.episodes.length) {
      warn('项目还没有场/镜结构；已保留 production.json 里的现有镜头。请尽快把集、场、镜结构写回项目。')
      episodesOut = existingPlan.episodes
    } else {
      warn('项目里没有可用的场/镜结构；请先在项目里建好集、场、镜')
    }
  }
  const imageNeeds = mergeImageNeeds(existingPlan?.imageNeeds, project, sceneNodesAll(episodesOut), sceneRoles, characterRoles)
  return {
    version: 1,
    title: String(projectInfo.name || existingPlan?.title || '未命名项目'),
    premise: String(existingPlan?.premise || ''),
    platform: 'generic',
    projectType: String(projectInfo.projectType || existingPlan?.projectType || fallback.projectType || ''),
    story: storyFor(projectInfo, existingPlan),
    continuity: existingPlan?.continuity || { characters: [], props: [], locations: [] },
    aspectRatio: String(projectInfo.aspectRatio || existingPlan?.aspectRatio || fallback.aspectRatio || '16:9'),
    resolution: normalizeResolution(projectInfo.resolution || existingPlan?.resolution || fallback.resolution),
    targetDurationSec: Number(existingPlan?.targetDurationSec || fallback.targetDurationSec || 0),
    language: String(existingPlan?.language || fallback.language || 'zh'),
    style: String(existingPlan?.style || fallback.style || ''),
    script: String(projectInfo.script || existingPlan?.script || ''),
    cast,
    episodes: episodesOut,
    imageNeeds,
    audio: existingPlan?.audio || { music: '', ambient: '' },
    notes: existingPlan?.notes || []
  }
}

function findOldEpisode(plan, key) {
  return (plan?.episodes || []).find(item => String(item.key) === String(key)) || {}
}

function findOldScene(plan, key) {
  for (const episode of plan?.episodes || []) {
    const scene = (episode.scenes || []).find(item => String(item.key) === String(key))
    if (scene) return scene
  }
  return null
}

function profileFor(projectType) {
  const key = String(projectType || '')
  if (key === 'animation') return '漫剧'
  if (key === 'film') return '影视'
  if (key === 'advertising' || key === 'graphic' || key === 'ecommerce') return '广告电商'
  return '短剧'
}

function storyFor(projectInfo, existingPlan) {
  const old = existingPlan?.story || {}
  const protagonist = old.protagonist || {}
  return {
    version: old.version || 1,
    profile: old.profile || profileFor(projectInfo.projectType || existingPlan?.projectType),
    premise: old.premise || '',
    logline: old.logline || '',
    controllingIdea: old.controllingIdea || '',
    protagonist: {
      castId: protagonist.castId || '',
      want: protagonist.want || '',
      need: protagonist.need || '',
      flaw: protagonist.flaw || '',
      stakes: protagonist.stakes || '',
      dilemma: protagonist.dilemma || ''
    },
    audiencePayoff: old.audiencePayoff || '',
    endingCondition: old.endingCondition || ''
  }
}

function flattenExisting(plan) {
  const out = []
  for (const episode of plan?.episodes || []) {
    for (const scene of episode.scenes || []) {
      for (const shot of scene.shots || []) out.push(shot)
    }
  }
  return out
}

function sceneNodesAll(episodes) {
  const keys = new Set()
  for (const episode of episodes) for (const scene of episode.scenes) keys.add(scene.key)
  return keys
}

function bySort(a, b) {
  return (Number(a.sort) || 0) - (Number(b.sort) || 0) || (Number(a.id) || 0) - (Number(b.id) || 0)
}

function durationOf(ms, fallback) {
  const seconds = Number(ms) / 1000
  if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds * 1000) / 1000
  const old = Number(fallback)
  return Number.isFinite(old) && old > 0 ? old : 3
}

function sceneToneLine(scene) {
  if (!scene) return ''
  const look = scene.look && typeof scene.look === 'object' ? scene.look : {}
  const tempo = { fast: '快', medium: '中', slow: '慢' }[String(scene.tempo || '')] || ''
  return [
    scene.tone ? `场次氛围：${scene.tone}` : '',
    tempo ? `节奏：${tempo}` : '',
    look.palette ? `色彩：${look.palette}` : '',
    look.keyLight ? `主光：${look.keyLight}` : '',
    look.camera ? `镜头能量：${look.camera}` : ''
  ].filter(Boolean).join('；')
}

function voiceSpecFor(binding, name) {
  const gender = binding?.gender || '未定'
  const age = binding?.ageRange || '未定'
  const who = name || binding?.profileName || '未定'
  const effect = binding?.effectNote || '原声'
  return `${gender} · ${age} · ${who} · ${effect}`
}

function dialogueFor(lines, oldLines, shotKey, used) {
  const source = Array.isArray(lines) && lines.length ? lines : (Array.isArray(oldLines) ? oldLines : [])
  const oldById = new Map((oldLines || []).map(line => [String(line.id || ''), line]))
  const oldByText = new Map((oldLines || []).map(line => [String(line.text || ''), line]))
  const out = []
  source.forEach((line, index) => {
    const text = String(line.text || '')
    const old = oldById.get(String(line.id || '')) || oldByText.get(text) || {}
    let id = String(line.id || old.id || '').trim()
    if (!id || used.has(id)) id = `${shotKey}-${index + 1}`
    while (used.has(id)) id = `${id}-2`
    used.add(id)
    out.push({
      id,
      castId: String(line.castId || old.castId || ''),
      speaker: String(line.speaker || old.speaker || ''),
      text,
      emotion: line.emotion ?? old.emotion ?? null,
      instruct: line.instruct ?? old.instruct ?? null,
      startMs: line.startMs ?? old.startMs ?? null,
      overlap: line.overlap ?? old.overlap ?? false
    })
  })
  return out
}

function referencesFor(dialogue, actions, sceneNode, sceneRoles) {
  const refs = []
  const seen = new Set()
  const sceneRole = sceneRoleFor(sceneNode, sceneRoles)
  if (sceneRole) { refs.push({ kind: 'scene', castId: sceneRole.id }); seen.add(sceneRole.id) }
  const castIds = new Set()
  for (const line of dialogue || []) if (line.castId) castIds.add(String(line.castId))
  for (const action of actions || []) if (action.castId) castIds.add(String(action.castId))
  for (const castId of castIds) {
    if (seen.has(castId)) continue
    seen.add(castId)
    refs.push({ kind: 'cast', castId })
  }
  return refs.length > 20 ? refs.slice(0, 20) : refs
}

function sceneRoleFor(sceneNode, sceneRoles) {
  if (!sceneNode?.id) return null
  return sceneRoles.find(item => Number(item.sceneNodeId) === Number(sceneNode.id)) || null
}

function oldSceneCast(plan, sceneKey) {
  for (const episode of plan?.episodes || []) {
    for (const scene of episode.scenes || []) {
      if (String(scene.key) === String(sceneKey) && scene.sceneCastId) return String(scene.sceneCastId)
    }
  }
  return null
}

function inferContinuity(previous, data, sceneNode) {
  if (!previous) return 'cut'
  if (data?.firstRel && previous.shot?.lastFrame?.existing && String(data.firstRel) === String(previous.shot.lastFrame.existing)) return 'chain'
  if (previous.sceneNode && sceneNode && Number(previous.sceneNode.id) !== Number(sceneNode.id)) return 'cut'
  return 'cut'
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function characterViews(anchor) {
  const prompts = {
    head: `面部特写参考：${anchor}；正脸平视镜头，中性表情，头肩构图，纯灰背景，冷白柔光；无文字，无水印`,
    front: `正面全身参考：${anchor}；同一人物，自然站姿，双臂自然下垂，中性表情，纯灰背景，冷白棚拍光；正面朝向镜头；无文字，无水印`,
    side: `侧面全身参考：${anchor}；同一人物，自然站姿，纯灰背景，冷白棚拍光；正侧面朝向画面一侧；无文字，无水印`,
    back: `背面全身参考：${anchor}；同一人物，自然站姿，纯灰背景，冷白棚拍光；正背面朝向镜头；无文字，无水印`
  }
  return [
    { view: 'head', aspect: '4:5', dependsOn: null },
    { view: 'front', aspect: '9:16', dependsOn: 'head' },
    { view: 'side', aspect: '9:16', dependsOn: 'front' },
    { view: 'back', aspect: '9:16', dependsOn: 'front' }
  ].map(item => ({ ...item, prompt: prompts[item.view] }))
}

function mergeImageNeeds(existing, project, sceneKeys, sceneRoles, characterRoles) {
  const old = existing || {}
  const characters = new Map()
  for (const item of old.characters || []) characters.set(String(item.castId || ''), item)
  for (const [id, role] of characterRoles) {
    if (!id) continue
    const previous = characters.get(id)
    if (Array.isArray(previous?.views) && previous.views.length) continue
    const anchor = [role.name, role.description].filter(Boolean).join('，') || id
    characters.set(id, { castId: id, identity: anchor, views: characterViews(anchor) })
  }
  const scenes = new Map()
  for (const item of old.scenes || []) scenes.set(String(item.castId || ''), item)
  for (const role of sceneRoles) {
    const id = String(role.id || '')
    if (!id || scenes.has(id)) continue
    if (!role.sceneNodeId) continue
    scenes.set(id, { castId: id, establishingPrompt: `场景定场图：${role.description || role.name || id}；空镜无人，电影感；无文字` })
  }
  const props = new Map()
  for (const item of old.props || []) props.set(String(item.castId || ''), item)
  return {
    characters: [...characters.values()],
    props: [...props.values()],
    scenes: [...scenes.values()]
  }
}

function audit(plan) {
  const stats = { episodes: plan.episodes.length, scenes: 0, shots: 0, lines: 0, characters: 0, scenesWithImage: 0, props: 0 }
  const missing = []
  const warnings = []
  for (const episode of plan.episodes) {
    stats.scenes += episode.scenes.length
    for (const scene of episode.scenes) {
      for (const shot of scene.shots) {
        stats.shots += 1
        stats.lines += (shot.dialogue || []).length
        if (!String(shot.video?.prompt || '').trim()) missing.push(`${shot.key}:video.prompt`)
        if (!shot.firstFrame && shot.continuity !== 'chain') missing.push(`${shot.key}:firstFrame`)
      }
    }
  }
  stats.characters = plan.imageNeeds.characters.length
  stats.props = plan.imageNeeds.props.length
  stats.scenesWithImage = plan.imageNeeds.scenes.length
  return { stats, missing, warnings }
}