import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { DEFAULT_INFERENCE_OPTIONS } from '../shared/types'
import type { ComponentsReport, SettingsState, InferenceOptions, CastRole, SpokenKind, PromptExtras, IndividualEntityType, IndividualTrait, TierSelection } from '../shared/types'
import type { Dictionary, DictGroup } from './db'
import { readGgufMeta } from './components'
import { sanitizeSubjectText, subjectTraits } from './subject'

const PROMPT_VER = 9
const SCHEMA_VER = 3
const AUTO_TAG_MIN_CONF = 0.6

export interface EngineRuntime {
  baseUrl: string
  modelLabel: string
  modelKey: string
  external: boolean
  child?: ChildProcess
  stop: () => void
}

const runtimeCache: { key: string; runtime: EngineRuntime } | null = null as any
let cached: { key: string; runtime: EngineRuntime } | null = null

function modelKeyOf(settings: SettingsState, report: ComponentsReport | null): string {
  const p = settings.modelPath || report?.active.model || ''
  try { return p + '@' + (fs.statSync(p).mtimeMs || 0) } catch { return p }
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}

async function waitHealth(url: string, signal: AbortSignal, timeoutMs = 90000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (signal.aborted) throw new Error('已取消')
    try {
      const res = await fetch(url + '/health', { signal: AbortSignal.timeout(1500) })
      if (res.ok) return
    } catch {}
    await new Promise(r => setTimeout(r, 800))
  }
  throw new Error('推理服务启动超时')
}

function runCapture(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise(resolve => {
    let out = ''
    let done = false
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const finish = () => { if (done) return; done = true; clearTimeout(timer); resolve(out) }
    const timer = setTimeout(() => { try { child.kill() } catch {}; finish() }, timeoutMs)
    child.stdout?.on('data', d => { out += String(d) })
    child.on('error', () => finish())
    child.on('close', () => finish())
  })
}

let vramCache: { at: number; totalMB: number; freeMB: number } | null = null
async function gpuVram(): Promise<{ totalMB: number; freeMB: number } | null> {
  if (vramCache && Date.now() - vramCache.at < 60000) return vramCache
  const out = await runCapture('nvidia-smi', ['--query-gpu=memory.total,memory.free', '--format=csv,noheader,nounits'], 3000)
  const line = out.trim().split(/\r?\n/)[0] || ''
  const [total, free] = line.split(',').map(x => Number(x.trim()))
  if (!Number.isFinite(total) || !Number.isFinite(free)) return null
  vramCache = { at: Date.now(), totalMB: total, freeMB: free }
  return vramCache
}

interface EnginePlan {
  gpuLayers: number
  ctx: number
  kvType: 'f16' | 'q8_0'
  kvOffload: boolean
  useMmap: boolean
  note: string
  auto: boolean
}

async function makeEnginePlan(settings: SettingsState, modelPath: string, mmproj: string, backend: string): Promise<EnginePlan> {
  const inf: InferenceOptions = settings.inference || DEFAULT_INFERENCE_OPTIONS
  const ctx = inf.contextSize || DEFAULT_INFERENCE_OPTIONS.contextSize
  const base = { ctx, kvType: inf.kvType, kvOffload: inf.kvOffload, useMmap: inf.useMmap, auto: inf.autoMemory }
  if (!inf.autoMemory) {
    return { ...base, gpuLayers: inf.gpuLayers, note: '手动参数', auto: false }
  }
  const gpuCapable = backend === 'CUDA' || backend === 'Vulkan'
  if (!gpuCapable) {
    return { ...base, gpuLayers: 0, kvOffload: false, kvType: 'q8_0', note: '自动：CPU 运行', auto: true }
  }
  let weightsMB = 0
  try { weightsMB += fs.statSync(modelPath).size / 1048576 } catch {}
  try { weightsMB += fs.statSync(mmproj).size / 1048576 } catch {}
  const blockCount = readGgufMeta(modelPath).blockCount || 36
  const kvMB = (ctx / 8192) * Math.max(256, blockCount * 16)
  const v = await gpuVram()
  const freeMB = v ? v.freeMB : 6144
  const reserveMB = 1400
  const available = Math.max(0, freeMB - reserveMB)
  const full = (kv: number) => weightsMB + kv <= available
  if (full(kvMB)) {
    return { ...base, gpuLayers: 999, kvOffload: true, kvType: 'f16', note: `自动：全 GPU（${blockCount} 层）`, auto: true }
  }
  if (full(kvMB * 0.5)) {
    return { ...base, gpuLayers: 999, kvOffload: true, kvType: 'q8_0', note: `自动：全 GPU + Q8 KV（${blockCount} 层）`, auto: true }
  }
  if (weightsMB <= available) {
    return { ...base, gpuLayers: 999, kvOffload: false, kvType: 'q8_0', note: `自动：全 GPU + KV 放内存（${blockCount} 层）`, auto: true }
  }
  const fraction = Math.max(0, Math.min(1, (available * 0.92) / Math.max(1, weightsMB)))
  const gpuLayers = Math.max(0, Math.floor(blockCount * fraction))
  return {
    ...base,
    gpuLayers,
    kvOffload: false,
    kvType: 'q8_0',
    note: gpuLayers > 0 ? `自动：分层卸载 ${gpuLayers}/${blockCount} 层，KV 放内存` : '自动：显存不足，CPU 运行',
    auto: true
  }
}

