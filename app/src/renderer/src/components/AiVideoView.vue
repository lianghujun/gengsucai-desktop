<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { api } from '../ipc'
import { notify, state } from '../store'
import UiDialog from '../ui/UiDialog.vue'
import UiSelect from '../ui/UiSelect.vue'
import {
  aiState, aiAssetDisplayName, loadAiProjects, loadAiSources, createAiProject, openAiProject, closeAiProject,
  updateAiProject
} from '../aiStore'
import { AI_PROJECT_TYPES } from '../../../shared/ai'
import type { AiProjectType, AiSeriesSummary, AiSourceAsset } from '../../../shared/ai'
import AiOutlineWorkspace from './AiOutlineWorkspace.vue'
import AiSeriesWorkspace from './AiSeriesWorkspace.vue'

const PROJECT_TYPE_OPTIONS = AI_PROJECT_TYPES.map(item => ({ value: item.key, label: item.name }))
type AiPane = 'production' | 'assembly' | 'series'
const props = defineProps<{ paneRequest?: { pane: AiPane; token: number } }>()
const emit = defineEmits<{ (e: 'pane', pane: AiPane): void; (e: 'request-pane', pane: AiPane): void }>()
const newOpen = ref(false)
const sourceMode = ref<'create' | 'add'>('create')
const sourceQuery = ref('')
const newName = ref('')
const newProjectType = ref<AiProjectType>('short-drama')
const newSelected = ref<string[]>([])
const creating = ref(false)
const importingSources = ref(false)
const seriesRaw = ref<AiSeriesSummary[]>([])
const seriesOptions = computed(() => seriesRaw.value.map(item => ({ value: item.id, label: item.name })))
const newSeriesId = ref<number | null>(null)
const seriesNewOpen = ref(false)
const seriesNewName = ref('')
const creatingSeries = ref(false)
let hintTimer: number | undefined

const bundle = computed(() => aiState.bundle)
const project = computed(() => bundle.value?.project || null)
const paneIsSeries = computed(() => props.paneRequest?.pane === 'series')
const existingShas = computed(() => new Set((bundle.value?.assets || []).map(asset => asset.sha256).filter(Boolean)))
const sourceOptions = computed(() => {
  const keyword = sourceQuery.value.trim().toLowerCase()
  return aiState.sources.filter(source => {
    if (sourceMode.value === 'add' && source.sha256 && existingShas.value.has(source.sha256)) return false
    if (!keyword) return true
    return [aiAssetDisplayName(source), source.name, source.title, source.resolution, kindLabel(source.kind)].some(value => String(value || '').toLowerCase().includes(keyword))
  })
})

