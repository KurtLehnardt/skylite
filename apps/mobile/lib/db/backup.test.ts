import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALL_TABLES, subscribe } from './bus'
import type { Driver } from './driver'
import { SCHEMA_VERSION } from './migrations'
import { runMigrations } from './migrations'
import { openNodeDriver } from './testing/node-driver'

// The Keychain, as a Map.
const secure = vi.hoisted(() => ({ store: new Map<string, string>() }))
vi.mock('expo-secure-store', () => ({
  deleteItemAsync: async (key: string) => {
    secure.store.delete(key)
  },
}))

const {
  BACKUP_FORMAT,
  BACKUP_TABLES,
  BackupError,
  MAX_ROWS_PER_TABLE,
  backupFileName,
  eraseAll,
  exportJson,
  importBackup,
  isBackupStale,
  validateBackup,
} = await import('./backup')
const { KV_KEYS, SECURE_KEYS, kvGet, kvSet } = await import('./kv')

let db: ReturnType<typeof openNodeDriver>

beforeEach(async () => {
  db = openNodeDriver()
  await runMigrations(db)
  secure.store.clear()
})
afterEach(() => db.close())

const nextTick = () => new Promise<void>((r) => setTimeout(r, 0))

/** A household touching every table and every awkward column shape. */
async function seedRich(d: Driver, prefix = ''): Promise<void> {
  const id = (s: string) => `${prefix}${s}`
  await d.tx(async (t) => {
    await t.run(
      `INSERT INTO households (id, name, timezone, sleep_start, sleep_end, settings, created_at, updated_at)
       VALUES (?, ?, 'America/Denver', '21:00', '06:30', ?, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`,
      [id('h1'), `${prefix}Home`, JSON.stringify({ week_start: 1, nested: { a: [1, 2] } })]
    )
    for (const [m, role, order] of [
      ['m1', 'admin', 0],
      ['m2', 'child', 1],
      ['m3', 'member', 2],
    ] as const) {
      await t.run(`INSERT INTO members (id, household_id, name, role, color, sort_order) VALUES (?, ?, ?, ?, '#f00', ?)`, [
        id(m),
        id('h1'),
        `Name ${m} "quoted" 'single' é`,
        role,
        order,
      ])
    }
    await t.run(`UPDATE members SET deleted_at = '2026-03-01T00:00:00.000Z' WHERE id = ?`, [id('m3')])
    // A series, an exception (child row inserted BEFORE nothing special), a plain event.
    await t.run(
      `INSERT INTO events (id, household_id, member_id, title, start_time, end_time, recurrence_rule, exdates, reminder_minutes)
       VALUES (?, ?, ?, 'Soccer', '2026-12-01T17:00:00', '2026-12-01T18:00:00', 'FREQ=WEEKLY;BYDAY=TU', ?, 30)`,
      [id('e1'), id('h1'), id('m2'), JSON.stringify(['2026-12-08T17:00:00', '2026-12-15T17:00:00'])]
    )
    await t.run(
      `INSERT INTO events (id, household_id, member_id, title, start_time, end_time, recurrence_parent_id, original_start)
       VALUES (?, ?, ?, 'Soccer (moved)', '2026-12-22T18:00:00', '2026-12-22T19:00:00', ?, '2026-12-22T17:00:00')`,
      [id('e2'), id('h1'), id('m2'), id('e1')]
    )
    await t.run(
      `INSERT INTO events (id, household_id, title, start_time, all_day, description, location)
       VALUES (?, ?, 'Holiday', '2026-12-25T00:00:00', 1, 'line1\nline2', NULL)`,
      [id('e3'), id('h1')]
    )
    await t.run(`INSERT INTO tasks (id, household_id, assigned_member_id, title, star_value, recurrence) VALUES (?, ?, ?, 'Dishes', 3, 'daily')`, [
      id('t1'),
      id('h1'),
      id('m2'),
    ])
    await t.run(`INSERT INTO tasks (id, household_id, title) VALUES (?, ?, 'Unassigned')`, [id('t2'), id('h1')])
    await t.run(`INSERT INTO task_completions (id, task_id, member_id, stars_earned) VALUES (?, ?, ?, 3)`, [
      id('c1'),
      id('t1'),
      id('m2'),
    ])
    // Completion whose task was deleted (task_id NULL).
    await t.run(`INSERT INTO task_completions (id, task_id, member_id, stars_earned) VALUES (?, NULL, ?, 5)`, [
      id('c2'),
      id('m2'),
    ])
    await t.run(`INSERT INTO lists (id, household_id, name, is_default) VALUES (?, ?, 'Groceries', 1)`, [id('l1'), id('h1')])
    await t.run(`INSERT INTO list_items (id, list_id, text, checked, sort_order) VALUES (?, ?, 'Milk', 1, 0), (?, ?, 'Eggs', 0, 1)`, [
      id('li1'),
      id('l1'),
      id('li2'),
      id('l1'),
    ])
    await t.run(
      `INSERT INTO recipes (id, household_id, title, ingredients, instructions, tags, source) VALUES (?, ?, 'Pancakes', ?, ?, ?, 'imported')`,
      [
        id('r1'),
        id('h1'),
        JSON.stringify([{ name: 'flour', qty: '2 cups' }, { name: 'egg', qty: 1 }]),
        JSON.stringify(['Mix', 'Cook']),
        JSON.stringify(['breakfast']),
      ]
    )
    await t.run(`INSERT INTO meals (id, household_id, date, meal_type, title, recipe_id) VALUES (?, ?, '2026-12-06', 'breakfast', 'Pancakes', ?)`, [
      id('ml1'),
      id('h1'),
      id('r1'),
    ])
    await t.run(`INSERT INTO meals (id, household_id, date, meal_type, title) VALUES (?, ?, '2026-12-06', 'dinner', 'Tacos')`, [
      id('ml2'),
      id('h1'),
    ])
    await t.run(`INSERT INTO rewards (id, household_id, title, star_cost, is_active) VALUES (?, ?, 'Ice cream', 5, 1), (?, ?, 'Old', 9, 0)`, [
      id('rw1'),
      id('h1'),
      id('rw2'),
      id('h1'),
    ])
    await t.run(
      `INSERT INTO reward_redemptions (id, reward_id, member_id, stars_spent, status, approved_by) VALUES (?, ?, ?, 5, 'approved', ?)`,
      [id('rd1'), id('rw1'), id('m2'), id('m1')]
    )
    await t.run(`INSERT INTO reward_redemptions (id, reward_id, member_id, stars_spent) VALUES (?, NULL, ?, 2)`, [id('rd2'), id('m2')])
    await t.run(`INSERT INTO notification_prefs (id, event_reminder_minutes, task_digest) VALUES ('device', 30, 0)`)
  })
  await kvSet(d, KV_KEYS.onboardingComplete, '1')
  await kvSet(d, KV_KEYS.currentMemberId, id('m1'))
  await kvSet(d, KV_KEYS.secureResetDone, '1')
  await kvSet(d, KV_KEYS.lastBackupAt, '2026-11-01T00:00:00.000Z')
}

