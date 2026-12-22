// 视频提示词终稿规范与模型标签适配的唯一实现：应用与流水线脚本共用。
import { finiteStartMs, hasPromptTokens, isPromptDocument, liveCastName, parsePromptDoc, resolvePromptDocContext, resolveTokenParts } from './prompt-doc.mjs'

export const FREEVIDEO_PROMPT_PROFILE = 'freevideo-h3'
export const GENERIC_PROMPT_PROFILE = 'generic'
export const VIDEO_PROMPT_PROFILES = [FREEVIDEO_PROMPT_PROFILE, GENERIC_PROMPT_PROFILE]

export const DEFAULT_VIDEO_TAG_SYNTAX = {
  image: '<Picture {n}>',
  video: '<Video {n}>',
  audio: '<Audio {n}>'
}

const NO_TAGS = { image: null, video: null, audio: null }
const SECTIONS = ['integrated_multimodal_description', 'overall_soundscape', 'non_diegetic_music']
const REFERENCE_SECTIONS = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music']
const ALL_FREVIDEO_SECTIONS = [...new Set([...SECTIONS, ...REFERENCE_SECTIONS])]
const REFERENCE_HEADER_RE = /^(subject_definitions|summary|retention_analysis|detailed_description)\s*:/i
const DIALOGUE_BLOCK = /<d\b[^>]*>[\s\S]*?<\/d>/gi
const SPEAKER_TAG = /\(\s*S\d+\s*\)/i
const SEMANTIC_TAG = /<(Picture|Video|Audio)\s+([^<>\d][^<>]*)>/gi
const DOC_TOKEN_RE = /\[\[(场景|人物|道具|台词):([^\]]+)\]\]/g

export function normalizePromptProfile(value, fallback = '') {
  const raw = String(value ?? '').trim().toLowerCase()
  if (VIDEO_PROMPT_PROFILES.includes(raw)) return raw
  return fallback
}

export function promptProfileForProtocol(protocol) {
  return String(protocol || '').trim().toLowerCase() === 'freevideo' ? FREEVIDEO_PROMPT_PROFILE : GENERIC_PROMPT_PROFILE
}

export function tagSyntaxForPromptProfile(profile) {
  return normalizePromptProfile(profile) === FREEVIDEO_PROMPT_PROFILE ? { ...DEFAULT_VIDEO_TAG_SYNTAX } : { ...NO_TAGS }
}

export function tagSyntaxOrDefault(tagSyntax) {
  if (!tagSyntax || typeof tagSyntax !== 'object') return { ...DEFAULT_VIDEO_TAG_SYNTAX }
  const image = typeof tagSyntax.image === 'string' && tagSyntax.image.trim() ? tagSyntax.image.trim() : null
  const video = typeof tagSyntax.video === 'string' && tagSyntax.video.trim() ? tagSyntax.video.trim() : null
  const audio = typeof tagSyntax.audio === 'string' && tagSyntax.audio.trim() ? tagSyntax.audio.trim() : null
  if (!image && !video && !audio) return { ...DEFAULT_VIDEO_TAG_SYNTAX }
  return { image, video, audio }
}


export function normalizeDialogueLines(lines) {
  return (Array.isArray(lines) ? lines : [])
    .map(line => ({
      speaker: String(line?.speaker || line?.castId || '').trim(),
      text: String(line?.text || '').trim(),
      startMs: finiteStartMs(line?.startMs)
    }))
    .filter(line => line.text)
}

