<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { state, markNotificationsRead, markNotificationRead, deleteNotification, clearNotifications } from '../store'
import type { AppNotice } from '../store'
import { api } from '../ipc'
import UiDialog from '../ui/UiDialog.vue'

const open = ref(false)
const unread = computed(() => state.notifications.filter(n => !n.read).length)
const list = computed(() => state.notifications)
const copiedId = ref<number | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

function openDrawer(): void {
  open.value = true
  markNotificationsRead()
}
function closeDrawer(): void {
  open.value = false
}
function remove(id: number): void {
  deleteNotification(id)
}
function clearAll(): void {
  clearNotifications()
}
async function copyNotice(n: AppNotice): Promise<void> {
  const text = [n.title, n.message, timeText(n.createdAt)].map(item => String(item || '').trim()).filter(Boolean).join('\n')
  if (!text) return
  try {
    await api.writeClipboard(text)
    copiedId.value = n.id
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => { copiedId.value = null; copiedTimer = null }, 1400)
  } catch {}
}
function timeText(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const hm = pad(d.getHours()) + ':' + pad(d.getMinutes())
  if (d.toDateString() === now.toDateString()) return hm
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`
}
function kindLabel(n: AppNotice): string {
  return n.kind === 'error' ? '错误' : n.kind === 'warning' ? '提醒' : n.kind === 'success' ? '完成' : '消息'
}
watch(() => state.notifications.length, () => {
  if (open.value) markNotificationsRead()
})
onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer)
})
</script>

<template>
  <button v-show="!open" class="notice-bell" :class="{ unread: unread > 0 }" title="通知" aria-label="通知" @click="openDrawer">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <path d="M6 9a6 6 0 0 1 12 0c0 4 1.4 5.2 2 6H4c.6-.8 2-2 2-6z" />
      <path d="M10 18a2 2 0 0 0 4 0" />
    </svg>
    <i v-if="unread > 0" class="notice-dot"></i>
  </button>

  <UiDialog :open="open" title="通知" content-class="notice-drawer" overlay-class="notice-mask" hide-header @update:open="v => open = v">
      <header class="notice-head">
        <div><b>通知</b><span v-if="list.length" class="notice-count">{{ list.length }} 条</span></div>
        <div class="notice-head-actions">
          <button class="mini" :disabled="!list.length" @click="clearAll">全部清除</button>
          <button class="icon-btn" title="关闭" @click="closeDrawer">✕</button>
        </div>
      </header>
      <div v-if="!list.length" class="notice-empty">暂无通知</div>
      <div v-else class="notice-list">
        <article v-for="n in list" :key="n.id" class="notice-card" :class="n.kind" @click="markNotificationRead(n.id)">
          <span class="notice-kind">{{ kindLabel(n) }}</span>
          <div class="notice-main">
            <b>{{ n.title }}</b>
            <p v-if="n.message">{{ n.message }}</p>
            <time>{{ timeText(n.createdAt) }}</time>
          </div>
          <button class="notice-copy" :class="{ copied: copiedId === n.id }" :title="copiedId === n.id ? '已复制' : '复制通知'" :aria-label="copiedId === n.id ? '已复制' : '复制通知'" @click.stop="copyNotice(n)">
            <svg v-if="copiedId === n.id" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.2 6.4 11l6.1-6"/></svg>
            <svg v-else viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="7" height="8" rx="1"/><path d="M10.5 5.5V3h-7v7h2"/></svg>
          </button>
          <button class="notice-del" title="删除" aria-label="删除通知" @click.stop="remove(n.id)">✕</button>
        </article>
      </div>
  </UiDialog>
</template>
