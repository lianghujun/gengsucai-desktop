import fs from 'node:fs'
import path from 'node:path'
import type { LibraryDB } from '../db'
import { wavDurationMs, type IndividualDB } from '../individuals'
import type { LibraryImportOutcome, LibraryImportRequest, LibraryImportTarget, LibraryUpdateResult } from '../../shared/types'
import { appLog } from '../logger'
import { isAnalysisActive, isIndividualAnalysisActive } from '../analysis'
import { removeAssetFiles } from '../asset-storage'
import { deriveIndividualName, expandImportPaths, expandIndividualImages, importFilesInto, kindOfFile } from '../library-import'

export interface LibraryCommandContext {
  lib: { root: string; db: LibraryDB } | null
  wb: { root: string; db: LibraryDB } | null
  individualsDb: IndividualDB | null
}

export interface ConvertSceneAssetResult {
  individualId: number
  individualName: string
  assetId: number
  assetTitle: string
  removedFiles: number
}

function actorLabel(actor?: { kind: string }): string {
  return actor?.kind === 'agent' ? 'agent' : 'user'
}

function emptyOutcome(target: LibraryImportTarget): LibraryImportOutcome {
  return { target, imported: 0, duplicated: 0, failed: [], ids: [], created: [] }
}

function createIndividualFromImages(input: {
  individualsDb: IndividualDB
  files: string[]
  target: 'individual' | 'prop'
  split?: boolean
}): { ids: number[]; failed: { file: string; reason: string }[] } {
  const images = expandIndividualImages(input.files)
  if (!images.length) throw new Error('没有可用的图片')
  const kind = input.target === 'prop' ? 'prop' : 'individual'
  const fallbackName = input.target === 'prop' ? '新建道具' : '新建个体'
  const ids: number[] = []
  const failed: { file: string; reason: string }[] = []
  const groups = input.split ? images.map(file => [file]) : [images]
  for (const group of groups) {
    try {
      const derived = deriveIndividualName(group)
      const name = derived === '新建个体' ? fallbackName : derived
      const record = input.individualsDb.create({
        name,
        alias: '',
        kind,
        description: '',
        traits: [],
        rights: ''
      })
      const copied = input.individualsDb.importRefs(record.id, group)
      if (!copied) throw new Error('图片导入失败')
      ids.push(record.id)
    } catch (error: any) {
      failed.push({ file: group[0], reason: error?.message || '导入失败' })
    }
  }
  return { ids, failed }
}

export function convertSceneAssetCommand(input: {
  db: LibraryDB
  individualsDb: IndividualDB | null
  assetId: number
  target: 'individual' | 'prop'
  actor?: { kind: string; sessionId?: string; turnId?: string }
}): ConvertSceneAssetResult {
  if (!input.individualsDb) throw new Error('个体库未打开')
  const assetId = Number(input.assetId)
  if (!Number.isInteger(assetId) || assetId <= 0) throw new Error('缺少素材 ID')
  const detail = input.db.detail(assetId)
  if (!detail) throw new Error('素材不存在')
  if (detail.kind !== 'image') throw new Error('只能转换场景图片素材')
  if (isAnalysisActive(assetId)) throw new Error('分析进行中，请先取消分析')
  const abs = path.join(input.db.root, detail.relPath)
  if (!fs.existsSync(abs)) throw new Error('图片文件不存在')
  const ext = path.extname(detail.name || '')
  const base = path.basename(detail.name || '', ext)
  const fallbackName = input.target === 'prop' ? '新建道具' : '新建个体'
  const title = String(detail.title || '').replace(/\.(png|jpe?g|webp|gif|bmp)$/i, '').trim()
  const name = (title || base || fallbackName).trim().slice(0, 40) || fallbackName
  const record = input.individualsDb.create({
    name,
    alias: '',
    kind: input.target === 'prop' ? 'prop' : 'individual',
    description: detail.description || '',
    traits: detail.traits || [],
    rights: ''
  })
  const copied = input.individualsDb.importRefs(record.id, [abs])
  if (!copied) {
    input.individualsDb.delete(record.id)
    throw new Error('图片导入失败')
  }
  const rows = input.db.deleteAsset(assetId)
  if (!rows) throw new Error('原场景素材删除失败')
  const removedFiles = removeAssetFiles(input.db.root, rows)
  const assetTitle = detail.title || detail.name || `素材 ${assetId}`
  appLog('info', 'command.library', '场景素材转为个体/道具', {
    actor: actorLabel(input.actor),
    assetId,
    target: input.target,
    individualId: record.id,
    removedFiles
  })
  return { individualId: record.id, individualName: record.name, assetId, assetTitle, removedFiles }
}

