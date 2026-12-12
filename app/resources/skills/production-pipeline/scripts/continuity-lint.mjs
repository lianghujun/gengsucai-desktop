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
const stats = { characters: 0, props: 0, locations: 0, changes: 0 }
const cast = new Map((plan.cast || []).map(item => [String(item.id || ''), item]))
const sceneOrder = new Map()
let order = 0
for (const episode of plan.episodes || []) {
  for (const scene of episode.scenes || []) sceneOrder.set(String(scene.key || ''), order++)
}

checkCast()
checkLedger('characters', 'castId')
checkLedger('props', 'id')
checkLedger('locations', 'sceneCastId')
checkSceneLight()
checkSceneContract()
checkWardrobe()
checkSpace()

const score = Math.max(0, 100 - errors.length * 12 - Math.min(30, warnings.length * 2))
if (args.writeState !== false && errors.length === 0) updateRunState({ stage: 'continuity-linted', ['lint:last']: 'continuity-lint' })
exitJson({ ok: errors.length === 0, errors, warnings, score, stats, gate: errors.length ? 'blocked' : warnings.length ? 'attention' : 'ready' }, errors.length ? 1 : 0)

function checkCast() {
  for (const role of plan.cast || []) {
    if (role.kind === 'scene') continue
    if (!String(role.appearance || '').trim()) warnings.push(`角色「${role.name || role.id}」缺少 appearance 外貌锚点`)
  }
  for (const entry of flattenShots(plan)) {
    for (const line of entry.shot.dialogue || []) {
      const role = cast.get(String(line.castId || ''))
      if (role && !String(role.voice || '').trim()) warnings.push(`说话角色「${role.name || role.id}」缺少 voice 语言习惯`)
    }
  }
}

function checkLedger(group, idKey) {
  const ledger = plan.continuity?.[group]
  if (!Array.isArray(ledger)) return
  stats[group === 'characters' ? 'characters' : group === 'props' ? 'props' : 'locations'] = ledger.length
  for (const item of ledger) {
    const id = String(item?.[idKey] || '')
    if (!id) { errors.push(`continuity.${group} 有条目缺少 ${idKey}`); continue }
    if (group === 'characters' && !cast.has(id)) errors.push(`continuity.characters 的 ${id} 不在当前角色里`)
    if (!String(item.base || '').trim()) warnings.push(`continuity.${group}.${id} 缺少 base 基础状态`)
    const changes = Array.isArray(item.changes) ? item.changes : []
    let lastOrder = -1
    for (const change of changes) {
      stats.changes += 1
      const sceneKey = String(change.sceneKey || '')
      if (!sceneOrder.has(sceneKey)) errors.push(`continuity.${group}.${id} 引用了不存在的场次 ${sceneKey}`)
      else if (sceneOrder.get(sceneKey) < lastOrder) warnings.push(`continuity.${group}.${id} 的场次 ${sceneKey} 顺序回退`)
      else lastOrder = sceneOrder.get(sceneKey)
      for (const field of ['before', 'after', 'reason']) {
        if (!String(change[field] || '').trim()) errors.push(`continuity.${group}.${id} 在 ${sceneKey || '?'} 缺少 ${field}`)
      }
    }
  }
}

function checkSceneLight() {
  for (const episode of plan.episodes || []) {
    for (const scene of episode.scenes || []) {
      const lights = new Set()
      for (const shot of scene.shots || []) {
        const light = shot.lighting || {}
        const value = [light.keyLight, light.timeOfDay].filter(Boolean).join(' / ')
        if (value) lights.add(value)
      }
      if (lights.size > 1) warnings.push(`${scene.key || '场'} 内出现 ${lights.size} 套主光/时段，确认变化有剧情依据`)
    }
  }
}
function scenesOf() {
  const out = []
  for (const episode of plan.episodes || []) {
    for (const scene of episode.scenes || []) out.push(scene)
  }
  return out
}

function peopleOf(shot) {
  return Array.isArray(shot?.firstFrame?.people) ? shot.firstFrame.people.map(person => String(person.castId || '')).filter(Boolean) : []
}

function castOfShot(shot) {
  return new Set([
    ...peopleOf(shot),
    ...(Array.isArray(shot?.dialogue) ? shot.dialogue.map(line => String(line.castId || '')).filter(Boolean) : [])
  ])
}

