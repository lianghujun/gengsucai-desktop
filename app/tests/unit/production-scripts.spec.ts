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

test('@suite-fast production-scripts：连镜校验与从上一镜任务接首帧', () => {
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
    second.firstFrame = null
    second.dialogue = []
    second.screenplay = ''
    shot.continuity = 'cut'
    plan.episodes[0].scenes[0].shots.push(second)
    plan.targetDurationSec = 12
    const good = run('plan-lint.mjs', { plan }, dir)
    expect(good.status, good.out + good.err).toBe(0)
    expect(JSON.parse(good.out).ok).toBe(true)

    const jobs = run('video-jobs.mjs', {
      plan,
      frames: {},
      videoJobs: { E1S1K1: 'j123456789abc' },
      resolution: '720P'
    }, dir)
    const payload = JSON.parse(jobs.out)
    expect(payload.jobs[1].args.media.first).toEqual({ from_job: 'j123456789abc', frame: 'last' })
    expect(payload.jobs[1].args.ref).toMatch(/^gs-[0-9a-f]{16}$/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast production-scripts：同场剪辑用上一镜尾帧改图，连镜直接接任务', () => {
  const dir = tempDir()
  try {
    const plan = examplePlan()
    const first = plan.episodes[0].scenes[0].shots[0]
    first.continuity = 'cut'
    const second = JSON.parse(JSON.stringify(first))
    second.key = 'E1S1K2'
    second.continuity = 'match'
    second.firstFrame = { prompt: '改成中景，人物仍在原位' }
    second.dialogue = []
    second.screenplay = ''
    plan.episodes[0].scenes[0].shots.push(second)
    const last = path.join(dir, 'last.png')
    fs.writeFileSync(last, Buffer.from('png'))
    const result = run('frame-jobs.mjs', {
      plan,
      assets: { frames: { E1S1K1: { last } } }
    }, dir)
    const payload = JSON.parse(result.out)
    const matchJob = payload.jobs.find((item: any) => item.shotKey === 'E1S1K2')
    expect(matchJob).toMatchObject({ type: 'first', shotKey: 'E1S1K2' })
    expect(matchJob.args.images).toEqual([last])
    expect(matchJob.args.people).toBeUndefined()
    expect(payload.chains[0]).toMatchObject({ mode: 'match', fromShot: 'E1S1K1' })

    second.continuity = 'chain'
    const chain = run('frame-jobs.mjs', {
      plan,
      assets: { frames: {} },
      videoJobs: { E1S1K1: 'j123456789abc' }
    }, dir)
    const chainPayload = JSON.parse(chain.out)
    expect(chainPayload.jobs.some((item: any) => item.shotKey === 'E1S1K2')).toBe(false)
    expect(chainPayload.chains[0]).toMatchObject({ fromJob: 'j123456789abc', frame: 'last' })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast production-scripts：角色四视图按特写→正面→侧背串行出参数，图片画幅只走合法 aspect', () => {
  const dir = tempDir()
  try {
    const plan = examplePlan()
    plan.aspectRatio = '21:9'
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
        { id: 'c1', name: '主角', kind: null, description: '短发', individualId: null },
        { id: 's1', name: '场景', kind: 'scene', description: '房间', sceneNodeId: 2 }
      ],
      nodes: [
        { id: 1, parentId: null, kind: 'episode', sort: 0, title: '第1集' },
        { id: 2, parentId: 1, kind: 'scene', sort: 0, title: '第1场' },
        { id: 3, parentId: 2, kind: 'shot', sort: 0, title: '镜头1' }
      ],
      shots: [{
        outlineId: 3, title: '镜头1', durationMs: 3000, firstRel: 'frames/a.png', lastRel: null,
        dialogueLines: [{ id: '', castId: 'c1', speaker: '主角', text: '你好' }],
        direction: { shotSize: '近景', camera: '平视', facing: '面向画面左', eyeline: '看向门口', blocking: '站在桌左，与门相距两步', interaction: '等对方进门', actions: [{ castId: 'c1', action: '抬头' }] },
        positivePrompt: '近景\n主角：你好'
      }],
      voiceBindings: [{ castId: 'c1', gender: '女', ageRange: '22–30', profileName: '声线A', effectNote: '原声' }],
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
    expect(shot.firstFrame).toEqual({ existing: 'frames/a.png' })
    expect(shot.video.prompt).toContain('近景')
    expect(shot.video.prompt).toContain('站位：站在桌左')
    expect(shot.video.prompt).toContain('视线：看向门口')
    expect(plan.cast.find((item: any) => item.id === 'c1').voiceSpec).toContain('女 · 22–30 · 主角')

    const patched = run('plan-patch.mjs', { patch: { shots: { E1S1K1: { video: { prompt: '近景，抬头看镜头' } } } } }, out)
    expect(patched.status, patched.out + patched.err).toBe(0)
    const after = JSON.parse(fs.readFileSync(path.join(out, 'production.json'), 'utf8'))
    expect(after.episodes[0].scenes[0].shots[0].video.prompt).toBe('近景，抬头看镜头')

    const lint = run('plan-lint.mjs', {}, out)
    expect(lint.status, lint.out + lint.err).toBe(0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast production-scripts：原生带声把台词写进提示词并改首帧为参考图', () => {
  const dir = tempDir()
  try {
    const plan = examplePlan()
    const first = path.join(dir, 'first.png')
    fs.writeFileSync(first, Buffer.from('fake'))
    const result = run('video-jobs.mjs', {
      plan,
      assets: { frames: { E1S1K1: { first } } },
      videoJobs: {},
      resolution: '720P',
      audioMode: 'native'
    }, dir)
    expect(result.status, result.out + result.err).toBe(0)
    const job = JSON.parse(result.out).jobs[0]
    expect(job.audioMode).toBe('native')
    expect(job.args.prompt).toContain('<d>[Chinese]')
    expect(job.args.prompt).toContain('示例台词')
    expect(job.args.media.first).toBeUndefined()
    expect(job.args.media.references[0].path).toBe(path.resolve(first))
    expect(job.referenceAudioCastIds).toEqual(['c1'])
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
test('@suite-fast production-scripts：节奏分配不平均，台词起点越界会被拦', () => {
  const dir = tempDir()
  try {
    const plan = run('shot-plan.mjs', {
      durationMs: 24000,
      tempo: 'fast',
      beats: [
        { role: 'establish' },
        { role: 'action', dialogueChars: 20 },
        { role: 'punch' },
        { role: 'reaction' },
        { role: 'hold' }
      ]
    }, dir)
    expect(plan.status).toBe(0)
    const rhythm = JSON.parse(plan.out)
    const durations = rhythm.shots.map((shot: any) => shot.durationSec)
    expect(new Set(durations).size).toBeGreaterThan(1)
    expect(Math.max(...durations)).toBeLessThanOrEqual(5)
    expect(Math.min(...durations)).toBeGreaterThanOrEqual(3)

    const uniform = examplePlan()
    const scene = uniform.episodes[0].scenes[0]
    scene.tempo = 'fast'
    const base = scene.shots[0]
    for (const key of ['E1S1K2', 'E1S1K3']) {
      const copy = JSON.parse(JSON.stringify(base))
      copy.key = key
      copy.title = key
      copy.durationSec = 6
      copy.continuity = 'cut'
      copy.dialogue = []
      scene.shots.push(copy)
    }
    const lint = run('plan-lint.mjs', { plan: uniform }, dir)
    const warnings = JSON.parse(lint.out).warnings.join('\n')
    expect(warnings).toContain('几乎平均分配')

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
