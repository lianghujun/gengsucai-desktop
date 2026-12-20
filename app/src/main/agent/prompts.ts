import fs from 'node:fs'
import path from 'node:path'
import type { AgentAutonomy, AgentRef } from '../../shared/agent'
import type { StoryboardSettings } from '../../shared/types'
import { DEFAULT_STORYBOARD_SETTINGS } from '../../shared/types'
import { aiProjectTypeInfo } from '../../shared/ai'

// 提示词是运行时资源，随安装包放在 <resources>/prompts；源码目录同构，便于不重建即可调整文案。

export interface ProjectPromptInput {
  projectId: number
  bundle: any
  refs: AgentRef[]
  capabilityIndex?: string
  toolCatalog?: string
  mediaRoutes?: string
  autonomy: AgentAutonomy
  storyboard?: StoryboardSettings
  series?: {
    id: number
    name: string
    episodeNo: number | null
    episodeCount: number
    worldview: string
    visual: string
    cast: { id: string; name: string }[]
  } | null
}

function capabilityPolicy(autonomy: AgentAutonomy): string {
  if (autonomy === 'full') {
    return '完全访问：不询问，可直接调用文件、终端、网络与全部 MCP（含写入/破坏）；不索要授权，不声称需要弹窗。'
  }
  if (autonomy === 'smart') {
    return '自动审批：应用内写入、命令、工作区外读写、联网前确认；MCP 仅写入/破坏前确认；读取直接执行，未知权限不等于禁止。先发起调用，由运行时审批。'
  }
  return '每次询问：命令、工作区外修改、联网前逐次确认；读取和工作区内写入直接执行。先发起调用，由运行时审批。'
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
  const workspaceRefs = input.refs.filter(ref => ref.kind === 'workspace')
  const refLines: string[] = []
  if (input.refs.length) refLines.push(`用户本轮引用：${input.refs.map(ref => `${ref.kind}:${ref.id}（${ref.label}）`).join('、')}。`)
  if (workspaceRefs.length) refLines.push(`用户本轮工作区：${workspaceRefs.map(ref => `${ref.id}（${ref.label}）`).join('、')}。文件用 workspace_read，目录用 workspace_list；路径为工作区相对路径。`)
  if (skillRefs.length) refLines.push(`用户本轮点选技能：${skillRefs.map(ref => ref.label || ref.id).join('、')}。先 skill_load 读取并遵循；未启用先 skill_enable。`)
  if (mcpRefs.length) refLines.push(`用户本轮点选 MCP：${mcpRefs.map(ref => `${ref.label || ref.id}（serverId=${ref.id}）`).join('、')}。未启用先 mcp_enable；用 mcp_search 查工具、mcp_call 调用，不编造名称。`)
  const refsLine = refLines.join('\n')
  const capabilityLine = input.capabilityIndex
    ? `外部能力：\n${input.capabilityIndex}\n${capabilityPolicy(input.autonomy)}`
    : ''
  const catalogLine = input.toolCatalog
    ? `## 工具目录\n${input.toolCatalog}\n★ 参数已展开可直接调用；其余首次用前 tool_load（可一次多个）；不要因未展开说工具不存在。`
    : ''
  const seriesLine = (() => {
    const series = input.series
    if (!series) return ''
    const parts = [`系列《${series.name}》第 ${series.episodeNo ?? '?'} 集（共 ${series.episodeCount} 集）`]
    const worldview = String(series.worldview || '').replace(/\s+/g, ' ').trim()
    if (worldview) parts.push(`世界观：${worldview}`)
    const visual = String(series.visual || '').replace(/\s+/g, ' ').trim()
    if (visual) parts.push(`视觉基调：${visual}`)
    const names = series.cast.map(item => item.name).slice(0, 20).join('、')
    if (names) parts.push(`系列角色：${names}${series.cast.length > 20 ? ' 等' : ''}`)
    return `${parts.join('。')}。写剧本与生成前对齐系列设定；全量用 series_get，改设定用 series_update；系列改动不自动进入已建各集，需 series_cast_copy 显式拷贝。`
  })()
  const storyboard = input.storyboard || DEFAULT_STORYBOARD_SETTINGS
  const drawCount = Math.max(1, Math.min(3, Math.round(Number(storyboard.drawCount) || DEFAULT_STORYBOARD_SETTINGS.drawCount)))
  const storyboardLine = storyboard.agentDraw
    ? `分镜抽卡：用户要求生成镜头视频时，默认每镜生成 ${drawCount} 条候选（media_generate 多条提交），用 shot_result_add 以 keepExisting=true、adopt=false、同一 batchId 登记为候选，全部完成后再让用户选片；用户点名先看或只生成一条时按用户要求。`
    : '分镜抽卡：用户要求生成镜头视频时每次只生成 1 条并直接采用（shot_result_add 不传 keepExisting/adopt），不额外抽卡。'
  return fill(promptText('project.md'), {
    PROJECT_ID: String(input.projectId),
    EPISODE_COUNT: String(nodes.filter(node => node.kind === 'episode').length),
    SCENE_COUNT: String(nodes.filter(node => node.kind === 'scene').length),
    SHOT_COUNT: String(shots.length),
    CAST_COUNT: String(cast.length),
    PLATFORM: String(bundle?.project?.platform || 'unknown'),
    ASPECT_RATIO: String(bundle?.project?.aspectRatio || '16:9'),
    RESOLUTION: String(bundle?.project?.resolution || '720P'),
    PROJECT_TYPE: aiProjectTypeInfo(bundle?.project?.projectType).name,
    SERIES_LINE: seriesLine,
    STORYBOARD_LINE: storyboardLine,
    REFS_LINE: refsLine,
    MEDIA_ROUTES: input.mediaRoutes || '',
    TOOL_CATALOG: catalogLine,
    AUTONOMY_MODE: autonomyLabel,
    CAPABILITY_LINE: capabilityLine
  })
}

