import fs from 'node:fs'

export interface RetimeWavPart {
  id: string
  startMs: number
  file: string
}

export interface RetimeTimeline {
  buffer: Buffer
  durationMs: number
  speechEndMs: number
  lines: { id: string; startMs: number; durationMs: number; endMs: number }[]
  warnings: string[]
}

export function wavSeconds(file: string): number {
  return wavInfo(fs.readFileSync(file)).durationMs / 1000
}

export function buildRetimeWav(parts: RetimeWavPart[], gapMs = 250): RetimeTimeline {
  if (!parts.length) throw new Error('没有可合并的台词音频')
  const parsed = parts.map(part => ({ part, ...parsePcm(fs.readFileSync(part.file)) }))
  const first = parsed[0]
  for (const item of parsed.slice(1)) {
    if (item.channels !== first.channels || item.sampleRate !== first.sampleRate || item.bits !== first.bits) {
      throw new Error('逐句 WAV 的采样率、声道或位深不一致，无法合并')
    }
  }
  if (first.bits !== 16) throw new Error('只有 16bit PCM WAV 支持重排')
  const frameBytes = first.channels * 2
  const bytesPerMs = first.sampleRate * frameBytes / 1000
  const chunks: Buffer[] = []
  const lines: RetimeTimeline['lines'] = []
  const warnings: string[] = []
  const minGapMs = Math.max(0, gapMs)
  let prevEndMs = 0
  for (const [index, item] of parsed.entries()) {
    const durationMs = Math.round(item.data.length / bytesPerMs)
    const startMs = Math.max(0, Math.round(Number(item.part.startMs) || 0))
    if (index > 0 && startMs < prevEndMs - 1) {
      throw new Error(`台词 ${item.part.id} 的 startMs ${startMs} 与上一句重叠：上一句到 ${Math.round(prevEndMs)}ms；先把这一句往后移`)
    }
    if (index > 0 && minGapMs > 0 && startMs < prevEndMs + minGapMs - 1) {
      warnings.push(`台词 ${item.part.id} 与上一句只隔 ${Math.max(0, startMs - Math.round(prevEndMs))}ms，少于句间静音 ${minGapMs}ms；按 startMs 保留`)
    }
    const silenceMs = Math.max(0, Math.round(startMs - prevEndMs))
    if (silenceMs > 0) chunks.push(Buffer.alloc(Math.round(silenceMs * bytesPerMs)))
    chunks.push(item.data)
    const endMs = startMs + durationMs
    lines.push({ id: item.part.id, startMs, durationMs, endMs })
    prevEndMs = endMs
  }
  const speechEndMs = prevEndMs
  const data = Buffer.concat(chunks)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(first.channels, 22)
  header.writeUInt32LE(first.sampleRate, 24)
  header.writeUInt32LE(first.sampleRate * frameBytes, 28)
  header.writeUInt16LE(frameBytes, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return { buffer: Buffer.concat([header, data]), durationMs: speechEndMs, speechEndMs, lines, warnings }
}

function wavInfo(buf: Buffer): { durationMs: number } {
  const channels = buf.readUInt16LE(22) || 1
  const sampleRate = buf.readUInt32LE(24) || 24000
  const bits = buf.readUInt16LE(34) || 16
  const bytesPerSample = Math.max(1, (bits / 8) * channels)
  let offset = 12
  while (offset + 8 <= buf.length) {
    const chunk = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    if (chunk === 'data') return { durationMs: (size / bytesPerSample / sampleRate) * 1000 }
    offset += 8 + size + (size % 2)
  }
  return { durationMs: Math.max(0, ((buf.length - 44) / bytesPerSample / sampleRate) * 1000) }
}

function parsePcm(buf: Buffer): { channels: number; sampleRate: number; bits: number; data: Buffer } {
  const channels = buf.readUInt16LE(22) || 1
  const sampleRate = buf.readUInt32LE(24) || 24000
  const bits = buf.readUInt16LE(34) || 16
  let offset = 12
  while (offset + 8 <= buf.length) {
    const chunk = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    if (chunk === 'data') return { channels, sampleRate, bits, data: buf.subarray(offset + 8, Math.min(buf.length, offset + 8 + size)) }
    offset += 8 + size + (size % 2)
  }
  throw new Error('WAV 缺少 data 块')
}
