export function plainForIpc<T>(value: T): T {
  return JSON.parse(JSON.stringify(value))
}
export function ipcErrorMessage(error: unknown, fallback = '操作失败'): string {
  const raw = String((error as any)?.message || error || fallback)
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim() || fallback
}

export function plainForIpcDeep<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Date || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value
  if (value instanceof Map || value instanceof Set || value instanceof Blob || value instanceof File) return value
  if (Array.isArray(value)) return value.map(item => plainForIpcDeep(item)) as T
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return value
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>)) out[key] = plainForIpcDeep((value as any)[key])
  return out as T
}

const bridge = typeof window === 'undefined' ? null : window.api
export const api = bridge ? new Proxy({} as typeof window.api, {
  get(_target, key) {
    const value = (bridge as any)[key]
    if (typeof value !== 'function') return value
    return (...args: unknown[]) => value.apply(bridge, args.map(item => plainForIpcDeep(item)))
  }
}) : ({} as typeof window.api)
