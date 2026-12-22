export type BeatLevel = 'must' | 'externalize' | 'discard' | 'later'

const BEAT_LEVEL_ALIASES: Record<string, BeatLevel> = {
  must: 'must',
  必保: 'must',
  externalize: 'externalize',
  可外化: 'externalize',
  已外化: 'externalize',
  discard: 'discard',
  可弃: 'discard',
  舍弃: 'discard',
  ellipsis: 'discard',
  省略: 'discard',
  省略号未展开: 'discard',
  省略未展开: 'discard',
  later: 'later',
  留待后续集: 'later'
}

export function normalizeBeatLevel(value: unknown): BeatLevel | '' {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  return BEAT_LEVEL_ALIASES[raw] || BEAT_LEVEL_ALIASES[raw.toLowerCase()] || ''
}

export interface BeatProjectShot {
  outlineId: number
  refs: string[]
  positivePrompt?: string
}

export interface BeatProjectScene {
  outlineId: number
  refs: string[]
  title?: string
}

export interface BeatAuditInput {
  projectShots: BeatProjectShot[]
  projectScenes?: BeatProjectScene[]
  beatsUnits?: unknown[]
}

export interface BeatResolvedTarget {
  target: string
  kind: 'shot' | 'scene' | 'unresolved'
  outlineId?: number
  title?: string
}

export interface BeatUnitResolution {
  unitId: string
  level: BeatLevel | string
  line: number | null
  resolvedTargets: BeatResolvedTarget[]
}

export interface BeatAuditResult {
  ok: boolean
  errors: string[]
  warnings: string[]
  resolved: BeatUnitResolution[]
  counts: {
    total: number
    must: number
    externalize: number
    discard: number
    later: number
  }
  mapping: {
    projectShots: number
    projectScenes: number
    mappedTargets: number
    sceneTargets: number
    pendingTargets: string[]
  }
}

