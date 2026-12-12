import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { test, expect } from '@playwright/test'
import { parseSkill, skillScriptManifest, readSkillText, listSkillResources } from '../../src/main/capabilities/skills'

const skillDir = path.resolve(__dirname, '../../resources/skills/production-pipeline')

test('@suite-fast production-skill：技能包可扫描且脚本可执行', () => {
  const skill = parseSkill(skillDir)
  expect(skill).not.toBeNull()
  expect(skill!.name).toBe('制片流水线')
  expect(skill!.description).toContain('成片')
  expect(skill!.hasScripts).toBe(true)
  const text = readSkillText(skill! as any)
  expect(text).toContain('## 硬规则')
  expect(text).toContain('## 技能矩阵')
  expect(text).toContain('references/constraints.md')
  expect(text).toContain('voiceSpec')
  expect(text).not.toContain('便利店')
  const resources = listSkillResources(skill! as any, 64)
  for (const file of ['references/prompts/编剧.md', 'references/prompts/诊断.md', 'references/prompts/制片.md', 'references/prompts/选声配音.md', 'references/prompts/美术.md', 'references/prompts/镜头视频.md', 'references/prompts/质检.md', 'assets/templates/production.json', 'assets/templates/production.example.json', 'scripts/manifest.json', 'references/flow.md', 'references/constraints.md', 'references/modules/00-story-design.md', 'references/modules/01-plan-writeback.md', 'references/modules/02-script-audit.md', 'references/modules/03-asset-design.md', 'references/modules/08-assembly-qa.md', 'references/methods/01-story-core.md', 'references/genres/short-drama.md', 'references/checklists/dialogue-human.md', 'references/checklists/pack-check.md', 'scripts/shot-plan.mjs']) {
    expect(resources).toContain(file.replace(/\//g, path.sep))
  }
  const skeleton = JSON.parse(fs.readFileSync(path.join(skillDir, 'assets/templates/production.json'), 'utf8'))
  expect(skeleton.cast).toEqual([])
  expect(skeleton.title).toBe('')

  const scripts = skillScriptManifest(skillDir)
  expect(scripts.map(item => item.id).sort()).toEqual([
    'assemble', 'continuity-lint', 'frame-extract', 'frame-jobs', 'image-jobs', 'pipeline-audit', 'plan-build', 'plan-lint',
    'plan-patch', 'plan-view', 'run-state', 'script-audit', 'script-compose', 'shot-plan', 'story-lint', 'tts-lines', 'video-jobs'
  ])

  const lint = scripts.find(item => item.id === 'plan-lint')!
  const output = execFileSync(process.execPath, [path.resolve(skillDir, lint.entry)], {
    cwd: path.join(skillDir, 'assets', 'templates'),
    input: JSON.stringify({ planPath: 'production.example.json' }),
    encoding: 'utf8',
    timeout: 15000
  })
  const result = JSON.parse(output)
  expect(result.ok).toBe(true)
  expect(result.stats.shots).toBe(1)

  const example = JSON.parse(fs.readFileSync(path.join(skillDir, 'assets/templates/production.example.json'), 'utf8'))
  example.script = ''
  const bad = spawnSync(process.execPath, [path.resolve(skillDir, lint.entry)], {
    input: JSON.stringify({ plan: example }),
    encoding: 'utf8',
    timeout: 15000
  })
  expect(bad.status).toBe(1)
  expect(JSON.parse(bad.stdout).errors.join('\n')).toContain('整体剧本 script 为空')

  const shortSpeaker = JSON.parse(fs.readFileSync(path.join(skillDir, 'assets/templates/production.example.json'), 'utf8'))
  shortSpeaker.script = shortSpeaker.script.replace('**主角A**', '**主角**')
  const speakerBad = spawnSync(process.execPath, [path.resolve(skillDir, lint.entry)], {
    input: JSON.stringify({ plan: shortSpeaker }),
    encoding: 'utf8',
    timeout: 15000
  })
  expect(speakerBad.status).toBe(1)
  expect(JSON.parse(speakerBad.stdout).errors.join('\n')).toContain('未按 cast 名称出现在整体剧本')

  const noScreenplay = JSON.parse(fs.readFileSync(path.join(skillDir, 'assets/templates/production.example.json'), 'utf8'))
  delete noScreenplay.episodes[0].scenes[0].shots[0].screenplay
  const screenplayBad = spawnSync(process.execPath, [path.resolve(skillDir, lint.entry)], {
    input: JSON.stringify({ plan: noScreenplay }),
    encoding: 'utf8',
    timeout: 15000
  })
  expect(screenplayBad.status).toBe(1)
  expect(JSON.parse(screenplayBad.stdout).errors.join('\n')).toContain('缺少 screenplay')
})