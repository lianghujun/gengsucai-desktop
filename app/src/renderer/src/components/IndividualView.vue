<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import UiIcon from './UiIcon.vue'
import { api } from '../ipc'
import { notify, state } from '../store'
import UiDialog from '../ui/UiDialog.vue'
import UiMenu from '../ui/UiMenu.vue'
import UiSelect from '../ui/UiSelect.vue'
import LibraryCategories from './LibraryCategories.vue'
import type { IndividualEntityType, IndividualInput, IndividualRecord, IndividualRef, IndividualViewKind } from '../../../shared/types'

const props = withDefaults(defineProps<{ detailOnly?: boolean; targetId?: number | null }>(), { detailOnly: false, targetId: null })
const emit = defineEmits<{ (e: 'close'): void; (e: 'meta', payload: { name: string; label: string; refs: number }): void }>()
const viewKinds: IndividualViewKind[] = ['head', 'front', 'back', 'side']
const kindLabel: Record<IndividualViewKind, string> = { head: '头部', front: '正面', back: '背面', side: '侧面' }
const typeLabel: Record<IndividualEntityType, string> = { person: '人物', animal: '动物', virtual: '虚拟角色', mascot: '吉祥物', prop: '道具', other: '其他' }
const ENTITY_OPTIONS = Object.entries(typeLabel).map(([value, label]) => ({ value, label }))
const statusLabel = { missing: '待补视图', draft: '待确认' }

const list = ref<IndividualRecord[]>([])
const detail = ref<IndividualRecord | null>(null)
const selectedId = ref<number | null>(null)
const q = computed({ get: () => state.individualKeyword, set: (v: string) => { state.individualKeyword = v } })
const typeFilter = ref<'all' | IndividualEntityType>('all')
const scope = computed(() => state.libraryCategory === 'prop' ? 'prop' : 'individual')
const inScope = (p: IndividualRecord): boolean => scope.value === 'prop' ? p.entityType === 'prop' : p.entityType !== 'prop'
const loading = ref(false)
const busy = ref(false)
const dragActive = ref(false)
const viewDeleteKind = ref<IndividualViewKind | null>(null)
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
  if (!inScope(p)) return false
  if (typeFilter.value !== 'all' && p.entityType !== typeFilter.value) return false
  const s = q.value.trim()
  return !s || [p.name, p.alias, p.description].some(v => (v || '').includes(s))
}))
const traitRows = computed(() => detail.value?.traits || [])
const refRows = computed(() => detail.value?.refs || [])
const primaryRef = computed(() => refRows.value.find(r => r.primary) || refRows.value[0] || null)
const activeRefIndex = ref(0)
const activeRefPosition = computed(() => refRows.value.length ? Math.min(activeRefIndex.value, refRows.value.length - 1) : 0)
const activeRef = computed(() => refRows.value[activeRefPosition.value] || null)
watch(primaryRef, ref => {
  const index = ref ? refRows.value.findIndex(r => r.id === ref.id) : -1
  if (index >= 0) activeRefIndex.value = index
})
watch(detail, record => {
  if (!props.detailOnly) return
  emit('meta', { name: record?.name || '', label: record ? typeLabel[record.entityType] : '', refs: record?.refs.length ?? 0 })
})
watch(refRows, rows => {
  if (activeRefIndex.value >= rows.length) activeRefIndex.value = Math.max(0, rows.length - 1)
})
const refFormat = computed(() => {
  const name = primaryRef.value?.sourceName || ''
  const ext = name.includes('.') ? name.split('.').pop() : ''
  return ext ? ext.toUpperCase() : '—'
})
function fmtBytes(bytes: number | null): string {
  if (!bytes) return '—'
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB'
  if (bytes < 1024) return bytes + ' B'
  return Math.round(bytes / 1024) + ' KB'
}

function fmtVoiceDuration(ms: number | null): string {
  if (ms == null) return '时长未知'
  return (ms / 1000).toFixed(1) + ' 秒'
}

function voiceSourceLabel(source: string): string {
  return source === 'voicebox' ? 'Voicebox 生成' : source === 'generated' ? '生成' : '本地导入'
}
const failedRefUrls = ref(new Set<string>())

function refImageKey(refItem: IndividualRef): string {
  return `${refItem.id}:${refItem.url || ''}`
}
function markRefImageFailed(refItem: IndividualRef): void {
  failedRefUrls.value = new Set(failedRefUrls.value).add(refImageKey(refItem))
}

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