function normalizeShotRef(value: string): string {
  return String(value || '').trim().replace(/^#/, '').replace(/\s+/g, '').toUpperCase()
}

export function validateBeatSheet(input: BeatAuditInput): BeatAuditResult {
  const projectShots = Array.isArray(input.projectShots) ? input.projectShots : []
  const projectScenes = Array.isArray(input.projectScenes) ? input.projectScenes : []
  const errors: string[] = []
  const warnings: string[] = []
  const counts = { total: 0, must: 0, externalize: 0, discard: 0, later: 0 }
  const mapping = { projectShots: projectShots.length, projectScenes: projectScenes.length, mappedTargets: 0, sceneTargets: 0, pendingTargets: [] as string[] }
  const resolved: BeatUnitResolution[] = []
  const rawUnits = Array.isArray(input.beatsUnits) ? input.beatsUnits : null
  if (!rawUnits) {
    return {
      ok: false,
      errors: ['节拍工作单缺少 units 数组；传 units:[{id,line,level,text,shots,note}]'],
      warnings,
      resolved,
      counts,
      mapping
    }
  }
  if (!rawUnits.length) errors.push('节拍工作单 units 为空；至少登记本集单元')

  const shotRefMap = new Map<string, number>()
  const shotPromptMap = new Map<number, string>()
  for (const shot of projectShots) {
    shotPromptMap.set(Number(shot.outlineId), String(shot.positivePrompt || ''))
    for (const ref of [String(shot.outlineId), ...(Array.isArray(shot.refs) ? shot.refs : [])]) {
      const normalized = normalizeShotRef(ref)
      if (normalized && !shotRefMap.has(normalized)) shotRefMap.set(normalized, shot.outlineId)
    }
  }
  const sceneRefMap = new Map<string, number>()
  for (const scene of projectScenes) {
    for (const ref of [String(scene.outlineId), ...(Array.isArray(scene.refs) ? scene.refs : [])]) {
      const normalized = normalizeShotRef(ref)
      if (normalized && !sceneRefMap.has(normalized)) sceneRefMap.set(normalized, scene.outlineId)
    }
  }
  const hasProjectShots = projectShots.length > 0
  const seenIds = new Set<string>()
  for (let index = 0; index < rawUnits.length; index += 1) {
    const raw = rawUnits[index] && typeof rawUnits[index] === 'object' ? rawUnits[index] as any : {}
    const label = `第 ${index + 1} 个单元`
    const id = String(raw.id ?? '').trim()
    if (!id) errors.push(`${label}缺少 id`)
    else if (seenIds.has(id)) errors.push(`单元 id 重复：${id}`)
    else seenIds.add(id)
    const unitLabel = id ? `单元「${id}」` : label
    const levelRaw = String(raw.level ?? '').trim()
    const level = normalizeBeatLevel(levelRaw)
    if (!level) errors.push(`${unitLabel} level 无效：${levelRaw || '空'}；可选 must(必保)/externalize(可外化)/discard(舍弃)/later(留待后续集)`)
    else counts[level] += 1
    const text = String(raw.text ?? '').trim()
    if (!text) errors.push(`${unitLabel}缺少 text`)
    const line = raw.line == null || raw.line === '' ? null : Number(raw.line)
    const parsedLine = line != null && Number.isInteger(line) && line >= 1 ? line : null
    if (line != null && parsedLine == null) errors.push(`${unitLabel} line 无效：${String(raw.line)}（正整数行号，或省略/null）`)
    const rawShots = Array.isArray(raw.shots) ? raw.shots : raw.shots == null ? [] : [raw.shots]
    const shots = rawShots.map((value: any) => String(value ?? '').trim()).filter(Boolean)
    const note = String(raw.note ?? '').trim()
    const evidence = String(raw.evidence ?? '').trim()
    if (level === 'must' && !shots.length) errors.push(`${unitLabel}是必保单元，缺少 shots 映射（写 outlineId、第X集第Y场第Z镜、E1S1K1 或场次 outlineId）`)
    if (level === 'externalize' && !shots.length && !note) errors.push(`${unitLabel}是可外化单元，既没有 shots 落点也没有 note 说明未转理由`)
    if (level === 'discard' && !note) errors.push(`${unitLabel}是舍弃单元，缺少 note 一行说明`)
    const resolvedTargets: BeatResolvedTarget[] = []
    for (const target of shots) {
      const normalized = normalizeShotRef(target)
      let targetResolved = false
      if (shotRefMap.has(normalized)) {
        const shotId = shotRefMap.get(normalized)!
        mapping.mappedTargets += 1
        const shotRefs = projectShots.find(shot => shot.outlineId === shotId)?.refs || []
        const shotLabel = shotRefs.find(ref => ref.includes('第') && ref.includes('镜')) || undefined
        resolvedTargets.push({ target, kind: 'shot', outlineId: shotId, ...(shotLabel ? { title: shotLabel } : {}) })
        targetResolved = true
      } else {
        const sceneStage = String(target || '').trim()
        const named = sceneStage.match(/^(\d+)\s*[:：]\s*(.+)$/)
        let sceneId: number | undefined
        let sceneTitle = ''
        if (named) {
          const idKey = normalizeShotRef(named[1])
          if (sceneRefMap.has(idKey)) sceneId = sceneRefMap.get(idKey)
          if (sceneId != null) {
            const title = String(projectScenes.find(scene => scene.outlineId === sceneId)?.title || '')
            const expected = named[2].replace(/\s+/g, '')
            if (title && expected && !title.includes(expected) && !expected.includes(title)) {
              errors.push(`${unitLabel}目标「${target}」场名与项目 #${sceneId} 不一致（实际：${title}；场名可写全称或标题中连续的一部分）`)
              sceneId = undefined
            } else {
              sceneTitle = title
            }
          }
        } else if (sceneRefMap.has(normalized)) {
          sceneId = sceneRefMap.get(normalized)
          sceneTitle = String(projectScenes.find(scene => scene.outlineId === sceneId)?.title || '')
        }
        if (sceneId != null) {
          mapping.mappedTargets += 1
          mapping.sceneTargets += 1
          resolvedTargets.push({ target, kind: 'scene', outlineId: sceneId, ...(sceneTitle ? { title: sceneTitle } : {}) })
          targetResolved = true
          if (hasProjectShots) warnings.push(`${unitLabel}仅映射到场次 #${sceneId}；请在建镜后细化为具体镜头 outlineId`)
        } else if (!named && hasProjectShots) {
          errors.push(`${unitLabel}目标镜头「${target}」不存在；可写 outlineId、第X集第Y场第Z镜、E1S1K1 或场次 outlineId（可带场名 61:场名）`)
        } else if (!named && !hasProjectShots) {
          if (!mapping.pendingTargets.includes(target)) {
            mapping.pendingTargets.push(target)
            warnings.push(`项目尚无镜头，${unitLabel}目标「${target}」待建镜后再映射`)
          }
        } else if (named && !projectScenes.some(scene => scene.outlineId === Number(named[1]))) {
          errors.push(`${unitLabel}目标场次「${target}」不存在；场次 outlineId 可从 project_get sections=["synopsis"] 查看`)
        }
      }
      if (!targetResolved) resolvedTargets.push({ target, kind: 'unresolved' })
    }
    if (level === 'externalize') {
      const concreteIds = [...new Set(resolvedTargets.filter(item => item.kind === 'shot' && item.outlineId != null).map(item => Number(item.outlineId)))]
      const prompts = concreteIds.map(id => String(shotPromptMap.get(id) || '').trim()).filter(Boolean)
      if (!shots.length) {
        if (note) warnings.push(`${unitLabel}是可外化单元但未映射镜头，按 note 记录未转`)
      } else if (concreteIds.length && !prompts.length) {
        warnings.push(`${unitLabel}映射镜头暂无提示词，暂无法核对可外化 evidence`)
      } else if (prompts.length) {
        if (!evidence) {
          errors.push(`${unitLabel}是可外化单元，缺少 evidence：写映射镜头提示词中可检出的证据短语（| 分隔候选）`)
        } else {
          const haystack = prompts.join('\n').toLowerCase()
          const matched = evidence.split('|').map(item => item.trim()).filter(Boolean).some(item => haystack.includes(item.toLowerCase()))
          if (!matched) errors.push(`${unitLabel}是可外化单元，evidence「${evidence}」未出现在映射镜头提示词中；请检查提示词是否漏写外化或 evidence 与提示词不一致`)
        }
      }
    }
    resolved.push({
      unitId: id,
      level: level || levelRaw || 'unknown',
      line: parsedLine,
      resolvedTargets
    })
  }

  counts.total = rawUnits.length
  return {
    ok: errors.length === 0,
    errors: [...new Set(errors)],
    warnings: [...new Set(warnings)],
    resolved,
    counts,
    mapping
  }
}
