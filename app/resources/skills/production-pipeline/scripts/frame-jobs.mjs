import fs from 'node:fs'
import path from 'node:path'
import { exitJson, imageShape, readArgs, readJson, shortHash, writeJson, requirePlanGate } from './lib.mjs'

const args = await readArgs()
const planPath = path.resolve(args.planPath || 'production.json')
let plan = args.plan
if (!plan) {
  if (!fs.existsSync(planPath)) exitJson({ ok: false, error: `制片计划不存在：${planPath}；先运行 plan-build。` }, 1)
  plan = readJson(planPath)
}
requirePlanGate(planPath, plan)
const assets = args.assets && typeof args.assets === 'object' ? args.assets : {}
const planCast = new Map((plan.cast || []).map(item => [String(item.id || ''), item]))
const frames = assets.frames && typeof assets.frames === 'object' ? assets.frames : {}
const characters = assets.characters && typeof assets.characters === 'object' ? assets.characters : {}
const props = assets.props && typeof assets.props === 'object' ? assets.props : {}
const scenes = assets.scenes && typeof assets.scenes === 'object' ? assets.scenes : {}
const videoJobs = args.videoJobs && typeof args.videoJobs === 'object' ? args.videoJobs : {}
const shape = imageShape(plan.aspectRatio, plan.resolution)
const tier = args.tier === 'high' ? 'high' : 'standard'
const jobs = []
const reused = []
const chains = []
const warnings = []
let previousKey = null

for (const episode of plan.episodes || []) {
  for (const scene of episode.scenes || []) {
    previousKey = null
    for (const shot of scene.shots || []) {
      const shotKey = String(shot.key || '')
      const frame = frames[shotKey] || {}
      const continuity = String(shot.continuity || (previousKey ? 'chain' : 'cut'))
      const firstPath = plainPath(frame.first)
      if (firstPath) {
        reused.push({ shotKey, slot: 'first', path: firstPath, reason: '已有首帧' })
      } else if (continuity === 'chain') {
        const fromKey = String(shot.chainFrom || previousKey || '')
        const previousValue = frames[fromKey]?.last
        const jobId = normalizeJobId(videoJobs[fromKey]) || normalizeJobId(previousValue)
        const previousLast = plainPath(previousValue)
        if (jobId) {
          chains.push({ shotKey, fromShot: fromKey, fromJob: jobId, frame: 'last' })
        } else if (previousLast) {
          reused.push({ shotKey, slot: 'first', path: previousLast, reason: `沿用 ${fromKey} 尾帧` })
          chains.push({ shotKey, fromShot: fromKey, path: previousLast, frame: 'last' })
        } else {
          warnings.push(`${shotKey} 连镜缺少上一镜（${fromKey || '无'}）的视频任务或尾帧；连续性无保证，请先补齐上一镜`)
          if (shot.firstFrame?.existing) warnings.push(`${shotKey} 首帧是素材库相对路径（${shot.firstFrame.existing}），需先导出上一镜尾帧并写入 assets.frames.${fromKey}.last`)
        }
      } else if (continuity === 'match') {
        const fromKey = String(shot.chainFrom || previousKey || '')
        const previousLast = plainPath(frames[fromKey]?.last)
        const prompt = cleanFramePrompt(shot, shot.firstFrame?.prompt || shot.screenplay || shot.video?.prompt || '')
        if (!previousLast) {
          warnings.push(`${shotKey} 是同场剪辑，但上一镜（${fromKey || '无'}）没有已导出尾帧或视频任务；无法用尾帧改图，请先导出上一镜尾帧`)
        } else if (!prompt) {
          warnings.push(`${shotKey} 是同场剪辑，但缺少 firstFrame.prompt，无法描述新景别/角度`)
        } else {
          const tone = sceneTone(scene)
          jobs.push({ type: 'first', shotKey, args: framePayload(tone && !prompt.includes('场次氛围') ? `${prompt}
${tone}` : prompt, { images: [previousLast] }, shotKey) })
          chains.push({ shotKey, fromShot: fromKey, mode: 'match', path: previousLast })
        }
      } else if (shot.firstFrame?.existing) {
        warnings.push(`${shotKey} 首帧是素材库相对路径（${shot.firstFrame.existing}），需先导出到工作区并写入 assets.frames.${shotKey}.first`)
      } else if (shot.firstFrame?.people?.length) {
        const payload = composePayload(shot, scene, shotKey)
        if (payload) {
          jobs.push({ type: 'first', shotKey, args: payload })
        }
      } else if (shot.firstFrame?.images?.length) {
        const images = resolveImages(shot.firstFrame.images, `${shotKey} 首帧 images`)
        const basePrompt = cleanFramePrompt(shot, shot.firstFrame.prompt || shot.screenplay || shot.video?.prompt || '')
        const tone = sceneTone(scene)
        const prompt = tone && basePrompt && !basePrompt.includes('场次氛围') ? `${basePrompt}
${tone}` : basePrompt
        if (!images.length || !prompt) {
          warnings.push(`${shotKey} 首帧 images 无法解析或缺少提示词，已跳过`)
        } else {
          jobs.push({ type: 'first', shotKey, args: framePayload(prompt, { images }, shotKey) })
        }
      } else {
        warnings.push(`${shotKey} 没有首帧来源（existing / people / images / chain）`)
      }

      if (plainPath(frame.last)) {
        reused.push({ shotKey, slot: 'last', path: plainPath(frame.last), reason: '已有尾帧' })
      } else if (shot.lastFrame?.existing) {
        warnings.push(`${shotKey} 尾帧是素材库相对路径（${shot.lastFrame.existing}），需先导出到工作区并写入 assets.frames.${shotKey}.last`)
      } else if (shot.lastFrame?.prompt) {
        const firstSource = plainPath(frame.first) || plainPath(frames[shot.chainFrom || previousKey]?.last)
        if (!firstSource) {
          warnings.push(`${shotKey} 尾帧需要首帧作参考，但当前没有可用的首帧文件；等上一镜视频生成后从尾帧导出再生成`)
        } else {
          const prompt = cleanFramePrompt(shot, shot.lastFrame.prompt)
          jobs.push({ type: 'last', shotKey, args: framePayload(prompt, { images: [firstSource] }, `${shotKey}-last`) })
        }
      }
      previousKey = shotKey
    }
  }
}

