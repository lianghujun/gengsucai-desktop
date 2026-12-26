<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { api } from '../ipc'
import { load, select, setPage, state } from '../store'
import UiPager from '../ui/UiPager.vue'
import UiContextMenu from '../ui/UiContextMenu.vue'
import type { MaterialCard } from '../../../shared/types'

const props = defineProps<{ category: string; selectedIndividualId?: number | null }>()
const emit = defineEmits<{
  (e: 'open-individual', id: number): void
  (e: 'card-menu', item: MaterialCard, key: string): void
}>()

const loading = computed(() => state.busy && !state.items.length)
const error = computed(() => state.busy ? '' : state.loadError)
const empty = computed(() => !state.busy && !state.loadError && !state.items.length)
const pages = computed(() => Math.max(1, Math.ceil(state.total / state.pageSize)))
const showPager = computed(() => state.total > state.pageSize)

const kindLabel: Record<MaterialCard['kind'], string> = { scene: '场景', script: '剧本', individual: '个体', prop: '道具' }

function fmtBytes(bytes: number | null): string {
  if (!bytes) return ''
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(bytes > 10485760 ? 0 : 1) + ' MB'
  if (bytes < 1024) return bytes + ' B'
  return Math.round(bytes / 1024) + ' KB'
}
function cardMeta(item: MaterialCard): string {
  if (item.kind === 'individual' || item.kind === 'prop') return `${item.refs} 张参考图`
  const size = fmtBytes(item.bytes)
  if (item.kind === 'script') return [kindLabel.script, size].filter(Boolean).join(' · ')
  return [item.resolution, size].filter(Boolean).join(' · ')
}
function cardImage(item: MaterialCard): string | null {
  if (item.kind === 'script') return item.coverUrl
  return item.thumbUrl || item.url
}
function cardGlyph(item: MaterialCard): string {
  if (item.kind === 'scene') return '场'
  return (item.title || '文').slice(0, 1)
}
function openCard(item: MaterialCard): void {
  if (item.kind === 'individual' || item.kind === 'prop') emit('open-individual', item.id)
  else void select(item.id)
}
function cardMenuItems(item: MaterialCard): any[] {
  if (item.kind === 'individual') {
    return [
      { key: 'convert-prop', label: '转为道具' },
      { key: 'sep', label: '', separator: true },
      { key: 'delete', label: '删除个体', danger: true }
    ]
  }
  if (item.kind === 'prop') {
    return [
      { key: 'convert-individual', label: '转为个体' },
      { key: 'sep', label: '', separator: true },
      { key: 'delete', label: '删除道具', danger: true }
    ]
  }
  return [{ key: 'delete', label: '删除素材', danger: true }]
}
function onPage(value: number): void {
  setPage(value + 1)
}

let disposeLibrary: (() => void) | null = null
onMounted(() => {
  disposeLibrary = api.onLibraryChanged(() => { void load() })
  if (!state.busy && state.library) void load()
})
onUnmounted(() => { disposeLibrary?.(); disposeLibrary = null })
</script>

<template>
  <div class="all-materials">
    <div class="all-scroll">
      <div v-if="loading" class="all-state">正在读取素材…</div>
      <div v-else-if="error" class="all-state error">{{ error }}</div>
      <div v-else-if="empty" class="all-state">没有匹配的素材</div>
      <div v-else class="all-grid">
        <UiContextMenu
          v-for="item in state.items"
          :key="item.kind + '-' + item.id"
          :items="cardMenuItems(item)"
          @select="key => emit('card-menu', item, key)"
        >
          <button
            class="all-card"
            :class="item.kind === 'individual' || item.kind === 'prop' ? { on: props.selectedIndividualId === item.id } : { sel: state.selectedId === item.id }"
            @click="openCard(item)"
          >
            <span class="all-thumb" :class="{ 'thumb-text': item.kind === 'script' }">
              <img v-if="cardImage(item)" :src="cardImage(item)!" alt="" />
              <span v-else-if="item.kind === 'script'" class="all-glyph">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M9 11h6M9 15h6" /></svg>
              </span>
              <span v-else class="all-glyph">{{ cardGlyph(item) }}</span>
              <span class="all-badge" :title="kindLabel[item.kind]">
                <svg v-if="item.kind === 'script'" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M9 11h6M9 15h6" /></svg>
                <svg v-else-if="item.kind === 'prop'" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 4 7v10l8 4 8-4V7l-8-4z" /><path d="M4 7l8 4 8-4M12 11v10" /></svg>
                <svg v-else-if="item.kind === 'individual'" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.4" /><path d="M5.5 19.5c0-3.4 2.9-6 6.5-6s6.5 2.6 6.5 6" /></svg>
                <svg v-else viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2" /><circle cx="8.2" cy="9.5" r="1.6" /><path d="M4 17l5-4.5 3.5 3 3-2.6L20 18" /></svg>
              </span>
            </span>
            <span class="all-body"><b class="fname">{{ item.title }}</b><span>{{ cardMeta(item) }}</span></span>
          </button>
        </UiContextMenu>
      </div>
    </div>
    <footer v-if="showPager && !error" class="all-foot">
      <UiPager :page="Math.min(pages, Math.max(1, state.page)) - 1" :pages="pages" @update:page="onPage" />
    </footer>
  </div>
</template>

<style scoped>
.all-materials{flex:1;min-height:0;display:flex;flex-direction:column}
.all-scroll{flex:1;min-height:0;overflow-y:auto;padding:16px 28px 24px;scrollbar-width:none}
.all-scroll::-webkit-scrollbar{display:none}
.all-foot{flex-shrink:0;display:flex;justify-content:center;padding:0 28px 16px}
.all-state{padding:70px 16px;text-align:center;color:var(--muted);font-size:12px}
.all-state.error{color:var(--bad)}
.all-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:12px}
.all-card{display:flex;flex-direction:column;min-width:0;border:1px solid var(--line);border-radius:14px;background:var(--card);padding:0;text-align:left;cursor:pointer;box-shadow:var(--shadow-card);overflow:hidden;transition:border-color .16s,box-shadow .18s,transform .18s}
.all-card:hover{border-color:var(--line-strong);box-shadow:var(--shadow-2);transform:translateY(-2px)}
.all-card.on{border-color:var(--line-strong)}
.all-card.sel{border-color:var(--line-strong)}
.all-thumb{position:relative;display:block;aspect-ratio:16/9;min-height:0;overflow:hidden;background:var(--surface-2)}
.all-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.all-thumb.thumb-text{background:var(--surface-2)}
.all-glyph{display:grid;place-items:center;width:100%;height:100%;color:var(--muted);font-size:12px}
.all-glyph svg{width:30px;height:30px;fill:none;stroke:var(--muted);opacity:.8;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.all-badge{position:absolute;left:8px;top:8px;width:22px;height:22px;border-radius:6px;display:grid;place-items:center;background:rgba(13,14,16,.55);color:#fff}
.all-badge svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.all-body{display:flex;flex-direction:column;gap:4px;min-width:0;min-height:84px;padding:12px 14px 14px}
.all-body b{font-size:13px;font-weight:600;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.all-body > span{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
</style>
