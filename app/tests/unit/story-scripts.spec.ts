import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test, expect } from '@playwright/test'

const skillDir = path.resolve(__dirname, '../../resources/skills/production-pipeline')
const scripts = path.join(skillDir, 'scripts')

function plan() {
  return JSON.parse(fs.readFileSync(path.join(skillDir, 'assets/templates/production.example.json'), 'utf8'))
}

function run(script: string, args: unknown, cwd: string) {
  const result = spawnSync(process.execPath, [path.join(scripts, script)], {
    cwd,
    input: JSON.stringify(args),
    encoding: 'utf8',
    timeout: 20000
  })
  return { status: result.status, out: result.stdout, err: result.stderr }
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-story-'))
}

test('@suite-fast story-scripts：五关通过后才允许进入写回', () => {
  const dir = tempDir()
  try {
    const good = run('story-lint.mjs', { plan: plan() }, dir)
    expect(good.status, good.out + good.err).toBe(0)
    expect(JSON.parse(good.out).gate).toBe('ready')

    const bad = plan()
    bad.episodes[0].scenes[0].valueOut = bad.episodes[0].scenes[0].valueIn
    bad.episodes[0].scenes[0].shots[0].purpose = ''
    const result = run('story-lint.mjs', { plan: bad }, dir)
    expect(result.status).toBe(1)
    const payload = JSON.parse(result.out)
    expect(payload.errors.join('\n')).toContain('valueIn 与 valueOut 相同')
    expect(payload.errors.join('\n')).toContain('缺少 purpose')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast story-scripts：五关字段可以分块补丁且不破坏镜头数据', () => {
  const dir = tempDir()
  try {
    fs.writeFileSync(path.join(dir, 'production.json'), JSON.stringify(plan()))
    const patched = run('plan-patch.mjs', {
      patch: {
        story: { logline: '新的对外一句话' },
        episodes: [{ key: 'E1', hook: '新钩子', scenes: [{ key: 'E1S1', valueIn: '0 到 1', valueOut: '1 到 0', shots: [{ key: 'E1S1K1', purpose: '新镜头目的' }] }] }]
      }
    }, dir)
    expect(patched.status, patched.out + patched.err).toBe(0)
    const after = JSON.parse(fs.readFileSync(path.join(dir, 'production.json'), 'utf8'))
    expect(after.story.logline).toBe('新的对外一句话')
    expect(after.episodes[0].hook).toBe('新钩子')
    expect(after.episodes[0].scenes[0].valueIn).toBe('0 到 1')
    expect(after.episodes[0].scenes[0].shots[0].purpose).toBe('新镜头目的')
    expect(after.episodes[0].scenes[0].shots[0].dialogue[0].text).toContain('示例台词')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast story-scripts：整体剧本从镜头数据合成，不二次创作', () => {
  const dir = tempDir()
  try {
    const result = run('script-compose.mjs', { plan: plan(), write: false }, dir)
    expect(result.status, result.out + result.err).toBe(0)
    const payload = JSON.parse(result.out)
    expect(payload.script).toContain('# E1 第1集')
    expect(payload.script).toContain('### E1S1K1')
    expect(payload.script).toContain('主角A：示例台词')
    expect(payload.script).toContain('近景')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast story-scripts：诊断账本汇总 Agent 开单的问题与指标', () => {
  const dir = tempDir()
  try {
    fs.mkdirSync(path.join(dir, 'reports'), { recursive: true })
    const bad = plan()
    const shot = bad.episodes[0].scenes[0].shots[0]
    shot.dialogue[0].text = '其实我很生气，因为你知道事情是这样的，不是我不想说而是我不能说。'
    shot.subtext = '我很生气'
    shot.dialogueAction = ''
    bad.script = '**主角A**：其实我很生气，因为你知道事情是这样的，不是我不想说而是我不能说。'
    fs.writeFileSync(path.join(dir, 'reports/diagnosis-decisions.json'), JSON.stringify({
      decisions: {},
      findings: ['DIRECT_EMOTION', 'EXPOSITION', 'CONNECTIVE', 'SYMMETRY', 'ON_THE_NOSE'].map((code, index) => ({
        id: `${code}:E1S1K1`, code, severity: 'important', location: 'E1S1K1', problem: `问题 ${index + 1}`, cause: '诊断', suggestion: '改稿', priority: 'P1'
      }))
    }))
    const result = run('script-audit.mjs', { plan: bad }, dir)
    const payload = JSON.parse(result.out)
    expect(result.status).toBe(0)
    expect(payload.findings.map((item: any) => item.code)).toEqual(expect.arrayContaining([
      'DIRECT_EMOTION', 'EXPOSITION', 'CONNECTIVE', 'SYMMETRY', 'ON_THE_NOSE'
    ]))
    expect(payload.metrics.dialogueLines).toBe(1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast story-scripts：诊断账本与复核绑定剧本版本', () => {
  const dir = tempDir()
  try {
    fs.mkdirSync(path.join(dir, 'reports'), { recursive: true })
    const bad = plan()
    const shot = bad.episodes[0].scenes[0].shots[0]
    shot.dialogue[0].text = '我很生气。'
    bad.script = '**主角A**：我很生气。'

    const decisionsPath = path.join(dir, 'reports/diagnosis-decisions.json')
    fs.writeFileSync(decisionsPath, JSON.stringify({
      decisions: { 'DIRECT_EMOTION:E1S1K1': { status: 'rejected', reason: '角色设定就是直说，已确认' } },
      findings: [{ id: 'MANUAL_SPACE:E1S1', code: 'MANUAL_SPACE', severity: 'blocking', location: 'E1S1', problem: '场次没有写清人物站位', suggestion: '补 entry/exit 与站位' }]
    }))
    const blocked = run('script-audit.mjs', { plan: bad, verify: true }, dir)
    expect(blocked.status).toBe(1)
    const blockedPayload = JSON.parse(blocked.out)
    expect(blockedPayload.gate).toBe('blocked')
    expect(blockedPayload.diagnosis.blockingOpen).toBe(1)

    fs.writeFileSync(decisionsPath, JSON.stringify({
      decisions: { 'DIRECT_EMOTION:E1S1K1': { status: 'rejected', reason: '角色设定就是直说，已确认' } }
    }))
    const passed = run('script-audit.mjs', { plan: bad, verify: true }, dir)
    expect(passed.status, passed.out + passed.err).toBe(0)
    const passedPayload = JSON.parse(passed.out)
    expect(passedPayload.gate).toBe('ready')
    expect(passedPayload.scriptHash).toHaveLength(40)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast story-scripts：连续性台账拒绝不存在的场次', () => {
  const dir = tempDir()
  try {
    const bad = plan()
    bad.continuity.characters[0].changes.push({ sceneKey: 'E9S9', before: '干净', after: '湿透', reason: '雨' })
    const result = run('continuity-lint.mjs', { plan: bad }, dir)
    expect(result.status).toBe(1)
    expect(JSON.parse(result.out).errors.join('\n')).toContain('不存在的场次')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast story-scripts：阶段审计对照图、帧、音与视频落点', () => {
  const dir = tempDir()
  try {
    const base = plan()
    const state = { done: { audio: ['E1S1K1'], images: ['c1', 'p1', 's1'], frames: ['E1S1K1'], videos: ['E1S1K1'] } }
    const assets = {
      characters: { c1: { head: 'images/c1-head.png', front: 'images/c1-front.png', side: 'images/c1-side.png', back: 'images/c1-back.png' } },
      props: { p1: { assetId: 2, individualId: 2, path: 'images/p1.png' } },
      scenes: { s1: { assetId: 3, path: 'images/s1.png' } },
      frames: { E1S1K1: { first: 'frames/first.png', last: 'frames/last.png' } },
      videos: { E1S1K1: { assetId: 4, path: 'videos/E1S1K1.mp4' } },
      audio: { E1S1K1: 'audio/E1S1K1.wav' }
    }
    const result = run('pipeline-audit.mjs', { plan: base, state, assets, storyReady: true }, dir)
    expect(result.status, result.out + result.err).toBe(0)
    const payload = JSON.parse(result.out)
    expect(payload.ready).toBe(true)
    expect(payload.gates.assets).toBe('ready')
    expect(payload.gates.media).toBe('ready')
    expect(payload.gates.audio).toBe('ready')

    const native = run('pipeline-audit.mjs', { plan: base, state, assets: { ...assets, audio: {} }, audioMode: 'native', storyReady: true }, dir)
    expect(native.status, native.out + native.err).toBe(0)
    expect(JSON.parse(native.out).gates.audio).toBe('ready')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})