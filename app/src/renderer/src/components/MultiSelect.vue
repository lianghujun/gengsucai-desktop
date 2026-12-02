<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'

const props = defineProps<{ modelValue: string[]; options: string[]; placeholder?: string }>()
const emit = defineEmits<{ (e: 'change', v: string[]): void }>()

const open = ref(false)
const link = ref<HTMLElement | null>(null)
const pos = ref({ left: '0px', top: '0px' })
const text = computed(() => props.modelValue.length ? props.modelValue.join('、') : (props.placeholder || '—'))

function toggle(): void {
  if (open.value) { open.value = false; return }
  const r = link.value!.getBoundingClientRect()
  pos.value = {
    left: Math.min(r.left, window.innerWidth - 190) + 'px',
    top: Math.min(r.bottom + 4, window.innerHeight - 260) + 'px'
  }
  open.value = true
  nextTick(() => link.value?.focus())
}
function pick(value: string): void {
  const set = new Set(props.modelValue)
  if (set.has(value)) set.delete(value)
  else set.add(value)
  emit('change', props.options.filter(v => set.has(v)))
}
function onDoc(e: MouseEvent): void {
  const t = e.target as HTMLElement
  if (t.closest('.multi-pop') || t.closest('.multi-sel')) return
  open.value = false
}
function onKey(e: KeyboardEvent): void { if (e.key === 'Escape') open.value = false }
document.addEventListener('click', onDoc)
document.addEventListener('keydown', onKey)
onBeforeUnmount(() => {
  document.removeEventListener('click', onDoc)
  document.removeEventListener('keydown', onKey)
})
</script>

<template>
  <button ref="link" class="cell-sel multi-sel" :title="text" @click.stop="toggle">
    <span class="ms-text">{{ text }}</span>
    <span class="ms-caret">⌄</span>
  </button>
  <Teleport to="body">
    <div v-if="open" class="pop multi-pop" :style="pos" @click.stop>
      <label v-for="v in options" :key="v" class="popt" :class="{ on: modelValue.includes(v) }" @click.prevent="pick(v)">
        <input type="checkbox" :checked="modelValue.includes(v)" tabindex="-1" />
        <span>{{ v }}</span>
      </label>
      <div v-if="!options.length" class="pempty">无候选值</div>
    </div>
  </Teleport>
</template>