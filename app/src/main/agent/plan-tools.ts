import type { ToolContext, ToolSpec } from './tools'
import { changed, entity, obj } from './tool-helpers'
import { SHOT_PLAN_LIMITS } from './limits'
import { validateBeatSheet } from './beat-sheet'
import { checkDialogueRhythm, measureDialogueLines, validateDialogueLines } from './dialogue-rhythm'
import type { AiSceneState } from '../../shared/ai'

const SYNTHETIC_SHOT_BASE = 900000
const SYNTHETIC_SCENE_BASE = 800000

interface DraftBeatLine {
  id?: string
  castId?: string
  speaker?: string
  text: string
  overlap?: boolean
}

interface DraftScene {
  outlineId: number
  key: string
  title: string
  synopsis: string
  refs: string[]
  sceneState?: AiSceneState | null
}

function snippet(text: string): string {
  const value = String(text || '').replace(/\s+/g, ' ').trim()
  return value.length > 20 ? `${value.slice(0, 20)}…` : value
}

function normalizeLines(raw: any): DraftBeatLine[] {
  const list = Array.isArray(raw?.dialogue)
    ? raw.dialogue
    : Array.isArray(raw?.dialogueTexts)
      ? raw.dialogueTexts.map((text: any) => ({ text }))
      : []
  const lines: DraftBeatLine[] = []
  for (const item of list) {
    if (typeof item === 'string') {
      if (item.trim()) lines.push({ text: item.trim() })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const text = String((item as any).text ?? '').trim()
    if (!text) continue
    lines.push({
      text,
      ...((item as any).id != null ? { id: String((item as any).id) } : {}),
      ...((item as any).castId != null ? { castId: String((item as any).castId) } : {}),
      ...((item as any).speaker != null ? { speaker: String((item as any).speaker) } : {}),
      overlap: (item as any).overlap === true
    })
  }
  return lines
}

function keyRefs(key: string, rawOutlineId: unknown, draftId: number): string[] {
  const refs = [String(draftId), key]
  if (rawOutlineId != null && String(rawOutlineId).trim()) refs.push(String(rawOutlineId).trim())
  const en = /^E(\d+)S(\d+)K(\d+)$/i.exec(key)
  if (en) {
    const label = `E${Number(en[1])}S${Number(en[2])}K${Number(en[3])}`
    refs.push(label, `第${Number(en[1])}集第${Number(en[2])}场第${Number(en[3])}镜`)
  }
  const zh = /^第(\d+)集第(\d+)场第(\d+)镜$/.exec(key)
  if (zh) refs.push(`E${Number(zh[1])}S${Number(zh[2])}K${Number(zh[3])}`)
  return [...new Set(refs)]
}

export const PLAN_TOOLS: ToolSpec[] = [
  {
    name: 'plan_draft_save',
    description: '把镜头规划草稿写入项目 SQLite（ai_plan_draft_shots / ai_plan_draft_scenes，不再读写工作区 JSON），供 plan_preview 预演、plan_apply 落地、outline_shot_update fromDraft 按 key 批量写回。shots 按 key 分批 upsert：只传要改的字段时保留草稿原值（如批量改提示词只传 key+positivePrompt+可选 dialogue），新 key 排到末尾；镜头契约可写 beforeState/afterState（镜前镜后状态）、must/forbid（必须/禁止项字符串数组）并随 plan_apply/fromDraft 落入镜头；scenes 按 key（或由 sceneId/title 派生）upsert。replace=true 用本次 scenes/shots 整体替换草稿；clear=true 清空草稿。返回 revision、counts 与本次写入的 key 列表；不校验预算/台词，写完用 plan_preview 预演。',
    permission: 'write',
    inputSchema: obj({
      scenes: { type: 'array', items: { type: 'object', additionalProperties: true, description: '场次草稿 {key?, sceneId?/id?, title?, synopsis?}' }, description: '场次草稿（可选；不写则沿用项目现有场次）' },
      shots: { type: 'array', items: { type: 'object', additionalProperties: true, description: '镜头草稿 {key, sceneId?/sceneKey?/scene?, durationMs?, positivePrompt?/prompt?, dialogue?|dialogueTexts?, continuity?, refs?, direction?, negativePrompt?, audioNote?, beforeState?, afterState?, must?, forbid?, firstRel?, lastRel?, keyframes?}' }, description: '镜头草稿（按 key 分批 upsert；只传要改的字段保留原值）' },
      replace: { type: 'boolean', description: '用本次 scenes/shots 整体替换现有草稿（默认 false 增量 upsert）' },
      clear: { type: 'boolean', description: '清空本项目规划草稿' }
    }),
    async run(ctx, args) {
      if (args?.clear === true) {
        const before = ctx.db.getPlanDraft(ctx.projectId)
        const result = ctx.db.savePlanDraft(ctx.projectId, { clear: true })
        const existed = Boolean(before && (before.shots.length || before.scenes.length))
        return {
          summary: existed ? `已清空规划草稿（${before!.shots.length} 镜、${before!.scenes.length} 场）。` : '规划草稿本来就是空的。',
          data: { cleared: existed, ...result },
          changed: existed ? changed([], [entity('project', ctx.projectId, '规划草稿')]) : undefined
        }
      }
      const scenes = Array.isArray(args?.scenes) ? args.scenes : []
      const shots = Array.isArray(args?.shots) ? args.shots : []
      if (!scenes.length && !shots.length) throw new Error('缺少 scenes 或 shots；清空草稿请传 clear=true')
      for (let index = 0; index < shots.length; index += 1) {
        const entry = shots[index]
        if (!entry || typeof entry !== 'object' || !String((entry as any).key ?? '').trim()) {
          throw new Error(`第 ${index + 1} 个草稿镜头缺少 key（如 E1S1K1）`)
        }
      }
      const result = ctx.db.savePlanDraft(ctx.projectId, { scenes, shots, replace: args?.replace === true })
      return {
        summary: `规划草稿已写入：${result.counts.shots} 镜、${result.counts.scenes} 场（revision ${result.revision}，本次 ${result.savedShots.length} 镜、${result.savedScenes.length} 场）。`,
        data: {
          revision: result.revision,
          updatedAt: result.updatedAt,
          counts: result.counts,
          saved: { shots: result.savedShots, scenes: result.savedScenes }
        },
        changed: changed([], [entity('project', ctx.projectId, '规划草稿')])
      }
    }
  },
  {
    name: 'plan_preview',
    description: '纯计算预演镜头规划（不写数据库、不建节点）：读取项目 SQLite 规划草稿（先由 plan_draft_save 写入；结构同草稿镜头，含 key、sceneId/sceneKey/scene、durationMs、positivePrompt/prompt、dialogue/dialogueTexts 等）与可选的项目节拍工作单（做结构、映射与可外化 evidence 核对），一次性检查：① 镜数与时长预算（单镜 5–20 秒、单集 15–36 镜、总长 75–180 秒）；② 每镜台词密度（同 shot_audit 数值口径）与台词相对原稿逐字存在/顺序（项目 sourceScript 非空时，只做字符串核对，不判断提示词或剧本语义）；③ 节拍工作单结构、必保/可外化/舍弃目标映射，以及可外化单元的 evidence 是否出现在映射草稿镜头提示词中（按关键词/短语机械核对，剧本语义与分镜好坏仍由模型通读判断）；④ 草稿镜头写了镜头契约任一项时检查 beforeState/afterState/must/forbid 是否齐全，缺项给提醒。草稿镜头项 {key, sceneId?/sceneKey?/scene?, durationMs, positivePrompt|prompt?, dialogue?:[{id?,castId?,text,overlap?}]|dialogueTexts?:[string]}；scenes 项 {key?, sceneId?/id?, title?, synopsis?}。草稿镜头用 key 绑定节拍单元 shots，无需先建镜；返回 draftRevision、ok/errors/warnings、draft、budget（limits、shotCount、totalDurationMs）、shots（每镜时长/台词字数/有效字数/字速/密度提醒/错误）、dialogue 校验与 beats（结构/映射/evidence 结果）。用于正式建镜前确认预算、时长和台词边界，定稿后用 plan_apply 一次落地。',
    permission: 'read',
    inputSchema: obj({}),
    async run(ctx, args) {
      const bundle = ctx.db.getAiOutlineBundle(ctx.projectId)
      if (!bundle) throw new Error('项目不存在')
      const draft = ctx.db.getPlanDraft(ctx.projectId)
      const rawShots = draft?.shots || []
      if (!rawShots.length) {
        const message = '规划草稿为空；先用 plan_draft_save 写入镜头（可按场分批）再预演'
        return {
          summary: `规划预演：${message}`,
          data: {
            ok: false,
            draftRevision: draft?.revision ?? 0,
            draftUpdatedAt: draft?.updatedAt || '',
            draft: { shots: [], scenes: [] },
            budget: null,
            shots: [],
            dialogue: { errors: [], warnings: [] },
            beats: null,
            beatsSource: null,
            errors: [message],
            warnings: []
          },
          warnings: [message]
        }
      }
      const rawScenes = draft?.scenes || []

      const projectScenesRaw = bundle.nodes
        .filter((node: any) => node.kind === 'scene')
        .map((node: any) => ({
          outlineId: Number(node.id),
          key: '',
          title: String(node.title || ''),
          synopsis: String(node.synopsis || ''),
          refs: [String(node.id)],
          sceneState: node.sceneState || null
        }))
      const sceneRecords: DraftScene[] = projectScenesRaw.map((item: DraftScene) => ({ ...item }))
      let syntheticSceneIndex = 0
      for (const raw of rawScenes) {
        if (!raw || typeof raw !== 'object') continue
        const rawId = raw.sceneId != null ? raw.sceneId : raw.id
        const key = String(raw.key ?? '').trim()
        const title = raw.title != null ? String(raw.title) : ''
        const synopsis = raw.synopsis != null ? String(raw.synopsis) : ''
        let match = sceneRecords.find(item => rawId != null && String(item.outlineId) === String(rawId))
        if (!match && key) match = sceneRecords.find(item => item.key && item.key.toLowerCase() === key.toLowerCase())
        if (!match && title) match = sceneRecords.find(item => item.title === title)
        if (match) {
          if (key && !match.key) match.key = key
          if (title) match.title = title
          if (raw.synopsis != null) match.synopsis = synopsis
          match.refs = [...new Set([...match.refs, ...(key ? [key] : []), ...(title ? [title] : [])])]
        } else {
          const outlineId = SYNTHETIC_SCENE_BASE + syntheticSceneIndex
          syntheticSceneIndex += 1
          const draftKey = key || title || `DRAFT_SCENE_${syntheticSceneIndex}`
          sceneRecords.push({
            outlineId,
            key: draftKey,
            title: title || draftKey,
            synopsis,
            refs: [...new Set([String(outlineId), draftKey, ...(title ? [title] : [])])]
          })
        }
      }
      const findScene = (value: unknown): DraftScene | null => {
        const text = String(value ?? '').trim()
        if (!text) return null
        const lower = text.toLowerCase()
        const colon = /^(\d+):/.exec(text)
        if (colon) {
          const byColon = sceneRecords.find(item => item.outlineId === Number(colon[1]))
          if (byColon) return byColon
        }
        return sceneRecords.find(item => String(item.outlineId) === text)
          || sceneRecords.find(item => item.key && item.key.toLowerCase() === lower)
          || sceneRecords.find(item => item.title && item.title.toLowerCase() === lower)
          || sceneRecords.find(item => item.title && (item.title.toLowerCase().includes(lower) || lower.includes(item.title.toLowerCase())))
          || null
      }

      const castById = new Map<string, any>((Array.isArray(bundle.cast) ? bundle.cast : []).map((role: any) => [String(role.id), role]))
      const sourceScript = ctx.db.getProjectSourceScript(ctx.projectId)?.text || ''
      const budgetErrors: string[] = []
      const budgetWarnings: string[] = []
      const speakerErrors: string[] = []
      const draftShots: Array<{ key: string; sceneId: number | null; sceneDraftRef?: string; sceneTitle: string; durationMs: number }> = []
      const draftRefMap = new Map<number, string>()
      for (const scene of sceneRecords) {
        if (scene.outlineId >= SYNTHETIC_SCENE_BASE) draftRefMap.set(scene.outlineId, `scene:${scene.key || scene.title}`)
      }
      const shotRows: any[] = []
      const syntheticShots: any[] = []
      const allLines: DraftBeatLine[] = []
      let totalDurationMs = 0
      for (let index = 0; index < rawShots.length; index += 1) {
        const raw = rawShots[index] && typeof rawShots[index] === 'object' ? rawShots[index] : {}
        const key = String(raw.key ?? '').trim() || `D${index + 1}`
        const draftId = SYNTHETIC_SHOT_BASE + index
        draftRefMap.set(draftId, key)
        const prompt = String(raw.positivePrompt ?? raw.prompt ?? '')
        const durationRaw = Number(raw.durationMs)
        const durationMs = Number.isFinite(durationRaw) && durationRaw > 0 ? Math.round(durationRaw) : 0
        const lines = normalizeLines(raw)
        const sceneRef = raw.sceneId != null ? raw.sceneId : raw.sceneKey != null ? raw.sceneKey : raw.scene
        let scene = findScene(sceneRef)
        if (!scene) {
          const derivedSceneKey = /^(E\d+S\d+)K\d+$/i.exec(key)?.[1]
          if (derivedSceneKey) scene = findScene(derivedSceneKey)
        }
        if (durationMs <= 0) {
          budgetErrors.push(`镜头 ${key} 缺少 durationMs（单镜 ${SHOT_PLAN_LIMITS.shotMinMs / 1000}–${SHOT_PLAN_LIMITS.shotMaxMs / 1000} 秒）`)
        } else {
          totalDurationMs += durationMs
          if (durationMs < SHOT_PLAN_LIMITS.shotMinMs || durationMs > SHOT_PLAN_LIMITS.shotMaxMs) {
            budgetErrors.push(`镜头 ${key} 时长 ${(durationMs / 1000).toFixed(1)}s 超出单镜 ${SHOT_PLAN_LIMITS.shotMinMs / 1000}–${SHOT_PLAN_LIMITS.shotMaxMs / 1000} 秒范围`)
          }
        }
        const measure = measureDialogueLines(lines)
        const rhythm = checkDialogueRhythm(durationMs, measure.chars, {
          usedVideo: false,
          effectiveChars: measure.effectiveChars,
          overlapCount: measure.overlapLines
        })
        const shotWarnings = rhythm ? [rhythm.evidence] : []
        const contractPresence = [
          Boolean(String(raw.beforeState ?? '').trim()),
          Boolean(String(raw.afterState ?? '').trim()),
          Array.isArray(raw.must) && raw.must.length > 0,
          Array.isArray(raw.forbid) && raw.forbid.length > 0
        ]
        if (contractPresence.some(Boolean) && !contractPresence.every(Boolean)) {
          const missingContract = [
            contractPresence[0] ? '' : '镜前状态 beforeState',
            contractPresence[1] ? '' : '镜后落点 afterState',
            contractPresence[2] ? '' : '必须项 must',
            contractPresence[3] ? '' : '禁止项 forbid'
          ].filter(Boolean)
          shotWarnings.push(`镜头契约不完整：缺 ${missingContract.join('、')}；补齐后才能让提示词正文与审查共用同一契约`)
        }
        const shotErrors: string[] = []
        for (const line of lines) {
          if (line.castId) {
            const role = castById.get(line.castId)
            if (!role) shotErrors.push(`台词「${snippet(line.text)}」的说话人不存在：${line.castId}`)
            else if (role.kind === 'scene' || role.kind === 'prop') shotErrors.push(`台词「${snippet(line.text)}」的说话人不是人物角色：${line.castId}`)
          } else if (line.speaker) {
            const role = [...castById.values()].find((item: any) => String(item.name || '') === line.speaker || String(item.id) === line.speaker)
            if (!role) shotErrors.push(`台词「${snippet(line.text)}」的说话人不存在：${line.speaker}`)
          }
        }
        for (const message of shotErrors) speakerErrors.push(`镜头 ${key}：${message}`)
        if (shotWarnings.length) for (const message of shotWarnings) budgetWarnings.push(`镜头 ${key}：${message}`)
        for (const line of lines) if (!line.id) line.id = `${key}-L${allLines.length + 1}`
        allLines.push(...lines)
        const charsPerSec = measure.chars > 0 && durationMs > 0 ? Number((measure.chars / (durationMs / 1000)).toFixed(2)) : null
        const effectiveCharsPerSec = measure.effectiveChars > 0 && durationMs > 0 ? Number((measure.effectiveChars / (durationMs / 1000)).toFixed(2)) : null
        const realSceneId = scene && scene.outlineId < SYNTHETIC_SCENE_BASE ? scene.outlineId : null
        const sceneDraftRef = scene && scene.outlineId >= SYNTHETIC_SCENE_BASE ? scene.key || scene.title : undefined
        shotRows.push({
          key,
          sceneId: realSceneId,
          ...(sceneDraftRef ? { sceneDraftRef } : {}),
          sceneTitle: scene?.title || '',
          durationMs,
          positivePromptChars: prompt.length,
          dialogueChars: measure.chars,
          effectiveDialogueChars: measure.effectiveChars,
          overlapLines: measure.overlapLines,
          charsPerSec,
          effectiveCharsPerSec,
          errors: shotErrors,
          warnings: shotWarnings
        })
        draftShots.push({ key, sceneId: realSceneId, ...(sceneDraftRef ? { sceneDraftRef } : {}), sceneTitle: scene?.title || '', durationMs })
        syntheticShots.push({
          outlineId: draftId,
          refs: keyRefs(key, raw.outlineId, draftId),
          positivePrompt: prompt,
          dialogueTexts: lines.map(line => line.text),
          contentTexts: [prompt]
        })
      }
      const shotCount = rawShots.length
      const budget = {
        limits: SHOT_PLAN_LIMITS,
        shotCount: {
          value: shotCount,
          ok: shotCount >= SHOT_PLAN_LIMITS.shotCountMin && shotCount <= SHOT_PLAN_LIMITS.shotCountMax,
          min: SHOT_PLAN_LIMITS.shotCountMin,
          max: SHOT_PLAN_LIMITS.shotCountMax
        },
        totalDurationMs: {
          value: totalDurationMs,
          ok: totalDurationMs >= SHOT_PLAN_LIMITS.totalMinMs && totalDurationMs <= SHOT_PLAN_LIMITS.totalMaxMs,
          min: SHOT_PLAN_LIMITS.totalMinMs,
          max: SHOT_PLAN_LIMITS.totalMaxMs
        }
      }
      if (!budget.shotCount.ok) {
        budgetErrors.push(`镜数 ${shotCount} 不在单集 ${SHOT_PLAN_LIMITS.shotCountMin}–${SHOT_PLAN_LIMITS.shotCountMax} 镜范围`)
      }
      if (!budget.totalDurationMs.ok) {
        budgetErrors.push(`总时长 ${(totalDurationMs / 1000).toFixed(1)}s 不在单集 ${SHOT_PLAN_LIMITS.totalMinMs / 1000}–${SHOT_PLAN_LIMITS.totalMaxMs / 1000} 秒范围`)
      }
      const dialogueValidation = validateDialogueLines(allLines, sourceScript)

      const warnings: string[] = []
      let beatsResult: any = null
      let beatsSource: string | null = null
      const beatSheet = ctx.db.getBeatSheet(ctx.projectId)
      if (beatSheet && beatSheet.units.length) {
        beatsSource = 'sqlite'
        const result: any = validateBeatSheet({
          projectShots: syntheticShots,
          projectScenes: sceneRecords.map(scene => ({ outlineId: scene.outlineId, refs: scene.refs, title: scene.title })),
          beatsUnits: beatSheet.units
        })
        const replaceRefs = (text: string) => {
          let next = String(text || '')
          for (const [id, ref] of draftRefMap) {
            const label = String(ref).replace(/^scene:/, '')
            next = next.split(`#${id}`).join(`#${label}`)
          }
          return next
        }
        const mapTarget = (target: any) => {
          if (target && target.outlineId != null && draftRefMap.has(Number(target.outlineId))) {
            const { outlineId: _ignored, ...rest } = target
            return { ...rest, draftRef: draftRefMap.get(Number(target.outlineId)) }
          }
          return target
        }
        beatsResult = {
          ...result,
          mapping: {
            ...(result.mapping || {}),
            projectShots: Array.isArray(bundle.shots) ? bundle.shots.length : 0,
            draftShots: syntheticShots.length
          },
          errors: result.errors.map(replaceRefs),
          warnings: result.warnings.map(replaceRefs),
          resolved: (result.resolved || []).map((item: any) => ({ ...item, resolvedTargets: (item.resolvedTargets || []).map(mapTarget) }))
        }
      }
      const beatsErrors: string[] = beatsResult ? beatsResult.errors || [] : []
      const beatsWarnings: string[] = beatsResult ? beatsResult.warnings || [] : []
      const errors = [...new Set([...budgetErrors, ...dialogueValidation.errors, ...speakerErrors, ...beatsErrors])]
      const allWarnings = [...new Set([...warnings, ...budgetWarnings, ...dialogueValidation.warnings, ...beatsWarnings])]
      if (beatsResult) {
        const { errors: _beatsErrors, warnings: _beatsWarnings, ...rest } = beatsResult
        beatsResult = rest
      }
      const ok = errors.length === 0
      const budgetOk = budget.shotCount.ok && budget.totalDurationMs.ok && !budgetErrors.length
      const summary = `规划预演：${shotCount} 镜、总时长 ${(totalDurationMs / 1000).toFixed(1)}s（预算 ${SHOT_PLAN_LIMITS.shotCountMin}–${SHOT_PLAN_LIMITS.shotCountMax} 镜 / ${SHOT_PLAN_LIMITS.totalMinMs / 1000}–${SHOT_PLAN_LIMITS.totalMaxMs / 1000} 秒）${budgetOk ? '，预算通过' : '，预算未通过'}；节拍工作单${beatsResult ? ` ${beatsResult.counts.total} 单元` : '未使用'}；${ok ? '预演通过' : `预演未通过`}（${errors.length} 个错误${allWarnings.length ? `，${allWarnings.length} 条提醒` : ''}）。`
      return {
        summary,
        data: {
          ok,
          draftRevision: draft?.revision ?? 0,
          draftUpdatedAt: draft?.updatedAt || '',
          draft: {
            shots: draftShots,
            scenes: sceneRecords.map(scene => ({
              ...(scene.outlineId < SYNTHETIC_SCENE_BASE ? { outlineId: scene.outlineId } : { draftRef: `scene:${scene.key || scene.title}` }),
              key: scene.key,
              title: scene.title
            }))
          },
          budget,
          shots: shotRows,
          dialogue: { errors: dialogueValidation.errors, warnings: dialogueValidation.warnings },
          beats: beatsResult,
          beatsSource,
          errors,
          warnings: allWarnings
        },
        warnings: allWarnings.length ? allWarnings : undefined
      }
    }
  }
]
