import { reactive } from 'vue'
import { api } from './ipc'
import { state } from './store'
import type { AiProjectBundle, AiProjectCreateInput, AiProjectPatch, AiProjectSummary, AiSourceAsset } from '../../../shared/ai'

export interface AiState {
  projects: AiProjectSummary[]
  sources: AiSourceAsset[]
  bundle: AiProjectBundle | null
  libraryPath: string
  loadingProjects: boolean
  loadingSources: boolean
}

export const aiState = reactive<AiState>({
  projects: [],
  sources: [],
  bundle: null,
  libraryPath: '',
  loadingProjects: false,
  loadingSources: false
})

type AiAssetLabelSource = { id?: number; assetId?: number; kind: string; title?: string | null; name?: string | null }
const AI_ASSET_KIND_LABELS: Record<string, string> = { image: '图片素材', text: '文字素材' }

export function aiAssetDisplayName(asset: AiAssetLabelSource, siblings: readonly AiAssetLabelSource[] = aiState.sources): string {
  const title = String(asset.title || '').trim()
  const name = String(asset.name || '').trim()
  const filenameLike = /\.[a-z0-9]{2,6}$/i.test(title)
  if (title && title !== name && !filenameLike) return title
  const id = Number(asset.id ?? asset.assetId)
  const index = siblings.filter(item => item.kind === asset.kind).findIndex(item => Number(item.id ?? item.assetId) === id)
  const kind = AI_ASSET_KIND_LABELS[asset.kind] || '素材'
  return index >= 0 ? `${kind} ${index + 1}` : kind
}

let projectsSeq = 0
let sourcesSeq = 0
let bundleGeneration = 0

function syncLibrary(): void {
  const path = state.library?.path || ''
  if (aiState.libraryPath === path) return
  aiState.libraryPath = path
  aiState.projects = []
  aiState.sources = []
  aiState.bundle = null
  bundleGeneration += 1
}

export async function loadAiProjects(): Promise<void> {
  syncLibrary()
  const seq = ++projectsSeq
  const libraryPath = aiState.libraryPath
  aiState.loadingProjects = true
  try {
    const projects = await api.aiProjects()
    if (seq !== projectsSeq || libraryPath !== aiState.libraryPath) return
    aiState.projects = projects
    if (aiState.bundle && !projects.some(p => p.id === aiState.bundle?.project.id)) aiState.bundle = null
  } finally {
    if (seq === projectsSeq) aiState.loadingProjects = false
  }
}

export async function loadAiSources(): Promise<void> {
  syncLibrary()
  const seq = ++sourcesSeq
  const libraryPath = aiState.libraryPath
  aiState.loadingSources = true
  try {
    const sources = await api.aiSources()
    if (seq !== sourcesSeq || libraryPath !== aiState.libraryPath) return
    aiState.sources = sources
  } finally {
    if (seq === sourcesSeq) aiState.loadingSources = false
  }
}

export async function createAiProject(input: AiProjectCreateInput): Promise<AiProjectBundle> {
  if (!input.seriesId) throw new Error('项目必须归属系列，请先选择或新建系列')
  syncLibrary()
  const generation = ++bundleGeneration
  const bundle = await api.aiCreate(input)
  if (!bundle) throw new Error('项目创建失败')
  if (generation === bundleGeneration) aiState.bundle = bundle
  await loadAiProjects()
  return bundle
}

export async function openAiProject(id: number): Promise<AiProjectBundle> {
  syncLibrary()
  const generation = ++bundleGeneration
  const bundle = await api.aiGet(id)
  if (!bundle) throw new Error('项目不存在')
  if (generation === bundleGeneration) aiState.bundle = bundle
  return bundle
}

export function closeAiProject(): void {
  bundleGeneration += 1
  aiState.bundle = null
}

export async function updateAiProject(patch: AiProjectPatch): Promise<AiProjectBundle> {
  const id = aiState.bundle?.project.id
  if (!id) throw new Error('未打开项目')
  const generation = bundleGeneration
  const bundle = await api.aiUpdate(id, patch)
  if (!bundle) throw new Error('项目更新失败')
  if (generation === bundleGeneration && aiState.bundle?.project.id === id) aiState.bundle = bundle
  const index = aiState.projects.findIndex(p => p.id === id)
  if (index >= 0) aiState.projects[index] = bundle.project
  return bundle
}

export async function addAiAssets(assetIds: number[], origins?: ('material' | 'workbench')[]): Promise<AiProjectBundle> {
  const id = aiState.bundle?.project.id
  if (!id) throw new Error('未打开项目')
  const generation = bundleGeneration
  const bundle = await api.aiAddAssets(id, assetIds, origins)
  if (!bundle) throw new Error('添加素材失败')
  if (generation === bundleGeneration && aiState.bundle?.project.id === id) aiState.bundle = bundle
  const index = aiState.projects.findIndex(p => p.id === id)
  if (index >= 0) aiState.projects[index] = bundle.project
  return bundle
}

export function projectSwitcherItems(projects: any[] | undefined, current: { id?: number; name?: string } | null | undefined, recentLimit = 6) {
  const list = Array.isArray(projects) ? projects : []
  const currentId = Number(current?.id || 0)
  const currentItem = currentId
    ? list.find((item: any) => Number(item.id) === currentId) || { id: currentId, name: current?.name || '当前项目' }
    : null
  const recent = list
    .filter((item: any) => Number(item.id) !== currentId)
    .sort((a: any, b: any) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    .slice(0, recentLimit)
  const items: any[] = []
  if (currentItem) {
    items.push({ key: 'h:current', label: '当前项目', disabled: true })
    items.push({ key: `p:${currentItem.id}`, label: currentItem.name, active: true })
  }
  if (recent.length) {
    items.push({ key: 'h:recent', label: '最近项目', disabled: true })
    recent.forEach((item: any) => items.push({ key: `p:${item.id}`, label: item.name }))
  }
  items.push({ key: 'sep', label: '', separator: true })
  items.push({ key: 'all', label: '全部项目' })
  items.push({ key: 'new', label: '＋ 新建项目' })
  return items
}