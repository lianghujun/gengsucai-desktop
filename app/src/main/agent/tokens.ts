// 统一的上下文 token 估算：中文按 1 字 1 token，其余按 4 字符 1 token。
// 只用于本地预算、压缩阈值与界面展示，不替代供应商返回的真实用量。
export function estimateTokens(text: string): number {
  if (!text) return 0
  let wide = 0
  for (const char of text) {
    const code = char.codePointAt(0) || 0
    if (code >= 0x2e80 && code <= 0x9fff) wide += 1
    else if (code >= 0xf900 && code <= 0xfaff) wide += 1
    else if (code >= 0xac00 && code <= 0xd7af) wide += 1
    else if (code >= 0xff00 && code <= 0xffef) wide += 1
  }
  const narrow = text.length - wide
  return Math.ceil(wide + narrow / 4)
}

export function messageTokens(message: { role?: string; content?: unknown; toolCalls?: unknown; tool_calls?: unknown }): number {
  const content = typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '')
  const calls = message.tool_calls ?? message.toolCalls
  const callText = calls ? JSON.stringify(calls) : ''
  return Math.max(1, estimateTokens(content) + estimateTokens(callText) + 4)
}