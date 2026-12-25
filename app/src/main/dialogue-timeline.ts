import { DIALOGUE_RHYTHM, dialogueCharCount } from './agent/dialogue-rhythm'

export interface DialogueTimelineLine {
  id: string
  text: string
  startMs: number
  endMs: number
  estimatedMs: number
  overlap: boolean
  explicitStart: boolean
}

export interface DialogueTimelineIssue {
  code: 'dialogue-start-outside' | 'dialogue-overflow'
  lineId: string
  message: string
}

export interface DialogueTimeline {
  durationMs: number
  lines: DialogueTimelineLine[]
  lastEndMs: number
  overflowMs: number
  issues: DialogueTimelineIssue[]
}

/** 台词时长的唯一估算口径：按有效字数与 DIALOGUE_RHYTHM.maxMsPerChar 计算，最少 600ms；规划门禁与字幕默认时点共用。 */
export function dialogueSpeechMs(text: string): number {
  const chars = dialogueCharCount(text)
  return Math.max(600, chars * DIALOGUE_RHYTHM.maxMsPerChar)
}

/** 一组台词按节奏需要的最短语音时长：交叠组只取组内最长一句，与字幕/时轴估算同一口径。 */
export function dialogueExpectedSpeechMs(lines: { text?: string | null; overlap?: boolean | null }[]): number {
  const items = (Array.isArray(lines) ? lines : [])
    .map(line => ({ text: String(line?.text || '').trim(), overlap: line?.overlap === true }))
    .filter(item => item.text)
  let total = 0
  let index = 0
  while (index < items.length) {
    if (index + 1 < items.length && items[index + 1].overlap) {
      let end = index + 1
      let longest = dialogueSpeechMs(items[index].text)
      while (end < items.length && items[end].overlap) {
        longest = Math.max(longest, dialogueSpeechMs(items[end].text))
        end += 1
      }
      total += longest
      index = end
    } else {
      total += dialogueSpeechMs(items[index].text)
      index += 1
    }
  }
  return total
}

export function buildDialogueTimeline(
  dialogue: { id?: string | null; text?: string | null; startMs?: number | null; overlap?: boolean | null }[],
  durationMs: number,
  options: { gapMs?: number } = {}
): DialogueTimeline {
  const total = Math.max(0, Math.round(Number(durationMs) || 0))
  const gapMs = Math.max(0, Math.round(Number(options.gapMs) || 250))
  const lines: DialogueTimelineLine[] = []
  const issues: DialogueTimelineIssue[] = []
  let cursor = 0
  let lastEndMs = 0
  for (const [index, raw] of (Array.isArray(dialogue) ? dialogue : []).entries()) {
    const text = String(raw?.text || '').trim()
    if (!text) continue
    const id = String(raw?.id || '').trim() || `line-${index + 1}`
    const explicit = raw?.startMs != null && Number.isFinite(Number(raw.startMs)) && Number(raw.startMs) >= 0
      ? Math.round(Number(raw.startMs))
      : null
    const overlap = raw?.overlap === true && lines.length > 0
    const estimatedMs = dialogueSpeechMs(text)
    const startMs = explicit != null
      ? explicit
      : overlap ? lines[lines.length - 1].startMs : cursor
    const endMs = startMs + estimatedMs
    const line: DialogueTimelineLine = { id, text, startMs, endMs, estimatedMs, overlap, explicitStart: explicit != null }
    lines.push(line)
    lastEndMs = Math.max(lastEndMs, endMs)
    if (total > 0) {
      if (startMs >= total) {
        issues.push({ code: 'dialogue-start-outside', lineId: id, message: `台词「${id}」起点 ${(startMs / 1000).toFixed(2)}s 已超出镜头时长 ${(total / 1000).toFixed(1)}s` })
      } else if (endMs > total + 100) {
        issues.push({ code: 'dialogue-overflow', lineId: id, message: `台词「${id}」预计到 ${(endMs / 1000).toFixed(2)}s，超过镜头时长 ${(total / 1000).toFixed(1)}s` })
      }
    }
    cursor = overlap ? Math.max(cursor, endMs) : endMs + gapMs
  }
  return {
    durationMs: total,
    lines,
    lastEndMs,
    overflowMs: total > 0 ? Math.max(0, lastEndMs - total) : 0,
    issues
  }
}
