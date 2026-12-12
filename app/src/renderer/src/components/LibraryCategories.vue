<script setup lang="ts">
import { state, setLibraryCategory } from '../store'

const items: { key: 'all' | 'individual' | 'scene' | 'prop' | 'script'; label: string }[] = [
  { key: 'all', label: '全部素材' },
  { key: 'individual', label: '个体' },
  { key: 'scene', label: '场景' },
  { key: 'prop', label: '道具' },
  { key: 'script', label: '剧本' }
]
</script>

<template>
  <div class="lib-categories">
    <div class="lib-cat-head">素材分类</div>
    <button v-for="item in items" :key="item.key" class="lib-cat" :class="{ on: state.libraryCategory === item.key }" @click="setLibraryCategory(item.key)">{{ item.label }}</button>
  </div>
</template>

<style scoped>
.lib-categories{display:flex;flex-direction:column;gap:2px;padding-bottom:6px;margin-bottom:4px;border-bottom:1px solid var(--line2)}
.lib-cat-head{font-size:11px;font-weight:500;color:var(--muted);letter-spacing:0;padding:8px 8px 4px}
.lib-cat{height:30px;display:flex;align-items:center;padding:0 9px;border:0;border-radius:6px;background:transparent;color:var(--sub);font-size:12px;cursor:pointer;text-align:left}
.lib-cat:hover{background:var(--surface-3);color:var(--ink)}
.lib-cat.on{background:var(--accent-soft);color:var(--accent-deep);font-weight:600}
</style>
