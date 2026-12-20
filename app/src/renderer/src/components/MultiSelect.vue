<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import UiPopover from '../ui/UiPopover.vue'

const props = defineProps<{ modelValue: string[]; options: string[]; placeholder?: string }>()
const emit = defineEmits<{ (e: 'change', v: string[]): void }>()

const open = ref(false)
const active = ref(0)
const text = computed(() => props.modelValue.length ? props.modelValue.join('、') : (props.placeholder || '—'))

function setOpen(value: boolean): void {
  open.value = value
  if (value) { active.value = 0; nextTick(() => {}) }
}
function pick(value: string): void {
  const set = new Set(props.modelValue)
  if (set.has(value)) set.delete(value)
  else set.add(value)
  emit('change', props.options.filter(v => set.has(v)))
}
function onKey(e: KeyboardEvent): void {
  if (!open.value || !props.options.length) return
  if (e.key === 'ArrowDown') { e.preventDefault(); active.value = (active.value + 1) % props.options.length }
  else if (e.key === 'ArrowUp') { e.preventDefault(); active.value = (active.value - 1 + props.options.length) % props.options.length }
  else if (e.key === 'Enter') { e.preventDefault(); pick(props.options[active.value]) }
}
</script>

<template>
  <UiPopover :open="open" content-class="pop multi-pop" @update:open="setOpen">
    <template #trigger>
      <button class="cell-sel multi-sel" :class="{ open }" :title="text" @keydown="onKey">
        <span class="ms-text">{{ text }}</span>
        <span class="ms-caret">⌄</span>
      </button>
    </template>
    <div class="multi-list" @keydown="onKey">
      <button v-for="(v, i) in options" :key="v" class="popt" :class="{ on: modelValue.includes(v), active: i === active }" @mouseenter="active = i" @click="pick(v)">
        <span class="multi-check" :class="{ on: modelValue.includes(v) }"></span>
        <span>{{ v }}</span>
      </button>
      <div v-if="!options.length" class="pempty">无候选值</div>
    </div>
  </UiPopover>
</template>
