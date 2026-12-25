import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { buildMediaRoutes, resolveMediaRoute } from '../../src/main/agent/media-routes'
import { alignVoiceBindings, freeVideoAudioBindings, hasFreeVideoMedia, mergeFreeVideoMedia } from '../../src/main/platform-adapters'
import { TOOLS, watchFreeVideoJob } from '../../src/main/agent/tools'
import { normalizeResult } from '../../src/main/capabilities/mcp'
import { EMPTY_MEDIA_DEFAULTS, EMPTY_MEDIA_LOCKS, buildReferenceLegend, enabledMcpTools, resolveVideoTagAdapterPrompt, uniquePlatformChannels, validateFreeVideoVideoPrompt } from '../../src/shared/media'
import { thinkingRequestParams, thinkingLevelFromLegacy } from '../../src/shared/agent'

function model(id: string, video: boolean, keyCipher: string | null = 'cipher') {
  return {
    id, name: id, api: 'openai', baseUrl: 'https://example.com/v1', model: id, keyCipher,
    contextWindow: 0, maxOutputTokens: 0, vision: true,
    mediaProtocol: 'bailian', outputs: { image: false, video, audio: false },
    thinking: { enabled: false, param: '', value: '' }
  }
}

test('@suite-fast media-routes：模型通道按输出声明生成，固定通道失败即停，自动模式回退并说明', async () => {
  const settings: any = {
    agent: { models: [model('vid-a', true), model('vid-locked', true, null)] },
    platforms: [],
    capabilities: { mcpMediaBindings: [], mcpServers: [] },
    media: { ...EMPTY_MEDIA_DEFAULTS }
  }
  const routes = buildMediaRoutes(settings, null)
  expect(routes.map(route => route.id)).toEqual(['model:vid-a:video', 'model:vid-locked:video'])
  const available = routes.filter(route => route.available)
  expect(available).toHaveLength(1)

  const auto = resolveMediaRoute('video', routes, { ...EMPTY_MEDIA_LOCKS, video: null }, { ...EMPTY_MEDIA_DEFAULTS, video: 'model:vid-locked:video' })
  expect(auto.route.id).toBe('model:vid-a:video')
  expect(auto.switchedFrom?.id).toBe('model:vid-locked:video')
  expect(auto.switchReason).toContain('密钥未配置')

  expect(() => resolveMediaRoute('video', routes, { ...EMPTY_MEDIA_LOCKS, video: 'model:vid-locked:video' }, EMPTY_MEDIA_DEFAULTS))
    .toThrow('不可用')
  expect(() => resolveMediaRoute('video', routes, { ...EMPTY_MEDIA_LOCKS, video: 'model:vid-a:video' }, EMPTY_MEDIA_DEFAULTS, 'model:vid-locked:video'))
    .toThrow('不能改用其它通道')
  const locked = resolveMediaRoute('video', routes, { ...EMPTY_MEDIA_LOCKS, video: 'model:vid-a:video' }, EMPTY_MEDIA_DEFAULTS)
  expect(locked.auto).toBe(false)
})

test('@suite-fast media-routes：通道按能力添加，MCP 工具由通道显式选择，未选即不可用', async () => {
  const tools = [
    {
      name: 'generate_image', description: '生图', permission: 'write',
      inputSchema: { type: 'object', properties: { prompt: { type: 'string' }, images: { type: 'array', items: { type: 'string' } } }, required: ['prompt'] }
    },
    {
      name: 'poll', description: '查询任务', permission: 'read',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } } }
    }
  ]
  const servers = [{ id: 's1', name: '示例服务器', enabled: true, loaded: true, tools }]
  const settings: any = {
    agent: { models: [] },
    platforms: [],
    mediaChannels: [
      { id: 'mcp:s1', name: '示例通道', transport: 'mcp', vendor: null, mcpServerId: 's1', kinds: ['image', 'video'], enabled: true, tools: { image: 'generate_image' }, statusTool: null, taskIdField: null, protocol: 'generic' }
    ],
    media: { ...EMPTY_MEDIA_DEFAULTS }
  }
  const routes = buildMediaRoutes(settings, { builtinToolCount: 0, builtinTools: [], skills: [], mcpServers: servers } as any)
  const image = routes.find(route => route.id === 'mcp:s1:image')
  expect(image?.available).toBe(true)
  expect(image?.detail).toContain('generate_image')
  const video = routes.find(route => route.id === 'mcp:s1:video')
  expect(video?.available).toBe(false)
  expect(video?.reason).toContain('未为视频选择 MCP 工具')
})