async function openProjectCardById(id: number): Promise<void> {
  try {
    await openAiProject(id)
    void loadAiProjects()
  } catch (error: any) {
    notify({ title: '项目打开失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

async function openLatestWorkbench(): Promise<void> {
  if (aiState.bundle?.project?.id || !aiState.projects.length) return
  const latest = [...aiState.projects].sort((a: any, b: any) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0]
  await openProjectCardById(latest.id)
}

let workbenchSeq = 0
async function loadWorkbench(): Promise<void> {
  if (!state.ready) return
  const seq = ++workbenchSeq
  try {
    await loadAiProjects()
    if (seq !== workbenchSeq) return
    await loadAiSources()
    if (seq !== workbenchSeq) return
    await openLatestWorkbench()
  } catch (error: any) {
    notify({ title: '项目读取失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

onMounted(() => { void loadWorkbench() })
watch(() => state.ready, ready => { if (ready) void loadWorkbench() })
watch(() => state.library?.path, () => { void loadWorkbench() })
watch(() => state.aiRefresh, () => { void loadWorkbench() })

function backProjects(): void {
  closeAiProject()
}

function kindLabel(kind: string): string {
  return kind === 'image' ? '图片' : kind === 'text' ? '文字' : String(kind || '素材')
}

async function loadSeriesForCreate(): Promise<void> {
  try {
    seriesRaw.value = await api.seriesList()
  } catch {
    seriesRaw.value = []
  }
  const currentPid = project.value?.id
  const currentSeries = currentPid ? seriesRaw.value.find(item => item.episodes.some(episode => episode.projectId === currentPid)) : null
  if (!newSeriesId.value || !seriesRaw.value.some(item => item.id === newSeriesId.value)) {
    newSeriesId.value = currentSeries?.id ?? (seriesRaw.value.length === 1 ? seriesRaw.value[0].id : null)
  }
  if (!seriesRaw.value.length) seriesNewOpen.value = true
}

function nextEpisodeNoForSeries(seriesId: number): number {
  const target = seriesRaw.value.find(item => item.id === seriesId)
  return Math.max(0, ...(target?.episodes.map(item => item.episodeNo || 0) || [0])) + 1
}

async function createSeriesInline(): Promise<void> {
  const name = seriesNewName.value.trim()
  if (!name || creatingSeries.value) return
  creatingSeries.value = true
  try {
    const created = await api.seriesCreate(name)
    seriesNewName.value = ''
    seriesNewOpen.value = false
    await loadSeriesForCreate()
    newSeriesId.value = created.id
  } catch (error: any) {
    notify({ title: '新建系列失败', message: error?.message || '未知错误', kind: 'error' })
  } finally {
    creatingSeries.value = false
  }
}

async function openSources(mode: 'create' | 'add' = 'create'): Promise<void> {
  sourceMode.value = mode
  sourceQuery.value = ''
  newSelected.value = []
  if (mode === 'create') {
    newName.value = ''
    newProjectType.value = 'short-drama'
    seriesNewOpen.value = false
    seriesNewName.value = ''
    newSeriesId.value = null
    void loadSeriesForCreate()
  }
  newOpen.value = true
  try {
    await loadAiSources()
  } catch (error: any) {
    notify({ title: '素材读取失败', message: error?.message || '未知错误', kind: 'error' })
  }
}

function toggleSource(source: AiSourceAsset): void {
  const key = `${source.origin || 'workbench'}:${source.id}`
  const index = newSelected.value.indexOf(key)
  if (index >= 0) newSelected.value.splice(index, 1)
  else newSelected.value.push(key)
}

async function importSources(): Promise<void> {
  importingSources.value = true
  try {
    const result = await api.aiImportLocal()
    await loadAiSources()
    if (result.imported || result.duplicated) {
      notify({ title: '本地导入完成', message: `新增 ${result.imported} 个，重复 ${result.duplicated} 个。`, kind: 'success' })
    }
    if (result.failed.length) notify({ title: '部分文件导入失败', message: result.failed.map(item => item.reason).join('；'), kind: 'error' })
  } catch (error: any) {
    notify({ title: '本地导入失败', message: error?.message || '未知错误', kind: 'error' })
  } finally {
    importingSources.value = false
  }
}

async function confirmCreate(): Promise<void> {
  if (creating.value) return
  creating.value = true
  try {
    const picked = newSelected.value.map(key => {
      const [origin, id] = key.split(':')
      return { origin: origin as 'material' | 'workbench', id: Number(id) }
    })
    if (sourceMode.value === 'add') {
      const imported = await api.aiAddAssets(project.value!.id, picked.map(item => item.id), picked.map(item => item.origin))
      aiState.bundle = imported
      notify({ title: '素材已加入项目', message: `新增 ${picked.length} 个源素材。`, kind: 'success' })
    } else {
      if (!newSeriesId.value) throw new Error('项目必须归属系列，请先选择或新建系列')
      const created = await createAiProject({
        name: newName.value.trim() || null,
        projectType: newProjectType.value,
        assetIds: picked.map(item => item.id),
        assetOrigins: picked.map(item => item.origin),
        seriesId: newSeriesId.value,
        episodeNo: nextEpisodeNoForSeries(newSeriesId.value)
      })
      await openProjectCardById(created.project.id)
    }
    newOpen.value = false
  } catch (error: any) {
    notify({ title: sourceMode.value === 'add' ? '加入失败' : '创建失败', message: error?.message || '未知错误', kind: 'error' })
  } finally {
    creating.value = false
  }
}

async function openFromSeries(id: number): Promise<void> {
  await openProjectCardById(id)
  if (project.value) emit('request-pane', 'production')
}

</script>

<template>
  <template v-if="!project">
    <AiSeriesWorkspace
      v-if="paneIsSeries"
      :project="null"
      @close="emit('request-pane', 'production')"
      @close-project="backProjects"
      @open-project="openFromSeries"
    />
    <div v-else class="ai-page ai-projects">
      <div class="ai-empty-list">
        <template v-if="aiState.projects.length">
          <b>没有打开的制片</b>
          <span>制片页只显示当前正在工作的项目。到「系列化」的剧集列表打开一集，或新建项目。</span>
          <div class="ai-empty-actions">
            <button class="btn primary" @click="emit('request-pane', 'series')">打开系列化</button>
            <button class="btn" @click="openSources()"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>新建项目</button>
          </div>
        </template>
        <template v-else>
          <b>还没有项目</b>
          <span>新建项目不依赖素材库；可以先建空项目，再从本地图片或 AI 生成补充素材。</span>
          <button class="btn primary" @click="openSources()"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>新建项目</button>
        </template>
      </div>
    </div>
  </template>

  <AiOutlineWorkspace v-else :project-id="project.id" :projects="aiState.projects" :pane-request="props.paneRequest" @back="backProjects" @select:project="openProjectCardById" @select:new="openSources()" @pane="emit('pane', $event)" />

<UiDialog :open="!!newOpen" title="新建项目" content-class="ai-modal" hide-header @update:open="v => { if (!v) newOpen = false }">
      <header class="ai-modal-head"><div><h3>{{ sourceMode === 'add' ? '添加素材' : '新建项目' }}</h3><p>{{ sourceMode === 'add' ? '把素材库里尚未加入的图片或剧本补进当前项目。' : '选择素材库里的图片或剧本，也可以先建空项目。' }}</p></div><button class="ai-x" @click="newOpen = false">✕</button></header>
      <div class="ai-modal-body">
        <template v-if="sourceMode === 'create'">
          <div class="ai-field"><label>项目名称</label><input v-model="newName" class="ui-field" placeholder="留空则按首个素材生成" /></div>
          <div class="ai-field"><label>项目类型</label><UiSelect :model-value="newProjectType" :options="PROJECT_TYPE_OPTIONS" @update:model-value="value => newProjectType = String(value) as AiProjectType" /></div>
          <div class="ai-field">
            <label>所属系列</label>
            <UiSelect v-if="seriesOptions.length" :model-value="newSeriesId" :options="seriesOptions" @update:model-value="value => newSeriesId = Number(value)" />
            <div v-if="seriesNewOpen || !seriesOptions.length" class="ai-series-new">
              <input v-model="seriesNewName" class="ui-field" placeholder="系列名，例如「夜行档案」" @keydown.enter.prevent="createSeriesInline" />
              <button class="btn" :disabled="!seriesNewName.trim() || creatingSeries" @click="createSeriesInline">{{ creatingSeries ? '创建中…' : '新建系列' }}</button>
              <button v-if="seriesOptions.length" class="btn" @click="seriesNewOpen = false; seriesNewName = ''">取消</button>
            </div>
            <button v-else class="ai-series-add" @click="seriesNewOpen = true">＋ 新建系列</button>
          </div>
        </template>
        <div class="ai-source-head"><b>来源素材</b><span>已选 {{ newSelected.length }} 个</span></div>
        <label class="ai-source-search ui-shell"><span>⌕</span><input v-model="sourceQuery" placeholder="搜素材名称、分辨率或类型" /></label>
        <div class="ai-source-list">
          <button v-for="source in sourceOptions" :key="`${source.origin}:${source.id}`" class="ai-source-row" :class="{ on: newSelected.includes(`${source.origin}:${source.id}`) }" @click="toggleSource(source)">
            <span class="ai-check-box" :class="{ on: newSelected.includes(`${source.origin}:${source.id}`) }">{{ newSelected.includes(`${source.origin}:${source.id}`) ? '✓' : '' }}</span>
            <img v-if="source.thumbUrl" :src="source.thumbUrl" alt="" />
            <span v-else class="ai-source-fallback">{{ kindLabel(source.kind).slice(0, 1) }}</span>
            <span class="ai-source-main"><b>{{ aiAssetDisplayName(source) }}</b><span>{{ kindLabel(source.kind) }} · {{ source.resolution || (source.width ? source.width + '×' + source.height : '尺寸未知') }}</span></span>
          </button>
          <div v-if="aiState.loadingSources" class="ai-source-empty">读取素材中…</div>
          <div v-else-if="!sourceOptions.length" class="ai-source-empty">{{ aiState.sources.length ? (sourceMode === 'add' ? '没有可补充的素材' : '没有匹配的素材') : '素材库还没有图片或剧本' }}</div>
        </div>
      </div>
      <footer class="modal-foot"><button class="btn" :disabled="importingSources" @click="importSources">{{ importingSources ? '导入中…' : '从本地导入' }}</button><span class="modal-foot-note">选中的素材会复制进项目，不与素材库建立关联。</span><div class="modal-foot-actions"><button class="btn primary" :disabled="creating || (sourceMode === 'add' ? !newSelected.length : !newSeriesId)" @click="confirmCreate">{{ creating ? (sourceMode === 'add' ? '添加中…' : '创建中…') : (sourceMode === 'add' ? '加入项目' : '创建项目') }}</button></div></footer>
  </UiDialog>

</template>

<style scoped>
.ai-page{min-height:0;height:100%;background:var(--paper);--ok:var(--success);--ok-soft:var(--success-soft);--ok-line:var(--success-border);--warn:var(--warning);--warn-soft:var(--warning-soft);--warn-line:var(--warning-border);--bad:var(--danger);--bad-soft:var(--danger-soft);--bad-line:var(--danger-border);display:flex;flex-direction:column}
.ai-projects{overflow:auto;scrollbar-width:none}
.ai-page-head{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:10px;height:40px;min-height:40px;padding:0 18px;background:var(--panel);border-bottom:1px solid var(--line)}
.ai-page-head h2{font-size:13px;line-height:1.2;margin:0;font-weight:600}
.ai-page-head .search{grid-column:2;width:clamp(180px,36vw,420px);margin:0;flex:none}
.ai-head-actions{justify-self:end;display:flex;align-items:center;gap:8px}
.ai-new-project{width:30px;height:30px;padding:0;display:grid;place-items:center}
.ai-new-project svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round}
.ai-project-list{margin:18px 28px 28px;border:1px solid var(--line);background:var(--card)}
.ai-project-list-head,.ai-project-row{display:grid;grid-template-columns:minmax(220px,1fr) 90px 80px 180px 120px 40px;align-items:center;gap:12px;padding:8px 14px}
.ai-project-list-head{font-size:11px;color:var(--muted);letter-spacing:0;border-bottom:1px solid var(--line);background:var(--paper)}
.ai-project-row{border-bottom:1px solid var(--line2);cursor:pointer;font-size:12px}
.ai-project-row:last-child{border-bottom:0}
.ai-project-row:hover{background:var(--surface-2)}
.ai-project-name{min-width:0;display:flex;flex-direction:column;gap:1px}
.ai-project-name b{font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ai-project-name span{font-size:11px;color:var(--muted)}
.ai-mono{font-family:Consolas,monospace;font-size:11px;color:var(--sub)}
.ai-badge{display:inline-flex;align-items:center;font-size:11px;line-height:17px;padding:0 5px;border:1px solid var(--line);border-radius:6px;background:var(--surface-2);color:var(--sub);white-space:nowrap}
.ai-badge.ok{color:var(--ok);border-color:var(--ok-line);background:var(--ok-soft)}
.ai-badge.warn{color:var(--warn);border-color:var(--warn-line);background:var(--warn-soft)}
.ai-row-actions{text-align:right}
.ai-row-del{width:26px;height:26px;border:0;background:transparent;border-radius:6px;color:var(--muted);display:inline-grid;place-items:center;cursor:pointer;padding:0}
.ai-row-del svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.ai-row-del:hover{background:var(--danger-soft);color:var(--danger)}
.ai-empty-list{margin:64px auto;border:0;background:transparent;padding:0;display:flex;flex-direction:column;align-items:center;gap:8px;color:var(--muted);font-size:12px}
.ai-empty-list b{font-size:14px;color:var(--ink)}
.ai-empty-actions{display:flex;align-items:center;gap:8px;margin-top:4px}
.ai-empty-list .btn{margin-top:6px}
.ai-empty-full{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:var(--muted);font-size:12px}
.ai-empty-title{font-size:20px;font-weight:600;color:var(--ink)}

.ai-asset-empty{padding:9px 12px 11px;font-size:11px;color:var(--muted)}

.ai-mini{height:26px;margin-top:auto;border:1px solid var(--line);background:var(--card);color:var(--sub);font-size:11px;cursor:pointer;border-radius:6px}
.ai-mini:hover{border-color:var(--accent);color:var(--accent-deep)}
.ai-mini[disabled]{color:var(--muted);background:var(--surface-2);cursor:not-allowed}
.ai-spec-row{display:flex;align-items:center;gap:8px;padding:4px 0;font-size:11px;color:var(--sub)}
.ai-spec-row>span{width:42px;flex:none;color:var(--muted)}
.ai-settings-body{padding:0 15px 12px;overflow:auto;min-height:0;scrollbar-width:none}
.ai-settings-body .ai-side-sec{padding:10px 0}
.ai-settings-body .ai-side-foot{padding:10px 0}
.ai-side-sec{padding:10px 12px;border-bottom:1px solid var(--line);flex:none}
.ai-side-head{display:flex;align-items:center;gap:7px;margin-bottom:7px;min-width:0}
.ai-side-head b{font-size:12px;font-weight:600;white-space:nowrap}
.ai-side-head span{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ai-model-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.ai-model-btn{border:1px solid var(--line);background:var(--card);padding:8px 9px;text-align:left;cursor:pointer;border-radius:6px;display:flex;flex-direction:column;gap:2px;min-width:0;box-shadow:var(--shadow-1)}
.ai-model-btn:hover{border-color:var(--line)}
.ai-model-btn b{font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ai-model-btn span{font-size:11px;color:var(--muted);line-height:1.45}
.ai-model-btn.on{background:var(--accent-soft);border-color:var(--accent-border)}
.ai-model-btn.on b{color:var(--accent-deep)}
.ai-role-list{display:flex;flex-direction:column;gap:3px}
.ai-role-row{display:flex;align-items:center;gap:6px;padding:4px 0;border-bottom:1px dashed var(--line2);min-width:0}
.ai-role-row:last-child{border-bottom:0}
.ai-role-row img,.ai-role-fallback{width:28px;height:30px;object-fit:cover;border:1px solid var(--line);background:var(--line2);flex:none;display:grid;place-items:center;font-size:11px;color:var(--muted)}
.ai-role-row>div{display:flex;flex-direction:column;min-width:0;gap:1px;flex:1}
.ai-role-row b{font-size:11px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ai-role-row span{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ai-role-row .ai-mini{margin-left:auto;height:26px;padding:0 7px;font-size:11px}
.ai-role-body{padding:12px 15px;overflow:auto;min-height:0}
.ai-role-current{display:flex;flex-direction:column;gap:3px;padding-bottom:9px;border-bottom:1px solid var(--line2)}
.ai-role-current b{font-size:13px}
.ai-role-current span{font-size:11px;color:var(--muted);line-height:1.5}
.ai-role-pick{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:8px;max-height:330px;overflow:auto;scrollbar-width:none}
.ai-role-option{display:flex;align-items:center;gap:7px;border:1px solid var(--line);background:var(--card);padding:6px;text-align:left;cursor:pointer;min-width:0;border-radius:6px}
.ai-role-option:hover{border-color:var(--line)}
.ai-role-option.on{border-color:var(--accent);background:var(--accent-soft)}
.ai-role-option img{width:40px;height:52px;object-fit:cover;border:1px solid var(--line);background:var(--line2);flex:none}
.ai-role-option .ai-role-fallback{width:40px;height:52px}
.ai-role-main{display:flex;flex-direction:column;min-width:0;gap:1px}
.ai-role-main b{font-size:11px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ai-role-main span{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ai-kv{display:flex;align-items:center;gap:8px;padding:4px 0;font-size:11px;color:var(--muted)}
.ai-kv b{margin-left:auto;font:11px Consolas,monospace;color:var(--ink)}
.ai-skill-btn{width:100%;height:30px;margin-top:8px;border:1px solid var(--line);background:var(--card);color:var(--sub);font-size:11px;border-radius:6px;cursor:pointer}
.ai-skill-btn:hover{border-color:var(--accent);color:var(--accent-deep)}
.ai-skill-btn[disabled]{background:var(--surface-2);color:var(--muted);border-color:var(--line);cursor:not-allowed}
.ai-side-foot{border-top:1px solid var(--line);padding:8px 12px;display:flex;flex-direction:column;gap:6px;font-size:11px;color:var(--muted);flex:none}
.ai-export-opts{display:flex;align-items:center;gap:9px;min-width:0}
.ai-export-opts label{display:flex;align-items:center;gap:4px;font-size:11px;color:var(--sub);cursor:pointer;white-space:nowrap}
.ai-export-opts input{accent-color:var(--ink);margin:0}
.ai-export-opts span{margin-left:auto;font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ai-export-row{display:flex;align-items:center;gap:6px;min-height:30px}
.ai-export-row>span{font-size:11px;color:var(--muted);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ai-export{margin-left:auto;white-space:nowrap}
.ai-modal{width:720px;background:var(--card);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow-2);display:flex;flex-direction:column;overflow:hidden;max-height:calc(100vh - 80px)}
.ai-modal-head{display:flex;align-items:flex-start;gap:10px;padding:14px 16px;border-bottom:1px solid var(--line);flex:none}
.ai-modal-head h3{font-size:15px;font-weight:600;letter-spacing:0}
.ai-modal-head p{font-size:12px;color:var(--muted);margin-top:3px}
.ai-x{margin-left:auto;border:0;background:transparent;color:var(--muted);font-size:12px;cursor:pointer;padding:2px}
.ai-modal-body{padding:14px 16px;overflow-y:auto;overflow-x:hidden;min-height:0}
.ai-field{display:grid;grid-template-columns:76px minmax(0,1fr);align-items:center;gap:8px;margin-bottom:8px}
.ai-field label{font-size:12px;color:var(--muted)}
.ai-source-head{display:flex;align-items:center;gap:7px;margin:10px 0 6px;font-size:11px}
.ai-source-head b{font-size:11px}
.ai-source-head span{margin-left:auto;color:var(--muted);font-size:11px}
.ai-source-search{height:26px;border:1px solid var(--line);background:var(--card);display:flex;align-items:center;gap:5px;padding:0 7px;margin-bottom:5px;color:var(--muted)}
.ai-source-search input{border:0;outline:0;background:transparent;color:var(--ink);font:11px "Segoe UI","Microsoft YaHei",sans-serif;flex:1;min-width:0}
.ai-source-list{border-top:1px solid var(--line)}
.ai-source-row{display:flex;align-items:center;gap:8px;width:100%;padding:7px 6px;border:0;border-bottom:1px dashed var(--line2);background:transparent;text-align:left;cursor:pointer;min-width:0}
.ai-source-row:hover{background:var(--surface-2)}
.ai-source-row.on{background:var(--accent-soft)}
.ai-check-box{width:16px;height:16px;border:1px solid var(--line-strong);border-radius:6px;background:var(--card);display:grid;place-items:center;font-size:11px;color:transparent;flex:none}
.ai-source-row.on .ai-check-box{background:var(--accent);border-color:var(--accent);color:var(--primary-fg)}
.ai-source-row img,.ai-source-fallback{width:46px;height:30px;object-fit:cover;border:1px solid var(--line);border-radius:6px;background:var(--line2);flex:none;display:grid;place-items:center;font-size:11px;color:var(--muted)}
.ai-source-main{display:flex;flex-direction:column;min-width:0;gap:1px;flex:1}
.ai-source-main b{font-size:13px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ai-source-main span{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ai-source-empty{padding:18px 8px;text-align:center;font-size:11px;color:var(--muted)}
.ai-frame-grid{padding:12px;display:grid;grid-template-columns:repeat(3,1fr);gap:8px;overflow:auto;max-height:440px;align-content:start}
.ai-frame-option{border:1px solid var(--line);background:var(--card);padding:0;text-align:left;cursor:pointer;border-radius:0;min-width:0}
.ai-frame-option:hover{border-color:var(--line)}
.ai-frame-option.on{border-color:var(--ink)}
.ai-frame-option img{width:100%;height:132px;object-fit:cover;display:block;background:var(--line2)}
.ai-frame-option span{padding:4px 6px;display:flex;flex-direction:column;gap:1px}
.ai-frame-option b{font-size:11px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ai-frame-option small{font-size:11px;color:var(--muted)}
</style>