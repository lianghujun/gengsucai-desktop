process.env.GENGSHIPIN_AGENT_FAKE = '1'

import { test, expect } from '../../fixtures/electron'

import { openDemoLibrary } from '../../support/demo'
import { firstImageSource } from '../../support/project'

test.use({ agentFake: true })

test('@suite-agent-context @agent-core agent-fake-check：工具循环、事件历史与会话持久化', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 }))
  const image = sources.items.find((item: any) => item.kind === 'image')
  expect(image).toBeTruthy()
  const project = await window.evaluate(id => (window as any).api.aiCreate({ name: `Agent 测试-${Date.now()}`, assetIds: [id] }), image.id)
  const projectId = project.project.id
  try {
    await window.evaluate(() => (window as any).api.updateSettings({ agent: { activeModelId: 'fake-model' } }))
    const history = await window.evaluate(id => (window as any).api.agentSend(id, { content: '读取项目结构' }), projectId)
    expect(history.messages.length).toBe(2)
    expect(history.messages[0].role).toBe('user')
    expect(history.messages[1].role).toBe('assistant')
    expect(history.messages[1].toolCalls[0].name).toBe('project_get')
    expect(history.messages[1].content).toContain('已读取项目')
    const again = await window.evaluate(id => (window as any).api.agentHistory(id), projectId)
    expect(again.messages.length).toBe(2)
    expect(again.turns[0].status).toBe('done')
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId)
  }
})

test('@suite-agent-chat @agent-core agent-panel-check：右侧助手可发送消息并展示工具动作', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  await window.locator('.module', { hasText: 'AI 工作台' }).click()
  await window.waitForTimeout(500)
  const name = `Agent 面板-${Date.now()}`
  await window.locator('.ai-empty-list .btn.primary').click()
  await window.locator('.ai-field input').fill(name)
  const { index } = await firstImageSource(window)
  await window.locator('.ai-source-row').nth(index).click()
  await window.locator('.ai-modal-foot .btn.primary').click()
  await window.locator('.ai-workspace').waitFor()
  let projectId = 0
  try {
    const projects = await window.evaluate(() => (window as any).api.aiProjects())
    projectId = projects.find((project: any) => project.name === name).id
    await window.locator('.agent-panel').waitFor()
    await window.evaluate(() => (window as any).api.updateSettings({ agent: { activeModelId: 'fake-model' } }))
    await window.locator('.agent-editor').click()
    await window.locator('.agent-editor').press('/')
    await window.locator('.agent-palette').waitFor()
    await window.locator('.agent-palette-tabs button', { hasText: '技能' }).click()
    await window.waitForTimeout(200)
    await expect(window.locator('.agent-palette-row').first()).toBeVisible()
    await window.locator('.agent-palette-search input').press('ArrowDown')
    await expect(window.locator('.agent-palette-row.on')).toHaveCount(1)
    await window.locator('.agent-palette-search input').press('Enter')
    await expect(window.locator('.agent-ref-chip')).toHaveCount(1)
    await window.locator('.agent-editor').fill('读取项目结构')
    await window.locator('.agent-send').click()
    await window.waitForTimeout(2500)
    await window.screenshot({ path: testInfo.outputPath('agent-panel-chat.png') })
    await expect(window.locator('.agent-tool-row', { hasText: '读取项目' })).toHaveCount(1)
    expect(await window.locator('.agent-tool-row').count()).toBeGreaterThan(0)
    expect(await window.locator('.agent-process').innerText()).not.toContain('{')
    await window.locator('.agent-process-copy').click()
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain('读取项目')
    await expect(window.locator('.agent-preview')).toHaveCount(0)
    const assistant = window.locator('.agent-msg.assistant').last()
    const meta = assistant.locator('.agent-meta')
    const metaBox = await meta.boundingBox()
    expect(metaBox).toBeTruthy()
    await window.mouse.move(metaBox!.x + metaBox!.width / 2, metaBox!.y + metaBox!.height / 2)
    await window.waitForTimeout(200)
    expect(await meta.evaluate(el => getComputedStyle(el).opacity)).toBe('1')
    await meta.locator('.copy').click()
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain('已读取项目')
    await expect(window.locator('.agent-bubble').last()).toContainText('已读取项目')
    const column = window.locator('.agent-column')
    const beforeBox = await column.boundingBox()
    const resizer = window.locator('.agent-col-resizer.right')
    const resizerBox = await resizer.boundingBox()
    expect(beforeBox).toBeTruthy()
    expect(resizerBox).toBeTruthy()
    await window.mouse.move(resizerBox!.x + resizerBox!.width / 2, resizerBox!.y + resizerBox!.height / 2)
    await window.mouse.down()
    await window.mouse.move(resizerBox!.x + resizerBox!.width / 2 + 60, resizerBox!.y + resizerBox!.height / 2)
    await window.mouse.up()
    await window.waitForTimeout(200)
    const afterBox = await column.boundingBox()
    expect(afterBox!.width).toBeGreaterThan(beforeBox!.width)
    await resizer.dblclick()
    await window.waitForTimeout(200)
    const resetBox = await column.boundingBox()
    expect(Math.abs(resetBox!.width - beforeBox!.width)).toBeLessThan(2)
  } finally {
    if (projectId) await window.evaluate(id => (window as any).api.aiDelete(id), projectId)
  }
})