let listSeq = 0
let detailSeq = 0
async function load(selectFirst = false): Promise<void> {
  const seq = ++listSeq
  const detailToken = ++detailSeq
  loading.value = true
  try {
    const items = await api.individualsList()
    if (seq !== listSeq) return
    list.value = items
    const current = detail.value?.id
    const currentRecord = items.find(p => p.id === current)
    if (currentRecord && inScope(currentRecord)) {
      const next = await api.individualGet(currentRecord.id)
      if (seq !== listSeq || detailToken !== detailSeq) return
      detail.value = next
    } else if (selectFirst) {
      const first = items.find(inScope) || null
      if (first) {
        const next = await api.individualGet(first.id)
        if (seq !== listSeq || detailToken !== detailSeq) return
        detail.value = next || first
      } else {
        detail.value = null
      }
      if (seq === listSeq) selectedId.value = first?.id ?? null
    } else {
      detail.value = null
      selectedId.value = null
    }
  } catch (e: any) {
    if (seq === listSeq) notify({ title: '个体/道具读取失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    if (seq === listSeq) loading.value = false
  }
}
function closePersonDetail(): void {
  if (props.detailOnly) { emit('close'); return }
  detail.value = null
  selectedId.value = null
}
async function applyIndividualTarget(): Promise<void> {
  const target = state.individualTargetId
  if (target == null) return
  state.individualTargetId = null
  const record = list.value.find(item => item.id === target)
  if (record && inScope(record)) await selectPerson(record)
}
function onDetailMenu(key: string): void {
  const person = detail.value
  if (!person) return
  if (key === 'copy') void api.individualCopyPath(person.id)
  else if (key === 'reveal') void api.individualReveal(person.id)
  else if (key === 'delete') askDelete()
}
async function selectPerson(p: IndividualRecord): Promise<void> {
  const token = ++detailSeq
  selectedId.value = p.id
  try {
    const next = await api.individualGet(p.id)
    if (token === detailSeq && selectedId.value === p.id) detail.value = next || p
  } catch {
    if (token === detailSeq && selectedId.value === p.id) detail.value = p
  }
}
watch(scope, async () => {
  typeFilter.value = 'all'
  detail.value = null
  selectedId.value = null
  await load(false)
  await applyIndividualTarget()
})
const descriptionDraft = ref('')
watch(() => [detail.value?.id, detail.value?.description], () => {
  descriptionDraft.value = detail.value?.description || ''
}, { immediate: true })
const voicePromptDraft = ref('')
watch(() => [detail.value?.id, detail.value?.voiceSpec?.prompt], () => {
  voicePromptDraft.value = detail.value?.voiceSpec?.prompt || ''
}, { immediate: true })

async function saveVoicePrompt(): Promise<void> {
  const person = detail.value
  if (!person) return
  const prompt = voicePromptDraft.value.trim()
  if (prompt === (person.voiceSpec?.prompt || '')) return
  busy.value = true
  try {
    const rec = await api.individualUpdate(person.id, {
      voiceSpec: { prompt: prompt || null }
    })
    if (rec) await applyRecord(rec, person.id)
  } catch (error: any) {
    notify({ title: '造声提示词保存失败', message: error?.message || '未知错误', kind: 'error' })
  } finally {
    busy.value = false
  }
}

async function saveDescription(): Promise<void> {
  const person = detail.value
  if (!person) return
  const description = descriptionDraft.value.trim()
  if (description === (person.description || '')) return
  busy.value = true
  try {
    const rec = await api.individualUpdate(person.id, { description })
    if (rec) await applyRecord(rec, person.id)
  } catch (error: any) {
    notify({ title: '描述保存失败', message: error?.message || '未知错误', kind: 'error' })
  } finally {
    busy.value = false
  }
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
    const rec = await api.individualUpdate(targetId, input)
    if (rec) { await applyRecord(rec, targetId); showForm.value = false; notify({ title: '个体已更新', message: rec.name, kind: 'success' }) }
  } catch (e: any) {
    notify({ title: '保存失败', message: e?.message || '未知错误', kind: 'error' })
  } finally { busy.value = false }
}

function askDelete(): void {
  if (!detail.value || busy.value.value) return
  deleteOpen.value = true
}
async function confirmDeleteIndividual(): Promise<void> {
  const person = detail.value
  if (!person) return
  busy.value = true
  try {
    await api.individualDelete(person.id)
    deleteOpen.value = false
    list.value = list.value.filter(item => item.id !== person.id)
    if (props.detailOnly) {
      detail.value = null
      selectedId.value = null
      emit('close')
    } else if (detail.value?.id === person.id) {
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

async function importVoice(): Promise<void> {
  if (!detail.value || busy.value) return
  const targetId = detail.value.id
  busy.value = true
  try {
    const rec = await api.individualVoiceImport(targetId)
    if (rec) {
      await applyRecord(rec, targetId)
      notify({ title: '音色参考已更新', message: fmtVoiceDuration(rec.voice?.durationMs ?? null), kind: 'success' })
    }
  } catch (e: any) {
    notify({ title: '声音导入失败', message: e?.message || '未知错误', kind: 'error' })
  } finally { busy.value = false }
}

async function clearVoice(): Promise<void> {
  if (!detail.value || busy.value) return
  const targetId = detail.value.id
  busy.value = true
  try {
    const rec = await api.individualVoiceClear(targetId)
    if (rec) {
      await applyRecord(rec, targetId)
      notify({ title: '音色参考已删除', kind: 'success', toast: '已删除音频' })
    }
  } catch (e: any) {
    notify({ title: '无法删除参考音频', message: e?.message || '未知错误', kind: 'error' })
  } finally { busy.value = false }
}

async function importView(kind: IndividualViewKind): Promise<void> {
  if (!detail.value || busy.value.value) return
  const targetId = detail.value.id
  busy.value = true
  try {
    const rec = await api.individualImportView(targetId, kind)
    if (rec) {
      await applyRecord(rec, targetId)
      notify({ title: '视图已更新', message: kindLabel[kind] + '视图已写入，并已解析新图', kind: 'success' })
    }
  } catch (e: any) {
    notify({ title: '视图导入失败', message: e?.message || '未知错误', kind: 'error' })
  } finally { busy.value = false }
}
function askDeleteView(kind: IndividualViewKind): void {
  if (busy.value) return
  viewDeleteKind.value = kind
}
async function confirmDeleteView(): Promise<void> {
  const kind = viewDeleteKind.value
  if (!detail.value || !kind) return
  const targetId = detail.value.id
  busy.value = true
  try {
    const rec = await api.individualDeleteView(targetId, kind)
    if (rec) await applyRecord(rec, targetId)
    viewDeleteKind.value = null
    notify({ title: '视图已删除', message: kindLabel[kind], kind: 'success' })
  } catch (e: any) {
    notify({ title: '无法删除视图', message: e?.message || '未知错误', kind: 'error' })
  } finally { busy.value = false }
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
    const rec = await api.individualUpdate(targetId, { name })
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
async function setPrimaryRef(refItem: IndividualRef): Promise<void> {
  if (!detail.value || refItem.primary || busy.value.value) return
  const targetId = detail.value.id
  busy.value = true
  try {
    const rec = await api.individualSetPrimaryRef(targetId, refItem.id)
    if (rec) {
      await applyRecord(rec, targetId)
      notify({ title: '已设为主参考图', message: '生成视图将优先使用这张图片。', kind: 'success' })
    }
  } catch (e: any) {
    notify({ title: '设为主参考失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    busy.value = false
  }
}
function askDeleteRef(refItem: IndividualRef): void {
  if (busy.value.value) return
  refDelete.value = refItem
}
async function confirmDeleteRef(): Promise<void> {
  const refItem = refDelete.value
  if (!detail.value || !refItem) return
  const targetId = detail.value.id
  refDelete.value = null
  busy.value = true
  try {
    const rec = await api.individualDeleteRef(targetId, refItem.id)
    if (rec) await applyRecord(rec, targetId)
    notify({ title: '参考图已删除', message: refItem.primary ? '已自动切换到剩余参考图。' : '个体参考图已更新。', kind: 'success' })
  } catch (e: any) {
    notify({ title: '删除参考图失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    busy.value = false
  }
}

async function pickNewImport(): Promise<void> {
  if (busy.value) return
  const paths = await api.individualPickImages()
  if (paths?.length) await prepareNewImport(paths)
}
async function prepareNewImport(paths: string[]): Promise<void> {
  if (!paths.length) return
  if (paths.length > 1) {
    importChoice.value = paths
    return
  }
  await importFiles(paths, null)
}
async function chooseImport(mode: 'single' | 'multiple'): Promise<void> {
  const paths = importChoice.value
  importChoice.value = null
  if (!paths) return
  if (mode === 'multiple') await importMany(paths)
  else await importFiles(paths, null)
}
async function importMany(paths: string[]): Promise<void> {
  if (busy.value) return
  busy.value = true
  const originId = detail.value?.id ?? null
  let created = 0
  let failed = 0
  let last: IndividualRecord | null = null
  try {
    const settled = await Promise.allSettled(paths.map(path => api.individualImport(null, [path], scope.value === 'prop' ? 'prop' : undefined)))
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
      message: `新建 ${created} 个${scope.value === 'prop' ? '道具' : '个体'}${failed ? `；失败 ${failed} 个` : ''}`,
      kind: failed ? 'warning' : 'success'
    })
  } catch (e: any) {
    notify({ title: '批量导入失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    busy.value = false
  }
}

async function importFiles(files: string[], targetId: number | null): Promise<void> {
  if (busy.value) return
  const originId = detail.value?.id ?? null
  busy.value = true
  try {
    const res = await api.individualImport(targetId, files, scope.value === 'prop' ? 'prop' : undefined)
    if (!res?.record) return
    const selected = detail.value?.id ?? null
    const shouldSelect = targetId != null ? selected === targetId : selected === originId
    if (shouldSelect) setDetail(res.record)
    else await load(false)
    notify({
      title: res.created ? (scope.value === 'prop' ? '道具已创建' : '个体已创建') : '参考图已导入',
      message: `参考图 ${res.refs || 0} 张`,
      kind: 'success'
    })
  } catch (e: any) {
    notify({ title: '导入失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    busy.value = false
  }
}

async function importRefsForDetail(): Promise<void> {
  if (!detail.value || busy.value) return
  const targetId = detail.value.id
  busy.value = true
  try {
    const res = await api.individualImportRefs(targetId)
    if (res?.record) await applyRecord(res.record, targetId)
    if (res?.count) notify({ title: '参考图已导入', message: `${res.count} 张`, kind: 'success' })
  } catch (e: any) {
    notify({ title: '导入参考图失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    busy.value = false
  }
}
function hasExternalFiles(e: DragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')
}
function onIndDragOver(e: DragEvent): void {
  e.preventDefault()
  e.stopPropagation()
  if (busy.value || !hasExternalFiles(e)) return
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
  if (busy.value || !hasExternalFiles(e)) return
  const files = Array.from(e.dataTransfer?.files || [])
  const paths = files.map(f => api.pathForFile(f)).filter(Boolean)
  if (!paths.length) {
    notify({ title: '没有可导入的图片', message: '请拖入 jpg/png/webp 等图片或包含图片的文件夹', kind: 'warning' })
    return
  }
  const expanded = await api.individualExpandImages(paths)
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
function viewOf(p: IndividualRecord, kind: IndividualViewKind) {
  return p.views.find(v => v.kind === kind) || null
}
function cardImage(p: IndividualRecord): string | null {
  const ref = p.refs.find(item => item.primary) || p.refs[0]
  if (ref?.url) return ref.url
  return (viewOf(p, 'head') || viewOf(p, 'front') || p.views[0])?.url || null
}
function glyph(p: IndividualRecord): string {
  return p.entityType === 'animal' ? '兽' : p.entityType === 'virtual' ? '虚' : p.entityType === 'mascot' ? '吉' : '人'
}
onMounted(async () => {
  document.addEventListener('keydown', onIndLightboxKey, true)
  window.addEventListener('individuals:changed', refreshIndividualsEvent)
  if (props.detailOnly) {
    await load(false)
    if (props.targetId != null) {
      const token = ++detailSeq
      const targetId = props.targetId
      const record = await api.individualGet(targetId).catch(() => null)
      if (record && token === detailSeq && props.targetId === targetId) setDetail(record)
    }
  } else {
    await load(true)
    await applyIndividualTarget()
  }
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onIndLightboxKey, true)
  window.removeEventListener('individuals:changed', refreshIndividualsEvent)
})
function refreshIndividualsEvent(): void { void load(false) }
watch(() => props.targetId, async id => {
  if (!props.detailOnly || id == null) return
  const token = ++detailSeq
  const record = await api.individualGet(id).catch(() => null)
  if (record && token === detailSeq && props.targetId === id) setDetail(record)
})
</script>

<template>
  <div class="individual-page" :class="{ 'no-detail': !detail, 'detail-only': props.detailOnly }" @dragover.prevent @drop.prevent>
    <aside v-if="!props.detailOnly" class="ind-rail">
      <div class="ind-rail-scroll">
        <LibraryCategories />
        <div class="ind-sec-head">{{ scope === 'prop' ? '道具库' : '个体库' }}</div>
                <template v-if="scope !== 'prop'">
          <div class="ind-sec-head">实体类型</div>
          <div class="ind-chips">
            <span class="ind-chip" :class="{ on: typeFilter === 'all' }" @click="typeFilter = 'all'">全部</span>
            <span v-for="t in (['person','animal','virtual','mascot','other'] as IndividualEntityType[])" :key="t" class="ind-chip" :class="{ on: typeFilter === t }" @click="typeFilter = t">{{ typeLabel[t] }}</span>
          </div>
        </template>
      </div>
    </aside>

    <section v-if="!props.detailOnly" class="ind-center" @dragover.stop.prevent="onIndDragOver" @dragleave="onIndDragLeave" @drop.stop.prevent="onIndDrop">
      <div class="ind-toolbar">
        <div>
          <h3>{{ scope === 'prop' ? '道具库' : '个体库' }}</h3><span class="ind-sub">头部 · 正面 · 背面 · 侧面</span>
        </div>
        <div class="ind-toolbar-right">
          <button class="ind-btn primary" :disabled="busy" @click="pickNewImport">{{ scope === 'prop' ? '新建道具' : '新建个体' }}</button>
        </div>
      </div>
      <div class="ind-grid">
        <div v-if="loading" class="ind-empty">正在读取个体/道具…</div>
        <div v-else-if="!filtered.length" class="ind-empty">{{ scope === 'prop' ? '还没有道具。点“新建道具”选择图片，导入后可在详情逐张管理参考图与四视图。' : '还没有个体。点“新建个体”选择图片或拖入图片，导入后可在详情逐张管理参考图与四视图。' }}</div>
        <article v-for="p in filtered" :key="p.id" class="ind-card" :class="{ on: selectedId === p.id }" @click="selectPerson(p)">
          <span class="ind-kind-badge">{{ scope === 'prop' ? '道具' : '个体' }}</span>
          <div class="ind-card-cover">
            <img v-if="cardImage(p)" :src="cardImage(p)!" alt="" />
            <div v-else class="ind-view-empty"><span>{{ glyph(p) }}</span></div>
          </div>
          <div class="ind-card-meta">
            <div class="ind-name"><span class="ind-card-title">{{ p.name }}</span><span class="ind-status" :class="p.status">{{ statusLabel[p.status] }}</span></div>
            <div class="ind-desc">{{ p.alias ? p.alias + ' · ' : '' }}{{ p.description || '暂无外观描述' }}</div>
            <div class="ind-type">{{ typeLabel[p.entityType] }}</div>
          </div>
        </article>
      </div>
      <div v-if="dragActive" class="drop-hint">
        <div><b>松开导入</b><span>视觉模型识别头部 / 正面 / 背面 / 侧面，并统一裁切</span></div>
      </div>
    </section>

    <div v-if="props.detailOnly && !detail" class="ind-empty-detail">正在打开个体…</div>

    <section v-if="detail && props.detailOnly" class="ind-idp">
      <section class="ind-stage">
        <div class="ind-hero-head">
          <div v-if="editingName" class="ind-detail-title">
            <input
              ref="nameInput"
              v-model="nameDraft"
              class="ui-field ind-name-input"
              maxlength="40"
              :disabled="nameSaving"
              @keydown.enter.prevent="saveName"
              @keydown.esc.prevent="cancelName"
              @blur="saveName"
            />
          </div>
          <div v-else class="ind-detail-title ind-name-view" title="点击改名" @click="startNameEdit">
            <span>{{ detail.name }}</span>
            <svg class="ind-name-pencil" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 2.5l2 2L5 13H3v-2z" /><path d="M10 4l2 2" /></svg>
          </div>
          <UiMenu :items="[{ key: 'copy', label: '复制路径' }, { key: 'reveal', label: '打开文件夹' }, { key: 'sep', label: '', separator: true }, { key: 'delete', label: '删除个体', danger: true }]" align="end" @select="onDetailMenu">
            <template #trigger><button class="ind-detail-more" title="更多操作" aria-label="更多操作"><UiIcon name="more" /></button></template>
          </UiMenu>
        </div>
        <div v-if="activeRef" class="ind-stage-frame">
          <div v-if="activeRef.url && !failedRefUrls.has(refImageKey(activeRef))" class="ind-stage-canvas">
            <div class="ind-stage-media">
              <img :src="activeRef.url" alt="" @error="markRefImageFailed(activeRef)" @click.stop="openIndLightbox(detail, 'ref:' + activeRefPosition)" />
              <button class="ind-ref-pick" :class="{ on: activeRef.primary }" :disabled="busy" :title="activeRef.primary ? '当前主参考图' : '设为主参考图'" :aria-label="activeRef.primary ? '当前主参考图' : '设为主参考图'" @click.stop="setPrimaryRef(activeRef)"><UiIcon name="star" /></button>
              <span class="ind-ref-count">{{ activeRefPosition + 1 }} / {{ refRows.length }}</span>
              <div v-if="refRows.length > 1" class="ind-ref-dots" role="tablist" aria-label="切换参考图">
                <button v-for="(r, i) in refRows" :key="r.id" class="ind-ref-dot" :class="{ on: i === activeRefPosition }" :aria-label="'第 ' + (i + 1) + ' 张参考图'" :aria-selected="i === activeRefPosition" @click.stop="activeRefIndex = i"></button>
              </div>
            </div>
          </div>
          <div v-else class="ind-stage-empty">图片暂不可用</div>
        </div>
        <div v-else class="ind-stage-empty">尚未导入参考图</div>
        <div class="asset-toolbar">
          <button class="asset-tool" :disabled="busy" @click="openEdit"><UiIcon name="edit" /><span>编辑资料</span></button>
          <button class="asset-tool" :disabled="busy" @click="importRefsForDetail"><UiIcon name="add" /><span>导入参考图</span></button>
          <button v-if="!detail.voice" class="asset-tool" :disabled="busy" @click="importVoice"><UiIcon name="add" /><span>添加参考音频</span></button>
          <button v-if="activeRef" class="asset-tool danger" :disabled="busy" @click="askDeleteRef(activeRef)"><UiIcon name="delete" /><span>删除参考图</span></button>
        </div>
      </section>

      <aside class="ind-views-col">
        <div class="ind-big-views">
          <div v-for="kind in viewKinds" :key="kind" class="ind-big-view">
            <div class="ind-big-img" :class="{ 'is-empty': !viewOf(detail, kind)?.url }">
              <img v-if="viewOf(detail, kind)?.url" :src="viewOf(detail, kind)!.url!" alt="" @click.stop="openIndLightbox(detail, 'view:' + kind)" />
              <div v-else class="ind-view-empty"><span>{{ kindLabel[kind] }} · 待补</span></div>
              <span v-if="viewOf(detail, kind)?.url" class="ind-view-label">{{ kindLabel[kind] }}</span>
              <span v-if="viewOf(detail, kind)?.source === 'generated'" class="ind-gen-badge">生成</span>
              <div class="ind-view-hover">
                <button class="ind-view-act" :disabled="busy" :title="viewOf(detail, kind) ? '替换视图' : '新增视图'" :aria-label="viewOf(detail, kind) ? '替换视图' : '新增视图'" @click.stop="importView(kind)"><UiIcon :name="viewOf(detail, kind) ? 'replace' : 'add'" /></button>
                <button v-if="viewOf(detail, kind)" class="ind-view-act danger" :disabled="busy" title="删除视图" aria-label="删除视图" @click.stop="askDeleteView(kind)"><UiIcon name="delete" /></button>
              </div>
            </div>
          </div>
        </div>
      </aside>

      <section class="asset-panel ind-panel ind-panel-info">
        <section class="asset-sec ind-cell-desc">
          <div class="asset-sec-head"><b>外观描述</b></div>
          <textarea
            v-model="descriptionDraft"
            class="ind-description ind-description-input"
            rows="1"
            placeholder="点击输入外观描述"
            :disabled="busy"
            @blur="saveDescription"
            @keydown.ctrl.enter.prevent="saveDescription"
            @keydown.esc.prevent="descriptionDraft = detail.description || ''; ($event.target as HTMLElement).blur()"
          ></textarea>
        </section>
        <section class="asset-sec ind-cell-voice">
          <div class="asset-sec-head"><b>音色参考</b><span class="ind-voice-hint">H3 建议 2–15 秒</span></div>
          <div v-if="detail.voice" class="ind-voice">
            <audio v-if="detail.voice.url" :src="detail.voice.url" controls preload="metadata"></audio>
            <div class="ind-voice-meta">
              <span>{{ fmtVoiceDuration(detail.voice.durationMs) }}</span>
              <span>{{ voiceSourceLabel(detail.voice.source) }}</span>
              <span v-if="detail.voice.note">{{ detail.voice.note }}</span>
            </div>
            <div class="ind-voice-actions">
              <button class="mini" :disabled="busy" @click="importVoice">更换参考音频</button>
              <button class="mini danger" :disabled="busy" @click="clearVoice">删除参考音频</button>
            </div>
          </div>
          <div v-else class="ind-note">尚未添加基础音色参考。角色会继承这段音色参考音频，H3 原生带声时使用。</div>
          <div class="ind-voice-spec">
            <div class="ind-sec-label">造声提示词</div>
            <textarea
              v-model="voicePromptDraft"
              class="ind-description ind-description-input"
              rows="3"
              placeholder="按六层写：身份（先写性别，再年龄段、职业气质）、音色、说话习惯、语言规范、起止控制、情绪基调"
              :disabled="busy"
              @blur="saveVoicePrompt"
              @keydown.ctrl.enter.prevent="saveVoicePrompt"
            ></textarea>
          </div>
        </section>
        <section v-if="traitRows.length" class="asset-sec ind-cell-traits">
          <div class="asset-sec-head"><b>外观特征</b></div>
          <div class="ind-traits">
            <div v-for="t in traitRows" :key="t.key" class="ind-trait"><span>{{ t.key }}</span><b>{{ t.value || '—' }}</b></div>
          </div>
        </section>
        <section v-if="primaryRef" class="asset-sec ind-cell-tech">
          <div class="asset-sec-head"><b>技术信息</b></div>
          <div class="ind-tech">
            <div class="ind-tech-item"><span>格式</span><b>{{ refFormat }}</b></div>
            <div class="ind-tech-item"><span>分辨率</span><b>{{ primaryRef.width && primaryRef.height ? primaryRef.width + ' × ' + primaryRef.height : '—' }}</b></div>
            <div class="ind-tech-item"><span>文件大小</span><b>{{ fmtBytes(primaryRef.bytes) }}</b></div>
          </div>
        </section>
      </section>
    </section>

    <aside v-if="detail && !props.detailOnly" class="ind-detail">
      <template v-if="detail">
        <div class="ind-detail-head">
          <div v-if="editingName" class="ind-detail-title">
            <input
              ref="nameInput"
              v-model="nameDraft"
              class="ui-field ind-name-input"
              maxlength="40"
              :disabled="nameSaving"
              @keydown.enter.prevent="saveName"
              @keydown.esc.prevent="cancelName"
              @blur="saveName"
            />
          </div>
          <div v-else class="ind-detail-title ind-name-view" title="点击改名" @click="startNameEdit">
            <span>{{ detail.name }}</span>
            <svg class="ind-name-pencil" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 2.5l2 2L5 13H3v-2z" /><path d="M10 4l2 2" /></svg>
          </div>
          <span class="ind-detail-head-actions">
            <UiMenu :items="[{ key: 'copy', label: '复制路径' }, { key: 'reveal', label: '打开文件夹' }, { key: 'sep', label: '', separator: true }, { key: 'delete', label: '删除个体', danger: true }]" align="end" @select="onDetailMenu">
              <template #trigger><button class="ind-detail-more" title="更多操作" aria-label="更多操作"><UiIcon name="more" /></button></template>
            </UiMenu>
            <button class="ind-detail-close" title="关闭详情" aria-label="关闭详情" @click="closePersonDetail"><UiIcon name="close" /></button>
          </span>
        </div>
        <div class="ind-detail-body">
          <div class="ind-section ind-ref-top">
            <template v-if="refRows.length && activeRef">
              <div class="ind-ref-slide">
                <img v-if="activeRef.url && !failedRefUrls.has(refImageKey(activeRef))" :src="activeRef.url" alt="" @error="markRefImageFailed(activeRef)" @click.stop="openIndLightbox(detail, 'ref:' + activeRefPosition)" />
                <div v-else class="ind-ref-slide-empty">图片暂不可用</div>
                <span v-if="refRows.length > 1" class="ind-ref-count">{{ activeRefPosition + 1 }} / {{ refRows.length }}</span>
                <button class="ind-ref-pick" :class="{ on: activeRef.primary }" :disabled="busy" :title="activeRef.primary ? '当前主参考图' : '设为主参考图'" :aria-label="activeRef.primary ? '当前主参考图' : '设为主参考图'" @click.stop="setPrimaryRef(activeRef)"><UiIcon name="star" /></button>
                <div v-if="refRows.length > 1" class="ind-ref-dots" role="tablist" aria-label="切换参考图">
                  <button v-for="(r, i) in refRows" :key="r.id" class="ind-ref-dot" :class="{ on: i === activeRefPosition }" :aria-label="'第 ' + (i + 1) + ' 张参考图'" :aria-selected="i === activeRefPosition" @click.stop="activeRefIndex = i"></button>
                </div>
              </div>
            </template>
            <div v-else class="ind-note">尚未导入参考图。</div>
            <div class="ind-ref-actions">
              <button class="ind-ref-act" :disabled="busy" title="编辑资料" aria-label="编辑资料" @click.stop="openEdit"><UiIcon name="edit" /></button>
              <button class="ind-ref-act" :disabled="busy" title="导入参考图" aria-label="导入参考图" @click.stop="importRefsForDetail"><UiIcon name="add" /></button>
              <button v-if="activeRef" class="ind-ref-act ind-ref-del" :disabled="busy" title="删除参考图" aria-label="删除参考图" @click.stop="askDeleteRef(activeRef)"><UiIcon name="delete" /></button>
            </div>
          </div>
          <div class="ind-section">
            <div class="ind-sec-label">四视图</div>
            <div class="ind-big-views">
              <div v-for="kind in viewKinds" :key="kind" class="ind-big-view">
                <div class="ind-big-img">
                  <img v-if="viewOf(detail, kind)?.url" :src="viewOf(detail, kind)!.url!" alt="" @click.stop="openIndLightbox(detail, 'view:' + kind)" />
                  <div v-else class="ind-view-empty"><span>{{ kindLabel[kind] }} · 待补</span></div>
                  <span v-if="viewOf(detail, kind)?.url" class="ind-view-label">{{ kindLabel[kind] }}</span>
                  <span v-if="viewOf(detail, kind)?.source === 'generated'" class="ind-gen-badge">生成</span>
                  <div class="ind-view-hover">
                    <button class="ind-view-act" :disabled="busy" :title="viewOf(detail, kind) ? '替换视图' : '新增视图'" :aria-label="viewOf(detail, kind) ? '替换视图' : '新增视图'" @click.stop="importView(kind)"><UiIcon :name="viewOf(detail, kind) ? 'replace' : 'add'" /></button>
                    <button v-if="viewOf(detail, kind)" class="ind-view-act danger" :disabled="busy" title="删除视图" aria-label="删除视图" @click.stop="askDeleteView(kind)"><UiIcon name="delete" /></button>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div class="ind-section">
            <div class="ind-sec-label">外观描述</div>
            <textarea
              v-model="descriptionDraft"
              class="ind-description ind-description-input"
              rows="1"
              placeholder="点击输入外观描述"
              :disabled="busy"
              @blur="saveDescription"
              @keydown.ctrl.enter.prevent="saveDescription"
              @keydown.esc.prevent="descriptionDraft = detail.description || ''; ($event.target as HTMLElement).blur()"
            ></textarea>
          </div>
          <div class="ind-section">
            <div class="ind-sec-label">音色参考 <span class="ind-voice-hint">H3 建议 2–15 秒</span></div>
            <div v-if="detail.voice" class="ind-voice">
              <audio v-if="detail.voice.url" :src="detail.voice.url" controls preload="metadata"></audio>
              <div class="ind-voice-meta">
                <span>{{ fmtVoiceDuration(detail.voice.durationMs) }}</span>
                <span>{{ voiceSourceLabel(detail.voice.source) }}</span>
                <span v-if="detail.voice.note">{{ detail.voice.note }}</span>
              </div>
              <div class="ind-voice-actions">
                <button class="mini" :disabled="busy" @click="importVoice">更换参考音频</button>
                <button class="mini danger" :disabled="busy" @click="clearVoice">删除参考音频</button>
              </div>
            </div>
            <div v-else class="ind-note">尚未添加基础音色参考。角色会继承这段音色参考音频，H3 原生带声时使用。</div>
            <button v-if="!detail.voice" class="mini accent ind-voice-add" :disabled="busy" @click="importVoice">添加参考音频</button>
            <div class="ind-voice-spec">
              <div class="ind-sec-label">造声提示词</div>
              <textarea
                v-model="voicePromptDraft"
                class="ind-description ind-description-input"
                rows="3"
                placeholder="按六层写：身份（先写性别，再年龄段、职业气质）、音色、说话习惯、语言规范、起止控制、情绪基调"
                :disabled="busy"
                @blur="saveVoicePrompt"
                @keydown.ctrl.enter.prevent="saveVoicePrompt"
              ></textarea>
            </div>
          </div>
          <div v-if="traitRows.length" class="ind-section">
            <div class="ind-sec-label">外观特征</div>
            <div class="ind-traits">
              <div v-for="t in traitRows" :key="t.key" class="ind-trait"><span>{{ t.key }}</span><b>{{ t.value || '—' }}</b></div>
            </div>
          </div>
          <div v-if="primaryRef" class="ind-section">
            <div class="ind-sec-label">技术信息</div>
            <div class="ind-tech">
              <span>格式 <b>{{ refFormat }}</b></span>
              <span>分辨率 <b>{{ primaryRef.width && primaryRef.height ? primaryRef.width + ' × ' + primaryRef.height : '—' }}</b></span>
              <span>文件大小 <b>{{ fmtBytes(primaryRef.bytes) }}</b></span>
            </div>
          </div>
        </div>
      </template>
      <div v-else class="ind-empty-detail">选择一个个体查看四视图</div>
    </aside>

    <UiDialog :open="!!showForm" title="编辑个体" content-class="ind-dialog" hide-header @update:open="v => { if (!v) showForm = false }">
        <div class="ind-dialog-head"><b>编辑个体</b><button class="ind-mini" @click="showForm = false">✕</button></div>
        <div class="ind-form">
          <label>名称<input v-model="form.name" class="ui-field" placeholder="例如：工匠甲、橘猫阿橘、虚拟角色小焰" /></label>
          <label>别名<input v-model="form.alias" class="ui-field" placeholder="外号、作品名或说明" /></label>
          <label>实体类型
            <UiSelect :model-value="form.entityType" :options="ENTITY_OPTIONS" @update:model-value="value => form.entityType = String(value) as IndividualEntityType" />
          </label>
          <label class="wide">外观描述<textarea v-model="form.description" class="ui-field" rows="2" placeholder="头部/体型/毛色或服装/标志物"></textarea></label>
          <label class="wide">授权/来源备注（可选）<input v-model="form.rights" class="ui-field" placeholder="参考图来源、授权说明；不会自动生成具体 IP 形象" /></label>
          <div class="wide traits-editor">
            <div class="ind-sec-label" style="margin-bottom:4px">特征字段</div>
            <div v-for="(t, i) in form.traits" :key="i" class="trait-row">
              <input v-model="t.key" class="ui-field" placeholder="字段，如年龄/物种" />
              <input v-model="t.value" class="ui-field" placeholder="值" />
              <button class="ind-mini" @click="removeTrait(i)">✕</button>
            </div>
            <button class="ind-mini" @click="addTrait">＋ 添加特征</button>
          </div>
        </div>
        <div class="modal-foot"><div class="modal-foot-actions"><button class="btn primary" :disabled="busy || !form.name.trim()" @click="saveForm">保存</button></div></div>    </UiDialog>
    <UiDialog :open="!!deleteOpen" title="删除个体" content-class="ind-dialog ind-confirm" hide-header @update:open="v => { if (!v) deleteOpen = false }">
        <div class="ind-dialog-head"><b>删除个体</b><button class="ind-mini" @click="deleteOpen = false">✕</button></div>
        <div class="ind-confirm-body">将删除「{{ detail?.name }}」及其四视图、参考图和生成记录，不能撤销。</div>
        <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="deleteOpen = false">取消</button><button class="btn danger-solid" :disabled="busy" @click="confirmDeleteIndividual">删除</button></div></div>    </UiDialog>
    <UiDialog :open="!!importChoice" title="批量导入图片" content-class="ind-dialog ind-confirm" hide-header @update:open="v => { if (!v) importChoice = null }">
        <div class="ind-dialog-head"><b>批量导入图片</b><button class="ind-mini" @click="importChoice = null">✕</button></div>
        <div class="ind-confirm-body">
          已选择 {{ importChoice.length }} 张图片。这些图片是同一个{{ scope === 'prop' ? '道具' : '个体' }}，还是每张图片分别建立{{ scope === 'prop' ? '道具' : '个体' }}？
          <div class="ind-note" style="padding:6px 0 0">按一个：合并为多张参考图；每张各建一个：每张图片生成一个独立{{ scope === 'prop' ? '道具' : '个体' }}。</div>
        </div>
        <div class="modal-foot">
          <div class="modal-foot-actions">
            <button class="btn" @click="chooseImport('multiple')">每张各建一个</button>
            <button class="btn primary" @click="chooseImport('single')">按一个{{ scope === 'prop' ? '道具' : '个体' }}</button>
          </div>
        </div>    </UiDialog>
    <UiDialog v-if="refDelete" :open="!!refDelete" title="删除参考图" content-class="ind-dialog ind-confirm" hide-header @update:open="v => { if (!v) refDelete = null }">
        <div class="ind-dialog-head"><b>删除参考图</b><button class="ind-mini" @click="refDelete = null">✕</button></div>
        <div class="ind-confirm-body">
          将删除这张参考图，不能撤销。
          <template v-if="refDelete.primary">它是当前主参考，删除后会自动改用剩余参考图。</template>
        </div>
        <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="refDelete = null">取消</button><button class="btn danger-solid" :disabled="busy" @click="confirmDeleteRef">删除</button></div></div>    </UiDialog>
    <UiDialog :open="viewDeleteKind != null" title="删除视图" content-class="ind-dialog ind-confirm" hide-header @update:open="v => { if (!v) viewDeleteKind = null }">
        <div class="ind-dialog-head"><b>删除视图</b><button class="ind-mini" @click="viewDeleteKind = null">✕</button></div>
        <div class="ind-confirm-body">将删除 {{ viewDeleteKind ? kindLabel[viewDeleteKind] : '' }} 视图及其图片文件，不能撤销。</div>
        <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="viewDeleteKind = null">取消</button><button class="btn danger-solid" :disabled="busy" @click="confirmDeleteView">删除</button></div></div>
    </UiDialog>
    <UiDialog :open="!!indCurrent" title="图片预览" content-class="lightbox-dialog" overlay-class="lightbox-mask" hide-header @update:open="value => { if (!value) indLightbox = null }">
      <div v-if="indCurrent" class="lb-stage">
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
      <button v-if="indCurrent" class="lb-close" title="关闭（Esc）" aria-label="关闭" @click="indLightbox = null">×</button>
    </UiDialog>
    </div>
</template>

<style scoped>
.individual-page.detail-only{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--paper);container-type:inline-size}
.ind-idp{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) clamp(352px,38%,560px);gap:14px;padding:0 18px 18px;align-items:stretch;align-content:start;overflow-y:auto;scrollbar-width:none}
.ind-stage{position:relative;min-width:0;background:transparent;border:0;box-shadow:none;overflow:visible;display:flex;flex-direction:column;padding:0}
.ind-hero-head{display:flex;align-items:center;gap:8px;min-height:30px;padding:0 2px 10px;flex:none}
.ind-hero-head>div:first-child{flex:1;min-width:0}
.ind-hero-head .ind-detail-more{margin-left:auto}
.ind-hero-head .ind-name-input{font-size:14px;height:28px}
.ind-stage-frame{display:flex;align-items:center;justify-content:center;min-height:0;flex:1}
.ind-stage-canvas{position:relative;display:flex;justify-content:center;width:100%}
.ind-stage-media{position:relative;display:block;width:auto;max-width:100%;line-height:0}
.ind-stage-media>img{display:block;width:auto;height:auto;max-width:100%;max-height:min(52vh,520px);object-fit:contain;cursor:zoom-in;border-radius:14px;background:var(--surface-2);border:1px solid var(--line2);box-shadow:var(--shadow-card)}
.ind-stage-empty{display:grid;place-items:center;padding:80px 0;color:var(--muted);font-size:12px;width:100%;border:1px dashed var(--line-strong);border-radius:14px;background:var(--surface-2)}
.ind-stage .asset-toolbar{position:static;left:auto;bottom:auto;transform:none;margin:12px auto 0;width:max-content;max-width:100%;padding:4px;border:1px solid var(--line2);border-radius:12px;background:var(--card);box-shadow:var(--shadow-1)}
.ind-stage .asset-tool{height:28px;font-size:12px}
.ind-stage .asset-tool:hover{background:var(--surface-2);color:var(--ink);box-shadow:none}
.ind-panel{border-radius:var(--radius-xl);overflow:visible;min-height:auto;box-shadow:var(--shadow-card)}
.ind-views-col{min-width:0;display:flex;flex-direction:column}
.ind-views-col .ind-big-views{flex:1;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:repeat(2,minmax(0,1fr));gap:12px}
.ind-views-col .ind-big-view{display:flex;min-width:0;min-height:112px}
.ind-views-col .ind-big-img{flex:1;width:100%;height:auto;min-height:0;aspect-ratio:auto;border-radius:14px;border:1px solid var(--line2);background:var(--card);box-shadow:var(--shadow-card);transition:box-shadow .18s,border-color .18s,background .18s}
.ind-views-col .ind-big-img:hover{box-shadow:var(--shadow-2);border-color:var(--line-strong)}
.ind-views-col .ind-big-img.is-empty{background:var(--surface-2);box-shadow:none;border:1px dashed var(--line-strong)}
.ind-views-col .ind-big-img.is-empty:hover{border-color:var(--ink);box-shadow:none}
.ind-views-col .ind-big-img.is-empty:hover .ind-view-empty{color:var(--ink)}
.ind-views-col .ind-big-img.is-empty .ind-view-empty{background:transparent}
.ind-panel-info{grid-column:1 / -1;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:stretch}
.ind-panel-info .asset-sec{padding:16px 18px;gap:10px}
.ind-panel-info .asset-sec-head b{font-size:13px}
.ind-panel-info .asset-sec{box-shadow:none}
.ind-cell-desc{grid-column:1;grid-row:1}
.ind-cell-desc .ind-description-input{flex:1;height:auto}
.ind-cell-voice{grid-column:2;grid-row:1}
.ind-cell-traits{grid-column:1;grid-row:2}
.ind-cell-tech{grid-column:2;grid-row:2}
.ind-cell-voice{box-shadow:inset 1px 0 0 var(--line)!important}
.ind-cell-traits{box-shadow:inset 0 1px 0 var(--line)!important}
.ind-cell-tech{box-shadow:inset 1px 1px 0 var(--line)!important}
@container (max-width: 760px){
  .ind-idp{grid-template-columns:minmax(0,1fr);padding:0 10px 12px;gap:10px;align-items:start}
  .ind-views-col .ind-big-views{flex:none;grid-template-rows:none}
  .ind-views-col .ind-big-view{min-height:0}
  .ind-views-col .ind-big-img{flex:none;height:auto;aspect-ratio:4/3}
  .ind-panel-info{grid-template-columns:minmax(0,1fr)}
  .ind-panel-info .asset-sec{grid-column:auto;grid-row:auto;box-shadow:none!important}
  .ind-panel-info .asset-sec + .asset-sec{box-shadow:inset 0 1px 0 var(--line)!important}
}
.ind-stage:hover .ind-ref-pick{opacity:1;pointer-events:auto}
.ind-panel .ind-voice-hint{margin-left:auto;font-weight:400;color:var(--muted);font-size:11px}
.ind-panel-info .ind-note{padding:0}
.individual-page{display:grid;grid-template-columns:248px minmax(0,1fr) 400px;min-height:0;background:var(--paper);position:relative}
.ind-rail{background:var(--panel);border-right:1px solid var(--line);padding:10px 10px 6px;display:flex;flex-direction:column;min-height:0;overflow:hidden}
.ind-rail-scroll{overflow-y:auto;scrollbar-width:none;min-height:0}
.ind-rail-scroll::-webkit-scrollbar{display:none}
.ind-sec-head{font-size:11px;font-weight:500;color:var(--muted);letter-spacing:0;padding:10px 8px 5px}
.ind-chips{display:flex;flex-wrap:wrap;gap:5px;padding:3px 8px 7px}
.ind-chip{font-size:12px;line-height:22px;height:26px;padding:0 8px;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--sub);cursor:pointer;white-space:nowrap}
.ind-chip.on{background:var(--accent-soft);border-color:var(--accent-border);color:var(--accent-deep);font-weight:600}
.ind-note{font-size:11.5px;line-height:1.65;color:var(--muted);padding:0}
.ind-voice{display:flex;flex-direction:column;gap:7px;padding:0;border:0;border-radius:0;background:transparent}
.ind-voice audio{width:100%;height:30px}
.ind-voice-meta{display:flex;gap:8px;flex-wrap:wrap;font-size:11px;color:var(--muted)}
.ind-voice-actions{display:flex;gap:6px;justify-content:flex-start}
.ind-voice-add{align-self:flex-start;margin:0}
.ind-voice-spec{margin-top:10px}
.ind-voice-hint{float:right;font-weight:400;color:var(--muted);font-size:11px}

.ind-center{display:flex;flex-direction:column;min-width:0;min-height:0;background:var(--paper);position:relative}
.ind-toolbar{height:44px;display:flex;align-items:center;gap:10px;padding:0 16px;border-bottom:1px solid var(--line);background:var(--paper);flex:none}
.ind-toolbar h3{display:inline;font-size:13px;font-weight:600}
.ind-sub{font-size:11px;color:var(--muted);margin-left:6px}
.ind-toolbar-right{margin-left:auto;display:flex;align-items:center;gap:8px}

.ind-btn{height:30px;padding:0 10px;border:1px solid var(--line-strong);border-radius:6px;background:var(--card);color:var(--ink);font-size:12px;cursor:pointer}
.ind-btn.primary{background:var(--primary);border-color:var(--primary);color:var(--primary-fg)}
.ind-btn[disabled]{color:var(--muted);background:var(--surface-2);cursor:not-allowed}
.ind-btn.danger{color:var(--danger);border-color:transparent;background:transparent}
.ind-grid{flex:1;min-height:0;overflow-y:auto;padding:12px 16px 16px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;align-content:start;scrollbar-width:none}
.ind-empty{grid-column:1/-1;padding:36px 8px;text-align:center;color:var(--muted);font-size:12px}
.ind-card{position:relative;border:1px solid var(--line);background:var(--card);border-radius:12px;padding:8px;cursor:pointer;min-width:0;box-shadow:var(--shadow-card);transition:border-color .12s,box-shadow .18s,transform .18s}
.ind-card:hover{border-color:var(--line-strong);background:var(--card);box-shadow:var(--shadow-2);transform:translateY(-2px)}
.ind-kind-badge{position:absolute;left:12px;top:12px;z-index:2;height:18px;padding:0 6px;border-radius:6px;background:rgba(13,14,16,.62);color:#F8FAFC;font-size:11px;line-height:18px;pointer-events:none}
.ind-card:hover{border-color:var(--line)}
.ind-card.on{border-color:var(--ink);box-shadow:0 0 0 1px var(--ink) inset}
.ind-card-cover{position:relative;aspect-ratio:16/9;border-radius:12px;overflow:hidden;background:var(--line2)}
.ind-card-cover img{width:100%;height:100%;object-fit:cover;display:block;cursor:zoom-in}
.ind-view-empty{width:100%;height:100%;display:grid;place-items:center;color:var(--muted);font-size:12px;background:var(--surface-2)}
.ind-card-meta{padding:6px 2px 0}
.ind-name{display:flex;align-items:center;gap:6px;min-width:0;font-size:13px;font-weight:600}
.ind-card-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ind-status{font-size:11px;line-height:16px;padding:0 4px;border-radius:6px;margin-left:auto;font-weight:400;border:1px solid var(--line);color:var(--muted)}
.ind-status.missing{color:var(--warn);border-color:var(--warning-border);background:var(--warn-soft)}
.ind-desc{font-size:11px;color:var(--muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ind-type{display:inline-block;margin-top:5px;font-size:11px;line-height:17px;padding:0 5px;border-radius:6px;background:var(--accent-soft);color:var(--accent-deep)}
.ind-detail{background:var(--panel);border-left:1px solid var(--line);display:flex;flex-direction:column;min-height:0}
.ind-detail-head{padding:11px 68px 9px 16px;border-bottom:1px solid var(--line);flex:none;position:relative}
.ind-detail-head-actions{position:absolute;top:9px;right:12px;display:flex;gap:2px}
.ind-detail-more,.ind-detail-close{width:26px;height:26px;border:0;border-radius:6px;background:transparent;color:var(--muted);font-size:14px;line-height:1;cursor:pointer;padding:0}
.ind-detail-more:hover,.ind-detail-close:hover{background:var(--surface-2);color:var(--ink)}
.ind-detail-title{font-size:15px;font-weight:600;line-height:1.45}
.ind-name-view{display:flex;align-items:center;gap:5px;cursor:text;border-radius:6px;padding:1px 4px;margin:-1px -4px;min-width:0}
.ind-name-view:hover{background:var(--surface-2)}
.ind-name-view span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ind-name-pencil{flex:none;color:var(--muted);opacity:0;transition:opacity .12s}
.ind-name-view:hover .ind-name-pencil{opacity:1}
.ind-name-input{padding:0 7px;font-size:15px;font-weight:600;border-color:var(--accent)}
.ind-detail-body{flex:1;min-height:0;overflow-y:auto;padding:12px 16px 14px;scrollbar-width:none}
.ind-section{margin-bottom:13px}
.ind-sec-label{font-size:11px;letter-spacing:0;color:var(--muted);font-weight:500;margin-bottom:6px}
.ind-description{font-size:12px;line-height:1.6;color:var(--sub);border:1px solid var(--line2);border-radius:6px;background:var(--card);padding:8px 10px;white-space:pre-wrap;word-break:break-word;user-select:text;cursor:text}
.ind-description-input{display:block;width:100%;min-height:40px;max-height:180px;resize:vertical;font:inherit;font-size:12.5px;line-height:1.65;color:var(--ink);outline:none;field-sizing:content;background:var(--card);border:1px solid var(--line-input);border-radius:10px;padding:10px 12px;transition:border-color .14s,background .14s,box-shadow .14s}
.ind-description-input:hover{border-color:var(--line-input-hover)}
.ind-description-input:focus{border-color:var(--accent);background:var(--card);box-shadow:0 0 0 2px var(--accent-soft)}
.ind-description-input::placeholder{color:var(--muted)}
.ind-description-input:disabled{opacity:.6}
.ind-big-views{display:grid;grid-template-columns:repeat(2,1fr);gap:7px}
.ind-big-view{min-width:0}
.ind-big-img{position:relative;aspect-ratio:1/1.08;border-radius:12px;overflow:hidden;background:var(--line2);border:1px solid var(--line2)}
.ind-big-img img{width:100%;height:100%;object-fit:cover;display:block;cursor:zoom-in}
.ind-view-label{position:absolute;left:4px;bottom:4px;font-size:11px;line-height:14px;padding:0 4px;border-radius:6px;color:#F8FAFC;background:rgba(15,23,42,.62)}
.ind-gen-badge{position:absolute;right:6px;bottom:6px;font-size:11px;line-height:16px;padding:0 5px;border-radius:6px;background:rgba(15,23,42,.62);color:#F8FAFC}
.ind-view-hover{position:absolute;right:8px;top:8px;display:flex;gap:6px;opacity:0;transition:opacity .12s}
.ind-big-img:hover .ind-view-hover,.ind-big-img:focus-within .ind-view-hover{opacity:1}
.ind-view-act{width:26px;height:26px;padding:0;border:1px solid var(--line2);border-radius:50%;background:var(--card);color:var(--ink);display:grid;place-items:center;cursor:pointer;box-shadow:var(--shadow-card);transition:color .12s,border-color .12s,background .12s}
.ind-view-act:hover{color:var(--ink);border-color:var(--line-strong);background:var(--card)}
.ind-view-act.danger:hover{color:var(--danger);border-color:var(--danger-border);background:var(--danger-soft)}
.ind-view-act[disabled]{opacity:.45;cursor:not-allowed}
.ind-big-img:hover .ind-gen-badge{opacity:0}
[data-theme="dark"] .ind-name-view:hover{background:var(--surface-2)}
.ind-mini{height:26px;padding:0 8px;font-size:12px;border:1px solid var(--line-strong);border-radius:6px;background:var(--card);color:var(--sub);cursor:pointer;white-space:nowrap}
.ind-mini:hover{border-color:var(--accent-border);color:var(--ink)}
.ind-mini.primary{background:var(--accent);border-color:var(--accent);color:#fff}
.ind-mini.danger{color:var(--danger)}
.ind-mini[disabled]{opacity:.45;cursor:not-allowed}
.ind-traits{display:grid;grid-template-columns:1fr 1fr;gap:10px 16px;border:0;border-radius:0;background:transparent;padding:0}
.ind-trait{display:flex;flex-direction:column;gap:3px;min-width:0;font-size:12px;color:var(--sub)}
.ind-trait span{color:var(--muted);font-size:11px}
.ind-trait b{color:var(--ink);font-weight:500;overflow-wrap:anywhere}
.ind-empty-detail{padding:46px 20px;text-align:center;color:var(--muted);font-size:12px}
@media (max-width:1180px){.individual-page .ind-grid{grid-template-columns:minmax(0,1fr)}}
.ind-ref-top{position:relative}
.ind-ref-slide{position:relative;aspect-ratio:16/9;border:1px solid var(--line2);border-radius:12px;overflow:hidden;background:#0E0B08}
.ind-ref-slide img{width:100%;height:100%;object-fit:contain;display:block;cursor:zoom-in}
.ind-ref-slide-empty{width:100%;height:100%;display:grid;place-items:center;color:rgba(248,250,252,.7);font-size:11px;background:var(--surface-2)}
.ind-ref-count{position:absolute;left:8px;bottom:8px;height:22px;padding:0 8px;border-radius:8px;background:rgba(13,14,16,.56);backdrop-filter:blur(6px);color:#F8FAFC;font-size:11px;display:flex;align-items:center;pointer-events:none}
.ind-ref-dots{position:absolute;left:50%;bottom:8px;transform:translateX(-50%);display:flex;gap:2px;padding:4px 6px;border-radius:12px;background:rgba(13,14,16,.38);backdrop-filter:blur(2px)}
.ind-ref-dot{width:18px;height:18px;border:0;background:transparent;padding:0;display:grid;place-items:center;cursor:pointer}
.ind-ref-dot::after{content:"";width:7px;height:7px;border-radius:50%;background:rgba(255,255,255,.45);transition:background .12s}
.ind-ref-dot.on::after{background:#fff}
.ind-ref-dot:hover::after{background:rgba(255,255,255,.72)}
.ind-ref-pick{position:absolute;top:8px;width:26px;height:26px;padding:0;border:0;border-radius:6px;background:rgba(13,14,16,.74);color:#fff;font-size:13px;line-height:1;cursor:pointer;display:grid;place-items:center;z-index:1;opacity:0;pointer-events:none;transition:opacity .12s}
.ind-ref-slide:hover .ind-ref-pick,.ind-ref-slide:focus-within .ind-ref-pick,.ind-ref-pick:focus-visible{opacity:1;pointer-events:auto}
.ind-ref-pick.on{opacity:1;pointer-events:auto}
.ind-ref-pick{left:8px}
.ind-ref-actions{position:absolute;right:8px;top:8px;display:flex;gap:4px;z-index:2;opacity:0;pointer-events:none;transition:opacity .12s}
.ind-ref-top:hover .ind-ref-actions,.ind-ref-top:focus-within .ind-ref-actions,.ind-ref-act:focus-visible{opacity:1;pointer-events:auto}
.ind-ref-act{width:26px;height:26px;padding:0;border:0;border-radius:6px;background:rgba(13,14,16,.74);color:#fff;display:grid;place-items:center;cursor:pointer}
.ind-ref-act svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.ind-ref-act:hover{background:rgba(13,14,16,.92)}
.ind-ref-act.ind-ref-del:hover{background:rgba(220,38,38,.86)}
.ind-ref-act[disabled]{opacity:.45;cursor:not-allowed}
@media (hover:none){.ind-ref-actions{opacity:1;pointer-events:auto}}
.ind-ref-pick.on{background:var(--ink);color:var(--card)}
.ind-ref-pick[disabled]{opacity:.45;cursor:not-allowed}
@media (hover:none){.ind-ref-pick{opacity:1;pointer-events:auto}}
.ind-tech{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;border:0;border-radius:0;background:transparent;padding:0}
.ind-tech-item{display:flex;flex-direction:column;gap:3px;min-width:0;font-size:12px;color:var(--muted)}
.ind-tech-item span{font-size:11px}
.ind-tech-item b{font-weight:500;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

.ind-dialog-head{display:flex;align-items:center;padding:12px 14px;border-bottom:1px solid var(--line)}
.ind-dialog-head b{font-size:13px}
.ind-dialog-head .ind-mini{margin-left:auto}
.ind-form{display:grid;grid-template-columns:1fr 1fr;gap:10px 14px;padding:14px 16px;overflow-y:auto;min-height:0}
.ind-form label{display:flex;flex-direction:column;gap:4px;font-size:11px;color:var(--sub)}
.ind-form label.wide,.traits-editor{grid-column:1/-1}
.ind-form textarea{resize:vertical}
.trait-row{display:flex;gap:6px;margin-bottom:4px}
.trait-row .ind-mini{flex:none}
.ind-confirm-body{padding:16px;font-size:12px;line-height:1.7;color:var(--sub)}
</style>