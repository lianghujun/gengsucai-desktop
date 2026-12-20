// 提示词参考绑定与业务标签的唯一来源：镜头实际会送出的场景/人物/道具图片与 native 音色参考，
// shot-brief 提前展示、prompt-audit 硬校验、video-jobs 按同一份绑定装配参考。
import { normalizeShotState, normalizeStage, projectShot } from './stage.mjs'
import { hasPromptTokens, isPromptDocument, promptTagRefs, resolvePromptDocContext } from './prompt-doc.mjs'

const VISUAL_FIELDS = ['blocking', 'action', 'startState', 'endState', 'reaction']
const EXCLUDE_OTHER_RE = /无其他人|不出现其他人|不出现其他人物|无其他人物|不出现第二个人|不出现第三个人|不出现第三人|不出现第[二三四五六七八九]个人|不出现第[二三四五六七八九]人|不出现两人之外的人物|背景不出现第三人/
const SEMANTIC_TAG_RE = /<(Picture|Video|Audio)\s+([^<>\d][^<>]*)>/gi

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function castAliases(item, name) {
  const out = []
  const add = value => {
    const raw = text(value)
    if (raw && !out.includes(raw)) out.push(raw)
  }
  add(name)
  add(item?.alias)
  if (Array.isArray(item?.aliases)) for (const alias of item.aliases) add(alias)
  if (name.length >= 5) add(name.slice(-3))
  if (name.length >= 4) add(name.slice(-2))
  return out
}

function namesMentioned(raw, castItems, names) {
  const out = new Set()
  const body = String(raw || '')
  if (!body) return out
  for (const item of castItems) {
    const id = String(item?.id || '')
    if (!id || !names[id]) continue
    if (castAliases(item, names[id]).some(alias => alias && body.includes(alias))) out.add(id)
  }
  return out
}

function rawShotText(shot) {
  const parts = []
  for (const field of VISUAL_FIELDS) parts.push(shot?.[field])
  for (const action of Array.isArray(shot?.actions) ? shot.actions : []) parts.push(action?.action)
  for (const action of Array.isArray(shot?.direction?.actions) ? shot.direction.actions : []) parts.push(action?.action)
  return parts
    .map(value => (typeof value === 'string' ? value : JSON.stringify(value ?? '')))
    .join(' ')
    .replace(/[^，。；;]*画外[^，。；;]*/g, ' ')
    .replace(/[^，。；;]*镜头外[^，。；;]*/g, ' ')
}

function explicitCharacterIds(shot, cast, names, characterIds) {
  const out = new Set()
  const add = raw => {
    const id = String(raw || '').replace(/^cast:/, '').trim()
    if (id && characterIds.has(id)) out.add(id)
  }
  for (const action of Array.isArray(shot?.actions) ? shot.actions : []) add(action?.castId)
  for (const action of Array.isArray(shot?.direction?.actions) ? shot.direction.actions : []) add(action?.castId)
  const state = normalizeShotState(shot?.state)
  for (const entry of Object.values(state?.props || {})) {
    add(entry?.holder)
    add(entry?.holderEnd)
  }
  for (const id of namesMentioned(rawShotText(shot), cast, names)) add(id)
  return out
}

function projectionCastIds(scene, shot, names, shotIndex) {
  const stage = normalizeStage(scene?.stage)
  if (!stage) return new Set()
  const projection = projectShot(scene, shot, names, shotIndex)
  const out = new Set()
  for (const row of projection.visible || []) {
    const ref = String(row.ref || '')
    if (!ref.startsWith('cast:')) continue
    if (!['左', '中', '右'].includes(String(row.screen || ''))) continue
    out.add(ref.slice(5))
  }
  return out
}

/**
 * 返回本镜实际绑定的必写参考（含语义占位）。
 * 顺序：场景 → 人物（按 cast 顺序）→ 道具（按 cast 顺序）→ native 音色（按台词首次出现顺序）。
 */
