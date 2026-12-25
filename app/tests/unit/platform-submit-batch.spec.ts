import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { TOOLS } from '../../src/main/agent/tools'
import { mapSchemaMediaArgs } from '../../src/main/platform-adapters'

function fakePlatforms(failPrompt = '') {
  const calls: Array<{ prompt: string; input: any }> = []
  let active = 0
  let peak = 0
  const submit = async (_platform: string, input: any) => {
    active += 1
    peak = Math.max(peak, active)
    try {
      await new Promise(resolve => setTimeout(resolve, 30))
      if (failPrompt && input.prompt.includes(failPrompt)) throw new Error('模拟平台失败')
      calls.push({ prompt: input.prompt, input })
      return { platform: 'bailian', taskId: `task-${calls.length}`, state: 'succeeded', urls: [], message: null, raw: {} }
    } finally {
      active -= 1
    }
  }
  return { calls, submit, peak: () => peak }
}

function context(platforms: any) {
  const settings = {
    agent: { models: [], activeModelId: '', temperature: 0.7 },
    platforms: [{ id: 'bailian', name: '百炼', mode: 'api', mcpServerId: null, cliCommand: 'bl', apiBaseUrl: 'https://example.com', apiKeyCipher: 'cipher', region: 'cn', enabled: true }],
    capabilities: { mcpMediaBindings: [], mcpServers: [] },
    media: { image: null, video: null, audio: null }
  }
  return {
    db: null,
    platforms,
    projectId: 0,
    sessionId: 'session-batch',
    turnId: 'turn-batch',
    settings,
    mediaLocks: { image: null, video: null, audio: null },
    capabilities: { list: () => ({ mcpServers: [] }) },
    refs: [],
    taskWorkspace: null
  } as any
}

test('@suite-fast media-generate-batch：有宽高时不再向 FreeVideo 发送 aspect', () => {
  const schema = {
    type: 'object',
    properties: {
      prompt: { type: 'string' },
      width: { type: 'integer' },
      height: { type: 'integer' },
      aspect: { type: 'string' },
      model: { type: 'string' }
    }
  }
  const args = mapSchemaMediaArgs(schema, { prompt: 'a gray cube', kind: 'image', aspectRatio: '16:9', model: 'qwen-image-2.1-turbo' })
  expect(args).toMatchObject({ prompt: 'a gray cube', width: 1280, height: 720, model: 'qwen-image-2.1-turbo' })
  expect(args.aspect).toBeUndefined()

  const aspectOnly = mapSchemaMediaArgs({ type: 'object', properties: { prompt: { type: 'string' }, aspect: { type: 'string' } } }, { prompt: 'x', kind: 'image', aspectRatio: '16:9' })
  expect(aspectOnly.aspect).toBe('16:9')
})

test('@suite-fast media-generate-batch：同一视图多角色一次提交并按并发上限执行', async () => {
  const platforms = fakePlatforms()
  const tool = TOOLS.find(item => item.name === 'media_generate')!
  const batch = Array.from({ length: 6 }, (_, index) => ({
    label: `角色${index + 1} 正面`,
    prompt: `角色${index + 1} 正面`,
    referenceUrls: [`https://cdn.example.com/ref-${index + 1}.png`]
  }))
  const result = await tool.run(context(platforms), { kind: 'image', aspectRatio: '9:16', batch })
  expect(platforms.calls).toHaveLength(6)
  expect(platforms.peak()).toBeGreaterThan(1)
  expect(platforms.peak()).toBeLessThanOrEqual(3)
  expect(result.summary).toContain('成功 6')
  expect(result.changed?.created).toHaveLength(6)
  expect((result.data as any).count).toBe(6)
  expect((result.data as any).routeId).toBe('platform:bailian:image')
})

