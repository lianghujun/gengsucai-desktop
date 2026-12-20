<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import UiDialog from '../ui/UiDialog.vue'
import UiPopover from '../ui/UiPopover.vue'
import { api, ipcErrorMessage } from '../ipc'
import { notify, state } from '../store'
import type { AgentProjectConfigPatch, AgentProjectConfigPreview, AgentProjectConfigUpdateResult, AgentProjectConfigView } from '../../../shared/ai'
import type { MediaKind, MediaRouteSnapshot, MediaRouteView } from '../../../shared/media'

const props = defineProps<{ projectId: number; config: AgentProjectConfigView | null }>()
const emit = defineEmits<{ (e: 'update:config', config: AgentProjectConfigView): void }>()

const ROUTE_KINDS: MediaKind[] = ['image', 'video', 'audio']
const ROUTE_LABELS: Record<MediaKind, string> = { image: '生图通道', video: '视频通道', audio: '配音通道' }
type SectionKey = MediaKind | 'audioMode'
type ConfigTarget = MediaKind | 'videoAudio'

const open = ref(false)
const section = ref<SectionKey | null>(null)
const media = ref<MediaRouteSnapshot | null>(null)
const saving = ref<ConfigTarget | null>(null)
const applying = ref(false)
const pending = ref<{ patch: AgentProjectConfigPatch; preview: AgentProjectConfigPreview; target: ConfigTarget } | null>(null)
let mediaSeq = 0
let configSeq = 0

const busy = computed(() => saving.value != null || applying.value)

function audioModeLabel(value: string | null | undefined): string {
  if (value === 'native') return '原生带声'
  if (value === 'post') return '先静音后配音'
  return '未设置'
}
function promptProfileLabel(value: string | null | undefined): string {
  return value === 'freevideo-h3' ? 'FreeVideo H3' : '通用'
}
const triggerWarn = computed(() => {
  const config = props.config
  if (!config) return false
  return !config.videoRouteId || !!config.videoIssue
})
const triggerTitle = computed(() => {
  const config = props.config
  if (!config) return '项目通道与声音模式读取中'
  return config.videoIssue ? `${config.videoIssue}。点击修改` : '本项目生图、视频、配音通道与声音模式；所有会话共用'
})
const routeDisplay = computed<Record<MediaKind, string>>(() => {
  const config = props.config
  const snapshot = media.value
  const result = { image: '读取中…', video: '读取中…', audio: '读取中…' } as Record<MediaKind, string>
  if (!config) return result
  for (const kind of ROUTE_KINDS) {
    const id = kind === 'image' ? config.imageRouteId : kind === 'video' ? config.videoRouteId : config.audioRouteId
    if (kind === 'video') {
      if (!id) result.video = '未选择'
      else if (!snapshot) result.video = config.videoRouteName || '读取中…'
      else result.video = snapshot.routes.find(route => route.id === id && route.kind === 'video')?.name || config.videoRouteName || '通道已不存在'
      continue
    }
    if (!id) {
      if (!snapshot) result[kind] = '自动'
      else {
        const defaultId = snapshot.defaults?.[kind] || null
        const preferred = defaultId ? snapshot.routes.find(route => route.id === defaultId && route.kind === kind) : null
        const fallback = (preferred?.available ? preferred.name : '') || snapshot.routes.find(route => route.kind === kind && route.available)?.name || ''
        result[kind] = fallback ? `自动 · ${fallback}` : '自动'
      }
      continue
    }
    if (!snapshot) result[kind] = '读取中…'
    else result[kind] = snapshot.routes.find(route => route.id === id && route.kind === kind)?.name || '通道已不存在'
  }
  return result
})
const summary = computed(() => {
  const config = props.config
  if (!config) return '读取中…'
  const routes = routeDisplay.value
  return [routes.image, routes.video, routes.audio, audioModeLabel(config.videoAudioMode)].join(' · ')
})
function routeOff(kind: MediaKind): boolean {
  const config = props.config
  if (!config) return false
  const id = kind === 'image' ? config.imageRouteId : kind === 'video' ? config.videoRouteId : config.audioRouteId
  if (!id) return kind === 'video'
  if (kind === 'video') return !config.videoRouteAvailable
  if (!media.value) return false
  const route = media.value.routes.find(item => item.id === id && item.kind === kind)
  return !route || !route.available
}
function routesOf(kind: MediaKind): MediaRouteView[] {
  return (media.value?.routes || []).filter(route => route.kind === kind)
}
function routeIdOf(kind: MediaKind): string | null {
  const config = props.config
  if (!config) return null
  return kind === 'image' ? config.imageRouteId : kind === 'video' ? config.videoRouteId : config.audioRouteId
}
type RouteOption = { key: string; label: string; hint?: string; active?: boolean; disabled?: boolean; head?: boolean; retry?: boolean }
function routeOptions(kind: MediaKind): RouteOption[] {
  const locked = routeIdOf(kind)
  const rows = routesOf(kind)
  const items: RouteOption[] = []
  if (kind !== 'video') {
    items.push({
      key: '__auto__',
      label: '自动',
      hint: '跟随设置的全局默认；不可用时自动切换并说明',
      active: !locked
    })
  }
  for (const [group, list] of [['模型', rows.filter(route => route.sourceLabel === '模型')], ['MCP', rows.filter(route => route.sourceLabel === 'MCP')], ['接口', rows.filter(route => route.sourceLabel === '接口')]] as [string, MediaRouteView[]][]) {
    if (!list.length) continue
    items.push({ key: `__head_${group}`, label: group, head: true })
    for (const route of list) {
      const retry = route.source === 'mcp' && !route.available && /^MCP 启动失败/.test(route.reason || '')
      items.push({
        key: route.id,
        label: route.name,
        hint: route.available ? route.detail : `${route.reason || '不可用'}${retry ? ' · 点击重试' : ''}`,
        active: locked === route.id,
        disabled: !route.available && locked !== route.id && !retry,
        retry
      })
    }
  }
  return items
}
const audioModeOptions = computed(() => [
  { key: 'native', label: '原生带声', hint: '视频直接生成声音，不后配音', active: props.config?.videoAudioMode === 'native' },
  { key: 'post', label: '先静音后配音', hint: '视频静音生成，再按台词配音', active: props.config?.videoAudioMode === 'post' }
])
const audioModeHint = computed(() => {
  const config = props.config
  if (!config) return ''
  if (!config.videoRouteId) return '先选择视频通道'
  if (!config.audioModeSelectable) return '当前视频通道仅支持先静音后配音'
  return ''
})

