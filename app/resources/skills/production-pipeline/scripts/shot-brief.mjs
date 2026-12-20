import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { exitJson, flattenShots, readArgs, readJson, resolveWorkspacePath } from './lib.mjs'
import { normalizeShotState, normalizeStage, projectShot } from './stage.mjs'
import { normalizePromptProfile } from './video-prompt.mjs'
import { collectRequiredReferences } from './prompt-refs.mjs'

const VISIBLE_LOOK_KEYS = ['palette', 'keyLight', 'fill', 'practicals', 'colorTemp']
const LOOK_KEYS = [...VISIBLE_LOOK_KEYS, 'contrast', 'grade', 'camera']
const SPACE_KEYS = ['layout', 'axis', 'present', 'entrances']
const DIRECTING_FIELDS = ['intent', 'approach', 'rejected']

const RULE_DIRECTING = '只作写作上下文，不要求原文引用，不写导演术语或抽象结论'
const RULE_STYLE = '全片风格基调：只作写作上下文，不要求原文引用；首镜与每场首镜自然融入整体影调、颗粒与摄影质感，后续镜保持连续'
const RULE_LOOK_STYLE = '场次风格与光线常量（含 palette/keyLight/fill/practicals/colorTemp/contrast/grade/camera）：自然融入画面即可，不要求原文引用'
const RULE_SPACE_STAGE = '场次调度上下文，画面自然体现即可，不要求原文引用'
const RULE_SCENE_CONST = '同场延续常量：本镜未变化，自然延续即可，不要求原文引用'
const RULE_FRAMING_REF = '写法参考：融入动作句自然写出即可，不要求原文引用'
const RULE_REFERENCE = '业务标签：终稿在对应出现或生效处写同名标签（[[场景:ID|名字]] / [[人物:ID|名字]] / [[道具:ID|名字]]）；native 台词用 [[台词:台词ID|说话人]]；模型语法、音色引用、编号与图例由适配器生成；漏写或写错绑定会被 prompt-audit 硬拒绝'
const RULE_CONTEXT_ONLY = '只作上下文，不要求原文引用，不写进画面散文'
const RULE_EMPTY_SHOT = '空镜：画面不出现人物，不写朝向、视线与互动'

export function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function scalar(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return value ? '是' : '否'
  return ''
}

export function formatFact(value, names = {}, castOrder = []) {
  const label = key => {
    const raw = String(key || '')
    const id = raw.startsWith('cast:') ? raw.slice(5) : raw
    return names[id] || raw
  }
  const walk = node => {
    const flat = scalar(node)
    if (flat) return flat
    if (Array.isArray(node)) {
      const parts = node.map(walk).filter(Boolean)
      return parts.length === 1 && !isPlainObject(node[0]) ? parts[0] : parts.join('；')
    }
    if (isPlainObject(node)) {
      if (Number.isFinite(Number(node.x)) && Number.isFinite(Number(node.y)) && Object.keys(node).length <= 3) {
        return `(${Number(node.x)},${Number(node.y)})`
      }
      const keys = Object.keys(node)
      const ordered = castOrder.length
        ? [...keys].sort((a, b) => {
            const ia = castOrder.indexOf(a.startsWith('cast:') ? a.slice(5) : a)
            const ib = castOrder.indexOf(b.startsWith('cast:') ? b.slice(5) : b)
            return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.localeCompare(b)
          })
        : keys
      return ordered.map(key => {
        const body = walk(node[key])
        return body ? `${label(key)}：${body}` : ''
      }).filter(Boolean).join('；')
    }
    return ''
  }
  return walk(value)
}

export function directingProblems(directing) {
  if (directing == null) return ['缺少 directing']
  if (!isPlainObject(directing)) return ['directing 必须是对象']
  const problems = []
  const invalid = []
  for (const field of DIRECTING_FIELDS) {
    if (typeof directing[field] !== 'string' || !directing[field].trim()) invalid.push(field)
  }
  const hooks = directing.hooks
  if (!isPlainObject(hooks)) {
    problems.push('directing.hooks 必须是对象')
  } else {
    for (const field of ['image', 'sound']) {
      if (typeof hooks[field] !== 'string' || !hooks[field].trim()) invalid.push(`hooks.${field}`)
    }
  }
  if (invalid.length) problems.push(`字段缺失、为空或类型错误：${invalid.join('、')}`)
  return problems
}