test('@suite-fast media-routes：VoiceBox 通道按语音协议走 OpenAI 兼容接口', async () => {
  const tools = [
    {
      name: 'voicebox_speak', description: 'Speak text in a Voicebox voice profile.',
      inputSchema: { type: 'object', properties: { text: { type: 'string' }, profile: { type: 'string' } }, required: ['text'] }
    },
    {
      name: 'voicebox_design_voice', description: 'Create a new voice from a text description and save it as a voice profile.',
      inputSchema: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' } }, required: ['name', 'description'] }
    },
    {
      name: 'voicebox_clone_voice', description: 'Clone a voice from a reference clip and save it as a voice profile. One speaker works best.',
      inputSchema: { type: 'object', properties: { name: { type: 'string' }, audio_path: { type: 'string' } }, required: ['name'] }
    }
  ]
  const settings: any = {
    agent: { models: [] },
    platforms: [],
    mediaChannels: [
      { id: 'mcp:s1', name: 'VoiceBox', transport: 'mcp', vendor: null, mcpServerId: 's1', kinds: ['audio'], enabled: true, tools: {}, statusTool: null, taskIdField: null, protocol: 'voicebox' }
    ],
    media: { ...EMPTY_MEDIA_DEFAULTS }
  }
  const routes = buildMediaRoutes(settings, { builtinToolCount: 0, builtinTools: [], skills: [], mcpServers: [{ id: 's1', name: 'voicebox', enabled: true, loaded: true, tools }] } as any)
  const audio = routes.find(route => route.id === 'mcp:s1:audio')
  expect(audio?.available).toBe(true)
  expect(audio?.detail).toContain('v1/audio/speech')
})

test('@suite-fast media-routes：同一厂商只保留一条平台通道，MCP 禁用工具不参与认领', () => {
  const channels: any[] = [
    { id: 'vendor:bailian:api', name: '百炼 API', transport: 'api', vendor: 'bailian', mcpServerId: null, kinds: ['image'], enabled: true },
    { id: 'mcp:s1', name: 'FreeVideo', transport: 'mcp', vendor: null, mcpServerId: 's1', kinds: ['video'], enabled: true },
    { id: 'vendor:bailian:cli', name: '百炼 CLI', transport: 'cli', vendor: 'bailian', mcpServerId: null, kinds: ['image'], enabled: true }
  ]
  expect(uniquePlatformChannels(channels, { bailian: 'cli' }).map(channel => channel.id)).toEqual(['vendor:bailian:cli', 'mcp:s1'])
  expect(uniquePlatformChannels(channels, { bailian: 'api' }).map(channel => channel.id)).toEqual(['vendor:bailian:api', 'mcp:s1'])

  const tools = [
    { name: 'freevideo_generate_image', description: '生图', inputSchema: { type: 'object', properties: { prompt: { type: 'string' } } } },
    { name: 'freevideo_generate', description: '生视频', inputSchema: { type: 'object', properties: { prompt: { type: 'string' } } } }
  ]
  const enabled = enabledMcpTools(tools, ['freevideo_generate'])
  expect(enabled.map(tool => tool.name)).toEqual(['freevideo_generate'])
})

