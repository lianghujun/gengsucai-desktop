<script setup lang="ts">
defineProps<{
  locked: boolean
  label?: string
  title?: string
  ariaLabel?: string
  disabled?: boolean
}>()
defineEmits<{ (e: 'toggle'): void }>()
</script>

<template>
  <button
    class="lock-btn"
    :class="{ on: locked }"
    :disabled="disabled"
    :title="title || (locked ? '已锁定，点击解锁' : '未锁定，点击锁定')"
    :aria-label="ariaLabel || title || (locked ? '解锁' : '锁定')"
    @click.stop="$emit('toggle')"
  >
    <svg v-if="locked" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.4" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
    <svg v-else width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.4" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 4.6-1.3" />
    </svg>
    <span v-if="label">{{ label }}</span>
  </button>
</template>