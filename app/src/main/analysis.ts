import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { nativeImage, safeStorage } from 'electron'
import { LibraryDB } from './db'
import type { IndividualDB } from './individuals'
import { writeFileAtomic } from './atomic-write'
import {
  analyzeImageElements, analyzeTextElements, draftCoverPrompt, draftVoicePrompt, draftViewPrompts, type ElementSubject, type EngineRuntime
} from './vlm'
import { enqueueTask, cancelTasks, getTasks, type TaskPriority } from './tasks'
import { TaskWorkspaceManager } from './task-workspace'
import { resolveVoiceboxRoute, voiceboxGenerateDesignedWav, voiceReferenceSampleText } from './voicebox'
import { setLibraryCover } from './library-cover'
import { readLibraryScript } from './library-script'
import { buildScriptEvidence, detectScriptAuthor, formatScriptEvidence, gatherScriptWebEvidence } from './script-evidence'
import { TOOLS, type ToolContext } from './agent/tools'
import type { CapabilityManager } from './capabilities/manager'
import type {
  AnalysisEvent, AnalysisStatus, IndividualInput, IndividualRecord, SettingsState, TraitItem
} from '../shared/types'

export interface LibRef {
  root: string
  db: LibraryDB
  name: string
  capabilities?: CapabilityManager | null
}
export interface IndividualLibRef {
  individuals: IndividualDB
  name: string
  db?: LibraryDB | null
  capabilities?: CapabilityManager | null
}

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

const controllers = new Map<string, AbortController>()

function controllerKey(target: 'asset' | 'individual', id: number): string {
  return `${target}:${id}`
}

export function enqueueAnalysis(lib: LibRef, assetId: number, settings: SettingsState, emit: Emit, force = false, priority: TaskPriority = 'background', complete = false): boolean {
  if (getTasks().some(task => task.kind === 'analysis' && task.assetId === assetId && task.individualId == null && (task.status === 'queued' || task.status === 'running'))) return false
  const detail = lib.db.detail(assetId)
  if (!detail) return false
  const name = detail.title || detail.name || `素材 ${assetId}`
  const controller = new AbortController()
  const key = controllerKey('asset', assetId)
  const task = enqueueTask({
    kind: 'analysis',
    label: `分析 ${name}`,
    detail: complete && detail.kind === 'text' ? '完整素材分析' : '元素分析',
    priority,
    resource: 'llm',
    modelKey: `analysis:${settings.agent.analysisModelId || 'unconfigured'}`,
    assetId,
    run: async context => {
      controllers.set(key, controller)
      try {
        await executeAssetAnalysis(lib, assetId, settings, event => {
          context.update(event.progress, event.stage || '')
          emit(event)
        }, force, controller.signal, complete)
      } finally {
        controllers.delete(key)
      }
    },
    cancel: () => controller.abort()
  })
  task.catch(() => {})
  return true
}

export function enqueueIndividualAnalysis(lib: IndividualLibRef, individualId: number, settings: SettingsState, emit: Emit, force = false, priority: TaskPriority = 'background', complete = false): boolean {
  if (getTasks().some(task => task.kind === 'analysis' && task.individualId === individualId && (task.status === 'queued' || task.status === 'running'))) return false
  const person = lib.individuals.get(individualId)
  if (!person) return false
  const controller = new AbortController()
  const key = controllerKey('individual', individualId)
  const task = enqueueTask({
    kind: 'analysis',
    label: `分析 ${person.name}`,
    detail: complete ? '完整素材分析' : '元素分析',
    priority,
    resource: 'llm',
    modelKey: `analysis:${settings.agent.analysisModelId || 'unconfigured'}`,
    individualId,
    run: async context => {
      controllers.set(key, controller)
      try {
        await executeIndividualAnalysis(lib, individualId, settings, event => {
          context.update(event.progress, event.stage || '')
          emit(event)
        }, force, controller.signal, complete)
      } finally {
        controllers.delete(key)
      }
    },
    cancel: () => controller.abort()
  })
  task.catch(() => {})
  return true
}

