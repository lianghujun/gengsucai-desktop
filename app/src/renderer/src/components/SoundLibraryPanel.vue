<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { api } from '../ipc'
import { notify } from '../store'
import UiMenu from '../ui/UiMenu.vue'
import type { SoundAsset, SoundKind } from '../../../shared/ai'

withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })

const emit = defineEmits<{
  (e: 'add', item: SoundAsset): void
}>()

const SOUND_KINDS: { key: SoundKind; label: string }[] = [
  { key: 'music', label: '音乐' },
  { key: 'ambience', label: '氛围' },
  { key: 'sfx', label: '音效' },
  { key: 'voice', label: '人声' }
]

const items = ref<SoundAsset[]>([])
const query = ref('')
const kind = ref<SoundKind | 'all'>('all')
const busy = ref(false)
const previewingId = ref<number | null>(null)
let previewAudio: HTMLAudioElement | null = null
const recording = ref(false)
let recorder: MediaRecorder | null = null
let recorderStream: MediaStream | null = null
let recorderChunks: Blob[] = []

async function toggleRecording(): Promise<void> {
  if (recording.value) {
    recorder?.stop()
    return
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    notify({ title: '当前环境不支持录音', message: '没有可用的麦克风接口', kind: 'warning' })
    return
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    recorderStream = stream
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : ''
    recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
    recorderChunks = []
    recorder.ondataavailable = event => { if (event.data.size) recorderChunks.push(event.data) }
    recorder.onstop = async () => {
      recorderStream?.getTracks().forEach(track => track.stop())
      recorderStream = null
      recording.value = false
      const blob = new Blob(recorderChunks, { type: recorder?.mimeType || 'audio/webm' })
      recorder = null
      if (!blob.size) return
      try {
        const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false }).replace(/:/g, '-')
        await api.soundSaveRecording(await blob.arrayBuffer(), `录音 ${stamp}`)
        await load()
        notify({ title: '录音已入库', message: '可在「人声」分类里找到，并加入时间线', kind: 'success' })
      } catch (error: any) {
        notify({ title: '录音保存失败', message: String(error?.message || error), kind: 'error' })
      }
    }
    recorder.start()
    recording.value = true
  } catch (error: any) {
    recorderStream?.getTracks().forEach(track => track.stop())
    recorderStream = null
    notify({ title: '无法开始录音', message: String(error?.message || error || '请检查麦克风权限'), kind: 'error' })
  }
}

function kindLabel(value: SoundKind): string {
  return SOUND_KINDS.find(entry => entry.key === value)?.label || '音效'
}

const filtered = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  return items.value.filter(item => {
    if (kind.value !== 'all' && item.kind !== kind.value) return false
    if (!keyword) return true
    return item.name.toLowerCase().includes(keyword) || item.tags.some(tag => tag.toLowerCase().includes(keyword))
  })
})

async function load(): Promise<void> {
  try {
    items.value = await api.soundList()
  } catch (error: any) {
    notify({ title: '声音库加载失败', message: String(error?.message || error), kind: 'error' })
  }
}

const importMenu = [
  { key: 'files', label: '导入音频文件…' },
  { key: 'folder', label: '导入文件夹（含子目录）' },
  { key: 'cc0', label: '在线音效（Kenney CC0）' },
  { key: 'tracks', label: '在线音乐与氛围（CC0）' }
]

async function importSounds(mode = 'files'): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    if (mode === 'cc0' || mode === 'tracks') {
      const result: any = mode === 'tracks' ? await api.soundFetchTracks() : await api.soundFetchCc0()
      const added = Number(result?.added?.length || 0)
      const skipped = Number(result?.skipped || 0)
      await load()
      const origin = (mode === 'tracks' ? result?.sources : result?.packs) || []
      if (added || skipped) {
        notify({
          title: mode === 'tracks' ? '在线音乐与氛围已导入' : '在线音效已导入',
          message: `${added} 条入库${skipped ? ` · ${skipped} 条已存在` : ''} · ${origin.join(' / ')} · CC0`,
          kind: 'success'
        })
      } else {
        notify({ title: mode === 'tracks' ? '没有可导入的音乐与氛围' : '没有可导入的在线音效', message: '下载列表里没有匹配的音频，稍后重试', kind: 'warning' })
      }
      return
    }
    const result: any = mode === 'folder' ? await api.soundImportFolder() : await api.soundImport()
    const added = Number(result?.added?.length || 0)
    const skipped = Number(result?.skipped || 0)
    if (added || skipped) {
      await load()
      notify({ title: '声音已导入', message: `${added} 条入库${skipped ? ` · ${skipped} 条已存在或跳过` : ''}`, kind: 'success' })
    } else if (mode === 'folder') {
      notify({ title: '文件夹里没有可导入的音频', message: '支持 wav / mp3 / m4a / aac / flac / ogg / opus / aiff / wma', kind: 'warning', toast: '没有找到音频文件' })
    }
  } catch (error: any) {
    notify({ title: mode === 'cc0' || mode === 'tracks' ? '在线素材下载失败' : '导入声音失败', message: String(error?.message || error), kind: 'error' })
  } finally {
    busy.value = false
  }
}

