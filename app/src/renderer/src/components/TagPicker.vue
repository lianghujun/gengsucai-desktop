<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import { state, addTag } from '../store'

defineProps<{ assetId: number }>()

const open = ref(false)
const q = ref('')
const pos = ref({ left: '0px', top: '0px' })
const link = ref<HTMLElement>()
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

function toggle(): void {
  if (open.value) { open.value = false; return }
  const r = link.value!.getBoundingClientRect()
  pos.value = {
    left: Math.min(r.left, window.innerWidth - 220) + 'px',
    top: Math.min(r.bottom + 4, window.innerHeight - 280) + 'px'
  }
  q.value = ''
  open.value = true
  nextTick(() => input.value?.focus())
}

async function choose(o: { g: string; v: string }): Promise<void> {
  open.value = false
  await addTag(o.g, o.v)
}

function onDoc(e: MouseEvent): void {
  const t = e.target as HTMLElement
  if (t.closest('.pop') || t.closest('.more')) return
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
  <span ref="link" class="more" @click.stop="toggle">＋ 标签</span>
  <Teleport to="body">
    <div v-if="open" class="pop tagpop" :style="pos" @click.stop>
      <input ref="input" v-model="q" class="pq" placeholder="搜索标签…" />
      <div class="plist">
        <div v-for="o in list" :key="o.label" class="popt" @click="choose(o)">{{ o.label }}</div>
        <div v-if="!list.length" class="pempty">无匹配项</div>
      </div>
    </div>
  </Teleport>
</template>