export function isAnalysisActive(assetId: number): boolean {
  return controllers.has(controllerKey('asset', assetId)) || getTasks().some(task => task.kind === 'analysis' && task.assetId === assetId && task.individualId == null && (task.status === 'queued' || task.status === 'running'))
}

export function isIndividualAnalysisActive(individualId: number): boolean {
  return controllers.has(controllerKey('individual', individualId)) || getTasks().some(task => task.kind === 'analysis' && task.individualId === individualId && (task.status === 'queued' || task.status === 'running'))
}

export function cancelAnalysis(assetId: number): boolean {
  return cancelTasks(task => task.kind === 'analysis' && task.assetId === assetId && task.individualId == null) > 0
}

export function resetAnalysis(): void {
  for (const controller of controllers.values()) controller.abort()
  controllers.clear()
  cancelTasks(task => task.kind === 'analysis')
}

export function analysisDir(root: string, sha: string): string {
  return path.join(root, 'analysis', sha)
}

function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeFileAtomic(file, JSON.stringify(data, null, 2))
}

export function resizedCopy(abs: string, dir: string): string {
  try {
    const img = nativeImage.createFromPath(abs)
    if (!img.isEmpty()) {
      const resized = img.resize({ width: 768, quality: 'good' })
      fs.mkdirSync(dir, { recursive: true })
      const input = path.join(dir, 'image-768.jpg')
      fs.writeFileSync(input, resized.toJPEG(82))
      return input
    }
  } catch {}
  return abs
}

export function individualImagePath(individuals: IndividualDB, person: IndividualRecord): string | null {
  for (const kind of ['front', 'head', 'side', 'back'] as const) {
    const view = person.views.find(item => item.kind === kind)
    const abs = view ? path.join(individuals.mediaRoot(), view.relPath) : ''
    if (abs && fs.existsSync(abs)) return abs
  }
  const refs = [...person.refs].sort((a, b) => Number(b.primary) - Number(a.primary))
  for (const ref of refs) {
    const abs = path.join(individuals.mediaRoot(), ref.relPath)
    if (fs.existsSync(abs)) return abs
  }
  return null
}