test('@suite-fast media-routes：接口与 CLI 通道按厂商配置判断可用性，模型通道不受影响', async () => {
  const settings: any = {
    agent: { models: [model('vid-a', true)] },
    platforms: [
      { id: 'bailian', name: '百炼', mode: 'api', apiBaseUrl: 'https://example.com', apiKeyCipher: 'cipher', cliCommand: 'bl', mcpServerId: null, enabled: true },
      { id: 'kling', name: '可灵', mode: 'cli', apiBaseUrl: '', apiKeyCipher: null, cliCommand: 'kling-不存在的命令', mcpServerId: null, enabled: true }
    ],
    mediaChannels: [
      { id: 'vendor:bailian:api', name: '百炼主力', transport: 'api', vendor: 'bailian', mcpServerId: null, kinds: ['image', 'video', 'audio'], enabled: true },
      { id: 'vendor:kling:cli', name: '可灵 CLI', transport: 'cli', vendor: 'kling', mcpServerId: null, kinds: ['video'], enabled: true }
    ],
    media: { ...EMPTY_MEDIA_DEFAULTS }
  }
  const routes = buildMediaRoutes(settings, null)
  expect(routes.filter(route => route.id.startsWith('platform:bailian:')).map(route => route.kind)).toEqual(['image', 'video', 'audio'])
  expect(routes.find(route => route.id === 'platform:bailian:image')?.name).toBe('百炼主力')
  expect(routes.find(route => route.id === 'platform:bailian:image')?.available).toBe(true)
  expect(routes.find(route => route.id === 'platform:kling:video')?.available).toBe(false)
  expect(routes.find(route => route.id === 'platform:kling:video')?.reason).toContain('未找到 CLI')
  expect(routes.find(route => route.id === 'model:vid-a:video')).toBeTruthy()
})

test('@suite-fast media-routes：平台配置停用或接入方式不一致时不报可用', () => {
  const settings: any = {
    agent: { models: [] },
    platforms: [
      { id: 'bailian', name: '百炼', mode: 'api', apiBaseUrl: 'https://example.com', apiKeyCipher: 'cipher', cliCommand: 'bl', mcpServerId: null, enabled: false },
      { id: 'kling', name: '可灵', mode: 'api', apiBaseUrl: '', apiKeyCipher: null, cliCommand: 'kling', mcpServerId: null, enabled: true }
    ],
    mediaChannels: [
      { id: 'vendor:bailian:api', name: '百炼', transport: 'api', vendor: 'bailian', mcpServerId: null, kinds: ['image'], enabled: true },
      { id: 'vendor:kling:cli', name: '可灵 CLI', transport: 'cli', vendor: 'kling', mcpServerId: null, kinds: ['video'], enabled: true }
    ],
    media: { ...EMPTY_MEDIA_DEFAULTS }
  }
  const routes = buildMediaRoutes(settings, null)
  const bailian = routes.find(route => route.id === 'platform:bailian:image')
  expect(bailian?.available).toBe(false)
  expect(bailian?.reason).toContain('平台配置已停用')
  const kling = routes.find(route => route.id === 'platform:kling:video')
  expect(kling?.available).toBe(false)
  expect(kling?.reason).toContain('接入方式不一致')
})

