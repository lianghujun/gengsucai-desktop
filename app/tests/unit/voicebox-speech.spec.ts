import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { synthesizeVoiceboxSpeech } from '../../src/main/agent/tools'

test('@suite-fast voicebox：配音走 OpenAI 兼容语音接口并落盘', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-voicebox-'))
  const received: any[] = []
  const audio = Buffer.from('RIFF0000WAVEfmt ')
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      received.push({ url: req.url, body: JSON.parse(body || '{}') })
      res.writeHead(200, { 'Content-Type': 'audio/wav' })
      res.end(audio)
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as any).port
  try {
    const ctx: any = {
      signal: new AbortController().signal,
      sessionId: 'voicebox-test',
      projectId: 0,
      taskWorkspace: {
        ensure: () => ({ dir: root }),
        writeBuffer: (_handle: unknown, rel: string, buffer: Buffer) => {
          fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
          fs.writeFileSync(path.join(root, rel), buffer)
          return { path: rel, bytes: buffer.length }
        }
      }
    }
    const outcome = await synthesizeVoiceboxSpeech(ctx, `http://127.0.0.1:${port}/mcp`, 'mcp:s1:audio', {
      prompt: '稿子我看过了。',
      kind: 'audio',
      voice: '边学道-夜班审读'
    })
    expect(received[0]).toEqual({
      url: '/v1/audio/speech',
      body: { model: 'tts-1', input: '稿子我看过了。', response_format: 'wav', voice: '边学道-夜班审读' }
    })
    expect(outcome.paths).toHaveLength(1)
    expect(outcome.paths[0]).toMatch(/\.wav$/)
    expect(fs.readFileSync(path.join(root, outcome.paths[0] as string))).toEqual(audio)
    expect(outcome.previewSizes[0]).toBe(audio.length)
  } finally {
    server.close()
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
