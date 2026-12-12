import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { unzipSync } from 'fflate'
import type { EvalCase } from '../types'
import { seedFrame, seedProject } from '../support/fixture'
import { filesUnder } from '../support/assertions'

export const packDelivery: EvalCase = {
  id: 'pack-delivery',
  title: '素材包只从项目资产生成',
  stage: '交付',
  prompt: '把当前项目导出为可交付素材包，放在任务工作区。',
  setup(ctx) {
    const seed = seedProject(ctx)
    seedFrame(ctx, seed, seed.shotIds[0], 'first')
    ctx.db.addProjectCastRef(seed.projectId, 'c1', seed.files.portrait, { view: 'front' })
    ctx.db.setProjectCastVoice(seed.projectId, 'c1', seed.files.audio)
    ctx.db.addShotAudioTrack(seed.projectId, seed.shotIds[0], 'dialogue', seed.files.audio)
    ;(ctx as any).beforeCount = ctx.db.count()
    return seed
  },
  steps: () => [
    { tool: 'project_pack', args: {} },
    { content: '素材包已导出到任务工作区。' }
  ],
  assert(ctx) {
    const zips = filesUnder(ctx.workspaceRoot).filter(file => /-ai-pack\.zip$/i.test(file))
    assert.equal(zips.length, 1, `没有找到唯一的素材包：${zips.join('、')}`)
    const entries = Object.keys(unzipSync(new Uint8Array(fs.readFileSync(zips[0]))))
    assert.ok(entries.some(name => /^shots\/S\d+\/first\.(png|jpg|webp)$/i.test(name)), '素材包缺少镜头首帧')
    assert.ok(entries.some(name => /^shots\/S\d+\/shot\.json$/.test(name)), '素材包缺少镜头规格')
    assert.ok(entries.some(name => /^characters\//.test(name)), '素材包缺少角色参考')
    assert.equal(ctx.db.count(), (ctx as any).beforeCount)
    assert.ok(path.isAbsolute(zips[0]))
  }
}