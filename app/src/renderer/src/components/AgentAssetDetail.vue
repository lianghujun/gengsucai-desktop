<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api, ipcErrorMessage } from '../ipc'
import { notify } from '../store'
import type { AssetDetail } from '../../../shared/types'

const props = defineProps<{ assetId: number }>()
const emit = defineEmits<{ close: [] }>()

const detail = ref<AssetDetail | null>(null)
const loading = ref(false)
const failed = ref(false)
let seq = 0

const title = computed(() => {
  const item = detail.value
  if (!item) return '素材'
  const raw = String(item.title || '').trim()
  if (raw && !/\.[a-z0-9]{2,6}$/i.test(raw) && raw !== item.name) return raw
  return item.kind === 'image' ? '未命名图片' : '未命名文本'
})
const kindLabel = computed(() => detail.value?.kind === 'image' ? '图片' : '文本')
const tags = computed(() => (detail.value?.tags || []).map(item => item.name).filter(Boolean).slice(0, 30))
const techRows = computed(() => {
  const item = detail.value
  if (!item) return [] as { label: string; value: string }[]
  const rows: { label: string; value: string }[] = []
  const add = (label: string, value: string | number | null | undefined) => {
    if (value == null || value === '') return
    rows.push({ label, value: String(value) })
  }
  add('分辨率', item.resolution)
  add('大小', item.bytes ? fmtBytes(item.bytes) : null)
  add('画幅', item.aspectRatio)
  add('导入', item.importedAt ? fmtDate(item.importedAt) : null)
  return rows
})

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function fmtDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

async function load(id: number): Promise<void> {
  const current = ++seq
  detail.value = null
  failed.value = false
  if (!id) return
  loading.value = true
  try {
    const next = await api.detail(id)
    if (current === seq) detail.value = next || null
  } catch (error: any) {
    if (current === seq) {
      failed.value = true
      notify({ title: '素材读取失败', message: ipcErrorMessage(error), kind: 'error' })
    }
  } finally {
    if (current === seq) loading.value = false
  }
}

watch(() => props.assetId, id => { void load(id) }, { immediate: true })
</script>

<template>
  <div class="agent-asset-detail">
    <header class="aad-head">
      <div>
        <b :title="title">{{ title }}</b>
        <span>{{ kindLabel }} · 素材详情</span>
      </div>
      <button class="aad-icon" title="关闭素材详情" aria-label="关闭素材详情" @click="emit('close')">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>
      </button>
    </header>
    <div v-if="loading" class="aad-empty">读取中…</div>
    <div v-else-if="failed || !detail" class="aad-empty">素材不存在或已删除</div>
    <div v-else class="aad-scroll">
      <div class="aad-media">
        <img v-if="detail.kind === 'image' && detail.url" :src="detail.url" :alt="title" />
        <pre v-else-if="detail.kind === 'text' && detail.text" class="aad-text">{{ detail.text.slice(0, 12000) }}</pre>
        <div v-else class="aad-empty small">没有可预览的内容</div>
      </div>

      <section v-if="detail.aiSummary" class="aad-card">
        <div class="aad-card-head"><b>AI 摘要</b></div>
        <p class="aad-summary">{{ detail.aiSummary }}</p>
      </section>

      <section v-if="tags.length" class="aad-card">
        <div class="aad-card-head"><b>标签</b><span>{{ tags.length }}</span></div>
        <div class="aad-tags"><span v-for="tag in tags" :key="tag">{{ tag }}</span></div>
      </section>

      <section v-if="techRows.length" class="aad-card">
        <div class="aad-card-head"><b>技术属性</b></div>
        <dl class="aad-tech">
          <div v-for="row in techRows" :key="row.label"><dt>{{ row.label }}</dt><dd>{{ row.value }}</dd></div>
        </dl>
      </section>

      <section v-if="detail.variants?.length" class="aad-card">
        <div class="aad-card-head"><b>场景变体</b><span>{{ detail.variants.length }}</span></div>
        <div class="aad-variants">
          <figure v-for="variant in detail.variants" :key="variant.id">
            <img v-if="variant.thumbUrl || variant.url" :src="variant.thumbUrl || variant.url || ''" alt="" />
            <figcaption>{{ variant.title || variant.name || '变体' }}</figcaption>
          </figure>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.agent-asset-detail{height:100%;min-height:0;display:flex;flex-direction:column;background:var(--paper);color:var(--ink)}
.aad-head{display:flex;align-items:center;gap:8px;height:40px;min-height:40px;padding:0 8px 0 13px;border-bottom:1px solid var(--line);background:var(--panel)}
.aad-head>div{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.aad-head b{font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.aad-head span{font-size:11px;color:var(--muted)}
.aad-icon{width:26px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--muted);display:grid;place-items:center;cursor:pointer;flex:none}
.aad-icon:hover{background:var(--hover);color:var(--ink)}
.aad-icon svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.aad-scroll{flex:1;min-height:0;overflow:auto;padding:10px 12px 14px;scrollbar-width:none}
.aad-scroll::-webkit-scrollbar{display:none}
.aad-media{display:flex;align-items:center;justify-content:center;min-height:160px;max-height:46vh;background:var(--surface-2);border:1px solid var(--line2);border-radius:10px;overflow:hidden}
.aad-media img{max-width:100%;max-height:46vh;object-fit:contain}
.aad-media .aad-text{width:100%;max-height:46vh;margin:0;padding:12px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.65 "Cascadia Code",Consolas,monospace;color:var(--sub)}
.aad-card{margin-top:8px;border:1px solid var(--line);border-radius:10px;background:var(--card-ai);overflow:hidden}
.aad-card-head{display:flex;align-items:center;gap:6px;padding:7px 10px;border-bottom:1px solid var(--line2)}
.aad-card-head b{font-size:12px;font-weight:600}
.aad-card-head span{font-size:11px;color:var(--muted)}
.aad-summary{margin:0;padding:9px 11px;font-size:12px;line-height:1.65;color:var(--sub);white-space:pre-wrap}
.aad-tags{display:flex;flex-wrap:wrap;gap:5px;padding:8px 10px}
.aad-tags span{display:inline-flex;align-items:center;height:20px;padding:0 7px;border:1px solid var(--line2);border-radius:6px;background:var(--surface-2);font-size:11px;color:var(--sub)}
.aad-tech{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0;margin:0;padding:4px 10px 8px}
.aad-tech>div{display:flex;flex-direction:column;gap:1px;padding:5px 0;min-width:0}
.aad-tech dt{font-size:10px;color:var(--muted)}
.aad-tech dd{margin:0;font-size:11px;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.aad-variants{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;padding:8px 10px}
.aad-variants figure{margin:0;min-width:0}
.aad-variants img{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:6px;background:var(--surface-2)}
.aad-variants figcaption{font-size:10px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.aad-empty{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;padding:16px;text-align:center;color:var(--muted);font-size:11px}
.aad-empty.small{flex:none;padding:24px 12px}
</style>