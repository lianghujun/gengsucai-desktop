import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { apiSubmit } from '../../src/main/platform-adapters'
import type { PlatformConfig, PlatformSubmitInput } from '../../src/shared/platform'

const config: PlatformConfig = {
  id: 'bailian',
  name: '百炼',
  mode: 'api',
  mcpServerId: null,
  cliCommand: '',
  apiBaseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com',
  apiKeyCipher: null,
  region: 'cn',
  enabled: true
}

function stubFetch() {
  const calls: Array<{ url: string; body: any }> = []
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body || '{}')) })
    return new Response(JSON.stringify({ output: { task_id: 'task-1', task_status: 'PENDING' } }), { status: 200 })
  }) as unknown as typeof fetch
  return { calls, fetcher }
}

test('@suite-fast bailian-happywan：本地参考图直接内联，不依赖公网 URL', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bailian-local-'))
  const ref = path.join(dir, 'ref.png')
  const first = path.join(dir, 'first.png')
  fs.writeFileSync(ref, Buffer.from('ref'))
  fs.writeFileSync(first, Buffer.from('first'))
  try {
    const imageCalls: Array<{ url: string; body: any }> = []
    const imageFetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      imageCalls.push({ url: String(input), body: JSON.parse(String(init?.body || '{}')) })
      return new Response(JSON.stringify({ output: { choices: [{ message: { content: [{ image: 'https://cdn.example.com/out.png' }] } }] } }), { status: 200 })
    }) as unknown as typeof fetch
    await apiSubmit(config, 'sk-sp-test', {
      kind: 'image', prompt: '按参考图出正面', referencePaths: [ref], firstFramePath: first, aspectRatio: '9:16'
    } satisfies PlatformSubmitInput, imageFetcher)
    const images = imageCalls[0].body.input.messages[0].content.slice(1).map((item: any) => item.image)
    expect(images).toHaveLength(2)
    expect(images[0]).toMatch(/^data:image\/png;base64,/)
    expect(images[1]).toMatch(/^data:image\/png;base64,/)

    const videoCalls = stubFetch()
    await apiSubmit(config, 'sk-sp-test', {
      prompt: '角色转身', firstFramePath: first
    } satisfies PlatformSubmitInput, videoCalls.fetcher)
    expect(videoCalls.calls[0].body.input.media[0]).toMatchObject({ type: 'first_frame' })
    expect(videoCalls.calls[0].body.input.media[0].url).toMatch(/^data:image\/png;base64,/)

    const refCalls = stubFetch()
    await apiSubmit(config, 'sk-sp-test', {
      prompt: '角色参考', referencePaths: [ref]
    } satisfies PlatformSubmitInput, refCalls.fetcher)
    expect(refCalls.calls[0].body.input.media[0]).toMatchObject({ type: 'reference_image' })
    expect(refCalls.calls[0].body.input.media[0].url).toMatch(/^data:image\/png;base64,/)

    const blocked = stubFetch()
    await expect(apiSubmit(config, 'sk-sp-test', {
      kind: 'image', prompt: '内网参考', referenceUrls: ['http://10.0.0.8/ref.png']
    } satisfies PlatformSubmitInput, blocked.fetcher)).rejects.toThrow('内网地址')
    expect(blocked.calls).toHaveLength(0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast bailian-happywan：默认模型、参考生视频与首尾帧互斥', async () => {
  const frames = stubFetch()
  await apiSubmit(config, 'sk-sp-test', {
    prompt: '人物转身',
    firstFrameUrl: 'https://cdn.example.com/first.png',
    lastFrameUrl: 'https://cdn.example.com/last.png',
    duration: 5,
    resolution: '720P',
    aspectRatio: '16:9'
  } satisfies PlatformSubmitInput, frames.fetcher)
  const frameBody = frames.calls[0].body
  expect(frameBody.model).toBe('happywan')
  expect(frameBody.input.media).toEqual([
    { type: 'first_frame', url: 'https://cdn.example.com/first.png' },
    { type: 'last_frame', url: 'https://cdn.example.com/last.png' }
  ])
  expect(frameBody.parameters).toMatchObject({ duration: 5, resolution: '720P', ratio: '16:9', reference_task_type: 'auto', audio: true, watermark: false })

  const refs = stubFetch()
  await apiSubmit(config, 'sk-sp-test', {
    prompt: '角色参考',
    referenceUrls: ['https://cdn.example.com/ref.png'],
    referenceVideoUrls: ['https://cdn.example.com/ref.mp4'],
    referenceAudioUrls: ['https://cdn.example.com/ref.mp3']
  } satisfies PlatformSubmitInput, refs.fetcher)
  expect(refs.calls[0].body.input.media).toEqual([
    { type: 'reference_image', url: 'https://cdn.example.com/ref.png' },
    { type: 'reference_video', url: 'https://cdn.example.com/ref.mp4' },
    { type: 'reference_audio', url: 'https://cdn.example.com/ref.mp3' }
  ])
  expect(refs.calls[0].body.parameters).toMatchObject({ reference_task_type: 'reference', audio: true })

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'happywan-audio-'))
  const voice = path.join(dir, 'voice.wav')
  fs.writeFileSync(voice, Buffer.from('RIFF0000WAVE'))
  try {
    const local = stubFetch()
    await apiSubmit(config, 'sk-sp-test', {
      prompt: '角色音色',
      referenceAudioPaths: [voice]
    } satisfies PlatformSubmitInput, local.fetcher)
    expect(local.calls[0].body.input.media[0].type).toBe('reference_audio')
    expect(local.calls[0].body.input.media[0].url).toMatch(/^data:audio\/wav;base64,/)
    expect(local.calls[0].body.parameters.audio).toBe(true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }

  const conflict = stubFetch()
  await expect(apiSubmit(config, 'sk-sp-test', {
    prompt: '冲突',
    firstFrameUrl: 'https://cdn.example.com/first.png',
    referenceVideoUrls: ['https://cdn.example.com/ref.mp4']
  } satisfies PlatformSubmitInput, conflict.fetcher)).rejects.toThrow('不能同时使用')
  expect(conflict.calls).toHaveLength(0)
})