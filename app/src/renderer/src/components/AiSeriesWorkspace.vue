<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { api } from '../ipc'
import { notify } from '../store'
import { loadAiProjects } from '../aiStore'
import UiDialog from '../ui/UiDialog.vue'
import UiSelect from '../ui/UiSelect.vue'
import UiIcon from './UiIcon.vue'
import type { AiCastRef, AiSeriesCast, AiSeriesSummary } from '../../../shared/ai'

const props = withDefaults(defineProps<{ project?: any; focusCurrent?: boolean }>(), { focusCurrent: false })
const emit = defineEmits<{ (e: 'close'): void; (e: 'open-project', id: number): void; (e: 'close-project'): void }>()

const series = ref<AiSeriesSummary[]>([])
const loading = ref(true)
const selectedId = ref<number | null>(null)
const createName = ref('')
const creating = ref(false)
const episodeName = ref('')
const episodeInput = ref<HTMLInputElement | null>(null)
const creatingEpisode = ref(false)
const removePending = ref(0)
let removeTimer = 0
const episodeRemove = ref(0)
let episodeRemoveTimer = 0

const CAST_KIND_OPTIONS = [{ value: 'role', label: '人物' }, { value: 'prop', label: '道具' }]

const bibleOpen = ref(false)
const bibleForm = ref({ name: '', worldview: '', visual: '' })
const savingBible = ref(false)
const castOpen = ref(false)
const castEditing = ref<AiSeriesCast | null>(null)
const castForm = ref({ name: '', kind: 'role' as 'role' | 'prop', description: '', prompt: '' })
const savingCast = ref(false)
const castRemovePending = ref(false)
let castRemoveTimer = 0
const refLightbox = ref<{ items: AiCastRef[]; index: number } | null>(null)
const refCurrent = computed(() => refLightbox.value ? refLightbox.value.items[refLightbox.value.index] || null : null)
const editingCast = computed(() => {
  if (!castEditing.value || !selected.value) return null
  return selected.value.cast.find(item => item.id === castEditing.value!.id) || castEditing.value
})

const currentProjectId = computed(() => Number(props.project?.id) || 0)
const selected = computed(() => series.value.find(item => item.id === selectedId.value) || null)
const nextEpisodeNo = computed(() => Math.max(0, ...(selected.value?.episodes.map(item => item.episodeNo || 0) || [0])) + 1)
const totalEpisodes = computed(() => series.value.reduce((sum, item) => sum + item.episodes.length, 0))
function shortEpisodeName(seriesName: string, episode: AiSeriesSummary['episodes'][number]): string {
  const stripped = episode.name.replace(seriesName, '').replace(/^[\s·\-—]+/, '').trim()
  return stripped || episodeLabel(episode)
}
const seriesCards = computed(() => series.value.map(item => {
  const shots = item.episodes.reduce((sum, episode) => sum + episode.shots, 0)
  const videoShots = item.episodes.reduce((sum, episode) => sum + episode.videoShots, 0)
  const blocking = item.episodes.reduce((sum, episode) => sum + episode.blocking, 0)
  const renders = item.episodes.reduce((sum, episode) => sum + episode.renders, 0)
  const status = blocking > 0
    ? { key: 'warn', label: `阻断 ${blocking}` }
    : renders > 0 && shots > 0 && videoShots >= shots
      ? { key: 'done', label: '已成片' }
      : videoShots > 0
        ? { key: 'wip', label: '制作中' }
        : { key: 'draft', label: '草稿' }
  const description = item.note.trim()
    || (item.episodes.length
      ? item.episodes.slice(0, 2).map(episode => shortEpisodeName(item.name, episode)).join(' · ') + (item.episodes.length > 2 ? ` 等 ${item.episodes.length} 集` : '')
      : '还没有集；打开系列新建一集。')
  return {
    id: item.id,
    name: item.name,
    episodes: item.episodes.length,
    cast: item.cast.length,
    shots,
    videoShots,
    renders,
    coverUrl: item.episodes.find(episode => episode.coverUrl)?.coverUrl || null,
    status,
    description,
    pct: shots ? Math.round(videoShots / shots * 100) : 0
  }
}))
const selectedStats = computed(() => seriesCards.value.find(card => card.id === selectedId.value) || null)
const selectedDescription = computed(() => {
  const item = selected.value
  if (!item) return ''
  const note = item.note.trim()
  if (note) return note
  return item.episodes.slice(0, 3).map(episode => shortEpisodeName(item.name, episode)).join(' · ')
})
const makingCount = computed(() => seriesCards.value.filter(card => card.status.key === 'wip').length)
const seriesHeadSummary = computed(() => `${series.value.length} 个系列 · ${totalEpisodes.value} 集${makingCount.value ? ` · ${makingCount.value} 个在制作` : ''}`)
const createOpen = ref(false)
const createInput = ref<HTMLInputElement | null>(null)
function openCreate(): void {
  createOpen.value = true
  void nextTick(() => createInput.value?.focus())
}
function closeCreate(): void {
  createOpen.value = false
  createName.value = ''
}

