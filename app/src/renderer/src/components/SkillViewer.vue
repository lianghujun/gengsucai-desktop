<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { api, ipcErrorMessage } from '../ipc'
import AgentMarkdown from './AgentMarkdown.vue'
import UiDialog from '../ui/UiDialog.vue'

type SkillInfo = { id: string; name: string; dir?: string; description?: string; version?: string | null; source?: string }
const props = defineProps<{ skill: SkillInfo }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const maximized = ref(false)
const loading = ref(true)
const loadError = ref('')
const mainText = ref('')
const files = ref<string[]>([])
const filesTruncated = ref(false)
const activePath = ref('')
const fileText = ref('')
const fileLoading = ref(false)
const fileError = ref('')
const query = ref('')
let mainSeq = 0
let fileSeq = 0

const GROUP_LABELS: Record<string, string> = { inputs: '输入契约', outputs: '输出契约', prompts: '提示词模板', references: '说明文档', scripts: '脚本', assets: '资源' }
const GROUP_ORDER = ['inputs', 'outputs', 'prompts', 'references', 'scripts', 'assets']

const groups = computed(() => {
  const q = query.value.trim().toLowerCase()
  const buckets = new Map<string, string[]>()
  for (const path of files.value) {
    if (q && !path.toLowerCase().includes(q)) continue
    const top = path.split('/')[0] || ''
    if (!buckets.has(top)) buckets.set(top, [])
    buckets.get(top)!.push(path)
  }
  const tops = [...buckets.keys()].sort((a, b) => {
    const ia = GROUP_ORDER.indexOf(a)
    const ib = GROUP_ORDER.indexOf(b)
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b)
  })
  return tops.map(top => ({
    key: top,
    label: GROUP_LABELS[top] || top,
    files: buckets.get(top)!.slice().sort((a, b) => a.localeCompare(b, 'zh'))
  }))
})
const isMarkdown = computed(() => /\.md$/i.test(activePath.value))
const fileLabel = (path: string) => {
  const top = path.split('/')[0] || ''
  return path.startsWith(top + '/') ? path.slice(top.length + 1) : path
}

async function loadMain(): Promise<void> {
  const seq = ++mainSeq
  loading.value = true
  loadError.value = ''
  try {
    const result = await api.capabilitiesSkillText(props.skill.id)
    if (seq !== mainSeq) return
    mainText.value = result?.text || ''
    files.value = (Array.isArray(result?.files) ? result.files : []).map((item: string) => String(item).replace(/\\/g, '/'))
    filesTruncated.value = result?.filesTruncated === true
    if (activePath.value && !files.value.includes(activePath.value)) {
      activePath.value = ''
      fileText.value = ''
      fileError.value = ''
    }
    if (activePath.value) void openFile(activePath.value)
  } catch (error) {
    if (seq !== mainSeq) return
    loadError.value = ipcErrorMessage(error, '无法读取技能正文')
  } finally {
    if (seq === mainSeq) loading.value = false
  }
}

async function openFile(path: string): Promise<void> {
  const seq = ++fileSeq
  activePath.value = path
  fileText.value = ''
  fileError.value = ''
  if (!path) {
    fileLoading.value = false
    return
  }
  fileLoading.value = true
  try {
    const result = await api.capabilitiesSkillResource(props.skill.id, path)
    if (seq !== fileSeq) return
    fileText.value = result?.text || ''
  } catch (error) {
    if (seq !== fileSeq) return
    fileError.value = ipcErrorMessage(error, '无法读取文件')
  } finally {
    if (seq === fileSeq) fileLoading.value = false
  }
}

onMounted(() => { void loadMain() })
watch(() => props.skill.id, () => {
  activePath.value = ''
  fileText.value = ''
  fileError.value = ''
  query.value = ''
  void loadMain()
})
</script>

<template>
  <UiDialog :open="true" :title="skill.name" :content-class="maximized ? 'skill-viewer maximized' : 'skill-viewer'" hide-header @update:open="value => { if (!value) emit('close') }">
    <header class="skill-viewer-head">
      <div class="skill-viewer-title">
        <div class="skill-viewer-name">
          <b>{{ skill.name }}</b>
          <span v-if="skill.source === 'builtin'" class="skill-viewer-badge">内置</span>
          <em v-if="skill.version">v{{ skill.version }}</em>
        </div>
        <span class="skill-viewer-dir" :title="skill.dir || ''">{{ skill.dir }}</span>
      </div>
      <div class="skill-viewer-actions">
        <button class="icon-btn" :title="maximized ? '还原窗口' : '最大化'" :aria-label="maximized ? '还原窗口' : '最大化'" @click="maximized = !maximized">
          <span class="skill-window-glyph" :class="{ restore: maximized }" aria-hidden="true">{{ maximized ? '⧉' : '□' }}</span>
        </button>
        <button class="icon-btn" title="关闭" aria-label="关闭" @click="emit('close')">✕</button>
      </div>
    </header>
    <div class="skill-viewer-body">
      <aside class="skill-viewer-nav" aria-label="技能文件">
        <label class="skill-viewer-filter"><input v-model="query" placeholder="筛选文件" /></label>
        <button class="skill-viewer-file" :class="{ on: !activePath }" @click="openFile('')">
          <b>技能说明</b>
          <small>SKILL.md</small>
        </button>
        <template v-for="group in groups" :key="group.key">
          <div class="skill-viewer-group">{{ group.label }}<span>{{ group.files.length }}</span></div>
          <button v-for="path in group.files" :key="path" class="skill-viewer-file" :class="{ on: activePath === path }" :title="path" @click="openFile(path)">
            <b>{{ fileLabel(path) }}</b>
          </button>
        </template>
        <div v-if="loading" class="skill-viewer-empty">读取中…</div>
        <div v-else-if="filesTruncated" class="skill-viewer-empty">文件超过 500 个，仅显示前面部分</div>
        <div v-else-if="!groups.length && query.trim()" class="skill-viewer-empty">没有匹配的文件</div>
      </aside>
      <main class="skill-viewer-doc">
        <div class="skill-viewer-crumb">{{ activePath || 'SKILL.md' }}</div>
        <div v-if="loading" class="skill-viewer-empty">读取中…</div>
        <div v-else-if="loadError" class="skill-viewer-empty">{{ loadError }}</div>
        <AgentMarkdown v-else-if="!activePath" :content="mainText" />
        <div v-else-if="fileLoading" class="skill-viewer-empty">读取中…</div>
        <div v-else-if="fileError" class="skill-viewer-empty">{{ fileError }}</div>
        <AgentMarkdown v-else-if="isMarkdown" :content="fileText" />
        <pre v-else class="skill-viewer-code"><code>{{ fileText }}</code></pre>
      </main>
    </div>
  </UiDialog>
</template>
