<script setup lang="ts">
import type { WorkspaceIconKind } from '../workspaceTree'

const props = withDefaults(defineProps<{ kind: WorkspaceIconKind; size?: number }>(), { size: 16 })
const paths: Record<WorkspaceIconKind, string[]> = {
  folder: ['M1.75 4.1h4.1l1.3 1.35h7.1v7.3H1.75z'],
  image: ['M2.4 2.9h11.2v10.2H2.4z', 'M2.8 10.6l3.2-3.1 2.3 2.2 2.2-2.7 3 3.2'],
  video: ['M2.4 3.2h11.2v9.6H2.4z', 'M6.5 5.9l3.5 2.1-3.5 2.1z'],
  audio: ['M3 6.2h2.1L8 3.8v8.4L5.1 9.8H3z', 'M10.1 5.9a3 3 0 0 1 0 4.2', 'M11.7 4.5a5 5 0 0 1 0 7'],
  text: ['M3.8 1.8h5.3L12.2 5v9.2H3.8z', 'M9 1.8v3.3h3.2', 'M5.6 7.1h4.8', 'M5.6 9.3h4.8', 'M5.6 11.5h2.9'],
  code: ['M5.8 4.5 2.8 8l3 3.5', 'M10.2 4.5l3 3.5-3 3.5', 'M9.1 3.1 6.9 12.9'],
  data: ['M5.3 2.9H4v10.2h1.3', 'M10.7 2.9H12v10.2h-1.3', 'M8 6v4', 'M6.6 8h2.8'],
  archive: ['M2.5 5h11v8.4h-11z', 'M2.5 5V3h11v2', 'M6.5 7.6h3'],
  file: ['M3.8 1.8h5.3L12.2 5v9.2H3.8z', 'M9 1.8v3.3h3.2']
}
</script>

<template>
  <svg
    :width="props.size"
    :height="props.size"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.3"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path v-for="path in paths[props.kind]" :key="path" :d="path" />
  </svg>
</template>