export async function ensureEngine(settings: SettingsState, report: ComponentsReport | null, signal?: AbortSignal, tier?: TierSelection | null): Promise<EngineRuntime> {
  const service = settings.serviceUrl || report?.active.serviceUrl || null
  const modelPath = (tier?.path || settings.modelPath || report?.active.model || null)
  const mmproj = (tier?.mmprojPath || settings.mmprojPath || report?.active.mmproj || null)
  const llama = settings.llamaPath || report?.active.llama || null
  const quality = tier?.selected || settings.quality
  const key = [service, modelPath, mmproj, llama, quality, JSON.stringify(settings.inference || DEFAULT_INFERENCE_OPTIONS)].join('|') + '|' + modelKeyOf(settings, report)
  if (service) {
    const baseUrl = service.replace(/\/$/, '')
    const modelLabel = report?.services.find(s => s.path === service)?.detail.models as string || service
    const rt: EngineRuntime = { baseUrl, modelLabel, modelKey: key, external: true, stop: () => {} }
    return rt
  }
  if (!modelPath) throw new Error('没有可用的视觉模型，请先在设置 → 存储中检测或下载')
  if (!mmproj) throw new Error('模型缺少视觉编码器 mmproj')
  if (!llama && !service) throw new Error('没有可用的 llama-server，请先在设置 → 存储中检测或下载')
  if (cached && cached.key === key && cached.runtime.child && cached.runtime.child.exitCode === null) return cached.runtime
  if (cached) { try { cached.runtime.stop() } catch {}; cached = null }

  const backendScore = (c: { valid: boolean; detail: Record<string, unknown>; path: string | null }) => {
    const b = String(c.detail.backend || '')
    return (b === 'CUDA' ? 100 : b === 'Vulkan' ? 70 : 10) + (c.valid ? 10 : -1000)
  }
  const candidates: string[] = []
  const addCandidate = (p: string | null | undefined) => {
    if (p && !candidates.includes(p)) candidates.push(p)
  }
  addCandidate(llama)
  if (report) {
    for (const c of [...report.llama].sort((a, b) => backendScore(b) - backendScore(a))) {
      if (c.valid) addCandidate(c.path)
    }
  }
  if (!candidates.length) throw new Error('没有可用的 llama-server，请先在设置 → 存储中检测或下载')

  let lastError: string | null = null
  for (const exe of candidates) {
    const port = await freePort()
    const baseUrl = `http://127.0.0.1:${port}`
    const backendInfo = report?.llama.find(c => c.path === exe)
    const backend = String(backendInfo?.detail.backend || (/cuda/i.test(exe) ? 'CUDA' : /vulkan/i.test(exe) ? 'Vulkan' : 'CPU'))
    const plan = await makeEnginePlan(settings, modelPath, mmproj, backend)
    const args = [
      '-m', modelPath,
      '--mmproj', mmproj,
      '-c', String(plan.ctx),
      '-ngl', String(plan.gpuLayers),
      '--host', '127.0.0.1',
      '--port', String(port),
      '--jinja',
      '--no-webui'
    ]
    if (!plan.kvOffload && plan.gpuLayers > 0) args.push('--no-kv-offload')
    if (plan.kvType === 'q8_0') args.push('--cache-type-k', 'q8_0', '--cache-type-v', 'q8_0')
    if (!plan.useMmap) args.push('--no-mmap')
    const logs: string[] = []
    const child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], cwd: path.dirname(exe) })
    child.stdout?.on('data', d => { logs.push(String(d)); if (logs.length > 100) logs.shift() })
    child.stderr?.on('data', d => { logs.push(String(d)); if (logs.length > 100) logs.shift() })
    const stop = () => { try { child.kill() } catch {} }
    const onAbort = () => stop()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      await waitHealth(baseUrl, signal || new AbortController().signal, 180000)
      const rt: EngineRuntime = {
        baseUrl,
        modelLabel: path.basename(modelPath),
        modelKey: key,
        external: false,
        child,
        stop: () => { try { child.kill() } catch {}; if (cached?.runtime === rt) cached = null }
      }
      signal?.removeEventListener('abort', onAbort)
      cached = { key, runtime: rt }
      return rt
    } catch (e: any) {
      stop()
      lastError = (logs.slice(-8).join('').trim() || e?.message || '') + ' [' + path.basename(exe) + ' · ' + plan.note + ']'
      if (signal?.aborted) break
    }
  }
  throw new Error('推理服务启动失败：' + (lastError || '未知原因'))
}

export function stopEngine(): void {
  if (cached) { try { cached.runtime.stop() } catch {}; cached = null }
}

export function engineInfo(rt: EngineRuntime): { label: string; model: string; external: boolean } {
  return { label: rt.external ? '外部服务' : 'llama.cpp', model: rt.modelLabel.replace(/\.gguf$/i, ''), external: rt.external }
}

function groupValues(g: DictGroup): string[] {
  return g.values.map(v => typeof v === 'string' ? v : v.name)
}

function groupLine(g: DictGroup): string {
  return `${g.name}${g.multi ? '（可多选）' : '（单选）'}：${groupValues(g).join('/')}`
}

function extraBlock(extra: string | undefined): string[] {
  const text = (extra || '').trim().slice(0, 2000)
  return text ? ['用户补充指令（优先遵守，但不得改动字段名、候选值、JSON 结构或编造内容）：', text] : []
}

const CORE_GROUPS = new Set([
  'scene_space', 'scene_place', 'subject', 'action', 'emotion', 'camera_azimuth', 'camera_height',
  'camera_size', 'camera_motion', 'style', 'color_hue', 'color_tone', 'light_source', 'light_direction',
  'composition', 'era_scale', 'region', 'urban_rural', 'headcount', 'time_of_day', 'weather',
  'narrative', 'theme', 'authenticity'
])