export interface ConvertIndividualKindResult {
  id: number
  name: string
  fromKind: 'individual' | 'prop'
  kind: 'individual' | 'prop'
  clearedVoice: boolean
}

export function convertIndividualKindCommand(input: {
  individualsDb: IndividualDB | null
  individualId: number
  target: 'individual' | 'prop'
  actor?: { kind: string; sessionId?: string; turnId?: string }
}): ConvertIndividualKindResult {
  if (!input.individualsDb) throw new Error('个体库未打开')
  const id = Number(input.individualId)
  if (!Number.isInteger(id) || id <= 0) throw new Error('缺少个体或道具 ID')
  if (input.target !== 'individual' && input.target !== 'prop') throw new Error('target 只支持 individual / prop')
  const before = input.individualsDb.get(id)
  if (!before) throw new Error('个体或道具不存在')
  if (before.kind === input.target) throw new Error(input.target === 'prop' ? '已经是道具' : '已经是个体')
  if (isIndividualAnalysisActive(id)) throw new Error('分析进行中，请先取消分析')
  const record = input.individualsDb.convertKind(id, input.target)
  if (!record) throw new Error('转换失败')
  const clearedVoice = before.kind === 'individual' && input.target === 'prop' && (!!before.voice || !!before.voiceSpec)
  appLog('info', 'command.library', '个体/道具互转', {
    actor: actorLabel(input.actor),
    individualId: id,
    from: before.kind,
    to: input.target,
    clearedVoice
  })
  return { id, name: record.name, fromKind: before.kind, kind: record.kind, clearedVoice }
}

