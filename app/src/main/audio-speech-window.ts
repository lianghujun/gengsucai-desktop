import { spawn } from 'node:child_process'

export interface SpeechWindow {
  durationMs: number
  leadingSilenceMs: number
  trailingSilenceMs: number
  speechStartMs: number
  speechEndMs: number
  speechMs: number
}

export interface SpeechTrim {
  inMs: number
  outMs: number
}

const LEAD_PAD_MS = 200
const TAIL_PAD_MS = 250
const MIN_TRIM_MS = 300
const MIN_SPEECH_MS = 400
const MIN_SHOT_MS = 800

/** 解析 FFmpeg silencedetect 输出：头尾静音达到阈值才给出语音起止窗口，整段静音或读不到静音信息返回 null。 */
export function parseSilenceDetect(stderr: string, durationMs: number): SpeechWindow | null {
  const total = Math.max(0, Math.round(Number(durationMs) || 0))
  if (total < 400) return null
  const intervals: { startMs: number; endMs: number | null }[] = []
  const re = /silence_(start|end):\s*(-?\d+(?:\.\d+)?)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(String(stderr || '')))) {
    const value = Math.max(0, Math.min(total, Math.round(Number(match[2]) * 1000)))
    if (match[1] === 'start') {
      intervals.push({ startMs: value, endMs: null })
    } else if (intervals.length) {
      const open = intervals[intervals.length - 1]
      if (open.endMs == null) open.endMs = value
    }
  }
  if (!intervals.length) return null
  for (const item of intervals) if (item.endMs == null) item.endMs = total
  const sorted = intervals
    .filter(item => (item.endMs as number) > item.startMs)
    .sort((a, b) => a.startMs - b.startMs)
  if (!sorted.length) return null
  const first = sorted[0]
  const last = sorted[sorted.length - 1]
  const leadingSilenceMs = first.startMs <= 40 ? Math.max(0, Math.min(total, first.endMs as number)) : 0
  const trailingSilenceMs = (last.endMs as number) >= total - 40 ? Math.max(0, total - last.startMs) : 0
  const speechStartMs = Math.min(total, leadingSilenceMs)
  const speechEndMs = Math.max(speechStartMs, total - trailingSilenceMs)
  if (speechEndMs - speechStartMs < MIN_SPEECH_MS) return null
  return {
    durationMs: total,
    leadingSilenceMs,
    trailingSilenceMs,
    speechStartMs,
    speechEndMs,
    speechMs: speechEndMs - speechStartMs
  }
}

/** 按语音窗口给镜头默认入出点：只裁掉达到阈值的头/尾静音并留出缓冲；不满足最小镜头时长或无需裁切时返回 null。 */
export function computeDialogueTrim(window: SpeechWindow | null, durationMs: number, options: { head?: boolean; tail?: boolean } = {}): SpeechTrim | null {
  if (!window) return null
  const total = Math.max(0, Math.round(Number(durationMs) || window.durationMs || 0))
  if (total < MIN_SHOT_MS) return null
  const head = options.head !== false
  const tail = options.tail !== false
  const inMs = head && window.leadingSilenceMs >= MIN_TRIM_MS
    ? Math.max(0, Math.floor(window.speechStartMs - LEAD_PAD_MS))
    : 0
  const outMs = tail && window.trailingSilenceMs >= MIN_TRIM_MS
    ? Math.min(total, Math.ceil(window.speechEndMs + TAIL_PAD_MS))
    : total
  if (outMs - inMs < MIN_SHOT_MS) return null
  if (inMs <= 0 && outMs >= total) return null
  return { inMs, outMs }
}

export interface DialogueSpeechIssue {
  code: 'gen-speech-short' | 'gen-speech-late' | 'gen-speech-trail'
  severity: 'important' | 'suggestion'
  evidence: string
  suggestion: string
}

/** 生成审查的台词时轴检查：语音明显短于台词估算、或开口过晚/收尾静音过长时给证据与修法。 */
export function dialogueSpeechIssues(window: SpeechWindow | null, expectedSpeechMs: number, durationMs: number): DialogueSpeechIssue[] {
  if (!window) return []
  const issues: DialogueSpeechIssue[] = []
  const total = Math.max(0, Math.round(Number(durationMs) || window.durationMs || 0))
  if (expectedSpeechMs >= 1200 && window.speechMs < expectedSpeechMs * 0.5 && expectedSpeechMs - window.speechMs > 800) {
    issues.push({
      code: 'gen-speech-short',
      severity: 'important',
      evidence: `检测到有效语音 ${(window.speechMs / 1000).toFixed(2)}s（${(window.speechStartMs / 1000).toFixed(2)}–${(window.speechEndMs / 1000).toFixed(2)}s），台词按节奏约需 ${(expectedSpeechMs / 1000).toFixed(2)}s`,
      suggestion: '核对音轨里是否每句台词都说全、是否被截断；漏读或截断需重新生成'
    })
  }
  if (total >= 3000) {
    if (window.leadingSilenceMs >= 1500 && window.leadingSilenceMs >= total * 0.35) {
      issues.push({
        code: 'gen-speech-late',
        severity: 'suggestion',
        evidence: `台词在 ${(window.leadingSilenceMs / 1000).toFixed(2)}s 后才开口，占镜头 ${(total / 1000).toFixed(1)}s 的 ${Math.round(window.leadingSilenceMs / total * 100)}%`,
        suggestion: '确认开场动作或停顿是否设计；若无必要，重生成让台词更早开口，或在剪辑里裁掉头部静音'
      })
    }
    if (window.trailingSilenceMs >= 1500 && window.trailingSilenceMs >= total * 0.35) {
      issues.push({
        code: 'gen-speech-trail',
        severity: 'suggestion',
        evidence: `台词结束后还有 ${(window.trailingSilenceMs / 1000).toFixed(2)}s 静音，占镜头 ${(total / 1000).toFixed(1)}s 的 ${Math.round(window.trailingSilenceMs / total * 100)}%`,
        suggestion: '确认收尾动作或留白是否设计；可缩短镜头或在剪辑里裁尾，承接下一镜的镜头保留尾帧连续性'
      })
    }
  }
  return issues
}

export function detectSpeechWindow(ffmpeg: string, file: string, durationMs: number, timeoutMs = 60000): Promise<SpeechWindow | null> {
  return new Promise(resolve => {
    if (!ffmpeg) { resolve(null); return }
    let settled = false
    let timer: NodeJS.Timeout | null = null
    const finish = (value: SpeechWindow | null) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(value)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'silencedetect=noise=-35dB:d=0.35', '-f', 'null', '-'], {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe']
      })
    } catch {
      resolve(null)
      return
    }
    let stderr = ''
    timer = setTimeout(() => {
      try { child.kill() } catch {}
      finish(null)
    }, timeoutMs)
    child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-16000) })
    child.on('error', () => finish(null))
    child.on('close', () => finish(parseSilenceDetect(stderr, durationMs)))
  })
}
