<script setup lang="ts">
import { ContextMenuContent, ContextMenuItem, ContextMenuPortal, ContextMenuRoot, ContextMenuTrigger } from 'reka-ui'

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
  contentClass?: string
}>(), { contentClass: '' })

const emit = defineEmits<{ (e: 'select', key: string): void; (e: 'update:open', value: boolean): void }>()
</script>

<template>
  <ContextMenuRoot :modal="false" @update:open="value => emit('update:open', value)">
    <ContextMenuTrigger as-child>
      <slot />
    </ContextMenuTrigger>
    <ContextMenuPortal>
      <ContextMenuContent class="ui-menu-content ui-context-menu" :class="contentClass">
        <template v-for="item in items" :key="item.key">
          <ContextMenuItem v-if="item.separator" class="ui-menu-sep" disabled />
          <ContextMenuItem v-else as-child :disabled="item.disabled" @select="emit('select', item.key)">
            <button class="ui-menu-item" :class="{ danger: item.danger, active: item.active }" :disabled="item.disabled">
              <span>{{ item.label }}</span>
              <em v-if="item.hint">{{ item.hint }}</em>
              <i v-if="item.active">✓</i>
            </button>
          </ContextMenuItem>
        </template>
      </ContextMenuContent>
    </ContextMenuPortal>
  </ContextMenuRoot>
</template>