async function castPrecipitate(ctx: LibraryCommandContext, projectId: number, castId: string): Promise<LibraryImportOutcome> {
  if (!ctx.wb || !ctx.lib) throw new Error('素材库未打开')
  const roleId = String(castId || '').trim()
  if (!roleId) throw new Error('castId 不能为空')
  const bundle = ctx.wb.db.getAiOutlineBundle(projectId)
  if (!bundle) throw new Error('项目不存在')
  const role = bundle.cast.find(item => String(item.id) === roleId)
  if (!role) throw new Error('角色不存在')
  const refs = (role.refs || []).map((item: any) => {
    const relPath = typeof item === 'string' ? item : String(item?.relPath || '')
    return {
      abs: relPath ? path.join(ctx.wb!.root, relPath) : '',
      view: typeof item === 'string' ? null : (item?.view || null),
      sheet: typeof item === 'string' ? false : item?.sheet === true
    }
  }).filter(item => item.abs)
  const existingRefs = refs.filter(item => fs.existsSync(item.abs))
  const missingRefs = refs.length - existingRefs.length
  if (role.kind === 'scene') {
    const files = existingRefs.map(item => item.abs)
    if (!files.length) throw new Error('该场景还没有参考图')
    const res = await importFilesInto(ctx.lib, files, { onlyKind: 'image' })
    const warnings: string[] = []
    if (missingRefs) warnings.push(`${missingRefs} 张参考图文件不存在，未导入`)
    appLog('info', 'command.library', '场景角色加入素材库', { projectId, castId: roleId, count: res.created.length, warnings: warnings.length })
    return { target: 'scene', imported: res.imported, duplicated: res.duplicated, failed: res.failed, ids: res.ids, created: res.created, warnings }
  }
  if (!ctx.individualsDb) throw new Error('个体库未打开')
  const record = ctx.individualsDb.create({
    name: role.name || role.id,
    alias: '',
    kind: role.kind === 'prop' ? 'prop' : 'individual',
    description: role.description || '',
    traits: [],
    rights: ''
  })
  const warnings: string[] = []
  try {
    if (missingRefs) warnings.push(`${missingRefs} 张参考图文件不存在，未复制`)
    if (!refs.length) warnings.push('该角色还没有参考图')
    const files = existingRefs.map(item => item.abs)
    if (files.length) {
      const copied = ctx.individualsDb.importRefs(record.id, files)
      if (copied < files.length) warnings.push(`${files.length - copied} 张参考图复制失败，未复制`)
    }
    const usedViews = new Set<string>()
    for (const entry of existingRefs) {
      const view = entry.sheet ? null : entry.view
      if (!view || usedViews.has(view)) continue
      try {
        ctx.individualsDb.importView(record.id, view, entry.abs, { source: 'manual' })
        usedViews.add(view)
      } catch (error: any) {
        warnings.push(`角色${view}视图复制失败：${error?.message || '未知错误'}`)
      }
    }
    if (record.kind !== 'prop') {
      const spec = (role.voiceSpec || null) as any
      const copySpec = () => {
        if (spec) ctx.individualsDb!.setVoiceSpec(record.id, spec)
      }
      if (role.voiceRel) {
        const voiceAbs = path.join(ctx.wb.root, role.voiceRel)
        if (!fs.existsSync(voiceAbs)) {
          copySpec()
          warnings.push('角色音色参考文件不存在，未复制')
        } else {
          try {
            ctx.individualsDb.setVoice(record.id, voiceAbs, { source: 'manual', spec })
          } catch (error: any) {
            copySpec()
            const durationMs = wavDurationMs(voiceAbs)
            const duration = durationMs != null ? `（${(durationMs / 1000).toFixed(1)} 秒）` : ''
            const note = spec?.prompt ? '；造声提示词已复制' : ''
            warnings.push(`角色音色参考${duration}未复制：${error?.message || '复制失败'}${note}`)
          }
        }
      } else {
        copySpec()
      }
    }
  } catch (error) {
    try { ctx.individualsDb.delete(record.id) } catch {}
    throw error
  }
  const target: LibraryImportTarget = role.kind === 'prop' ? 'prop' : 'individual'
  appLog('info', 'command.library', '角色加入素材库', {
    projectId,
    castId: roleId,
    individualId: record.id,
    refs: existingRefs.length,
    views: ctx.individualsDb.get(record.id)?.views.filter(view => !!view.relPath).length || 0,
    warnings: warnings.length
  })
  return { target, imported: 1, duplicated: 0, failed: [], ids: [record.id], created: [record.id], warnings }
}