test('@suite-agent-tools @agent-core agent-undo-check：写操作快照与撤销恢复', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 }))
  const image = sources.items.find((item: any) => item.kind === 'image')
  const project = await window.evaluate(id => (window as any).api.aiCreate({ name: `Agent 撤销-${Date.now()}`, assetIds: [id] }), image.id)
  const projectId = project.project.id
  try {
    await window.evaluate(() => (window as any).api.updateSettings({ agent: { activeModelId: 'fake-model' } }))
    const outline = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    const shot = outline.shots.find((item: any) => item.sourceAssetId != null)
    const before = shot.positivePrompt
    const history = await window.evaluate(id => (window as any).api.agentSend(id, { content: '改剧本' }), projectId)
    expect(history.messages[1].undoAvailable).toBe(true)
    const changed = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(changed.shots.find((item: any) => item.outlineId === shot.outlineId).positivePrompt).toContain('Agent 撤销测试')
    const undone = await window.evaluate(({ id, turnId }) => (window as any).api.agentUndo(id, turnId), { id: projectId, turnId: history.messages[1].turnId })
    expect(undone.messages[1].undoAvailable).toBe(false)
    const restored = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(restored.shots.find((item: any) => item.outlineId === shot.outlineId).positivePrompt).toBe(before)
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId)
  }
})

test('@suite-agent-context @agent-core agent-context-check：长对话压缩为滚动摘要', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 }))
  const image = sources.items.find((item: any) => item.kind === 'image')
  const project = await window.evaluate(id => (window as any).api.aiCreate({ name: `Agent 压缩-${Date.now()}`, assetIds: [id] }), image.id)
  const projectId = project.project.id
  try {
    await window.evaluate(id => (window as any).api.updateSettings({ agent: { activeModelId: 'fake-model', models: [{ id: 'fake-model', name: '测试模型', api: 'openai', contextWindow: 2048, maxOutputTokens: 4096 }] } }), projectId)
    for (let i = 0; i < 9; i += 1) {
      await window.evaluate(({ id, i }) => (window as any).api.agentSend(id, { content: `第 ${i} 轮：` + '记录当前准备状态。'.repeat(60) }), { id: projectId, i })
    }
    const history = await window.evaluate(id => (window as any).api.agentHistory(id), projectId)
    expect(history.messages.length).toBeGreaterThan(10)
    expect(history.summary).toBeTruthy()
    expect(String(history.summary).length).toBeGreaterThan(10)
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId)
  }
})

