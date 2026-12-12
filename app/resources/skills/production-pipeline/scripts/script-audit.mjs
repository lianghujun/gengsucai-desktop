import fs from 'node:fs'
import path from 'node:path'
import { exitJson, flattenShots, readArgs, readJson, shortHash, writeJson } from './lib.mjs'

const IMPORTANT_CODES = new Set([
  'DIRECT_EMOTION', 'EXPOSITION', 'SYMMETRY', 'EXPLAIN_OPEN', 'ON_THE_NOSE',
  'UNIFORM_LENGTH', 'COMPLETE_SENTENCES', 'CONNECTIVE_DENSITY', 'ABSTRACT_DENSITY',
  'SAME_VOICE', 'DIALOGUE_ONLY', 'NARRATION_DEPENDENCE', 'ABSTRACT_PSYCHOLOGY',
  'MISSING_DIALOGUE_ACTION'
])

const PROBLEMS = {
  DIRECT_EMOTION: '情绪直接说在台词表面，观众没有可观察的表演依据。',
  EXPOSITION: '台词在向观众解释背景，而不是人物在当下争取什么。',
  CONNECTIVE: '用连接词把因果说满，动作与反应没有承担叙事。',
  ABSTRACT: '抽象形容词替代了可见细节，画面缺少抓手。',
  SYMMETRY: '句式过于对称，像文案而不是口头交锋。',
  EXPLAIN_OPEN: '用提示语强行拉住对方，冲突没有直接发生。',
  LONG_LINE: '单句过长，缺少换气、打断或换招的位置。',
  ON_THE_NOSE: '潜文本被台词直接说破，留给表演的空间消失。',
  UNIFORM_LENGTH: '台词句长过于均匀，听感像同一支笔写的。',
  COMPLETE_SENTENCES: '台词大多完整收尾，缺少打断、追问或半截话。',
  CONNECTIVE_DENSITY: '因果连接词密度偏高，叙事像说明文。',
  ABSTRACT_DENSITY: '抽象词密度偏高，画面与表演缺少抓手。',
  SAME_VOICE: '不同角色的平均句长几乎一样，遮名后难以分辨。',
  DIALOGUE_ONLY: '镜头剧本只剩台词，缺少可执行的画面动作与空间调度。',
  NARRATION_DEPENDENCE: '信息依赖旁白或内心独白，画面本身没有交代清楚。',
  ABSTRACT_PSYCHOLOGY: '心理活动写成抽象叙述，摄影机无法直接拍到。',
  MISSING_DIALOGUE_ACTION: '有台词却没有说明说话人正在争取什么，表演缺少动作目标。'
}

const CAUSES = {
  DIRECT_EMOTION: '把情绪结论写进了台词，而不是让人物通过动作、停顿或对方反应暴露情绪。',
  EXPOSITION: '人物在替编剧交代信息，缺少当下利益与阻力。',
  CONNECTIVE: '用语言补齐因果，镜头没有可剪的动作与反应。',
  ABSTRACT: '用形容词概括感受，没有落到物件、动作、站位或光线。',
  SYMMETRY: '句子按书面排比组织，不符合真实对话的抢白与省略。',
  EXPLAIN_OPEN: '人物先声明“我要说”，而不是直接出招。',
  LONG_LINE: '一句话承担了多个意图，没有给表演和剪辑留节拍。',
  ON_THE_NOSE: '把潜文本当台词写，人物没有隐藏与回避。',
  UNIFORM_LENGTH: '所有角色按同一节奏说话，缺少性格与场面差异。',
  COMPLETE_SENTENCES: '缺少被打断、改口、答非所问或沉默，听感过于工整。',
  CONNECTIVE_DENSITY: '说明性语言替代了动作与反应。',
  ABSTRACT_DENSITY: '概括性词汇替代了可拍细节。',
  SAME_VOICE: '角色语言习惯没有被区分，只有内容差异。',
  DIALOGUE_ONLY: '镜头只承担台词，没有写清人物站位、动作链或关键道具。',
  NARRATION_DEPENDENCE: '该用画面交代的信息被塞进旁白或内心独白。',
  ABSTRACT_PSYCHOLOGY: '把“意识到/感到/回忆起”当成可拍动作。',
  MISSING_DIALOGUE_ACTION: '没有写清说话人这一拍要争取、试探、掩盖或拒绝什么。'
}

