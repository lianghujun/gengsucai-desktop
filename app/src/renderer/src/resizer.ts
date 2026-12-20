export function trackResizer(event: PointerEvent): void {
  const el = event.currentTarget as HTMLElement | null
  if (!el) return
  const rect = el.getBoundingClientRect()
  el.style.setProperty('--resizer-y', `${event.clientY - rect.top}px`)
}

export function setResizerGlow(event: PointerEvent, on: boolean): void {
  const el = event.currentTarget as HTMLElement | null
  if (!el) return
  if (on) {
    const rect = el.getBoundingClientRect()
    el.style.setProperty('--resizer-y', `${event.clientY - rect.top}px`)
    el.classList.add('glow')
  } else {
    el.classList.remove('glow')
    el.style.removeProperty('--resizer-y')
  }
}
