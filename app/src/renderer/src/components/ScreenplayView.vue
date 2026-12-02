<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  state, closeScreenplay, refreshAnalysis, runAnalysis, cancelAnalysis, exportAnalysis,
  updateShotField, saveSummary, toggleSummaryLock, notify, mergeRoles
} from '../store'
import type { ShotRow } from '../../../shared/types'
import LockToggle from './LockToggle.vue'
import MultiSelect from './MultiSelect.vue'

type Tab = 'shots' | 'scene' | 'sound' | 'frames' | 'tech' | 'note'
const tab = ref<Tab>('shots')
const videoEl = ref<HTMLVideoElement | null>(null)
const lightboxIndex = ref<number | null>(null)
const exporting = ref('')

const detail = computed(() => state.detail)
const bundle = computed(() => state.analysis)
const summaryDirty = computed(() => (state.summaryDraft || '') !== (bundle.value?.aiSummary || ''))
async function onToggleSummaryLock(checked: boolean): Promise<void> {
  await toggleSummaryLock(checked)
}
async function saveSummaryNow(): Promise<void> {
  await saveSummary()
}
const run = computed(() => bundle.value?.run || null)
const ev = computed(() => (detail.value ? state.analysisEvents[detail.value.id] : null))
const shots = computed(() => bundle.value?.shots || [])
const active = computed(() => {
  const e = ev.value
  if (e && (e.status === 'running' || e.status === 'pending')) return e
  if (run.value && (run.value.status === 'running' || run.value.status === 'pending')) {
    return { assetId: detail.value?.id || 0, status: run.value.status, stage: run.value.stage, progress: run.value.progress, error: run.value.error }
  }
  return null
})
const done = computed(() => !!shots.value.length)
const allLocked = computed(() => {
  const d = detail.value
  return !!d && done.value && d.lockStructure && d.lockMetadata && d.lockAudio && d.aiSummaryLocked
})
const cast = computed(() => bundle.value?.cast || [])
const backgroundAudio = computed(() => (bundle.value?.audio || []).filter(a => a.kind === 'music' || a.kind === 'ambient'))
function roleName(id: string | null): string {
  if (!id) return ''
  return cast.value.find(r => r.id === id)?.name || ''
}
function roleTitle(id: string | null): string {
  const name = roleName(id)
  return id ? (name ? `${id} · ${name}` : id) : ''
}
function castText(ids: string[] | null | undefined): string {
  return (ids || []).join('、')
}
function spokenLabel(kind: string | null): string {
  return kind === 'narration' ? '旁白' : kind === 'dialogue' ? '台词' : '未分类'
}
const statusText = computed(() => {
  if (active.value) return `${active.value.stage || '分析中'} ${Math.round(active.value.progress || 0)}%`
  if (run.value?.status === 'failed') return '分析失败'
  if (run.value?.status === 'partial') return '部分完成'
  if (run.value?.status === 'done') return '已完成'
  return '尚未分析'
})

const tagGroups = computed(() => state.filters.filter(f => f.kind === 'tag'))
function groupValues(key: string): string[] {
  return tagGroups.value.find(g => g.key === key)?.values || []
}
function groupName(key: string): string {
  return tagGroups.value.find(g => g.key === key)?.name || key
}

const techRows = computed(() => {
  const d = detail.value
  if (!d) return []
  const rows: [string, string][] = []
  if (d.container || d.codec) rows.push(['容器 / 编码', `${d.container || '—'} / ${d.codec || '—'}`])
  if (d.resolution) rows.push(['分辨率', [d.resolution, d.aspectRatio].filter(Boolean).join(' · ')])
  if (d.fps) rows.push(['帧率', d.fps + ' fps'])
  if (d.bitrateKbps) rows.push(['码率', d.bitrateKbps + ' kbps'])
  if (d.bytes) rows.push(['文件大小', fmtBytes(d.bytes)])
  if (d.durationMs) rows.push(['时长', fmtDur(d.durationMs)])
  if (d.colorSpace) rows.push(['色彩空间', d.colorSpace])
  if (d.audio) rows.push(['音频', d.audio])
  if (run.value?.model) rows.push(['分析模型', run.value.model + (run.value.quant ? ' · ' + run.value.quant : '')])
  if (run.value?.engine) rows.push(['分析引擎', run.value.engine])
  return rows
})

