import { test, expect } from '@playwright/test'
import { CORE_TOOL_NAMES, TOOLS, toolCatalog, toolSchemas, toolSchemasFor } from '../../src/main/agent/tools'

test('@suite-fast agent-tool-lazy：目录覆盖全部工具，按名称加载只返回请求的工具', async () => {
  const catalog = toolCatalog()
  expect(catalog.split('\n').filter(Boolean)).toHaveLength(TOOLS.length)
  for (const tool of TOOLS) expect(catalog).toContain(tool.name)
  expect(catalog).toContain('★ tool_load')
  expect(catalog).toContain('★ project_get')
  expect(CORE_TOOL_NAMES.has('tool_load')).toBe(true)
  expect(CORE_TOOL_NAMES.has('media_generate')).toBe(true)
  expect(TOOLS.some(tool => /^platform_(submit|status|call)$/.test(tool.name))).toBe(false)

  expect(toolSchemasFor(['web_open', 'shot_progress']).map(tool => tool.name).sort()).toEqual(['shot_progress', 'web_open'])
  expect(toolSchemasFor(['no_such_tool'])).toEqual([])
  expect(toolSchemas()).toHaveLength(TOOLS.length)

  const load = TOOLS.find(tool => tool.name === 'tool_load')!
  const requested: string[] = []
  const ctx: any = {
    loadTools: (names: string[]) => {
      requested.push(...names)
      return { loaded: toolSchemasFor(names), unknown: names.filter(name => !TOOLS.some(tool => tool.name === name)) }
    }
  }
  const result = await load.run(ctx, { names: ['web_open', 'web_open', 'no_such_tool'] })
  expect(requested).toEqual(['web_open', 'no_such_tool'])
  expect(result.data.loaded.map((tool: any) => tool.name)).toEqual(['web_open'])
  expect(result.data.unknown).toEqual(['no_such_tool'])
  expect(result.summary).toContain('已加载 1 个工具')
  await expect(load.run(ctx, { names: ['no_such_tool'] })).rejects.toThrow('没有匹配的工具')
})
