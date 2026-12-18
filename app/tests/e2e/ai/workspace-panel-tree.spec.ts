import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary, shot } from '../../support/demo'

function toolCall(id: string, name: string, args: Record<string, unknown>): string {
  return JSON.stringify({ index: 0, id, function: { name, arguments: JSON.stringify(args) } })
}

async function recordWebm(window: any): Promise<Buffer> {
  const base64 = await window.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 360
    const ctx = canvas.getContext('2d')!
    const recorder = new MediaRecorder(canvas.captureStream(15), { mimeType: 'video/webm;codecs=vp8' })
    const chunks: BlobPart[] = []
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
    const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve() })
    recorder.start()
    for (let i = 0; i < 6; i += 1) {
      ctx.fillStyle = i % 2 ? '#4F46E5' : '#111827'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await new Promise(resolve => setTimeout(resolve, 80))
    }
    recorder.stop()
    await stopped
    const bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer())
    let text = ''
    for (const byte of bytes) text += String.fromCharCode(byte)
    return btoa(text)
  })
  return Buffer.from(base64, 'base64')
}

function wavSilence(seconds = 2): Buffer {
  const rate = 8000
  const samples = Math.round(rate * seconds)
  const buffer = Buffer.alloc(44 + samples * 2)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + samples * 2, 4)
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
  buffer.writeUInt32LE(samples * 2, 40)
  return buffer
}

