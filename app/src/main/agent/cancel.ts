export class AgentCancelledError extends Error {
  readonly cancelled = true

  constructor(message = '已取消') {
    super(message)
    this.name = 'AgentCancelledError'
  }
}

export function isAgentCancelled(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { cancelled?: unknown }).cancelled === true
}
