import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test, expect } from '@playwright/test'

const skillDir = path.resolve(__dirname, '../../resources/skills/production-pipeline')
const scripts = path.join(skillDir, 'scripts')

function run(script: string, args: unknown, cwd: string) {
  const result = spawnSync(process.execPath, [path.join(scripts, script)], {
    cwd,
    input: JSON.stringify(args),
    encoding: 'utf8',
    timeout: 20000
  })
  return { status: result.status, out: result.stdout, err: result.stderr }
}

function examplePlan() {
  return JSON.parse(fs.readFileSync(path.join(skillDir, 'assets/templates/production.example.json'), 'utf8'))
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-scripts-'))
}

function writeGateFixtures(dir: string, plan: any) {
  const reports = path.join(dir, 'reports')
  fs.mkdirSync(reports, { recursive: true })
  const hash = (value: unknown, length: number) => crypto.createHash('sha1').update(String(value ?? '')).digest('hex').slice(0, length)
  const scriptHash = hash(plan.script, 40)
  fs.writeFileSync(path.join(reports, 'script-audit.json'), JSON.stringify({
    version: 1, verify: true, ok: true, gate: 'ready', scriptHash,
    diagnosis: { verify: true, scriptHash, blockingOpen: 0, importantOpen: 0, gate: 'ready' }
  }))
  fs.writeFileSync(path.join(reports, 'script-regress.json'), JSON.stringify({
    version: 1, mode: 'verify', ok: true, gate: 'pass', scriptHash, errors: [], warnings: []
  }))
  const shots: Record<string, unknown> = {}
  for (const episode of plan.episodes || []) {
    for (const scene of episode.scenes || []) {
      for (const shot of scene.shots || []) {
        if (!shot?.key) continue
        shots[shot.key] = { promptHash: hash(String(shot?.video?.prompt ?? '').trim(), 24), profile: plan?.promptProfile === 'freevideo-h3' ? 'freevideo-h3' : 'generic', audioMode: plan?.audioMode === 'native' || plan?.audioMode === 'post' ? plan.audioMode : '', auditOk: true, reviewed: true, issues: [] }
      }
    }
  }
  fs.writeFileSync(path.join(reports, 'prompt-gate.json'), JSON.stringify({ version: 1, shots }))
}

function fourViewCharacters(dir: string) {
  const views: Record<string, string> = {}
  for (const view of ['head', 'front', 'side', 'back']) {
    const file = path.join(dir, `${view}.png`)
    fs.writeFileSync(file, Buffer.from('png'))
    views[view] = file
  }
  return { c1: views }
}

function sceneRef(dir: string) {
  const file = path.join(dir, 'scene.png')
  fs.writeFileSync(file, Buffer.from('png'))
  return { s1: file }
}