function buildSchema(groups: DictGroup[], kind: 'image' | 'video' | 'text', requiredKeys: Set<string>): Record<string, unknown> {
  const props: Record<string, unknown> = {}
  for (const g of groups) {
    const core = requiredKeys.has(g.key)
    props[g.name] = {
      type: 'array',
      items: { type: 'string', enum: [...groupValues(g), '无法判断'] },
      maxItems: g.multi ? Math.min(6, groupValues(g).length) : 1,
      ...(core ? { minItems: 1 } : {}),
      description: g.name
    }
  }
  props.description = { type: 'string', description: '一句中文画面描述（40字内）' }
  props.confidence = { type: 'number', minimum: 0, maximum: 1, description: '整体把握程度' }
  if (kind === 'video') props.summary = { type: 'string', description: '本镜头在叙事中的作用（20字内，可选）' }
  const required = ['description', 'confidence', ...groups.filter(g => requiredKeys.has(g.key)).map(g => g.name)]
  return { type: 'object', properties: props, required, additionalProperties: false }
}

export interface SemanticResult {
  semantic: Record<string, string[]>
  description: string
  summary: string | null
  confidence: number
  raw: string
}

function pickGroups(dict: Dictionary, kind: 'image' | 'video' | 'text'): DictGroup[] {
  if (kind === 'text') {
    const textGroups = dict.groups.filter(g => (g.applies || []).includes('text'))
    if (textGroups.length) return textGroups
    return dict.groups.filter(g => ['emotion', 'narrative', 'theme', 'era_scale', 'era_detail', 'region', 'culture', 'style'].includes(g.key))
  }
  return dict.groups.filter(g => (g.applies || []).includes(kind) || (g.applies || []).length === 0)
}

function normalizeSemantic(obj: any, groups: DictGroup[]): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const g of groups) {
    const vals = Array.isArray(obj?.[g.name]) ? obj[g.name] : []
    const allowed = new Set(groupValues(g))
    const cleaned = (vals as unknown[])
      .map(v => String(v))
      .filter(v => v && v !== '无法判断' && allowed.has(v))
    if (cleaned.length) out[g.key] = g.multi ? [...new Set(cleaned)].slice(0, 6) : [cleaned[0]]
  }
  return out
}

function parseJson(text: string): any {
  const direct = text.trim()
  try { return JSON.parse(direct) } catch {}
  const start = direct.indexOf('{')
  const end = direct.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try { return JSON.parse(direct.slice(start, end + 1)) } catch {}
  }
  return null
}

async function chat(rt: EngineRuntime, body: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  const res = await fetch(rt.baseUrl + '/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: signal || AbortSignal.timeout(180000)
  })
  if (!res.ok) {
    const err = await res.text().catch(() => '')
    throw new Error(`推理请求失败 HTTP ${res.status} ${err.slice(0, 200)}`)
  }
  const j: any = await res.json()
  return String(j?.choices?.[0]?.message?.content || '')
}

function imageContent(file: string): { type: 'image_url'; image_url: { url: string } } {
  const b64 = fs.readFileSync(file).toString('base64')
  return { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + b64 } }
}

export async function analyzeFrame(
  rt: EngineRuntime,
  dict: Dictionary,
  imageFile: string,
  kind: 'image' | 'video',
  signal?: AbortSignal,
  options: { requiredGroups?: string[]; extraInstructions?: string } = {}
): Promise<SemanticResult> {
  const groups = pickGroups(dict, kind)
  const req = options.requiredGroups ? new Set(options.requiredGroups) : CORE_GROUPS
  const schema = buildSchema(groups, kind, req)
  const requiredNames = groups.filter(g => req.has(g.key)).map(g => g.name)
  const system = [
    '你是影视素材库的标注员。只根据画面判断，不确定就填“无法判断”，不要猜测。',
    '严格输出 JSON，字段名使用中文组名。每个字段值是数组；单选组最多一个值。',
    '所有列出的字段都必须输出；无法判断时也要写成 ["无法判断"]，不能省略字段。',
    requiredNames.length ? `必填字段：${requiredNames.join('、')}` : '没有必填字段；仍需尽量输出能判断的字段。',
    '字段与候选值：',
    ...groups.map(groupLine),
    ...extraBlock(options.extraInstructions)
  ].join('\n')
  const user = kind === 'video'
    ? '这是一段视频中的一个镜头（单帧）。请按字段标注，并写一句画面描述。'
    : '请按字段标注这张图片，并写一到两句话的内容描述。'
  let raw = ''
  try {
    raw = await chat(rt, {
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: [imageContent(imageFile), { type: 'text', text: user }] }
      ],
      temperature: 0.1,
      max_tokens: 1400,
      response_format: { type: 'json_schema', json_schema: { name: 'asset_observation', strict: true, schema } }
    }, signal)
  } catch (e: any) {
    // 部分服务不支持 json_schema，退回普通 JSON 模式
    raw = await chat(rt, {
      messages: [
        { role: 'system', content: system + '\n只输出 JSON，不要解释。' },
        { role: 'user', content: [imageContent(imageFile), { type: 'text', text: user }] }
      ],
      temperature: 0.1,
      max_tokens: 1400,
      response_format: { type: 'json_object' }
    }, signal)
  }
  const obj = parseJson(raw) || {}
  let semantic = normalizeSemantic(obj, groups)
  let description = String(obj.description || '').trim().slice(0, 200)
  let summary = obj.summary ? String(obj.summary).trim().slice(0, 120) : null
  let confidence = Math.max(0, Math.min(1, Number(obj.confidence) || 0.5))

  // 模型偶尔只回描述、省略全部字段：用必填字段再要一次
  if (!Object.keys(semantic).length) {
    const coreGroups = groups.filter(g => req.has(g.key))
    if (coreGroups.length) {
      const coreSystem = [
        '你是影视素材库的标注员。只根据画面判断，不确定填“无法判断”。',
        '严格输出 JSON。所有列出的字段都必须输出，无法判断也要写成 ["无法判断"]。',
        '字段与候选值：',
        ...coreGroups.map(groupLine),
        ...extraBlock(options.extraInstructions)
      ].join('\n')
      try {
        const raw2 = await chat(rt, {
          messages: [
            { role: 'system', content: coreSystem },
            { role: 'user', content: [imageContent(imageFile), { type: 'text', text: user }] }
          ],
          temperature: 0.1,
          max_tokens: 900,
          response_format: { type: 'json_schema', json_schema: { name: 'asset_observation_core', strict: true, schema: buildSchema(coreGroups, kind, req) } }
        }, signal)
        const obj2 = parseJson(raw2) || {}
        semantic = normalizeSemantic(obj2, coreGroups)
        if (!description) description = String(obj2.description || '').trim().slice(0, 200)
        if (!summary && obj2.summary) summary = String(obj2.summary).trim().slice(0, 120)
        confidence = Math.max(confidence, Math.max(0, Math.min(1, Number(obj2.confidence) || 0)))
        raw += '\n---retry---\n' + raw2
      } catch {}
    }
  }

  return {
    semantic,
    description,
    summary,
    confidence,
    raw
  }
}

