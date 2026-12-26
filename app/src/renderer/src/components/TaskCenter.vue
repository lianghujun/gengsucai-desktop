<script setup lang="ts">
import { computed, ref } from 'vue'
import { api } from '../ipc'
import { state } from '../store'
import UiDialog from '../ui/UiDialog.vue'

const open = ref(false)
const tasks = computed<any[]>(() => Array.isArray(state.tasks) ? state.tasks : [])
const active = computed(() => tasks.value.find(task => task.status === 'running') || null)
const queued = computed(() => tasks.value.filter(task => task.status === 'queued').length)
const finished = computed(() => tasks.value.some(task => task.status !== 'running' && task.status !== 'queued'))
const pending = computed(() => tasks.value.filter(task => task.status === 'running' || task.status === 'queued'))
const summary = computed(() => active.value
  ? `${active.value.label}${queued.value ? ` · 排队 ${queued.value}` : ''}`
  : queued.value ? `排队 ${queued.value}` : '')
const visible = computed(() => [...tasks.value].sort((a, b) => {
  const rank = (task: any) => task.status === 'running' ? 0 : task.status === 'queued' ? 1 : 2
  return rank(a) - rank(b) || b.createdAt - a.createdAt
}).slice(0, 40))

const kindLabel: Record<string, string> = {
  analysis: '素材分析', 'individual-import': '个体解析', 'cast-voice': '音色参考', 'ai-keyframe': 'AI 关键帧', 'self-check': '环境自检',
  'edit-render': '成片渲染', 'timeline-mixdown': '混音导出'
}
const statusLabel: Record<string, string> = {
  queued: '排队中', running: '执行中', done: '完成', failed: '失败', cancelled: '已取消'
}

function toggle(): void { open.value = !open.value }
async function cancelTask(id: number): Promise<void> {
  await api.cancelTask(id).catch(() => false)
}
async function clearFinished(): Promise<void> {
  await api.clearFinishedTasks().catch(() => {})
}
</script>

<template>
  <button class="task-entry" :class="{ busy: pending.length > 0 }" title="任务队列" aria-label="任务队列" @click="toggle">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
      <path d="M5 6h14M5 12h14M5 18h9" />
      <circle cx="18.5" cy="17.5" r="3" fill="var(--panel)" />
      <path d="M17.2 17.5l.9.9 1.8-2" />
    </svg>
    <span v-if="pending.length" class="task-count">{{ pending.length }}</span>
  </button>

  <UiDialog :open="open" title="任务队列" content-class="task-drawer" overlay-class="task-mask" hide-header @update:open="v => open = v">
      <header class="task-head">
        <div>
          <b>任务队列</b>
          <span v-if="summary" class="task-summary">{{ summary }}</span>
        </div>
        <div class="task-head-actions">
          <button class="mini" :disabled="!finished" @click="clearFinished">清空已完成</button>
          <button class="icon-btn" title="关闭" @click="open = false">✕</button>
        </div>
      </header>
      <div v-if="!visible.length" class="task-empty">暂无任务</div>
      <div v-else class="task-list">
        <article v-for="task in visible" :key="task.id" class="task-card" :class="task.status">
          <div class="task-main">
            <div class="task-title">
              <b>{{ task.label }}</b>
              <span class="task-kind">{{ kindLabel[task.kind] || task.kind }}</span>
              <span class="task-state">{{ statusLabel[task.status] || task.status }}</span>
            </div>
            <div class="task-detail">{{ task.detail || task.error || '等待执行' }}</div>
            <div v-if="task.status === 'running'" class="pbar task-pbar"><i :style="{ width: Math.max(2, Math.min(100, Number(task.progress) || 0)) + '%' }"></i></div>
          </div>
          <button v-if="task.cancellable" class="mini task-cancel" title="取消任务" @click="cancelTask(task.id)">取消</button>
        </article>
      </div>
  </UiDialog>
</template>

<style scoped>
.task-entry{position:relative;width:28px;height:30px;border:0;border-radius:6px;background:transparent;color:var(--sub);display:grid;place-items:center;cursor:pointer;padding:0;flex:none}
.task-entry:hover{color:var(--ink);background:var(--hover)}
.task-entry.busy{color:var(--accent-deep)}
.task-entry svg{width:16px;height:16px}
.task-count{position:absolute;right:3px;top:2px;min-width:12px;height:12px;padding:0 2px;border-radius:6px;background:var(--ink);color:var(--card);border:0;font-size:11px;line-height:12px;text-align:center;box-shadow:0 0 0 1.5px var(--panel)}
.task-mask{position:fixed;inset:0;z-index:319;background:var(--scrim)}
.task-drawer{position:fixed;right:0;top:50px;bottom:28px;z-index:320;width:380px;max-width:min(380px,86vw);overflow:hidden;background:var(--panel);border:0;border-left:1px solid var(--line);border-top:1px solid var(--line);box-shadow:-12px 0 36px rgba(13,14,16,.16);display:flex;flex-direction:column}
.task-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:12px 14px;border-bottom:1px solid var(--line2)}
.task-head b{display:block;font-size:13px}
.task-summary{display:block;margin-top:3px;font-size:12px;color:var(--muted);max-width:210px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.task-head-actions{display:flex;align-items:center;gap:6px;flex:none}
.task-empty{padding:26px 16px;text-align:center;color:var(--muted);font-size:12px}
.task-list{flex:1;min-height:0;overflow-y:auto;scrollbar-width:none;padding:6px 10px 12px}
.task-card{display:flex;align-items:flex-start;gap:8px;padding:9px 11px;border:1px solid var(--line);border-radius:12px;background:var(--card);box-shadow:var(--shadow-card);margin-top:8px}
.task-card.running{border-color:var(--accent-border);background:var(--accent-soft)}
.task-card.failed{border-color:var(--danger-border);background:var(--danger-soft)}
.task-card.done,.task-card.cancelled{opacity:.76}
.task-main{flex:1;min-width:0}
.task-title{display:flex;align-items:center;gap:6px;min-width:0}
.task-title b{font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.task-kind{font-size:11px;color:var(--muted);flex:none}
.task-state{margin-left:auto;font-size:11px;color:var(--sub);flex:none}
.task-card.running .task-state{color:var(--accent-deep)}
.task-card.failed .task-state{color:var(--danger)}
.task-detail{margin-top:3px;font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.task-pbar{width:100%;height:4px;margin-top:6px}
.task-cancel{flex:none;align-self:center}
</style>