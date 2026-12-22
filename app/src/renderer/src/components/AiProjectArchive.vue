<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api } from '../ipc'
import UiDialog from '../ui/UiDialog.vue'
import UiTabSeg from '../ui/UiTabSeg.vue'
import AgentMarkdown from './AgentMarkdown.vue'
import type { AiProjectArchive, AiReviewRun, AiReviewStatus } from '../../../shared/ai'

const props = defineProps<{
  open: boolean
  projectId: number
  derivedScript: string
  shotLabels: Map<number, string>
  shotPaths: Map<number, string>
  shotKeyMap: Map<string, number>
}>()

const emit = defineEmits<{
  (e: 'update:open', value: boolean): void
  (e: 'select-shot', id: number): void
}>()

type ArchiveTab = 'script' | 'beats' | 'review'
type BeatFilter = 'all' | 'must' | 'externalize' | 'discard'

const TABS: { key: ArchiveTab; label: string }[] = [
  { key: 'script', label: '剧本' },
  { key: 'beats', label: '节拍' },
  { key: 'review', label: '审片' }
]
const BEAT_FILTERS: { key: BeatFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'must', label: '必须' },
  { key: 'externalize', label: '外部化' },
  { key: 'discard', label: '舍弃' }
]
const BEAT_LEVEL_LABELS: Record<string, string> = {
  must: '必须',
  externalize: '外部化',
  discard: '舍弃',
  ellipsis: '舍弃',
  later: '留待后续集'
}
const SEVERITY_LABELS: Record<string, string> = {
  blocking: '阻断',
  important: '重要',
  suggestion: '建议'
}
const STATUS_LABELS: Record<AiReviewStatus, string> = {
  open: '未处理',
  waived: '已豁免',
  fixed: '已修复'
}

const activeTab = ref<ArchiveTab>('script')
const beatFilter = ref<BeatFilter>('all')
const archive = ref<AiProjectArchive | null>(null)
const loading = ref(false)
const errorText = ref('')
const activeReviewId = ref<number | null>(null)
let loadSeq = 0

