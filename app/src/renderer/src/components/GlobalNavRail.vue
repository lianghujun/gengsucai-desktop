<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import logo from '../assets/logo.svg'

type Area = 'library' | 'production' | 'assembly' | 'series' | 'settings'
const props = defineProps<{ active: Area; showText: boolean; iconSize: number }>()
const emit = defineEmits<{ (e: 'select', area: Area): void }>()

const items: { key: Area; label: string; paths: string[] }[] = [
  { key: 'library', label: '素材库', paths: ['M3.5 7A1.5 1.5 0 0 1 5 5.5h4l1.6 2H19A1.5 1.5 0 0 1 20.5 9v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z', 'M3.5 9h17'] },
  { key: 'production', label: '制片', paths: ['M4 6.5h16v11H4z', 'M4 10h16', 'M9 6.5V10', 'M15 6.5V10'] },
  { key: 'assembly', label: '成片', paths: ['M6 4.5h12a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 17V7A2.5 2.5 0 0 1 6 4.5z', 'M8.5 4.5v15', 'M15.5 4.5v15'] },
  { key: 'series', label: '系列化', paths: ['M4 8h16v10.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5z', 'M7.5 4.5h9', 'M8.5 12.5h7'] }
]

const root = ref<HTMLElement | null>(null)
const indicator = ref({ left: 0, top: 0, width: 0, height: 0, visible: false })
const instant = ref(true)
let ro: ResizeObserver | null = null
let unlockRaf = 0
let measured = false

const indicatorStyle = computed(() => ({
  width: `${indicator.value.width}px`,
  height: `${indicator.value.height}px`,
  transform: `translate(${indicator.value.left}px, ${indicator.value.top}px)`,
  opacity: indicator.value.visible ? 1 : 0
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
  const active = el.querySelector<HTMLElement>('.gn-item.on')
  const rootRect = el.getBoundingClientRect()
  const activeRect = active?.getBoundingClientRect()
  const next = active && activeRect && activeRect.width > 0 && activeRect.height > 0
    ? { left: activeRect.left - rootRect.left, top: activeRect.top - rootRect.top, width: activeRect.width, height: activeRect.height, visible: true }
    : { left: 0, top: 0, width: 0, height: 0, visible: false }
  const prev = indicator.value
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
  indicator.value = next
}

function onResize(): void {
  measure(false)
}

watch(() => [props.active, props.showText, props.iconSize], () => {
  void nextTick(() => measure(true))
})

onMounted(() => {
  const el = root.value
  if (!el) return
  void nextTick(() => measure(false))
  ro = new ResizeObserver(onResize)
  ro.observe(el)
  window.addEventListener('resize', onResize)
})

onBeforeUnmount(() => {
  ro?.disconnect()
  window.removeEventListener('resize', onResize)
  cancelAnimationFrame(unlockRaf)
})
</script>

<template>
  <aside ref="root" class="global-rail" :class="{ 'show-text': props.showText }" aria-label="全局导航">
    <span class="gn-indicator" :class="{ 'no-anim': instant }" :style="indicatorStyle" aria-hidden="true"></span>
    <div class="gn-brand" title="梗素材"><img :src="logo" alt="" /></div>
    <nav class="gn-nav">
      <button
        v-for="item in items"
        :key="item.key"
        class="gn-item"
        :class="{ on: props.active === item.key }"
        :title="props.showText ? item.label : item.label"
        :aria-label="item.label"
        :aria-current="props.active === item.key ? 'page' : undefined"
        @click="emit('select', item.key)"
      >
        <svg :width="props.iconSize" :height="props.iconSize" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path v-for="path in item.paths" :key="path" :d="path" />
        </svg>
        <span v-if="props.showText" class="gn-label">{{ item.label }}</span>
      </button>
    </nav>
    <div class="gn-spacer" />
    <button
      class="gn-item"
      :class="{ on: props.active === 'settings' }"
      title="设置"
      aria-label="设置"
      :aria-current="props.active === 'settings' ? 'page' : undefined"
      @click="emit('select', 'settings')"
    >
      <svg :width="props.iconSize" :height="props.iconSize" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="7" r="2" />
        <circle cx="9" cy="12" r="2" />
        <circle cx="15" cy="17" r="2" />
        <path d="M4 7h6M14 7h6M4 12h3M11 12h9M4 17h9M17 17h3" />
      </svg>
      <span v-if="props.showText" class="gn-label">设置</span>
    </button>
  </aside>
</template>

<style scoped>
.global-rail{position:relative;grid-column:1;grid-row:2;min-height:0;display:flex;flex-direction:column;align-items:center;gap:5px;padding:9px 6px 9px 7px;background:var(--chrome);border-right:1px solid var(--line2);z-index:4;overflow:hidden}
.gn-indicator{position:absolute;left:0;top:0;z-index:0;border-radius:10px;background:var(--card);box-shadow:var(--shadow-card),0 0 0 1px var(--line);pointer-events:none;transition:transform .2s ease,width .2s ease,height .2s ease,opacity .16s ease}
.gn-indicator.no-anim{transition:none}
.gn-brand{position:relative;z-index:1;width:100%;height:40px;display:grid;place-items:center;margin-bottom:3px}
.gn-brand img{width:30px;height:30px;border-radius:9px;box-shadow:var(--shadow-card)}
.gn-nav{position:relative;z-index:1;width:100%;display:flex;flex-direction:column;gap:4px}
.gn-item{position:relative;z-index:1;width:100%;min-height:46px;border:0;border-radius:10px;background:transparent;color:var(--muted);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;cursor:pointer;padding:6px 0;transition:background .14s,color .14s}
.global-rail:not(.show-text) .gn-item{min-height:40px;width:40px;margin:0 auto}
.gn-item svg{flex:none;color:var(--sub);transition:color .14s}
.gn-item:hover{background:var(--surface-2);color:var(--ink)}
.gn-item:hover svg{color:var(--ink)}
.gn-item.on,.gn-item.on:hover{background:transparent;color:var(--accent-deep)}
.gn-item.on svg{color:var(--ink)}
.gn-label{font-size:11px;line-height:13px;font-weight:500;text-align:center;letter-spacing:0;max-width:56px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gn-spacer{flex:1;min-height:8px}
.global-rail:not(.show-text) .gn-label + *{display:none}
</style>
