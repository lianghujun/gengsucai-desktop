import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test.use({ agentFake: true })

async function ensureAgentPanel(window: any) {
  if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
  await window.waitForSelector('.right-dock', { timeout: 5000 })
  if (await window.locator('.dock-rail').count()) await window.locator('.dock-rail-btn[title="AI 对话"]').click()
  await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
}

async function enableFakeAgent(window: any): Promise<void> {
  await window.evaluate(async () => {
    const boot = await (window as any).api.bootstrap()
    await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, activeModelId: 'fake-model', autonomy: 'full' } })
  })
}

async function openAgent(app: any, window: any) {
  await openDemoLibrary(app, window)
  await ensureAgentPanel(window)
  await enableFakeAgent(window)
}

async function setGoalTurns(window: any, label: string): Promise<void> {
  await window.locator('.module', { hasText: '素材库' }).click()
  await window.waitForTimeout(300)
  await window.locator('.rail-user .gear').click()
  await window.locator('.set-item', { hasText: 'AI 助手' }).click()
  const row = window.locator('.set-row', { hasText: '目标默认轮次' })
  await expect(row).toBeVisible()
  await row.locator('.ui-select-trigger').click()
  await window.locator('.ui-select-item', { hasText: label }).click()
  await expect.poll(() => window.evaluate(async () => {
    const boot = await (window as any).api.bootstrap()
    return boot.settings.agent.goalTurns
  })).toBe(50)
  await window.locator('.module', { hasText: '素材库' }).click()
}

test('@suite-agent-chat @agent-core agent-goal-question-ui：附件、插话队列与提问面板可同时存在', async ({ app, window, appErrors }) => {
  await openAgent(app, window)
  await window.locator('.agent-editor').fill('提问测试')
  await window.locator('.agent-editor').press('Enter')
  await expect(window.locator('.agent-question')).toBeVisible()
  await expect(window.locator('.agent-question-option')).toHaveCount(2)

  await window.locator('.agent-editor').fill('提问时的排队插话')
  await window.locator('.agent-editor').press('Enter')
  await expect(window.locator('.agent-queue-row')).toHaveCount(1)
  await expect(window.locator('.agent-question')).toBeVisible()

  await window.locator('input[type="file"]').first().setInputFiles({
    name: 'pending-note.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('未发送的附件内容')
  })
  await expect(window.locator('.agent-draft-float')).toBeVisible()
  await expect(window.locator('.agent-question')).toBeVisible()
  await expect(window.locator('.agent-queue-row')).toHaveCount(1)

  const composerBox = await window.locator('.agent-composer').boundingBox()
  const chatBox = await window.locator('.agent-chat').boundingBox()
  expect(composerBox).toBeTruthy()
  expect(chatBox).toBeTruthy()
  expect(composerBox!.y).toBeGreaterThanOrEqual(chatBox!.y)
  await expect.poll(() => window.locator('.agent-chat').evaluate(el => Number.parseFloat(getComputedStyle(el).paddingBottom)), { timeout: 5000 })
    .toBeGreaterThanOrEqual(composerBox!.height - 4)

  await window.locator('.agent-question-option').first().click()
  await window.locator('.agent-question').locator('button', { hasText: '提交回答' }).click()
  await expect(window.locator('.agent-question')).toHaveCount(0)
  await expect.poll(async () => {
    const active = await window.evaluate(() => (window as any).api.agentActive())
    return active.length
  }, { timeout: 10000 }).toBe(0)
  await expect(window.locator('.agent-queue-row')).toHaveCount(0)
  await expect(window.locator('.agent-draft-float')).toBeVisible()
  const history = await window.evaluate(() => (window as any).api.agentHistory(0))
  expect(history.messages.some((message: any) => message.role === 'user' && message.content.includes('提问时的排队插话'))).toBe(true)
  expect(history.messages.some((message: any) => message.role === 'assistant' && message.content.includes('收到你的选择'))).toBe(true)
  expect(appErrors).toEqual([])
})

test('@suite-agent-chat @agent-core agent-goal-question-ui：斜杠选择目标模式不写入正文，发送后按设置轮次启动', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  await setGoalTurns(window, '50 轮')
  await enableFakeAgent(window)
  const sources = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 }))
  const image = sources.items.find((item: any) => item.kind === 'image')
  const project = await window.evaluate(({ id, name }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { id: image.id, name: `目标-${Date.now()}` })
  const projectId = project.project.id
  try {
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(400)
    await window.locator('.agent-editor').waitFor()
    await window.locator('.agent-editor').press('/')
    await window.locator('.agent-palette-row', { hasText: '计划模式' }).click()
    const planTag = window.locator('.agent-goal-tag.plan')
    await expect(planTag).toBeVisible()
    await expect(planTag).toHaveText('计划')
    expect(await window.locator('.agent-editor').innerText()).not.toContain('计划模式')
    await planTag.hover()
    await planTag.locator('.agent-goal-remove').click()
    await expect(planTag).toHaveCount(0)

    await window.locator('.agent-editor').press('/')
    await window.locator('.agent-palette-row', { hasText: '目标模式' }).click()
    const tag = window.locator('.agent-goal-tag')
    await expect(tag).toBeVisible()
    await expect(tag).toHaveText('目标')
    expect(await window.locator('.agent-editor').innerText()).not.toContain('/目标')

    await tag.hover()
    await expect.poll(() => tag.locator('.agent-goal-remove').evaluate(el => getComputedStyle(el).opacity)).toBe('1')
    await tag.locator('.agent-goal-remove').click()
    await expect(tag).toHaveCount(0)

    await window.locator('.agent-editor').press('/')
    await window.locator('.agent-palette-row', { hasText: '目标模式' }).click()
    await expect(tag).toHaveText('目标')
    await window.locator('.agent-editor').fill('慢测试：目标暂停与续跑')
    await window.locator('.agent-editor').press('Enter')
    await expect(tag).toBeVisible()
    await expect(tag).toHaveText('目标')
    await expect(window.locator('.agent-msg.user').last()).toContainText('慢测试：目标暂停与续跑')
    const started = await window.evaluate(id => (window as any).api.agentHistory(id), projectId)
    expect(started.goal?.objective).toBe('慢测试：目标暂停与续跑')
    expect(started.goal?.maxTurns).toBe(50)

    await tag.locator('.agent-goal-main').click()
    await expect(tag).toHaveClass(/paused/)
    await expect(window.locator('.agent-msg.user')).toHaveCount(1)
    await expect(window.locator('.agent-msg.user').last()).toContainText('慢测试：目标暂停与续跑')
    await expect.poll(async () => {
      const history = await window.evaluate(id => (window as any).api.agentHistory(id), projectId)
      return history.contextUsage.usedTokens
    }).toBeGreaterThan(0)
    await tag.locator('.agent-goal-main').click()
    await expect(tag).not.toHaveClass(/paused/)
    await tag.hover()
    await tag.locator('.agent-goal-remove').click()
    await expect(tag).toHaveCount(0)
    const history = await window.evaluate(id => (window as any).api.agentHistory(id), projectId)
    expect(history.goal?.status).toBe('cancelled')
    expect(appErrors).toEqual([])
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
    await window.evaluate(async () => {
      const boot = await (window as any).api.bootstrap()
      await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, goalTurns: 20 } })
    }).catch(() => {})
  }
})
