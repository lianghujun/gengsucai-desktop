<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import UiIcon from './UiIcon.vue'
import { api, ipcErrorMessage } from '../ipc'
import { notify, state } from '../store'
import UiDialog from '../ui/UiDialog.vue'
import UiMenu from '../ui/UiMenu.vue'
import LibraryCategories from './LibraryCategories.vue'
import LockToggle from './LockToggle.vue'
import VoiceAudioBar from './VoiceAudioBar.vue'
import type { IndividualRecord, IndividualRef, IndividualViewKind, TraitItem } from '../../../shared/types'

const props = withDefaults(defineProps<{ detailOnly?: boolean; targetId?: number | null }>(), { detailOnly: false, targetId: null })
const emit = defineEmits<{ (e: 'close'): void; (e: 'meta', payload: { name: string; label: string; refs: number; kind: 'individual' | 'prop' }): void }>()
const viewKinds: IndividualViewKind[] = ['head', 'front', 'back', 'side']
const kindLabel = computed<Record<IndividualViewKind, string>>(() => detail.value?.kind === 'prop'
  ? { head: '主视图', front: '正面', back: '背面', side: '侧面' }
  : { head: '头部', front: '正面', back: '背面', side: '侧面' })
const editTitle = computed(() => detail.value?.kind === 'prop' ? '编辑道具' : '编辑个体')
const statusLabel = { missing: '待补视图', draft: '待确认' }

const list = ref<IndividualRecord[]>([])
const detail = ref<IndividualRecord | null>(null)
const selectedId = ref<number | null>(null)
const q = computed({ get: () => state.individualKeyword, set: (v: string) => { state.individualKeyword = v } })
const scope = computed(() => state.libraryCategory === 'prop' ? 'prop' : 'individual')
const inScope = (p: IndividualRecord): boolean => scope.value === 'prop' ? p.kind === 'prop' : p.kind !== 'prop'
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
const voiceClearOpen = ref(false)
const importChoice = ref<string[] | null>(null)
const editId = ref<number | null>(null)
const editingName = ref(false)
const nameDraft = ref('')
const nameSaving = ref(false)
const nameInput = ref<HTMLInputElement | null>(null)
const form = ref<{ name: string; alias: string; kind: IndividualRecord['kind']; rights: string }>({ name: '', alias: '', kind: 'individual', rights: '' })

