import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { test, expect } from '@playwright/test'
import { AI_ASPECT_RATIOS, AI_RESOLUTION_OPTIONS, aiFrameSize, normalizeAiResolution } from '../../src/shared/ai'

const skillDir = path.resolve(__dirname, '../../resources/skills/production-pipeline')

test('@suite-fast ai-formats：画幅与分辨率分开度量', () => {
  expect(AI_ASPECT_RATIOS).toContain('21:9')
  expect(AI_ASPECT_RATIOS).toContain('3:2')
  expect(AI_ASPECT_RATIOS).toContain('2:3')
  expect(AI_ASPECT_RATIOS.length).toBe(8)
  expect(AI_RESOLUTION_OPTIONS.map(item => item.value)).toEqual(['720P', '1080P'])
  expect(normalizeAiResolution('2M')).toBe('1080P')
  expect(normalizeAiResolution('0.5M')).toBe('720P')
  expect(normalizeAiResolution('4K')).toBe('1080P')
  expect(normalizeAiResolution('1080p')).toBe('1080P')
  expect(aiFrameSize('9:16', '720P')).toEqual({ width: 720, height: 1280 })
  expect(aiFrameSize(undefined, '720P')).toEqual({ width: 1280, height: 720 })
  expect(aiFrameSize('16:9', '1080P')).toEqual({ width: 1920, height: 1080 })
  expect(aiFrameSize('21:9', '1080P')).toEqual({ width: 2520, height: 1080 })

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-ai-formats-'))
  try {
    const scene = path.join(dir, 'scene.png')
    const cast = path.join(dir, 'cast.png')
    fs.writeFileSync(scene, Buffer.from('scene'))
    fs.writeFileSync(cast, Buffer.from('cast'))
    const plan = JSON.parse(fs.readFileSync(path.join(skillDir, 'assets/templates/production.example.json'), 'utf8'))
    plan.aspectRatio = '21:9'
    plan.resolution = '2M'
    const output = execFileSync(process.execPath, [path.join(skillDir, 'scripts/video-jobs.mjs')], {
      input: JSON.stringify({ plan, assets: { scenes: { s1: scene }, characters: { c1: { head: cast, front: cast, side: cast, back: cast } } } }),
      encoding: 'utf8',
      timeout: 15000
    })
    const jobs = JSON.parse(output)
    expect(jobs.jobs[0].args.aspect).toBe('21:9')
    expect(jobs.jobs[0].args.resolution).toBe('1080P')
    expect(jobs.jobs[0].args).not.toHaveProperty('megapixels')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})