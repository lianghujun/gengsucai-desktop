import fs from 'node:fs'
import path from 'node:path'
import { exitJson, readArgs, readJson } from './lib.mjs'
import { stageTable } from './stage.mjs'

const args = await readArgs()
const planPath = path.resolve(args.planPath || 'production.json')
if (!fs.existsSync(planPath)) {
  exitJson({ ok: false, error: `制片计划不存在：${planPath}。先运行 plan-build。` }, 1)
}
const plan = readJson(planPath)

const text = value => String(value ?? '').trim()
const castItems = Array.isArray(plan.cast) ? plan.cast : []
const names = Object.fromEntries(castItems.map(item => [String(item.id || ''), String(item.name || item.id || '')]))
const characterIds = new Set(castItems.filter(item => String(item.kind || (String(item.id || '').startsWith('s') ? 'scene' : 'character')) === 'character').map(item => String(item.id || '')))
function castIdsOf(shot) {
  const ids = new Set()
  const add = value => {
    const id = String(value || '').replace(/^cast:/, '').trim()
    if (characterIds.has(id)) ids.add(id)
  }
  for (const line of Array.isArray(shot.dialogue) ? shot.dialogue : []) add(line?.castId)
  for (const action of Array.isArray(shot.actions) ? shot.actions : []) add(action?.castId)
  for (const action of Array.isArray(shot.direction?.actions) ? shot.direction.actions : []) add(action?.castId)
  for (const ref of Array.isArray(shot.video?.references) ? shot.video.references : []) if (String(ref?.kind || '') === 'cast') add(ref.castId)
  for (const key of Object.keys(shot.state?.start || {})) add(key)
  return [...ids]
}
const stageTables = stageTable(plan, names)
const stageGaps = new Map()
for (const sceneTable of stageTables) {
  for (const row of sceneTable.rows) stageGaps.set(String(row.key), Array.isArray(row.gaps) ? row.gaps : [])
}
const story = plan.story && typeof plan.story === 'object' ? plan.story : {}
const protagonist = story.protagonist && typeof story.protagonist === 'object' ? story.protagonist : {}
const storyMissing = [
  ...['profile', 'premise', 'logline', 'controllingIdea', 'audiencePayoff', 'endingCondition'].filter(field => !text(story[field])),
  ...['castId', 'want', 'need', 'flaw', 'stakes', 'dilemma'].filter(field => !text(protagonist[field])).map(field => `protagonist.${field}`)
].map(field => field.startsWith('protagonist.') ? field : `story.${field}`)

