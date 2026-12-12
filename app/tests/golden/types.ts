export interface GoldenTranscript {
  caseId: string
  source?: string
  model?: string
  content: string
  tools?: string[]
  notes?: string
}

export interface GoldenCase {
  id: string
  title: string
  stage: string
  prompt: string
  required: string[]
  forbidden?: string[]
  evidence?: string[]
  expectedTools?: string[]
  forbiddenTools?: string[]
  baselineTools?: string[]
  minChars: number
  maxChars: number
  baseline: string
}

export interface GoldenDimension {
  key: 'constraint' | 'evidence' | 'tools' | 'nextStep' | 'readability'
  label: string
  score: number
  detail: string
}

export interface GoldenResult {
  caseId: string
  title: string
  score: number
  passed: boolean
  dimensions: GoldenDimension[]
}
