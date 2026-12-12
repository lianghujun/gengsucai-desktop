<script setup lang="ts">
import { PopoverAnchor, PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from 'reka-ui'

const props = withDefaults(defineProps<{
  open: boolean
  anchored?: boolean
  align?: 'start' | 'center' | 'end'
  side?: 'top' | 'right' | 'bottom' | 'left'
  sideOffset?: number
  contentClass?: string
}>(), { anchored: false, align: 'start', side: 'bottom', sideOffset: 4, contentClass: '' })

const emit = defineEmits<{ (e: 'update:open', value: boolean): void }>()

function onCloseAutoFocus(event: Event): void {
  if (props.anchored) event.preventDefault()
}
</script>

<template>
  <PopoverRoot :open="open" @update:open="value => emit('update:open', value)">
    <PopoverAnchor v-if="anchored" as-child><slot name="anchor" /></PopoverAnchor>
    <PopoverTrigger v-else as-child><slot name="trigger" /></PopoverTrigger>
    <PopoverPortal>
      <PopoverContent class="ui-popover" :class="contentClass" :align="align" :side="side" :side-offset="sideOffset" @open-auto-focus.prevent @close-auto-focus="onCloseAutoFocus">
        <slot />
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