export function collectRequiredReferences(plan, scene, shot, options = {}) {
  const cast = Array.isArray(plan?.cast) ? plan.cast : []
  const names = options.names || Object.fromEntries(cast.map(item => [String(item?.id || ''), String(item?.name || item?.id || '')]))
  const castOrder = options.castOrder || cast.map(item => String(item?.id || '')).filter(Boolean)
  const characterIds = options.characterIds || new Set(cast
    .filter(item => {
      const kind = String(item?.kind || '')
      return !kind || kind === 'character' || kind === 'role'
    })
    .map(item => String(item?.id || ''))
    .filter(Boolean))
  const shotIndex = Number.isInteger(options.shotIndex)
    ? options.shotIndex
    : Math.max(0, Array.isArray(scene?.shots) ? scene.shots.indexOf(shot) : 0)
  const promptProfile = String(options.promptProfile || plan?.promptProfile || '').trim().toLowerCase()
  const audioMode = options.audioMode ?? (plan?.audioMode === 'native' || plan?.audioMode === 'post' ? plan.audioMode : '')
  const refs = []
  const order = id => {
    const index = castOrder.indexOf(id)
    return index < 0 ? 9999 : index
  }

  const sceneRef = (Array.isArray(shot?.video?.references) ? shot.video.references : [])
    .find(ref => String(ref?.kind || '') === 'scene' && text(ref?.castId))
  const sceneId = text(scene?.sceneCastId) || text(sceneRef?.castId)
  const sceneName = names[sceneId] || '场景空间与陈设'
  refs.push({
    role: 'scene',
    kind: 'picture',
    castId: sceneId,
    name: sceneName,
    placeholder: `<Picture ${sceneName}>`,
    token: `[[场景:${sceneId}|${sceneName}]]`,
    reason: '场景定场图'
  })

  const explicit = explicitCharacterIds(shot, cast, names, characterIds)
  const projected = projectionCastIds(scene, shot, names, shotIndex)
  const coverage = `${text(shot?.coverage)} ${text(shot?.shotSize)} ${text(shot?.video?.shotSize)}`
  const closeUp = /特写/.test(coverage)
  const rawRule = [...(Array.isArray(shot?.negatives) ? shot.negatives.map(item => String(item ?? '')) : [])]
  if (shot?.blocking && typeof shot.blocking === 'object') rawRule.push(JSON.stringify(shot.blocking))
  else if (shot?.blocking) rawRule.push(String(shot.blocking))
  const restricted = EXCLUDE_OTHER_RE.test(rawRule.join('；'))
  let chosen
  if (closeUp) chosen = explicit.size ? explicit : projected
  else if (restricted) chosen = explicit.size ? explicit : projected
  else chosen = new Set([...explicit, ...projected])

  const characters = [...chosen]
    .filter(id => characterIds.has(id))
    .sort((a, b) => order(a) - order(b))
  for (const castId of characters) {
    const name = names[castId] || castId
    refs.push({
      role: 'cast',
      kind: 'picture',
      castId,
      name,
      placeholder: `<Picture ${name}>`,
      token: `[[人物:${castId}|${name}]]`,
      reason: '入画人物参考图'
    })
  }

  const state = normalizeShotState(shot?.state)
  const referencedProps = new Set((Array.isArray(shot?.video?.references) ? shot.video.references : [])
    .filter(ref => String(ref?.kind || '') === 'prop' && text(ref?.castId))
    .map(ref => text(ref.castId)))
  const propIds = [...new Set(Object.keys(state?.props || {}).map(key => String(key).replace(/^cast:/, '')).filter(Boolean))]
    .filter(id => referencedProps.has(id))
    .sort((a, b) => order(a) - order(b))
  for (const castId of propIds) {
    const name = names[castId] || castId
    refs.push({
      role: 'prop',
      kind: 'picture',
      castId,
      name,
      placeholder: `<Picture ${name}>`,
      token: `[[道具:${castId}|${name}]]`,
      reason: '本镜道具参考图'
    })
  }

  if (audioMode === 'native') {
    const seen = new Set()
    for (const line of Array.isArray(shot?.dialogue) ? shot.dialogue : []) {
      if (!text(line?.text)) continue
      const castId = text(line?.castId)
      if (!castId || seen.has(castId)) continue
      seen.add(castId)
      const name = names[castId] || castId
      refs.push({
        role: 'voice',
        kind: 'audio',
        castId,
        name,
        placeholder: `<Audio ${name}>`,
        token: '',
        reason: 'native 音色参考'
      })
    }
  }

  return refs
}

