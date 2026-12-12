import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runMigrations } from './db/migrations'
import { openNodeDriver } from './db/testing/node-driver'

// kv.ts imports expo-secure-store (native); the time format never touches it.
vi.mock('expo-secure-store', () => ({
  deleteItemAsync: async () => {},
  getItemAsync: async () => null,
}))

const { KV_KEYS, kvGet, kvSet } = await import('./db/kv')
const { BACKUP_KV_KEYS } = await import('./db/backup')
const { loadTimeFormat, saveTimeFormat } = await import('./time-format-store')

describe('time format (kv)', () => {
  let db: ReturnType<typeof openNodeDriver>
  beforeEach(async () => {
    db = openNodeDriver()
    await runMigrations(db)
  })
  afterEach(() => db.close())

  it('is 12-hour until a choice is saved', async () => {
    expect(await loadTimeFormat(db)).toBe('12h')
  })

  it('saves each choice and loads it back', async () => {
    for (const c of ['24h', 'auto', '12h'] as const) {
      expect(await saveTimeFormat(db, c)).toBe(c)
      expect(await loadTimeFormat(db)).toBe(c)
    }
  })

  it('a junk stored value reads as the default and a junk save stores the default', async () => {
    await kvSet(db, KV_KEYS.timeFormat, 'banana')
    expect(await loadTimeFormat(db)).toBe('12h')
    await saveTimeFormat(db, 'nope' as never)
    expect(await kvGet(db, KV_KEYS.timeFormat)).toBe('12h')
  })

  it('is a device preference: backups do not carry it', () => {
    expect([...BACKUP_KV_KEYS]).not.toContain(KV_KEYS.timeFormat)
  })
})
