import { SHOT_PLAN_LIMITS } from './lib.mjs'
let raw = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => { raw += chunk })
process.stdin.on('end', () => {
  let input = {}
  try { input = JSON.parse(raw || '{}') } catch {}

  const requestedMs = Math.max(0, Number(input.durationMs) || 0)
  const totalMs = Math.min(SHOT_PLAN_LIMITS.maxDurationMs, requestedMs)
  const target = totalMs / 1000
  const tempo = normalizeTempo(input.tempo || input.mood)
  const profile = PROFILES[tempo]
  const warnings = []
  const suggestions = []
  if (requestedMs > SHOT_PLAN_LIMITS.maxDurationMs) {
    warnings.push(`durationMs ${Math.round(requestedMs)}ms 超过单次上限 ${SHOT_PLAN_LIMITS.maxDurationMs}ms（15 分钟）；已按上限计算`)
  }
  const inputCount = Array.isArray(input.beats) && input.beats.length
    ? input.beats.length
    : Array.isArray(input.shots)
      ? input.shots.length
      : Math.max(0, Math.floor(Number(input.shots) || 0))
  if (inputCount > SHOT_PLAN_LIMITS.maxItems) {
    warnings.push(`本次输入 ${inputCount} 个节拍/镜头，单次最多处理 ${SHOT_PLAN_LIMITS.maxItems} 个；已只计算前 ${SHOT_PLAN_LIMITS.maxItems} 个，其余请分批再调用`)
  }

  const minSec = clamp(Number(input.minSec) || profile.minSec, 2, 8)
  const maxSec = clamp(Number(input.maxSec) || profile.maxSec, minSec + 0.5, 15)
  const charsPerSec = clamp(Number(input.charsPerSec) || 4.3, 2, 8)
  const beats = normalizeBeats(input, profile)

  const items = beats.map((beat, index) => {
    const chars = beatChars(beat)
    const speechSec = chars > 0 ? chars / charsPerSec : 0
    const pauses = chars > 0 ? beatPauses(beat) : 0
    const dialogueSec = chars > 0 ? speechSec + pauses + 0.6 : 0
    const actionSec = Math.max(0, Number(beat.actionSec) || 0)
    const floor = Math.max(2, dialogueSec, actionSec)
    const role = normalizeRole(beat.role, profile, index, beats.length)
    const overflow = floor > maxSec + 0.01
    if (overflow) {
      warnings.push(`${labelForRole(role)}内容需要 ${round1(floor)}s，超过 ${tempoLabel(tempo)}节奏单镜上限 ${maxSec}s；拆成两镜、删字或先补动作再拆`)
    }
    return { index, role, chars, speechSec, pauses, dialogueSec, actionSec, floor, overflow }
  })

  const emptyBeats = items.filter(item => !item.chars && !item.actionSec)
  if (emptyBeats.length === items.length) {
    warnings.push(`所有节拍都没有台词与动作时间，只按最短 2s 占位；先写节拍内容再分镜，不能把占位当镜头`)
  } else {
    for (const item of emptyBeats) {
      warnings.push(`${labelForRole(item.role)}没有台词与动作时间，按最短 2s 占位；写回计划时必须补内容`)
    }
  }

  const shots = []
  let cursorSec = 0
  for (const item of items) {
    const durationSec = round1(Math.min(maxSec, Math.max(2, item.floor)))
    const startSec = round1(cursorSec)
    cursorSec = round1(cursorSec + durationSec)
    const rationale = []
    if (item.chars > 0) {
      const pauseText = item.pauses > 0 ? `、标点停顿 ${round1(item.pauses)}s` : ''
      rationale.push(`台词 ${item.chars} 字约 ${round1(item.speechSec)}s（按 ${charsPerSec} 字/秒${pauseText}，另含 0.3s 起与 0.3s 收）`)
    }
    if (item.actionSec > 0) rationale.push(`动作至少 ${round1(item.actionSec)}s`)
    if (!rationale.length) rationale.push(`${labelForRole(item.role)}按最短 2s 占位，需补内容`)
    shots.push({
      index: shots.length + 1,
      role: item.role,
      shotSize: sizeFor(profile, item.role),
      cameraMove: moveFor(tempo, item.role),
      purpose: purposeFor(item.role, shots.length + 1, items.length),
      purposeHint: '把 purpose 换成这一镜让观众新看懂的具体信息或处境变化',
      durationSec,
      startSec,
      dialogueSec: item.dialogueSec ? round1(item.dialogueSec) : 0,
      maxDialogueChars: Math.max(0, Math.floor((durationSec - 0.6) * charsPerSec)),
      rationale: rationale.join('；')
    })
  }

  const sumShots = round1(shots.reduce((acc, item) => acc + item.durationSec, 0))
  let unallocatedSec = 0
  if (target > 0) {
    unallocatedSec = round1(target - sumShots)
    if (unallocatedSec > 1.5) {
      const average = tempo === 'fast' ? 3.5 : tempo === 'slow' ? 7 : 5
      warnings.push(`内容只需要 ${sumShots}s，比场次目标 ${round1(target)}s 短 ${unallocatedSec}s；补一个节拍（新信息、反应或插入镜）或缩短场次目标，不要把镜头拉长凑时长`)
      suggestions.push(`补约 ${Math.max(1, Math.ceil(unallocatedSec / average))} 个节拍，或把场次目标下调 ${unallocatedSec}s`)
    } else if (unallocatedSec < -1.5) {
      warnings.push(`内容需要 ${sumShots}s，超过场次目标 ${round1(target)}s ${round1(-unallocatedSec)}s；删字、并镜或拆场，不要压缩单镜开口`)
      suggestions.push(`删减约 ${round1(-unallocatedSec)}s 台词或动作，或把场次拆成两场`)
    }
  }

  process.stdout.write(JSON.stringify({
    tempo,
    tone: String(input.tone || ''),
    durationMs: totalMs,
    totalSec: sumShots,
    unallocatedSec,
    shots,
    warnings,
    suggestions
  }, null, 2))
})

