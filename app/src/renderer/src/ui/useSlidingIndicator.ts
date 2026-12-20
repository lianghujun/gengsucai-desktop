import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

interface IndicatorBox { left: number; top: number; width: number; height: number; visible: boolean }

export interface SlidingIndicatorOptions {
  mode?: 'rect' | 'offset'
  observeMutations?: boolean
  watchSource?: () => unknown
  mountNextTick?: boolean
}

export function useSlidingIndicator(root: Ref<HTMLElement | null>, selector: string, options: SlidingIndicatorOptions = {}) {
  const box = ref<IndicatorBox>({ left: 0, top: 0, width: 0, height: 0, visible: false })
  const instant = ref(true)
  let ro: ResizeObserver | null = null
  let mo: MutationObserver | null = null
  let unlockRaf = 0
  let measured = false

  const style = computed(() => ({
    width: `${box.value.width}px`,
    height: `${box.value.height}px`,
    transform: `translate(${box.value.left}px, ${box.value.top}px)`,
    opacity: box.value.visible ? 1 : 0
  }))

  function freeze(): void {
    instant.value = true
    cancelAnimationFrame(unlockRaf)
    unlockRaf = requestAnimationFrame(() => {
      nextTick(() => { instant.value = false })
    })
  }

  function measure(animate = true): void {
    const el = root.value
    if (!el) return
    const active = el.querySelector<HTMLElement>(selector)
    let next: IndicatorBox
    if (options.mode === 'offset') {
      next = active && active.offsetWidth > 0 && active.offsetHeight > 0
        ? { left: active.offsetLeft, top: active.offsetTop, width: active.offsetWidth, height: active.offsetHeight, visible: true }
        : { left: 0, top: 0, width: 0, height: 0, visible: false }
    } else {
      const rootRect = el.getBoundingClientRect()
      const activeRect = active?.getBoundingClientRect()
      next = active && activeRect && activeRect.width > 0 && activeRect.height > 0
        ? { left: activeRect.left - rootRect.left, top: activeRect.top - rootRect.top, width: activeRect.width, height: activeRect.height, visible: true }
        : { left: 0, top: 0, width: 0, height: 0, visible: false }
    }
    const prev = box.value
    const same = prev.left === next.left && prev.top === next.top && prev.width === next.width && prev.height === next.height && prev.visible === next.visible
    if (measured && same) return
    const shouldAnimate = animate && measured && prev.visible && next.visible
    measured = true
    if (shouldAnimate) {
      cancelAnimationFrame(unlockRaf)
      instant.value = false
    } else {
      freeze()
    }
    box.value = next
  }

  function onResize(): void {
    measure(false)
  }

  if (options.watchSource) {
    watch(options.watchSource, () => { void nextTick(() => measure(true)) }, { deep: true })
  }

  onMounted(() => {
    const el = root.value
    if (!el) return
    if (options.mountNextTick) void nextTick(() => measure(false))
    else measure(false)
    ro = new ResizeObserver(onResize)
    ro.observe(el)
    if (options.observeMutations) {
      mo = new MutationObserver(records => {
        const changed = records.some(record =>
          record.type === 'childList' ||
          record.type === 'characterData' ||
          (record.type === 'attributes' && record.target instanceof HTMLElement && record.target.tagName === 'BUTTON')
        )
        if (changed) measure(true)
      })
      mo.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] })
    }
    window.addEventListener('resize', onResize)
  })

  onBeforeUnmount(() => {
    ro?.disconnect()
    mo?.disconnect()
    window.removeEventListener('resize', onResize)
    cancelAnimationFrame(unlockRaf)
  })

  return { box, instant, style, measure }
}
