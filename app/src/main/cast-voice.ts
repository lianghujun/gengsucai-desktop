import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  CapabilityList, CastVoiceEvent, CastVoiceGenerateResult, CastVoicePromptResult, SettingsState
} from '../shared/types'
import { castRefRel, isGroupCastRole, pickShotCastRef, type AiCastRole } from '../shared/ai'
import { resizedCopy, resolveAnalysisRuntime } from './analysis'
import { projectRouteLocks } from './project-config'
import type { LibraryDB } from './db'
import { appLog } from './logger'
import { enqueueTaskWithId, getTasks } from './tasks'
import { draftVoicePrompt } from './vlm'
import { resolveVoiceboxRoute, voiceboxGenerateDesignedWav, voiceboxWavDurationMs, voiceReferenceSampleText } from './voicebox'
import { copyVoiceToDir } from './voice-export'

function loadCastVoiceRole(db: LibraryDB, projectId: number, castId: string): AiCastRole {
  const id = String(castId || '').trim()
  if (!id) throw new Error('castId 不能为空')
  const bundle = db.getAiOutlineBundle(Number(projectId))
  if (!bundle) throw new Error('项目不存在')
  const role = bundle.cast.find(item => String(item.id) === id)
  if (!role) throw new Error('角色不存在')
  if (role.kind === 'scene') throw new Error('场景角色不需要参考音色')
  if (isGroupCastRole(role)) throw new Error('群像/群声角色不需要参考音色')
  return role
}

function castImagePath(root: string, role: AiCastRole): string | null {
  const refs = Array.isArray(role.refs) ? role.refs : []
  const preferred = pickShotCastRef(role.kind, refs)
  const ordered = [preferred, ...refs.map(ref => castRefRel(ref))].filter(Boolean)
  for (const rel of [...new Set(ordered)]) {
    const abs = path.join(root, rel)
    if (fs.existsSync(abs)) return abs
  }
  return null
}

