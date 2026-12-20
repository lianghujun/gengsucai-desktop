<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

const root = ref<HTMLElement | null>(null)
const thumb = ref({ left: 0, top: 0, width: 0, height: 0, visible: false })
const instant = ref(true)
let ro: ResizeObserver | null = null
let mo: MutationObserver | null = null
let unlockRaf = 0
let measured = false

const thumbStyle = computed(() => ({
  width: `${thumb.value.width}px`,
  height: `${thumb.value.height}px`,
  transform: `translate(${thumb.value.left}px, ${thumb.value.top}px)`,
  opacity: thumb.value.visible ? 1 : 0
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
  const active = el.querySelector<HTMLElement>(':scope > button.on')
  const next = active && active.offsetWidth > 0 && active.offsetHeight > 0
    ? { left: active.offsetLeft, top: active.offsetTop, width: active.offsetWidth, height: active.offsetHeight, visible: true }
    : { left: 0, top: 0, width: 0, height: 0, visible: false }
  const prev = thumb.value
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
  thumb.value = next
}

function onResize(): void {
  measure(false)
}

onMounted(() => {
  const el = root.value
  if (!el) return
  measure(false)
  ro = new ResizeObserver(onResize)
  ro.observe(el)
  mo = new MutationObserver(records => {
    const changed = records.some(record =>
      record.type === 'childList' ||
      record.type === 'characterData' ||
      (record.type === 'attributes' && record.target instanceof HTMLElement && record.target.tagName === 'BUTTON')
    )
    if (changed) measure(true)
  })
  mo.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] })
  window.addEventListener('resize', onResize)
})

onBeforeUnmount(() => {
  ro?.disconnect()
  mo?.disconnect()
  window.removeEventListener('resize', onResize)
  cancelAnimationFrame(unlockRaf)
})
</script>

<template>
  <div ref="root" class="tab-seg" :class="{ 'tab-seg-ready': thumb.visible }">
    <span class="tab-seg-thumb" :class="{ 'no-anim': instant }" :style="thumbStyle" aria-hidden="true"></span>
    <slot />
  </div>
</template>