let loadSeq = 0
async function load(): Promise<void> {
  const seq = ++loadSeq
  loading.value = true
  try {
    const list = await api.seriesList()
    if (seq !== loadSeq) return
    series.value = list
    if (props.focusCurrent && props.project?.id && !selectedId.value) {
      const target = list.find(item => item.episodes.some(episode => episode.projectId === props.project.id))
      if (target) selectedId.value = target.id
    }
    if (selectedId.value && !list.some(item => item.id === selectedId.value)) selectedId.value = null
  } catch (error: any) {
    if (seq === loadSeq) notify({ title: '系列读取失败', message: String(error?.message || error), kind: 'error' })
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

async function createSeries(): Promise<void> {
  const name = createName.value.trim()
  if (!name || creating.value) return
  creating.value = true
  try {
    const created = await api.seriesCreate(name)
    createName.value = ''
    createOpen.value = false
    await load()
    selectedId.value = null
    notify({ title: '系列已创建', message: `《${created.name}》`, kind: 'success', toast: '系列已创建' })
  } catch (error: any) {
    notify({ title: '新建系列失败', message: String(error?.message || error), kind: 'error' })
  } finally {
    creating.value = false
  }
}

async function createEpisode(): Promise<void> {
  if (!selected.value || creatingEpisode.value) return
  const nextNo = Math.max(0, ...selected.value.episodes.map(item => item.episodeNo || 0)) + 1
  const name = episodeName.value.trim() || `第 ${nextNo} 集`
  creatingEpisode.value = true
  try {
    const created = await api.aiCreate({ name, assetIds: [], seriesId: selected.value.id, episodeNo: nextNo })
    episodeName.value = ''
    await load()
    notify({ title: '已新建一集', message: `《${selected.value.name}》第 ${nextNo} 集 · ${name}`, kind: 'success', toast: '已新建一集' })
    emit('open-project', created.project.id)
  } catch (error: any) {
    notify({ title: '新建一集失败', message: String(error?.message || error), kind: 'error' })
  } finally {
    creatingEpisode.value = false
  }
}

async function removeSeries(): Promise<void> {
  if (!selected.value) return
  if (removePending.value !== selected.value.id) {
    removePending.value = selected.value.id
    if (removeTimer) window.clearTimeout(removeTimer)
    removeTimer = window.setTimeout(() => { removePending.value = 0 }, 4000)
    notify({ title: `再次点击删除《${selected.value.name}》`, message: '只会解除各集归属，不删除项目。', kind: 'warning', toast: '再点一次确认删除系列' })
    return
  }
  removePending.value = 0
  if (removeTimer) window.clearTimeout(removeTimer)
  try {
    await api.seriesRemove(selected.value.id)
    selectedId.value = null
    await load()
    notify({ title: '系列已删除', message: '各集已移出，项目本身保留。', kind: 'success' })
  } catch (error: any) {
    notify({ title: '删除系列失败', message: String(error?.message || error), kind: 'error' })
  }
}

async function removeEpisode(episode: AiSeriesSummary['episodes'][number]): Promise<void> {
  const id = episode.projectId
  if (episodeRemove.value !== id) {
    episodeRemove.value = id
    if (episodeRemoveTimer) window.clearTimeout(episodeRemoveTimer)
    episodeRemoveTimer = window.setTimeout(() => { episodeRemove.value = 0 }, 4000)
    notify({ title: `再次点击删除《${episode.name}》`, message: '会删除该项目的配置、镜头与首尾帧；素材库原文件不受影响。', kind: 'warning', toast: '再点一次确认删除' })
    return
  }
  episodeRemove.value = 0
  if (episodeRemoveTimer) window.clearTimeout(episodeRemoveTimer)
  try {
    await api.aiDelete(id)
    const wasCurrent = currentProjectId.value === id
    await Promise.all([load(), loadAiProjects()])
    notify({ title: '项目已删除', message: `《${episode.name}》`, kind: 'success' })
    if (wasCurrent) emit('close-project')
  } catch (error: any) {
    notify({ title: '删除项目失败', message: String(error?.message || error), kind: 'error' })
  }
}

function episodeLabel(item: AiSeriesSummary['episodes'][number]): string {
  return item.episodeNo ? `第 ${item.episodeNo} 集` : '未编号'
}

async function moveEpisode(episode: AiSeriesSummary['episodes'][number], direction: 'up' | 'down'): Promise<void> {
  try {
    applySeries(await api.seriesMove(episode.projectId, direction))
  } catch (error: any) {
    notify({ title: '调整顺序失败', message: String(error?.message || error), kind: 'error' })
  }
}

function applySeries(next: AiSeriesSummary | null): void {
  if (!next) return
  const index = series.value.findIndex(item => item.id === next.id)
  if (index >= 0) series.value[index] = next
}

function openBible(): void {
  const item = selected.value
  if (!item) return
  bibleForm.value = { name: item.name, worldview: item.worldview, visual: item.visual }
  bibleOpen.value = true
}

async function saveBible(): Promise<void> {
  const item = selected.value
  if (!item || savingBible.value) return
  savingBible.value = true
  try {
    const next = await api.seriesUpdate(item.id, {
      name: bibleForm.value.name.trim() || item.name,
      worldview: bibleForm.value.worldview,
      visual: bibleForm.value.visual
    })
    applySeries(next)
    bibleOpen.value = false
    notify({ title: '系列设定已保存', message: `《${next.name}》`, kind: 'success', toast: '系列设定已保存' })
  } catch (error: any) {
    notify({ title: '保存系列设定失败', message: String(error?.message || error), kind: 'error' })
  } finally {
    savingBible.value = false
  }
}

function closeCast(): void {
  castOpen.value = false
  castEditing.value = null
  refLightbox.value = null
  castRemovePending.value = false
  if (castRemoveTimer) window.clearTimeout(castRemoveTimer)
}

function openRef(index: number): void {
  const refs = editingCast.value?.refs || []
  if (!refs.length) return
  refLightbox.value = { items: refs, index: Math.min(Math.max(index, 0), refs.length - 1) }
}

function stepRef(delta: number): void {
  if (!refLightbox.value) return
  const max = refLightbox.value.items.length - 1
  refLightbox.value.index = Math.min(max, Math.max(0, refLightbox.value.index + delta))
}

function openCast(role: AiSeriesCast): void {
  castEditing.value = role
  castForm.value = {
    name: role.name,
    kind: role.kind,
    description: role.description || '',
    prompt: role.voiceSpec?.prompt || ''
  }
  castRemovePending.value = false
  castOpen.value = true
}

async function ensureSavedCast(): Promise<AiSeriesCast | null> {
  const item = selected.value
  const editing = editingCast.value
  if (!item || !editing) return null
  if (!editing.id.startsWith('sc-auto-')) return editing
  try {
    const next = await api.seriesCastSave(item.id, {
      castId: editing.id,
      name: editing.name,
      kind: editing.kind,
      description: editing.description || ''
    })
    applySeries(next)
    const saved = next.cast.find(cast => cast.name === editing.name) || null
    if (saved) castEditing.value = saved
    return saved
  } catch (error: any) {
    notify({ title: '保存角色设定失败', message: String(error?.message || error), kind: 'error' })
    return null
  }
}

async function saveCast(): Promise<void> {
  const item = selected.value
  const editing = editingCast.value
  if (!item || !editing || savingCast.value) return
  savingCast.value = true
  try {
    const next = await api.seriesCastSave(item.id, {
      castId: editing.id,
      name: castForm.value.name.trim() || editing.name,
      kind: castForm.value.kind,
      description: castForm.value.description,
      voiceSpec: { prompt: castForm.value.prompt }
    })
    applySeries(next)
    castEditing.value = next.cast.find(cast => cast.id === editing.id) || null
    closeCast()
    notify({ title: '角色设定已保存', message: castForm.value.name.trim() || editing.name, kind: 'success', toast: '角色设定已保存' })
  } catch (error: any) {
    notify({ title: '保存角色设定失败', message: String(error?.message || error), kind: 'error' })
  } finally {
    savingCast.value = false
  }
}

async function addCastRefs(): Promise<void> {
  const item = selected.value
  if (!item) return
  const editing = await ensureSavedCast()
  if (!editing) return
  try {
    const next = await api.seriesCastRefImport(item.id, editing.id)
    if (next) applySeries(next)
  } catch (error: any) {
    notify({ title: '导入参考图失败', message: String(error?.message || error), kind: 'error' })
  }
}

async function removeCastRef(relPath: string): Promise<void> {
  const item = selected.value
  const editing = editingCast.value
  if (!item || !editing) return
  try {
    applySeries(await api.seriesCastRefsRemove(item.id, editing.id, [relPath]))
  } catch (error: any) {
    notify({ title: '移除参考图失败', message: String(error?.message || error), kind: 'error' })
  }
}

async function setCastVoice(): Promise<void> {
  const item = selected.value
  if (!item) return
  const editing = await ensureSavedCast()
  if (!editing) return
  try {
    const next = await api.seriesCastVoiceImport(item.id, editing.id)
    if (next) applySeries(next)
  } catch (error: any) {
    notify({ title: '导入音色参考失败', message: String(error?.message || error), kind: 'error' })
  }
}

async function clearCastVoice(): Promise<void> {
  const item = selected.value
  const editing = editingCast.value
  if (!item || !editing) return
  try {
    applySeries(await api.seriesCastVoiceClear(item.id, editing.id))
  } catch (error: any) {
    notify({ title: '清除音色参考失败', message: String(error?.message || error), kind: 'error' })
  }
}

async function removeCast(): Promise<void> {
  const item = selected.value
  const editing = editingCast.value
  if (!item || !editing) return
  if (!castRemovePending.value) {
    castRemovePending.value = true
    if (castRemoveTimer) window.clearTimeout(castRemoveTimer)
    castRemoveTimer = window.setTimeout(() => { castRemovePending.value = false }, 4000)
    notify({ title: `再次点击删除「${editing.name}」`, message: '只删除系列角色卡与其系列文件，不动已建各集。', kind: 'warning', toast: '再点一次确认删除' })
    return
  }
  castRemovePending.value = false
  if (castRemoveTimer) window.clearTimeout(castRemoveTimer)
  try {
    applySeries(await api.seriesCastRemove(item.id, editing.id))
    closeCast()
    notify({ title: '系列角色已删除', message: editing.name, kind: 'success' })
  } catch (error: any) {
    notify({ title: '删除系列角色失败', message: String(error?.message || error), kind: 'error' })
  }
}

function onKey(event: KeyboardEvent): void {
  if (refLightbox.value) {
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      stepRef(-1)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      stepRef(1)
    }
    return
  }
  if (castOpen.value || bibleOpen.value) return
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    if (selectedId.value == null) return
    event.preventDefault()
    episodeInput.value?.focus()
    return
  }
  if (event.key !== 'Escape') return
  if (selectedId.value != null) selectedId.value = null
  else emit('close')
}