async function executeAssetAnalysis(lib: LibRef, assetId: number, settings: SettingsState, emit: Emit, force: boolean, signal: AbortSignal, complete = false): Promise<void> {
  const detail = lib.db.detail(assetId)
  if (!detail) throw new Error('素材不存在')
  const label = detail.title || detail.name || `素材 ${assetId}`
  const latest = lib.db.latestRun(assetId)
  if (!force && latest && latest.status === 'done') {
    emit({ assetId, label, status: 'done', stage: '已是最新', progress: 100, error: null })
    return
  }
  const runId = lib.db.createRun(assetId)
  const report = (status: AnalysisStatus, stage: string, pct: number, error: string | null = null) => {
    lib.db.updateRun(runId, {
      status,
      stage,
      progress: pct,
      error,
      ...(status === 'done' || status === 'partial' || status === 'failed' ? { finished: true } : {})
    })
    emit({ assetId, label, status, stage, progress: pct, error })
  }
  try {
    report('running', '准备', 2)
    let runtime: EngineRuntime
    try {
      runtime = resolveAnalysisRuntime(settings)
    } catch (e: any) {
      const error = e?.message || '素材分析模型不可用'
      lib.db.updateRun(runId, { engine: '未配置', engineVersion: null, model: null, quant: null })
      report('partial', '完成', 100, error)
      return
    }
    const info = analysisModelInfo(runtime)
    lib.db.updateRun(runId, { engine: info.engine, engineVersion: info.version, model: info.model, quant: null })
    const row = lib.db.assetRow(assetId)
    if (!row) throw new Error('素材不存在')
    const full = complete && detail.kind === 'text'
    const warnings: string[] = []
    if (detail.kind === 'image') {
      report('running', '视觉元素分析', 20)
      const abs = path.join(lib.root, detail.relPath)
      const outDir = analysisDir(lib.root, row.sha256)
      const input = resizedCopy(abs, outDir)
      let res
      try {
        res = await analyzeImageElements(runtime, input, 'scene', signal)
      } finally {
        if (input !== abs) { try { fs.rmSync(input, { force: true }) } catch {} }
      }
      if (!res.description && !res.elements.length) throw new Error('模型没有返回有效元素分析')
      if (!detail.descriptionLocked && res.description) lib.db.setAssetDescription(assetId, res.description)
      if (!detail.traitsLocked && res.elements.length) lib.db.setAssetTraits(assetId, res.elements)
      writeJson(path.join(outDir, 'image.json'), { schema: 'element-analysis/v1', kind: 'scene', description: res.description, elements: res.elements, model: info.model })
    } else {
      const outDir = analysisDir(lib.root, row.sha256)
      const skipElement = detail.descriptionLocked && detail.traitsLocked
      const beforeCover = full ? lib.db.detail(assetId) : null
      const needCover = !!beforeCover && !beforeCover.coverLocked
      let evidenceText = ''
      if (!skipElement || needCover) {
        const scriptText = await readLibraryScript(lib.db, detail)
        if (scriptText == null) throw new Error('剧本文件不存在或无法读取')
        const title = detail.title || detail.name || label
        report('running', '网络检索', full ? 8 : 12)
        const webInfo = await gatherScriptWebEvidence(title, detectScriptAuthor(scriptText), signal)
        report('running', '原文检索', full ? 18 : 32)
        const evidence = buildScriptEvidence({
          text: scriptText,
          title,
          web: webInfo.web,
          webQueries: webInfo.queries,
          warnings: webInfo.warnings
        })
        evidenceText = formatScriptEvidence(evidence)
        writeJson(path.join(outDir, 'source.json'), evidence)
      }
      if (!skipElement) {
        report('running', '文本元素分析', full ? 30 : 55)
        const res = await analyzeTextElements(runtime, evidenceText || detail.title || '', signal)
        if (!res.description && !res.elements.length) throw new Error('模型没有返回有效元素分析')
        if (!detail.descriptionLocked && res.description) lib.db.setAssetDescription(assetId, res.description)
        if (!detail.traitsLocked && res.elements.length) lib.db.setAssetTraits(assetId, res.elements)
        writeJson(path.join(outDir, 'text.json'), { schema: 'element-analysis/v1', kind: 'script', description: res.description, elements: res.elements, model: info.model })
      }
      if (full) {
        const current = lib.db.detail(assetId)
        if (!current) throw new Error('素材不存在')
        if (!current.coverLocked) {
          try {
            report('running', '书写封面提示词', 60)
            const prompt = await draftCoverPrompt(runtime, {
              title: current.title || current.name || label,
              description: current.description || '',
              traits: current.traits || [],
              evidence: evidenceText
            }, signal)
            report('running', '生成剧本封面', 80)
            const cover = await generateScriptCover(lib, assetId, prompt, settings, signal)
            writeJson(path.join(outDir, 'cover.json'), { schema: 'cover-design/v1', prompt, model: info.model, coverRel: cover.rel })
          } catch (error: any) {
            if (signal.aborted) throw error
            warnings.push(`封面未生成：${error?.message || '未知错误'}`)
          }
        }
      }
    }
    if (warnings.length) report('partial', '部分完成', 100, warnings.join('；'))
    else report('done', '完成', 100)
  } catch (e: any) {
    const msg = e?.message || '分析失败'
    try { lib.db.updateRun(runId, { status: 'failed', stage: '失败', progress: 100, error: msg, finished: true }) } catch {}
    emit({ assetId, label, status: 'failed', stage: '失败', progress: 100, error: msg })
    throw e
  }
}

