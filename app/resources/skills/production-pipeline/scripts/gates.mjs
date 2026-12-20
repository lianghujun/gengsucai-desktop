// 制片流水线阶段门禁唯一实现：计划、回归、诊断、提示词与 run-state 阶段共用。
import path from 'node:path'
import { flattenShots, readJson, requirePlanLints, resolveWorkspacePath, shortHash, writeJson } from './lib.mjs'
import { dialogueSignature } from './prompt-doc.mjs'
import { normalizePromptProfile } from './video-prompt.mjs'

export const PROMPT_GATE_REL = 'reports/prompt-gate.json'
export const SCRIPT_GATE_REL = 'reports/script-audit.json'
export const REGRESS_GATE_REL = 'reports/script-regress.json'
export const RUN_STAGES = [
  { id: 'plan-written', label: '阶段 2 计划与提示词', checks: '计划校验、剧本回归、逐镜提示词核对与独立审读' },
  { id: 'script-audited', label: '阶段 3 剧本诊断', checks: '计划校验、剧本回归、剧本诊断 verify 且 scriptHash 一致' },
  { id: 'assets-designed', label: '阶段 4 资产设定', checks: '计划校验、剧本诊断 verify 且 scriptHash 一致' },
  { id: 'done', label: '成片完成', checks: '计划校验、剧本诊断 verify 且 scriptHash 一致' }
]
const RUN_STAGE_IDS = RUN_STAGES.map(item => item.id)

export function promptHash(text) {
  return shortHash(String(text ?? '').trim(), 24)
}

export function promptGatePath(raw) {
  return path.resolve(String(raw || PROMPT_GATE_REL))
}

export function readPromptGate(raw) {
  const gate = readJson(promptGatePath(raw), null)
  return gate && typeof gate === 'object' && gate.shots && typeof gate.shots === 'object'
    ? { version: 1, ...gate, shots: gate.shots }
    : { version: 1, shots: {} }
}

export function writePromptGate(gate, raw) {
  const file = promptGatePath(raw)
  writeJson(file, { version: 1, ...gate, updatedAt: new Date().toISOString() })
  return file
}

export function scriptHash(plan) {
  return shortHash(String(plan?.script ?? ''), 40)
}

export function promptGateProblems(plan, { shotKeys, gatePath } = {}) {
  const gate = readPromptGate(gatePath)
  const entries = flattenShots(plan)
  const wanted = Array.isArray(shotKeys) && shotKeys.length ? new Set(shotKeys.map(String)) : null
  const problems = []
  const profile = normalizePromptProfile(plan?.promptProfile, 'generic')
  const audioMode = String(plan?.audioMode || '')
  for (const { key, shot } of entries) {
    if (!key) continue
    if (wanted && !wanted.has(key)) continue
    const prompt = String(shot?.video?.prompt ?? '').trim()
    if (!prompt) { problems.push(`镜头 ${key} 提示词为空`); continue }
    const entry = gate.shots[key]
    if (!entry) { problems.push(`镜头 ${key} 没有提示词核对记录，先运行 prompt-audit`); continue }
    if (entry.promptHash !== promptHash(prompt)) {
      problems.push(`镜头 ${key} 的提示词在核对后改过，需重跑 prompt-audit 与独立审读并写回同一版本`)
      continue
    }
    const currentDialogueHash = promptHash(dialogueSignature(shot?.dialogue || [], { cast: plan?.cast || [] }))
    if (entry.dialogueHash && String(entry.dialogueHash) !== currentDialogueHash) {
      problems.push(`镜头 ${key} 的台词在核对后改过，需重跑 prompt-audit 与独立审读并写回同一版本`)
      continue
    }
    if (normalizePromptProfile(entry.profile, 'generic') !== profile || String(entry.audioMode || '') !== audioMode) {
      problems.push(`镜头 ${key} 的提示词按旧目标格式或旧声音模式核对（${normalizePromptProfile(entry.profile, 'generic')}/${entry.audioMode || '未设置'}），当前为 ${profile}/${audioMode || '未设置'}；需按当前目标重写提示词并重跑 prompt-audit 与独立审读`)
      continue
    }
    if (entry.auditOk !== true) { problems.push(`镜头 ${key} 的 prompt-audit 未通过`); continue }
    if (entry.reviewed !== true) problems.push(`镜头 ${key} 尚未通过独立审读（agent_delegate 审读后用 prompt-audit mode=review 记录）`)
  }
  return problems
}

export function regressGate(plan, reportPath) {
  const currentHash = scriptHash(plan)
  const file = resolveWorkspacePath(reportPath || REGRESS_GATE_REL)
  const report = file ? readJson(file, null) : null
  if (!report || report.mode !== 'verify') {
    return { ok: false, gate: 'missing', scriptHash: currentHash, messages: ['未找到剧本回归 verify 报告 reports/script-regress.json；先运行 script-regress prepare 并按单元 mapping verify'] }
  }
  if (report.ok !== true || report.gate !== 'pass') {
    return { ok: false, gate: 'blocked', scriptHash: currentHash, messages: ['剧本回归未通过（gate=fix）；按 errors 回 plan-patch 补镜或改字段后重验'] }
  }
  if (!report.scriptHash || report.scriptHash !== currentHash) {
    return { ok: false, gate: 'stale', scriptHash: currentHash, messages: ['剧本回归报告与当前剧本不一致（scriptHash 不同）；重跑 script-compose 与 script-regress verify'] }
  }
  return { ok: true, gate: 'pass', scriptHash: currentHash, messages: [] }
}

