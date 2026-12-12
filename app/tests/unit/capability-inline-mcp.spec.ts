import { test, expect } from '@playwright/test'
import { CapabilityManager } from '../../src/main/capabilities/manager'

function build() {
  let caps: any = { mcpServers: [], skills: [], skillDirs: [], mcpConfigPaths: [] }
  const requests: any[] = []
  const manager = new CapabilityManager({
    getCapabilities: () => caps,
    setCapabilities: next => { caps = next },
    getLibrary: () => null,
    builtinTools: [],
    onInstallRequest: request => requests.push(request)
  })
  return { manager, requests, caps: () => caps }
}

test('@suite-fast capability-inline-mcp：内联 stdio 配置须用户批准后才写注册表', async () => {
  const { manager, requests, caps } = build()
  const request = manager.requestInstall('mcp', 'freevideo', {
    command: 'C:/FreeVideo/python.exe',
    args: ['-B', '-I', '-m', 'freevideo_engine.agent.mcp', '--root', 'C:/FreeVideo'],
    cwd: 'C:/FreeVideo'
  })
  expect(request.inline).toBe(true)
  expect(request.command).toBe('C:/FreeVideo/python.exe')
  expect(request.args).toEqual(['-B', '-I', '-m', 'freevideo_engine.agent.mcp', '--root', 'C:/FreeVideo'])
  expect(requests).toHaveLength(1)
  expect(caps().mcpServers).toHaveLength(0)

  const installed = manager.approveInstall(String(request.requestId))
  const server = installed.mcpServers[0]
  expect(server.name).toBe('freevideo')
  expect(server.command).toBe('C:/FreeVideo/python.exe')
  expect(server.args).toEqual(['-B', '-I', '-m', 'freevideo_engine.agent.mcp', '--root', 'C:/FreeVideo'])
  expect(server.cwd).toBe('C:/FreeVideo')
  expect(server.enabled).toBe(false)
  expect(server.sourcePath).toBe('inline')
})

test('@suite-fast capability-inline-mcp：拒绝不落库，缺命令与重名直接报错', async () => {
  const { manager, caps } = build()
  const request = manager.requestInstall('mcp', 'scratch', { command: 'C:/x/node.exe', args: ['server.js'] })
  manager.denyInstall(String(request.requestId))
  expect(caps().mcpServers).toHaveLength(0)

  expect(() => manager.requestInstall('mcp', 'bad', { args: ['x'] })).toThrow(/命令或远程地址/)
  const accepted = manager.requestInstall('mcp', 'dup', { command: 'C:/x/node.exe' })
  manager.approveInstall(String(accepted.requestId))
  expect(() => manager.requestInstall('mcp', 'dup', { command: 'C:/x/node.exe' })).toThrow(/同名/)
})

test('@suite-fast capability-inline-mcp：awaitInstall 在批准或拒绝时恢复等待方', async () => {
  const { manager } = build()
  const accepted = manager.requestInstall('mcp', 'wait-ok', { url: 'http://127.0.0.1:1/mcp' })
  const waiting = manager.awaitInstall(String(accepted.requestId))
  manager.approveInstall(String(accepted.requestId))
  const resolved = await waiting
  expect(resolved?.mcpServers.some(server => server.name === 'wait-ok')).toBe(true)

  const rejected = manager.requestInstall('mcp', 'wait-no', { url: 'http://127.0.0.1:2/mcp' })
  const denied = manager.awaitInstall(String(rejected.requestId))
  manager.denyInstall(String(rejected.requestId))
  expect(await denied).toBeNull()
})

test('@suite-fast capability-inline-mcp：内联远程 HTTP MCP 保留地址与请求头，不依赖扫描', async () => {
  const { manager, requests, caps } = build()
  const request = manager.requestInstall('mcp', 'voicebox', {
    url: 'http://127.0.0.1:17493/mcp',
    headers: { 'X-Voicebox-Client-Id': 'claude-code' }
  })
  expect(request.inline).toBe(true)
  expect(request.transport).toBe('http')
  expect(request.url).toBe('http://127.0.0.1:17493/mcp')
  expect(request.headers).toEqual(['X-Voicebox-Client-Id'])
  expect(requests).toHaveLength(1)
  expect(caps().mcpServers).toHaveLength(0)

  const installed = manager.approveInstall(String(request.requestId))
  const server = installed.mcpServers[0]
  expect(server.transport).toBe('http')
  expect(server.url).toBe('http://127.0.0.1:17493/mcp')
  expect(server.command).toBe(null)
  expect(server.headers['X-Voicebox-Client-Id']).toBe('claude-code')
  expect(server.enabled).toBe(false)
  expect(server.sourcePath).toBe('inline')

  expect(() => manager.requestInstall('mcp', 'bad-url', { url: 'ftp://host/mcp' })).toThrow(/http/)
  expect(() => manager.requestInstall('mcp', 'both', { command: 'node', url: 'http://host/mcp' })).toThrow(/二选一/)
})