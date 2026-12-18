import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { DatabaseSync } from 'node:sqlite'
import { aiProjectTypeInfo } from '../shared/ai'
import type { AiEditBundle, AiReviewFinding, AiReviewSeverity } from '../shared/ai'
import type { SettingsState } from '../shared/types'
import { resolveAnalysisRuntime } from './analysis'
import { sampleImage } from './qc'
import { reviewImages } from './vlm'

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
  return { durationSec, width: Number(sizeMatch[1]), height: Number(sizeMatch[2]) }
}

async function detectSceneCuts(ffmpeg: string, file: string): Promise<number[]> {
  const result = await runCommand(ffmpeg, [
    '-hide_banner', '-nostats', '-i', file,
    '-vf', "select='gt(scene,0.34)',metadata=mode=print:file=-",
    '-an', '-f', 'null', '-'
  ]).catch(() => null)
  if (!result || result.code !== 0) return []
  const cuts: number[] = []
  let pending: number | null = null
  for (const line of result.stdout.split(/\r?\n/)) {
    const pts = line.match(/pts_time:([0-9.]+)/)
    if (pts) { pending = Math.round(Number(pts[1]) * 100) / 100; continue }
    if (/lavfi\.scene_score=/.test(line) && pending != null) {
      if (!cuts.some(at => Math.abs(at - pending!) < 0.05)) cuts.push(pending)
      pending = null
    }
  }
  return cuts
}

async function extractFrame(ffmpeg: string, file: string, atSec: number, dest: string): Promise<boolean> {
  const result = await runCommand(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', Math.max(0, atSec).toFixed(3), '-i', file, '-frames:v', '1', '-y', dest]).catch(() => null)
  return !!result && result.code === 0 && fs.existsSync(dest) && fs.statSync(dest).size >= 512
}

function aspectNumber(value: string | null | undefined): number | null {
  const match = String(value || '').match(/(\d+(?:\.\d+)?)\s*[:：]\s*(\d+(?:\.\d+)?)/)
  if (!match) return null
  const width = Number(match[1])
  const height = Number(match[2])
  return width > 0 && height > 0 ? width / height : null
}

function shotLabel(title: unknown, index: number): string {
  const text = String(title || '').trim()
  if (!text || /^[0-9a-f]{16,}$/i.test(text) || /\.(png|jpe?g|webp|mp4|mov|webm|mkv)$/i.test(text)) return `镜头 ${index + 1}`
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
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
  if (code === 'gen-action-mismatch' || code === 'gen-stage-position') return '动作与站位'
  if (code === 'gen-readable-text') return '文字'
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
}): Promise<{ findings: AiReviewFinding[]; model: string | null; warnings: string[] }> {
  const { db, root, bundle, settings } = input
  const ffmpeg = String(input.ffmpeg || '').trim()
  const warnings: string[] = []
  const findings: AiReviewFinding[] = []
  let index = 0
  const push = (severity: AiReviewSeverity, code: string, check: string, shotId: number | null, title: string, evidence: string, suggestion: string, confidence = 0.9) => {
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
      source: 'qc'
    })
  }
  const chosen = new Map<number, GenerateReviewShot>(
    (input.shots || []).filter(item => Number.isInteger(Number(item?.outlineId))).map(item => [Number(item.outlineId), item])
  )
  const targets: TargetShot[] = []
  const meta = new Map<number, any>()
  for (const row of db.prepare('SELECT outline_id, positive_prompt, characters_json, dialogue FROM ai_outline_shots WHERE project_id = ?').all(bundle.projectId) as any[]) {
    meta.set(Number(row.outline_id), row)
  }
  bundle.shots.forEach((shot, shotIndex) => {
    if (chosen.size && !chosen.has(shot.outlineId)) return
    const info = meta.get(shot.outlineId) || {}
    let characters = ''
    try {
      const list = JSON.parse(String(info.characters_json || '[]'))
      characters = (Array.isArray(list) ? list : []).map((entry: any) => String(entry?.name || entry?.id || entry || '')).filter(Boolean).join('、')
    } catch {}
    targets.push({
      index: shotIndex,
      shot,
      outlineId: shot.outlineId,
      label: shotLabel(shot.title, shotIndex),
      title: String(shot.title || ''),
      prompt: String(info.positive_prompt || '').replace(/\n/g, ' / '),
      characters,
      dialogue: String(info.dialogue || '').replace(/\n/g, ' / '),
      expectations: chosen.get(shot.outlineId)?.expectations || []
    })
  })
  if (!targets.length) {
    warnings.push('没有可审查的镜头')
    return { findings, model: null, warnings }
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
      const expectedAspect = aspectNumber(project?.aspect_ratio) || 16 / 9
      const ratio = probe.width / probe.height
      if (Math.abs(ratio - expectedAspect) / expectedAspect > 0.08) {
        push('important', 'gen-aspect', '画幅', shot.outlineId, target.label, `实际 ${probe.width}×${probe.height}（${ratio.toFixed(2)}:1），项目为 ${expectedAspect.toFixed(2)}:1`, '换成与项目同画幅的结果，或确认裁切是设计选择')
      }
      if (probe.width < 720 || probe.height < 400) {
        push('suggestion', 'gen-lowres', '清晰度', shot.outlineId, target.label, `视频只有 ${probe.width}×${probe.height}`, '换用更高分辨率档位重新生成')
      }
      const cuts = await detectSceneCuts(ffmpeg, file)
      if (cuts.length) {
        push('blocking', 'gen-inner-cut', '镜内剪辑', shot.outlineId, target.label, `镜内出现隐形剪辑点：${cuts.map(at => `${at.toFixed(2)}s`).join('、')}`, '一镜只能一台机位；改机位/状态或提示词后重生成，不盲目重试原视频')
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
        '每个镜头会给 2–3 张采样帧（15%/50%/85% 时间点）、分镜提示词、出场人物、台词，以及（可选）各主体应在画面的左/中/右位置。',
        '只报告明确的问题，代码只能用：gen-scene-mismatch（场景/时间/光照与要求不符）、gen-cast-mismatch（人物数量、服装、发型、年龄等特征不符）、gen-action-mismatch（动作/朝向/视线与要求不符）、gen-stage-position（主体位置与给定方位不符）、gen-readable-text（出现清晰可读文字且要求里没有）、gen-artifact（明显糊、畸变、肢体错误、水印）。',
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
          return `镜头 #${unit.target.outlineId}《${unit.target.label}》 采样帧：${refs}；分镜提示词：${unit.target.prompt.slice(0, 300) || '无'}；出场人物：${unit.target.characters || '未登记'}；台词：${unit.target.dialogue.slice(0, 200) || '无'}${expectText}`
        })
        const user = `生成审查（本批 ${chunk.length} 镜；图片编号即消息中的图片顺序）：\n${lines.join('\n')}\n\n请只输出 JSON。`
        try {
          const result = await reviewImages(runtime, system, user, files, input.signal)
          for (const item of result.findings) {
            const shot = bundle.shots.find(entry => entry.outlineId === item.shotId)
            push(
              item.severity,
              item.code || 'gen-visual',
              checkOf(item.code),
              item.shotId,
              shot ? shotLabel(shot.title, bundle.shots.indexOf(shot)) : '生成审查',
              item.evidence,
              item.suggestion,
              item.confidence
            )
          }
          completed++
          input.onProgress?.(completed, batches.length)
        } catch (error: any) {
          warnings.push(`生成视觉审查批次 ${batchNo + 1}/${batches.length} 失败：${error?.message || error}`)
        }
      }
    }
    return { findings, model, warnings }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
}