export function parseFreeVideoSections(raw) {
  const lines = String(raw ?? '').split(/\r?\n/)
  const isReference = lines.some(line => REFERENCE_HEADER_RE.test(line.trim()))
  const keys = isReference ? REFERENCE_SECTIONS : SECTIONS
  const sections = { dialogue: [] }
  for (const key of ALL_FREVIDEO_SECTIONS) sections[key] = []
  const headers = {}
  for (const key of ALL_FREVIDEO_SECTIONS) headers[key] = 0
  const order = []
  const headerLines = []
  const headerRe = new RegExp(`^(${keys.join('|')})\\s*:\\s*(.*)$`, 'i')
  let current = keys[0]
  let sawHeader = false
  lines.forEach((line, lineIndex) => {
    const trimmed = line.trim()
    const match = headerRe.exec(trimmed)
    if (match) {
      current = match[1].toLowerCase()
      headers[current] += 1
      order.push(current)
      headerLines.push(lineIndex)
      sawHeader = true
      if (match[2].trim()) sections[current].push(match[2].trim())
      return
    }
    if (!sawHeader) {
      sections[current].push(line)
      return
    }
    sections[current].push(line)
  })
  for (const key of ALL_FREVIDEO_SECTIONS) sections[key] = sections[key].join('\n').trim()
  sections.dialogue = sections.dialogue.filter(Boolean)
  const missingBlankBefore = []
  for (let index = 1; index < headerLines.length; index += 1) {
    const prevLine = lines[headerLines[index] - 1]
    if (prevLine == null || prevLine.trim() !== '') {
      missingBlankBefore.push([order[index - 1], order[index]])
    }
  }
  return { sections, headers, order, missingBlankBefore, format: isReference ? 'reference' : 'base' }
}

function isDialogueLine(line) {
  DIALOGUE_BLOCK.lastIndex = 0
  const hasD = DIALOGUE_BLOCK.test(line)
  DIALOGUE_BLOCK.lastIndex = 0
  return hasD || SPEAKER_TAG.test(line)
}

