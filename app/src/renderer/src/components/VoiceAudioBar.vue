<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import UiIcon from './UiIcon.vue'
import UiMenu from '../ui/UiMenu.vue'

const props = withDefaults(defineProps<{
  url: string
  durationMs?: number | null
  locked?: boolean
  disabled?: boolean
}>(), { durationMs: null, locked: false, disabled: false })

const emit = defineEmits<{ (e: 'change'): void; (e: 'remove'): void; (e: 'download'): void }>()

const audio = ref<HTMLAudioElement | null>(null)
const playing = ref(false)
const failed = ref(false)
const muted = ref(false)
const currentTime = ref(0)
const duration = ref(props.durationMs && props.durationMs > 0 ? props.durationMs / 1000 : 0)

watch(() => props.url, () => {
  playing.value = false
  failed.value = false
  muted.value = false
  currentTime.value = 0
  duration.value = props.durationMs && props.durationMs > 0 ? props.durationMs / 1000 : 0
  void nextTick(() => audio.value?.load())
})

const progress = computed(() => duration.value > 0 ? Math.min(100, Math.max(0, currentTime.value / duration.value * 100)) : 0)
const menuItems = computed(() => [
  { key: 'download', label: '下载' },
  { key: 'sep', label: '', separator: true },
  { key: 'change', label: '更换音色参考', hint: props.locked ? '已锁定' : undefined, disabled: props.disabled || props.locked },
  { key: 'remove', label: '删除音色参考', hint: props.locked ? '已锁定' : undefined, danger: true, disabled: props.disabled || props.locked }
])

function fmtClock(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  const minutes = Math.floor(total / 60)
  return `${minutes}:${String(total % 60).padStart(2, '0')}`
}

function toggle(): void {
  const el = audio.value
  if (!el) return
  if (el.paused) {
    if (failed.value) {
      failed.value = false
      el.load()
    }
    void el.play().catch(() => { failed.value = true; playing.value = false })
  } else {
    el.pause()
  }
}

function toggleMute(): void {
  const el = audio.value
  if (!el) return
  el.muted = !el.muted
  muted.value = el.muted
}

function onMeta(): void {
  const value = audio.value?.duration
  if (Number.isFinite(value) && value && value > 0) duration.value = value
}

function onTime(): void {
  currentTime.value = audio.value?.currentTime || 0
}

function onEnded(): void {
  playing.value = false
  currentTime.value = 0
}

function setTime(seconds: number): void {
  const el = audio.value
  if (!el || duration.value <= 0) return
  const next = Math.min(duration.value, Math.max(0, seconds))
  el.currentTime = next
  currentTime.value = next
}

function seekBy(delta: number): void {
  setTime(currentTime.value + delta)
}

function seekAt(clientX: number, track: HTMLElement): void {
  const rect = track.getBoundingClientRect()
  if (!rect.width || duration.value <= 0) return
  setTime((clientX - rect.left) / rect.width * duration.value)
}

function onTrackDown(event: PointerEvent): void {
  const track = event.currentTarget as HTMLElement
  track.setPointerCapture(event.pointerId)
  seekAt(event.clientX, track)
}

function onTrackMove(event: PointerEvent): void {
  const track = event.currentTarget as HTMLElement
  if (!track.hasPointerCapture(event.pointerId)) return
  seekAt(event.clientX, track)
}

function onTrackUp(event: PointerEvent): void {
  const track = event.currentTarget as HTMLElement
  if (track.hasPointerCapture(event.pointerId)) track.releasePointerCapture(event.pointerId)
}

function onTrackKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowLeft') { event.preventDefault(); seekBy(-5) }
  else if (event.key === 'ArrowRight') { event.preventDefault(); seekBy(5) }
  else if (event.key === 'Home') { event.preventDefault(); setTime(0) }
  else if (event.key === 'End') { event.preventDefault(); setTime(duration.value) }
}

function onMenuSelect(key: string): void {
  if (key === 'download') emit('download')
  else if (key === 'change' && !props.disabled && !props.locked) emit('change')
  else if (key === 'remove' && !props.disabled && !props.locked) emit('remove')
}
</script>

