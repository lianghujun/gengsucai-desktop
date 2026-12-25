import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { shotDisplayNumbers, type AiOutlineShot, type AiOutlineShotPatch } from '../../shared/ai'
import { resolveFfmpegPath } from '../components'
import { hamming, sampleImage } from '../qc'
import { shotChainMap } from '../storyboard'
import type { ToolResult, ToolSpec } from './tools'
import { changed, obj, shotEntity } from './tool-helpers'
import { checkDialogueRhythm, measureDialogueLines } from './dialogue-rhythm'
import { SHOT_PLAN_LIMITS } from './limits'
import { editUpdateCommand } from '../commands/edit'

interface FrameInfo {
  rel: string
  abs: string
  hash: string
  width: number
  height: number
}

function readImage(abs: string): FrameInfo | null {
  if (!fs.existsSync(abs)) return null
  const sample = sampleImage(abs)
  if (!sample) return null
  return { rel: abs, abs, hash: sample.hash, width: sample.width, height: sample.height }
}

function readFrame(root: string, rel: string | null | undefined): FrameInfo | null {
  if (!rel) return null
  return readImage(path.join(root, rel))
}

function extractVideoFrame(ffmpeg: string, source: string, atMs: number, dest: string): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false
    const done = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(ok)
    }
    const child = spawn(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-ss', (Math.max(0, atMs) / 1000).toFixed(3),
      '-i', source,
      '-frames:v', '1', '-vf', 'scale=320:320:force_original_aspect_ratio=decrease', '-q:v', '4',
      dest
    ], { windowsHide: true })
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      done(false)
    }, 8000)
    child.on('error', () => done(false))
    child.on('close', code => done(code === 0 && fs.existsSync(dest)))
  })
}

