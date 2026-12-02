import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, stubOpenDialog } from '../../support/demo'
import { detail, firstAsset } from '../../support/library'
import { DEMO_ROOT } from '../../support/paths'
import { MODEL_ENABLED } from '../../support/env'

test('@model 多生成任务排队执行且不互相打断', async ({ app, window }, testInfo) => {
  test.setTimeout(600_000)
  test.skip(!MODEL_ENABLED, '设置 E2E_MODEL=1 后运行')
  await openDemoLibrary(app, window)
  const image = await firstAsset(window, 'image', asset => asset.name.includes('pic01'))
  const imageRecord = await detail(window, image.id)
  const ref = testInfo.outputPath('queue-ref.png')
  fs.writeFileSync(ref, Buffer.concat([fs.readFileSync(path.join(DEMO_ROOT, '梗素材库', imageRecord.relPath)), Buffer.from('queue-test')]))
  const created: any[] = []
  try {
    for (const name of ['排队生成-A', '排队生成-B']) {
      const record = await window.evaluate(n => window.api.individualCreate({
        name: n, alias: '', entityType: 'person', description: '排队生成测试', traits: []
      }), name)
      await stubOpenDialog(app, ref)
      await window.evaluate(id => window.api.individualImportRefs(id), record.id)
      created.push(record)
    }
    const run = (id: number) => window.evaluate(individualId => window.api.generationRun({
      individualId, slots: ['front'], extraPrompt: '', seed: 20261203, width: 256, height: 256
    }), id)
    const first = run(created[0].id)
    const second = run(created[1].id)
    await expect.poll(async () => {
      const tasks = await window.evaluate(() => window.api.tasksList())
      return tasks.filter((task: any) => task.kind === 'generation' && (task.status === 'queued' || task.status === 'running')).length
    }, { timeout: 30_000 }).toBe(2)
    const queuedSnapshot = await window.evaluate(() => window.api.tasksList())
    const generationTasks = (queuedSnapshot as any[]).filter(task => task.kind === 'generation')
    expect(generationTasks.some(task => task.status === 'running')).toBe(true)
    expect(generationTasks.some(task => task.status === 'queued')).toBe(true)

    const [a, b] = await Promise.all([first, second])
    expect(a?.assigned?.length).toBe(1)
    expect(b?.assigned?.length).toBe(1)
    const finished = await window.evaluate(() => window.api.tasksList())
    expect((finished as any[]).filter(task => task.kind === 'generation' && task.status === 'done').length).toBeGreaterThanOrEqual(2)
  } finally {
    for (const record of created) await window.evaluate(id => window.api.individualDelete(id), record.id).catch(() => {})
  }
})