export async function writeCastVoicePrompt(
  db: LibraryDB,
  root: string,
  projectId: number,
  castId: string,
  settings: SettingsState,
  signal?: AbortSignal
): Promise<CastVoicePromptResult> {
  const pid = Number(projectId)
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('缺少项目 ID')
  const role = loadCastVoiceRole(db, pid, castId)
  const runtime = resolveAnalysisRuntime(settings)
  const image = castImagePath(root, role)
  let tmpDir = ''
  let imageFile: string | null = null
  if (image) {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-cast-voice-prompt-'))
    imageFile = resizedCopy(image, tmpDir)
  }
  try {
    const prompt = await draftVoicePrompt(runtime, {
      name: role.name,
      kind: role.kind === 'prop' ? 'prop' : 'role',
      subject: role.kind === 'prop' ? '道具' : '角色',
      description: role.description || '',
      traits: [],
      imageFile
    }, signal)
    if (!prompt) throw new Error('素材分析模型没有返回造声提示词')
    const saved = db.setProjectCastVoiceSpec(pid, role.id, { prompt })
    if (!saved) throw new Error('造声提示词保存失败')
    appLog('info', 'cast.voice', 'AI 书写造声提示词', {
      projectId: pid,
      castId: role.id,
      name: role.name,
      model: runtime.name || runtime.model,
      chars: prompt.length
    })
    return { projectId: pid, castId: role.id, name: role.name, prompt }
  } finally {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

export function enqueueCastVoiceGenerate(input: {
  db: LibraryDB
  root: string
  settings: SettingsState
  capabilities: CapabilityList | null
  projectId: number
  castId: string
  prompt?: string
  emit: (event: CastVoiceEvent) => void
}): CastVoiceGenerateResult {
  const projectId = Number(input.projectId)
  if (!Number.isInteger(projectId) || projectId <= 0) throw new Error('缺少项目 ID')
  const role = loadCastVoiceRole(input.db, projectId, input.castId)
  const castId = role.id
  const requested = input.prompt !== undefined ? String(input.prompt).trim() : undefined
  if (requested !== undefined && requested !== ((role.voiceSpec?.prompt || '').trim())) {
    const saved = input.db.setProjectCastVoiceSpec(projectId, castId, { prompt: requested })
    if (!saved) throw new Error('造声提示词保存失败')
  }
  const effectivePrompt = requested !== undefined ? requested : (role.voiceSpec?.prompt || '').trim()
  const active = getTasks().find(task => task.kind === 'cast-voice' && task.projectId === projectId && task.castId === castId && (task.status === 'queued' || task.status === 'running'))
  if (active) return { projectId, castId, queued: false, taskId: active.id }
  const locks = projectRouteLocks(input.db, projectId)
  const { route, base } = resolveVoiceboxRoute(input.settings, input.capabilities, locks)
  if (!effectivePrompt) resolveAnalysisRuntime(input.settings)
  const controller = new AbortController()
  const label = role.name || '角色'
  const { id: taskId, done } = enqueueTaskWithId<AiCastRole>({
    kind: 'cast-voice',
    label: `生成音色参考 ${label}`,
    detail: '音色参考',
    priority: 'interactive',
    resource: 'llm',
    modelKey: `voicebox:${base}`,
    projectId,
    castId,
    run: async context => {
      let prompt = effectivePrompt
      try {
        const bundle = input.db.getAiOutlineBundle(projectId)
        const current = bundle?.cast.find(item => String(item.id) === castId)
        if (!current) throw new Error('角色已删除')
        if (!prompt) {
          context.update(10, '书写造声提示词')
          const written = await writeCastVoicePrompt(input.db, input.root, projectId, castId, input.settings, controller.signal)
          prompt = written.prompt.trim()
          if (!prompt) throw new Error('造声提示词为空')
        }
        const wav = await voiceboxGenerateDesignedWav({
          base,
          name: label,
          prompt,
          text: voiceReferenceSampleText(label),
          scope: 'cast.voice',
          signal: controller.signal,
          onStage: stage => {
            if (stage === 'model') context.update(30, '检查音色设计模型')
            else if (stage === 'profile') context.update(40, '设计音色')
            else context.update(65, '合成参考音频')
          }
        })
        context.update(85, '保存音色参考')
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gengshipin-cast-voice-gen-'))
        try {
          const file = path.join(tmpDir, 'voice.wav')
          fs.writeFileSync(file, wav)
          const saved = input.db.setProjectCastVoice(projectId, castId, file)
          if (!saved) throw new Error('音色参考写入失败')
          const durationMs = voiceboxWavDurationMs(wav)
          appLog('info', 'cast.voice', 'AI 生成音色参考', {
            projectId,
            castId,
            name: label,
            durationMs,
            route: route.name,
            promptWritten: !effectivePrompt
          })
          input.emit({ projectId, castId, label, status: 'done', durationMs, error: null })
          return saved.cast.find(item => String(item.id) === castId) || current
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true })
        }
      } catch (error: any) {
        if (controller.signal.aborted) {
          input.emit({ projectId, castId, label, status: 'cancelled', error: null })
          throw error
        }
        const message = error?.message || '生成音色参考失败'
        appLog('warn', 'cast.voice', 'AI 生成音色参考失败', { projectId, castId, name: label, error: message })
        input.emit({ projectId, castId, label, status: 'failed', error: message })
        throw error
      }
    },
    cancel: () => controller.abort()
  })
  done.catch(() => {})
  return { projectId, castId, queued: true, taskId }
}

export function downloadCastVoice(db: LibraryDB, root: string, projectId: number, castId: string, dir: string): { path: string; bytes: number } {
  const pid = Number(projectId)
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('缺少项目 ID')
  const id = String(castId || '').trim()
  if (!id) throw new Error('castId 不能为空')
  const bundle = db.getAiOutlineBundle(pid)
  if (!bundle) throw new Error('项目不存在')
  const role = bundle.cast.find(item => String(item.id) === id)
  if (!role) throw new Error('角色不存在')
  const rel = String(role.voiceRel || '').trim()
  if (!rel) throw new Error('该角色还没有音色参考音频')
  const base = path.resolve(root)
  const src = path.resolve(base, rel)
  if (!src.startsWith(base + path.sep)) throw new Error('音色参考路径异常')
  return copyVoiceToDir(src, role.name || '', dir)
}