function fmtDur(ms: number | null): string {
  if (ms == null) return '--:--'
  const s = Math.max(0, Math.round(ms / 1000))
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0')
}
function fmtTime(ms: number | null): string {
  if (ms == null) return '--:--'
  const s = ms / 1000
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(Math.floor(s % 60)).padStart(2, '0') + '.' + String(Math.floor((ms % 1000) / 100))
}
function fmtBytes(b: number | null): string {
  if (!b) return '—'
  if (b >= 1073741824) return (b / 1073741824).toFixed(1) + ' GB'
  if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB'
  if (b < 1024) return b + ' B'
  return Math.round(b / 1024) + ' KB'
}
function middleName(s: string | null | undefined, max: number): string {
  const str = s || ''
  if (str.length <= max) return str
  const keep = max - 1
  const head = Math.ceil(keep * 0.58)
  const tail = keep - head
  return str.slice(0, head) + '…' + str.slice(str.length - tail)
}
function conf(c: number | null): string {
  if (c == null) return ''
  return Math.round(c * 100) + '%'
}
function seek(ms: number): void {
  const v = videoEl.value
  if (!v) return
  v.currentTime = Math.max(0, ms / 1000)
  void v.play().catch(() => {})
}
function soundLabel(k: string): string {
  return k === 'speech' ? '台词' : k === 'music' ? '音乐' : k === 'ambient' ? '背景音' : '静音'
}
function dialogueAt(s: ShotRow): string {
  const tr = bundle.value?.transcript || []
  return tr.filter(t => t.startMs != null && t.startMs >= s.startMs && t.startMs < s.endMs).map(t => t.text).join(' ')
}
function semanticText(s: ShotRow, keys: string[]): string {
  return keys.flatMap(k => s.semantic[k] || []).filter(Boolean).join('、')
}
async function start(force = false): Promise<void> {
  if (!detail.value) return
  await runAnalysis(detail.value.id, force)
}
async function stop(): Promise<void> {
  if (!detail.value) return
  await cancelAnalysis(detail.value.id)
}
async function doExport(format: 'json' | 'markdown' | 'zip'): Promise<void> {
  if (!detail.value) return
  exporting.value = format
  try {
    const p = await exportAnalysis(detail.value.id, format)
    if (p) notify({ title: '导出完成', message: p, kind: 'success', toast: '已导出：' + p.split(/[\\/]/).pop() })
  } catch (e: any) {
    notify({ title: '导出失败', message: e?.message || '未知错误', kind: 'error' })
  } finally {
    exporting.value = ''
  }
}
async function editDescription(s: ShotRow, value: string): Promise<void> {
  if (!detail.value) return
  const v = value.trim()
  if (v === (s.description || '')) return
  await updateShotField(detail.value.id, s.id, { description: v || null, lock: ['description'] })
}
async function editSemantic(s: ShotRow, key: string, value: string): Promise<void> {
  if (!detail.value) return
  const current = s.semantic[key] || []
  if (value && current[0] === value) return
  const semantic = { ...s.semantic }
  if (value) semantic[key] = [value]
  else delete semantic[key]
  await updateShotField(detail.value.id, s.id, { semantic, lock: [key] })
}
async function editSemanticMulti(s: ShotRow, key: string, values: string[]): Promise<void> {
  if (!detail.value) return
  const current = s.semantic[key] || []
  if (current.length === values.length && current.every((v, i) => v === values[i])) return
  const semantic = { ...s.semantic }
  if (values.length) semantic[key] = values
  else delete semantic[key]
  await updateShotField(detail.value.id, s.id, { semantic, lock: [key] })
}
const mergePick = ref<{ from: string; to: string } | null>(null)
function pickMerge(from: string, target: string): void {
  if (!target || target === from) return
  mergePick.value = { from, to: target }
}
async function confirmMerge(): Promise<void> {
  if (!detail.value || !mergePick.value) return
  const { from, to } = mergePick.value
  const ok = await mergeRoles(detail.value.id, from, to)
  if (ok) {
    mergePick.value = null
    notify({ title: '角色已合并', message: `${from} → ${to}`, kind: 'success' })
  } else {
    notify({ title: '角色合并失败', message: `${from} → ${to}`, kind: 'error' })
  }
}
const frameShots = computed(() => shots.value.filter(s => s.frameUrl))
const lightboxShot = computed(() => lightboxIndex.value == null ? null : frameShots.value[lightboxIndex.value] || null)
function openLightbox(shotId: number): void {
  const i = frameShots.value.findIndex(s => s.id === shotId)
  if (i >= 0) lightboxIndex.value = i
}
function stepLightbox(delta: number): void {
  const i = lightboxIndex.value
  if (i == null) return
  const next = Math.min(Math.max(i + delta, 0), frameShots.value.length - 1)
  if (next !== i) lightboxIndex.value = next
}
function onLightboxKey(e: KeyboardEvent): void {
  if (lightboxIndex.value == null) return
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Escape') return
  e.preventDefault()
  e.stopPropagation()
  if (e.key === 'ArrowLeft') stepLightbox(-1)
  else if (e.key === 'ArrowRight') stepLightbox(1)
  else lightboxIndex.value = null
}
function close(): void {
  closeScreenplay()
}

