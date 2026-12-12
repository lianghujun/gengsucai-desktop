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

function syncLibrary(): void {
  const path = state.library?.path || ''
  if (aiState.libraryPath === path) return
  aiState.libraryPath = path
  aiState.projects = []
  aiState.sources = []
  aiState.bundle = null
}

export async function loadAiProjects(): Promise<void> {
  syncLibrary()
  aiState.loadingProjects = true
  try {
    aiState.projects = await api.aiProjects()
    if (aiState.bundle && !aiState.projects.some(p => p.id === aiState.bundle?.project.id)) aiState.bundle = null
  } finally {
    aiState.loadingProjects = false
  }
}

export async function loadAiSources(): Promise<void> {
  syncLibrary()
  aiState.loadingSources = true
  try {
    aiState.sources = await api.aiSources()
  } finally {
    aiState.loadingSources = false
  }
}

export async function createAiProject(input: AiProjectCreateInput): Promise<AiProjectBundle> {
  const bundle = await api.aiCreate(input)
  if (!bundle) throw new Error('项目创建失败')
  aiState.bundle = bundle
  await loadAiProjects()
  return bundle
}

export async function openAiProject(id: number): Promise<AiProjectBundle> {
  const bundle = await api.aiGet(id)
  if (!bundle) throw new Error('项目不存在')
  aiState.bundle = bundle
  return bundle
}

export function closeAiProject(): void {
  aiState.bundle = null
}

export async function updateAiProject(patch: AiProjectPatch): Promise<AiProjectBundle> {
  const id = aiState.bundle?.project.id
  if (!id) throw new Error('未打开项目')
  const bundle = await api.aiUpdate(id, patch)
  if (!bundle) throw new Error('项目更新失败')
  if (aiState.bundle?.project.id === id) aiState.bundle = bundle
  const index = aiState.projects.findIndex(p => p.id === id)
  if (index >= 0) aiState.projects[index] = bundle.project
  return bundle
}

export async function deleteAiProject(id: number): Promise<void> {
  const ok = await api.aiDelete(id)
  if (!ok) throw new Error('项目删除失败')
  if (aiState.bundle?.project.id === id) aiState.bundle = null
  await loadAiProjects()
}

export async function addAiAssets(assetIds: number[], origins?: ('material' | 'workbench')[]): Promise<AiProjectBundle> {
  const id = aiState.bundle?.project.id
  if (!id) throw new Error('未打开项目')
  const bundle = await api.aiAddAssets(id, assetIds, origins)
  if (!bundle) throw new Error('添加素材失败')
  aiState.bundle = bundle
  const index = aiState.projects.findIndex(p => p.id === id)
  if (index >= 0) aiState.projects[index] = bundle.project
  return bundle
}