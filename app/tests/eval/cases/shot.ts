import assert from 'node:assert/strict'
import type { EvalCase } from '../types'
import { seedProject } from '../support/fixture'
import { projectFiles } from '../support/assertions'

export const shotProduction: EvalCase = {
  id: 'shot-production',
  title: '视频优先提交、结果登记与首尾帧自动截取',
  stage: '镜头',
  prompt: '提交镜头1的视频生成，完成后把视频登记为镜头结果。视频必须带场景和角色参考，不要预生成首帧。',
  setup(ctx) {
    ctx.fakePlatformAvailable = true
    ;(ctx as any).beforeCount = ctx.db.count()
    const seed = seedProject(ctx)
    const sceneCast = ctx.db.getAiOutlineBundle(seed.projectId)?.cast.find((role: any) => role.kind === 'scene' && Number(role.sceneNodeId) === Number(seed.sceneId))
    ctx.db.addProjectCastRef(seed.projectId, 'c1', seed.files.portrait, { view: 'head' })
    ctx.db.addProjectCastRef(seed.projectId, 'c1', seed.files.portraitAlt, { view: 'front' })
    ctx.db.addProjectCastRef(seed.projectId, 'c1', seed.files.portrait, { view: 'side' })
    ctx.db.addProjectCastRef(seed.projectId, 'c1', seed.files.portraitAlt, { view: 'back' })
    if (sceneCast) ctx.db.addProjectCastRef(seed.projectId, sceneCast.id, seed.files.portraitAlt)
    return seed
  },
  steps: (seed) => [
    {
      tool: 'media_generate',
      args: { kind: 'video', shotId: seed.shotIds[0], duration: 3, resolution: '720P', aspectRatio: '9:16' }
    },
    { tool: 'media_status', args: { routeId: 'platform:bailian:video', taskId: 'eval-task-1' } },
    { tool: 'shot_result_add', args: { outlineId: seed.shotIds[0], kind: 'video', filePath: seed.files.video } },
    { content: '镜头1视频已提交并登记为项目结果，首尾帧会从视频自动截取。' }
  ],
  assert(ctx, seed, history) {
    assert.equal(ctx.submittedPlatforms.length, 1)
    const submitted = ctx.submittedPlatforms[0]
    assert.equal(submitted.platform, 'bailian')
    assert.equal(submitted.input.kind, 'video')
    assert.equal(submitted.input.duration, 3)
    assert.equal(submitted.input.resolution, '720P')
    assert.equal(submitted.input.aspectRatio, '9:16')
    assert.equal(submitted.input.firstFramePath, undefined)
    assert.ok((submitted.input.referencePaths || []).length >= 2, '提交视频时没有带场景和角色参考')
    const results = ctx.db.shotResults(seed.projectId, seed.shotIds[0])
    assert.ok(results.some((row: any) => row.kind === 'video'), '视频结果没有登记')
    assert.equal(ctx.db.count(), (ctx as any).beforeCount)
    const unexpected = projectFiles(ctx, seed.projectId).filter(file => !/[\\/]frames[\\/]|[\\/]results[\\/]|[\\/]cast-refs[\\/]/.test(file))
    assert.deepEqual(unexpected, [])
  }
}