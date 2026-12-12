type JsonSchema = Record<string, unknown>

function short(value: unknown): string {
  try {
    const text = JSON.stringify(value)
    return text.length > 80 ? `${text.slice(0, 77)}…` : text
  } catch {
    return String(value)
  }
}

function typeNames(types: string[]): string {
  return types.map(type => ({
    string: '文本',
    number: '数字',
    integer: '整数',
    boolean: '布尔值',
    array: '数组',
    object: '对象',
    null: 'null'
  } as Record<string, string>)[type] || type).join(' 或 ')
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case 'string': return typeof value === 'string'
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'integer': return typeof value === 'number' && Number.isInteger(value)
    case 'boolean': return typeof value === 'boolean'
    case 'array': return Array.isArray(value)
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value)
    case 'null': return value === null
    default: return true
  }
}

function compactDescription(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const text = value.trim().replace(/\s+/g, ' ')
  return text.length > 80 ? `${text.slice(0, 77)}…` : text
}

function compactNode(schema: JsonSchema, depth: number): Record<string, unknown> | null {
  if (!schema || typeof schema !== 'object' || depth > 2) return null
  const out: Record<string, unknown> = {}
  if (typeof schema.type === 'string') out.type = schema.type
  else if (Array.isArray(schema.type)) out.type = schema.type.filter((item): item is string => typeof item === 'string')
  if (Array.isArray(schema.enum)) out.enum = schema.enum.slice(0, 20)
  if ('const' in schema) out.const = schema.const
  if ('default' in schema) out.default = schema.default
  if (typeof schema.description === 'string') {
    const text = compactDescription(schema.description)
    if (text) out.description = depth === 0 ? text : text.slice(0, 42)
  }
  for (const key of ['oneOf', 'anyOf', 'allOf']) {
    const branches = schema[key]
    if (Array.isArray(branches) && branches.length) {
      const compacted = branches.slice(0, 3)
        .map(item => compactNode(item as JsonSchema, depth + 1))
        .filter((item): item is Record<string, unknown> => Boolean(item && Object.keys(item).length))
      if (compacted.length) out[key] = compacted
    }
  }
  for (const key of ['minimum', 'maximum', 'minItems', 'maxItems', 'minLength', 'maxLength']) {
    if (typeof schema[key] === 'number') out[key] = schema[key]
  }
  if (schema.additionalProperties === false) out.additionalProperties = false
  if (schema.items && typeof schema.items === 'object' && !Array.isArray(schema.items)) {
    const items = compactNode(schema.items as JsonSchema, depth + 1)
    if (items) out.items = items
  }
  if (schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)) {
    const properties: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(schema.properties as Record<string, JsonSchema>).slice(0, 30)) {
      const child = compactNode(value, depth + 1)
      if (child) properties[key] = child
    }
    out.properties = properties
  }
  if (Array.isArray(schema.required)) out.required = schema.required.filter((item): item is string => typeof item === 'string')
  return out
}

export function compactToolSchema(schema: unknown): Record<string, unknown> | null {
  if (!schema || typeof schema !== 'object') return null
  const compact = compactNode(schema as JsonSchema, 0)
  if (!compact) return null
  if (JSON.stringify(compact).length <= 3600) return compact
  return { ...(minimalToolSchema(schema) || {}), note: '参数较多，已省略嵌套细节；按上面的字段类型、枚举与必填项传参。' }
}

export function minimalToolSchema(schema: unknown): Record<string, unknown> | null {
  if (!schema || typeof schema !== 'object') return null
  const node = schema as JsonSchema
  const required = Array.isArray(node.required) ? node.required.filter((item): item is string => typeof item === 'string') : []
  const properties: Record<string, unknown> = {}
  if (node.properties && typeof node.properties === 'object' && !Array.isArray(node.properties)) {
    for (const [key, value] of Object.entries(node.properties as Record<string, JsonSchema>).slice(0, 30)) {
      const brief: Record<string, unknown> = {}
      if (typeof value.type === 'string') brief.type = value.type
      else if (Array.isArray(value.type)) brief.type = value.type.filter((item): item is string => typeof item === 'string')
      if (Array.isArray(value.enum)) brief.enum = value.enum.slice(0, 12)
      if (typeof value.minimum === 'number') brief.minimum = value.minimum
      if (typeof value.maximum === 'number') brief.maximum = value.maximum
      if ('default' in value) brief.default = value.default
      if (value.items && typeof value.items === 'object' && !Array.isArray(value.items) && typeof (value.items as JsonSchema).type === 'string') {
        brief.items = { type: (value.items as JsonSchema).type }
      }
      if (value.properties && typeof value.properties === 'object' && !Array.isArray(value.properties)) {
        brief.fields = Object.keys(value.properties as Record<string, unknown>).slice(0, 10)
      }
      if (Object.keys(brief).length) properties[key] = brief
    }
  }
  return { required, properties }
}

