// 视频提示词终稿规范与模型标签适配的唯一实现：应用与流水线脚本共用。
import { hasPromptTokens, isPromptDocument, parsePromptDoc, resolvePromptDocContext, resolveTokenParts } from './prompt-doc.mjs'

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
const DIALOGUE_BLOCK = /<d\b[^>]*>[\s\S]*?<\/d>/gi
const SPEAKER_TAG = /\(\s*S\d+\s*\)/i
const SILENT_HINT = /no\s+(?:audible\s+)?(?:speech|dialogue|voices?)|silent\s+performance/i
const NO_SPEECH = /no\s+(?:speech|dialogue|voices?)/i
const NO_CAPTION = /no\s+subtitles|no\s+captions/i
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

function finiteStartMs(value) {
  if (value == null || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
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
  const sections = {
    integrated_multimodal_description: [],
    overall_soundscape: [],
    non_diegetic_music: [],
    dialogue: []
  }
  const headers = { integrated_multimodal_description: 0, overall_soundscape: 0, non_diegetic_music: 0 }
  let current = 'integrated_multimodal_description'
  let sawHeader = false
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    const match = /^(integrated_multimodal_description|overall_soundscape|non_diegetic_music)\s*:\s*(.*)$/i.exec(trimmed)
    if (match) {
      current = match[1].toLowerCase()
      headers[current] += 1
      sawHeader = true
      if (match[2].trim()) sections[current].push(match[2].trim())
      continue
    }
    if (!sawHeader) {
      sections.integrated_multimodal_description.push(line)
      continue
    }
    if (current !== 'integrated_multimodal_description' && (isDialogueLine(trimmed) || /^Dialogue timing\s*:/i.test(trimmed))) {
      sections.dialogue.push(trimmed)
      continue
    }
    sections[current].push(line)
  }
  for (const key of SECTIONS) sections[key] = sections[key].join('\n').trim()
  sections.dialogue = sections.dialogue.filter(Boolean)
  return { sections, headers }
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
  const audioMode = options.audioMode === 'native' || options.audioMode === 'post' ? options.audioMode : ''
  const requireAudioMode = options.requireAudioMode !== false
  const warnings = []
  const errors = []
  const original = String(raw ?? '').trim()
  if (!original) return { ok: false, errors: ['提示词为空'], warnings, nativeDialogue: false, profile, audioMode }
  let nativeDialogue = false
  if (profile === FREEVIDEO_PROMPT_PROFILE) {
    const { sections, headers } = parseFreeVideoSections(original)
    for (const key of SECTIONS) {
      if (!headers[key]) errors.push(`缺少 FreeVideo 段名「${key}:」`)
      else if (headers[key] > 1) errors.push(`FreeVideo 段名「${key}:」重复出现 ${headers[key]} 次`)
    }
    if (!sections.integrated_multimodal_description) errors.push('integrated_multimodal_description 为空')
    if (!sections.overall_soundscape) errors.push('overall_soundscape 为空')
    if (!sections.non_diegetic_music) errors.push('non_diegetic_music 为空（没有配乐写 N/A）')
    if (requireAudioMode && !audioMode) errors.push('FreeVideo 提示词尚未设置声音模式（native / post）；请先在制片工作台顶栏通道菜单的声音模式中选择，或由阶段 5 用 project_update 设置 videoAudioMode')
    const dialogueBlocks = [...original.matchAll(/<d\b[^>]*>([\s\S]*?)<\/d>/gi)].map(match => match[1])
    nativeDialogue = dialogueBlocks.length > 0 || SPEAKER_TAG.test(original)
    const outsideDialogue = original
      .replace(DIALOGUE_BLOCK, ' ')
      .replace(SEMANTIC_TAG, ' ')
      .replace(/^Reference pictures:.*$/gim, ' ')
    if (/[\u4e00-\u9fff]/.test(outsideDialogue)) {
      errors.push('FreeVideo 正文应使用英文，中文只能放在 <d>[Chinese] 台词</d> 内；参考标签用 <Picture 名字>/<Audio 名字> 占位或英文名')
    }
    const expectedDialogue = normalizeDialogueLines(options.dialogueLines)
    if (audioMode === 'native') {
      if (expectedDialogue.length) {
        if (!dialogueBlocks.length) errors.push('native 模式提示词缺少 <d> 结构化台词；逐句台词必须在生成时写入终稿')
        for (const line of expectedDialogue) {
          if (!dialogueBlocks.some(block => block.replace(/\s+/g, ' ').includes(line.text.replace(/\s+/g, ' ')))) {
            errors.push(`native 模式提示词缺少台词或未放进 <d>：${line.text.slice(0, 24)}`)
          }
        }
        const starts = expectedDialogue.map(line => line.startMs).filter(value => value != null && value >= 0)
        if (starts.length) {
          const firstSec = (Math.min(...starts) / 1000).toFixed(1)
          if (!new RegExp(`Dialogue timing:[^\\n]*starts at\\s+${escapeRegExp(firstSec)}s`, 'i').test(original)) {
            errors.push(`native 模式缺少与台词起始时间一致的 Dialogue timing（首句 ${firstSec}s）`)
          }
        }
      } else if (nativeDialogue) {
        errors.push('native 无台词镜不应包含 <d> 或 (S1) 台词标签')
      }
    } else if (audioMode === 'post') {
      if (nativeDialogue) errors.push('post 模式提示词不应包含 <d> 或 (S1) 台词标签；台词不写进无声提示词')
      for (const line of expectedDialogue) {
        if (original.includes(line.text)) errors.push(`post 模式提示词出现台词原文：${line.text.slice(0, 24)}`)
      }
      if (!NO_CAPTION.test(original)) errors.push('post 模式提示词缺少 No subtitles or captions.')
      if (!SILENT_HINT.test(sections.integrated_multimodal_description)) {
        errors.push('post 模式画面段缺少无声表演说明（Silent performance / no audible voice / no speech）')
      }
      if (!NO_SPEECH.test(sections.overall_soundscape)) {
        errors.push('post 模式 overall_soundscape 必须明确 no speech / no dialogue / no voices')
      }
      if (!/^(?:N\/A|none|null)$/i.test(sections.non_diegetic_music.trim())) {
        errors.push('post 模式 non_diegetic_music 必须写 N/A')
      }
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
    if (audioMode === 'post') {
      for (const line of expectedDialogue) {
        if (original.includes(line.text)) errors.push(`post 模式提示词出现台词原文：${line.text.slice(0, 24)}`)
      }
    } else if (audioMode === 'native' && expectedDialogue.length) {
      const haystack = original.replace(/\s+/g, ' ')
      for (const line of expectedDialogue) {
        if (!haystack.includes(line.text.replace(/\s+/g, ' '))) {
          errors.push(`native 模式提示词缺少台词：${line.text.slice(0, 24)}`)
        }
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings, nativeDialogue, profile, audioMode }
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
      const label = ref.label || ref.name
      const view = ref.view ? ` (${ref.view} view)` : ''
      return `${formatTag(template, startIndex + index)} = ${label}${view}`
    })
    const legend = `Reference pictures: ${items.join('; ')}. Each picture only fixes the named person, scene or prop; keep different people's faces distinct.`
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

function liveCastName(cast, castId, fallback = '') {
  const role = cast.find(item => item.id === castId)
  return role?.name || fallback || castId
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

function appendSentence(base, sentence) {
  const head = String(base || '').trim()
  if (!head) return sentence
  return `${head} ${sentence}`.trim()
}

/**
 * 将业务提示词文档（# 画面 / # 环境声 / # 配乐 + 语义标签）确定性适配为通道终稿。
 * 只负责：段名、台词块、音色/画面标签、编号与图例、post 无声固定声明；不改写正文、不翻译。
 */
export function adaptPromptDocument(raw, options = {}) {
  const source = String(raw ?? '')
  const profile = normalizePromptProfile(options.profile, GENERIC_PROMPT_PROFILE)
  const audioMode = options.audioMode === 'native' || options.audioMode === 'post' ? options.audioMode : ''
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
  const usedDialogueIds = new Set()
  const usedPictureTags = []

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
          if (audioMode === 'post') {
            errors.push(`post 模式不能使用台词标签：${speakerName}`)
            out += ''
          } else if (profile === FREEVIDEO_PROMPT_PROFILE) {
            out += `<Audio ${speakerName}> (${speakerTag}): <d>[Chinese] ${line.text}</d>`
          } else {
            out += `${speakerName}：${line.text}`
          }
        }
      } else {
        usedPictureTags.push(resolved)
        out += profile === FREEVIDEO_PROMPT_PROFILE ? `<Picture ${resolved.label}>` : resolved.label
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
    if (audioMode === 'post') {
      let outVisual = visual
      let outSound = soundscape
      if (!SILENT_HINT.test(outVisual)) outVisual = appendSentence(outVisual, 'Silent performance with no audible speech.')
      if (!NO_SPEECH.test(outSound)) outSound = appendSentence(outSound, 'No speech or dialogue.')
      if (!NO_CAPTION.test(`${outVisual}\n${outSound}\n${music}`)) outVisual = `${outVisual}\nNo subtitles or captions.`
      let prompt = [
        'integrated_multimodal_description:',
        outVisual.trim(),
        'overall_soundscape:',
        outSound.trim(),
        'non_diegetic_music:',
        (music.trim() || 'N/A')
      ].join('\n')
      const adapted = resolvePromptTags(prompt, {
        refs: options.refs,
        audioBindings: options.audioBindings,
        tagSyntax: options.tagSyntax || tagSyntaxForPromptProfile(profile),
        startIndex: options.startIndex
      })
      errors.push(...adapted.errors)
      warnings.push(...adapted.warnings)
      return { ok: errors.length === 0, prompt: adapted.prompt, errors, warnings, changed: adapted.changed, isDoc: true, usedDialogueIds: [...usedDialogueIds], usedPictureTags }
    }
    const starts = dialogueLines.map(line => line.startMs).filter(value => Number.isFinite(value) && value >= 0)
    let outVisual = visual.trim()
    if (starts.length) {
      const firstSec = (Math.min(...starts) / 1000).toFixed(1)
      outVisual = `${outVisual}\nDialogue timing: the first line starts at ${firstSec}s.`.trim()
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

export function parseBusinessPrompt(raw) {
  return parsePromptDoc(raw)
}
