import fs from 'node:fs'
import path from 'node:path'
import { exitJson, readArgs, readJson } from './lib.mjs'
import { scriptAuditGate } from './gates.mjs'

const args = await readArgs()
const planPath = path.resolve(args.planPath || 'production.json')
const plan = args.plan || readJson(planPath)
if (!plan) exitJson({ ok: false, error: `制片计划不存在：${planPath}` }, 1)
const statePath = path.resolve(args.statePath || 'run-state.json')
const state = readJson(statePath, { done: {} })
const assets = args.assets && typeof args.assets === 'object' ? args.assets : {}
const errors = []
const warnings = []
const gates = {}
const missing = []

for (const group of ['characters', 'props', 'scenes']) {
  const items = plan.imageNeeds?.[group] || []
  const map = assets[group] && typeof assets[group] === 'object' ? assets[group] : {}
  const absent = []
  for (const need of items) {
    const castId = String(need.castId || '')
    if (!castId) continue
    if (group === 'characters') {
      const missingViews = missingCharacterViews(map[castId])
      for (const view of missingViews) missing.push(`images.characters.${castId}.${view}`)
      if (missingViews.length) absent.push(`${castId}（缺 ${missingViews.join('、')}）`)
    } else if (!map[castId]) {
      absent.push(castId)
      missing.push(`images.${group}.${castId}`)
    }
  }
  if (absent.length) warnings.push(`${group} 还没有完整参考图：${absent.join('、')}`)
  gates[group] = absent.length ? 'blocked' : 'ready'
}

const frames = assets.frames && typeof assets.frames === 'object' ? assets.frames : {}
const videos = assets.videos && typeof assets.videos === 'object' ? assets.videos : {}
const missingFrames = []
for (const episode of plan.episodes || []) {
  for (const scene of episode.scenes || []) {
    for (const shot of scene.shots || []) {
      const key = String(shot.key || '')
      if (!videos[key]) continue
      const first = frames[key]?.first || shot.frames?.first
      const last = frames[key]?.last || shot.frames?.last
      if (!first || !last) missingFrames.push(key)
    }
  }
}
if (missingFrames.length) warnings.push(`视频已出但首尾帧未自动截取（检查 FFmpeg 或重新登记结果）：${missingFrames.join('、')}`)
gates.frames = missingFrames.length ? 'blocked' : Object.keys(videos).length ? 'ready' : 'pending'

const missingVideos = []
for (const episode of plan.episodes || []) {
  for (const scene of episode.scenes || []) {
    for (const shot of scene.shots || []) {
      const key = String(shot.key || '')
      if (!videos[key]) missingVideos.push(key)
    }
  }
}
if (missingVideos.length) warnings.push(`缺少镜头视频：${missingVideos.join('、')}`)
gates.videos = missingVideos.length ? 'blocked' : 'ready'

const audioMode = args.audioMode === 'native' ? 'native' : 'post'
const audio = assets.audio && typeof assets.audio === 'object' ? assets.audio : {}
const audioMissing = []
if (audioMode === 'native') {
  gates.audio = 'ready'
} else {
  for (const episode of plan.episodes || []) {
    for (const scene of episode.scenes || []) {
      for (const shot of scene.shots || []) {
        const key = String(shot.key || '')
        if (Array.isArray(shot.dialogue) && shot.dialogue.length && !audio[key]) audioMissing.push(key)
      }
    }
  }
  if (audioMissing.length) warnings.push(`缺少合并台词轨：${audioMissing.join('、')}`)
  gates.audio = audioMissing.length ? 'blocked' : 'ready'
}

const diagnosisPath = path.resolve(args.diagnosisPath || 'reports/script-audit.json')
const diagnosisGate = scriptAuditGate(plan, diagnosisPath)
const diagnosisSummary = diagnosisGate.summary
const diagnosisReady = diagnosisGate.ok === true
gates.script = diagnosisGate.gate
for (const message of diagnosisGate.messages) warnings.push(message)

const doneProgress = {}
for (const [group, list] of Object.entries(state.done || {})) {
  if (Array.isArray(list) && list.length) doneProgress[group] = `${list.length} 项`
}
if (Object.keys(doneProgress).length) gates.done = doneProgress
gates.story = args.storyReady === true ? 'ready' : 'check story-lint'
gates.assets = [gates.characters, gates.props, gates.scenes].every(value => value === 'ready') ? 'ready' : 'blocked'
gates.media = gates.frames === 'ready' && gates.videos === 'ready' ? 'ready' : 'blocked'

const ready = ['assets', 'media', 'audio'].every(key => gates[key] === 'ready')
const score = Math.max(0, 100 - errors.length * 15 - warnings.length * 2)
exitJson({ ok: errors.length === 0, ready, audioMode, diagnosisReady, diagnosis: diagnosisSummary, errors, warnings, gates, missing, score }, errors.length ? 1 : 0)

function missingCharacterViews(entry) {
  if (!entry) return ['head', 'front', 'side', 'back']
  if (typeof entry === 'string') return ['head', 'front', 'side', 'back']
  if (typeof entry !== 'object') return ['head', 'front', 'side', 'back']
  if (!['head', 'front', 'side', 'back'].some(view => entry[view])) {
    return ['head', 'front', 'side', 'back']
  }
  return ['head', 'front', 'side', 'back'].filter(view => !entry[view])
}