test('@suite-agent-chat workspace-panel-tree：工作区按文件夹成树，支持文件图标与文件名搜索', async ({ app, window, appErrors }, testInfo) => {
  await openDemoLibrary(app, window)
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/chat/completions') { res.writeHead(404).end(); return }
    let body = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      let payload: any = {}
      try { payload = JSON.parse(body) } catch {}
      const messages: any[] = Array.isArray(payload.messages) ? payload.messages : []
      const toolCount = messages.filter(item => item.role === 'tool').length
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const send = (delta: Record<string, unknown>) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)
      if (toolCount === 0) {
        send({ tool_calls: [JSON.parse(toolCall('call-text', 'workspace_write', { path: 'out/场景/第一幕/分镜说明.txt', content: '第一幕说明' }))] })
      } else if (toolCount === 1) {
        send({ tool_calls: [JSON.parse(toolCall('call-json', 'workspace_write', { path: 'out/场景/第一幕/分镜.json', content: '{"shot":1}' }))] })
      } else {
        send({ content: '完成' })
      }
      res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as any).port}`
  try {
    if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForSelector('.right-dock', { timeout: 5000 })
    if (await window.locator('.dock-rail').count()) await window.locator('.dock-rail-btn[title="AI 对话"]').click()
    await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
    await window.evaluate(async origin => {
      const boot = await (window as any).api.bootstrap()
      const model = { id: 'tree-mock', name: '树测试', api: 'openai', baseUrl: origin, model: 'mock-chat', keyCipher: null, contextWindow: 32768, maxOutputTokens: 4096 }
      await (window as any).api.updateSettings({
        agent: { ...boot.settings.agent, activeModelId: 'tree-mock', autonomy: 'full', models: [...boot.settings.agent.models, model] }
      })
      await (window as any).api.agentSetKey('tree-mock', 'test-key')
      await (window as any).api.taskWorkspaceCleanup('all')
    }, origin)

    await window.locator('.agent-editor').fill('写两份分镜文件')
    await window.locator('.agent-send').click()
    await expect(window.locator('.agent-markdown').last()).toContainText('完成', { timeout: 20000 })

    const info = await window.evaluate(() => (window as any).api.taskWorkspaceInfo())
    const workspaceDir = fs.readdirSync(info.root).filter(name => name.startsWith('ws-')).map(name => path.join(info.root, name))[0]
    fs.writeFileSync(path.join(workspaceDir, 'out', '试听.wav'), wavSilence())
    fs.writeFileSync(path.join(workspaceDir, 'out', '样片.webm'), await recordWebm(window))
    fs.mkdirSync(path.join(workspaceDir, 'out', 'E1S2K3'), { recursive: true })
    fs.writeFileSync(path.join(workspaceDir, 'out', 'E1S2K3', '镜头说明.txt'), '镜头正文')
    fs.mkdirSync(path.join(workspaceDir, 'out', 'ambient'), { recursive: true })
    fs.writeFileSync(path.join(workspaceDir, 'out', 'ambient', 'bed.wav'), wavSilence())
    await window.locator('.dock-tabs button', { hasText: '工作区' }).click()
    const workspace = window.locator('.agent-workspace')
    await expect(workspace).toBeVisible({ timeout: 10000 })
    await workspace.locator('.agent-ws-icon[title="刷新工作区"]').click()
    await expect(workspace.locator('.agent-ws-row.dir', { hasText: '产出' })).toBeVisible()
    await expect(workspace.locator('.agent-ws-row.dir', { hasText: '场景' })).toBeVisible()
    await expect(workspace.locator('.agent-ws-row.dir', { hasText: '第一幕' })).toBeVisible()
    const shotDir = workspace.locator('.agent-ws-row.dir', { hasText: 'E1S2K3' })
    await expect(shotDir).toBeVisible()
    await expect(shotDir).toHaveAttribute('title', '产出 / E1S2K3')
    await expect(workspace.locator('.agent-ws-row.dir', { hasText: '环境音' })).toBeVisible()
    await expect(workspace.locator('.agent-ws-fileicon[data-icon="text"]').first()).toBeVisible()
    await expect(workspace.locator('.agent-ws-fileicon[data-icon="data"]').first()).toBeVisible()
    await shot(window, testInfo, 'workspace-tree.png')

    const split = workspace.locator('.agent-ws-split')
    const files = workspace.locator('.agent-ws-files')
    const divider = await split.boundingBox()
    const before = await files.boundingBox()
    if (!divider || !before) throw new Error('分隔条或文件区未渲染')
    await window.mouse.move(divider.x + 20, divider.y + 4)
    const leftA = await split.evaluate(el => parseFloat((el as HTMLElement).style.getPropertyValue('--glow-x')))
    await window.mouse.move(divider.x + divider.width - 20, divider.y + 4)
    const leftB = await split.evaluate(el => parseFloat((el as HTMLElement).style.getPropertyValue('--glow-x')))
    expect(leftB).toBeGreaterThan(leftA + 20)
    await expect.poll(async () => Number(await split.evaluate(el => getComputedStyle(el, '::after').opacity))).toBeGreaterThan(0.5)
    await window.mouse.move(divider.x + divider.width / 2, divider.y + 4)
    await shot(window, testInfo, 'workspace-split-hover.png')
    await window.mouse.move(divider.x + divider.width / 2, divider.y + 3)
    await window.mouse.down()
    await window.mouse.move(divider.x + divider.width / 2, divider.y + 51, { steps: 5 })
    await window.mouse.up()
    const after = await files.boundingBox()
    expect(after!.height).toBeGreaterThan(before.height + 20)
    await expect(split).not.toHaveClass(/dragging/)

    const search = workspace.locator('.agent-ws-search input')
    await search.fill('json')
    await expect(workspace.locator('.agent-ws-name', { hasText: '分镜.json' })).toBeVisible()
    await expect(workspace.locator('.agent-ws-name', { hasText: '分镜说明.txt' })).toHaveCount(0)
    await search.fill('不存在')
    await expect(workspace.locator('.agent-ws-empty.small', { hasText: '没有匹配的文件' })).toBeVisible()
    await workspace.locator('.agent-ws-clear').click()
    await expect(workspace.locator('.agent-ws-name', { hasText: '分镜说明.txt' })).toBeVisible()

    const audioRow = workspace.locator('.agent-ws-row', { hasText: '试听.wav' })
    await expect(audioRow.locator('.agent-ws-fileicon[data-icon="audio"]')).toBeVisible()
    await audioRow.click()
    const audio = workspace.locator('.agent-ws-audio audio')
    await expect(workspace.locator('.agent-ws-audio-play')).toBeVisible()
    await expect.poll(async () => Number(await audio.evaluate(el => (el as HTMLAudioElement).duration))).toBeGreaterThan(1)
    await workspace.locator('.agent-ws-audio-play').click()
    await expect.poll(async () => Boolean(await audio.evaluate(el => (el as HTMLAudioElement).paused))).toBe(false)
    await shot(window, testInfo, 'workspace-audio.png')

    await workspace.locator('.agent-ws-row', { hasText: '样片.webm' }).click()
    const stage = workspace.locator('.agent-ws-media.is-video')
    const video = stage.locator('video')
    await expect(video).toBeVisible()
    await expect.poll(async () => Number(await video.evaluate(el => (el as HTMLVideoElement).videoWidth))).toBeGreaterThan(0)
    const stageBox = await stage.boundingBox()
    const videoBox = await video.boundingBox()
    expect(videoBox!.width).toBeGreaterThan(stageBox!.width - 2)
    await shot(window, testInfo, 'workspace-video.png')

    await workspace.locator('.agent-ws-row.dir', { hasText: '场景' }).click()
    await expect(workspace.locator('.agent-ws-name', { hasText: '第一幕' })).toHaveCount(0)
    await workspace.locator('.agent-ws-row.dir', { hasText: '场景' }).click()
    await expect(workspace.locator('.agent-ws-name', { hasText: '第一幕' })).toBeVisible()
    expect(appErrors).toEqual([])
  } finally {
    await window.evaluate(() => (window as any).api.taskWorkspaceCleanup('all')).catch(() => {})
  }
})
