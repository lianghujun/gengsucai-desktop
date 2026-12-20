export function shotLabel(title: unknown, index: number): string {
  const text = String(title || '').trim()
  if (!text) return `镜头 ${index + 1}`
  if (/^[0-9a-f]{16,}$/i.test(text) || /^[0-9a-f]{8}-[0-9a-f-]{20,}$/i.test(text)) return `镜头 ${index + 1}`
  if (/\.(png|jpe?g|webp|gif|bmp|mp4|mov|webm|mkv)$/i.test(text)) return `镜头 ${index + 1}`
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
}