test('@suite-agent-tools @agent-core agent-heavy-check：计划镜头生成全部入队', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  await window.evaluate(async () => {
    const boot = await (window as any).api.bootstrap()
    await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, activeModelId: 'fake-model' } })
  })
  const sources = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 }))
  const image = sources.items.find((item: any) => item.kind === 'image')
  const project = await window.evaluate(id => (window as any).api.aiCreate({ name: `Agent 限量-${Date.now()}`, assetIds: [id] }), image.id)
  const projectId = project.project.id
  try {
    const outline = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    const scene = outline.nodes.find((node: any) => node.kind === 'scene')
    await window.evaluate(({ id, parentId }) => (window as any).api.aiOutlineApply(id, {
      nodes: [
        { parentId, kind: 'shot', sort: 10, title: '计划A', sourceKind: 'planned' },
        { parentId, kind: 'shot', sort: 11, title: '计划B', sourceKind: 'planned' }
      ]
    }), { id: projectId, parentId: scene.id })

    const limited = await window.evaluate(id => (window as any).api.agentSend(id, { content: '分析全部素材' }), projectId)
    const limitedCall = limited.messages[limited.messages.length - 1].toolCalls.find((call: any) => call.name === 'analyze_elements')
    expect(limitedCall.error).toBeUndefined()
    expect(limitedCall.summary).toContain('1 个')

    const ok = await window.evaluate(id => (window as any).api.agentSend(id, { content: '分析第一个素材' }), projectId)
    const okCall = ok.messages[ok.messages.length - 1].toolCalls.find((call: any) => call.name === 'analyze_elements')
    expect(okCall.error).toBeUndefined()
    expect(okCall.summary).toContain('1 个')
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId)
  }
})

test('@suite-agent-context @agent-core agent-session-check：多会话隔离与新建会话', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 }))
  const image = sources.items.find((item: any) => item.kind === 'image')
  const project = await window.evaluate(id => (window as any).api.aiCreate({ name: `Agent 会话-${Date.now()}`, assetIds: [id] }), image.id)
  const projectId = project.project.id
  try {
    const first = await window.evaluate(id => (window as any).api.agentSend(id, { content: '读取项目结构' }), projectId)
    expect(first.messages.length).toBe(2)
    const firstSession = first.sessionId
    const created = await window.evaluate(id => (window as any).api.agentNewSession(id), projectId)
    expect(created.sessionId).not.toBe(firstSession)
    expect(created.messages.length).toBe(0)
    const second = await window.evaluate(({ id, sessionId }) => (window as any).api.agentSend(id, { content: '读取项目结构', sessionId }), { id: projectId, sessionId: created.sessionId })
    expect(second.messages.length).toBe(2)
    const oldHistory = await window.evaluate(({ id, sessionId }) => (window as any).api.agentHistory(id, sessionId), { id: projectId, sessionId: firstSession })
    expect(oldHistory.messages.length).toBe(2)
    expect(oldHistory.sessionId).toBe(firstSession)

    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(500)
    await window.locator('.agent-sessionbar').waitFor()
    await window.locator('.agent-session-new').click()
    await window.waitForTimeout(300)
    expect(await window.locator('.agent-bubble').count()).toBe(0)
    await window.locator('.agent-session-tab', { hasText: '读取项目结构' }).first().click()
    await window.waitForTimeout(300)
    expect(await window.locator('.agent-bubble').count()).toBeGreaterThan(0)
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId)
  }
})

test('@suite-agent-chat @agent-core agent-stop-check：发送图标与中断本轮', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 }))
  const image = sources.items.find((item: any) => item.kind === 'image')
  const project = await window.evaluate(id => (window as any).api.aiCreate({ name: `Agent 停止-${Date.now()}`, assetIds: [id] }), image.id)
  const projectId = project.project.id
  try {
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(500)
    await window.locator('.agent-editor').fill('慢测试：等待并取消')
    await window.locator('.agent-send').click()
    await window.waitForTimeout(500)
    expect(await window.locator('.agent-send.stop').count()).toBe(1)
    await window.locator('.agent-send.stop').click()
    await window.waitForTimeout(600)
    expect(await window.locator('.agent-send.stop').count()).toBe(0)
    expect(await window.locator('.agent-busy').count()).toBe(0)
    await expect(window.locator('.agent-inline-error')).toHaveCount(0)
    await expect(window.locator('.agent-msg.assistant .agent-process')).toHaveCount(1)
    await expect(window.locator('.agent-msg.assistant .agent-process-copy')).toBeVisible()
    await expect(window.locator('.agent-interrupted')).toContainText('已中断')
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId)
  }
})

