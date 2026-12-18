import fs from 'node:fs'
import path from 'node:path'
import { exitJson, readArgs, readJson, writeJson } from './lib.mjs'
import { normalizeCamera, normalizeShotState, normalizeStage, reconcileScene, sceneConflicts } from './stage.mjs'

const args = await readArgs()
const planPath = path.resolve(args.planPath || 'production.json')
if (!fs.existsSync(planPath)) {
  exitJson({ ok: false, error: `制片计划不存在：${planPath}。先运行 plan-build 从项目快照生成。` }, 1)
}
const plan = readJson(planPath)
const patch = args.patch && typeof args.patch === 'object'
  ? args.patch
  : Object.fromEntries(Object.entries(args).filter(([key]) => !['planPath', 'patch'].includes(key)))
if (!Object.keys(patch).length) {
  exitJson({
    ok: false,
    error: 'patch 为空；请在 args.patch 或顶层传要修改的字段。',
    usage: {
      planPath: 'production.json',
      patch: {
        story: { premise: '...', logline: '...' },
        cast: [{ id: '角色ID', appearance: '...' }],
        imageNeeds: { characters: [{ castId: '角色ID', sheetPrompt: '...' }] },
        episodes: [{ key: 'E1', scenes: [{ key: 'E1S1', shots: [{ key: 'E1S1K1', purpose: '...', continuity: 'chain' }] }] }]
      },
      remove: { cast: ['角色ID'], imageNeeds: { characters: ['角色ID'] } }
    },
    usageNote: 'episodes/scenes/shots 只按 key 修改已有条目；新建结构先在项目里建立并重跑 plan-build。'
  }, 1)
}

const changed = []
const warnings = []
if (patch.remove && typeof patch.remove === 'object') {
  applyRemovals(plan, patch.remove, '', changed, warnings)
  delete patch.remove
}
applyPatch(plan, patch, '', changed, warnings)
const touched = [...changed]
const reconciled = recompileStage(plan, changed, warnings)
const conflicts = conflictsForTouchedScenes(plan, touched)
if (conflicts.length) {
  exitJson({
    ok: false,
    error: '舞台冲突：补丁会写出矛盾的镜头空间，production.json 未改动。按 conflicts 修正后再提交。',
    conflicts,
    warnings
  }, 1)
}
writeJson(planPath, plan)
exitJson({ ok: true, path: planPath, changed, warnings, reconciled })


// 只拦本次补丁触及的场次：越轴、互动不可见、坐标越界等硬冲突直接拒绝写入；其余缺口仍由 plan-lint 告警。
function conflictsForTouchedScenes(plan, changed) {
  const entries = changed.map(String)
  if (!entries.length) return []
  const names = Object.fromEntries((Array.isArray(plan.cast) ? plan.cast : []).map(item => [String(item.id || ''), String(item.name || item.id || '')]))
  const conflicts = []
  for (const episode of plan.episodes || []) {
    for (const scene of episode?.scenes || []) {
      const sceneKey = String(scene?.key || '')
      const touched = entries.some(entry => entry === `scenes.${sceneKey}` || entry.startsWith(`shots.${sceneKey}K`))
      if (!touched) continue
      conflicts.push(...sceneConflicts(scene, names))
    }
  }
  return conflicts
}

// 舞台写入后的统一重算：状态继承跟随上一镜终态；提示词由 Agent 整体改写，不由脚本拼接。
function recompileStage(plan, changed, warnings = []) {
  let inherited = 0
  for (const episode of plan.episodes || []) {
    for (const scene of episode?.scenes || []) {
      const rawStage = scene.stage
      const normalizedStage = normalizeStage(rawStage)
      if (rawStage != null && !normalizedStage) {
        warnings.push(`场次 ${scene.key || '?'} 的 stage 结构无法识别，已保留原值并跳过舞台重算`)
        continue
      }
      scene.stage = normalizedStage
      for (const shot of scene.shots || []) {
        if (typeof shot.camera === 'string') {
          if (!shot.cameraText) shot.cameraText = shot.camera
          shot.camera = null
        }
        shot.camera = normalizeCamera(shot.camera)
        shot.state = normalizeShotState(shot.state)
      }
      inherited += reconcileScene(scene).length
    }
  }
  return { inherited }
}

