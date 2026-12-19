import fs from 'node:fs'
import path from 'node:path'
import { exitJson, readArgs, readJson, writeJson } from './lib.mjs'
import { normalizeCamera, normalizeShotState, normalizeStage, reconcileScene, sceneConflicts, stageLint, stageTable } from './stage.mjs'

const args = await readArgs()
const planPath = path.resolve(args.planPath || 'production.json')
if (!fs.existsSync(planPath)) {
  exitJson({ ok: false, error: `制片计划不存在：${planPath}。先运行 plan-build 从项目快照生成。` }, 1)
}
const plan = readJson(planPath)
const names = Object.fromEntries((Array.isArray(plan.cast) ? plan.cast : []).map(item => [String(item.id || ''), String(item.name || item.id || '')]))
const warnings = []
const scenes = []
const inheritedShots = []
for (const episode of plan.episodes || []) {
  for (const scene of episode?.scenes || []) {
    const raw = scene.stage
    scene.stage = normalizeStage(raw)
    if (!scene.stage) {
      if (raw != null) warnings.push(`场次 ${scene.key || '?'} 的 stage 结构不完整（需要 entities/landmarks/axis/light 至少一项），已忽略`)
      continue
    }
    for (const shot of scene.shots || []) {
      if (typeof shot.camera === 'string') {
        if (!shot.cameraText) shot.cameraText = shot.camera
        shot.camera = null
      }
      shot.camera = normalizeCamera(shot.camera)
      shot.state = normalizeShotState(shot.state)
    }
    inheritedShots.push(...reconcileScene(scene))
    scenes.push(String(scene.key || ''))
  }
}
warnings.push(...stageLint(plan, names))
const conflicts = []
for (const episode of plan.episodes || []) {
  for (const scene of episode?.scenes || []) {
    if (!scene?.stage) continue
    conflicts.push(...sceneConflicts(scene, names))
  }
}
if (args.write !== false && conflicts.length) {
  exitJson({
    ok: false,
    error: '舞台冲突：越轴、地标翻转、起态/道具状态断链、互动不可见、轴线侧与坐标不符或坐标越界，production.json 未改动。按 conflicts 修正后重试。',
    conflicts,
    warnings
  }, 1)
}
if (args.write !== false) writeJson(planPath, plan)
exitJson({
  ok: true,
  path: planPath,
  wrote: args.write !== false,
  scenes,
  reconciled: { inherited: inheritedShots.length },
  table: stageTable(plan, names),
  conflicts,
  warnings
})