const episodes = []
const scenes = []
const shots = []
const shotMissing = []
let previousSceneKey = ''
let previousAxis = ''
for (const episode of plan.episodes || []) {
  const episodeMissing = ['goal', 'hook', 'conflict', 'turn', 'climax', 'endingHook', 'handoffState'].filter(field => !text(episode[field]))
  episodes.push({ key: String(episode.key || ''), missing: episodeMissing })
  for (const scene of episode.scenes || []) {
    const sceneKey = String(scene.key || '')
    const sceneMissing = ['purpose', 'valueIn', 'valueOut', 'turn', 'entry', 'exit', 'tone', 'tempo'].filter(field => !text(scene[field]))
    if (text(scene.valueIn) && text(scene.valueIn) === text(scene.valueOut)) sceneMissing.push('valueIn=valueOut')
    if (!scene.look) sceneMissing.push('look')
    if (!scene.space) sceneMissing.push('space')
    if (!scene.wardrobe) sceneMissing.push('wardrobe')
    scenes.push({ key: sceneKey, title: String(scene.title || ''), castId: String(scene.sceneCastId || ''), tone: text(scene.tone).slice(0, 24), tempo: String(scene.tempo || ''), stage: !!scene.stage, shots: (scene.shots || []).length, missing: sceneMissing })
    previousAxis = ''
    for (const shot of scene.shots || []) {
      const shotKey = String(shot.key || '')
      const fiveGateMissing = ['purpose', 'coverage', 'axis', 'startState', 'endState'].filter(field => !text(shot[field]))
      if (text(shot.startState) && text(shot.startState) === text(shot.endState)) fiveGateMissing.push('startState=endState')
      const dialogue = Array.isArray(shot.dialogue) ? shot.dialogue : []
      if (dialogue.length && !text(shot.dialogueAction)) fiveGateMissing.push('dialogueAction')
      if (dialogue.length && dialogue.every(line => line.startMs == null)) fiveGateMissing.push('startMs')
      const shotCastIds = castIdsOf(shot)
      const needsSpace = shotCastIds.length >= 2 || (dialogue.length > 0 && shotCastIds.length > 0)
      if (needsSpace && !text(shot.blocking)) fiveGateMissing.push('blocking')
      if (needsSpace && !text(shot.eyeline)) fiveGateMissing.push('eyeline')
      const axis = text(shot.axis)
      if (axis && previousAxis && axis !== previousAxis && !text(shot.axisChangeReason)) fiveGateMissing.push('axisChangeReason')
      if (axis) previousAxis = axis
      shots.push({
        key: shotKey,
        sceneKey,
        title: String(shot.title || ''),
        screenplay: text(shot.screenplay).slice(0, 80),
        durationSec: Number(shot.durationSec) || 0,
        continuity: String(shot.continuity || 'cut'),
        frames: shot.frames && typeof shot.frames === 'object' ? { first: shot.frames.first || null, last: shot.frames.last || null } : null,
        people: shotCastIds,
        dialogue: dialogue.length,
        videoPrompt: !!text(shot.video?.prompt),
        production: shot.production && typeof shot.production === 'object'
          ? { cost: shot.production.cost || null, flags: Array.isArray(shot.production.flags) ? shot.production.flags : [] }
          : null,
        stageGaps: stageGaps.get(shotKey) || [],
        missing: fiveGateMissing
      })
      if (fiveGateMissing.length) shotMissing.push(`${shotKey}: ${fiveGateMissing.join('、')}`)
    }
  }
}

const hasVoiceSpec = value => !!value && typeof value === 'object' && ['gender', 'age', 'effect', 'accent', 'prompt'].some(key => String(value[key] || '').trim())
const cast = (Array.isArray(plan.cast) ? plan.cast : []).map(item => ({
  id: String(item.id || ''),
  kind: String(item.kind || (String(item.id || '').startsWith('s') ? 'scene' : 'character')),
  name: String(item.name || ''),
  appearance: !!String(item.appearance || '').trim(),
  voice: !!String(item.voice || '').trim(),
  voiceSpec: hasVoiceSpec(item.voiceSpec)
}))

const imageNeeds = ['characters', 'props', 'scenes'].flatMap(group =>
  (plan.imageNeeds?.[group] || []).map(item => ({
    group,
    castId: String(item.castId || ''),
    views: Array.isArray(item.views) ? item.views.map(view => String(view.view || '')) : [],
    prompt: Array.isArray(item.views) && item.views.length
      ? item.views.every(view => String(view.prompt || '').trim())
      : !!String(item.sheetPrompt || item.establishingPrompt || '').trim()
  }))
)

const missing = {
  story: storyMissing,
  episodes: episodes.filter(item => item.missing.length),
  scenes: scenes.filter(item => item.missing.length).map(item => ({ key: item.key, fields: item.missing })),
  fiveGates: shotMissing,
  castAppearance: cast.filter(item => item.kind === 'character' && !item.appearance).map(item => item.id),
  castVoice: cast.filter(item => item.kind === 'character' && !item.voice && !item.voiceSpec).map(item => item.id),
  imagePrompts: imageNeeds.filter(item => !item.prompt).map(item => `${item.group}.${item.castId}`),
  videoPrompts: shots.filter(item => !item.videoPrompt).map(item => item.key)
}

exitJson({
  ok: true,
  path: planPath,
  aspectRatio: plan.aspectRatio || null,
  resolution: plan.resolution || null,
  targetDurationSec: Number(plan.targetDurationSec) || null,
  stats: { cast: cast.length, scenes: scenes.length, shots: shots.length, dialogue: shots.reduce((sum, item) => sum + item.dialogue, 0), stageScenes: stageTables.length },
  missing,
  stageTable: stageTables,
  cast,
  imageNeeds,
  episodes,
  scenes,
  shots
})