/** Every row of every backed-up table, ordered by primary key. */
async function snapshot(d: Driver): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {}
  for (const table of BACKUP_TABLES) out[table] = await d.all(`SELECT * FROM "${table}" ORDER BY id`)
  out.kv = await d.all(`SELECT key, value FROM kv WHERE key IN ('onboarding_complete', 'current_member_id') ORDER BY key`)
  return out
}

async function count(d: Driver, table: string): Promise<number> {
  return (await d.get<{ n: number }>(`SELECT count(*) AS n FROM "${table}"`))!.n
}

describe('BACKUP_TABLES', () => {
  it('covers every table in the schema except kv and change_log', async () => {
    const rows = await db.all<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
    )
    const expected = rows.map((r) => r.name).filter((n) => n !== 'kv' && n !== 'change_log')
    expect([...BACKUP_TABLES].sort()).toEqual(expected)
  })

  it('lists every parent table before its children (FK order)', async () => {
    for (const [i, table] of BACKUP_TABLES.entries()) {
      const fks = await db.all<{ table: string }>(`PRAGMA foreign_key_list("${table}")`)
      for (const fk of fks) {
        if (fk.table === table) continue // events.recurrence_parent_id
        const parentIndex = (BACKUP_TABLES as readonly string[]).indexOf(fk.table)
        expect(parentIndex, `${table} -> ${fk.table}`).toBeGreaterThanOrEqual(0)
        expect(parentIndex, `${table} -> ${fk.table}`).toBeLessThan(i)
      }
    }
  })
})

