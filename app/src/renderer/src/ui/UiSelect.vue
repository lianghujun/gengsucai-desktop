<script setup lang="ts">
import { SelectContent, SelectIcon, SelectItem, SelectItemIndicator, SelectItemText, SelectPortal, SelectRoot, SelectTrigger, SelectValue, SelectViewport } from 'reka-ui'

type SelectOption = { value: string | number; label: string; disabled?: boolean; title?: string }

withDefaults(defineProps<{
  modelValue: string | number | null | undefined
  options: SelectOption[]
  placeholder?: string
  disabled?: boolean
  triggerClass?: string
  contentClass?: string
}>(), { placeholder: '', disabled: false, triggerClass: '', contentClass: '' })

const emit = defineEmits<{ (e: 'update:modelValue', value: string | number): void }>()
</script>

<template>
  <SelectRoot :model-value="modelValue ?? undefined" :disabled="disabled" @update:model-value="value => emit('update:modelValue', value as string | number)">
    <SelectTrigger class="ui-select-trigger" :class="triggerClass">
      <SelectValue :placeholder="placeholder" />
      <SelectIcon class="ui-select-icon">
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" /></svg>
      </SelectIcon>
    </SelectTrigger>
    <SelectPortal>
      <SelectContent class="ui-select-content" :class="contentClass" position="popper" :side-offset="4">
        <SelectViewport class="ui-select-viewport">
          <SelectItem v-for="option in options" :key="String(option.value)" :value="option.value" :disabled="option.disabled" :title="option.title" class="ui-select-item">
            <SelectItemText>{{ option.label }}</SelectItemText>
            <SelectItemIndicator class="ui-select-check">✓</SelectItemIndicator>
          </SelectItem>
        </SelectViewport>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>