function applyRemovals(target, remove, prefix, changed, warnings) {
  const drop = (list, ids, idKey, where) => {
    if (!Array.isArray(list) || !Array.isArray(ids) || !ids.length) return
    const wanted = new Set(ids.map(String))
    const next = list.filter(item => !wanted.has(String(item?.[idKey] ?? '')))
    if (next.length !== list.length) {
      list.splice(0, list.length, ...next)
      for (const id of wanted) changed.push(`${where}.${id}`)
    } else {
      for (const id of wanted) warnings.push(`${where}.${id} 不存在，未删除`)
    }
  }
  if (remove.cast) drop(target.cast, remove.cast, 'id', `${prefix ? prefix + '.' : ''}cast`)
  if (remove.episodes) {
    const episodeKeys = new Set((remove.episodes || []).map(String))
    if (Array.isArray(target.episodes)) {
      const next = target.episodes.filter(item => !episodeKeys.has(String(item?.key ?? '')))
      if (next.length !== target.episodes.length) {
        target.episodes.splice(0, target.episodes.length, ...next)
        for (const key of episodeKeys) changed.push(`episodes.${key}`)
      }
    }
  }
  if (remove.scenes) {
    const sceneKeys = new Set((remove.scenes || []).map(String))
    for (const episode of target.episodes || []) {
      const scenes = Array.isArray(episode.scenes) ? episode.scenes : []
      const next = scenes.filter(item => !sceneKeys.has(String(item?.key ?? '')))
      if (next.length !== scenes.length) {
        episode.scenes = next
        for (const key of sceneKeys) changed.push(`scenes.${key}`)
      }
    }
  }
  if (remove.shots) {
    const shotKeys = new Set((remove.shots || []).map(String))
    for (const episode of target.episodes || []) {
      for (const scene of episode.scenes || []) {
        const shots = Array.isArray(scene.shots) ? scene.shots : []
        const next = shots.filter(item => !shotKeys.has(String(item?.key ?? '')))
        if (next.length !== shots.length) {
          scene.shots = next
          for (const key of shotKeys) changed.push(`shots.${key}`)
        }
      }
    }
  }
  if (remove.imageNeeds && typeof remove.imageNeeds === 'object') {
    for (const group of ['characters', 'props', 'scenes']) {
      if (remove.imageNeeds[group]) drop(target.imageNeeds?.[group], remove.imageNeeds[group], 'castId', `imageNeeds.${group}`)
    }
  }
}

function applyPatch(target, source, prefix, changed, warnings) {
  for (const [key, value] of Object.entries(source)) {
    const where = prefix ? `${prefix}.${key}` : key
    if (key === 'cast') {
      target.cast = mergeList(target.cast, value, 'id', changed, where)
      continue
    }
    if (key === 'imageNeeds') {
      target.imageNeeds = target.imageNeeds || { characters: [], props: [], scenes: [] }
      for (const group of ['characters', 'props', 'scenes']) {
        if (value?.[group] !== undefined) target.imageNeeds[group] = mergeList(target.imageNeeds[group], value[group], 'castId', changed, `${where}.${group}`)
      }
      continue
    }
    if (key === 'shots') {
      patchShots(target, value, changed, warnings)
      continue
    }
    if (key === 'episodes') {
      target.episodes = mergeEpisodes(target.episodes, value, changed, warnings)
      continue
    }
    if (key === 'scenes' && !prefix) {
      warnings.push('顶层 scenes 不支持；请把场景与镜头放在 episodes[].scenes 补丁里')
      continue
    }
    if (key === 'notes') {
      target[key] = value
      changed.push(where)
      continue
    }
    if (value && typeof value === 'object' && !Array.isArray(value) && target[key] && typeof target[key] === 'object' && !Array.isArray(target[key])) {
      applyPatch(target[key], value, where, changed, warnings)
      continue
    }
    target[key] = value
    changed.push(where)
  }
}

function mergeList(list, incoming, idKey, changed, where) {
  const out = Array.isArray(list) ? [...list] : []
  const index = new Map(out.map((item, position) => [String(item?.[idKey] ?? position), position]))
  for (const item of Array.isArray(incoming) ? incoming : []) {
    const id = String(item?.[idKey] ?? '')
    if (!id) { warnings.push(`${where} 有条目缺少 ${idKey}，已跳过`); continue }
    if (index.has(id)) {
      const position = index.get(id)
      out[position] = mergeObject(out[position], item)
    } else {
      out.push(item)
      index.set(id, out.length - 1)
    }
    changed.push(`${where}.${id}`)
  }
  return out
}

