<script setup lang="ts">
import { computed, ref } from 'vue'
import { state } from '../store'

const open = ref(false)
const tasks = computed<any[]>(() => Array.isArray(state.tasks) ? state.tasks : [])
const active = computed(() => tasks.value.find(task => task.status === 'running') || null)
const queued = computed(() => tasks.value.filter(task => task.status === 'queued').length)
const pending = computed(() => tasks.value.filter(task => task.status === 'running' || task.status === 'queued'))
const visible = computed(() => [...tasks.value].sort((a, b) => {
  const rank = (task: any) => task.status === 'running' ? 0 : task.status === 'queued' ? 1 : 2
  return rank(a) - rank(b) || b.createdAt - a.createdAt
}).slice(0, 40))

const kindLabel: Record<string, string> = {
  analysis: '素材分析', 'individual-import': '个体解析', generation: '四视图生成', 'self-check': '环境自检'
}
const statusLabel: Record<string, string> = {
  queued: '排队中', running: '执行中', done: '完成', failed: '失败', cancelled: '已取消'
}

function toggle(): void { open.value = !open.value }
async function cancelTask(id: number): Promise<void> {
  await window.api.cancelTask(id).catch(() => false)
}
async function clearFinished(): Promise<void> {
  await window.api.clearFinishedTasks().catch(() => {})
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

  <template v-if="open">
    <div class="task-mask" @click.self="open = false"></div>
    <aside class="task-drawer" role="dialog" aria-label="任务队列">
      <header class="task-head">
        <div>
          <b>任务队列</b>
          <span class="task-summary">{{ active ? active.label : '空闲' }}<i v-if="queued"> · 排队 {{ queued }}</i></span>
        </div>
        <div class="task-head-actions">
          <button class="mini" @click="clearFinished">清空已完成</button>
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
    </aside>
  </template>
</template>

<style scoped>
.task-entry{position:relative;width:22px;height:22px;border:0;border-radius:4px;background:transparent;color:var(--sub);display:grid;place-items:center;cursor:pointer;padding:0;flex:none}
.task-entry:hover{color:var(--ink);background:#F1E9DA}
.task-entry.busy{color:var(--accent-deep)}
.task-entry svg{width:16px;height:16px}
.task-count{position:absolute;right:-3px;top:-3px;min-width:13px;height:13px;padding:0 3px;border-radius:7px;background:var(--accent);color:#fff;font-size:8.5px;line-height:13px;text-align:center}
.task-mask{position:fixed;inset:0;z-index:81;background:rgba(20,17,12,.18)}
.task-drawer{position:fixed;right:0;top:0;bottom:30px;z-index:82;width:340px;background:var(--panel);border-left:1px solid var(--line);box-shadow:-16px 0 36px rgba(40,30,15,.16);display:flex;flex-direction:column}
.task-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:12px 14px;border-bottom:1px solid var(--line2)}
.task-head b{display:block;font-size:13px}
.task-summary{display:block;margin-top:3px;font-size:10.5px;color:var(--muted);max-width:210px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.task-summary i{font-style:normal}
.task-head-actions{display:flex;align-items:center;gap:6px;flex:none}
.task-empty{padding:26px 16px;text-align:center;color:var(--muted);font-size:12px}
.task-list{flex:1;min-height:0;overflow-y:auto;scrollbar-width:thin;padding:6px 10px 12px}
.task-card{display:flex;align-items:flex-start;gap:8px;padding:8px 9px;border:1px solid var(--line2);border-radius:7px;background:#FBF8F1;margin-top:6px}
.task-card.running{border-color:#D9BDB2;background:var(--accent-soft)}
.task-card.failed{border-color:#E2BEB8;background:#FBECEA}
.task-card.done,.task-card.cancelled{opacity:.76}
.task-main{flex:1;min-width:0}
.task-title{display:flex;align-items:center;gap:6px;min-width:0}
.task-title b{font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.task-kind{font-size:9px;color:var(--muted);flex:none}
.task-state{margin-left:auto;font-size:9.5px;color:var(--sub);flex:none}
.task-card.running .task-state{color:var(--accent-deep)}
.task-card.failed .task-state{color:#A6332A}
.task-detail{margin-top:3px;font-size:10.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.task-pbar{width:100%;height:4px;margin-top:6px}
.task-cancel{flex:none;align-self:center}
</style>