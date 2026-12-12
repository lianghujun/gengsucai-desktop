import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { parseSkill, skillSpecIssues } from '../../src/main/capabilities/skills'

const root = path.resolve(__dirname, '../../resources/skills')

test('@suite-fast skill-spec：全部内置技能符合目录、字段与正文规范', () => {
  const dirs = fs.readdirSync(root, { withFileTypes: true }).filter(item => item.isDirectory()).map(item => path.join(root, item.name))
  expect(dirs.length).toBeGreaterThan(0)
  for (const dir of dirs) {
    const issues = skillSpecIssues(dir)
    expect(issues, `${path.basename(dir)}:\n${issues.join('\n')}`).toEqual([])
    const skill = parseSkill(dir)
    expect(skill).not.toBeNull()
    expect(skill!.slug).toBe(path.basename(dir))
    expect(skill!.name.length).toBeGreaterThan(0)
    expect(skill!.description.length).toBeGreaterThan(0)
  }
})

test('@suite-fast skill-spec：脚本清单只引用技能 scripts/ 内的文件', () => {
  for (const dir of fs.readdirSync(root, { withFileTypes: true }).filter(item => item.isDirectory())) {
    const skillDir = path.join(root, dir.name)
    const file = path.join(skillDir, 'scripts', 'manifest.json')
    if (!fs.existsSync(file)) continue
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
    for (const item of manifest.scripts || []) {
      expect(item.entry.startsWith('scripts/'), `${dir.name}/${item.id}`).toBe(true)
      const target = path.resolve(skillDir, item.entry)
      expect(target.startsWith(path.resolve(skillDir) + path.sep), `${dir.name}/${item.id}`).toBe(true)
      expect(fs.existsSync(target), `${dir.name}/${item.id}`).toBe(true)
    }
  }
})