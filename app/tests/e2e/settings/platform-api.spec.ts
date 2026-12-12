import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '../../fixtures/electron'

import { openDemoLibrary } from '../../support/demo'

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='

test('@suite-settings-platform @agent-core platform-api-check：Vidu API 提交、查询与结果入库', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  let submitAuth = ''
  let submitBody: any = null
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/ent/v2/text2video') {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        submitAuth = String(req.headers.authorization || '')
        try { submitBody = JSON.parse(body) } catch {}
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ task_id: String(submitBody?.prompt || '').includes('静帧') ? 'task-2' : 'task-1' }))
      })
      return
    }
    const origin = `http://127.0.0.1:${(server.address() as any).port}`
    if (req.method === 'GET' && req.url === '/ent/v2/tasks/task-1/creations') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ state: 'success', creations: [{ url: `${origin}/out.mp4` }] }))
      return
    }
    if (req.method === 'GET' && req.url === '/ent/v2/tasks/task-2/creations') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ state: 'success', creations: [{ url: `${origin}/out.png` }] }))
      return
    }
    if (req.method === 'GET' && req.url === '/out.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4' }).end(Buffer.from('00000018667479706d70343200000000', 'hex'))
      return
    }
    if (req.method === 'GET' && req.url === '/out.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.from(PNG_B64, 'base64'))
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as any).port}`
  try {
    await window.evaluate(async origin => {
      const boot = await (window as any).api.bootstrap()
      await (window as any).api.updateSettings({
        platforms: boot.settings.platforms.map((item: any) => item.id === 'vidu'
          ? { ...item, enabled: true, mode: 'api', apiBaseUrl: origin }
          : item)
      })
      await (window as any).api.platformsSetKey('vidu', 'vidu-test-key')
    }, origin)

    const submitted = await window.evaluate(() => (window as any).api.platformsSubmit('vidu', { prompt: '海边日落', duration: 4, resolution: '720p' }))
    expect(submitted.taskId).toBe('task-1')
    expect(submitted.state).toBe('submitted')
    expect(submitAuth).toBe('Token vidu-test-key')
    expect(submitBody.prompt).toBe('海边日落')

    const tasks = await window.evaluate(() => (window as any).api.platformsTasks(20))
    expect(tasks.some((item: any) => item.platform === 'vidu' && item.taskId === 'task-1')).toBe(true)

    const quota = await window.evaluate(() => (window as any).api.platformsQuota('vidu'))
    expect(quota.supported).toBe(false)
    expect(quota.text).toContain('platform.vidu.cn')

    const status = await window.evaluate(() => (window as any).api.platformsStatus('vidu', 'task-1'))
    expect(status.state).toBe('succeeded')
    expect(status.urls[0]).toContain('/out.mp4')

    const rejected = await window.evaluate(async () => {
      try { await (window as any).api.platformsSaveResult('vidu', 'task-1'); return '' } catch (error: any) { return String(error?.message || error) }
    })
    expect(rejected).toContain('镜头结果')

    const imageTask = await window.evaluate(() => (window as any).api.platformsSubmit('vidu', { prompt: '静帧图片', duration: 4, resolution: '720p' }))
    expect(imageTask.taskId).toBe('task-2')
    const saved = await window.evaluate(() => (window as any).api.platformsSaveResult('vidu', 'task-2'))
    expect(saved.assetId).toBeGreaterThan(0)
    expect(saved.kind).toBe('image')
  } finally {
    await window.evaluate(async () => {
      const boot = await (window as any).api.bootstrap()
      await (window as any).api.updateSettings({ platforms: boot.settings.platforms.map((item: any) => item.id === 'vidu' ? { ...item, enabled: false, apiKeyCipher: null } : item) })
    })
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  expect(appErrors).toEqual([])
})

test('@suite-settings-platform @agent-core platform-bailian-check：百炼图片、语音、视频 API 通道', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  let submitAuth = ''
  let imageBody: any = null
  const server = http.createServer((req, res) => {
    const origin = `http://127.0.0.1:${(server.address() as any).port}`
    if (req.method === 'POST' && req.url === '/api/v1/services/aigc/multimodal-generation/generation') {
      submitAuth = String(req.headers.authorization || '')
      let body = ''
      req.setEncoding('utf8')
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        const parsed = JSON.parse(body)
        imageBody = parsed
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          output: { choices: [{ message: { content: [{ image: `${origin}/out.png` }] } }] },
          request_id: 'b-image',
          echoed: parsed.model
        }))
      })
      return
    }
    if (req.method === 'POST' && req.url === '/api/v1/services/audio/tts/SpeechSynthesizer') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ output: { audio: { url: `${origin}/out.wav` }, request_id: 'b-audio' } }))
      return
    }
    if (req.method === 'POST' && req.url === '/api/v1/services/aigc/video-generation/video-synthesis') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-DashScope-Async': String(req.headers['x-dashscope-async'] || '') }).end(JSON.stringify({ output: { task_id: 'b-video', task_status: 'PENDING' } }))
      return
    }
    if (req.method === 'GET' && req.url === '/api/v1/tasks/b-video') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ output: { task_id: 'b-video', task_status: 'SUCCEEDED', video_url: `${origin}/out.mp4` } }))
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as any).port}`
  try {
    await window.evaluate(async origin => {
      const boot = await (window as any).api.bootstrap()
      await (window as any).api.updateSettings({
        platforms: boot.settings.platforms.map((item: any) => item.id === 'bailian'
          ? { ...item, enabled: true, mode: 'api', apiBaseUrl: origin }
          : item)
      })
      await (window as any).api.platformsSetKey('bailian', 'sk-sp-test')
    }, origin)

    const quota = await window.evaluate(() => (window as any).api.platformsQuota('bailian'))
    expect(quota.supported).toBe(false)
    expect(quota.text).toContain('百炼')

    const image = await window.evaluate(() => (window as any).api.platformsSubmit('bailian', { kind: 'image', prompt: '静帧', aspectRatio: '9:16' }))
    expect(image.state).toBe('succeeded')
    expect(image.urls[0]).toContain('/out.png')
    expect(submitAuth).toBe('Bearer sk-sp-test')

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bailian-ref-'))
    const ref = path.join(dir, 'ref.png')
    fs.writeFileSync(ref, Buffer.from(PNG_B64, 'base64'))
    try {
      const local = await window.evaluate(({ file }) => (window as any).api.platformsSubmit('bailian', {
        kind: 'image', prompt: '按本地参考出图', referencePaths: [file]
      }), { file: ref })
      expect(local.state).toBe('succeeded')
      const content = imageBody?.input?.messages?.[0]?.content || []
      expect(content.some((item: any) => /^data:image\/png;base64,/.test(String(item.image || '')))).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }

    const audio = await window.evaluate(() => (window as any).api.platformsSubmit('bailian', { kind: 'audio', prompt: '第一句台词' }))
    expect(audio.state).toBe('succeeded')
    expect(audio.urls[0]).toContain('/out.wav')

    const video = await window.evaluate(() => (window as any).api.platformsSubmit('bailian', { kind: 'video', prompt: '海边日落', duration: 4 }))
    expect(video.taskId).toBe('b-video')
    expect(video.state).toBe('submitted')
    const videoStatus = await window.evaluate(() => (window as any).api.platformsStatus('bailian', 'b-video'))
    expect(videoStatus.state).toBe('succeeded')
    expect(videoStatus.urls[0]).toContain('/out.mp4')

    const tasks = await window.evaluate(() => (window as any).api.platformsTasks(20))
    expect(tasks.some((item: any) => item.platform === 'bailian' && item.kind === 'image')).toBe(true)
    expect(tasks.some((item: any) => item.platform === 'bailian' && item.kind === 'audio')).toBe(true)
  } finally {
    await window.evaluate(async () => {
      const boot = await (window as any).api.bootstrap()
      await (window as any).api.updateSettings({ platforms: boot.settings.platforms.map((item: any) => item.id === 'bailian' ? { ...item, enabled: false, apiKeyCipher: null } : item) })
    })
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  expect(appErrors).toEqual([])
})

test('@suite-settings-platform @agent-core platform-channels-check：海螺与可灵 API 通道', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  let klingAuth = ''
  const server = http.createServer((req, res) => {
    const origin = `http://127.0.0.1:${(server.address() as any).port}`
    if (req.method === 'POST' && req.url === '/v1/video_generation') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ task_id: 'mm-1', base_resp: { status_code: 0 } }))
      return
    }
    if (req.method === 'GET' && req.url === '/v1/query/video_generation?task_id=mm-1') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 'Success', file_id: 'file-1', base_resp: { status_code: 0 } }))
      return
    }
    if (req.method === 'GET' && req.url === '/v1/files/retrieve?file_id=file-1') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ file: { download_url: `${origin}/out.mp4` } }))
      return
    }
    if (req.method === 'POST' && req.url === '/v1/videos/text2video') {
      klingAuth = String(req.headers.authorization || '')
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 0, data: { task_id: 'k-1', task_status: 'submitted' } }))
      return
    }
    if (req.method === 'GET' && req.url === '/v1/videos/text2video/k-1') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 0, data: { task_id: 'k-1', task_status: 'succeed', task_result: { videos: [{ url: `${origin}/out.mp4` }] } } }))
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as any).port}`
  try {
    await window.evaluate(async origin => {
      const boot = await (window as any).api.bootstrap()
      await (window as any).api.updateSettings({
        platforms: boot.settings.platforms.map((item: any) => item.id === 'minimax' || item.id === 'kling'
          ? { ...item, enabled: true, mode: 'api', apiBaseUrl: origin }
          : item)
      })
      await (window as any).api.platformsSetKey('minimax', 'mm-key')
      await (window as any).api.platformsSetKey('kling', 'ak:sk')
    }, origin)
    const quota = await window.evaluate(() => (window as any).api.platformsQuota('minimax'))
    expect(quota.supported).toBe(false)
    expect(quota.text).toContain('余额与账单')

    const mm = await window.evaluate(() => (window as any).api.platformsSubmit('minimax', { prompt: '海螺测试' }))
    expect(mm.taskId).toBe('mm-1')
    const mmStatus = await window.evaluate(() => (window as any).api.platformsStatus('minimax', 'mm-1'))
    expect(mmStatus.state).toBe('succeeded')
    expect(mmStatus.urls[0]).toContain('/out.mp4')

    const kling = await window.evaluate(() => (window as any).api.platformsSubmit('kling', { prompt: '可灵测试', aspectRatio: '9:16' }))
    expect(kling.taskId).toBe('k-1')
    expect(klingAuth.startsWith('Bearer ')).toBe(true)
    expect(klingAuth.split('.').length).toBe(3)
    const kStatus = await window.evaluate(() => (window as any).api.platformsStatus('kling', 'k-1'))
    expect(kStatus.state).toBe('succeeded')
    expect(kStatus.urls[0]).toContain('/out.mp4')
  } finally {
    await window.evaluate(async () => {
      const boot = await (window as any).api.bootstrap()
      await (window as any).api.updateSettings({ platforms: boot.settings.platforms.map((item: any) => item.id === 'minimax' || item.id === 'kling' ? { ...item, enabled: false, mode: item.id === 'kling' ? 'cli' : 'mcp', apiKeyCipher: null } : item) })
    })
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  expect(appErrors).toEqual([])
})
