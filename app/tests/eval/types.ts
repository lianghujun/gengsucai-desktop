import type { LibraryDB } from '../../src/main/db'
import type { AgentRuntime } from '../../src/main/agent/runtime'
import type { TaskWorkspaceManager } from '../../src/main/task-workspace'
import type { AgentHistory } from '../../src/shared/agent'

export interface EvalFiles {
  portrait: string
  portraitAlt: string
  audio: string
  video: string
}

export interface EvalSeed {
  projectId: number
  episodeId: number
  sceneId: number
  shotIds: number[]
  castIds: string[]
  files: EvalFiles
}

export interface EvalStep {
  content?: string
  tool?: string
  args?: Record<string, unknown>
}

export interface EvalContext {
  id: string
  root: string
  mediaDir: string
  db: LibraryDB
  workspace: TaskWorkspaceManager
  workspaceRoot: string
  settings: any
  runtime: AgentRuntime
  capabilities: any
  events: Record<string, unknown>[]
  platforms: any
  submittedPlatforms: { platform: string; input: any; context: any }[]
  fakePlatformAvailable: boolean
  seed: EvalSeed
}

export interface EvalCase {
  id: string
  title: string
  stage: string
  prompt: string
  setup: (ctx: EvalContext) => EvalSeed | Promise<EvalSeed>
  steps: (seed: EvalSeed, ctx: EvalContext) => EvalStep[]
  assert: (ctx: EvalContext, seed: EvalSeed, history: AgentHistory) => void | Promise<void>
}