function closeMenu(): void {
  open.value = false
  section.value = null
}
function toggleSection(key: SectionKey): void {
  if (busy.value) return
  section.value = section.value === key ? null : key
}
async function loadMedia(): Promise<void> {
  const seq = ++mediaSeq
  const projectId = props.projectId
  try {
    const next = await api.agentMediaRoutes(projectId)
    if (seq !== mediaSeq || projectId !== props.projectId) return
    media.value = next
  } catch {}
}
async function refreshConfig(): Promise<void> {
  const seq = ++configSeq
  const projectId = props.projectId
  try {
    const next = await api.projectConfigGet(projectId)
    if (seq !== configSeq || projectId !== props.projectId) return
    emit('update:config', next)
  } catch {}
}
function onOpenChange(value: boolean): void {
  open.value = value
  if (!value) {
    section.value = null
    return
  }
  section.value = null
  void refreshConfig()
  void loadMedia()
}
function notifyConfigResult(target: ConfigTarget, result: AgentProjectConfigUpdateResult): void {
  const config = result.config
  let title = ''
  let message = ''
  if (target === 'videoAudio') {
    title = '声音模式已更新'
    message = `本项目使用「${audioModeLabel(config.videoAudioMode)}」。`
  } else if (target === 'video') {
    title = '视频通道已更新'
    message = `本项目视频使用「${config.videoRouteName || '未选择'}」，提示词格式 ${promptProfileLabel(config.videoPromptProfile)}。`
  } else if (target === 'image') {
    title = '生图通道已更新'
    const route = (result.media.routes || []).find(item => item.kind === 'image' && item.id === (config.imageRouteId || ''))
    message = config.imageRouteId ? `本项目生图使用「${route?.name || '已选通道'}」。` : '本项目生图跟随全局默认。'
  } else {
    title = '配音通道已更新'
    const route = (result.media.routes || []).find(item => item.kind === 'audio' && item.id === (config.audioRouteId || ''))
    message = config.audioRouteId ? `本项目配音使用「${route?.name || '已选通道'}」。` : '本项目配音跟随全局默认。'
  }
  if (result.invalidated > 0) message += `已有 ${result.invalidated} 条提示词审读记录失效，需按新配置重写并重新审读。`
  notify({
    title,
    message,
    kind: 'success',
    surface: 'toast',
    toast: result.invalidated > 0 ? '配置已更新，需重写提示词' : '配置已更新'
  })
}
async function applyConfig(patch: AgentProjectConfigPatch, target: ConfigTarget): Promise<void> {
  if (applying.value) return
  const projectId = props.projectId
  applying.value = true
  try {
    const result = await api.projectConfigUpdate(projectId, patch)
    if (projectId !== props.projectId) return
    emit('update:config', result.config)
    if (result.media) media.value = result.media
    pending.value = null
    notifyConfigResult(target, result)
  } catch (error: any) {
    notify({ title: '项目配置切换失败', message: ipcErrorMessage(error), kind: 'error' })
  } finally {
    applying.value = false
  }
}
async function previewThenApplyConfig(patch: AgentProjectConfigPatch, target: ConfigTarget): Promise<void> {
  if (applying.value) return
  try {
    const preview = await api.projectConfigPreview(props.projectId, patch)
    if (preview.promptConfigChanged && preview.impact.needsConfirm) {
      pending.value = { patch, preview, target }
      return
    }
  } catch (error: any) {
    notify({ title: '项目配置校验失败', message: ipcErrorMessage(error), kind: 'error' })
    return
  }
  await applyConfig(patch, target)
}
async function confirmConfigChange(): Promise<void> {
  const current = pending.value
  if (!current) return
  await applyConfig(current.patch, current.target)
}
async function recoverMcpRoute(kind: MediaKind, key: string): Promise<boolean> {
  const route = routesOf(kind).find(item => item.id === key) || null
  if (!route || route.available || route.source !== 'mcp' || !/^MCP 启动失败/.test(route.reason || '')) return true
  const match = /^mcp:(.+):(?:image|video|audio)$/.exec(route.id)
  if (!match) return false
  try {
    await api.capabilitiesLoadMcp(match[1])
    await loadMedia()
    const fixed = routesOf(kind).find(item => item.id === route.id)
    if (fixed?.available) return true
    notify({ title: 'MCP 重连失败', message: fixed?.reason || route.reason || '仍无法连接 MCP 服务器', kind: 'error' })
  } catch (error: any) {
    await loadMedia()
    notify({ title: 'MCP 重连失败', message: ipcErrorMessage(error, '无法连接 MCP 服务器'), kind: 'error' })
  }
  return false
}
async function chooseRoute(kind: MediaKind, key: string): Promise<void> {
  if (busy.value) return
  const nextId = key === '__auto__' ? null : key
  saving.value = kind
  try {
    if (nextId && !(await recoverMcpRoute(kind, nextId))) return
    if (nextId === routeIdOf(kind)) {
      closeMenu()
      return
    }
    closeMenu()
    const patch: AgentProjectConfigPatch = kind === 'image' ? { imageRouteId: nextId } : kind === 'video' ? { videoRouteId: nextId } : { audioRouteId: nextId }
    await previewThenApplyConfig(patch, kind)
  } finally {
    saving.value = null
  }
}
async function chooseAudioMode(mode: 'native' | 'post'): Promise<void> {
  if (busy.value) return
  if (props.config?.videoAudioMode === mode) {
    closeMenu()
    return
  }
  closeMenu()
  saving.value = 'videoAudio'
  try {
    await previewThenApplyConfig({ videoAudioMode: mode }, 'videoAudio')
  } finally {
    saving.value = null
  }
}
function openChannelSettings(): void {
  closeMenu()
  state.settingsOrigin = 'ai'
  state.settingsSection = 'media'
  state.view = 'settings'
}

