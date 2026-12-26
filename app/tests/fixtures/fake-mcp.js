let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffer += chunk
  let index = buffer.indexOf('\n')
  while (index >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (line) handle(line)
    index = buffer.indexOf('\n')
  }
})

function send(payload) {
  process.stdout.write(JSON.stringify(payload) + '\n')
}

function handle(line) {
  let request
  try { request = JSON.parse(line) } catch { return }
  if (request.id == null) return
  const respond = result => send({ jsonrpc: '2.0', id: request.id, result })
  if (request.method === 'initialize') {
    respond({ protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fake-mcp', version: '1.0.0' } })
  } else if (request.method === 'tools/list') {
    respond({
      tools: [
        { name: 'read_file', description: '读取一个测试文件', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
        { name: 'write_file', description: '写入一个测试文件', annotations: { readOnlyHint: false }, inputSchema: { type: 'object', properties: { path: { type: 'string' }, text: { type: 'string' } }, required: ['path'] } },
        { name: 'query_credits', description: '查询积分余额', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: {} } }
      ]
    })
  } else if (request.method === 'tools/call') {
    const name = request.params?.name
    const args = request.params?.arguments || {}
    if (name === 'query_credits') respond({ content: [{ type: 'text', text: JSON.stringify({ credits: 1234, plan: 'test' }) }] })
    else respond({ content: [{ type: 'text', text: JSON.stringify({ tool: name, path: args.path || '', text: args.text || '' }) }] })
  } else {
    send({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } })
  }
}