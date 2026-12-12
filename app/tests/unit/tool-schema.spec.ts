import { test, expect } from '@playwright/test'
import { compactToolSchema, minimalToolSchema, validateToolArguments } from '../../src/main/capabilities/tool-schema'

const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['job_id'],
  properties: {
    job_id: { type: 'string', description: '任务编号' },
    wait: { type: 'boolean' },
    status: { type: 'string', enum: ['running', 'done'] },
    media: {
      type: 'array',
      minItems: 1,
      items: { type: 'object', required: ['path'], properties: { path: { type: 'string' } } }
    }
  }
}

test('@suite-fast tool-schema：MCP 参数预检指出缺失、类型、枚举与嵌套字段', () => {
  expect(validateToolArguments(schema, {})).toContain('缺少必填参数 job_id')
  expect(validateToolArguments(schema, { job_id: 'j1' })).toBeNull()
  expect(validateToolArguments(schema, { id: 'j1' })).toContain('不支持的参数 id')
  expect(validateToolArguments(schema, { job_id: 1 })).toContain('参数.job_id 需要 文本')
  expect(validateToolArguments(schema, { job_id: 'j1', status: 'queued' })).toContain('只能取 running、done')
  expect(validateToolArguments(schema, { job_id: 'j1', media: [{}] })).toContain('media[0].path')
  const choice = {
    type: 'object',
    properties: {
      target: { oneOf: [{ type: 'string' }, { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }] }
    }
  }
  expect(validateToolArguments(choice, { target: 1 })).toContain('不符合允许的结构')
  expect(validateToolArguments(choice, { target: { id: 'x' } })).toBeNull()

  const compact = compactToolSchema(schema)!
  expect(compact.required).toEqual(['job_id'])
  expect(compact.properties).toMatchObject({ status: { enum: ['running', 'done'] } })
  expect(compact.additionalProperties).toBe(false)
  expect(minimalToolSchema(schema)).toMatchObject({
    required: ['job_id'],
    properties: { status: { type: 'string', enum: ['running', 'done'] }, media: { type: 'array' } }
  })
})