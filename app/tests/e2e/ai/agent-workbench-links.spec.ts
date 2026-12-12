import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('@suite-agent-chat @workspace-ui agent-workbench-links：工作台回答内链接打开右侧素材、个体、角色与镜头', async ({ app, window, appErrors }, testInfo) => {
  await openDemoLibrary(app, window)
  let replyContent = ''
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') return res.writeHead(404).end()
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (replyContent) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: replyContent } }] })}\n\n`)
      res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as any).port}`
  let projectId = 0
  let individualId = 0
  try {
    const ids = await window.evaluate(async origin => {
      const api = (window as any).api
      const sources = await api.aiSources()
      const video = sources.find((item: any) => item.kind === 'image')
      const listing = await api.query({ type: '全部', filters: [], sort: 'default', page: 1, pageSize: 50 })
      const asset = listing.items.find((item: any) => item.kind === 'image') || listing.items[0]
      const individual = await api.individualCreate({ name: `工作台链接个体-${Date.now()}`, alias: '', entityType: 'person', description: '链接测试用', traits: [], rights: '' })
      const project = await api.aiCreate({ name: `工作台链接-${Date.now()}`, assetIds: [video.id] })
      const outline = await api.aiOutline(project.project.id)
      const cast = outline?.cast?.[0]
      const shot = outline?.shots?.[0]
      const boot = await api.bootstrap()
      const model = { id: 'workbench-link-mock', name: '工作台链接测试', api: 'openai', baseUrl: origin, model: 'mock', keyCipher: null, contextWindow: 32768, maxOutputTokens: 4096 }
      await api.updateSettings({ agent: { ...boot.settings.agent, models: [...boot.settings.agent.models, model], activeModelId: 'workbench-link-mock', autonomy: 'full' } })
      await api.agentSetKey('workbench-link-mock', 'test-key')
      return { projectId: project.project.id, assetId: asset?.id || 0, individualId: individual?.id || 0, castId: cast?.id || '', castName: cast?.name || '', shotId: shot?.outlineId || 0 }
    }, origin)
    projectId = ids.projectId
    individualId = ids.individualId
    ;replyContent = [
      `[看素材](asset:${ids.assetId})`,
      `[看个体](individual:${ids.individualId})`,
      ids.castId ? `[看角色](cast:${ids.castId})` : '',
      ids.shotId ? `[看镜头](shot:${ids.shotId})` : ''
    ].filter(Boolean).join('\n\n')
    expect(ids.assetId).toBeGreaterThan(0)
    expect(ids.castId).toBeTruthy()
    expect(ids.shotId).toBeGreaterThan(0)

    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await expect(window.locator('.ai-workspace')).toBeVisible({ timeout: 15000 })
    await window.locator('.ai-ow-agent .agent-editor').fill('工作台链接测试')
    await window.locator('.ai-ow-agent .agent-send').click()
    const assetLink = window.locator('.ai-ow-agent .agent-markdown a[data-ref-kind="asset"]').last()
    const individualLink = window.locator('.ai-ow-agent .agent-markdown a[data-ref-kind="individual"]').last()
    const castLink = window.locator('.ai-ow-agent .agent-markdown a[data-ref-kind="cast"]').last()
    const shotLink = window.locator('.ai-ow-agent .agent-markdown a[data-ref-kind="shot"]').last()
    await expect(assetLink).toBeVisible({ timeout: 15000 })

    await assetLink.click()
    await expect(window.locator('.ow-side-tabs button.on', { hasText: '素材' })).toBeVisible()
    await expect(window.locator('.ai-ow-sidepane .agent-asset-detail')).toBeVisible({ timeout: 10000 })
    await expect(window.locator('.md-media-dialog:visible')).toHaveCount(0)
    const assetBox = await window.locator('.ai-ow-sidepane').boundingBox()
    if (assetBox) await window.screenshot({ path: testInfo.outputPath('asset-detail.png'), clip: assetBox })

    await individualLink.click()
    await expect(window.locator('.ow-side-tabs button.on', { hasText: '个体' })).toBeVisible()
    await expect(window.locator('.ai-ow-sidepane .ind-detail')).toBeVisible({ timeout: 10000 })
    const individualBox = await window.locator('.ai-ow-sidepane').boundingBox()
    if (individualBox) await window.screenshot({ path: testInfo.outputPath('individual-detail.png'), clip: individualBox })

    await castLink.click()
    await expect(window.locator('.ow-side-tabs button.on', { hasText: '详情' })).toBeVisible()
    await expect(window.locator('.ai-ow-sidepane .ow-cast-detail-head')).toContainText(ids.castName)

    await shotLink.click()
    await expect(window.locator('.ai-ow-sidepane .ow-shotbar-title')).toBeVisible()
    await expect(window.locator('.ai-ow-rail .ai-ow-shot.on')).toBeVisible()
    expect(appErrors).toEqual([])
  } finally {
    replyContent = ''
    if (projectId) await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
    if (individualId) await window.evaluate(id => (window as any).api.individualDelete(id), individualId).catch(() => {})
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})