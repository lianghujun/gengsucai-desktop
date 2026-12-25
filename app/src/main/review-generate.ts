import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { DatabaseSync } from 'node:sqlite'
import { aiProjectTypeInfo } from '../shared/ai'
import type { AiEditBundle, AiReviewFinding, AiReviewSeverity } from '../shared/ai'
import type { SettingsState } from '../shared/types'
import { resolveAnalysisRuntime } from './analysis'
import { aspectValue, sampleImage } from './qc'
import { reviewImages } from './vlm'
import { shotLabel } from './shot-label'
import { dialogueExpectedSpeechMs } from './dialogue-timeline'
import { detectSpeechWindow, dialogueSpeechIssues } from './audio-speech-window'

export interface GenerateReviewShot {
  outlineId: number
  expectations?: { label: string; expected: '左' | '中' | '右' | '画外' }[]
}

interface CommandResult {
  code: number | null
  stdout: string
  stderr: string
}

function runCommand(cmd: string, args: string[], timeoutMs = 120000): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      reject(new Error('FFmpeg 超时'))
    }, timeoutMs)
    child.stdout?.on('data', chunk => { stdout = (stdout + String(chunk)).slice(-40000) })
    child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-8000) })
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
  })
}

interface ProbeInfo {
  durationSec: number
  width: number
  height: number
  hasAudio: boolean
}

interface AudioLevels {
  maxDb: number | null
  meanDb: number | null
}

async function probeVideo(ffmpeg: string, file: string): Promise<ProbeInfo | null> {
  const result = await runCommand(ffmpeg, ['-hide_banner', '-nostats', '-i', file]).catch(() => null)
  if (!result) return null
  const durationMatch = result.stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  const sizeMatch = result.stderr.match(/Video:.*?\s(\d{2,5})x(\d{2,5})[\s,]?/)
  const durationSec = durationMatch
    ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])
    : 0
  if (!durationSec || !sizeMatch) return null
  const hasAudio = /Stream\s+#\d+:\d+[^\n]*:\s*Audio:/i.test(result.stderr)
  return { durationSec, width: Number(sizeMatch[1]), height: Number(sizeMatch[2]), hasAudio }
}