export interface IndividualImageAnalysis {
  entityType: IndividualEntityType
  description: string
  traits: IndividualTrait[]
  confidence: number
  subjectCount: number
}

const IND_TYPES = ['person', 'animal', 'virtual', 'mascot', 'other'] as const

export async function analyzeIndividualImage(rt: EngineRuntime, file: string, signal?: AbortSignal): Promise<IndividualImageAnalysis | null> {
  const system = [
    '你是角色资产库的整理员。只根据画面提取主体本身的外观，不猜测，不补造画面里没有的信息。',
    '忽略背景、场景、灯光、动作、手持物和配件，只描述画面中的主要个体。',
    '判断实体类型：person=人物，animal=动物，virtual=虚拟角色，mascot=吉祥物，other=其他。',
    '提取外观特征，最多 6 条；key 用简短中文，例如 年龄段、物种、体型、毛色或配色、服装、发型；不要提取场景、道具、手持物、配件或动作。',
    'description 写一句不超过 80 字的外观描述，只写主体本身的静态外观，不写舞台、灯光、背景、动作、手持物或配件。',
    'subjectCount 写真画面中主要主体数量。',
    '严格输出 JSON。'
  ].join('\n')
  const schema = {
    type: 'object',
    properties: {
      entityType: { type: 'string', enum: [...IND_TYPES] },
      description: { type: 'string' },
      traits: {
        type: 'array',
        items: {
          type: 'object',
          properties: { key: { type: 'string' }, value: { type: 'string' } },
          required: ['key', 'value'],
          additionalProperties: false
        }
      },
      confidence: { type: 'number' },
      subjectCount: { type: 'integer' }
    },
    required: ['entityType', 'description', 'traits', 'confidence', 'subjectCount'],
    additionalProperties: false
  }
  let raw = ''
  try {
    raw = await chat(rt, {
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: [imageContent(file), { type: 'text', text: '请按 JSON 输出主体类型、外观特征和描述，只写主体本身，忽略背景、场景、动作、手持物和配件。' }] }
      ],
      temperature: 0.1,
      max_tokens: 900,
      response_format: { type: 'json_schema', json_schema: { name: 'individual_image', strict: true, schema } }
    }, signal)
  } catch {
    raw = await chat(rt, {
      messages: [
        { role: 'system', content: system + '\n只输出 JSON，不要解释。' },
        { role: 'user', content: [imageContent(file), { type: 'text', text: '请按 JSON 输出主体类型、外观特征和描述，只写主体本身，忽略背景、场景、动作、手持物和配件。' }] }
      ],
      temperature: 0.1,
      max_tokens: 900,
      response_format: { type: 'json_object' }
    }, signal)
  }
  const obj = parseJson(raw)
  if (!obj) return null
  const entityType = IND_TYPES.includes(obj.entityType) ? obj.entityType as IndividualEntityType : 'other'
  const seen = new Set<string>()
  const traits: IndividualTrait[] = []
  for (const t of Array.isArray(obj.traits) ? obj.traits : []) {
    const key = String(t?.key || '').trim().slice(0, 20)
    const value = String(t?.value || '').trim().slice(0, 40)
    if (!key || !value || seen.has(key)) continue
    seen.add(key)
    traits.push({ key, value })
    if (traits.length >= 6) break
  }
  const kept = subjectTraits(traits, entityType)
  const description = (sanitizeSubjectText(String(obj.description || '')) || kept.map(t => `${t.key}：${t.value}`).join('；')).slice(0, 80)
  const subjectCount = Math.max(0, Math.round(Number(obj.subjectCount) || 0))
  return {
    entityType,
    description,
    traits: kept,
    confidence: Math.max(0, Math.min(1, Number(obj.confidence) || 0.5)),
    subjectCount
  }
}

