import fs from 'node:fs'
import path from 'node:path'
import { nativeImage, safeStorage } from 'electron'
import { LibraryDB, readDictionary } from './db'
import { scanComponents } from './components'
import {
  analyzeFrame, analyzeText, type EngineRuntime
} from './vlm'
import { enqueueTask, cancelTasks, getTasks, type TaskPriority } from './tasks'
import type {
  AnalysisEvent, AnalysisStatus, SettingsState
} from '../shared/types'

export interface LibRef { root: string; db: LibraryDB; name: string }

export function resolveAnalysisRuntime(settings: SettingsState): EngineRuntime {
  const model = settings.agent.models.find(item => item.id === settings.agent.analysisModelId)
  if (!model) throw new Error('未配置素材分析模型。请在 设置 → 模型 添加支持图片的 OpenAI 兼容模型，并在“素材分析模型”中选择')
  if (model.api !== 'openai') throw new Error('素材分析模型需要 OpenAI 兼容接口')
  if (!model.vision) throw new Error(`素材分析模型「${model.name}」未标记支持图片`)
  if (!model.baseUrl || !model.model) throw new Error(`素材分析模型「${model.name}」未配置接口地址或 Model ID`)
  let apiKey = ''
  if (model.keyCipher) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error(`素材分析模型「${model.name}」的密钥无法读取：本机加密不可用`)
    try {
      apiKey = safeStorage.decryptString(Buffer.from(model.keyCipher, 'base64'))
    } catch {
      throw new Error(`素材分析模型「${model.name}」的密钥无法解密，请在 设置 → 模型 重新填写密钥`)
    }
  }
  return {
    id: model.id,
    name: model.name,
    api: model.api,
    baseUrl: model.baseUrl,
    apiKey,
    model: model.model,
    maxOutputTokens: model.maxOutputTokens
  }
}

function analysisModelInfo(runtime: EngineRuntime): { engine: string; version: string; model: string } {
  return { engine: '模型登记', version: runtime.api, model: runtime.name || runtime.model }
}

type Emit = (ev: AnalysisEvent) => void

const controllers = new Map<number, AbortController>()
let activeRun: { db: LibraryDB; id: number } | null = null



export function enqueueAnalysis(lib: LibRef, assetId: number, settings: SettingsState, emit: Emit, force = false, priority: TaskPriority = 'background'): boolean {
  if (getTasks().some(task => task.kind === 'analysis' && task.assetId === assetId && (task.status === 'queued' || task.status === 'running'))) return false
  const name = lib.db.detail(assetId)?.name || `素材 ${assetId}`
  const controller = new AbortController()
  const task = enqueueTask({
    kind: 'analysis',
    label: `分析 ${name}`,
    detail: '素材分析',
    priority,
    resource: 'llm',
    modelKey: `analysis:${settings.agent.analysisModelId || 'unconfigured'}`,
    assetId,
    run: async context => {
      controllers.set(assetId, controller)
      try {
        await analyzeAsset(
          lib, assetId, settings,
          event => { context.update(event.progress, event.stage); emit(event) },
          force, controller.signal
        )
      } catch (err: any) {
        const msg = err?.message || '分析失败'
        const run = lib.db.latestRun(assetId)
        if (run && run.status === 'running') {
          lib.db.updateRun(run.id, { status: 'failed', error: msg, finished: true })
        } else {
          lib.db.createRun(assetId)
          const latest = lib.db.latestRun(assetId)
          if (latest) lib.db.updateRun(latest.id, { status: 'failed', error: msg, finished: true })
        }
        emit({ assetId, status: 'failed', stage: '失败', progress: 100, error: msg })
        throw err
      } finally {
        controllers.delete(assetId)
      }
    },
    cancel: () => controller.abort()
  })
  task.catch(() => {})
  return true
}

