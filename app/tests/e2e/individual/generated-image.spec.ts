import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='

test('@suite-individual generated-individual：AI 生成图需用户选择个体与视图槽', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  const record = await window.evaluate(() => (window as any).api.individualCreate({
    name: `AI 视图测试-${Date.now()}`, alias: '', entityType: 'person', description: 'AI 视图测试', traits: []
  }))
  const image = `data:image/png;base64,${PNG_B64}`
  try {
    const saved = await window.evaluate(({ id, image }) => (window as any).api.individualSaveGeneratedView({
      image, individualId: id, slot: 'head', replace: true
    }), { id: record.id, image })
    const head = saved.views.find((view: any) => view.kind === 'head')
    expect(head).toBeTruthy()
    expect(head.source).toBe('generated')

    const withRef = await window.evaluate(({ id, image }) => (window as any).api.individualSaveGeneratedRef({ image, individualId: id }), { id: record.id, image })
    expect(withRef.count).toBe(1)
    expect(withRef.record.refs.length).toBeGreaterThan(0)
  } finally {
    await window.evaluate(id => (window as any).api.individualDelete(id), record.id).catch(() => {})
  }
  expect(appErrors).toEqual([])
})