const filtered = computed(() => list.value.filter(p => {
  if (!inScope(p)) return false
  const s = q.value.trim()
  return !s || [p.name, p.alias, p.description, ...p.traits.flatMap(t => [t.key, t.value])].some(v => (v || '').includes(s))
}))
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
  emit('meta', { name: record?.name || '', label: record ? (record.kind === 'prop' ? '道具' : '个体') : '', refs: record?.refs.length ?? 0, kind: record?.kind === 'prop' ? 'prop' : 'individual' })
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
  detail.value = null
  selectedId.value = null
  await load(false)
  await applyIndividualTarget()
})
const descriptionDraft = ref('')
watch(() => [detail.value?.id, detail.value?.description], () => {
  descriptionDraft.value = detail.value?.description || ''
}, { immediate: true })
const traitDraft = ref<TraitItem[]>([])
watch(() => [detail.value?.id, detail.value?.traits], () => {
  traitDraft.value = (detail.value?.traits || []).map(item => ({ ...item }))
}, { immediate: true, deep: true })
const traitsDirty = computed(() => {
  const current = traitDraft.value.map(item => ({ key: item.key.trim(), value: item.value.trim() })).filter(item => item.key)
  return JSON.stringify(current) !== JSON.stringify(detail.value?.traits || [])
})
const voicePromptDraft = ref('')
watch(() => [detail.value?.id, detail.value?.voiceSpec?.prompt], () => {
  voicePromptDraft.value = detail.value?.voiceSpec?.prompt || ''
}, { immediate: true })
const analysisStarting = ref(false)
const analysisConfirmOpen = ref(false)
const analysisTask = computed(() => {
  const id = detail.value?.id
  if (id == null) return null
  return state.tasks.find((task: any) => task && task.kind === 'analysis' && task.individualId === id && (task.status === 'queued' || task.status === 'running')) || null
})
const analyzing = computed(() => !!analysisTask.value || analysisStarting.value)
const hasAnalysisImage = computed(() => {
  const person = detail.value
  if (!person) return false
  return person.refs.length > 0 || person.views.some(view => !!view.relPath)
})
const hasAnalysisFeatures = computed(() => (detail.value?.traits?.length || 0) > 0 || traitDraft.value.some(item => item.key.trim()))
const isIndividualTarget = computed(() => detail.value?.kind === 'individual')
const hasViewsContent = computed(() => !!detail.value?.views.some(view => !!view.relPath))
const hasVoicePromptContent = computed(() => !!detail.value?.voiceSpec?.prompt?.trim() || !!voicePromptDraft.value.trim())
const hasMediaContent = computed(() => {
  const person = detail.value
  if (!person) return false
  if (person.kind === 'prop') return hasViewsContent.value
  return !!person.voice || hasVoicePromptContent.value || hasViewsContent.value
})
const hasAnalysisContent = computed(() => hasAnalysisFeatures.value || !!detail.value?.description?.trim() || !!descriptionDraft.value.trim() || hasMediaContent.value)
const allAnalysisLocked = computed(() => {
  const person = detail.value
  if (!person) return false
  const base = !!person.descriptionLocked && !!person.traitsLocked
  if (person.kind === 'prop') return base && !!person.viewsLocked
  return base && !!person.voiceSpecLocked && !!person.voiceLocked && !!person.viewsLocked
})
const unlockedAnalysisLabels = computed(() => {
  const person = detail.value
  if (!person) return []
  const labels: string[] = []
  if (!person.descriptionLocked) labels.push('描述')
  if (!person.traitsLocked) labels.push('特征')
  if (person.kind === 'prop') {
    if (!person.viewsLocked) labels.push('四视图')
    return labels
  }
  if (isIndividualTarget.value) {
    if (!person.voiceSpecLocked) labels.push('造声提示词')
    if (!person.voiceLocked) labels.push('音色参考')
    if (!person.viewsLocked) labels.push('四视图')
  }
  return labels
})
const analysisBlocked = computed(() => !detail.value || analyzing.value || !hasAnalysisImage.value || allAnalysisLocked.value)
const reanalysisReplaces = computed(() => {
  const person = detail.value
  if (!person) return false
  const hasDescription = !!person.description?.trim() || !!descriptionDraft.value.trim()
  if (!person.traitsLocked && hasAnalysisFeatures.value) return true
  if (!person.descriptionLocked && hasDescription) return true
  if (!person.viewsLocked && hasViewsContent.value) return true
  if (!isIndividualTarget.value) return false
  if (!person.voiceSpecLocked && hasVoicePromptContent.value) return true
  if (!person.voiceLocked && !!person.voice) return true
  return false
})
const analysisButtonLabel = computed(() => {
  const task = analysisTask.value
  if (task) return task.status === 'queued' ? '排队中…' : '分析中…'
  if (analysisStarting.value) return '提交中…'
  return hasAnalysisContent.value ? '重新分析' : '一键分析'
})
const analysisButtonTitle = computed(() => {
  const task = analysisTask.value
  if (task) return `${task.detail || '元素分析'} · ${task.progress || 0}%`
  if (analyzing.value) return '正在提交分析'
  const person = detail.value
  if (!person) return '选择对象后再分析'
  if (!hasAnalysisImage.value) return '先导入参考图或四视图'
  if (allAnalysisLocked.value) {
    if (person.kind === 'prop') return '描述、特征与四视图均已锁定，解锁后再分析'
    return isIndividualTarget.value
      ? '描述、特征、造声提示词、音色参考与四视图均已锁定，解锁后再分析'
      : '描述与特征均已锁定，解锁后再分析'
  }
  const labelText = unlockedAnalysisLabels.value.join('、')
  if (reanalysisReplaces.value) return `重新分析：按锁定状态更新未锁定的${labelText}`
  if (person.kind === 'prop') {
    const hasLocked = !!person.descriptionLocked || !!person.traitsLocked || !!person.viewsLocked
    return hasLocked
      ? `生成未锁定的${labelText}`
      : '用分析模型生成描述与特征，并生成四视图'
  }
  if (!isIndividualTarget.value) return '用分析模型生成描述与特征'
  const hasLocked = !!person.descriptionLocked || !!person.traitsLocked || !!person.voiceSpecLocked || !!person.voiceLocked || !!person.viewsLocked
  return hasLocked
    ? `生成未锁定的${labelText}`
    : '用分析模型生成描述与特征，并生成造声提示词、音色参考与四视图'
})
const analysisConfirmText = computed(() => {
  const person = detail.value
  if (!person) return ''
  const hasDescription = !!person.description?.trim() || !!descriptionDraft.value.trim()
  const actions: string[] = []
  const notes: string[] = []
  if (!person.traitsLocked && hasAnalysisFeatures.value) actions.push('替换当前全部特征')
  if (!person.descriptionLocked && hasDescription) actions.push('覆盖未锁定的描述')
  if (isIndividualTarget.value) {
    const media: string[] = []
    if (!person.voiceSpecLocked) media.push('造声提示词')
    if (!person.voiceLocked) media.push('音色参考')
    if (!person.viewsLocked) media.push('四视图')
    if (media.length) actions.push(`重新生成${media.join('、')}（已有内容会被替换；失败时保留旧值）`)
  } else if (person.kind === 'prop' && !person.viewsLocked) {
    actions.push('重新生成四视图（已有视图会被替换；失败时保留旧视图）')
  }
  if (person.traitsLocked) notes.push('特征已锁定，保持不变')
  if (person.descriptionLocked) notes.push('描述已锁定，保持不变')
  if (isIndividualTarget.value) {
    if (person.voiceSpecLocked) notes.push('造声提示词已锁定，保持不变')
    if (person.voiceLocked) notes.push('音色参考已锁定，保持不变')
    if (person.viewsLocked) notes.push('四视图已锁定，保持不变')
  } else if (person.kind === 'prop' && person.viewsLocked) {
    notes.push('四视图已锁定，保持不变')
  }
  const actionText = actions.length ? `重新分析会${actions.join('，')}` : '重新分析不会改动已锁定内容'
  return notes.length ? `${actionText}；${notes.join('，')}。` : `${actionText}。`
})
const viewsLockTitle = computed(() => detail.value?.viewsLocked
  ? '四视图已锁定，重新分析与替换/导入/删除跳过；解锁后可修改'
  : '锁定后重新分析与替换/导入/删除跳过四视图，四视图只读')
