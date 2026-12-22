import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

test('@suite-workspace-outline @workspace-ui character-tab-check：角色列表、参考图与资料维护', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const person = await window.evaluate(() => (window as any).api.individualCreate({
    name: `角色演员-${Date.now()}`,
    alias: '演员别名',
    entityType: 'person',
    description: '用于角色页测试的个体',
    traits: [{ key: '服装', value: '深色外套' }]
  }))
  const sources = await window.evaluate(() => (window as any).api.aiSources())
  const video = sources.find((item: any) => item.kind === 'image')
  const name = `角色Tab-${Date.now()}`
  const project = await window.evaluate(({ name, id }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { name, id: video.id })
  const projectId = project.project.id
  try {
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(500)
    await window.locator('.ow-fb-seg-btn', { hasText: '角色' }).click()
    const roleItem = window.locator('.ow-cast-rail-item').first()
    const roleText = await roleItem.innerText()
    expect(roleText).not.toMatch(/角色[A-Z]/)
    expect(roleText).not.toContain('未映射')
    await roleItem.click()
    await expect(window.locator('.ow-cast-center')).toBeVisible()
    const castHead = await window.locator('.ow-fb-title').innerText()
    expect(castHead).toContain('角色')
    expect(castHead).not.toMatch(/角色[A-Z]/)
    expect(castHead).not.toContain('未映射')
    await expect(window.locator('.ow-card-head', { hasText: '参考图' })).toBeVisible()

    const roleName = `主角色-${Date.now()}`
    await window.locator('.ow-cast-add-card').click()
    await window.locator('.ow-modal .ow-cast-form input').fill(roleName)
    await window.locator('.ow-modal footer button', { hasText: '创建角色' }).click()
    await window.locator('.ow-cast-rail-item', { hasText: roleName }).click()
    const nameInput = window.locator('.ow-cast-form input').first()
    await nameInput.fill(`${roleName}改`)
    await nameInput.blur()
    await window.locator('.ow-card', { hasText: '角色资料' }).locator('textarea').fill('角色页维护描述')
    await window.locator('.ow-card', { hasText: '角色资料' }).locator('textarea').blur()
    await window.waitForTimeout(600)
    const updated = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(updated.cast.some((role: any) => role.name === `${roleName}改` && role.description === '角色页维护描述')).toBe(true)

    const infoCard = window.locator('.ow-card', { hasText: '角色资料' })
    const voiceCard = window.locator('.ow-card', { hasText: '角色音色' })
    await expect(infoCard.locator('label', { hasText: '性别' })).toHaveCount(0)
    await expect(voiceCard.locator('label', { hasText: '造声提示词' })).toBeVisible()
    const promptField = voiceCard.locator('textarea')
    await promptField.fill('身份：32岁女性报社编辑；\n音色：中高音；\n语言规范：标准普通话')
    await promptField.blur()
    await window.waitForTimeout(600)
    const voiced = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    const savedRole = voiced.cast.find((role: any) => role.name === `${roleName}改`)
    expect(savedRole?.voiceSpec?.prompt).toBe('身份：32岁女性报社编辑；\n音色：中高音；\n语言规范：标准普通话')
    await window.screenshot({ path: testInfo.outputPath('character-voice.png') })

    await window.locator('.ow-cast-add-card').click()
    const newRoleName = `新增角色-${Date.now()}`
    await window.locator('.ow-modal .ow-cast-form input').fill(newRoleName)
    await window.locator('.ow-modal footer .btn', { hasText: '创建角色' }).click()
    await window.waitForTimeout(500)
    const withNew = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(withNew.cast.some((role: any) => role.name === newRoleName)).toBe(true)

    const propName = `测试道具-${Date.now()}`
    await window.locator('.ow-cast-add-card').click()
    await window.locator('.ow-modal .ow-cast-form label', { hasText: '分类' }).locator('.ui-select-trigger').click()
    await window.getByRole('option', { name: '道具', exact: true }).click()
    await expect(window.locator('.ow-modal .ow-cast-form label', { hasText: '分类' }).locator('.ui-select-trigger')).toContainText('道具')
    await window.locator('.ow-modal .ow-cast-form input').fill(propName)
    await window.locator('.ow-modal footer .btn', { hasText: '创建角色' }).click()
    await window.waitForTimeout(500)
    await window.locator('.ow-cast-filter', { hasText: '道具' }).click()
    await expect(window.locator('.ow-cast-filter', { hasText: '道具' })).toContainText('1')
    await expect(window.locator('.ow-cast-rail-item', { hasText: propName })).toBeVisible()
    const withProp = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(withProp.cast.find((role: any) => role.name === propName)?.kind).toBe('prop')
    await window.locator('.ow-cast-filter', { hasText: '全部' }).click()

    await window.locator('.ow-cast-filter', { hasText: '场景' }).click()
    await window.locator('.ow-cast-rail-item').first().click()
    await expect(window.locator('.ow-card-head', { hasText: '参考图' })).toBeVisible()
    await window.locator('.ow-card-actions .mini', { hasText: '添加图片' }).click()
    const refModal = window.locator('.ow-scene-ref-modal').filter({ hasText: '添加参考图' })
    await refModal.waitFor()
    expect(await refModal.locator('.ow-scene-ref-item').count()).toBeGreaterThan(0)
    await refModal.locator('.ow-scene-ref-item').first().click()
    await window.locator('.ow-picker-foot .mini.accent', { hasText: '添加所选' }).click()
    await window.waitForTimeout(600)
    const sceneBound = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    expect(sceneBound.cast.some((role: any) => role.kind === 'scene' && (role.refs || []).length > 0)).toBe(true)
    await window.screenshot({ path: testInfo.outputPath('character-tab.png') })
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
    await window.evaluate(id => (window as any).api.individualDelete(id), person.id).catch(() => {})
  }
})