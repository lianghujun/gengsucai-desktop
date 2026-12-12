<script setup lang="ts">
import { computed, ref } from 'vue'

const props = withDefaults(defineProps<{
  open: boolean
  tab: 'detail' | 'assistant' | 'workspace'
  width: number
  assistantUnread?: boolean
}>(), { assistantUnread: false })
const emit = defineEmits<{
  (e: 'update:open', value: boolean): void
  (e: 'update:tab', value: 'detail' | 'assistant' | 'workspace'): void
  (e: 'update:width', value: number): void
}>()

const resizing = ref(false)

function openTab(tab: 'detail' | 'assistant' | 'workspace'): void {
  emit('update:tab', tab)
  emit('update:open', true)
}

function trackResizer(event: PointerEvent): void {
  const el = event.currentTarget as HTMLElement | null
  if (!el) return
  const rect = el.getBoundingClientRect()
  el.style.setProperty('--resizer-y', `${event.clientY - rect.top}px`)
}

function setResizerGlow(event: PointerEvent, on: boolean): void {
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

function onResizeDown(event: PointerEvent): void {
  if (!props.open) return
  resizing.value = true
  const startX = event.clientX
  const startWidth = props.width
  const target = event.currentTarget as HTMLElement
  target.setPointerCapture(event.pointerId)
  const move = (e: PointerEvent) => {
    emit('update:width', Math.max(320, Math.min(560, startWidth - (e.clientX - startX))))
    const rect = target.getBoundingClientRect()
    target.style.setProperty('--resizer-y', `${e.clientY - rect.top}px`)
  }
  const up = () => {
    resizing.value = false
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
}

const label = computed(() => props.tab === 'assistant' ? 'AI 对话' : props.tab === 'workspace' ? '工作区' : '详情')
</script>

<template>
  <div class="right-dock" :class="{ collapsed: !open, resizing }">
    <div v-if="open" class="dock-resizer" title="拖动调整宽度" @pointerdown.prevent="onResizeDown" @pointerenter="setResizerGlow($event, true)" @pointermove="trackResizer" @pointerleave="setResizerGlow($event, false)"></div>
    <div v-if="!open" class="dock-rail">
      <button class="dock-rail-btn" :class="{ on: tab === 'detail' }" title="详情" aria-label="打开详情" @click="openTab('detail')">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path d="M5 6h6M5 9h4" /></svg>
      </button>
      <button class="dock-rail-btn" :class="{ on: tab === 'assistant' }" title="AI 对话" aria-label="打开 AI 对话" @click="openTab('assistant')">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" /><path d="M5.5 6h5M5.5 8.2h3" /></svg>
        <i v-if="assistantUnread" class="dock-unread"></i>
      </button>
      <button class="dock-rail-btn" :class="{ on: tab === 'workspace' }" title="工作区" aria-label="打开工作区" @click="openTab('workspace')">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M1.8 4h4.1l1.3 1.4h7v7.3H1.8z" /><path d="M5.6 8.2h4.8" /></svg>
      </button>
    </div>
    <template v-else>
      <header class="dock-head">
        <div class="dock-tabs" role="tablist" :aria-label="label">
          <button role="tab" :aria-selected="tab === 'detail'" :class="{ on: tab === 'detail' }" @click="emit('update:tab', 'detail')">详情</button>
          <button role="tab" :aria-selected="tab === 'assistant'" :class="{ on: tab === 'assistant' }" @click="emit('update:tab', 'assistant')">
            AI 对话<i v-if="assistantUnread" class="dock-unread inline"></i>
          </button>
          <button role="tab" :aria-selected="tab === 'workspace'" :class="{ on: tab === 'workspace' }" @click="emit('update:tab', 'workspace')">工作区</button>
        </div>
        <button class="dock-collapse" title="收起右侧栏" aria-label="收起右侧栏" @click="emit('update:open', false)">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M6.5 3.5 11 8l-4.5 4.5" /></svg>
        </button>
      </header>
      <div class="dock-body">
        <div v-show="tab === 'detail'" class="dock-pane">
          <slot name="detail" />
        </div>
        <div v-show="tab === 'assistant'" class="dock-pane">
          <slot name="assistant" />
        </div>
        <div v-show="tab === 'workspace'" class="dock-pane">
          <slot name="workspace" />
        </div>
      </div>
    </template>
  </div>
</template>