import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LibraryDB } from '../../../src/main/db'
import { AgentRuntime } from '../../../src/main/agent/runtime'
import { CapabilityManager } from '../../../src/main/capabilities/manager'
import { asSkillConfig, scanSkillDir } from '../../../src/main/capabilities/skills'
import { TaskWorkspaceManager } from '../../../src/main/task-workspace'
import { DEFAULT_AGENT_SETTINGS } from '../../../src/shared/agent'
import type { EvalContext, EvalFiles, EvalSeed, EvalStep } from '../types'
import { mp4, png, wav, writeMedia } from './media'


export function createContext(id: string): EvalContext {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `gengshipin-eval-${id}-`))
  const mediaDir = path.join(root, '_media')
  const workspaceRoot = path.join(root, '_workspace')
  fs.mkdirSync(mediaDir, { recursive: true })
  const db = new LibraryDB(root)
  const settings: any = {
    agent: {
      ...DEFAULT_AGENT_SETTINGS,
      autonomy: 'full',
      activeModelId: 'eval-model',
      models: [{
        id: 'eval-model', name: '评测模型', api: 'openai', baseUrl: 'http://eval.invalid', model: 'eval',
        keyCipher: null, contextWindow: 32000, maxOutputTokens: 2048, vision: false,
        imageApi: 'dall-e', outputs: { image: false, audio: false },
        thinking: { enabled: false, param: '', value: '' }
      }]
    },
    taskWorkspace: { root: workspaceRoot, retentionDays: 1, quotaMb: 64, readDirs: [] },
    mediaChannels: [{
      id: 'mcp:eval-media', name: '评测媒体', transport: 'mcp', mcpServerId: 'eval-media',
      kinds: ['image', 'video', 'audio'], enabled: true,
      tools: { image: 'generate_image', video: 'generate_video', audio: 'generate_audio' },
      statusTool: 'get_task', taskIdField: 'task_id', protocol: 'generic'
    }],
    media: { image: null, video: null, audio: null },
    capabilities: { mcpServers: [], skills: [], skillDirs: [], mcpConfigPaths: [] }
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
  const submittedMedia: EvalContext['submittedMedia'] = []
  let fakeMediaAvailable = false
  const fakeTools = [
    { name: 'generate_video', description: '生成视频', permission: 'write', inputSchema: { type: 'object', properties: { prompt: { type: 'string' }, duration: { type: 'number' }, resolution: { type: 'string' }, aspect_ratio: { type: 'string' }, reference_images: { type: 'array', items: { type: 'string' } } }, required: ['prompt'] } },
    { name: 'generate_image', description: '生成图片', permission: 'write', inputSchema: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] } },
    { name: 'generate_audio', description: '生成语音', permission: 'write', inputSchema: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] } },
    { name: 'get_task', description: '查询任务', permission: 'read', inputSchema: { type: 'object', properties: { task_id: { type: 'string' } }, required: ['task_id'] } }
  ]
  const originalList = capabilities.list.bind(capabilities)
  ;(capabilities as any).list = () => ({
    ...originalList(),
    mcpServers: fakeMediaAvailable ? [{
      id: 'eval-media', name: '评测媒体', transport: 'stdio', command: null, args: [], cwd: null, env: {}, headers: {},
      timeoutMs: 60000, url: null, authMode: 'none', oauthScopes: '', enabled: true, idleMinutes: 10, pinned: false,
      allowWrite: true, allowDestructive: true, confirmWrite: false, enabledTools: null, source: 'manual', sourcePath: null,
      state: 'ready', loaded: true, running: true, error: null, tools: fakeTools, lastUsedAt: null
    }] : []
  })
  ;(capabilities as any).callMcp = async (_serverRef: string, tool: string, args: Record<string, unknown>) => {
    submittedMedia.push({ tool, args })
    if (tool === 'get_task') return { isError: false, text: 'succeeded', data: { status: 'succeeded' } }
    return { isError: false, text: 'submitted', data: { task_id: 'eval-task-1', status: 'queued' } }
  }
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
    submittedMedia,
    fakeMediaAvailable: false,
    seed: null as any
  }
  Object.defineProperty(ctx, 'fakeMediaAvailable', {
    get: () => fakeMediaAvailable,
    set: (value: boolean) => { fakeMediaAvailable = !!value }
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