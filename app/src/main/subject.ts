import type { IndividualEntityType, IndividualTrait } from '../shared/types'

const SCENE_WORDS = /场景|舞台|灯光|背景|环境|场地|天气|道具|手持|拿着|佩戴|配件|饰品|标志物|动作|姿势|表情|情绪|神态|演唱|表演|演出|跳舞|奔跑|行走|坐着|站着|躺着/

const SCENE_KEYS = /场景|舞台|灯光|背景|环境|场地|天气|道具|手持|配件|饰品|标志物|物品|装备|动作|姿势|表情|情绪|神态|行为/

const PERSON_SKIP_KEYS = /毛色|毛发|羽毛|鳞片/

const EMPTY_VALUES = new Set(['无', '无此特征', '不适用', '无法判断', '暂无'])

export function sanitizeSubjectText(text: string): string {
  const clauses = String(text || '').split(/[，。；,;]/).map(s => s.trim()).filter(Boolean)
  return clauses.filter(c => !SCENE_WORDS.test(c)).join('，').replace(/[。！？.!?]+$/, '')
}

export function subjectTraits(traits: IndividualTrait[], entityType?: IndividualEntityType): IndividualTrait[] {
  return traits.filter(t => t.key && t.value && !SCENE_KEYS.test(t.key) && !EMPTY_VALUES.has(t.value)
    && !(entityType === 'person' && PERSON_SKIP_KEYS.test(t.key)))
}

export function subjectPhrase(description: string | null, traits: IndividualTrait[], name: string, entityType?: IndividualEntityType): string {
  const kept = subjectTraits(traits, entityType)
  if (kept.length) return kept.map(t => `${t.key}：${t.value}`).join('；')
  return sanitizeSubjectText(description || '') || name
}