const PROFILES = {
  fast: { minSec: 3, maxSec: 5 },
  medium: { minSec: 3, maxSec: 8 },
  slow: { minSec: 4, maxSec: 12 }
}

const ROLE_ALIASES = {
  establish: 'establish', open: 'establish',
  action: 'action', move: 'action',
  turn: 'turn', punch: 'turn', reversal: 'turn',
  response: 'response', reaction: 'response',
  insert: 'insert', detail: 'insert', cutaway: 'insert',
  transition: 'transition', bridge: 'transition',
  button: 'button', end: 'button',
  hold: 'hold', silence: 'hold'
}

const ROLE_LABELS = {
  establish: '建立镜', action: '动作镜', turn: '转折镜', response: '反应镜',
  insert: '插入镜', transition: '转场镜', button: '收束镜', hold: '停留镜'
}

function normalizeRole(value, profile, index, count) {
  const role = ROLE_ALIASES[String(value || '').trim().toLowerCase()]
  if (role) return role
  if (index === 0) return 'establish'
  if (index === count - 1) return 'button'
  return 'action'
}

function normalizeTempo(value) {
  const text = String(value || '').trim().toLowerCase()
  return ['fast', 'medium', 'slow'].includes(text) ? text : 'medium'
}

function normalizeBeats(input, profile) {
  if (Array.isArray(input.beats) && input.beats.length) return input.beats.slice(0, SHOT_PLAN_LIMITS.maxItems)
  if (Array.isArray(input.shots) && input.shots.length) {
    return input.shots.slice(0, SHOT_PLAN_LIMITS.maxItems).map(shot => ({
      role: shot.role,
      lines: Array.isArray(shot.dialogue) ? shot.dialogue : undefined,
      text: shot.action || shot.screenplay,
      actionSec: shot.actionSec
    }))
  }
  const count = Math.max(1, Math.min(SHOT_PLAN_LIMITS.maxItems, Number(input.shots) || 6))
  return Array.from({ length: count }, (_, index) => ({
    role: index === 0 ? 'establish' : index === count - 1 ? 'button' : 'action'
  }))
}

function beatChars(beat) {
  if (beat.dialogueChars != null) return Math.max(0, Number(beat.dialogueChars) || 0)
  const lines = Array.isArray(beat.lines) ? beat.lines : Array.isArray(beat.dialogue) ? beat.dialogue : []
  if (lines.length) return lines.reduce((sum, line) => sum + countChars(typeof line === 'string' ? line : line?.text), 0)
  return countChars(beat.text)
}

// 只算能听见的停顿：逗号/顿号/分号 0.2s，句号/问号/省略号 0.3s，同一处不重复加。
function pauseSeconds(text) {
  const value = String(text || '')
  const short = (value.match(/[，、；：,;:]/g) || []).length
  const long = (value.match(/[。！？…—.!?]/g) || []).length
  return short * 0.2 + long * 0.3
}

function beatPauses(beat) {
  if (beat.dialogueChars != null) return 0
  const lines = Array.isArray(beat.lines) ? beat.lines : Array.isArray(beat.dialogue) ? beat.dialogue : []
  if (lines.length) return lines.reduce((sum, line) => sum + pauseSeconds(typeof line === 'string' ? line : line?.text), 0)
  return pauseSeconds(beat.text)
}

function countChars(text) {
  return String(text || '').replace(/[\s，。！？、；：“”‘’（）…—·,.!?;:'"()\-]/g, '').length
}

function sizeFor(profile, role) {
  if (role === 'establish') return profile === PROFILES.slow ? '远景' : '全景'
  if (role === 'transition') return '全景'
  if (role === 'action') return '中景'
  if (role === 'turn') return '近景'
  if (role === 'response') return '近景'
  if (role === 'insert') return '特写'
  if (role === 'button') return '近景'
  return profile === PROFILES.slow ? '远景' : '中景'
}

function moveFor(tempo, role) {
  if (role === 'establish') return tempo === 'slow' ? '缓推' : '固定'
  if (role === 'action') return tempo === 'fast' ? '手持轻晃' : '跟拍'
  if (role === 'turn') return '轻推'
  if (role === 'response' || role === 'insert' || role === 'button') return '固定'
  if (role === 'transition') return '固定'
  return tempo === 'slow' ? '缓推' : '固定'
}

function purposeFor(role, index, count) {
  if (role === 'establish') return '建立空间、人物与关系'
  if (role === 'turn') return '抛出转折，让处境发生变化'
  if (role === 'response') return '给受影响一方接住转折的反应'
  if (role === 'insert') return '用物件或细节承担关键信息'
  if (role === 'transition') return '交代时间/地点变化或动作衔接'
  if (role === 'button') return index === count ? '收束本场，留下下一步' : '落定当前回合'
  if (role === 'hold') return '留白，让观众消化刚才的变化'
  return '推进动作或对话，改变当前回合'
}

function labelForRole(role) {
  return ROLE_LABELS[role] || '镜头'
}

function tempoLabel(tempo) {
  return { fast: '快', medium: '中', slow: '慢' }[tempo]
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function round1(value) {
  return Math.round(value * 10) / 10
}