function mergeObject(base, patch) {
  const out = { ...(base || {}) }
  for (const [key, value] of Object.entries(patch || {})) {
    if (value && typeof value === 'object' && !Array.isArray(value) && out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) {
      out[key] = mergeObject(out[key], value)
    } else {
      out[key] = value
    }
  }
  return out
}

function mergeEpisodes(list, incoming, changed, warnings) {
  const out = Array.isArray(list) ? [...list] : []
  const index = new Map(out.map((item, position) => [String(item?.key ?? ''), position]))
  for (const item of Array.isArray(incoming) ? incoming : []) {
    const key = String(item?.key || '')
    if (!key) { warnings.push('episodes 补丁缺少 key'); continue }
    const position = index.get(key)
    const { scenes: scenePatch, ...rest } = item
    if (position == null) {
      warnings.push(`episodes.${key} 不存在；计划结构跟随项目大纲，不能通过 plan-patch 新建；先在项目里建立并重跑 plan-build`)
      continue
    }
    const next = mergeObject(out[position], rest)
    if (Array.isArray(scenePatch)) next.scenes = mergeScenes(out[position].scenes, scenePatch, changed, warnings)
    out[position] = next
    changed.push(`episodes.${key}`)
  }
  return out
}

function mergeScenes(list, incoming, changed, warnings) {
  const out = Array.isArray(list) ? [...list] : []
  const index = new Map(out.map((item, position) => [String(item?.key ?? ''), position]))
  for (const item of Array.isArray(incoming) ? incoming : []) {
    const key = String(item?.key || '')
    if (!key) { warnings.push('scenes 补丁缺少 key'); continue }
    const position = index.get(key)
    const { shots: shotPatch, ...rest } = item
    if (position == null) {
      warnings.push(`scenes.${key} 不存在；计划结构跟随项目大纲，不能通过 plan-patch 新建；先在项目里建立并重跑 plan-build`)
      continue
    }
    const next = mergeObject(out[position], rest)
    if (Array.isArray(shotPatch)) next.shots = mergeShotsArray(out[position].shots, shotPatch, changed, warnings)
    out[position] = next
    changed.push(`scenes.${key}`)
  }
  return out
}

function mergeShotsArray(list, incoming, changed, warnings) {
  const out = Array.isArray(list) ? [...list] : []
  const index = new Map(out.map((item, position) => [String(item?.key ?? ''), position]))
  for (const item of Array.isArray(incoming) ? incoming : []) {
    const key = String(item?.key || '')
    if (!key) { warnings.push('shots 补丁缺少 key'); continue }
    const position = index.get(key)
    if (position == null) {
      warnings.push(`镜头 ${key} 不存在；计划结构跟随项目大纲，不能通过 plan-patch 新建；先在项目里建立并重跑 plan-build`)
      continue
    }
    out[position] = mergeObject(out[position], item)
    changed.push(`shots.${key}`)
  }
  return out
}

function patchShots(plan, patch, changed, warnings) {
  const index = new Map()
  for (const episode of plan.episodes || []) {
    for (const scene of episode.scenes || []) {
      for (const shot of scene.shots || []) index.set(String(shot.key || ''), shot)
    }
  }
  const entries = Array.isArray(patch)
    ? patch.map(item => [String(item?.key || ''), item])
    : Object.entries(patch || {})
  for (const [key, value] of entries) {
    if (!key) { warnings.push('shots 补丁缺少 key'); continue }
    const shot = index.get(key)
    if (!shot) { warnings.push(`镜头 ${key} 不存在；计划结构跟随项目大纲，不能通过 plan-patch 新建；先在项目里建立并重跑 plan-build`); continue }
    const next = mergeObject(shot, value)
    Object.keys(shot).forEach(name => { if (!(name in next)) delete shot[name] })
    Object.assign(shot, next)
    if (value && typeof value === 'object' && value.video && typeof value.video.prompt === 'string' && value.screenplay === undefined) {
      shot.screenplay = value.video.prompt
    }
    changed.push(`shots.${key}`)
  }
}