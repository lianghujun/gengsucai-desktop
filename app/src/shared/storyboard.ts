export type ShotPromptState = 'todo' | 'review' | 'rewrite' | 'passed'

export interface StoryboardShotState {
  outlineId: number
  shotKey: string
  promptHash: string
  promptState: ShotPromptState
  auditOk: boolean
  reviewed: boolean
  issues: string[]
  hasGateEntry: boolean
  promptHistoryCount: number
  adoptedResultId: number | null
  videoCount: number
  activeCandidateCount: number
  pendingCandidateCount: number
}

export interface StoryboardState {
  projectId: number
  workspaceId: string | null
  gateUpdatedAt: string | null
  shots: StoryboardShotState[]
}
