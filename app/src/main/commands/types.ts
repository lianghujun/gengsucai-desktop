export type CommandActor =
  | { kind: 'user' }
  | { kind: 'agent'; sessionId?: string; turnId?: string }

export type CommandEntityKind = 'project' | 'episode' | 'scene' | 'shot' | 'cast' | 'asset' | 'individual' | 'task' | 'artifact' | 'clip' | 'overlay' | 'sound' | 'series'

export interface CommandEntityRef {
  kind: CommandEntityKind
  id: number | string
  label?: string
}

export interface CommandChangeSet {
  created: CommandEntityRef[]
  updated: CommandEntityRef[]
  deleted: CommandEntityRef[]
}

export interface CommandResult<T> {
  data: T
  changed?: CommandChangeSet
  warnings?: string[]
}