test('@suite-fast media-routes：思考强度按接口厂商映射，自定义参数原样保留', async () => {
  const modelOf = (overrides: Record<string, unknown> = {}) => ({
    id: 'm', name: 'm', api: 'openai', baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    model: 'deepseek-v4.1-flash-1017', keyCipher: null, contextWindow: 0, maxOutputTokens: 8192, vision: false,
    mediaProtocol: 'openai', outputs: { image: false, video: false, audio: false },
    thinking: { enabled: true, param: '', value: '', level: 'medium' }, ...overrides
  }) as any
  expect(thinkingRequestParams(modelOf())).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'high' })
  expect(thinkingRequestParams(modelOf({ thinking: { enabled: true, param: '', value: '', level: 'max' } }))).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'max' })
  expect(thinkingRequestParams(modelOf({ thinking: { enabled: false, param: '', value: '', level: 'off' } }))).toEqual({ thinking: { type: 'disabled' } })
  expect(thinkingRequestParams(modelOf({ baseUrl: 'https://api.deepseek.com', thinking: { enabled: true, param: '', value: '', level: 'high' } }))).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'high' })
  expect(thinkingRequestParams(modelOf({ baseUrl: 'https://api.deepseek.com', thinking: { enabled: false, param: '', value: '', level: 'off' } }))).toEqual({ thinking: { type: 'disabled' } })
  expect(thinkingRequestParams(modelOf({ model: 'qwen3-max', maxOutputTokens: 4096, thinking: { enabled: true, param: '', value: '', level: 'high' } }))).toEqual({ enable_thinking: true, thinking_budget: 2048 })
  expect(thinkingRequestParams(modelOf({ api: 'anthropic', baseUrl: 'https://api.anthropic.com', maxOutputTokens: 4096, thinking: { enabled: true, param: '', value: '', level: 'max' } }))).toEqual({ thinking: { type: 'enabled', budget_tokens: 2048 } })
  expect(thinkingRequestParams(modelOf({ thinking: { enabled: true, param: 'enable_thinking', value: 'true', level: 'custom' } }))).toEqual({ enable_thinking: true })
  expect(thinkingLevelFromLegacy({ enabled: true, param: 'thinking', value: '{"type":"enabled","budget_tokens":2048}' })).toBe('medium')
})

test('@suite-fast media-routes：FreeVideo 首尾帧与参考图进入 media，空媒体不算引用', () => {
  const merged = mergeFreeVideoMedia({
    first: { from_job: 'j0123456789ab', frame: 'last' },
    references: [{ path: 'D:/old.png' }]
  }, {
    prompt: 'x',
    firstFramePath: 'D:/first.png',
    lastFramePath: 'D:/last.png',
    referencePaths: ['D:/old.png', 'D:/new.png'],
    referenceVideoUrls: ['https://example.com/ref.mp4'],
    referenceAudioPaths: ['D:/voice.wav'],
    references: [{ kind: 'audio', path: 'D:/voice.wav', use: 'original' }]
  })
  expect(merged.first).toEqual({ from_job: 'j0123456789ab', frame: 'last' })
  expect(merged.last).toEqual({ path: 'D:/last.png' })
  expect(merged.references).toEqual([
    { path: 'D:/old.png' },
    { path: 'D:/new.png' },
    { path: 'https://example.com/ref.mp4' },
    { path: 'D:/voice.wav', use: 'original' }
  ])
  const aligned = alignVoiceBindings([{ name: '边学道', castId: 'c1', path: 'D:/voice.wav' }], {
    referenceAudioPaths: ['D:/first-unbound.wav', 'D:/voice.wav'],
    references: []
  })
  expect(aligned).toEqual([{ name: '边学道', castId: 'c1', path: 'D:/voice.wav', audioIndex: 2 }])
  expect(freeVideoAudioBindings({ references: [{ path: 'D:/first-unbound.wav', use: 'reference' }, { path: 'D:/voice.wav', use: 'reference' }] }, aligned))
    .toEqual([{ audioIndex: 2, name: '边学道', path: 'D:/voice.wav', castId: 'c1' }])
  expect(hasFreeVideoMedia(merged)).toBe(true)
  expect(hasFreeVideoMedia({})).toBe(false)
  expect(hasFreeVideoMedia({ references: [] })).toBe(false)
  expect(hasFreeVideoMedia({ first: { path: '' } })).toBe(false)
})

