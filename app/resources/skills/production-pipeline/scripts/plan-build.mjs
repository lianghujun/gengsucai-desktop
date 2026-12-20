import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  castMap,
  exitJson,
  normalizeResolution,
  readArgs,
  readJson,
  resolveWorkspacePath,
  writeJson
} from './lib.mjs'
import { normalizeCamera, normalizeShotState, normalizeStage, reconcileScene } from './stage.mjs'
import { normalizePromptProfile } from './video-prompt.mjs'

const args = await readArgs()
const planPath = path.resolve(args.planPath || 'production.json')
const projectCandidates = args.projectPath
  ? [path.resolve(args.projectPath)]
  : [path.resolve('tmp/project.json'), path.resolve('../tmp/project.json'), path.resolve('out/tmp/project.json')]
const projectPath = projectCandidates.find(file => fs.existsSync(file))
if (!projectPath) {
  exitJson({
    ok: false,
    error: `项目快照不存在：请先用 project_export 导出到任务工作区 out/tmp/project.json；已查找：${projectCandidates.join('、')}`
  }, 1)
}
const snapshot = readJson(projectPath)
if (!snapshot?.project) {
  exitJson({ ok: false, error: '项目快照缺少 project 字段；请重新导出项目快照。' }, 1)
}
const existing = readJson(planPath, null)
const defaults = args.defaults && typeof args.defaults === 'object' ? args.defaults : {}

const warnings = []
const existingStat = fs.existsSync(planPath) ? fs.statSync(planPath) : null
const source = resolveSource(snapshot, existing, existingStat, warnings)
const plan = buildPlan(snapshot, source.existing, defaults, warnings, { ...source.meta, legacy: source.legacy })
const result = audit(plan)
writeJson(planPath, plan)
exitJson({
  ok: true,
  path: planPath,
  stats: result.stats,
  missing: result.missing,
  warnings: [...warnings, ...result.warnings]
})