async function load(): Promise<void> {
  const seq = ++loadSeq
  loading.value = true
  errorText.value = ''
  try {
    const data = await api.aiProjectArchive(props.projectId) as AiProjectArchive | null
    if (seq !== loadSeq) return
    archive.value = data || null
    if (!data) errorText.value = '项目不存在或尚未打开'
    activeReviewId.value = data?.reviewRuns?.[0]?.id ?? null
    beatFilter.value = 'all'
  } catch (error: any) {
    if (seq !== loadSeq) return
    archive.value = null
    errorText.value = error?.message || '读取项目档案失败'
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch(() => [props.open, props.projectId] as const, ([open]) => {
  if (open) {
    void load()
  } else {
    loadSeq += 1
    loading.value = false
  }
})

function fmtDateTime(value: string): string {
  const date = new Date(value)
  if (!value || Number.isNaN(date.getTime())) return value || '—'
  return date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

function shotLabelOf(id: number | null | undefined): string {
  if (id == null) return ''
  return props.shotLabels.get(Number(id)) || '已删除镜头'
}

function shotPathOf(id: number | null | undefined): string {
  if (id == null) return ''
  return props.shotPaths.get(Number(id)) || shotLabelOf(id)
}

function outlineIdForBeatKey(key: string): number | null {
  const id = props.shotKeyMap.get(String(key || '').trim().toUpperCase())
  return id == null ? null : id
}

function beatShots(shots: string[]): { key: string; label: string; outlineId: number }[] {
  const rows: { key: string; label: string; outlineId: number }[] = []
  for (const key of shots) {
    const outlineId = outlineIdForBeatKey(key)
    if (outlineId == null) continue
    rows.push({ key, label: shotLabelOf(outlineId), outlineId })
  }
  return rows
}

const beatRows = computed(() => (archive.value?.beats?.units || []).map((unit, index) => ({
  ...unit,
  ordinal: index + 1,
  levelLabel: BEAT_LEVEL_LABELS[unit.level] || unit.level || '未分类',
  linkedShots: beatShots(unit.shots)
})))
const filteredBeatRows = computed(() => beatFilter.value === 'all'
  ? beatRows.value
  : beatRows.value.filter(row => row.level === beatFilter.value))

const reviewGroups = computed(() => {
  const groups: Array<{
    key: string
    title: string
    runs: AiReviewRun[]
    latestAt: string
    generateCount: number
    editCount: number
  }> = []
  const byKey = new Map<string, (typeof groups)[number]>()
  for (const run of archive.value?.reviewRuns || []) {
    const key = run.sessionId || 'legacy'
    let group = byKey.get(key)
    if (!group) {
      group = {
        key,
        title: run.sessionId ? (run.sessionTitle || '未命名会话') : '历史审片',
        runs: [],
        latestAt: run.createdAt,
        generateCount: 0,
        editCount: 0
      }
      byKey.set(key, group)
      groups.push(group)
    }
    group.runs.push(run)
    if (run.kind === 'generate') group.generateCount += 1
    else group.editCount += 1
  }
  return groups
})

const activeRun = computed<AiReviewRun | null>(() => archive.value?.reviewRuns.find(run => run.id === activeReviewId.value) || null)
const activeDecisions = computed(() => new Map((activeRun.value?.decisions || []).map(item => [item.findingKey, item])))
const activeFindings = computed(() => {
  const run = activeRun.value
  if (!run) return []
  return run.findings.map(finding => {
    const decision = activeDecisions.value.get(finding.key)
    return {
      ...finding,
      status: (decision?.status || 'open') as AiReviewStatus,
      reason: decision?.reason || '',
      decisionAt: decision?.updatedAt || ''
    }
  })
})

function runCounts(run: AiReviewRun): { cls: string; label: string }[] {
  const items: { cls: string; label: string }[] = []
  if (run.summary.blocking) items.push({ cls: 'bad', label: `阻断 ${run.summary.blocking}` })
  if (run.summary.important) items.push({ cls: 'warn', label: `重要 ${run.summary.important}` })
  if (run.summary.suggestion) items.push({ cls: 'mute', label: `建议 ${run.summary.suggestion}` })
  if (!items.length) items.push({ cls: 'ok', label: '无问题' })
  return items
}

function close(): void {
  emit('update:open', false)
}
</script>

<template>
  <UiDialog :open="open" title="项目档案" content-class="ow-archive-modal" hide-header @update:open="value => emit('update:open', value)">
    <header class="arc-head">
      <div class="arc-title"><b>项目档案</b></div>
      <UiTabSeg class="arc-tabs" role="tablist" aria-label="项目档案分类">
        <button
          v-for="tab in TABS"
          :key="tab.key"
          type="button"
          role="tab"
          :aria-selected="activeTab === tab.key"
          :class="{ on: activeTab === tab.key }"
          @click="activeTab = tab.key"
        >{{ tab.label }}</button>
      </UiTabSeg>
      <button type="button" class="mini icon-only arc-close" title="关闭" aria-label="关闭" @click="close">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        <span class="sr-only">关闭</span>
      </button>
    </header>

    <div class="arc-body">
      <div v-if="loading && !archive" class="arc-state">正在读取项目档案…</div>
      <div v-else-if="errorText && !archive" class="arc-state arc-state-error">
        <span>{{ errorText }}</span>
        <button type="button" class="btn" @click="load">重试</button>
      </div>
      <template v-else-if="archive">
        <section v-if="activeTab === 'script'" class="arc-script">
          <div class="arc-pane">
            <header class="arc-pane-head">
              <b>原稿</b>
              <span>{{ archive.sourceScript.chars }} 字<template v-if="archive.sourceScript.updatedAt"> · 更新于 {{ fmtDateTime(archive.sourceScript.updatedAt) }}</template></span>
            </header>
            <div class="arc-scroll arc-source-md">
              <AgentMarkdown v-if="archive.sourceScript.text.trim()" :content="archive.sourceScript.text" />
              <div v-else class="arc-empty">还没有原稿。</div>
            </div>
          </div>
          <div class="arc-pane">
            <header class="arc-pane-head">
              <b>分镜剧本</b>
              <span>由当前镜头生成</span>
            </header>
            <div class="arc-scroll arc-md">
              <AgentMarkdown v-if="derivedScript.trim()" :content="derivedScript" />
              <div v-else class="arc-empty">还没有镜头，分镜剧本为空。</div>
            </div>
          </div>
        </section>

        <section v-else-if="activeTab === 'beats'" class="arc-tab-panel">
          <div class="arc-toolbar">
            <UiTabSeg class="arc-filter-seg" role="tablist" aria-label="节拍筛选">
              <button
                v-for="item in BEAT_FILTERS"
                :key="item.key"
                type="button"
                role="tab"
                :aria-selected="beatFilter === item.key"
                :class="{ on: beatFilter === item.key }"
                @click="beatFilter = item.key"
              >{{ item.label }}</button>
            </UiTabSeg>
            <span class="arc-toolbar-meta">
              {{ archive.beats ? `显示 ${filteredBeatRows.length} / 共 ${beatRows.length} 条 · 第 ${archive.beats.revision} 版 · 更新于 ${fmtDateTime(archive.beats.updatedAt)}` : '还没有节拍工作单' }}
            </span>
          </div>
          <div v-if="!archive.beats || !beatRows.length" class="arc-empty arc-empty-fill">还没有节拍工作单。</div>
          <div v-else-if="!filteredBeatRows.length" class="arc-empty arc-empty-fill">这个分类下没有节拍。</div>
          <div v-else class="arc-scroll arc-beat-list">
            <article v-for="unit in filteredBeatRows" :key="unit.id" class="arc-beat-row">
              <span class="arc-beat-no">{{ unit.ordinal }}</span>
              <span class="arc-beat-level" :class="`lv-${unit.level || 'other'}`">{{ unit.levelLabel }}</span>
              <div class="arc-beat-main">
                <p>{{ unit.text }}</p>
                <div v-if="unit.note" class="arc-beat-note">{{ unit.note }}</div>
                <div v-if="unit.evidence" class="arc-beat-evidence">{{ unit.evidence }}</div>
                <div v-if="unit.linkedShots.length" class="arc-beat-shots">
                  <button
                    v-for="shot in unit.linkedShots"
                    :key="shot.key"
                    type="button"
                    class="arc-shot-link"
                    :title="shotPathOf(shot.outlineId)"
                    @click="emit('select-shot', shot.outlineId)"
                  >{{ shotPathOf(shot.outlineId) }}</button>
                </div>
              </div>
            </article>
          </div>
        </section>

        <section v-else-if="activeTab === 'review'" class="arc-review">
          <aside class="arc-review-side arc-scroll" aria-label="审片记录">
            <section v-for="group in reviewGroups" :key="group.key" class="arc-round">
              <header class="arc-round-head">
                <b>{{ group.title }}</b>
                <span>{{ fmtDateTime(group.latestAt) }}</span>
                <div class="arc-round-kinds">
                  <span>生成审查 {{ group.generateCount }}</span>
                  <span>剪辑审查 {{ group.editCount }}</span>
                </div>
              </header>
              <button
                v-for="run in group.runs"
                :key="run.id"
                type="button"
                class="arc-run-row"
                :class="{ on: activeReviewId === run.id }"
                @click="activeReviewId = run.id"
              >
                <span class="arc-run-top">
                  <b>{{ run.kind === 'generate' ? '生成审查' : '剪辑审查' }}</b>
                  <span>版本 {{ run.editVersion }}</span>
                </span>
                <span class="arc-run-time">{{ fmtDateTime(run.createdAt) }}</span>
                <span class="arc-run-counts">
                  <em v-for="item in runCounts(run)" :key="item.label" :class="item.cls">{{ item.label }}</em>
                </span>
              </button>
            </section>
            <div v-if="!archive.reviewRuns.length" class="arc-empty">还没有审片记录。</div>
          </aside>
          <div class="arc-review-main">
            <template v-if="activeRun">
              <header class="arc-review-head">
                <div class="arc-review-title">
                  <b>{{ activeRun.kind === 'generate' ? '生成审查' : '剪辑审查' }} · 版本 {{ activeRun.editVersion }}</b>
                  <span>{{ fmtDateTime(activeRun.createdAt) }}<template v-if="activeRun.model"> · {{ activeRun.model }}</template></span>
                </div>
                <div class="arc-review-stats">
                  <span v-if="activeRun.summary.blocking" class="bad">阻断 <b>{{ activeRun.summary.blocking }}</b><em v-if="activeRun.summary.openBlocking">未处理 {{ activeRun.summary.openBlocking }}</em></span>
                  <span v-if="activeRun.summary.important" class="warn">重要 <b>{{ activeRun.summary.important }}</b></span>
                  <span v-if="activeRun.summary.suggestion" class="mute">建议 <b>{{ activeRun.summary.suggestion }}</b></span>
                  <span v-if="!activeRun.summary.blocking && !activeRun.summary.important && !activeRun.summary.suggestion" class="ok">无问题</span>
                </div>
              </header>
              <div class="arc-scroll arc-review-body">
                <div v-if="activeRun.warnings.length" class="arc-warnings">
                  <p v-for="(warning, index) in activeRun.warnings" :key="index">{{ warning }}</p>
                </div>
                <div v-if="!activeFindings.length" class="arc-empty arc-empty-fill">本次审片没有发现问题。</div>
                <article v-for="finding in activeFindings" :key="finding.key" class="arc-finding-row">
                  <span class="arc-sev-dot" :class="`sev-${finding.severity}`"></span>
                  <div class="arc-finding-main">
                    <div class="arc-finding-title">
                      <span class="arc-sev-text" :class="`sev-${finding.severity}`">{{ SEVERITY_LABELS[finding.severity] || finding.severity }}</span>
                      <b>{{ finding.title }}</b>
                      <span class="arc-check">{{ finding.check }}</span>
                      <button
                        v-if="finding.shotId != null"
                        type="button"
                        class="arc-shot-link"
                        :title="shotPathOf(finding.shotId)"
                        @click="emit('select-shot', finding.shotId)"
                      >{{ shotPathOf(finding.shotId) }}</button>
                      <span class="arc-finding-status" :class="`st-${finding.status}`">{{ STATUS_LABELS[finding.status] }}</span>
                    </div>
                    <p v-if="finding.evidence" class="arc-finding-evidence">{{ finding.evidence }}</p>
                    <p v-if="finding.suggestion" class="arc-finding-fix">{{ finding.suggestion }}</p>
                    <div v-if="finding.status !== 'open' && finding.reason" class="arc-decision">
                      <span>{{ STATUS_LABELS[finding.status] }}理由</span>
                      <p>{{ finding.reason }}</p>
                    </div>
                  </div>
                </article>
              </div>
            </template>
            <div v-else class="arc-empty arc-empty-fill">还没有审片记录。</div>
          </div>
        </section>

      </template>
      <div v-else class="arc-state">暂无项目档案。</div>
    </div>
  </UiDialog>
</template>

<style scoped>
:global(.ui-dialog.ow-archive-modal){width:min(1120px,calc(100vw - 56px));height:min(760px,calc(100vh - 80px));max-width:none;max-height:none;padding:0;overflow:hidden;display:flex;flex-direction:column}
.arc-head{flex:none;display:flex;align-items:center;gap:16px;height:52px;padding:0 12px 0 18px;border-bottom:1px solid var(--line);background:var(--card)}
.arc-title b{font-size:14px;font-weight:600;letter-spacing:0}
.arc-tabs{flex:none}
.arc-close{margin-left:auto;box-shadow:none}
.arc-close svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round}
.arc-body{flex:1;min-height:0;display:flex;flex-direction:column;background:var(--paper)}
.arc-state{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;color:var(--muted);font-size:13px}
.arc-state-error{color:var(--ink)}
.arc-tab-panel{flex:1;min-height:0;display:flex;flex-direction:column}
.arc-scroll{flex:1;min-height:0;overflow:auto;scrollbar-width:none}
.arc-scroll::-webkit-scrollbar{display:none}
.arc-empty{padding:36px 24px;text-align:center;color:var(--muted);font-size:12px}
.arc-empty-fill{flex:1;display:grid;place-items:center}
.arc-script{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,0.9fr) minmax(0,1.1fr)}
.arc-pane{min-width:0;min-height:0;display:flex;flex-direction:column}
.arc-pane+.arc-pane{border-left:1px solid var(--line)}
.arc-pane-head,.arc-review-head{flex:none;display:flex;align-items:baseline;gap:10px;padding:12px 18px;border-bottom:1px solid var(--line2)}
.arc-pane-head b{font-size:13px;font-weight:600}
.arc-pane-head span{font-size:12px;color:var(--muted)}
.arc-source-md{padding:12px 18px 24px;user-select:text}
.arc-source-md :deep(.agent-markdown){font-size:13px;line-height:1.85}
.arc-source-md :deep(p){margin:0 0 10px}
.arc-md{padding:12px 18px 24px;user-select:text}
.arc-toolbar{flex:none;display:flex;align-items:center;gap:14px;padding:10px 16px;border-bottom:1px solid var(--line2)}
.arc-toolbar-meta{margin-left:auto;font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.arc-beat-list{padding:0 16px 20px}
.arc-beat-row{display:grid;grid-template-columns:34px 64px minmax(0,1fr);gap:10px;padding:11px 2px;border-bottom:1px solid var(--line2);align-items:start}
.arc-beat-no{padding-top:1px;font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
.arc-beat-level{display:inline-flex;justify-content:center;padding:1px 6px;border-radius:5px;font-size:11px;line-height:18px;color:var(--sub);background:var(--surface-2)}
.arc-beat-level.lv-must{color:var(--ink);background:var(--surface-3);font-weight:600}
.arc-beat-level.lv-externalize{color:var(--info);background:var(--info-soft)}
.arc-beat-level.lv-discard{color:var(--muted);background:var(--surface-2)}
.arc-beat-main{min-width:0}
.arc-beat-main p{font-size:13px;line-height:1.7;color:var(--ink);user-select:text}
.arc-beat-note,.arc-beat-evidence{margin-top:3px;font-size:12px;line-height:1.6;color:var(--muted);user-select:text}
.arc-beat-evidence{color:var(--sub)}
.arc-beat-shots{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.arc-shot-link{height:22px;padding:0 8px;border:1px solid var(--line);border-radius:5px;background:var(--card);color:var(--sub);font-size:11px;line-height:20px;cursor:pointer;transition:background .12s,border-color .12s,color .12s}
.arc-shot-link:hover{background:var(--surface-2);border-color:var(--line-strong);color:var(--ink)}
.arc-review{flex:1;min-height:0;display:grid;grid-template-columns:288px minmax(0,1fr)}
.arc-review-side{border-right:1px solid var(--line);padding:6px;background:var(--card)}
.arc-round+.arc-round{margin-top:10px;padding-top:10px;border-top:1px solid var(--line2)}
.arc-round-head{display:flex;flex-direction:column;gap:2px;padding:4px 10px 5px}
.arc-round-head b{font-size:12px;font-weight:600;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.arc-round-head>span{font-size:11px;color:var(--muted)}
.arc-round-kinds{display:flex;gap:8px;font-size:11px;color:var(--sub)}
.arc-run-row{display:flex;flex-direction:column;gap:3px;width:100%;padding:9px 10px;border:0;border-radius:8px;background:transparent;text-align:left;cursor:pointer;color:var(--ink)}
.arc-run-row+.arc-run-row{margin-top:2px}
.arc-run-row:hover{background:var(--surface-2)}
.arc-run-row.on{background:var(--surface-2);box-shadow:inset 0 0 0 1px var(--line)}
.arc-run-top{display:flex;align-items:center;gap:8px}
.arc-run-top b{font-size:12px;font-weight:600}
.arc-run-top span{font-size:11px;color:var(--muted)}
.arc-run-time{font-size:11px;color:var(--muted)}
.arc-run-counts{display:flex;flex-wrap:wrap;gap:6px;margin-top:1px}
.arc-run-counts em{font-style:normal;font-size:11px}
.arc-run-counts .bad{color:var(--danger)}
.arc-run-counts .warn{color:var(--warning)}
.arc-run-counts .mute{color:var(--muted)}
.arc-run-counts .ok{color:var(--success)}
.arc-review-main{min-width:0;min-height:0;display:flex;flex-direction:column}
.arc-review-head{align-items:center;justify-content:space-between;gap:14px;padding:12px 18px;border-bottom:1px solid var(--line);background:var(--card)}
.arc-review-title{display:flex;flex-direction:column;gap:2px;min-width:0}
.arc-review-title b{font-size:13px;font-weight:600}
.arc-review-title span{font-size:12px;color:var(--muted)}
.arc-review-stats{display:flex;gap:14px;flex:none;font-size:12px;color:var(--muted)}
.arc-review-stats b{color:var(--ink);font-weight:600;margin-left:2px}
.arc-review-stats em{font-style:normal;margin-left:4px;font-size:11px;color:var(--danger)}
.arc-review-stats .bad{color:var(--danger)}
.arc-review-stats .warn{color:var(--warning)}
.arc-review-stats .mute{color:var(--muted)}
.arc-review-stats .ok{color:var(--success)}
.arc-review-body{padding:0 18px 22px}
.arc-warnings{margin:12px 0 4px;padding:8px 10px;border-radius:8px;background:var(--warning-soft);color:var(--warning);font-size:12px;line-height:1.65}
.arc-warnings p+p{margin-top:3px}
.arc-finding-row{display:grid;grid-template-columns:12px minmax(0,1fr);gap:10px;padding:12px 2px;border-bottom:1px solid var(--line2)}
.arc-finding-row:last-child{border-bottom:0}
.arc-sev-dot{width:7px;height:7px;border-radius:50%;margin-top:5px;background:var(--muted)}
.arc-sev-dot.sev-blocking{background:var(--danger)}
.arc-sev-dot.sev-important{background:var(--warning)}
.arc-sev-dot.sev-suggestion{background:var(--muted)}
.arc-finding-main{min-width:0}
.arc-finding-title{display:flex;flex-wrap:wrap;align-items:center;gap:7px;min-width:0}
.arc-finding-title b{font-size:13px;font-weight:600;color:var(--ink)}
.arc-sev-text{font-size:11px;line-height:18px;padding:0 5px;border-radius:4px;background:var(--surface-2);color:var(--sub)}
.arc-sev-text.sev-blocking{color:var(--danger);background:var(--danger-soft)}
.arc-sev-text.sev-important{color:var(--warning);background:var(--warning-soft)}
.arc-check{font-size:11px;color:var(--muted)}
.arc-finding-status{margin-left:auto;font-size:11px;color:var(--muted);line-height:18px;padding:0 6px;border-radius:4px;background:var(--surface-2)}
.arc-finding-status.st-waived{color:var(--warning);background:var(--warning-soft)}
.arc-finding-status.st-fixed{color:var(--success);background:var(--success-soft)}
.arc-finding-evidence{margin-top:4px;font-size:12.5px;line-height:1.65;color:var(--sub);user-select:text}
.arc-finding-fix{margin-top:3px;font-size:12px;line-height:1.65;color:var(--muted);user-select:text}
.arc-decision{display:flex;gap:8px;margin-top:6px;padding:6px 8px;border-radius:6px;background:var(--surface-2);font-size:12px;line-height:1.6}
.arc-decision span{flex:none;color:var(--muted)}
.arc-decision p{color:var(--sub);user-select:text}
</style>
