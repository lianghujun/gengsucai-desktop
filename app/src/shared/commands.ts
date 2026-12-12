export interface SlashCommandConfig {
  name: string
  title: string
  description: string
  template: string
  enabled: boolean
}

export const SLASH_ARGUMENTS = '$ARGUMENTS'

export const DEFAULT_SLASH_COMMANDS: SlashCommandConfig[] = [
  {
    name: '出图',
    title: '图片生成',
    description: '用已启用的生成能力出图，优先百炼。',
    enabled: true,
    template: [
      '用当前已启用的生成能力出图。优先百炼（platform=bailian，kind=image）；百炼不可用时换用其它已启用平台，并说明切换原因。',
      '提示词：$ARGUMENTS',
      '先 platform_list 查看平台状态；用 platform_submit(kind=image) 提交，同步成功的结果会自动下载到工作区 out/platform/；只有异步任务才继续用 platform_status 查询。再按用途登记到当前项目或素材库。需要参考上一张结果时直接传工作区路径，不要为公网 URL 写脚本。失败时如实报告，不伪造结果。'
    ].join('\n')
  },
  {
    name: '出视频',
    title: '视频生成',
    description: '用已启用的生成能力生成镜头视频，优先百炼。',
    enabled: true,
    template: [
      '用当前已启用的生成能力生成镜头视频。优先百炼（platform=bailian，kind=video）；不可用时换用其它已启用平台，并说明切换原因。',
      '镜头需求：$ARGUMENTS',
      '先 platform_list 确认平台；有当前镜头时沿用平台提交的首尾帧参数；platform_submit(kind=video) 提交后 platform_status 查询，成功结果会下载到工作区并登记为镜头结果。不要密集轮询，同类失败重试不超过一次。'
    ].join('\n')
  },
  {
    name: '配音',
    title: '语音合成',
    description: '把台词合成为语音，优先百炼。',
    enabled: true,
    template: [
      '把下面台词合成为语音。优先百炼（platform=bailian，kind=audio，prompt 传台词原文）；不可用时换用其它已启用语音能力，并说明切换原因。',
      '台词：$ARGUMENTS',
      '先 platform_list 确认平台；platform_submit(kind=audio) 提交后 platform_status 取回音频路径；按镜头写回台词轨。台词逐字保留，失败如实报告。'
    ].join('\n')
  },
  {
    name: '能力',
    title: '检查可用能力',
    description: '列出当前真实的图片、视频、语音能力与缺口。',
    enabled: true,
    template: [
      '检查当前可用的图片、视频、语音能力：用 platform_list 列出平台与状态，用 skill_search、mcp_search 查看已启用的技能与连接器。',
      '只汇报真实可用项与配置缺口，不伪造连接。',
      '补充要求：$ARGUMENTS'
    ].join('\n')
  }
]

export function expandSlashCommand(template: string, args: string): string {
  const text = String(args || '').trim()
  const body = String(template || '').trim()
  if (body.includes(SLASH_ARGUMENTS)) return body.split(SLASH_ARGUMENTS).join(text)
  return text ? `${body}\n\n${text}` : body
}