const voiceLockTitle = computed(() => detail.value?.voiceLocked
  ? '音色参考已锁定，重新分析与更换/添加跳过；解锁后可修改'
  : '锁定后重新分析与更换/添加跳过音色参考，音色只读')
const voiceSpecLockTitle = computed(() => detail.value?.voiceSpecLocked
  ? '造声提示词已锁定，重新分析跳过；解锁后可修改'
  : '锁定后重新分析跳过造声提示词，提示词只读')

async function saveVoicePrompt(): Promise<void> {
  const person = detail.value
  if (!person || analyzing.value || person.voiceSpecLocked) return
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
  if (!person || person.descriptionLocked) return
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

function addDetailTrait(): void { traitDraft.value.push({ key: '', value: '' }) }
function removeDetailTrait(index: number): void { traitDraft.value.splice(index, 1) }
async function saveTraitsDraft(quiet = false): Promise<boolean> {
  const person = detail.value
  if (!person || person.traitsLocked) return false
  const traits = traitDraft.value.map(item => ({ key: item.key.trim(), value: item.value.trim() })).filter(item => item.key)
  if (JSON.stringify(traits) === JSON.stringify(person.traits || [])) return true
  busy.value = true
  try {
    const rec = await api.individualUpdate(person.id, { traits })
    if (rec) await applyRecord(rec, person.id)
    if (!quiet) notify({ title: '特征已保存', kind: 'success', surface: 'toast' })
    return true
  } catch (error: any) {
    notify({ title: '保存特征失败', message: ipcErrorMessage(error, '未知错误'), kind: 'error' })
    return false
  } finally {
    busy.value = false
  }
}
async function runAnalysisNow(): Promise<void> {
  const person = detail.value
  if (!person || analyzing.value || allAnalysisLocked.value) return
  analysisConfirmOpen.value = false
  analysisStarting.value = true
  try {
    if (!person.traitsLocked && traitsDirty.value && !(await saveTraitsDraft(true))) return
    const current = detail.value
    if (current && !current.descriptionLocked && descriptionDraft.value.trim() !== (current.description || '')) {
      const rec = await api.individualUpdate(current.id, { description: descriptionDraft.value.trim() })
      if (rec) await applyRecord(rec, current.id)
    }
    const result = await api.libraryAnalyze({ individualId: person.id })
    if (!result?.queued) notify({ title: '已在分析中', message: '该对象已在分析队列中', kind: 'info', surface: 'toast' })
  } catch (error: any) {
    notify({ title: '无法开始分析', message: ipcErrorMessage(error, '未知错误'), kind: 'error' })
  } finally {
    analysisStarting.value = false
  }
}
function requestAnalysis(): void {
  if (analysisBlocked.value) return
  if (reanalysisReplaces.value) { analysisConfirmOpen.value = true; return }
  void runAnalysisNow()
}
async function toggleTraitsLock(locked: boolean): Promise<void> {
  const person = detail.value
  if (!person || busy.value || analyzing.value) return
  busy.value = true
  try {
    if (locked && traitsDirty.value) {
      const traits = traitDraft.value.map(item => ({ key: item.key.trim(), value: item.value.trim() })).filter(item => item.key)
      const saved = await api.individualUpdate(person.id, { traits })
      if (saved) await applyRecord(saved, person.id)
    }
    const rec = await api.individualUpdate(person.id, { traitsLocked: locked })
    if (rec) await applyRecord(rec, person.id)
  } catch (error: any) {
    notify({ title: '更新特征锁定失败', message: ipcErrorMessage(error, '未知错误'), kind: 'error' })
  } finally {
    busy.value = false
  }
}
async function toggleDescriptionLock(locked: boolean): Promise<void> {
  const person = detail.value
  if (!person || busy.value || analyzing.value) return
  if (locked && descriptionDraft.value.trim() !== (person.description || '')) await saveDescription()
  busy.value = true
  try {
    const rec = await api.individualUpdate(person.id, { descriptionLocked: locked })
    if (rec) await applyRecord(rec, person.id)
  } catch (error: any) {
    notify({ title: '更新描述锁定失败', message: error?.message || '未知错误', kind: 'error' })
  } finally {
    busy.value = false
  }
}
type MediaLockField = 'voiceSpecLocked' | 'voiceLocked' | 'viewsLocked'
const mediaLockLabels: Record<MediaLockField, string> = {
  voiceSpecLocked: '造声提示词',
  voiceLocked: '音色参考',
  viewsLocked: '四视图'
}
async function toggleMediaLock(field: MediaLockField, locked: boolean): Promise<void> {
  const person = detail.value
  if (!person || busy.value || analyzing.value) return
  busy.value = true
  try {
    if (locked && field === 'voiceSpecLocked' && voicePromptDraft.value.trim() !== (person.voiceSpec?.prompt || '')) {
      const saved = await api.individualUpdate(person.id, { voiceSpec: { prompt: voicePromptDraft.value.trim() || null } })
      if (saved) await applyRecord(saved, person.id)
    }
    const rec = await api.individualUpdate(person.id, { [field]: locked })
    if (rec) await applyRecord(rec, person.id)
  } catch (error: any) {
    notify({ title: `更新${mediaLockLabels[field]}锁定失败`, message: ipcErrorMessage(error, '未知错误'), kind: 'error' })
  } finally {
    busy.value = false
  }
}

function openEdit(): void {
  const p = detail.value
  if (!p) return
  editId.value = p.id
  form.value = { name: p.name, alias: p.alias, kind: p.kind, rights: p.rights || '' }
  showForm.value = true
}
async function saveForm(): Promise<void> {
  if (!form.value.name.trim() || editId.value == null) return
  const targetId = editId.value
  busy.value = true
  try {
    const rec = await api.individualUpdate(targetId, {
      name: form.value.name.trim(),
      alias: form.value.alias.trim(),
      kind: form.value.kind,
      rights: (form.value.rights || '').trim()
    })
    if (rec) {
      await applyRecord(rec, targetId)
      showForm.value = false
      notify({ title: form.value.kind === 'prop' ? '道具已更新' : '个体已更新', message: rec.name, kind: 'success' })
    }
  } catch (e: any) {
    notify({ title: '保存失败', message: ipcErrorMessage(e, '未知错误'), kind: 'error' })
  } finally { busy.value = false }
}

function askDelete(): void {
  if (!detail.value || busy.value) return
  deleteOpen.value = true
}
defineExpose({ askDelete })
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
  if (!detail.value || detail.value.kind === 'prop' || busy.value || analyzing.value || detail.value.voiceLocked) return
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
function askClearVoice(): void {
  if (!detail.value?.voice || detail.value.kind === 'prop' || busy.value || analyzing.value || detail.value.voiceLocked) return
  voiceClearOpen.value = true
}
async function downloadVoice(): Promise<void> {
  if (!detail.value || detail.value.kind === 'prop' || !detail.value.voice) return
  const targetId = detail.value.id
  try {
    const res = await api.individualVoiceDownload(targetId)
    if (res) notify({ title: '音色参考已下载', message: res.path, kind: 'success' })
  } catch (e: any) {
    notify({ title: '下载音色参考失败', message: e?.message || '未知错误', kind: 'error' })
  }
}
async function confirmClearVoice(): Promise<void> {
  const targetId = detail.value?.id
  if (!targetId || busy.value || analyzing.value || detail.value?.voiceLocked) return
  voiceClearOpen.value = false
  busy.value = true
  try {
    const rec = await api.individualVoiceClear(targetId)
    if (rec) {
      await applyRecord(rec, targetId)
      notify({ title: '音色参考已删除', kind: 'success' })
    }
  } catch (e: any) {
    notify({ title: '删除音色参考失败', message: e?.message || '未知错误', kind: 'error' })
  } finally { busy.value = false }
}

async function importView(kind: IndividualViewKind): Promise<void> {
  if (!detail.value || busy.value || analyzing.value || detail.value.viewsLocked) return
  const targetId = detail.value.id
  busy.value = true
  try {
    const rec = await api.individualImportView(targetId, kind)
    if (rec) {
      await applyRecord(rec, targetId)
      notify({ title: '视图已更新', message: kindLabel.value[kind] + '视图已写入，并已解析新图', kind: 'success' })
    }
  } catch (e: any) {
    notify({ title: '视图导入失败', message: e?.message || '未知错误', kind: 'error' })
  } finally { busy.value = false }
}
function askDeleteView(kind: IndividualViewKind): void {
  if (busy.value || analyzing.value || detail.value?.viewsLocked) return
  viewDeleteKind.value = kind
}
async function confirmDeleteView(): Promise<void> {
  const kind = viewDeleteKind.value
  if (!detail.value || !kind || analyzing.value || detail.value.viewsLocked) return
  const targetId = detail.value.id
  busy.value = true
  try {
    const rec = await api.individualDeleteView(targetId, kind)
    if (rec) await applyRecord(rec, targetId)
    viewDeleteKind.value = null
    notify({ title: '视图已删除', message: kindLabel.value[kind], kind: 'success' })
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
  if (!detail.value || refItem.primary || busy.value) return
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
  if (busy.value) return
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

const importTarget = computed<'individual' | 'prop'>(() => scope.value === 'prop' ? 'prop' : 'individual')

async function pickNewImport(): Promise<void> {
  if (busy.value) return
  const paths = await api.libraryImportPick(importTarget.value)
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
  try {
    const outcome = await api.libraryImport({ target: importTarget.value, files: paths, split: true })
    const ids = outcome.ids || []
    let last: IndividualRecord | null = null
    if (ids.length) last = await api.individualGet(ids[ids.length - 1]).catch(() => null)
    if (last && (detail.value?.id ?? null) === originId) setDetail(last)
    await load(false)
    notify({
      title: '批量导入完成',
      message: `新建 ${ids.length} 个${scope.value === 'prop' ? '道具' : '个体'}${outcome.failed?.length ? `；失败 ${outcome.failed.length} 个` : ''}`,
      kind: outcome.failed?.length ? 'warning' : 'success'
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
    const outcome = await api.libraryImport({ target: importTarget.value, files })
    const record = outcome.ids?.length ? await api.individualGet(outcome.ids[0]).catch(() => null) : null
    if (!record) return
    const selected = detail.value?.id ?? null
    const shouldSelect = targetId != null ? selected === targetId : selected === originId
    if (shouldSelect) setDetail(record)
    else await load(false)
    notify({
      title: targetId == null ? (scope.value === 'prop' ? '道具已创建' : '个体已创建') : '参考图已导入',
      message: record.name,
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
  const expanded = await api.libraryImportPick(importTarget.value, paths)
  await prepareNewImport(expanded)
}
function indImages(p: IndividualRecord): IndLightboxItem[] {
  return [
    ...p.views.filter(v => v.url).map(v => ({ key: 'view:' + v.kind, url: v.url!, label: kindLabel.value[v.kind] + '视图' })),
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
  return (p.name || (p.kind === 'prop' ? '道' : '个')).slice(0, 1)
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
function refreshIndividualsEvent(): void {
  if (props.detailOnly) {
    const id = detail.value?.id ?? props.targetId
    if (id == null) return
    const token = ++detailSeq
    void api.individualGet(id).catch(() => null).then(record => {
      if (record && token === detailSeq && (detail.value?.id === id || props.targetId === id)) setDetail(record)
    })
    return
  }
  void load(false)
}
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
      </div>
    </aside>

    <section v-if="!props.detailOnly" class="ind-center" @dragover.stop.prevent="onIndDragOver" @dragleave="onIndDragLeave" @drop.stop.prevent="onIndDrop">
      <div class="ind-toolbar">
        <div>
          <h3>{{ scope === 'prop' ? '道具库' : '个体库' }}</h3><span class="ind-sub">{{ scope === 'prop' ? '主视图 · 正面 · 背面 · 侧面' : '头部 · 正面 · 背面 · 侧面' }}</span>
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
            <div class="ind-desc">{{ p.alias ? p.alias + ' · ' : '' }}{{ p.description || '暂无描述' }}</div>
          </div>
        </article>
      </div>
      <div v-if="dragActive" class="drop-hint">
        <div><b>松开导入</b><span>视觉模型识别{{ scope === 'prop' ? '主视图 / 正面 / 背面 / 侧面' : '头部 / 正面 / 背面 / 侧面' }}，并统一裁切</span></div>
      </div>
    </section>

    <div v-if="props.detailOnly && !detail" class="ind-empty-detail">正在打开个体…</div>

    <section v-if="detail && props.detailOnly" class="ind-idp">
      <section class="ind-stage">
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
          <button class="asset-tool" :disabled="analysisBlocked" :title="analysisButtonTitle" @click="requestAnalysis"><UiIcon name="sparkle" /><span>{{ analysisButtonLabel }}</span></button>
          <span class="asset-tool-sep"></span>
          <button class="asset-tool" :disabled="busy || analyzing" @click="openEdit"><UiIcon name="edit" /><span>编辑资料</span></button>
          <button class="asset-tool" :disabled="busy || analyzing" @click="importRefsForDetail"><UiIcon name="add" /><span>导入参考图</span></button>
          <button v-if="isIndividualTarget && !detail.voice" class="asset-tool" :disabled="busy || analyzing || detail.voiceLocked" :title="detail.voiceLocked ? voiceLockTitle : ''" @click="importVoice"><UiIcon name="add" /><span>添加参考音频</span></button>
          <button v-if="activeRef" class="asset-tool danger" :disabled="busy || analyzing" @click="askDeleteRef(activeRef)"><UiIcon name="delete" /><span>删除参考图</span></button>
        </div>
      </section>

      <aside class="ind-views-col">
        <div class="asset-sec-head ind-views-head">
          <b>四视图</b>
          <span class="asset-sec-actions">
            <LockToggle :locked="detail.viewsLocked" :disabled="analyzing || busy" :title="viewsLockTitle" @toggle="toggleMediaLock('viewsLocked', !detail.viewsLocked)" />
          </span>
        </div>
        <div class="ind-big-views">
          <div v-for="kind in viewKinds" :key="kind" class="ind-big-view">
            <div class="ind-big-img" :class="{ 'is-empty': !viewOf(detail, kind)?.url }">
              <img v-if="viewOf(detail, kind)?.url" :src="viewOf(detail, kind)!.url!" alt="" @click.stop="openIndLightbox(detail, 'view:' + kind)" />
              <div v-else class="ind-view-empty"><span>{{ kindLabel[kind] }} · 待补</span></div>
              <span v-if="viewOf(detail, kind)?.url" class="ind-view-label">{{ kindLabel[kind] }}</span>
              <span v-if="viewOf(detail, kind)?.source === 'generated'" class="ind-gen-badge">生成</span>
              <div class="ind-view-hover">
                <button class="ind-view-act" :disabled="busy || analyzing || detail.viewsLocked" :title="detail.viewsLocked ? viewsLockTitle : (viewOf(detail, kind) ? '替换视图' : '新增视图')" :aria-label="viewOf(detail, kind) ? '替换视图' : '新增视图'" @click.stop="importView(kind)"><UiIcon :name="viewOf(detail, kind) ? 'replace' : 'add'" /></button>
                <button v-if="viewOf(detail, kind)" class="ind-view-act danger" :disabled="busy || analyzing || detail.viewsLocked" :title="detail.viewsLocked ? viewsLockTitle : '删除视图'" aria-label="删除视图" @click.stop="askDeleteView(kind)"><UiIcon name="delete" /></button>
              </div>
            </div>
          </div>
        </div>
      </aside>

      <section class="asset-panel ind-panel ind-panel-info" :class="{ 'prop-info': !isIndividualTarget }">
        <section class="asset-sec ind-cell-desc">
          <div class="asset-sec-head">
            <b>描述</b>
            <span class="asset-sec-actions">
              <LockToggle :locked="detail.descriptionLocked" :disabled="analyzing" title="锁定后元素分析跳过描述，文本只读；解锁后可编辑，也可能被分析覆盖" @toggle="toggleDescriptionLock(!detail.descriptionLocked)" />
            </span>
          </div>
          <textarea
            v-if="!detail.descriptionLocked"
            v-model="descriptionDraft"
            class="ind-description ind-description-input"
            rows="1"
            placeholder="点击输入描述"
            :disabled="busy || analyzing"
            @blur="saveDescription"
            @keydown.ctrl.enter.prevent="saveDescription"
            @keydown.esc.prevent="descriptionDraft = detail.description || ''; ($event.target as HTMLElement).blur()"
          ></textarea>
          <p v-else class="ind-description">{{ detail.description || '—' }}</p>
        </section>
        <section v-if="isIndividualTarget" class="asset-sec ind-cell-voice">
          <div class="asset-sec-head">
            <b>音色参考</b>
            <span class="asset-sec-actions">
              <LockToggle v-if="isIndividualTarget" :locked="detail.voiceLocked" :disabled="analyzing || busy" :title="voiceLockTitle" @toggle="toggleMediaLock('voiceLocked', !detail.voiceLocked)" />
            </span>
          </div>
          <div v-if="detail.voice" class="ind-voice">
            <VoiceAudioBar v-if="detail.voice.url" :url="detail.voice.url" :duration-ms="detail.voice.durationMs" :locked="detail.voiceLocked" :disabled="busy || analyzing" @change="importVoice" @remove="askClearVoice" @download="downloadVoice" />
          </div>
          <div class="ind-voice-spec">
            <div class="asset-sec-head">
              <b>造声提示词</b>
              <span class="asset-sec-actions">
                <LockToggle v-if="isIndividualTarget" :locked="detail.voiceSpecLocked" :disabled="analyzing || busy" :title="voiceSpecLockTitle" @toggle="toggleMediaLock('voiceSpecLocked', !detail.voiceSpecLocked)" />
              </span>
            </div>
            <textarea
              v-model="voicePromptDraft"
              class="ind-description ind-description-input"
              rows="3"
              placeholder="按六层写：身份（先写性别，再年龄段、职业气质）、音色、说话习惯、语言规范、起止控制、情绪基调"
              :disabled="busy || analyzing || detail.voiceSpecLocked"
              :title="detail.voiceSpecLocked ? voiceSpecLockTitle : ''"
              @blur="saveVoicePrompt"
              @keydown.ctrl.enter.prevent="saveVoicePrompt"
            ></textarea>
          </div>
        </section>
        <section class="asset-sec ind-cell-traits">
          <div class="asset-sec-head">
            <b>特征</b>
            <span class="asset-sec-actions">
              <button v-if="!detail.traitsLocked && traitsDirty" class="mini primary" :disabled="busy || analyzing" @click="saveTraitsDraft()">保存特征</button>
              <LockToggle :locked="detail.traitsLocked" :disabled="analyzing" title="锁定后重新分析跳过特征，特征只读；解锁后可编辑" @toggle="toggleTraitsLock(!detail.traitsLocked)" />
            </span>
          </div>
          <div v-if="detail.traitsLocked" class="asset-traits-readonly">
            <div v-for="(trait, index) in detail.traits" :key="index" class="asset-trait-value">
              <span>{{ trait.key }}</span><b>{{ trait.value || '—' }}</b>
            </div>
            <div v-if="!detail.traits.length" class="hint-text">尚未填写特征</div>
          </div>
          <div v-else class="asset-traits">
            <div v-for="(trait, index) in traitDraft" :key="index" class="asset-trait-row">
              <input v-model="trait.key" placeholder="名称" aria-label="特征名称" :disabled="busy || analyzing" />
              <input v-model="trait.value" placeholder="内容" aria-label="特征内容" :disabled="busy || analyzing" />
              <button class="asset-trait-rm" type="button" title="删除特征" aria-label="删除特征" :disabled="busy || analyzing" @click="removeDetailTrait(index)">×</button>
            </div>
            <div v-if="!traitDraft.length" class="hint-text">尚未填写特征；可手动添加，或点“一键分析”提炼</div>
            <button class="mini asset-traits-add" type="button" :disabled="busy || analyzing" @click="addDetailTrait">＋ 添加特征</button>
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
            <div class="ind-sec-label ind-sec-label-row">
              <span>四视图</span>
              <LockToggle :locked="detail.viewsLocked" :disabled="analyzing || busy" :title="viewsLockTitle" @toggle="toggleMediaLock('viewsLocked', !detail.viewsLocked)" />
            </div>
            <div class="ind-big-views">
              <div v-for="kind in viewKinds" :key="kind" class="ind-big-view">
                <div class="ind-big-img">
                  <img v-if="viewOf(detail, kind)?.url" :src="viewOf(detail, kind)!.url!" alt="" @click.stop="openIndLightbox(detail, 'view:' + kind)" />
                  <div v-else class="ind-view-empty"><span>{{ kindLabel[kind] }} · 待补</span></div>
                  <span v-if="viewOf(detail, kind)?.url" class="ind-view-label">{{ kindLabel[kind] }}</span>
                  <span v-if="viewOf(detail, kind)?.source === 'generated'" class="ind-gen-badge">生成</span>
                  <div class="ind-view-hover">
                    <button class="ind-view-act" :disabled="busy || analyzing || detail.viewsLocked" :title="detail.viewsLocked ? viewsLockTitle : (viewOf(detail, kind) ? '替换视图' : '新增视图')" :aria-label="viewOf(detail, kind) ? '替换视图' : '新增视图'" @click.stop="importView(kind)"><UiIcon :name="viewOf(detail, kind) ? 'replace' : 'add'" /></button>
                    <button v-if="viewOf(detail, kind)" class="ind-view-act danger" :disabled="busy || analyzing || detail.viewsLocked" :title="detail.viewsLocked ? viewsLockTitle : '删除视图'" aria-label="删除视图" @click.stop="askDeleteView(kind)"><UiIcon name="delete" /></button>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div class="ind-section">
            <div class="ind-sec-label ind-sec-label-row">
              <span>描述</span>
              <LockToggle :locked="detail.descriptionLocked" :disabled="analyzing" title="锁定后元素分析跳过描述，文本只读；解锁后可编辑，也可能被分析覆盖" @toggle="toggleDescriptionLock(!detail.descriptionLocked)" />
            </div>
            <textarea
              v-if="!detail.descriptionLocked"
              v-model="descriptionDraft"
              class="ind-description ind-description-input"
              rows="1"
              placeholder="点击输入描述"
              :disabled="busy || analyzing"
              @blur="saveDescription"
              @keydown.ctrl.enter.prevent="saveDescription"
              @keydown.esc.prevent="descriptionDraft = detail.description || ''; ($event.target as HTMLElement).blur()"
            ></textarea>
            <p v-else class="ind-description">{{ detail.description || '—' }}</p>
          </div>
          <div v-if="isIndividualTarget" class="ind-section">
            <div class="ind-sec-label ind-sec-label-row">
              <span>音色参考</span>
              <span class="asset-sec-actions">
                <LockToggle v-if="isIndividualTarget" :locked="detail.voiceLocked" :disabled="analyzing || busy" :title="voiceLockTitle" @toggle="toggleMediaLock('voiceLocked', !detail.voiceLocked)" />
              </span>
            </div>
            <div v-if="detail.voice" class="ind-voice">
              <VoiceAudioBar v-if="detail.voice.url" :url="detail.voice.url" :duration-ms="detail.voice.durationMs" :locked="detail.voiceLocked" :disabled="busy || analyzing" @change="importVoice" @remove="askClearVoice" @download="downloadVoice" />
            </div>
            <button v-else class="mini ind-voice-add" :disabled="busy || analyzing || detail.voiceLocked" :title="detail.voiceLocked ? voiceLockTitle : ''" @click="importVoice">添加参考音频</button>
            <div class="ind-voice-spec">
              <div class="ind-sec-label ind-sec-label-row">
                <span>造声提示词</span>
                <span class="asset-sec-actions">
                  <LockToggle v-if="isIndividualTarget" :locked="detail.voiceSpecLocked" :disabled="analyzing || busy" :title="voiceSpecLockTitle" @toggle="toggleMediaLock('voiceSpecLocked', !detail.voiceSpecLocked)" />
                </span>
              </div>
              <textarea
                v-model="voicePromptDraft"
                class="ind-description ind-description-input"
                rows="3"
                placeholder="按六层写：身份（先写性别，再年龄段、职业气质）、音色、说话习惯、语言规范、起止控制、情绪基调"
                :disabled="busy || analyzing || detail.voiceSpecLocked"
                :title="detail.voiceSpecLocked ? voiceSpecLockTitle : ''"
                @blur="saveVoicePrompt"
                @keydown.ctrl.enter.prevent="saveVoicePrompt"
              ></textarea>
            </div>
          </div>
          <div class="ind-section">
            <div class="ind-sec-label ind-sec-label-row">
              <span>特征</span>
              <span class="asset-sec-actions">
                <button v-if="!detail.traitsLocked && traitsDirty" class="mini primary" :disabled="busy || analyzing" @click="saveTraitsDraft()">保存特征</button>
                <LockToggle :locked="detail.traitsLocked" :disabled="analyzing" title="锁定后重新分析跳过特征，特征只读；解锁后可编辑" @toggle="toggleTraitsLock(!detail.traitsLocked)" />
              </span>
            </div>
            <div v-if="detail.traitsLocked" class="asset-traits-readonly">
              <div v-for="(trait, index) in detail.traits" :key="index" class="asset-trait-value">
                <span>{{ trait.key }}</span><b>{{ trait.value || '—' }}</b>
              </div>
              <div v-if="!detail.traits.length" class="hint-text">尚未填写特征</div>
            </div>
            <div v-else class="asset-traits">
              <div v-for="(trait, index) in traitDraft" :key="index" class="asset-trait-row">
                <input v-model="trait.key" placeholder="名称" aria-label="特征名称" :disabled="busy || analyzing" />
                <input v-model="trait.value" placeholder="内容" aria-label="特征内容" :disabled="busy || analyzing" />
                <button class="asset-trait-rm" type="button" title="删除特征" aria-label="删除特征" :disabled="busy || analyzing" @click="removeDetailTrait(index)">×</button>
              </div>
              <div v-if="!traitDraft.length" class="hint-text">尚未填写特征；可手动添加，或点“一键分析”提炼</div>
              <button class="mini asset-traits-add" type="button" :disabled="busy || analyzing" @click="addDetailTrait">＋ 添加特征</button>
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

    <UiDialog :open="!!showForm" :title="editTitle" content-class="ind-dialog" hide-header @update:open="v => { if (!v) showForm = false }">
        <div class="ind-dialog-head"><b>{{ editTitle }}</b><button class="ind-mini" @click="showForm = false">✕</button></div>
        <div class="ind-form">
          <label>名称<input v-model="form.name" class="ui-field" placeholder="例如：工匠甲、橘猫阿橘、小焰" /></label>
          <label>别名<input v-model="form.alias" class="ui-field" placeholder="外号、作品名或说明" /></label>
          <label class="wide">授权/来源备注（可选）<input v-model="form.rights" class="ui-field" placeholder="参考图来源、授权说明；不会自动生成具体 IP 形象" /></label>
        </div>
        <div class="modal-foot"><div class="modal-foot-actions"><button class="btn primary" :disabled="busy || !form.name.trim()" @click="saveForm">保存</button></div></div>    </UiDialog>
    <UiDialog :open="analysisConfirmOpen" title="重新分析" content-class="ind-dialog ind-confirm" hide-header @update:open="v => { if (!v) analysisConfirmOpen = false }">
      <div class="ind-dialog-head"><b>重新分析</b><button class="ind-mini" @click="analysisConfirmOpen = false">✕</button></div>
      <div class="ind-confirm-body">{{ analysisConfirmText }}</div>
      <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="analysisConfirmOpen = false">取消</button><button class="btn primary" :disabled="analysisStarting" @click="runAnalysisNow">重新分析</button></div></div>
    </UiDialog>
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
    <UiDialog :open="voiceClearOpen" title="删除音色参考" content-class="ind-dialog ind-confirm" hide-header @update:open="v => { if (!v) voiceClearOpen = false }">
        <div class="ind-dialog-head"><b>删除音色参考</b><button class="ind-mini" @click="voiceClearOpen = false">✕</button></div>
        <div class="ind-confirm-body">将删除这段音色参考音频，不能撤销；造声提示词会保留。</div>
        <div class="modal-foot"><div class="modal-foot-actions"><button class="btn" @click="voiceClearOpen = false">取消</button><button class="btn danger-solid" :disabled="busy" @click="confirmClearVoice">删除</button></div></div>
    </UiDialog>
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
.ind-stage-frame{display:flex;align-items:center;justify-content:center;min-height:0;flex:1}
.ind-stage-canvas{position:relative;display:flex;justify-content:center;width:100%}
.ind-stage-media{position:relative;display:block;width:auto;max-width:100%;line-height:0}
.ind-stage-media>img{display:block;width:auto;height:auto;max-width:100%;max-height:min(52vh,520px);object-fit:contain;cursor:zoom-in;border-radius:14px;background:var(--surface-2);border:1px solid var(--line2);box-shadow:var(--shadow-card)}
.ind-stage-empty{display:grid;place-items:center;padding:80px 0;color:var(--muted);font-size:12px;width:100%;border:1px dashed var(--line-strong);border-radius:14px;background:var(--surface-2)}
.ind-stage .asset-toolbar{position:static;left:auto;bottom:auto;transform:none;margin:12px auto 0;width:max-content;max-width:100%;padding:4px;border:1px solid var(--line2);border-radius:12px;background:var(--card);box-shadow:var(--shadow-1)}
.ind-stage .asset-tool{height:28px;font-size:12px}
.ind-stage .asset-tool:hover{background:var(--surface-2);color:var(--ink);box-shadow:none}
.ind-panel{border-radius:var(--radius-xl);overflow:visible;min-height:auto;box-shadow:none}
.ind-views-col{min-width:0;display:flex;flex-direction:column}
.ind-views-head{margin-bottom:8px}
.ind-views-head b{font-size:13px}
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
.ind-panel-info.prop-info .ind-cell-desc{grid-column:1 / -1}
.ind-cell-desc .ind-description-input{flex:1;height:auto}
.ind-sec-label-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.asset-sec-head .lock-btn{margin-left:auto}
.asset-sec-actions .lock-btn{margin-left:0}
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
.ind-panel-info .ind-note{padding:0}
.individual-page{display:grid;grid-template-columns:248px minmax(0,1fr) 400px;min-height:0;background:var(--paper);position:relative}
.ind-rail{background:var(--panel);border-right:1px solid var(--line);padding:10px 10px 6px;display:flex;flex-direction:column;min-height:0;overflow:hidden}
.ind-rail-scroll{overflow-y:auto;scrollbar-width:none;min-height:0}
.ind-rail-scroll::-webkit-scrollbar{display:none}
.ind-sec-head{font-size:11px;font-weight:500;color:var(--muted);letter-spacing:0;padding:10px 8px 5px}
.ind-note{font-size:11.5px;line-height:1.65;color:var(--muted);padding:0}
.ind-voice{display:flex;flex-direction:column;gap:7px;padding:0;border:0;border-radius:0;background:transparent}
.ind-voice-add{align-self:flex-start;margin:0}
.ind-voice-spec{display:flex;flex-direction:column;gap:8px;margin-top:10px}
.ind-cell-voice .ind-voice-spec{margin-top:2px}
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
.ind-form label.wide{grid-column:1/-1}
.ind-form textarea{resize:vertical}
.ind-confirm-body{padding:16px;font-size:12px;line-height:1.7;color:var(--sub)}
</style>