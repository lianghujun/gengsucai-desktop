import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LibraryDB, type Dictionary } from '../../../src/main/db'
import { AgentRuntime } from '../../../src/main/agent/runtime'
import { CapabilityManager } from '../../../src/main/capabilities/manager'
import { asSkillConfig, scanSkillDir } from '../../../src/main/capabilities/skills'
import { TaskWorkspaceManager } from '../../../src/main/task-workspace'
import { DEFAULT_AGENT_SETTINGS } from '../../../src/shared/agent'
import type { EvalContext, EvalFiles, EvalSeed, EvalStep } from '../types'
import { mp4, png, wav, writeMedia } from './media'

const dict: Dictionary = { version: 1, groups: [], technical: [] }

export function createContext(id: string): EvalContext {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `gengshipin-eval-${id}-`))
  const mediaDir = path.join(root, '_media')
  const workspaceRoot = path.join(root, '_workspace')
  fs.mkdirSync(mediaDir, { recursive: true })
  const db = new LibraryDB(root, dict)
  const settings: any = {
    agent: {
      ...DEFAULT_AGENT_SETTINGS,
      autonomy: 'full',
      activeModelId: 'eval-model',
      models: [{
        id: 'eval-model', name: '评测模型', api: 'openai', baseUrl: 'http://eval.invalid', model: 'eval',
        keyCipher: null, contextWindow: 32000, maxOutputTokens: 2048, vision: false,
        mediaProtocol: 'openai', outputs: { image: false, video: false, audio: false },
        thinking: { enabled: false, param: '', value: '' }
      }]
    },
    taskWorkspace: { root: workspaceRoot, retentionDays: 1, quotaMb: 64, readDirs: [] },
    platforms: [{ id: 'bailian', name: '百炼', mode: 'api', mcpServerId: null, cliCommand: 'bl', apiBaseUrl: 'http://eval.invalid', apiKeyCipher: 'eval', region: 'cn', enabled: true }],
    media: { image: null, video: null, audio: null },
    capabilities: { mcpServers: [], skills: [], skillDirs: [], mcpConfigPaths: [], mcpMediaBindings: [] }
  }
  const skillsRoot = path.resolve(process.cwd(), 'resources', 'skills')
  settings.capabilities.skills = scanSkillDir(skillsRoot, true).map(item => ({ ...asSkillConfig(item), enabled: true, loaded: true }))
  settings.capabilities.skillDirs = [skillsRoot]
  const workspace = new TaskWorkspaceManager({ getSettings: () => settings })
  const capabilities = new CapabilityManager({
    getCapabilities: () => settings.capabilities,
    setCapabilities: next => { settings.capabilities = next },
    getLibrary: () => db,
    builtinTools: []
  })
  const events: Record<string, unknown>[] = []
  const submittedPlatforms: EvalContext['submittedPlatforms'] = []
  let fakePlatformAvailable = false
  const ctx: EvalContext = {
    id,
    root,
    mediaDir,
    db,
    workspace,
    workspaceRoot,
    settings,
    runtime: null as any,
    capabilities,
    events,
    submittedPlatforms,
    fakePlatformAvailable: false,
    seed: null as any,
    platforms: null as any
  }
  ctx.platforms = {
    listWithSchemas: () => fakePlatformAvailable ? [{
      id: 'bailian', name: '百炼', mode: 'api', enabled: true, configured: true, connected: true,
      detail: '评测替身', toolSchemas: []
    }] : [],
    submit: async (platform: string, input: any, context: any) => {
      submittedPlatforms.push({ platform, input, context })
      return { platform, taskId: 'eval-task-1', state: 'submitted', urls: [], paths: [], message: null, raw: {} }
    },
    status: async (platform: string, taskId: string) => ({
      platform, taskId, state: 'succeeded', urls: [], paths: [ctx.seed?.files?.video || ''], message: null, raw: {}
    }),
    task: () => ({ kind: 'video' }),
    quota: async () => ({ supported: false, text: '评测环境不查询真实额度', data: {} }),
    call: async () => ({ text: '', data: {} })
  }
  Object.defineProperty(ctx, 'fakePlatformAvailable', {
    get: () => fakePlatformAvailable,
    set: (value: boolean) => { fakePlatformAvailable = !!value }
  })
  return ctx
}

