export function mediaUrl(abs: string): string {
  return `media://local/?p=${encodeURIComponent(abs)}`
}