const VIEW_SLOTS = ['head', 'front', 'side', 'back'] as const
const VIEW_LABELS: Record<(typeof VIEW_SLOTS)[number], string> = {
  head: '头部特写', front: '正面', side: '侧面', back: '背面'
}
const PROP_VIEW_LABELS: Record<(typeof VIEW_SLOTS)[number], string> = {
  head: '主视图', front: '正面', side: '侧面', back: '背面'
}

function individualViewAnchor(individuals: IndividualDB, person: IndividualRecord): string | null {
  for (const kind of ['head', 'front', 'side', 'back'] as const) {
    const view = person.views.find(item => item.kind === kind)
    const abs = view?.relPath ? path.join(individuals.mediaRoot(), view.relPath) : ''
    if (abs && fs.existsSync(abs)) return abs
  }
  const refs = [...person.refs].sort((a, b) => Number(b.primary) - Number(a.primary))
  for (const ref of refs) {
    const abs = path.join(individuals.mediaRoot(), ref.relPath)
    if (fs.existsSync(abs)) return abs
  }
  return null
}

async function runImageGeneration(ctx: ToolContext, args: Record<string, unknown>, handleDir: string): Promise<string> {
  const tool = TOOLS.find(item => item.name === 'media_generate')
  if (!tool) throw new Error('图片生成工具未就绪')
  const result = await tool.run(ctx, { kind: 'image', ...args })
  const data: any = result.data && typeof result.data === 'object' ? result.data : {}
  const paths = Array.isArray(data.paths) ? data.paths : []
  const raw = paths.find((item: unknown) => typeof item === 'string' && item) as string | undefined
  if (!raw) throw new Error('图片通道未返回图片文件')
  const abs = path.isAbsolute(raw) ? raw : path.join(handleDir, raw)
  if (!fs.existsSync(abs)) throw new Error('图片文件未保存到本地')
  return abs
}

async function withAnalysisMediaContext<T>(
  opts: {
    db: LibraryDB
    individuals: IndividualDB | null
    capabilities?: CapabilityManager | null
  },
  settings: SettingsState,
  signal: AbortSignal,
  sessionId: string,
  run: (ctx: ToolContext, handleDir: string) => Promise<T>
): Promise<T> {
  const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-analysis-media-'))
  const base = settings.taskWorkspace || { root: null, retentionDays: 7, quotaMb: 512, readDirs: [] }
  const workspace = new TaskWorkspaceManager({
    getSettings: () => ({
      ...settings,
      taskWorkspace: { ...base, root: wsRoot, readDirs: [] }
    })
  })
  const handle = workspace.ensure(sessionId, 0)
  const ctx: ToolContext = {
    db: opts.db,
    material: null,
    individuals: opts.individuals,
    settings,
    projectId: 0,
    sessionId,
    turnId: 'analysis-media',
    signal,
    mediaLocks: { image: null, video: null, audio: null },
    refs: [],
    capabilities: opts.capabilities || null,
    taskWorkspace: workspace
  }
  try {
    return await run(ctx, handle.dir)
  } finally {
    try { fs.rmSync(wsRoot, { recursive: true, force: true }) } catch {}
  }
}

