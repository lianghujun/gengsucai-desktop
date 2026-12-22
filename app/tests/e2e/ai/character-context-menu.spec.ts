import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('@suite-workspace-outline @workspace-ui character-context-menu：角色右键沉淀为素材并调整人物/道具分类', async ({ app, window, appErrors }, testInfo) => {
  await openDemoLibrary(app, window)
  const sources = await window.evaluate(() => (window as any).api.aiSources())
  const video = sources.find((item: any) => item.kind === 'image')
  const image = sources.find((item: any) => item.kind === 'image')
  const project = await window.evaluate(({ name, id }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { name: `角色菜单-${Date.now()}`, id: video.id })
  const projectId = project.project.id
  const personName = `菜单人物-${Date.now()}`
  const propName = `菜单道具-${Date.now()}`
  try {
    const outline = await window.evaluate(({ id, personName, propName, imageId }) => {
      const api = (window as any).api
      const base = api.aiOutline(id)
      return base.then((data: any) => {
        const scene = data.cast.find((role: any) => role.kind === 'scene')
        const person = api.aiCastAdd(id, { castId: 'ctx-person', name: personName, kind: 'role' })
        const prop = api.aiCastAdd(id, { castId: 'ctx-prop', name: propName, kind: 'prop' })
        const jobs = [person, prop]
        if (imageId && scene?.id) jobs.push(api.aiCastRefAdd(id, scene.id, imageId))
        return Promise.all(jobs).then(() => ({ sceneName: scene?.name || '', sceneId: scene?.id || '' }))
      })
    }, { id: projectId, personName, propName, imageId: image?.id ?? null })
    expect(outline.sceneName).toBeTruthy()
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await expect(window.locator('.ai-workspace')).toBeVisible({ timeout: 15000 })
    await window.locator('.ow-fb-seg-btn', { hasText: '角色' }).click()
    await window.locator('.ow-cast-filter', { hasText: '全部' }).click()

    const personRow = window.locator('.ow-cast-rail-item', { hasText: personName })
    await personRow.click({ button: 'right' })
    await expect(window.locator('.ui-context-menu')).toBeVisible()
    const personMenu = await window.locator('.ui-context-menu .ui-menu-item').allTextContents()
    expect(personMenu.some(text => text.includes('调整为道具'))).toBe(true)
    expect(personMenu.some(text => text.includes('调整为场景'))).toBe(true)
    expect(personMenu.some(text => text.includes('调整为人物'))).toBe(false)
    await window.screenshot({ path: testInfo.outputPath('cast-context-menu.png') })
    await window.locator('.ui-context-menu .ui-menu-item', { hasText: '调整为道具' }).click()
    await window.waitForTimeout(400)
    let bundle = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(bundle.cast.find((role: any) => role.name === personName)?.kind).toBe('prop')
    await window.locator('.ow-cast-filter', { hasText: '道具' }).click()
    await expect(window.locator('.ow-cast-rail-item', { hasText: personName })).toBeVisible()
    await window.locator('.ow-cast-filter', { hasText: '全部' }).click()

    const propRow = window.locator('.ow-cast-rail-item', { hasText: propName })
    await propRow.click({ button: 'right' })
    const propMenu = await window.locator('.ui-context-menu .ui-menu-item').allTextContents()
    expect(propMenu.some(text => text.includes('调整为人物'))).toBe(true)
    expect(propMenu.some(text => text.includes('调整为场景'))).toBe(true)
    expect(propMenu.some(text => text.includes('调整为道具'))).toBe(false)
    await window.locator('.ui-context-menu .ui-menu-item', { hasText: '调整为人物' }).click()
    await window.waitForTimeout(400)
    bundle = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(bundle.cast.find((role: any) => role.name === propName)?.kind).toBe('role')

    const propCard = window.locator('.ow-cast-rail-item', { hasText: personName })
    await propCard.click({ button: 'right' })
    await expect(window.locator('.ui-context-menu')).toBeVisible()
    expect((await window.locator('.ui-context-menu .ui-menu-item').allTextContents()).some(text => text.includes('沉淀为素材'))).toBe(true)
    await window.locator('.ui-context-menu .ui-menu-item', { hasText: '沉淀为素材' }).click()
    await expect(window.locator('.toast').last()).toContainText('已沉淀')
    bundle = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    const propCast = bundle.cast.find((role: any) => role.name === personName)
    expect(propCast?.individualId).toBeUndefined()
    const propIndividual = await window.evaluate((name: string) => (window as any).api.individualsList().then((list: any[]) => list.find(item => item.name === name)), personName)
    expect(propIndividual?.entityType).toBe('prop')

    const personCard = window.locator('.ow-cast-rail-item', { hasText: propName })
    await personCard.click({ button: 'right' })
    await expect(window.locator('.ui-context-menu')).toBeVisible()
    await window.locator('.ui-context-menu .ui-menu-item', { hasText: '沉淀为素材' }).click()
    await expect(window.locator('.toast').last()).toContainText('已沉淀')
    bundle = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    const personCast = bundle.cast.find((role: any) => role.name === propName)
    expect(personCast?.individualId).toBeUndefined()
    const personIndividual = await window.evaluate((name: string) => (window as any).api.individualsList().then((list: any[]) => list.find(item => item.name === name)), propName)
    expect(personIndividual?.entityType).toBe('person')

    const sceneRow = window.locator('.ow-cast-rail-item', { hasText: outline.sceneName })
    await sceneRow.click({ button: 'right' })
    await expect(window.locator('.ui-context-menu')).toBeVisible()
    const sceneMenu = await window.locator('.ui-context-menu .ui-menu-item').allTextContents()
    expect(sceneMenu.some(text => text.includes('沉淀为素材'))).toBe(true)
    expect(sceneMenu.some(text => text.includes('调整为'))).toBe(false)
    await window.locator('.ui-context-menu .ui-menu-item', { hasText: '沉淀为素材' }).click()
    await expect(window.locator('.toast').last()).toContainText('已沉淀')
    bundle = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(bundle.cast.find((role: any) => role.id === outline.sceneId)?.refs.length).toBe(1)
    expect(appErrors).toEqual([])
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})