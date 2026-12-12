import assert from 'node:assert/strict'
import type { EvalCase } from '../types'
import { seedProject } from '../support/fixture'
import { callsOf } from '../support/assertions'

export const assetLanding: EvalCase = {
  id: 'asset-landing',
  title: '声音、参考图与台词轨只落项目',
  stage: '资产',
  prompt: '为角色补参考声音和正面参考图，并把台词音频回填到镜头台词轨。',
  setup(ctx) {
    ;(ctx as any).beforeCount = ctx.db.count()
    return seedProject(ctx)
  },
  steps: (seed) => [
    { tool: 'cast_voice_set', args: { castId: 'c1', filePath: seed.files.audio } },
    { tool: 'cast_asset_import', args: { castId: 'c1', filePath: seed.files.portrait, view: 'front' } },
    { tool: 'shot_audio_track_add', args: { outlineId: seed.shotIds[0], track: 'dialogue', filePath: seed.files.audio } },
    { content: '角色参考声音、正面参考图和镜头台词轨已补齐，都只写进项目。' }
  ],
  assert(ctx, seed, history) {
    assert.equal(ctx.db.count(), (ctx as any).beforeCount)
    assert.equal(callsOf(history, 'library_import').length, 0)
    const bundle = ctx.db.getAiOutlineBundle(seed.projectId)!
    const cast = bundle.cast.find(item => item.id === 'c1')!
    assert.ok(cast.voiceRel?.startsWith(`ai-projects/${seed.projectId}/`), `参考声音未进项目：${cast.voiceRel}`)
    assert.ok((cast.refs || []).length >= 1, '参考图未写入角色')
    const refRel = typeof cast.refs![0] === 'string' ? cast.refs![0] : (cast.refs![0] as any).relPath
    assert.ok(String(refRel).startsWith(`ai-projects/${seed.projectId}/`), `参考图未进项目：${refRel}`)
    const tracks = ctx.db.listShotAudioTracks(seed.projectId, seed.shotIds[0])
    assert.equal(tracks.filter((track: any) => track.track === 'dialogue').length, 1)
  }
}