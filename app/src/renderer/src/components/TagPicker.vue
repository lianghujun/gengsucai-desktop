<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { state, addTag } from '../store'
import UiPopover from '../ui/UiPopover.vue'

defineProps<{ assetId: number }>()

const open = ref(false)
const q = ref('')
const active = ref(0)
const input = ref<HTMLInputElement>()

const options = computed(() =>
  state.filters.filter(f => f.kind === 'tag')
    .flatMap(g => g.values.map(v => ({ g: g.key, label: g.name + ' · ' + v, v })))
)
const list = computed(() => {
  const s = q.value.trim()
  const src = s ? options.value.filter(o => o.label.includes(s)) : options.value
  return src.slice(0, 120)
})

function setOpen(value: boolean): void {
  open.value = value
  if (!value) return
  q.value = ''
  active.value = 0
  nextTick(() => input.value?.focus())
}

async function choose(o: { g: string; v: string }): Promise<void> {
  open.value = false
  await addTag(o.g, o.v)
}

function onInputKey(e: KeyboardEvent): void {
  if (e.key === 'ArrowDown') { e.preventDefault(); if (list.value.length) active.value = (active.value + 1) % list.value.length }
  else if (e.key === 'ArrowUp') { e.preventDefault(); if (list.value.length) active.value = (active.value - 1 + list.value.length) % list.value.length }
  else if (e.key === 'Enter') { e.preventDefault(); const o = list.value[active.value]; if (o) void choose(o) }
  else if (e.key === 'Escape') open.value = false
}
</script>

<template>
  <UiPopover :open="open" content-class="pop tagpop" @update:open="setOpen">
    <template #trigger><button class="more">＋ 元数据</button></template>
    <input ref="input" v-model="q" class="pq" placeholder="搜索元数据…" @keydown="onInputKey" @input="active = 0" />
    <div class="plist">
      <button v-for="(o, i) in list" :key="o.label" class="popt" :class="{ active: i === active }" @mouseenter="active = i" @click="choose(o)">{{ o.label }}</button>
      <div v-if="!list.length" class="pempty">无匹配项</div>
    </div>
  </UiPopover>
</template>
