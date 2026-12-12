import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { CapabilityManager } from '../../src/main/capabilities/manager'
import { scanSkillDir } from '../../src/main/capabilities/skills'
import { CAPABILITY_TOOLS } from '../../src/main/agent/capability-tools'
import { WORKSPACE_RUN_TOOL } from '../../src/main/agent/workspace-run'

function managerWith(caps: any) {
  const manager = new CapabilityManager({
    getCapabilities: () => caps,
    setCapabilities: next => { caps = next },
    getLibrary: () => null,
    builtinTools: []
  })
  return { manager, caps: () => caps }
}

function skillRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-skill-'))
  const dir = path.join(root, 'demo-skill')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: 演示技能\ndescription: 演示\n---\n\n步骤\n', 'utf8')
  return root
}

test('@suite-fast capability-enable：停用技能启用并加载，MCP 未安装时报错', async () => {
  const root = skillRoot()
  try {
    const found = scanSkillDir(root)[0]
    const { manager, caps } = managerWith({ mcpServers: [], skills: [], skillDirs: [], mcpConfigPaths: [] })
    manager.installSkills([found])
    expect(caps().skills[0].enabled).toBe(false)
    const ctx: any = { capabilities: manager }
    const enable = CAPABILITY_TOOLS.find(tool => tool.name === 'skill_enable')!
    const result = await enable.run(ctx, { name: found.name })
    expect(result.summary).toContain('已启用并加载')
    expect(caps().skills[0].enabled).toBe(true)
    expect(caps().skills[0].loaded).toBe(true)
    const mcpEnable = CAPABILITY_TOOLS.find(tool => tool.name === 'mcp_enable')!
    await expect(mcpEnable.run(ctx, { name: 'missing' })).rejects.toThrow(/不存在/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast skill-install：写入托管目录并登记为停用，重名拒绝', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-skill-install-'))
  try {
    const { manager, caps } = managerWith({ mcpServers: [], skills: [], skillDirs: [], mcpConfigPaths: [] })
    const ctx: any = { capabilities: manager, skillRoot: root }
    const install = CAPABILITY_TOOLS.find(tool => tool.name === 'skill_install')!
    const result = await install.run(ctx, {
      slug: 'note-maker',
      title: '笔记助手',
      description: '把素材整理成笔记',
      instructions: '1. 读取素材\n2. 输出 Markdown',
      files: [{ path: 'templates/note.md', content: '# {{title}}' }]
    })
    expect(result.summary).toContain('已创建技能')
    const dir = path.join(root, 'note-maker')
    expect(fs.existsSync(path.join(dir, 'SKILL.md'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'templates', 'note.md'))).toBe(true)
    expect(caps().skills).toHaveLength(1)
    expect(caps().skills[0].enabled).toBe(false)
    await expect(install.run(ctx, { slug: 'note-maker', title: '重复', description: 'x', instructions: 'y' })).rejects.toThrow(/已存在/)
    await expect(install.run(ctx, { slug: '../escape', title: 'x', description: 'x', instructions: 'x' })).rejects.toThrow(/目录名/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('@suite-fast workspace-run：拒绝系统破坏命令，允许 argv 执行并返回退出码', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gengsucai-workspace-run-'))
  const events: any[] = []
  try {
    const ctx: any = {
      signal: new AbortController().signal,
      sessionId: 's1',
      projectId: 0,
      taskWorkspace: { ensure: () => ({ id: 'w', dir: root, sessionId: 's1', projectId: 0 }) },
      db: {
        recordCapabilityEvent: (input: any) => { events.push(input); return events.length },
        updateCapabilityEvent: () => {}
      }
    }
    await expect(WORKSPACE_RUN_TOOL.run(ctx, { command: 'format', args: ['c:'] })).rejects.toThrow(/安全策略/)
    await expect(WORKSPACE_RUN_TOOL.run(ctx, { command: process.execPath, args: ['bad\u0000arg'] })).rejects.toThrow(/参数无效/)
    const result = await WORKSPACE_RUN_TOOL.run(ctx, { command: process.execPath, args: ['--version'], cwdArea: 'out', timeoutMs: 20000 })
    expect(result.data).toMatchObject({ exitCode: 0 })
    expect(String((result.data as any).stdout)).toContain('v')
    expect(events[0]).toMatchObject({ capabilityId: 'workspace.run', permission: 'destructive' })
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})