async function generateIndividualViews(
  lib: IndividualLibRef,
  current: IndividualRecord,
  prompts: { head: string; front: string; side: string; back: string },
  anchorAbs: string | null,
  settings: SettingsState,
  signal: AbortSignal,
  report: (status: AnalysisStatus, stage: string, pct: number, error?: string | null) => void
): Promise<void> {
  if (!lib.db) throw new Error('素材库未打开')
  const db = lib.db
  return withAnalysisMediaContext({
    db,
    individuals: lib.individuals,
    capabilities: lib.capabilities
  }, settings, signal, `individual-analysis-${current.id}-${Date.now()}`, async (ctx, handleDir) => {
    const prop = current.kind === 'prop'
    const outputs: Record<(typeof VIEW_SLOTS)[number], string> = { head: '', front: '', side: '', back: '' }
    const steps: Array<{ slot: (typeof VIEW_SLOTS)[number]; aspect: string; pct: number }> = prop
      ? [
          { slot: 'head', aspect: '1:1', pct: 70 },
          { slot: 'front', aspect: '1:1', pct: 78 },
          { slot: 'side', aspect: '1:1', pct: 86 },
          { slot: 'back', aspect: '1:1', pct: 93 }
        ]
      : [
          { slot: 'head', aspect: '4:5', pct: 70 },
          { slot: 'front', aspect: '9:16', pct: 78 },
          { slot: 'side', aspect: '9:16', pct: 86 },
          { slot: 'back', aspect: '9:16', pct: 93 }
        ]
    for (const step of steps) {
      if (signal.aborted) throw new Error('已取消')
      report('running', `生成四视图 ${prop ? PROP_VIEW_LABELS[step.slot] : VIEW_LABELS[step.slot]}`, step.pct)
      const reference = step.slot === 'head'
        ? anchorAbs
        : step.slot === 'front'
          ? outputs.head
          : outputs.front
      outputs[step.slot] = await runImageGeneration(ctx, {
        prompt: prompts[step.slot],
        aspectRatio: step.aspect,
        ...(reference ? { referencePaths: [reference] } : {})
      }, handleDir)
    }
    for (const slot of VIEW_SLOTS) {
      if (!lib.individuals.get(current.id)) throw new Error('个体或道具已删除')
      lib.individuals.importView(current.id, slot, outputs[slot], { source: 'generated' })
    }
  })
}

async function generateScriptCover(
  lib: LibRef,
  assetId: number,
  prompt: string,
  settings: SettingsState,
  signal: AbortSignal
): Promise<{ rel: string }> {
  return withAnalysisMediaContext({
    db: lib.db,
    individuals: null,
    capabilities: lib.capabilities
  }, settings, signal, `script-cover-${assetId}-${Date.now()}`, async (ctx, handleDir) => {
    const current = lib.db.detail(assetId)
    if (!current) throw new Error('素材不存在')
    if (current.coverLocked) throw new Error('封面已锁定，请先解锁')
    const out = await runImageGeneration(ctx, { prompt, aspectRatio: '16:9' }, handleDir)
    const cover = setLibraryCover(lib.db, assetId, out)
    return { rel: cover.rel }
  })
}

