import { test, expect } from '@playwright/test'
import { jimengCliArgs, jimengOutcome } from '../../src/main/platform-adapters'

test('jimeng-cli-contract：命令组装与结果解析', async () => {
  const text = jimengCliArgs({ prompt: '海边日落', duration: 5, aspectRatio: '16:9', resolution: '720P' })
  expect(text[0]).toBe('text2video')
  expect(text).toContain('--prompt=海边日落')
  expect(text).toContain('--duration=5')
  expect(text).toContain('--ratio=16:9')
  expect(text).toContain('--video_resolution=720p')
  expect(text).toContain('--poll=0')
  expect(text).not.toContain('--image=')

  const image = jimengCliArgs({ prompt: '推进', firstFramePath: 'C:\\素材\\first.png', duration: 4 })
  expect(image[0]).toBe('image2video')
  expect(image).toContain('--image=C:\\素材\\first.png')
  expect(image.some(item => item.startsWith('--ratio='))).toBe(false)

  const frames = jimengCliArgs({ prompt: '过渡', firstFramePath: '/tmp/a.png', lastFramePath: '/tmp/b.png' })
  expect(frames[0]).toBe('frames2video')
  expect(frames).toContain('--first=/tmp/a.png')
  expect(frames).toContain('--last=/tmp/b.png')

  const multi = jimengCliArgs({ prompt: '多参考', referencePaths: ['/tmp/a.png', '/tmp/b.png'], audioPath: '/tmp/a.mp3', aspectRatio: '9:16' })
  expect(multi[0]).toBe('multimodal2video')
  expect(multi).toContain('--image=/tmp/a.png')
  expect(multi).toContain('--image=/tmp/b.png')
  expect(multi).toContain('--audio=/tmp/a.mp3')
  expect(multi).toContain('--ratio=9:16')

  const success = jimengOutcome({ submit_id: 's1', gen_status: 'success', result: 'https://cdn.example.com/v.mp4' })
  expect(success.taskId).toBe('s1')
  expect(success.state).toBe('succeeded')
  expect(success.urls).toEqual(['https://cdn.example.com/v.mp4'])

  const pending = jimengOutcome({ submit_id: 's2', gen_status: 'running' })
  expect(pending.state).toBe('processing')
  const failed = jimengOutcome({ submit_id: 's3', gen_status: 'fail', fail_reason: 'not vip' })
  expect(failed.state).toBe('failed')
  expect(failed.message).toBe('not vip')
})