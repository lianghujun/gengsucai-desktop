<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import type { FilterOption } from '../../shared/types'

const props = defineProps<{ group: FilterOption; modelValue: string | null }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: string | null): void }>()

const open = ref(false)
const q = ref('')
const pos = ref({ left: '0px', top: '0px' })
const btn = ref<HTMLButtonElement>()
const input = ref<HTMLInputElement>()

const filtered = computed(() => {
  const s = q.value.trim()
  return s ? props.group.values.filter(v => v.includes(s)) : props.group.values
})

function toggle(): void {
  if (open.value) { open.value = false; return }
  const r = btn.value!.getBoundingClientRect()
  pos.value = {
    left: Math.min(r.left, window.innerWidth - 200) + 'px',
    top: Math.min(r.bottom + 4, window.innerHeight - 270) + 'px'
  }
  q.value = ''
  open.value = true
  nextTick(() => input.value?.focus())
}

function choose(v: string | null): void {
  emit('update:modelValue', v)
  open.value = false
}

function onDoc(e: MouseEvent): void {
  if (!open.value) return
  const t = e.target as HTMLElement
  if (t.closest('.pop') || t.closest('.msel')) return
  open.value = false
}
function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') open.value = false
}
document.addEventListener('click', onDoc)
document.addEventListener('keydown', onKey)
onBeforeUnmount(() => {
  document.removeEventListener('click', onDoc)
  document.removeEventListener('keydown', onKey)
})
</script>

<template>
  <button ref="btn" class="msel" :class="{ filled: !!modelValue }" :title="group.name" @click.stop="toggle">
    <span>{{ modelValue || group.name }}</span>
    <svg width="8" height="8" viewBox="0 0 10 10"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" /></svg>
  </button>
  <Teleport to="body">
    <div v-if="open" class="pop" :style="pos" @click.stop>
      <input ref="input" v-model="q" class="pq" :placeholder="'搜索' + group.name + '…'" />
      <div class="plist">
        <div v-if="modelValue" class="popt clr" @click="choose(null)">清除选择</div>
        <div v-for="v in filtered" :key="v" class="popt" :class="{ on: v === modelValue }" @click="choose(v)">{{ v }}</div>
        <div v-if="!filtered.length" class="pempty">无匹配项</div>
      </div>
    </div>
  </Teleport>
</template>