test('@suite-agent-chat @agent-core agent-compress-ui-check：上下文进度条与手动压缩', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 }))
  const image = sources.items.find((item: any) => item.kind === 'image')
  const project = await window.evaluate(id => (window as any).api.aiCreate({ name: `Agent 压缩UI-${Date.now()}`, assetIds: [id] }), image.id)
  const projectId = project.project.id
  try {
    await window.evaluate(id => (window as any).api.updateSettings({ agent: { activeModelId: 'fake-model', models: [{ id: 'fake-model', name: '测试模型', api: 'openai', contextWindow: 2048, maxOutputTokens: 4096 }] } }), projectId)
    for (let i = 0; i < 4; i += 1) {
      await window.evaluate(({ id, i }) => (window as any).api.agentSend(id, { content: `第${i}轮：` + '测试内容。'.repeat(150) }), { id: projectId, i })
    }
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(500)
    await window.locator('.agent-context-trigger').waitFor()
    expect(await window.locator('.agent-context-trigger').textContent()).toContain('%')
    await window.locator('.agent-context-trigger').click()
    await window.locator('.agent-context-pop').waitFor()
    await window.screenshot({ path: testInfo.outputPath('agent-context-pop.png') })
    await window.locator('.agent-compress').click()
    await window.waitForTimeout(600)
    expect(await window.locator('.agent-compaction.done').count()).toBeGreaterThan(0)
    expect(await window.locator('.agent-minimap').count()).toBe(1)
    expect(await window.locator('.agent-minimap-tick').count()).toBeGreaterThan(0)
    const history = await window.evaluate(id => (window as any).api.agentHistory(id), projectId)
    expect(history.compactions.length).toBeGreaterThan(0)
    await window.waitForTimeout(2600)
    await window.screenshot({ path: testInfo.outputPath('agent-context.png') })
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId)
  }
})

test('@suite-agent-chat @agent-core agent-markdown-check：Markdown、代码块与本地素材引用右侧详情', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForSelector('.right-dock', { timeout: 5000 })
  if (await window.locator('.dock-rail').count()) {
    await window.locator('.dock-rail-btn[title="AI 对话"]').click()
  }
  await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
  await window.evaluate(async () => {
    const boot = await (window as any).api.bootstrap()
    await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, activeModelId: 'fake-model', autonomy: 'full' } })
  })
  await window.locator('.agent-editor').fill('渲染测试')
  await window.locator('.agent-send').click()
  await window.waitForTimeout(2000)
  await expect(window.locator('.agent-markdown h2')).toContainText('渲染测试')
  await expect(window.locator('.agent-markdown table')).toHaveCount(1)
  await expect(window.locator('.agent-markdown .md-code')).toHaveCount(1)
  await expect(window.locator('.md-ref-link')).toHaveCount(2)
  expect(await window.locator('.md-ref-card').count()).toBeGreaterThan(0)
  await window.locator('.md-ref-card').first().click()
  await expect(window.locator('.dock-tabs button.on', { hasText: '详情' })).toBeVisible()
  await expect(window.locator('.right-dock .detail')).toBeVisible()
  await expect(window.locator('.md-media-dialog')).toHaveCount(0)
  await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
  const layout = await window.evaluate(() => {
    const markdowns = document.querySelectorAll('.agent-markdown')
    const bubble = markdowns[markdowns.length - 1]?.closest('.agent-bubble') as HTMLElement | null
    const paragraph = bubble?.querySelector('.agent-markdown p') as HTMLElement | null
    const userBubble = document.querySelector('.agent-msg.user .agent-bubble') as HTMLElement | null
    return {
      whiteSpace: bubble ? getComputedStyle(bubble).whiteSpace : '',
      paragraphMargin: paragraph ? getComputedStyle(paragraph).marginBottom : '',
      listItems: bubble?.querySelectorAll('.agent-markdown li').length || 0,
      userWhiteSpace: userBubble ? getComputedStyle(userBubble).whiteSpace : ''
    }
  })
  expect(layout.whiteSpace).toBe('normal')
  expect(layout.paragraphMargin).toBe('6px')
  expect(layout.listItems).toBe(2)
  expect(layout.userWhiteSpace).toBe('pre-wrap')
  await window.screenshot({ path: testInfo.outputPath('agent-markdown.png') })
})

