import { test, expect } from '@playwright/test'
import { clearFinishedTasks, enqueueTask, getTasks } from '../../src/main/tasks'

test('tasks：清空已完成不触碰排队与执行中的任务', async () => {
  await enqueueTask({
    kind: 'self-check',
    label: '已完成',
    priority: 'interactive',
    resource: 'comfy',
    modelKey: 'comfy:probe',
    run: async () => undefined
  })
  expect(getTasks().find(item => item.label === '已完成')?.status).toBe('done')

  let releaseRunning: (() => void) | null = null
  const running = enqueueTask({
    kind: 'self-check',
    label: '执行中',
    priority: 'interactive',
    resource: 'comfy',
    modelKey: 'comfy:probe',
    run: () => new Promise<void>(resolve => { releaseRunning = resolve })
  })
  running.catch(() => {})
  const queued = enqueueTask({
    kind: 'self-check',
    label: '排队中',
    priority: 'background',
    resource: 'llm',
    modelKey: 'llm:probe',
    run: async () => undefined
  })
  queued.catch(() => {})

  await expect.poll(() => getTasks().find(item => item.label === '执行中')?.status).toBe('running')
  expect(getTasks().find(item => item.label === '排队中')?.status).toBe('queued')

  clearFinishedTasks()

  expect(getTasks().map(item => item.label)).toEqual(['执行中', '排队中'])
  expect(getTasks().find(item => item.label === '执行中')?.status).toBe('running')
  expect(getTasks().find(item => item.label === '排队中')?.status).toBe('queued')

  releaseRunning?.()
  await running
  await queued
  expect(getTasks().map(item => item.status)).toEqual(['done', 'done'])
})