const args = await readArgs()
const planPath = path.resolve(args.planPath || 'production.json')
let plan = args.plan
if (!plan) {
  if (!fs.existsSync(planPath)) exitJson({ ok: false, error: `制片计划不存在：${planPath}` }, 1)
  plan = readJson(planPath)
}

const reportPath = path.resolve(args.reportPath || 'reports/script-audit.json')
const decisionsPath = path.resolve(args.decisionsPath || 'reports/diagnosis-decisions.json')
const verify = args.verify === true || args.mode === 'verify'
const loaded = readJson(decisionsPath, {})
const inlineDecisions = isPlainObject(args.decisions) ? args.decisions : {}
const decisions = {
  ...(isPlainObject(loaded.decisions) ? loaded.decisions : legacyDecisions(loaded)),
  ...inlineDecisions
}
const manualFindings = Array.isArray(loaded.findings) ? loaded.findings : (Array.isArray(args.manualFindings) ? args.manualFindings : [])
const script = String(plan.script || '')
const scriptHash = shortHash(script, 40)
const scriptPlain = script.replace(/\*/g, '').replace(/\s+/g, '')
const cast = new Map((plan.cast || []).map(item => [String(item.id || ''), item]))
const lines = []
for (const { shot } of flattenShots(plan)) {
  for (const line of shot.dialogue || []) {
    lines.push({ line, shot, text: String(line.text || '').trim(), castId: String(line.castId || '') })
  }
}

const errors = []
const warnings = []
const findings = []
const metrics = {
  dialogueLines: lines.length,
  speakers: new Set(lines.map(item => item.castId)).size,
  averageChars: 0,
  lengthStdDev: 0,
  fullStopShare: 0,
  connectivePer100: 0,
  abstractPer100: 0
}

if (!script.trim()) errors.push('整体剧本 script 为空')
for (const entry of lines) {
  if (!entry.text) continue
  const needle = entry.text.replace(/\s+/g, '')
  if (!scriptPlain.includes(needle)) errors.push(`台词 ${entry.line.id || '?'} 未逐字出现在整体剧本`)
  const name = String(cast.get(entry.castId)?.name || '').replace(/\s+/g, '')
  if (name && !scriptPlain.includes(`${name}：`)) errors.push(`台词 ${entry.line.id || '?'} 的说话人「${name}」未按全名出现在整体剧本`)
}

checkDialogueTells()
checkVoice()
checkScreenability()

const normalized = [
  ...findings.map(finding => normalizeFinding(finding, 'script-audit')),
  ...manualFindings.map(finding => normalizeFinding(finding, 'manual')).filter(Boolean)
]
const currentIds = new Set(normalized.map(item => item.id))
const resolvedDecisions = Object.entries(decisions)
  .filter(([id]) => !currentIds.has(id))
  .map(([id, value]) => ({ id, ...decisionOf(id, value) }))
  .filter(item => item.status !== 'open')

const unresolvedBlocking = normalized.filter(item => item.blocking)
const unresolvedImportant = normalized.filter(item => item.requiresDecision && !item.blocking && !isRejectedWithReason(item))
const openFindings = normalized.filter(item => item.status !== 'rejected' && item.status !== 'resolved')
const diagnosisGate = errors.length || unresolvedBlocking.length || unresolvedImportant.length
  ? 'blocked'
  : openFindings.length
    ? 'attention'
    : 'ready'
const gate = verify
  ? diagnosisGate
  : errors.length
    ? 'blocked'
    : normalized.some(item => item.severity !== 'polish')
      ? 'attention'
      : 'ready'
