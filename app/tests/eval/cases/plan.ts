import assert from 'node:assert/strict'
import type { EvalCase } from '../types'
import { seedFrame, seedProject } from '../support/fixture'
import { assertScriptOk, toolCalls } from '../support/assertions'

export const planWriteback: EvalCase = {
  id: 'plan-writeback',
  title: '计划构建、校验与写回',
  stage: '计划',
  prompt: '按制片流水线把当前项目整理成可执行计划，校验通过后写回项目。',
  setup(ctx) {
    const seed = seedProject(ctx)
    seedFrame(ctx, seed, seed.shotIds[0], 'first')
    seedFrame(ctx, seed, seed.shotIds[1], 'first', seed.files.portraitAlt)
    return seed
  },
  steps: (seed) => [
    { tool: 'project_export', args: {} },
    { tool: 'skill_run_script', args: { skill: 'production-pipeline', script: 'plan-build', args: {} } },
    {
      tool: 'skill_run_script',
      args: {
        skill: 'production-pipeline',
        script: 'plan-patch',
        args: { patch: { shots: { E1S1K1: { video: { prompt: '近景，主角抬头看镜头' } } } } }
      }
    },
    { tool: 'skill_run_script', args: { skill: 'production-pipeline', script: 'plan-lint', args: {} } },
    {
      tool: 'outline_shot_update',
      args: { outlineId: seed.shotIds[0], patch: { positivePrompt: '近景，主角抬头看镜头' } }
    },
    { content: '计划已构建并通过校验，镜头剧本已写回项目。' }
  ],
  assert(ctx, seed, history) {
    assertScriptOk(history, 'plan-build')
    assertScriptOk(history, 'plan-patch')
    assertScriptOk(history, 'plan-lint')
    const calls = toolCalls(history)
    const indexOfScript = (script: string) => calls.findIndex(call =>
      call.name === 'skill_run_script' && String((call.args as any)?.script || '') === script
    )
    const build = indexOfScript('plan-build')
    const lint = indexOfScript('plan-lint')
    const write = calls.findIndex(call => call.name === 'outline_shot_update')
    assert.ok(build >= 0 && lint > build, '必须先构建计划再校验')
    assert.ok(write > lint, '写回必须发生在 plan-lint 之后')
    const shot = ctx.db.getAiOutlineBundle(seed.projectId)?.shots.find(item => item.outlineId === seed.shotIds[0])
    assert.equal(shot?.positivePrompt, '近景，主角抬头看镜头')
  }
}