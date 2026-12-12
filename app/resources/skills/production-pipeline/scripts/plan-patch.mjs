import fs from 'node:fs'
import path from 'node:path'
import { exitJson, readArgs, readJson, writeJson } from './lib.mjs'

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
        episodes: [{ key: 'E1', scenes: [{ key: 'E1S1', shots: [{ key: 'E1S1K1', purpose: '...', firstFrame: { people: [] } }] }] }]
      },
      remove: { cast: ['角色ID'], imageNeeds: { characters: ['角色ID'] } }
    }
  }, 1)
}

const changed = []
const warnings = []
if (patch.remove && typeof patch.remove === 'object') {
  applyRemovals(plan, patch.remove, '', changed, warnings)
  delete patch.remove
}
applyPatch(plan, patch, '', changed, warnings)
writeJson(planPath, plan)
exitJson({ ok: true, path: planPath, changed, warnings })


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
      const next = mergeObject({ key }, rest)
      if (Array.isArray(scenePatch)) next.scenes = mergeScenes([], scenePatch, changed, warnings)
      out.push(next)
      index.set(key, out.length - 1)
    } else {
      const next = mergeObject(out[position], rest)
      if (Array.isArray(scenePatch)) next.scenes = mergeScenes(out[position].scenes, scenePatch, changed, warnings)
      out[position] = next
    }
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
      const next = mergeObject({ key }, rest)
      if (Array.isArray(shotPatch)) next.shots = mergeShotsArray([], shotPatch, changed, warnings)
      out.push(next)
      index.set(key, out.length - 1)
    } else {
      const next = mergeObject(out[position], rest)
      if (Array.isArray(shotPatch)) next.shots = mergeShotsArray(out[position].shots, shotPatch, changed, warnings)
      out[position] = next
    }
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
      out.push(mergeObject({ key }, item))
      index.set(key, out.length - 1)
    } else {
      out[position] = mergeObject(out[position], item)
    }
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
    if (!shot) { warnings.push(`镜头 ${key} 不存在；不能通过 plan-patch 新建结构，请先在项目里建立对应镜头`); continue }
    const next = mergeObject(shot, value)
    Object.keys(shot).forEach(name => { if (!(name in next)) delete shot[name] })
    Object.assign(shot, next)
    changed.push(`shots.${key}`)
  }
}