export function isAnalysisActive(assetId: number): boolean {
  return controllers.has(assetId) || getTasks().some(task => task.kind === 'analysis' && task.assetId === assetId && (task.status === 'queued' || task.status === 'running'))
}

export function cancelAnalysis(assetId: number): boolean {
  return cancelTasks(task => task.kind === 'analysis' && task.assetId === assetId) > 0
}

export function resetAnalysis(): void {
  for (const controller of controllers.values()) controller.abort()
  controllers.clear()
  cancelTasks(task => task.kind === 'analysis')
}

function progress(emit: Emit, assetId: number, status: AnalysisStatus, stage: string, pct: number, error: string | null = null): void {
  const p = Math.round(pct)
  if (activeRun) activeRun.db.updateRun(activeRun.id, { stage, progress: p, status: status === 'running' ? 'running' : undefined, error })
  emit({ assetId, status, stage, progress: p, error })
}

function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
}

export function analysisDir(root: string, sha: string): string {
  return path.join(root, 'analysis', sha)
}

function applyTags(db: LibraryDB, assetId: number, tags: Record<string, string[]>): void {
  const insert = db.db.prepare("INSERT INTO asset_tags(asset_id, tag_id, source) SELECT ?, id, 'ai' FROM tags WHERE active = 1 AND group_id = (SELECT id FROM tag_groups WHERE key = ? AND active = 1) AND name = ? ON CONFLICT(asset_id, tag_id) DO UPDATE SET source = 'ai'")
  for (const [group, names] of Object.entries(tags)) for (const name of names || []) insert.run(assetId, group, name)
}

async function analyzeImage(lib: LibRef, assetId: number, settings: SettingsState, emit: Emit, runId: number, signal: AbortSignal): Promise<void> {
  const detail = lib.db.detail(assetId)
  const row = lib.db.assetRow(assetId)
  if (!detail || !row) throw new Error('素材不存在')
  const locks = lib.db.assetLocks(assetId)
  if (locks.metadata && locks.summary) {
    lib.db.updateRun(runId, { status: 'done', stage: '完成', progress: 100, finished: true })
    emit({ assetId, status: 'done', stage: '已锁定，跳过', progress: 100, error: null })
    return
  }
  let runtime: EngineRuntime
  try { runtime = resolveAnalysisRuntime(settings) } catch (e: any) {
    const error = e?.message || '素材分析模型不可用'
    lib.db.updateRun(runId, { status: 'partial', stage: '完成', progress: 100, finished: true, error, engine: '未配置' })
    emit({ assetId, status: 'partial', stage: '完成', progress: 100, error })
    return
  }
  progress(emit, assetId, 'running', '视觉语义标注', 20)
  const abs = path.join(lib.root, row.relPath)
  const dir = analysisDir(lib.root, row.sha256)
  let input = abs
  try {
    const img = nativeImage.createFromPath(abs)
    if (!img.isEmpty()) {
      const resized = img.resize({ width: 768, quality: 'good' })
      input = path.join(dir, 'image-768.jpg')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(input, resized.toJPEG(82))
    }
  } catch {}
  const res = await analyzeFrame(runtime, lib.db.dict, input, signal, { requiredGroups: settings.requiredGroups })
  if (input !== abs) { try { fs.rmSync(input, { force: true }) } catch {} }
  if (!res.description && !Object.keys(res.semantic).length) throw new Error('模型没有返回有效标注')
  const info = analysisModelInfo(runtime)
  lib.db.updateRun(runId, { engine: info.engine, engineVersion: info.version, model: info.model, quant: null, status: 'running' })
  const tags: Record<string, string[]> = {}
  if (!locks.metadata && res.confidence >= settings.tagThreshold) for (const [k, v] of Object.entries(res.semantic)) tags[k] = v
  if (!locks.metadata) applyTags(lib.db, assetId, tags)
  const summary = res.description
  if (!locks.summary && summary) lib.db.setAiSummary(assetId, summary, info.model)
  const outDir = analysisDir(lib.root, row.sha256)
  if (!locks.metadata) writeJson(path.join(outDir, 'image.json'), { schema: 'image-analysis/v1', description: summary, semantic: res.semantic, confidence: res.confidence, model: info.model })
  lib.db.updateRun(runId, { status: 'done', stage: '完成', progress: 100, finished: true })
  emit({ assetId, status: 'done', stage: '完成', progress: 100, error: null })
}

