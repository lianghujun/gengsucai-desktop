import type { DatabaseSync } from 'node:sqlite'

let savepointSeq = 0

export function inTransaction<T>(db: DatabaseSync, fn: () => T): T {
  const name = `sp_${++savepointSeq}`
  db.exec(`SAVEPOINT ${name}`)
  try {
    const result = fn()
    db.exec(`RELEASE ${name}`)
    return result
  } catch (error) {
    try {
      db.exec(`ROLLBACK TO ${name}`)
      db.exec(`RELEASE ${name}`)
    } catch {}
    throw error
  }
}
