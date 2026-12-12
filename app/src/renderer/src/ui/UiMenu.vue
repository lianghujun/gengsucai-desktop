<script setup lang="ts">
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuRoot, DropdownMenuTrigger } from 'reka-ui'

type MenuItem = {
  key: string
  label: string
  hint?: string
  danger?: boolean
  active?: boolean
  disabled?: boolean
  separator?: boolean
}

withDefaults(defineProps<{
  items: MenuItem[]
  align?: 'start' | 'center' | 'end'
  sideOffset?: number
  contentClass?: string
}>(), { align: 'start', sideOffset: 4, contentClass: '' })

const emit = defineEmits<{ (e: 'select', key: string): void; (e: 'update:open', value: boolean): void }>()
</script>

<template>
  <DropdownMenuRoot :modal="false" @update:open="value => emit('update:open', value)">
    <DropdownMenuTrigger as-child>
      <slot name="trigger" />
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent class="ui-menu-content" :class="contentClass" :align="align" :side-offset="sideOffset">
        <template v-for="item in items" :key="item.key">
          <DropdownMenuItem v-if="item.separator" class="ui-menu-sep" disabled />
          <DropdownMenuItem v-else as-child :disabled="item.disabled" @select="emit('select', item.key)">
            <slot name="item" :item="item">
              <button class="ui-menu-item" :class="{ danger: item.danger, active: item.active }" :disabled="item.disabled">
                <span>{{ item.label }}</span>
                <em v-if="item.hint">{{ item.hint }}</em>
                <i v-if="item.active">✓</i>
              </button>
            </slot>
          </DropdownMenuItem>
        </template>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>