describe('exportJson', () => {
  it('writes the envelope and every table, excluding device-specific kv and change_log', async () => {
    await seedRich(db)
    const backup = await exportJson(db, { appVersion: '1.2.3', now: new Date('2026-12-05T10:00:00.000Z') })
    expect(backup.format).toBe(BACKUP_FORMAT)
    expect(backup.schemaVersion).toBe(SCHEMA_VERSION)
    expect(backup.appVersion).toBe('1.2.3')
    expect(backup.exportedAt).toBe('2026-12-05T10:00:00.000Z')
    expect(Object.keys(backup.tables).sort()).toEqual([...BACKUP_TABLES, 'kv'].sort())
    expect(backup.tables.events).toHaveLength(3)
    expect(backup.tables.kv).toEqual([
      { key: 'current_member_id', value: 'm1' },
      { key: 'onboarding_complete', value: '1' },
    ])
    const text = JSON.stringify(backup)
    expect(text).not.toContain('device_id')
    expect(text).not.toContain('secure_reset_done')
    expect(text).not.toContain('last_backup_at')
    expect(text).not.toContain('change_log')
    expect(text).not.toContain('pin')
  })

  it('backupFileName uses the UTC date', () => {
    expect(backupFileName(new Date('2026-12-05T23:59:00.000Z'))).toBe('openslate-backup-2026-12-05.json')
  })
})