function checkSceneContract() {
  for (const scene of scenesOf()) {
    const key = scene.key || '场'
    if (!String(scene.tone || '').trim()) warnings.push(`场次 ${key} 缺少 tone；先定情绪与画面能量`)
    const tempo = String(scene.tempo || '')
    if (tempo && !['fast', 'medium', 'slow'].includes(tempo)) errors.push(`场次 ${key} 的 tempo 只能是 fast/medium/slow`)
    else if (!tempo) warnings.push(`场次 ${key} 缺少 tempo；快/中/慢要能指导镜头长度`)
    if (scene.look != null && (typeof scene.look !== 'object' || Array.isArray(scene.look))) errors.push(`场次 ${key} 的 look 必须是对象`)
    if (scene.wardrobe != null && (typeof scene.wardrobe !== 'object' || Array.isArray(scene.wardrobe))) errors.push(`场次 ${key} 的 wardrobe 必须是对象`)
    if (scene.space != null && (typeof scene.space !== 'object' || Array.isArray(scene.space))) errors.push(`场次 ${key} 的 space 必须是对象`)
    const shots = Array.isArray(scene.shots) ? scene.shots : []
    const needsSpace = shots.length > 1 || shots.some(shot => castOfShot(shot).size >= 2)
    if (needsSpace && !scene.space) warnings.push(`场次 ${key} 有切镜或多人物，却没有 space 空间调度；先写机位轴线、入口与在场人物`)
  }
}

function checkWardrobe() {
  const ledger = new Map()
  for (const item of plan.continuity?.characters || []) ledger.set(String(item.castId || ''), Array.isArray(item.changes) ? item.changes : [])
  const previous = new Map()
  for (const scene of scenesOf()) {
    const wardrobe = scene.wardrobe && typeof scene.wardrobe === 'object' ? scene.wardrobe : null
    if (!wardrobe) continue
    const present = new Set()
    for (const shot of scene.shots || []) for (const id of castOfShot(shot)) present.add(id)
    for (const [castId, outfit] of Object.entries(wardrobe)) {
      if (!cast.has(castId)) errors.push(`场次 ${scene.key} 的 wardrobe 引用了不存在的角色 ${castId}`)
      const text = String(outfit || '').trim()
      if (!text) { warnings.push(`场次 ${scene.key} 的 wardrobe.${castId} 为空`); continue }
      const before = previous.get(castId)
      if (before && before !== text) {
        const changes = ledger.get(castId) || []
        const declared = changes.some(change => String(change.sceneKey || '') === String(scene.key || ''))
        if (!declared) warnings.push(`角色「${cast.get(castId)?.name || castId}」在场次 ${scene.key} 换了服装，但 continuity.characters 没有对应变更记录；补 before/after/reason，或改回同一套`)
      }
      previous.set(castId, text)
    }
    for (const id of present) {
      if (!wardrobe[id]) warnings.push(`场次 ${scene.key} 有角色 ${cast.get(id)?.name || id} 入画，但 wardrobe 没有锁定本场服装；内层不得随镜变化`)
    }
  }
}

function checkSpace() {
  for (const scene of scenesOf()) {
    const shots = Array.isArray(scene.shots) ? scene.shots : []
    if (!shots.length) continue
    const space = scene.space && typeof scene.space === 'object' ? scene.space : null
    if (space) {
      const present = space.present == null ? null : Array.isArray(space.present) ? space.present.map(String) : null
      if (present == null && space.present != null) errors.push(`场次 ${scene.key} 的 space.present 必须是数组`)
      for (const id of present || []) {
        if (!cast.has(id)) errors.push(`场次 ${scene.key} 的 space.present 引用了不存在的角色 ${id}`)
      }
      if (shots.length > 1 && !String(space.axis || '').trim()) warnings.push(`场次 ${scene.key} 有切镜，但 space.axis 为空；先定主轴线`)
    }
    let previousPeople = null
    let previousPeopleEntries = null
    for (const shot of shots) {
      const people = peopleOf(shot)
      const peopleEntries = Array.isArray(shot.firstFrame?.people) ? shot.firstFrame.people : []
      const duplicates = people.filter((id, index) => people.indexOf(id) !== index)
      if (duplicates.length) errors.push(`镜头 ${shot.key} 同一角色出现多次：${[...new Set(duplicates)].join('、')}`)
      if (previousPeople) {
        const declared = new Set((Array.isArray(space?.present) ? space.present : []).map(String))
        for (const id of people) {
          if (!previousPeople.includes(id) && shot.entrance !== true && !declared.has(id)) {
            warnings.push(`镜头 ${shot.key} 新出现角色 ${cast.get(id)?.name || id}，但本镜没有 entrance 标记；补从入口进画的起手动作，或写进场次 space.present`)
          }
        }
        if (people.length >= 2 && shot.continuity !== 'cut') {
          const shared = people.filter(id => previousPeople.includes(id))
          if (shared.length >= 2) {
            const order = list => list.filter(person => shared.includes(String(person.castId || '')) && Number.isFinite(Number(person.x)))
              .sort((a, b) => Number(a.x) - Number(b.x)).map(person => String(person.castId || '')).join('>')
            const before = order(previousPeopleEntries || [])
            const after = order(peopleEntries)
            if (before && after && before !== after) warnings.push(`镜头 ${shot.key} 的左右站位相对上一镜翻转；同场切镜不要越过轴线`)
          }
        }
      }
      previousPeople = people
      previousPeopleEntries = peopleEntries
    }
  }
}