function buildPlan(project, existingPlan, fallback, warnings, source = {}) {
  const warn = message => warnings.push(String(message))
  const projectInfo = project.project || {}
  const legacy = source.legacy === true
  const oldShots = new Map()
  const oldScenes = new Map()
  const oldEpisodes = new Map()
  const oldFakeEpisodes = new Map()
  const oldFakeScenes = new Map()
  if (existingPlan) {
    for (const episode of existingPlan.episodes || []) {
      if (!legacy) {
        const episodeIdentity = identityOf(episode.episodeNodeId, episode.episodeCreatedAt)
        if (episodeIdentity) oldEpisodes.set(episodeIdentity, episode)
        else if (episode.episodeNodeId == null) oldFakeEpisodes.set(String(episode.key || ''), episode)
      }
      for (const scene of episode.scenes || []) {
        if (!legacy) {
          const sceneIdentity = identityOf(scene.sceneNodeId, scene.sceneCreatedAt)
          if (sceneIdentity) oldScenes.set(sceneIdentity, scene)
          else if (scene.sceneNodeId == null) oldFakeScenes.set(String(scene.key || ''), scene)
        }
        for (const shot of scene.shots || []) {
          if (legacy) {
            const key = shot.outlineId != null ? `id:${shot.outlineId}` : `key:${shot.key}`
            oldShots.set(key, shot)
          } else {
            const shotIdentity = identityOf(shot.outlineId, shot.outlineCreatedAt)
            if (shotIdentity) oldShots.set(shotIdentity, shot)
          }
        }
      }
    }
  }
  const oldCast = castMap(existingPlan)

  const cast = []
  const castIds = new Set()
  for (const item of project.cast || []) {
    const id = String(item.id || '')
    if (!id) continue
    castIds.add(id)
    const old = oldCast.get(id) || {}
    const voiceSpec = voiceSpecOf(old.voiceSpec) || voiceSpecOf(item.voiceSpec) || defaultVoiceSpec()
    cast.push({
      id,
      name: String(item.name || old.name || id),
      kind: item.kind === 'scene' ? 'scene' : item.kind === 'prop' ? 'prop' : 'character',
      description: item.description || old.description || '',
      appearance: old.appearance || item.description || '',
      voice: old.voice || '',
      voiceSpec,
      individualId: item.individualId ?? old.individualId ?? null
    })
  }
  for (const item of existingPlan?.cast || []) {
    if (!castIds.has(String(item.id || ''))) cast.push({ ...item, voiceSpec: voiceSpecOf(item.voiceSpec) || defaultVoiceSpec() })
  }

  const shotsById = new Map()
  for (const shot of project.shots || []) shotsById.set(Number(shot.outlineId), shot)
  const tree = outlineTree(project)

  const sceneRoles = (project.cast || []).filter(item => item.kind === 'scene')
  const characterRoles = new Map(cast.filter(item => item.kind === 'character').map(item => [String(item.id), item]))
  const propRoles = new Map(cast.filter(item => item.kind === 'prop').map(item => [String(item.id), item]))
  const usedDialogueIds = new Set()
  let previous = null
  let episodesOut = []
  let episodeIndex = 0
  for (const episodeEntry of tree) {
    const episodeNode = episodeEntry.node
    const episodeKey = `E${++episodeIndex}`
    const episodeIdentity = nodeIdentity(episodeNode)
    const oldEpisode = existingPlan
      ? (legacy ? findOldEpisode(existingPlan, episodeKey) : (episodeIdentity ? oldEpisodes.get(episodeIdentity) : oldFakeEpisodes.get(episodeKey)) || null)
      : null
    if (!episodeEntry.scenes.length) continue
    const scenesOut = []
    let sceneIndex = 0
    for (const sceneEntry of episodeEntry.scenes) {
      const sceneNode = sceneEntry.node
      const sceneKey = `${episodeKey}S${++sceneIndex}`
      const sceneIdentity = nodeIdentity(sceneNode)
      const oldScene = existingPlan
        ? (legacy ? findOldScene(existingPlan, sceneKey) : (sceneIdentity ? oldScenes.get(sceneIdentity) : oldFakeScenes.get(sceneKey)) || null)
        : null
      const shotNodes = sceneEntry.shots
      if (!shotNodes.length) continue
      const shotsOut = []
      let shotIndex = 0
      for (const shotNode of shotNodes) {
        const shotKey = `${sceneKey}K${++shotIndex}`
        const data = shotsById.get(Number(shotNode.id)) || {}
        const old = existingPlan
          ? (legacy
            ? (oldShots.get(`id:${shotNode.id}`) || oldShots.get(`key:${shotKey}`) || {})
            : oldShots.get(nodeIdentity(shotNode)) || {})
          : {}
        const direction = data.direction || {}
        const dialogue = dialogueFor(data.dialogueLines, old.dialogue, shotKey, usedDialogueIds)
        const positive = String(data.positivePrompt || '').trim()
        const previousSynced = old.video?.syncedPrompt
        const projectChanged = previousSynced === undefined
          ? !!positive && positive !== String(old.video?.prompt || '').trim()
          : positive !== String(previousSynced).trim()
        const videoPrompt = projectChanged ? positive : (String(old.video?.prompt || '').trim() || positive)
        const shotActions = Array.isArray(direction.actions) && direction.actions.length ? direction.actions : (old.actions || [])
        const freshReferences = referencesFor(dialogue, shotActions, sceneNode, sceneRoles, data.refs, characterRoles, propRoles, message => warn(`${shotKey} ${message}`))
        const validRoleIds = new Set([...characterRoles.keys(), ...propRoles.keys()])
        const references = mergeReferences(freshReferences, old.video?.references, validRoleIds, message => warn(`${shotKey} ${message}`))
        const continuity = resolveContinuity(old.continuity, previous, data, sceneNode)
        const firstExisting = data.firstAbs || (data.firstRel ? resolveWorkspacePath(data.firstRel) : '')
        const lastExisting = data.lastAbs || (data.lastRel ? resolveWorkspacePath(data.lastRel) : '')
        const shot = {
          key: shotKey,
          outlineId: Number(shotNode.id) || null,
          outlineCreatedAt: shotNode.createdAt ? String(shotNode.createdAt) : null,
          title: String(shotNode.title || data.title || old.title || ''),
          durationSec: durationOf(data.durationMs, old.durationSec),
          action: old.action || '',
          purpose: old.purpose || '',
          coverage: old.coverage || direction.shotSize || '',
          axis: old.axis || String(oldScene?.space?.axis || ''),
          startState: old.startState || '',
          endState: old.endState || '',
          reaction: old.reaction || '',
          beat: old.beat || '',
          dialogueAction: old.dialogueAction || '',
          subtext: old.subtext || '',
          axisChangeReason: old.axisChangeReason || '',
          shotSize: direction.shotSize || old.shotSize || '',
          camera: normalizeCamera(old.camera),
          cameraText: old.cameraText || direction.camera || (typeof old.camera === 'string' ? old.camera : ''),
          state: normalizeShotState(old.state),
          movement: direction.movement || old.movement || '',
          lens: old.lens || direction.lens || '',
          composition: old.composition || direction.composition || '',
          negatives: old.negatives || direction.negatives || '',
          facing: direction.facing || old.facing || '',
          eyeline: direction.eyeline || old.eyeline || '',
          blocking: direction.blocking || old.blocking || '',
          interaction: direction.interaction || old.interaction || '',
          lighting: direction.lighting || old.lighting || {},
          transition: direction.transition || old.transition || {},
          actions: shotActions,
          dialogue,
          screenplay: videoPrompt,
          video: {
            prompt: videoPrompt,
            syncedPrompt: positive,
            references
          },
          frames: {
            first: firstExisting || null,
            last: lastExisting || null
          },
          keyframes: (Array.isArray(data.keyframes) ? data.keyframes : []).map(frame => ({
            path: frame?.abs || (frame?.rel ? resolveWorkspacePath(frame.rel) : ''),
            tsMs: Number.isFinite(Number(frame?.tsMs)) ? Number(frame.tsMs) : null
          })).filter(frame => frame.path),
          continuity,
          chainFrom: old.chainFrom || null,
          entrance: old.entrance === true,
          production: old.production || null
        }
        if (shot.continuity === 'chain' && !previous) warn(`${shotKey} 是连镜但前面没有镜头；将退回新开镜头`)
        shotsOut.push(shot)
        previous = { key: shotKey, shot, sceneNode }
      }
      const scenePlan = {
        key: sceneKey,
        sceneNodeId: Number(sceneNode.id) || null,
        sceneCreatedAt: sceneNode.createdAt ? String(sceneNode.createdAt) : null,
        title: String(sceneNode.title || ''),
        sceneCastId: oldScene?.sceneCastId || sceneRoleFor(sceneNode, sceneRoles)?.id || '',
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
        directing: normalizeDirecting(oldScene?.directing),
        look: oldScene?.look || null,
        space: oldScene?.space || null,
        stage: normalizeStage(oldScene?.stage),
        wardrobe: oldScene?.wardrobe || null,
        shots: shotsOut
      }
      reconcileScene(scenePlan)
      scenesOut.push(scenePlan)
    }
    if (!scenesOut.length) continue
    episodesOut.push({
      key: episodeKey,
      episodeNodeId: Number(episodeNode.id) || null,
      episodeCreatedAt: episodeNode.createdAt ? String(episodeNode.createdAt) : null,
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
  const imageNeeds = mergeImageNeeds(existingPlan?.imageNeeds, characterRoles, propRoles, sceneRoles, message => warn(message))
  return {
    version: 1,
    source: {
      projectId: Number(projectInfo.id) || 0,
      outlineFingerprint: String(source.outlineFingerprint || ''),
      builtAt: String(source.builtAt || '')
    },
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
    promptProfile: normalizePromptProfile(projectInfo.videoPromptProfile, normalizePromptProfile(existingPlan?.promptProfile, 'generic')),
    audioMode: projectInfo.videoAudioMode === 'native' || projectInfo.videoAudioMode === 'post'
      ? projectInfo.videoAudioMode
      : (existingPlan?.audioMode === 'native' || existingPlan?.audioMode === 'post' ? existingPlan.audioMode : ''),
    style: String(existingPlan?.style || fallback.style || ''),
    script: String(projectInfo.script || existingPlan?.script || ''),
    cast,
    episodes: episodesOut,
    imageNeeds,
    audio: existingPlan?.audio || { music: '', ambient: '' },
    notes: existingPlan?.notes || []
  }
}

function normalizeDirecting(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const str = value => (typeof value === 'string' && value.trim() ? value.trim() : null)
  const hooks = raw.hooks && typeof raw.hooks === 'object' && !Array.isArray(raw.hooks) ? raw.hooks : {}
  return {
    intent: str(raw.intent),
    approach: str(raw.approach),
    rejected: str(raw.rejected),
    hooks: { image: str(hooks.image), sound: str(hooks.sound) }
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

function outlineTree(project) {
  const nodes = Array.isArray(project.nodes) ? project.nodes : []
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
  }
  if (!episodes.length) episodes.push({ id: 0, kind: 'episode', title: '第一集', sort: 0 })
  return episodes.map(episodeNode => {
    let sceneNodes = episodeNode.id ? (children.get(Number(episodeNode.id)) || []).filter(node => node.kind === 'scene') : looseScenes
    const directShots = episodeNode.id ? (children.get(Number(episodeNode.id)) || []).filter(node => node.kind === 'shot') : []
    if (!sceneNodes.length && directShots.length) sceneNodes = [{ id: 0, kind: 'scene', title: '第一场', sort: 0 }]
    return {
      node: episodeNode,
      scenes: sceneNodes.map(sceneNode => ({
        node: sceneNode,
        shots: sceneNode.id ? (children.get(Number(sceneNode.id)) || []).filter(node => node.kind === 'shot') : directShots
      }))
    }
  })
}

function identityOf(id, createdAt) {
  if (id == null || !createdAt) return ''
  return `${Number(id)}|${String(createdAt)}`
}

function nodeIdentity(node) {
  return identityOf(node?.id, node?.createdAt)
}

function fingerprintOf(nodes) {
  const rows = (Array.isArray(nodes) ? nodes : []).map(node => [
    Number(node.id) || 0,
    String(node.createdAt || ''),
    node.parentId == null ? '' : Number(node.parentId),
    String(node.kind || ''),
    Number(node.sort) || 0
  ]).sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]))
  return crypto.createHash('sha1').update(rows.map(row => row.join('|')).join('\n')).digest('hex')
}

function structureSignature(project) {
  const out = []
  let episodeIndex = 0
  for (const episode of outlineTree(project)) {
    const episodeKey = `E${++episodeIndex}`
    const scenes = []
    let sceneIndex = 0
    for (const scene of episode.scenes) {
      const sceneKey = `${episodeKey}S${++sceneIndex}`
      if (!scene.shots.length) continue
      let shotIndex = 0
      scenes.push({
        key: sceneKey,
        shots: scene.shots.map(shotNode => `${sceneKey}K${++shotIndex}:${Number(shotNode.id) || 0}`)
      })
    }
    if (scenes.length) out.push({ key: episodeKey, scenes })
  }
  return out
}

function legacyCompatible(plan, project, stat) {
  const nodes = Array.isArray(project.nodes) ? project.nodes : []
  const latest = nodes.reduce((max, node) => {
    const time = Date.parse(node?.createdAt || '')
    return Number.isFinite(time) && time > max ? time : max
  }, 0)
  if (latest && stat?.mtimeMs && latest > stat.mtimeMs + 1000) return false
  if (!flattenExisting(plan).length) return true
  const oldStructure = (plan.episodes || []).map(episode => ({
    key: String(episode.key || ''),
    scenes: (episode.scenes || []).map(scene => ({
      key: String(scene.key || ''),
      shots: (scene.shots || []).map(shot => `${String(shot.key || '')}:${Number(shot.outlineId) || 0}`)
    }))
  }))
  return JSON.stringify(oldStructure) === JSON.stringify(structureSignature(project))
}

function resolveSource(project, existing, stat, warnings) {
  const projectId = Number(project?.project?.id) || 0
  const outlineFingerprint = fingerprintOf(project?.nodes || [])
  const meta = { projectId, outlineFingerprint, builtAt: new Date().toISOString() }
  if (!existing) return { meta, existing: null, legacy: false }
  const stampedId = existing.source?.projectId
  if (stampedId != null && Number(stampedId) !== projectId) {
    warnings.push(`已有计划来自项目 ${stampedId}，与当前项目 ${projectId} 不一致，已丢弃旧计划内容`)
    return { meta, existing: null, legacy: false }
  }
  if (stampedId == null) {
    if (!legacyCompatible(existing, project, stat)) {
      warnings.push('已有计划没有来源标记，且结构与当前项目不一致或早于当前节点创建，已丢弃旧镜头与场次字段；请按新结构补齐')
      return { meta, existing: null, legacy: false }
    }
    return { meta, existing, legacy: true }
  }
  return { meta, existing, legacy: false }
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

function bySort(a, b) {
  return (Number(a.sort) || 0) - (Number(b.sort) || 0) || (Number(a.id) || 0) - (Number(b.id) || 0)
}

function durationOf(ms, fallback) {
  const seconds = Number(ms) / 1000
  if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds * 1000) / 1000
  const old = Number(fallback)
  return Number.isFinite(old) && old > 0 ? old : 3
}


function defaultVoiceSpec() {
  return null
}

function voiceSpecOf(value) {
  if (value && typeof value === 'object') {
    const pick = key => (typeof value[key] === 'string' ? value[key].trim() : '')
    const voice = { gender: pick('gender') || null, age: pick('age') || null, effect: pick('effect') || null, accent: pick('accent') || null, prompt: pick('prompt') || null }
    return Object.values(voice).some(Boolean) ? voice : null
  }
  const parts = String(value || '').split('·').map(item => item.trim()).filter(Boolean)
  if (!parts.length) return null
  return { gender: parts[0] || null, age: parts[1] || null, effect: parts.length >= 4 ? parts[3] : parts.length === 3 ? parts[2] : null, accent: null, prompt: null }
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

function referencesFor(dialogue, actions, sceneNode, sceneRoles, projectRefs, characterRoles, propRoles, warn = () => {}) {
  const refs = []
  const seen = new Set()
  const sceneRole = sceneRoleFor(sceneNode, sceneRoles)
  if (sceneRole) { refs.push({ kind: 'scene', castId: sceneRole.id }); seen.add(sceneRole.id) }
  for (const ref of projectRefs || []) {
    if (!ref || ref.kind !== 'cast' || !ref.id) continue
    const id = String(ref.id)
    if (seen.has(id)) continue
    if (characterRoles?.has(id)) { refs.push({ kind: 'cast', castId: id }); seen.add(id) }
    else if (propRoles?.has(id)) { refs.push({ kind: 'prop', castId: id }); seen.add(id) }
  }
  const castIds = new Set()
  for (const line of dialogue || []) if (line.castId) castIds.add(String(line.castId))
  for (const action of actions || []) if (action.castId) castIds.add(String(action.castId))
  for (const castId of castIds) {
    if (seen.has(castId)) continue
    seen.add(castId)
    refs.push({ kind: 'cast', castId })
  }
  if (refs.length > 20) {
    warn(`参考图共 ${refs.length} 个，超过 20 个上限，已按顺序截取前 20 个`)
    return refs.slice(0, 20)
  }
  return refs
}

function sceneRoleFor(sceneNode, sceneRoles) {
  if (!sceneNode?.id) return null
  return sceneRoles.find(item => Number(item.sceneNodeId) === Number(sceneNode.id)) || null
}

function inferContinuity(previous, data, sceneNode) {
  if (!previous) return 'cut'
  if (data?.firstAbs && previous.shot?.frames?.last && String(data.firstAbs) === String(previous.shot.frames.last)) return 'chain'
  if (!previous.sceneNode || !sceneNode || Number(previous.sceneNode.id) !== Number(sceneNode.id)) return 'cut'
  if (String(data?.axisChangeReason || '').trim()) return 'cut'
  return 'match'
}

function resolveContinuity(oldContinuity, previous, data, sceneNode) {
  if (!previous) return 'cut'
  if (previous.sceneNode && sceneNode && Number(previous.sceneNode.id) !== Number(sceneNode.id)) return 'cut'
  const kept = String(oldContinuity || '')
  if (kept === 'chain' || kept === 'match') return kept
  const inferred = inferContinuity(previous, data, sceneNode)
  if (inferred === 'match') return 'match'
  return kept || inferred
}


function mergeReferences(fresh, old, validRoleIds = null, warn = () => {}) {
  const refs = []
  const seen = new Set()
  const push = ref => {
    if (!ref || !ref.kind) return
    const id = String(ref.castId || ref.id || '')
    if (validRoleIds && (ref.kind === 'cast' || ref.kind === 'prop') && id && !validRoleIds.has(id)) return
    const key = `${ref.kind}:${id}`
    if (seen.has(key)) return
    seen.add(key)
    refs.push(ref)
  }
  const freshScene = (fresh || []).find(ref => ref.kind === 'scene')
  push(freshScene)
  for (const ref of Array.isArray(old) ? old : []) {
    if (ref.kind === 'scene') continue
    const id = String(ref.castId || ref.id || '')
    if (validRoleIds && (ref.kind === 'cast' || ref.kind === 'prop') && id && !validRoleIds.has(id)) {
      warn(`已移除失效参考（${ref.kind}:${id}），对应角色已不存在`)
      continue
    }
    push(ref)
  }
  for (const ref of fresh || []) if (ref.kind !== 'scene') push(ref)
  if (refs.length > 20) {
    warn(`合并后的参考图共 ${refs.length} 个，超过 20 个上限，已按顺序截取前 20 个`)
    return refs.slice(0, 20)
  }
  return refs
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

function mergeImageNeeds(existing, characterRoles, propRoles, sceneRoles, warn = () => {}) {
  const old = existing || {}
  const characters = new Map()
  for (const item of old.characters || []) {
    const id = String(item.castId || '')
    if (id && !characterRoles.has(id)) { warn(`imageNeeds.characters 已移除失效角色：${id}`); continue }
    characters.set(id, item)
  }
  for (const [id, role] of characterRoles) {
    if (!id) continue
    const anchor = [role.appearance, role.description, role.name].map(value => String(value || '').trim()).find(Boolean) || id
    const previous = characters.get(id)
    if (previous && Array.isArray(previous.views) && previous.views.length && (!previous.identity || previous.identity === anchor)) continue
    characters.set(id, { castId: id, identity: anchor, views: characterViews(anchor) })
  }
  const props = new Map()
  for (const item of old.props || []) {
    const id = String(item.castId || '')
    if (id && !propRoles.has(id)) { warn(`imageNeeds.props 已移除失效道具：${id}`); continue }
    props.set(id, item)
  }
  for (const [id, role] of propRoles) {
    if (!id || props.has(id)) continue
    const desc = [role.description, role.appearance, role.name].map(value => String(value || '').trim()).find(Boolean) || id
    props.set(id, { castId: id, sheetPrompt: `道具设定图：${desc}；白底，45 度俯拍 + 正视图；无文字` })
  }
  const scenes = new Map()
  const sceneRoleIds = new Set(sceneRoles.filter(role => role.sceneNodeId).map(role => String(role.id || '')).filter(Boolean))
  for (const item of old.scenes || []) {
    const id = String(item.castId || '')
    if (id && !sceneRoleIds.has(id)) { warn(`imageNeeds.scenes 已移除失效场景：${id}`); continue }
    scenes.set(id, item)
  }
  for (const role of sceneRoles) {
    const id = String(role.id || '')
    if (!id || scenes.has(id)) continue
    if (!role.sceneNodeId) continue
    scenes.set(id, { castId: id, establishingPrompt: `场景定场图：${role.description || role.name || id}；空镜无人，电影感；无文字` })
  }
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
      }
    }
  }
  stats.characters = plan.cast.filter(item => item.kind === 'character').length
  stats.props = plan.imageNeeds.props.length
  stats.scenesWithImage = plan.imageNeeds.scenes.length
  return { stats, missing, warnings }
}


