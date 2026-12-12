<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { api } from '../ipc'
import { select, state } from '../store'
import { individualMatchesFilters } from '../materialFilters'
import type { AssetItem } from '../../../shared/types'
import type { IndividualRecord } from '../../../shared/types'

const props = defineProps<{ individuals: IndividualRecord[]; category: string; selectedIndividualId?: number | null }>()
const emit = defineEmits<{ (e: 'open-individual', record: IndividualRecord): void }>()

const assets = ref<AssetItem[]>([])
const loading = ref(false)
const error = ref('')

const keyword = computed(() => state.keyword.trim().toLowerCase())
const filters = computed(() => Object.entries(state.selections).map(([key, value]) => ({ key, value })))
const visibleIndividuals = computed(() => {
  if (!['all', 'individual', 'prop'].includes(props.category)) return []
  return props.individuals.filter(item => {
    if (props.category === 'individual' && item.entityType === 'prop') return false
    if (props.category === 'prop' && item.entityType !== 'prop') return false
    const text = [item.name, item.alias, item.description].join(' ').toLowerCase()
    if (keyword.value && !text.includes(keyword.value)) return false
    return individualMatchesFilters(item, state.selections)
  })
})
const people = computed(() => visibleIndividuals.value.filter(item => item.entityType !== 'prop'))
const propsList = computed(() => visibleIndividuals.value.filter(item => item.entityType === 'prop'))
const empty = computed(() => !people.value.length && !propsList.value.length && !assets.value.length)

const typeLabel: Record<string, string> = { person: '人物', animal: '动物', virtual: '虚拟角色', mascot: '吉祥物', prop: '道具', other: '其他' }
const kindLabel: Record<string, string> = { image: '图片', text: '剧本' }

function assetTitle(item: AssetItem): string {
  return item.title || item.name
}
function primaryRef(item: IndividualRecord) {
  return item.refs.find(ref => ref.primary) || item.refs[0] || null
}
function individualImage(item: IndividualRecord): string | null {
  const ref = primaryRef(item)
  if (ref?.url) return ref.url
  const view = item.views.find(view => view.kind === 'head') || item.views.find(view => view.kind === 'front') || item.views[0]
  return view?.url || null
}
function individualLabel(item: IndividualRecord): string {
  return item.entityType === 'prop' ? '道具' : '个体'
}
function fmtBytes(bytes: number | null): string {
  if (!bytes) return ''
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(bytes > 10485760 ? 0 : 1) + ' MB'
  if (bytes < 1024) return bytes + ' B'
  return Math.round(bytes / 1024) + ' KB'
}
function assetMeta(item: AssetItem): string {
  if (item.kind === 'text') return item.name
  const parts = [item.resolution, fmtBytes(item.bytes)]
  return parts.filter(Boolean).join(' · ')
}
function manualTags(item: AssetItem): string[] {
  return item.tags.filter(tag => tag.source !== 'ai').slice(0, 2).map(tag => tag.name)
}
function assetThumb(item: AssetItem): string | null {
  return item.thumbUrl || item.url
}
function fallbackGlyph(item: AssetItem): string {
  return item.kind === 'text' ? '文' : '图'
}

async function load(): Promise<void> {
  if (props.category === 'individual' || props.category === 'prop') {
    assets.value = []
    loading.value = false
    error.value = ''
    return
  }
  loading.value = true
  error.value = ''
  try {
    const type = props.category === 'scene' ? '图片' : props.category === 'script' ? '文字' : '全部'
    const result = await api.query({
      type,
      filters: filters.value,
      sort: state.sort,
      keyword: state.keyword,
      page: 1,
      pageSize: 1000
    })
    assets.value = result.items || []
  } catch (err: any) {
    error.value = err?.message || '读取素材失败'
  } finally {
    loading.value = false
  }
}

watch(() => [state.keyword, state.sort, JSON.stringify(state.selections), state.total, props.category], load)
onMounted(load)
</script>

