import fs from 'node:fs'
import path from 'node:path'
import { exitJson, flattenShots, readArgs, readJson, updateRunState } from './lib.mjs'

const args = await readArgs()
const planPath = path.resolve(args.planPath || 'production.json')
let plan = args.plan
if (!plan) {
  if (!fs.existsSync(planPath)) exitJson({ ok: false, error: `制片计划不存在：${planPath}` }, 1)
  plan = readJson(planPath)
}

const errors = []
const warnings = []
const stats = { episodes: 0, scenes: 0, shots: 0, dialogue: 0, closeShots: 0, axisChanges: 0 }
const cast = new Map((plan.cast || []).map(item => [String(item.id || ''), item]))
const profiles = ['短剧', '漫剧', '影视', '广告电商']

checkStory()
checkEpisodes()
checkScenes()
checkShots()

const score = Math.max(0, 100 - errors.length * 10 - Math.min(30, warnings.length * 2))
if (args.writeState !== false && errors.length === 0) updateRunState({ stage: 'story-linted', ['lint:last']: 'story-lint' })
exitJson({
  ok: errors.length === 0,
  errors,
  warnings,
  score,
  stats,
  gate: errors.length ? 'blocked' : warnings.length ? 'attention' : 'ready'
}, errors.length ? 1 : 0)

function checkStory() {
  const story = plan.story
  if (!story || typeof story !== 'object') { errors.push('缺少 story 故事核'); return }
  if (!profiles.includes(String(story.profile || ''))) errors.push(`story.profile 必须是：${profiles.join(' / ')}`)
  for (const field of ['premise', 'logline', 'controllingIdea', 'audiencePayoff', 'endingCondition']) {
    if (!text(story[field])) errors.push(`故事核缺少 ${field}`)
  }
  const protagonist = story.protagonist || {}
  const role = cast.get(String(protagonist.castId || ''))
  if (!role) errors.push('故事核 protagonist.castId 未指向当前角色')
  else if (role.kind === 'scene') errors.push('故事核主角不能是场景角色')
  for (const field of ['want', 'need', 'flaw', 'stakes', 'dilemma']) {
    if (!text(protagonist[field])) errors.push(`主角缺少 ${field}`)
  }
}

function checkEpisodes() {
  const episodes = Array.isArray(plan.episodes) ? plan.episodes : []
  if (!episodes.length) { errors.push('没有集'); return }
  const hooks = new Map()
  let setupCount = 0
  for (const episode of episodes) {
    stats.episodes += 1
    const key = String(episode.key || '集')
    for (const field of ['goal', 'hook', 'conflict', 'turn', 'climax', 'endingHook', 'handoffState']) {
      if (!text(episode[field])) errors.push(`${key} 缺少 ${field}`)
    }
    const hook = text(episode.hook)
    if (hook) {
      if (hooks.has(hook)) warnings.push(`${key} 与 ${hooks.get(hook)} 使用同一开场钩子，检查是否机械重复`)
      else hooks.set(hook, key)
    }
    const payoffs = Array.isArray(episode.setupPayoff) ? episode.setupPayoff : []
    setupCount += payoffs.length
    for (const item of payoffs) {
      if (!text(item)) warnings.push(`${key} 的 setupPayoff 有空项`)
    }
    if (!Array.isArray(episode.scenes) || !episode.scenes.length) errors.push(`${key} 没有场次`)
  }
  if (episodes.length > 1 && setupCount === 0) warnings.push('多集项目没有任何 setupPayoff，伏笔埋收无法核对')
}

function checkScenes() {
  const episodes = Array.isArray(plan.episodes) ? plan.episodes : []
  for (const episode of episodes) {
    for (const scene of episode.scenes || []) {
      stats.scenes += 1
      const key = String(scene.key || '场')
      for (const field of ['purpose', 'valueIn', 'valueOut', 'turn', 'entry', 'exit']) {
        if (!text(scene[field])) errors.push(`${key} 缺少 ${field}`)
      }
      if (text(scene.valueIn) && text(scene.valueIn) === text(scene.valueOut)) {
        errors.push(`${key} 的 valueIn 与 valueOut 相同；没有价值翻转的场次应合并或删除`)
      }
      if (!Array.isArray(scene.shots) || !scene.shots.length) errors.push(`${key} 没有镜头`)
    }
  }
}

function checkShots() {
  const axes = new Map()
  for (const { scene, shot } of flattenShots(plan)) {
    stats.shots += 1
    const key = String(shot.key || '镜')
    for (const field of ['purpose', 'coverage', 'axis', 'startState', 'endState']) {
      if (!text(shot[field])) errors.push(`${key} 缺少 ${field}`)
    }
    if (text(shot.startState) && text(shot.startState) === text(shot.endState)) {
      warnings.push(`${key} 的 startState 与 endState 相同；镜头可能没有状态变化`)
    }
    const coverage = text(shot.coverage)
    if (coverage && /近景|特写|反应/.test(coverage)) stats.closeShots += 1
    if (Array.isArray(shot.dialogue) && shot.dialogue.length) {
      stats.dialogue += shot.dialogue.length
      if (!text(shot.dialogueAction)) warnings.push(`${key} 有台词但缺少 dialogueAction`)
    }
    const axis = text(shot.axis)
    if (axis) {
      const sceneKey = String(scene.key || '')
      const lastAxis = axes.get(sceneKey)
      if (lastAxis && lastAxis !== axis) {
        stats.axisChanges += 1
        if (!text(shot.axisChangeReason)) warnings.push(`${key} 在 ${sceneKey} 内从「${lastAxis}」换到「${axis}」，缺少 axisChangeReason`)
      }
      axes.set(sceneKey, axis)
    }
  }
  if (stats.shots && stats.closeShots / stats.shots < 0.25) {
    warnings.push(`近景/特写镜头只占 ${(stats.closeShots / stats.shots * 100).toFixed(0)}%，检查是否缺少表演落点`)
  }
}

function text(value) {
  return String(value ?? '').trim()
}