function escapeRegExp(value) {
  return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function validateVideoPrompt(raw, options = {}) {
  const profile = normalizePromptProfile(options.profile, GENERIC_PROMPT_PROFILE)
  const audioMode = options.audioMode === 'native' ? 'native' : ''
  const requireAudioMode = options.requireAudioMode !== false
  const warnings = []
  const errors = []
  const original = String(raw ?? '').trim()
  if (!original) return { ok: false, errors: ['提示词为空'], warnings, nativeDialogue: false, profile, audioMode }
  let nativeDialogue = false
  if (profile === FREEVIDEO_PROMPT_PROFILE) {
    const markdownHeading = original.split(/\r?\n/).map(line => line.trim()).find(line => /^#{1,6}\s+\S/.test(line))
    if (markdownHeading) errors.push(`FreeVideo 终稿不得包含 Markdown 标题：${markdownHeading.slice(0, 40)}`)
    const { sections, headers, order, missingBlankBefore, format } = parseFreeVideoSections(original)
    const required = format === 'reference' ? REFERENCE_SECTIONS : SECTIONS
    for (const key of required) {
      if (!headers[key]) errors.push(`缺少 FreeVideo 段名「${key}:」`)
      else if (headers[key] > 1) errors.push(`FreeVideo 段名「${key}:」重复出现 ${headers[key]} 次`)
    }
    if (required.every(key => headers[key] === 1) && order.some((key, index) => key !== required[index])) {
      errors.push(`FreeVideo 段名顺序不对：应为 ${required.map(key => `${key}:`).join(' → ')}；当前为 ${order.map(key => `${key}:`).join(' → ')}`)
    }
    if (format === 'reference') {
      for (const [prev, next] of missingBlankBefore) {
        errors.push(`FreeVideo 段名「${prev}:」与「${next}:」之间缺少空行`)
      }
      if (headers.subject_definitions && !sections.subject_definitions) errors.push('subject_definitions 为空')
      if (headers.summary && !sections.summary) errors.push('summary 为空')
      if (headers.retention_analysis && !sections.retention_analysis) errors.push('retention_analysis 为空')
      if (headers.detailed_description && !sections.detailed_description) errors.push('detailed_description 为空')
    } else if (headers.integrated_multimodal_description && !sections.integrated_multimodal_description) {
      errors.push('integrated_multimodal_description 为空')
    }
    if (headers.overall_soundscape && !sections.overall_soundscape) errors.push('overall_soundscape 为空')
    if (headers.non_diegetic_music && !sections.non_diegetic_music) errors.push('non_diegetic_music 为空（没有配乐写 N/A）')
    if (requireAudioMode && !audioMode) errors.push('FreeVideo 提示词尚未绑定视频原声（native）；请在制片工作台顶栏通道菜单选择支持原生带声的视频通道')
    const dialogueBlocks = [...original.matchAll(/<d\b[^>]*>([\s\S]*?)<\/d>/gi)].map(match => match[1])
    nativeDialogue = dialogueBlocks.length > 0 || SPEAKER_TAG.test(original)
    const outsideDialogue = original
      .replace(DIALOGUE_BLOCK, ' ')
      // 台词块前的说话人姓名与音色引用是专有名词，允许保留中文（含“群声（背景板）”这类括号名）；英文正文仍不允许夹中文
      .replace(/[一-鿿·（）()【】]{1,24}\s*\(\s*S\d+\s*\)\s*says(?:\s+with\s+the\s+voice\s+timbre\s+of\s*<Audio\s+\d+>)?\s*:/gi, ' ')
      .replace(SEMANTIC_TAG, ' ')
    if (/[\u4e00-\u9fff]/.test(outsideDialogue)) {
      const found = [...new Set(outsideDialogue.match(/[一-鿿]+/g) || [])].slice(0, 4)
      errors.push(`FreeVideo 正文应使用英文，发现中文「${found.join('、')}」；中文只能放在 <d>[Chinese] 台词</d> 内，正文里的人名/标签用拼音、英文或语义标签`)
    }
    const expectedDialogue = normalizeDialogueLines(options.dialogueLines)
    if (expectedDialogue.length) {
      if (!dialogueBlocks.length) errors.push('提示词缺少 <d> 结构化台词；逐句台词必须在生成时写入终稿')
      for (const line of expectedDialogue) {
        if (!dialogueBlocks.some(block => block.replace(/\s+/g, ' ').includes(line.text.replace(/\s+/g, ' ')))) {
          errors.push(`提示词缺少台词或未放进 <d>：${line.text.slice(0, 24)}`)
        }
      }
      const starts = expectedDialogue.map(line => line.startMs).filter(value => value != null && value >= 0)
      if (starts.length) {
        const firstSec = (Math.min(...starts) / 1000).toFixed(1)
        if (!new RegExp(`Dialogue timing:[^\\n]*starts at\\s+${escapeRegExp(firstSec)}s`, 'i').test(original)) {
          errors.push(`缺少与台词起始时间一致的 Dialogue timing（首句 ${firstSec}s）`)
        }
      }
    } else if (nativeDialogue) {
      errors.push('无台词镜不应包含 <d> 或 (S1) 台词标签')
    }
    if (dialogueBlocks.length) {
      const inner = []
      for (const block of dialogueBlocks) {
        for (const match of block.matchAll(/<\/?([A-Za-z][A-Za-z0-9 _-]*)\s*\/?>/g)) {
          const tag = `<${match[1].trim()}>`
          if (!inner.includes(tag)) inner.push(tag)
        }
      }
      if (inner.length) warnings.push(`<d> 内出现未文档化标记：${inner.join('、')}；H3 只保证 <d> 内为语言标签与逐字台词`)
    }
  } else {
    const expectedDialogue = normalizeDialogueLines(options.dialogueLines)
    if (expectedDialogue.length) {
      const haystack = original.replace(/\s+/g, ' ')
      for (const line of expectedDialogue) {
        if (!haystack.includes(line.text.replace(/\s+/g, ' '))) {
          errors.push(`提示词缺少台词：${line.text.slice(0, 24)}`)
        }
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings, nativeDialogue, profile, audioMode }
}

export function referenceLegendLabel(ref) {
  const kind = String(ref?.kind || '').trim().toLowerCase()
  if (kind === 'scene') return 'scene reference'
  if (kind === 'prop') return 'prop reference'
  if (kind === 'cast' || kind === 'role' || kind === 'character') return 'character reference'
  if (kind === 'frame') return "previous shot's last frame (same-scene continuity reference)"
  return 'reference image'
}

function formatTag(template, n) {
  return String(template || '').replace(/\{n\}/g, String(n))
}

function appendReferenceLegend(prompt, legend) {
  const lines = String(prompt).split(/\r?\n/)
  const headerIndex = lines.findIndex(line => /^integrated_multimodal_description\s*:/i.test(line.trim()))
  if (headerIndex < 0) return `${prompt}\n${legend}`
  let insertAt = lines.length
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    if (/^(overall_soundscape|non_diegetic_music)\s*:/i.test(lines[index].trim())) {
      insertAt = index
      break
    }
  }
  const before = lines.slice(0, insertAt)
  while (before.length && before[before.length - 1].trim() === '') before.pop()
  const after = lines.slice(insertAt)
  const merged = `${before.join('\n')}\n${legend}`
  return after.length ? `${merged}\n\n${after.join('\n')}` : merged
}

/**
 * 只做模型专有标签适配：语义占位 <Picture 名字>/<Audio 名字> 换成实际编号标签，
 * 按参考顺序生成图例；不改写、不翻译、不追加正文。
 */
export function resolvePromptTags(raw, options = {}) {
  const original = String(raw ?? '')
  let prompt = original
  const refs = (Array.isArray(options.refs) ? options.refs : [])
    .map((item, index) => ({
      name: String(item?.name || '').trim(),
      label: String(item?.label || item?.name || '').trim(),
      kind: String(item?.kind || '').trim(),
      view: String(item?.view || '').trim(),
      index
    }))
    .filter(item => item.name || item.label)
  const audioBindings = (Array.isArray(options.audioBindings) ? options.audioBindings : [])
    .map((item, index) => ({
      name: String(item?.name || item?.castId || '').trim(),
      castId: String(item?.castId || '').trim(),
      audioIndex: Number.isFinite(Number(item?.audioIndex)) ? Number(item.audioIndex) : index + 1,
      tag: String(item?.tag || '').trim()
    }))
    .filter(item => item.name || item.castId)
  const tagSyntax = tagSyntaxOrDefault(options.tagSyntax)
  const startIndex = Number.isFinite(Number(options.startIndex)) ? Number(options.startIndex) : 1
  const errors = []
  const warnings = []
  let usedPlaceholders = false

  prompt = prompt.replace(SEMANTIC_TAG, (full, kindRaw, nameRaw) => {
    const kind = String(kindRaw || '').toLowerCase()
    const name = String(nameRaw || '').trim()
    if (!name) return full
    if (kind === 'audio') {
      const index = audioBindings.findIndex(item => item.name === name || item.castId === name)
      if (index < 0) {
        errors.push(`音色标签 <Audio ${name}> 找不到对应的参考音频绑定`)
        return full
      }
      usedPlaceholders = true
      const binding = audioBindings[index]
      const n = Number.isFinite(Number(binding.audioIndex)) ? Number(binding.audioIndex) : index + 1
      const template = tagSyntax.audio || DEFAULT_VIDEO_TAG_SYNTAX.audio
      return binding.tag && /\{n\}/.test(binding.tag) ? formatTag(binding.tag, n) : formatTag(template, n)
    }
    const index = refs.findIndex(item => item.name === name || item.label === name)
    if (index < 0) {
      errors.push(`${kindRaw} 标签 <${kindRaw} ${name}> 找不到对应的参考图`)
      return full
    }
    usedPlaceholders = true
    const n = startIndex + index
    const template = kind === 'video'
      ? (tagSyntax.video || DEFAULT_VIDEO_TAG_SYNTAX.video)
      : (tagSyntax.image || DEFAULT_VIDEO_TAG_SYNTAX.image)
    return formatTag(template, n)
  })

  const hasNumericTag = /<(?:Picture|Video|Image)\s*\d+>|@(?:Image|Video)\d+/i.test(prompt)
  const hasLegend = /Reference pictures:/i.test(prompt)
  let legendAdded = false
  if (!hasLegend && refs.length >= 2 && (usedPlaceholders || !hasNumericTag)) {
    let out = prompt
    if (!usedPlaceholders && !hasNumericTag) {
      const inserts = []
      for (const ref of refs) {
        const needle = ref.name
        if (!needle) continue
        const at = out.indexOf(needle)
        if (at < 0) continue
        const template = tagSyntax.image || DEFAULT_VIDEO_TAG_SYNTAX.image
        inserts.push({ at: at + needle.length, text: `(${formatTag(template, startIndex + ref.index)})` })
      }
      for (const insert of inserts.sort((a, b) => b.at - a.at)) {
        out = `${out.slice(0, insert.at)}${insert.text}${out.slice(insert.at)}`
      }
    }
    const template = tagSyntax.image || DEFAULT_VIDEO_TAG_SYNTAX.image
    const items = refs.map((ref, index) => {
      const label = referenceLegendLabel(ref)
      const view = ref.view ? ` (${ref.view} view)` : ''
      return `${formatTag(template, startIndex + index)} = ${label}${view}`
    })
    const frameNote = refs.some(ref => ref.kind === 'frame')
      ? " The frame picture only anchors the previous shot's framing, light and blocking. "
      : ' '
    const legend = `Reference pictures: ${items.join('; ')}.${frameNote}Each picture only fixes the pictured person, scene or prop; keep different people's faces distinct.`
    prompt = appendReferenceLegend(out, legend)
    legendAdded = true
  }

  return { prompt, errors, warnings, changed: prompt !== original, legendAdded, usedPlaceholders }
}

function castListOf(options) {
  const list = Array.isArray(options?.cast) ? options.cast : Array.isArray(options?.castList) ? options.castList : []
  return list.map(item => ({
    id: String(item?.id ?? item?.castId ?? '').trim(),
    name: String(item?.name ?? item?.label ?? '').trim(),
    kind: String(item?.kind ?? '').trim().toLowerCase()
  })).filter(item => item.id || item.name)
}


function freeVideoSubjectDescription(subject) {
  const kind = String(subject?.kind || '').trim().toLowerCase()
  if (kind === 'scene') return 'the scene reference: the location, set layout and lighting shown in the reference picture'
  if (kind === 'prop') return 'the prop reference: the object shown in the reference picture'
  if (kind === 'frame') return "the previous shot's last frame (same-scene continuity reference): the framing, light and blocking shown in the reference picture"
  if (!subject?.pictureNo) return 'an off-screen speaker: a character heard in this shot'
  const view = subject.view ? ` (${subject.view} view)` : ''
  return `a character reference${view}: the person shown in the reference picture`
}

function freeVideoRetentionDetail(subject) {
  const kind = String(subject?.kind || '').trim().toLowerCase()
  if (kind === 'scene') return 'the set layout, lighting and background details follow the reference picture.'
  if (kind === 'prop') return "the object's shape, color and surface details follow the reference picture."
  if (kind === 'frame') return "the previous shot's framing, light and blocking follow the reference picture."
  if (!subject?.pictureNo) return 'identity and appearance follow the written description.'
  return "the person's identity, hair, clothing and accessories follow the reference picture."
}

function freeVideoSummarySentence(text) {
  let value = String(text || '').replace(/\s+/g, ' ').trim().replace(/^\[Shot\s+\d+\]\s*/i, '')
  if (value.length > 240) {
    const limit = 237
    const head = value.slice(0, limit)
    let cutAt = -1
    for (const match of head.matchAll(/[.!?。！？](?=\s|$)/g)) {
      if ((match.index ?? 0) >= 60) cutAt = (match.index ?? 0) + 1
    }
    if (cutAt < 0) {
      for (const match of head.matchAll(/[,;:，；：](?=\s|$)/g)) {
        if ((match.index ?? 0) >= 60) cutAt = (match.index ?? 0) + 1
      }
    }
    if (cutAt > 0) {
      const body = head.slice(0, cutAt).replace(/[.!?。！？,;:，；：]+$/u, '').trim()
      value = `${body}...`
    } else {
      const space = head.lastIndexOf(' ')
      const body = (space > 0 ? head.slice(0, space) : head).trim()
      value = `${body}...`
    }
  }
  return value
}

function speakerIndexMap(dialogueLines, cast) {
  const map = new Map()
  let next = 1
  for (const line of Array.isArray(dialogueLines) ? dialogueLines : []) {
    if (!String(line?.text || '').trim()) continue
    const castId = String(line?.castId || '').trim()
    const speaker = liveCastName(cast, castId, String(line?.speaker || '').trim())
    const key = castId || speaker
    if (!key || map.has(key)) continue
    map.set(key, `S${next}`)
    next += 1
  }
  return map
}

/**
 * 将业务提示词文档（# 画面 / # 环境声 / # 配乐 + 语义标签）确定性适配为通道终稿。
 * 只负责：段名、台词块、音色/画面标签、编号与图例；不改写正文、不翻译。
 */
export function adaptPromptDocument(raw, options = {}) {
  const source = String(raw ?? '')
  const profile = normalizePromptProfile(options.profile, GENERIC_PROMPT_PROFILE)
  const cast = castListOf(options)
  const dialogueLines = (Array.isArray(options.dialogueLines) ? options.dialogueLines : [])
    .map(line => ({
      id: String(line?.id || '').trim(),
      castId: String(line?.castId || '').trim(),
      speaker: String(line?.speaker || '').trim(),
      text: String(line?.text || '').trim(),
      startMs: finiteStartMs(line?.startMs)
    }))
    .filter(line => line.text)
  const dialogueById = new Map(dialogueLines.filter(line => line.id).map(line => [line.id, line]))
  const speakerMap = speakerIndexMap(dialogueLines, cast)
  const errors = []
  const warnings = []
  const context = { cast, dialogueLines }
  const doc = resolvePromptDocContext(source, context)
  for (const item of doc.broken) errors.push(item.reason || `标签失效：${item.token || item.label || ''}`)
  for (const name of doc.unknownSections || []) {
    errors.push(`业务提示词包含不支持的段名「# ${name}」；只允许 # 画面/# 环境声/# 配乐 与手动覆盖 # subject_definitions/# summary/# retention_analysis`)
  }
  const manualNames = Object.entries(doc.manual).filter(([, value]) => value !== null).map(([key]) => key)
  if (manualNames.length) warnings.push(`已使用手动覆盖段：${manualNames.join('、')}`)
  const usedDialogueIds = new Set()
  const usedPictureTags = []
  const startIndex = Number.isFinite(Number(options.startIndex)) ? Number(options.startIndex) : 1
  const refCandidates = (Array.isArray(options.refs) ? options.refs : [])
    .map(item => ({
      name: String(item?.name || '').trim(),
      label: String(item?.label || item?.name || '').trim(),
      kind: String(item?.kind || '').trim(),
      view: String(item?.view || '').trim()
    }))
    .filter(item => item.name || item.label)
    .map((item, index) => ({ ...item, index, subjectNo: index + 1, pictureNo: startIndex + index }))
  const audioBindings = (Array.isArray(options.audioBindings) ? options.audioBindings : [])
    .map((item, index) => ({
      name: String(item?.name || '').trim(),
      castId: String(item?.castId || '').trim(),
      audioIndex: Number.isFinite(Number(item?.audioIndex)) ? Number(item.audioIndex) : index + 1,
      tag: String(item?.tag || '').trim()
    }))
    .filter(item => item.name || item.castId)
  const useReferenceFormat = profile === FREEVIDEO_PROMPT_PROFILE && refCandidates.length > 0
  const castNameOf = (castId = '') => cast.find(item => item.id === castId)?.name || String(castId || '')
  const findSubjectNo = (...names) => {
    const wanted = names.map(value => String(value || '').trim()).filter(Boolean)
    if (!wanted.length) return 0
    return refCandidates.find(item => wanted.includes(item.name) || wanted.includes(item.label))?.subjectNo || 0
  }
  const findSubjectNoByCast = (castId, fallbackName = '') => findSubjectNo(castNameOf(castId), fallbackName, castId)
  const audioBySubjectNo = new Map()
  const extraSubjects = []
  if (useReferenceFormat) {
    for (const binding of audioBindings) {
      let subjectNo = findSubjectNoByCast(binding.castId, binding.name)
      if (!subjectNo) {
        subjectNo = refCandidates.length + extraSubjects.length + 1
        extraSubjects.push({
          subjectNo,
          name: binding.name || castNameOf(binding.castId),
          label: binding.name || castNameOf(binding.castId),
          kind: 'role',
          view: '',
          pictureNo: 0
        })
      }
      const list = audioBySubjectNo.get(subjectNo) || []
      list.push({ ...binding, subjectNo })
      audioBySubjectNo.set(subjectNo, list)
    }
  }
  const referenceSubjects = [...refCandidates, ...extraSubjects]
  const voiceIndexByCast = new Map()
  for (let index = 0; index < audioBindings.length; index += 1) {
    const item = audioBindings[index]
    if (!item.castId || voiceIndexByCast.has(item.castId)) continue
    voiceIndexByCast.set(item.castId, item.audioIndex)
  }
  const boundVoiceSpeakers = new Set()
  const audioTagTemplate = typeof options.tagSyntax?.audio === 'string' && options.tagSyntax.audio
    ? options.tagSyntax.audio
    : DEFAULT_VIDEO_TAG_SYNTAX.audio
  const missingRefReported = new Set()

  const speakerTagOf = (castId, name) => {
    const roleName = castNameOf(castId)
    for (const key of [castId, roleName, name].filter(Boolean)) {
      const tag = speakerMap.get(key)
      if (tag) return tag
    }
    return ''
  }

  const renderTokens = content => {
    let out = ''
    let cursor = 0
    DOC_TOKEN_RE.lastIndex = 0
    const textValue = String(content ?? '')
    for (const match of textValue.matchAll(DOC_TOKEN_RE)) {
      const at = match.index ?? 0
      out += textValue.slice(cursor, at)
      const resolved = resolveTokenParts(match[1], match[2], context)
      if (!resolved) {
        out += match[0]
      } else if (resolved.broken) {
        out += match[0]
      } else if (resolved.kind === 'dialogue') {
        const line = dialogueById.get(resolved.lineId) || dialogueById.get(resolved.id)
        if (!line) {
          errors.push(`台词标签找不到对应台词：${resolved.token || match[0]}`)
          out += match[0]
        } else {
          usedDialogueIds.add(line.id)
          const castId = line.castId
          const speakerName = liveCastName(cast, castId, line.speaker || resolved.speaker || castId)
          const speakerTag = speakerMap.get(castId || speakerName) || 'S1'
          if (profile === FREEVIDEO_PROMPT_PROFILE) {
            if (useReferenceFormat) {
              const speakerNo = findSubjectNoByCast(castId, speakerName)
              const speakerRef = speakerNo ? `<Subject ${speakerNo}>` : speakerName
              out += `${speakerRef} (${speakerTag}) says: <d>[Chinese] ${line.text}</d>`
            } else {
              const voiceIndex = castId ? voiceIndexByCast.get(castId) : null
              const voiceTag = voiceIndex && !boundVoiceSpeakers.has(castId)
                ? formatTag(audioTagTemplate, voiceIndex)
                : ''
              if (voiceTag) boundVoiceSpeakers.add(castId)
              out += `${speakerName} (${speakerTag}) says${voiceTag ? ` with the voice timbre of ${voiceTag}` : ''}: <d>[Chinese] ${line.text}</d>`
            }
          } else {
            out += `${speakerName}：${line.text}`
          }
        }
      } else {
        const refIndex = refCandidates.findIndex(item => item.name === resolved.label || item.label === resolved.label || item.name === resolved.id)
        if (refIndex < 0) {
          const refKey = `${resolved.kind}:${resolved.id}`
          if (!missingRefReported.has(refKey)) {
            missingRefReported.add(refKey)
            const roleName = resolved.kind === 'scene' ? '场景' : resolved.kind === 'cast' ? '人物' : '道具'
            const assetName = resolved.kind === 'scene' ? '定场图' : '参考图'
            errors.push(`${roleName}「${resolved.label}」（${resolved.id}）暂无${assetName}，请先补齐再生成`)
          }
          out += `<missing ${String(resolved.id || '').includes(':') ? resolved.id : `${resolved.kind}:${resolved.id}`}>`
        } else {
          usedPictureTags.push(resolved)
          out += useReferenceFormat
            ? `<Subject ${refCandidates[refIndex].subjectNo}>`
            : (profile === FREEVIDEO_PROMPT_PROFILE ? `<Picture ${resolved.label}>` : resolved.label)
        }
      }
      cursor = at + match[0].length
    }
    out += textValue.slice(cursor)
    return out
  }

  const visual = renderTokens(doc.sections.visual)
  const soundscape = renderTokens(doc.sections.soundscape)
  const music = renderTokens(doc.sections.music)

  if (profile === FREEVIDEO_PROMPT_PROFILE) {
    const starts = dialogueLines.map(line => line.startMs).filter(value => Number.isFinite(value) && value >= 0)
    let outVisual = visual.trim()
    if (starts.length) {
      const firstSec = (Math.min(...starts) / 1000).toFixed(1)
      outVisual = `${outVisual}\nDialogue timing: the first line starts at ${firstSec}s.`.trim()
    }
    if (useReferenceFormat) {
      if (!/^\[Shot\s+\d+\]/i.test(outVisual)) outVisual = `[Shot 1] ${outVisual}`
      const definitionLines = []
      const retentionLines = []
      for (const subject of referenceSubjects) {
        const description = freeVideoSubjectDescription(subject)
        definitionLines.push(subject.pictureNo
          ? `<Subject ${subject.subjectNo}> is ${description}. <Picture ${subject.pictureNo}> shows its appearance.`
          : `<Subject ${subject.subjectNo}> is ${description}.`)
        retentionLines.push(`<Subject ${subject.subjectNo}> (appears in [Shot 1]): fully_preserved - ${freeVideoRetentionDetail(subject)}`)
      }
      for (const subject of referenceSubjects) {
        for (const binding of audioBySubjectNo.get(subject.subjectNo) || []) {
          const tag = speakerTagOf(binding.castId, binding.name)
          definitionLines.push(`<Audio ${binding.audioIndex}> is the voice-timbre reference for <Subject ${subject.subjectNo}>${tag ? ` (${tag})` : ''}.`)
          retentionLines.push(`<Audio ${binding.audioIndex}>: reference - the target references the voice timbre of <Audio ${binding.audioIndex}> for <Subject ${subject.subjectNo}>'s lines.`)
        }
      }
      const manualDefinitions = doc.manual.subject_definitions !== null
        ? renderTokens(doc.manual.subject_definitions).trim()
        : ''
      const manualSummary = doc.manual.summary !== null
        ? renderTokens(doc.manual.summary).trim()
        : ''
      const manualRetention = doc.manual.retention_analysis !== null
        ? renderTokens(doc.manual.retention_analysis).trim()
        : ''
      if (doc.manual.subject_definitions !== null) {
        warnings.push('手动 subject_definitions 中的 <Subject N> / <Picture N> / <Audio N> 编号需与本次参考清单顺序自行核对；固定三段正文仍只写语义标签')
      }
      const summary = `[reference generation${audioBindings.length ? ' + audio reference' : ''}] ${freeVideoSummarySentence(outVisual)}`
      const prompt = [
        'subject_definitions:',
        manualDefinitions || definitionLines.join('\n'),
        '',
        'summary:',
        manualSummary || summary,
        '',
        'retention_analysis:',
        manualRetention || retentionLines.join('\n'),
        '',
        'detailed_description:',
        outVisual,
        '',
        'overall_soundscape:',
        soundscape.trim(),
        '',
        'non_diegetic_music:',
        music.trim() || 'N/A'
      ].join('\n')
      const maxSubjectNo = referenceSubjects.length
      const invalidSubjects = [...new Set([...prompt.matchAll(/<Subject\s+(\d+)>/gi)]
        .map(match => Number(match[1]))
        .filter(value => !Number.isInteger(value) || value < 1 || value > maxSubjectNo))]
      if (invalidSubjects.length) {
        errors.push(`终稿引用了不存在的主体编号：${invalidSubjects.map(value => `<Subject ${value}>`).join('、')}；本次主体编号 1–${maxSubjectNo}`)
      }
      return { ok: errors.length === 0, prompt, errors, warnings, changed: prompt !== source, legendAdded: false, isDoc: true, usedDialogueIds: [...usedDialogueIds], usedPictureTags }
    }
    const prompt = [
      'integrated_multimodal_description:',
      outVisual,
      'overall_soundscape:',
      soundscape.trim(),
      'non_diegetic_music:',
      music.trim() || 'N/A'
    ].join('\n')
    const adapted = resolvePromptTags(prompt, {
      refs: options.refs,
      audioBindings: options.audioBindings,
      tagSyntax: options.tagSyntax || tagSyntaxForPromptProfile(profile),
      startIndex: options.startIndex
    })
    errors.push(...adapted.errors)
    warnings.push(...adapted.warnings)
    return { ok: errors.length === 0, prompt: adapted.prompt, errors, warnings, changed: adapted.changed, legendAdded: adapted.legendAdded, isDoc: true, usedDialogueIds: [...usedDialogueIds], usedPictureTags }
  }

  const parts = [visual, soundscape, music].map(item => item.trim()).filter(Boolean)
  const prompt = parts.join('\n\n')
  return {
    ok: errors.length === 0,
    prompt,
    errors,
    warnings,
    changed: prompt !== source,
    isDoc: true,
    usedDialogueIds: [...usedDialogueIds],
    usedPictureTags
  }
}

export function isBusinessPrompt(raw) {
  return isPromptDocument(raw) || hasPromptTokens(raw)
}
