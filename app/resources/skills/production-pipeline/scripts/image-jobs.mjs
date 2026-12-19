import fs from 'node:fs'
import path from 'node:path'
import { exitJson, imageShape, readArgs, readJson, shortHash, writeJson, requirePlanGate } from './lib.mjs'
import { scriptAuditGate } from './gates.mjs'

const args = await readArgs()
const planPath = path.resolve(args.planPath || 'production.json')
let plan = args.plan
if (!plan) {
  if (!fs.existsSync(planPath)) exitJson({ ok: false, error: `制片计划不存在：${planPath}；先运行 plan-build。` }, 1)
  plan = readJson(planPath)
}
requirePlanGate(planPath, plan)
const scriptGate = scriptAuditGate(plan, args.scriptAuditPath)
if (!scriptGate.ok) exitJson({ ok: false, error: `剧本诊断未通过，不能出参考图：${scriptGate.messages.join('；')}`, gate: scriptGate }, 1)
const assets = args.assets && typeof args.assets === 'object' ? args.assets : {}
const projectShape = imageShape(plan.aspectRatio, plan.resolution)
const tier = args.tier === 'high' ? 'high' : 'standard'
const state = readJson(path.resolve(args.statePath || 'run-state.json'), {})
const completed = new Set([...(Array.isArray(args.completed) ? args.completed : []), ...(Array.isArray(state.done?.images) ? state.done.images : [])].map(String))
const jobs = []
const reused = []
const warnings = []

const VIEW_LABELS = { head: '面部特写', front: '正面', side: '侧面', back: '背面' }

for (const group of ['characters', 'props', 'scenes']) {
  const existing = assets[group] && typeof assets[group] === 'object' ? assets[group] : {}
  for (const need of plan.imageNeeds?.[group] || []) {
    const castId = String(need.castId || '')
    if (!castId) { warnings.push(`imageNeeds.${group} 有条目缺少 castId`); continue }
    if (group === 'characters') {
      scheduleCharacter(need, existing[castId])
      continue
    }
    if (existing[castId]) { reused.push({ group, castId, path: existing[castId], reason: '已有工作区素材' }); continue }
    if (completed.has(castId) || completed.has(`${group}:${castId}`)) { reused.push({ group, castId, path: null, reason: 'run-state 已完成' }); continue }
    const prompt = String(need.sheetPrompt || need.establishingPrompt || '').trim()
    if (!prompt) { warnings.push(`${group}.${castId} 没有提示词，已跳过`); continue }
    const payload = {
      prompt,
      tier,
      label: `${group}-${castId}`,
      metadata: { castId, group, project: plan.title || '' },
      ref: `gs-${shortHash(JSON.stringify({ castId, group, prompt, shape: projectShape, tier }))}`,
      wait: 25
    }
    Object.assign(payload, projectShape)
    jobs.push({ group, castId, args: payload })
  }
}

function scheduleCharacter(need, entry) {
  const castId = String(need.castId || '')
  const present = viewPaths(entry)
  if (present.legacy) {
    warnings.push(`characters.${castId} 现有单张图只是预览，不能顶替 head/front/side/back 单视图；按视图链重新出图`)
  }
  const views = Array.isArray(need.views) && need.views.length ? need.views : null
  if (!views) {
    const prompt = String(need.sheetPrompt || '').trim()
    if (!prompt) { warnings.push(`characters.${castId} 没有分视图提示词，已跳过`); return }
    const shape = imageShape('9:16', plan.resolution)
    const payload = {
      prompt,
      tier,
      label: `characters-${castId}`,
      metadata: { castId, group: 'characters', project: plan.title || '' },
      ref: `gs-${shortHash(JSON.stringify({ castId, prompt, shape, tier }))}`,
      wait: 25
    }
    Object.assign(payload, shape)
    warnings.push(`characters.${castId} 没有分视图提示词（head/front/side/back）；本次按单图生成，建议重新运行 plan-build 迁移为四视图链`)
    jobs.push({ group: 'characters', castId, args: payload })
    return
  }
  for (const spec of views) {
    const view = String(spec.view || '')
    if (!VIEW_LABELS[view]) { warnings.push(`characters.${castId} 有未知视图 ${view || '(空)'}，已跳过`); continue }
    const label = VIEW_LABELS[view]
    if (present[view]) {
      reused.push({ group: 'characters', castId, view, path: present[view], reason: `已有${label}` })
      continue
    }
    if (completed.has(`${castId}/${view}`) || completed.has(`characters:${castId}:${view}`)) {
      warnings.push(`characters.${castId} 的${label}已标记完成，但工作区没有文件路径；请把图写入 assets.characters.${castId}.${view}`)
      continue
    }
    const dependsOn = String(spec.dependsOn || '')
    if (dependsOn && !present[dependsOn]) {
      warnings.push(`characters.${castId} 的${label}等待${VIEW_LABELS[dependsOn] || dependsOn}生成后写入 assets.characters.${castId}.${dependsOn}`)
      continue
    }
    const prompt = String(spec.prompt || '').trim()
    if (!prompt) { warnings.push(`characters.${castId}.${view} 没有提示词，已跳过`); continue }
    const shape = imageShape(spec.aspect || (view === 'head' ? '4:5' : '9:16'), plan.resolution)
    const images = dependsOn ? [present[dependsOn]].filter(Boolean) : []
    const payload = {
      prompt,
      tier,
      label: `character-${castId}-${view}`,
      metadata: { castId, group: 'characters', view, dependsOn: dependsOn || null, project: plan.title || '' },
      ref: `gs-${shortHash(JSON.stringify({ castId, view, prompt, shape, images, tier }))}`,
      wait: 25
    }
    Object.assign(payload, shape)
    if (images.length) payload.images = images
    jobs.push({ group: 'characters', castId, view, dependsOn: dependsOn || null, args: payload })
  }
}

function viewPaths(entry) {
  if (!entry) return {}
  if (typeof entry === 'string') return entry.trim() ? { legacy: entry } : {}
  if (typeof entry !== 'object') return {}
  const out = {}
  for (const key of ['head', 'front', 'side', 'back']) {
    const value = entry[key]
    const file = typeof value === 'string' ? value.trim() : value && typeof value === 'object' ? String(value.path || value.file || '').trim() : ''
    if (file) out[key] = file
  }
  if (!Object.keys(out).length) {
    const file = String(entry.path || entry.file || '').trim()
    if (file) out.legacy = file
  }
  return out
}

const outPath = args.outPath ? path.resolve(args.outPath) : null
if (outPath) writeJson(outPath, { jobs, reused, warnings })
exitJson({ ok: true, jobs, reused, warnings, total: jobs.length, shape: projectShape, outPath })