test('@suite-agent-chat @agent-core agent-flow-check：过程流分组、逐行展开与整体收起', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForSelector('.right-dock', { timeout: 5000 })
  if (await window.locator('.dock-rail').count()) await window.locator('.dock-rail-btn[title="AI 对话"]').click()
  await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
  await window.evaluate(async () => {
    const boot = await (window as any).api.bootstrap()
    await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, activeModelId: 'fake-model', autonomy: 'full' } })
  })
  await window.locator('.agent-editor').fill('过程流测试')
  await window.locator('.agent-send').click()
  await expect(window.locator('.agent-markdown h2').last()).toContainText('检查结果', { timeout: 40000 })
  const lastAssistant = window.locator('.agent-msg.assistant').last()
  await expect(lastAssistant.locator('.agent-narration')).toHaveCount(2)
  await expect(lastAssistant.locator('.agent-narration').first()).toContainText('先核对素材库与可用能力')
  await expect(lastAssistant.locator('.agent-process')).toHaveCount(2)
  const processHead = lastAssistant.locator('.agent-process-head').first()
  await expect(processHead).toContainText('工具 2 次')
  await expect(processHead).toContainText('步')
  expect(await lastAssistant.locator('.agent-process-body').first().evaluate(node => getComputedStyle(node).maxHeight)).toBe('272px')
  await expect(window.locator('.agent-tool-row')).toHaveCount(3)
  await expect(window.locator('.agent-tool-cmd').first()).toContainText('抓取')
  await window.locator('.agent-thought').first().click()
  await expect(window.locator('.agent-thought-full').first()).toBeVisible()
  await expect(window.locator('.agent-thought-full').first()).toContainText('先看素材库里有什么')
  const head = lastAssistant.locator('.agent-process-head').last()
  await expect(head).toContainText('工具 1 次')
  await head.click()
  await expect(lastAssistant.locator('.agent-process-body').last()).toBeHidden()
  await head.click()
  await expect(lastAssistant.locator('.agent-process-body').last()).toBeVisible()
  await window.waitForTimeout(400)
  await window.screenshot({ path: testInfo.outputPath('agent-flow.png') })

  const longPrompt = '请把素材库里所有图片的标签、摘要与参考图逐条核对一遍，并说明哪些图片还没完成分析、哪些个体缺少参考图、哪些镜头还缺首帧。'.repeat(5)
  await window.locator('.agent-editor').fill(longPrompt)
  await window.locator('.agent-send').click()
  await expect(window.locator('.agent-msg.user .agent-bubble.clamped')).toHaveCount(1, { timeout: 20000 })
  const clampStyle = await window.locator('.agent-msg.user .agent-bubble.clamped').last().evaluate(node => getComputedStyle(node).maxHeight)
  expect(clampStyle).toBe('132px')
  await expect(window.locator('.agent-user-more')).toHaveCount(0)
  await window.screenshot({ path: testInfo.outputPath('agent-clamp.png') })
  await window.locator('.agent-msg.user .agent-bubble.clamped').last().click()
  await expect(window.locator('.agent-read-dialog')).toContainText('参考图')
  await window.screenshot({ path: testInfo.outputPath('agent-read.png') })
  await window.keyboard.press('Escape')
  await expect(window.locator('.agent-read-dialog')).toHaveCount(0)
})