async function executeIndividualAnalysis(lib: IndividualLibRef, individualId: number, settings: SettingsState, emit: Emit, force: boolean, signal: AbortSignal, complete = false): Promise<void> {
  const person = lib.individuals.get(individualId)
  if (!person) throw new Error('个体或道具不存在')
  const label = person.name
  const full = complete
  if (!force && person.analysisAt) {
    emit({ assetId: null, individualId, label, status: 'done', stage: '已是最新', progress: 100, error: null })
    return
  }
  const report = (status: AnalysisStatus, stage: string, pct: number, error: string | null = null) => {
    emit({ assetId: null, individualId, label, status, stage, progress: pct, error })
  }
  report('running', '准备', 2)
  let runtime: EngineRuntime
  try {
    runtime = resolveAnalysisRuntime(settings)
  } catch (e: any) {
    report('partial', '完成', 100, e?.message || '素材分析模型不可用')
    return
  }
  const info = analysisModelInfo(runtime)
  const abs = individualImagePath(lib.individuals, person)
  if (!abs) throw new Error('该对象还没有可分析的参考图或视图')
  const kind: ElementSubject = person.kind === 'prop' ? 'prop' : 'individual'
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-element-'))
  const warnings: string[] = []
  try {
    const skipElement = person.descriptionLocked && person.traitsLocked
    if (!skipElement) {
      report('running', '视觉元素分析', full ? 10 : 20)
      const input = resizedCopy(abs, tmpDir)
      const res = await analyzeImageElements(runtime, input, kind, signal)
      if (!res.description && !res.elements.length) throw new Error('模型没有返回有效元素分析')
      const current = lib.individuals.get(individualId)
      if (!current) throw new Error('个体或道具已删除')
      const patch: Partial<IndividualInput> = {}
      if (!current.descriptionLocked && res.description) patch.description = res.description
      if (!current.traitsLocked && res.elements.length) patch.traits = res.elements
      if (Object.keys(patch).length) lib.individuals.update(individualId, patch)
      lib.individuals.markAnalyzed(individualId, info.model)
    }
    if (!full) {
      report('done', '完成', 100)
      return
    }
    const current = lib.individuals.get(individualId)
    if (!current) throw new Error('个体或道具已删除')

    if (person.kind !== 'prop') {
      let voicePrompt = (current.voiceSpec?.prompt || '').trim()
      if (!current.voiceSpecLocked) {
        try {
          report('running', '书写造声提示词', 25)
          const promptInput = resizedCopy(abs, tmpDir)
          const prompt = await draftVoicePrompt(runtime, {
            name: current.name,
            kind: current.kind,
            subject: '个体',
            description: current.description,
            traits: current.traits as TraitItem[],
            imageFile: promptInput
          }, signal)
          if (!prompt) throw new Error('素材分析模型没有返回造声提示词')
          const saved = lib.individuals.setVoiceSpec(individualId, { prompt })
          if (!saved) throw new Error('造声提示词保存失败')
          voicePrompt = prompt
        } catch (error: any) {
          if (signal.aborted) throw error
          warnings.push(`造声提示词未生成：${error?.message || '未知错误'}`)
        }
      }

      if (!current.voiceLocked) {
        try {
          if (!voicePrompt) throw new Error(current.voiceSpecLocked ? '造声提示词已锁定且为空' : '造声提示词为空')
          report('running', '生成音色参考', 35)
          const { base } = resolveVoiceboxRoute(settings, lib.capabilities?.list() || null)
          const wav = await voiceboxGenerateDesignedWav({
            base,
            name: current.name || `个体 ${individualId}`,
            prompt: voicePrompt,
            text: voiceReferenceSampleText(current.name || `个体 ${individualId}`),
            scope: 'analysis.individual',
            signal,
            onStage: stage => {
              if (stage === 'model') report('running', '检查音色设计模型', 38)
              else if (stage === 'profile') report('running', '设计音色', 42)
              else report('running', '合成音色参考', 48)
            }
          })
          if (signal.aborted) throw new Error('已取消')
          const wavDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-analysis-voice-'))
          try {
            const file = path.join(wavDir, 'voice.wav')
            fs.writeFileSync(file, wav)
            const written = lib.individuals.setVoice(individualId, file, { source: 'voicebox', note: null, spec: { prompt: voicePrompt } })
            if (!written) throw new Error('音色参考写入失败')
          } finally {
            try { fs.rmSync(wavDir, { recursive: true, force: true }) } catch {}
          }
        } catch (error: any) {
          if (signal.aborted) throw error
          warnings.push(`音色参考未生成：${error?.message || '未知错误'}`)
        }
      }
    }

    if (!current.viewsLocked) {
      try {
        report('running', '书写四视图提示词', 60)
        const promptInput = resizedCopy(abs, tmpDir)
        const prompts = await draftViewPrompts(runtime, {
          name: current.name,
          kind: current.kind,
          description: current.description,
          traits: current.traits as TraitItem[],
          imageFile: promptInput
        }, signal)
        const anchor = individualViewAnchor(lib.individuals, current)
        await generateIndividualViews(lib, current, prompts, anchor, settings, signal, report)
      } catch (error: any) {
        if (signal.aborted) throw error
        warnings.push(`四视图未生成：${error?.message || '未知错误'}`)
      }
    }

    if (warnings.length) {
      report('partial', '部分完成', 100, warnings.join('；'))
    } else {
      report('done', '完成', 100)
    }
  } catch (e: any) {
    report('failed', '失败', 100, e?.message || '分析失败')
    throw e
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
  }
}