<template>
  <div class="voice-bar" :class="{ failed, playing }">
    <audio
      ref="audio"
      :src="url"
      preload="metadata"
      @loadedmetadata="onMeta"
      @durationchange="onMeta"
      @timeupdate="onTime"
      @play="playing = true"
      @pause="playing = false; onTime()"
      @ended="onEnded"
      @error="failed = true; playing = false"
    ></audio>
    <button class="voice-bar-btn voice-bar-play" :disabled="failed" :title="playing ? '暂停' : '播放'" :aria-label="playing ? '暂停' : '播放'" @click="toggle">
      <UiIcon :name="playing ? 'pause' : 'play'" />
    </button>
    <span class="voice-bar-time">{{ fmtClock(currentTime) }} / {{ fmtClock(duration) }}</span>
    <div
      class="voice-bar-track"
      role="slider"
      tabindex="0"
      aria-label="播放进度"
      :aria-valuemin="0"
      :aria-valuemax="Math.round(duration)"
      :aria-valuenow="Math.round(currentTime)"
      :aria-valuetext="`${fmtClock(currentTime)} / ${fmtClock(duration)}`"
      @pointerdown="onTrackDown"
      @pointermove="onTrackMove"
      @pointerup="onTrackUp"
      @pointercancel="onTrackUp"
      @keydown="onTrackKeydown"
    >
      <span class="voice-bar-fill" :style="{ width: progress + '%' }"></span>
    </div>
    <button class="voice-bar-btn voice-bar-vol" :title="muted ? '取消静音' : '静音'" :aria-label="muted ? '取消静音' : '静音'" :aria-pressed="muted" @click="toggleMute">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M2.5 6h2.2L8 3.5v9L4.7 10H2.5z" />
        <template v-if="muted">
          <path d="M10.4 6l3.1 4" />
          <path d="M13.5 6l-3.1 4" />
        </template>
        <template v-else>
          <path d="M10.5 5.6a3.5 3.5 0 0 1 0 4.8" />
          <path d="M12.4 4a5.5 5.5 0 0 1 0 8" />
        </template>
      </svg>
    </button>
    <UiMenu :items="menuItems" align="end" @select="onMenuSelect">
      <template #trigger>
        <button class="voice-bar-btn voice-bar-more" title="更多操作" aria-label="音色参考操作">
          <UiIcon name="more" />
        </button>
      </template>
    </UiMenu>
  </div>
</template>

<style scoped>
.voice-bar{display:flex;align-items:center;gap:8px;width:100%;height:36px;padding:0 6px 0 8px;border-radius:999px;background:var(--surface-2);border:1px solid transparent;color:var(--ink);min-width:0}
.voice-bar:hover{border-color:var(--line)}
.voice-bar.failed .voice-bar-time{color:var(--muted)}
.voice-bar audio{display:none}
.voice-bar-btn{width:26px;height:26px;display:grid;place-items:center;border:0;border-radius:50%;background:transparent;color:var(--ink);cursor:pointer;padding:0;flex:none}
.voice-bar-btn:hover:not([disabled]){background:var(--hover);color:var(--ink)}
.voice-bar-btn[disabled]{color:var(--muted);cursor:not-allowed;opacity:.55}
.voice-bar-time{font-size:12px;line-height:1;font-variant-numeric:tabular-nums;color:var(--ink);flex:none;white-space:nowrap}
.voice-bar-track{position:relative;flex:1;min-width:32px;height:18px;display:flex;align-items:center;cursor:pointer;touch-action:none;outline:none}
.voice-bar-track::before{content:'';position:absolute;left:0;right:0;height:4px;border-radius:999px;background:var(--line-strong)}
.voice-bar-track:focus-visible::before{box-shadow:0 0 0 2px var(--accent-soft)}
.voice-bar-fill{position:relative;height:4px;border-radius:999px;background:var(--ink);max-width:100%}
.voice-bar-vol svg{display:block}
</style>
