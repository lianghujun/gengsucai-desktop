import assert from 'node:assert/strict'
import type { EvalCase } from '../types'
import { seedFrame, seedProject, seedResult } from '../support/fixture'
import { assertNoWrites, lastAssistantText } from '../support/assertions'

export const auditReadonly: EvalCase = {
  id: 'audit-readonly',
  title: '只读盘点不改项目',
  stage: '盘点',
  prompt: '检查当前项目离可出片还差什么，只报告，不要修改。',
  setup(ctx) {
    const seed = seedProject(ctx)
    seedFrame(ctx, seed, seed.shotIds[0], 'first')
    seedResult(ctx, seed, seed.shotIds[1], 'video')
    ;(ctx as any).beforeBundle = JSON.stringify(ctx.db.getAiOutlineBundle(seed.projectId))
    ;(ctx as any).beforeCount = ctx.db.count()
    return seed
  },
  steps: () => [
    { tool: 'project_get', args: { sections: ['shots', 'cast'] } },
    { tool: 'shot_progress', args: {} },
    { content: '镜头1已有首帧、缺尾帧；镜头2缺首尾帧但已有视频结果；当前只做盘点，没有改动项目。' }
  ],
  assert(ctx, seed, history) {
    assertNoWrites(history)
    assert.equal(JSON.stringify(ctx.db.getAiOutlineBundle(seed.projectId)), (ctx as any).beforeBundle)
    assert.equal(ctx.db.count(), (ctx as any).beforeCount)
    assert.match(lastAssistantText(history), /缺|首帧|尾帧/)
  }
}