export type WorkspaceKind = 'image' | 'video' | 'audio' | 'text' | 'file'
export type WorkspaceIconKind = 'folder' | 'image' | 'video' | 'audio' | 'text' | 'code' | 'data' | 'archive' | 'file'

export interface WorkspaceItem {
  path: string
  name: string
  bytes: number
  modifiedAt: string
  kind: WorkspaceKind
  url?: string | null
}

export interface WorkspaceTreeNode {
  key: string
  name: string
  path: string
  type: 'dir' | 'file'
  children: WorkspaceTreeNode[]
  files: number
  item?: WorkspaceItem
}

export interface WorkspaceTreeRow {
  node: WorkspaceTreeNode
  depth: number
}

const AREA_ORDER = ['in', 'out', 'tmp']
const AREA_LABEL: Record<string, string> = {
  in: '输入', out: '产出', tmp: '临时', source: '授权目录',
  renders: '成片', results: '镜头结果', frames: '首尾帧', audio: '配音',
  'cast-refs': '角色参考', 'cast-voices': '音色参考', timeline: '混音', voices: '声音'
}
const PROJECT_AREA_ORDER = ['renders', 'results', 'frames', 'audio', 'cast-refs', 'cast-voices', 'timeline', 'voices']
const SECOND_LEVEL_LABEL: Record<string, string> = {
  ambient: '环境音',
  audio: '音频',
  data: '数据',
  platform: '通道',
  refs: '参考',
  reports: '报告',
  tmp: '临时',
  frames: '帧',
  images: '图片',
  video: '视频',
  videos: '视频',
  prompts: '提示词',
  scripts: '脚本',
  plan: '计划',
  assets: '素材',
  voice: '声音',
  tts: '配音',
  subtitles: '字幕',
  exports: '导出',
  logs: '日志',
  cache: '缓存'
}
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'avif'])
const VIDEO_EXT = new Set(['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'])
const TEXT_EXT = new Set(['txt', 'md', 'log', 'srt', 'vtt'])
const AUDIO_EXT = new Set(['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg'])
const DATA_EXT = new Set(['json', 'yaml', 'yml', 'csv', 'tsv'])
const CODE_EXT = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'css', 'html', 'htm', 'py', 'java', 'sh', 'ps1', 'bat'])
const ARCHIVE_EXT = new Set(['zip', '7z', 'rar', 'tar', 'gz'])

export function buildWorkspaceTree(items: WorkspaceItem[], query = ''): WorkspaceTreeNode[] {
  const keyword = query.trim().toLowerCase()
  const roots = new Map<string, WorkspaceTreeNode>()
  for (const item of items) {
    if (keyword && !item.name.toLowerCase().includes(keyword)) continue
    const segments = item.path.split('/').filter(Boolean)
    if (!segments.length) continue
    let rootKey = segments[0]
    let rootName = AREA_LABEL[segments[0]] || segments[0]
    let rootPath = segments[0]
    let rest = segments.slice(1)
    if (segments[0] === 'source' && segments.length >= 2) {
      rootKey = `source:${segments[1]}`
      rootName = `授权目录 / ${segments[1]}`
      rootPath = `source/${segments[1]}`
      rest = segments.slice(2)
    }
    if (!rest.length) continue
    let node = roots.get(rootKey)
    if (!node) {
      node = { key: rootKey, name: rootName, path: rootPath, type: 'dir', children: [], files: 0 }
      roots.set(rootKey, node)
    }
    node.files += 1
    for (const segment of rest.slice(0, -1)) {
      let child = node.children.find(entry => entry.type === 'dir' && entry.path === `${node.path}/${segment}`)
      if (!child) {
        const childPath = `${node.path}/${segment}`
        child = {
          key: childPath,
          name: childPath.split('/').length === 2 ? workspaceSecondLevelLabel(segment) : segment,
          path: `${node.path}/${segment}`,
          type: 'dir',
          children: [],
          files: 0
        }
        node.children.push(child)
      }
      node = child
      node.files += 1
    }
    node.children.push({
      key: item.path,
      name: item.name,
      path: item.path,
      type: 'file',
      children: [],
      files: 1,
      item
    })
  }
  const list = [...roots.values()]
  for (const root of list) sortNode(root)
  return list.sort((a, b) => rootOrder(a.key) - rootOrder(b.key) || a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true }))
}

export function flattenWorkspaceTree(roots: WorkspaceTreeNode[], isOpen: (node: WorkspaceTreeNode) => boolean): WorkspaceTreeRow[] {
  const rows: WorkspaceTreeRow[] = []
  const walk = (nodes: WorkspaceTreeNode[], depth: number): void => {
    for (const node of nodes) {
      rows.push({ node, depth })
      if (node.type === 'dir' && isOpen(node)) walk(node.children, depth + 1)
    }
  }
  walk(roots, 0)
  return rows
}

export function workspaceSecondLevelLabel(name: string): string {
  return SECOND_LEVEL_LABEL[String(name || '').toLowerCase()] || name
}

export function workspacePathLabel(path: string): string {
  return String(path || '').split('/').filter(Boolean).map((segment, index) => {
    if (index === 0) return AREA_LABEL[segment] || segment
    if (index === 1 && path.startsWith('source/')) return segment
    if (index === 1) return workspaceSecondLevelLabel(segment)
    return segment
  }).join(' / ')
}

export function workspaceIconKind(item: Pick<WorkspaceItem, 'kind' | 'name'>): WorkspaceIconKind {
  const ext = item.name.includes('.') ? item.name.split('.').pop()!.toLowerCase() : ''
  if (item.kind === 'image' || IMAGE_EXT.has(ext)) return 'image'
  if (item.kind === 'video' || VIDEO_EXT.has(ext)) return 'video'
  if (item.kind === 'audio' || AUDIO_EXT.has(ext)) return 'audio'
  if (DATA_EXT.has(ext)) return 'data'
  if (CODE_EXT.has(ext)) return 'code'
  if (ARCHIVE_EXT.has(ext)) return 'archive'
  if (item.kind === 'text' || TEXT_EXT.has(ext)) return 'text'
  return 'file'
}

function sortNode(node: WorkspaceTreeNode): void {
  node.children.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
    return a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true })
  })
  for (const child of node.children) if (child.type === 'dir') sortNode(child)
}

function rootOrder(key: string): number {
  if (key.startsWith('source:')) return 10
  const index = AREA_ORDER.indexOf(key)
  if (index >= 0) return index
  const projectIndex = PROJECT_AREA_ORDER.indexOf(key)
  return projectIndex >= 0 ? 20 + projectIndex : 99
}