export async function summarizeVideo(
  rt: EngineRuntime | null,
  shots: { description: string | null; semantic: Record<string, string[]>; startMs: number }[],
  meta: { name: string; durationMs: number | null },
  dict: Dictionary,
  signal?: AbortSignal,
  extraInstructions?: string
): Promise<string> {
  const lines = shots
    .filter(s => s.description)
    .slice(0, 60)
    .map(s => `[${Math.round(s.startMs / 100) / 10}s] ${s.description}`)
    .join('\n')
  if (!lines) return ''
  if (!rt) return lines.split('\n').slice(0, 3).join('；').slice(0, 160)
  const prompt = [
    `素材名：${meta.name}；时长：${meta.durationMs ? Math.round(meta.durationMs / 1000) + '秒' : '未知'}`,
    '以下是从视频中逐镜头识别出的画面描述：',
    lines,
    '请用 1～2 句中文概括整条视频的内容、场景和情绪基调，不评价质量，不编造剧情。',
    ...extraBlock(extraInstructions),
    '只输出 JSON：{"summary":"..."}'
  ].join('\n')
  try {
    const raw = await chat(rt, {
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.2,
      max_tokens: 300,
      response_format: { type: 'json_schema', json_schema: { name: 'video_summary', strict: true, schema: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'], additionalProperties: false } } }
    }, signal)
    const obj = parseJson(raw)
    return String(obj?.summary || '').trim().slice(0, 240)
  } catch {
    return lines.split('\n').slice(0, 3).join('；').slice(0, 160)
  }
}

export interface ScriptRefineInput {
  shots: { idx: number; startMs: number; description: string | null; semantic: Record<string, string[]> }[]
  transcript: { startMs: number; text: string }[]
  sheet?: { file: string; shots: number[] }
}

export interface ScriptRefineResult {
  cast: CastRole[]
  shots: { index: number; characters: string[]; description: string }[]
  scenes: { index: number; shots: number[]; space: string; place: string; timeOfDay: string; summary: string; characters: string[] }[]
  spoken: { index: number; kind: SpokenKind; speaker: string | null }[]
}

const ROLE_ID_RE = /^角色[A-Z0-9]+$/

export async function refineScript(rt: EngineRuntime, input: ScriptRefineInput, signal?: AbortSignal, extraInstructions?: string): Promise<ScriptRefineResult | null> {
  const shotLines = input.shots.slice(0, 80).map(s => {
  const subject = (s.semantic.subject || []).filter(Boolean).join('、')
  const action = (s.semantic.action || []).filter(Boolean).join('、')
  const tags = [
    (s.semantic.scene_space || [])[0],
    (s.semantic.scene_place || [])[0],
    (s.semantic.time_of_day || [])[0]
  ].filter(Boolean).join('/')
  return `镜头${s.idx} ${fmtRefTime(s.startMs)} 标签:${tags || '—'} 人物:${subject || '—'} 动作:${action || '—'} 画面:${s.description || '—'}`
})
  const spokenLines = input.transcript.slice(0, 120).map((t, i) => `${i + 1}. ${fmtRefTime(t.startMs)} ${t.text}`)
  const prompt = [
    '你在整理一条短视频的分镜剧本。已有逐镜头画面描述和语音转写，请完成角色归并与台词分类。',
    '规则：',
    '1. 同一人物或主体跨镜头必须使用同一个角色编号（角色A、角色B…）。判断依据是持续、可核验的外观特征：面部与体型、发型、服装、配饰、颜色或显著标记；不要因为景别、角度、动作、道具、局部遮挡或称谓不同就拆成不同角色。',
    '2. 同一镜头内同时出现的主体不能合并；未同时出现但持续外观特征一致的主体，应合并为同一角色。',
    '3. 只有反复出现或对叙事有意义的主体才建立角色；一次性背景路人、群众或不重复出现的客体不单独建号。',
    '4. 每个镜头标注出现的主体编号；画面没有主体时为空数组。',
    '5. 每场写 1～2 句摘要，必须用角色编号指代主体，不再使用“一名男子/女子/动物”等临时称呼；保留地点、时间、动作与氛围。',
    '6. 逐句判断语音：画面中主体开口为 dialogue（台词）；画外音、宣传语、叙述为 narration（旁白）。speaker 填说话角色编号，无法确定填空字符串。',
    '7. 以描述中实际可判断的特征为准，不确定时保持独立，不猜测身份；不要编造未出现的主体或剧情。',
    '8. 角色数量尽量少，但明显不同的主体不要强行合并。',
    '9. 每个镜头的 description 要重写：用角色编号替换人物称呼（如工人/男子/游客），同一镜头有多个人物时分别写角色A、角色B；保留动作、服饰、环境、光线和构图，不评价、不编造；无人物的镜头原样保留。',
    '10. description 中出现的角色编号必须同时出现在 cast 和该镜头的 characters 中；未建号的一次性人物直接写“游客/路人”，不要写角色编号。',
    '11. 输出前复查角色表：两个角色如果从未在同一镜头同时出现，且外观、服装、体型或所处场景相近，应合并为一个；只有同框出现或外观明显不同时才保留为两个角色。',
    '12. 场次按画面和描述的连续性自然划分：不要机械照抄单帧标签；同一空间里连续发生的动作可合并，明显换景时再切分，室内外变化仅作参考。',
    '13. scenes 每项必须给出 shots（镜头编号数组，覆盖全部镜头且不重复）、space、place、timeOfDay、summary、characters。summary 用角色编号；space/place/timeOfDay 写该场统一值，无法判断留空字符串。',
    ...(input.sheet ? [
      `附带一张代表帧联系表，按从左到右、从上到下依次为镜头${input.sheet.shots.join('、')}。`,
      '场景分组要结合帧里的真实环境：背景、空间结构或主要场所明显变化才切新场；机位、景别、角度、局部特写或单帧标签的室内外波动都不构成换场。'
    ] : []),
    ...extraBlock(extraInstructions),
    '镜头列表（按时间顺序；标签仅供参考，可能矛盾）：',
    ...shotLines,
    '语音转写（序号从1开始）：',
    spokenLines.length ? spokenLines.join('\n') : '（无语音）',
    '只输出 JSON：{"cast":[{"id":"角色A","name":"简短称呼","description":"外形/服装特征"}],"shots":[{"index":镜头号,"characters":["角色A"],"description":"角色A在……"}],"scenes":[{"index":场次号,"shots":[1,2],"space":"室外","place":"街道","timeOfDay":"黄昏","summary":"...","characters":["角色A"]}],"spoken":[{"index":语音序号,"kind":"dialogue|narration","speaker":"角色A"}]}'
  ].join('\n')
  const schema = {
    type: 'object',
    properties: {
      cast: {
        type: 'array',
        items: {
          type: 'object',
          properties: { id: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' } },
          required: ['id', 'name', 'description'],
          additionalProperties: false
        }
      },
      shots: {
        type: 'array',
        items: {
          type: 'object',
          properties: { index: { type: 'integer' }, characters: { type: 'array', items: { type: 'string' } }, description: { type: 'string' } },
          required: ['index', 'characters', 'description'],
          additionalProperties: false
        }
      },
      scenes: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            index: { type: 'integer' },
            shots: { type: 'array', items: { type: 'integer' }, minItems: 1 },
            space: { type: 'string' },
            place: { type: 'string' },
            timeOfDay: { type: 'string' },
            summary: { type: 'string' },
            characters: { type: 'array', items: { type: 'string' } }
          },
          required: ['index', 'shots', 'space', 'place', 'timeOfDay', 'summary', 'characters'],
          additionalProperties: false
        }
      },
      spoken: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            index: { type: 'integer' },
            kind: { type: 'string', enum: ['dialogue', 'narration'] },
            speaker: { type: 'string' }
          },
          required: ['index', 'kind', 'speaker'],
          additionalProperties: false
        }
      }
    },
    required: ['cast', 'shots', 'scenes', 'spoken'],
    additionalProperties: false
  }
  const userContent: any[] = [{ type: 'text', text: prompt }]
  if (input.sheet) {
    userContent.push({ type: 'text', text: '代表帧联系表如下：' }, imageContent(input.sheet.file))
  }
  let raw = ''
  try {
    raw = await chat(rt, {
      messages: [{ role: 'user', content: userContent }],
      temperature: 0.1,
      max_tokens: 2800,
      response_format: { type: 'json_schema', json_schema: { name: 'script_refine', strict: true, schema } }
    }, signal)
  } catch {
    raw = await chat(rt, {
      messages: [
        { role: 'system', content: '你是分镜剧本整理员，只输出 JSON。' },
        { role: 'user', content: userContent }
      ],
      temperature: 0.1,
      max_tokens: 2800,
      response_format: { type: 'json_object' }
    }, signal)
  }
  const obj = parseJson(raw)
  if (!obj || !Array.isArray(obj.cast)) return null
  const cast: CastRole[] = []
  const byId = new Map<string, string>()
  const byName = new Map<string, string>()
  for (const r of obj.cast) {
    const id = String(r?.id || '').trim()
    const name = String(r?.name || '').trim()
    if (!ROLE_ID_RE.test(id) || !name || byId.has(id)) continue
    const description = String(r?.description || '').trim().slice(0, 60) || null
    cast.push({ id, name: name.slice(0, 20), description })
    byId.set(id, id)
    byName.set(name, id)
  }
  const resolve = (v: unknown): string | null => {
    const raw = String(v || '').trim()
    if (!raw) return null
    if (byId.has(raw)) return raw
    return byName.get(raw) || null
  }
  const mapChars = (arr: unknown): string[] => Array.isArray(arr)
    ? [...new Set(arr.map(resolve).filter((x): x is string => !!x))].slice(0, 8)
    : []
  const shots = Array.isArray(obj.shots) ? obj.shots.map((s: any) => ({
    index: Number(s?.index) || 0,
    characters: mapChars(s?.characters),
    description: String(s?.description || '').trim().slice(0, 400)
  })).filter(s => s.index > 0) : []
  const scenes = Array.isArray(obj.scenes) ? obj.scenes.map((s: any) => ({
    index: Number(s?.index) || 0,
    shots: Array.isArray(s?.shots) ? [...new Set(s.shots.map((n: any) => Number(n)).filter((n: number) => n > 0))] : [],
    space: String(s?.space || '').trim().slice(0, 20),
    place: String(s?.place || '').trim().slice(0, 20),
    timeOfDay: String(s?.timeOfDay || '').trim().slice(0, 20),
    summary: String(s?.summary || '').trim().slice(0, 240),
    characters: mapChars(s?.characters)
  })).filter(s => s.shots.length > 0) : []
  const spoken = Array.isArray(obj.spoken) ? obj.spoken.map((s: any) => {
    const rawKind = String(s?.kind || '').trim()
    const kind: SpokenKind = rawKind === 'narration' || rawKind === '旁白' ? 'narration' : 'dialogue'
    return { index: Number(s?.index) || 0, kind, speaker: resolve(s?.speaker) }
  }).filter(s => s.index > 0) : []
  for (const s of shots) {
    if (!s.description) continue
    for (const id of new Set(s.description.match(/角色[A-Z0-9]+/g) || [])) {
      if (!byId.has(id)) {
        const m = s.description.match(new RegExp(id + '（([^）]{1,16})）'))
        const name = (m?.[1] || id).slice(0, 20)
        cast.push({ id, name, description: null })
        byId.set(id, id)
        byName.set(name, id)
      }
      if (!s.characters.includes(id)) s.characters.push(id)
    }
  }
  return { cast, shots, scenes, spoken }
}