test('@suite-fast media-routes：FreeVideo 视频投递带首帧，空媒体直接拒绝 t2va', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-freevideo-media-'))
  try {
    const first = path.join(dir, 'first.png')
    fs.writeFileSync(first, Buffer.from('fake-png'))
    const calls: Array<{ serverId: string; tool: string; args: any }> = []
    const server = {
      id: 's1', name: 'FreeVideo', enabled: true, loaded: true,
      enabledTools: ['freevideo_generate'],
      tools: [{
        name: 'freevideo_generate',
        description: 'Generate a video from a prompt and optional images.',
        inputSchema: { type: 'object', properties: { prompt: { type: 'string' }, media: { type: 'object' } } }
      }]
    }
    const settings: any = {
      agent: { models: [], autonomy: 'auto' },
      platforms: [],
      mediaChannels: [{
        id: 'mcp:s1', name: 'FreeVideo', transport: 'mcp', vendor: null,
        mcpServerId: 's1', kinds: ['video'], enabled: true,
        tools: { video: 'freevideo_generate' }, statusTool: null, taskIdField: null, protocol: 'freevideo'
      }],
      media: { image: null, video: 'mcp:s1:video', audio: null }
    }
    const ctx: any = {
      db: null, projectId: 0, sessionId: 's1', turnId: 't1', settings,
      mediaLocks: { image: null, video: null, audio: null }, refs: [],
      capabilities: {
        list: () => ({ mcpServers: [server] }),
        loadMcp: async () => {},
        callMcp: async (serverId: string, tool: string, args: any) => {
          calls.push({ serverId, tool, args })
          return {
            isError: false,
            text: 'submitted',
            data: {
              id: 'j0123456789ab',
              status: 'running',
              spec: { task: args.media?.first ? 'i2va' : 't2va', media: args.media }
            }
          }
        }
      }
    }
    const tool = TOOLS.find(item => item.name === 'media_generate')!
    const finalPrompt = 'integrated_multimodal_description: A man walks in.\n\noverall_soundscape: Quiet footsteps.\n\nnon_diegetic_music: N/A'
    const result = await tool.run(ctx, { kind: 'video', prompt: finalPrompt, firstFramePath: first })
    expect(calls).toHaveLength(1)
    expect(calls[0].tool).toBe('freevideo_generate')
    expect(calls[0].args.media.first).toEqual({ path: first })
    expect((result.data as any).jobId).toBe('j0123456789ab')

    await tool.run(ctx, { kind: 'video', prompt: finalPrompt, media: { first: { path: first }, references: [{ path: first }] } })
    expect(calls).toHaveLength(2)
    expect(calls[1].args.media.first).toEqual({ path: first })
    expect(calls[1].args.media.references?.length).toBeGreaterThanOrEqual(1)

    await expect(tool.run(ctx, { kind: 'video', prompt: finalPrompt })).rejects.toThrow('纯文本 t2va')
    const mcp = TOOLS.find(item => item.name === 'mcp_call')!
    await expect(mcp.run(ctx, { serverId: 's1', tool: 'freevideo_generate', arguments: { prompt: 'A man walks in.' } })).rejects.toThrow('必须通过 media_generate')
    expect(calls).toHaveLength(2)

    const resumeCalls: string[] = []
    let pollCount = 0
    const fakeCapability: any = {
      callMcp: async (_serverId: string, tool: string) => {
        resumeCalls.push(tool)
        if (tool === 'freevideo_resume') return { isError: false, text: 'resumed', data: { id: 'j0123456789ab', status: 'running' } }
        pollCount += 1
        return pollCount === 1
          ? { isError: false, text: 'failed', data: { id: 'j0123456789ab', status: 'failed', error: 'GPU 中断' } }
          : { isError: false, text: 'succeeded', data: { id: 'j0123456789ab', status: 'succeeded' } }
      }
    }
    const details: string[] = []
    const settled = await watchFreeVideoJob(fakeCapability, 's1', 'j0123456789ab', {
      signal: new AbortController().signal,
      update: (_progress, detail) => { if (detail) details.push(detail) }
    })
    expect(settled.status).toBe('succeeded')
    expect(resumeCalls).toEqual(['freevideo_job', 'freevideo_resume', 'freevideo_job'])
    expect(details.some(text => text.includes('自动续跑 1/2'))).toBe(true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast media-routes：FreeVideo 把带帧任务降级成 t2va 时取消并报错', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-freevideo-t2va-'))
  try {
    const first = path.join(dir, 'first.png')
    fs.writeFileSync(first, Buffer.from('fake-png'))
    const calls: Array<{ tool: string; args: any }> = []
    const server = {
      id: 's1', name: 'FreeVideo', enabled: true, loaded: true,
      enabledTools: ['freevideo_generate', 'freevideo_cancel'],
      tools: [
        { name: 'freevideo_generate', description: 'Generate a video from a prompt and optional images.', inputSchema: { type: 'object', properties: { prompt: { type: 'string' }, media: { type: 'object' } } } },
        { name: 'freevideo_cancel', description: 'Cancel a job.', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } }
      ]
    }
    const settings: any = {
      agent: { models: [], autonomy: 'auto' },
      platforms: [],
      mediaChannels: [{ id: 'mcp:s1', name: 'FreeVideo', transport: 'mcp', vendor: null, mcpServerId: 's1', kinds: ['video'], enabled: true, tools: { video: 'freevideo_generate' }, statusTool: null, taskIdField: null, protocol: 'freevideo' }],
      media: { image: null, video: 'mcp:s1:video', audio: null }
    }
    const ctx: any = {
      db: null, projectId: 0, sessionId: 's1', turnId: 't1', settings,
      mediaLocks: { image: null, video: null, audio: null }, refs: [],
      capabilities: {
        list: () => ({ mcpServers: [server] }),
        loadMcp: async () => {},
        callMcp: async (_serverId: string, tool: string, args: any) => {
          calls.push({ tool, args })
          if (tool === 'freevideo_cancel') return { isError: false, text: 'cancelled', data: { id: args.id, status: 'cancelled' } }
          return { isError: false, text: 'submitted', data: { id: 'j0123456789ab', status: 'running', spec: { task: 't2va', media: args.media } } }
        }
      }
    }
    const tool = TOOLS.find(item => item.name === 'media_generate')!
    await expect(tool.run(ctx, { kind: 'video', prompt: 'integrated_multimodal_description: A man walks in.\n\noverall_soundscape: Quiet footsteps.\n\nnon_diegetic_music: N/A', firstFramePath: first })).rejects.toThrow('降级为纯文本 t2va')
    expect(calls.find(item => item.tool === 'freevideo_cancel')?.args.id).toBe('j0123456789ab')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast media-routes：参考图图例按顺序绑定角色，图片用 image N，视频用 Picture N', () => {
  const refs = [
    { name: '边学道', kind: 'role', view: 'front' },
    { name: '宋明', kind: 'role', view: 'front' },
    { name: '头戴式耳机', kind: 'prop' }
  ]
  const image = buildReferenceLegend(refs, 'image')
  expect(image).toContain('image 1 = 边学道')
  expect(image).toContain('image 2 = 宋明')
  expect(image).toContain('image 3 = 头戴式耳机')
  expect(image).toContain('不要把同一张脸套到两个人物身上')
  const video = buildReferenceLegend(refs, 'video', 2)
  expect(video).toContain('<Picture 2> = character reference (front view)')
  expect(video).toContain('<Picture 4> = prop reference')
  expect(video).toContain('keep different people\'s faces distinct')
  expect(buildReferenceLegend([refs[0]], 'image')).toBe('')
})

