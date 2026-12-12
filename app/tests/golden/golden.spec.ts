import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { GOLDEN_CASES } from './cases'
import { scoreTranscript } from './rubric'
import type { GoldenResult, GoldenTranscript } from './types'

const results: Array<GoldenResult & { source: string }> = []
const externalDir = process.env.GOLDEN_TRANSCRIPT_DIR || ''
const external = new Map<string, GoldenTranscript>()

if (externalDir && fs.existsSync(externalDir)) {
  for (const name of fs.readdirSync(externalDir)) {
    if (!name.endsWith('.json')) continue
    try {
      const item = JSON.parse(fs.readFileSync(path.join(externalDir, name), 'utf8')) as GoldenTranscript
      if (item?.caseId) external.set(item.caseId, item)
    } catch {}
  }
}

test('@suite-golden golden-dataset：12 条黄金任务覆盖五个评分维度', () => {
  expect(GOLDEN_CASES).toHaveLength(12)
  expect(new Set(GOLDEN_CASES.map(item => item.id)).size).toBe(12)
  for (const item of GOLDEN_CASES) {
    expect(item.prompt.length).toBeGreaterThan(8)
    expect(item.required.length).toBeGreaterThan(0)
    expect(item.baseline.length).toBeGreaterThanOrEqual(item.minChars)
  }
})

for (const testCase of GOLDEN_CASES) {
  test(`@suite-golden ${testCase.id}：${testCase.title}`, () => {
    const transcript = external.get(testCase.id) || {
      caseId: testCase.id,
      source: 'baseline',
      content: testCase.baseline,
      tools: testCase.baselineTools || []
    }
    const result = scoreTranscript(testCase, transcript)
    results.push({ ...result, source: transcript.source || 'baseline' })
    expect(result.dimensions.filter(item => item.score === 0), JSON.stringify(result, null, 2)).toEqual([])
    expect(result.score).toBeGreaterThanOrEqual(80)
  })
}

test.afterAll(() => {
  if (!results.length) return
  const dir = path.resolve(process.cwd(), 'tests', '.artifacts')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'golden-report.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    source: externalDir || 'baseline',
    total: results.length,
    passed: results.filter(item => item.passed).length,
    results
  }, null, 2))
  const lines = [
    '# Agent 黄金集评分',
    '',
    `- 来源：${externalDir || '内置基线'}`,
    `- 通过：${results.filter(item => item.passed).length}/${results.length}`,
    '',
    '| 用例 | 分数 | 约束 | 证据 | 工具 | 下一步 | 可读性 | 来源 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
    ...results.map(item => {
      const value = new Map(item.dimensions.map(dimension => [dimension.key, dimension.score]))
      return `| ${item.caseId} | ${item.score} | ${value.get('constraint')} | ${value.get('evidence')} | ${value.get('tools')} | ${value.get('nextStep')} | ${value.get('readability')} | ${item.source} |`
    })
  ]
  fs.writeFileSync(path.join(dir, 'golden-report.md'), lines.join('\n'), 'utf8')
})