const outPath = args.outPath ? path.resolve(args.outPath) : null
if (outPath) writeJson(outPath, { jobs, reused, chains, warnings })
exitJson({ ok: true, jobs, reused, chains, warnings, total: jobs.length, shape, outPath })

function composePayload(shot, scene, shotKey) {
  const size = String(shot.direction?.shotSize || shot.firstFrame?.size || shot.coverage || '')
  return imagesPayload(shot, scene, shotKey, /特写|近景|中近|头部|面部|脸部/.test(size))
}

function imagesPayload(shot, scene, shotKey, closeish) {
  const castMeta = args.cast && typeof args.cast === 'object' ? args.cast : {}
  const refs = []
  const seen = new Set()
  const add = (value, label) => {
    const file = plainPath(value)
    if (!file || seen.has(file)) return
    seen.add(file)
    refs.push({ file, label })
  }
  add(scenes[scene.sceneCastId], '场景空间与陈设')
  for (const ref of shot.video?.references || []) {
    if (ref?.kind !== 'prop') continue
    const castId = String(ref.castId || '')
    const meta = castMeta[castId] && typeof castMeta[castId] === 'object' ? castMeta[castId] : {}
    const label = String(meta.name || castId)
    if (!plainPath(valueOf(props[castId]))) { warnings.push(`${shotKey} 缺少道具参考图：${castId}`); continue }
    add(valueOf(props[castId]), `道具「${label}」的外观`)
  }
  const labels = []
  for (const person of shot.firstFrame.people || []) {
    const castId = String(person.castId || '')
    const meta = (castMeta[castId] && typeof castMeta[castId] === 'object' ? castMeta[castId] : null) || planCast.get(castId) || {}
    const name = String(meta.name || '').trim() || castId
    const gender = String(meta.gender || '').trim() || String(meta.voiceSpec || '').split('·')[0].trim()
    const look = String(meta.look || meta.appearance || '').trim()
    const wardrobe = scene?.wardrobe && scene.wardrobe[castId] ? String(scene.wardrobe[castId]).trim() : ''
    labels.push(`${name}${gender ? `（${gender}）` : ''}${look ? `，${look}` : ''}${wardrobe ? `；本场服装：${wardrobe}` : ''}`)
    const file = characterPath(characters[castId], closeish)
    if (file) add(file, `人物「${name}」的身份与外貌`)
    else warnings.push(`${shotKey} 缺少人物参考图：${castId}`)
  }
  if (!refs.length && !labels.length) {
    warnings.push(`${shotKey} 首帧没有可用的场景图、道具或人物描述，已跳过`)
    return null
  }
  const base = cleanFramePrompt(shot, shot.firstFrame.prompt || shot.screenplay || shot.video?.prompt || '')
  const prompt = [base, referenceHint(refs, labels)].filter(Boolean).join('\n')
  const images = refs.slice(0, 8).map(item => item.file)
  if (refs.length > 8) warnings.push(`${shotKey} 参考图 ${refs.length} 张，超过 8 张上限；仅传前 8 张`)
  return framePayload(prompt, images.length ? { images } : {}, shotKey)
}

