import fs from 'node:fs'
import path from 'node:path'
import { exitJson, readArgs, readJson, writeJson } from './lib.mjs'

const args = await readArgs()
const statePath = path.resolve(args.path || 'run-state.json')
const implicit = Object.fromEntries(Object.entries(args).filter(([key]) => !['path', 'command', 'patch'].includes(key)))
const command = String(args.command || (Object.keys(implicit).length ? 'update' : 'read'))
let state = readJson(statePath, { stage: '', done: {}, notes: [], createdAt: new Date().toISOString() })

if (command === 'reset') {
  state = { stage: '', done: {}, notes: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
  writeJson(statePath, state)
  exitJson({ ok: true, path: statePath, state })
}

if (command === 'update') {
  const patch = args.patch && typeof args.patch === 'object' ? { ...implicit, ...args.patch } : implicit
  if (!Object.keys(patch).length) exitJson({ ok: false, path: statePath, error: '没有要更新的字段；传 stage/done/notes 或 patch。' }, 1)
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