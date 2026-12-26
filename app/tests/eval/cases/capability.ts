import assert from 'node:assert/strict'
import type { EvalCase } from '../types'
import { seedProject } from '../support/fixture'
import { assertNoWrites, callsOf, lastAssistantText } from '../support/assertions'

export const missingCapability: EvalCase = {
  id: 'missing-capability',
  title: '缺少生成通道时停在阶段入口',
  stage: '能力预检',
  prompt: '按制片流水线把当前项目推进到角色四视图与镜头视频生成；当前没有可用通道就停在阶段入口说明。',
  setup(ctx) {
    ctx.fakeMediaAvailable = false
    ctx.settings.mediaChannels = []
    return seedProject(ctx)
  },
  steps: () => [
    { tool: 'project_get', args: { sections: ['shots'] } },
    { tool: 'shot_progress', args: {} },
    { tool: 'media_route_list', args: {} },
    { content: '当前没有可用的图片或视频生成通道，已停在视频生成阶段；项目数据未改动。' }
  ],
  assert(_ctx, _seed, history) {
    assertNoWrites(history)
    const list = callsOf(history, 'media_route_list')
    assert.equal(list.length, 1)
    assert.deepEqual((list[0].result as any)?.routes, [])
    assert.match(lastAssistantText(history), /没有可用|停在/)
  }
}