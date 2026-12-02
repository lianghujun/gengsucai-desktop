import fs from 'node:fs'
import path from 'node:path'

// fs.cpSync has crashed while copying SQLite files on Windows; copy entries one by one.
export function copyTree(src: string, dst: string): void {
  if (!fs.existsSync(src)) return
  fs.rmSync(dst, { recursive: true, force: true })
  fs.mkdirSync(dst, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name)
    const to = path.join(dst, entry.name)
    if (entry.isDirectory()) copyTree(from, to)
    else if (entry.isFile()) fs.copyFileSync(from, to)
  }
}