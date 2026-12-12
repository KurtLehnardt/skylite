/**
 * A v7 backup (task_completions.completed_by) restored on an app that only
 * knows v6. The guard in validateBackup (schemaVersion > SCHEMA_VERSION) is
 * the same code v6 shipped with; here SCHEMA_VERSION and MIGRATIONS are cut
 * back to v6 and the database is the shipped v6 schema, so this is the
 * situation on an iPad that has not updated yet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openNodeDriver } from './testing/node-driver'
import { buildShippedV6 } from './testing/v1-fixture'

vi.mock('react-native-get-random-values', () => ({}))
vi.mock('expo-secure-store', () => ({
  deleteItemAsync: async () => undefined,
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
}))
vi.mock('./migrations', async (importOriginal) => {
  const real = await importOriginal<typeof import('./migrations')>()
  return { ...real, MIGRATIONS: real.MIGRATIONS.filter((m) => m.v <= 6), SCHEMA_VERSION: 6 }
})

const { BackupError, importBackup, validateBackup } = await import('./backup')
const { SCHEMA_VERSION } = await import('./migrations')

let db: ReturnType<typeof openNodeDriver>
beforeEach(async () => {
  db = openNodeDriver()
  await buildShippedV6(db)
  await db.exec(`
    INSERT INTO households (id, name) VALUES ('h1', 'On this iPad');
    INSERT INTO members (id, household_id, name, role, color) VALUES ('m1', 'h1', 'Ann', 'admin', '#f00');
    INSERT INTO tasks (id, household_id, title) VALUES ('t1', 'h1', 'Dishes');
    INSERT INTO task_completions (id, task_id, member_id, stars_earned) VALUES ('c0', 't1', 'm1', 1);
  `)
})
afterEach(() => db.close())

/** What a v7 app writes: completed_by on every completion. */
const V7_BACKUP = {
  format: 'openslate-backup',
  schemaVersion: 7,
  appVersion: '1.7.0',
  exportedAt: '2026-12-12T00:00:00.000Z',
  tables: {
    households: [{ id: 'h9', name: 'From the backup' }],
    members: [
      { id: 'mom', household_id: 'h9', name: 'Mom', role: 'admin', color: '#f00' },
      { id: 'bo', household_id: 'h9', name: 'Bo', role: 'child', color: '#0f0' },
    ],
    tasks: [{ id: 't9', household_id: 'h9', title: 'Trash', star_value: 2 }],
    task_completions: [{ id: 'c9', task_id: 't9', member_id: 'bo', stars_earned: 2, completed_by: 'mom' }],
  },
}

describe('a v7 backup on a v6 app', () => {
  it('is refused with the update message before anything is read into the database', async () => {
    expect(SCHEMA_VERSION).toBe(6)
    const dump = async () => ({
      households: await db.all('SELECT * FROM households'),
      completions: await db.all('SELECT * FROM task_completions'),
      log: await db.all('SELECT * FROM change_log'),
    })
    const before = await dump()
    for (const run of [() => validateBackup(db, JSON.stringify(V7_BACKUP)), () => importBackup(db, JSON.stringify(V7_BACKUP))]) {
      const err = await run().catch((e: unknown) => e)
      expect(err).toBeInstanceOf(BackupError)
      expect((err as Error).message).toBe(
        'This backup was made by a newer version of OpenSlate (data version 7; this app supports up to 6). ' +
          'Update the app, then restore again.'
      )
    }
    expect(await dump()).toEqual(before)
  })

  it('a v6 app would otherwise refuse the unknown column too (second line of defence)', async () => {
    const relabelled = { ...V7_BACKUP, schemaVersion: 6 }
    await expect(validateBackup(db, relabelled)).rejects.toThrow('unknown column "completed_by" in task_completions')
  })
})
