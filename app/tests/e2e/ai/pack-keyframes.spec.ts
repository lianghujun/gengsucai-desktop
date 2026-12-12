import fs from 'node:fs'
import path from 'node:path'
import { unzipSync } from 'fflate'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'
import { firstAsset } from '../../support/library'

test('@suite-workspace-pack keyframes-pack：关键帧文件随素材包导出', async ({ app, window }, testInfo) => {
  await openDemoLibrary(app, window)
  const video = await firstAsset(window, 'image')
  const bundle = await window.evaluate(id => (window as any).api.aiCreate({ name: `关键帧包-${Date.now()}`, assetIds: [id] }), video.id)
  const projectId = bundle.project.id
  try {
    const outline = await window.evaluate(id => (window as any).api.aiOutline(id), projectId)
    const shot = outline.shots[0]
    expect(shot).toBeTruthy()
    await window.evaluate(({ id, outlineId, rel }) => (window as any).api.aiOutlineShotUpdate(id, outlineId, { keyframes: [{ rel, tsMs: 0 }] }), { id: projectId, outlineId: shot.outlineId, rel: shot.firstRel })
    const output = testInfo.outputPath('keyframe-pack')
    fs.mkdirSync(output, { recursive: true })
    const zip = path.join(output, 'pack.zip')
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, zip)
    const pack = await window.evaluate(id => (window as any).api.aiPack(id), projectId)
    expect(pack?.path).toBe(zip)
    const entries = unzipSync(new Uint8Array(fs.readFileSync(zip)))
    expect(Object.keys(entries).some(key => /^shots\/S\d+\/keyframes\/k01\./.test(key))).toBe(true)
    const shotJson = Object.entries(entries).find(([key]) => /\/shot\.json$/.test(key))
    expect(shotJson).toBeTruthy()
    const json = JSON.parse(Buffer.from(shotJson![1]).toString('utf8'))
    expect(json.frames.keyframes[0].rel).toContain('keyframes/k01')
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
  }
})