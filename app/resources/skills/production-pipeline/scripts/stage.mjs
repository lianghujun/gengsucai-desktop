// 场次舞台唯一实现：坐标归一化、状态继承、可见性投影与告警校验。
// 规范见技能「剧本创作」的 references/场次舞台与镜头表.md；plan-build / plan-patch / stage-project / plan-view / plan-lint 共用。

export const HEIGHTS = ['低', '平', '高']

export function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function text(value) {
  return String(value ?? '').trim()
}

function shotContinuity(shot, index = 0) {
  return text(shot?.continuity) || (index > 0 ? 'match' : 'cut')
}

function numeric(value, fallback = null) {
  if (value == null || value === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function norm360(deg) {
  const n = ((Number(deg) % 360) + 360) % 360
  return Number.isFinite(n) ? n : 0
}

function relDeg(deg) {
  const n = norm360(deg)
  return n > 180 ? n - 360 : n
}

function bearingFrom(dx, dy) {
  return norm360(Math.atan2(dx, dy) * 180 / Math.PI)
}

function pointOf(value) {
  if (!isPlainObject(value)) return null
  const x = numeric(value.x)
  const y = numeric(value.y)
  return x == null || y == null ? null : { x, y }
}

function pointText(point) {
  return point ? { x: Math.round(point.x * 10) / 10, y: Math.round(point.y * 10) / 10 } : null
}

export function castRef(value) {
  const raw = text(value)
  if (!raw) return ''
  if (raw.startsWith('cast:') || raw.startsWith('lm:')) return raw
  return `cast:${raw}`
}

// 迁移标记只作记录：坐标由旧文字推断时保留 inferred 与来源，校验不据此豁免。
function copyMarker(target, source) {
  if (isPlainObject(source) && source.inferred === true) {
    target.inferred = true
    const from = text(source.inferredFrom)
    if (from) target.inferredFrom = from
  }
  return target
}

export function landmarkRef(value) {
  const raw = text(value)
  if (!raw) return ''
  if (raw.startsWith('lm:')) return raw
  return `lm:${raw}`
}

export function normalizeStage(raw) {
  if (!isPlainObject(raw)) return null
  const entities = []
  const seen = new Set()
  for (const item of Array.isArray(raw.entities) ? raw.entities : []) {
    if (!isPlainObject(item)) continue
    const ref = castRef(item.ref ?? item.castId ?? item.id)
    const at = pointOf(item.at)
    if (!ref || ref.startsWith('lm:') || !at || seen.has(ref)) continue
    seen.add(ref)
    entities.push(copyMarker({
      ref,
      at: pointText(at),
      facing: norm360(numeric(item.facing, 0)),
      h: numeric(item.h, 0)
    }, item))
  }
  const landmarks = []
  const seenLandmarks = new Set()
  for (const item of Array.isArray(raw.landmarks) ? raw.landmarks : []) {
    if (!isPlainObject(item)) continue
    const key = text(item.key).replace(/^lm:/, '')
    const at = pointOf(item.at)
    if (!key || !at || seenLandmarks.has(key)) continue
    seenLandmarks.add(key)
    landmarks.push(copyMarker({
      key,
      ref: `lm:${key}`,
      label: text(item.label) || key,
      at: pointText(at),
      h: numeric(item.h, 0)
    }, item))
  }
  const axisRaw = isPlainObject(raw.axis) ? raw.axis : null
  const axis = axisRaw && castRef(axisRaw.a) && castRef(axisRaw.b)
    ? { a: castRef(axisRaw.a), b: castRef(axisRaw.b), note: text(axisRaw.note) }
    : null
  const lightRaw = isPlainObject(raw.light) ? raw.light : null
  const light = lightRaw && numeric(lightRaw.bearing) != null
    ? {
        bearing: norm360(numeric(lightRaw.bearing)),
        source: text(lightRaw.source),
        hard: lightRaw.hard === true,
        note: text(lightRaw.note)
      }
    : null
  const planesRaw = isPlainObject(raw.planes) ? raw.planes : {}
  const planes = {
    sky: planesRaw.sky === true,
    ground: text(planesRaw.ground) || (planesRaw.ground === true ? '地面' : ''),
    ceiling: text(planesRaw.ceiling) || (planesRaw.ceiling === true ? '天花板' : '')
  }
  if (!entities.length && !landmarks.length && !axis && !light) return null
  return copyMarker({
    grid: '0-100',
    entities,
    landmarks,
    axis,
    light,
    planes,
    entrances: Array.isArray(raw.entrances) ? raw.entrances.map(text).filter(Boolean) : []
  }, raw)
}

export function normalizeCamera(raw) {
  if (!isPlainObject(raw)) return null
  const at = pointOf(raw.at)
  if (!at) return null
  let aim = null
  if (typeof raw.aim === 'string') {
    aim = { ref: castRef(raw.aim) }
  } else if (isPlainObject(raw.aim)) {
    if (raw.aim.ref || raw.aim.castId) aim = { ref: castRef(raw.aim.ref ?? raw.aim.castId) }
    else if (numeric(raw.aim.yaw) != null) aim = { yaw: norm360(numeric(raw.aim.yaw)) }
  }
  const height = HEIGHTS.includes(text(raw.height)) ? text(raw.height) : '平'
  const pitch = Math.max(-90, Math.min(90, numeric(raw.pitch, 0)))
  const side = text(raw.axisSide).toUpperCase()
  return copyMarker({
    at: pointText(at),
    aim,
    height,
    pitch,
    axisSide: side === 'A' || side === 'B' ? side : '',
    reason: text(raw.reason)
  }, raw)
}

function normalizeStateEntry(entry) {
  if (!isPlainObject(entry)) return null
  const at = pointOf(entry.at)
  if (!at) return null
  return { at: pointText(at), facing: norm360(numeric(entry.facing, 0)), h: numeric(entry.h, 0) }
}

function normalizePropEntry(entry) {
  if (typeof entry === 'string') {
    const value = text(entry)
    return value ? { start: value, end: value, holder: '', holderEnd: '' } : null
  }
  if (!isPlainObject(entry)) return null
  const start = text(entry.start ?? entry.state ?? entry.value)
  if (!start) return null
  const end = text(entry.end) || start
  const holder = castRef(entry.holder)
  const holderEnd = castRef(entry.holderEnd) || holder
  return {
    start,
    end,
    holder: holder.startsWith('lm:') ? '' : holder,
    holderEnd: holderEnd.startsWith('lm:') ? '' : holderEnd
  }
}

function pickProps(source) {
  const out = {}
  for (const [key, value] of Object.entries(isPlainObject(source) ? source : {})) {
    const ref = castRef(key)
    const entry = normalizePropEntry(value)
    if (ref && !ref.startsWith('lm:') && entry) out[ref] = entry
  }
  return out
}

export function normalizeShotState(raw) {
  if (!isPlainObject(raw)) return null
  const pick = source => {
    const out = {}
    for (const [key, value] of Object.entries(isPlainObject(source) ? source : {})) {
      const ref = castRef(key)
      const entry = normalizeStateEntry(value)
      if (ref && !ref.startsWith('lm:') && entry) out[ref] = entry
    }
    return out
  }
  const state = { start: pick(raw.start), end: pick(raw.end) }
  const props = pickProps(raw.props)
  if (Object.keys(props).length) state.props = props
  return copyMarker(state, raw)
}

export function stateIsEmpty(state) {
  return !state || (
    !Object.keys(state.start || {}).length
    && !Object.keys(state.end || {}).length
    && !Object.keys(state.props || {}).length
  )
}

export function stageLabel(stage, ref, names = {}) {
  return labelFor(stage, ref, names)
}

export function stagePosition(stage, ref) {
  if (!stage || !ref) return null
  const entity = stage.entities.find(item => item.ref === ref)
  if (entity) return entity
  const landmark = stage.landmarks.find(item => item.ref === ref || `lm:${item.key}` === ref)
  return landmark || null
}

function labelFor(stage, ref, names) {
  if (ref.startsWith('lm:')) {
    const landmark = stage?.landmarks.find(item => item.ref === ref)
    return text(landmark?.label) || ref.slice(3)
  }
  const id = ref.slice(5)
  return text(names?.[id]) || id
}

function firstEntry(state, pickStart = true) {
  const source = pickStart ? state?.start : state?.end
  return Object.entries(source || {})[0] || null
}

export function reconcileShotState(shot, previousEnd, previousProps = null) {
  const state = normalizeShotState(shot?.state)
  if (!state) return { state: null, changed: false }
  if (!previousEnd && !previousProps) return { state, changed: false }
  let changed = false
  const start = { ...state.start }
  for (const [ref, entry] of Object.entries(start)) {
    const prev = previousEnd?.[ref]
    if (!prev) continue
    if (prev.at.x !== entry.at.x || prev.at.y !== entry.at.y || prev.facing !== entry.facing || (prev.h ?? 0) !== (entry.h ?? 0)) {
      start[ref] = { at: { ...prev.at }, facing: prev.facing, h: prev.h ?? 0 }
      changed = true
    }
  }
  let props = state.props
  if (props && previousProps) {
    props = { ...props }
    for (const [ref, entry] of Object.entries(props)) {
      const prev = previousProps[ref]
      if (!prev) continue
      if (entry.start !== prev.end || entry.holder !== prev.holderEnd) {
        const staticEnd = entry.end === entry.start
        const staticHolder = entry.holderEnd === entry.holder
        props[ref] = {
          ...entry,
          start: prev.end,
          holder: prev.holderEnd,
          end: staticEnd ? prev.end : entry.end,
          holderEnd: staticHolder ? prev.holderEnd : entry.holderEnd
        }
        changed = true
      }
    }
  }
  const nextState = { start, end: state.end }
  if (props) nextState.props = props
  return { state: copyMarker(nextState, state), changed }
}

function propEnds(state) {
  const out = {}
  for (const [ref, entry] of Object.entries(state?.props || {})) {
    out[ref] = { end: entry.end, holderEnd: entry.holderEnd }
  }
  return out
}

// 同场状态机：非 cut 镜头把本镜起态重算为上一镜终态（保留本镜新增与缺席的角色）。
export function reconcileScene(scene) {
  const changed = []
  let previousEnd = null
  let previousProps = null
  for (let index = 0; index < (scene?.shots || []).length; index += 1) {
    const shot = scene.shots[index]
    if (!isPlainObject(shot)) { previousEnd = null; previousProps = null; continue }
    const continuity = shotContinuity(shot, index)
    const current = normalizeShotState(shot.state)
    if (!current) { previousEnd = null; previousProps = null; continue }
    const result = continuity !== 'cut' ? reconcileShotState(shot, previousEnd, previousProps) : { state: current, changed: false }
    shot.state = result.state
    if (result.changed) changed.push(String(shot.key || ''))
    previousEnd = result.state.end
    previousProps = propEnds(result.state)
  }
  return changed
}

function screenOf(heading, from, to) {
  const bearing = bearingFrom(to.x - from.x, to.y - from.y)
  const rel = relDeg(bearing - heading)
  if (Math.abs(rel) > 55) return '画外'
  if (Math.abs(rel) <= 18) return '中'
  return rel > 0 ? '右' : '左'
}

function depthOf(from, to) {
  const dist = Math.hypot(to.x - from.x, to.y - from.y)
  if (dist <= 20) return '前'
  if (dist <= 40) return '中'
  if (dist <= 70) return '后'
  return '远'
}

function facingText(heading, facing) {
  const rel = relDeg(facing - heading)
  if (Math.abs(rel) <= 20) return '背对机位'
  if (Math.abs(rel) >= 160) return '正对机位'
  return rel > 0 ? '面向画面右' : '面向画面左'
}

function cameraRelPhrase(fromFacing, from, cameraAt) {
  const rel = relDeg(bearingFrom(cameraAt.x - from.x, cameraAt.y - from.y) - fromFacing)
  const abs = Math.abs(rel)
  const side = rel > 0 ? '右' : '左'
  if (abs <= 25) return '正前方'
  if (abs <= 65) return `${side}前方`
  if (abs <= 115) return `${side}侧`
  if (abs <= 155) return `${side}后方`
  return '正后方'
}

function lightDirText(heading, bearing) {
  const rel = relDeg(bearing - heading)
  const abs = Math.abs(rel)
  const side = rel > 0 ? '右' : '左'
  if (abs <= 25) return '前方（逆光）'
  if (abs <= 65) return `${side}前方`
  if (abs <= 115) return `${side}方`
  if (abs <= 155) return `${side}后方`
  return '后方（顺光）'
}

function heightPhrase(camera) {
  const pitch = camera.pitch >= 15 ? '仰拍' : camera.pitch <= -15 ? '俯拍' : ''
  const height = camera.height === '低' ? '低位' : camera.height === '高' ? '高位' : ''
  if (!height && !pitch) return '平视机位'
  return `${height}${pitch}机位`
}

function axisSideOf(stage, point) {
  if (!stage?.axis || !point) return ''
  const a = stagePosition(stage, stage.axis.a)
  const b = stagePosition(stage, stage.axis.b)
  if (!a?.at || !b?.at) return ''
  const cross = (b.at.x - a.at.x) * (point.y - a.at.y) - (b.at.y - a.at.y) * (point.x - a.at.x)
  if (Math.abs(cross) < 0.5) return ''
  return cross > 0 ? 'A' : 'B'
}

function interactionCastIds(shot) {
  const ids = new Set()
  const add = value => { const id = text(value); if (id) ids.add(castRef(id)) }
  for (const line of Array.isArray(shot?.dialogue) ? shot.dialogue : []) add(line.castId)
  for (const action of Array.isArray(shot?.actions) ? shot.actions : []) add(action.castId)
  for (const action of Array.isArray(shot?.direction?.actions) ? shot.direction.actions : []) add(action.castId)
  return ids
}

function joinedStates(stage, state, heading, cameraAt, names) {
  const rows = []
  for (const [ref, entry] of Object.entries(state?.start || {})) {
    if (!entry?.at) continue
    const screen = screenOf(heading, cameraAt, entry.at)
    const depth = screen === '画外' ? '' : depthOf(cameraAt, entry.at)
    const depthLabel = depth ? `${depth}景` : ''
    const where = screen === '画外' ? '落在画外' : screen === '中' ? `在画面中央${depthLabel}` : `在画面${screen}${depthLabel}`
    rows.push({ ref, screen, depth, text: `${labelFor(stage, ref, names)}${where}，${facingText(heading, entry.facing)}` })
  }
  rows.sort((a, b) => {
    const order = value => (value === '左' ? 0 : value === '中' ? 1 : value === '右' ? 2 : 3)
    return order(a.screen) - order(b.screen)
  })
  return rows
}

function propStateRows(stage, state, names) {
  const rows = []
  for (const [ref, entry] of Object.entries(state?.props || {})) {
    const label = labelFor(stage, ref, names)
    const statePart = entry.start === entry.end ? entry.start : `${entry.start}→${entry.end}`
    const holderStart = entry.holder ? labelFor(stage, entry.holder, names) : ''
    const holderEnd = entry.holderEnd ? labelFor(stage, entry.holderEnd, names) : ''
    const holderText = holderStart === holderEnd
      ? holderStart ? `（持有：${holderStart}）` : ''
      : `（持有：${holderStart || '无'}→${holderEnd || '无'}）`
    rows.push({
      ref,
      label,
      start: entry.start,
      end: entry.end,
      holder: entry.holder,
      holderEnd: entry.holderEnd,
      text: `${label}：${statePart}${holderText}`
    })
  }
  return rows
}

export function projectShot(scene, shot, names = {}, shotIndex = 0, options = {}) {
  const stage = normalizeStage(scene?.stage)
  const result = { hasStage: !!stage, camera: null, state: null, cameraLine: '', table: null, visible: [], anchors: [], endAnchors: [], props: [], gaps: [] }
  if (!stage) return result
  const key = text(shot?.key) || '?'
  const camera = normalizeCamera(shot?.camera)
  const state = normalizeShotState(shot?.state)
  result.camera = camera
  result.state = state
  if (!camera) {
    result.gaps.push({ level: 'warn', text: '有舞台但缺机位 camera' })
    return result
  }
  if (!state) result.gaps.push({ level: 'warn', text: '有舞台但缺起止状态 state' })
  const startEntry = firstEntry(state, true)
  let heading = 0
  let aimSubject = null
  if (camera.aim?.ref) {
    const entry = state?.start?.[camera.aim.ref]
    const pos = entry?.at || stagePosition(stage, camera.aim.ref)?.at
    aimSubject = { ref: camera.aim.ref, label: labelFor(stage, camera.aim.ref, names), pos, entry: entry || null }
    if (!pos) result.gaps.push({ level: 'warn', text: `机位对准对象没有坐标：${camera.aim.ref}` })
    else heading = bearingFrom(pos.x - camera.at.x, pos.y - camera.at.y)
  } else if (camera.aim?.yaw != null) {
    heading = camera.aim.yaw
  } else if (startEntry?.[1]?.at) {
    heading = bearingFrom(startEntry[1].at.x - camera.at.x, startEntry[1].at.y - camera.at.y)
  }

  let fromText
  const subjectState = aimSubject?.entry || (aimSubject ? stagePosition(stage, aimSubject.ref) : null)
  if (aimSubject?.pos) {
    fromText = `${aimSubject.label}${cameraRelPhrase(subjectState?.facing ?? 0, aimSubject.pos, camera.at)}的${heightPhrase(camera)}`
  } else if (startEntry?.[1]?.at && startEntry[1]) {
    const label = labelFor(stage, startEntry[0], names)
    fromText = `${label}${cameraRelPhrase(startEntry[1].facing, startEntry[1].at, camera.at)}的${heightPhrase(camera)}`
  } else {
    fromText = heightPhrase(camera)
  }

  const castFilter = options?.castIds instanceof Set ? options.castIds : null
  const allowRef = ref => !castFilter || !String(ref).startsWith('cast:') || castFilter.has(String(ref).slice(5))
  const allStates = state ? joinedStates(stage, state, heading, camera.at, names) : []
  const states = castFilter ? allStates.filter(row => allowRef(row.ref)) : allStates
  const visible = []
  const anchors = []
  for (const row of states) {
    visible.push({ ref: row.ref, screen: row.screen, depth: row.depth })
    anchors.push({ ref: row.ref, label: labelFor(stage, row.ref, names), kind: 'cast', screen: row.screen, depth: row.depth, text: row.text })
  }
  const occupied = Object.values(state?.start || {}).map(entry => entry.at).filter(Boolean)
  const landmarks = stage.landmarks.filter(landmark => !occupied.some(at => Math.hypot(at.x - landmark.at.x, at.y - landmark.at.y) < 3))
  for (const landmark of landmarks) {
    const screen = screenOf(heading, camera.at, landmark.at)
    if (screen === '画外') continue
    const depth = depthOf(camera.at, landmark.at)
    visible.push({ ref: landmark.ref, screen, depth })
    anchors.push({
      ref: landmark.ref,
      label: landmark.label,
      kind: 'landmark',
      screen,
      depth,
      text: `${landmark.label}在画面${screen}${depth}`
    })
  }
  const landmarkNotes = landmarks
    .map(landmark => ({ landmark, screen: screenOf(heading, camera.at, landmark.at) }))
    .filter(item => item.screen !== '画外')
    .slice(0, 3)
    .map(item => `${item.landmark.label}在画面${item.screen}${depthOf(camera.at, item.landmark.at)}`)
  const props = propStateRows(stage, state, names)
  result.visible = visible
  result.anchors = anchors
  if (state && Object.keys(state.end || {}).length) {
    const endStates = joinedStates(stage, { start: state.end }, heading, camera.at, names)
      .filter(row => allowRef(row.ref))
    result.endAnchors = endStates.map(row => ({
      ref: row.ref,
      label: labelFor(stage, row.ref, names),
      kind: 'cast',
      screen: row.screen,
      depth: row.depth,
      text: row.text
    }))
  }
  result.props = props

  const computedSide = axisSideOf(stage, camera.at)
  if (camera.axisSide && computedSide && camera.axisSide !== computedSide) {
    result.gaps.push({ level: 'warn', text: `axisSide=${camera.axisSide} 与坐标推算（${computedSide}）不一致` })
  }
  for (const ref of interactionCastIds(shot)) {
    const row = allStates.find(item => item.ref === ref)
    if (!row) {
      if (!stagePosition(stage, ref)) result.gaps.push({ level: 'warn', text: `互动角色 ${labelFor(stage, ref, names)} 未在舞台登记位置` })
      else result.gaps.push({ level: 'warn', text: `互动角色 ${labelFor(stage, ref, names)} 不在本镜起态 state.start` })
      continue
    }
    if (row.screen === '画外') result.gaps.push({ level: 'warn', text: `互动角色 ${labelFor(stage, ref, names)} 落在画外` })
  }

  const pitchNote = camera.pitch >= 15 && stage.planes.sky
    ? '天空在画面上方（场景层）'
    : camera.pitch <= -15 && stage.planes.ground
      ? '地面在画面下方（场景层）'
      : ''
  const light = stage.light
    ? `主光从机位${lightDirText(heading, stage.light.bearing)}打来（${stage.light.source || '主光'}，${stage.light.hard ? '硬光' : '柔光'}）`
    : ''
  const movement = text(shot?.movement).replace(/^镜头/, '')
  const axisClause = camera.axisSide ? `轴线${camera.axisSide}侧` : ''

  const sentences = [`从${fromText}看出去${axisClause ? `，${axisClause}` : ''}`]
  const stateText = [...states.map(row => row.text), ...props.map(row => row.text), ...landmarkNotes].join('；')
  if (stateText) sentences.push(stateText)
  if (pitchNote) sentences.push(pitchNote)
  if (light) sentences.push(light)
  if (movement) sentences.push(`镜头${movement}`)
  result.cameraLine = `机位：${sentences.join('。')}。`

  const coverage = text(shot?.coverage) || text(shot?.shotSize)
  result.table = {
    key,
    coverage,
    camera: `${fromText}${camera.axisSide ? `·轴线${camera.axisSide}` : ''}${camera.pitch ? `·${camera.pitch > 0 ? '仰' : '俯'}${Math.abs(camera.pitch)}°` : ''}`,
    states: stateText,
    light,
    continuity: shotContinuity(shot, shotIndex),
    gaps: result.gaps.map(item => item.text)
  }
  return result
}

// 硬冲突：写错会直接让画面空间矛盾，写回前必须拦住；其余缺口仍走 plan-lint 告警。
export function sceneConflicts(scene, names = {}) {
  const stage = normalizeStage(scene?.stage)
  if (!stage) return []
  const conflicts = []
  const add = (key, value) => conflicts.push({ shotKey: text(key), text: `镜头 ${text(key)} ${value}` })
  let previous = null
  for (let index = 0; index < (scene?.shots || []).length; index += 1) {
    const shot = scene.shots[index]
    const key = text(shot?.key)
    const projection = projectShot(scene, shot, names, index)
    const camera = projection.camera
    const state = projection.state
    const continuity = shotContinuity(shot, index)
    if (camera) {
      if (rangeIssue(camera.at.x, 0, 100) || rangeIssue(camera.at.y, 0, 100)) add(key, '机位坐标越界（0–100）')
      const computed = axisSideOf(stage, camera.at)
      if (camera.axisSide && computed && camera.axisSide !== computed) {
        add(key, `axisSide=${camera.axisSide} 与坐标推算（${computed}）不一致`)
      }
      if (camera.aim?.ref) {
        const entry = state?.start?.[camera.aim.ref]
        const pos = entry?.at || stagePosition(stage, camera.aim.ref)?.at
        if (!pos) add(key, `机位对准对象没有坐标：${camera.aim.ref}`)
      }
    }
    if (state) {
      let heading = null
      if (camera?.aim?.ref) {
        const entry = state.start?.[camera.aim.ref]
        const pos = entry?.at || stagePosition(stage, camera.aim.ref)?.at
        if (pos) heading = bearingFrom(pos.x - camera.at.x, pos.y - camera.at.y)
      } else if (camera?.aim?.yaw != null) heading = camera.aim.yaw
      for (const phase of ['start', 'end']) {
        for (const [ref, entry] of Object.entries(state[phase] || {})) {
          if (rangeIssue(entry.at.x, 0, 100) || rangeIssue(entry.at.y, 0, 100)) add(key, `${phase} 的 ${labelFor(stage, ref, names)} 坐标越界（0–100）`)
        }
      }
      if (camera && heading != null) {
        for (const ref of interactionCastIds(shot)) {
          const entry = state.start?.[ref]
          if (!entry) {
            add(key, stagePosition(stage, ref)
              ? `互动角色 ${labelFor(stage, ref, names)} 不在本镜起态 state.start`
              : `互动角色 ${labelFor(stage, ref, names)} 未在舞台登记位置`)
            continue
          }
          if (screenOf(heading, camera.at, entry.at) === '画外') add(key, `互动角色 ${labelFor(stage, ref, names)} 落在画外`)
        }
      }
    }
    if (previous && continuity !== 'cut') {
      if (camera && previous.camera) {
        const currentSide = camera.axisSide || axisSideOf(stage, camera.at)
        const previousSide = previous.camera.axisSide || axisSideOf(stage, previous.camera.at)
        if (currentSide && previousSide && currentSide !== previousSide && !camera.reason) {
          add(key, `越轴（轴线${previousSide}侧→${currentSide}侧）且没有写 reason；换轴请新增镜头行并写依据`)
        }
        const prevLandmarks = new Map((previous.projection?.anchors || []).filter(item => item.kind === 'landmark').map(item => [item.ref, item]))
        for (const anchor of (projection.anchors || []).filter(item => item.kind === 'landmark')) {
          const before = prevLandmarks.get(anchor.ref)
          if (!before) continue
          const flip = (before.screen === '左' && anchor.screen === '右') || (before.screen === '右' && anchor.screen === '左')
          if (flip && !text(camera.reason)) {
            add(key, `地标 ${anchor.label} 从画面${before.screen}翻到画面${anchor.screen}；若有意换机位，请在 camera.reason 写依据`)
          }
        }
      }
      if (state && previous.state) {
        for (const [ref, entry] of Object.entries(state.start || {})) {
          const prev = previous.state.end?.[ref]
          if (!prev) continue
          if (prev.at.x !== entry.at.x || prev.at.y !== entry.at.y || prev.facing !== entry.facing || (prev.h ?? 0) !== (entry.h ?? 0)) {
            add(key, `起态没有接上一镜终态：${labelFor(stage, ref, names)}；先运行 stage-project 或 plan-patch 重算继承`)
          }
        }
        for (const [ref, entry] of Object.entries(state.props || {})) {
          const prev = previous.state.props?.[ref]
          if (!prev) continue
          if (entry.start !== prev.end || entry.holder !== prev.holderEnd) {
            const label = labelFor(stage, ref, names)
            const holderNote = entry.holder !== prev.holderEnd
              ? `（持有 ${entry.holder ? labelFor(stage, entry.holder, names) : '未记'} / 上一镜 ${prev.holderEnd ? labelFor(stage, prev.holderEnd, names) : '未记'}）`
              : ''
            add(key, `道具 ${label} 起态「${entry.start}」没有接上一镜终态「${prev.end}」${holderNote}；先运行 stage-project 或 plan-patch 重算继承`)
          }
        }
      }
    }
    previous = { camera, state, projection }
  }
  return conflicts
}

function sequenceGaps(scene, names) {
  const stage = normalizeStage(scene?.stage)
  if (!stage) return null
  const map = new Map()
  const projections = new Map()
  const add = (key, value) => {
    const list = map.get(key) || []
    if (!list.includes(value)) list.push(value)
    map.set(key, list)
  }
  let previous = null
  for (let index = 0; index < (scene?.shots || []).length; index += 1) {
    const shot = scene.shots[index]
    const key = text(shot?.key)
    const projection = projectShot(scene, shot, names, index)
    projections.set(key, projection)
    for (const gap of projection.gaps) add(key, gap.text)
    const continuity = shotContinuity(shot, index)
    if (previous && continuity !== 'cut') {
      if (projection.camera && previous.camera) {
        const currentSide = projection.camera.axisSide || axisSideOf(stage, projection.camera.at)
        const previousSide = previous.camera.axisSide || axisSideOf(stage, previous.camera.at)
        if (currentSide && previousSide && currentSide !== previousSide && !text(projection.camera.reason)) {
          add(key, `越轴（轴线${previousSide}侧→${currentSide}侧），没有写 reason；换轴请新增镜头行并写依据`)
        }
      }
      if (projection.state && previous.state) {
        for (const [ref, entry] of Object.entries(projection.state.start || {})) {
          const prev = previous.state.end?.[ref]
          if (!prev) continue
          if (prev.at.x !== entry.at.x || prev.at.y !== entry.at.y || prev.facing !== entry.facing || (prev.h ?? 0) !== (entry.h ?? 0)) {
            add(key, `起态没有接上一镜终态：${labelFor(stage, ref, names)}（plan-build / plan-patch 会自动重算）`)
          }
        }
        for (const [ref] of Object.entries(previous.state.end || {})) {
          if (projection.state.start?.[ref]) continue
          add(key, `起态缺少上一镜终态仍在场的 ${labelFor(stage, ref, names)}；仍在画请补位置，已离场请在上一镜写清离场`)
        }
        for (const [ref, entry] of Object.entries(projection.state.props || {})) {
          const prev = previous.state.props?.[ref]
          if (!prev) continue
          if (entry.start !== prev.end || entry.holder !== prev.holderEnd) {
            add(key, `道具 ${labelFor(stage, ref, names)} 起态没有接上一镜终态（plan-build / plan-patch 会自动重算）`)
          }
        }
      }
      if (projection.camera && previous.camera) {
        const prevLandmarks = new Map((previous.projection?.anchors || []).filter(item => item.kind === 'landmark').map(item => [item.ref, item]))
        for (const anchor of (projection.anchors || []).filter(item => item.kind === 'landmark')) {
          const before = prevLandmarks.get(anchor.ref)
          if (!before) continue
          const flip = (before.screen === '左' && anchor.screen === '右') || (before.screen === '右' && anchor.screen === '左')
          if (flip && !text(projection.camera.reason)) add(key, `地标 ${anchor.label} 从画面${before.screen}翻到画面${anchor.screen}（检查机位与轴线）`)
        }
      }
    }
    previous = projection.camera ? { camera: projection.camera, state: projection.state, projection } : null
  }
  return { stage, map, projections }
}

export function stageTable(plan, names = {}) {
  const tables = []
  for (const episode of plan?.episodes || []) {
    for (const scene of episode?.scenes || []) {
      const seq = sequenceGaps(scene, names)
      if (!seq) continue
      const rows = []
      const shots = scene?.shots || []
      for (let index = 0; index < shots.length; index += 1) {
        const shot = shots[index]
        const key = text(shot?.key)
        const projection = seq.projections.get(key)
        const gaps = seq.map.get(key) || []
        rows.push(projection?.table
          ? { ...projection.table, gaps }
          : {
              key,
              coverage: text(shot?.coverage),
              camera: '—',
              states: '',
              light: '',
              continuity: shotContinuity(shot, index),
              gaps
            })
      }
      tables.push({
        sceneKey: text(scene?.key),
        entities: seq.stage.entities.map(item => ({ ref: item.ref, name: labelFor(seq.stage, item.ref, names), at: item.at, facing: item.facing, h: item.h })),
        axis: seq.stage.axis,
        light: seq.stage.light,
        rows
      })
    }
  }
  return tables
}

function rangeIssue(value, min, max) {
  return numeric(value) == null || Number(value) < min || Number(value) > max
}

export function stageLint(plan, names = {}) {
  const warnings = []
  const push = value => { if (value && !warnings.includes(value)) warnings.push(value) }
  for (const episode of plan?.episodes || []) {
    for (const scene of episode?.scenes || []) {
      const seq = sequenceGaps(scene, names)
      if (!seq) {
        const withCamera = (scene?.shots || []).filter(shot => normalizeCamera(shot?.camera)).length
        if (withCamera) push(`场次 ${text(scene?.key)} 有 ${withCamera} 个镜头写了 camera，但场次缺 stage；补舞台坐标，否则镜头表无法投影机位`)
        continue
      }
      const stage = seq.stage
      const sceneKey = text(scene?.key)
      for (const entity of stage.entities) {
        if (rangeIssue(entity.at.x, 0, 100) || rangeIssue(entity.at.y, 0, 100)) push(`场次 ${sceneKey} 的角色坐标越界：${entity.ref}（0–100）`)
        if (entity.h != null && rangeIssue(entity.h, 0, 100)) push(`场次 ${sceneKey} 的 ${entity.ref} 高度 h 越界（0–100）`)
      }
      for (const landmark of stage.landmarks) {
        if (rangeIssue(landmark.at.x, 0, 100) || rangeIssue(landmark.at.y, 0, 100)) push(`场次 ${sceneKey} 的地标坐标越界：${landmark.key}（0–100）`)
      }
      if (stage.axis) {
        for (const ref of [stage.axis.a, stage.axis.b]) {
          if (!stagePosition(stage, ref)) push(`场次 ${sceneKey} 的轴线端点没有坐标：${ref}`)
        }
      }
      if (stage.light && rangeIssue(stage.light.bearing, 0, 359)) push(`场次 ${sceneKey} 的主光方位越界（0–359）`)
      if (!stage.light) push(`场次 ${sceneKey} 缺主光 light；机位行写不了相对光位`)
      if (!stage.axis) push(`场次 ${sceneKey} 缺轴线 axis；越轴无法判定`)
      if (!stage.entities.length) push(`场次 ${sceneKey} 的 stage 没有 entities；角色没有初始坐标`)
      for (const shot of scene?.shots || []) {
        const key = text(shot?.key)
        const projection = seq.projections.get(key)
        for (const gap of seq.map.get(key) || []) push(`镜头 ${key} ${gap}`)
        const camera = projection?.camera
        if (camera && !camera.aim) push(`镜头 ${key} 的 camera 缺 aim；写对准谁或 yaw`)
        if (camera && stage.axis && !camera.axisSide) push(`镜头 ${key} 缺 axisSide；按 stage.axis 标 A/B 侧`)
        const rawPitch = Number(shot?.camera?.pitch)
        if (Number.isFinite(rawPitch) && (rawPitch < -90 || rawPitch > 90)) push(`镜头 ${key} 的 pitch 超出 -90～90，已按边界处理`)
        if (camera && camera.pitch >= 15 && !stage.planes.sky) push(`镜头 ${key} 抬头仰拍，但场次 planes 未声明 sky`)
        if (camera && camera.pitch <= -15 && !stage.planes.ground) push(`镜头 ${key} 低头俯视，但场次 planes 未声明 ground`)
        const state = projection?.state
        if (state && Object.keys(state.start).length === 0 && Object.keys(state.end).length > 0) push(`镜头 ${key} 的 state 缺 start`)
        for (const phase of ['start', 'end']) {
          for (const [ref, entry] of Object.entries(state?.[phase] || {})) {
            if (rangeIssue(entry.at.x, 0, 100) || rangeIssue(entry.at.y, 0, 100)) {
              push(`镜头 ${key} 的 ${phase} ${labelFor(stage, ref, names)} 坐标越界（0–100）`)
            }
          }
        }
      }
      if (scene.wardrobe && isPlainObject(scene.wardrobe)) {
        for (const castId of Object.keys(scene.wardrobe)) {
          if (!stage.entities.some(item => item.ref === castRef(castId))) push(`场次 ${sceneKey} 的服装角色 ${labelFor(stage, castRef(castId), names)} 未登记舞台位置`)
        }
      }
    }
  }
  return warnings
}