export const ASSEMBLY_TOOLS: ToolSpec[] = [
  {
    name: 'shot_audit',
    description: '逐镜检查分镜与已生成结果，供导演级审校使用：空镜/占位镜、缺首尾帧、只有静帧、上一镜尾帧与本镜首帧是否连续、相邻短镜能否合并、台词密度（按镜头时长核对台词字数与字/秒比；`overlap:true` 的交叠句按组内最长一句计有效字数，返回原始字数、交叠后有效字数与两种字/秒比，过密或偏疏时在 evidence 里给出实际值与阈值），并核对有提示词的镜头是否填齐镜头契约字段（beforeState/afterState/must/forbid，缺项给 `shot-contract-missing` 汇总建议），并抽样抽取所选视频的实际首帧与镜头首帧比对（需要 FFmpeg）。分镜写完后、生成前可先传 planOnly=true，只按计划时长核对台词密度、过短与同场短镜合并，不报空镜/缺料/静帧/连续性/视频首帧问题；采用视频结果后再复查整场节奏（durationMs 会被视频实际时长覆盖）。返回每镜证据、建议动作与候选清单；只读，不修改项目。分析镜头内容与剧本是否一致时，可再配合 review_run(vision=true) 抽样看静帧。',
    permission: 'read',
    inputSchema: obj({
      videoFrames: { type: 'boolean', description: '是否抽取所选视频的实际首帧做比对，默认开启；只核对入点为 0 且已有首帧的镜头，最多 12 镜，未登记 FFmpeg 时自动跳过' },
      planOnly: { type: 'boolean', description: '只检查分镜计划：仅核对台词密度、过短与同场短镜合并，不报空镜/缺料/静帧/连续性/视频首帧问题；分镜写完、生成前使用' }
    }),
    async run(ctx, args) {
      const outline = ctx.db.getAiOutlineBundle(ctx.projectId)
      if (!outline) throw new Error('项目不存在')
      const planOnly = args.planOnly === true
      const edit = ctx.db.edit.getBundle(ctx.projectId)
      const shotMap = new Map(outline.shots.map(shot => [shot.outlineId, shot]))
      const nodeMap = new Map(outline.nodes.map(node => [node.id, node]))
      const chainMap = shotChainMap(outline)
      const display = shotDisplayNumbers(outline.nodes, outline.shots)
      const label = (_shot: AiOutlineShot | undefined, outlineId: number): string => display.get(outlineId)?.label || `镜头(${outlineId})`
      const sceneOf = (outlineId: number): { id: number | null; title: string } => {
        const node = nodeMap.get(outlineId)
        const parent = node?.parentId == null ? null : nodeMap.get(node.parentId)
        return { id: parent?.id ?? null, title: parent?.title || '' }
      }
      const frameCache = new Map<string, FrameInfo | null>()
      const frame = (rel: string | null | undefined): FrameInfo | null => {
        const key = String(rel || '')
        if (!key) return null
        if (!frameCache.has(key)) frameCache.set(key, readFrame(ctx.db.root, key))
        return frameCache.get(key) || null
      }

      const findings: any[] = []
      const rows: any[] = []
      const removeCandidates: number[] = []
      const relinkCandidates: any[] = []
      const mergeCandidates: any[] = []
      const regenerateCandidates: number[] = []
      const contractGaps: { outlineId: number; label: string; missing: string[] }[] = []
      let dialogueHintCount = 0
      let previous: { shot: AiEditShotLike; outline?: AiOutlineShot; last: FrameInfo | null } | null = null

      const addFinding = (severity: 'blocking' | 'important' | 'suggestion', code: string, outlineId: number | null, title: string, evidence: string, suggestion: string, actions?: any[]) => {
        findings.push({ severity, code, shotId: outlineId, title, evidence, suggestion, actions: actions || [] })
      }

      const ffmpeg = planOnly || args.videoFrames === false ? '' : await resolveFfmpegPath(ctx.settings)
      let tempDir = ''
      let videoChecked = 0
      let videoSkipped = 0
      let videoMismatched = 0
      const VIDEO_CHECK_LIMIT = 12

      for (const [index, shot] of edit.shots.entries()) {
        const source = shotMap.get(shot.outlineId)
        const continuityMode = chainMap.get(shot.outlineId)?.continuity || null
        const scene = sceneOf(shot.outlineId)
        if (source && String(source.positivePrompt || '').trim()) {
          const missingContract: string[] = []
          if (!String(source.beforeState || '').trim()) missingContract.push('镜前状态 beforeState')
          if (!String(source.afterState || '').trim()) missingContract.push('镜后落点 afterState')
          if (!(Array.isArray(source.must) && source.must.length)) missingContract.push('必须项 must')
          if (!(Array.isArray(source.forbid) && source.forbid.length)) missingContract.push('禁止项 forbid')
          if (missingContract.length) contractGaps.push({ outlineId: shot.outlineId, label: label(source, shot.outlineId), missing: missingContract })
        }
        const first = frame(shot.firstRel)
        const last = frame(source?.lastRel)
        const dialogueLines = source?.dialogueLines?.length
          ? source.dialogueLines
          : (String(shot.subtitle || '').trim() ? [{ text: String(shot.subtitle || ''), overlap: false }] : [])
        const dialogues = dialogueLines.map(line => String(line?.text || '').trim()).filter(Boolean).join('\n')
        const dialogueMeasure = measureDialogueLines(dialogueLines)
        const durationMs = Math.max(0, shot.outMs - shot.inMs)
        const hasVideo = shot.takes.some(take => take.kind === 'video')
        const issues: any[] = []
        const actions: any[] = []
        let continuity: any = null
        let videoStart: any = null

        if (!planOnly && !shot.takes.length && !first && !last) {
          issues.push({ code: 'empty-shot', severity: 'blocking', evidence: '没有视频结果，也没有任何已登记结果', suggestion: '删除这个空镜，或直接按剧本生成视频（必须带场景定场图与出场角色参考）' })
          addFinding('blocking', 'empty-shot', shot.outlineId, label(source, shot.outlineId), issues[issues.length - 1].evidence, issues[issues.length - 1].suggestion, [
            { type: 'remove-shot', outlineId: shot.outlineId },
            { type: 'regenerate-video', outlineId: shot.outlineId }
          ])
          removeCandidates.push(shot.outlineId)
        } else if (!planOnly && !shot.takes.length) {
          issues.push({ code: 'missing-material', severity: 'blocking', evidence: '只有图片或帧，没有可用的视频结果', suggestion: '按剧本生成视频；首尾帧由结果视频自动截取，静帧只能作为临时占位' })
          addFinding('blocking', 'missing-material', shot.outlineId, label(source, shot.outlineId), issues[issues.length - 1].evidence, issues[issues.length - 1].suggestion, [
            { type: 'regenerate-video', outlineId: shot.outlineId }
          ])
          regenerateCandidates.push(shot.outlineId)
        } else if (!planOnly && !hasVideo) {
          issues.push({ code: 'still-frame', severity: 'important', evidence: '当前只有图片结果，成片会使用静帧', suggestion: '生成视频结果，或确认这是有意的定格' })
          addFinding('important', 'still-frame', shot.outlineId, label(source, shot.outlineId), issues[issues.length - 1].evidence, issues[issues.length - 1].suggestion, [
            { type: 'regenerate-video', outlineId: shot.outlineId }
          ])
          regenerateCandidates.push(shot.outlineId)
        }

        if (ffmpeg && hasVideo && shot.inMs <= 250 && first) {
          if (videoChecked >= VIDEO_CHECK_LIMIT) {
            videoSkipped++
          } else {
            const selected = shot.takes.find(take => take.kind === 'video' && (shot.takeResultId == null || take.resultId === shot.takeResultId))
            const sourceAbs = selected ? path.join(ctx.db.root, selected.relPath) : ''
            if (selected && sourceAbs && fs.existsSync(sourceAbs)) {
              if (!tempDir) tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-audit-'))
              const dest = path.join(tempDir, `shot-${shot.outlineId}-${videoChecked}.jpg`)
              if (await extractVideoFrame(ffmpeg, sourceAbs, shot.inMs, dest)) {
                const actual = readImage(dest)
                if (actual) {
                  videoChecked++
                  const distance = hamming(first.hash, actual.hash)
                  videoStart = { resultId: selected.resultId, atMs: shot.inMs, distance }
                  if (distance > 14) {
                    videoMismatched++
                    issues.push({ code: 'video-start-mismatch', severity: 'important', evidence: `所选视频入点画面与镜头首帧差异 ${distance}/64，所选 take 与当前首尾帧已脱节，或入点偏了`, suggestion: '切回对应 take 并保存工作台，主进程会按所选 take 自动重抽首尾帧；若仍未更新，再重新登记该视频或检查 FFmpeg。不要用旧帧冒充当前 take' })
                    addFinding('important', 'video-start-mismatch', shot.outlineId, label(source, shot.outlineId), issues[issues.length - 1].evidence, issues[issues.length - 1].suggestion, [
                      { type: 'regenerate-video', outlineId: shot.outlineId },
                      { type: 'reset-in-point', outlineId: shot.outlineId }
                    ])
                    regenerateCandidates.push(shot.outlineId)
                  }
                }
              }
            }
          }
        }

        if (durationMs > 0 && durationMs < 800) {
          issues.push({ code: 'too-short', severity: 'important', evidence: `成片只占 ${(durationMs / 1000).toFixed(1)}s`, suggestion: '延长到动作完整，或与相邻短镜合并/删除' })
          addFinding('important', 'too-short', shot.outlineId, label(source, shot.outlineId), issues[issues.length - 1].evidence, issues[issues.length - 1].suggestion)
        }
        const plannedDurationMs = Math.max(0, Number(source?.durationMs) || 0)
        const rhythmMs = durationMs > 0 ? durationMs : plannedDurationMs
        const dialogueChars = dialogueMeasure.chars
        const effectiveDialogueChars = dialogueMeasure.effectiveChars
        const durationNote = plannedDurationMs > 0 && durationMs > 0 && Math.abs(plannedDurationMs - durationMs) > 100
          ? `（已采用视频实际时长 ${(durationMs / 1000).toFixed(1)}s，镜头记录 ${(plannedDurationMs / 1000).toFixed(1)}s）`
          : ''
        const rhythmIssue = checkDialogueRhythm(rhythmMs, dialogueChars, {
          durationNote,
          usedVideo: !planOnly,
          effectiveChars: effectiveDialogueChars,
          overlapCount: dialogueMeasure.overlapLines
        })
        const charsPerSec = rhythmIssue?.charsPerSec ?? (dialogueChars > 0 && rhythmMs > 0 ? Number((dialogueChars / (rhythmMs / 1000)).toFixed(2)) : null)
        const effectiveCharsPerSec = rhythmIssue?.effectiveCharsPerSec ?? (effectiveDialogueChars > 0 && rhythmMs > 0 ? Number((effectiveDialogueChars / (rhythmMs / 1000)).toFixed(2)) : null)
        if (rhythmIssue) {
          dialogueHintCount += 1
          issues.push({
            code: rhythmIssue.code,
            severity: 'suggestion',
            evidence: rhythmIssue.evidence,
            suggestion: rhythmIssue.suggestion
          })
          addFinding('suggestion', rhythmIssue.code, shot.outlineId, label(source, shot.outlineId), issues[issues.length - 1].evidence, issues[issues.length - 1].suggestion, [
            rhythmIssue.code === 'dialogue-dense'
              ? { type: 'regenerate-video', outlineId: shot.outlineId }
              : { type: 'merge-shots', outlineId: shot.outlineId }
          ])
        }
        if (!planOnly && previous) {
          const prevLast = previous.last
          if (prevLast && first) {
            const distance = hamming(prevLast.hash, first.hash)
            continuity = {
              previousShotId: previous.shot.outlineId,
              previousLastRel: prevLast.rel,
              currentFirstRel: first.rel,
              distance
            }
            if (distance > 12 && continuityMode === 'chain') {
              issues.push({ code: 'continuity-break', severity: 'important', evidence: `本镜首帧与上一镜尾帧差异 ${distance}/64，动作/站位可能接不上`, suggestion: '若本镜应接续上一镜，用 outline_shot_update 把该镜 continuity 改为 chain 后重新生成，让上一镜自动截取的尾帧作本镜首帧；若是有意硬切，确认构图与动作已经明确断开' })
              addFinding('important', 'continuity-break', shot.outlineId, label(source, shot.outlineId), issues[issues.length - 1].evidence, issues[issues.length - 1].suggestion, [
                { type: 'regenerate-video', outlineId: shot.outlineId }
              ])
              relinkCandidates.push({ outlineId: shot.outlineId, sourceOutlineId: previous.shot.outlineId, firstRel: prevLast.rel, distance })
            }
          } else if (previous.outline?.lastRel && !prevLast) {
            issues.push({ code: 'continuity-unverified', severity: 'suggestion', evidence: '上一镜有尾帧引用，但图片文件缺失，无法核对本镜首帧', suggestion: '补回上一镜尾帧或重新生成后再核对' })
            addFinding('suggestion', 'continuity-unverified', shot.outlineId, label(source, shot.outlineId), issues[issues.length - 1].evidence, issues[issues.length - 1].suggestion)
          }
        }

        if (previous?.outline && source && scene.id != null) {
          const prevScene = sceneOf(previous.shot.outlineId)
          const prevDuration = previous.shot.outMs - previous.shot.inMs
          const together = prevDuration + durationMs
          if (prevScene.id === scene.id && together <= 8000 && (prevDuration < 1200 || durationMs < 1200)) {
            issues.push({ code: 'merge-candidate', severity: 'suggestion', evidence: `与上一镜同为「${scene.title || '本场'}」，时长 ${(prevDuration / 1000).toFixed(1)}s + ${(durationMs / 1000).toFixed(1)}s，切点过密`, suggestion: '若动作连续，可合并为一镜并重新生成；若两个动作/机位差异明显则保留硬切' })
            addFinding('suggestion', 'merge-candidate', shot.outlineId, label(source, shot.outlineId), issues[issues.length - 1].evidence, issues[issues.length - 1].suggestion, [
              { type: 'merge-shots', sourceOutlineId: shot.outlineId, intoOutlineId: previous.shot.outlineId }
            ])
            mergeCandidates.push({ sourceOutlineId: shot.outlineId, intoOutlineId: previous.shot.outlineId })
          }
        }

        rows.push({
          order: index + 1,
          outlineId: shot.outlineId,
          title: nodeMap.get(shot.outlineId)?.title || '',
          scene: scene.title,
          sourceKind: nodeMap.get(shot.outlineId)?.sourceKind || 'planned',
          durationMs,
          scriptedDurationMs: source?.durationMs || 0,
          firstRel: shot.firstRel,
          lastRel: source?.lastRel || null,
          results: shot.takes.map(take => ({ resultId: take.resultId, kind: take.kind, relPath: take.relPath })),
          dialogue: dialogues,
          dialogueChars,
          effectiveDialogueChars,
          overlapLines: dialogueMeasure.overlapLines,
          dialogueCharsPerSec: charsPerSec,
          effectiveCharsPerSec,
          continuity,
          videoStart,
          issues,
          actions
        })
        previous = { shot, outline: source, last }
      }
      const scenesWithShots = new Map<number, { title: string; firstShotId: number; count: number }>()
      for (const shot of edit.shots) {
        const scene = sceneOf(shot.outlineId)
        if (scene.id == null) continue
        const existing = scenesWithShots.get(scene.id)
        if (existing) existing.count += 1
        else scenesWithShots.set(scene.id, { title: scene.title, firstShotId: shot.outlineId, count: 1 })
      }
      const sceneStateFields: [string, string][] = [
        ['space', '空间'], ['blocking', '站位'], ['wardrobe', '服装'], ['props', '道具'], ['lighting', '光线'], ['time', '时间']
      ]
      for (const [sceneId, info] of scenesWithShots) {
        if (info.count < 2) continue
        const state = (nodeMap.get(sceneId) as any)?.sceneState || {}
        const missing = sceneStateFields.filter(([field]) => !String(state[field] ?? '').trim()).map(([, label]) => label)
        if (!missing.length) continue
        const title = `场次状态表不完整：${info.title || sceneId}`
        const evidence = `场次「${info.title || sceneId}」共 ${info.count} 镜，sceneState 缺：${missing.join('、')}`
        const suggestion = '用 outline_apply 更新该场次 sceneState（space 空间、blocking 站位、wardrobe 服装、props 道具、lighting 光线、time 时间），写清本场跨镜固定事实；同场后续镜头写提示词与生成审查会以它作连续性依据'
        addFinding('suggestion', 'scene-state-missing', info.firstShotId, title, evidence, suggestion)
      }
      if (contractGaps.length) {
        const preview = contractGaps.slice(0, 6).map(item => `${item.label}（缺 ${item.missing.join('、')}）`).join('；')
        addFinding(
          'suggestion',
          'shot-contract-missing',
          contractGaps[0].outlineId,
          `镜头契约不完整：${contractGaps.length} 镜`,
          `${contractGaps.length} 镜有提示词但缺镜头契约字段：${preview}${contractGaps.length > 6 ? '…' : ''}`,
          '用 plan_draft_save 草稿镜头或 outline_shot_update 写 beforeState（镜前状态）、afterState（镜后落点）、must（必须项数组）、forbid（禁止项数组）；只写与这一镜有关的事实，提示词正文从四项展开并保持一致'
        )
      }
      if (tempDir) {
        try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch {}
      }

      const blocking = findings.filter(item => item.severity === 'blocking').length
      const important = findings.filter(item => item.severity === 'important').length
      const suggestion = findings.filter(item => item.severity === 'suggestion').length
      const videoNote = planOnly
        ? '计划模式，不核对视频'
        : ffmpeg
          ? `视频首帧核对 ${videoChecked} 镜${videoMismatched ? `（${videoMismatched} 镜不一致）` : ''}${videoSkipped ? `，${videoSkipped} 镜因上限跳过` : ''}`
          : '未登记 FFmpeg，跳过视频首帧核对'
      const modeNote = planOnly ? '分镜计划检查（仅台词密度、过短与合并建议）：' : ''
      const empty = rows.length === 0
      const summary = empty
        ? (planOnly ? '当前没有分镜可检查；先用 outline_apply 建场与镜头，再用 outline_shot_update 写入分镜内容。' : '当前没有分镜可检查。')
        : `${modeNote}${rows.length} 镜：阻断 ${blocking}、重要 ${important}、建议 ${suggestion}；空镜/缺料 ${removeCandidates.length + regenerateCandidates.length} 个候选，连续性需处理 ${relinkCandidates.length} 处，可合并 ${mergeCandidates.length} 处，台词密度提示 ${dialogueHintCount} 处；${videoNote}。`
      return {
        summary,
        data: {
          planOnly,
          empty,
          project: { editVersion: edit.version, totalMs: edit.totalMs },
          shots: rows,
          findings,
          video: { available: !!ffmpeg, checked: videoChecked, skipped: videoSkipped, mismatched: videoMismatched },
          candidates: {
            remove: removeCandidates,
            relink: relinkCandidates,
            merge: mergeCandidates,
            regenerate: [...new Set(regenerateCandidates)]
          }
        }
      } as ToolResult
    }
  },
  {
    name: 'shot_restructure',
    description: '按导演审校结论重构分镜：删除无内容镜头，或把相邻镜头合并为一镜。合并会保留目标镜首帧、吸收来源镜尾帧与台词/剧本，时长相加，并移除目标镜旧结果，必须重新生成视频后才能成片；删除会连带移除该镜结果与音轨记录。只允许同一场次内、紧邻的镜头合并。每次删除/合并会先要求批准。',
    permission: 'destructive',
    inputSchema: obj({
      operations: {
        type: 'array',
        minItems: 1,
        maxItems: 30,
        items: obj({
          action: { type: 'string', enum: ['remove', 'merge'] },
          outlineId: { type: 'integer', description: 'remove=要删除的镜头；merge=要并入目标的来源镜头' },
          intoOutlineId: { type: 'integer', description: 'merge 时保留的目标镜头' },
          dropResults: { type: 'boolean', description: 'merge 时是否移除目标镜旧结果，默认 true' }
        }, ['action', 'outlineId'])
      }
    }, ['operations']),
    async run(ctx, args) {
      const outline = ctx.db.getAiOutlineBundle(ctx.projectId)
      if (!outline) throw new Error('项目不存在')
      const nodeMap = new Map(outline.nodes.map(node => [node.id, node]))
      const shotMap = new Map(outline.shots.map(shot => [shot.outlineId, shot]))
      const display = shotDisplayNumbers(outline.nodes, outline.shots)
      const label = (_shot: AiOutlineShot | undefined, outlineId: number): string => display.get(outlineId)?.label || `镜头(${outlineId})`
      const operations = Array.isArray(args.operations) ? args.operations.filter((item: any) => item && Number.isInteger(Number(item.outlineId))) : []
      if (!operations.length) throw new Error('没有要执行的结构修改')
      const removed = new Set<number>()
      const mergeTargets = new Set<number>()
      const mergeUpdates: { outlineId: number; label: string; durationMs: number; lastRel: string | null; dropped: number }[] = []
      for (const [index, raw] of operations.entries()) {
        const outlineId = Number(raw.outlineId)
        const action = raw.action === 'merge' ? 'merge' : 'remove'
        if (!shotMap.has(outlineId)) throw new Error(`第 ${index + 1} 项：镜头 ${outlineId} 不存在`)
        if (removed.has(outlineId)) throw new Error(`镜头 ${outlineId} 在本次操作里重复出现`)
        if (action === 'remove') {
          if (mergeTargets.has(outlineId)) throw new Error(`镜头 ${outlineId} 同时是保留目标与删除对象`)
          removed.add(outlineId)
          continue
        }
        const intoId = Number(raw.intoOutlineId)
        if (!shotMap.has(intoId)) throw new Error(`第 ${index + 1} 项：目标镜头 ${intoId} 不存在`)
        if (intoId === outlineId) throw new Error('不能把镜头合并到自己')
        if (removed.has(intoId)) throw new Error(`目标镜头 ${intoId} 已被安排删除`)
        if (mergeTargets.has(intoId)) throw new Error(`目标镜头 ${intoId} 已被其他合并占用`)
        const sourceNode = nodeMap.get(outlineId)
        const targetNode = nodeMap.get(intoId)
        if (!sourceNode || !targetNode || sourceNode.parentId == null || sourceNode.parentId !== targetNode.parentId) {
          throw new Error(`镜头 ${outlineId} 与 ${intoId} 不在同一场次，不能合并`)
        }
        const siblings = outline.nodes
          .filter(node => node.kind === 'shot' && node.parentId === targetNode.parentId)
          .sort((a, b) => Number(a.sort) - Number(b.sort) || Number(a.id) - Number(b.id))
        const sourceIndex = siblings.findIndex(node => node.id === outlineId)
        const targetIndex = siblings.findIndex(node => node.id === intoId)
        if (sourceIndex !== targetIndex + 1) {
          throw new Error(`只能把紧跟在目标之后的镜头并入目标：${outlineId} 不是 ${intoId} 的下一镜`)
        }
        const target = shotMap.get(intoId)!
        const source = shotMap.get(outlineId)!
        const durationMs = Math.max(1000, Number(target.durationMs || 0) + Number(source.durationMs || 0))
        const mergedDialogue = [
          ...(target.dialogueLines || []),
          ...(source.dialogueLines || []).map((line: any) => ({
            ...line,
            id: `${line?.id || 'line'}-${outlineId}`,
            startMs: line?.startMs == null ? null : Number(line.startMs) + Number(target.durationMs || 0)
          }))
        ]
        const refs = [...(target.refs || [])]
        for (const ref of source.refs || []) {
          if (!refs.some(item => item.kind === ref.kind && item.id === ref.id)) refs.push(ref)
        }
        const patch: AiOutlineShotPatch = {
          durationMs,
          lastRel: source.lastRel || target.lastRel,
          firstRel: target.firstRel || source.firstRel,
          positivePrompt: [target.positivePrompt, source.positivePrompt].map(text => String(text || '').trim()).filter(Boolean).join('\n'),
          audioNote: [target.audioNote, source.audioNote].map(text => String(text || '').trim()).filter(Boolean).join('\n'),
          dialogue: mergedDialogue,
          refs
        }
        const updated = ctx.db.updateOutlineShot(ctx.projectId, intoId, patch)
        if (!updated) throw new Error(`合并目标镜头 ${intoId} 更新失败`)
        let dropped = 0
        if (raw.dropResults !== false) {
          const stale = ctx.db.shotResults(ctx.projectId, intoId).map((row: any) => Number(row.id))
          dropped = ctx.db.deleteShotResults(ctx.projectId, stale)
        }
        removed.add(outlineId)
        mergeTargets.add(intoId)
        mergeUpdates.push({
          outlineId: intoId,
          label: label(updated.shots.find(item => item.outlineId === intoId), intoId),
          durationMs,
          lastRel: source.lastRel || target.lastRel,
          dropped
        })
      }

      const remaining = outline.shots.length - removed.size
      if (remaining < 1) throw new Error('不能删除全部镜头；至少保留一镜')
      if (removed.size) {
        const bundle = ctx.db.applyOutline(ctx.projectId, { removeNodeIds: [...removed] })
        if (!bundle) throw new Error('删除镜头失败')
      }

      const current = ctx.db.edit.getBundle(ctx.projectId)
      let editWarnings: string[] = []
      if (mergeUpdates.length) {
        const shots = current.shots.map(shot => {
          const merged = mergeUpdates.find(item => item.outlineId === shot.outlineId)
          return merged
            ? { outlineId: shot.outlineId, inMs: 0, outMs: merged.durationMs, subtitle: shot.subtitle }
            : { outlineId: shot.outlineId }
        })
        const updatedEdit = await editUpdateCommand({
          db: ctx.db,
          settings: ctx.settings,
          projectId: ctx.projectId,
          patch: { baseVersion: current.version, shots },
          actor: { kind: 'agent', sessionId: ctx.sessionId, turnId: ctx.turnId }
        })
        editWarnings = updatedEdit.warnings
      }

      const deletedEntities = [...removed].map(id => shotEntity(id, label(shotMap.get(id), id)))
      const updatedEntities = mergeUpdates.map(item => shotEntity(item.outlineId, item.label))
      const warnings = [
        ...(mergeUpdates.length
          ? [
              `合并后的镜头已移除旧结果，需要重新生成视频：${mergeUpdates.map(item => item.label).join('、')}`,
              ...(mergeUpdates.some(item => item.durationMs > SHOT_PLAN_LIMITS.shotMaxMs)
                ? [`合并后有镜头达到 ${(Math.max(...mergeUpdates.map(item => item.durationMs)) / 1000).toFixed(1)}s，超过单镜 ${SHOT_PLAN_LIMITS.shotMaxMs / 1000} 秒上限；生成时应缩短或拆回`]
                : [])
            ]
          : []),
        ...editWarnings
      ]
      return {
        summary: `已删除 ${removed.size - mergeUpdates.length} 镜、合并 ${mergeUpdates.length} 组；${mergeUpdates.length ? '合并镜需要重新生成视频。' : '分镜已更新。'}`,
        data: {
          removed: [...removed],
          merged: mergeUpdates,
          editVersion: current.version,
          needsRegeneration: mergeUpdates.map(item => item.outlineId)
        },
        warnings,
        changed: changed([], updatedEntities, deletedEntities)
      } as ToolResult
    }
  }
]

interface AiEditShotLike {
  outlineId: number
  takeResultId: number | null
  inMs: number
  outMs: number
  firstRel: string | null
  subtitle: string
  takes: { resultId: number; kind: 'image' | 'video'; relPath: string }[]
}
