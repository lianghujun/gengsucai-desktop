<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { cancelGeneration, notify, state } from '../store'
import LockToggle from './LockToggle.vue'
import UserFooter from './UserFooter.vue'
import type { IndividualEntityType, IndividualInput, IndividualRecord, IndividualRef, IndividualViewKind } from '../../../shared/types'

const viewKinds: IndividualViewKind[] = ['head', 'front', 'back', 'side']
const kindLabel: Record<IndividualViewKind, string> = { head: '头部', front: '正面', back: '背面', side: '侧面' }
const typeLabel: Record<IndividualEntityType, string> = { person: '人物', animal: '动物', virtual: '虚拟角色', mascot: '吉祥物', other: '其他' }
const statusLabel = { missing: '待补视图', draft: '待确认', locked: '已锁定' }

const list = ref<IndividualRecord[]>([])
const storageInfo = ref<{ name: string; path: string } | null>(null)
const detail = ref<IndividualRecord | null>(null)
const selectedId = ref<number | null>(null)
const q = computed({ get: () => state.individualKeyword, set: (v: string) => { state.individualKeyword = v } })
const typeFilter = ref<'all' | IndividualEntityType>('all')
const loading = ref(false)
const busy = ref(false)
const analyzing = ref(false)
const analyzingId = ref<number | null>(null)
const dragActive = ref(false)
const genOpen = ref(false)
const genLoading = ref(false)
const pendingGenerationIds = ref<number[]>([])
const genInfo = ref<any>(null)
const genSlots = ref<IndividualViewKind[]>([])
const genExtraPrompt = ref('')
const genSeed = ref<number | null>(null)
const genWidth = ref(832)
const genHeight = ref(1472)
const ownGenerationTask = computed(() => {
  const id = detail.value?.id
  if (id == null) return null
  return (state.tasks as any[]).find(task => task.kind === 'generation' && task.individualId === id && (task.status === 'queued' || task.status === 'running')) || null
})
const ownGenerationQueued = computed(() => ownGenerationTask.value?.status === 'queued')
const generationActive = computed(() => {
  const id = detail.value?.id
  if (id == null) return false
  if (pendingGenerationIds.value.includes(id) || ownGenerationTask.value) return true
  const progress = state.generationProgress
  return !!progress && progress.individualId === id && progress.tip !== '生成完成'
})
const currentDialogRunning = computed(() => detail.value != null && pendingGenerationIds.value.includes(detail.value.id))
const currentAnalyzing = computed(() => analyzing.value && detail.value != null && analyzingId.value === detail.value.id)
type IndLightboxItem = { key: string; url: string; label: string }
const indLightbox = ref<{ items: IndLightboxItem[]; index: number } | null>(null)
const indCurrent = computed(() => indLightbox.value ? indLightbox.value.items[indLightbox.value.index] || null : null)
const showForm = ref(false)
const deleteOpen = ref(false)
const refDelete = ref<IndividualRef | null>(null)
const importChoice = ref<string[] | null>(null)
const editId = ref<number | null>(null)
const editingName = ref(false)
const nameDraft = ref('')
const nameSaving = ref(false)
const nameInput = ref<HTMLInputElement | null>(null)
const form = ref<IndividualInput>({ name: '', alias: '', entityType: 'person', description: '', traits: [], rights: '' })

const filtered = computed(() => list.value.filter(p => {
  if (typeFilter.value !== 'all' && p.entityType !== typeFilter.value) return false
  const s = q.value.trim()
  return !s || [p.name, p.alias, p.description].some(v => (v || '').includes(s))
}))
const traitRows = computed(() => detail.value?.traits || [])
const refRows = computed(() => detail.value?.refs || [])

function setDetail(record: IndividualRecord | null): void {
  if (!record) return
  detail.value = record
  selectedId.value = record.id
  const i = list.value.findIndex(p => p.id === record.id)
  if (i >= 0) list.value[i] = record
  else list.value.unshift(record)
}

async function applyRecord(record: IndividualRecord | null, id: number): Promise<void> {
  if (!record) return
  if (detail.value?.id === id) setDetail(record)
  else await load(false)
}