test('@suite-fast production-scripts：台词 id 必须全局唯一且带 shotKey', () => {
  const dir = tempDir()
  try {
    const result = run('tts-lines.mjs', {
      lines: [
        { id: 'd1', shotKey: 'E1S1K1', castId: 'c1', text: '第一句' },
        { id: 'd1', shotKey: 'E1S1K2', castId: 'c1', text: '第二句' }
      ]
    }, dir)
    expect(result.status).toBe(1)
    const payload = JSON.parse(result.out)
    expect(payload.error).toContain('台词 id 重复')
    expect(payload.duplicates).toHaveLength(1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast production-scripts：连镜校验与从上一镜尾帧接首帧', () => {
  const dir = tempDir()
  try {
    const plan = examplePlan()
    const shot = plan.episodes[0].scenes[0].shots[0]
    shot.continuity = 'chain'
    const bad = run('plan-lint.mjs', { plan }, dir)
    expect(bad.status).toBe(1)
    expect(JSON.parse(bad.out).errors.join('\n')).toContain('前面没有镜头')

    const second = JSON.parse(JSON.stringify(shot))
    second.key = 'E1S1K2'
    second.title = '镜头2'
    second.continuity = 'chain'
    second.dialogue = []
    second.screenplay = ''
    shot.continuity = 'cut'
    plan.episodes[0].scenes[0].shots.push(second)
    plan.targetDurationSec = 12
    const good = run('plan-lint.mjs', { plan }, dir)
    expect(good.status, good.out + good.err).toBe(0)
    expect(JSON.parse(good.out).ok).toBe(true)

    const firstShot = plan.episodes[0].scenes[0].shots[0]
    firstShot.video.prompt = `镜头缓慢推近，男人在窗前抬头。
${firstShot.video.prompt}`
    const last = path.join(dir, 'last.png')
    fs.writeFileSync(last, Buffer.from('png'))
    firstShot.frames = { first: null, last }
    writeGateFixtures(dir, plan)
    const jobs = run('video-jobs.mjs', {
      plan,
      assets: {
        characters: fourViewCharacters(dir),
        scenes: sceneRef(dir)
      },
      resolution: '720P'
    }, dir)
    const payload = JSON.parse(jobs.out)
    expect(payload.jobs[1].startMode).toBe('chain-first')
    expect(payload.jobs[1].args.media.first.path).toBe(path.resolve(last))
    expect(payload.jobs[1].args.media.references.length).toBeGreaterThanOrEqual(2)
    expect(payload.jobs[1].args.ref).toMatch(/^gs-[0-9a-f]{16}$/)
    const firstPrompt = payload.jobs[0].args.prompt
    expect(firstPrompt).toContain('镜头缓慢推近，男人在窗前抬头。')
    expect(firstPrompt).not.toContain('调度：')
    expect(firstPrompt).toContain('<Picture 1> = 场景空间与陈设')
    const chainedPrompt = payload.jobs[1].args.prompt
    expect(chainedPrompt).not.toContain('overall_soundscape:')
    expect(chainedPrompt).toContain('<Picture 2> = 场景空间与陈设')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast production-scripts：角色四视图不齐时阻断视频生成', () => {
  const dir = tempDir()
  try {
    const plan = examplePlan()
    const characters = fourViewCharacters(dir)
    delete characters.c1.back
    writeGateFixtures(dir, plan)
    const result = run('video-jobs.mjs', {
      plan,
      assets: { characters, scenes: sceneRef(dir) },
      resolution: '720P'
    }, dir)
    expect(result.status).toBe(0)
    const payload = JSON.parse(result.out)
    expect(payload.jobs).toHaveLength(0)
    expect(payload.blocked).toHaveLength(1)
    expect(String(payload.blocked[0].missing.join('\n'))).toContain('角色「主角A」四视图不齐')
    expect(String(payload.blocked[0].missing.join('\n'))).toContain('back')
    expect(String(payload.warnings.join('\n'))).toContain('已阻断')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast production-scripts：场景定场图缺失时阻断视频生成', () => {
  const dir = tempDir()
  try {
    const plan = examplePlan()
    writeGateFixtures(dir, plan)
    const result = run('video-jobs.mjs', {
      plan,
      assets: { characters: fourViewCharacters(dir) },
      resolution: '720P'
    }, dir)
    expect(result.status).toBe(0)
    const payload = JSON.parse(result.out)
    expect(payload.jobs).toHaveLength(0)
    expect(payload.blocked).toHaveLength(1)
    expect(String(payload.blocked[0].missing.join('\n'))).toContain('缺少场景定场图')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast production-scripts：角色四视图按特写→正面→侧背串行出参数，图片画幅只走合法 aspect', () => {
  const dir = tempDir()
  try {
    const plan = examplePlan()
    plan.aspectRatio = '21:9'
    writeGateFixtures(dir, plan)
    const first = run('image-jobs.mjs', { plan }, dir)
    const firstPayload = JSON.parse(first.out)
    const scene = firstPayload.jobs.find((item: any) => item.group === 'scenes')
    expect(scene.args.aspect).toBeUndefined()
    expect(scene.args.width).toBeGreaterThan(scene.args.height)
    expect(scene.args.ref).toMatch(/^gs-/)
    const head = firstPayload.jobs.find((item: any) => item.group === 'characters')
    expect(head.view).toBe('head')
    expect(head.args.aspect).toBe('4:5')
    expect(head.args.width).toBeUndefined()
    expect(head.args.images).toBeUndefined()
    expect(firstPayload.warnings.join('\n')).toContain('正面等待面部特写')

    const headPath = path.join(dir, 'head.png')
    const frontPath = path.join(dir, 'front.png')
    fs.writeFileSync(headPath, Buffer.from('png'))
    fs.writeFileSync(frontPath, Buffer.from('png'))
    const chained = run('image-jobs.mjs', {
      plan,
      assets: { characters: { c1: { head: headPath, front: frontPath } } }
    }, dir)
    const jobs = JSON.parse(chained.out).jobs.filter((item: any) => item.group === 'characters')
    expect(jobs.map((item: any) => item.view).sort()).toEqual(['back', 'side'])
    for (const job of jobs) expect(job.args.images).toEqual([frontPath])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast production-scripts：从项目快照构建计划并保留缺口', () => {
  const dir = tempDir()
  try {
    const out = path.join(dir, 'out')
    fs.mkdirSync(path.join(dir, 'tmp'), { recursive: true })
    fs.mkdirSync(out, { recursive: true })
    const snapshot = {
      project: {
        id: 1, name: '快照项目', platform: 'generic', projectType: 'short-drama', targetModel: 'generic',
        aspectRatio: '9:16', resolution: '720P', note: '', script: '主角：你好'
      },
      cast: [
        { id: 'c1', name: '主角', kind: null, description: '短发', voiceSpec: { gender: '女', age: '22–30', effect: '原声', accent: null, prompt: '身份：22–30岁中国女性' }, individualId: null },
        { id: 'p1', name: '关键道具', kind: 'prop', description: '木质钥匙', individualId: null },
        { id: 's1', name: '场景', kind: 'scene', description: '房间', sceneNodeId: 2 }
      ],
      nodes: [
        { id: 1, parentId: null, kind: 'episode', sort: 0, title: '第1集' },
        { id: 2, parentId: 1, kind: 'scene', sort: 0, title: '第1场' },
        { id: 3, parentId: 2, kind: 'shot', sort: 0, title: '镜头1' },
        { id: 4, parentId: 2, kind: 'shot', sort: 1, title: '镜头2' }
      ],
      shots: [{
        outlineId: 3, title: '镜头1', durationMs: 2000, firstRel: 'frames/a.png', firstAbs: path.join(dir, 'frames', 'a.png'), lastRel: null,
        dialogueLines: [{ id: '', castId: 'c1', speaker: '主角', text: '你好' }],
        direction: { shotSize: '近景', camera: '平视', facing: '面向画面左', eyeline: '主角的视线看向门口', blocking: '站在桌左，与门相距两步', interaction: '主角等对方进门', actions: [{ castId: 'c1', action: '抬头' }] },
        positivePrompt: '近景\n主角：你好'
      }, {
        outlineId: 4, title: '镜头2', durationMs: 3000, firstRel: null, lastRel: null,
        dialogueLines: [],
        direction: { shotSize: '中景', camera: '平视', facing: '面向画面右', eyeline: '主角的视线看向门口', blocking: '站在柜左，手扶柜门', actions: [{ castId: 'c1', action: '转身' }] },
        positivePrompt: '中景\n主角转身'
      }],
      individuals: []
    }
    fs.writeFileSync(path.join(dir, 'tmp', 'project.json'), JSON.stringify(snapshot))
    fs.writeFileSync(path.join(out, 'production.json'), JSON.stringify({ episodes: [{ key: 'E1', scenes: [{ key: 'E1S1', tone: '热闹审稿', tempo: 'fast', space: { axis: 'A轴' }, wardrobe: { c1: '外套 + 衬衫' } }] }] }))
    const built = run('plan-build.mjs', {}, out)
    expect(built.status, built.out + built.err).toBe(0)
    const output = JSON.parse(built.out)
    expect(output.missing).toEqual([])
    const plan = JSON.parse(fs.readFileSync(path.join(out, 'production.json'), 'utf8'))
    const shot = plan.episodes[0].scenes[0].shots[0]
    expect(shot.outlineId).toBe(3)
    expect(plan.story).toBeTruthy()
    expect(plan.story.profile).toBe('短剧')
    const scene = plan.episodes[0].scenes[0]
    expect(scene.tone).toBe('热闹审稿')
    expect(scene.tempo).toBe('fast')
    expect(scene.space.axis).toBe('A轴')
    expect(scene.wardrobe.c1).toContain('衬衫')
    expect(shot.dialogue[0].id).toBe('E1S1K1-1')
    expect(shot.frames).toEqual({ first: path.join(dir, 'frames', 'a.png'), last: null })
    expect(shot.video.prompt).toBe('近景\n主角：你好')
    expect(shot.screenplay).toBe('近景\n主角：你好')
    expect(shot.video.syncedPrompt).toBe('近景\n主角：你好')
    const shot2 = plan.episodes[0].scenes[0].shots[1]
    expect(shot2.continuity).toBe('match')
    expect(shot2.frames).toEqual({ first: null, last: null })
    expect(shot2.firstFrame).toBeUndefined()
    expect(shot2.lastFrame).toBeUndefined()
    expect(plan.cast.find((item: any) => item.id === 'c1').voiceSpec).toEqual({ gender: '女', age: '22–30', effect: '原声', accent: null, prompt: '身份：22–30岁中国女性' })
    expect(plan.cast.find((item: any) => item.id === 'p1').kind).toBe('prop')
    expect(plan.imageNeeds.props.map((item: any) => item.castId)).toContain('p1')

    const patched = run('plan-patch.mjs', { patch: { shots: { E1S1K1: { composition: '亮窗在画面右三分之一，其余窗口全黑' } } } }, out)
    expect(patched.status, patched.out + patched.err).toBe(0)
    const after = JSON.parse(fs.readFileSync(path.join(out, 'production.json'), 'utf8'))
    expect(after.episodes[0].scenes[0].shots[0].composition).toBe('亮窗在画面右三分之一，其余窗口全黑')
    expect(after.episodes[0].scenes[0].shots[0].video.prompt).toBe('近景\n主角：你好')

    const authored = run('plan-patch.mjs', { patch: { shots: { E1S1K1: { video: { prompt: '整段写好的自然语言画面' } } } } }, out)
    expect(authored.status, authored.out + authored.err).toBe(0)
    const afterAuthored = JSON.parse(fs.readFileSync(path.join(out, 'production.json'), 'utf8'))
    expect(afterAuthored.episodes[0].scenes[0].shots[0].video.prompt).toBe('整段写好的自然语言画面')
    expect(afterAuthored.episodes[0].scenes[0].shots[0].screenplay).toBe('整段写好的自然语言画面')

    const rejected = run('plan-patch.mjs', { patch: { episodes: [{ key: 'E1', scenes: [{ key: 'E1S1', shots: [{ key: 'E1S1K9', purpose: '不应新建' }] }] }] } }, out)
    expect(rejected.status, rejected.out + rejected.err).toBe(0)
    expect(String(JSON.parse(rejected.out).warnings.join('\n'))).toContain('E1S1K9')
    expect(JSON.parse(fs.readFileSync(path.join(out, 'production.json'), 'utf8')).episodes[0].scenes[0].shots).toHaveLength(2)

    const lint = run('plan-lint.mjs', {}, out)
    expect(lint.status, lint.out + lint.err).toBe(0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast production-scripts：项目没有场/镜时 plan-build 给出告警而不崩溃', () => {
  const dir = tempDir()
  try {
    const out = path.join(dir, 'out')
    fs.mkdirSync(path.join(dir, 'tmp'), { recursive: true })
    fs.mkdirSync(out, { recursive: true })
    fs.writeFileSync(path.join(dir, 'tmp', 'project.json'), JSON.stringify({
      project: { id: 1, name: '空项目', projectType: 'short-drama', aspectRatio: '16:9', resolution: '720P', note: '', script: '' },
      cast: [], nodes: [], shots: [], individuals: []
    }))
    const built = run('plan-build.mjs', {}, out)
    expect(built.status, built.out + built.err).toBe(0)
    const output = JSON.parse(built.out)
    expect(output.ok).toBe(true)
    expect(output.stats.shots).toBe(0)
    expect(output.warnings.join('\n')).toContain('没有可用的场/镜结构')
    const plan = JSON.parse(fs.readFileSync(path.join(out, 'production.json'), 'utf8'))
    expect(plan.episodes).toEqual([])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast production-scripts：原生带声按通道能力决定上一镜尾帧作首帧或参考图', () => {
  const dir = tempDir()
  try {
    const plan = examplePlan()
    plan.promptProfile = 'freevideo-h3'
    plan.audioMode = 'native'
    const scene = plan.episodes[0].scenes[0]
    const first = scene.shots[0]
    first.continuity = 'cut'
    first.video.prompt = 'integrated_multimodal_description: In the scene (<Picture 场景A>), <Picture 主角A> sits at the desk.\n\noverall_soundscape: Quiet room tone.\n\nnon_diegetic_music: N/A'
    first.dialogue = []
    const second = JSON.parse(JSON.stringify(first))
    second.key = 'E1S1K2'
    second.title = '镜头2'
    second.durationSec = 2
    second.continuity = 'chain'
    second.dialogue = [{ id: 'E1S1K2-1', castId: 'c1', text: '第二句', startMs: 0 }]
    second.screenplay = '主角A：第二句'
    second.video.prompt = 'integrated_multimodal_description: In the scene (<Picture 场景A>), <Picture 主角A> walks into the room and <Audio 主角A> (S1) says: <d>[Chinese] 第二句</d>.\n\noverall_soundscape: Soft footsteps.\n\nnon_diegetic_music: N/A\n\nDialogue timing: first line starts at 0.0s.'
    plan.script = `${plan.script}\n**主角A**：第二句\n`
    scene.shots.push(second)
    const third = JSON.parse(JSON.stringify(first))
    third.key = 'E1S1K3'
    third.title = '镜头3'
    third.durationSec = 2
    third.continuity = 'cut'
    third.dialogue = []
    third.screenplay = ''
    third.video.prompt = 'integrated_multimodal_description: In the scene (<Picture 场景A>), <Picture 主角A> waits quietly in the room as the camera holds still.\n\noverall_soundscape: Quiet room tone.\n\nnon_diegetic_music: N/A'
    scene.shots.push(third)
    const last = path.join(dir, 'last.png')
    fs.writeFileSync(last, Buffer.from('fake'))
    first.frames = { first: null, last }
    writeGateFixtures(dir, plan)
    const blockedFrames = run('video-jobs.mjs', {
      plan,
      assets: {
        characters: fourViewCharacters(dir),
        scenes: sceneRef(dir)
      },
      resolution: '720P',
      audioMode: 'native',
      referenceAudioWithFrames: false
    }, dir)
    expect(blockedFrames.status, blockedFrames.out + blockedFrames.err).toBe(0)
    const referenceJob = JSON.parse(blockedFrames.out).jobs.find((item: any) => item.shotKey === 'E1S1K2')
    expect(referenceJob.startMode).toBe('chain-reference')
    expect(referenceJob.audioMode).toBe('native')
    expect(referenceJob.args.prompt).toContain('<d>[Chinese] 第二句</d>')
    expect(referenceJob.args.prompt).toContain('Dialogue timing: first line starts at 0.0s.')
    expect(referenceJob.args.prompt).not.toContain('Silent performance')
    expect(referenceJob.args.media.first).toBeUndefined()
    expect(referenceJob.args.media.references.some((item: any) => item.path === path.resolve(last))).toBe(true)
    expect(referenceJob.args.media.references.length).toBeGreaterThanOrEqual(2)
    expect(referenceJob.referenceAudioCastIds).toEqual(['c1'])
    const ambientJob = JSON.parse(blockedFrames.out).jobs.find((item: any) => item.shotKey === 'E1S1K3')
    expect(ambientJob.audioMode).toBe('native')
    expect(ambientJob.args.prompt).not.toContain('Silent performance')
    expect(ambientJob.args.prompt).not.toContain('No speech, no dialogue, no voices')
    expect(ambientJob.args.prompt).toContain('overall_soundscape: Quiet room tone.')
    expect(ambientJob.referenceAudioCastIds).toEqual([])

    const chainedFrames = run('video-jobs.mjs', {
      plan,
      assets: {
        characters: fourViewCharacters(dir),
        scenes: sceneRef(dir)
      },
      resolution: '720P',
      audioMode: 'native',
      referenceAudioWithFrames: true
    }, dir)
    expect(chainedFrames.status, chainedFrames.out + chainedFrames.err).toBe(0)
    const chainJob = JSON.parse(chainedFrames.out).jobs.find((item: any) => item.shotKey === 'E1S1K2')
    expect(chainJob.startMode).toBe('chain-first')
    expect(chainJob.args.media.first.path).toBe(path.resolve(last))
    expect(chainJob.args.media.references.some((item: any) => item.path === path.resolve(last))).toBe(false)
    expect(chainJob.args.media.references.length).toBeGreaterThanOrEqual(2)
    expect(chainJob.args.prompt).toContain('<Picture 2> = 场景空间与陈设')
    expect(chainJob.args.prompt).toContain('<Picture 3> = 人物「主角A」')
    expect(chainJob.referenceAudioCastIds).toEqual(['c1'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast production-scripts：多参考图视频追加 Picture 图例', () => {
  const dir = tempDir()
  try {
    const plan = examplePlan()
    plan.cast.push({ ...plan.cast[0], id: 'c2', name: '配角B' })
    const shot = plan.episodes[0].scenes[0].shots[0]
    shot.video.references.push({ kind: 'cast', castId: 'c2' })
    const scene = path.join(dir, 'scene.png')
    fs.writeFileSync(scene, Buffer.from('fake'))
    const characters: Record<string, Record<string, string>> = { c1: {}, c2: {} }
    for (const view of ['head', 'front', 'side', 'back']) {
      for (const castId of ['c1', 'c2']) {
        const file = path.join(dir, `${castId}-${view}.png`)
        fs.writeFileSync(file, Buffer.from('fake'))
        characters[castId][view] = file
      }
    }

    writeGateFixtures(dir, plan)
    const withoutFirst = run('video-jobs.mjs', {
      plan,
      assets: {
        characters,
        scenes: { s1: scene }
      },
      resolution: '720P',
      audioMode: 'post'
    }, dir)
    expect(withoutFirst.status, withoutFirst.out + withoutFirst.err).toBe(0)
    const plainPrompt = JSON.parse(withoutFirst.out).jobs[0].args.prompt
    expect(plainPrompt).toContain('<Picture 1> = 场景空间与陈设')
    expect(plainPrompt).toContain('<Picture 2> = 人物「主角A」')
    expect(plainPrompt).toContain('<Picture 3> = 人物「配角B」')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast production-scripts：拼片 dryRun 给出分段、时长与字幕', () => {
  const dir = tempDir()
  try {
    const plan = examplePlan()
    const second = JSON.parse(JSON.stringify(plan.episodes[0].scenes[0].shots[0]))
    second.key = 'E1S1K2'
    second.dialogue = []
    second.screenplay = '第二个镜头'
    second.durationSec = 4
    plan.episodes[0].scenes[0].shots.push(second)
    const videos: Record<string, string> = {}
    for (const key of ['E1S1K1', 'E1S1K2']) {
      const file = path.join(dir, `${key}.mp4`)
      fs.writeFileSync(file, Buffer.from('fake'))
      videos[key] = file
    }
    writeGateFixtures(dir, plan)
    const result = run('assemble.mjs', {
      plan, videos, dryRun: true, width: 720, height: 1280
    }, dir)
    const payload = JSON.parse(result.out)
    expect(payload.ok).toBe(true)
    expect(payload.durationSec).toBe(10)
    expect(payload.segments).toHaveLength(2)
    expect(payload.srt).toContain('00:00:00,300 -->')
    expect(payload.srt).toContain('示例台词')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
test('@suite-fast production-scripts：节奏按内容分配，不拉长镜头凑时长', () => {
  const dir = tempDir()
  try {
    const plan = run('shot-plan.mjs', {
      durationMs: 30000,
      tempo: 'fast',
      beats: [
        { role: 'establish', actionSec: 3 },
        { role: 'turn', dialogueChars: 16, actionSec: 4 },
        { role: 'response' },
        { role: 'action', dialogueChars: 12 },
        { role: 'button', actionSec: 3 }
      ]
    }, dir)
    expect(plan.status).toBe(0)
    const rhythm = JSON.parse(plan.out)
    const durations = rhythm.shots.map((shot: any) => shot.durationSec)
    expect(new Set(durations).size).toBeGreaterThan(1)
    expect(Math.max(...durations)).toBeLessThanOrEqual(5)
    expect(Math.min(...durations)).toBeGreaterThanOrEqual(2)
    expect(rhythm.unallocatedSec).toBeGreaterThan(1.5)
    expect(rhythm.warnings.join('\n')).toContain('不要把镜头拉长')
    const response = rhythm.shots.find((shot: any) => shot.role === 'response')
    expect(response.durationSec).toBe(2)

    const late = examplePlan()
    late.episodes[0].scenes[0].shots[0].dialogue[0].startMs = 12000
    const lateResult = run('plan-lint.mjs', { plan: late }, dir)
    expect(lateResult.status).toBe(1)
    expect(JSON.parse(lateResult.out).errors.join('\n')).toContain('超过镜头')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast production-scripts：后配合并按 startMs 补前导静音', () => {
  const dir = tempDir()
  try {
    const wav = path.join(dir, 'line.wav')
    writeWav(wav, 1)
    const result = run('tts-lines.mjs', {
      lines: [{ id: 'E1S1K1-1', shotKey: 'E1S1K1', castId: 'c1', text: '一句台词', startMs: 500 }],
      audio: { 'E1S1K1-1': wav },
      shotDurations: { E1S1K1: 3 }
    }, dir)
    expect(result.status, result.err).toBe(0)
    const payload = JSON.parse(result.out)
    const shot = payload.shots.find((item: any) => item.shotKey === 'E1S1K1')
    expect(shot.combined).toBe(true)
    expect(shot.durationSec).toBeGreaterThanOrEqual(1.45)
    expect(shot.speechEndSec).toBeGreaterThanOrEqual(1.45)
    expect(shot.speechEndSec).toBeLessThanOrEqual(1.6)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function writeWav(file: string, seconds = 1): void {
  const rate = 16000
  const bytes = rate * 2 * seconds
  const buffer = Buffer.alloc(44 + bytes)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + bytes, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(rate, 24)
  buffer.writeUInt32LE(rate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(bytes, 40)
  fs.writeFileSync(file, buffer)
}

test('@suite-fast production-scripts：工作区相对素材路径可解析，巡检进度不覆盖就绪门禁', () => {
  const dir = tempDir()
  try {
    const out = path.join(dir, 'out')
    const input = path.join(dir, 'in')
    fs.mkdirSync(out, { recursive: true })
    fs.mkdirSync(input, { recursive: true })
    const characters: Record<string, Record<string, string>> = { c1: {} }
    for (const view of ['head', 'front', 'side', 'back']) {
      fs.writeFileSync(path.join(input, `c1-${view}.png`), Buffer.from('png'))
      characters.c1[view] = `in/c1-${view}.png`
    }
    fs.writeFileSync(path.join(input, 'scene.png'), Buffer.from('png'))
    fs.writeFileSync(path.join(input, 'prop.png'), Buffer.from('png'))
    const plan = examplePlan()
    const shot = plan.episodes[0].scenes[0].shots[0]
    shot.continuity = 'cut'
    writeGateFixtures(out, plan)
    const result = run('video-jobs.mjs', {
      plan,
      assets: { characters, scenes: { s1: 'in/scene.png' } },
      resolution: '720P'
    }, out)
    expect(result.status, result.out + result.err).toBe(0)
    const payload = JSON.parse(result.out)
    expect(payload.blocked).toEqual([])
    for (const ref of payload.jobs[0].args.media.references) {
      expect(path.isAbsolute(ref.path)).toBe(true)
      expect(fs.existsSync(ref.path)).toBe(true)
    }
    expect(payload.jobs[0].args.prompt).toContain('(head view)')

    fs.writeFileSync(path.join(out, 'run-state.json'), JSON.stringify({ done: { images: ['c1'] } }))
    const audit = run('pipeline-audit.mjs', {
      plan,
      assets: {
        characters: {
          c1: {
            head: path.join(input, 'c1-head.png'),
            front: path.join(input, 'c1-front.png'),
            side: path.join(input, 'c1-side.png'),
            back: path.join(input, 'c1-back.png')
          }
        },
        props: { p1: path.join(input, 'prop.png') },
        scenes: { s1: path.join(input, 'scene.png') },
        frames: { E1S1K1: { first: path.join(input, 'scene.png'), last: path.join(input, 'scene.png') } },
        videos: { E1S1K1: path.join(out, 'shot.mp4') }
      },
      audioMode: 'native',
      diagnosisPath: 'reports/missing.json'
    }, out)
    expect(audit.status, audit.out + audit.err).toBe(0)
    const summary = JSON.parse(audit.out)
    expect(summary.gates.videos).toBe('ready')
    expect(summary.ready).toBe(true)
    expect(summary.gates.done?.images).toBe('1 项')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