export async function reconcileRoles(
  rt: EngineRuntime,
  sheetFile: string,
  cellLabels: string[],
  signal?: AbortSignal
): Promise<{ from: string; to: string }[]> {
  if (cellLabels.length < 2) return []
  const content: any[] = [
    { type: 'text', text: `以下是按从左到右、从上到下排列的代表帧联系表，各格依次是：${cellLabels.join('；')}。` },
    { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + fs.readFileSync(sheetFile).toString('base64') } },
    {
      type: 'text',
      text: [
        '请只判断哪些不同角色编号其实是同一主体，不要新增或拆分角色。',
        '依据持续外观：面部、体型、发型、服装、配饰、颜色或显著标记；动作、工具、景别、角度、局部遮挡不算差异。',
        '同一帧里同时出现过的角色不能合并；无法确定时不要合并。',
        '只输出 JSON：{"merge":[{"from":"角色C","to":"角色A"}]}；没有可合并时输出 {"merge":[]}'
      ].join('\n')
    }
  ]
  const schema = {
    type: 'object',
    properties: {
      merge: {
        type: 'array',
        items: {
          type: 'object',
          properties: { from: { type: 'string' }, to: { type: 'string' } },
          required: ['from', 'to'],
          additionalProperties: false
        }
      }
    },
    required: ['merge'],
    additionalProperties: false
  }
  try {
    const raw = await chat(rt, {
      messages: [{ role: 'user', content }],
      temperature: 0.1,
      max_tokens: 400,
      response_format: { type: 'json_schema', json_schema: { name: 'role_merge', strict: true, schema } }
    }, signal)
    const obj = parseJson(raw)
    if (!obj || !Array.isArray(obj.merge)) return []
    return obj.merge
      .map((m: any) => ({ from: String(m?.from || '').trim(), to: String(m?.to || '').trim() }))
      .filter((m: { from: string; to: string }) => /^角色[A-Z0-9]+$/.test(m.from) && /^角色[A-Z0-9]+$/.test(m.to) && m.from !== m.to)
  } catch {
    return []
  }
}