async function analyzeTextAsset(lib: LibRef, assetId: number, settings: SettingsState, emit: Emit, runId: number, signal: AbortSignal): Promise<void> {
  const detail = lib.db.detail(assetId)
  if (!detail) throw new Error('素材不存在')
  const locks = lib.db.assetLocks(assetId)
  if (locks.metadata && locks.summary) {
    lib.db.updateRun(runId, { status: 'done', stage: '完成', progress: 100, finished: true })
    emit({ assetId, status: 'done', stage: '已锁定，跳过', progress: 100, error: null })
    return
  }
  let runtime: EngineRuntime
  try { runtime = resolveAnalysisRuntime(settings) } catch (e: any) {
    const error = e?.message || '素材分析模型不可用'
    lib.db.updateRun(runId, { status: 'partial', stage: '完成', progress: 100, finished: true, error, engine: '未配置' })
    emit({ assetId, status: 'partial', stage: '完成', progress: 100, error })
    return
  }
  progress(emit, assetId, 'running', '文本标注', 20)
  const res = await analyzeText(runtime, lib.db.dict, detail.text || detail.title || '', signal, { requiredGroups: settings.requiredGroups })
  const info = analysisModelInfo(runtime)
  lib.db.updateRun(runId, { engine: info.engine, engineVersion: info.version, model: info.model, quant: null, status: 'running' })
  const tags: Record<string, string[]> = {}
  if (!locks.metadata && res.confidence >= settings.tagThreshold) for (const [k, v] of Object.entries(res.semantic)) tags[k] = v
  if (!locks.metadata) applyTags(lib.db, assetId, tags)
  if (!locks.summary && res.description) lib.db.setAiSummary(assetId, res.description, info.model)
  const row = lib.db.assetRow(assetId)
  if (!locks.metadata && row) writeJson(path.join(analysisDir(lib.root, row.sha256), 'text.json'), { schema: 'text-analysis/v1', description: res.description, semantic: res.semantic, confidence: res.confidence, model: info.model })
  lib.db.updateRun(runId, { status: 'done', stage: '完成', progress: 100, finished: true })
  emit({ assetId, status: 'done', stage: '完成', progress: 100, error: null })
}

export async function analyzeAsset(lib: LibRef, assetId: number, settings: SettingsState, emit: Emit, force: boolean, signal: AbortSignal): Promise<void> {
  const row = lib.db.assetRow(assetId)
  if (!row) throw new Error('素材不存在')
  const latest = lib.db.latestRun(assetId)
  if (!force && latest && latest.status === 'done') {
    emit({ assetId, status: 'done', stage: '已是最新', progress: 100, error: null })
    return
  }
  const runId = lib.db.createRun(assetId)
  activeRun = { db: lib.db, id: runId }
  emit({ assetId, status: 'running', stage: '准备', progress: 2, error: null })
  lib.db.updateRun(runId, { stage: '准备', progress: 2 })
  try {
    if (row.kind === 'image') await analyzeImage(lib, assetId, settings, emit, runId, signal)
    else await analyzeTextAsset(lib, assetId, settings, emit, runId, signal)
  } catch (e: any) {
    const msg = e?.message || '分析失败'
    const run = lib.db.getRun(runId)
    if (run && run.status === 'running') lib.db.updateRun(runId, { status: 'failed', stage: '失败', progress: 100, error: msg, finished: true })
    emit({ assetId, status: 'failed', stage: '失败', progress: 100, error: msg })
    throw e
  } finally {
    activeRun = null
  }
}

