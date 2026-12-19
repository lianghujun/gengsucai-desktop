import fs from 'node:fs'
import { exitJson, flattenShots, readArgs, readJson, resolveWorkspacePath, shortHash, writeJson } from './lib.mjs'

const STATUSES = new Set(['kept', 'merged', 'cut'])
const SEVERITIES = new Set(['none', 'minor', 'important'])
const MIN_QUOTE_CHARS = 4
const DIALOGUE_LINE_BREAK = '\u0000'
const CORE_FIELDS = ['purpose', 'action', 'startState', 'endState']

const args = await readArgs()
const mode = args.mode === 'verify' || args.verify === true ? 'verify' : 'prepare'
const reportPath = resolveWorkspacePath(args.reportPath || 'reports/script-regress.json')
const source = loadSource(args)
if (!source.ok) exitJson({ ok: false, error: source.error }, 1)

if (mode === 'prepare') {
  const stats = {
    units: source.units.length,
    chars: source.units.reduce((sum, unit) => sum + unit.chars, 0),
    quotes: source.units.reduce((sum, unit) => sum + unit.quotes.length, 0)
  }
  const result = {
    ok: true,
    mode: 'prepare',
    sourceHash: source.sourceHash,
    units: source.units,
    stats,
    reportPath
  }
  writeJson(reportPath, {
    version: 1,
    generatedAt: new Date().toISOString(),
    sourcePath: source.path || null,
    ...result
  })
  exitJson(result)
}

const errors = []
const warnings = []
const gaps = []

let plan = args.plan
let planPath = ''
if (!plan) {
  planPath = resolveWorkspacePath(args.planPath || 'production.json', { mustExist: true })
  if (planPath) plan = readJson(planPath)
}
if (!isPlainObject(plan)) {
  errors.push('制片计划不存在或无法读取：传 plan 或可读的 planPath')
  plan = {}
}
const shotEntries = flattenShots(plan).filter(item => item.key)
const shotKeys = shotEntries.map(item => item.key)
const shotMap = new Map()
for (const item of shotEntries) if (!shotMap.has(item.key)) shotMap.set(item.key, item.shot)

const mapping = isPlainObject(args.mapping) ? args.mapping : null
const mappedUnits = mapping && Array.isArray(mapping.units) ? mapping.units : []
if (!mapping) {
  errors.push('缺少 mapping：verify 需要 {sourceHash, units:[...]}')
} else {
  if (String(mapping.sourceHash || '') !== source.sourceHash) {
    errors.push(`sourceHash 不匹配：mapping=${String(mapping.sourceHash || '(空)')}，源剧本=${source.sourceHash}；源剧本已变化，请重新 prepare 并按新单元回对 mapping`)
  }
  if (!Array.isArray(mapping.units)) errors.push('mapping.units 必须是数组')
}

const byId = new Map()
const duplicateIds = new Set()
for (const entry of mappedUnits) {
  const id = String(entry?.id || '').trim()
  if (!id) {
    errors.push('mapping 含缺少 id 的单元项')
    continue
  }
  if (byId.has(id)) duplicateIds.add(id)
  else byId.set(id, entry)
}
for (const id of duplicateIds) errors.push(`单元 ${id} 在 mapping 中重复`)
const sourceIds = new Set(source.units.map(unit => unit.id))
for (const id of byId.keys()) {
  if (!sourceIds.has(id)) errors.push(`mapping 含未知单元 ${id}：源剧本没有这个单元`)
}
for (const unit of source.units) {
  if (!byId.has(unit.id)) errors.push(`单元 ${unit.id} 在 mapping 中遗漏：每个原文单元都必须有去向`)
}

const coverage = { units: source.units.length, total: mappedUnits.length, kept: 0, merged: 0, cut: 0 }
const mappedShotKeys = new Set()
const fieldChecked = new Set()