function fmtRefTime(ms: number): string {
  return String(Math.floor(ms / 1000)) + 's'
}

export async function analyzeText(
  rt: EngineRuntime | null,
  dict: Dictionary,
  text: string,
  signal?: AbortSignal,
  options: { requiredGroups?: string[]; extraInstructions?: string } = {}
): Promise<{ semantic: Record<string, string[]>; description: string; confidence: number }> {
  const groups = pickGroups(dict, 'text')
  const req = options.requiredGroups ? new Set(options.requiredGroups) : CORE_GROUPS
  const clean = text.replace(/\s+/g, ' ').slice(0, 6000)
  if (!rt) {
    const first = text.split(/\r?\n/).find(l => l.trim()) || ''
    return { semantic: {}, description: first.slice(0, 100), confidence: 0.4 }
  }
  const schema = buildSchema(groups, 'text', req)
  const requiredNames = groups.filter(g => req.has(g.key)).map(g => g.name)
  const system = [
    '你是影视素材库的文本标注员。根据提供的文本判断主题、情绪、叙事类型等。',
    '不确定就填“无法判断”。严格输出 JSON，字段名使用中文组名，字段值为数组。',
    requiredNames.length ? `必填字段：${requiredNames.join('、')}` : '没有必填字段。',
    ...groups.map(groupLine),
    ...extraBlock(options.extraInstructions)
  ].join('\n')
  const raw = await chat(rt, {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: '文本如下：\n' + clean }
    ],
    temperature: 0.1,
    max_tokens: 1200,
    response_format: { type: 'json_schema', json_schema: { name: 'text_observation', strict: true, schema } }
  }, signal).catch(async () => chat(rt, {
    messages: [
      { role: 'system', content: system + '\n只输出 JSON。' },
      { role: 'user', content: '文本如下：\n' + clean }
    ],
    temperature: 0.1,
    max_tokens: 1200,
    response_format: { type: 'json_object' }
  }, signal))
  const obj = parseJson(raw) || {}
  return {
    semantic: normalizeSemantic(obj, groups),
    description: String(obj.description || '').trim().slice(0, 200),
    confidence: Math.max(0, Math.min(1, Number(obj.confidence) || 0.5))
  }
}

export function aggregateTags(shots: { semantic: Record<string, string[]>; confidence: number | null }[], threshold = AUTO_TAG_MIN_CONF): Record<string, string[]> {
  const counts = new Map<string, Map<string, number>>()
  const valid = shots.filter(s => (s.confidence ?? 0) >= threshold && Object.keys(s.semantic || {}).length)
  for (const s of valid) {
    for (const [key, vals] of Object.entries(s.semantic || {})) {
      if (!counts.has(key)) counts.set(key, new Map())
      const m = counts.get(key)!
      for (const v of vals) m.set(v, (m.get(v) || 0) + 1)
    }
  }
  const out: Record<string, string[]> = {}
  const n = Math.max(1, valid.length)
  for (const [key, m] of counts) {
    const sorted = [...m.entries()].sort((a, b) => b[1] - a[1])
    const top = sorted.filter(([, c]) => c >= Math.max(1, Math.ceil(n * 0.2))).slice(0, 3).map(([v]) => v)
    if (top.length) out[key] = top
  }
  return out
}