function selectEntries(plan, options, warnings) {
  const all = flattenShots(plan)
  const sceneKey = text(options.sceneKey)
  let entries = all
  if (sceneKey) {
    entries = entries.filter(entry => String(entry.scene?.key || '') === sceneKey)
    if (!entries.length) warnings.push(`场次不存在：${sceneKey}`)
  }
  const rawKeys = Array.isArray(options.shotKeys)
    ? options.shotKeys
    : typeof options.shotKeys === 'string' && options.shotKeys.trim() ? [options.shotKeys] : []
  const keys = rawKeys.map(text).filter(Boolean)
  if (keys.length) {
    const known = new Set(entries.map(entry => entry.key))
    const allKnown = new Set(all.map(entry => entry.key))
    for (const key of keys) {
      if (known.has(key)) continue
      warnings.push(allKnown.has(key) ? `镜头 ${key} 不在场次 ${sceneKey} 中` : `镜头不存在：${key}`)
    }
    const wanted = new Set(keys)
    entries = entries.filter(entry => wanted.has(entry.key))
  }
  return { all, entries }
}

export function buildShotBrief(plan, options = {}) {
  const warnings = []
  const promptProfile = normalizePromptProfile(plan?.promptProfile, 'generic')
  const audioMode = plan?.audioMode === 'native' || plan?.audioMode === 'post' ? plan.audioMode : ''
  const dialogueRule = promptProfile === 'freevideo-h3'
    ? (audioMode === 'native' ? 'native 画面写说话动作；在说话处插台词标签（下方带 [[台词:台词ID|说话人]]），台词原文、音色引用、<d> 与 Dialogue timing 由适配器生成；禁止手写模型语法' : 'post 不插台词标签，画面写无声表演；台词由配音轨处理')
    : '台词不进画面散文；需要时插 [[台词:台词ID|说话人]]，由适配器生成最终台词文本'
  const { all, entries } = selectEntries(plan, options, warnings)
  const castItems = Array.isArray(plan?.cast) ? plan.cast : []
  const names = {}
  const castOrder = []
  const characterIds = new Set()
  for (const item of castItems) {
    const id = String(item?.id || '')
    if (!id) continue
    castOrder.push(id)
    names[id] = String(item?.name || id)
    const kind = String(item?.kind || '')
    if (!kind || kind === 'character' || kind === 'role') characterIds.add(id)
  }
  const byKey = new Map(all.map(entry => [entry.key, entry]))
  const sceneFirstKey = new Map()
  for (const entry of all) {
    const keyOfScene = String(entry.scene?.key || '')
    if (!sceneFirstKey.has(keyOfScene)) sceneFirstKey.set(keyOfScene, entry.key)
  }
  const warnedScenes = new Set()
  const shots = []
  let markdown = '# 镜头事实包\n'

  for (const entry of entries) {
    const { scene, shot, key } = entry
    const prevEntry = (() => {
      const index = all.findIndex(item => item.key === key)
      return index > 0 ? all[index - 1] : null
    })()
    const items = []
    const gaps = []
    const usedIds = new Set()
    const itemId = source => {
      const base = `${key}:${source}`
      let id = base
      let n = 2
      while (usedIds.has(id)) id = `${base}#${n++}`
      usedIds.add(id)
      return id
    }
    const add = (kind, source, value, requiredForPrompt, rule) => {
      const body = formatFact(value, names, castOrder)
      if (!body) return false
      const item = { id: itemId(source), kind, source, text: body, requiredForPrompt: requiredForPrompt === true }
      if (rule) item.rule = rule
      items.push(item)
      return true
    }
    const need = (kind, source, value, rule) => {
      if (add(kind, source, value, true, rule)) return true
      gaps.push(source)
      return false
    }
    const context = (kind, source, value, rule) => add(kind, source, value, false, rule)

    const sceneKey = String(scene?.key || '')
    const firstOfScene = sceneFirstKey.get(sceneKey) === key
    const shotIndex = Array.isArray(scene?.shots) ? scene.shots.findIndex(item => item === shot) : 0
    const referenceBindings = collectRequiredReferences(plan, scene, shot, {
      names,
      castOrder,
      characterIds,
      shotIndex: shotIndex < 0 ? 0 : shotIndex,
      promptProfile,
      audioMode
    })
    const involved = new Set(referenceBindings.filter(item => item.role === 'cast').map(item => item.castId).filter(Boolean))
    if (text(plan?.style)) context('style', 'plan.style', plan.style, RULE_STYLE)
    const directing = scene?.directing
    if (!warnedScenes.has(sceneKey)) {
      warnedScenes.add(sceneKey)
      const problems = directingProblems(directing)
      if (problems.length) {
        warnings.push(`场次 ${sceneKey} ${problems.some(item => item === 'directing 必须是对象') ? '的 directing 不是对象' : problems[0].startsWith('directing.hooks') ? '的 directing.hooks 无效' : directing == null ? '缺少 directing' : `的 directing 不完整（${problems.join('；')}）`}`)
      }
    }
    if (isPlainObject(directing)) {
      for (const field of DIRECTING_FIELDS) context('directing', `scene.directing.${field}`, directing[field], RULE_DIRECTING)
      const hooks = isPlainObject(directing.hooks) ? directing.hooks : {}
      context('directing', 'scene.directing.hooks.image', hooks.image, RULE_DIRECTING)
      context('directing', 'scene.directing.hooks.sound', hooks.sound, RULE_DIRECTING)
    } else {
      for (const source of ['scene.directing.intent', 'scene.directing.approach', 'scene.directing.rejected', 'scene.directing.hooks.image', 'scene.directing.hooks.sound']) gaps.push(source)
    }

    if (isPlainObject(scene?.look)) {
      const keys = [...LOOK_KEYS, ...Object.keys(scene.look).filter(item => !LOOK_KEYS.includes(item)).sort()]
      let visible = 0
      for (const sub of keys) {
        if (!(sub in scene.look)) continue
        if (VISIBLE_LOOK_KEYS.includes(sub)) {
          add('look', `scene.look.${sub}`, scene.look[sub], false, RULE_LOOK_STYLE) && (visible += 1)
        } else {
          context('look', `scene.look.${sub}`, scene.look[sub], RULE_LOOK_STYLE)
        }
      }
      if (!visible) gaps.push('scene.look')
    } else {
      gaps.push('scene.look')
    }

    if (isPlainObject(scene?.space)) {
      const keys = [...SPACE_KEYS, ...Object.keys(scene.space).filter(item => !SPACE_KEYS.includes(item)).sort()]
      let layout = false
      for (const sub of keys) {
        if (!(sub in scene.space)) continue
        if (sub === 'layout') {
          if (firstOfScene ? need('space', 'scene.space.layout', scene.space[sub]) : add('space', 'scene.space.layout', scene.space[sub], false, RULE_SCENE_CONST)) layout = true
        } else {
          context('space', `scene.space.${sub}`, scene.space[sub], RULE_SPACE_STAGE)
        }
      }
      if (!layout) gaps.push('scene.space')
    } else {
      gaps.push('scene.space')
    }

    if (involved.size) {
      const wardrobe = isPlainObject(scene?.wardrobe) ? scene.wardrobe : {}
      let count = 0
      for (const castId of [...involved].sort((a, b) => castOrder.indexOf(a) - castOrder.indexOf(b))) {
        const outfit = wardrobe[castId]
        const body = formatFact(outfit, names, castOrder)
        if (!body) continue
        const who = names[castId] || castId
        if (add('wardrobe', `scene.wardrobe.${castId}`, `${who}：${body}`, firstOfScene, firstOfScene ? undefined : RULE_SCENE_CONST)) count += 1
      }
      if (!count) gaps.push('scene.wardrobe')
    } else {
      context('context', 'shot.context.empty', '画面无人物：不设人物朝向、视线与互动', RULE_EMPTY_SHOT)
    }
    if (firstOfScene) need('tone', 'scene.tone', scene?.tone)
    else add('tone', 'scene.tone', scene?.tone, false, RULE_SCENE_CONST)

    if (text(shot?.purpose)) {
      add('purpose', 'shot.purpose', shot.purpose, false, '镜头目的不进画面散文，只留在计划里；画面用可见结果体现')
    }
    need('coverage', 'shot.coverage', shot?.coverage)
    if (text(shot?.shotSize)) {
      if (text(shot?.coverage)) context('shotSize', 'shot.shotSize', shot.shotSize, '与 shot.coverage 同义，画面用同一景别描述覆盖，不重复要求引用')
      else need('shotSize', 'shot.shotSize', shot?.shotSize)
    }
    const stage = normalizeStage(scene?.stage)
    const spatial = stage ? projectShot(scene, shot, names, shotIndex < 0 ? 0 : shotIndex, { castIds: involved }) : null
    if (!stage) gaps.push('scene.stage')
    if (stage) {
      const catalog = []
      if (stage.landmarks.length) catalog.push(`地标：${stage.landmarks.map(item => `${item.label}（${item.key}）`).join('、')}`)
      const props = castItems.filter(item => String(item?.kind || '') === 'prop').map(item => names[String(item.id)] || String(item.id))
      if (props.length) catalog.push(`道具：${props.join('、')}`)
      add('stage', 'scene.stage', catalog.join('；'), false, '舞台清单：只写这些已登记的地标与道具，不新增未登记的家具或物件；需要新物件先补 stage.landmarks 或 cast prop')
      if (spatial?.cameraLine) {
        add('spatial', 'shot.spatial.camera', spatial.cameraLine, true, '空间锚点：按镜头表写本镜入画人物与地标的画面方位，不写坐标数字；机位关系只出现一次；未涉及的同场人物不写进本镜散文与服装')
      } else {
        gaps.push('shot.camera')
      }
      const state = normalizeShotState(shot?.state)
      if (!state || !Object.keys(state.start || {}).length) gaps.push('shot.state')
      for (const prop of spatial?.props || []) {
        const source = `shot.spatial.prop.${prop.ref.replace(/^cast:/, '')}`
        add('spatial', source, prop.text, true, '道具状态锚点：起止状态与持有者须与镜头表一致，不新增未登记道具')
      }
    }
    const cameraValue = text(shot?.cameraText) || (typeof shot?.camera === 'string' ? shot.camera.trim() : formatFact(shot?.camera, names, castOrder))
    if (!stage) {
      if (cameraValue) need('camera', text(shot?.cameraText) ? 'shot.cameraText' : 'shot.camera', cameraValue)
      else gaps.push('shot.cameraText')
      if (formatFact(shot?.state, names, castOrder)) add('state', 'shot.state', shot.state, true)
    }
    if (formatFact(shot?.movement, names, castOrder)) add('movement', 'shot.movement', shot.movement, false, RULE_FRAMING_REF)
    if (formatFact(shot?.lens, names, castOrder)) add('lens', 'shot.lens', shot.lens, false, RULE_FRAMING_REF)
    need('startState', 'shot.startState', shot?.startState)
    const actionParts = []
    if (text(shot?.action)) actionParts.push(text(shot.action))
    for (const action of Array.isArray(shot?.actions) ? shot.actions : []) {
      const act = text(action?.action)
      if (!act) continue
      const who = names[String(action?.castId || '')] || text(action?.castId)
      actionParts.push(who ? `${who}：${act}` : act)
    }
    need('action', 'shot.action', actionParts.join('；'))
    need('endState', 'shot.endState', shot?.endState)
    if (formatFact(shot?.reaction, names, castOrder)) add('reaction', 'shot.reaction', shot.reaction, false, RULE_FRAMING_REF)
    if (formatFact(shot?.blocking, names, castOrder)) add('blocking', 'shot.blocking', shot.blocking, false, RULE_FRAMING_REF)
    if (formatFact(shot?.facing, names, castOrder)) add('facing', 'shot.facing', shot.facing, false, RULE_FRAMING_REF)
    if (formatFact(shot?.eyeline, names, castOrder)) add('eyeline', 'shot.eyeline', shot.eyeline, false, RULE_FRAMING_REF)
    if (formatFact(shot?.interaction, names, castOrder)) add('interaction', 'shot.interaction', shot.interaction, false, RULE_FRAMING_REF)
    need('lighting', 'shot.lighting', shot?.lighting)
    const negatives = Array.isArray(shot?.negatives)
      ? shot.negatives.map(item => scalar(item)).filter(Boolean).join('；')
      : formatFact(shot?.negatives, names, castOrder)
    need('negatives', 'shot.negatives', negatives)
    if (formatFact(shot?.dialogueAction, names, castOrder)) add('dialogueAction', 'shot.dialogueAction', shot.dialogueAction, false, RULE_FRAMING_REF)
    if (isPlainObject(shot?.subtext) || text(shot?.subtext) || Array.isArray(shot?.subtext)) {
      context('subtext', 'shot.subtext', shot.subtext, '潜文本只作表演依据，不写进画面散文，不要求原文引用')
    }
    const continuity = text(shot?.continuity) || 'cut'
    context('continuity', 'shot.continuity', continuity, '衔接方式只作生成与参考上下文，不写进画面散文，不要求原文引用')
    if (text(shot?.chainFrom)) context('chainFrom', 'shot.chainFrom', shot.chainFrom, RULE_CONTEXT_ONLY)

    const prevKey = text(shot?.chainFrom) || (['chain', 'match'].includes(continuity) ? prevEntry?.key || '' : '')
    if (continuity === 'chain') {
      const prevShot = prevKey ? byKey.get(prevKey)?.shot : null
      const prevLast = text(prevShot?.frames?.last)
      if (!prevKey) {
        add('previous-frame', 'shot.frames.last', '承接上一镜尾帧（前面没有镜头）', true)
        gaps.push('previousShot')
      } else {
        add('previous-frame', `shots.${prevKey}.frames.last`, `承接上一镜 ${prevKey} 尾帧${prevLast ? `：${path.basename(prevLast)}` : '（尚未截取，生成前复核）'}`, true)
        if (!prevLast) gaps.push(`shots.${prevKey}.frames.last`)
      }
    } else if (continuity === 'match' && prevKey) {
      const prevShot = prevKey ? byKey.get(prevKey)?.shot : null
      const prevLast = text(prevShot?.frames?.last)
      add('previous-frame', `shots.${prevKey}.frames.last`, `参考上一镜 ${prevKey} 尾帧${prevLast ? `：${path.basename(prevLast)}` : '（尚未截取）'}`, false, 'match 重新构图，尾帧只作连续性与空间参考，不要求原文引用尾帧锚点')
    }
    if (formatFact(shot?.beat, names, castOrder)) context('beat', 'shot.beat', shot.beat, '节拍编号只作节奏上下文，不写进画面散文，不要求原文引用')

    const seconds = Number(shot?.durationSec)
    if (Number.isFinite(seconds) && seconds > 0) context('duration', 'shot.durationSec', `${seconds}秒`, `时长约束：画面动作落在此秒数内，不要求写出“${seconds}秒”`)
    else gaps.push('shot.durationSec')

    const dialogue = Array.isArray(shot?.dialogue) ? shot.dialogue : []
    dialogue.forEach((line, index) => {
      const content = text(line?.text)
      if (!content) return
      const speaker = text(line?.speaker) || names[String(line?.castId || '')] || text(line?.castId)
      const token = line?.id ? `[[台词:${line.id}|${speaker}]]` : ''
      add('dialogue', `shot.dialogue.${index}`, `${speaker}${token ? `（${token}）` : ''}：${content}`, false, dialogueRule)
    })
    if (text(shot?.axisChangeReason)) context('note', 'shot.axisChangeReason', shot.axisChangeReason, '调度备注不进画面散文')
    if (text(shot?.durationNote)) context('note', 'shot.durationNote', shot.durationNote, '调度备注不进画面散文')
    if (text(shot?.production?.note)) context('note', 'shot.production.note', shot.production.note, '调度备注不进画面散文')
    if (shot?.notes != null) {
      const noteText = Array.isArray(shot.notes) ? shot.notes.map(scalar).filter(Boolean).join('；') : scalar(shot.notes)
      if (noteText) context('note', 'shot.notes', noteText, '备注不进画面散文')
    }

    shots.push({ shotKey: key, items, gaps, referenceBindings })
    markdown += `\n## ${key}\n\n`
    for (const item of items) {
      markdown += `- ${item.requiredForPrompt ? '[必填]' : '[说明]'} ${item.id}（${item.kind}）${item.source}：${item.text}${item.rule ? `（${item.rule}）` : ''}\n`
    }
    if (referenceBindings.length) {
      const list = referenceBindings.map(binding => binding.kind === 'audio'
        ? `台词（${binding.name}）：用 [[台词:台词ID|${binding.name}]]`
        : `${binding.token}（${binding.reason}）`).join('；')
      markdown += `- [必写标签] ${list} → ${RULE_REFERENCE}\n`
    }
    if (gaps.length) markdown += `\n缺口：${gaps.join('、')}\n`
  }

  return { ok: true, promptProfile, audioMode, warnings, shots, markdown }
}

async function main() {
  const args = await readArgs()
  let plan = args.plan && typeof args.plan === 'object' ? args.plan : null
  let planPath = ''
  if (!plan) {
    planPath = resolveWorkspacePath(args.planPath || 'production.json')
    if (!planPath || !fs.existsSync(planPath)) {
      exitJson({ ok: false, error: `制片计划不存在：${planPath || args.planPath || 'production.json'}。先运行 plan-build。` }, 1)
    }
    plan = readJson(planPath, null)
    if (!plan) exitJson({ ok: false, error: `制片计划无法解析：${planPath}` }, 1)
  }
  const result = buildShotBrief(plan, args)
  if (planPath) result.path = planPath
  exitJson(result)
}

function isMain() {
  if (!process.argv[1]) return false
  return path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()
}

if (isMain()) await main()
