import fs from 'node:fs'
import { exitJson, flattenShots, readArgs, readJson, resolveWorkspacePath, isPlainObject } from './lib.mjs'
import { promptHash, readPromptGate, writePromptGate } from './gates.mjs'
import { buildShotBrief, directingProblems } from './shot-brief.mjs'
import { normalizeStage, projectShot } from './stage.mjs'
import { adaptPromptDocument, isBusinessPrompt, normalizePromptProfile, validateVideoPrompt } from './video-prompt.mjs'
import { dialogueSignature, promptDocPlainText } from './prompt-doc.mjs'
import { collectRequiredReferences, referencePlaceholderProblems } from './prompt-refs.mjs'

const BANNED_WORDS = ['电影感', '氛围感', '张力', '高级感', '情绪到位', '感到', '似乎', '仿佛', '内心', '绝望', '犹豫地', '意识到', '回忆起', '暗自']
const READABLE_WORDS = ['写着', '显示着', '白底黑字', '黑底白字', '字幕', '标题是']
const NEGATION_WORDS = ['无', '没有', '不要', '禁止', '避免', '不可', '不得', '不写', '不出现', '不要求', '不能', '别', '未']
const EMPTY_QUOTES = ['画面', '镜头', '场景', '人物', '光线', '动作', '背景', '环境', '内容']
const PUNCT = /[\s，。！？、；：“”‘’（）…—·,.!?;:'"()\-]/g
const PRIMARY_KEYS = ['prompt', 'text', 'zh', 'quote', 'primary', 'original', 'source']

function norm(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function preview(value, max = 24) {
  const raw = norm(value)
  return raw.length > max ? `${raw.slice(0, max)}…` : raw
}

function coreLength(value) {
  return String(value || '').replace(PUNCT, '').length
}

function addUnique(list, value) {
  if (!list.includes(value)) list.push(value)
}

function promptMapOf(raw) {
  if (!raw) return null
  if (Array.isArray(raw)) {
    const map = new Map()
    for (const item of raw) {
      const key = String(item?.shotKey || item?.key || '')
      if (!key) continue
      map.set(key, typeof item === 'string' ? item : item?.prompt ?? item?.text ?? '')
    }
    return map
  }
  if (!isPlainObject(raw)) return null
  const map = new Map()
  for (const [key, value] of Object.entries(raw)) {
    map.set(String(key), typeof value === 'string' ? value : value?.prompt ?? value?.text ?? '')
  }
  return map
}

function quoteInfo(value) {
  if (value == null) return []
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed ? [trimmed] : []
  }
  if (typeof value === 'number' && Number.isFinite(value)) return [String(value)]
  if (Array.isArray(value)) return [...new Set(value.flatMap(item => quoteInfo(item)))]
  if (!isPlainObject(value)) return []
  let list = PRIMARY_KEYS.flatMap(key => (key in value ? quoteInfo(value[key]) : []))
  if (!list.length) list = Object.values(value).flatMap(item => quoteInfo(item))
  return [...new Set(list)]
}

function promptAuditText(content, profile) {
  const text = String(content ?? '')
  if (profile !== 'freevideo-h3') return text
  return text
    .replace(/<d\b[^>]*>[\s\S]*?<\/d>/gi, ' ')
    .replace(/^Reference pictures:.*$/gim, ' ')
    .replace(/<(?:Picture|Video|Audio)\s+[^<>\d][^<>]*>/gi, ' ')
    .replace(/^Dialogue timing:.*$/gim, ' ')
    .split(/\r?\n/)
    .map(line => line.replace(/^(integrated_multimodal_description|overall_soundscape|non_diegetic_music)\s*:\s*/i, ''))
    .join('\n')
}

function dialogueInnerTags(content) {
  const tags = new Set()
  for (const block of String(content ?? '').matchAll(/<d\b[^>]*>([\s\S]*?)<\/d>/gi)) {
    for (const tag of block[1].matchAll(/<\/?([A-Za-z][A-Za-z0-9 _-]*)\s*\/?>/g)) tags.add(`<${tag[1].trim()}>`)
  }
  return [...tags]
}

function escapeRegExp(value) {
  return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function anchorSideHits(content, anchor) {
  const label = String(anchor.label || '').trim()
  if (!label) return []
  const sides = new Set()
  const labelPattern = escapeRegExp(label)
  const after = new RegExp(`${labelPattern}\\s*(?:在|位于|站在|坐在|处于|落在|靠在|面向|朝向|转向|对着|走到|移到|退到)?\\s*(?:画面|画幅|镜头)?\\s*([左右])(?:侧|边|方|前|后|上|下|三分之一|二分之一|半)?`, 'g')
  const before = new RegExp(`(?:画面|画幅|镜头)?\\s*([左右])(?:侧|边|方|前|后|上|下|三分之一|二分之一|半)?\\s*(?:的)?\\s*${labelPattern}`, 'g')
  for (const regex of [after, before]) {
    for (const match of String(content).matchAll(regex)) sides.add(match[1])
  }
  return [...sides]
}

const EN_SIDE_WORD = 'left|right|center|centre|middle|center-left|left-center|centre-left|left-centre|center-right|right-center|mid-left|mid-right'
const EN_SIDE_TAIL = 'of\\s+the\\s+frame|of\\s+frame|foreground|midground|background|side|edge|third|half'
const EN_ALIAS_PREFIX_STOP = new Set(['in', 'at', 'on', 'of', 'to', 'from', 'and', 'with', 'the', 'a', 'an', 'near', 'beside', 'behind', 'against', 'while', 'as', 'where', 'then', 'his', 'her', 'their', 'its', 'left', 'right', 'center', 'centre', 'middle', 'foreground', 'midground', 'background', 'frame', 'edge', 'side', 'far', 'screen'])

function englishAliasesFor(rawPrompt, label) {
  const name = escapeRegExp(String(label || '').trim())
  if (!name || !String(rawPrompt || '').includes(label)) return []
  const out = []
  const seen = new Set()
  const tokenPattern = `<Picture\\s+${name}\\s*>|\\[\\[(?:场景|人物|道具):[^\\]|]*\\|${name}\\]\\]`
  const re = new RegExp(`([A-Za-z][A-Za-z'’-]*(?:[\\s-]+[A-Za-z][A-Za-z'’-]*){0,5})\\s*\\(?\\s*(?:${tokenPattern})\\s*\\)?`, 'gi')
  for (const match of String(rawPrompt || '').matchAll(re)) {
    const words = match[1].trim().split(/\s+/)
    while (words.length && EN_ALIAS_PREFIX_STOP.has(words[0].toLowerCase().replace(/[^a-z-]/g, ''))) words.shift()
    if (!words.length) continue
    const phrase = words.slice(-4).join(' ')
    const variants = [phrase, phrase.replace(/^the\s+/i, '')]
    for (const variant of variants) {
      const key = variant.toLowerCase()
      if (!variant || seen.has(key)) continue
      seen.add(key)
      out.push(variant)
    }
  }
  return out
}

function enSideSet(raw) {
  const word = String(raw || '').toLowerCase()
  if (/center-left|left-center|centre-left|left-centre|mid-left/.test(word)) return new Set(['中', '左'])
  if (/center-right|right-center|centre-right|right-centre|mid-right/.test(word)) return new Set(['中', '右'])
  if (/center|centre|middle/.test(word)) return new Set(['中'])
  if (/left/.test(word)) return new Set(['左'])
  if (/right/.test(word)) return new Set(['右'])
  return new Set()
}

function englishSideHits(content, alias) {
  const text = String(content || '')
  const aliasRe = new RegExp(`(?<![A-Za-z])${escapeRegExp(alias)}(?![A-Za-z])`, 'gi')
  const beforeRe = new RegExp(`(?:^|[^A-Za-z])(?:in|at|on|near)\\s+(?:the\\s+)?(?:(screen)\\s+)?(?:far\\s+)?(${EN_SIDE_WORD})(?:\\s+(?:${EN_SIDE_TAIL}))?\\s*,?\\s*(?:the\\s+)?$`, 'i')
  const afterRe = new RegExp(`\\b(?:(?:in|at|on|near)\\s+(the\\s+)?|(filling|occupying)\\s+(?:the\\s+)?)(?:(screen)\\s+)?(?:far\\s+)?(${EN_SIDE_WORD})(?:\\s+(${EN_SIDE_TAIL}))?`, 'gi')
  const out = []
  for (const match of text.matchAll(aliasRe)) {
    const at = match.index ?? 0
    const start = Math.max(0, at - 70)
    const end = Math.min(text.length, at + alias.length + 95)
    const rawBefore = text.slice(start, at)
    const rawAfter = text.slice(at + alias.length, end)
    let before = rawBefore
    let after = rawAfter
    const beforeBreak = Math.max(before.lastIndexOf('. '), before.lastIndexOf('; '), before.lastIndexOf('\n'))
    if (beforeBreak >= 0) before = before.slice(beforeBreak + 2)
    const afterBreak = after.search(/[.!?](?:\s|$)|;\s|\n/)
    if (afterBreak >= 0) after = after.slice(0, afterBreak + 1)
    const bm = before.match(beforeRe)
    if (bm) {
      const isCenter = /^(?:center|centre|middle)$/i.test(bm[2])
      const hasMarker = Boolean(bm[1]) || isCenter || new RegExp(`(?:${EN_SIDE_TAIL})\\s*,?\\s*(?:the\\s+)?$`, 'i').test(before)
      if (hasMarker) out.push({ word: bm[2], text: bm[2] })
    }
    for (const am of after.matchAll(afterRe)) {
      const prefix = after.slice(Math.max(0, (am.index ?? 0) - 28), am.index ?? 0)
      if (/(?:facing|faces|towards?|looking|glanc|gaz|turns?|steps?|walks?|moves?|drifts?|pans?|from|enters?|exits?|approach(?:es)?|backs?|withdraws?|goes?|comes?)\s*$/i.test(prefix)) continue
      const tail = after.slice((am.index ?? 0) + am[0].length, (am.index ?? 0) + am[0].length + 24)
      const isCenter = /^(?:center|centre|middle)$/i.test(am[4])
      const hasMarker = Boolean(am[1] || am[2] || am[3]) || Boolean(am[5]) || isCenter
      if (!hasMarker) continue
      if (!am[5] && !am[3] && !isCenter && !/^(?:in|at|on|near)\s+the\s+/i.test(am[0])) continue
      if (!am[5] && !/foreground|midground|background|side|edge|third|half|frame/i.test(tail) && !am[3] && !isCenter) continue
      out.push({ word: am[4], text: am[4] })
    }
  }
  return out
}

function spatialProblems(content, projection, label, rawPrompt = '') {
  const out = []
  if (!content.trim() || !projection) return out
  const endSides = new Map((projection.endAnchors || []).map(item => [item.ref, item.screen]))
  for (const anchor of projection.anchors || []) {
    if (!['左', '中', '右'].includes(anchor.screen)) continue
    const allowed = new Set([anchor.screen])
    const endSide = endSides.get(anchor.ref)
    if (endSide === '左' || endSide === '中' || endSide === '右') allowed.add(endSide)
    const hits = anchorSideHits(content, anchor)
    if (hits.length) {
      const wrong = hits.filter(side => !allowed.has(side))
      if (wrong.length) {
        const expected = [...allowed].join('/')
        out.push(`${label}方位与镜头表冲突：${anchor.label} 应在画面${expected}，正文写成画面${wrong[0]}`)
      }
    }
    const expectedText = [...allowed].join('/')
    for (const alias of englishAliasesFor(rawPrompt, anchor.label)) {
      for (const hit of englishSideHits(content, alias)) {
        const sides = enSideSet(hit.word)
        if (!sides.size) continue
        if (![...allowed].some(side => sides.has(side))) {
          out.push(`${label}方位与镜头表冲突：${anchor.label}（${alias}）应在画面${expectedText}，英文写成 ${hit.text}`)
        }
      }
    }
  }
  const axisSide = projection.camera?.axisSide
  if (axisSide) {
    for (const match of String(content).matchAll(/轴线\s*([AB])\s*侧?/g)) {
      if (match[1] !== axisSide) {
        out.push(`${label}轴线侧与镜头表冲突：camera.axisSide=${axisSide}，正文写成轴线${match[1]}侧`)
      }
    }
    for (const match of String(content).matchAll(/\baxis\s*(?:side\s*)?([AB])\b/gi)) {
      if (match[1].toUpperCase() !== axisSide) {
        out.push(`${label}轴线侧与镜头表冲突：camera.axisSide=${axisSide}，正文写成 axis ${match[1].toUpperCase()}`)
      }
    }
  }
  return [...new Set(out)]
}

function isNegated(sentence, word) {
  let from = 0
  while (true) {
    const index = sentence.indexOf(word, from)
    if (index < 0) return false
    const before = sentence.slice(Math.max(0, index - 10), index)
    for (const negation of NEGATION_WORDS) {
      const pos = before.lastIndexOf(negation)
      if (pos >= 0 && index - (Math.max(0, index - 10) + pos + negation.length) <= 6) return true
    }
    from = index + word.length
  }
}

function readableHits(content) {
  const hits = []
  const sentences = String(content).split(/[。！？!?；;\n]+/)
  for (const sentence of sentences) {
    if (sentence.includes('不可读')) continue
    for (const word of READABLE_WORDS) {
      if (!sentence.includes(word)) continue
      if (isNegated(sentence, word)) continue
      addUnique(hits, word)
    }
  }
  return hits
}

function quoteProblem(quote) {
  const normalized = norm(quote)
  if (!normalized) return '引用为空'
  const core = coreLength(normalized)
  if (core < 4) return `引用过短（有效字符 ${core} 个，至少 4 个）`
  if (EMPTY_QUOTES.includes(normalized.replace(PUNCT, ''))) return `引用空泛（只写“${normalized}”）`
  if (/^[\d\s.,:%+\-]+$/.test(normalized)) return '引用只有数字或符号'
  if (templateHits(normalized).length) return '引用是字段标签或模板片段，须引用自然句中的原句片段'
  return ''
}

function dialogueLeaks(shot, content) {
  const out = []
  const haystack = norm(content)
  for (const line of Array.isArray(shot?.dialogue) ? shot.dialogue : []) {
    const raw = String(line?.text || '').trim()
    if (!raw || coreLength(raw) < 6) continue
    const full = norm(raw)
    const stem = full.replace(/[，。！？、；：…—,.!?;:]+$/, '')
    if (haystack.includes(full) || (stem && stem !== full && haystack.includes(stem))) addUnique(out, raw)
  }
  return out
}

const TEMPLATE_LABEL_CN = [
  '画面描述', '画面形态', '画面参考', '场次气口', '场景陈设', '光色与光源', '镜头运动', '镜头目的', '道具状态', '出场人物',
  '画面', '构图', '景别', '机位', '焦段', '镜头', '运镜', '光色', '光源', '光线', '灯光', '色调', '色彩',
  '场景', '陈设', '氛围', '环境', '背景', '人物', '角色', '服装', '造型', '道具', '动作', '表演',
  '不得出现', '负向', '参考图', '参考', '台词', '对白', '声音', '环境声', '配乐', '时长', '空间', '轴线', '备注', '目的', '连续性', '衔接', '调度'
].sort((a, b) => b.length - a.length)
const TEMPLATE_LABEL_EN = [
  'shot size', 'shot type', 'camera movement', 'focal length', 'color temperature', 'colour temperature',
  'characters present', 'ambient sound', 'picture reference', 'prop state', 'camera', 'framing', 'composition', 'lens', 'movement',
  'lighting', 'light', 'color', 'colour', 'wardrobe', 'costume', 'props', 'scene', 'setting', 'environment', 'background',
  'atmosphere', 'mood', 'characters', 'cast', 'action', 'actions', 'performance', 'negative', 'negatives', 'avoid',
  'reference', 'references', 'dialogue', 'lines', 'duration', 'sound', 'soundscape', 'music', 'space', 'axis', 'blocking', 'continuity', 'style', 'note'
].sort((a, b) => b.length - a.length)
const TEMPLATE_FIELD_KEYS = new Set([
  'camera', 'shotsize', 'lens', 'movement', 'lighting', 'wardrobe', 'negatives', 'coverage', 'prompt',
  'refs', 'references', 'dialogue', 'duration', 'sound', 'music', 'stage', 'blocking', 'facing', 'eyeline', 'interaction', 'action', 'endstate', 'startstate'
])
const CN_LABEL_RE = new RegExp(`(?:^|[\\s。！？；;，,、\\n“”"'（(])(${TEMPLATE_LABEL_CN.map(escapeRegExp).join('|')})\\s*[:：]`, 'g')
const CN_BRACKET_RE = new RegExp(`[【\\[［<《]\\s*(?:${TEMPLATE_LABEL_CN.map(escapeRegExp).join('|')})\\s*[】\\]］>》]`, 'g')
const EN_LABEL_RE = new RegExp(`(?:^|[\\s.,;!?\\n"'(])(${TEMPLATE_LABEL_EN.map(escapeRegExp).join('|')})\\s*[:：=]`, 'gi')
const GENERIC_CN_LABEL_RE = /(?:^|[\s。！？；;，,\n])([\u4e00-\u9fff]{2,10})：/g
const ASCII_KEY_RE = /(?:^|[\s,;{])"?([a-zA-Z_][a-zA-Z0-9_]{2,24})"?\s*[:：=]\s*/g
const LIST_LINE_RE = /^\s*(?:[-*•·]|\d+[.、)])\s+\S/gm

function templateHits(content) {
  const text = String(content ?? '')
  const hits = []
  const cn = [...text.matchAll(CN_LABEL_RE)].map(match => match[1])
  const cnDistinct = [...new Set(cn)]
  if (cn.length >= 2) addUnique(hits, `字段标签（${cnDistinct.slice(0, 6).join('、')}）`)
  const brackets = [...text.matchAll(CN_BRACKET_RE)].map(match => match[0])
  if (brackets.length) addUnique(hits, `方括号标签（${brackets.slice(0, 4).join('')}）`)
  const en = [...text.matchAll(EN_LABEL_RE)].map(match => match[1])
  const enDistinct = [...new Set(en.map(item => item.toLowerCase()))]
  if (en.length >= 2) addUnique(hits, `英文标签（${enDistinct.slice(0, 6).join('、')}）`)
  const generic = [...new Set([...text.matchAll(GENERIC_CN_LABEL_RE)].map(match => match[1]))]
  if (generic.length >= 4) addUnique(hits, `冒号字段清单（${generic.slice(0, 6).join('、')}）`)
  const keys = [...new Set([...text.matchAll(ASCII_KEY_RE)].map(match => match[1].toLowerCase()))]
  const fieldHits = keys.filter(key => TEMPLATE_FIELD_KEYS.has(key))
  if (keys.length >= 3 || fieldHits.length >= 1) addUnique(hits, `字段键名（${(fieldHits.length ? fieldHits : keys).slice(0, 6).join('、')}）`)
  const listLines = (text.match(LIST_LINE_RE) || []).length
  if (listLines >= 3) addUnique(hits, `条目符号列表（${listLines} 行）`)
  return hits
}

function repetitionProblems(content) {
  const out = []
  const collect = (parts, minChars, label) => {
    const seen = new Map()
    for (const part of parts) {
      const key = part.replace(PUNCT, '')
      if (key.length < minChars) continue
      seen.set(key, (seen.get(key) || 0) + 1)
    }
    for (const [key, count] of seen) {
      if (count >= 2) out.push(`${label}重复 ${count} 次（「${preview(key, 16)}」）`)
    }
  }
  collect(String(content).split(/[。！？!?；;\n]+/), 8, '同镜同句')
  collect(String(content).split(/[，,；;。！？!?\n]+/), 12, '同镜同分句')
  return out
}

function similarityText(value) {
  return String(value ?? '').replace(/[\s，。！？、；：“”‘’（）…—·,.!?;:'"()\-\[\]【】《》<>]/g, '')
}

function shingles(value, size = 8) {
  const set = new Set()
  for (let index = 0; index + size <= value.length; index += 1) set.add(value.slice(index, index + size))
  return set
}

function crossShotProblems(records) {
  const targets = records
    .map(record => ({ record, text: similarityText(record.similarityPrompt ?? record.prompt) }))
    .filter(item => item.text.length >= 40)
  if (targets.length < 2) return
  // 开头雷同：多镜前 8 字一致且占比过半。
  const openings = new Map()
  for (const item of targets) {
    const key = item.text.slice(0, 8)
    if (key.length < 8) continue
    if (!openings.has(key)) openings.set(key, [])
    openings.get(key).push(item)
  }
  const minGroup = targets.length <= 2 ? 2 : Math.max(3, Math.ceil(targets.length * 0.5))
  for (const [key, group] of openings) {
    if (group.length < minGroup) continue
    for (const item of group) {
      item.record.errors.push(`各镜开头雷同（前 8 字「${key}」在 ${group.length} 镜复用），疑似模板或脚本拼接；每镜须独立撰写`)
    }
  }
  // 成对重合度：8 字片段包含率过半视为同模板复用。
  const sets = targets.map(item => shingles(item.text, 8))
  for (let a = 0; a < targets.length; a += 1) {
    for (let b = a + 1; b < targets.length; b += 1) {
      if (targets[a].text.length < 60 || targets[b].text.length < 60) continue
      let shared = 0
      for (const shingle of sets[a]) if (sets[b].has(shingle)) shared += 1
      const containment = shared / Math.max(1, Math.min(sets[a].size, sets[b].size))
      if (shared < 20 || containment < 0.5) continue
      const percent = Math.round(containment * 100)
      targets[a].record.errors.push(`与镜头 ${targets[b].record.shotKey} 正文重合度 ${percent}%，疑似模板复用；每镜须独立撰写`)
      targets[b].record.errors.push(`与镜头 ${targets[a].record.shotKey} 正文重合度 ${percent}%，疑似模板复用；每镜须独立撰写`)
    }
  }
  for (const record of records) record.errors = [...new Set(record.errors)]
}

function recordReviews(args) {
  const raw = args.reviews ?? args.review
  const reviews = isPlainObject(raw) ? raw : null
  if (!reviews || !Object.keys(reviews).length) {
    exitJson({ ok: false, error: 'mode=review 需要 reviews:{shotKey:{passed,issues?}} 或 {shotKey:true}' }, 1)
  }
  const gate = readPromptGate(args.gatePath)
  const errors = []
  const shots = {}
  for (const [shotKey, value] of Object.entries(reviews)) {
    const entry = gate.shots[shotKey]
    const passed = value === true || (isPlainObject(value) && (value.passed === true || value.ok === true || value.verdict === 'pass'))
    const issues = isPlainObject(value)
      ? (Array.isArray(value.issues) ? value.issues.map(item => norm(item)).filter(Boolean) : (value.issue ? [norm(value.issue)] : []))
      : []
    if (!entry) {
      errors.push(`镜头 ${shotKey} 没有 prompt-audit 记录，先运行 prompt-audit 再记录独立审读`)
      shots[shotKey] = { ok: false, reviewed: false }
      continue
    }
    if (entry.auditOk !== true) {
      errors.push(`镜头 ${shotKey} 的 prompt-audit 未通过，不能记录独立审读`)
      entry.reviewed = false
      shots[shotKey] = { ok: false, reviewed: false }
      continue
    }
    entry.reviewedAt = new Date().toISOString()
    if (passed && !issues.length) {
      entry.reviewed = true
      entry.issues = []
      shots[shotKey] = { ok: true, reviewed: true }
    } else {
      entry.reviewed = false
      entry.issues = (issues.length ? issues : ['独立审读未通过']).slice(0, 10)
      errors.push(`镜头 ${shotKey} 独立审读未通过：${entry.issues.join('；')}；按意见重写后重跑 prompt-audit 并再审`)
      shots[shotKey] = { ok: false, reviewed: false, issues: entry.issues }
    }
  }
  const file = writePromptGate(gate, args.gatePath)
  const ok = errors.length === 0
  exitJson({ ok, mode: 'review', gatePath: file, shots, errors }, ok ? 0 : 1)
}

async function main() {
  const args = await readArgs()
  if (args.mode === 'review' || ((args.reviews || args.review) && args.coverage === undefined)) {
    recordReviews(args)
    return
  }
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
  if (!isPlainObject(args.coverage)) {
    exitJson({ ok: false, error: 'coverage 必填：{shotKey:{itemId:"终稿原文引用"}}；每条 requiredForPrompt 事实必须在终稿提示词中有原文引用。' }, 1)
  }
  const promptProfile = normalizePromptProfile(args.promptProfile, normalizePromptProfile(plan.promptProfile, 'generic'))
  const audioMode = String(args.audioMode ?? plan.audioMode ?? '').trim()

  const brief = buildShotBrief(plan, args)
  if (!brief.shots.length) {
    exitJson({ ok: false, error: '没有匹配的镜头', warnings: brief.warnings, shots: [] }, 1)
  }

  const allShots = flattenShots(plan)
  const byKey = new Map(allShots.map(entry => [entry.key, entry]))
  const castNames = Object.fromEntries((plan.cast || []).map(item => [String(item?.id || ''), String(item?.name || item?.id || '')]))
  const promptsMap = promptMapOf(typeof args.prompts === 'string' ? readJson(args.prompts, null) : args.prompts)
  const shots = []
  const records = []
  const warnings = brief.warnings.filter(item => !/directing/.test(item))

  for (const briefShot of brief.shots) {
    const shotKey = briefShot.shotKey
    const entry = byKey.get(shotKey) || { shot: {}, scene: {} }
    const shot = entry.shot || {}
    const scene = entry.scene || {}
    const errors = []
    const shotWarnings = []
    const missing = []
    const unverified = []

    for (const problem of directingProblems(scene.directing)) {
      if (problem === '缺少 directing') errors.push(`场次 ${scene.key || '?'} 缺少 directing`)
      else errors.push(`场次 ${scene.key || '?'} 的 ${problem}`)
    }

    const prompt = promptsMap && promptsMap.has(shotKey)
      ? String(promptsMap.get(shotKey) ?? '')
      : String(shot?.video?.prompt ?? '')
    const primaryEmpty = !prompt.trim()
    if (primaryEmpty) errors.push(`镜头 ${shotKey} 提示词为空`)
    const businessPrompt = isBusinessPrompt(prompt)
    const castContext = (Array.isArray(plan.cast) ? plan.cast : []).map(item => ({ id: String(item?.id || ''), name: String(item?.name || item?.id || ''), kind: String(item?.kind || '') }))
    const docContext = { cast: castContext, dialogueLines: shot.dialogue || [] }
    const requiredRefs = collectRequiredReferences(plan, scene, shot, {
      names: castNames,
      shotIndex: Array.isArray(scene?.shots) ? Math.max(0, scene.shots.findIndex(item => item === shot)) : 0,
      promptProfile,
      audioMode
    })
    let finalPrompt = prompt
    if (businessPrompt) {
      const pictureRefs = requiredRefs
        .filter(binding => binding.kind === 'picture')
        .map(binding => ({ name: binding.name, label: binding.name, kind: binding.role === 'scene' ? 'scene' : binding.role === 'prop' ? 'prop' : 'cast', view: '' }))
      const audioBindings = requiredRefs
        .filter(binding => binding.kind === 'audio')
        .map((binding, index) => ({ castId: binding.castId, name: binding.name, audioIndex: index + 1, tag: `<Audio ${index + 1}>` }))
      const adapted = adaptPromptDocument(prompt, {
        profile: promptProfile,
        audioMode,
        cast: castContext,
        dialogueLines: shot.dialogue || [],
        refs: pictureRefs,
        audioBindings,
        startIndex: 1
      })
      for (const error of adapted.errors) errors.push(`镜头 ${shotKey} ${error}`)
      for (const warning of adapted.warnings) if (warning) shotWarnings.push(warning)
      finalPrompt = adapted.prompt
    }
    const validation = validateVideoPrompt(finalPrompt, {
      profile: promptProfile,
      audioMode,
      dialogueLines: shot.dialogue || [],
      requireAudioMode: true
    })
    for (const error of validation.errors) errors.push(`镜头 ${shotKey} ${error}`)
    for (const warning of validation.warnings) if (warning) shotWarnings.push(warning)
    const auditContent = businessPrompt
      ? promptDocPlainText(prompt, docContext, { dialogue: 'none' })
      : promptAuditText(prompt, promptProfile)
    const missingRefs = []
    if (promptProfile === 'freevideo-h3' || businessPrompt) {
      const refProblems = referencePlaceholderProblems(prompt, requiredRefs, docContext)
      if (refProblems.mode === 'doc') {
        for (const item of refProblems.missing) {
          missingRefs.push(item)
          errors.push(`镜头 ${shotKey} 缺少必写标签 ${item}；按 shot-brief 的 [必写标签] 填写业务标签，不手写模型语法`)
        }
        for (const item of refProblems.unknown) {
          errors.push(`镜头 ${shotKey} 的标签 ${item} 没有对应的实际参考绑定；按 shot-brief 的 [必写标签] 填写，不引用未绑定的图、人物、道具或台词`)
        }
        for (const reason of refProblems.broken || []) {
          errors.push(`镜头 ${shotKey} 标签失效：${reason}；重新插入有效标签`)
        }
      } else {
        for (const placeholder of refProblems.missing) {
          missingRefs.push(placeholder)
          errors.push(`镜头 ${shotKey} 缺少参考引用 ${placeholder}：实际发送的场景/人物/道具图片与 native 音色参考必须在提示词里被引用`)
        }
        for (const placeholder of refProblems.unknown) {
          errors.push(`镜头 ${shotKey} 的引用 ${placeholder} 没有对应的实际参考绑定；只引用已绑定的图或音色`)
        }
      }
    }

    const innerTags = dialogueInnerTags(finalPrompt)
    if (innerTags.length) {
      shotWarnings.push(`<d> 内出现未文档化标记：${innerTags.join('、')}；H3 只保证 <d> 内为语言标签与逐字台词，停顿/咳嗽等请写到 <d> 外动作句或 overall_soundscape`)
    }

    const checkProse = (label, content) => {
      if (!content.trim()) return
      const banned = BANNED_WORDS.filter(word => content.includes(word))
      if (banned.length) errors.push(`镜头 ${shotKey} ${label}含禁词：${banned.join('、')}`)
      const readable = readableHits(content)
      if (readable.length) errors.push(`镜头 ${shotKey} ${label}出现可读文字要求：${readable.join('、')}`)
      for (const leak of dialogueLeaks(shot, content)) {
        errors.push(`镜头 ${shotKey} ${label}出现台词原文：${preview(leak)}`)
      }
      const template = templateHits(content)
      if (template.length) errors.push(`镜头 ${shotKey} ${label}${template.join('；')}，疑似模板/脚本拼装：提示词与 coverage 只能逐镜手写，禁止用脚本或模板生成，需逐镜整段重写`)
      for (const problem of repetitionProblems(content)) {
        errors.push(`镜头 ${shotKey} ${label}${problem}，疑似模板/脚本拼装，需整段重写`)
      }
    }
    checkProse('提示词', auditContent)

    const stage = normalizeStage(scene?.stage)
    if (!stage) {
      errors.push(`镜头 ${shotKey} 缺少场次舞台 scene.stage；先补 stage 与镜头 camera/state，再重跑 shot-brief 写提示词`)
    } else {
      const shotIndex = Array.isArray(scene?.shots) ? scene.shots.findIndex(item => item === shot) : 0
      const projection = projectShot(scene, shot, castNames, shotIndex < 0 ? 0 : shotIndex)
      for (const gap of projection.gaps || []) errors.push(`镜头 ${shotKey} 空间缺口：${gap.text}`)
      if (projection.camera && !projection.camera.aim) errors.push(`镜头 ${shotKey} 的 camera 缺少 aim`)
      if (projection.camera && stage.axis && !projection.camera.axisSide) errors.push(`镜头 ${shotKey} 的 camera 缺少 axisSide`)
      const emptyShot = briefShot.items.some(item => item.id.endsWith(':shot.context.empty'))
      if (!emptyShot && (!projection.state || !Object.keys(projection.state.start || {}).length)) errors.push(`镜头 ${shotKey} 缺少人物起态 state.start`)
      for (const problem of spatialProblems(auditContent, projection, '提示词', prompt)) errors.push(`镜头 ${shotKey} ${problem}`)
    }

    const coverageEntry = isPlainObject(args.coverage[shotKey]) ? args.coverage[shotKey] : {}
    if (args.coverage[shotKey] != null && !isPlainObject(args.coverage[shotKey])) {
      shotWarnings.push(`镜头 ${shotKey} 的 coverage 必须是对象`)
    }
    const knownIds = new Set(briefShot.items.map(item => item.id))
    const unknownIds = Object.keys(coverageEntry).filter(id => !knownIds.has(id))
    if (unknownIds.length) shotWarnings.push(`coverage 含未知事实项：${unknownIds.slice(0, 5).join('、')}${unknownIds.length > 5 ? ` 等 ${unknownIds.length} 项` : ''}`)

    const normPrompt = norm(businessPrompt ? auditContent : prompt)
    const primaryUsage = new Map()
    const noteUsage = (map, quote) => {
      const key = norm(quote)
      if (!key) return
      map.set(key, (map.get(key) || 0) + 1)
    }
    const checkQuoteQuality = (label, item, quote) => {
      const problem = quoteProblem(quote)
      if (problem) {
        errors.push(`镜头 ${shotKey} ${label}引用无效：${item.id}「${preview(quote)}」${problem}`)
        return false
      }
      return true
    }
    for (const item of briefShot.items.filter(one => one.requiredForPrompt)) {
      const rawCoverage = coverageEntry[item.id]
      const primaryQuotes = quoteInfo(rawCoverage)
      if (!primaryQuotes.length) {
        addUnique(missing, item.id)
        errors.push(`镜头 ${shotKey} 缺少覆盖引用：${item.id}（${item.kind}）`)
      } else {
        const quote = primaryQuotes[0]
        noteUsage(primaryUsage, quote)
        if (checkQuoteQuality('提示词', item, quote)) {
          if (!primaryEmpty && !primaryQuotes.some(one => normPrompt.includes(norm(one)))) {
            addUnique(unverified, item.id)
            errors.push(`镜头 ${shotKey} 引用不在提示词原文：${item.id}「${preview(quote)}」`)
          }
        }
      }
    }
    const reportRepeats = (label, usage) => {
      for (const [quote, count] of usage) {
        if (count >= 3) errors.push(`镜头 ${shotKey} ${label}同一引用「${preview(quote)}」被用于 ${count} 个必填项，请按各项事实分别写原文引用`)
      }
    }
    reportRepeats('', primaryUsage)

    const gapNotes = [...new Set(briefShot.gaps.filter(gap => !gap.startsWith('scene.directing')))]
    if (gapNotes.length) shotWarnings.push(`事实缺口：${gapNotes.join('、')}`)

    records.push({
      shotKey,
      prompt,
      dialogueHash: promptHash(dialogueSignature(shot.dialogue || [], { cast: plan.cast || [] })),
      similarityPrompt: auditContent,
      errors,
      warnings: shotWarnings,
      missing,
      missingRefs,
      unverified
    })
  }

  crossShotProblems(records)
  const gate = readPromptGate(args.gatePath)
  for (const record of records) {
    const hash = promptHash(record.prompt)
    const dialogueHash = record.dialogueHash
    const previous = gate.shots[record.shotKey]
    const samePrompt = Boolean(previous && previous.promptHash === hash
      && normalizePromptProfile(previous.profile, 'generic') === promptProfile
      && String(previous.audioMode || '') === audioMode
      && (previous.dialogueHash == null || String(previous.dialogueHash) === dialogueHash))
    const auditOk = record.errors.length === 0
    gate.shots[record.shotKey] = {
      promptHash: hash,
      dialogueHash,
      profile: promptProfile,
      audioMode,
      auditOk,
      reviewed: samePrompt && previous.auditOk === true && auditOk ? previous.reviewed === true : false,
      issues: samePrompt && auditOk && previous.reviewed === true && Array.isArray(previous.issues) ? previous.issues : [],
      updatedAt: new Date().toISOString()
    }
    shots.push({
      shotKey: record.shotKey,
      ok: auditOk,
      errors: record.errors,
      warnings: record.warnings,
      missing: record.missing,
      missingRefs: record.missingRefs,
      unverified: record.unverified
    })
  }
  const gatePath = writePromptGate(gate, args.gatePath)

  const ok = shots.every(shot => shot.ok)
  const payload = { ok, promptProfile, audioMode, shots, gatePath }
  if (warnings.length) payload.warnings = warnings
  if (planPath) payload.path = planPath
  exitJson(payload, ok ? 0 : 1)
}

await main()
