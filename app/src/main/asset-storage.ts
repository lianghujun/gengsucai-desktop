import fs from 'node:fs'
import path from 'node:path'

export function removeAssetFiles(rootDir: string, rows: Array<{ relPath: string; sha256?: string | null }>): number {
  const root = path.resolve(rootDir)
  let removed = 0
  for (const row of rows) {
    const assetPath = path.resolve(root, row.relPath)
    if (!assetPath.startsWith(root + path.sep)) continue
    fs.rmSync(assetPath, { force: true })
    try { fs.rmdirSync(path.dirname(assetPath)) } catch {}
    removed++
    if (row.sha256) {
      const thumb = path.join(root, 'thumbs', row.sha256.slice(0, 2), row.sha256 + '.jpg')
      fs.rmSync(thumb, { force: true })
      try { fs.rmdirSync(path.dirname(thumb)) } catch {}
      fs.rmSync(path.join(root, 'analysis', row.sha256), { recursive: true, force: true })
      fs.rmSync(path.join(root, '.import-' + row.sha256), { force: true })
    }
  }
  return removed
}
