const STORAGE_PREFIX = 'gengshipin'
const LEGACY_BRAND_PREFIX = 'gengsucai'
const LEGACY_SHORT_PREFIX = 'gs'

function migrateLegacyStorage(): void {
  try {
    const keys: string[] = []
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (!key) continue
      if (key.startsWith(`${LEGACY_BRAND_PREFIX}:`) || key.startsWith(`${LEGACY_BRAND_PREFIX}.`) || key.startsWith(`${LEGACY_SHORT_PREFIX}.`)) keys.push(key)
    }
    for (const key of keys) {
      const suffix = key.startsWith(LEGACY_BRAND_PREFIX)
        ? key.slice(LEGACY_BRAND_PREFIX.length)
        : key.slice(LEGACY_SHORT_PREFIX.length)
      const next = `${STORAGE_PREFIX}${suffix}`
      if (localStorage.getItem(next) === null) localStorage.setItem(next, localStorage.getItem(key) || '')
      localStorage.removeItem(key)
    }
  } catch {}
}

migrateLegacyStorage()
