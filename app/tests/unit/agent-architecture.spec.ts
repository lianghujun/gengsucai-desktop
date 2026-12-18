import { test, expect } from '@playwright/test'
import { compactionSystemPrompt, connectionTestPrompt, librarySystemPrompt, projectSystemPrompt } from '../../src/main/agent/prompts'
import { needsApproval } from '../../src/main/agent/policy'

test('@suite-fast agent-prompts：提示词来自模板并填充项目上下文', async () => {
  const prompt = projectSystemPrompt({
    projectId: 7,
    bundle: {
      nodes: [{ kind: 'episode' }, { kind: 'scene' }],
      shots: [{}],
      cast: [{}],
      project: { platform: 'vidu', aspectRatio: '16:9', resolution: '1080P' }
    },
    refs: [
      { kind: 'asset', id: 1, label: '猫' },
      { kind: 'skill', id: '制片流水线', label: '制片流水线' },
      { kind: 'mcp', id: 'mcp-freevideo', label: 'freevideo' }
    ],
    capabilityIndex: 'mcp:fetch(4 个工具)',
    autonomy: 'full'
  })
  expect(prompt).toContain('当前项目 ID：7。')
  expect(prompt).toContain('大纲统计：1 集、1 场、1 镜、1 个角色（含场景）。')
  expect(prompt).toContain('项目平台：vidu；画幅：16:9；分辨率：1080P；作品类型：短剧漫剧。')
  expect(prompt).toContain('创作基调：从项目剧本、场次 tone/tempo 与本轮用户指定的风格定调')
  expect(prompt).toContain('用户本轮引用：asset:1（猫）')
  expect(prompt).toContain('用户本轮点选技能：制片流水线')
  expect(prompt).toContain('skill_load 读取并遵循')
  expect(prompt).toContain('用户本轮点选 MCP：freevideo（serverId=mcp-freevideo）')
  expect(prompt).toContain('mcp_call 调用')
  expect(prompt).toContain('当前访问档位「完全访问」')
  expect(prompt).toContain('请求分型与行动契约')
  expect(prompt).toContain('执行/推进')
  expect(prompt).toContain('必须用 turn_schedule')
  expect(prompt).toContain('不要因为会审批而把执行改成分析')
  expect(prompt).toContain('外部能力：\nmcp:fetch(4 个工具)')
  expect(prompt).toContain('没有数量上限')
  expect(prompt).not.toContain('{{')

  const library = librarySystemPrompt()
  expect(library).toContain('素材库的本地 AI 助手')
  expect(library).toContain('请求分型')
  expect(library).toContain('执行/推进')
  expect(library).not.toContain('当前项目 ID')
  expect(library).not.toContain('{{')

  expect(compactionSystemPrompt()).toContain('上下文压缩器')
  expect(connectionTestPrompt()).toContain('连接测试助手')
})

test('@suite-fast agent-policy：审批判定按自治档位与工具语义收敛', async () => {
  const outline = { name: 'outline_apply', args: {} }
  expect(needsApproval({ ...outline, autonomy: 'smart' })).toBe(true)
  expect(needsApproval({ ...outline, autonomy: 'full' })).toBe(false)
  expect(needsApproval({ name: 'library_search', args: {}, autonomy: 'full' })).toBe(false)
  expect(needsApproval({ name: 'outline_apply', args: { removeNodeIds: [3] }, autonomy: 'smart' })).toBe(true)
  expect(needsApproval({ name: 'outline_apply', args: { removeNodeIds: [3] }, autonomy: 'full' })).toBe(false)
  expect(needsApproval({ name: 'media_generate', args: {}, autonomy: 'full' })).toBe(false)
  expect(needsApproval({ name: 'media_generate', args: {}, autonomy: 'chat' })).toBe(true)
  expect(needsApproval({ name: 'media_generate', args: {}, autonomy: 'smart' })).toBe(true)
  expect(needsApproval({ name: 'workspace_run', args: {}, autonomy: 'full' })).toBe(false)
  expect(needsApproval({ name: 'workspace_cleanup', args: {}, autonomy: 'full' })).toBe(false)
  expect(needsApproval({ name: 'library_search', args: {}, autonomy: 'smart' })).toBe(false)
  expect(needsApproval({ name: 'individual_voice_set', args: {}, autonomy: 'smart' })).toBe(true)
  expect(needsApproval({ name: 'workspace_run', args: {}, autonomy: 'smart' })).toBe(true)
  expect(needsApproval({ name: 'mcp_call', args: {}, autonomy: 'chat' })).toBe(true)
  expect(needsApproval({ name: 'mcp_call', args: {}, autonomy: 'smart' })).toBe(false)
  expect(needsApproval({ name: 'mcp_call', args: {}, autonomy: 'full' })).toBe(false)
  expect(needsApproval({ name: 'review_run', args: {}, autonomy: 'smart' })).toBe(true)
  expect(needsApproval({ name: 'review_run', args: { vision: true }, autonomy: 'chat' })).toBe(true)
  expect(needsApproval({ name: 'review_run', args: { vision: true }, autonomy: 'full' })).toBe(false)
  expect(needsApproval({ name: 'series_assign', args: {}, autonomy: 'chat' })).toBe(true)
  expect(needsApproval({ name: 'edit_update', args: {}, autonomy: 'smart' })).toBe(true)
  expect(needsApproval({ name: 'shot_restructure', args: {}, autonomy: 'smart' })).toBe(true)
  expect(needsApproval({ name: 'shot_restructure', args: {}, autonomy: 'full' })).toBe(false)
  expect(needsApproval({ name: 'library_delete', args: { assetIds: [3] }, autonomy: 'chat' })).toBe(true)
  expect(needsApproval({ name: 'library_delete', args: { assetIds: [3] }, autonomy: 'smart' })).toBe(true)
  expect(needsApproval({ name: 'library_delete', args: { assetIds: [3] }, autonomy: 'full' })).toBe(false)
})