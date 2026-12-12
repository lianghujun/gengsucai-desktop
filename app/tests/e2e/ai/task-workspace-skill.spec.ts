import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { test, expect } from '../../fixtures/electron'
import { openDemoLibrary } from '../../support/demo'

const PROBE = `const fs = require('node:fs')
const path = require('node:path')
fs.writeFileSync(path.join(process.cwd(), 'probe-output.txt'), 'ok')
process.stdout.write(JSON.stringify({ cwd: process.cwd(), skillDir: process.env.SKILL_DIR || '' }))
`

function toolCall(id: string, name: string, args: Record<string, unknown>): string {
  return JSON.stringify({ index: 0, id, function: { name, arguments: JSON.stringify(args) } })
}

test('@suite-task-workspace 技能脚本在工作区目录内运行', async ({ app, window, appErrors }) => {
  await openDemoLibrary(app, window)
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-skill-'))
  const skillDir = path.join(parent, 'probe-skill')
  fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true })
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: 工作区探针\ndescription: 输出脚本工作目录与技能目录\n---\n\n探针技能。\n')
  fs.writeFileSync(path.join(skillDir, 'scripts', 'manifest.json'), JSON.stringify({
    scripts: [{ id: 'probe', name: '探针', description: '输出工作目录', entry: 'scripts/probe.js', timeoutMs: 15000 }]
  }))
  fs.writeFileSync(path.join(skillDir, 'scripts', 'probe.js'), PROBE)

  let skillId = ''
  let skillName = ''
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/chat/completions') { res.writeHead(404).end(); return }
    let body = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      let payload: any = {}
      try { payload = JSON.parse(body) } catch {}
      const messages: any[] = Array.isArray(payload.messages) ? payload.messages : []
      const toolCount = messages.filter(item => item.role === 'tool').length
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const send = (delta: Record<string, unknown>) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)
      if (toolCount === 0) send({ tool_calls: [JSON.parse(toolCall('call-probe', 'skill_run_script', { skill: skillId, script: 'probe', args: {} }))] })
      else send({ content: '脚本已运行' })
      res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as any).port}`
  try {
    if (!(await window.locator('.right-dock').count())) await window.locator('.module', { hasText: '素材库' }).click()
    await window.waitForSelector('.right-dock', { timeout: 5000 })
    if (await window.locator('.dock-rail').count()) await window.locator('.dock-rail-btn[title="AI 对话"]').click()
    await window.locator('.dock-tabs button', { hasText: 'AI 对话' }).click()
    const installed = await window.evaluate(async ({ origin, parent, dir }) => {
      const api = (window as any).api
      const boot = await api.bootstrap()
      const model = { id: 'workspace-mock', name: '工作区测试', api: 'openai', baseUrl: origin, model: 'mock-chat', keyCipher: null, contextWindow: 32768, maxOutputTokens: 4096 }
      await api.updateSettings({
        agent: { ...boot.settings.agent, activeModelId: 'workspace-mock', autonomy: 'full', models: [...boot.settings.agent.models, model] }
      })
      await api.agentSetKey('workspace-mock', 'test-key')
      await api.taskWorkspaceCleanup('all')
      const caps = await api.capabilitiesInstallSkillDir(parent)
      const skill = caps.skills.find((item: any) => item.dir === dir)
      await api.capabilitiesUpdateSkill(skill.id, { enabled: true })
      await api.capabilitiesLoadSkill(skill.id)
      return { id: skill.id, name: skill.name }
    }, { origin, parent: path.resolve(parent), dir: path.resolve(skillDir) })
    skillId = installed.id
    skillName = installed.name

    await window.locator('.agent-editor').fill('运行探针脚本')
    await window.locator('.agent-send').click()
    await expect(window.locator('.agent-markdown').last()).toContainText('脚本已运行', { timeout: 20000 })

    const history = await window.evaluate(() => (window as any).api.agentHistory(0))
    const calls: any[] = (history.messages || []).flatMap((item: any) => item.toolCalls || [])
    const probe = calls.find(call => call.id === 'call-probe')
    expect(probe?.error || '').toBe('')
    const output = JSON.parse(String(probe?.result?.stdout || '{}'))
    expect(path.basename(output.cwd)).toBe('out')
    expect(path.resolve(output.skillDir)).toBe(path.resolve(skillDir))

    const info = await window.evaluate(() => (window as any).api.taskWorkspaceInfo())
    const dirs = fs.readdirSync(info.root).filter(name => name.startsWith('ws-'))
    expect(dirs).toHaveLength(1)
    expect(path.resolve(output.cwd)).toBe(path.join(info.root, dirs[0], 'out'))
    expect(fs.existsSync(path.join(output.cwd, 'probe-output.txt'))).toBe(true)
    expect(fs.existsSync(path.join(skillDir, 'probe-output.txt'))).toBe(false)

    const audit = await window.evaluate(() => (window as any).api.capabilitiesAudit(100))
    const event = audit.find((item: any) => String(item.capabilityId || '') === `${skillName}.probe`)
    expect(event?.status).toBe('ok')
  } finally {
    if (skillId) await window.evaluate(id => (window as any).api.capabilitiesRemoveSkill(id), skillId).catch(() => {})
    await window.evaluate(() => (window as any).api.taskWorkspaceCleanup('all')).catch(() => {})
    await new Promise<void>(resolve => server.close(() => resolve()))
    fs.rmSync(parent, { recursive: true, force: true })
  }
  expect(appErrors).toEqual([])
})
