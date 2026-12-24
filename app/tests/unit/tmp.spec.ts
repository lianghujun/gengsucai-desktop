import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { ensureTmpRoot, makeTmpDir, sweepTmp, tmpFile, tmpRoot } from '../../src/main/tmp'

const DAY = 24 * 60 * 60 * 1000

function aged(target: string, ms: number): void {
  const when = new Date(Date.now() - ms)
  fs.utimesSync(target, when, when)
}

test('tmp：临时文件与临时目录都收拢到 gengshipin/ 下', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-spec-'))
  try {
    const file = tmpFile('a.txt', base)
    const dir = makeTmpDir('job-', base)
    expect(path.dirname(file)).toBe(tmpRoot(base))
    expect(path.dirname(dir)).toBe(tmpRoot(base))
    expect(path.basename(dir).startsWith('job-')).toBe(true)
    expect(path.basename(tmpRoot(base))).toBe('gengshipin')
    fs.writeFileSync(file, 'x')
    fs.writeFileSync(path.join(dir, 'b.txt'), 'y')
    expect(fs.existsSync(file)).toBe(true)
    expect(fs.existsSync(path.join(dir, 'b.txt'))).toBe(true)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('tmp：巡检只删超期残留，保留新文件、无关条目与临时根', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-spec-'))
  try {
    ensureTmpRoot(base)
    const fresh = tmpFile('fresh.txt', base)
    fs.writeFileSync(fresh, 'new')
    const old = tmpFile('old.txt', base)
    fs.writeFileSync(old, 'old')
    aged(old, 2 * DAY)
    const oldDir = makeTmpDir('job-', base)
    fs.writeFileSync(path.join(oldDir, 'x.bin'), Buffer.alloc(2048))
    aged(oldDir, 2 * DAY)
    const legacyDir = path.join(base, 'gengshipin-frame-abc')
    fs.mkdirSync(legacyDir)
    fs.writeFileSync(path.join(legacyDir, 'y.bin'), 'y')
    aged(legacyDir, 2 * DAY)
    const legacyFresh = path.join(base, 'gengshipin-view-1.jpg')
    fs.writeFileSync(legacyFresh, 'z')
    const unrelated = path.join(base, 'other.txt')
    fs.writeFileSync(unrelated, 'keep')

    const result = sweepTmp(base, Date.now(), DAY)
    expect(result.removed).toBe(3)
    expect(result.freedBytes).toBe(3 + 2048 + 1)
    expect(fs.existsSync(fresh)).toBe(true)
    expect(fs.existsSync(old)).toBe(false)
    expect(fs.existsSync(oldDir)).toBe(false)
    expect(fs.existsSync(legacyDir)).toBe(false)
    expect(fs.existsSync(legacyFresh)).toBe(true)
    expect(fs.existsSync(unrelated)).toBe(true)
    expect(fs.existsSync(tmpRoot(base))).toBe(true)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})
