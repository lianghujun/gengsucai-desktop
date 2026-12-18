import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const ASPECTS = ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9']
export const RESOLUTIONS = ['720P', '1080P']
export const IMAGE_ASPECTS = ['1:1', '16:9', '9:16', '4:3', '3:4', '4:5']
export const CONTINUITY = ['cut', 'chain', 'match']
export const SHOT_PLAN_LIMITS = { maxItems: 80, maxDurationMs: 900000 }
export const TTS_LINES_LIMITS = { maxLines: 40 }

export async function readArgs() {
  process.stdin.setEncoding('utf8')
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  if (!raw.trim()) return {}
  try { return JSON.parse(raw) } catch { return {} }
}

export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2))
  fs.renameSync(tmp, file)
}

export function flattenShots(plan) {
  const out = []
  for (const episode of plan?.episodes || []) {
    for (const scene of episode.scenes || []) {
      for (const shot of scene.shots || []) {
        out.push({ episode, scene, shot, key: String(shot.key || '') })
      }
    }
  }
  return out
}

export function safeSegment(value) {
  return String(value).replace(/[^\w.-]+/g, '_').slice(0, 80) || 'item'
}

export function shortHash(value, length = 16) {
  return crypto.createHash('sha1').update(String(value)).digest('hex').slice(0, length)
}

export function wavDuration(buf) {
  if (!buf || buf.length < 44) return 0
  const channels = buf.readUInt16LE(22) || 1
  const sampleRate = buf.readUInt32LE(24) || 24000
  const bits = buf.readUInt16LE(34) || 16
  const bytesPerSample = Math.max(1, (bits / 8) * channels)
  let offset = 12
  while (offset + 8 <= buf.length) {
    const chunk = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    if (chunk === 'data') return size / bytesPerSample / sampleRate
    offset += 8 + size + (size % 2)
  }
  return Math.max(0, (buf.length - 44) / bytesPerSample / sampleRate)
}

export function fileWavDuration(file) {
  try { return wavDuration(fs.readFileSync(file)) } catch { return 0 }
}

export function estimateSpeechSec(text, charsPerSec = 4.3) {
  const raw = String(text || '')
  const chars = raw.replace(/[\s，。！？、；：“”‘’（）…—·,.!?;:'"()\-]/g, '').length
  const pauses = (raw.match(/[，。、；：！？…—]/g) || []).length
  return chars / (Number(charsPerSec) || 4.3) + pauses * 0.2
}

export function normalizeResolution(value, fallback = '720P') {
  const raw = String(value || '').trim()
  if (/^1080p$/i.test(raw)) return '1080P'
  if (/^720p$/i.test(raw)) return '720P'
  const legacy = /^(\d+(?:\.\d+)?)M$/i.exec(raw)
  if (legacy) return Number(legacy[1]) >= 1.25 ? '1080P' : '720P'
  if (/^4k$/i.test(raw)) return '1080P'
  return fallback
}

export function resolutionShortEdge(value) {
  return normalizeResolution(value) === '1080P' ? 1080 : 720
}

export function projectSize(aspectRatio, resolution, fallback = { width: 1280, height: 720 }) {
  const aspect = String(aspectRatio || '16:9')
  const [aw, ah] = aspect.split(':').map(Number)
  if (!aw || !ah) return fallback
  const short = resolutionShortEdge(resolution)
  const long = Math.max(256, Math.min(4096, Math.round((short * Math.max(aw / ah, ah / aw)) / 8) * 8))
  return { width: aw >= ah ? long : short, height: aw >= ah ? short : long }
}

export function imageShape(aspectRatio, resolution) {
  const aspect = String(aspectRatio || '16:9')
  if (IMAGE_ASPECTS.includes(aspect)) return { aspect }
  const [aw, ah] = aspect.split(':').map(Number)
  if (!aw || !ah) return { aspect: '16:9' }
  const { width, height } = projectSize(aspect, resolution)
  return { width: Math.min(4096, Math.max(256, width)), height: Math.min(4096, Math.max(256, height)) }
}

export function castMap(plan) {
  const map = new Map()
  for (const item of plan?.cast || []) map.set(String(item.id || ''), item)
  return map
}


export function stripDialogueLines(text, dialogue, names = {}) {
  let out = String(text || '')
  for (const line of dialogue || []) {
    const speaker = names[line.castId] || line.speaker || line.castId
    const needle = `${speaker}：${line.text}`
    if (out.includes(needle)) out = out.split(needle).join('').trim()
    const loose = String(line.text || '').trim()
    if (loose && out.includes(loose)) out = out.split(loose).join('').trim()
  }
  return out.replace(/\n{2,}/g, '\n').trim()
}


export function updateRunState(patch, statePath = 'run-state.json') {
  const file = path.resolve(statePath)
  const state = readJson(file, {}) || {}
  Object.assign(state, patch || {})
  state.updatedAt = new Date().toISOString()
  writeJson(file, state)
  return state
}

function cappedList(list, max) {
  const items = Array.isArray(list) ? list : []
  if (items.length <= max) return items
  return [...items.slice(0, max), `…另有 ${items.length - max} 条未列出（共 ${items.length} 条）`]
}

export function requirePlanLints(planPath, plan, names = ['story-lint', 'plan-lint', 'continuity-lint']) {
  const dir = path.dirname(fileURLToPath(import.meta.url))
  const results = []
  for (const name of names) {
    const script = path.join(dir, `${name}.mjs`)
    if (!fs.existsSync(script)) continue
    const run = spawnSync(process.execPath, [script], {
      input: JSON.stringify({ planPath, plan, writeState: false }),
      encoding: 'utf8',
      timeout: 8000,
      maxBuffer: 4 * 1024 * 1024
    })
    let result = null
    try { result = JSON.parse(String(run.stdout || '').trim()) } catch {}
    if (run.status !== 0 || !result?.ok) {
      const errors = Array.isArray(result?.errors) ? result.errors : [String(run.stderr || '校验失败').trim()]
      return { ok: false, gate: name, errors: cappedList(errors, 20), warnings: cappedList(result?.warnings, 10) }
    }
    results.push({ gate: name, warnings: cappedList(result?.warnings, 10) })
  }
  return { ok: true, gates: results }
}

export function requirePlanGate(planPath, plan, names = ['story-lint', 'plan-lint', 'continuity-lint']) {
  const gate = requirePlanLints(planPath, plan, names)
  if (!gate.ok) {
    exitJson({
      ok: false,
      error: `计划未通过 ${gate.gate} 校验，不能进入生成阶段。先读 errors 批量修复，再重新运行校验。`,
      lint: gate
    }, 1)
  }
  return gate
}

export function workspaceRoot() {
  const cwd = process.cwd()
  return path.basename(cwd).toLowerCase() === 'out' ? path.dirname(cwd) : cwd
}

export function resolveWorkspacePath(value, { mustExist = false } = {}) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (path.isAbsolute(raw)) return mustExist ? (fs.existsSync(raw) ? raw : '') : raw
  const cwd = process.cwd()
  const root = workspaceRoot()
  const candidates = [path.resolve(cwd, raw), path.resolve(root, raw)]
  if (!/^(in|out|tmp|source)[\\/]/i.test(raw)) {
    for (const dir of ['out', 'in', 'tmp', 'source']) candidates.push(path.resolve(root, dir, raw))
  }
  for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate
  if (mustExist) return ''
  return path.resolve(cwd, raw)
}

export function exitJson(payload, code = 0) {
  console.log(JSON.stringify(payload, null, 1))
  process.exit(code)
}