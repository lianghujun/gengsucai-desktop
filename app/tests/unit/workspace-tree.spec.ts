import { test, expect } from '@playwright/test'
import { buildWorkspaceTree, flattenWorkspaceTree, workspacePathLabel, workspaceSecondLevelLabel, type WorkspaceItem } from '../../src/renderer/src/workspaceTree'

function item(path: string, name: string, kind: WorkspaceItem['kind'] = 'file'): WorkspaceItem {
  return { path, name, kind, bytes: 10, modifiedAt: '2026-12-12T00:00:00.000Z' }
}

const items: WorkspaceItem[] = [
  item('in/notes/a.txt', 'a.txt', 'text'),
  item('out/scene/a.png', 'a.png', 'image'),
  item('out/scene/deep/b.mp4', 'b.mp4', 'video'),
  item('source/素材/角色/c.txt', 'c.txt', 'text')
]

test('workspace-tree：按区域与子目录成树，搜索保留祖先并统计匹配数', () => {
  const roots = buildWorkspaceTree(items)
  expect(roots.map(root => root.name)).toEqual(['输入', '产出', '授权目录 / 素材'])
  expect(roots[1].files).toBe(2)
  const scene = roots[1].children[0]
  expect(scene.name).toBe('scene')
  expect(scene.files).toBe(2)
  expect(scene.children.map(node => node.name)).toEqual(['deep', 'a.png'])
  expect(scene.children[0].children.map(node => node.name)).toEqual(['b.mp4'])

  expect(flattenWorkspaceTree(roots, () => false)).toHaveLength(3)
  expect(flattenWorkspaceTree(roots, () => true).filter(row => row.node.type === 'file')).toHaveLength(4)

  const filtered = buildWorkspaceTree(items, 'a.')
  expect(filtered.map(root => root.name)).toEqual(['输入', '产出'])
  expect(filtered.reduce((sum, root) => sum + root.files, 0)).toBe(2)
  expect(filtered[1].children[0].files).toBe(1)
})

test('workspace-tree：只映射二级目录，场次与镜头键保持原样', () => {
  expect(workspaceSecondLevelLabel('ambient')).toBe('环境音')
  expect(workspaceSecondLevelLabel('audio')).toBe('音频')
  expect(workspaceSecondLevelLabel('reports')).toBe('报告')
  expect(workspaceSecondLevelLabel('E1S4K4')).toBe('E1S4K4')
  expect(workspacePathLabel('out/ambient/bed.wav')).toBe('产出 / 环境音 / bed.wav')
  expect(workspacePathLabel('out/E1S4K4/d20.wav')).toBe('产出 / E1S4K4 / d20.wav')
  expect(workspacePathLabel('out/audio/E1S1K1/a.wav')).toBe('产出 / 音频 / E1S1K1 / a.wav')
  expect(workspacePathLabel('source/素材/E1S1K1/a.txt')).toBe('授权目录 / 素材 / E1S1K1 / a.txt')
  const roots = buildWorkspaceTree([
    { path: 'out/ambient/bed.wav', name: 'bed.wav', kind: 'audio', bytes: 1, modifiedAt: '' },
    { path: 'out/ambient/rain.wav', name: 'rain.wav', kind: 'audio', bytes: 1, modifiedAt: '' }
  ])
  expect(roots[0].children).toHaveLength(1)
  expect(roots[0].children[0].name).toBe('环境音')
  expect(roots[0].children[0].files).toBe(2)
})
