<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import UiIcon from './UiIcon.vue'

const props = withDefaults(defineProps<{
  src: string
  autoplay?: boolean
  muted?: boolean
  preload?: string
  loop?: boolean
}>(), { autoplay: false, muted: false, preload: 'metadata', loop: false })

const rootEl = ref<HTMLDivElement | null>(null)
const videoEl = ref<HTMLVideoElement | null>(null)
const hovered = ref(false)
const seeking = ref(false)
const playing = ref(false)
const muted = ref(props.muted)
const current = ref(0)
const duration = ref(0)
const isFullscreen = ref(false)

const progress = computed(() => duration.value > 0 ? Math.min(100, Math.max(0, current.value / duration.value * 100)) : 0)
const controlsVisible = computed(() => hovered.value || seeking.value)

watch(() => props.src, () => {
  current.value = 0
  duration.value = 0
  playing.value = false
  hovered.value = false
  seeking.value = false
})

watch(() => props.muted, value => {
  muted.value = value
  if (videoEl.value) videoEl.value.muted = value
})

function togglePlay(): void {
  const video = videoEl.value
  if (!video) return
  if (video.paused) void video.play().catch(() => {})
  else video.pause()
}

function onMeta(): void {
  const video = videoEl.value
  if (!video) return
  duration.value = Number.isFinite(video.duration) ? video.duration : 0
  muted.value = video.muted
}

function onTime(): void {
  current.value = videoEl.value?.currentTime || 0
}

function onSeek(event: Event): void {
  const video = videoEl.value
  if (!video) return
  const max = duration.value || (Number.isFinite(video.duration) ? video.duration : 0)
  const next = Math.min(max, Math.max(0, Number((event.target as HTMLInputElement).value) || 0))
  video.currentTime = next
  current.value = next
}

function endSeek(): void {
  seeking.value = false
}

function toggleMute(): void {
  const video = videoEl.value
  if (!video) return
  video.muted = !video.muted
  if (!video.muted && video.volume === 0) video.volume = 1
  muted.value = video.muted
}

async function toggleFullscreen(): Promise<void> {
  const root = rootEl.value
  if (!root) return
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await root.requestFullscreen()
  } catch {}
}

function onFullscreenChange(): void {
  isFullscreen.value = document.fullscreenElement === rootEl.value
}