function stopPreview(): void {
  previewingId.value = null
  if (previewAudio) {
    try { previewAudio.pause() } catch {}
    previewAudio = null
  }
}

function previewSound(item: SoundAsset): void {
  if (previewingId.value === item.id) {
    stopPreview()
    return
  }
  stopPreview()
  if (!item.url) return
  const audio = new Audio(item.url)
  previewAudio = audio
  previewingId.value = item.id
  audio.onended = () => { if (previewAudio === audio) stopPreview() }
  void audio.play().catch(() => stopPreview())
}


onMounted(() => { void load() })
onUnmounted(() => {
  stopPreview()
  if (recorder && recorder.state !== 'inactive') {
    recorder.onstop = () => {
      recorderStream?.getTracks().forEach(track => track.stop())
      recorderStream = null
      recorder = null
      recording.value = false
    }
    recorder.stop()
    return
  }
  recorderStream?.getTracks().forEach(track => track.stop())
  recorderStream = null
})
</script>

<template>
  <section class="sound-panel" aria-label="声音库">
    <header class="sp-head" :class="{ embedded }">
      <b v-if="!embedded">声音库</b>
      <span class="sp-count">{{ filtered.length }} / {{ items.length }}</span>
      <button class="sp-btn sp-ico sp-record" :class="{ on: recording }" :title="recording ? '停止录音并保存到人声' : '用麦克风录音，完成后存入声音库'" :aria-label="recording ? '停止录音' : '录音'" @click="toggleRecording">
        <svg v-if="recording" viewBox="0 0 16 16"><rect x="5.5" y="5.5" width="5" height="5" rx="1" fill="currentColor" stroke="none" /></svg>
        <svg v-else viewBox="0 0 16 16"><rect x="6" y="2.5" width="4" height="6.5" rx="2" /><path d="M4 8a4 4 0 0 0 8 0M8 12v2" /></svg>
      </button>
      <UiMenu :items="importMenu" align="end" @select="importSounds">
        <template #trigger>
          <button class="sp-btn sp-ico" :disabled="busy" :title="busy ? '处理中' : '导入声音文件、文件夹或在线音效'" aria-label="导入">
            <svg viewBox="0 0 16 16"><path d="M8 2.5v7M4.8 6.2 8 9.4l3.2-3.2M3 13h10" /></svg>
          </button>
        </template>
      </UiMenu>
    </header>
    <div class="sp-filters">
      <input v-model="query" type="search" placeholder="搜名称或标签" />
      <div class="sp-tabs">
        <button :class="{ on: kind === 'all' }" @click="kind = 'all'">全部</button>
        <button v-for="entry in SOUND_KINDS" :key="entry.key" :class="{ on: kind === entry.key }" @click="kind = entry.key">{{ entry.label }}</button>
      </div>
    </div>
    <div class="sp-list">
      <div v-if="!filtered.length" class="sp-empty">{{ items.length ? '没有匹配的声音' : '声音库为空；导入 WAV/MP3 后会在这里复用，加入时按类型落到对应轨。' }}</div>
      <article v-for="item in filtered" :key="item.id" class="sp-item" :class="{ playing: previewingId === item.id, clickable: !!item.url }">
        <div
          class="sp-row"
          :role="item.url ? 'button' : undefined"
          :tabindex="item.url ? 0 : undefined"
          :title="previewingId === item.id ? '停止试听' : '点击试听'"
          @click="previewSound(item)"
          @keydown.enter.prevent="previewSound(item)"
          @keydown.space.prevent="previewSound(item)"
        >
          <span class="sp-kind-icon" :title="kindLabel(item.kind)" :aria-label="kindLabel(item.kind)">
            <svg v-if="item.kind === 'music'" viewBox="0 0 16 16"><path d="M6 12.5V4.5l6-1.5v8" /><circle cx="4.5" cy="12.5" r="1.8" /><circle cx="10.5" cy="11" r="1.8" /></svg>
            <svg v-else-if="item.kind === 'ambience'" viewBox="0 0 16 16"><path d="M2.5 6c1.5-1.6 3-1.6 4.5 0s3 1.6 4.5 0M2.5 10c1.5-1.6 3-1.6 4.5 0s3 1.6 4.5 0" /></svg>
            <svg v-else-if="item.kind === 'voice'" viewBox="0 0 16 16"><rect x="6" y="2.5" width="4" height="7" rx="2" /><path d="M4 7.5a4 4 0 0 0 8 0M8 11.5V14" /></svg>
            <svg v-else viewBox="0 0 16 16"><path d="M8 2.5l1.4 3.6L13 7.5l-3.6 1.4L8 12.5 6.6 8.9 3 7.5l3.6-1.4z" /></svg>
          </span>
          <div class="sp-main">
            <b :title="item.name">{{ item.name }}</b>
            <small>{{ item.durationMs ? `${(item.durationMs / 1000).toFixed(1)}s` : '时长未知' }}</small>
          </div>
          <div class="sp-actions">
            <button class="sp-icon add" title="加入时间线" aria-label="加入时间线" @click.stop="emit('add', item)">
              <svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10" /></svg>
            </button>
          </div>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.sound-panel{display:flex;flex-direction:column;min-height:0;height:100%}