export function previewPrompts(dict: Dictionary, requiredGroups: string[], extras: PromptExtras): Record<'frame' | 'text' | 'summary' | 'script', string> {
  const buildSemantic = (kind: 'image' | 'video', extra: string) => {
    const groups = pickGroups(dict, kind)
    const req = new Set(requiredGroups.length ? requiredGroups : CORE_GROUPS)
    const requiredNames = groups.filter(g => req.has(g.key)).map(g => g.name)
    return [
      kind === 'video'
        ? '你是影视素材库的标注员。只根据画面判断，不确定就填“无法判断”，不要猜测。'
        : '你是影视素材库的文本标注员。根据提供的文本判断主题、情绪、叙事类型等。',
      kind === 'video'
        ? '严格输出 JSON，字段名使用中文组名。每个字段值是数组；单选组最多一个值。'
        : '不确定就填“无法判断”。严格输出 JSON，字段名使用中文组名，字段值为数组。',
      ...(kind === 'video' ? [
        '所有列出的字段都必须输出；无法判断时也要写成 ["无法判断"]，不能省略字段。',
        requiredNames.length ? `必填字段：${requiredNames.join('、')}` : '没有必填字段；仍需尽量输出能判断的字段。'
      ] : [
        requiredNames.length ? `必填字段：${requiredNames.join('、')}` : '没有必填字段。'
      ]),
      '字段与候选值：',
      ...groups.map(groupLine),
      ...extraBlock(extra)
    ].join('\n')
  }
  const summaryRules = [
    '素材名：{{素材名}}；时长：{{时长}}',
    '以下是从视频中逐镜头识别出的画面描述：',
    '{{逐镜头描述}}',
    '请用 1～2 句中文概括整条视频的内容、场景和情绪基调，不评价质量，不编造剧情。',
    ...extraBlock(extras.summary),
    '只输出 JSON：{"summary":"..."}'
  ].join('\n')
  const scriptRules = [
    '你在整理一条短视频的分镜剧本。已有逐镜头画面描述和语音转写，请完成角色归并与台词分类。',
    '规则：',
    '1. 同一人物或主体跨镜头必须使用同一个角色编号（角色A、角色B…）。判断依据是持续、可核验的外观特征：面部与体型、发型、服装、配饰、颜色或显著标记；不要因为景别、角度、动作、道具、局部遮挡或称谓不同就拆成不同角色。',
    '2. 同一镜头内同时出现的主体不能合并；未同时出现但持续外观特征一致的主体，应合并为同一角色。',
    '3. 只有反复出现或对叙事有意义的主体才建立角色；一次性背景路人、群众或不重复出现的客体不单独建号。',
    '4. 每个镜头标注出现的主体编号；画面没有主体时为空数组。',
    '5. 每场写 1～2 句摘要，必须用角色编号指代主体，不再使用“一名男子/女子/动物”等临时称呼；保留地点、时间、动作与氛围。',
    '6. 逐句判断语音：画面中主体开口为 dialogue（台词）；画外音、宣传语、叙述为 narration（旁白）。speaker 填说话角色编号，无法确定填空字符串。',
    '7. 以描述中实际可判断的特征为准，不确定时保持独立，不猜测身份；不要编造未出现的主体或剧情。',
    '8. 角色数量尽量少，但明显不同的主体不要强行合并。',
    '9. 每个镜头的 description 要重写：用角色编号替换人物称呼（如工人/男子/游客），同一镜头有多个人物时分别写角色A、角色B；保留动作、服饰、环境、光线和构图，不评价、不编造；无人物的镜头原样保留。',
    '10. description 中出现的角色编号必须同时出现在 cast 和该镜头的 characters 中；未建号的一次性人物直接写“游客/路人”，不要写角色编号。',
    '11. 输出前复查角色表：两个角色如果从未在同一镜头同时出现，且外观、服装、体型或所处场景相近，应合并为一个；只有同框出现或外观明显不同时才保留为两个角色。',
    '12. 场次按画面和描述的连续性自然划分：不要机械照抄单帧标签；同一空间里连续发生的动作可合并，明显换景时再切分，室内外变化仅作参考。',
    '13. scenes 每项必须给出 shots（镜头编号数组，覆盖全部镜头且不重复）、space、place、timeOfDay、summary、characters。summary 用角色编号；space/place/timeOfDay 写该场统一值，无法判断留空字符串。',
    ...extraBlock(extras.script),
    '镜头列表（按时间顺序；标签仅供参考，可能矛盾）：',
    '{{镜头列表}}',
    '语音转写（序号从1开始）：',
    '{{语音转写}}',
    '只输出 JSON：{"cast":[...],"shots":[...],"scenes":[...],"spoken":[...]}'
  ].join('\n')
  return {
    frame: buildSemantic('video', extras.frame) + '\n\n用户消息：这是一段视频中的一个镜头（单帧）。请按字段标注，并写一句画面描述。',
    text: buildSemantic('text', extras.text) + '\n\n用户消息：文本如下：\n{{素材文本}}',
    summary: summaryRules,
    script: scriptRules
  }
}

export const PROMPT_VERSION = PROMPT_VER
export const SCHEMA_VERSION = SCHEMA_VER