onMounted(() => {
  window.addEventListener('keydown', onLightboxKey, true)
  if (detail.value && !bundle.value) void refreshAnalysis(detail.value.id)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onLightboxKey, true))
watch(() => detail.value?.id, (id) => {
  if (id) void refreshAnalysis(id)
})
</script>

<template>
  <div class="screenplay">
    <header class="sp-head">
      <div class="sp-title">
        <span class="sp-tag">分镜剧本</span>
        <b :title="detail?.title || detail?.name">{{ middleName(detail?.title || detail?.name, 52) }}</b>
        <span v-if="run?.model" class="sp-model">{{ run.model }}</span>
        <span class="sp-state" :class="{ run: !!active, fail: run?.status === 'failed' }">{{ statusText }}</span>
      </div>
      <div class="sp-actions">
        <span v-if="allLocked && !active" class="hint-text">全部分析层已锁定，重新分析已跳过</span>
        <button v-if="!allLocked && !active" class="btn" @click="start(!!done)">{{ done ? '重新分析' : '开始分析' }}</button>
        <button v-if="active" class="btn" @click="stop">取消</button>
        <button class="btn" :disabled="!done" @click="doExport('json')">导出 JSON</button>
        <button class="btn" :disabled="!done" @click="doExport('markdown')">导出 Markdown</button>
        <button class="btn primary" :disabled="!done" @click="doExport('zip')">导出剧本包</button>
        <button class="icon-btn" title="关闭" @click="close">✕</button>
      </div>
    </header>
    
    <div v-if="active" class="sp-progress"><i :style="{ width: Math.max(2, active.progress) + '%' }"></i></div>

    <div class="sp-main">
      <aside class="sp-player">
        <video v-if="detail?.url" ref="videoEl" :src="detail.url" :poster="detail.thumbUrl || undefined" controls></video>
        <div v-else class="empty">没有可播放的视频</div>
        <div v-if="detail" class="sp-meta">
          <div><span>时长</span><b>{{ fmtDur(detail.durationMs) }}</b></div>
          <div><span>镜头</span><b>{{ shots.length || '—' }}</b></div>
          <div><span>分辨率</span><b>{{ detail.resolution || '—' }}</b></div>
        </div>
        <div v-if="bundle?.aiSummary" class="sp-summary">
          <span class="sec-label">内容摘要</span>
          <p>{{ bundle.aiSummary }}</p>
        </div>
      </aside>

      <section class="sp-body">
        <nav class="sp-tabs">
          <span :class="{ on: tab === 'shots' }" @click="tab = 'shots'">分镜表 <i>{{ shots.length }}</i></span>
          <span :class="{ on: tab === 'scene' }" @click="tab = 'scene'">场次 <i>{{ bundle?.scenes?.length || 0 }}</i></span>
          <span :class="{ on: tab === 'sound' }" @click="tab = 'sound'">声音 <i>{{ bundle?.transcript?.length || 0 }}</i></span>
          <span :class="{ on: tab === 'frames' }" @click="tab = 'frames'">抽帧 <i>{{ frameShots.length }}</i></span>
          <span :class="{ on: tab === 'tech' }" @click="tab = 'tech'">技术信息</span>
          <span :class="{ on: tab === 'note' }" @click="tab = 'note'">摘要</span>
        </nav>

        <div v-if="!done && !active" class="sp-empty">
          还没有分析结果。<br />
          <span>点击右上角「开始分析」生成镜头、抽帧与分镜表。</span>
          
        </div>

        <div v-else-if="tab === 'shots'" class="sp-table-wrap">
          <table class="sp-table">
            <thead>
              <tr>
                <th style="width:44px">#</th>
                <th style="width:54px">帧</th>
                <th style="width:112px">时间码</th>
                <th style="width:56px">时长</th>
                <th style="width:76px">角色</th>
                <th style="width:110px">景别</th>
                <th style="width:110px">运镜</th>
                <th style="width:110px">场景</th>
                <th style="width:90px">情绪</th>
                <th style="width:260px">画面描述</th>
                <th style="width:150px">台词</th>
                <th style="width:60px">置信度</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="s in shots" :key="s.id" @click="seek(s.startMs)">
                <td class="num">{{ s.idx }}</td>
                <td>
                  <img v-if="s.frameUrl" class="sp-thumb" :src="s.frameUrl" alt="" @click.stop="openLightbox(s.id)" />
                  <span v-else class="sp-noframe">—</span>
                </td>
                <td class="mono">{{ fmtTime(s.startMs) }}<br /><small>{{ fmtTime(s.endMs) }}</small></td>
                <td class="mono">{{ fmtDur(s.endMs - s.startMs) }}</td>
                <td class="scene-cell" :title="s.characters.map(roleTitle).join('、')">{{ castText(s.characters) || '—' }}</td>
                <td @click.stop>
                  <MultiSelect :model-value="s.semantic.camera_size || []" :options="groupValues('camera_size')" @change="editSemanticMulti(s, 'camera_size', $event)" />
                </td>
                <td @click.stop>
                  <select class="cell-sel" :value="(s.semantic.camera_motion || [''])[0]" @change="editSemantic(s, 'camera_motion', ($event.target as HTMLSelectElement).value)">
                    <option value="">—</option>
                    <option v-for="v in groupValues('camera_motion')" :key="v" :value="v">{{ v }}</option>
                  </select>
                </td>
                <td class="scene-cell">{{ semanticText(s, ['scene_space', 'scene_place']) || '—' }}</td>
                <td class="scene-cell">{{ semanticText(s, ['emotion']) || '—' }}</td>
                <td>
                  <input class="cell-input" :value="s.description || ''" placeholder="未生成" @click.stop @change="editDescription(s, ($event.target as HTMLInputElement).value)" />
                </td>
                <td class="dlg">{{ dialogueAt(s) }}</td>
                <td class="mono conf">{{ conf(s.confidence) }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-else-if="tab === 'scene'" class="sp-scenes">
          <div v-if="cast.length" class="cast-box">
            <div class="sec-label">角色表</div>
            <div class="cast-grid">
              <div v-for="r in cast" :key="r.id" class="cast-item">
                <b>{{ r.id }}</b>
                <span class="cast-name">{{ r.name }}</span>
                <span class="hint-text">{{ r.description }}</span>
                <select v-if="cast.length > 1" class="merge-sel" :value="''" @change="pickMerge(r.id, ($event.target as HTMLSelectElement).value)">
                  <option value="">并入…</option>
                  <option v-for="o in cast.filter(x => x.id !== r.id)" :key="o.id" :value="o.id">{{ o.id }} {{ o.name }}</option>
                </select>
              </div>
            </div>
            <div v-if="mergePick" class="merge-confirm">
              <span>将 <b>{{ mergePick.from }}</b> 并入 <b>{{ mergePick.to }}</b>？镜头、场次、摘要和台词会同步。</span>
              <button class="mini" @click="mergePick = null">取消</button>
              <button class="mini primary" @click="confirmMerge">确认合并</button>
            </div>
          </div>
          <div v-else class="hint-text">尚无角色归并结果，重新分析后会统一人物称呼。</div>
          <div v-if="!bundle?.scenes?.length" class="hint-text">暂无场次归并结果</div>
          <article v-for="sc in bundle?.scenes" :key="sc.id" class="scene-card">
            <div class="scene-head">
              <b>第 {{ sc.idx }} 场</b>
              <span class="mono">{{ fmtTime(sc.startMs) }} - {{ fmtTime(sc.endMs) }}</span>
              <span>{{ [sc.location, sc.timeOfDay].filter(Boolean).join(' · ') }}</span>
              <span v-if="sc.characters.length" class="scene-roles">角色：{{ sc.characters.map(roleTitle).join('、') }}</span>
            </div>
            <p class="scene-sum">{{ sc.summary || '—' }}</p>
          </article>
        </div>

        <div v-else-if="tab === 'sound'" class="sp-sound">
          <div class="sound-sec">
            <div class="sec-label">台词 / 旁白 <span class="hint-text">{{ bundle?.transcript?.length || 0 }} 句</span></div>
            <div v-if="!bundle?.transcript?.length" class="hint-text">未检测到语音。需要本地 whisper 模型，可在设置 → 存储中添加。</div>
            <div v-for="t in bundle?.transcript" :key="t.id" class="sound-row" @click="seek(t.startMs)">
              <span class="mono">{{ fmtTime(t.startMs) }}</span>
              <span class="badge-s" :class="'k-' + (t.kind || 'unknown')">{{ spokenLabel(t.kind) }}</span>
              <span v-if="t.speaker" class="src">{{ roleTitle(t.speaker) }}</span>
              <span class="sound-text">{{ t.text }}</span>
            </div>
          </div>
          <div class="sound-sec">
            <div class="sec-label">背景声</div>
            <div v-if="!backgroundAudio.length" class="hint-text">没有独立的音乐/背景音区间</div>
            <div v-for="a in backgroundAudio" :key="a.id" class="sound-row" @click="seek(a.startMs)">
              <span class="mono">{{ fmtTime(a.startMs) }} - {{ fmtTime(a.endMs) }}</span>
              <span class="badge-s" :class="'k-' + a.kind">{{ soundLabel(a.kind) }}</span>
              <span class="sound-text">{{ a.label && a.label !== soundLabel(a.kind) ? a.label : '' }}</span>
            </div>
          </div>
        </div>

        <div v-else-if="tab === 'frames'" class="sp-frames">
          <div v-if="!frameShots.length" class="hint-text">还没有抽帧结果</div>
          <figure v-for="s in frameShots" :key="s.id" @click="openLightbox(s.id)">
            <img :src="s.frameUrl!" alt="" />
            <figcaption><b>#{{ s.idx }}</b> {{ fmtTime(s.startMs) }} · {{ (s.semantic.camera_size || []).join('、') }}</figcaption>
          </figure>
        </div>

        <div v-else-if="tab === 'tech'" class="sp-tech">
          <div class="tech" style="grid-template-columns:1fr 1fr">
            <span v-for="[k, v] in techRows" :key="k">{{ k }} <b>{{ v }}</b></span>
          </div>
        </div>

        <div v-else class="sp-note">
          <div class="sec-label" style="display:flex;align-items:center;justify-content:space-between">
            AI 摘要
            <LockToggle :locked="!!detail?.aiSummaryLocked" title="锁定后重分析跳过摘要，文本只读；解锁后可人工编辑，也可能被 AI 覆盖"
              @toggle="onToggleSummaryLock(!detail?.aiSummaryLocked)" />
          </div>
          <div class="note-box">
            <textarea v-if="!detail?.aiSummaryLocked" v-model="state.summaryDraft" class="note-edit" rows="5" placeholder="尚未生成摘要；可手动填写，重新分析时 AI 会覆盖"></textarea>
            <p v-else>{{ bundle?.aiSummary || '—' }}</p>
            <div class="note-actions">
              <button v-if="!detail?.aiSummaryLocked && summaryDirty" class="mini primary" @click="saveSummaryNow">保存摘要</button>
              <span v-if="!detail?.aiSummaryLocked" class="hint-text">未锁定：重新分析可覆盖人工编辑</span>
              <span v-else class="hint-text">已锁定 · 只读</span>
            </div>
          </div>
        </div>
      </section>
    </div>

    <div v-if="lightboxShot" class="mask lightbox-mask" @click.self="lightboxIndex = null">
      <div class="lb-stage" @click.stop>
        <button class="lb-arrow" :disabled="(lightboxIndex ?? 0) === 0" title="上一张（←）" aria-label="上一张" @click="stepLightbox(-1)">‹</button>
        <figure class="lb-fig">
          <img class="lightbox-img" :src="lightboxShot.frameUrl!" :alt="'抽帧 #' + lightboxShot.idx" />
          <figcaption class="lb-cap">
            <span>#{{ lightboxShot.idx }} · {{ fmtTime(lightboxShot.startMs) }}</span>
            <span>{{ (lightboxIndex ?? 0) + 1 }} / {{ frameShots.length }}</span>
            <span class="lb-hint">← → 切换 · Esc 关闭</span>
          </figcaption>
        </figure>
        <button class="lb-arrow" :disabled="(lightboxIndex ?? 0) >= frameShots.length - 1" title="下一张（→）" aria-label="下一张" @click="stepLightbox(1)">›</button>
      </div>
      <button class="lb-close" title="关闭（Esc）" aria-label="关闭" @click="lightboxIndex = null">×</button>
    </div>
  </div>
</template>