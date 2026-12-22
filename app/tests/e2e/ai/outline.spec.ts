import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('@suite-workspace-outline @outline-core ai-outline-check：大纲回填、计划镜头、剧本与角色', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 }))
  const video = sources.items.find((item: any) => item.kind === 'image')
  expect(video).toBeTruthy()
  const project = await window.evaluate(id => (window as any).api.aiCreate({ name: `大纲测试-${Date.now()}`, assetIds: [id] }), video.id)
  expect(project?.project?.id).toBeTruthy()
  const projectId = project.project.id
  try {
    const outline = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(outline).toBeTruthy()
    expect(outline.nodes.some((node: any) => node.kind === 'episode')).toBe(true)
    expect(outline.nodes.some((node: any) => node.kind === 'scene')).toBe(true)
    expect(outline.nodes.filter((node: any) => node.kind === 'shot').length).toBeGreaterThan(0)
    expect(outline.shots.length).toBeGreaterThan(0)

    const scene = outline.nodes.find((node: any) => node.kind === 'scene')
    const extra = await window.evaluate(({ id, parentId }) => (window as any).api.aiOutlineApply(id, {
      nodes: [
        { parentId, kind: 'shot', sort: 100, title: '额外镜头1', sourceKind: 'planned' },
        { parentId, kind: 'shot', sort: 101, title: '额外镜头2', sourceKind: 'planned' },
        { parentId, kind: 'shot', sort: 102, title: '额外镜头3', sourceKind: 'planned' }
      ]
    }), { id: projectId, parentId: scene.id })
    expect(extra.shots.length).toBe(4)

    const planned = await window.evaluate(({ id, parentId }) => (window as any).api.aiOutlineApply(id, {
      nodes: [{ kind: 'shot', parentId, title: '计划镜头', synopsis: 'AI 新建的无源镜头', sourceKind: 'planned', sort: 999 }]
    }), { id: projectId, parentId: scene.id })
    const plannedNode = planned.nodes.find((node: any) => node.kind === 'shot' && node.synopsis === 'AI 新建的无源镜头')
    expect(plannedNode).toBeTruthy()
    expect(planned.shots.some((shot: any) => shot.outlineId === plannedNode.id)).toBe(true)

    const updated = await window.evaluate(({ id, outlineId }) => (window as any).api.aiOutlineShotUpdate(id, outlineId, {
      positivePrompt: '角色A在雨夜巷口回头，写实纪实，低饱和暖金。',
      refs: [{ kind: 'cast', id: '角色A', label: '角色A' }],
      durationMs: 3000
    }), { id: projectId, outlineId: plannedNode.id })
    const plannedShot = updated.shots.find((shot: any) => shot.outlineId === plannedNode.id)
    expect(plannedShot.positivePrompt).toContain('雨夜巷口')
    expect(plannedShot.refs[0].label).toBe('角色A')
    expect(plannedShot.durationMs).toBe(3000)

    const merged = await window.evaluate(({ id, outlineId }) => (window as any).api.aiOutlineApply(id, {
      nodes: [{ id: outlineId, sort: 1 }]
    }), { id: projectId, outlineId: plannedNode.id })
    const mergedShot = merged.shots.find((shot: any) => shot.outlineId === plannedNode.id)
    expect(mergedShot.positivePrompt).toContain('雨夜巷口')
    expect(mergedShot.refs[0].label).toBe('角色A')

    const scripted = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(scripted.project.script).toContain('[shot:')

    const casted = await window.evaluate(({ id }) => (window as any).api.aiCastAdd(id, { castId: '角色N', name: '新角色', description: '测试角色' }), { id: projectId })
    expect(casted.cast.some((role: any) => role.id === '角色N')).toBe(true)
    const referenced = await window.evaluate(({ id, outlineId }) => (window as any).api.aiOutlineShotUpdate(id, outlineId, {
      refs: [{ kind: 'cast', id: '角色N', label: '新角色' }]
    }), { id: projectId, outlineId: plannedNode.id })
    expect(referenced.project.script).toContain('新角色')
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId)
  }
})