<script setup lang="ts">
import { ref } from 'vue'
import { useSlidingIndicator } from './useSlidingIndicator'

const root = ref<HTMLElement | null>(null)
const { box: thumb, style: thumbStyle, instant } = useSlidingIndicator(root, ':scope > button.on', {
  mode: 'offset',
  observeMutations: true
})
</script>

<template>
  <div ref="root" class="tab-seg" :class="{ 'tab-seg-ready': thumb.visible }">
    <span class="tab-seg-thumb" :class="{ 'no-anim': instant }" :style="thumbStyle" aria-hidden="true"></span>
    <slot />
  </div>
</template>
