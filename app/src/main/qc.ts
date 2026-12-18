import fs from 'node:fs'
import path from 'node:path'
import { nativeImage } from 'electron'
import type { AiEditBundle, AiReviewFinding } from '../shared/ai'

interface FrameSample {
  shotIndex: number
  shotId: number
  label: string
  file: string
  hash: string
  mean: number
  max: number
  width: number
  height: number
}

function hamming(a: string, b: string): number {
  let diff = 0
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) if (a[i] !== b[i]) diff++
  return diff + Math.abs(a.length - b.length)
}

export function sampleImage(file: string): { hash: string; mean: number; max: number; width: number; height: number } | null {
  if (typeof (nativeImage as any)?.createFromPath !== 'function') return null
  const image = nativeImage.createFromPath(file)
  if (image.isEmpty()) return null
  const size = image.getSize()
  if (!size.width || !size.height) return null
  const small = image.resize({ width: 9, height: 8 })
  const bitmap = small.toBitmap()
  if (bitmap.length < 9 * 8 * 4) return null
  const gray: number[] = []
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 9; x++) {
      const i = (y * 9 + x) * 4
      gray.push(bitmap[i] * 0.114 + bitmap[i + 1] * 0.587 + bitmap[i + 2] * 0.299)
    }
  }
  let hash = ''
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) hash += gray[y * 9 + x] > gray[y * 9 + x + 1] ? '1' : '0'
  }
  const detail = (size.width > 160 ? image.resize({ width: 160 }) : image).toBitmap()
  let sum = 0
  let max = 0
  for (let i = 0; i + 2 < detail.length; i += 4) {
    const value = detail[i] * 0.114 + detail[i + 1] * 0.587 + detail[i + 2] * 0.299
    sum += value
    if (value > max) max = value
  }
  const pixels = Math.max(1, detail.length / 4)
  return {
    hash,
    mean: sum / pixels,
    max,
    width: size.width,
    height: size.height
  }
}

function aspectValue(value: string | null | undefined): number | null {
  const match = String(value || '').match(/(\d+(?:\.\d+)?)\s*[:：]\s*(\d+(?:\.\d+)?)/)
  if (!match) return null
  const width = Number(match[1])
  const height = Number(match[2])
  return width > 0 && height > 0 ? width / height : null
}

function shotLabel(title: unknown, index: number): string {
  const text = String(title || '').trim()
  if (!text) return `镜头 ${index + 1}`
  if (/^[0-9a-f]{16,}$/i.test(text) || /^[0-9a-f]{8}-[0-9a-f-]{20,}$/i.test(text)) return `镜头 ${index + 1}`
  if (/\.(png|jpe?g|webp|gif|bmp|mp4|mov|webm|mkv)$/i.test(text)) return `镜头 ${index + 1}`
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
}

export function qcFindings(root: string, bundle: AiEditBundle, projectAspect?: string | null): AiReviewFinding[] {
  const samples: FrameSample[] = []
  bundle.shots.forEach((shot, shotIndex) => {
    const selected = shot.takes.find(take => take.resultId === shot.takeResultId)
    const rel = selected?.kind === 'image' ? selected.relPath : shot.firstRel
    if (!rel) return
    const file = path.join(root, rel)
    if (!fs.existsSync(file)) return
    const info = sampleImage(file)
    if (!info) return
    samples.push({
      shotIndex,
      shotId: shot.outlineId,
      label: shotLabel(shot.title, shotIndex),
      file,
      ...info
    })
  })
  if (!samples.length) return []

  const out: AiReviewFinding[] = []
  let index = 0
  const add = (severity: AiReviewFinding['severity'], code: string, shotId: number | null, title: string, evidence: string, suggestion: string) => {
    const check = code === 'qc-aspect' ? '画幅'
      : code === 'qc-lowres' ? '清晰度'
        : code === 'qc-dark' ? '黑场'
          : code === 'qc-continuity' ? '衔接' : '重复画面'
    out.push({
      key: `qc:${code}:${shotId ?? 'sequence'}:${index++}`,
      severity,
      code,
      check,
      shotId,
      title,
      evidence,
      suggestion,
      confidence: 0.9,
      source: 'qc'
    })
  }

  const expected = aspectValue(projectAspect) || 16 / 9
  let previous: FrameSample | null = null
  let previousLast: { label: string; shotId: number; hash: string } | null = null
  for (const item of samples) {
    const shot = bundle.shots.find(entry => entry.outlineId === item.shotId)
    const lastRel = shot?.lastRel || null
    const lastFile = lastRel ? path.join(root, lastRel) : ''
    const lastInfo = lastFile && fs.existsSync(lastFile) ? sampleImage(lastFile) : null
    const ratio = item.width / item.height
    if (Math.abs(ratio - expected) / expected > 0.08) {
      add(
        'important',
        'qc-aspect',
        item.shotId,
        `画幅不一致 · ${item.label}`,
        `首帧 ${item.width}×${item.height}（${ratio.toFixed(2)}:1），成片为 ${expected.toFixed(2)}:1`,
        '换成与成片同画幅的镜头，或确认黑边/裁切是设计选择'
      )
    }
    if (item.width < 640 || item.height < 360) {
      add('suggestion', 'qc-lowres', item.shotId, `清晰度偏低 · ${item.label}`, `首帧只有 ${item.width}×${item.height}`, '换用更高清的结果，避免成片发虚')
    }
    if (item.mean < 16 && item.max < 64) {
      add('important', 'qc-dark', item.shotId, `疑似黑场 · ${item.label}`, `首帧平均亮度 ${item.mean.toFixed(1)}/255、最亮 ${item.max.toFixed(0)}/255，几乎全黑`, '检查这条结果是否生成失败或漏帧；有意黑场可豁免')
    }
    if (previousLast && previousLast.shotId !== item.shotId) {
      const gap = hamming(previousLast.hash, item.hash)
      if (gap > 12) {
        add(
          'important',
          'qc-continuity',
          item.shotId,
          `首尾帧不连续 · ${item.label}`,
          `上一镜《${previousLast.label}》尾帧与本镜首帧差异 ${gap}/64，动作或站位可能接不上`,
          '若本镜应接续上一镜，把上一镜尾帧写成本镜首帧后重生视频；有意硬切可豁免并说明'
        )
      }
    }
    if (previous) {
      const distance = hamming(previous.hash, item.hash)
      if (distance <= 4) {
        add(
          'important',
          'qc-duplicate',
          item.shotId,
          `疑似重复画面 · ${item.label}`,
          `与上一镜《${previous.label}》首帧几乎相同（差异 ${distance}/64）`,
          '换一条结果或删掉重复镜头；如果是有意重复，请豁免并说明用意'
        )
      }
    }
    previous = item
    previousLast = lastInfo ? { label: item.label, shotId: item.shotId, hash: lastInfo.hash } : null
  }
  return out
}
