let raw = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => { raw += chunk })
process.stdin.on('end', () => {
  let input = {}
  try { input = JSON.parse(raw || '{}') } catch {}

  const totalMs = Math.max(3000, Math.min(900000, Number(input.durationMs) || 30000))
  const total = totalMs / 1000
  const tempo = normalizeTempo(input.tempo || input.mood)
  const profile = PROFILES[tempo]
  const warnings = []
  const beats = normalizeBeats(input, profile)

  const minSec = clamp(Number(input.minSec) || profile.minSec, 3, 8)
  const maxSec = clamp(Number(input.maxSec) || profile.maxSec, minSec + 0.5, 20)
  const gap = 0

  const items = beats.map((beat, index) => {
    const chars = Math.max(0, Number(beat.dialogueChars) || 0)
    const dialogueNeed = chars > 0 ? chars / 4.4 + 0.5 : 0
    const actionNeed = Math.max(0, Number(beat.actionSec) || 0)
    const floor = Math.max(minSec, dialogueNeed, actionNeed)
    const role = beat.role || profile.pattern[Math.min(profile.pattern.length - 1, index)]
    const weight = Math.max(0.2, Number(beat.weight) || 1) * (ROLE_FACTOR[role] || 1)
    return { index, role, weight, floor, dialogueNeed, actionNeed, chars }
  })

  const floors = items.reduce((sum, item) => sum + item.floor, 0)
  const budget = Math.max(0.8, total - gap * (items.length - 1))
  if (floors > budget + 0.05) {
    warnings.push(`按对白与动作下限需要 ${round1(floors)}s，超过场次 ${round1(total)}s；请拆场、删字或压缩动作`)
  }
  const usable = Math.max(budget, floors)
  const weightSum = items.reduce((sum, item) => sum + item.weight, 0) || 1
  for (const item of items) {
    const proportional = usable * item.weight / weightSum
    item.raw = Math.max(item.floor, proportional)
    item.raw = Math.min(item.raw, Math.max(item.floor, maxSec))
  }

  let sum = items.reduce((acc, item) => acc + item.raw, 0)
  if (sum > usable + 0.01) {
    const excess = sum - usable
    const shrinkable = items.filter(item => item.raw > item.floor + 0.01).sort((a, b) => b.raw - b.floor - (a.raw - a.floor))
    let remaining = excess
    for (const item of shrinkable) {
      if (remaining <= 0.01) break
      const capacity = item.raw - item.floor
      const take = Math.min(capacity, remaining)
      item.raw -= take
      remaining -= take
    }
    if (remaining > 0.05) warnings.push(`镜头时长下限合计仍超出场次 ${round1(remaining)}s；已按上限压缩，请检查对白量`)
  } else if (sum < usable - 0.01) {
    let remaining = usable - sum
    const pool = (items.filter(item => item.role === 'hold' || item.role === 'action')).length
      ? items.filter(item => item.role === 'hold' || item.role === 'action')
      : items
    for (let pass = 0; pass < 6 && remaining > 0.01; pass += 1) {
      const open = pool.filter(item => item.raw < maxSec - 0.01)
      if (!open.length) break
      const poolWeight = open.reduce((acc, item) => acc + item.weight, 0) || 1
      for (const item of open) {
        if (remaining <= 0.01) break
        const take = Math.min(maxSec - item.raw, remaining * item.weight / poolWeight)
        item.raw += take
        remaining -= take
      }
    }
    if (remaining > 0.05) warnings.push(`场次 ${round1(total)}s 超过当前 ${items.length} 镜可承载的长度；总时长会短 ${round1(remaining)}s，请增加镜头或缩短目标`)
  }

  let cursorSec = 0
  const shots = items.map((item, index) => {
    const durationSec = round1(Math.max(minSec, Math.min(maxSec, item.raw)))
    const startSec = round1(cursorSec)
    cursorSec = round1(cursorSec + durationSec)
    const size = sizeFor(profile, item.role, index, items.length)
    const move = profile.moves[index % profile.moves.length]
    const rationale = []
    if (item.chars > 0) rationale.push(`台词 ${item.chars} 字约 ${round1(item.dialogueNeed)}s（含起手）`)
    if (item.actionNeed > 0) rationale.push(`动作至少 ${round1(item.actionNeed)}s`)
    if (!rationale.length) rationale.push(`${labelForRole(item.role)}按 ${tempoLabel(tempo)}节奏权重分配`)
    return {
      index: index + 1,
      role: item.role,
      shotSize: size,
      cameraMove: move,
      purpose: purposeFor(item.role, index, items.length),
      durationSec,
      startSec,
      dialogueSec: item.chars > 0 ? round1(item.dialogueNeed) : 0,
      rationale: rationale.join('；')
    }
  })

  const sumShots = shots.reduce((acc, item) => acc + item.durationSec, 0)
  process.stdout.write(JSON.stringify({
    tempo,
    tone: String(input.tone || ''),
    durationMs: totalMs,
    totalSec: round1(sumShots),
    shots,
    warnings
  }, null, 2))
})

const PROFILES = {
  fast: { minSec: 3, maxSec: 5, pattern: ['establish', 'action', 'punch', 'reaction', 'action'], sizes: ['全景', '中景', '近景', '特写'], moves: ['手持轻晃', '快速推近', '横移', '固定短切'] },
  medium: { minSec: 3, maxSec: 8, pattern: ['establish', 'action', 'reaction', 'action', 'hold'], sizes: ['全景', '中景', '近景', '特写'], moves: ['固定', '轻推', '横移', '跟拍'] },
  slow: { minSec: 4, maxSec: 12, pattern: ['establish', 'hold', 'action', 'reaction'], sizes: ['远景', '全景', '中景', '特写'], moves: ['缓推', '缓慢横移', '固定'] }
}

const ROLE_FACTOR = { establish: 1.1, action: 1, reaction: 0.85, punch: 0.7, hold: 1.25 }

function normalizeTempo(value) {
  const text = String(value || '').trim().toLowerCase()
  if (['fast', 'quick', '紧张', '快', '急促', '热烈'].some(item => text.includes(item))) return 'fast'
  if (['slow', '抒情', '慢', '舒缓', '压抑', '沉重'].some(item => text.includes(item))) return 'slow'
  return 'medium'
}

function normalizeBeats(input, profile) {
  if (Array.isArray(input.beats) && input.beats.length) return input.beats.slice(0, 80)
  const count = Math.max(1, Math.min(80, Number(input.shots) || 6))
  return Array.from({ length: count }, (_, index) => ({
    role: index === 0 ? 'establish' : index === count - 1 ? 'hold' : profile.pattern[index % profile.pattern.length],
    weight: 1
  }))
}

function sizeFor(profile, role, index, count) {
  if (role === 'establish') return profile === PROFILES.fast ? '全景' : '全景'
  if (role === 'hold') return profile === PROFILES.slow ? '远景' : '中景'
  if (role === 'punch' || role === 'reaction') return '特写'
  return profile.sizes[Math.min(profile.sizes.length - 1, 1 + (index % 2))]
}

function purposeFor(role, index, count) {
  if (role === 'establish') return '建立空间与人物位置'
  if (role === 'punch') return '抛出信息或反转，短促落点'
  if (role === 'reaction') return '给受影响一方的反应'
  if (role === 'hold') return index === count - 1 ? '收束情绪与落点' : '留白，让观众消化'
  return '推进动作'
}

function labelForRole(role) {
  return { establish: '建立镜', action: '动作镜', reaction: '反应镜', punch: '强调镜', hold: '停留镜' }[role] || '镜头'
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