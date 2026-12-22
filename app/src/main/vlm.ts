import fs from 'node:fs'
import { nativeImage } from 'electron'
import type { Dictionary, DictGroup } from './db'

export interface EngineRuntime {
  id: string
  name: string
  api: 'openai' | 'anthropic'
  baseUrl: string
  apiKey: string
  model: string
  maxOutputTokens: number
}

function groupValues(g: DictGroup): string[] {
  return g.values.map(v => typeof v === 'string' ? v : v.name)
}

function groupLine(g: DictGroup): string {
  return `${g.name}${g.multi ? '（可多选）' : '（单选）'}：${groupValues(g).join('/')}`
}

const CORE_GROUPS = new Set([
  'scene_space', 'scene_place', 'subject', 'action', 'emotion', 'camera_azimuth', 'camera_height',
  'camera_size', 'style', 'color_hue', 'color_tone', 'light_source', 'light_direction',
  'composition', 'era_scale', 'region', 'urban_rural', 'headcount', 'time_of_day', 'weather',
  'narrative', 'theme', 'authenticity'
])

function buildSchema(groups: DictGroup[], kind: 'image' | 'text', requiredKeys: Set<string>): Record<string, unknown> {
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
  props.description = { type: 'string', description: '一句中文画面描述（一般不超过 40 字；画面文字原样写入时可到 80 字）' }
  props.confidence = { type: 'number', minimum: 0, maximum: 1, description: '整体把握程度' }
  const required = ['description', 'confidence', ...groups.filter(g => requiredKeys.has(g.key)).map(g => g.name)]
  return { type: 'object', properties: props, required, additionalProperties: false }
}

export interface SemanticResult {
  semantic: Record<string, string[]>
  description: string
  confidence: number
  raw: string
}

function pickGroups(dict: Dictionary, kind: 'image' | 'text'): DictGroup[] {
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

function completionUrl(baseUrl: string): string {
  const value = baseUrl.replace(/\/$/, '')
  if (/\/chat\/completions$/.test(value)) return value
  if (/\/v1$/.test(value)) return value + '/chat/completions'
  return value + '/v1/chat/completions'
}

function analysisExtraParams(model: string): Record<string, unknown> {
  if (/deepseek/i.test(model)) return { thinking: { type: 'disabled' } }
  if (/qwen|qwq/i.test(model)) return { enable_thinking: false }
  return {}
}

async function chat(rt: EngineRuntime, body: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  if (rt.api !== 'openai') throw new Error('素材分析模型需要 OpenAI 兼容接口')
  if (!rt.baseUrl || !rt.model) throw new Error('素材分析模型未配置完整')
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (rt.apiKey) headers.Authorization = `Bearer ${rt.apiKey}`
  const res = await fetch(completionUrl(rt.baseUrl), {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...body, model: rt.model }),
    signal: signal || AbortSignal.timeout(180000)
  })
  if (!res.ok) {
    const err = await res.text().catch(() => '')
    throw new Error(`素材分析请求失败 HTTP ${res.status} ${err.slice(0, 200)}`)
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
  signal?: AbortSignal,
  options: { requiredGroups?: string[] } = {}
): Promise<SemanticResult> {
  const groups = pickGroups(dict, 'image')
  const req = options.requiredGroups ? new Set(options.requiredGroups) : CORE_GROUPS
  const schema = buildSchema(groups, 'image', req)
  const requiredNames = groups.filter(g => req.has(g.key)).map(g => g.name)
  const system = [
    '你是影视素材库的标注员。只根据画面判断，不确定就填“无法判断”，不要猜测。',
    '严格输出 JSON，字段名使用中文组名。每个字段值是数组；单选组最多一个值。',
    '所有列出的字段都必须输出；无法判断时也要写成 ["无法判断"]，不能省略字段。',
    requiredNames.length ? `必填字段：${requiredNames.join('、')}` : '没有必填字段；仍需尽量输出能判断的字段。',
    '字段与候选值：',
    ...groups.map(groupLine)
  ].join('\n')
  const user = '请按字段标注这张图片，并写一到两句话的内容描述。'
  let raw = ''
  try {
    raw = await chat(rt, {
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: [imageContent(imageFile), { type: 'text', text: user }] }
      ],
      ...analysisExtraParams(rt.model),
      temperature: 0.1,
      max_tokens: 2400,
      response_format: { type: 'json_schema', json_schema: { name: 'asset_observation', strict: true, schema } }
    }, signal)
  } catch (e: any) {
    // 部分服务不支持 json_schema，退回普通 JSON 模式
    raw = await chat(rt, {
      messages: [
        { role: 'system', content: system + '\n只输出 JSON，不要解释。' },
        { role: 'user', content: [imageContent(imageFile), { type: 'text', text: user }] }
      ],
      ...analysisExtraParams(rt.model),
      temperature: 0.1,
      max_tokens: 2400,
      response_format: { type: 'json_object' }
    }, signal)
  }
  const obj = parseJson(raw) || {}
  let semantic = normalizeSemantic(obj, groups)
  let description = String(obj.description || '').trim().slice(0, 200)
  let confidence = Math.max(0, Math.min(1, Number(obj.confidence) || 0.5))

  // 模型偶尔只回描述、省略全部字段：用必填字段再要一次
  if (!Object.keys(semantic).length) {
    const coreGroups = groups.filter(g => req.has(g.key))
    if (coreGroups.length) {
      const coreSystem = [
        '你是影视素材库的标注员。只根据画面判断，不确定填“无法判断”。',
        '严格输出 JSON。所有列出的字段都必须输出，无法判断也要写成 ["无法判断"]。',
        '字段与候选值：',
        ...coreGroups.map(groupLine)
      ].join('\n')
      try {
        const raw2 = await chat(rt, {
          messages: [
            { role: 'system', content: coreSystem },
            { role: 'user', content: [imageContent(imageFile), { type: 'text', text: user }] }
          ],
          ...analysisExtraParams(rt.model),
          temperature: 0.1,
          max_tokens: 1600,
          response_format: { type: 'json_schema', json_schema: { name: 'asset_observation_core', strict: true, schema: buildSchema(coreGroups, 'image', req) } }
        }, signal)
        const obj2 = parseJson(raw2) || {}
        semantic = normalizeSemantic(obj2, coreGroups)
        if (!description) description = String(obj2.description || '').trim().slice(0, 200)
        confidence = Math.max(confidence, Math.max(0, Math.min(1, Number(obj2.confidence) || 0)))
        raw += '\n---retry---\n' + raw2
      } catch {}
    }
  }

  return {
    semantic,
    description,
    confidence,
    raw
  }
}

