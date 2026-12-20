export function fmtClock(seconds: number): string {
  const value = Math.max(0, Math.floor(Number(seconds) || 0))
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`
}

export function clipDuration(clip: { playbackRate?: number; inMs: number; outMs: number }): number {
  const rate = Math.max(0.25, Math.min(4, Number(clip.playbackRate) || 1))
  return Math.max(0, Math.round((clip.outMs - clip.inMs) / rate))
}

export function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
