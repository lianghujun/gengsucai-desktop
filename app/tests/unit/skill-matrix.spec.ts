import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { parseSkill, listSkillResources, readSkillText, skillScriptManifest } from '../../src/main/capabilities/skills'

const root = path.resolve(__dirname, '../../resources/skills')
const pipelineDir = path.join(root, 'production-pipeline')

test('@suite-fast skill-matrix：故事与分镜方法已并入制片流水线', () => {
  const pipeline = parseSkill(pipelineDir)!
  expect(pipeline.name).toBe('制片流水线')
  const pipelineText = readSkillText(pipeline)
  expect(pipelineText).toContain('## 技能矩阵')
  expect(pipelineText).toContain('场次契约')
  expect(pipelineText).toContain('appearance')
  expect(pipelineText).toContain('剧本拆解')
  expect(pipelineText).not.toContain('便利店')

  for (const gone of ['story-workshop', 'deai-polish', 'storyboard-workshop', 'shot-review', 'character-consistency', 'longform-script', 'outline-organizer', 'pack-check']) {
    expect(fs.existsSync(path.join(root, gone)), gone).toBe(false)
  }

  const resources = listSkillResources(pipeline, 64)
  for (const file of [
    'references/methods/01-story-core.md',
    'references/methods/02-episode.md',
    'references/methods/03-scene-value.md',
    'references/methods/04-shot-grammar.md',
    'references/methods/05-dialogue-human.md',
    'references/methods/06-script-breakdown.md',
    'references/prompts/剧本拆解.md',
    'references/genres/short-drama.md',
    'references/genres/animation.md',
    'references/genres/film.md',
    'references/genres/ads-ecommerce.md',
    'references/checklist-story.md',
    'references/checklists/dialogue-human.md',
    'references/checklists/shot-review.md',
    'references/checklists/pack-check.md',
    'scripts/shot-plan.mjs'
  ]) {
    expect(resources).toContain(file.replace(/\//g, path.sep))
  }

  const scripts = skillScriptManifest(pipelineDir).map(item => item.id)
  expect(scripts).toContain('shot-plan')
  const dialogue = fs.readFileSync(path.join(pipelineDir, 'references/checklists/dialogue-human.md'), 'utf8')
  expect(dialogue).toContain('补丁格式')
  const breakdown = fs.readFileSync(path.join(pipelineDir, 'references/prompts/剧本拆解.md'), 'utf8')
  expect(breakdown).toContain('## 术语（只按这些含义使用）')
  expect(breakdown).toContain('禁止使用未定义的模糊词')
  expect(breakdown).toContain('screenplay')
  expect(breakdown).toContain('direction.blocking')
  expect(breakdown).toContain('production.cost')
  expect(breakdown).toContain('script-compose')
  const breakdownMethod = fs.readFileSync(path.join(pipelineDir, 'references/methods/06-script-breakdown.md'), 'utf8')
  expect(breakdownMethod).toContain('## 术语定义')
  expect(breakdownMethod).toContain('禁止使用的模糊词')
})