function sceneTone(scene) {
  if (!scene) return ''
  const look = scene.look && typeof scene.look === 'object' ? scene.look : {}
  const tempo = { fast: '快', medium: '中', slow: '慢' }[String(scene.tempo || '')] || ''
  return [
    scene.tone ? `场次氛围：${scene.tone}` : '',
    tempo ? `节奏：${tempo}` : '',
    look.palette ? `色彩：${look.palette}` : '',
    look.keyLight ? `主光：${look.keyLight}` : '',
    look.camera ? `镜头能量：${look.camera}` : ''
  ].filter(Boolean).join('；')
}

function referenceHint(refs, labels) {
  const parts = refs.map((ref, index) => `参考图${index + 1}锁定${ref.label}`)
  if (labels.length) parts.push(`画面人物：${labels.join('、')}`)
  parts.push('参考图只锁定身份、道具与场景特征；动作、朝向、构图按文字描述自然重构，不照搬参考图排版；人物锚点与服装以本行文字为准，不新增、不删除衣物层次')
  return parts.join('；') + '。'
}

function cleanFramePrompt(shot, text) {
  let out = String(text || '')
  for (const line of shot.dialogue || []) {
    const speaker = String(line.speaker || '').trim()
    const body = String(line.text || '').trim()
    if (body) out = out.split(body).join('')
    if (speaker) out = out.split(`${speaker}：`).join('')
  }
  return out
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^(备注|目的|轴线|起手|落点|反应|调度|转场)[：:]/.test(line))
    .join('\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

function framePayload(prompt, media, label) {
  const payload = {
    prompt,
    tier,
    label: `frame-${label}`,
    metadata: { shotKey: label, project: plan.title || '' },
    ref: `gs-${shortHash(JSON.stringify({ label, prompt, media, shape, tier }))}`,
    wait: 25
  }
  Object.assign(payload, shape)
  return Object.assign(payload, media)
}

function resolveImages(list, label) {
  const out = []
  const seen = new Set()
  for (const item of list) {
    const raw = String(item || '')
    if (!raw) continue
    let file = ''
    if (raw.startsWith('cast:')) {
      const castId = raw.slice(5)
      file = characterPath(characters[castId], false)
      if (!file) { warnings.push(`${label} 的 cast:${castId} 没有角色参考图`); continue }
    } else {
      file = plainPath(raw)
      if (!file) { warnings.push(`${label} 的图片不存在：${raw}`); continue }
    }
    if (seen.has(file)) continue
    seen.add(file)
    out.push(file)
  }
  if (out.length > 8) { warnings.push(`${label} 参考图 ${out.length} 张，超过 8 张上限；仅传前 8 张`); return out.slice(0, 8) }
  return out
}

function characterPath(entry, closeish) {
  if (!entry) return ''
  if (typeof entry === 'string') {
    warnings.push('角色参考图只有一张且未标注视图；请按 head/front/side/back 逐张补齐后重跑，拼图不能作为叙事帧参考')
    return ''
  }
  if (typeof entry !== 'object') return ''
  const order = closeish ? ['head', 'front', 'side', 'back'] : ['front', 'head', 'side', 'back']
  for (const key of order) {
    const value = entry[key]
    const file = typeof value === 'string' ? value : value && typeof value === 'object' ? String(value.path || value.file || '') : ''
    if (file) return file.trim()
  }
  return String(entry.path || entry.file || '').trim()
}

function valueOf(entry) {
  if (!entry) return ''
  if (typeof entry === 'string') return entry
  if (typeof entry === 'object') return String(entry.path || entry.file || '')
  return ''
}

function plainPath(value) {
  if (value && typeof value === 'object') return plainPath(value.path || value.file || '')
  let raw = String(value || '').trim()
  if (!raw) return ''
  if (/^out[\/]/i.test(raw)) raw = raw.slice(4)
  const abs = path.resolve(raw)
  return fs.existsSync(abs) ? abs : ''
}

function normalizeJobId(value) {
  if (!value) return ''
  if (typeof value === 'string') return /^j[0-9a-f]{12}$/.test(value) ? value : ''
  const id = String(value.id || value.jobId || value.job || value.from_job || '')
  return /^j[0-9a-f]{12}$/.test(id) ? id : ''
}