export async function analyzeText(
  rt: EngineRuntime,
  dict: Dictionary,
  text: string,
  signal?: AbortSignal,
  options: { requiredGroups?: string[] } = {}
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
    ...groups.map(groupLine)
  ].join('\n')
  const raw = await chat(rt, {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: '文本如下：\n' + clean }
    ],
    ...analysisExtraParams(rt.model),
    temperature: 0.1,
    max_tokens: 2000,
    response_format: { type: 'json_schema', json_schema: { name: 'text_observation', strict: true, schema } }
  }, signal).catch(async () => chat(rt, {
    messages: [
      { role: 'system', content: system + '\n只输出 JSON。' },
      { role: 'user', content: '文本如下：\n' + clean }
    ],
    ...analysisExtraParams(rt.model),
    temperature: 0.1,
    max_tokens: 2000,
    response_format: { type: 'json_object' }
  }, signal))
  const obj = parseJson(raw) || {}
  return {
    semantic: normalizeSemantic(obj, groups),
    description: String(obj.description || '').trim().slice(0, 200),
    confidence: Math.max(0, Math.min(1, Number(obj.confidence) || 0.5))
  }
}

export interface VisionReviewFinding {
  severity: 'blocking' | 'important' | 'suggestion'
  code: string
  shotId: number | null
  evidence: string
  suggestion: string
  confidence: number
}

function reviewShotId(value: unknown): number | null {
  if (value == null || value === '') return null
  const direct = Number(value)
  if (Number.isInteger(direct) && direct > 0) return direct
  const match = String(value).match(/\d+/)
  const parsed = match ? Number(match[0]) : NaN
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

function reviewImageContent(file: string): { type: 'image_url'; image_url: { url: string } } {
  const image = nativeImage.createFromPath(file)
  if (image.isEmpty()) throw new Error(`无法读取审片图片：${file}`)
  const size = image.getSize()
  const resized = size.width > 768 ? image.resize({ width: 768 }) : image
  const b64 = resized.toJPEG(82).toString('base64')
  return { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + b64 } }
}

export async function reviewImages(
  rt: EngineRuntime,
  system: string,
  user: string,
  imageFiles: string[],
  signal?: AbortSignal
): Promise<{ findings: VisionReviewFinding[]; raw: string }> {
  if (!rt.baseUrl || !rt.model) throw new Error('审片模型未配置完整')
  if (!imageFiles.length) return { findings: [], raw: '' }
  const content: any[] = imageFiles.map(reviewImageContent)
  content.push({ type: 'text', text: user })
  const raw = await chat(rt, {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content }
    ],
    ...analysisExtraParams(rt.model),
    temperature: 0.1,
    max_tokens: 2400,
    response_format: { type: 'json_object' }
  }, signal)
  const obj = parseJson(raw) || {}
  const findings = (Array.isArray(obj.findings) ? obj.findings : []).map((item: any) => {
    const severity = ['blocking', 'important', 'suggestion'].includes(item?.severity) ? item.severity : 'suggestion'
    return {
      severity,
      code: String(item?.code || 'visual-review').slice(0, 48),
      shotId: reviewShotId(item?.shotId),
      evidence: String(item?.evidence || '').slice(0, 500),
      suggestion: String(item?.suggestion || '').slice(0, 500),
      confidence: Math.max(0, Math.min(1, Number(item?.confidence) || 0.5))
    } as VisionReviewFinding
  }).filter((item: VisionReviewFinding) => item.evidence && item.suggestion)
  return { findings, raw }
}
