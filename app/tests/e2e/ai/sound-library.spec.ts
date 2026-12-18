import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'
import { createImageProject } from '../../support/project'

function writeWav(file: string, seconds = 1): void {
  const rate = 8000
  const samples = rate * seconds
  const data = Buffer.alloc(44 + samples * 2)
  data.write('RIFF', 0)
  data.writeUInt32LE(36 + samples * 2, 4)
  data.write('WAVE', 8)
  data.write('fmt ', 12)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(1, 22)
  data.writeUInt32LE(rate, 24)
  data.writeUInt32LE(rate * 2, 28)
  data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36)
  data.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i++) data.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 4000), 44 + i * 2)
  fs.writeFileSync(file, data)
}

test('@suite-workspace-outline @workspace-ui sound-library：导入声音、复用进时间线、删除保护', async ({ app, window }, testInfo) => {
  const wav = path.join(os.tmpdir(), `sound-library-${Date.now()}.wav`)
  writeWav(wav)
  await openDemoLibrary(app, window)
  const { projectId } = await createImageProject(window, `声音库-${Date.now()}`, 1)
  try {
    const imported = await window.evaluate(file => (window as any).api.soundImportFiles([file]), wav)
    expect(imported.added.length).toBe(1)
    const soundId = imported.added[0].id as number

    await window.locator('.module', { hasText: 'AI 工作台' }).click()
    await window.locator('.ai-ow-shot').first().waitFor()
    await window.locator('.mini.icon-only[title^="成片工作台"]').click()
    await expect(window.locator('.asm')).toBeVisible()
    await expect(window.locator('.mix-workbench')).toBeVisible()

    await window.locator('.icon-tool[title="浏览、导入并复用声音素材"]').click()
    const item = window.locator('.sl-item').first()
    await expect(item).toBeVisible()
    await expect(item.locator('small')).toContainText('1.0s')

    await window.locator('.sl-head .sl-btn', { hasText: '导入' }).click()
    await expect(window.locator('.ui-menu-item', { hasText: '导入文件夹（含子目录）' })).toBeVisible()
    await window.keyboard.press('Escape')

    await item.locator('.sl-meta input').first().fill('雨 / 夜')
    await item.locator('.sl-meta input').first().press('Tab')
    await item.locator('.sl-meta input').nth(1).fill('CC0')
    await item.locator('.sl-meta input').nth(1).press('Tab')
    await expect.poll(() => window.evaluate(id => (window as any).api.soundList().then((list: any[]) => {
      const hit = list.find((entry: any) => entry.id === id)
      return hit ? `${hit.tags.join('|')}·${hit.license}` : ''
    }), soundId)).toBe('雨|夜·CC0')

    await item.locator('.sl-btn.primary').click()
    await expect.poll(() => window.evaluate(id => (window as any).api.timelineGet(id).then((bundle: any) => bundle.clips.length), projectId)).toBe(1)
    const clip = await window.evaluate(id => (window as any).api.timelineGet(id).then((bundle: any) => bundle.clips[0]), projectId)
    expect(clip.lane).toBe('music')
    expect(clip.sourceRelPath).toMatch(/^sounds\//)
    await expect(window.locator('.mix-workbench .lane.audio .clip')).toHaveCount(1)
    await expect(window.locator('.mix-workbench .lane.audio .clip').first()).toHaveAttribute('title', /sound-library-/)

    await window.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await window.keyboard.press('Space')
    await expect(window.locator('.mix-workbench .tbtn.play')).toHaveAttribute('title', '暂停（空格）')
    await window.keyboard.press('Space')
    await expect(window.locator('.mix-workbench .tbtn.play')).toHaveAttribute('title', '播放（空格）')

    const guard = await window.evaluate(id => (window as any).api.soundRemove(id).then(() => 'removed', (error: any) => String(error?.message || error)), soundId)
    expect(guard).toContain('已被 1 个混音片段使用')

    await window.screenshot({ path: testInfo.outputPath('sound-library.png') })
    await window.locator('.asm-close').click()
    await expect(window.locator('.asm')).toHaveCount(0)

    await window.evaluate(async id => {
      const bundle = await (window as any).api.timelineGet(id)
      for (const entry of bundle.clips) await (window as any).api.timelineClipRemove(id, entry.id)
    }, projectId).catch(() => {})
    await window.evaluate(id => (window as any).api.soundRemove(id), soundId).catch(() => {})
  } finally {
    await window.evaluate(id => (window as any).api.aiDelete(id), projectId).catch(() => {})
    fs.rmSync(wav, { force: true })
  }
})