async function load(selectFirst = false): Promise<void> {
  loading.value = true
  try {
    list.value = await window.api.individualsList()
    const current = detail.value?.id
    if (current != null && list.value.some(p => p.id === current)) {
      detail.value = await window.api.individualGet(current)
    } else if (selectFirst && list.value.length) {
      detail.value = list.value[0]
      selectedId.value = detail.value!.id
    } else {
      detail.value = null
      selectedId.value = null
    }
  } catch (e: any) {
    notify({ title: '个体库读取失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    loading.value = false
  }
}
async function selectPerson(p: IndividualRecord): Promise<void> {
  detail.value = p
  selectedId.value = p.id
}
function openEdit(): void {
  const p = detail.value
  if (!p) return
  editId.value = p.id
  form.value = { name: p.name, alias: p.alias, entityType: p.entityType, description: p.description, traits: p.traits.map(t => ({ ...t })), rights: p.rights || '' }
  showForm.value = true
}
function addTrait(): void { form.value.traits.push({ key: '', value: '' }) }
function removeTrait(i: number): void { form.value.traits.splice(i, 1) }
async function saveForm(): Promise<void> {
  if (!form.value.name.trim() || editId.value == null) return
  const targetId = editId.value
  busy.value = true
  try {
    const input: IndividualInput = { ...form.value, name: form.value.name.trim(), alias: form.value.alias.trim(), description: form.value.description.trim(), rights: (form.value.rights || '').trim(), traits: form.value.traits.filter(t => t.key.trim()).map(t => ({ key: t.key.trim(), value: t.value.trim() })) }
    const rec = await window.api.individualUpdate(targetId, input)
    if (rec) { await applyRecord(rec, targetId); showForm.value = false; notify({ title: '个体已更新', message: rec.name, kind: 'success' }) }
  } catch (e: any) {
    notify({ title: '保存失败', message: e?.message || '未知错误', kind: 'error' })
  } finally { busy.value = false }
}

function askDelete(): void {
  if (!detail.value || busy.value || currentAnalyzing.value || generationActive.value) return
  deleteOpen.value = true
}
async function confirmDeleteIndividual(): Promise<void> {
  const person = detail.value
  if (!person) return
  busy.value = true
  try {
    await window.api.individualDelete(person.id)
    deleteOpen.value = false
    list.value = list.value.filter(item => item.id !== person.id)
    if (detail.value?.id === person.id) {
      detail.value = null
      selectedId.value = null
      await load(true)
    } else {
      await load(false)
    }
    notify({ title: '个体已删除', message: person.name, kind: 'success' })
  } catch (e: any) {
    notify({ title: '删除个体失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    busy.value = false
  }
}

async function deleteView(kind: IndividualViewKind): Promise<void> {
  if (!detail.value) return
  const targetId = detail.value.id
  busy.value = true
  try {
    const rec = await window.api.individualDeleteView(targetId, kind)
    if (rec) await applyRecord(rec, targetId)
  } catch (e: any) {
    notify({ title: '无法删除视图', message: e?.message || '未知错误', kind: 'error' })
  } finally { busy.value = false }
}
function openSettings(): void {
  state.settingsOrigin = 'individuals'
  state.view = 'settings'
}
function startNameEdit(): void {
  if (!detail.value || nameSaving.value) return
  nameDraft.value = detail.value.name
  editingName.value = true
  void nextTick(() => { nameInput.value?.focus(); nameInput.value?.select() })
}
async function saveName(): Promise<void> {
  if (!editingName.value || !detail.value) return
  const name = nameDraft.value.trim()
  if (!name) {
    notify({ title: '名称不能为空', message: '已恢复原名称', kind: 'warning' })
    editingName.value = false
    nameDraft.value = ''
    return
  }
  editingName.value = false
  if (name === detail.value.name) return
  nameSaving.value = true
  try {
    const targetId = detail.value.id
    const rec = await window.api.individualUpdate(targetId, { name })
    if (rec) { await applyRecord(rec, targetId); notify({ title: '名称已更新', message: name, kind: 'success' }) }
  } catch (e: any) {
    notify({ title: '改名失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    nameSaving.value = false
    nameDraft.value = ''
  }
}
function cancelName(): void {
  editingName.value = false
  nameDraft.value = ''
}
async function toggleViewLock(kind: IndividualViewKind, locked: boolean): Promise<void> {
  if (!detail.value) return
  const targetId = detail.value.id
  try {
    const rec = await window.api.individualLockView(targetId, kind, locked)
    if (rec) await applyRecord(rec, targetId)
  } catch (e: any) {
    notify({ title: '锁定操作失败', message: e?.message || '未知错误', kind: 'error' })
  }
}
async function importRefs(): Promise<void> {
  if (!detail.value) return
  const targetId = detail.value.id
  busy.value = true
  try {
    const res = await window.api.individualImportRefs(targetId)
    if (res?.count) { await applyRecord(res.record, targetId); notify({ title: '参考图已导入', message: `${res.count} 张`, kind: 'success' }) }
  } catch (e: any) {
    notify({ title: '参考图导入失败', message: e?.message || '未知错误', kind: 'error' })
  } finally { busy.value = false }
}
async function setPrimaryRef(refItem: IndividualRef): Promise<void> {
  if (!detail.value || refItem.primary || busy.value || currentAnalyzing.value || generationActive.value) return
  const targetId = detail.value.id
  busy.value = true
  try {
    const rec = await window.api.individualSetPrimaryRef(targetId, refItem.id)
    if (rec) {
      await applyRecord(rec, targetId)
      notify({ title: '已设为主参考图', message: refItem.sourceName || '参考图', kind: 'success' })
    }
  } catch (e: any) {
    notify({ title: '设为主参考失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    busy.value = false
  }
}
function askDeleteRef(refItem: IndividualRef): void {
  if (busy.value || currentAnalyzing.value || generationActive.value) return
  refDelete.value = refItem
}
async function confirmDeleteRef(): Promise<void> {
  const refItem = refDelete.value
  if (!detail.value || !refItem) return
  const targetId = detail.value.id
  busy.value = true
  try {
    const rec = await window.api.individualDeleteRef(targetId, refItem.id)
    if (rec) await applyRecord(rec, targetId)
    refDelete.value = null
    notify({ title: '参考图已删除', message: refItem.sourceName || '参考图', kind: 'success' })
  } catch (e: any) {
    notify({ title: '删除参考图失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    busy.value = false
  }
}

async function pickNewImport(): Promise<void> {
  if (busy.value || analyzing.value) return
  const paths = await window.api.individualPickImages()
  if (paths?.length) await prepareNewImport(paths)
}
async function prepareNewImport(paths: string[]): Promise<void> {
  if (!paths.length) return
  if (paths.length > 1) {
    importChoice.value = paths
    return
  }
  await analyzeImport(paths, null)
}
async function chooseImport(mode: 'single' | 'multiple'): Promise<void> {
  const paths = importChoice.value
  importChoice.value = null
  if (!paths) return
  if (mode === 'multiple') await analyzeMany(paths)
  else await analyzeImport(paths, null)
}
async function analyzeMany(paths: string[]): Promise<void> {
  if (analyzing.value) return
  const originId = detail.value?.id ?? null
  analyzing.value = true
  analyzingId.value = null
  let created = 0
  let failed = 0
  let last: IndividualRecord | null = null
  try {
    const settled = await Promise.allSettled(paths.map(path => window.api.individualAnalyzeImport(null, [path])))
    for (const result of settled) {
      if (result.status === 'fulfilled' && result.value?.record) {
        created++
        last = result.value.record
      } else {
        failed++
      }
    }
    if (last && (detail.value?.id ?? null) === originId) setDetail(last)
    await load(false)
    notify({
      title: '批量导入完成',
      message: `新建 ${created} 个个体${failed ? `；失败 ${failed} 个` : ''}`,
      kind: failed ? 'warning' : 'success'
    })
  } catch (e: any) {
    notify({ title: '批量导入失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    analyzing.value = false
    analyzingId.value = null
  }
}

async function analyzeImport(files: string[], targetId: number | null): Promise<void> {
  if (analyzing.value) return
  const originId = detail.value?.id ?? null
  analyzing.value = true
  analyzingId.value = targetId
  try {
    const res = await window.api.individualAnalyzeImport(targetId, files)
    if (!res) return
    if (res.blocked) {
      notify({ title: '未写入图片', message: res.blocked, kind: 'warning' })
      return
    }
    if (res.record) {
      const selected = detail.value?.id ?? null
      const shouldSelect = targetId != null ? selected === targetId : selected === originId
      if (shouldSelect) setDetail(res.record)
      else await load(false)
    }
    const parts: string[] = []
    if (res.created) parts.push('已新建个体')
    if (res.refs) parts.push(`参考图 ${res.refs} 张`)
    if (res.unclassified) parts.push(`跳过 ${res.unclassified} 张多主体图片`)
    if (res.notAnalyzed) parts.push(`超量 ${res.notAnalyzed} 张仅存参考图`)
    if (res.failed?.length) parts.push(`失败 ${res.failed.length} 张`)
    if (res.engineError) {
      notify({ title: '视觉模型不可用', message: `${res.engineError}；原图已存为参考图`, kind: 'error' })
    } else {
      notify({
        title: '特征提取完成',
        message: parts.join('；') || '参考图已保存',
        kind: res.failed?.length ? 'warning' : 'success'
      })
    }
  } catch (e: any) {
    notify({ title: '智能导入失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    analyzing.value = false
    analyzingId.value = null
  }
}
function hasExternalFiles(e: DragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')
}
function onIndDragOver(e: DragEvent): void {
  e.preventDefault()
  e.stopPropagation()
  if (analyzing.value || !hasExternalFiles(e)) return
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
  dragActive.value = true
}
function onIndDragLeave(e: DragEvent): void {
  const t = e.relatedTarget as Node | null
  if (t && (e.currentTarget as HTMLElement).contains(t)) return
  dragActive.value = false
}
async function onIndDrop(e: DragEvent): Promise<void> {
  e.preventDefault()
  e.stopPropagation()
  dragActive.value = false
  if (analyzing.value || !hasExternalFiles(e)) return
  const files = Array.from(e.dataTransfer?.files || [])
  const paths = files.map(f => window.api.pathForFile(f)).filter(Boolean)
  if (!paths.length) {
    notify({ title: '没有可导入的图片', message: '请拖入 jpg/png/webp 等图片或包含图片的文件夹', kind: 'warning' })
    return
  }
  const expanded = await window.api.individualExpandImages(paths)
await prepareNewImport(expanded)
}
function indImages(p: IndividualRecord): IndLightboxItem[] {
  return [
    ...p.views.filter(v => v.url).map(v => ({ key: 'view:' + v.kind, url: v.url!, label: kindLabel[v.kind] + '视图' })),
    ...p.refs.filter(r => r.url).map((r, i) => ({ key: 'ref:' + i, url: r.url!, label: '参考图 ' + (i + 1) }))
  ]
}
function openIndLightbox(p: IndividualRecord | null, key: string): void {
  if (!p) return
  const items = indImages(p)
  const index = items.findIndex(x => x.key === key)
  if (index < 0) return
  indLightbox.value = { items, index }
}
function stepIndLightbox(delta: number): void {
  if (!indLightbox.value) return
  indLightbox.value.index = Math.min(Math.max(indLightbox.value.index + delta, 0), indLightbox.value.items.length - 1)
}
function onIndLightboxKey(e: KeyboardEvent): void {
  if (!indLightbox.value || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Escape')) return
  e.preventDefault()
  e.stopPropagation()
  if (e.key === 'ArrowLeft') stepIndLightbox(-1)
  else if (e.key === 'ArrowRight') stepIndLightbox(1)
  else indLightbox.value = null
}
function missingOf(p: IndividualRecord | null): IndividualViewKind[] {
  return p ? viewKinds.filter(k => !p.views.some(v => v.kind === k)) : []
}

async function openGenerate(): Promise<void> {
  if (!detail.value || detail.value.status === 'locked') return
  genOpen.value = true
  genLoading.value = true
  genInfo.value = null
  genExtraPrompt.value = ''
  genSeed.value = null
  genWidth.value = 832
  genHeight.value = 1472
  try {
    const info = await window.api.generationInfo(detail.value.id)
    genInfo.value = info
    genSlots.value = [...(info?.missing || [])]
    if (info?.startError) notify({ title: 'ComfyUI 启动失败', message: info.startError, kind: 'error' })
    else if (info?.status && !info.status.profile?.available) notify({ title: '生成档案不可用', message: info.status.profile?.reason || '请检查 ComfyUI 模型与节点', kind: 'warning' })
  } catch (e: any) {
    notify({ title: '生成配置读取失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    genLoading.value = false
  }
}
function toggleGenSlot(kind: IndividualViewKind): void {
  if (currentDialogRunning.value) return
  genSlots.value = genSlots.value.includes(kind) ? genSlots.value.filter(k => k !== kind) : [...genSlots.value, kind]
}
async function runGenerate(): Promise<void> {
  const target = detail.value
  if (!target) return
  const targetId = target.id
  if (pendingGenerationIds.value.includes(targetId) || ownGenerationTask.value) return
  if (!genSlots.value.length) { notify({ title: '未选择视图', message: '至少勾选一个视图', kind: 'warning' }); return }
  pendingGenerationIds.value = [...pendingGenerationIds.value, targetId]
  const width = Math.max(256, Math.min(2048, Math.round((Number(genWidth.value) || 832) / 16) * 16))
  const height = Math.max(256, Math.min(2048, Math.round((Number(genHeight.value) || 1472) / 16) * 16))
  try {
    const task = window.api.generationRun({
      individualId: targetId,
      slots: [...genSlots.value],
      extraPrompt: String(genExtraPrompt.value || ''),
      seed: genSeed.value == null || genSeed.value === '' ? null : Number(genSeed.value),
      width,
      height,
      steps: 8
    })
    genOpen.value = false
    const res = await task
    if (res?.record) {
      if (detail.value?.id === targetId) setDetail(res.record)
      else await load(false)
    }
    const ok = res?.assigned?.length || 0
    const bad = res?.failed?.length || 0
    if (bad) {
      const detailText = res.failed.map((f: any) => `${kindLabel[f.kind]}：${f.error}`).join('；')
      notify({ title: ok ? '部分视图生成失败' : '视图生成失败', message: detailText, kind: ok ? 'warning' : 'error' })
    }
    if (res?.skipped?.length) {
      notify({ title: '锁定视图已跳过', message: res.skipped.map((k: string) => kindLabel[k as IndividualViewKind] || k).join('、'), kind: 'warning' })
    }
    if (ok) {
      notify({ title: '视图已生成', message: `${target.name} · ${res.assigned.map((a: any) => kindLabel[a.kind]).join('、')}`, kind: 'success' })
      genOpen.value = false
    }
  } catch (e: any) {
    if (!/已取消/.test(String(e?.message || ''))) {
      notify({ title: '视图生成失败', message: e?.message || '未知错误', kind: 'error' })
    }
  } finally {
    pendingGenerationIds.value = pendingGenerationIds.value.filter(id => id !== targetId)
  }
}
async function cancelOwnGeneration(): Promise<void> {
  const task = ownGenerationTask.value
  if (task) {
    await window.api.cancelTask(task.id).catch(() => false)
    return
  }
  await cancelGeneration()
}
watch(() => state.generationProgress, (cur, prev) => {
  if (!prev || cur) return
  if (detail.value) void load(false)
})
function genTitle(v: any): string {
  const g = v?.generation
  if (!g) return ''
  return [`档案：${g.profile}`, `seed：${g.seed}`, `模型：${g.unet}`].filter(Boolean).join('\n')
}
async function toggleIndividualLock(): Promise<void> {
  if (!detail.value) return
  const targetId = detail.value.id
  try {
    const rec = await window.api.individualUpdate(targetId, { locked: detail.value.status !== 'locked' })
    if (rec) await applyRecord(rec, targetId)
  } catch (e: any) {
    notify({ title: '锁定操作失败', message: e?.message || '未知错误', kind: 'error' })
  }
}
function viewOf(p: IndividualRecord, kind: IndividualViewKind) {
  return p.views.find(v => v.kind === kind) || null
}
function cardImage(p: IndividualRecord): string | null {
  return (viewOf(p, 'head') || viewOf(p, 'front') || p.views[0])?.url || null
}
function glyph(p: IndividualRecord): string {
  return p.entityType === 'animal' ? '兽' : p.entityType === 'virtual' ? '虚' : p.entityType === 'mascot' ? '吉' : '人'
}
onMounted(async () => {
  document.addEventListener('keydown', onIndLightboxKey, true)
  window.api.individualStorage().then((s: any) => { storageInfo.value = s }).catch(() => {})
  await load(true)
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onIndLightboxKey, true)
})
</script>

<template>
  <div class="individual-page" @dragover.prevent @drop.prevent>
    <aside class="ind-rail">
      <div class="ind-rail-scroll">
        <div class="ind-sec-head">全局个体库</div>
        <div class="ind-nav on">全部个体</div>
        <div class="ind-nav">待补视图</div>
        <div class="ind-nav">已锁定</div>
        <div class="ind-sec-head">实体类型</div>
        <div class="ind-chips">
          <span class="ind-chip" :class="{ on: typeFilter === 'all' }" @click="typeFilter = 'all'">全部</span>
          <span v-for="t in (['person','animal','virtual','mascot','other'] as IndividualEntityType[])" :key="t" class="ind-chip" :class="{ on: typeFilter === t }" @click="typeFilter = t">{{ typeLabel[t] }}</span>
        </div>
        <div class="ind-sec-head">导入</div>
        <div class="ind-note">新建个体请用顶部按钮选择图片；拖入图片也可新建。给已有个体补充请用右侧操作，图片只保存为参考图。</div>
      </div>
      <UserFooter :library-label="storageInfo?.name || '个体库'" :library-path="storageInfo?.path || null" @settings="openSettings" />
    </aside>

    <section class="ind-center" @dragover.stop.prevent="onIndDragOver" @dragleave="onIndDragLeave" @drop.stop.prevent="onIndDrop">
      <div class="ind-toolbar">
        <div>
          <h3>个体库</h3><span class="ind-sub">头部 · 正面 · 背面 · 侧面</span>
        </div>
        <div class="ind-toolbar-right">
          <button class="ind-btn primary" :disabled="busy || analyzing" @click="pickNewImport">{{ analyzing ? '解析中…' : '新建个体' }}</button>
        </div>
      </div>
      <div class="ind-grid">
        <div v-if="loading" class="ind-empty">正在读取个体库…</div>
        <div v-else-if="!filtered.length" class="ind-empty">还没有个体。点“新建个体”选择图片或拖入图片，系统会新建个体并提取外观特征。</div>
        <article v-for="p in filtered" :key="p.id" class="ind-card" :class="{ on: selectedId === p.id }" @click="selectPerson(p)">
          <div class="ind-views">
            <div v-for="kind in viewKinds" :key="kind" class="ind-view" :class="'t-' + p.entityType">
              <img v-if="viewOf(p, kind)?.url" :src="viewOf(p, kind)!.url!" alt="" @click.stop="openIndLightbox(p, 'view:' + kind)" />
              <div v-else class="ind-view-empty"><span>{{ glyph(p) }}</span></div>
              <i>{{ kindLabel[kind] }}</i>
            </div>
          </div>
          <div class="ind-card-meta">
            <div class="ind-name">{{ p.name }}<span class="ind-status" :class="p.status">{{ statusLabel[p.status] }}</span></div>
            <div class="ind-desc">{{ p.alias ? p.alias + ' · ' : '' }}{{ p.description || '暂无外观描述' }}</div>
            <div class="ind-type">{{ typeLabel[p.entityType] }}</div>
          </div>
        </article>
      </div>
      <div v-if="dragActive" class="drop-hint">
        <div><b>松开导入</b><span>视觉模型识别头部 / 正面 / 背面 / 侧面，并统一裁切</span></div>
      </div>
    </section>

    <aside class="ind-detail">
      <template v-if="detail">
        <div class="ind-detail-head">
          <div class="ind-detail-badges"><span class="ind-state ok">{{ typeLabel[detail.entityType] }}</span><span class="ind-state">图片导入</span></div>
          <div v-if="editingName" class="ind-detail-title">
            <input
              ref="nameInput"
              v-model="nameDraft"
              class="ind-name-input"
              maxlength="40"
              :disabled="nameSaving"
              @keydown.enter.prevent="saveName"
              @keydown.esc.prevent="cancelName"
              @blur="saveName"
            />
          </div>
          <div v-else class="ind-detail-title ind-name-view" title="点击改名" @click="startNameEdit">
            <span>{{ detail.name }}</span>
            <svg class="ind-name-pencil" width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 2.5l2 2L5 13H3v-2z" /><path d="M10 4l2 2" /></svg>
          </div>
          <div class="ind-detail-sub">{{ detail.alias || '未设别名' }} · {{ detail.status === 'missing' ? '待补视图' : detail.status === 'draft' ? '待确认' : '已锁定' }}</div>
        </div>
        <div class="ind-detail-body">
          <div class="ind-detail-actions">
            <button class="ind-btn" :disabled="busy || currentAnalyzing" @click="openEdit">编辑资料</button>
            <button class="ind-btn" :disabled="busy || analyzing" :title="analyzing && !currentAnalyzing ? '视觉解析进行中，请稍后' : ''" @click="analyzeImport([], detail.id)">补充并解析</button>
            <button class="ind-btn" :disabled="busy || currentAnalyzing" @click="importRefs">导入参考图</button>
            <button class="ind-btn" :disabled="busy || currentAnalyzing" @click="toggleIndividualLock">{{ detail.status === 'locked' ? '解锁个体' : '锁定个体' }}</button>
            <button class="ind-btn danger" :disabled="busy || currentAnalyzing || generationActive" :title="generationActive ? '生成中，完成或取消后再删除' : '删除个体及其视图、参考图和生成记录'" @click="askDelete">删除个体</button>
          </div>
          <div class="ind-gen-actions">
            <template v-if="generationActive">
              <button class="ind-btn ind-cancel" @click="cancelOwnGeneration">取消生成</button>
              <span class="ind-gen-status">{{ ownGenerationQueued ? '排队中…' : state.generationProgress?.tip || '生成中…' }}</span>
            </template>
            <button
              v-else
              class="ind-btn primary ind-gen-open"
              :disabled="busy || currentAnalyzing || detail.status === 'locked'"
              :title="detail.status === 'locked' ? '先解锁个体再生成' : '用本机 ComfyUI 生成或重做视图'"
              @click="openGenerate"
            >{{ missingOf(detail).length ? `生成视图（缺 ${missingOf(detail).length}）` : '重新生成视图' }}</button>
          </div>
          <div class="ind-section">
            <div class="ind-sec-label">四视图</div>
            <div class="ind-big-views">
              <div v-for="kind in viewKinds" :key="kind" class="ind-big-view">
                <div class="ind-big-img">
                  <img v-if="viewOf(detail, kind)?.url" :src="viewOf(detail, kind)!.url!" alt="" @click.stop="openIndLightbox(detail, 'view:' + kind)" />
                  <div v-else class="ind-view-empty"><span>{{ kindLabel[kind] }} · 待补</span></div>
                  <span class="ind-view-label">{{ kindLabel[kind] }}</span>
                  <span v-if="viewOf(detail, kind)?.source === 'generated'" class="ind-gen-badge" :title="genTitle(viewOf(detail, kind))">生成</span>
                </div>
                <div class="ind-view-actions">
                  <template v-if="viewOf(detail, kind)">
                    <LockToggle
                      :locked="viewOf(detail, kind)!.locked"
                      :disabled="busy"
                      :title="viewOf(detail, kind)!.locked ? '解锁视图' : '锁定视图'"
                      :aria-label="viewOf(detail, kind)!.locked ? '解锁' + kindLabel[kind] + '视图' : '锁定' + kindLabel[kind] + '视图'"
                      @toggle="toggleViewLock(kind, !viewOf(detail, kind)!.locked)"
                    />
                    <button class="ind-mini danger" :disabled="busy || viewOf(detail, kind)!.locked" @click="deleteView(kind)">删除</button>
                  </template>
                  <span v-else class="ind-note">待生成</span>
                </div>
              </div>
            </div>
          </div>
          <div class="ind-section">
            <div class="ind-sec-label">外观特征</div>
            <div v-if="traitRows.length" class="ind-traits">
              <div v-for="t in traitRows" :key="t.key" class="ind-trait"><span>{{ t.key }}</span><b>{{ t.value || '—' }}</b></div>
            </div>
            <div v-else class="ind-note">尚未填写。可点“编辑资料”补充。</div>
          </div>
          <div class="ind-section">
            <div class="ind-sec-label">参考图<span class="ind-sub">{{ refRows.length }} 张 · 生成使用主参考</span></div>
            <div v-if="refRows.length" class="ind-refs">
              <figure v-for="(r, i) in refRows" :key="r.id" :class="{ primary: r.primary }">
                <img v-if="r.url" :src="r.url" alt="" @click.stop="openIndLightbox(detail, 'ref:' + i)" />
                <button class="ind-ref-pick" :class="{ on: r.primary }" :disabled="busy || currentAnalyzing || generationActive" :title="r.primary ? '当前主参考图' : '设为主参考图'" :aria-label="r.primary ? '当前主参考图' : '设为主参考图'" @click.stop="setPrimaryRef(r)">★</button>
                <button class="ind-ref-del" :disabled="busy || currentAnalyzing || generationActive" title="删除参考图" aria-label="删除参考图" @click.stop="askDeleteRef(r)">✕</button>
                <figcaption>{{ r.sourceName || '参考图' }}</figcaption>
              </figure>
            </div>
            <div v-else class="ind-note">尚未导入参考图。</div>
          </div>
          <div class="ind-section">
            <div class="ind-sec-label">来源</div>
            <div class="ind-note">图片导入；视觉模型识别视图并裁切，不记录素材或镜头关联。{{ detail.rights ? '授权/来源：' + detail.rights : '' }}</div>
          </div>
        </div>
      </template>
      <div v-else class="ind-empty-detail">选择一个个体查看四视图</div>
    </aside>

    <div v-if="showForm" class="ind-mask" @click.self="showForm = false">
      <div class="ind-dialog">
        <div class="ind-dialog-head"><b>编辑个体</b><button class="ind-mini" @click="showForm = false">✕</button></div>
        <div class="ind-form">
          <label>名称<input v-model="form.name" placeholder="例如：工匠甲、橘猫阿橘、虚拟角色小焰" /></label>
          <label>别名<input v-model="form.alias" placeholder="外号、作品名或说明" /></label>
          <label>实体类型
            <select v-model="form.entityType">
              <option v-for="t in (['person','animal','virtual','mascot','other'] as IndividualEntityType[])" :key="t" :value="t">{{ typeLabel[t] }}</option>
            </select>
          </label>
          <label class="wide">外观描述<textarea v-model="form.description" rows="2" placeholder="头部/体型/毛色或服装/标志物"></textarea></label>
          <label class="wide">授权/来源备注（可选）<input v-model="form.rights" placeholder="参考图来源、授权说明；不会自动生成具体 IP 形象" /></label>
          <div class="wide traits-editor">
            <div class="ind-sec-label" style="margin-bottom:4px">特征字段</div>
            <div v-for="(t, i) in form.traits" :key="i" class="trait-row">
              <input v-model="t.key" placeholder="字段，如年龄/物种" />
              <input v-model="t.value" placeholder="值" />
              <button class="ind-mini" @click="removeTrait(i)">✕</button>
            </div>
            <button class="ind-mini" @click="addTrait">＋ 添加特征</button>
          </div>
        </div>
        <div class="ind-dialog-foot"><button class="ind-btn" @click="showForm = false">取消</button><button class="ind-btn primary" :disabled="busy || !form.name.trim()" @click="saveForm">保存</button></div>
      </div>
    </div>
    <div v-if="deleteOpen" class="ind-mask" @click.self="deleteOpen = false">
      <div class="ind-dialog ind-confirm">
        <div class="ind-dialog-head"><b>删除个体</b><button class="ind-mini" @click="deleteOpen = false">✕</button></div>
        <div class="ind-confirm-body">将删除「{{ detail?.name }}」及其四视图、参考图和生成记录，不能撤销。</div>
        <div class="ind-dialog-foot"><button class="ind-btn" @click="deleteOpen = false">取消</button><button class="ind-btn danger" :disabled="busy" @click="confirmDeleteIndividual">删除</button></div>
      </div>
    </div>
    <div v-if="importChoice" class="ind-mask" @click.self="importChoice = null">
      <div class="ind-dialog ind-confirm">
        <div class="ind-dialog-head"><b>批量导入图片</b><button class="ind-mini" @click="importChoice = null">✕</button></div>
        <div class="ind-confirm-body">
          已选择 {{ importChoice.length }} 张图片。这些图片是同一个个体，还是每张图片分别建立个体？
          <div class="ind-note" style="padding:6px 0 0">按一个个体：合并为多张参考图；每张各建一个：每张图片生成一个独立个体。</div>
        </div>
        <div class="ind-dialog-foot">
          <button class="ind-btn" @click="importChoice = null">取消</button>
          <button class="ind-btn" @click="chooseImport('multiple')">每张各建一个</button>
          <button class="ind-btn primary" @click="chooseImport('single')">按一个个体</button>
        </div>
      </div>
    </div>
    <div v-if="refDelete" class="ind-mask" @click.self="refDelete = null">
      <div class="ind-dialog ind-confirm">
        <div class="ind-dialog-head"><b>删除参考图</b><button class="ind-mini" @click="refDelete = null">✕</button></div>
        <div class="ind-confirm-body">
          将删除「{{ refDelete.sourceName || '参考图' }}」这张参考图，不能撤销。
          <template v-if="refDelete.primary">它是当前主参考，删除后会自动改用剩余参考图。</template>
        </div>
        <div class="ind-dialog-foot"><button class="ind-btn" @click="refDelete = null">取消</button><button class="ind-btn danger" :disabled="busy" @click="confirmDeleteRef">删除</button></div>
      </div>
    </div>
    <div v-if="genOpen" class="ind-mask" @click.self="genOpen = false">
      <div class="ind-dialog gen-dialog">
        <div class="ind-dialog-head"><b>生成视图</b><button class="ind-mini" @click="genOpen = false">✕</button></div>
        <div class="gen-body">
          <div v-if="genLoading" class="ind-note">正在读取 ComfyUI 状态…</div>
          <template v-else>
            <div class="gen-status">
              <b>后端</b>
              <span v-if="genInfo?.status?.reachable">已连接 {{ genInfo.status.version || '' }}{{ genInfo.status.managed ? ' · 应用启动' : ' · 复用实例' }}</span>
              <span v-else-if="genInfo?.status?.startable">未运行；生成时自动启动 ComfyUI</span>
              <span v-else>未运行；到设置 → 生成中配置后端</span>
            </div>
            <div class="gen-status">
              <b>档案</b>
              <span>{{ genInfo?.status?.profile?.available ? genInfo.status.profile.name : '不可用（原因见通知）' }}</span>
            </div>
            <div class="gen-status">
              <b>参考图</b>
              <span v-if="genInfo?.primaryRef">主参考：{{ genInfo.primaryRef }}（共 {{ genInfo.refs }} 张）</span>
              <span v-else>无参考图，使用纯文字模板</span>
            </div>
            <div class="gen-field">
              <label>生成视图</label>
              <div class="gen-slots">
                <button
                  v-for="kind in viewKinds"
                  :key="kind"
                  class="gen-slot"
                  :class="{ on: genSlots.includes(kind), has: (genInfo?.existing || []).includes(kind) }"
                  :disabled="currentDialogRunning"
                  @click="toggleGenSlot(kind)"
                >{{ kindLabel[kind] }}<i v-if="(genInfo?.existing || []).includes(kind)">已有</i></button>
              </div>
              <div class="gen-note">已有视图默认不勾选；勾选后会替换原视图。</div>
            </div>
            <div class="gen-field">
              <label>追加提示词（可选）</label>
              <textarea v-model="genExtraPrompt" rows="2" placeholder="补充本次生成的额外要求，会追加到视图提示词后" />
            </div>
            <div class="gen-row">
              <label>seed<input v-model.number="genSeed" type="number" min="0" step="1" placeholder="留空随机" /></label>
              <label class="gen-size">宽<input v-model.number="genWidth" type="number" min="256" max="2048" step="16" /></label>
              <label class="gen-size">高<input v-model.number="genHeight" type="number" min="256" max="2048" step="16" /></label>
            </div>
          </template>
        </div>
        <div class="ind-dialog-foot">
          <button v-if="!genLoading && genInfo && !genInfo.status?.profile?.available" class="ind-btn" @click="state.view = 'settings'; genOpen = false">去设置</button>
          <button class="ind-btn" @click="genOpen = false">关闭</button>
          <button class="ind-btn primary" :disabled="genLoading || currentDialogRunning || !genInfo?.status?.profile?.available || !genSlots.length" @click="runGenerate">开始生成</button>
        </div>
      </div>
    </div>
    <div v-if="indCurrent" class="mask lightbox-mask" @click.self="indLightbox = null">
      <div class="lb-stage" @click.stop>
        <button class="lb-arrow" :disabled="(indLightbox?.index ?? 0) === 0" title="上一张（←）" aria-label="上一张" @click="stepIndLightbox(-1)">‹</button>
        <figure class="lb-fig">
          <img class="lightbox-img" :src="indCurrent.url" :alt="indCurrent.label" />
          <figcaption class="lb-cap">
            <span>{{ indCurrent.label }}</span>
            <span>{{ (indLightbox?.index ?? 0) + 1 }} / {{ indLightbox?.items.length ?? 0 }}</span>
            <span class="lb-hint">← → 切换 · Esc 关闭</span>
          </figcaption>
        </figure>
        <button class="lb-arrow" :disabled="(indLightbox?.index ?? 0) >= (indLightbox?.items.length ?? 0) - 1" title="下一张（→）" aria-label="下一张" @click="stepIndLightbox(1)">›</button>
      </div>
      <button class="lb-close" title="关闭（Esc）" aria-label="关闭" @click="indLightbox = null">×</button>
    </div>
    </div>
</template>

<style scoped>
.individual-page{display:grid;grid-template-columns:236px minmax(0,1fr) 420px;min-height:0;background:var(--paper);position:relative}
.ind-rail{background:var(--panel);border-right:1px solid var(--line);padding:10px 10px 6px;display:flex;flex-direction:column;min-height:0;overflow:hidden}
.ind-rail-scroll{overflow-y:auto;scrollbar-width:none;min-height:0}
.ind-rail-scroll::-webkit-scrollbar{display:none}
.ind-sec-head{font-size:10.5px;font-weight:600;color:var(--muted);letter-spacing:1.1px;padding:10px 8px 5px}
.ind-nav{height:28px;display:flex;align-items:center;padding:0 9px;border-radius:6px;color:var(--sub);font-size:12.2px;cursor:pointer}
.ind-nav:hover{background:#F1EDE3;color:var(--ink)}
.ind-nav.on{background:var(--accent-soft);color:var(--accent-deep);font-weight:600}
.ind-chips{display:flex;flex-wrap:wrap;gap:5px;padding:3px 8px 7px}
.ind-chip{font-size:10.5px;line-height:19px;height:19px;padding:0 6px;border-radius:4px;border:1px solid var(--line);background:#fff;color:var(--sub);cursor:pointer;white-space:nowrap}
.ind-chip.on{background:var(--accent-soft);border-color:#D9BDB2;color:var(--accent-deep);font-weight:600}
.ind-note{font-size:10.5px;line-height:1.6;color:var(--muted);padding:4px 8px}

.ind-center{display:flex;flex-direction:column;min-width:0;min-height:0;background:var(--paper);position:relative}
.ind-toolbar{height:52px;display:flex;align-items:center;gap:10px;padding:0 16px;border-bottom:1px solid var(--line);background:var(--panel);flex:none}
.ind-toolbar h3{display:inline;font-size:13px;font-weight:600}
.ind-sub{font-size:11px;color:var(--muted);margin-left:6px}
.ind-toolbar-right{margin-left:auto;display:flex;align-items:center;gap:8px}

.ind-search{height:28px;width:220px;border:1px solid var(--line);border-radius:6px;background:#fff;display:flex;align-items:center;gap:6px;padding:0 8px;color:var(--muted)}
.ind-search input{border:0;outline:0;background:transparent;flex:1;min-width:0;font:inherit;font-size:11.5px;color:var(--ink)}
.ind-btn{height:28px;padding:0 10px;border:1px solid var(--line);border-radius:6px;background:#fff;color:var(--ink);font-size:11.5px;cursor:pointer}
.ind-btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}
.ind-btn[disabled]{color:var(--muted);background:#F0ECE2;cursor:not-allowed}
.ind-btn.danger{color:#A6332A;border-color:#E2BEB8;background:#FBECEA}
.ind-grid{flex:1;min-height:0;overflow-y:auto;padding:12px 16px 16px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;align-content:start;scrollbar-width:thin}
.ind-empty{grid-column:1/-1;padding:36px 8px;text-align:center;color:var(--muted);font-size:12px}
.ind-card{border:1px solid var(--line);background:var(--card);border-radius:9px;padding:8px;cursor:pointer;min-width:0}
.ind-card:hover{border-color:#CFC6B2}
.ind-card.on{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent) inset}
.ind-views{display:grid;grid-template-columns:repeat(4,1fr);gap:4px}
.ind-view{position:relative;aspect-ratio:3/4;border-radius:4px;overflow:hidden;background:#EEE6D8}
.ind-view img{width:100%;height:100%;object-fit:cover;display:block;cursor:zoom-in}
.ind-view i{position:absolute;left:3px;bottom:3px;font-style:normal;font-size:8px;line-height:12px;padding:0 3px;border-radius:2px;color:#F6EEDC;background:rgba(25,20,14,.52)}
.ind-view-empty{width:100%;height:100%;display:grid;place-items:center;color:#B3A790;font-size:18px;background:linear-gradient(155deg,#F0E7D8,#DED1BC)}
.ind-card-meta{padding:6px 2px 0}
.ind-name{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600}
.ind-status{font-size:9px;line-height:16px;padding:0 4px;border-radius:3px;margin-left:auto;font-weight:400;border:1px solid var(--line);color:var(--muted)}
.ind-status.locked{color:var(--ok);border-color:#BFD9C9;background:var(--ok-soft)}
.ind-status.missing{color:var(--warn);border-color:#E2D2A8;background:var(--warn-soft)}
.ind-desc{font-size:10.7px;color:var(--muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ind-type{display:inline-block;margin-top:5px;font-size:9.5px;line-height:17px;padding:0 5px;border-radius:4px;background:var(--accent-soft);color:var(--accent-deep)}
.ind-detail{background:var(--panel);border-left:1px solid var(--line);display:flex;flex-direction:column;min-height:0}
.ind-detail-head{padding:11px 16px 9px;border-bottom:1px solid var(--line);flex:none}
.ind-detail-badges{display:flex;gap:6px;margin-bottom:4px}
.ind-state{font-size:10px;line-height:17px;padding:0 5px;border:1px solid var(--line);border-radius:4px;color:var(--sub);background:#F7F3EA}
.ind-state.ok{color:var(--accent-deep);border-color:#D9BDB2;background:var(--accent-soft)}
.ind-detail-title{font-size:15px;font-weight:600;line-height:1.45}
.ind-name-view{display:flex;align-items:center;gap:5px;cursor:text;border-radius:4px;padding:1px 4px;margin:-1px -4px;min-width:0}
.ind-name-view:hover{background:#F7F3EA}
.ind-name-view span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ind-name-pencil{flex:none;color:var(--muted);opacity:0;transition:opacity .12s}
.ind-name-view:hover .ind-name-pencil{opacity:1}
.ind-name-input{width:100%;height:27px;border:1px solid var(--accent);border-radius:5px;background:#fff;padding:0 7px;font:inherit;font-size:15px;font-weight:600;color:var(--ink);outline:none}
.ind-detail-sub{font-size:10.8px;color:var(--muted);margin-top:4px}
.ind-detail-body{flex:1;min-height:0;overflow-y:auto;padding:12px 16px 14px;scrollbar-width:thin}
.ind-detail-actions{display:flex;gap:7px;margin-bottom:10px;flex-wrap:wrap}
.ind-detail-actions .ind-btn{flex:1;justify-content:center}
.ind-detail-actions .ind-btn.danger{flex:1 0 100%}
.ind-section{margin-bottom:13px}
.ind-sec-label{font-size:10.5px;letter-spacing:1px;color:var(--muted);font-weight:600;margin-bottom:5px}
.ind-big-views{display:grid;grid-template-columns:repeat(2,1fr);gap:7px}
.ind-big-view{min-width:0}
.ind-big-img{position:relative;aspect-ratio:1/1.08;border-radius:6px;overflow:hidden;background:#EEE6D8;border:1px solid var(--line2)}
.ind-big-img img{width:100%;height:100%;object-fit:cover;display:block;cursor:zoom-in}
.ind-view-label{position:absolute;left:4px;bottom:4px;font-size:9px;line-height:14px;padding:0 4px;border-radius:3px;color:#F6EEDC;background:rgba(25,20,14,.55)}
.ind-view-actions{display:flex;gap:3px;margin-top:4px;flex-wrap:wrap;align-items:center}
.ind-view-actions :deep(.lock-btn){width:22px;height:22px;padding:0;justify-content:center;border-radius:4px}
[data-theme="dark"] .ind-name-view:hover{background:#2E2921}
[data-theme="dark"] .ind-name-input{background:#221E18;border-color:var(--accent);color:var(--ink)}
.ind-mini{height:22px;padding:0 6px;font-size:10px;border:1px solid var(--line);border-radius:4px;background:#fff;color:var(--sub);cursor:pointer;white-space:nowrap}
.ind-mini:hover{border-color:#D9BDB2;color:var(--ink)}
.ind-mini.primary{background:var(--accent);border-color:var(--accent);color:#fff}
.ind-mini.danger{color:#A6332A}
.ind-mini[disabled]{opacity:.45;cursor:not-allowed}
.ind-traits{display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;border:1px solid var(--line2);border-radius:6px;background:var(--card);padding:8px 10px}
.ind-trait{display:flex;gap:6px;font-size:11px;color:var(--sub)}
.ind-trait span{color:var(--muted)}
.ind-trait b{color:var(--ink);font-weight:500}
.ind-empty-detail{padding:46px 20px;text-align:center;color:var(--muted);font-size:12px}
.ind-refs{display:grid;grid-template-columns:repeat(4,1fr);gap:5px}
.ind-refs figure{position:relative;margin:0;border:1px solid var(--line2);border-radius:5px;overflow:hidden;background:var(--card)}
.ind-refs figure.primary{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent) inset}
.ind-refs img{width:100%;aspect-ratio:1/1;object-fit:cover;display:block;cursor:zoom-in}
.ind-refs figcaption{font-size:9px;color:var(--muted);padding:2px 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ind-ref-pick,.ind-ref-del{position:absolute;top:3px;width:17px;height:17px;padding:0;border:1px solid rgba(255,255,255,.55);border-radius:4px;background:rgba(28,23,17,.46);color:#F6EEDC;font-size:11px;line-height:15px;cursor:pointer;display:grid;place-items:center;z-index:1}
.ind-ref-pick{left:3px}
.ind-ref-pick.on{background:var(--accent);border-color:var(--accent);color:#fff}
.ind-ref-del{right:3px;font-size:9px}
.ind-ref-pick[disabled],.ind-ref-del[disabled]{opacity:.45;cursor:not-allowed}

.ind-gen-actions{display:flex;align-items:center;gap:8px;margin:-2px 0 10px}
.ind-gen-actions .ind-gen-open{flex:1;width:auto;justify-content:center}
.ind-cancel{flex:none;color:#A6332A;border-color:#E2BEB8;background:#FBECEA}
.ind-gen-status{font-size:10.5px;color:var(--accent-deep);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.ind-gen-badge{position:absolute;right:4px;top:4px;font-size:9px;line-height:15px;padding:0 4px;border-radius:3px;background:#EAF1F5;color:#3C657C;border:1px solid #CADDE7}
.gen-dialog{width:560px}
.gen-body{padding:14px 16px;overflow-y:auto;display:flex;flex-direction:column;gap:10px;min-height:0}
.gen-status{display:flex;gap:8px;font-size:11px;line-height:1.5;color:var(--sub);background:#F7F3EA;border:1px solid var(--line2);border-radius:6px;padding:6px 8px}
.gen-status b{flex:0 0 40px;color:var(--muted);font-weight:500}
.gen-field{display:flex;flex-direction:column;gap:5px}
.gen-field label{font-size:11px;color:var(--sub)}
.gen-field textarea{width:100%;border:1px solid var(--line);border-radius:6px;background:#fff;padding:6px 8px;font:inherit;font-size:11.5px;color:var(--ink);outline:none;resize:vertical;min-height:72px}
.gen-slots{display:flex;gap:6px;flex-wrap:wrap}
.gen-slot{height:24px;padding:0 9px;border:1px solid var(--line);border-radius:5px;background:#fff;color:var(--sub);font-size:11px;cursor:pointer}
.gen-slot.on{background:var(--accent-soft);border-color:#D9BDB2;color:var(--accent-deep);font-weight:600}
.gen-slot.has:not(.on){border-style:dashed;color:var(--muted)}
.gen-slot i{font-style:normal;font-size:8.5px;margin-left:4px;color:var(--muted)}
.gen-slot[disabled]{opacity:.5;cursor:not-allowed}
.gen-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.gen-row label{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--sub)}
.gen-row input{width:128px;height:26px;border:1px solid var(--line);border-radius:5px;background:#fff;padding:0 7px;font:inherit;font-size:11.5px;color:var(--ink);outline:none}
.gen-row label.gen-size input{width:62px}
.gen-note{font-size:10.5px;line-height:1.55;color:var(--muted)}

.ind-mask{position:fixed;inset:0;z-index:80;background:rgba(20,17,12,.34);display:grid;place-items:center}
.ind-dialog{width:560px;max-height:82vh;background:var(--panel);border:1px solid var(--line);border-radius:10px;box-shadow:0 18px 50px rgba(0,0,0,.22);display:flex;flex-direction:column}
.ind-dialog-head{display:flex;align-items:center;padding:12px 14px;border-bottom:1px solid var(--line)}
.ind-dialog-head b{font-size:13px}
.ind-dialog-head .ind-mini{margin-left:auto}
.ind-form{display:grid;grid-template-columns:1fr 1fr;gap:10px 14px;padding:14px 16px;overflow-y:auto;min-height:0}
.ind-form label{display:flex;flex-direction:column;gap:4px;font-size:11px;color:var(--sub)}
.ind-form label.wide,.traits-editor{grid-column:1/-1}
.ind-form input,.ind-form select,.ind-form textarea{width:100%;border:1px solid var(--line);border-radius:6px;background:#fff;padding:6px 8px;font:inherit;font-size:11.5px;color:var(--ink);outline:none}
.ind-form input:focus,.ind-form select:focus,.ind-form textarea:focus{border-color:var(--accent)}
.ind-form textarea{resize:vertical}
.trait-row{display:flex;gap:6px;margin-bottom:4px}
.trait-row .ind-mini{flex:none}
.ind-dialog-foot{display:flex;justify-content:flex-end;gap:7px;padding:10px 14px;border-top:1px solid var(--line)}
.ind-confirm{width:400px}
.ind-confirm-body{padding:16px;font-size:12px;line-height:1.7;color:var(--sub)}
</style>