onMounted(() => { void load(); window.addEventListener('keydown', onKey) })
onUnmounted(() => { window.removeEventListener('keydown', onKey); if (removeTimer) window.clearTimeout(removeTimer); if (episodeRemoveTimer) window.clearTimeout(episodeRemoveTimer) })
</script>

<template>
  <section class="ser" aria-label="系列化">
    <header v-if="selected" class="ser-head">
      <button class="ser-back" title="回到全部系列" @click="selectedId = null">
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M6.4 2 3.4 5l3 3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
        全部系列
      </button>
      <div class="ser-head-title">
        <b>{{ selected.name }}</b>
        <span>{{ selected.episodes.length }} 集 · {{ selected.cast.length }} 个跨集角色</span>
      </div>
      <div class="ser-head-right">
        <button class="ser-btn" @click="openBible">系列设定</button>
        <button class="ser-btn danger" @click="removeSeries">{{ removePending === selected.id ? '确认删除' : '删除系列' }}</button>
      </div>
    </header>

    <div v-if="!selected" class="ser-page">
      <div class="ser-hero">
        <div class="ser-hero-main">
          <h1>系列化</h1>
          <p>{{ seriesHeadSummary }}</p>
        </div>
        <div class="ser-hero-actions">
          <button class="ser-btn primary lg" @click="openCreate">＋ 新建系列</button>
        </div>
      </div>

      <div v-if="createOpen" class="ser-create-bar">
        <input ref="createInput" v-model="createName" type="text" maxlength="80" placeholder="系列名，如「夜行档案」" @keydown.enter="createSeries" />
        <button class="ser-btn primary" :disabled="!createName.trim() || creating" @click="createSeries">{{ creating ? '创建中…' : '新建系列' }}</button>
        <button class="ser-btn" @click="closeCreate">取消</button>
      </div>

      <div class="ser-grid-wrap">
        <div v-if="loading" class="ser-empty big">正在读取系列…</div>
        <div v-else-if="!series.length" class="ser-empty big">还没有系列；新建一个，再新建一集开始制片。</div>
        <div v-else class="ser-grid">
          <button
            v-for="item in seriesCards"
            :key="item.id"
            class="ser-card"
            @click="selectedId = item.id"
          >
            <div class="ser-cover" :class="{ 'no-cover': !item.coverUrl }">
              <img v-if="item.coverUrl" :src="item.coverUrl" alt="" />
              <svg v-else class="ser-cover-ph" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 3 8l9 5 9-5-9-5z" /><path d="M3 12l9 5 9-5" /><path d="M3 16l9 5 9-5" /></svg>
              <span class="ser-badge" :class="item.status.key">{{ item.status.label }}</span>
              <span class="ser-cover-name">{{ item.name }}</span>
            </div>
            <div class="ser-card-body">
              <p class="ser-desc">{{ item.description }}</p>
              <div class="ser-meta">
                <span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5h16v13H4z" /><path d="M4 10h16" /><path d="M8 5.5v13M16 5.5v13" /></svg>{{ item.episodes }} 集</span>
                <span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 6h17v12h-17z" /><path d="M3.5 10h17" /><path d="M8 6v4M13 6v4M18 6v4" /></svg>{{ item.shots }} 镜</span>
                <span><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="9" r="3" /><path d="M4 19c0-2.8 2.2-5 5-5s5 2.2 5 5" /><path d="M16 8.2a2.6 2.6 0 1 1 0 4.6" /><path d="M17 19c0-2 .6-3.6-1-4.6" /></svg>{{ item.cast }} 角色</span>
              </div>
            </div>
          </button>
        </div>
      </div>
    </div>

    <main v-else class="ser-main">
      <section class="ser-banner" :class="{ 'no-cover': !selectedStats?.coverUrl }">
        <img v-if="selectedStats?.coverUrl" :src="selectedStats.coverUrl" alt="" />
        <div class="ser-banner-shade"></div>
        <span v-if="selectedStats" class="ser-badge" :class="selectedStats.status.key">{{ selectedStats.status.label }}</span>
        <div class="ser-banner-body">
          <h2>{{ selected.name }}</h2>
          <p v-if="selectedDescription">{{ selectedDescription }}</p>
          <div class="ser-banner-stats">
            <span><b>{{ selected.episodes.length }}</b> 集</span>
            <span><b>{{ selectedStats?.videoShots || 0 }}</b>/{{ selectedStats?.shots || 0 }} 镜有视频</span>
            <span><b>{{ selected.cast.length }}</b> 个跨集角色</span>
            <span><b>{{ selectedStats?.renders || 0 }}</b> 次渲染</span>
            <span class="ser-banner-progress"><i :style="{ width: (selectedStats?.pct || 0) + '%' }"></i></span>
          </div>
        </div>
      </section>

      <div class="ser-detail-grid">
        <section class="ser-panel">
          <header class="ser-panel-head">
            <div class="ser-panel-title"><b>剧集</b><span>{{ selected.episodes.length }} 集</span></div>
            <div class="ser-new-ep">
              <label class="ser-new-ep-field">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="7" cy="7" r="4.6" /><path d="M10.5 10.5L14 14" /></svg>
                <input ref="episodeInput" v-model="episodeName" type="text" maxlength="80" placeholder="这一集的名称" @keydown.enter="createEpisode" />
                <span class="kbd">Ctrl K</span>
              </label>
              <button class="ser-btn primary" :disabled="creatingEpisode" @click="createEpisode">{{ creatingEpisode ? '新建中…' : '＋ 新建一集' }}</button>
            </div>
          </header>
          <div v-if="!selected.episodes.length" class="ser-empty small">这个系列还没有集；用右上角的「新建一集」开始。</div>
          <div v-else class="ser-eps">
            <article
              v-for="(episode, episodeIndex) in selected.episodes"
              :key="episode.projectId"
              class="ser-ep"
              :class="{ current: episode.projectId === currentProjectId }"
            >
              <div class="ser-ep-cover" :class="{ 'no-cover': !episode.coverUrl }">
                <img v-if="episode.coverUrl" :src="episode.coverUrl" alt="" />
                <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 3 8l9 5 9-5-9-5z" /><path d="M3 12l9 5 9-5" /><path d="M3 16l9 5 9-5" /></svg>
                <span class="ser-ep-no">{{ episodeLabel(episode) }}</span>
              </div>
              <div class="ser-ep-main">
                <div class="ser-ep-title">
                  <b :title="episode.name">{{ episode.name }}</b>
                </div>
                <div class="ser-ep-bar"><i :style="{ width: (episode.shots ? Math.round(episode.videoShots / episode.shots * 100) : 0) + '%' }"></i></div>
                <small>{{ episode.videoShots }}/{{ episode.shots }} 镜有视频</small>
              </div>
              <div class="ser-ep-actions">
                <button class="ser-ep-move" :disabled="episodeIndex === 0" title="上移" aria-label="上移" @click.stop="moveEpisode(episode, 'up')">↑</button>
                <button class="ser-ep-move" :disabled="episodeIndex === selected.episodes.length - 1" title="下移" aria-label="下移" @click.stop="moveEpisode(episode, 'down')">↓</button>
                <button class="ser-ep-del" :class="{ pending: episodeRemove === episode.projectId }" :title="episodeRemove === episode.projectId ? `再点一次确认删除《${episode.name}》` : `删除《${episode.name}》项目`" :aria-label="episodeRemove === episode.projectId ? `再次点击删除《${episode.name}》项目` : `删除《${episode.name}》项目`" @click.stop="removeEpisode(episode)"><UiIcon name="delete" :size="15" /></button>
                <button class="ser-ep-open" :title="`打开《${episode.name}》`" :aria-label="`打开《${episode.name}》`" @click.stop="emit('open-project', episode.projectId)"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.2 10.8 10.8 5.2M6.8 5.2h4v4" /></svg></button>
              </div>
            </article>
          </div>
        </section>

        <aside class="ser-panel ser-cast-panel">
          <header class="ser-panel-head">
            <div class="ser-panel-title"><b>跨集角色</b><span>{{ selected.cast.length }} 个</span></div>
          </header>
          <div v-if="!selected.cast.length" class="ser-empty small">还没有角色；在系列内任意一集添加角色后，这里会自动汇总。</div>
          <div v-else class="ser-cast-list">
            <button v-for="role in selected.cast" :key="role.id" class="ser-cast-row" type="button" :title="`编辑「${role.name}」的系列设定`" @click="openCast(role)">
              <span class="ser-avatar">
                <img v-if="role.avatarUrl" :src="role.avatarUrl" alt="" />
                <template v-else>{{ role.name.slice(0, 1) }}</template>
              </span>
              <span class="ser-cast-name" :title="role.name">{{ role.name }}</span>
              <em :class="{ gap: role.episodes < selected.episodes.length }">{{ role.episodes }}/{{ selected.episodes.length }} 集</em>
            </button>
          </div>
        </aside>
      </div>
    </main>

    <UiDialog :open="bibleOpen" title="系列设定" content-class="ser-dialog" @update:open="value => { if (!value) bibleOpen = false }">
      <div class="ser-form">
        <label class="ser-form-row"><span>系列名</span><input v-model="bibleForm.name" type="text" maxlength="80" /></label>
        <label class="ser-form-row"><span>世界观</span><textarea v-model="bibleForm.worldview" rows="4" maxlength="4000" placeholder="长期设定、时代与地点、人物关系与规则" /></label>
        <div class="ser-form-caption">视觉基调</div>
        <label class="ser-form-row"><span>全剧影调</span><textarea v-model="bibleForm.visual" rows="3" maxlength="600" placeholder="如 冷调写实偏青灰，夜戏更暗更硬，日戏自然光通透；可按场景与时段变化，仅作背景铺垫" /></label>
      </div>
      <footer class="modal-foot">
        <div class="modal-foot-actions"><button class="btn primary" :disabled="savingBible" @click="saveBible">{{ savingBible ? '保存中…' : '保存' }}</button></div>
      </footer>
    </UiDialog>

    <UiDialog :open="castOpen" title="角色设定" content-class="ser-dialog ser-dialog-cast" @update:open="value => { if (!value) closeCast() }">
      <div v-if="editingCast" class="ser-form">
        <div class="ser-form-grid">
          <label class="ser-form-row"><span>角色名</span><input v-model="castForm.name" type="text" maxlength="80" /></label>
          <label class="ser-form-row"><span>分类</span><UiSelect v-model="castForm.kind" :options="CAST_KIND_OPTIONS" /></label>
        </div>
        <label class="ser-form-row"><span>设定</span><textarea v-model="castForm.description" rows="3" maxlength="2000" placeholder="身份、外观、性格与跨集不变的特征" /></label>
        <div class="ser-form-caption">音色</div>
        <label class="ser-form-row"><span>音色提示词</span><textarea v-model="castForm.prompt" rows="4" maxlength="1000" placeholder="写清性别、年龄、效果、口音等选声要求，再按六层组织成造声提示词；不用造声可留空" /></label>

        <div class="ser-cast-block">
          <div class="ser-cast-block-head">
            <span>参考图 {{ editingCast.refs.length }}</span>
            <button class="ser-btn sm" @click="addCastRefs">导入参考图</button>
          </div>
          <div v-if="editingCast.refs.length" class="ser-ref-grid">
            <div v-for="(ref, refIndex) in editingCast.refs" :key="ref.relPath" class="ser-ref">
              <button class="ser-ref-open" type="button" :title="`查看参考图 ${refIndex + 1}`" :aria-label="`查看参考图 ${refIndex + 1}`" @click="openRef(refIndex)">
                <img v-if="ref.url" :src="ref.url" alt="" />
              </button>
              <button class="ser-ref-del" title="移除这张参考图" aria-label="移除这张参考图" @click="removeCastRef(ref.relPath)">×</button>
            </div>
          </div>
        </div>

        <div class="ser-cast-block">
          <div class="ser-cast-block-head">
            <span>音色参考</span>
            <span class="ser-cast-block-actions">
              <button class="ser-btn sm" @click="setCastVoice">导入音色</button>
              <button v-if="editingCast.voiceOwned" class="ser-btn sm" @click="clearCastVoice">清除</button>
            </span>
          </div>
          <audio v-if="editingCast.voiceUrl" :src="editingCast.voiceUrl" controls preload="metadata" />
        </div>
      </div>
      <footer class="modal-foot">
        <button v-if="!editingCast?.id.startsWith('sc-auto-')" class="btn danger" @click="removeCast">{{ castRemovePending ? '确认删除' : '删除角色' }}</button>
        <div class="modal-foot-actions"><button class="btn primary" :disabled="savingCast" @click="saveCast">{{ savingCast ? '保存中…' : '保存' }}</button></div>
      </footer>
    </UiDialog>

    <UiDialog :open="!!refLightbox" title="参考图预览" content-class="lightbox-dialog" overlay-class="lightbox-mask" hide-header @update:open="value => { if (!value) refLightbox = null }">
      <div v-if="refCurrent && refLightbox" class="lb-stage">
        <button class="lb-arrow" :disabled="refLightbox.index === 0" title="上一张（←）" aria-label="上一张" @click="stepRef(-1)">‹</button>
        <figure class="lb-fig">
          <img class="lightbox-img" :src="refCurrent.url || ''" :alt="`${editingCast?.name || ''} 参考图 ${refLightbox.index + 1}`" />
          <figcaption class="lb-cap">
            <span>{{ editingCast?.name || '' }}</span>
            <span>{{ refLightbox.index + 1 }} / {{ refLightbox.items.length }}</span>
            <span class="lb-hint">← → 切换 · Esc 关闭</span>
          </figcaption>
        </figure>
        <button class="lb-arrow" :disabled="refLightbox.index >= refLightbox.items.length - 1" title="下一张（→）" aria-label="下一张" @click="stepRef(1)">›</button>
      </div>
      <button v-if="refCurrent" class="lb-close" title="关闭（Esc）" aria-label="关闭" @click="refLightbox = null">×</button>
    </UiDialog>
  </section>
