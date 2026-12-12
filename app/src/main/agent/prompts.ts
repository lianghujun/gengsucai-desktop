import fs from 'node:fs'
import path from 'node:path'
import type { AgentAutonomy, AgentRef } from '../../shared/agent'

// 提示词是运行时资源，随安装包放在 <resources>/prompts；源码目录同构，便于不重建即可调整文案。

export interface ProjectPromptInput {
  projectId: number
  bundle: any
  refs: AgentRef[]
  capabilityIndex?: string
  toolCatalog?: string
  autonomy: AgentAutonomy
}

function capabilityPolicy(autonomy: AgentAutonomy): string {
  if (autonomy === 'full') {
    return '当前完全访问：不再询问，可直接调用文件、终端、网络与全部 MCP 工具，包括写入和破坏性操作；不要索要授权，也不要声称需要弹窗。'
  }
  if (autonomy === 'smart') {
    return '当前自动审批：应用内写入、命令、工作区外文件与联网操作执行前会确认，MCP 工具只在写入或破坏性调用前确认；读取类操作直接执行，未知权限不等于禁止。需要确认时先发起调用，由运行时弹审批；不要因为会审批而停在分析或建议。'
  }
  return '当前每次询问：执行命令、修改工作区外文件或访问网络前会逐次确认；读取和工作区内写入直接执行，仍应正常发起调用。需要确认时先发起调用，由运行时弹审批；不要因为会审批而停在分析或建议。'
}

const cache = new Map<string, string>()

function promptText(name: string): string {
  const cached = cache.get(name)
  if (cached != null) return cached
  const roots = [
    process.resourcesPath ? path.join(process.resourcesPath, 'prompts') : '',
    path.join(process.cwd(), 'resources', 'prompts')
  ].filter(Boolean)
  for (const root of roots) {
    const file = path.join(root, name)
    if (!fs.existsSync(file)) continue
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim()
    cache.set(name, text)
    return text
  }
  throw new Error(`缺少提示词模板：${name}`)
}

function fill(template: string, values: Record<string, string>): string {
  return template
    .replace(/\{\{([A-Z_]+)\}\}/g, (_, key: string) => values[key] ?? '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function projectSystemPrompt(input: ProjectPromptInput): string {
  const bundle = input.bundle
  const nodes: any[] = Array.isArray(bundle?.nodes) ? bundle.nodes : []
  const shots: any[] = Array.isArray(bundle?.shots) ? bundle.shots : []
  const cast: any[] = Array.isArray(bundle?.cast) ? bundle.cast : []
  const autonomyLabel = input.autonomy === 'chat' ? '每次询问' : input.autonomy === 'full' ? '完全访问' : '自动审批'
  const skillRefs = input.refs.filter(ref => ref.kind === 'skill')
  const mcpRefs = input.refs.filter(ref => ref.kind === 'mcp')
  const refLines: string[] = []
  if (input.refs.length) refLines.push(`用户本轮引用：${input.refs.map(ref => `${ref.kind}:${ref.id}（${ref.label}）`).join('、')}。`)
  if (skillRefs.length) refLines.push(`用户本轮点选技能：${skillRefs.map(ref => ref.label || ref.id).join('、')}。开始前用 skill_load 读取并遵循；未启用则先 skill_enable。`)
  if (mcpRefs.length) refLines.push(`用户本轮点选 MCP：${mcpRefs.map(ref => `${ref.label || ref.id}（serverId=${ref.id}）`).join('、')}。未启用则先 mcp_enable；用 mcp_search 查工具、mcp_call 调用，不编造工具名。`)
  const refsLine = refLines.join('\n')
  const capabilityLine = input.capabilityIndex
    ? `外部能力：\n${input.capabilityIndex}\n${capabilityPolicy(input.autonomy)}`
    : ''
  const catalogLine = input.toolCatalog
    ? `## 工具目录\n${input.toolCatalog}\n★ 的工具参数已展开，可直接调用；其余工具目录里都有，首次使用前先 tool_load 一次，可一次加载多个；不要因为参数未展开就说工具不存在或做不到。`
    : ''
  return fill(promptText('project.md'), {
    PROJECT_ID: String(input.projectId),
    EPISODE_COUNT: String(nodes.filter(node => node.kind === 'episode').length),
    SCENE_COUNT: String(nodes.filter(node => node.kind === 'scene').length),
    SHOT_COUNT: String(shots.length),
    CAST_COUNT: String(cast.length),
    PLATFORM: String(bundle?.project?.platform || 'unknown'),
    ASPECT_RATIO: String(bundle?.project?.aspectRatio || '16:9'),
    RESOLUTION: String(bundle?.project?.resolution || '720P'),
    REFS_LINE: refsLine,
    TOOL_CATALOG: catalogLine,
    AUTONOMY_MODE: autonomyLabel,
    CAPABILITY_LINE: capabilityLine
  })
}

export function librarySystemPrompt(input: { refs?: AgentRef[]; capabilityIndex?: string; toolCatalog?: string; autonomy?: AgentAutonomy } = {}): string {
  const autonomy = input.autonomy || 'smart'
  const refs = input.refs || []
  const mcpRefs = refs.filter(ref => ref.kind === 'mcp')
  const skillRefs = refs.filter(ref => ref.kind === 'skill')
  const refLines: string[] = []
  if (refs.length) refLines.push(`用户本轮引用：${refs.map(ref => `${ref.kind}:${ref.id}（${ref.label}）`).join('、')}。`)
  if (skillRefs.length) refLines.push(`用户本轮点选技能：${skillRefs.map(ref => ref.label || ref.id).join('、')}。开始前用 skill_load 读取并遵循；未启用则先 skill_enable。`)
  if (mcpRefs.length) refLines.push(`用户本轮点名 MCP：${mcpRefs.map(ref => `${ref.label || ref.id}（serverId=${ref.id}）`).join('、')}。未启用则先 mcp_enable；用 mcp_search 查工具、mcp_call 调用，不编造工具名。`)
  const capabilityLine = input.capabilityIndex ? `外部能力：
${input.capabilityIndex}
${capabilityPolicy(autonomy)}` : ''
  const catalogLine = input.toolCatalog
    ? `## 工具目录\n${input.toolCatalog}\n★ 的工具参数已展开，可直接调用；其余工具目录里都有，首次使用前先 tool_load 一次，可一次加载多个；不要因为参数未展开就说工具不存在或做不到。`
    : ''
  return fill(promptText('library.md'), { REFS_LINE: refLines.join('\n'), TOOL_CATALOG: catalogLine, CAPABILITY_LINE: capabilityLine })
}

export function compactionSystemPrompt(): string {
  return fill(promptText('compaction.md'), {})
}

export function connectionTestPrompt(): string {
  return fill(promptText('connection-test.md'), {})
}