const ok = errors.length === 0 && !(verify && diagnosisGate === 'blocked')
const score = Math.max(0, 100 - errors.length * 12 - Math.min(60, normalized.filter(item => item.status !== 'rejected').length * 2))
const diagnosis = {
  verify,
  scriptHash,
  findings: normalized.length,
  blockingOpen: unresolvedBlocking.length,
  importantOpen: unresolvedImportant.length,
  open: openFindings.length,
  rejected: normalized.filter(item => item.status === 'rejected').length,
  resolved: resolvedDecisions.length,
  gate: verify ? diagnosisGate : gate
}
const report = {
  version: 1,
  generatedAt: new Date().toISOString(),
  scriptHash,
  verify,
  ok,
  gate: diagnosis.gate,
  score,
  errors,
  warnings,
  metrics,
  diagnosis,
  decisionsPath,
  resolvedDecisions,
  findings: normalized
}
if (args.writeReport !== false) writeJson(reportPath, report)

exitJson({
  ok,
  errors,
  warnings,
  findings: normalized,
  score,
  metrics,
  gate: diagnosis.gate,
  scriptHash,
  diagnosis,
  reportPath: args.writeReport === false ? null : reportPath
}, ok ? 0 : 1)

function checkDialogueTells() {
  if (!lines.length) return
  const lengths = []
  let fullStop = 0
  let connectives = 0
  let abstractWords = 0
  const speakers = new Map()
  for (const entry of lines) {
    const text = entry.text
    if (!text) continue
    lengths.push(text.length)
    if (/[。]$/.test(text)) fullStop += 1
    const speaker = entry.castId || entry.line.speaker || '?'
    if (!speakers.has(speaker)) speakers.set(speaker, [])
    speakers.get(speaker).push(text.length)

    const tells = [
      [/(我很|我非常|我感到|我觉得|我难过|我生气|我害怕|我很痛苦|我很开心|我爱你|我恨你)/, 'DIRECT_EMOTION', '把情绪直接说在台词表面', '把情绪落到动作、停顿或对方反应上'],
      [/(其实|事实是|事情是这样的|你要知道|老实说|总之|也就是说|换句话说)/, 'EXPOSITION', '像在向观众解释背景', '把信息拆进争夺、动作或反呛里'],
      [/(因为|所以|于是|然后|紧接着)/, 'CONNECTIVE', '用连接词把因果说满', '让动作和反应自己完成因果'],
      [/(美丽|震撼|复杂|深刻|温暖|冰冷|绝望|希望|命运|灵魂|永恒|无声|仿佛|似乎)/, 'ABSTRACT', '抽象形容词替代了可见细节', '换成具体动作、物件或可核对的细节'],
      [/(不是[^。]{1,20}而是|不仅[^。]{1,20}而且|一方面[^。]{1,20}另一方面)/, 'SYMMETRY', '句式过于对称、像文案', '拆成短回合抢白或留白'],
      [/(你知道吗|我跟你说|听我说|你听我解释)/, 'EXPLAIN_OPEN', '用提示语强行拉住对方', '直接出招或让动作打断']
    ]
    for (const [re, code, message, suggestion] of tells) {
      if (re.test(text)) {
        if (code === 'CONNECTIVE') connectives += 1
        if (code === 'ABSTRACT') abstractWords += 1
        warnings.push(`台词 ${entry.line.id || '?'}：${message}`)
        findings.push({ severity: 'warning', code, location: entry.line.id || entry.shot.key, text, suggestion, problem: message })
      }
    }
    if (text.length > 42) {
      warnings.push(`台词 ${entry.line.id || '?'} 长达 ${text.length} 字，检查是否需要拆句或在换招处断开`)
      findings.push({ severity: 'warning', code: 'LONG_LINE', location: entry.line.id || entry.shot.key, text, suggestion: '在意图转折处插入可见动作并拆成两拍' })
    }
    if (entry.shot.subtext && text.includes(String(entry.shot.subtext).trim())) {
      warnings.push(`台词 ${entry.line.id || '?'} 把 subtext 直接说破`)
      findings.push({ severity: 'warning', code: 'ON_THE_NOSE', location: entry.line.id || entry.shot.key, text, suggestion: '把潜文本留给动作、物件或对方反应' })
    }
    if (!entry.shot.dialogueAction && !entry.shot.direction?.notes) {
      warnings.push(`镜头 ${entry.shot.key || '?'} 有台词但缺少 dialogueAction 或调度备注`)
      findings.push({ severity: 'warning', code: 'MISSING_DIALOGUE_ACTION', location: entry.line.id || entry.shot.key, text, suggestion: '补 dialogueAction：说话人这一拍要争取、试探、掩盖或拒绝什么；必要时再补 subtext' })
    }
  }
  const totalChars = lengths.reduce((sum, value) => sum + value, 0)
  const average = lengths.length ? totalChars / lengths.length : 0
  const variance = lengths.length ? lengths.reduce((sum, value) => sum + (value - average) ** 2, 0) / lengths.length : 0
  metrics.averageChars = round(average)
  metrics.lengthStdDev = round(Math.sqrt(variance))
  metrics.fullStopShare = round(fullStop / Math.max(1, lines.length))
  metrics.connectivePer100 = round(connectives / Math.max(1, totalChars / 100))
  metrics.abstractPer100 = round(abstractWords / Math.max(1, totalChars / 100))
  if (lengths.length >= 6 && metrics.lengthStdDev < 3.2) {
    warnings.push('台词句长过于均匀，听感像同一支笔写的')
    findings.push({ severity: 'warning', code: 'UNIFORM_LENGTH', location: '整体', text: '', suggestion: '按情绪和场面把长短句、停顿、抢白拉开' })
  }
  if (lines.length >= 6 && metrics.fullStopShare > 0.72) {
    warnings.push('绝大多数台词都以句号完整收尾，缺少打断、追问或半截话')
    findings.push({ severity: 'warning', code: 'COMPLETE_SENTENCES', location: '整体', text: '', suggestion: '按冲突节拍加入打断、抢白、答非所问或沉默' })
  }
  if (metrics.connectivePer100 > 1.2) {
    warnings.push('因果连接词密度偏高，叙事像说明文')
    findings.push({ severity: 'warning', code: 'CONNECTIVE_DENSITY', location: '整体', text: '', suggestion: '删掉“因为/所以/于是/然后”，让动作和反应承担因果' })
  }
  if (metrics.abstractPer100 > 1.2) {
    warnings.push('抽象词密度偏高，画面与表演缺少抓手')
    findings.push({ severity: 'warning', code: 'ABSTRACT_DENSITY', location: '整体', text: '', suggestion: '换成可拍的动作、道具、站位或光线' })
  }
  const speakerStats = [...speakers.values()].map(values => values.reduce((a, b) => a + b, 0) / values.length)
  if (speakerStats.length >= 2 && Math.max(...speakerStats) - Math.min(...speakerStats) < 2 && lines.length >= 6) {
    warnings.push('不同角色的平均句长几乎一样，口吻辨识度不足')
    findings.push({ severity: 'warning', code: 'SAME_VOICE', location: '整体', text: '', suggestion: '给每个角色不同的用词、句长、称呼和回避方式' })
  }
}

