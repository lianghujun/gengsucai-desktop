<script setup lang="ts">
type IconName = 'more' | 'close' | 'edit' | 'add' | 'replace' | 'delete' | 'copy' | 'parse' | 'sparkle' | 'star' | 'play' | 'pause'
const props = withDefaults(defineProps<{ name: IconName; size?: number }>(), { size: 14 })
const paths: Record<Exclude<IconName, 'more' | 'star' | 'play' | 'pause' | 'delete'>, string[]> = {
  close: ['M4 4l8 8', 'M12 4l-8 8'],
  edit: ['M11.5 2.5l2 2L5 13H3v-2z', 'M10 4l2 2'],
  add: ['M8 3.5v9', 'M3.5 8h9'],
  replace: ['M3 5h8', 'M8.5 2.5 11 5 8.5 7.5', 'M13 11H5', 'M7.5 8.5 5 11l2.5 2.5'],
  copy: ['M5.5 5.5h7v8h-7z', 'M10.5 5.5V3h-7v7h2'],
  parse: ['M2.5 3h11v10h-11z', 'M8 6v4', 'M6 8h4'],
  sparkle: ['M8 2.4l1.5 4.1 4.1 1.5-4.1 1.5L8 13.6l-1.5-4.1L2.4 8l4.1-1.5z']
}
</script>

<template>
  <svg v-if="props.name === 'delete'" :width="props.size" :height="props.size" viewBox="0 0 14 14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M2.5 3.5h9" />
    <path d="M5.5 3.5v-1h3v1" />
    <path d="M4.5 3.5v8h5v-8" />
  </svg>
  <svg v-else :width="props.size" :height="props.size" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
    <template v-if="props.name === 'more'">
      <circle cx="3.2" cy="8" r="1.05" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1.05" fill="currentColor" stroke="none" />
      <circle cx="12.8" cy="8" r="1.05" fill="currentColor" stroke="none" />
    </template>
    <path v-else-if="props.name === 'star'" d="M8 2.2l1.8 3.7 4.1.6-3 2.9.7 4.1L8 11.6l-3.6 1.9.7-4.1-3-2.9 4.1-.6z" fill="currentColor" stroke="none" />
    <path v-else-if="props.name === 'play'" d="M5.2 3.6l7.2 4.4-7.2 4.4z" fill="currentColor" stroke="none" />
    <path v-else-if="props.name === 'pause'" d="M5.2 3.6h2v8.8h-2zM9.2 3.6h2v8.8h-2z" fill="currentColor" stroke="none" />
    <path v-for="path in paths[props.name as Exclude<IconName, 'more' | 'star' | 'play' | 'pause' | 'delete'>]" :key="path" :d="path" />
  </svg>
</template>
