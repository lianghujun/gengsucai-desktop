import type { ToolSpec } from './tools'
import type { AgentQuestionOption } from '../../shared/agent'

const ACTIONS = ['library', 'settings', 'ai', 'ai_project', 'mix', 'asset'] as const

function obj(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false }
}

export const UI_TOOLS: ToolSpec[] = [
  {
    name: 'ask_user_question',
    description: '需要用户做选择或补充信息时使用：提出一个问题，给出 1–4 个选项和建议，让用户在界面中选择或自行输入。调用后本回合会暂停，等待用户回答后继续。适合方案取舍、参数确认、口径选择；不要用它代替自己能查证的事实，不要用它征求执行许可（审批由运行时处理），也不要一次问多个互不相关的问题。',
    permission: 'read',
    inputSchema: obj({
      question: { type: 'string', description: '要问用户的问题，一句话说清' },
      header: { type: 'string', description: '短标题，最多 12 字' },
      options: {
        type: 'array',
        minItems: 1,
        maxItems: 4,
        items: obj({
          label: { type: 'string', description: '选项名称，2–12 字' },
          description: { type: 'string', description: '选项含义、代价或建议，一句话' }
        }, ['label'])
      },
      multiSelect: { type: 'boolean', description: '是否允许多选，默认单选' },
      allowOther: { type: 'boolean', description: '是否允许用户输入其他答案，默认允许' }
    }, ['question', 'options']),
    async run(ctx, args) {
      if (!ctx.askUser) throw new Error('当前环境不支持向用户提问')
      const question = String(args.question || '').trim()
      if (!question) throw new Error('提问内容不能为空')
      const seen = new Set<string>()
      const options: AgentQuestionOption[] = []
      for (const item of Array.isArray(args.options) ? args.options : []) {
        const label = String(item?.label || '').trim().slice(0, 40)
        if (!label || seen.has(label)) continue
        seen.add(label)
        options.push({ label, ...(item?.description ? { description: String(item.description).trim().slice(0, 160) } : {}) })
        if (options.length >= 4) break
      }
      if (!options.length) throw new Error('至少需要一个有效选项')
      const answer = await ctx.askUser({
        question,
        ...(args.header ? { header: String(args.header).trim().slice(0, 24) } : {}),
        options,
        multiSelect: args.multiSelect === true,
        allowOther: args.allowOther !== false
      })
      return { summary: `用户回答：${answer.answer}`, data: answer }
    }
  },
  {
    name: 'ui_action',
    description: '操作本应用界面：切换到素材库/设置/AI 视频，打开设置分区、AI 项目、成片工作台的声音时间线或素材详情。只改变界面位置，不修改数据。',
    permission: 'read',
    inputSchema: obj({
      action: { type: 'string', enum: [...ACTIONS] },
      category: { type: 'string', enum: ['all', 'individual', 'scene', 'prop', 'script'] },
      section: { type: 'string', description: '设置分区键，如 runtime、capabilities、agent' },
      projectId: { type: 'integer' },
      clipId: { type: 'integer', description: '打开成片工作台声音时间线时定位的片段编号' },
      assetId: { type: 'integer' }
    }, ['action']),
    async run(ctx, args) {
      const action = String(args.action || '')
      if (!ACTIONS.includes(action as any)) throw new Error('未知界面动作')
      const payload: Record<string, unknown> = { action }
      if (action === 'library' && typeof args.category === 'string') payload.category = args.category
      if (action === 'settings' && typeof args.section === 'string' && args.section.trim()) payload.section = args.section.trim()
      if (action === 'ai_project') {
        const id = Number(args.projectId)
        if (!Number.isInteger(id) || id <= 0) throw new Error('缺少有效的项目编号')
        payload.projectId = id
      }
      if (action === 'mix') {
        const id = Number(args.projectId)
        if (Number.isInteger(id) && id > 0) payload.projectId = id
        const clipId = Number(args.clipId)
        if (Number.isInteger(clipId) && clipId > 0) payload.clipId = clipId
      }
      if (action === 'asset') {
        const id = Number(args.assetId)
        if (!Number.isInteger(id) || id <= 0) throw new Error('缺少有效的素材编号')
        payload.assetId = id
      }
      if (!ctx.uiAction) throw new Error('界面控制未就绪')
      ctx.uiAction(payload)
      return { summary: `已切换界面：${action}${payload.section ? ' · ' + payload.section : ''}${payload.assetId || payload.projectId ? ' · ' + (payload.assetId || payload.projectId) : ''}`, data: payload }
    }
  }
]