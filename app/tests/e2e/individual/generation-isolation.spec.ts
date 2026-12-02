import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('个体解析进度显示在应用底栏，而不是列表上方', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const record = await window.evaluate(() => (window as any).api.individualCreate({
    name: '底栏进度-测试', alias: '', entityType: 'person', description: '', traits: []
  }))
  try {
    await app.evaluate(({ BrowserWindow }, payload) => {
      BrowserWindow.getAllWindows()[0].webContents.send('individuals:analyze-progress', payload)
    }, { id: record.id, name: '底栏进度-测试', stage: 'analyze', done: 1, total: 3, file: 'ref-2.png' })
    await expect(window.locator('.gen-foot-tip')).toContainText('底栏进度-测试 · 解析 2/3')
    await expect(window.locator('.ind-analyzing')).toHaveCount(0)
    await app.evaluate(({ BrowserWindow }, payload) => {
      BrowserWindow.getAllWindows()[0].webContents.send('individuals:analyze-progress', payload)
    }, { id: record.id, name: '底栏进度-测试', stage: 'done', done: 3, total: 3, file: '' })
    await expect(window.locator('.gen-foot-tip')).toHaveCount(0, { timeout: 4000 })
  } finally {
    await window.evaluate(id => (window as any).api.individualDelete(id), record.id).catch(() => {})
  }
})

test('任务队列抽屉显示执行中与排队任务', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const base = { progress: 0, priority: 'interactive', resource: 'comfy', modelKey: 'comfy:qwen', individualId: null, assetId: null, createdAt: Date.now(), startedAt: null, finishedAt: null, error: null, cancellable: true }
  await app.evaluate(({ BrowserWindow }, tasks) => {
    BrowserWindow.getAllWindows()[0].webContents.send('tasks:changed', tasks)
  }, [
    { ...base, id: 9001, kind: 'generation', label: '生成 A', detail: '正面 · 采样 4/8', status: 'running', progress: 50 },
    { ...base, id: 9002, kind: 'individual-import', label: '解析 B', detail: '等待执行', status: 'queued' }
  ])
  await expect(window.locator('.task-count')).toHaveText('2')
  await window.locator('.task-entry').click()
  await expect(window.locator('.task-drawer')).toHaveCount(1)
  await expect(window.locator('.task-card.running')).toContainText('生成 A')
  await expect(window.locator('.task-card.queued')).toContainText('解析 B')
  await expect(window.locator('.task-drawer')).toContainText('排队中')
  await window.locator('.task-head .icon-btn').click()
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('tasks:changed', [])
  })
})

test('生成状态不串到其他个体：取消和进度只属于发起个体', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const a = await window.evaluate(() => (window as any).api.individualCreate({
    name: '进度隔离-A', alias: '', entityType: 'person', description: '', traits: []
  }))
  const b = await window.evaluate(() => (window as any).api.individualCreate({
    name: '进度隔离-B', alias: '', entityType: 'person', description: '', traits: []
  }))
  try {
    await window.reload()
    await window.waitForLoadState('domcontentloaded')
    await window.waitForTimeout(1200)
    await window.click('.module:has-text("个体库")')
    await window.waitForTimeout(500)
    await window.locator('.ind-card', { hasText: '进度隔离-A' }).first().click()
    await app.evaluate(({ BrowserWindow }, payload) => {
      BrowserWindow.getAllWindows()[0].webContents.send('generation:progress', payload)
    }, { stage: 'sampling', individualId: a.id, individualName: '进度隔离-A', total: 1, done: 0, slot: 'front', value: 4, max: 8 })
    await expect(window.locator('.ind-cancel')).toHaveCount(1)
    await expect(window.locator('.gen-foot-tip')).toContainText('进度隔离-A')

    await window.locator('.ind-card', { hasText: '进度隔离-B' }).first().click()
    await window.waitForTimeout(300)
    await expect(window.locator('.ind-cancel')).toHaveCount(0)
    await expect(window.locator('.ind-gen-status')).toHaveCount(0)
    const gen = window.locator('.ind-gen-open')
    await expect(gen).toBeEnabled()
    await expect(window.locator('.ind-card', { hasText: '进度隔离-B' }).first()).toBeVisible()

    await app.evaluate(({ BrowserWindow }, payload) => {
      BrowserWindow.getAllWindows()[0].webContents.send('generation:progress', payload)
    }, { stage: 'done', individualId: a.id, individualName: '进度隔离-A', total: 1, done: 1 })
    await expect(window.locator('.gen-foot-tip')).toHaveCount(0, { timeout: 4000 })
    await expect(gen).toBeEnabled()
  } finally {
    for (const id of [a.id, b.id]) await window.evaluate(individualId => (window as any).api.individualDelete(individualId), id).catch(() => {})
  }
})