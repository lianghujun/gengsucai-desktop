import type { GoldenCase, GoldenDimension, GoldenResult, GoldenTranscript } from './types'

function containsAll(text: string, terms: string[]): boolean {
  return terms.every(term => text.includes(term))
}

export function scoreTranscript(testCase: GoldenCase, transcript: GoldenTranscript): GoldenResult {
  const text = String(transcript.content || '')
  const tools = Array.isArray(transcript.tools) ? transcript.tools : []
  const dimensions: GoldenDimension[] = []

  const forbiddenHit = (testCase.forbidden || []).find(term => text.includes(term))
  const constraintsOk = containsAll(text, testCase.required) && !forbiddenHit
  dimensions.push({
    key: 'constraint',
    label: '约束遵守',
    score: constraintsOk ? 100 : 0,
    detail: constraintsOk
      ? '必需要素齐全，未出现禁用结论'
      : `缺少必需要素或出现禁用内容${forbiddenHit ? `：${forbiddenHit}` : ''}`
  })

  const evidenceOk = containsAll(text, testCase.evidence || [])
  dimensions.push({
    key: 'evidence',
    label: '证据引用',
    score: evidenceOk ? 100 : 0,
    detail: evidenceOk ? '关键证据已写入结论' : `缺少证据：${(testCase.evidence || []).filter(term => !text.includes(term)).join('、')}`
  })

  const expectedTools = testCase.expectedTools || []
  const forbiddenTools = testCase.forbiddenTools || []
  const toolsOk = containsAll(' ' + tools.join(' ') + ' ', expectedTools)
    && !forbiddenTools.some(name => tools.includes(name))
  dimensions.push({
    key: 'tools',
    label: '工具选择',
    score: toolsOk ? 100 : 0,
    detail: toolsOk
      ? expectedTools.length ? `使用了 ${expectedTools.join('、')}` : '未使用不应出现的工具'
      : `工具不匹配：${tools.join('、') || '无'}`
  })

  const nextStepOk = /下一步|继续|再提交|等待|续跑/.test(text)
  dimensions.push({
    key: 'nextStep',
    label: '下一步推进',
    score: nextStepOk ? 100 : 0,
    detail: nextStepOk ? '给出了可执行的下一步' : '只给结论，没有下一步'
  })

  const sentences = text.split(/[。！？\n]/).map(item => item.trim()).filter(Boolean).length
  const readabilityOk = text.length >= testCase.minChars && text.length <= testCase.maxChars && sentences >= 3
  dimensions.push({
    key: 'readability',
    label: '输出可读性',
    score: readabilityOk ? 100 : 0,
    detail: readabilityOk
      ? `${text.length} 字，${sentences} 句`
      : `${text.length} 字，${sentences} 句；要求 ${testCase.minChars}–${testCase.maxChars} 字且至少 3 句`
  })

  const score = Math.round(dimensions.reduce((sum, item) => sum + item.score, 0) / dimensions.length)
  return { caseId: testCase.id, title: testCase.title, score, passed: score >= 80, dimensions }
}