// 业务提示词文档：只含画面/环境声/配乐三段正文与语义标签；模型标签由 video-prompt.mjs 适配器生成。
export const PROMPT_SECTION_DEFS = [
  { key: 'visual', label: '画面' },
  { key: 'soundscape', label: '环境声' },
  { key: 'music', label: '配乐' }
]

const TAG_TO_KIND = { 场景: 'scene', 人物: 'cast', 道具: 'prop', 台词: 'dialogue' }
const KIND_TO_TAG = { scene: '场景', cast: '人物', prop: '道具', dialogue: '台词' }
const TOKEN_RE = /\[\[(场景|人物|道具|台词):([^\]]+)\]\]/g
const SECTION_RE = /^#\s*(画面|环境声|配乐)\s*$/

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function finiteStartMs(value) {
  if (value == null || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function normalizeCastKind(kind) {
  const raw = String(kind || '').trim().toLowerCase()
  if (raw === 'scene') return 'scene'
  if (raw === 'prop') return 'prop'
  if (raw === 'role' || raw === 'character' || raw === 'person' || raw === '') return 'cast'
  return raw
}

function castMatchesKind(role, kind) {
  return normalizeCastKind(role?.kind) === kind
}

export function isPromptDocument(raw) {
  return String(raw ?? '').split(/\r?\n/).some(line => SECTION_RE.test(line.trim()))
}

export function parsePromptDoc(raw) {
  const content = String(raw ?? '').replace(/\r\n?/g, '\n')
  const sections = { visual: '', soundscape: '', music: '' }
  if (!isPromptDocument(content)) {
    sections.visual = content
    return { isDoc: false, sections }
  }
  const buckets = { 画面: [], 环境声: [], 配乐: [] }
  let current = ''
  for (const line of content.split('\n')) {
    const match = SECTION_RE.exec(line.trim())
    if (match) {
      current = match[1]
      continue
    }
    if (current) buckets[current].push(line)
  }
  sections.visual = buckets['画面'].join('\n').trim()
  sections.soundscape = buckets['环境声'].join('\n').trim()
  sections.music = buckets['配乐'].join('\n').trim()
  return { isDoc: true, sections }
}

export function serializePromptDoc(sections = {}) {
  const visual = String(sections.visual ?? '').trim()
  const soundscape = String(sections.soundscape ?? '').trim()
  const music = String(sections.music ?? '').trim()
  return [
    '# 画面',
    visual,
    '',
    '# 环境声',
    soundscape,
    '',
    '# 配乐',
    music
  ].join('\n').trimEnd()
}

export function hasPromptTokens(raw) {
  TOKEN_RE.lastIndex = 0
  return TOKEN_RE.test(String(raw ?? ''))
}

function contextCast(context) {
  const cast = Array.isArray(context?.cast) ? context.cast : Array.isArray(context?.castList) ? context.castList : []
  return cast
    .map(item => ({
      id: String(item?.id ?? item?.castId ?? '').trim(),
      name: String(item?.name ?? item?.label ?? '').trim(),
      kind: normalizeCastKind(item?.kind)
    }))
    .filter(item => item.id || item.name)
}

function liveCastName(cast, castId, fallback) {
  const role = cast.find(item => item.id === castId)
  return role?.name || fallback || castId
}

function lineSpeaker(line, cast) {
  const castId = String(line?.castId || '').trim()
  return liveCastName(cast, castId, text(line?.speaker) || castId)
}

function resolveCastToken(kind, first, rest, cast) {
  const tag = KIND_TO_TAG[kind] || kind
  const labelArg = text(rest[0])
  const targetName = labelArg || first
  let role = cast.find(item => item.id === first && castMatchesKind(item, kind))
  if (!role && targetName) role = cast.find(item => item.name === targetName && castMatchesKind(item, kind))
  if (!role && first) role = cast.find(item => item.name === first && castMatchesKind(item, kind))
  if (role) {
    return {
      kind,
      tagName: tag,
      id: role.id || labelArg || first,
      label: role.name || labelArg || first,
      castId: role.id || '',
      token: `[[${tag}:${role.id || first}|${role.name || targetName}]]`,
      broken: false
    }
  }
  const id = first || targetName
  const label = labelArg || first || targetName
  return {
    kind,
    tagName: tag,
    id,
    label,
    castId: id,
    token: `[[${tag}:${id}|${label}]]`,
    broken: true,
    reason: `找不到${tag}「${label}」`
  }
}

function resolveDialogueToken(first, rest, context, cast) {
  const lines = Array.isArray(context?.dialogueLines) ? context.dialogueLines : Array.isArray(context?.dialogue) ? context.dialogue : []
  const speakerHint = text(rest[0])
  const matchingLines = lines.filter(line => text(line?.id) || text(line?.text))
  let line = matchingLines.find(item => text(item.id) === first)
  if (!line) {
    const candidates = matchingLines.filter(item => {
      const speaker = text(item.speaker)
      const castId = text(item.castId)
      const live = liveCastName(cast, castId, speaker)
      return [speaker, castId, live].filter(Boolean).includes(first) || (speakerHint && [speaker, live].includes(speakerHint))
    })
    if (candidates.length === 1) line = candidates[0]
  }
  if (line) {
    const castId = text(line.castId)
    const speaker = lineSpeaker(line, cast)
    return {
      kind: 'dialogue',
      tagName: '台词',
      id: text(line.id),
      lineId: text(line.id),
      castId,
      speaker,
      label: speaker,
      text: text(line.text),
      startMs: finiteStartMs(line.startMs),
      token: `[[台词:${text(line.id)}|${speaker}]]`,
      broken: false
    }
  }
  const label = speakerHint || first
  return {
    kind: 'dialogue',
    tagName: '台词',
    id: first,
    lineId: first,
    castId: '',
    speaker: label,
    label,
    text: '',
    startMs: null,
    token: `[[台词:${first}${speakerHint ? `|${speakerHint}` : ''}]]`,
    broken: true,
    reason: `找不到台词「${first}」`
  }
}

export function resolveTokenParts(tagName, body, context = {}) {
  const kind = TAG_TO_KIND[tagName]
  if (!kind) return null
  const parts = String(body || '').split('|').map(item => item.trim())
  const first = parts[0] || ''
  const rest = parts.slice(1)
  if (kind === 'dialogue') return resolveDialogueToken(first, rest, context, contextCast(context))
  return resolveCastToken(kind, first, rest, contextCast(context))
}

function replaceTokens(content, context, onToken) {
  const source = String(content ?? '')
  const cast = contextCast(context)
  let out = ''
  let cursor = 0
  TOKEN_RE.lastIndex = 0
  for (const match of source.matchAll(TOKEN_RE)) {
    const at = match.index ?? 0
    out += source.slice(cursor, at)
    const resolved = resolveTokenParts(match[1], match[2], { ...context, cast })
    if (resolved) {
      out += resolved.token
      if (onToken) onToken(resolved, match[0])
    } else {
      out += match[0]
    }
    cursor = at + match[0].length
  }
  out += source.slice(cursor)
  return out
}

/**
 * 解析并归一化业务提示词：标签按实体 ID/台词 ID 展开，保留三段结构。
 * 纯文本（无文档段名、无业务标签）原样返回，不强制改写旧数据。
 */
export function resolvePromptDocContext(raw, context = {}) {
  const source = String(raw ?? '').replace(/\r\n?/g, '\n')
  const tokens = []
  const broken = []
  const collect = resolved => {
    tokens.push(resolved)
    if (resolved.broken) broken.push(resolved)
  }
  if (!source.trim()) {
    return {
      isDoc: false,
      isTagged: false,
      sections: { visual: '', soundscape: '', music: '' },
      text: '',
      tokens: [],
      broken: []
    }
  }
  if (!isPromptDocument(source)) {
    const tagged = hasPromptTokens(source)
    const normalized = tagged ? replaceTokens(source, context, collect) : source
    return {
      isDoc: false,
      isTagged: tagged,
      sections: { visual: normalized, soundscape: '', music: '' },
      text: normalized,
      tokens,
      broken
    }
  }
  const parsed = parsePromptDoc(source)
  const sections = {}
  for (const def of PROMPT_SECTION_DEFS) {
    sections[def.key] = replaceTokens(parsed.sections[def.key], context, collect)
  }
  return {
    isDoc: true,
    isTagged: true,
    sections,
    text: serializePromptDoc(sections),
    tokens,
    broken
  }
}

export function normalizePromptForStorage(raw, context = {}) {
  const source = String(raw ?? '').replace(/\r\n?/g, '\n')
  if (!isPromptDocument(source) && !hasPromptTokens(source)) return source
  const resolved = resolvePromptDocContext(source, context)
  return resolved.isDoc ? resolved.text : resolved.text.trim()
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
}

export function promptDocSegments(raw, context = {}) {
  const parsed = parsePromptDoc(raw)
  const resolved = resolvePromptDocContext(raw, context)
  const sections = {}
  const tokens = []
  const broken = []
  for (const def of PROMPT_SECTION_DEFS) {
    const content = resolved.sections[def.key] || ''
    const segments = []
    let cursor = 0
    TOKEN_RE.lastIndex = 0
    for (const match of content.matchAll(TOKEN_RE)) {
      const at = match.index ?? 0
      if (at > cursor) segments.push({ type: 'text', text: content.slice(cursor, at) })
      const tag = resolveTokenParts(match[1], match[2], context)
      const seg = { type: 'tag', raw: match[0], ...tag }
      segments.push(seg)
      tokens.push(seg)
      if (tag?.broken) broken.push(seg)
      cursor = at + match[0].length
    }
    if (cursor < content.length) segments.push({ type: 'text', text: content.slice(cursor) })
    sections[def.key] = segments
  }
  return {
    isDoc: resolved.isDoc,
    raw: parsed.sections,
    sections,
    tokens,
    broken
  }
}

/**
 * 将业务提示词转成可读纯文本（用于复制、项目剧本与审计正文）。
 * 标签替换为实体名；台词标签按选项输出说话人或台词原文。
 */
export function promptDocPlainText(raw, context = {}, options = {}) {
  const dialogueMode = options.dialogue || 'text'
  const parsed = parsePromptDoc(raw)
  const cast = contextCast(context)
  const render = content => {
    TOKEN_RE.lastIndex = 0
    return String(content ?? '').replace(TOKEN_RE, (full, tagName, body) => {
      const resolved = resolveTokenParts(tagName, body, { ...context, cast })
      if (!resolved) return full
      if (resolved.kind === 'dialogue') {
        if (dialogueMode === 'none') return ''
        if (dialogueMode === 'speaker') return resolved.speaker || resolved.label
        return resolved.text ? `${resolved.speaker}：${resolved.text}` : resolved.speaker
      }
      return resolved.label || full
    })
  }
  if (!parsed.isDoc) return render(parsed.sections.visual)
  return [
    render(parsed.sections.visual),
    render(parsed.sections.soundscape),
    render(parsed.sections.music)
  ].filter(part => part.trim()).join('\n\n')
}

export function promptDocHtml(raw, context = {}) {
  const plain = promptDocPlainText(raw, context)
  return escapeHtml(plain).replace(/\n/g, '<br/>')
}

export function promptTagRefs(raw, context = {}) {
  const { tokens } = promptDocSegments(raw, context)
  const seen = new Set()
  const casts = []
  const dialogue = []
  for (const token of tokens) {
    if (!token) continue
    if (token.kind === 'dialogue') {
      const key = `${token.lineId || token.id}:${token.speaker}`
      if (!seen.has(`dialogue:${key}`)) {
        seen.add(`dialogue:${key}`)
        dialogue.push({ id: token.lineId || token.id, castId: token.castId, label: token.speaker || token.label, broken: !!token.broken })
      }
      continue
    }
    const key = `${token.kind}:${token.castId || token.id}`
    if (seen.has(key)) continue
    seen.add(key)
    casts.push({ kind: token.kind, id: token.castId || token.id, label: token.label || token.id, broken: !!token.broken })
  }
  return { casts, dialogue, tokens }
}

/** 影响适配终稿的台词字段快照：改台词文本、说话人、顺序或起点都会让旧审读失效。 */
export function dialogueSignature(lines, context = {}) {
  const cast = contextCast(context)
  const snapshot = (Array.isArray(lines) ? lines : [])
    .map(line => ({
      id: text(line?.id),
      castId: text(line?.castId),
      speaker: lineSpeaker(line, cast),
      text: text(line?.text),
      startMs: finiteStartMs(line?.startMs)
    }))
    .filter(line => line.text)
  return JSON.stringify(snapshot)
}

export function summaryTagsForPrompt(raw, context = {}) {
  const refs = promptTagRefs(raw, context)
  const tags = []
  for (const item of refs.casts) {
    const label = item.kind === 'scene' ? '场景' : item.kind === 'prop' ? '道具' : '人物'
    tags.push({ kind: item.kind, label: `${label} · ${item.label}${item.broken ? '（已失效）' : ''}`, broken: item.broken })
  }
  for (const item of refs.dialogue) tags.push({ kind: 'dialogue', label: `台词 · ${item.label}${item.broken ? '（已失效）' : ''}`, broken: item.broken })
  return tags
}