export function createRuntime(ctx: EvalContext, steps: EvalStep[], seed: EvalSeed): AgentRuntime {
  let index = 0
  const runtime = new AgentRuntime({
    getLibrary: () => ({ root: ctx.root, db: ctx.db, name: ctx.id }),
    getWorkbench: () => ({ root: ctx.root, db: ctx.db, name: ctx.id }),
    getIndividuals: () => null,
    getSettings: () => ctx.settings,
    getCapabilities: () => ctx.capabilities,
    getPlatforms: () => ctx.platforms,
    getTaskWorkspace: () => ctx.workspace,
    getSkillRoot: () => path.resolve(process.cwd(), 'resources', 'skills'),
    chat: async req => {
      if (req.messages.some(item => item.role === 'system' && String(item.content).includes('上下文压缩器'))) {
        return {
          content: '评测摘要：保留目标、决定与未完成事项。',
          thinking: [], toolCalls: [], provider: 'openai', model: 'eval', usage: { input: 100, output: 20 }
        }
      }
      const step = steps[Math.min(index, steps.length - 1)]
      index += 1
      const toolCalls = step?.tool ? [{
        id: `eval-${ctx.id}-${index}`,
        name: step.tool,
        arguments: step.args || {}
      }] : []
      return {
        content: step?.content || '',
        thinking: [], toolCalls, provider: 'openai', model: 'eval', usage: { input: 120, output: 40 }
      }
    },
    onEvent: (_projectId, event) => { ctx.events.push(event) }
  })
  ctx.runtime = runtime
  ctx.seed = seed
  return runtime
}

export function seedProject(ctx: EvalContext, shotCount = 2): EvalSeed {
  const projectId = ctx.db.createAiProject({ name: `评测项目-${ctx.id}`, assetIds: [] })
  ctx.db.updateAiProject(projectId, { projectType: 'short-drama', aspectRatio: '9:16', resolution: '720P' })
  ctx.db.addProjectCast(projectId, { castId: 'c1', name: '主角', description: '短发，深色外套' })
  const episode = ctx.db.applyOutline(projectId, { nodes: [{ kind: 'episode', title: '第1集', sort: 0 }] })!
  const episodeId = episode.nodes.find(node => node.kind === 'episode')!.id
  const scene = ctx.db.applyOutline(projectId, { nodes: [{ kind: 'scene', parentId: episodeId, title: '第1场', sort: 0 }] })!
  const sceneId = scene.nodes.find(node => node.kind === 'scene')!.id
  const outline = ctx.db.applyOutline(projectId, {
    nodes: Array.from({ length: shotCount }, (_, i) => ({
      kind: 'shot' as const,
      parentId: sceneId,
      title: `镜头${i + 1}`,
      sourceKind: 'planned' as const,
      sort: i
    }))
  })!
  const shotIds = outline.shots.map(shot => shot.outlineId)
  for (const [i, shotId] of shotIds.entries()) {
    ctx.db.updateOutlineShot(projectId, shotId, {
      durationMs: 3000,
      positivePrompt: i === 0 ? '近景，主角站在夜班店内，抬头看向门口' : '中景，主角转身整理货架',
      dialogue: i === 0 ? [{ id: '', castId: 'c1', speaker: '主角', text: '你来了。' }] : [],
      direction: {
        shotSize: i === 0 ? '近景' : '中景',
        camera: '平视',
        actions: [{ castId: 'c1', action: i === 0 ? '抬头' : '转身' }]
      }
    })
  }
  const files: EvalFiles = {
    portrait: writeMedia(ctx.mediaDir, 'portrait.png', png(72, 128, [90, 130, 170])),
    portraitAlt: writeMedia(ctx.mediaDir, 'portrait-alt.png', png(72, 128, [150, 110, 90])),
    audio: writeMedia(ctx.mediaDir, 'line.wav', wav(220)),
    video: writeMedia(ctx.mediaDir, 'clip.mp4', mp4())
  }
  return { projectId, episodeId, sceneId, shotIds, castIds: ['c1'], files }
}

export function seedFrame(ctx: EvalContext, seed: EvalSeed, shotId: number, slot: 'first' | 'last', file = seed.files.portrait): string {
  const rel = `ai-projects/${seed.projectId}/frames/shot-${shotId}-${slot}.png`
  const abs = path.join(ctx.root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.copyFileSync(file, abs)
  ctx.db.updateOutlineShot(seed.projectId, shotId, {
    [slot === 'first' ? 'firstRel' : 'lastRel']: rel
  } as any)
  return rel
}

export function seedResult(ctx: EvalContext, seed: EvalSeed, shotId: number, kind: 'video' | 'image' = 'video'): number {
  const rel = ctx.db.saveShotResultFile(seed.projectId, fs.readFileSync(seed.files.video), 'mp4')
  return ctx.db.addShotResult({ projectId: seed.projectId, outlineId: shotId, kind, relPath: rel })
}

export function cleanup(ctx: EvalContext): void {
  try { ctx.runtime?.reset() } catch {}
  try { ctx.capabilities?.stopAll() } catch {}
  try { ctx.db.db.close() } catch {}
  fs.rmSync(ctx.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}