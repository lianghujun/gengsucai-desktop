import fs from 'node:fs'
import path from 'node:path'
import type { LibraryDB } from './db'
import { decodeTextBufferWithEncoding, type ScriptEncoding } from './text-encoding'

export async function readLibraryScriptWithEncoding(db: LibraryDB, asset: { kind: string; relPath: string }): Promise<{ text: string; encoding: ScriptEncoding } | null> {
  if (asset.kind !== 'text' || !asset.relPath) return null
  const root = path.resolve(db.root)
  const abs = path.resolve(root, asset.relPath)
  if (!abs.startsWith(root + path.sep)) return null
  try {
    return decodeTextBufferWithEncoding(await fs.promises.readFile(abs))
  } catch {
    return null
  }
}

export async function readLibraryScript(db: LibraryDB, asset: { kind: string; relPath: string }): Promise<string | null> {
  return (await readLibraryScriptWithEncoding(db, asset))?.text ?? null
}