test('@suite-fast media-routes：FreeVideo 终稿校验拦截缺段与中文正文，native 要求台词与 timing', () => {
  const invalid = validateFreeVideoVideoPrompt('Medium shot of a man at a window. 人物开口说话：你来了。', { audioMode: 'native', dialogueLines: [{ text: '你来了。' }] })
  expect(invalid.ok).toBe(false)
  expect(invalid.errors.join('\n')).toContain('缺少 FreeVideo 段名')

  const native = validateFreeVideoVideoPrompt('integrated_multimodal_description: A man in <Picture 边学道> sits at a desk; (S1) says: <d>[Chinese] 你来了</d>.\n\noverall_soundscape: Rain on the window.\n\nnon_diegetic_music: N/A\n\nDialogue timing: first line starts at 0.3s.', {
    audioMode: 'native',
    dialogueLines: [{ speaker: '边学道', text: '你来了', startMs: 300 }]
  })
  expect(native.ok, native.errors.join('\n')).toBe(true)
  expect(native.nativeDialogue).toBe(true)

  const missing = validateFreeVideoVideoPrompt('integrated_multimodal_description: A man sits at a desk.\n\noverall_soundscape: Rain on the window.\n\nnon_diegetic_music: N/A', {
    audioMode: 'native',
    dialogueLines: [{ text: '你来了', startMs: 0 }]
  })
  expect(missing.ok).toBe(false)
  expect(missing.errors.join('\n')).toContain('缺少 <d>')
})