async function measureAudio(ffmpeg: string, file: string): Promise<AudioLevels | null> {
  const result = await runCommand(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-']).catch(() => null)
  if (!result) return null
  const parseDb = (label: string): number | null => {
    const match = new RegExp(`${label}:\\s*(-?inf|-?\\d+(?:\\.\\d+)?)\\s*dB`, 'i').exec(result.stderr)
    if (!match) return null
    if (/inf/i.test(match[1])) return -Infinity
    const value = Number(match[1])
    return Number.isFinite(value) ? value : null
  }
  const maxDb = parseDb('max_volume')
  const meanDb = parseDb('mean_volume')
  if (maxDb == null && meanDb == null) return null
  return { maxDb, meanDb }
}

function dbText(value: number | null): string {
  if (value == null) return '未知'
  return Number.isFinite(value) ? `${value.toFixed(1)} dBFS` : '-∞ dBFS'
}

async function extractFrame(ffmpeg: string, file: string, atSec: number, dest: string): Promise<boolean> {
  const result = await runCommand(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', Math.max(0, atSec).toFixed(3), '-i', file, '-frames:v', '1', '-y', dest]).catch(() => null)
  return !!result && result.code === 0 && fs.existsSync(dest) && fs.statSync(dest).size >= 512
}

interface TargetShot {
  index: number
  shot: AiEditBundle['shots'][number]
  outlineId: number
  label: string
  title: string
  prompt: string
  characters: string
  dialogue: string
  dialogueTexts: string[]
  speakers: string[]
  transcript?: string
  hasDialogue: boolean
  expectedSpeechMs: number
  sceneState: string
  contract: string
  expectations: { label: string; expected: string }[]
}

interface VisionUnit {
  target: TargetShot
  files: string[]
  frames: { at: number; label: string }[]
}

function checkOf(code: string): string {
  if (code === 'gen-scene-mismatch') return '场景'
  if (code === 'gen-cast-mismatch') return '人物'
  if (code === 'gen-action-mismatch') return '动作与情绪'
  if (code === 'gen-stage-position') return '站位与空间'
  if (code === 'gen-readable-text') return '文字'
  if (code === 'gen-contract-mismatch') return '镜头契约'
  if (code === 'gen-lip-mismatch') return '口型与说话人'
  if (code === 'gen-dialogue-mismatch') return '台词'
  if (code === 'gen-no-audio' || code === 'gen-silent-audio' || code === 'gen-low-audio' || code === 'gen-speech-short' || code === 'gen-speech-late' || code === 'gen-speech-trail') return '声音'
  return '画质'
}

export async function runGenerateChecks(input: {
  db: DatabaseSync
  root: string
  bundle: AiEditBundle
  settings: SettingsState
  ffmpeg: string
  shots?: GenerateReviewShot[]
  signal?: AbortSignal
  onProgress?: (done: number, total: number) => void
  transcribe?: (file: string, signal?: AbortSignal) => Promise<{ text: string; model?: string } | null>
}): Promise<{ findings: AiReviewFinding[]; model: string | null; warnings: string[] }> {
  const { db, root, bundle, settings } = input
  const ffmpeg = String(input.ffmpeg || '').trim()
  const warnings: string[] = []
  const findings: AiReviewFinding[] = []
  let index = 0
  const push = (severity: AiReviewSeverity, code: string, check: string, shotId: number | null, title: string, evidence: string, suggestion: string, confidence = 0.9, source: 'qc' | 'vision' = 'qc') => {
    findings.push({
      key: `gen:${code}:${shotId ?? 'sequence'}:${index++}`,
      severity,
      code,
      check,
      shotId,
      title,
      evidence,
      suggestion,
      confidence,
      source
    })
  }
  const chosen = new Map<number, GenerateReviewShot>(
    (input.shots || []).filter(item => Number.isInteger(Number(item?.outlineId))).map(item => [Number(item.outlineId), item])
  )
  const targets: TargetShot[] = []
  const meta = new Map<number, any>()
  for (const row of db.prepare('SELECT outline_id, positive_prompt, negative_prompt, before_state, after_state, must_json, forbid_json, characters_json, dialogue, dialogue_json FROM ai_outline_shots WHERE project_id = ?').all(bundle.projectId) as any[]) {
    meta.set(Number(row.outline_id), row)
  }
  const sceneStateByShot = new Map<number, string>()
  try {
    const nodeRows = db.prepare('SELECT id, parent_id, kind, environment, scene_space, scene_blocking, scene_wardrobe, scene_props, scene_lighting, scene_time FROM ai_outline_nodes WHERE project_id = ?').all(bundle.projectId) as any[]
    const sceneRows = new Map(nodeRows.filter(row => row.kind === 'scene').map(row => [Number(row.id), row]))
    for (const row of nodeRows) {
      if (row.kind !== 'shot' || row.parent_id == null) continue
      const scene = sceneRows.get(Number(row.parent_id))
      if (!scene) continue
      const parts = [
        scene.environment ? `环境：${String(scene.environment)}` : '',
        scene.scene_space ? `空间：${String(scene.scene_space)}` : '',
        scene.scene_blocking ? `站位：${String(scene.scene_blocking)}` : '',
        scene.scene_wardrobe ? `服装：${String(scene.scene_wardrobe)}` : '',
        scene.scene_props ? `道具：${String(scene.scene_props)}` : '',
        scene.scene_lighting ? `光线：${String(scene.scene_lighting)}` : '',
        scene.scene_time ? `时间：${String(scene.scene_time)}` : ''
      ].filter(Boolean)
      if (parts.length) sceneStateByShot.set(Number(row.id), parts.join('；'))
    }
  } catch {}
  const castVoice = new Map<string, { name: string; voiceRel: string | null }>()
  try {
    for (const row of db.prepare('SELECT cast_id, name, voice_rel FROM ai_project_cast WHERE project_id = ? AND removed = 0').all(bundle.projectId) as any[]) {
      castVoice.set(String(row.cast_id || ''), { name: String(row.name || ''), voiceRel: row.voice_rel ? String(row.voice_rel) : null })
    }
  } catch {}
  bundle.shots.forEach((shot, shotIndex) => {
    if (chosen.size && !chosen.has(shot.outlineId)) return
    const info = meta.get(shot.outlineId) || {}
    let characters = ''
    try {
      const list = JSON.parse(String(info.characters_json || '[]'))
      characters = (Array.isArray(list) ? list : []).map((entry: any) => String(entry?.name || entry?.id || entry || '')).filter(Boolean).join('、')
    } catch {}
    let dialogueLines: { text?: string | null; overlap?: boolean | null; castId?: string | null; speaker?: string | null }[] = []
    try {
      const lines = JSON.parse(String(info.dialogue_json || '[]'))
      if (Array.isArray(lines)) dialogueLines = lines
    } catch {}
    if (!dialogueLines.some(line => String(line?.text || '').trim())) {
      dialogueLines = String(info.dialogue || '').trim() ? [{ text: String(info.dialogue || '') }] : []
    }
    const hasDialogue = dialogueLines.length > 0
    const speakers: string[] = []
    for (const line of dialogueLines) {
      const castId = String(line?.castId || '').trim()
      const speaker = String(line?.speaker || '').trim()
      const name = speaker || castVoice.get(castId)?.name || ''
      if (name) speakers.push(name)
    }
    const parseContractItems = (raw: unknown): string[] => {
      try {
        const parsed = JSON.parse(String(raw || '[]'))
        return Array.isArray(parsed) ? parsed.map((item: any) => String(item || '')).filter(Boolean) : []
      } catch { return [] }
    }
    const must = parseContractItems(info.must_json)
    const forbid = parseContractItems(info.forbid_json)
    const contract = [
      info.before_state ? `镜前状态：${String(info.before_state)}` : '',
      info.after_state ? `镜后落点：${String(info.after_state)}` : '',
      must.length ? `必须项：${must.join('；')}` : '',
      forbid.length ? `禁止项：${forbid.join('；')}` : '',
      info.negative_prompt ? `负向约束：${String(info.negative_prompt)}` : ''
    ].filter(Boolean).join('；')
    targets.push({
      index: shotIndex,
      shot,
      outlineId: shot.outlineId,
      label: shotLabel(shotIndex),
      title: shotLabel(shotIndex),
      prompt: String(info.positive_prompt || '').replace(/\n/g, ' / '),
      characters,
      dialogue: String(info.dialogue || '').replace(/\n/g, ' / '),
      dialogueTexts: dialogueLines.map(line => String(line?.text || '').trim()).filter(Boolean),
      speakers: [...new Set(speakers)],
      hasDialogue,
      expectedSpeechMs: dialogueExpectedSpeechMs(dialogueLines),
      sceneState: sceneStateByShot.get(shot.outlineId) || '',
      contract,
      expectations: chosen.get(shot.outlineId)?.expectations || []
    })
  })
  if (!targets.length) {
    warnings.push('没有可审查的镜头')
    return { findings, model: null, warnings }
  }
  if (!input.transcribe && targets.some(target => target.dialogueTexts.length)) {
    warnings.push('未配置 VoiceBox 转写通道，本次生成审查未提供本地语音转写文字')
  }

  const tempRoot = path.join(root, 'ai-projects', String(bundle.projectId), 'review-tmp', `gen-${Date.now()}`)
  const units: VisionUnit[] = []
  try {
    fs.mkdirSync(tempRoot, { recursive: true })
    for (const target of targets) {
      const shot = target.shot
      const take = shot.takes.find(entry => entry.resultId === shot.takeResultId) || shot.takes[0] || null
      if (!take) {
        push('blocking', 'gen-missing', '素材', shot.outlineId, target.label, '没有选中任何生成结果', '先为该镜头生成并登记视频结果')
        continue
      }
      if (take.kind === 'image') {
        push('blocking', 'gen-image-result', '素材', shot.outlineId, target.label, '当前登记的是图片结果，不是视频', '生成一条视频结果；图片只能作为静帧或首帧')
        continue
      }
      const file = path.join(root, take.relPath)
      if (!fs.existsSync(file)) {
        push('blocking', 'gen-missing-file', '素材', shot.outlineId, target.label, `结果文件不存在：${take.relPath}`, '重新登记结果或重新生成')
        continue
      }
      const unit: VisionUnit = { target, files: [], frames: [] }
      if (!ffmpeg) {
        warnings.push('未登记 FFmpeg：跳过时长、画幅与镜内剪辑检查，只做首帧图片抽检')
        const rel = shot.firstRel ? path.join(root, shot.firstRel) : ''
        if (rel && fs.existsSync(rel)) {
          unit.files.push(rel)
          unit.frames.push({ at: 0, label: '首帧' })
        }
        if (unit.files.length) units.push(unit)
        continue
      }
      const probe = await probeVideo(ffmpeg, file)
      if (!probe) {
        push('blocking', 'gen-undecodable', '素材', shot.outlineId, target.label, 'FFmpeg 读不到时长与分辨率，文件可能损坏或格式不支持', '重新生成或换一条结果')
        continue
      }
      const targetMs = Number(shot.durationMs) || 0
      if (targetMs > 0 && Math.abs(probe.durationSec * 1000 - targetMs) > Math.max(600, targetMs * 0.08)) {
        push('important', 'gen-duration', '时长', shot.outlineId, target.label, `实际 ${probe.durationSec.toFixed(2)}s，分镜要求 ${(targetMs / 1000).toFixed(2)}s`, '重生成接近目标时长的结果，或确认剪辑时裁切/变速能补足')
      }
      const project = db.prepare('SELECT aspect_ratio, resolution FROM ai_projects WHERE id = ?').get(bundle.projectId) as any
      const expectedAspect = aspectValue(project?.aspect_ratio) || 16 / 9
      const ratio = probe.width / probe.height
      if (Math.abs(ratio - expectedAspect) / expectedAspect > 0.08) {
        push('important', 'gen-aspect', '画幅', shot.outlineId, target.label, `实际 ${probe.width}×${probe.height}（${ratio.toFixed(2)}:1），项目为 ${expectedAspect.toFixed(2)}:1`, '换成与项目同画幅的结果，或确认裁切是设计选择')
      }
      if (probe.width < 720 || probe.height < 400) {
        push('suggestion', 'gen-lowres', '清晰度', shot.outlineId, target.label, `视频只有 ${probe.width}×${probe.height}`, '换用更高分辨率档位重新生成')
      }
      if (!probe.hasAudio) {
        if (target.hasDialogue) {
          push('blocking', 'gen-no-audio', '声音', shot.outlineId, target.label, '镜头有台词，但视频没有音频流', '在支持原生带声的通道重新生成，检查台词与音色参考是否随任务发送')
        } else {
          push('important', 'gen-no-audio', '声音', shot.outlineId, target.label, '视频没有音频流', '若需要环境声或原生声请重新生成；纯无声镜头可豁免并写明理由')
        }
      } else if (target.hasDialogue) {
        const levels = await measureAudio(ffmpeg, file)
        if (!levels) {
          warnings.push('音频电平检测不可用，未能核对台词镜头是否有声')
        } else if (levels.maxDb == null || levels.maxDb <= -60) {
          push('blocking', 'gen-silent-audio', '声音', shot.outlineId, target.label, `台词镜头音轨几乎静音（最大音量 ${dbText(levels.maxDb)}，平均 ${dbText(levels.meanDb)}）`, '检查台词与说话人音色是否生效后重新生成')
        } else if (levels.maxDb < -35 || (levels.meanDb != null && levels.meanDb < -45)) {
          push('important', 'gen-low-audio', '声音', shot.outlineId, target.label, `台词镜头音量偏低（最大 ${dbText(levels.maxDb)}，平均 ${dbText(levels.meanDb)}）`, '确认台词是否完整可听；必要时提高音色参考或重新生成')
        }
        if (target.expectedSpeechMs >= 1200 && (!levels || levels.maxDb == null || levels.maxDb > -60)) {
          const totalMs = Math.round(probe.durationSec * 1000)
          const speech = await detectSpeechWindow(ffmpeg, file, totalMs)
          for (const issue of dialogueSpeechIssues(speech, target.expectedSpeechMs, totalMs)) {
            push(issue.severity, issue.code, '声音', shot.outlineId, target.label, issue.evidence, issue.suggestion)
          }
        }
        const audible = !levels || (levels.maxDb != null && levels.maxDb > -60)
        if (audible && target.dialogueTexts.length && input.transcribe) {
          if (input.signal?.aborted) {
            warnings.push(`镜头 ${target.label} 审查已取消，台词转写未完成`)
          } else {
            try {
              const transcript = await input.transcribe(file, input.signal)
              const text = String(transcript?.text ?? '').trim()
              if (text) target.transcript = text
              else warnings.push(`镜头 ${target.label} 本地转写没有返回文字，未供台词核对`)
            } catch (error: any) {
              warnings.push(`镜头 ${target.label} 本地转写失败：${String(error?.message || error)}`)
            }
          }
        }
      }
      const ratios = [0.15, 0.5, 0.85]
      const samples: { mean: number; max: number }[] = []
      for (const [frameIndex, at] of ratios.entries()) {
        const dest = path.join(tempRoot, `${shot.outlineId}-${frameIndex}.png`)
        if (!(await extractFrame(ffmpeg, file, probe.durationSec * at, dest))) continue
        const info = sampleImage(dest)
        if (info) samples.push({ mean: info.mean, max: info.max })
        unit.files.push(dest)
        unit.frames.push({ at: Math.round(probe.durationSec * at * 100) / 100, label: `${Math.round(at * 100)}%` })
      }
      if (samples.length && samples.every(item => item.mean < 12 && item.max < 48)) {
        push('blocking', 'gen-dark', '黑场', shot.outlineId, target.label, `三个采样帧整体亮度 ${samples.map(item => item.mean.toFixed(1)).join('、')}/255、最亮 ${samples.map(item => item.max.toFixed(0)).join('、')}/255，基本全黑`, '这条结果基本全黑，检查生成是否失败并重生成')
      } else if (samples.length && samples[samples.length - 1].mean < 10 && samples[samples.length - 1].max < 40) {
        push('important', 'gen-dark-tail', '黑场', shot.outlineId, target.label, `尾段采样帧几乎全黑（亮度 ${samples[samples.length - 1].mean.toFixed(1)}/255、最亮 ${samples[samples.length - 1].max.toFixed(0)}/255）`, '确认结尾是否被截断或生成失败')
      }
      if (unit.files.length) units.push(unit)
    }

    let runtime: any = null
    try {
      runtime = resolveAnalysisRuntime(settings)
    } catch (error: any) {
      warnings.push(`未启用生成视觉审查：${error?.message || error}`)
    }
    let model: string | null = null
    if (runtime && units.length) {
      model = runtime.name || runtime.model || null
      const batches: VisionUnit[][] = []
      let batch: VisionUnit[] = []
      let images = 0
      for (const unit of units) {
        if (batch.length >= 3 || images + unit.files.length > 9) {
          batches.push(batch)
          batch = []
          images = 0
        }
        batch.push(unit)
        images += unit.files.length
      }
      if (batch.length) batches.push(batch)
      const typeRow = db.prepare('SELECT project_type FROM ai_projects WHERE id = ?').get(bundle.projectId) as any
      const typeName = aiProjectTypeInfo(typeRow?.project_type).name
      const system = [
        `你是${typeName}的生成审查员。只根据给出的视频采样帧与镜头要求判断，不要编造画面里没有的内容。`,
        '每个生成段会给 2–3 张采样帧（15%/50%/85% 时间点）、分镜提示词、出场人物、台词，以及（可选）各主体应在画面的左/中/右位置。一个生成段内允许有连续切镜，采样帧之间景别或机位变化不算问题。',
        '重点核对：人物是否凭空多出/减少、是否与提示词写的站位和室内外关系一致（例如写清人在窗外或室内却颠倒、人物悬空、隔着玻璃的关系画错）、服装/年龄/发型是否一致、动作与表情情绪是否对上提示词、该入画的说话双方是否都在画内。不要只凭画风偏好挑刺。',
        '条目给出「场次状态」时，它是本场跨镜固定的空间/站位/服装/道具/光线/时间事实；画面中的时间、光线、服装、空间或站位与它明显冲突时也要报告，用对应代码。',
        '条目给出「镜头契约」时，核对必须项是否在画面出现、禁止项是否出现、画面是否明显违背镜前状态/镜后落点/负向约束；明显违背用 gen-contract-mismatch 报告。',
        '条目有台词时，对照分镜台词与「本地语音转写」判断台词是否完整说出：明显漏读、截断、说错或换成别的台词时，用 gen-dialogue-mismatch 报告；同音误识或转写缺失可能造成误判，只在差异足够明确时报告，不逐字苛求。同时核对台词对应的说话人是否按提示词入画或保持画外声，以及可见说话人在采样帧中是否处于说话状态（口部张开、有说话动作）；如果提示词要求可见人物说台词而画面明显闭口或不是说话状态，用 gen-lip-mismatch 报告（只凭采样帧粗判口型状态，不逐字对时）。',
        '只报告明确的问题，代码只能用：gen-scene-mismatch（场景/时间/光照与要求不符）、gen-cast-mismatch（人物数量、服装、发型、年龄等特征不符）、gen-action-mismatch（动作/情绪/朝向/视线与要求不符）、gen-stage-position（人物站位、室内外关系、画面空间与要求不符或违背常识）、gen-contract-mismatch（画面违背镜头契约的必须项/禁止项/镜前镜后状态/负向约束）、gen-dialogue-mismatch（结合本地转写看，台词明显漏读、截断、说错或替换）、gen-lip-mismatch（台词说话人未按提示词入画，或可见说话人明显不是说话状态）、gen-readable-text（出现清晰可读文字且要求里没有）、gen-artifact（明显糊、畸变、肢体错误、水印）。',
        'severity：画面与要求明显冲突或不可用记 blocking；一致性偏差记 important；画质/构图偏好记 suggestion。',
        '输出严格 JSON：{"findings":[{"severity":"blocking|important|suggestion","code":"上面的代码之一","shotId":镜头#编号,"evidence":"看到的具体证据","suggestion":"可执行的修法","confidence":0到1}]}',
        '不要输出没有问题镜头；shotId 必须使用条目里的 #编号。'
      ].join('\n')
      let completed = 0
      input.onProgress?.(0, batches.length)
      for (const [batchNo, chunk] of batches.entries()) {
        const files: string[] = []
        const lines = chunk.map(unit => {
          const refs = unit.files.map(file => {
            const order = files.push(file)
            const frame = unit.frames[files.length - 1]
            return `图${order}(${frame?.label || ''})`
          }).join('、')
          const expectText = unit.target.expectations.length
            ? `；方位要求：${unit.target.expectations.map(item => `${item.label}应在画面${item.expected}`).join('，')}`
            : ''
          const sceneText = unit.target.sceneState ? `；场次状态：${unit.target.sceneState.slice(0, 500)}` : ''
          const contractText = unit.target.contract ? `；镜头契约：${unit.target.contract.slice(0, 600)}` : ''
          const transcriptText = unit.target.transcript ? `；本地语音转写：${unit.target.transcript.slice(0, 500)}` : ''
          return `镜头 #${unit.target.outlineId}《${unit.target.label}》 采样帧：${refs}；分镜提示词：${unit.target.prompt.slice(0, 1400) || '无'}；出场人物：${unit.target.characters || '未登记'}；台词：${unit.target.dialogue.slice(0, 400) || '无'}；说话人：${unit.target.speakers.join('、') || '未登记'}${transcriptText}${sceneText}${contractText}${expectText}`
        })
        const user = `生成审查（本批 ${chunk.length} 镜；图片编号即消息中的图片顺序）：\n${lines.join('\n')}\n\n请只输出 JSON。`
        try {
          const result = await reviewImages(runtime, system, user, files, input.signal)
          const chunkIds = new Set(chunk.map(unit => unit.target.outlineId))
          for (const item of result.findings) {
            const shotId = item.shotId != null && chunkIds.has(item.shotId)
              ? item.shotId
              : chunk.length === 1 ? chunk[0].target.outlineId : null
            const shot = bundle.shots.find(entry => entry.outlineId === shotId)
            push(
              item.severity,
              item.code || 'gen-visual',
              checkOf(item.code),
              shotId,
              shot ? shotLabel(bundle.shots.indexOf(shot)) : '生成审查',
              item.evidence,
              item.suggestion,
              item.confidence,
              'vision'
            )
          }
          completed++
          input.onProgress?.(completed, batches.length)
        } catch (error: any) {
          const reason = String(error?.message || error)
          warnings.push(`生成视觉审查批次 ${batchNo + 1}/${batches.length} 失败：${reason}`)
          for (const unit of chunk) {
            push(
              'important',
              'gen-vision-incomplete',
              '画面',
              unit.target.outlineId,
              '视觉审查未完成',
              `视觉审查批次 ${batchNo + 1}/${batches.length} 失败：${reason}`,
              '重新运行 review_generate 完成视觉审查；如模型暂不可用，先解决模型连接或配置，不能把未审查当作通过',
              1,
              'vision'
            )
          }
        }
      }
    }
    return { findings, model, warnings }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
}