describe('importBackup', () => {
  it('round-trips every table exactly, through JSON text, into a database with other data', async () => {
    await seedRich(db)
    const before = await snapshot(db)
    const text = JSON.stringify(await exportJson(db, { appVersion: '1.0.0' }))

    const other = openNodeDriver()
    try {
      await runMigrations(other)
      await seedRich(other, 'x-') // replaced wholesale, not merged
      const deviceId = await kvGet(other, KV_KEYS.deviceId)
      await kvSet(other, KV_KEYS.lastBackupAt, '2026-12-01T00:00:00.000Z')
      secure.store.set(SECURE_KEYS.pinHash, 'old-hash')

      const counts = await importBackup(other, text)
      expect(counts).toMatchObject({ households: 1, members: 3, events: 3, tasks: 2, task_completions: 2, kv: 2 })

      expect(await snapshot(other)).toEqual(before)
      for (const table of BACKUP_TABLES) expect(await count(other, table)).toBe(before[table].length)
      // Device-specific kv survives untouched; PIN cleared and the flag re-set.
      expect(await kvGet(other, KV_KEYS.deviceId)).toBe(deviceId)
      expect(await kvGet(other, KV_KEYS.lastBackupAt)).toBe('2026-12-01T00:00:00.000Z')
      expect(await kvGet(other, KV_KEYS.secureResetDone)).toBe('1')
      expect(secure.store.has(SECURE_KEYS.pinHash)).toBe(false)
    } finally {
      other.close()
    }
  })

  it('logs the rewrite in change_log: D for replaced rows, I for restored rows', async () => {
    await seedRich(db)
    const backup = await exportJson(db)
    const other = openNodeDriver()
    try {
      await runMigrations(other)
      await seedRich(other, 'x-')
      await other.run('DELETE FROM change_log')
      await importBackup(other, backup)
      const ops = await other.all<{ op: string; n: number }>(`SELECT op, count(*) AS n FROM change_log GROUP BY op ORDER BY op`)
      const synced = 1 + 3 + 3 + 2 + 2 + 1 + 2 + 1 + 2 + 2 + 2 // rows in SYNCED_TABLES per seed
      expect(ops).toEqual([
        { op: 'D', n: synced },
        { op: 'I', n: synced },
      ])
    } finally {
      other.close()
    }
  })

  it('accepts rows of a self-referencing table in any order (child before parent)', async () => {
    await seedRich(db)
    const backup = await exportJson(db)
    backup.tables.events = [...backup.tables.events!].reverse()
    await importBackup(db, backup)
    expect(await count(db, 'events')).toBe(3)
  })

  it('emits ALL_TABLES once after the import', async () => {
    await seedRich(db)
    const backup = await exportJson(db)
    await nextTick()
    const seen: string[] = []
    const off = subscribe((t) => seen.push(t))
    try {
      await importBackup(db, backup)
      await nextTick()
      expect(seen).toEqual([ALL_TABLES])
    } finally {
      off()
    }
  })

  it('rejects a newer schemaVersion with a clear message and changes nothing', async () => {
    await seedRich(db)
    const before = await snapshot(db)
    const backup = { ...(await exportJson(db)), schemaVersion: SCHEMA_VERSION + 1 }
    await expect(importBackup(db, backup)).rejects.toThrow(/newer version of OpenSlate/)
    await expect(importBackup(db, backup)).rejects.toBeInstanceOf(BackupError)
    expect(await snapshot(db)).toEqual(before)
  })

  it.each([
    ['wrong format', { format: 'something-else', schemaVersion: 1, tables: {} }, /not an OpenSlate backup/],
    ['no format', { schemaVersion: 1, tables: {} }, /not an OpenSlate backup/],
    ['an array', [], /not an OpenSlate backup/],
    ['invalid JSON text', '{nope', /not valid JSON/],
    ['a missing schemaVersion', { format: 'openslate-backup', tables: {} }, /schema version/],
    ['a fractional schemaVersion', { format: 'openslate-backup', schemaVersion: 0.5, tables: {} }, /schema version/],
    ['tables not an object', { format: 'openslate-backup', schemaVersion: 1, tables: [] }, /no tables/],
    ['a table not a list', { format: 'openslate-backup', schemaVersion: 1, tables: { members: {} } }, /not a list/],
  ])('rejects %s', async (_name, input, message) => {
    await expect(importBackup(db, input)).rejects.toThrow(message)
  })

  it('rejects oversized input before parsing', async () => {
    const { MAX_BACKUP_CHARS } = await import('./backup')
    await expect(validateBackup(db, ' '.repeat(MAX_BACKUP_CHARS + 1))).rejects.toThrow(/too large/)
  })

  it('rejects too many rows in a table', async () => {
    const rows = Array.from({ length: MAX_ROWS_PER_TABLE + 1 }, (_, i) => ({ id: `l${i}` }))
    await expect(
      importBackup(db, { format: BACKUP_FORMAT, schemaVersion: 1, tables: { lists: rows } })
    ).rejects.toThrow(/too many lists rows/)
  })

  describe('hostile names never reach SQL', () => {
    const base = () => ({ format: BACKUP_FORMAT, schemaVersion: 1 })

    it.each([
      'sqlite_master',
      'change_log',
      'members; DROP TABLE members',
      '__proto__',
      'constructor',
    ])('rejects table %j', async (name) => {
      await seedRich(db)
      const before = await snapshot(db)
      const tables = JSON.parse(`{${JSON.stringify(name)}: []}`)
      await expect(importBackup(db, { ...base(), tables })).rejects.toThrow(/unknown table/)
      expect(await snapshot(db)).toEqual(before)
    })

    it.each(['name") VALUES (1); DROP TABLE members; --', 'rowid', '__proto__', 'pin_hash'])(
      'rejects column %j',
      async (col) => {
        await seedRich(db)
        const before = await snapshot(db)
        const row = JSON.parse(`{"id": "h9", "name": "X", ${JSON.stringify(col)}: "boom"}`)
        await expect(importBackup(db, { ...base(), tables: { households: [row] } })).rejects.toThrow(
          /unknown column/
        )
        expect(await snapshot(db)).toEqual(before)
        expect(await count(db, 'members')).toBe(3)
      }
    )

    it('rejects object/boolean values and rows without an id', async () => {
      await expect(
        importBackup(db, { ...base(), tables: { households: [{ id: 'h', name: { x: 1 } }] } })
      ).rejects.toThrow(/unsupported value/)
      await expect(importBackup(db, { ...base(), tables: { households: [{ id: 'h', name: true }] } })).rejects.toThrow(
        /unsupported value/
      )
      await expect(importBackup(db, { ...base(), tables: { households: [{ name: 'x' }] } })).rejects.toThrow(/no id/)
    })

    it('treats SQL in values as plain data', async () => {
      const name = `Robert'); DROP TABLE members; --`
      await importBackup(db, { ...base(), tables: { households: [{ id: 'h1', name }] } })
      expect(await db.get(`SELECT name FROM households`)).toEqual({ name })
      expect(await count(db, 'members')).toBe(0)
    })
  })

  describe('kv', () => {
    it('ignores device-specific and unknown keys, and drops a current_member_id with no member', async () => {
      const deviceId = await kvGet(db, KV_KEYS.deviceId)
      await importBackup(db, {
        format: BACKUP_FORMAT,
        schemaVersion: 1,
        tables: {
          households: [{ id: 'h1', name: 'Home' }],
          kv: [
            { key: 'device_id', value: 'evil' },
            { key: 'secure_reset_done', value: '1' },
            { key: 'last_backup_at', value: '2000-01-01T00:00:00.000Z' },
            { key: 'something_else', value: 'x' },
            { key: 'onboarding_complete', value: '1' },
            { key: 'current_member_id', value: 'ghost' },
          ],
        },
      })
      expect(await kvGet(db, KV_KEYS.deviceId)).toBe(deviceId)
      expect(await kvGet(db, KV_KEYS.lastBackupAt)).toBeNull()
      expect(await kvGet(db, KV_KEYS.onboardingComplete)).toBe('1')
      expect(await kvGet(db, KV_KEYS.currentMemberId)).toBeNull()
      expect(await db.get(`SELECT value FROM kv WHERE key = 'something_else'`)).toBeNull()
    })
  })

  describe('a bad row rolls everything back', () => {
    async function corruptAndExpectIntact(mutate: (b: Awaited<ReturnType<typeof exportJson>>) => void, msg?: RegExp) {
      await seedRich(db)
      const backup = await exportJson(db)
      // Change the database after the export, so a partial import would show.
      await db.run(`UPDATE households SET name = 'Current'`)
      await db.run(`INSERT INTO lists (id, household_id, name) VALUES ('only-now', 'h1', 'Only now')`)
      const before = await snapshot(db)
      const logBefore = await count(db, 'change_log')
      mutate(backup)
      const p = importBackup(db, backup)
      await expect(p).rejects.toThrow(msg ?? /./)
      expect(await snapshot(db)).toEqual(before)
      expect(await count(db, 'change_log')).toBe(logBefore)
    }

    it('CHECK violation in the last table', () =>
      corruptAndExpectIntact((b) => {
        b.tables.meals![1].date = 'not-a-date'
      }, /CHECK constraint/))

    it('malformed JSON column', () =>
      corruptAndExpectIntact((b) => {
        b.tables.recipes![0].ingredients = '{not json'
      }))

    it('NOT NULL violation', () =>
      corruptAndExpectIntact((b) => {
        b.tables.members![2].name = null
      }))

    it('duplicate primary key', () =>
      corruptAndExpectIntact((b) => {
        b.tables.tasks![1].id = b.tables.tasks![0].id
      }))

    it('broken foreign key (checked at the end)', () =>
      corruptAndExpectIntact((b) => {
        b.tables.task_completions![0].member_id = 'nobody'
      }, /broken reference/))

    it('rows of one table with different columns', () =>
      corruptAndExpectIntact((b) => {
        delete b.tables.events![2].location
      }, /different columns/))
  })
})

