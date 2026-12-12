import { test, expect } from '@playwright/test'
import { withCapabilityMentions } from '../../src/main/agent/capability-mentions'

const caps: any = {
  mcpServers: [
    { id: 'mcp-free', name: 'FreeVideo', transport: 'stdio', enabled: true },
    { id: 'mcp-voice', name: 'voicebox', transport: 'http', enabled: true }
  ],
  skills: [
    { id: 'skill-story', name: '制片流水线', slug: 'production-pipeline', enabled: true }
  ]
}

test('@suite-fast capability-mentions：正文点名 MCP/技能生成结构化引用', () => {
  const free = withCapabilityMentions('请用 freevideo 生成四视图', [], caps)
  expect(free).toEqual([{ kind: 'mcp', id: 'mcp-free', label: 'FreeVideo' }])

  const chinese = withCapabilityMentions('用制片流水线整理镜头', [], caps)
  expect(chinese).toEqual([{ kind: 'skill', id: 'skill-story', label: '制片流水线' }])

  const explicit = withCapabilityMentions('再调用 FreeVideo', [{ kind: 'mcp', id: 'mcp-free', label: 'FreeVideo' }], caps)
  expect(explicit).toHaveLength(1)
})