function checkValue(schema: unknown, value: unknown, path: string, issues: string[], depth: number): void {
  if (!schema || typeof schema !== 'object' || depth > 5 || issues.length >= 6) return
  const node = schema as JsonSchema
  const types = Array.isArray(node.type)
    ? node.type.filter((item): item is string => typeof item === 'string')
    : typeof node.type === 'string' ? [node.type] : []
  if (types.length && !types.some(type => matchesType(value, type))) {
    issues.push(`${path} 需要 ${typeNames(types)}，收到 ${short(value)}`)
    return
  }
  if (Array.isArray(node.enum) && node.enum.length && !node.enum.some(item => JSON.stringify(item) === JSON.stringify(value))) {
    issues.push(`${path} 只能取 ${node.enum.map(item => String(item)).join('、')}，收到 ${short(value)}`)
  }
  const alternatives = Array.isArray(node.oneOf) ? node.oneOf : Array.isArray(node.anyOf) ? node.anyOf : null
  if (alternatives && alternatives.length) {
    const matched = alternatives.some(branch => {
      const local: string[] = []
      checkValue(branch, value, path, local, depth + 1)
      return local.length === 0
    })
    if (!matched) issues.push(`${path} 不符合允许的结构，收到 ${short(value)}`)
  }
  if ('const' in node && JSON.stringify(node.const) !== JSON.stringify(value)) {
    issues.push(`${path} 只能取 ${short(node.const)}，收到 ${short(value)}`)
  }
  if (typeof value === 'number') {
    if (typeof node.minimum === 'number' && value < node.minimum) issues.push(`${path} 不能小于 ${node.minimum}`)
    if (typeof node.maximum === 'number' && value > node.maximum) issues.push(`${path} 不能大于 ${node.maximum}`)
  }
  if (typeof value === 'string') {
    if (typeof node.minLength === 'number' && value.length < node.minLength) issues.push(`${path} 至少 ${node.minLength} 个字符`)
    if (typeof node.maxLength === 'number' && value.length > node.maxLength) issues.push(`${path} 最多 ${node.maxLength} 个字符`)
  }
  if (Array.isArray(value)) {
    if (typeof node.minItems === 'number' && value.length < node.minItems) issues.push(`${path} 至少 ${node.minItems} 项`)
    if (typeof node.maxItems === 'number' && value.length > node.maxItems) issues.push(`${path} 最多 ${node.maxItems} 项`)
    if (node.items && typeof node.items === 'object' && !Array.isArray(node.items)) {
      value.slice(0, 20).forEach((item, index) => checkValue(node.items, item, `${path}[${index}]`, issues, depth + 1))
    }
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    const required = Array.isArray(node.required) ? node.required.filter((item): item is string => typeof item === 'string') : []
    for (const key of required) {
      if (!(key in record)) issues.push(`缺少必填参数 ${path === '参数' ? key : `${path}.${key}`}`)
    }
    const properties = node.properties && typeof node.properties === 'object' && !Array.isArray(node.properties)
      ? node.properties as Record<string, unknown>
      : null
    if (properties) {
      for (const [key, child] of Object.entries(properties)) {
        if (key in record) checkValue(child, record[key], `${path}.${key}`, issues, depth + 1)
      }
      if (node.additionalProperties === false) {
        for (const key of Object.keys(record)) {
          if (!(key in properties)) issues.push(`不支持的参数 ${path === '参数' ? key : `${path}.${key}`}`)
        }
      }
    }
  }
}

export function validateToolArguments(schema: unknown, args: Record<string, unknown>): string | null {
  const issues: string[] = []
  checkValue(schema, args, '参数', issues, 0)
  if (!issues.length) return null
  return `${issues.slice(0, 6).join('；')}。请按 mcp_search 返回的 schema 填写；不要用相似字段名重试。`
}