test('@suite-fast media-generate-batch：单个任务失败不拖垮整批', async () => {
  const platforms = fakePlatforms('第2个')
  const tool = TOOLS.find(item => item.name === 'media_generate')!
  const batch = [
    { label: '第1个', prompt: '第1个 正面', referenceUrls: ['https://cdn.example.com/1.png'] },
    { label: '第2个', prompt: '第2个 正面', referenceUrls: ['https://cdn.example.com/2.png'] },
    { label: '第3个', prompt: '第3个 正面', referenceUrls: ['https://cdn.example.com/3.png'] }
  ]
  const result = await tool.run(context(platforms), { kind: 'image', batch })
  expect(result.summary).toContain('成功 2')
  expect(result.summary).toContain('失败 1')
  expect(result.warnings?.[0]).toContain('第 2 个任务')
  expect(result.changed?.created).toHaveLength(2)
})

test('@suite-fast media-generate-batch：镜头视频按显式 refs 带场景与角色参考', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-video-refs-'))
  try {
    fs.mkdirSync(path.join(dir, 'cast'), { recursive: true })
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64')
    for (const name of ['head.png', 'front.png', 'side.png', 'back.png', 'scene.png']) fs.writeFileSync(path.join(dir, 'cast', name), png)
    const platforms = fakePlatforms()
    const tool = TOOLS.find(item => item.name === 'media_generate')!
    const project = {
      project: { resolution: '720P', aspectRatio: '16:9' },
      nodes: [{ id: 2, parentId: null, kind: 'scene' }, { id: 10, parentId: 2, kind: 'shot' }],
      shots: [{
        outlineId: 10,
        title: '工位抬头',
        durationMs: 5000,
        positivePrompt: '中景。边学道坐在工位前抬头。站位：边学道坐画面左侧工位，面朝通道。',
        refs: [{ kind: 'cast', id: 'c1', label: '边学道', view: 'head' }],
        dialogueLines: [],
        direction: {}
      }],
      assets: [],
      cast: [
        { id: 'scene-2', name: '审读区', kind: 'scene', sceneNodeId: 2, refs: [{ relPath: 'cast/scene.png' }] },
        {
          id: 'c1', name: '边学道', kind: 'role',
          refs: [
            { relPath: 'cast/head.png', view: 'head' },
            { relPath: 'cast/front.png', view: 'front' },
            { relPath: 'cast/side.png', view: 'side' },
            { relPath: 'cast/back.png', view: 'back' }
          ]
        }
      ]
    }
    const ctx = {
      ...context(platforms),
      projectId: 1,
      db: {
        root: dir,
        getAiOutlineBundle: () => project,
        getAiProject: () => ({
          id: 1,
          name: '镜头视频参考', projectType: 'short-drama', targetModel: '', aspectRatio: '16:9', resolution: '720P', note: null,
          chatModelId: '', imageRouteId: null, videoRouteId: 'platform:bailian:video', audioRouteId: null,
          videoPromptProfile: 'generic', videoAudioMode: 'native', script: null, seriesId: null, episodeNo: null,
          createdAt: '', updatedAt: '', assetCount: 0, shotCount: 1
        }),
        updateAiProjectRuntimeConfig: () => null,
        assetAbsPath: () => null,
        projectShotResultRows: () => [],
        review: { list: () => [], getLatest: () => null },
        edit: { renderState: () => ({ final: null, preview: null }) },
        db: { prepare: () => ({ all: () => [], get: () => undefined }) }
      }
    } as any

    await tool.run(ctx, { kind: 'video', shotId: 10, duration: 5 })
    expect(platforms.calls).toHaveLength(1)
    const input = platforms.calls[0].input
    expect(String(input.prompt)).toContain('边学道(<Picture 2>)坐在工位前抬头')
    expect(String(input.prompt)).toContain('Reference pictures: <Picture 1> = scene reference; <Picture 2> = character reference (head view)')
    const refs = String((input.referencePaths || []).join('\n'))
    expect(refs).toContain('scene.png')
    expect(refs).toContain('head.png')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