export function updateLibraryEntityCommand(input: {
  db?: LibraryDB | null
  individualsDb?: IndividualDB | null
  assetId?: number
  individualId?: number
  name?: string
  description?: string
  descriptionLocked?: boolean
  traitsLocked?: boolean
  coverLocked?: boolean
  voiceSpecLocked?: boolean
  voiceLocked?: boolean
  viewsLocked?: boolean
  text?: string
  traits?: { key: string; value: string }[]
  actor?: { kind: string; sessionId?: string; turnId?: string }
}): LibraryUpdateResult {
  const hasAsset = input.assetId != null
  const hasIndividual = input.individualId != null
  if (hasAsset === hasIndividual) throw new Error('需要且只能指定素材或个体')
  const hasChange = input.name !== undefined || input.description !== undefined || input.descriptionLocked !== undefined || input.traitsLocked !== undefined || input.coverLocked !== undefined || input.voiceSpecLocked !== undefined || input.voiceLocked !== undefined || input.viewsLocked !== undefined || input.text !== undefined || input.traits !== undefined
  if (!hasChange) throw new Error('没有要修改的内容')
  if (input.name !== undefined && !String(input.name).trim()) throw new Error('名称不能为空')
  if (hasAsset) {
    if (input.voiceSpecLocked !== undefined || input.voiceLocked !== undefined || input.viewsLocked !== undefined) throw new Error('造声提示词、音色参考与四视图锁定只适用于个体')
    if (!input.db) throw new Error('素材库未打开')
    const id = Number(input.assetId)
    if (!Number.isInteger(id) || id <= 0) throw new Error('缺少素材 ID')
    const before = input.db.detail(id)
    if (!before) throw new Error('素材不存在')
    if (input.coverLocked !== undefined && before.kind !== 'text') throw new Error('只有剧本可以锁定封面')
    if (input.text !== undefined) {
      if (before.kind !== 'text') throw new Error('只有剧本可以编辑正文')
      if (isAnalysisActive(id)) throw new Error('分析进行中，请先取消分析')
    }
    const updated = input.db.updateAsset(id, {
      name: input.name !== undefined ? String(input.name).trim().slice(0, 120) : undefined,
      description: input.description,
      descriptionLocked: input.descriptionLocked,
      traitsLocked: input.traitsLocked,
      coverLocked: input.coverLocked,
      traits: input.traits
    })
    if (!updated) throw new Error('素材不存在')
    const script = input.text !== undefined ? input.db.setAssetScript(id, input.text) : null
    appLog('info', 'command.library', '修改素材', {
      actor: actorLabel(input.actor), assetId: id,
      fields: [input.name !== undefined ? 'name' : '', input.description !== undefined ? 'description' : '', input.descriptionLocked !== undefined ? 'descriptionLocked' : '', input.traitsLocked !== undefined ? 'traitsLocked' : '', input.coverLocked !== undefined ? 'coverLocked' : '', input.text !== undefined ? 'text' : '', input.traits !== undefined ? 'traits' : ''].filter(Boolean),
      ...(input.text !== undefined ? { textChars: input.text.length } : {})
    })
    return {
      kind: 'asset', id, name: updated.title || updated.name || '', description: updated.description || '',
      descriptionLocked: updated.descriptionLocked, traitsLocked: updated.traitsLocked, coverLocked: updated.coverLocked,
      ...(script ? { text: script.text, bytes: script.bytes, relPath: script.relPath } : {}),
      traits: updated.traits
    }
  }
  if (input.text !== undefined) throw new Error('只有剧本可以编辑正文')
  if (input.coverLocked !== undefined) throw new Error('封面锁定只适用于剧本')
  if (!input.individualsDb) throw new Error('个体库未打开')
  const id = Number(input.individualId)
  if (!Number.isInteger(id) || id <= 0) throw new Error('缺少个体 ID')
  const record = input.individualsDb.update(id, {
    name: input.name !== undefined ? String(input.name).trim().slice(0, 120) : undefined,
    description: input.description,
    descriptionLocked: input.descriptionLocked,
    traitsLocked: input.traitsLocked,
    voiceSpecLocked: input.voiceSpecLocked,
    voiceLocked: input.voiceLocked,
    viewsLocked: input.viewsLocked,
    traits: input.traits
  } as any)
  if (!record) throw new Error('个体不存在')
  appLog('info', 'command.library', '修改个体/道具', {
    actor: actorLabel(input.actor), individualId: id,
    fields: [input.name !== undefined ? 'name' : '', input.description !== undefined ? 'description' : '', input.descriptionLocked !== undefined ? 'descriptionLocked' : '', input.traitsLocked !== undefined ? 'traitsLocked' : '', input.voiceSpecLocked !== undefined ? 'voiceSpecLocked' : '', input.voiceLocked !== undefined ? 'voiceLocked' : '', input.viewsLocked !== undefined ? 'viewsLocked' : '', input.traits !== undefined ? 'traits' : ''].filter(Boolean)
  })
  return { kind: 'individual', id, name: record.name, description: record.description, descriptionLocked: record.descriptionLocked, traitsLocked: record.traitsLocked, voiceSpecLocked: record.voiceSpecLocked, voiceLocked: record.voiceLocked, viewsLocked: record.viewsLocked, traits: record.traits }
}

