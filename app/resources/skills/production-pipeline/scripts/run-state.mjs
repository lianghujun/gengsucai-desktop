import path from 'node:path'
import { exitJson, readArgs, readJson, writeJson } from './lib.mjs'
import { RUN_STAGES, stageGate } from './gates.mjs'

const args = await readArgs()
const statePath = path.resolve(args.path || 'run-state.json')
const controlKeys = ['path', 'command', 'patch', 'planPath', 'promptGatePath', 'scriptAuditPath', 'regressPath']
const implicit = Object.fromEntries(Object.entries(args).filter(([key]) => !controlKeys.includes(key)))
const command = String(args.command || (Object.keys(implicit).length ? 'update' : 'read'))
let state = readJson(statePath, { stage: '', done: {}, notes: [], createdAt: new Date().toISOString() })
const gateOptions = {
  planPath: args.planPath,
  promptGatePath: args.promptGatePath,
  scriptAuditPath: args.scriptAuditPath,
  regressPath: args.regressPath
}

if (command === 'reset') {
  state = { stage: '', done: {}, notes: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
  writeJson(statePath, state)
  exitJson({ ok: true, path: statePath, state })
}

if (command === 'check') {
  const target = String(args.stage || state.stage || '').trim()
  const gate = stageGate(target, gateOptions)
  exitJson({
    ok: gate.ok,
    path: statePath,
    stage: target,
    stages: RUN_STAGES,
    ...(gate.ok ? {} : { error: gate.error }),
    messages: gate.messages,
    checks: gate.checks
  }, gate.ok ? 0 : 1)
}

if (command === 'update') {
  const patch = args.patch && typeof args.patch === 'object' ? { ...implicit, ...args.patch } : implicit
  if (!Object.keys(patch).length) exitJson({ ok: false, path: statePath, error: '没有要更新的字段；传 stage/done/notes 或 patch。' }, 1)
  if ('stage' in patch) {
    const target = String(patch.stage ?? '').trim()
    const gate = stageGate(target, gateOptions)
    if (!gate.ok) {
      exitJson({
        ok: false,
        path: statePath,
        error: gate.error,
        stage: target,
        messages: gate.messages,
        checks: gate.checks
      }, 1)
    }
    patch.stage = target
  }
  merge(state, patch)
  state.updatedAt = new Date().toISOString()
  writeJson(statePath, state)
  exitJson({ ok: true, path: statePath, state, updated: true })
}

exitJson({ ok: true, path: statePath, state, updated: false })

function merge(base, patch) {
  for (const [key, value] of Object.entries(patch || {})) {
    if (key === 'done' && value && typeof value === 'object' && !Array.isArray(value)) {
      base.done = base.done || {}
      for (const [group, list] of Object.entries(value)) {
        if (!Array.isArray(list)) { base.done[group] = list; continue }
        const current = Array.isArray(base.done[group]) ? base.done[group] : []
        base.done[group] = [...new Set([...current, ...list])]
      }
      continue
    }
    if (key === 'notes' && Array.isArray(value)) {
      base.notes = [...new Set([...(Array.isArray(base.notes) ? base.notes : []), ...value])]
      continue
    }
    if (value && typeof value === 'object' && !Array.isArray(value) && base[key] && typeof base[key] === 'object' && !Array.isArray(base[key])) {
      merge(base[key], value)
      continue
    }
    base[key] = value
  }
}
