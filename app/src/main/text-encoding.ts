import fs from 'node:fs'

const TITLE_SAMPLE_BYTES = 64 * 1024
const DECORATION_LINE = /^[\s=\-_*#~·•—–]+$/
const URL_LINE = /https?:\/\/|www\./i

export type ScriptEncoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'gb18030'

function hasPrefix(buffer: Buffer, bytes: number[]): boolean {
  if (buffer.length < bytes.length) return false
  for (let index = 0; index < bytes.length; index += 1) {
    if (buffer[index] !== bytes[index]) return false
  }
  return true
}

function utf16Hint(buffer: Buffer): ScriptEncoding | null {
  const length = Math.min(buffer.length, 4096)
  if (length < 16) return null
  const pairs = Math.floor(length / 2)
  let evenZero = 0
  let oddZero = 0
  for (let index = 0; index < pairs; index += 1) {
    if (buffer[index * 2] === 0) evenZero += 1
    if (buffer[index * 2 + 1] === 0) oddZero += 1
  }
  if (evenZero + oddZero < 4) return null
  if (oddZero >= evenZero * 4 + 4) return 'utf-16le'
  if (evenZero >= oddZero * 4 + 4) return 'utf-16be'
  return null
}

function isValidUtf8(buffer: Buffer, partial: boolean): boolean {
  if (!buffer.length) return true
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer, { stream: partial })
    return true
  } catch {
    return false
  }
}

export function decodeTextBufferWithEncoding(buffer: Buffer, opts: { partial?: boolean } = {}): { text: string; encoding: ScriptEncoding } {
  if (!buffer.length) return { text: '', encoding: 'utf-8' }
  let encoding: ScriptEncoding = 'utf-8'
  let start = 0
  if (hasPrefix(buffer, [0xef, 0xbb, 0xbf])) {
    start = 3
  } else if (hasPrefix(buffer, [0xff, 0xfe])) {
    encoding = 'utf-16le'
    start = 2
  } else if (hasPrefix(buffer, [0xfe, 0xff])) {
    encoding = 'utf-16be'
    start = 2
  } else {
    const hint = utf16Hint(buffer)
    if (hint) encoding = hint
    else if (!isValidUtf8(buffer, opts.partial === true)) encoding = 'gb18030'
  }
  let text = new TextDecoder(encoding, { fatal: false }).decode(buffer.subarray(start), { stream: opts.partial === true })
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return { text, encoding }
}

export function decodeTextBuffer(buffer: Buffer, opts: { partial?: boolean } = {}): string {
  return decodeTextBufferWithEncoding(buffer, opts).text
}

export function readTextFileSync(file: string): string {
  return decodeTextBuffer(fs.readFileSync(file))
}

export function extractScriptTitle(text: string, fallback: string): string {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  let seen = 0
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    seen += 1
    if (seen > 40) break
    if (DECORATION_LINE.test(line) || URL_LINE.test(line)) continue
    return line.slice(0, 60)
  }
  return fallback
}

export function readScriptTitle(file: string, fallback: string): string {
  const fd = fs.openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(TITLE_SAMPLE_BYTES)
    const read = fs.readSync(fd, buffer, 0, buffer.length, 0)
    return extractScriptTitle(decodeTextBuffer(buffer.subarray(0, read), { partial: read === TITLE_SAMPLE_BYTES }), fallback)
  } finally {
    fs.closeSync(fd)
  }
}