export async function libraryImportCommand(ctx: LibraryCommandContext, request: LibraryImportRequest): Promise<LibraryImportOutcome> {
  const req = request || {}
  if (req.cast) return castPrecipitate(ctx, Number(req.cast.projectId), String(req.cast.castId || ''))
  if (req.assetId != null) {
    if (!ctx.lib) throw new Error('素材库未打开')
    const target = req.target
    if (target !== 'individual' && target !== 'prop') throw new Error('只能把场景图片转为个体或道具')
    const result = convertSceneAssetCommand({ db: ctx.lib.db, individualsDb: ctx.individualsDb, assetId: Number(req.assetId), target, actor: { kind: 'user' } })
    return { target, imported: 1, duplicated: 0, failed: [], ids: [result.individualId], created: [result.individualId] }
  }
  const files = Array.isArray(req.files) ? req.files.filter(Boolean) : []
  if (!req.target) {
    if (!ctx.lib) throw new Error('素材库未打开')
    if (!files.length) throw new Error('没有可导入的文件')
    const expanded = expandImportPaths(files)
    const images = expanded.filter(file => kindOfFile(file) === 'image')
    const texts = expanded.filter(file => kindOfFile(file) === 'text')
    const imageRes = images.length ? await importFilesInto(ctx.lib, images, { onlyKind: 'image' }) : emptyOutcome('scene')
    const textRes = texts.length ? await importFilesInto(ctx.lib, texts, { onlyKind: 'text' }) : emptyOutcome('script')
    const failed = [...imageRes.failed, ...textRes.failed]
    const imported = imageRes.imported + textRes.imported
    const duplicated = imageRes.duplicated + textRes.duplicated
    appLog('info', 'command.library', '自动识别导入素材', {
      actor: 'user',
      imported,
      duplicated,
      failed: failed.length,
      target: images.length ? 'scene' : 'script'
    })
    return {
      target: images.length ? 'scene' : 'script',
      imported,
      duplicated,
      failed,
      ids: [...imageRes.ids, ...textRes.ids],
      created: [...imageRes.created, ...textRes.created]
    }
  }
  const target = req.target
  if (target === 'individual' || target === 'prop') {
    if (!ctx.individualsDb) throw new Error('个体库未打开')
    if (!files.length) throw new Error('没有可导入的图片')
    const result = createIndividualFromImages({ individualsDb: ctx.individualsDb, files, target, split: !!req.split })
    if (!result.ids.length) {
      const first = result.failed[0]
      throw new Error(first ? `图片导入失败：${first.reason}` : '图片导入失败')
    }
    appLog('info', 'command.library', '导入个体/道具', { actor: 'user', target, count: result.ids.length })
    return { target, imported: result.ids.length, duplicated: 0, failed: result.failed, ids: result.ids, created: result.ids }
  }
  if (!ctx.lib) throw new Error('素材库未打开')
  if (!files.length) throw new Error('没有可导入的文件')
  const expected = target === 'scene' ? 'image' : 'text'
  const candidates: string[] = []
  const failed: { file: string; reason: string }[] = []
  for (const file of files) {
    try {
      const st = fs.statSync(file)
      if (st.isDirectory()) { candidates.push(...expandImportPaths([file], { kind: expected })); continue }
      if (!st.isFile()) { failed.push({ file, reason: '不是文件' }); continue }
      const kind = kindOfFile(file)
      if (!kind) { failed.push({ file, reason: '不支持的类型' }); continue }
      if (kind !== expected) { failed.push({ file, reason: expected === 'image' ? '不是图片' : '不是剧本' }); continue }
      candidates.push(file)
    } catch {
      failed.push({ file, reason: '文件不存在' })
    }
  }
  const res = await importFilesInto(ctx.lib, candidates, { onlyKind: expected })
  const outcome: LibraryImportOutcome = {
    target,
    imported: res.imported,
    duplicated: res.duplicated,
    failed: [...failed, ...res.failed],
    ids: res.ids,
    created: res.created
  }
  appLog('info', 'command.library', '导入素材', { actor: 'user', target, imported: outcome.imported, duplicated: outcome.duplicated, failed: outcome.failed.length })
  return outcome
}
