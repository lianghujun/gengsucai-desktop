<script setup lang="ts">
const props = withDefaults(defineProps<{ page: number; pages: number }>(), { page: 0, pages: 1 })
const emit = defineEmits<{ 'update:page': [value: number] }>()

function go(delta: number): void {
  const next = Math.min(Math.max(0, props.pages - 1), Math.max(0, props.page + delta))
  if (next !== props.page) emit('update:page', next)
}
</script>

<template>
  <div class="ui-pager">
    <button class="mini" type="button" :disabled="page <= 0" @click="go(-1)">上一页</button>
    <span>{{ page + 1 }} / {{ pages }}</span>
    <button class="mini" type="button" :disabled="page >= pages - 1" @click="go(1)">下一页</button>
  </div>
</template>

<style scoped>
.ui-pager{display:flex;align-items:center;justify-content:center;gap:10px}
.ui-pager span{font-size:11px;color:var(--muted);min-width:44px;text-align:center}
</style>