describe('eraseAll', () => {
  it('empties every table and kv except device_id, clears PIN, change_log and notifications, emits ALL', async () => {
    await seedRich(db)
    const deviceId = await kvGet(db, KV_KEYS.deviceId)
    secure.store.set(SECURE_KEYS.pinHash, 'h')
    secure.store.set(SECURE_KEYS.pinLockedUntil, 'x')
    const cancel = vi.fn(async () => undefined)
    await nextTick()
    const seen: string[] = []
    const off = subscribe((t) => seen.push(t))
    try {
      expect(await eraseAll(db, { cancelNotifications: cancel })).toEqual({ notificationsCancelled: true })
      await nextTick()
    } finally {
      off()
    }

    for (const table of BACKUP_TABLES) expect(await count(db, table), table).toBe(0)
    expect(await db.get('SELECT * FROM households')).toBeNull()
    expect(await count(db, 'change_log')).toBe(0)
    expect(await kvGet(db, KV_KEYS.onboardingComplete)).toBeNull()
    expect(await kvGet(db, KV_KEYS.currentMemberId)).toBeNull()
    expect(await kvGet(db, KV_KEYS.lastBackupAt)).toBeNull()
    expect(await kvGet(db, KV_KEYS.deviceId)).toBe(deviceId)
    // The clear ran, then marked this Keychain as reset.
    expect(await kvGet(db, KV_KEYS.secureResetDone)).toBe('1')
    expect(secure.store.size).toBe(0)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([ALL_TABLES])
  })

  it('still erases when cancelling notifications fails, and reports it', async () => {
    await seedRich(db)
    const result = await eraseAll(db, {
      cancelNotifications: async () => {
        throw new Error('no permission')
      },
    })
    expect(result).toEqual({ notificationsCancelled: false })
    expect(await count(db, 'households')).toBe(0)
  })

  it('works without expo-notifications available (default canceller)', async () => {
    await seedRich(db)
    await expect(eraseAll(db)).resolves.toBeDefined()
    expect(await count(db, 'members')).toBe(0)
  })

  it('leaves a database that a backup can be restored into', async () => {
    await seedRich(db)
    const backup = await exportJson(db)
    const before = await snapshot(db)
    await eraseAll(db, { cancelNotifications: async () => undefined })
    await importBackup(db, backup)
    expect(await snapshot(db)).toEqual(before)
  })
})

describe('isBackupStale', () => {
  const now = new Date('2026-12-05T12:00:00.000Z')
  it.each([
    [null, true],
    [undefined, true],
    ['', true],
    ['garbage', true],
    ['2026-12-05T11:00:00.000Z', false],
    ['2026-11-22T12:00:00.001Z', false], // 13.99 days
    ['2026-11-21T12:00:00.000Z', true], // exactly 14 days
    ['2026-10-01T00:00:00.000Z', true],
    ['2027-01-01T00:00:00.000Z', false], // clock skew: future is not stale
  ])('%j -> %s', (iso, stale) => {
    expect(isBackupStale(iso, now)).toBe(stale)
  })

  it('honours a custom threshold', () => {
    expect(isBackupStale('2026-12-04T12:00:00.000Z', now, 1)).toBe(true)
    expect(isBackupStale('2026-12-04T12:00:01.000Z', now, 1)).toBe(false)
  })
})
