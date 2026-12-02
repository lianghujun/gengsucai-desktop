import type { IndividualRecord } from './individuals'
import type { IndividualViewKind, SettingsState } from '../shared/types'
import { DEFAULT_GENERATION_PROMPTS } from '../shared/types'
import { subjectPhrase } from './subject'

const TEXT_VIEW: Record<IndividualViewKind, string> = {
  head: '头部特写，只保留头部与颈部，正对镜头，完整露出头顶与五官；不要出现全身、腿或脚。',
  front: '全身正面视图，主体正对镜头，完整入画。',
  back: '全身背面视图，主体背对镜头，完整入画。',
  side: '全身侧面视图，主体侧对镜头，完整入画。'
}

export function buildPrompt(individual: IndividualRecord, slot: IndividualViewKind, extra: string): string {
  const subject = subjectPhrase(individual.description, individual.traits, individual.name, individual.entityType).replace(/[。！？.!?]+$/, '')
  const view = TEXT_VIEW[slot]
  const tail = extra.trim() ? `追加要求：${extra.trim().replace(/[。！？.!?]+$/, '')}。` : ''
  const same = slot === 'head' ? '头部形态、配色、服装或覆盖物一致' : '配色、服装或覆盖物、体型、足部或底座一致'
  return `只画这一个主体：${subject}。${view}${tail} 画面中只有一个主体，居中，纯白背景，清晰锐利，无场景、无其他主体、无文字、无水印。外观保持统一：${same}；未描述的部位使用简洁统一的补全。`
}

export function buildNegativePrompt(settings: SettingsState, slot: IndividualViewKind): string {
  return settings.generationPrompts?.[slot]?.negative ?? DEFAULT_GENERATION_PROMPTS[slot].negative
}

export function buildEditPrompt(settings: SettingsState, individual: IndividualRecord, slot: IndividualViewKind, extra: string): { positive: string; negative: string } {
  const view = settings.generationPrompts?.[slot] || DEFAULT_GENERATION_PROMPTS[slot]
  const tail = extra.trim() ? `追加要求：${extra.trim().replace(/[。！？.!?]+$/, '')}。` : ''
  return { positive: `${view.positive}${tail}`, negative: view.negative }
}