test('@suite-fast media-routes：FreeVideo 只支持原生声与标签适配只换编号与图例', () => {
  const native = validateFreeVideoVideoPrompt('integrated_multimodal_description: Empty newsroom at night, fluorescent tubes humming.\n\noverall_soundscape: Quiet fluorescent hum and distant traffic.\n\nnon_diegetic_music: Low room-tone drone', { audioMode: 'native' })
  expect(native.ok, native.errors.join('\n')).toBe(true)
  expect(native.nativeDialogue).toBe(false)

  const noMode = validateFreeVideoVideoPrompt('integrated_multimodal_description: Medium shot of a man at a window.\n\noverall_soundscape: Quiet room tone.\n\nnon_diegetic_music: N/A', {})
  expect(noMode.ok).toBe(false)
  expect(noMode.errors.join('\n')).toContain('尚未绑定视频原声')

  const adapted = resolveVideoTagAdapterPrompt('integrated_multimodal_description: <Picture 边学道> sits in <Picture 审读区>; <Audio 边学道> speaks.\n\noverall_soundscape: Quiet.\n\nnon_diegetic_music: N/A', {
    refs: [{ name: '审读区', label: '审读区', kind: 'scene' }, { name: '边学道', label: '边学道', kind: 'cast', view: 'front' }],
    audioBindings: [{ name: '边学道', castId: 'c1' }],
    tagSyntax: { image: '<Picture {n}>', video: '<Video {n}>', audio: '<Audio {n}>' },
    startIndex: 2
  })
  expect(adapted.errors).toEqual([])
  expect(adapted.prompt).toContain('<Picture 3> sits in <Picture 2>')
  expect(adapted.prompt).toContain('<Audio 1> speaks')
  expect(adapted.prompt).toContain('Reference pictures: <Picture 2> = scene reference; <Picture 3> = character reference (front view).')
})

test('@suite-fast media-routes：MCP 错误结果保留 structuredContent 任务对象', () => {
  const result = normalizeResult({
    content: [{ type: 'text', text: 'FreeVideo job failed: no memory' }],
    structuredContent: { id: 'j0123456789ab', status: 'failed', error: { code: 'no_memory', message: 'Not enough memory' } },
    isError: true
  })
  expect(result.isError).toBe(true)
  expect((result.data as any).id).toBe('j0123456789ab')
  expect((result.data as any).status).toBe('failed')

  const ok = normalizeResult({
    content: [{ type: 'text', text: JSON.stringify({ id: 'j0123456789ab', status: 'succeeded' }) }],
    structuredContent: { id: 'jffffffffffff' }
  })
  expect((ok.data as any).id).toBe('j0123456789ab')
})