for (const unit of source.units) {
  const entry = byId.get(unit.id)
  if (!entry) continue
  const status = String(entry.status || '').trim()
  const shots = Array.isArray(entry.shots) ? entry.shots.map(key => String(key || '').trim()).filter(Boolean) : []
  const note = String(entry.note || '').trim()
  const lost = String(entry.lost || '').trim()
  const dialogueNote = String(entry.dialogueNote || '').trim()
  let severity = String(entry.severity || '').trim()

  if (!STATUSES.has(status)) {
    errors.push(`单元 ${unit.id} 的 status 非法：${status || '(空)'}（只接受 kept/merged/cut）`)
  } else {
    coverage[status] += 1
  }

  if (lost) {
    if (!severity) {
      severity = 'minor'
      warnings.push(`单元 ${unit.id} 写了 lost 但未标 severity，按 minor 处理`)
    } else if (!SEVERITIES.has(severity)) {
      errors.push(`单元 ${unit.id} 的 severity 非法：${severity}（只接受 none/minor/important）`)
      severity = 'minor'
    }
    if (severity === 'important') errors.push(`单元 ${unit.id} 丢失关键剧情未补偿：${lost}`)
    if (!note) errors.push(`单元 ${unit.id} 有 lost 但缺少 note：写清删改原因与补偿`)
  } else {
    if (severity && severity !== 'none') {
      warnings.push(`单元 ${unit.id} 未写 lost 却标 severity=${severity}，按 none 处理`)
    }
    severity = 'none'
    if (status === 'cut' || status === 'merged') {
      if (!note) errors.push(`单元 ${unit.id} 为 ${status}，必须在 note 写明删改原因与补偿`)
    }
  }

  const knownShots = shots.filter(key => shotMap.has(key))
  for (const key of shots) {
    if (!shotMap.has(key)) warnings.push(`单元 ${unit.id} 映射的镜头 ${key} 不在计划中`)
  }
  if (status === 'kept' || status === 'merged') {
    if (!knownShots.length) errors.push(`单元 ${unit.id}（${status}）必须至少映射 1 个计划中存在的镜头 key`)
  }
  for (const key of knownShots) mappedShotKeys.add(key)
  for (const key of knownShots) {
    if (fieldChecked.has(key)) continue
    fieldChecked.add(key)
    const shot = shotMap.get(key)
    const missing = CORE_FIELDS.filter(field => !String(shot?.[field] ?? '').trim())
    if (missing.length) warnings.push(`镜头 ${key} 缺少字段：${missing.join('/')}`)
  }

  const knownShotSet = new Set(knownShots)
  const orderedShotKeys = [...shotMap.keys()].filter(key => knownShotSet.has(key))
  const dialogueParts = []
  for (const key of orderedShotKeys) {
    const lines = (shotMap.get(key)?.dialogue || [])
      .map(line => String(line?.text || ''))
      .filter(text => text.trim())
    if (lines.length) dialogueParts.push(lines.join(DIALOGUE_LINE_BREAK))
  }
  const dialogueStream = normalizeForMatch(dialogueParts.join(''))
  const missingQuotes = []
  for (const raw of unit.quotes) {
    const needle = normalizeForMatch(raw)
    if (needle.length < MIN_QUOTE_CHARS) continue
    if (!dialogueStream.includes(needle)) missingQuotes.push(raw)
  }
  if (missingQuotes.length) {
    const list = missingQuotes.map(quote => `“${quote}”`).join('、')
    if (dialogueNote) {
      warnings.push(`单元 ${unit.id} 对白未逐字匹配（已写 dialogueNote：${dialogueNote}）：${list}`)
    } else {
      errors.push(`单元 ${unit.id} 对白未在映射镜头 dialogue 中逐字找到：${list}；确需改写必须写 dialogueNote 说明`)
    }
  }

  if (status !== 'kept' || lost || missingQuotes.length) {
    gaps.push({ unitId: unit.id, severity: severity || 'none', lost, note, shots: knownShots })
  }
}

const extraShots = shotKeys.filter(key => !mappedShotKeys.has(key))
for (const key of extraShots) {
  warnings.push(`镜头 ${key} 未映射到任何源单元（合理增补可保留，但需确认不偏离原剧情）`)
}

const ok = errors.length === 0
const gate = ok ? 'pass' : 'fix'
const planStats = { shots: shotKeys.length, mapped: shotKeys.length - extraShots.length, extra: extraShots.length }
const result = {
  ok,
  mode: 'verify',
  gate,
  sourceHash: source.sourceHash,
  scriptHash: shortHash(String(plan.script || ''), 40),
  reportPath,
  coverage,
  errors,
  warnings,
  gaps,
  planStats
}
writeJson(reportPath, {
  version: 1,
  generatedAt: new Date().toISOString(),
  sourcePath: source.path || null,
  planPath: planPath || null,
  ...result
})
exitJson(result, ok ? 0 : 1)

function normalizeText(text) {
  return String(text || '').replace(/\r\n?/g, '\n')
}

function normalizeForMatch(value) {
  return String(value || '')
    .replace(/\s+/g, '')
    .replace(/[，。！？、；：…—,.!?;:·"'“”‘’（）()【】\[\]《》<>~～-]+$/g, '')
}

function extractQuotes(text) {
  const found = []
  for (const pattern of [/“([^”]+)”/g, /「([^」]+)」/g]) {
    let match
    while ((match = pattern.exec(text))) {
      const value = match[1].trim()
      if (value) found.push({ index: match.index, text: value })
    }
  }
  found.sort((a, b) => a.index - b.index)
  return found.map(item => item.text)
}

function loadSource(input) {
  let raw = ''
  let sourceFile = ''
  if (typeof input.sourceText === 'string' && input.sourceText.trim()) {
    raw = input.sourceText
  } else if (typeof input.sourcePath === 'string' && input.sourcePath.trim()) {
    sourceFile = resolveWorkspacePath(input.sourcePath, { mustExist: true })
    if (!sourceFile) return { ok: false, error: `源剧本不存在：${input.sourcePath}` }
    try {
      raw = fs.readFileSync(sourceFile, 'utf8')
    } catch (error) {
      return { ok: false, error: `源剧本读取失败：${error.message}` }
    }
  } else {
    return { ok: false, error: '缺少 sourceText 或 sourcePath：请指明原始剧本' }
  }
  const lines = normalizeText(raw).split('\n').map(line => line.trim()).filter(Boolean)
  if (!lines.length) return { ok: false, error: '源剧本为空' }
  const units = lines.map((text, index) => ({
    id: `O${String(index + 1).padStart(2, '0')}`,
    text,
    chars: text.length,
    quotes: extractQuotes(text)
  }))
  return { ok: true, units, sourceHash: shortHash(lines.join('\n')), path: sourceFile }
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}
