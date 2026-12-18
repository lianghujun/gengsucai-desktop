<script setup lang="ts">
import { DialogClose, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'

withDefaults(defineProps<{
  open: boolean
  title: string
  description?: string
  contentClass?: string
  overlayClass?: string
  hideHeader?: boolean
}>(), { description: '', contentClass: '', overlayClass: '', hideHeader: false })

const emit = defineEmits<{ (e: 'update:open', value: boolean): void }>()
</script>

<template>
  <DialogRoot :open="open" @update:open="value => emit('update:open', value)">
    <DialogPortal>
      <DialogOverlay class="mask ui-dialog-overlay" :class="overlayClass" />
      <DialogContent class="ui-dialog" :class="contentClass">
        <DialogTitle v-if="!hideHeader" class="ui-dialog-title">{{ title }}</DialogTitle>
        <DialogDescription v-if="!hideHeader && description" class="ui-dialog-desc">{{ description }}</DialogDescription>
        <DialogTitle v-if="hideHeader" class="sr-only">{{ title }}</DialogTitle>
        <DialogDescription v-if="hideHeader && description" class="sr-only">{{ description }}</DialogDescription>
        <DialogClose v-if="!hideHeader" class="ui-dialog-close" aria-label="关闭" title="关闭">✕</DialogClose>
        <slot />
        <slot name="footer" />
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>