</template>

<style scoped>
.ser{position:absolute;inset:0;z-index:45;display:flex;flex-direction:column;background:var(--paper);color:var(--ink);font-size:13px}
.ser-head{height:48px;min-height:48px;display:flex;align-items:center;gap:12px;padding:0 14px;box-shadow:inset 0 -1px 0 var(--line2);background:var(--panel);min-width:0}
.ser-head-title{display:flex;align-items:baseline;gap:8px;min-width:0}
.ser-head-title b{font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ser-head-title span{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ser-head-right{margin-left:auto;display:flex;align-items:center;gap:6px;flex:none}
.ser-back{height:26px;display:inline-flex;align-items:center;gap:2px;padding:0 6px 0 3px;border:0;border-radius:6px;background:transparent;color:var(--muted);font:inherit;font-size:12px;cursor:pointer;flex:none}
.ser-back:hover{background:var(--surface-2);color:var(--ink)}
.ser-back svg{width:10px;height:10px}
.ser-page{flex:1;min-height:0;display:flex;flex-direction:column}
.ser-hero{display:flex;align-items:center;gap:12px;padding:24px 28px 14px;flex:none}
.ser-hero-main{min-width:0;display:flex;align-items:baseline;gap:10px}
.ser-hero h1{font-size:20px;line-height:1.25;font-weight:600;letter-spacing:-.01em;white-space:nowrap;flex:none}
.ser-hero p{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ser-hero-actions{margin-left:auto;display:flex;align-items:center;gap:8px;flex:none}
.ser-btn.lg{height:30px;padding:0 12px;font-size:12px}
.ser-create-bar{display:flex;gap:8px;padding:0 28px 14px;flex:none}
.ser-create-bar input{width:min(360px,40vw);height:30px;padding:0 10px;border:1px solid var(--line-strong);border-radius:8px;background:var(--card);color:var(--ink);font:inherit;font-size:12px;outline:none}
.ser-create-bar input:focus{border-color:var(--accent)}
.ser-grid-wrap{flex:1;min-height:0;overflow:auto;padding:2px 28px 28px;scrollbar-width:none}
.ser-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px;max-width:1180px}
.ser-card{display:flex;flex-direction:column;padding:0;border:1px solid var(--line);border-radius:14px;background:var(--card);box-shadow:var(--shadow-card);color:var(--ink);font:inherit;text-align:left;cursor:pointer;overflow:hidden;transition:border-color .16s,background .16s,box-shadow .18s,transform .18s}
.ser-card:hover{border-color:var(--line-strong);background:var(--card);box-shadow:var(--shadow-2);transform:translateY(-2px)}
.ser-card.current{border-color:var(--accent-border)}
.ser-cover{position:relative;height:132px;background:var(--surface-2);overflow:hidden}
.ser-cover img{width:100%;height:100%;object-fit:cover;display:block;filter:saturate(.88)}
.ser-cover::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,transparent 35%,rgba(3,5,9,.55));pointer-events:none}
.ser-cover.no-cover::after{display:none}
.ser-cover.no-cover{background:var(--surface-2)}
.ser-cover-ph{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:46px;height:46px;padding:11px;border-radius:12px;background:var(--surface-2);box-sizing:border-box;fill:none;stroke:var(--muted);stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.ser-badge{position:absolute;right:10px;top:10px;z-index:1;height:20px;padding:0 6px;border-radius:5px;display:inline-flex;align-items:center;font-size:11px;font-weight:500;background:var(--surface-2);border:1px solid var(--line2);color:var(--sub);white-space:nowrap}
.ser-badge.wip{background:var(--success-soft);border-color:var(--success-border);color:var(--success)}
.ser-badge.warn{background:var(--danger-soft);border-color:var(--danger-border);color:var(--danger)}
.ser-badge.done{background:var(--accent-soft);border-color:var(--accent-border);color:var(--accent-deep)}
.ser-cover-name{position:absolute;left:14px;bottom:12px;right:14px;z-index:1;color:#fff;font-size:16px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ser-cover.no-cover .ser-cover-name{color:var(--ink);text-shadow:none}
.ser-card-body{padding:12px 14px 14px;display:flex;flex-direction:column;flex:1}
.ser-desc{margin:0;font-size:12px;line-height:1.55;color:var(--muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:38px}
.ser-meta{display:flex;align-items:center;gap:12px;font-size:11px;color:var(--sub);margin-top:10px}
.ser-meta span{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
.ser-meta svg{width:13px;height:13px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.ser-main{flex:1;min-width:0;min-height:0;overflow:auto;padding:18px 28px 28px;display:flex;flex-direction:column;gap:16px;scrollbar-width:none}
.ser-banner{position:relative;min-height:152px;border:1px solid var(--line2);border-radius:16px;box-shadow:var(--shadow-card);overflow:hidden;background:var(--card);display:flex;align-items:flex-end;flex:none}
.ser-banner img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;filter:saturate(.9)}
.ser-banner-shade{position:absolute;inset:0;background:linear-gradient(180deg,rgba(3,5,9,0) 18%,rgba(3,5,9,.64) 100%)}
.ser-banner.no-cover .ser-banner-shade{background:none}
.ser-banner-body{position:relative;z-index:1;width:100%;padding:18px 20px;color:#fff}
.ser-banner-body h2{font-size:20px;line-height:1.25;font-weight:600;letter-spacing:-.01em}
.ser-banner-body p{font-size:12px;line-height:1.5;color:rgba(255,255,255,.78);margin-top:3px;max-width:720px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ser-banner-stats{display:flex;align-items:center;gap:16px;margin-top:10px;font-size:11px;color:rgba(255,255,255,.72)}
.ser-banner-stats b{color:#fff;font-weight:600;font-variant-numeric:tabular-nums}
.ser-banner-progress{margin-left:auto;width:180px;height:4px;border-radius:2px;background:rgba(255,255,255,.24);overflow:hidden}
.ser-banner-progress i{display:block;height:100%;border-radius:2px;background:#fff}
.ser-banner.no-cover .ser-banner-body{color:var(--ink)}
.ser-banner.no-cover .ser-banner-body p{color:var(--muted)}
.ser-banner.no-cover .ser-banner-stats{color:var(--sub)}
.ser-banner.no-cover .ser-banner-stats b{color:var(--ink)}
.ser-banner.no-cover .ser-banner-progress{background:var(--line)}
.ser-banner.no-cover .ser-banner-progress i{background:var(--ink)}
.ser-detail-grid{display:flex;flex-direction:column;gap:16px;min-width:0}
.ser-panel{border:1px solid var(--line);border-radius:14px;background:var(--card);box-shadow:var(--shadow-card);overflow:hidden;min-width:0}
.ser-panel-head{display:flex;align-items:center;gap:10px;padding:9px 12px;background:transparent;box-shadow:inset 0 -1px 0 var(--line2)}
.ser-panel-title{display:flex;align-items:baseline;gap:8px;min-width:0}
.ser-panel-title b{font-size:12px;font-weight:600}
.ser-panel-title span{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ser-new-ep{display:flex;gap:6px;margin-left:auto;min-width:0}
.ser-new-ep-field{display:flex;align-items:center;gap:7px;width:min(260px,30vw);height:30px;padding:0 9px;border:1px solid var(--line-input);border-radius:8px;background:var(--card);color:var(--muted);transition:border-color .14s,background .14s,box-shadow .14s}
.ser-new-ep-field:hover{border-color:var(--line-input-hover)}
.ser-new-ep-field:focus-within{border-color:var(--accent);background:var(--card);box-shadow:0 0 0 2px var(--accent-soft)}
.ser-new-ep-field svg{width:14px;height:14px;flex:none}
.ser-new-ep-field input{flex:1;min-width:0;border:0;outline:0;background:transparent;color:var(--ink);font:inherit;font-size:12px}
.ser-new-ep-field input:focus,.ser-new-ep-field input:focus-visible{outline:0;border:0;box-shadow:none}
.ser-new-ep-field input::placeholder{color:var(--muted)}
.ser-new-ep-field .kbd{flex:none}
.ser-btn{height:30px;padding:0 11px;border:1px solid var(--line-strong);border-radius:8px;background:var(--card);color:var(--ink);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap;box-shadow:var(--shadow-1);transition:border-color .14s,background .14s,color .14s,box-shadow .14s}
.ser-btn:hover{border-color:var(--muted);color:var(--ink);background:var(--card);box-shadow:var(--shadow-card)}
.ser-btn:focus-visible{outline:none;border-color:var(--accent)}
.ser-btn.danger:focus-visible{border-color:var(--danger)}
.ser-btn.primary:focus-visible{border-color:var(--accent-deep)}
.ser-btn.primary{background:var(--accent);border-color:var(--accent);color:var(--primary-fg);font-weight:500}
.ser-btn.primary:hover{background:var(--primary-hover);border-color:var(--primary-hover);color:var(--primary-fg)}
.ser-btn.sm{height:24px;padding:0 8px;font-size:11px}
.ser-btn.danger{color:var(--danger);border-color:transparent;background:var(--danger-soft);box-shadow:none}
.ser-btn.danger:hover{border-color:transparent;background:var(--danger-soft);color:var(--danger);opacity:.86;box-shadow:none}
.ser-btn[disabled]{opacity:.45;cursor:not-allowed}
.ser-eps{display:flex;flex-direction:column}
.ser-ep{display:flex;align-items:center;gap:12px;padding:10px 12px}
.ser-ep+.ser-ep{box-shadow:inset 0 1px 0 var(--line2)}
.ser-ep.current{background:var(--surface-2);box-shadow:inset 3px 0 0 var(--ink),inset 0 1px 0 var(--line2)}
.ser-ep.current .ser-ep-title b{color:var(--ink)}
.ser-ep-cover{position:relative;flex:none;width:92px;aspect-ratio:16/9;border-radius:7px;overflow:hidden;background:var(--surface-2);display:grid;place-items:center}
.ser-ep-cover img{width:100%;height:100%;object-fit:cover;display:block}
.ser-ep-cover svg{width:20px;height:20px;fill:none;stroke:var(--line-strong);stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.ser-ep-no{position:absolute;left:6px;bottom:5px;height:16px;line-height:16px;padding:0 5px;border-radius:4px;font-size:11px;background:rgba(3,5,9,.62);color:#fff;white-space:nowrap}
.ser-ep-cover.no-cover .ser-ep-no{background:var(--surface-3);color:var(--sub)}
.ser-ep-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px}
.ser-ep-title{display:flex;align-items:center;gap:7px;min-width:0}
.ser-ep-title b{font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ser-ep-bar{height:3px;border-radius:2px;background:var(--surface-2);overflow:hidden}
.ser-ep-bar i{display:block;height:100%;border-radius:2px;background:var(--ink)}
.ser-ep-main small{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ser-ep-actions{display:flex;align-items:center;gap:6px;flex:none}
.ser-ep-move{width:22px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted);font:inherit;font-size:12px;cursor:pointer;opacity:0;transition:opacity .12s,background .12s,color .12s}
.ser-ep:hover .ser-ep-move:not([disabled]),.ser-ep:focus-within .ser-ep-move:not([disabled]){opacity:1}
.ser-ep:hover .ser-ep-move[disabled],.ser-ep:focus-within .ser-ep-move[disabled]{opacity:.25}
.ser-ep-move:hover:not([disabled]){background:var(--surface-2);color:var(--ink)}
.ser-ep-move[disabled]{cursor:default}
.ser-ep-del{width:28px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted);display:grid;place-items:center;cursor:pointer;transition:background .12s,color .12s}
.ser-ep-del:hover{background:var(--surface-2);color:var(--ink)}
.ser-ep-del.pending{background:var(--danger-soft);color:var(--danger)}
.ser-ep-del svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.ser-ep-open{width:28px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted);display:grid;place-items:center;cursor:pointer;transition:background .12s,color .12s}
.ser-ep-open:hover{background:var(--surface-2);color:var(--ink)}
.ser-ep-open svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.ser-cast-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:6px;padding:8px}
.ser-cast-row{display:flex;align-items:center;gap:8px;width:100%;padding:7px 9px;border:1px solid var(--line2);border-radius:10px;background:var(--card);color:inherit;font:inherit;font-size:11px;min-width:0;text-align:left;cursor:pointer;transition:border-color .12s,background .12s}
.ser-cast-row:hover{background:var(--surface-2);border-color:var(--line-strong)}
.ser-cast-row:focus-visible{outline:none;border-color:var(--accent);box-shadow:none}
.ser-cast-panel .ser-panel-head .ser-btn{margin-left:auto}
.ser-avatar{flex:none;width:24px;height:24px;border-radius:50%;display:grid;place-items:center;overflow:hidden;background:var(--accent-soft);color:var(--accent-deep);font-size:11px;font-weight:600}
.ser-avatar img{width:100%;height:100%;object-fit:cover;display:block}
.ser-cast-name{flex:1;min-width:0;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ser-cast-row em{flex:none;font-style:normal;font-size:11px;color:var(--sub);background:var(--surface-2);border:1px solid var(--line2);border-radius:9px;padding:1px 7px;font-variant-numeric:tabular-nums}
.ser-cast-row em.gap{color:var(--warning);border-color:var(--warning-border);background:var(--warning-soft);font-weight:600}
.ser-empty{padding:16px 8px;text-align:center;color:var(--muted);font-size:11px;line-height:1.7}
.ser-empty.small{padding:22px 12px}
.ser-empty.big{padding:60px 20px;font-size:12px}
@media (max-width:1100px){.ser-new-ep input{width:180px}}
:global(.ui-dialog.ser-dialog){width:min(600px,calc(100vw - 48px));padding:16px 18px 14px;border-radius:12px}
:global(.ui-dialog.ser-dialog .ui-dialog-title){margin-bottom:12px}
:global(.ui-dialog.ser-dialog-cast){width:min(640px,calc(100vw - 48px))}
.ser-form{display:flex;flex-direction:column;gap:10px;max-height:62vh;overflow:auto;padding-right:2px}
.ser-form-row{display:grid;grid-template-columns:78px minmax(0,1fr);align-items:start;gap:10px;font-size:12px;color:var(--muted)}
.ser-form-row>span{padding-top:7px;white-space:nowrap}
.ser-form-row .ui-select-trigger{font-size:12.5px}
.ser-form-row input,.ser-form-row textarea{width:100%;border:1px solid var(--line-input);border-radius:8px;background:var(--card);color:var(--ink);font:inherit;font-size:12.5px;padding:7px 10px;outline:none;resize:vertical;line-height:1.6;transition:border-color .14s,background .14s,box-shadow .14s}
.ser-form-row input:hover,.ser-form-row textarea:hover{border-color:var(--line-input-hover)}
.ser-form-row input:focus,.ser-form-row input:focus-visible,.ser-form-row textarea:focus,.ser-form-row textarea:focus-visible{border-color:var(--accent);background:var(--card);box-shadow:0 0 0 2px var(--accent-soft);outline:none}
.ser-form-row .ui-select-trigger{width:100%;min-width:0;height:32px}
:global(.ui-dialog.ser-dialog .ui-select-trigger:focus-visible){border-color:var(--accent);box-shadow:none;outline:none}
.ser-form-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px 14px}
.ser-form-caption{font-size:11.5px;font-weight:600;color:var(--sub);margin-top:4px}
.ser-cast-block{border:1px solid var(--line2);border-radius:8px;padding:9px 10px;display:flex;flex-direction:column;gap:8px}
.ser-cast-block-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--ink)}
.ser-cast-block-actions{display:flex;gap:6px}
.ser-ref-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(64px,1fr));gap:6px}
.ser-ref{position:relative;margin:0;aspect-ratio:3/4;border-radius:6px;overflow:hidden;background:var(--surface-2)}
.ser-ref-open{display:block;width:100%;height:100%;padding:0;border:0;background:transparent;cursor:zoom-in}
.ser-ref-open:focus-visible{outline:1px solid var(--accent);outline-offset:-1px}
.ser-ref img{width:100%;height:100%;object-fit:cover;display:block;pointer-events:none}
.ser-ref-del{position:absolute;right:2px;top:2px;width:18px;height:18px;border:0;border-radius:50%;background:rgba(3,5,9,.62);color:#fff;font-size:12px;line-height:1;cursor:pointer;display:grid;place-items:center;padding:0}
.ser-cast-block audio{width:100%;height:30px}
</style>