function checkVoice() {
  const speakers = new Set(lines.map(item => item.castId).filter(Boolean))
  for (const castId of speakers) {
    const role = cast.get(castId)
    if (!role) continue
    if (!String(role.voice || '').trim()) {
      warnings.push(`角色「${role.name || castId}」缺少 voice 语言习惯，难以保证遮名可分`)
      findings.push({ severity: 'warning', code: 'VOICE_MISSING', location: castId, text: String(role.name || castId), suggestion: '补该角色的用词、句长、称呼与回避方式；不要把所有人的句长写成一个模子' })
    }
  }
}

function checkScreenability() {
  for (const { shot } of flattenShots(plan)) {
    const dialogue = Array.isArray(shot.dialogue) ? shot.dialogue : []
    const screenplay = String(shot.screenplay || '')
    if (dialogue.length) {
      const action = actionTextFor(screenplay, dialogue)
      if (action.length < 8) {
        warnings.push(`镜头 ${shot.key || '?'} 的镜头剧本几乎只有台词，缺少可拍的画面动作`)
        findings.push({ severity: 'warning', code: 'DIALOGUE_ONLY', location: shot.key || '整体', text: screenplay.slice(0, 160), suggestion: '补人物站位、关键动作、道具或空间变化，让这一镜除了说话还有戏可看' })
      }
    }
    const notes = String(shot.direction?.notes || shot.notes || '')
    const narrationText = [screenplay, ...dialogue.map(line => String(line.text || ''))].join('\n')
    if (/(旁白|画外音|内心独白|心声|\bOS\b|\bVO\b)/i.test(narrationText) && !notes.trim()) {
      warnings.push(`镜头 ${shot.key || '?'} 依赖旁白/内心独白，但没有写清怎么拍`)
      findings.push({ severity: 'warning', code: 'NARRATION_DEPENDENCE', location: shot.key || '整体', text: screenplay.slice(0, 160), suggestion: '把信息转成可见动作、道具或对手反应；确需画外音时在 direction.notes 写清声源与画面关系' })
    }
    if (/(内心|心想|意识到|感到|回忆起|陷入回忆|暗自)/.test(screenplay)) {
      warnings.push(`镜头 ${shot.key || '?'} 用抽象心理叙述替代了动作`)
      findings.push({ severity: 'warning', code: 'ABSTRACT_PSYCHOLOGY', location: shot.key || '整体', text: screenplay.slice(0, 160), suggestion: '把“意识到/感到/回忆起”改成可见的动作、停顿、视线、道具或对方反应' })
    }
  }
}

