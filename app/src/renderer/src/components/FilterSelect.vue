<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { FilterOption } from '../../../shared/types'
import UiPopover from '../ui/UiPopover.vue'

const props = defineProps<{ group: FilterOption; modelValue: string | null }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: string | null): void }>()

const open = ref(false)
const q = ref('')
const active = ref(0)
const input = ref<HTMLInputElement>()

const filtered = computed(() => {
  const s = q.value.trim()
  return s ? props.group.values.filter(v => v.includes(s)) : props.group.values
})

function setOpen(value: boolean): void {
  open.value = value
  if (!value) return
  q.value = ''
  const current = filtered.value.findIndex(v => v === props.modelValue)
  active.value = Math.max(0, current)
  nextTick(() => input.value?.focus())
}

function choose(v: string | null): void {
  emit('update:modelValue', v)
  open.value = false
}

function move(delta: number): void {
  if (!filtered.value.length) return
  active.value = (active.value + delta + filtered.value.length) % filtered.value.length
}

function onInputKey(e: KeyboardEvent): void {
  if (e.key === 'ArrowDown') { e.preventDefault(); move(1) }
  else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) }
  else if (e.key === 'Enter') { e.preventDefault(); const v = filtered.value[active.value]; if (v) choose(v) }
  else if (e.key === 'Escape') open.value = false
}

watch(q, () => { active.value = 0 })
</script>

<template>
  <UiPopover :open="open" content-class="pop filter-pop" @update:open="setOpen">
    <template #trigger>
      <button class="msel" :class="{ filled: !!modelValue }" :title="group.name">
        <span>{{ modelValue || group.name }}</span>
        <svg width="8" height="8" viewBox="0 0 10 10"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" /></svg>
      </button>
    </template>
    <input ref="input" v-model="q" class="pq" :placeholder="'搜索' + group.name + '…'" @keydown="onInputKey" />
    <div class="plist" role="listbox">
      <button v-if="modelValue" class="popt clr" @click="choose(null)">清除选择</button>
      <button v-for="(v, i) in filtered" :key="v" class="popt" :class="{ on: v === modelValue, active: i === active }" role="option" :aria-selected="v === modelValue" @mouseenter="active = i" @click="choose(v)">{{ v }}</button>
      <div v-if="!filtered.length" class="pempty">无匹配项</div>
    </div>
  </UiPopover>
</template>
