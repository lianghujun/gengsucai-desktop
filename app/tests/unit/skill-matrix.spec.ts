import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { parseSkill, listSkillResources, readSkillText, skillScriptManifest } from '../../src/main/capabilities/skills'

const root = path.resolve(__dirname, '../../resources/skills')
const pipelineDir = path.join(root, 'production-pipeline')
const scriptDir = path.join(root, 'script-production')
const assetDir = path.join(root, 'asset-production')
const videoDir = path.join(root, 'video-production')

test('@suite-fast skill-matrix：总控技能与阶段子技能资源齐全', () => {
  const pipeline = parseSkill(pipelineDir)!
  expect(pipeline.name).toBe('制片流水线')
  const pipelineText = readSkillText(pipeline)
  expect(pipelineText).toContain('## 技能矩阵')
  expect(pipelineText).toContain('场次契约')
  expect(pipelineText).toContain('appearance')
  expect(pipelineText).toContain('剧本拆解')
  expect(pipelineText).not.toContain('便利店')

  const scriptSkill = parseSkill(scriptDir)!
  const assetSkill = parseSkill(assetDir)!
  const videoSkill = parseSkill(videoDir)!
  expect(scriptSkill.name).toBe('剧本创作')
  expect(assetSkill.name).toBe('资产与声音')
  expect(videoSkill.name).toBe('视频与成片')
  expect(scriptSkill.hasScripts).toBe(false)
  expect(assetSkill.hasScripts).toBe(false)
  expect(videoSkill.hasScripts).toBe(false)

  for (const gone of ['story-workshop', 'deai-polish', 'storyboard-workshop', 'shot-review', 'character-consistency', 'longform-script', 'outline-organizer', 'pack-check']) {
    expect(fs.existsSync(path.join(root, gone)), gone).toBe(false)
  }

  const scriptResources = listSkillResources(scriptSkill)
  for (const file of [
    'references/methods/01-story-core.md',
    'references/methods/02-episode.md',
    'references/methods/03-scene-value.md',
    'references/methods/04-shot-grammar.md',
    'references/methods/05-dialogue-human.md',
    'references/methods/06-script-breakdown.md',
    'references/methods/07-shot-duration.md',
    'references/prompts/制片.md',
    'references/prompts/剧本拆解.md',
    'references/prompts/诊断.md',
    'references/genres/short-drama.md',
    'references/genres/animation.md',
    'references/genres/film.md',
    'references/genres/ads-ecommerce.md',
    'references/checklist-story.md',
    'references/checklists/dialogue-human.md',
    'references/modules/00-story-design.md',
    'references/modules/01-script-breakdown.md',
    'references/modules/02-plan-writeback.md',
    'references/modules/03-script-audit.md',
    'references/场次舞台与镜头表.md'
  ]) {
    expect(scriptResources).toContain(file.replace(/\//g, path.sep))
  }
  for (const file of [
    'references/modules/04-asset-design.md',
    'references/modules/05-voice-dialogue.md',
    'references/modules/06-image-binding.md',
    'references/prompts/灯光氛围.md',
    'references/prompts/美术.md',
    'references/prompts/声音设计.md'
  ]) {
    expect(listSkillResources(assetSkill)).toContain(file.replace(/\//g, path.sep))
  }
  for (const file of [
    'references/modules/07-frames-continuity.md',
    'references/modules/08-shot-video.md',
    'references/modules/09-assembly-qa.md',
    'references/prompts/镜头视频.md',
    'references/prompts/首尾帧.md',
    'references/checklists/shot-review.md',
    'references/checklists/pack-check.md'
  ]) {
    expect(listSkillResources(videoSkill)).toContain(file.replace(/\//g, path.sep))
  }

  const scripts = skillScriptManifest(pipelineDir).map(item => item.id)
  expect(scripts).toContain('shot-plan')
  const dialogue = fs.readFileSync(path.join(scriptDir, 'references/checklists/dialogue-human.md'), 'utf8')
  expect(dialogue).toContain('补丁格式')
  const breakdown = fs.readFileSync(path.join(scriptDir, 'references/prompts/剧本拆解.md'), 'utf8')
  expect(breakdown).toContain('## 术语（只按这些含义使用）')
  expect(breakdown).toContain('禁止使用未定义的模糊词')
  expect(breakdown).toContain('screenplay')
  expect(breakdown).toContain('direction.blocking')
  expect(breakdown).toContain('production.cost')
  expect(breakdown).toContain('script-compose')
  const breakdownMethod = fs.readFileSync(path.join(scriptDir, 'references/methods/06-script-breakdown.md'), 'utf8')
  expect(breakdownMethod).toContain('## 术语定义')
  expect(breakdownMethod).toContain('禁止使用的模糊词')
})