.sp-head{height:38px;min-height:38px;display:flex;align-items:center;gap:8px;padding:0 8px 0 14px;border-bottom:1px solid var(--line2);background:var(--card)}
.sp-head.embedded{padding-left:10px;height:34px;min-height:34px}
.sp-head b{font-size:12.5px;font-weight:600}
.sp-head span{font-size:11px;color:var(--muted)}
.sp-head .sp-count{margin-right:auto}
.sp-head .sp-btn{margin-left:0}
.sp-head .sp-record{margin-left:0}
.sp-head .sp-record.on{border-color:var(--accent);color:var(--accent-deep);background:var(--accent-soft)}
.sp-head .sp-ico{width:26px;height:26px;padding:0;display:inline-flex;align-items:center;justify-content:center;border-radius:6px}
.sp-head .sp-ico svg{width:13px;height:13px;fill:none;stroke:currentColor;stroke-width:1.3;stroke-linecap:round;stroke-linejoin:round}
.sp-filters{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-bottom:1px solid var(--line2)}
.sp-filters input{height:30px;padding:0 10px;border:1px solid var(--line-input);border-radius:8px;background:var(--card);color:var(--ink);font:inherit;font-size:12px;outline:none;transition:border-color .14s,box-shadow .14s}
.sp-filters input:hover{border-color:var(--line-input-hover)}
.sp-filters input::placeholder{color:var(--muted)}
.sp-filters input:focus{border-color:var(--accent);background:var(--card);box-shadow:0 0 0 2px var(--accent-soft)}
.sp-filters input:focus{border-color:var(--accent)}
.sp-tabs{display:flex;gap:4px}
.sp-tabs button{flex:1;height:26px;border:1px solid transparent;border-radius:6px;background:var(--surface-2);color:var(--sub);font:inherit;font-size:12px;cursor:pointer;transition:background .12s,color .12s}
.sp-tabs button:hover{color:var(--ink)}
.sp-tabs button.on{background:var(--accent-soft);border-color:var(--accent-border);color:var(--accent-deep);font-weight:600}
.sp-list{flex:1;min-height:0;overflow:auto;padding:8px 10px 12px;display:flex;flex-direction:column;gap:8px;scrollbar-width:none}
.sp-empty{padding:18px 8px;text-align:center;font-size:11px;line-height:1.7;color:var(--muted)}
.sp-item{border:1px solid var(--line2);border-radius:10px;background:var(--card);padding:9px 10px;min-width:0;box-shadow:var(--shadow-1)}
.sp-item.clickable .sp-row{cursor:pointer}
.sp-item.playing .sp-kind-icon,.sp-item.playing .sp-main b{color:var(--accent-deep)}
.sp-row{display:flex;align-items:center;gap:8px;min-width:0}
.sp-row:focus-visible{outline:none}
.sp-kind-icon{width:16px;height:16px;flex:none;display:grid;place-items:center;color:var(--muted)}
.sp-kind-icon svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.3;stroke-linecap:round;stroke-linejoin:round}
.sp-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.sp-main b{font-size:12.5px;font-weight:600;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sp-main small{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sp-actions{display:flex;align-items:center;gap:2px;flex:none}
.sp-icon{width:26px;height:26px;padding:0;border:0;border-radius:6px;background:none;color:var(--muted);display:grid;place-items:center;cursor:pointer}
.sp-icon svg{width:14px;height:14px;fill:currentColor;stroke:none}
.sp-icon.add svg{fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.sp-icon:hover{color:var(--ink)}
.sp-icon.add:hover{color:var(--accent-deep)}
.sp-icon:focus-visible{outline:none;color:var(--accent-deep)}
.sp-btn{height:26px;padding:0 9px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--sub);font:inherit;font-size:12px;cursor:pointer}
.sp-btn:hover{border-color:var(--accent-border);color:var(--accent-deep);background:var(--accent-soft)}
.sp-btn[disabled]{opacity:.45;cursor:not-allowed}
</style>
