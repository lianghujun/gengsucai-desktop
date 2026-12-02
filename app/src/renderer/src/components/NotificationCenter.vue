<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { state, markNotificationsRead, markNotificationRead, deleteNotification, clearNotifications } from '../store'
import type { AppNotice } from '../store'

const open = ref(false)
const unread = computed(() => state.notifications.filter(n => !n.read).length)
const list = computed(() => state.notifications)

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
function onKey(e: KeyboardEvent): void {
  if (!open.value || e.key !== 'Escape') return
  e.preventDefault()
  e.stopPropagation()
  closeDrawer()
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
onMounted(() => window.addEventListener('keydown', onKey, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey, true))
</script>

<template>
  <button v-show="!open" class="notice-bell" :class="{ unread: unread > 0 }" title="通知" aria-label="通知" @click="openDrawer">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <path d="M6 9a6 6 0 0 1 12 0c0 4 1.4 5.2 2 6H4c.6-.8 2-2 2-6z" />
      <path d="M10 18a2 2 0 0 0 4 0" />
    </svg>
    <i v-if="unread > 0" class="notice-dot"></i>
  </button>

  <template v-if="open">
    <div class="notice-mask" @click.self="closeDrawer"></div>
    <aside class="notice-drawer" role="dialog" aria-label="通知">
      <header class="notice-head">
        <div><b>通知</b><span class="notice-count">{{ list.length }} 条</span></div>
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
          <button class="notice-del" title="删除" aria-label="删除通知" @click.stop="remove(n.id)">✕</button>
        </article>
      </div>
    </aside>
  </template>
</template>