export function scriptAuditGate(plan, reportPath) {
  const currentHash = scriptHash(plan)
  const file = resolveWorkspacePath(reportPath || SCRIPT_GATE_REL)
  const diagnosis = file ? readJson(file, null) : null
  if (!diagnosis) {
    return {
      ok: false,
      gate: 'missing',
      scriptHash: currentHash,
      summary: null,
      messages: ['未找到剧本诊断报告 reports/script-audit.json；先运行 script-audit 并完成诊断决策'],
      warnings: ['未找到剧本诊断报告 reports/script-audit.json；先运行 script-audit 并完成诊断决策']
    }
  }
  const summary = {
    path: file,
    verify: diagnosis.verify === true,
    gate: diagnosis.gate || null,
    scriptHash: diagnosis.scriptHash || null,
    currentScriptHash: currentHash,
    blockingOpen: diagnosis.diagnosis?.blockingOpen ?? null,
    importantOpen: diagnosis.diagnosis?.importantOpen ?? null
  }
  if (!diagnosis.scriptHash || diagnosis.scriptHash !== currentHash) {
    const message = '剧本诊断报告缺少 scriptHash 或与当前剧本不一致；重新运行 script-compose 与 script-audit verify'
    return { ok: false, gate: 'stale', scriptHash: currentHash, summary, messages: [message], warnings: [message] }
  }
  if (diagnosis.verify !== true) {
    const message = '剧本诊断报告不是 verify 复核结果；先运行 script-audit 的 verify 模式'
    return { ok: false, gate: 'unverified', scriptHash: currentHash, summary, messages: [message], warnings: [message] }
  }
  if (diagnosis.gate !== 'ready' || (diagnosis.diagnosis?.blockingOpen ?? 0) > 0 || (diagnosis.diagnosis?.importantOpen ?? 0) > 0) {
    const message = '剧本诊断仍有未闭环的阻断项或重要项'
    return { ok: false, gate: 'blocked', scriptHash: currentHash, summary, messages: [message], warnings: [message] }
  }
  return { ok: true, gate: 'ready', scriptHash: currentHash, summary, messages: [], warnings: [] }
}

function planGateResult(planPath, plan) {
  const result = requirePlanLints(planPath, plan)
  if (result.ok) return { ok: true, gate: 'pass', messages: [] }
  const errors = Array.isArray(result.errors) ? result.errors : []
  const warnings = Array.isArray(result.warnings) ? result.warnings : []
  return {
    ok: false,
    gate: result.gate || 'plan-lint',
    messages: errors.length ? errors.slice(0, 8).map(item => String(item)) : warnings.slice(0, 8).map(item => String(item)),
    errors,
    warnings
  }
}

export function stageGate(stage, options = {}) {
  const id = String(stage || '').trim()
  if (!id) return { ok: false, error: '缺少目标阶段', messages: ['缺少目标阶段'], checks: [] }
  if (!RUN_STAGE_IDS.includes(id)) {
    const message = `未知阶段「${id}」；可用阶段：${RUN_STAGE_IDS.join('、')}`
    return { ok: false, error: message, messages: [message], checks: [] }
  }
  const planPath = path.resolve(options.planPath || 'production.json')
  const plan = options.plan || readJson(planPath, null)
  if (!plan) {
    const message = `制片计划不存在或无法读取：${planPath}`
    return { ok: false, error: message, messages: [message], checks: [] }
  }
  const checks = []
  const push = (name, result) => checks.push({ name, ok: result.ok === true, gate: result.gate || '', messages: result.messages || [] })

  push('plan', planGateResult(planPath, plan))
  if (id === 'plan-written') {
    push('regress', regressGate(plan, options.regressPath))
    const problems = promptGateProblems(plan, { gatePath: options.promptGatePath })
    push('prompts', { ok: problems.length === 0, gate: problems.length ? 'blocked' : 'pass', messages: problems })
  } else if (id === 'script-audited') {
    push('regress', regressGate(plan, options.regressPath))
    push('script', scriptAuditGate(plan, options.scriptAuditPath))
  } else if (id === 'assets-designed' || id === 'done') {
    push('script', scriptAuditGate(plan, options.scriptAuditPath))
  }
  const failed = checks.filter(item => !item.ok)
  const messages = failed.flatMap(item => item.messages.map(message => `${item.name}: ${message}`))
  if (failed.length) {
    return {
      ok: false,
      stage: id,
      error: `阶段门禁未通过（${failed.map(item => item.name).join('、')}），不能写入 run-state.stage=${id}`,
      messages,
      checks
    }
  }
  return { ok: true, stage: id, checks, messages: [] }
}

export function auditStageReady(plan, { shotKeys, scriptAuditPath, promptGatePath } = {}) {
  const script = scriptAuditGate(plan, scriptAuditPath)
  const problems = [...script.messages]
  let prompt = null
  if (shotKeys) {
    const promptProblems = promptGateProblems(plan, { shotKeys, gatePath: promptGatePath })
    problems.push(...promptProblems)
    prompt = { shotKeys, problems: promptProblems }
  }
  return { ok: problems.length === 0, problems, script, prompt }
}
