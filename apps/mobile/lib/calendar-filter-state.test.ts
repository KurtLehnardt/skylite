import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runMigrations } from './db/migrations'
import { openNodeDriver } from './db/testing/node-driver'

// kv.ts imports expo-secure-store (native); the filter state never touches it.
vi.mock('expo-secure-store', () => ({
  deleteItemAsync: async () => {},
  getItemAsync: async () => null,
}))

const { KV_KEYS, kvSet } = await import('./db/kv')
const { loadCalendarFilter, saveCalendarFilter } = await import('./calendar-filter-state')
const { BACKUP_KV_KEYS } = await import('./db/backup')

describe('Calendar member filter (kv)', () => {
  let db: ReturnType<typeof openNodeDriver>
  beforeEach(async () => {
    db = openNodeDriver()
    await runMigrations(db)
  })
  afterEach(() => db.close())

  it('starts with no selection', async () => {
    expect(await loadCalendarFilter(db)).toEqual([])
  })

  it('saves and loads, overwriting the previous selection', async () => {
    await saveCalendarFilter(db, ['ann', 'bo'])
    expect(await loadCalendarFilter(db)).toEqual(['ann', 'bo'])
    await saveCalendarFilter(db, ['cy'])
    expect(await loadCalendarFilter(db)).toEqual(['cy'])
    expect(await db.get(`SELECT count(*) AS n FROM kv WHERE key = 'calendar.memberFilter'`)).toEqual({ n: 1 })
  })

  it('removes the row when the selection is cleared', async () => {
    await saveCalendarFilter(db, ['ann'])
    await saveCalendarFilter(db, [])
    expect(await loadCalendarFilter(db)).toEqual([])
    expect(await db.get(`SELECT count(*) AS n FROM kv WHERE key = 'calendar.memberFilter'`)).toEqual({ n: 0 })
  })

  it('ignores a corrupt stored value', async () => {
    await kvSet(db, KV_KEYS.calendarMemberFilter, '{broken')
    expect(await loadCalendarFilter(db)).toEqual([])
  })

  it('stays on this device: not in backups', () => {
    expect((BACKUP_KV_KEYS as readonly string[]).includes(KV_KEYS.calendarMemberFilter)).toBe(false)
  })
})
