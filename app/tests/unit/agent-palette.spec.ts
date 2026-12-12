import { test, expect } from '@playwright/test'
import { resolveRecentPaletteItems } from '../../src/renderer/src/agentPalette'

test('@suite-fast agent-palette：最近引用只保留仍存在的条目并取当前名称', () => {
  const groups = {
    skill: [
      { kind: 'skill', id: '大纲整理', label: '大纲整理', type: '内置技能' },
      { kind: 'skill', id: 'yao-geo-article-friendly', label: 'yao-geo-article-friendly', type: '外部技能 · 未启用' }
    ],
    episode: [{ kind: 'episode', id: '7', label: '第 1 集', type: '剧集' }],
    cast: [],
    mcp: [],
    file: []
  }
  const stored = [
    { kind: 'skill', id: '已卸载的技能', label: '已卸载的技能', type: '外部技能' },
    { kind: 'skill', id: 'yao-geo-article-friendly', label: 'yao-geo-article-friendly', type: '外部技能' },
    { kind: 'mcp', id: 'removed-server', label: '旧连接', type: 'MCP · 已连接' },
    { kind: 'shot', id: '99', label: '第 1 集 · 第 1 场 · 第 3 镜', type: '镜头' },
    { kind: 'episode', id: '7', label: '第 1 集', type: '剧集' }
  ]
  expect(resolveRecentPaletteItems(stored, groups)).toEqual([
    { kind: 'skill', id: 'yao-geo-article-friendly', label: 'yao-geo-article-friendly', type: '外部技能 · 未启用' },
    { kind: 'episode', id: '7', label: '第 1 集', type: '剧集' }
  ])
})