export function librarySystemPrompt(input: { refs?: AgentRef[]; capabilityIndex?: string; toolCatalog?: string; mediaRoutes?: string; autonomy?: AgentAutonomy } = {}): string {
  const autonomy = input.autonomy || 'smart'
  const refs = input.refs || []
  const mcpRefs = refs.filter(ref => ref.kind === 'mcp')
  const skillRefs = refs.filter(ref => ref.kind === 'skill')
  const workspaceRefs = refs.filter(ref => ref.kind === 'workspace')
  const refLines: string[] = []
  if (refs.length) refLines.push(`用户本轮引用：${refs.map(ref => `${ref.kind}:${ref.id}（${ref.label}）`).join('、')}。`)
  if (workspaceRefs.length) refLines.push(`用户本轮工作区：${workspaceRefs.map(ref => `${ref.id}（${ref.label}）`).join('、')}。文件用 workspace_read，目录用 workspace_list；路径为工作区相对路径。`)
  if (skillRefs.length) refLines.push(`用户本轮点选技能：${skillRefs.map(ref => ref.label || ref.id).join('、')}。先 skill_load 读取并遵循；未启用先 skill_enable。`)
  if (mcpRefs.length) refLines.push(`用户本轮点名 MCP：${mcpRefs.map(ref => `${ref.label || ref.id}（serverId=${ref.id}）`).join('、')}。未启用先 mcp_enable；用 mcp_search 查工具、mcp_call 调用，不编造名称。`)
  const capabilityLine = input.capabilityIndex ? `外部能力：
${input.capabilityIndex}
${capabilityPolicy(autonomy)}` : ''
  const catalogLine = input.toolCatalog
    ? `## 工具目录\n${input.toolCatalog}\n★ 参数已展开可直接调用；其余首次用前 tool_load（可一次多个）；不要因未展开说工具不存在。`
    : ''
  return fill(promptText('library.md'), { REFS_LINE: refLines.join('\n'), MEDIA_ROUTES: input.mediaRoutes || '', TOOL_CATALOG: catalogLine, CAPABILITY_LINE: capabilityLine })
}

export function compactionSystemPrompt(): string {
  return fill(promptText('compaction.md'), {})
}

export function connectionTestPrompt(): string {
  return fill(promptText('connection-test.md'), {})
}