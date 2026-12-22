export const DIALOGUE_RHYTHM = {
  maxMsPerChar: 180,
  sparseMinDurationMs: 6000,
  sparseMinCharsPerSec: 1
} as const

export function dialogueCharCount(text: string): number {
  let count = 0
  for (const char of String(text || '')) {
    if (/[\p{L}\p{N}]/u.test(char)) count += 1
  }
  return count
}

export interface DialogueLineLike {
  id?: string | null
  text?: string | null
  overlap?: boolean | null
}

export interface DialogueMeasure {
  chars: number
  effectiveChars: number
  overlapLines: number
}

export function measureDialogueLines(lines: DialogueLineLike[]): DialogueMeasure {
  const items = (Array.isArray(lines) ? lines : [])
    .map(line => ({ count: dialogueCharCount(String(line?.text || '')), overlap: line?.overlap === true }))
    .filter(item => item.count > 0)
  let chars = 0
  let effectiveChars = 0
  let overlapLines = 0
  let index = 0
  while (index < items.length) {
    const head = items[index]
    chars += head.count
    if (index + 1 < items.length && items[index + 1].overlap) {
      let groupMax = head.count
      let next = index + 1
      while (next < items.length && items[next].overlap) {
        chars += items[next].count
        overlapLines += 1
        groupMax = Math.max(groupMax, items[next].count)
        next += 1
      }
      effectiveChars += groupMax
      index = next
    } else {
      effectiveChars += head.count
      index += 1
    }
  }
  return { chars, effectiveChars, overlapLines }
}

function stripOuterDialogueQuotes(text: string): string {
  return String(text || '')
    .trim()
    .replace(/^[\s“”"'「」『』]+/, '')
    .replace(/[\s“”"'「」『』]+$/, '')
}

export function normalizeDialogueForSource(text: string): string {
  return stripOuterDialogueQuotes(text).replace(/\s+/g, '')
}

function dialogueSnippet(text: string): string {
  const value = String(text || '').replace(/\s+/g, ' ').trim()
  return value.length > 32 ? `${value.slice(0, 32)}…` : value
}

export function validateDialogueLines(lines: DialogueLineLike[], sourceScript: string): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  const list = Array.isArray(lines) ? lines : []
  const sourceNorm = normalizeDialogueForSource(String(sourceScript || ''))
  let cursor = 0
  let seenText = false
  for (let index = 0; index < list.length; index += 1) {
    const line = list[index]
    const text = String(line?.text || '').trim()
    if (!text) continue
    const id = String(line?.id || '').trim() || `#${index + 1}`
    if (line?.overlap === true && !seenText) {
      errors.push(`台词「${id}」是第一句，不能标 overlap:true；交叠组从第二句起标，组首句不标`)
    }
    seenText = true
    if (!sourceNorm) continue
    const needle = normalizeDialogueForSource(text)
    if (!needle) continue
    const at = sourceNorm.indexOf(needle, cursor)
    if (at >= 0) {
      cursor = at + needle.length
      continue
    }
    const earlier = sourceNorm.indexOf(needle)
    if (earlier >= 0) errors.push(`台词「${id}」顺序与原稿不一致：${dialogueSnippet(text)}`)
    else errors.push(`台词「${id}」与原稿不一致或不在原稿中（需逐字保留）：${dialogueSnippet(text)}`)
  }
  return { errors, warnings }
}

export interface DialogueRhythmIssue {
  code: 'dialogue-dense' | 'dialogue-sparse'
  evidence: string
  suggestion: string
  dialogueChars: number
  effectiveChars: number
  overlapLines: number
  charsPerSec: number | null
  effectiveCharsPerSec: number | null
}

export function checkDialogueRhythm(
  durationMs: number,
  dialogueChars: number,
  options: { durationNote?: string; usedVideo?: boolean; effectiveChars?: number; overlapCount?: number } = {}
): DialogueRhythmIssue | null {
  if (dialogueChars <= 0 || durationMs <= 0) return null
  const effectiveChars = Math.max(0, options.effectiveChars ?? dialogueChars)
  const overlapLines = Math.max(0, Number(options.overlapCount) || 0)
  const durationSec = durationMs / 1000
  const charsPerSec = Number((dialogueChars / durationSec).toFixed(2))
  const effectiveCharsPerSec = Number((effectiveChars / durationSec).toFixed(2))
  const note = options.durationNote || ''
  const overlapNote = overlapLines > 0 && effectiveChars < dialogueChars
    ? `（${overlapLines} 句交叠，按组有效 ${effectiveChars} 字计，原始 ${dialogueChars} 字）`
    : ''
  if (durationMs < effectiveChars * DIALOGUE_RHYTHM.maxMsPerChar) {
    return {
      code: 'dialogue-dense',
      evidence: `台词 ${dialogueChars} 字${overlapNote}，镜头时长 ${durationSec.toFixed(1)}s${note}，有效约 ${effectiveCharsPerSec} 字/秒，超过舒适语速上限（约 ${(1000 / DIALOGUE_RHYTHM.maxMsPerChar).toFixed(1)} 字/秒）`,
      suggestion: options.usedVideo
        ? '核对视频里台词是否念完或听不清；念不完就按完整句界或动作/反应变化拆镜，或按更长时长重新生成。durationMs 是计划节奏，采用视频结果后会按视频实际时长更新，不能只改数字延长已采用视频'
        : '同组群声按 overlap:true 归并，或把计划时长调到能念完的长度（单镜上限 20 秒）；必须在句界或动作/反应变化处拆镜，不拆半句',
      dialogueChars,
      effectiveChars,
      overlapLines,
      charsPerSec,
      effectiveCharsPerSec
    }
  }
  if (durationMs >= DIALOGUE_RHYTHM.sparseMinDurationMs && charsPerSec < DIALOGUE_RHYTHM.sparseMinCharsPerSec) {
    return {
      code: 'dialogue-sparse',
      evidence: `台词 ${dialogueChars} 字${overlapNote}，镜头时长 ${durationSec.toFixed(1)}s${note}，约 ${charsPerSec} 字/秒，有较长无台词时段`,
      suggestion: options.usedVideo
        ? '若是刻意的停顿/动作留白可保留；若节奏拖沓，缩短该镜时长并重新生成，或与相邻短镜合并。采用视频结果后以视频实际时长为准'
        : '若是刻意的停顿/动作留白可保留；若节奏拖沓，缩短计划时长或与相邻镜合并后再提交',
      dialogueChars,
      effectiveChars,
      overlapLines,
      charsPerSec,
      effectiveCharsPerSec
    }
  }
  return null
}
