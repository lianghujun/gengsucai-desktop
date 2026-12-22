import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, stubOpenDialog } from '../../support/demo'

function makeWav(file: string, seconds = 3): void {
  const rate = 16000
  const bytes = rate * 2 * seconds
  const buffer = Buffer.alloc(44 + bytes)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + bytes, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(rate, 24)
  buffer.writeUInt32LE(rate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(bytes, 40)
  fs.writeFileSync(file, buffer)
}

test('@suite-individual individual-voice：个体参考声音入库并被角色继承', async ({ app, window, appErrors }, testInfo) => {
  await openDemoLibrary(app, window)
  const name = `声音个体-${Date.now()}`
  const person = await window.evaluate(n => (window as any).api.individualCreate({ name: n, alias: '', entityType: 'person', description: '声音继承测试', traits: [] }), name)
  const wav = testInfo.outputPath('voice-3s.wav')
  makeWav(wav, 3)
  let projectId = 0
  try {
    await stubOpenDialog(app, wav)
    const record = await window.evaluate(id => (window as any).api.individualVoiceImport(id), person.id)
    expect(record.voice?.durationMs).toBeGreaterThan(2800)
    expect(record.voice?.durationMs).toBeLessThan(3200)
    expect(record.voice?.url).toMatch(/^media:\/\//)

    await window.reload()
    await window.waitForLoadState('domcontentloaded')
    await window.waitForTimeout(1000)
    if (!(await window.locator('.lib-cat').count())) await window.locator('.module', { hasText: '素材库' }).click()
    await window.click('.lib-cat:has-text("个体")')
    await window.waitForTimeout(400)
    await window.locator('.all-card', { hasText: name }).first().click()
    await expect(window.locator('.ind-voice audio')).toHaveCount(1)
    await expect(window.locator('.ind-voice-meta')).toContainText('3.0 秒')
    const voiceBox = await window.locator('.ind-detail').boundingBox()
    if (voiceBox) await window.screenshot({ path: testInfo.outputPath('individual-voice.png'), clip: voiceBox })

    const sources = await window.evaluate(() => (window as any).api.aiSources())
    const video = sources.find((item: any) => item.kind === 'image')
    const project = await window.evaluate(({ name, id }) => (window as any).api.aiCreate({ name, assetIds: [id] }), { name: `声音继承-${Date.now()}`, id: video.id })
    projectId = project.project.id
    const outline = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    const role = outline.cast.find((item: any) => item.kind !== 'scene')
    expect(role).toBeTruthy()
    await window.evaluate(({ projectId, castId, individualId }) => (window as any).api.aiCastLink(projectId, castId, individualId), { projectId, castId: role.id, individualId: person.id })
    const linked = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    const inherited = linked.cast.find((item: any) => item.id === role.id)
    expect(inherited?.voice?.durationMs).toBeGreaterThan(2800)
    expect(inherited?.voice?.url).toMatch(/^media:\/\//)

    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await expect(window.locator('.ai-workspace')).toBeVisible({ timeout: 15000 })
    await window.locator('.ow-fb-seg-btn', { hasText: '角色' }).click()
    await window.locator('.ow-cast-filter', { hasText: '全部' }).click()
    await window.locator('.ow-cast-rail-item', { hasText: role.name }).click()
    await expect(window.locator('.ow-cast-voice audio')).toHaveCount(1, { timeout: 10000 })
    await expect(window.locator('.ow-cast-voice-meta')).toContainText('3.0 秒')
    const sideBox = await window.locator('.ai-ow-sidepane').boundingBox()
    if (sideBox) await window.screenshot({ path: testInfo.outputPath('cast-inherited-voice.png'), clip: sideBox })
    expect(appErrors).toEqual([])
  } finally {
    if (projectId) await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
    await window.evaluate(id => (window as any).api.individualDelete(id), person.id).catch(() => {})
    fs.rmSync(wav, { force: true })
  }
})