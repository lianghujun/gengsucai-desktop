import type { MediaKind } from './media'
import { normalizeMediaKind } from './media'

export interface SlashCommandConfig {
  name: string
  title: string
  description: string
  template: string
  enabled: boolean
  mediaKind: MediaKind | null
}

export const SLASH_ARGUMENTS = '$ARGUMENTS'

export const DEFAULT_SLASH_COMMANDS: SlashCommandConfig[] = [
  {
    name: '出图',
    title: '图片生成',
    description: '用当前生图通道生成图片。',
    enabled: true,
    mediaKind: 'image',
    template: [
      '用当前生图通道生成图片。通道由对话下方的生图选择器决定：固定通道不可更换，自动模式可自行选择并在回执里说明选了哪条、为什么。',
      '提示词：$ARGUMENTS',
      '只调用 media_generate(kind=image)；不要直接指定平台、MCP 工具或供应商。成功结果会自动落到会话工作区，需要入库或登记项目时再调用对应工具；失败时如实报告。'
    ].join('\n')
  },
  {
    name: '出视频',
    title: '视频生成',
    description: '用当前生视频通道生成镜头视频。',
    enabled: true,
    mediaKind: 'video',
    template: [
      '用当前生视频通道生成镜头视频。通道由对话下方的生视频选择器决定：固定通道不可更换，自动模式可自行选择并在回执里说明选了哪条、为什么。',
      '镜头需求：$ARGUMENTS',
      '只调用 media_generate(kind=video)；有当前镜头时沿用其首尾帧与画幅，不要直接指定平台、MCP 工具或供应商。结果按需登记为镜头结果，失败时如实报告。'
    ].join('\n')
  },
  {
    name: '配音',
    title: '语音合成',
    description: '用当前配音通道把台词合成为语音。',
    enabled: true,
    mediaKind: 'audio',
    template: [
      '用当前配音通道把下面台词合成为语音。通道由对话下方的配音选择器决定：固定通道不可更换，自动模式可自行选择并在回执里说明选了哪条、为什么。',
      '台词：$ARGUMENTS',
      '只调用 media_generate(kind=audio，prompt 传台词原文)；不要直接指定平台、MCP 工具或供应商。台词逐字保留；结果按需写回镜头音轨，失败时如实报告。'
    ].join('\n')
  },
  {
    name: '能力',
    title: '检查可用能力',
    description: '列出当前真实的图片、视频、语音通道与缺口。',
    enabled: true,
    mediaKind: null,
    template: [
      '检查当前可用的媒体生成通道：调用 media_route_list 列出图片、视频、语音三类通道、来源、可用性与视频通道的 capabilities（原生带声、音色参考、音色参考能否与首尾帧同用）。',
      '只汇报真实可用项与配置缺口，不伪造连接，不要罗列内部工具名。',
      '补充要求：$ARGUMENTS'
    ].join('\n')
  }
]

const LEGACY_DEFAULT_TEMPLATES: Record<string, string> = {
  出图: '用当前已启用的生成能力出图。优先百炼（platform=bailian，kind=image）；百炼不可用时换用其它已启用平台，并说明切换原因。',
  出视频: '用当前已启用的生成能力生成镜头视频。优先百炼（platform=bailian，kind=video）；不可用时换用其它已启用平台，并说明切换原因。',
  配音: '把下面台词合成为语音。优先百炼（platform=bailian，kind=audio，prompt 传台词原文）；不可用时换用其它已启用语音能力，并说明切换原因。',
  能力: '检查当前可用的图片、视频、语音能力：用 platform_list 列出平台与状态，用 skill_search、mcp_search 查看已启用的技能与连接器。'
}

export function isLegacyDefaultCommand(name: string, template: string): boolean {
  const legacy = LEGACY_DEFAULT_TEMPLATES[name]
  return !!legacy && String(template || '').trim().startsWith(legacy)
}

export function normalizeSlashCommandMediaKind(value: unknown): MediaKind | null {
  return normalizeMediaKind(value)
}

export function expandSlashCommand(template: string, args: string): string {
  const text = String(args || '').trim()
  const body = String(template || '').trim()
  if (body.includes(SLASH_ARGUMENTS)) return body.split(SLASH_ARGUMENTS).join(text)
  return text ? `${body}\n\n${text}` : body
}