function formatTime(seconds: number): string {
  const value = Math.max(0, Math.floor(Number(seconds) || 0))
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`
}

onMounted(() => {
  document.addEventListener('fullscreenchange', onFullscreenChange)
  window.addEventListener('pointerup', endSeek)
})
onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  window.removeEventListener('pointerup', endSeek)
})
</script>

<template>
  <div
    ref="rootEl"
    class="hv"
    :class="{ 'is-visible': controlsVisible }"
    @pointerenter="hovered = true"
    @pointerleave="hovered = false"
  >
    <video
      ref="videoEl"
      :src="src"
      :autoplay="autoplay"
      :muted="muted"
      :preload="preload"
      :loop="loop"
      playsinline
      @click="togglePlay"
      @play="playing = true"
      @pause="playing = false"
      @ended="playing = false"
      @timeupdate="onTime"
      @loadedmetadata="onMeta"
      @durationchange="onMeta"
      @volumechange="muted = videoEl?.muted ?? muted"
    ></video>
    <div class="hv-controls" @pointerdown.stop @click.stop>
      <div class="hv-row">
        <button type="button" class="hv-btn" :title="playing ? '暂停' : '播放'" :aria-label="playing ? '暂停' : '播放'" @click="togglePlay">
          <UiIcon :name="playing ? 'pause' : 'play'" :size="15" />
        </button>
        <span class="hv-time">{{ formatTime(current) }} / {{ formatTime(duration) }}</span>
        <span class="hv-spacer"></span>
        <button type="button" class="hv-btn" :title="muted ? '取消静音' : '静音'" :aria-label="muted ? '取消静音' : '静音'" @click="toggleMute">
          <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">
            <path d="M2.2 6h2.3L7.4 3.6v8.8L4.5 10H2.2z" />
            <template v-if="muted">
              <path d="M10 6.2l3.4 3.4M13.4 6.2 10 9.6" />
            </template>
            <template v-else>
              <path d="M9.8 6.1a2.8 2.8 0 0 1 0 3.8" />
              <path d="M11.8 4.2a5.4 5.4 0 0 1 0 7.6" />
            </template>
          </svg>
        </button>
        <button type="button" class="hv-btn" :title="isFullscreen ? '退出全屏' : '全屏'" :aria-label="isFullscreen ? '退出全屏' : '全屏'" @click="toggleFullscreen">
          <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">
            <template v-if="isFullscreen">
              <path d="M2.2 5.6h3.4V2.2M13.8 5.6h-3.4V2.2M13.8 10.4h-3.4v3.4M2.2 10.4h3.4v3.4" />
            </template>
            <template v-else>
              <path d="M2.2 5.6V2.2h3.4M10.4 2.2h3.4v3.4M13.8 10.4v3.4h-3.4M5.6 13.8H2.2v-3.4" />
            </template>
          </svg>
        </button>
      </div>
      <input
        class="hv-seek"
        type="range"
        min="0"
        :max="duration || 0.01"
        step="0.01"
        :value="current"
        :style="{ '--hv-pct': `${progress}%` }"
        aria-label="播放进度"
        @input="onSeek"
        @pointerdown="seeking = true"
        @pointerup="endSeek"
        @pointercancel="endSeek"
        @change="endSeek"
      />
    </div>
  </div>
</template>

<style scoped>
.hv{position:relative;display:inline-block;max-width:100%;background:#000;overflow:hidden;line-height:0}
.hv>video{display:block;width:auto;height:auto;max-width:100%;max-height:100%;object-fit:contain;background:#000;cursor:pointer}
.hv-controls{position:absolute;left:0;right:0;bottom:0;z-index:5;padding:24px 12px 8px;background:linear-gradient(to top,rgba(0,0,0,.72),rgba(0,0,0,.42) 55%,transparent);color:#fff;line-height:1;opacity:0;visibility:hidden;pointer-events:none;transition:opacity .16s ease,visibility .16s}
.hv.is-visible .hv-controls{opacity:1;visibility:visible;pointer-events:auto}
.hv-row{display:flex;align-items:center;gap:8px;min-width:0;margin-bottom:5px}
.hv-btn{width:26px;height:26px;padding:0;border:0;border-radius:4px;background:transparent;color:#fff;display:grid;place-items:center;cursor:pointer;flex:none}
.hv-btn:hover{background:rgba(255,255,255,.14)}
.hv-btn svg{width:16px;height:16px;display:block}
.hv-time{font:11px/1 Consolas,"Segoe UI",monospace;color:rgba(255,255,255,.9);white-space:nowrap;flex:none;letter-spacing:.01em}
.hv-spacer{flex:1;min-width:0}
.hv-seek{appearance:none;-webkit-appearance:none;display:block;width:100%;height:14px;margin:0;padding:0;background:transparent;cursor:pointer}
.hv-seek::-webkit-slider-runnable-track{height:3px;border-radius:2px;background:linear-gradient(to right,#fff 0,#fff var(--hv-pct,0%),rgba(255,255,255,.32) var(--hv-pct,0%),rgba(255,255,255,.32) 100%)}
.hv-seek::-webkit-slider-thumb{-webkit-appearance:none;width:10px;height:10px;border-radius:50%;background:#fff;margin-top:-3.5px;opacity:0;transition:opacity .1s}
.hv.is-visible .hv-seek:hover::-webkit-slider-thumb{opacity:1}
.hv-seek:focus-visible{outline:1px solid rgba(255,255,255,.65);outline-offset:2px}
.hv.hv:fullscreen{display:block;width:100vw;height:100vh;max-width:none;max-height:none;border-radius:0}
.hv.hv:fullscreen>video{width:100%;height:100%;max-width:none;max-height:none;object-fit:contain}
</style>
