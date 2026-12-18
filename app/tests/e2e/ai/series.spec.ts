import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'
import { createImageProject } from '../../support/project'

test('@suite-workspace-outline @workspace-ui series：系列归集、跨集进度与角色同步', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const first = await createImageProject(window, `系列一集-${Date.now()}`, 1)
  const second = await createImageProject(window, `系列二集-${Date.now()}`, 0)
  const name = `测试系列-${Date.now()}`
  let seriesId = 0
  try {
    const series = await window.evaluate(async ({ name, firstId, secondId }) => {
      const api = (window as any).api
      const created = await api.seriesCreate(name, '端到端系列测试')
      await api.seriesAssign(firstId, created.id, 1)
      await api.seriesAssign(secondId, created.id, 2)
      await api.aiCastAdd(firstId, { castId: 'role-lin', name: '林澈', kind: 'role', description: '主角' })
      return created
    }, { name, firstId: first.projectId, secondId: second.projectId })
    seriesId = series.id

    const copy = await window.evaluate(({ from, to }) => (window as any).api.seriesCopyCast(from, to), { from: first.projectId, to: second.projectId })
    expect(copy.copied).toBeGreaterThan(0)
    expect(copy.skipped).toBe(0)

    const summary = await window.evaluate(id => (window as any).api.seriesList().then((list: any[]) => list.find((item: any) => item.id === id)), series.id)
    expect(summary.episodes.length).toBe(2)
    expect(summary.episodes[0].episodeNo).toBe(1)
    expect(summary.cast.find((item: any) => item.name === '林澈')).toEqual({ name: '林澈', episodes: 2 })

    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.locator('.ai-ow-shot').first().waitFor()
    await window.locator('.mini.icon-only[title="系列化生产"]').click()
    await expect(window.locator('.ser')).toBeVisible()
    await expect(window.locator('.ser-item', { hasText: name })).toBeVisible()
    await expect(window.locator('.ser-ep')).toHaveCount(2)
    await expect(window.locator('.ser-cast-row', { hasText: '林澈' })).toContainText('2/2 集')

    await window.screenshot({ path: testInfo.outputPath('series.png') })
    await window.keyboard.press('Escape')
    await expect(window.locator('.ser')).toHaveCount(0)

    await window.locator('.mini.icon-only[title="系列化生产"]').click()
    const newName = `系列三集-${Date.now()}`
    await window.locator('.ser-new-ep input').fill(newName)
    await window.locator('.ser-new-ep .ser-btn', { hasText: '新建一集' }).click()
    await expect.poll(() => window.evaluate(id => (window as any).api.seriesList().then((list: any[]) => {
      const hit = list.find((item: any) => item.id === id)
      return hit ? hit.episodes.length : 0
    }), series.id)).toBe(3)
  } finally {
    await window.evaluate(async ({ seriesId, firstId, secondId }) => {
      const api = (window as any).api
      const list = await api.seriesList().catch(() => [])
      const hit = list.find((item: any) => item.id === seriesId)
      const ids = new Set<number>([firstId, secondId, ...(hit ? hit.episodes.map((episode: any) => Number(episode.projectId)) : [])])
      for (const id of ids) await api.aiDelete(id).catch(() => {})
    }, { seriesId, firstId: first.projectId, secondId: second.projectId })
    await window.evaluate(id => (window as any).api.seriesRemove(id), seriesId).catch(() => {})
  }
})