<template>
  <div class="all-materials">
    <div v-if="loading" class="all-state">正在读取素材…</div>
    <div v-else-if="error" class="all-state error">{{ error }}</div>
    <div v-else-if="empty" class="all-state">没有匹配的素材</div>
    <template v-else>
      <div class="all-grid">
        <button v-for="item in people" :key="'person-' + item.id" class="all-card" :class="{ on: selectedIndividualId === item.id }" @click="emit('open-individual', item)">
          <span class="all-thumb">
            <img v-if="individualImage(item)" :src="individualImage(item)!" alt="" />
            <span v-else class="all-glyph">{{ (item.name || '个').slice(0, 1) }}</span>
            <span class="all-badge">{{ individualLabel(item) }}</span>
          </span>
          <span class="all-body"><b>{{ item.name }}</b><span>{{ typeLabel[item.entityType] }} · {{ item.refs.length }} 张参考图</span></span>
        </button>
        <button v-for="item in propsList" :key="'prop-' + item.id" class="all-card" :class="{ on: selectedIndividualId === item.id }" @click="emit('open-individual', item)">
          <span class="all-thumb">
            <img v-if="individualImage(item)" :src="individualImage(item)!" alt="" />
            <span v-else class="all-glyph">{{ (item.name || '道').slice(0, 1) }}</span>
            <span class="all-badge">{{ individualLabel(item) }}</span>
          </span>
          <span class="all-body"><b>{{ item.name }}</b><span>{{ item.refs.length }} 张参考图</span></span>
        </button>
        <button v-for="item in assets" :key="'asset-' + item.id" class="all-card card" :class="{ sel: state.selectedId === item.id }" @click="select(item.id)">
          <span class="all-thumb">
            <img v-if="assetThumb(item)" :src="assetThumb(item)!" alt="" />
            <span v-else class="all-glyph">{{ fallbackGlyph(item) }}</span>
            <span class="all-badge">{{ kindLabel[item.kind] }}</span>
          </span>
          <span class="all-body"><b class="fname">{{ assetTitle(item) }}</b><span>{{ assetMeta(item) }}</span>
            <span v-if="manualTags(item).length" class="all-tags"><i v-for="tag in manualTags(item)" :key="tag">{{ tag }}</i></span>
          </span>
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.all-materials{flex:1;min-height:0;height:auto;overflow-y:auto;padding:16px 18px 24px;scrollbar-width:none}
.all-materials::-webkit-scrollbar{display:none}
.all-state{padding:70px 16px;text-align:center;color:var(--muted);font-size:12px}
.all-state.error{color:var(--bad)}
.all-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:12px}
.all-card{display:flex;flex-direction:column;min-width:0;border:1px solid var(--line);border-radius:12px;background:var(--card);padding:8px;text-align:left;cursor:pointer;box-shadow:none}
.all-card:hover{border-color:var(--line-strong)}
.all-card.on{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
.all-thumb{position:relative;display:block;aspect-ratio:16/9;border-radius:8px;overflow:hidden;background:var(--surface-2)}
.all-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.all-glyph{display:grid;place-items:center;width:100%;height:100%;color:var(--muted);font-size:12px}
.all-badge{position:absolute;left:6px;top:6px;height:18px;padding:0 6px;border-radius:6px;background:rgba(13,14,16,.62);color:#F8FAFC;font-size:11px;line-height:18px}
.all-body{display:flex;flex-direction:column;gap:2px;min-width:0;padding:8px 2px 1px}
.all-body b{font-size:13px;font-weight:600;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.all-body > span{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.all-tags{display:flex;gap:4px;padding-top:3px}
.all-tags i{font-style:normal;font-size:11px;line-height:18px;padding:0 5px;border:1px solid var(--line);border-radius:6px;color:var(--sub);background:var(--surface-2);white-space:nowrap}
</style>