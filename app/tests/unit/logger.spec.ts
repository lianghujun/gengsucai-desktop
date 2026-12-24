import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { FileLogger } from '../../src/main/logger'

function tempDir(tag: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `gengshipin-log-${tag}-`))
}

test('@suite-fast logger：按大小与跨天滚动并保留脱敏字段', () => {
  const dir = tempDir('rotate')
  let now = new Date('2026-01-01T10:00:00')
  try {
    const logger = new FileLogger({ dir, maxBytes: 320, retentionDays: 14, maxFiles: 10, now: () => now })
    for (let index = 0; index < 20; index += 1) {
      logger.write('info', 'notice', `第 ${index} 条操作记录，用于触发日志文件滚动`, { apiKey: 'secret-key', nested: { token: 'secret-token' }, index })
    }
    const rotated = fs.readdirSync(dir).filter(name => /^app-\d{8}-\d{6}-\d{3}\.log$/.test(name))
    expect(rotated.length).toBeGreaterThan(0)
    const text = fs.readFileSync(path.join(dir, 'app.log'), 'utf8')
    expect(text).toContain('第 19 条操作记录')
    expect(text).not.toContain('secret-key')
    expect(text).not.toContain('secret-token')
    expect(text).toContain('[redacted]')

    now = new Date('2026-01-02T10:00:00')
    logger.write('warn', 'notice', '跨天后的第一条记录')
    const crossed = fs.readdirSync(dir).filter(name => /^app-\d{8}-\d{6}-\d{3}\.log$/.test(name))
    expect(crossed.length).toBeGreaterThan(rotated.length)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('@suite-fast logger：超量滚动文件自动删除', () => {
  const dir = tempDir('retain')
  try {
    const old = path.join(dir, 'app-20200101-100000-000.log')
    const recent = path.join(dir, 'app-20261211-100000-000.log')
    fs.writeFileSync(old, '{}\n')
    fs.writeFileSync(recent, '{}\n')
    const now = new Date('2026-12-12T00:00:00')
    fs.utimesSync(old, new Date('2026-12-01T00:00:00'), new Date('2026-12-01T00:00:00'))
    fs.utimesSync(recent, new Date('2026-12-11T00:00:00'), new Date('2026-12-11T00:00:00'))
    const logger = new FileLogger({ dir, retentionDays: 2, maxFiles: 1, now: () => now })
    logger.write('info', 'app', '启动清理')
    const names = fs.readdirSync(dir)
    expect(names).toContain('app.log')
    expect(names).not.toContain(path.basename(old))
    expect(names).toContain(path.basename(recent))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})