function actionTextFor(screenplay, dialogue) {
  let text = String(screenplay || '')
  for (const line of dialogue) {
    const needle = String(line.text || '').trim()
    if (needle) text = text.split(needle).join('')
  }
  for (const role of cast.values()) {
    const name = String(role.name || role.id || '').trim()
    if (!name) continue
    text = text.replace(new RegExp(`\\*\\*${escapeRegExp(name)}\\*\\*\\s*[:：]?`, 'g'), '')
    text = text.replace(new RegExp(`${escapeRegExp(name)}\\s*[:：]`, 'g'), '')
  }
  return text.replace(/[#*>`|_\-—\s]/g, '')
}

function normalizeFinding(finding, source) {
  if (!finding || typeof finding !== 'object') return null
  const code = String(finding.code || 'UNKNOWN')
  const location = String(finding.location || '整体')
  const id = String(finding.id || `${code}:${location}`)
  const rawSeverity = String(finding.severity || '').toLowerCase()
  const severity = rawSeverity === 'error' || rawSeverity === 'blocking'
    ? 'error'
    : IMPORTANT_CODES.has(code) || rawSeverity === 'important'
      ? 'important'
      : rawSeverity === 'polish'
        ? 'polish'
        : 'suggestion'
  const blocking = rawSeverity === 'blocking' || finding.blocking === true || severity === 'error'
  const decision = decisions[id] != null
    ? decisionOf(id)
    : { status: normalizeStatus(finding.status), reason: String(finding.reason || '').trim() }
  return {
    id,
    code,
    severity,
    blocking,
    requiresDecision: blocking || severity === 'important',
    priority: blocking ? 'P0' : severity === 'important' ? 'P1' : severity === 'suggestion' ? 'P2' : 'P3',
    location,
    text: String(finding.text || '').slice(0, 240),
    problem: String(finding.problem || PROBLEMS[code] || ''),
    cause: String(finding.cause || CAUSES[code] || ''),
    suggestion: String(finding.suggestion || ''),
    status: decision.status === 'resolved' ? 'open' : decision.status,
    decisionReason: decision.reason,
    source
  }
}

function decisionOf(id, raw = decisions[id]) {
  if (raw == null) return { status: 'open', reason: '' }
  if (typeof raw === 'string') return { status: normalizeStatus(raw), reason: '' }
  return {
    status: normalizeStatus(raw.status),
    reason: String(raw.reason || '').trim()
  }
}

function normalizeStatus(value) {
  const status = String(value || '').toLowerCase()
  return ['open', 'accepted', 'rejected', 'pending', 'fixed', 'resolved'].includes(status) ? status : 'open'
}

function isRejectedWithReason(finding) {
  return finding.status === 'rejected' && Boolean(finding.decisionReason)
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function legacyDecisions(value) {
  if (!isPlainObject(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'findings'))
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function round(value) {
  return Math.round(value * 100) / 100
}