function bindingLabel(binding) {
  if (binding.role === 'voice' || binding.kind === 'audio') return `台词（${binding.name}）`
  const label = binding.role === 'scene' ? '场景' : binding.role === 'prop' ? '道具' : '人物'
  return `${label}「${binding.name}」`
}

function legacyReferenceProblems(raw, bindings) {
  const tags = [...raw.matchAll(SEMANTIC_TAG_RE)].map(match => ({
    kind: String(match[1] || '').toLowerCase(),
    name: String(match[2] || '').trim()
  }))
  const present = new Set(tags.map(tag => `${tag.kind}:${tag.name}`))
  const allowed = new Set(bindings.map(binding => `${binding.kind}:${String(binding.name || '').trim()}`))
  const missing = []
  for (const binding of bindings) {
    const key = `${binding.kind}:${String(binding.name || '').trim()}`
    if (!present.has(key)) missing.push(binding.placeholder)
  }
  const unknown = []
  const seenUnknown = new Set()
  for (const tag of tags) {
    if (tag.kind !== 'picture' && tag.kind !== 'audio' && tag.kind !== 'video') continue
    const key = `${tag.kind}:${tag.name}`
    if (allowed.has(key) || seenUnknown.has(key)) continue
    seenUnknown.add(key)
    unknown.push(`<${tag.kind === 'picture' ? 'Picture' : tag.kind === 'audio' ? 'Audio' : 'Video'} ${tag.name}>`)
  }
  return { ok: missing.length === 0 && unknown.length === 0, missing, unknown, tags, broken: [], mode: 'legacy' }
}

export function referencePlaceholderProblems(prompt, bindings, context = {}) {
  const raw = String(prompt ?? '')
  const business = isPromptDocument(raw) || hasPromptTokens(raw)
  if (!business) return legacyReferenceProblems(raw, bindings)
  const resolved = resolvePromptDocContext(raw, context)
  const tags = resolved.tokens
  const pictureBindings = bindings.filter(binding => binding.role !== 'voice' && binding.kind !== 'audio')
  const voiceBindings = bindings.filter(binding => binding.role === 'voice' || binding.kind === 'audio')
  const bindingKey = binding => `${binding.role === 'scene' ? 'scene' : binding.role === 'prop' ? 'prop' : 'cast'}:${String(binding.castId || binding.name || '').trim()}`
  const allowedPictures = new Map(pictureBindings.map(binding => [bindingKey(binding), binding]))
  const allowedVoices = new Map(voiceBindings.map(binding => [String(binding.castId || binding.name || '').trim(), binding]))
  const presentPictures = new Set()
  const presentVoices = new Set()
  const unknown = []
  const seenUnknown = new Set()
  const broken = resolved.broken.map(item => item.reason || `标签失效：${item.token || item.label || ''}`)
  for (const item of tags) {
    if (!item || item.broken) continue
    if (item.kind === 'dialogue') {
      const castId = String(item.castId || '').trim()
      if (castId) presentVoices.add(castId)
      if (!castId || !allowedVoices.has(castId)) {
        const key = `dialogue:${item.speaker || item.label || item.id}`
        if (!seenUnknown.has(key)) {
          seenUnknown.add(key)
          unknown.push(`台词「${item.speaker || item.label || item.id}」`)
        }
      }
      continue
    }
    const castId = String(item.castId || item.id || '').trim()
    const key = `${item.kind}:${castId}`
    if (allowedPictures.has(key)) presentPictures.add(key)
    else {
      const nameKey = `${item.kind}:${item.label}`
      if (!seenUnknown.has(nameKey)) {
        seenUnknown.add(nameKey)
        unknown.push(`${item.tagName || item.kind}「${item.label}」`)
      }
    }
  }
  const missing = []
  for (const binding of pictureBindings) {
    if (!presentPictures.has(bindingKey(binding))) missing.push(bindingLabel(binding))
  }
  for (const binding of voiceBindings) {
    const castId = String(binding.castId || binding.name || '').trim()
    if (!presentVoices.has(castId)) missing.push(bindingLabel(binding))
  }
  return {
    ok: missing.length === 0 && unknown.length === 0 && broken.length === 0,
    missing,
    unknown,
    broken,
    tags,
    refs: promptTagRefs(raw, context),
    mode: 'doc'
  }
}
