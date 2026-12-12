import fs from 'node:fs'
import path from 'node:path'
import { exitJson, readArgs, readJson, writeJson } from './lib.mjs'

const args = await readArgs()
const planPath = path.resolve(args.planPath || 'production.json')
let plan = args.plan
if (!plan) {
  if (!fs.existsSync(planPath)) exitJson({ ok: false, error: `制片计划不存在：${planPath}` }, 1)
  plan = readJson(planPath)
}
const names = Object.fromEntries((plan.cast || []).map(item => [String(item.id || ''), String(item.name || item.id)]))
const stats = { episodes: 0, scenes: 0, shots: 0, dialogue: 0 }
let markdown = ''

for (const episode of plan.episodes || []) {
  stats.episodes += 1
  markdown += `# ${episode.key || ''}${episode.title ? ' ' + episode.title : ''}\n\n`
  for (const scene of episode.scenes || []) {
    stats.scenes += 1
    markdown += `## ${scene.key || ''}${scene.title ? ' ' + scene.title : ''}\n\n`
    for (const shot of scene.shots || []) {
      stats.shots += 1
      markdown += `### ${shot.key || ''} · ${shot.title || '镜头'} · ${Number(shot.durationSec) || 0}s\n\n`
      markdown += `${bodyFor(shot)}\n\n`
      stats.dialogue += (shot.dialogue || []).length
    }
  }
}
markdown = markdown.trim() + '\n'
if (args.write !== false) {
  plan.script = markdown
  writeJson(planPath, plan)
}
exitJson({ ok: true, script: markdown, chars: markdown.length, stats, path: args.write === false ? null : planPath })

function bodyFor(shot) {
  const dialogue = Array.isArray(shot.dialogue) ? shot.dialogue : []
  const screenplay = String(shot.screenplay || '').trim()
  if (screenplay) {
    let body = screenplay
    const missing = dialogue.filter(line => !body.includes(String(line.text || '').trim()))
    if (missing.length) {
      body += '\n' + missing.map(line => `${names[line.castId] || line.speaker || line.castId}：${String(line.text || '').trim()}`).join('\n')
    }
    return body
  }
  const parts = []
  const framing = [shot.coverage || shot.shotSize, shot.camera, shot.movement].filter(Boolean).join('，')
  if (framing) parts.push(framing)
  const lighting = shot.lighting || {}
  const light = [lighting.keyLight, lighting.timeOfDay, lighting.change].filter(Boolean).join('，')
  if (light) parts.push(`光线：${light}`)
  const actions = (shot.actions || []).filter(item => item?.action)
    .map(item => `${names[item.castId] || item.castId}：${item.action}`)
  if (actions.length) parts.push(`动作：${actions.join('；')}`)
  for (const line of dialogue) {
    const text = String(line.text || '').trim()
    if (!text) continue
    parts.push(`${names[line.castId] || line.speaker || line.castId}：${text}`)
  }
  if (shot.action) parts.push(`动作：${shot.action}`)
  return parts.join('\n')
}