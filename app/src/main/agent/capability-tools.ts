import fs from 'node:fs'
import path from 'node:path'
import type { ToolResult, ToolSpec } from './tools'
import { obj, requireCapabilities } from './tool-helpers'
import { scanSkillDir } from '../capabilities/skills'
import { SKILL_LIMITS } from './limits'
import { writeFileAtomic } from '../atomic-write'

const SLUG = new RegExp(`^[a-z0-9][a-z0-9-_]{${SKILL_LIMITS.slugMin - 1},${SKILL_LIMITS.slugMax - 1}}$`)

export const CAPABILITY_TOOLS: ToolSpec[] = [
  {
    name: 'mcp_enable',
    description: '启用或停用 MCP，启用时可选立即加载。启用会启动本机外部进程：每次询问和自动审批档会要求批准，完全访问档直接执行。',
    permission: 'destructive',
    inputSchema: obj({
      name: { type: 'string', description: 'MCP 名称或 ID' },
      enabled: { type: 'boolean', description: '默认 true；false 表示停用' },
      start: { type: 'boolean', description: '默认 true；启用后立即加载' }
    }, ['name']),
    async run(ctx, args) {
      requireCapabilities(ctx)
      const name = String(args.name || '').trim()
      if (!name) throw new Error('缺少名称')
      const enabled = args.enabled !== false
      const start = args.start !== false
      const server = ctx.capabilities.list().mcpServers.find(item => item.name === name || item.id === name)
      if (!server) throw new Error(`MCP 不存在：${name}`)
      ctx.capabilities.updateMcp(server.id, { enabled })
      if (!enabled) {
        ctx.capabilities.unloadMcp(server.id)
        return { summary: `已停用 MCP：${server.name}。`, data: { name: server.name, enabled: false } } as ToolResult
      }
      if (!start) return { summary: `已启用 MCP：${server.name}（未启动）。`, data: { name: server.name, enabled: true, running: false } } as ToolResult
      const view = await ctx.capabilities.loadMcp(server.id)
      return {
        summary: `已启用并启动 MCP：${view.name}（${view.tools.length} 个工具）。`,
        data: { name: view.name, enabled: true, running: true, tools: view.tools.map(tool => tool.name) }
      } as ToolResult
    }
  },
  {
    name: 'skill_enable',
    description: '启用或停用技能，启用时可选立即加载。启用后可被 skill_load 读取、skill_run_script 运行。',
    permission: 'write',
    inputSchema: obj({
      name: { type: 'string', description: '技能名或 ID' },
      enabled: { type: 'boolean', description: '默认 true；false 表示停用' },
      start: { type: 'boolean', description: '默认 true；启用后立即加载' }
    }, ['name']),
    async run(ctx, args) {
      requireCapabilities(ctx)
      const name = String(args.name || '').trim()
      if (!name) throw new Error('缺少名称')
      const enabled = args.enabled !== false
      const start = args.start !== false
      const skill = ctx.capabilities.list().skills.find(item => item.name === name || item.id === name)
      if (!skill) {
        const available = ctx.capabilities.list().skills.map(item => `${item.name}(${item.id})`).join('、') || '无'
        throw new Error(`技能不存在：${name}。可用技能：${available}`)
      }
      ctx.capabilities.updateSkill(skill.id, { enabled })
      if (!enabled) {
        ctx.capabilities.unloadSkill(skill.id)
        return { summary: `已停用技能：${skill.name}。`, data: { name: skill.name, enabled: false } } as ToolResult
      }
      if (!start) return { summary: `已启用技能：${skill.name}。`, data: { name: skill.name, enabled: true, loaded: false } } as ToolResult
      const loaded = ctx.capabilities.loadSkill(skill.id)
      return {
        summary: `已启用并加载技能：${loaded.config.name}（${loaded.resources.length} 个资源）。`,
        data: { name: loaded.config.name, enabled: true, loaded: true, resources: loaded.resources }
      } as ToolResult
    }
  },
  {
    name: 'skill_install',
    description: '创建或导入本地技能并登记到能力表（默认停用，需 skill_enable 启用）。两种用法互斥：传 dir 扫描本地目录下含 SKILL.md 的技能子目录并登记（不复制文件、不执行脚本）；或传 slug/title/description/instructions（可选 files）写入应用托管技能目录。',
    permission: 'write',
    inputSchema: obj({
      dir: { type: 'string', description: '本地目录路径；扫描其下含 SKILL.md 的技能子目录并登记，与文本创建字段互斥' },
      slug: { type: 'string', description: `目录名：小写字母/数字/-/_，${SKILL_LIMITS.slugMin}～${SKILL_LIMITS.slugMax} 位` },
      title: { type: 'string', description: '技能显示名' },
      description: { type: 'string', description: '一句话说明用途' },
      instructions: { type: 'string', description: 'SKILL.md 正文（操作步骤与约束）' },
      files: {
        type: 'array',
        maxItems: SKILL_LIMITS.maxFiles,
        items: {
          type: 'object',
          properties: { path: { type: 'string' }, content: { type: 'string' } },
          required: ['path', 'content'],
          additionalProperties: false
        }
      }
    }),
    async run(ctx, args) {
      requireCapabilities(ctx)
      const hasDir = args.dir !== undefined
      const hasText = ['slug', 'title', 'description', 'instructions', 'files'].some(key => args[key] !== undefined)
      if (hasDir && hasText) throw new Error('dir 与文本创建字段不能同时提供')
      if (hasDir) {
        const dir = path.resolve(String(args.dir || '').trim())
        if (!args.dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`技能目录不存在：${String(args.dir || '').trim() || '（空）'}`)
        const before = new Set(ctx.capabilities.list().skills.map(item => item.id))
        const caps = ctx.capabilities.installSkillDir(dir)
        const added = caps.skills.filter(item => !before.has(item.id))
        if (!added.length) throw new Error('目录中的技能均已安装，或未找到 SKILL.md')
        return {
          summary: `已导入 ${added.length} 个技能（默认停用）：${added.map(item => item.name).join('、')}；调用 skill_enable 启用。`,
          data: { dir, skills: added.map(item => ({ id: item.id, name: item.name, slug: item.slug, dir: item.dir, enabled: item.enabled })) }
        }
      }
      if (!ctx.skillRoot) throw new Error('技能目录未就绪')
      const slug = String(args.slug || '').trim()
      if (!SLUG.test(slug)) throw new Error(`目录名不合法：只允许小写字母、数字、- 与 _，${SKILL_LIMITS.slugMin}～${SKILL_LIMITS.slugMax} 位`)
      const title = String(args.title || '').trim().slice(0, SKILL_LIMITS.titleChars)
      const description = String(args.description || '').replace(/\s+/g, ' ').trim().slice(0, SKILL_LIMITS.descriptionChars)
      const instructions = String(args.instructions || '').trim()
      if (!title || !description || !instructions) throw new Error('标题、说明与正文都不能为空')
      if (instructions.length > SKILL_LIMITS.instructionsChars) throw new Error(`正文超过 ${SKILL_LIMITS.instructionsChars} 字`)
      const files = Array.isArray(args.files) ? args.files.slice(0, SKILL_LIMITS.maxFiles) : []
      const target = path.join(ctx.skillRoot, slug)
      if (fs.existsSync(target)) throw new Error(`技能目录已存在：${slug}`)
      const writeFile = (rel: string, content: string) => {
        const norm = rel.replace(/\\/g, '/').replace(/^\/+/, '')
        if (!norm || norm.split('/').some(part => part === '..' || part === '')) throw new Error(`非法文件路径：${rel}`)
        if (content.length > SKILL_LIMITS.fileChars) throw new Error(`文件过大：${rel}`)
        const abs = path.join(target, norm)
        if (!abs.toLowerCase().startsWith(target.toLowerCase() + path.sep)) throw new Error(`文件越界：${rel}`)
        writeFileAtomic(abs, content)
      }
      fs.mkdirSync(target, { recursive: true })
      const frontmatter = `---\nname: ${title}\ndescription: ${description}\n---\n\n`
      writeFileAtomic(path.join(target, 'SKILL.md'), frontmatter + instructions)
      for (const file of files) writeFile(String(file?.path || ''), String(file?.content ?? ''))
      const found = scanSkillDir(ctx.skillRoot, false).find(item => path.resolve(item.dir) === path.resolve(target))
      if (!found) throw new Error('技能写入后未被识别，请检查 SKILL.md')
      ctx.capabilities.installSkills([found])
      return {
        summary: `已创建技能「${found.name}」（默认停用）；调用 skill_enable 启用。`,
        data: { slug, dir: found.dir, name: found.name, description: found.description, enabled: false }
      }
    }
  }
]