onMounted(() => { void loadMedia() })
watch(() => props.projectId, () => {
  closeMenu()
  pending.value = null
  media.value = null
  saving.value = null
  applying.value = false
  mediaSeq += 1
  configSeq += 1
  void loadMedia()
})
watch(() => [state.settings.platforms, state.settings.mediaChannels, state.settings.media], () => {
  void loadMedia()
  if (open.value) void refreshConfig()
}, { deep: true })
watch(() => [props.config?.imageRouteId, props.config?.videoRouteId, props.config?.audioRouteId, props.config?.videoAudioMode].join('|'), () => {
  void loadMedia()
})
onBeforeUnmount(() => {
  mediaSeq += 1
  configSeq += 1
})
</script>

<template>
  <div class="proj-config">
    <UiPopover :open="open" align="start" :side-offset="6" content-class="proj-config-pop" @update:open="onOpenChange">
      <template #trigger>
        <button class="proj-config-trigger" :class="{ warn: triggerWarn, saving: busy }" :title="triggerTitle" :aria-expanded="open">
          <em>{{ summary }}</em>
          <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" /></svg>
        </button>
      </template>
      <div class="pc-panel">
        <div v-for="kind in ROUTE_KINDS" :key="kind" class="pc-sec">
          <button class="pc-row" :class="{ open: section === kind, off: routeOff(kind) }" :disabled="busy" @click="toggleSection(kind)">
            <span>{{ ROUTE_LABELS[kind] }}</span>
            <b>{{ routeDisplay[kind] }}</b>
            <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" /></svg>
          </button>
          <div v-if="section === kind" class="pc-options">
            <template v-for="item in routeOptions(kind)" :key="item.key">
              <div v-if="item.head" class="pc-group">{{ item.label }}</div>
              <button v-else class="pc-option" :class="{ on: item.active, retry: item.retry }" :disabled="busy || item.disabled" @click="chooseRoute(kind, item.key)">
                <span class="pc-option-main"><b>{{ item.label }}</b><em v-if="item.hint">{{ item.hint }}</em></span>
                <i v-if="item.active">✓</i>
              </button>
            </template>
            <div v-if="!routesOf(kind).length" class="pc-empty">还没有可用通道</div>
          </div>
        </div>
        <div class="pc-sec">
          <template v-if="config?.audioModeSelectable">
            <button class="pc-row" :class="{ open: section === 'audioMode' }" :disabled="busy" @click="toggleSection('audioMode')">
              <span>声音模式</span>
              <b>{{ audioModeLabel(config.videoAudioMode) }}</b>
              <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" /></svg>
            </button>
            <div v-if="section === 'audioMode'" class="pc-options">
              <button v-for="option in audioModeOptions" :key="option.key" class="pc-option" :class="{ on: option.active }" :disabled="busy" @click="chooseAudioMode(option.key as 'native' | 'post')">
                <span class="pc-option-main"><b>{{ option.label }}</b><em>{{ option.hint }}</em></span>
                <i v-if="option.active">✓</i>
              </button>
            </div>
          </template>
          <template v-else>
            <div class="pc-row static">
              <span>声音模式</span>
              <b>{{ config ? (config.videoRouteId ? audioModeLabel(config.videoAudioMode) : '未设置') : '读取中…' }}</b>
            </div>
            <div v-if="audioModeHint" class="pc-note">{{ audioModeHint }}</div>
          </template>
        </div>
        <button class="pc-manage" @click="openChannelSettings">管理生成通道…</button>
      </div>
    </UiPopover>
    <UiDialog :open="pending != null" title="切换项目制作配置" content-class="proj-config-confirm-dialog" @update:open="value => { if (!value && !applying) pending = null }">
      <div v-if="pending" class="proj-config-confirm">
        <p class="proj-config-confirm-lead">已有提示词和审读记录按当前制作配置生成，切换后需要按新配置重写并重新审读。</p>
        <div class="proj-config-changes">
          <div v-if="pending.preview.videoRouteChanged"><span>视频通道</span><em>{{ pending.preview.current.videoRouteName || '未选择' }} → {{ pending.preview.next.videoRouteName || '未选择' }}</em></div>
          <div v-if="pending.preview.profileChanged"><span>提示词格式</span><em>{{ promptProfileLabel(pending.preview.current.videoPromptProfile) }} → {{ promptProfileLabel(pending.preview.next.videoPromptProfile) }}</em></div>
          <div v-if="pending.preview.audioModeChanged"><span>声音模式</span><em>{{ audioModeLabel(pending.preview.current.videoAudioMode) }} → {{ audioModeLabel(pending.preview.next.videoAudioMode) }}</em></div>
        </div>
        <div class="proj-config-impact">
          <p>涉及 {{ pending.preview.impact.shots }} 个镜头（已有提示词 {{ pending.preview.impact.promptShots }} 个，已有审读记录 {{ pending.preview.impact.reviewedShots }} 个）：</p>
          <div class="proj-config-impact-list">
            <span v-for="label in pending.preview.impact.labels.slice(0, 30)" :key="label">{{ label }}</span>
            <span v-if="pending.preview.impact.labels.length > 30">等 {{ pending.preview.impact.labels.length }} 个</span>
          </div>
        </div>
      </div>
      <footer class="modal-foot">
        <div class="modal-foot-actions">
          <button class="btn" :disabled="applying" @click="pending = null">取消</button>
          <button class="btn primary" :disabled="applying" @click="confirmConfigChange">{{ applying ? '切换中…' : '确认切换' }}</button>
        </div>
      </footer>
    </UiDialog>
  </div>
