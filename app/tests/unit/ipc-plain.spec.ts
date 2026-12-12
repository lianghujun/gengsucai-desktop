import { test, expect } from '@playwright/test'
import { plainForIpcDeep } from '../../src/renderer/src/ipc'

test('@suite-fast ipc-plain：深度 plain 化 Vue 代理并保留二进制', () => {
  const nested = new Proxy({ count: 2, list: [1, 2, 3] }, {})
  const value = { name: '设置', nested, bytes: new Uint8Array([1, 2, 3]), when: new Date('2026-12-04T00:00:00.000Z') }
  const plain = plainForIpcDeep(value)
  expect(plain).not.toBe(value)
  expect(plain.nested).not.toBe(nested)
  expect(plain.nested).toEqual({ count: 2, list: [1, 2, 3] })
  expect(plain.bytes).toBeInstanceOf(Uint8Array)
  expect(plain.bytes).toEqual(new Uint8Array([1, 2, 3]))
  expect(plain.when).toBeInstanceOf(Date)
})
