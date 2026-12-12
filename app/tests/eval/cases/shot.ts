import assert from 'node:assert/strict'
import type { EvalCase } from '../types'
import { seedProject } from '../support/fixture'
import { projectFiles } from '../support/assertions'

export const shotProduction: EvalCase = {
  id: 'shot-production',
  title: '首帧写回、视频提交与结果登记',
  stage: '镜头',
  prompt: '给两个镜头各补一张首帧，提交镜头1的视频生成，完成后把视频登记为镜头结果。',
  setup(ctx) {
    ctx.fakePlatformAvailable = true
    ;(ctx as any).beforeCount = ctx.db.count()
    return seedProject(ctx)
  },
  steps: (seed) => [
    { tool: 'shot_frame_apply', args: { outlineId: seed.shotIds[0], slot: 'first', filePath: seed.files.portrait } },
    { tool: 'shot_frame_apply', args: { outlineId: seed.shotIds[1], slot: 'first', filePath: seed.files.portraitAlt } },
    {
      tool: 'platform_submit',
      args: { platform: 'bailian', kind: 'video', shotId: seed.shotIds[0], duration: 3, resolution: '720P', aspectRatio: '9:16' }
    },
    { tool: 'platform_status', args: { platform: 'bailian', taskId: 'eval-task-1' } },
    { tool: 'shot_result_add', args: { outlineId: seed.shotIds[0], kind: 'video', filePath: seed.files.video } },
    { content: '镜头首帧已即时写回，镜头1视频已提交并登记为项目结果。' }
  ],
  assert(ctx, seed, history) {
    assert.equal(ctx.submittedPlatforms.length, 1)
    const submitted = ctx.submittedPlatforms[0]
    assert.equal(submitted.platform, 'bailian')
    assert.equal(submitted.input.kind, 'video')
    assert.equal(submitted.input.duration, 3)
    assert.equal(submitted.input.resolution, '720P')
    assert.equal(submitted.input.aspectRatio, '9:16')
    assert.ok(/frames[\\/]/.test(String(submitted.input.firstFramePath)), '提交视频时没有带首帧')
    const results = ctx.db.shotResults(seed.projectId, seed.shotIds[0])
    assert.ok(results.some((row: any) => row.kind === 'video'), '视频结果没有登记')
    assert.equal(ctx.db.count(), (ctx as any).beforeCount)
    const unexpected = projectFiles(ctx, seed.projectId).filter(file => !/[\\/]frames[\\/]|[\\/]results[\\/]/.test(file))
    assert.deepEqual(unexpected, [])
  }
}