test('@suite-agent-tools @agent-core agent-skill-script-check：加载技能并运行受控脚本', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForSelector('.right-dock', { timeout: 5000 })
  if (await window.locator('.dock-rail').count()) await window.locator('.dock-rail-btn[title="AI 对话"]').click()
  await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
  await window.evaluate(async () => {
    const boot = await (window as any).api.bootstrap()
    await (window as any).api.updateSettings({ agent: { ...boot.settings.agent, activeModelId: 'fake-model', autonomy: 'full' } })
  })
  const skillId = await window.evaluate(async () => {
    const list = await (window as any).api.capabilitiesList()
    const skill = list.skills.find((item: any) => item.name === '分镜工坊')
    await (window as any).api.capabilitiesUpdateSkill(skill.id, { enabled: true })
    await (window as any).api.capabilitiesLoadSkill(skill.id)
    return skill.id
  })
  expect(skillId).toBeTruthy()
  await window.locator('.agent-editor').fill('技能脚本测试')
  await window.locator('.agent-send').click()
  await window.waitForTimeout(3000)
  await expect(window.locator('.agent-tool-row', { hasText: '运行技能脚本' })).toHaveCount(1)
  await expect(window.locator('.agent-tool-row', { hasText: '已运行技能脚本' })).toHaveCount(1)
  await window.screenshot({ path: testInfo.outputPath('agent-skill-script.png') })
})

test('@suite-agent-tools @agent-core agent-approval-ui-check：审批卡在消息流内出现并可允许', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForSelector('.right-dock', { timeout: 5000 })
  if (await window.locator('.dock-rail').count()) await window.locator('.dock-rail-btn[title="AI 对话"]').click()
  await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('agent:event', {
      projectId: 0, turnId: 't-ui', sessionId: 's-ui', type: 'approval',
      call: { id: 'call-ui', name: 'outline_apply', arguments: { nodes: [] } }
    })
  })
  await expect(window.locator('.agent-approval')).toHaveCount(1)
  await expect(window.locator('.agent-approval')).toContainText('更新大纲')
  await window.getByRole('button', { name: '允许本次' }).click()
  await expect(window.locator('.agent-approval')).toHaveCount(0)
})

test('@suite-agent-context @agent-core agent-session-model-check：模型选择按项目共享', async ({ app, window }) => {
  await openDemoLibrary(app, window)
  const imageId = await window.evaluate(async () => {
    const sources = await (window as any).api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 })
    return sources.items.find((item: any) => item.kind === 'image')?.id
  })
  const result = await window.evaluate(async assetId => {
    await (window as any).api.updateSettings({ agent: { activeModelId: 'fake-model', models: [
      { id: 'fake-model', name: '测试模型', api: 'openai' },
      { id: 'remote-test', name: '远程模型', api: 'openai' }
    ] } })
    const created = await (window as any).api.aiCreate({ name: `项目配置-${Date.now()}`, assetIds: [assetId] })
    const projectId = created.project.id
    try {
      const first = await (window as any).api.agentNewSession(projectId)
      const second = await (window as any).api.agentNewSession(projectId)
      await (window as any).api.projectConfigUpdate(projectId, { chatModelId: 'remote-test' })
      const config = await (window as any).api.projectConfigGet(projectId)
      const firstAgain = await (window as any).api.agentHistory(projectId, first.sessionId)
      const secondAgain = await (window as any).api.agentHistory(projectId, second.sessionId)
      const pick = (history: any) => history.sessions.find((item: any) => item.id === history.sessionId)
      return { configModel: config.chatModelId, first: pick(firstAgain), second: pick(secondAgain) }
    } finally {
      await (window as any).api.aiDelete(projectId)
    }
  }, imageId)
  expect(result.configModel).toBe('remote-test')
  expect(result.first.modelId).toBeUndefined()
  expect(result.second.modelId).toBeUndefined()
})