</template>

<style scoped>
.proj-config{display:flex;align-items:center;min-width:0;flex:0 1 auto;margin-left:6px;justify-self:start}
.proj-config-trigger{height:30px;min-width:0;max-width:420px;border:0;border-radius:6px;background:transparent;color:var(--ink);display:flex;align-items:center;gap:6px;padding:0 6px;cursor:pointer;font-size:12px;white-space:nowrap;transition:background .12s}
.proj-config-trigger:hover{background:var(--surface-2)}
.proj-config-trigger.saving{opacity:.65}
.proj-config-trigger.warn em{color:var(--warn)}
.proj-config-trigger>svg{width:10px;height:10px;flex:none;color:var(--muted)}
.proj-config-trigger em{font-style:normal;color:var(--muted);overflow:hidden;text-overflow:ellipsis;min-width:0}
.proj-config-trigger:hover em{color:var(--ink)}
:global(.proj-config-pop){width:380px;max-width:92vw;padding:0;overflow:hidden}
.pc-panel{max-height:min(70vh,520px);overflow-y:auto;padding:6px}
.pc-sec + .pc-sec{border-top:1px solid var(--line2)}
.pc-row{width:100%;height:36px;border:0;border-radius:6px;background:transparent;color:var(--ink);display:flex;align-items:center;gap:8px;padding:0 8px;cursor:pointer;font-size:12px;text-align:left}
.pc-row:hover:not(:disabled){background:var(--menu-hover)}
.pc-row:disabled{cursor:default;opacity:.6}
.pc-row.static{cursor:default}
.pc-row>span{flex:none;width:68px;color:var(--muted)}
.pc-row>b{flex:1;min-width:0;font-weight:500;color:var(--ink);text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pc-row.off>b{color:var(--warn)}
.pc-row>svg{width:10px;height:10px;flex:none;color:var(--muted);transition:transform .15s}
.pc-row.open>svg{transform:rotate(180deg)}
.pc-options{padding:2px 0 6px}
.pc-group{padding:5px 9px 2px;font-size:11px;color:var(--muted)}
.pc-option{width:100%;border:0;border-radius:6px;background:transparent;color:var(--ink);display:flex;align-items:center;gap:10px;text-align:left;padding:6px 9px;cursor:pointer}
.pc-option:hover:not(:disabled),.pc-option.on{background:var(--menu-hover)}
.pc-option:disabled{cursor:default;opacity:.5}
.pc-option.retry{opacity:.6}
.pc-option.retry:hover:not(:disabled){opacity:.9}
.pc-option-main{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.pc-option-main b{font-size:12px;font-weight:500;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pc-option-main em{font-style:normal;font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pc-option>i{font-style:normal;font-size:11px;color:var(--accent-deep);flex:none}
.pc-empty{padding:6px 9px;font-size:11px;color:var(--muted)}
.pc-note{padding:0 8px 8px 76px;font-size:11px;line-height:1.4;color:var(--muted)}
.pc-manage{width:100%;border:0;border-top:1px solid var(--line2);border-radius:0 0 6px 6px;background:transparent;color:var(--muted);font-size:12px;text-align:left;padding:10px 8px;cursor:pointer}
.pc-manage:hover{color:var(--ink);background:var(--menu-hover)}
:global(.proj-config-confirm-dialog){width:460px;max-width:92vw}
.proj-config-confirm{padding:12px 14px 4px;display:flex;flex-direction:column;gap:10px;font-size:12px;line-height:1.55;color:var(--ink)}
.proj-config-confirm-lead{margin:0;color:var(--muted)}
.proj-config-changes{display:flex;flex-direction:column;gap:5px;padding:8px 10px;border:1px solid var(--line2);border-radius:8px;background:var(--surface-2)}
.proj-config-changes>div{display:flex;gap:10px;align-items:baseline}
.proj-config-changes span{flex:none;width:72px;color:var(--muted)}
.proj-config-changes em{font-style:normal;color:var(--ink);font-weight:500}
.proj-config-impact{display:flex;flex-direction:column;gap:6px}
.proj-config-impact p{margin:0;color:var(--muted)}
.proj-config-impact-list{display:flex;flex-wrap:wrap;gap:4px;max-height:132px;overflow:auto}
.proj-config-impact-list span{font-size:11px;line-height:1.4;padding:2px 6px;border-radius:4px;background:var(--surface-2);color:var(--ink);white-space:nowrap}
</style>
