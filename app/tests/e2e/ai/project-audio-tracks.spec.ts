import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'
import { createImageProject } from '../../support/project'

test('@suite-workspace-project @project-core project-audio-tracks-check：台词轨与背景声轨界面', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const { projectId } = await createImageProject(window, `双轨-${Date.now()}`, 1)
  try {
    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.waitForTimeout(500)
    await window.locator('.ai-ow-shot').first().waitFor()
    await window.locator('.ai-ow-shot').first().click()
    await expect(window.locator('.ow-track-head', { hasText: '台词轨' })).toHaveCount(1)
    await expect(window.locator('.ow-track-head', { hasText: '背景声轨' })).toHaveCount(1)
    const outline = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    const outlineId = outline.shots[0].outlineId
    const file = path.join(testInfo.outputPath(), 'dialogue.wav')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.from('RIFF-dialogue'))
    await window.evaluate(({ id, outlineId, file }) => (window as any).api.aiAudioTrackAdd(id, outlineId, 'dialogue', file), { id: projectId, outlineId, file })
    await window.locator('.ai-ow-shot').nth(1).click()
    await window.locator('.ai-ow-shot').first().click()
    await expect(window.locator('.ow-track-row', { hasText: 'dialogue.wav' })).toHaveCount(1)
    const tracks = await window.evaluate(({ id, outlineId }) => (window as any).api.aiAudioTracks(id, outlineId), { id: projectId, outlineId })
    await window.evaluate(({ id, trackId }) => (window as any).api.aiAudioTrackRemove(id, trackId), { id: projectId, trackId: tracks[0].id })
    await window.locator('.ai-ow-shot').nth(1).click()
    await window.locator('.ai-ow-shot').first().click()
    await expect(window.locator('.ow-track-row')).toHaveCount(0)
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})
