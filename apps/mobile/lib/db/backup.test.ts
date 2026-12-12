import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALL_TABLES, subscribe } from './bus'
import type { BackupFile } from './backup'
import type { Driver } from './driver'
import { MIGRATIONS, SCHEMA_VERSION, runMigrations } from './migrations'
import { openNodeDriver } from './testing/node-driver'
import { buildShippedV1, buildShippedV2, buildShippedV3, buildShippedV4, buildShippedV5, buildShippedV6 } from './testing/v1-fixture'

// The Keychain, as a Map. `stuck` keys survive deleteItemAsync without an
// error, like expo-secure-store's iOS delete when SecItemDelete fails.
const secure = vi.hoisted(() => ({ store: new Map<string, string>(), stuck: new Set<string>() }))
vi.mock('expo-secure-store', () => ({
  deleteItemAsync: async (key: string) => {
    if (!secure.stuck.has(key)) secure.store.delete(key)
  },
  getItemAsync: async (key: string) => secure.store.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    secure.store.set(key, value)
  },
}))

const {
  BACKUP_FORMAT,
  BACKUP_TABLES,
  BACKUP_UPGRADES,
  DEVICE_ONLY_TABLES,
  MAX_REMINDER_MINUTES,
  BackupError,
  MAX_MEDIA_ROWS,
  MAX_ROWS_PER_TABLE,
  MAX_TOTAL_ROWS,
  backupFileName,
  eraseAll,
  exportJson,
  importBackup,
  isBackupStale,
  validateBackup,
} = await import('./backup')
const { KV_KEYS, SECURE_KEYS, assertSecureReady, kvGet, kvSet } = await import('./kv')

let db: ReturnType<typeof openNodeDriver>

beforeEach(async () => {
  db = openNodeDriver()
  await runMigrations(db)
  secure.store.clear()
  secure.stuck.clear()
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
  // On a v4 database the repositories keep a join row for every legacy
  // assignment; seed that state too (older schemas have no join tables).
  if (await d.get(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'event_members'`)) {
    await d.run(
      `INSERT INTO event_members (id, event_id, member_id, created_at, updated_at)
       SELECT 'em-' || id, id, member_id, created_at, created_at FROM events WHERE member_id IS NOT NULL AND id LIKE ?`,
      [`${prefix}%`]
    )
    await d.run(
      `INSERT INTO task_members (id, task_id, member_id, created_at, updated_at)
       SELECT 'tm-' || id, id, assigned_member_id, created_at, created_at FROM tasks WHERE assigned_member_id IS NOT NULL AND id LIKE ?`,
      [`${prefix}%`]
    )
  }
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

/** Tables added by v4; a v1-v3 database or backup has neither. */
const isV4JoinTable = (t: string) => t === 'event_members' || t === 'task_members'
/** Tables added by v5 (photos); a v1-v4 database or backup has neither. */
const isV5Table = (t: string) => t === 'albums' || t === 'media'
/** Tables a shipped v1-v3 database does not have. */
const isAfterV3 = (t: string) => isV4JoinTable(t) || isV5Table(t)

async function count(d: Driver, table: string): Promise<number> {
  return (await d.get<{ n: number }>(`SELECT count(*) AS n FROM "${table}"`))!.n
}

describe('BACKUP_TABLES', () => {
  it('with DEVICE_ONLY_TABLES covers every table in the schema except kv and change_log', async () => {
    const rows = await db.all<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
    )
    const expected = rows.map((r) => r.name).filter((n) => n !== 'kv' && n !== 'change_log')
    expect([...BACKUP_TABLES, ...DEVICE_ONLY_TABLES].sort()).toEqual(expected)
    expect(DEVICE_ONLY_TABLES).toContain('notification_prefs')
    expect(BACKUP_TABLES).not.toContain('notification_prefs')
  })

  it('has a backup upgrade step for every migration version (v1 is the identity)', () => {
    for (const m of MIGRATIONS) expect(typeof BACKUP_UPGRADES[m.v], `v${m.v}`).toBe('function')
    expect(Object.keys(BACKUP_UPGRADES).map(Number).sort()).toEqual(MIGRATIONS.map((m) => m.v).sort())
    const tables = { households: [] }
    expect(BACKUP_UPGRADES[1](tables)).toBe(tables)
  })

  it('lists every parent table before its children (FK order)', async () => {
    for (const [i, table] of BACKUP_TABLES.entries()) {
      const fks = await db.all<{ table: string }>(`PRAGMA foreign_key_list("${table}")`)
      for (const fk of fks) {
        if (fk.table === table) continue // events.recurrence_parent_id
        // albums.cover_media_id (v5) points back at media, which references
        // albums: a cycle the import resolves by deferring FK checks.
        if (table === 'albums' && fk.table === 'media') continue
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
    // A Keychain holding real-looking PIN material, which must never reach the file.
    const pinRecord = `pbkdf2-sha256$600000$${'a1'.repeat(16)}$${'b2'.repeat(32)}`
    secure.store.set(SECURE_KEYS.pinHash, pinRecord)
    secure.store.set(SECURE_KEYS.pinLockedUntil, '3:29000')
    const backup = await exportJson(db, { appVersion: '1.2.3', now: new Date('2026-12-05T10:00:00.000Z') })
    expect(backup.format).toBe(BACKUP_FORMAT)
    expect(backup.schemaVersion).toBe(SCHEMA_VERSION)
    expect(backup.appVersion).toBe('1.2.3')
    expect(backup.exportedAt).toBe('2026-12-05T10:00:00.000Z')
    expect(Object.keys(backup.tables).sort()).toEqual([...BACKUP_TABLES, 'kv'].sort())
    expect(backup.tables.events).toHaveLength(3)
    expect(backup.tables.kv).toEqual([{ key: 'current_member_id', value: 'm1' }])
    const text = JSON.stringify(backup)
    expect(text).not.toContain('device_id')
    expect(text).not.toContain('secure_reset_done')
    expect(text).not.toContain('last_backup_at')
    expect(text).not.toContain('onboarding_complete')
    expect(text).not.toContain('backgrounded_at')
    expect(text).not.toContain('change_log')
    // No PIN material: no SECURE_KEYS name, no stored value, no PIN record.
    for (const key of Object.values(SECURE_KEYS)) expect(text, key).not.toContain(key)
    expect(text).not.toContain(pinRecord)
    expect(text).not.toContain('a1a1a1a1')
    expect(text).not.toContain('3:29000')
    expect(text).not.toMatch(/pbkdf2/i)
    expect(text).not.toMatch(/parental_pin/)
    expect(text).not.toContain('notification_prefs')
    expect(text).not.toContain('secure_reset')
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

      for (const key of Object.values(SECURE_KEYS)) secure.store.set(key, 'old')
      await kvSet(other, KV_KEYS.backgroundedAt, '2026-12-01T00:00:00.000Z')
      const { counts, secureCleared } = await importBackup(other, text)
      expect(secureCleared).toBe(true)
      expect(counts).toMatchObject({ households: 1, members: 3, events: 3, tasks: 2, task_completions: 2, kv: 1 })
      expect(await kvGet(other, KV_KEYS.backgroundedAt)).toBeNull()

      expect(await snapshot(other)).toEqual(before)
      for (const table of BACKUP_TABLES) expect(await count(other, table)).toBe(before[table].length)
      // Device-specific kv survives untouched; PIN cleared and the flag re-set.
      expect(await kvGet(other, KV_KEYS.deviceId)).toBe(deviceId)
      expect(await kvGet(other, KV_KEYS.lastBackupAt)).toBe('2026-12-01T00:00:00.000Z')
      expect(await kvGet(other, KV_KEYS.secureResetDone)).toBe('1')
      expect(await kvGet(other, KV_KEYS.secureResetPending)).toBeNull()
      expect(secure.store.size).toBe(0)
      // Device-only notification prefs are the target's own, not the source's.
      expect(await other.get('SELECT event_reminder_minutes FROM notification_prefs')).toEqual({ event_reminder_minutes: 30 })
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
      // rows in SYNCED_TABLES per seed (the last two: event_members, task_members)
      const synced = 1 + 3 + 3 + 2 + 2 + 1 + 2 + 1 + 2 + 2 + 2 + 2 + 1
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

  it('restores on a fresh install (no household yet) and marks onboarding complete', async () => {
    await seedRich(db)
    const before = await snapshot(db)
    const text = JSON.stringify(await exportJson(db))
    const fresh = openNodeDriver()
    try {
      await runMigrations(fresh)
      expect(await fresh.get('SELECT * FROM households')).toBeNull()
      expect(await kvGet(fresh, KV_KEYS.onboardingComplete)).toBeNull()
      await importBackup(fresh, text)
      expect(await snapshot(fresh)).toEqual(before)
      expect(await kvGet(fresh, KV_KEYS.onboardingComplete)).toBe('1')
      expect(await kvGet(fresh, KV_KEYS.currentMemberId)).toBe('m1')
    } finally {
      fresh.close()
    }
  })

  it('rejects a backup without a household and changes nothing', async () => {
    await seedRich(db)
    const before = await snapshot(db)
    const backup = await exportJson(db)
    backup.tables = { households: [] }
    await expect(importBackup(db, backup)).rejects.toThrow(/does not contain a household/)
    expect(await snapshot(db)).toEqual(before)
  })

  it('reports a Keychain that kept the old PIN, leaving secure_reset_done unset', async () => {
    await seedRich(db)
    const backup = await exportJson(db)
    secure.store.set(SECURE_KEYS.pinHash, 'old')
    secure.stuck.add(SECURE_KEYS.pinHash)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const result = await importBackup(db, backup)
      expect(result.secureCleared).toBe(false)
      // The wipe request was committed with the data, so it survives.
      expect(await kvGet(db, KV_KEYS.secureResetPending)).toBe('1')
      // The data is restored regardless.
      expect(await kvGet(db, KV_KEYS.onboardingComplete)).toBe('1')
      expect(await count(db, 'households')).toBe(1)
      // No PIN can be set over the old one until the wipe succeeds.
      await expect(assertSecureReady(db)).rejects.toThrow(/not ready/)
    } finally {
      warn.mockRestore()
    }
    secure.stuck.clear()
    await expect(assertSecureReady(db)).resolves.toBeUndefined()
    expect(secure.store.size).toBe(0)
    expect(await kvGet(db, KV_KEYS.secureResetPending)).toBeNull()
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

  describe('column values are checked by type and meaning', () => {
    type Mutate = (b: Awaited<ReturnType<typeof exportJson>>) => void
    const probes: [string, Mutate, RegExp][] = [
      ["'abc' in an INTEGER column", (b) => void (b.tables.tasks![0].star_value = 'abc'), /tasks\.star_value must be a whole number/],
      ['a fraction in an INTEGER column', (b) => void (b.tables.members![0].sort_order = 1.5), /members\.sort_order must be a whole number/],
      ["'1' text in a boolean column", (b) => void (b.tables.events![2].all_day = '1'), /events\.all_day must be a whole number/],
      ['a number in a TEXT column', (b) => void (b.tables.households![0].name = 42), /households\.name must be text/],
      ['a negative reminder', (b) => void (b.tables.events![0].reminder_minutes = -5), /out-of-range reminder/],
      ['a huge reminder', (b) => void (b.tables.events![0].reminder_minutes = MAX_REMINDER_MINUTES + 1), /out-of-range reminder/],
      ['exdates with a date-only entry', (b) => void (b.tables.events![0].exdates = '["2026-12-08"]'), /invalid excluded dates/],
      ['exdates with a number', (b) => void (b.tables.events![0].exdates = '[1]'), /invalid excluded dates/],
      ['exdates as an object', (b) => void (b.tables.events![0].exdates = '{"a":1}'), /invalid excluded dates/],
      ['exdates not JSON', (b) => void (b.tables.events![0].exdates = '[oops'), /unreadable excluded dates/],
      ['an unknown timezone', (b) => void (b.tables.households![0].timezone = 'Mars/Phobos'), /timezone/],
      ['an empty timezone', (b) => void (b.tables.households![0].timezone = ''), /timezone/],
    ]
    it.each(probes)('rejects %s and changes nothing', async (_name, mutate, message) => {
      await seedRich(db)
      const backup = await exportJson(db)
      await db.run(`UPDATE households SET name = 'Current'`)
      const before = await snapshot(db)
      mutate(backup)
      await expect(importBackup(db, backup)).rejects.toThrow(message)
      await expect(importBackup(db, backup)).rejects.toBeInstanceOf(BackupError)
      expect(await snapshot(db)).toEqual(before)
    })

    it('accepts the boundaries', async () => {
      await seedRich(db)
      const backup = await exportJson(db)
      backup.tables.events![0].reminder_minutes = MAX_REMINDER_MINUTES
      backup.tables.events![1].reminder_minutes = 0
      backup.tables.events![2].exdates = '[]'
      await importBackup(db, backup)
      expect(await db.get(`SELECT reminder_minutes FROM events WHERE id = 'e1'`)).toEqual({
        reminder_minutes: MAX_REMINDER_MINUTES,
      })
    })
  })

  it('imports a ValidatedBackup without validating it again', async () => {
    await seedRich(db)
    const checked = await validateBackup(db, JSON.stringify(await exportJson(db)))
    let schemaReads = 0
    const counting: typeof db = {
      ...db,
      all: (sql, params) => {
        if (/table_info/i.test(sql)) schemaReads++
        return db.all(sql, params)
      },
    }
    const { counts } = await importBackup(counting, checked)
    expect(schemaReads).toBe(0)
    expect(counts.events).toBe(3)
    // A look-alike object that did not come from validateBackup is validated.
    await importBackup(counting, { ...checked.backup })
    expect(schemaReads).toBeGreaterThan(0)
  })

  it('rejects schema version 0 and non-integers as unknown or damaged', async () => {
    await seedRich(db)
    const backup = await exportJson(db)
    await expect(importBackup(db, { ...backup, schemaVersion: 0 })).rejects.toThrow(/schema version/)
    await expect(importBackup(db, { ...backup, schemaVersion: '1' })).rejects.toThrow(/schema version/)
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
      ).rejects.toThrow(/households\.name must be text/)
      await expect(importBackup(db, { ...base(), tables: { households: [{ id: 'h', name: true }] } })).rejects.toThrow(
        /households\.name must be text/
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
    for (const key of Object.values(SECURE_KEYS)) secure.store.set(key, 'x') // incl. the reset audit
    const cancel = vi.fn(async () => undefined)
    await nextTick()
    const seen: string[] = []
    const off = subscribe((t) => seen.push(t))
    try {
      const sweep = vi.fn()
      expect(await eraseAll(db, { cancelNotifications: cancel, sweepCaches: sweep })).toEqual({
        notificationsCancelled: true,
        cachesSwept: true,
        secureCleared: true,
      })
      expect(sweep).toHaveBeenCalledTimes(1)
      await nextTick()
    } finally {
      off()
    }

    for (const table of [...BACKUP_TABLES, ...DEVICE_ONLY_TABLES]) expect(await count(db, table), table).toBe(0)
    expect(await db.get('SELECT * FROM households')).toBeNull()
    expect(await kvGet(db, KV_KEYS.secureResetPending)).toBeNull()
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
    expect(result).toEqual({ notificationsCancelled: false, cachesSwept: true, secureCleared: true })
    expect(await count(db, 'households')).toBe(0)
  })

  it('leaves secure_reset_done unset when the Keychain clear fails, so the next launch retries', async () => {
    await seedRich(db)
    secure.store.set(SECURE_KEYS.pinResetAt, 'x')
    secure.stuck.add(SECURE_KEYS.pinResetAt)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const result = await eraseAll(db, {
      cancelNotifications: async () => undefined,
      sweepCaches: () => {
        throw new Error('locked')
      },
    }).finally(() => warn.mockRestore())
    expect(result.secureCleared).toBe(false)
    expect(result.cachesSwept).toBe(false)
    expect(await kvGet(db, KV_KEYS.secureResetDone)).toBeNull()
    expect(await kvGet(db, KV_KEYS.secureResetPending)).toBe('1')
    expect(await kvGet(db, KV_KEYS.onboardingComplete)).toBeNull()
    expect(await count(db, 'households')).toBe(0)
  })

  it('works with no notification canceller or cache sweeper', async () => {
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

describe('schema v2 backups (pantry_items, events.meal_id)', () => {
  /** v2-only rows on top of seedRich: pantry items and a meal-linked event. */
  async function seedV2(d: Driver): Promise<void> {
    await d.exec(`
      INSERT INTO pantry_items (id, household_id, name, name_key, quantity, unit, category, expires_on, is_staple)
        VALUES ('p1', 'h1', 'Rice', 'rice', '1/2', 'kg', 'grains', '2027-01-31', 1),
               ('p2', 'h1', 'Milk', 'milk', NULL, NULL, NULL, NULL, 0);
      INSERT INTO events (id, household_id, title, start_time, meal_id) VALUES ('em1', 'h1', 'Tacos', '2026-12-06T18:00:00', 'ml2');
    `)
  }

  /** A real v1 backup: written by a v1 database (no pantry_items table, no events.meal_id). */
  async function v1Backup(): Promise<{ backup: Record<string, unknown>; rows: Record<string, unknown[]> }> {
    const v1 = openNodeDriver()
    try {
      await buildShippedV1(v1) // the v1 schema as shipped, not the current code's step
      await seedRich(v1)
      const tables: Record<string, unknown[]> = {}
      for (const t of BACKUP_TABLES) {
        if (t === 'pantry_items' || isAfterV3(t)) continue
        tables[t] = await v1.all(`SELECT * FROM "${t}" ORDER BY rowid`)
      }
      tables.kv = await v1.all(`SELECT key, value FROM kv WHERE key = 'current_member_id'`)
      expect(tables.events.length).toBeGreaterThan(0)
      for (const e of tables.events) expect(e).not.toHaveProperty('meal_id')
      const backup = { format: BACKUP_FORMAT, schemaVersion: 1, appVersion: '1.0.0', exportedAt: '2026-12-01T00:00:00.000Z', tables }
      return { backup, rows: tables }
    } finally {
      v1.close()
    }
  }

  it('exports at schemaVersion 2 with pantry_items and events.meal_id', async () => {
    await seedRich(db)
    await seedV2(db)
    const backup = await exportJson(db)
    expect(backup.schemaVersion).toBe(SCHEMA_VERSION)
    expect(backup.tables.pantry_items).toHaveLength(2)
    expect(backup.tables.events!.find((e) => e.id === 'em1')).toMatchObject({ meal_id: 'ml2' })
    expect(BACKUP_UPGRADES[2]).toBeTypeOf('function')
    const t = { events: [] }
    expect(BACKUP_UPGRADES[2](t)).toBe(t)
  })

  it('restores a v1 backup into a v2 database: no pantry items, every event unlinked', async () => {
    const { backup, rows } = await v1Backup()
    await seedRich(db, 'x-')
    await seedV2Prefixed(db)
    const { counts } = await importBackup(db, JSON.stringify(backup))
    expect(counts).toMatchObject({ households: 1, events: 3, pantry_items: 0 })
    expect(await count(db, 'pantry_items')).toBe(0) // the old device's pantry was replaced
    for (const t of BACKUP_TABLES) {
      // The v4 join tables are back-filled from a v1 backup; see the v4 tests.
      if (t === 'pantry_items' || isAfterV3(t)) continue
      const restored = await db.all<Record<string, unknown>>(`SELECT * FROM "${t}" ORDER BY rowid`)
      // v1 rows gain the later columns' defaults: an unlinked event (v2), a shopping list (v3),
      // no recipe source link (v6), nobody recorded as marking a completion done (v7).
      const expected =
        t === 'events'
          ? rows[t].map((r) => ({ ...(r as object), meal_id: null }))
          : t === 'lists'
            ? rows[t].map((r) => ({ ...(r as object), list_type: 'shopping' }))
            : t === 'recipes'
              ? rows[t].map((r) => ({ ...(r as object), source_url: null }))
              : t === 'task_completions'
                ? rows[t].map((r) => ({ ...(r as object), completed_by: null }))
                : rows[t]
      expect(restored, t).toEqual(expected)
    }
    expect(await db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  async function seedV2Prefixed(d: Driver) {
    await d.exec(`
      INSERT INTO pantry_items (id, household_id, name, name_key) VALUES ('x-p1', 'x-h1', 'Oats', 'oats');
      INSERT INTO events (id, household_id, title, start_time, meal_id) VALUES ('x-em1', 'x-h1', 'Tacos', '2026-12-06T18:00:00', 'x-ml2');
    `)
  }

  it('round-trips pantry rows and a meal-linked event exactly', async () => {
    await seedRich(db)
    await seedV2(db)
    const before = await snapshot(db)
    const text = JSON.stringify(await exportJson(db))
    const other = openNodeDriver()
    try {
      await runMigrations(other)
      await seedRich(other, 'x-')
      await seedV2Prefixed(other)
      const { counts } = await importBackup(other, text)
      expect(counts).toMatchObject({ pantry_items: 2, events: 4, meals: 2 })
      expect(await snapshot(other)).toEqual(before)
      expect(await other.get(`SELECT meal_id FROM events WHERE id = 'em1'`)).toEqual({ meal_id: 'ml2' })
      // The link is live after the restore: deleting the meal takes the event.
      await other.run(`DELETE FROM meals WHERE id = 'ml2'`)
      expect(await other.get(`SELECT id FROM events WHERE id = 'em1'`)).toBeNull()
    } finally {
      other.close()
    }
  })

  it('rejects a meal-linked event whose meal is missing and changes nothing', async () => {
    await seedRich(db)
    await seedV2(db)
    const backup = await exportJson(db)
    backup.tables.meals = backup.tables.meals!.filter((m) => m.id !== 'ml2')
    const before = await snapshot(db)
    await expect(importBackup(db, backup)).rejects.toThrow(/broken reference/)
    expect(await snapshot(db)).toEqual(before)
  })

  it.each([
    ['is_staple as text', (b: BackupFile) => void (b.tables.pantry_items![0].is_staple = 'yes'), /pantry_items\.is_staple must be a whole number/],
    ['quantity as a number', (b: BackupFile) => void (b.tables.pantry_items![0].quantity = 2), /pantry_items\.quantity must be text/],
    ['meal_id as a number', (b: BackupFile) => void (b.tables.events![0].meal_id = 7), /events\.meal_id must be text/],
  ])('rejects %s', async (_name, mutate, message) => {
    await seedRich(db)
    await seedV2(db)
    const backup = await exportJson(db)
    mutate(backup)
    await expect(importBackup(db, backup)).rejects.toThrow(message)
  })

  it('recomputes name_key from name and ignores the value in the file', async () => {
    await seedRich(db)
    await seedV2(db)
    const backup = await exportJson(db)
    backup.tables.pantry_items![0].name = '  Brown   RICE! '
    backup.tables.pantry_items![0].name_key = 'anything at all'
    backup.tables.pantry_items![1].name_key = 'rice' // would collide if trusted
    await importBackup(db, backup)
    expect(await db.all(`SELECT id, name_key FROM pantry_items ORDER BY id`)).toEqual([
      { id: 'p1', name_key: 'brown rice' },
      { id: 'p2', name_key: 'milk' },
    ])
  })

  describe('name_key collisions are merged, not rejected', () => {
    const iso = (n: number) => `2026-0${n}-01T00:00:00.000Z`
    const pantryRow = (over: Record<string, unknown>) => ({
      id: 'x',
      household_id: 'h1',
      name: 'Rice',
      name_key: 'rice',
      quantity: null,
      unit: null,
      category: null,
      expires_on: null,
      is_staple: 0,
      created_at: iso(1),
      updated_at: iso(1),
      ...over,
    })

    it('merges rows that collide after recomputing the key; the oldest keeps its id and name', async () => {
      await seedRich(db)
      await seedV2(db)
      const backup = await exportJson(db)
      backup.tables.pantry_items = [
        pantryRow({ id: 'r2', name: 'Scallions', name_key: 'old-a', quantity: '2', unit: 'bunch', expires_on: '2027-01-10', created_at: iso(2), updated_at: iso(5) }),
        pantryRow({ id: 'r1', name: 'Green onions', name_key: 'old-b', quantity: '1', unit: 'bunch', expires_on: '2027-01-20', is_staple: 1, created_at: iso(1), updated_at: iso(3) }),
        pantryRow({ id: 'r3', name: 'spring onion', name_key: 'green onion', category: 'veg', created_at: iso(3) }),
        pantryRow({ id: 'm1', name: 'Milk', name_key: 'milk', quantity: 'a pinch' }),
      ] as never
      const { counts } = await importBackup(db, backup)
      expect(counts.pantry_items).toBe(2)
      expect(
        await db.all('SELECT id, name, name_key, quantity, unit, category, expires_on, is_staple, updated_at FROM pantry_items ORDER BY id')
      ).toEqual([
        { id: 'm1', name: 'Milk', name_key: 'milk', quantity: 'a pinch', unit: null, category: null, expires_on: null, is_staple: 0, updated_at: iso(1) },
        { id: 'r1', name: 'Green onions', name_key: 'green onion', quantity: '3', unit: 'bunch', category: 'veg', expires_on: '2027-01-10', is_staple: 1, updated_at: iso(5) },
      ])
    })

    it('folds colliding rows by updated_at: the latest edit wins a replaced amount and the category; the oldest id survives', async () => {
      await seedRich(db)
      const backup = await exportJson(db)
      backup.tables.pantry_items = [
        pantryRow({ id: 'a', name: 'Eggs', quantity: '2', unit: 'can', category: 'old', created_at: iso(1), updated_at: iso(6) }),
        pantryRow({ id: 'b', name: 'Egg', quantity: '9', unit: 'jar', category: 'new', created_at: iso(2), updated_at: iso(8) }),
        pantryRow({ id: 'c', name: 'EGG', quantity: '1', unit: 'bag', created_at: iso(3), updated_at: iso(3) }),
      ] as never
      await importBackup(db, backup)
      expect(await db.all('SELECT id, name, name_key, quantity, unit, category FROM pantry_items')).toEqual([
        { id: 'a', name: 'Eggs', name_key: 'egg', quantity: '9', unit: 'jar', category: 'new' },
      ])
    })

    it('strips NUL from free-text columns, counts the stripped fields and still restores', async () => {
      await seedRich(db)
      await seedV2(db)
      const backup = await exportJson(db)
      backup.tables.pantry_items![0].name = 'Ri\u0000ce'
      backup.tables.pantry_items![0].category = 'gr\u0000\u0000ains'
      backup.tables.households![0].name = '\u0000Home'
      backup.tables.events![2].description = 'line1\u0000\nline2'
      backup.tables.events![2].title = 'Hol\u0000iday'
      const validated = await validateBackup(db, backup)
      expect(validated.strippedFields).toBe(5)
      const result = await importBackup(db, validated)
      expect(result.strippedFields).toBe(5)
      expect(await db.get(`SELECT name, name_key, category FROM pantry_items WHERE id = 'p1'`)).toEqual({
        name: 'Rice',
        name_key: 'rice',
        category: 'grains',
      })
      expect((await db.get<{ name: string }>('SELECT name FROM households'))!.name).toBe('Home')
      expect(await db.get(`SELECT title, description FROM events WHERE id = 'e3'`)).toEqual({
        title: 'Holiday',
        description: 'line1\nline2',
      })
      // a backup without NUL reports 0, from the raw object and from text
      expect((await importBackup(db, await exportJson(db))).strippedFields).toBe(0)
    })

    it('a name that is only NUL becomes empty: fine for a title, damaged for a pantry item', async () => {
      await seedRich(db)
      await seedV2(db)
      const a = await exportJson(db)
      a.tables.events![2].title = '\u0000'
      expect((await importBackup(db, a)).strippedFields).toBe(1)
      const b = await exportJson(db)
      b.tables.pantry_items![0].name = '\u0000\u0000'
      await expect(importBackup(db, b)).rejects.toThrow(/empty name/)
    })

    it('stripping can make pantry names collide, which are then merged', async () => {
      await seedRich(db)
      await seedV2(db)
      const backup = await exportJson(db)
      backup.tables.pantry_items![1].name = 'Ri\u0000ce'
      backup.tables.pantry_items![1].name_key = 'milk'
      const { counts, strippedFields } = await importBackup(db, backup)
      expect(strippedFields).toBe(1)
      expect(counts.pantry_items).toBe(1)
    })

    it.each([
      ['an id', (b: BackupFile) => void (b.tables.pantry_items![0].id = 'p\u00001'), /pantry_items\.id contains a NUL/],
      ['a foreign key', (b: BackupFile) => void (b.tables.pantry_items![0].household_id = 'h\u00001'), /household_id contains a NUL/],
      ['a date', (b: BackupFile) => void (b.tables.pantry_items![0].expires_on = '2027-01-31\u0000'), /expires_on contains a NUL/],
      ['an event time', (b: BackupFile) => void (b.tables.events![2].start_time = '2026-12-25T00:00:00\u0000'), /start_time contains a NUL/],
      ['a timestamp', (b: BackupFile) => void (b.tables.pantry_items![0].created_at = '2026-01-01\u0000'), /created_at contains a NUL/],
      ['an enum', (b: BackupFile) => void (b.tables.members![0].role = 'ad\u0000min'), /members\.role contains a NUL/],
      ['the timezone', (b: BackupFile) => void (b.tables.households![0].timezone = 'America/\u0000Denver'), /timezone contains a NUL/],
      ['a kv key', (b: BackupFile) => void (b.tables.kv![0].key = 'current\u0000_member_id'), /kv\.key contains a NUL/],
    ])('still refuses NUL in %s and changes nothing', async (_n, mutate, message) => {
      await seedRich(db)
      await seedV2(db)
      await kvSet(db, KV_KEYS.currentMemberId, 'm1')
      const backup = await exportJson(db)
      mutate(backup)
      const before = await snapshot(db)
      await expect(importBackup(db, backup)).rejects.toThrow(message)
      expect(await snapshot(db)).toEqual(before)
    })

    it('stamps the key version so the startup check does not run a second re-key', async () => {
      await seedRich(db)
      const backup = await exportJson(db)
      backup.tables.pantry_items = [pantryRow({ id: 'a', name_key: 'stale' })] as never
      await db.run(`DELETE FROM kv WHERE key = 'pantry.keyVersion'`)
      await importBackup(db, backup)
      const { INGREDIENT_KEY_VERSION } = await import('@skylite/shared')
      expect(await db.get(`SELECT value FROM kv WHERE key = 'pantry.keyVersion'`)).toEqual({
        value: String(INGREDIENT_KEY_VERSION.storage),
      })
      const { ensurePantryKeys } = await import('./pantry-keys')
      expect(await ensurePantryKeys(db)).toEqual({ rekeyed: 0, merged: 0 })
    })

    it('merges when the file carries only some pantry columns', async () => {
      await seedRich(db)
      const backup = await exportJson(db)
      backup.tables.pantry_items = [
        { id: 'a', household_id: 'h1', name: 'Eggs', name_key: 'eggs', created_at: iso(1), updated_at: iso(1) },
        { id: 'b', household_id: 'h1', name: 'Egg', name_key: 'egg', created_at: iso(2), updated_at: iso(2) },
      ] as never
      await importBackup(db, backup)
      expect(await db.all('SELECT id, name_key FROM pantry_items')).toEqual([{ id: 'a', name_key: 'egg' }])
    })

    it('the collision changes are logged: an I per surviving row', async () => {
      await seedRich(db)
      const backup = await exportJson(db)
      backup.tables.pantry_items = [pantryRow({ id: 'a' }), pantryRow({ id: 'b', name: 'RICE' })] as never
      await importBackup(db, backup)
      const ops = await db.all<{ op: string; row_id: string }>(
        `SELECT op, row_id FROM change_log WHERE table_name = 'pantry_items' AND op = 'I' ORDER BY seq`
      )
      expect(ops.map((o) => o.row_id)).toEqual(['a'])
    })
  })

  it.each([
    ['a name with no letters or digits', (b: BackupFile) => void (b.tables.pantry_items![1].name = '!!!'), /empty name/],
    ['an impossible expiry date', (b: BackupFile) => void (b.tables.pantry_items![0].expires_on = '2027-02-29'), /invalid expiry date/],
  ])('rejects %s and changes nothing', async (_name, mutate, message) => {
    await seedRich(db)
    await seedV2(db)
    const backup = await exportJson(db)
    mutate(backup)
    const before = await snapshot(db)
    await expect(importBackup(db, backup)).rejects.toThrow(message)
    expect(await snapshot(db)).toEqual(before)
  })

  it('rejects a pantry expires_on that is not YYYY-MM-DD and changes nothing', async () => {
    await seedRich(db)
    await seedV2(db)
    const backup = await exportJson(db)
    backup.tables.pantry_items![0].expires_on = '31/01/2027'
    const before = await snapshot(db)
    await expect(importBackup(db, backup)).rejects.toThrow(/invalid expiry date/)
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

describe('schema v3 backups (lists.list_type)', () => {
  /** Lists of every type on top of seedRich (whose l1 Groceries is a shopping list). */
  async function seedTypes(d: Driver, prefix = ''): Promise<void> {
    await d.run(`INSERT INTO lists (id, household_id, name, list_type, sort_order) VALUES (?, ?, 'Chores', 'todo', 1), (?, ?, 'Gift ideas', 'other', 2)`, [
      `${prefix}l2`,
      `${prefix}h1`,
      `${prefix}l3`,
      `${prefix}h1`,
    ])
    await d.run(`INSERT INTO list_items (id, list_id, text) VALUES (?, ?, 'Vacuum')`, [`${prefix}li3`, `${prefix}l2`])
  }

  /** A real v2 backup: written by a database at the shipped v2 schema (no lists.list_type). */
  async function v2Backup(): Promise<{ backup: Record<string, unknown>; rows: Record<string, Record<string, unknown>[]> }> {
    const v2 = openNodeDriver()
    try {
      await buildShippedV2(v2)
      await seedRich(v2)
      await v2.run(`INSERT INTO lists (id, household_id, name, sort_order) VALUES ('l2', 'h1', 'Chores', 1)`)
      await v2.run(`INSERT INTO pantry_items (id, household_id, name, name_key) VALUES ('p1', 'h1', 'Rice', 'rice')`)
      const tables: Record<string, Record<string, unknown>[]> = {}
      for (const t of BACKUP_TABLES) if (!isAfterV3(t)) tables[t] = await v2.all(`SELECT * FROM "${t}" ORDER BY rowid`)
      tables.kv = await v2.all(`SELECT key, value FROM kv WHERE key = 'current_member_id'`)
      expect(tables.lists).toHaveLength(2)
      for (const l of tables.lists) expect(l).not.toHaveProperty('list_type')
      const backup = { format: BACKUP_FORMAT, schemaVersion: 2, appVersion: '1.1.0', exportedAt: '2026-12-01T00:00:00.000Z', tables }
      return { backup, rows: tables }
    } finally {
      v2.close()
    }
  }

  it('exports every list type at the current schemaVersion; BACKUP_UPGRADES[3] is the identity', async () => {
    await seedRich(db)
    await seedTypes(db)
    const backup = await exportJson(db)
    expect(backup.schemaVersion).toBe(SCHEMA_VERSION)
    expect(backup.tables.lists!.map((l) => [l.id, l.list_type])).toEqual([
      ['l1', 'shopping'],
      ['l2', 'todo'],
      ['l3', 'other'],
    ])
    const t = { lists: [] }
    expect(BACKUP_UPGRADES[3](t)).toBe(t)
  })

  it('round-trips list types exactly', async () => {
    await seedRich(db)
    await seedTypes(db)
    const before = await snapshot(db)
    const text = JSON.stringify(await exportJson(db))
    const other = openNodeDriver()
    try {
      await runMigrations(other)
      await seedRich(other, 'x-')
      await seedTypes(other, 'x-')
      const { counts } = await importBackup(other, text)
      expect(counts).toMatchObject({ lists: 3, list_items: 3 })
      expect(await snapshot(other)).toEqual(before)
    } finally {
      other.close()
    }
  })

  it('restores a v2 backup into a v3 database: every list a shopping list, everything else as written', async () => {
    const { backup, rows } = await v2Backup()
    await seedRich(db, 'x-')
    await seedTypes(db, 'x-')
    const { counts } = await importBackup(db, JSON.stringify(backup))
    expect(counts).toMatchObject({ households: 1, lists: 2, list_items: 2, pantry_items: 1 })
    for (const t of BACKUP_TABLES) {
      if (isAfterV3(t)) continue // back-filled from a v2 backup; see the v4 tests
      const restored = await db.all<Record<string, unknown>>(`SELECT * FROM "${t}" ORDER BY rowid`)
      const expected =
        t === 'lists'
          ? rows[t].map((r) => ({ ...r, list_type: 'shopping' }))
          : t === 'recipes'
            ? rows[t].map((r) => ({ ...r, source_url: null })) // v6
            : t === 'task_completions'
              ? rows[t].map((r) => ({ ...r, completed_by: null })) // v7
              : rows[t]
      expect(restored, t).toEqual(expected)
    }
    expect(await db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it.each([
    ['an unknown type', 'grocery'],
    ['a type in the wrong case', 'Shopping'],
    ['an empty type', ''],
    ['a NULL type', null],
  ])('rejects a list with %s and changes nothing', async (_label, value) => {
    await seedRich(db)
    await seedTypes(db)
    const backup = await exportJson(db)
    backup.tables.lists![1].list_type = value
    const before = await snapshot(db)
    await expect(validateBackup(db, backup)).rejects.toThrow('This backup is damaged: a list has an unknown type.')
    await expect(importBackup(db, backup)).rejects.toBeInstanceOf(BackupError)
    expect(await snapshot(db)).toEqual(before)
  })

  it('rejects a list_type that is not text', async () => {
    await seedRich(db)
    const backup = await exportJson(db)
    ;(backup.tables.lists![0] as Record<string, unknown>).list_type = 1
    await expect(validateBackup(db, backup)).rejects.toThrow(/lists\.list_type must be text/)
  })
})

describe('reward pictures (issue #72)', () => {
  const rewardPictures = async (d: Driver) =>
    (await d.all<{ id: string; image_url: string | null }>('SELECT id, image_url FROM rewards ORDER BY id')).map((r) => r.image_url)

  async function seedPictures(d: Driver) {
    await d.run(`INSERT INTO households (id, name) VALUES ('h1', 'Home')`)
    await d.run(
      `INSERT INTO rewards (id, household_id, title, star_cost, image_url) VALUES ('r1', 'h1', 'A', 1, 'icon:pizza'), ('r2', 'h1', 'B', 1, 'file:abc.jpg'), ('r3', 'h1', 'C', 1, NULL)`
    )
  }

  it('a backup carries only the icon or file reference, never file content or a path', async () => {
    await seedPictures(db)
    const out = await exportJson(db)
    expect((out.tables.rewards ?? []).map((r) => r.image_url)).toEqual(['icon:pizza', 'file:abc.jpg', null])
    expect(JSON.stringify(out)).not.toMatch(/file:\/\/|base64|\/Documents\//i)
  })

  it('restores references to files that do not exist on this device unchanged', async () => {
    await seedPictures(db)
    const backup = await exportJson(db)
    const other = openNodeDriver()
    await runMigrations(other)
    await importBackup(other, backup)
    expect(await rewardPictures(other)).toEqual(['icon:pizza', 'file:abc.jpg', null])
    other.close()
  })
})

describe('schema v4 backups (event_members, task_members)', () => {
  const joinPairs = async (d: Driver) => ({
    events: await d.all(`SELECT event_id AS p, member_id AS m FROM event_members ORDER BY p, m`),
    tasks: await d.all(`SELECT task_id AS p, member_id AS m FROM task_members ORDER BY p, m`),
  })

  /** seedRich's single assignments, as join pairs (e1, its override e2 and t1 all belong to m2). */
  const legacyPairs = (prefix = '') => ({
    events: [
      { p: `${prefix}e1`, m: `${prefix}m2` },
      { p: `${prefix}e2`, m: `${prefix}m2` },
    ],
    tasks: [{ p: `${prefix}t1`, m: `${prefix}m2` }],
  })

  /** Several members per event and task, on top of seedRich, written the way the repos write them. */
  async function seedMulti(d: Driver, prefix = ''): Promise<void> {
    const id = (s: string) => `${prefix}${s}`
    // seedRich already joined the single assignments (e1, e2 and t1 to m2).
    await d.run(
      `INSERT INTO event_members (id, event_id, member_id) VALUES (?, ?, ?), (?, ?, ?), (?, ?, ?)`,
      [id('em-2'), id('e1'), id('m1'), id('em-3'), id('e3'), id('m1'), id('em-4'), id('e3'), id('m3')]
    )
    await d.run(`UPDATE events SET member_id = ? WHERE id = ?`, [id('m1'), id('e3')])
    await d.run(`INSERT INTO task_members (id, task_id, member_id) VALUES (?, ?, ?)`, [id('tm-2'), id('t1'), id('m1')])
  }

  /** A backup written by a database at a shipped older schema. */
  async function oldBackup(version: 1 | 3): Promise<Record<string, unknown>> {
    const old = openNodeDriver()
    try {
      await (version === 1 ? buildShippedV1 : buildShippedV3)(old)
      await seedRich(old)
      const tables: Record<string, unknown[]> = {}
      for (const t of BACKUP_TABLES) {
        if (isAfterV3(t) || (version === 1 && t === 'pantry_items')) continue
        tables[t] = await old.all(`SELECT * FROM "${t}" ORDER BY rowid`)
      }
      tables.kv = await old.all(`SELECT key, value FROM kv WHERE key = 'current_member_id'`)
      return { format: BACKUP_FORMAT, schemaVersion: version, appVersion: '1.0.0', exportedAt: '2026-12-01T00:00:00.000Z', tables }
    } finally {
      old.close()
    }
  }

  it('exports at schemaVersion 4 with both join tables', async () => {
    await seedRich(db)
    await seedMulti(db)
    const backup = await exportJson(db)
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(4)
    expect(backup.schemaVersion).toBe(SCHEMA_VERSION)
    expect(backup.tables.event_members).toHaveLength(5)
    expect(backup.tables.task_members).toHaveLength(2)
    expect(Object.keys(backup.tables.event_members![0]).sort()).toEqual(['created_at', 'event_id', 'id', 'member_id', 'updated_at'])
  })

  it('round-trips several members per event and task exactly, into a database with other data', async () => {
    await seedRich(db)
    await seedMulti(db)
    const before = await snapshot(db)
    const text = JSON.stringify(await exportJson(db))
    const other = openNodeDriver()
    try {
      await runMigrations(other)
      await seedRich(other, 'x-')
      await seedMulti(other, 'x-')
      const { counts } = await importBackup(other, text)
      expect(counts).toMatchObject({ event_members: 5, task_members: 2, events: 3, tasks: 2 })
      expect(await snapshot(other)).toEqual(before)
      expect(await other.all('PRAGMA foreign_key_check')).toEqual([])
      // The cascade is live after the restore.
      await other.run(`DELETE FROM events WHERE id = 'e3'`)
      expect(await other.get(`SELECT count(*) AS n FROM event_members WHERE event_id = 'e3'`)).toEqual({ n: 0 })
    } finally {
      other.close()
    }
  })

  it.each([1, 3] as const)('restores a v%i backup with every single assignment back-filled into the join tables', async (v) => {
    const backup = await oldBackup(v)
    await seedRich(db, 'x-')
    await seedMulti(db, 'x-')
    const { counts } = await importBackup(db, JSON.stringify(backup))
    expect(counts).toMatchObject({ event_members: 2, task_members: 1 })
    expect(await joinPairs(db)).toEqual(legacyPairs())
    // The legacy columns are restored exactly as written.
    expect(await db.all(`SELECT id, member_id FROM events ORDER BY id`)).toEqual([
      { id: 'e1', member_id: 'm2' },
      { id: 'e2', member_id: 'm2' },
      { id: 'e3', member_id: null },
    ])
    for (const r of await db.all<{ id: string }>('SELECT id FROM event_members UNION ALL SELECT id FROM task_members')) {
      expect(r.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    }
    expect(await db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it('BACKUP_UPGRADES[4] adds one row per assignment, keeps rows already there and leaves malformed input to validation', () => {
    const up = BACKUP_UPGRADES[4]
    const out = up({
      events: [
        { id: 'e1', member_id: 'm1', created_at: '2026-01-01T00:00:00.000Z' },
        { id: 'e2', member_id: null },
        { id: 'e3', member_id: 'm2' },
        'junk',
      ],
      tasks: [{ id: 't1', assigned_member_id: 'm1' }],
      event_members: [{ id: 'keep', event_id: 'e3', member_id: 'm2' }],
    }) as Record<string, Record<string, unknown>[]>
    expect(out.event_members).toEqual([
      { id: 'keep', event_id: 'e3', member_id: 'm2' },
      { id: expect.any(String), event_id: 'e1', member_id: 'm1', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' },
    ])
    expect(out.task_members).toEqual([{ id: expect.any(String), task_id: 't1', member_id: 'm1' }])
    // Not arrays: passed through untouched for validateBackup to reject.
    expect(up({ events: 'nope', event_members: 'bad' }).event_members).toBe('bad')
    expect(up({}).event_members).toEqual([])
  })

  it('drops a repeated pair in a backup instead of failing the restore', async () => {
    await seedRich(db)
    await seedMulti(db)
    const backup = await exportJson(db)
    const dup = { ...backup.tables.event_members![0], id: 'dup' }
    backup.tables.event_members = [...backup.tables.event_members!, dup]
    const other = openNodeDriver()
    try {
      await runMigrations(other)
      const { counts } = await importBackup(other, JSON.stringify(backup))
      expect(counts.event_members).toBe(5)
      expect(await other.get(`SELECT count(*) AS n FROM event_members WHERE id = 'dup'`)).toEqual({ n: 0 })
    } finally {
      other.close()
    }
  })

  /** A current backup of seedRich, written by another database. */
  async function currentBackup() {
    const src = openNodeDriver()
    try {
      await runMigrations(src)
      await seedRich(src)
      return await exportJson(src)
    } finally {
      src.close()
    }
  }

  it('rejects a member row that points at a missing event, and changes nothing', async () => {
    const backup = await currentBackup()
    backup.tables.event_members = [{ id: 'j1', event_id: 'gone', member_id: 'm1', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' }]
    await seedRich(db, 'x-')
    await seedMulti(db, 'x-')
    const before = await snapshot(db)
    await expect(importBackup(db, JSON.stringify(backup))).rejects.toThrow(/broken reference.*event_members/)
    expect(await snapshot(db)).toEqual(before)
  })

  it('rejects an unknown column in a join table', async () => {
    await seedRich(db)
    const backup = await exportJson(db)
    backup.tables.task_members = [{ id: 'j1', task_id: 't1', member_id: 'm1', role: 'helper' }]
    await expect(validateBackup(db, JSON.stringify(backup))).rejects.toThrow(/unknown column "role" in task_members/)
  })

  it('restores a v4 backup whose legacy column moved without its join rows reconciled (that member first, nobody dropped)', async () => {
    const src = openNodeDriver()
    let backup: Awaited<ReturnType<typeof exportJson>>
    try {
      await runMigrations(src)
      await seedRich(src)
      await seedMulti(src)
      // An app build from before v4 reassigned e3 (join: m1, m3) to m2.
      await src.run(`UPDATE events SET member_id = 'm2' WHERE id = 'e3'`)
      backup = await exportJson(src)
    } finally {
      src.close()
    }
    await importBackup(db, JSON.stringify(backup))
    expect(await db.all(`SELECT member_id AS m FROM event_members WHERE event_id = 'e3' ORDER BY m`)).toEqual([
      { m: 'm1' },
      { m: 'm2' },
      { m: 'm3' },
    ])
    expect(await db.get(`SELECT member_id FROM events WHERE id = 'e3'`)).toEqual({ member_id: 'm2' })
  })

  it('join rows do not count toward the total row limit', async () => {
    const backup = await currentBackup()
    // Fill events to the per-table limit and tasks up to exactly the total limit.
    const ev = backup.tables.events![2]
    const tk = backup.tables.tasks![1]
    backup.tables.events = [
      ...backup.tables.events!,
      ...Array.from({ length: MAX_ROWS_PER_TABLE - backup.tables.events!.length }, (_, i) => ({ ...ev, id: `ev${i}` })),
    ]
    const used = Object.entries(backup.tables).reduce((n, [t, rows]) => n + (t === 'tasks' ? 0 : (rows?.length ?? 0)), 0)
    const joins = (backup.tables.event_members?.length ?? 0) + (backup.tables.task_members?.length ?? 0)
    const taskCount = MAX_TOTAL_ROWS - (used - joins)
    expect(taskCount).toBeLessThanOrEqual(MAX_ROWS_PER_TABLE)
    backup.tables.tasks = [
      ...backup.tables.tasks!,
      ...Array.from({ length: taskCount - backup.tables.tasks!.length }, (_, i) => ({ ...tk, id: `tk${i}` })),
    ]
    backup.tables.event_members = [
      ...(backup.tables.event_members ?? []),
      ...Array.from({ length: 500 }, (_, i) => ({
        id: `j${i}`,
        event_id: `ev${i}`,
        member_id: 'm1',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      })),
    ]
    const { counts } = await validateBackup(db, backup)
    expect(counts.event_members).toBe(500 + 2)
    // One more non-join row is over the limit.
    backup.tables.tasks.push({ ...tk, id: 'one-too-many' })
    await expect(validateBackup(db, backup)).rejects.toThrow('This backup has too many rows.')
  }, 60_000)

  it.each(['event_members', 'events'] as const)('a repeated %s id is a BackupError, not a raw UNIQUE error', async (table) => {
    const src = openNodeDriver()
    let backup: Awaited<ReturnType<typeof exportJson>>
    try {
      await runMigrations(src)
      await seedRich(src)
      await seedMulti(src)
      backup = await exportJson(src)
    } finally {
      src.close()
    }
    const rows = backup.tables[table]!
    rows.push({ ...rows[1], id: rows[0].id })
    const err = await validateBackup(db, JSON.stringify(backup)).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(BackupError)
    expect((err as Error).message).toMatch(new RegExp(`two ${table} rows have the same id`))
  })

  it('a backup from a newer app (schemaVersion + 1) fails cleanly with an update message and changes nothing', async () => {
    const backup = { ...(await currentBackup()), schemaVersion: SCHEMA_VERSION + 1 }
    await seedRich(db, 'x-')
    const before = await snapshot(db)
    const err = await importBackup(db, JSON.stringify(backup)).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(BackupError)
    expect((err as Error).message).toContain(
      `newer version of OpenSlate (data version ${SCHEMA_VERSION + 1}; this app supports up to ${SCHEMA_VERSION}). Update the app`
    )
    expect(await snapshot(db)).toEqual(before)
  })
})

describe('schema v5 backups (albums, media)', () => {
  /** Albums and items on top of seedRich: a cover (albums and media reference each other), an item in no album, a video, NULL columns. */
  async function seedPhotos(d: Driver, prefix = ''): Promise<void> {
    const id = (s: string) => `${prefix}${s}`
    await d.run(`INSERT INTO albums (id, household_id, title, is_screensaver, sort_order) VALUES (?, ?, 'Summer "26" é', 1, 0), (?, ?, 'Empty', 0, 1)`, [
      id('a1'),
      id('h1'),
      id('a2'),
      id('h1'),
    ])
    await d.run(
      `INSERT INTO media (id, household_id, album_id, type, file_name, width, height, duration_seconds, taken_at, caption, sort_order) VALUES
        (?, ?, ?, 'photo', ?, 4032, 3024, NULL, '2026-07-04T16:00:00.000Z', 'Fireworks\nover the lake', 0),
        (?, ?, ?, 'video', ?, 1920, 1080, 12, NULL, NULL, 1),
        (?, ?, NULL, 'photo', ?, NULL, NULL, NULL, NULL, NULL, 0)`,
      [id('x1'), id('h1'), id('a1'), `${prefix}x1.jpg`, id('x2'), id('h1'), id('a1'), `${prefix}x2.mov`, id('x3'), id('h1'), `${prefix}x3.heic`]
    )
    await d.run(`UPDATE albums SET cover_media_id = ? WHERE id = ?`, [id('x2'), id('a1')])
  }

  /** A current backup of seedRich plus seedPhotos, written by another database. */
  async function photoBackup(): Promise<BackupFile> {
    const src = openNodeDriver()
    try {
      await runMigrations(src)
      await seedRich(src)
      await seedPhotos(src)
      return await exportJson(src)
    } finally {
      src.close()
    }
  }

  /** A backup written by a database at a shipped older schema (no albums or media). */
  async function oldBackup(version: 1 | 2 | 3 | 4): Promise<Record<string, unknown>> {
    const build = { 1: buildShippedV1, 2: buildShippedV2, 3: buildShippedV3, 4: buildShippedV4 }[version]
    const old = openNodeDriver()
    try {
      await build(old)
      await seedRich(old)
      const tables: Record<string, unknown[]> = {}
      for (const t of BACKUP_TABLES) {
        if (isV5Table(t) || (version < 4 && isV4JoinTable(t)) || (version === 1 && t === 'pantry_items')) continue
        tables[t] = await old.all(`SELECT * FROM "${t}" ORDER BY rowid`)
      }
      tables.kv = await old.all(`SELECT key, value FROM kv WHERE key = 'current_member_id'`)
      return { format: BACKUP_FORMAT, schemaVersion: version, appVersion: '1.0.0', exportedAt: '2026-12-01T00:00:00.000Z', tables }
    } finally {
      old.close()
    }
  }

  const photoRows = async (d: Driver) => ({
    albums: await d.all(`SELECT * FROM albums ORDER BY id`),
    media: await d.all(`SELECT * FROM media ORDER BY id`),
  })

  it('exports at the current schemaVersion (5 or later) with albums and media; a media row carries a file name only, never the file or a path', async () => {
    const backup = await photoBackup()
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(5)
    expect(backup.schemaVersion).toBe(SCHEMA_VERSION)
    expect(backup.tables.albums).toHaveLength(2)
    expect(backup.tables.media).toHaveLength(3)
    expect(backup.tables.media!.map((m) => m.file_name)).toEqual(['x1.jpg', 'x2.mov', 'x3.heic'])
    const text = JSON.stringify(backup)
    expect(text).not.toMatch(/file:\/\/|base64|\/Documents\/|photos\//i)
  })

  it('round-trips albums, covers and items exactly, into a database with other photos', async () => {
    const src = openNodeDriver()
    let before: Record<string, unknown[]>
    let backup: BackupFile
    try {
      await runMigrations(src)
      await seedRich(src)
      await seedPhotos(src)
      before = await snapshot(src)
      backup = await exportJson(src)
    } finally {
      src.close()
    }
    await seedRich(db, 'x-')
    await seedPhotos(db, 'x-')
    const { counts } = await importBackup(db, JSON.stringify(backup))
    expect(counts).toMatchObject({ albums: 2, media: 3 })
    expect(await snapshot(db)).toEqual(before)
    expect(await db.all('PRAGMA foreign_key_check')).toEqual([])
    // The other device's rows are gone (their files go with the orphan sweep).
    expect(await db.get(`SELECT count(*) AS n FROM media WHERE id LIKE 'x-%'`)).toEqual({ n: 0 })
    // The cover and the album link are live after the restore.
    await db.run(`DELETE FROM media WHERE id = 'x2'`)
    expect(await db.get(`SELECT cover_media_id FROM albums WHERE id = 'a1'`)).toEqual({ cover_media_id: null })
  })

  it('restores rows whose files are not on this device unchanged (files are never in a backup)', async () => {
    const backup = await photoBackup()
    await importBackup(db, backup)
    expect((await db.all<{ file_name: string }>('SELECT file_name FROM media ORDER BY id')).map((r) => r.file_name)).toEqual([
      'x1.jpg',
      'x2.mov',
      'x3.heic',
    ])
  })

  it('BACKUP_UPGRADES[5] is the identity', () => {
    const t = { households: [], media: 'left for validation' }
    expect(BACKUP_UPGRADES[5](t)).toBe(t)
  })

  it.each([1, 2, 3, 4] as const)('restores a v%i backup with no albums or media, replacing the photos on this device', async (v) => {
    const backup = await oldBackup(v)
    await seedRich(db, 'x-')
    await seedPhotos(db, 'x-')
    const { counts } = await importBackup(db, JSON.stringify(backup))
    expect(counts).toMatchObject({ households: 1, events: 3, albums: 0, media: 0 })
    expect(await photoRows(db)).toEqual({ albums: [], media: [] })
    expect(await db.all(`SELECT id FROM events ORDER BY id`)).toEqual([{ id: 'e1' }, { id: 'e2' }, { id: 'e3' }])
    expect(await db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  describe('bad photo rows fail the restore and change nothing', () => {
    async function expectRefused(mutate: (b: BackupFile) => void, message: RegExp) {
      const backup = await photoBackup()
      mutate(backup)
      await seedRich(db, 'x-')
      await seedPhotos(db, 'x-')
      const before = await snapshot(db)
      const err = await importBackup(db, JSON.stringify(backup)).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(BackupError)
      expect((err as Error).message).toMatch(message)
      expect(await snapshot(db)).toEqual(before)
    }

    it.each(['../x.jpg', 'a/x.jpg', '/etc/x.jpg', 'x.exe', '..', 'x\\y.jpg', ''])('file name %j', (name) =>
      expectRefused((b) => {
        b.tables.media![0].file_name = name
      }, /invalid file name/))

    it('a photo whose file is a video', () =>
      expectRefused((b) => {
        b.tables.media![0].file_name = 'x1.mov'
      }, /invalid file name/))

    it('a video whose file is a photo', () =>
      expectRefused((b) => {
        b.tables.media![1].file_name = 'x2.jpg'
      }, /invalid file name/))

    it('a video file in rows without a type column (they restore as photos)', () =>
      expectRefused((b) => {
        b.tables.media = b.tables.media!.map(({ type: _t, duration_seconds: _d, ...m }) => m)
      }, /invalid file name/))

    it('a NUL in a file name (only free text is stripped)', () =>
      expectRefused((b) => {
        b.tables.media![0].file_name = 'x1\u0000.jpg'
      }, /NUL/))

    it('a date that is not ISO-8601 UTC', () =>
      expectRefused((b) => {
        b.tables.media![0].taken_at = '2026-07-04'
      }, /invalid date/))

    it('two rows naming the same file in different case (one file on a case-insensitive file system)', () =>
      expectRefused((b) => {
        b.tables.media![2].file_name = 'X1.JPG'
      }, /two photos name the same file/))

    it('two rows naming the same file', () =>
      expectRefused((b) => {
        b.tables.media![1].file_name = 'x1.jpg'
        b.tables.media![1].type = 'photo'
        b.tables.media![1].duration_seconds = null
      }, /two photos name the same file/))

    it('an item in an album that is not in the backup', () =>
      expectRefused((b) => {
        b.tables.media![2].album_id = 'gone'
      }, /broken reference.*media/))

    it('a cover that is not in the backup', () =>
      expectRefused((b) => {
        b.tables.albums![1].cover_media_id = 'gone'
      }, /broken reference.*albums/))

    it('an unknown column', () =>
      expectRefused((b) => {
        b.tables.media = b.tables.media!.map((m) => ({ ...m, path: '/x' }))
      }, /unknown column "path" in media/))

    it('a caption longer than 500 characters', () =>
      expectRefused((b) => {
        b.tables.media![0].caption = 'c'.repeat(501)
      }, /caption is longer than 500 characters/))

    it('a CHECK violation (a photo with a duration)', async () => {
      const backup = await photoBackup()
      backup.tables.media![0].duration_seconds = 3
      await seedRich(db, 'x-')
      const before = await snapshot(db)
      await expect(importBackup(db, JSON.stringify(backup))).rejects.toThrow(/CHECK/)
      expect(await snapshot(db)).toEqual(before)
    })
  })

  it('strips a NUL from a caption or an album title and still restores', async () => {
    const backup = await photoBackup()
    backup.tables.media![0].caption = 'Fire\u0000works'
    backup.tables.albums![0].title = 'Sum\u0000mer'
    const { strippedFields } = await importBackup(db, JSON.stringify(backup))
    expect(strippedFields).toBe(2)
    expect(await db.get(`SELECT caption FROM media WHERE id = 'x1'`)).toEqual({ caption: 'Fireworks' })
    expect(await db.get(`SELECT title FROM albums WHERE id = 'a1'`)).toEqual({ title: 'Summer' })
  })

  it(`media has its own row limit (${MAX_MEDIA_ROWS}) and does not count toward the total`, async () => {
    const backup = await photoBackup()
    const m = backup.tables.media![2]
    const fill = (n: number) => Array.from({ length: n }, (_, i) => ({ ...m, id: `bulk${i}`, file_name: `bulk${i}.jpg` }))
    backup.tables.media = fill(MAX_MEDIA_ROWS)
    // Fill the other tables up to exactly the total limit.
    const tk = backup.tables.tasks![1]
    const used = Object.entries(backup.tables).reduce(
      (n, [t, rows]) => n + (t === 'tasks' || t === 'media' || isV4JoinTable(t) ? 0 : (rows?.length ?? 0)),
      0
    )
    const taskCount = Math.min(MAX_ROWS_PER_TABLE, MAX_TOTAL_ROWS - used)
    backup.tables.tasks = [...backup.tables.tasks!, ...Array.from({ length: taskCount - 2 }, (_, i) => ({ ...tk, id: `tk${i}` }))]
    const { counts } = await validateBackup(db, backup)
    expect(counts.media).toBe(MAX_MEDIA_ROWS)
    backup.tables.media = fill(MAX_MEDIA_ROWS + 1)
    await expect(validateBackup(db, backup)).rejects.toThrow('This backup has too many media rows.')
  }, 60_000)

  it('eraseAll empties albums and media (the photos folder is deleted by the file sweep)', async () => {
    await seedRich(db)
    await seedPhotos(db)
    const sweep = vi.fn()
    await eraseAll(db, { sweepCaches: sweep })
    expect(await photoRows(db)).toEqual({ albums: [], media: [] })
    expect(sweep).toHaveBeenCalledOnce()
    expect(await count(db, 'change_log')).toBe(0)
  })

  it('a backup with photos from a newer app fails cleanly and leaves the photos here as they were', async () => {
    const backup = { ...(await photoBackup()), schemaVersion: SCHEMA_VERSION + 1 }
    await seedRich(db, 'x-')
    await seedPhotos(db, 'x-')
    const before = await snapshot(db)
    const err = await importBackup(db, JSON.stringify(backup)).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(BackupError)
    expect((err as Error).message).toContain(
      `newer version of OpenSlate (data version ${SCHEMA_VERSION + 1}; this app supports up to ${SCHEMA_VERSION})`
    )
    expect(await snapshot(db)).toEqual(before)
  })
})

describe('utf8Length', () => {
  it('counts the UTF-8 bytes of the backup file', async () => {
    const { utf8Length } = await import('./backup')
    for (const t of ['', 'abc', 'é', '€', '😀', 'a\u0000b', 'Zoë 😀 €5', '\ud800', 'x\udc00y']) {
      expect(utf8Length(t), JSON.stringify(t)).toBe(Buffer.byteLength(t, 'utf8'))
    }
  })
})

describe('dangling references at export (foreign keys once off)', () => {
  /** seedRich plus photos, then references to rows that do not exist, written with foreign keys off. */
  async function damaged(d: Driver, { required }: { required: boolean }) {
    await seedRich(d)
    await d.run(`INSERT INTO albums (id, household_id, title) VALUES ('a1', 'h1', 'A')`)
    await d.run(`INSERT INTO media (id, household_id, album_id, file_name) VALUES ('x1', 'h1', 'a1', 'x1.jpg')`)
    await d.exec('PRAGMA foreign_keys = OFF')
    await d.run(`UPDATE task_completions SET task_id = 'gone-task' WHERE id = 'c1'`)
    await d.run(`UPDATE events SET recurrence_parent_id = 'gone-series' WHERE id = 'e2'`)
    await d.run(`UPDATE albums SET cover_media_id = 'gone-photo' WHERE id = 'a1'`)
    await d.run(`UPDATE media SET album_id = 'gone-album' WHERE id = 'x1'`)
    if (required) await d.run(`UPDATE list_items SET list_id = 'gone-list' WHERE id = 'li1'`)
    await d.exec('PRAGMA foreign_keys = ON')
    expect((await d.all('PRAGMA foreign_key_check')).length).toBe(required ? 5 : 4)
  }

  it('clears nullable ones in the backup only, reports the count, and the backup restores', async () => {
    const { exportBackup, assertRestorable } = await import('./backup')
    await damaged(db, { required: false })
    const before = await snapshot(db)
    const exported = await exportBackup(db)
    expect(exported.nulledReferences).toBe(4)
    expect(exported.brokenReferences).toEqual([])
    const t = exported.backup.tables
    expect(t.task_completions!.find((r) => r.id === 'c1')!.task_id).toBeNull()
    expect(t.events!.find((r) => r.id === 'e2')!.recurrence_parent_id).toBeNull()
    expect(t.albums![0].cover_media_id).toBeNull()
    expect(t.media![0].album_id).toBeNull()
    // The device's own data is not touched.
    expect(await snapshot(db)).toEqual(before)
    const text = JSON.stringify(exported.backup)
    await expect(assertRestorable(db, exported, text)).resolves.toBeUndefined()

    const other = openNodeDriver()
    try {
      await runMigrations(other)
      const { counts } = await importBackup(other, text)
      expect(counts).toMatchObject({ task_completions: 2, events: 3, albums: 1, media: 1 })
      expect(await other.all('PRAGMA foreign_key_check')).toEqual([])
    } finally {
      other.close()
    }
  })

  it('refuses at backup time a required reference to a missing row, which a restore would reject', async () => {
    const { exportBackup, assertRestorable } = await import('./backup')
    await damaged(db, { required: true })
    const exported = await exportBackup(db)
    expect(exported.brokenReferences).toEqual([
      { table: 'list_items', id: 'li1', column: 'list_id', parent: 'lists', nullable: false },
    ])
    const text = JSON.stringify(exported.backup)
    const err = await assertRestorable(db, exported, text).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(BackupError)
    expect((err as Error).message).toMatch(
      /^This backup was not made because some data on this iPad is damaged: 1 broken link\(s\), first in list_items\.list_id \(to lists\)\. Please report this/
    )
    // Proof the refusal is needed: this file would fail at restore time.
    const other = openNodeDriver()
    try {
      await runMigrations(other)
      await expect(importBackup(other, text)).rejects.toThrow(/broken reference/)
    } finally {
      other.close()
    }
  })

  it('a clean database has nothing to clear or refuse', async () => {
    const { exportBackup } = await import('./backup')
    await seedRich(db)
    const exported = await exportBackup(db)
    expect(exported).toMatchObject({ nulledReferences: 0, brokenReferences: [] })
  })
})

describe('schema v6 backups (recipes.source_url)', () => {
  const LINK = 'https://chili.example.com/vegan-chili?x=1#steps'
  const IMPORTED = `Smoky.\nServings: 6\nSource: ${LINK}`

  /** Recipes with and without a link on top of seedRich. */
  async function seedLinks(d: Driver, prefix = ''): Promise<void> {
    await d.run(`INSERT INTO recipes (id, household_id, title, description, source, source_url) VALUES (?, ?, 'Chili', 'Hot', 'imported', ?)`, [
      `${prefix}rs1`,
      `${prefix}h1`,
      LINK,
    ])
    await d.run(`INSERT INTO recipes (id, household_id, title, description, source_url) VALUES (?, ?, 'Plain', ?, NULL)`, [
      `${prefix}rs2`,
      `${prefix}h1`,
      IMPORTED,
    ])
  }

  /** A backup written by a database at a shipped older schema, with an importer-written Source line. */
  async function oldBackup(version: 1 | 2 | 3 | 4 | 5): Promise<Record<string, unknown>> {
    const build = { 1: buildShippedV1, 2: buildShippedV2, 3: buildShippedV3, 4: buildShippedV4, 5: buildShippedV5 }[version]
    const old = openNodeDriver()
    try {
      await build(old)
      await seedRich(old)
      await old.run(`INSERT INTO recipes (id, household_id, title, description, source) VALUES ('ri', 'h1', 'Chili', ?, 'imported')`, [IMPORTED])
      await old.run(`INSERT INTO recipes (id, household_id, title, description) VALUES ('rn', 'h1', 'Note', 'Source: Grandma')`)
      const tables: Record<string, unknown[]> = {}
      for (const t of BACKUP_TABLES) {
        if ((version < 5 && isV5Table(t)) || (version < 4 && isV4JoinTable(t)) || (version === 1 && t === 'pantry_items')) continue
        tables[t] = await old.all(`SELECT * FROM "${t}" ORDER BY rowid`)
      }
      tables.kv = await old.all(`SELECT key, value FROM kv WHERE key = 'current_member_id'`)
      return { format: BACKUP_FORMAT, schemaVersion: version, appVersion: '1.0.0', exportedAt: '2026-12-01T00:00:00.000Z', tables }
    } finally {
      old.close()
    }
  }

  it('exports source_url with the recipe rows at the current schemaVersion', async () => {
    await seedRich(db)
    await seedLinks(db)
    const backup = await exportJson(db)
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(6)
    expect(backup.schemaVersion).toBe(SCHEMA_VERSION)
    expect(backup.tables.recipes!.find((r) => r.id === 'rs1')!.source_url).toBe(LINK)
    expect(backup.tables.recipes!.find((r) => r.id === 'rs2')!.source_url).toBeNull()
  })

  it('round-trips links exactly, into a database with other recipes, and passes the pre-share check', async () => {
    const { exportBackup, assertRestorable } = await import('./backup')
    await seedRich(db)
    await seedLinks(db)
    // The longest link the repository accepts.
    const long = `https://example.com/${'a'.repeat(2048 - 'https://example.com/'.length)}`
    await db.run(`UPDATE recipes SET source_url = ? WHERE id = 'r1'`, [long])
    const before = await snapshot(db)
    const exported = await exportBackup(db)
    const text = JSON.stringify(exported.backup)
    await expect(assertRestorable(db, exported, text)).resolves.toBeUndefined()
    const other = openNodeDriver()
    try {
      await runMigrations(other)
      await seedRich(other, 'x-')
      await seedLinks(other, 'x-')
      await importBackup(other, text)
      expect(await snapshot(other)).toEqual(before)
      expect(await other.get(`SELECT source_url FROM recipes WHERE id = 'r1'`)).toEqual({ source_url: long })
    } finally {
      other.close()
    }
  })

  it('has an upgrade step for v6', () => {
    expect(typeof BACKUP_UPGRADES[6]).toBe('function')
    // Idempotent and shape-tolerant: rows that already have the column, odd rows and a missing table pass through.
    const tables = { recipes: [{ id: 'a', description: IMPORTED, source_url: null }, 'junk', null] }
    expect(BACKUP_UPGRADES[6](tables)).toEqual(tables)
    expect(BACKUP_UPGRADES[6]({})).toEqual({})
    // Every row without the column gets it, so all rows keep one shape.
    // C1 control characters are not back-filled (the same frozen rule as the migration).
    expect(BACKUP_UPGRADES[6]({ recipes: [{ id: 'e', description: 'Source: https://a.example.com/\u0085' }, { id: 'f', description: 'Source: https://a.example.com/\u009f' }] })).toEqual({
      recipes: [
        { id: 'e', description: 'Source: https://a.example.com/\u0085', source_url: null },
        { id: 'f', description: 'Source: https://a.example.com/\u009f', source_url: null },
      ],
    })
    expect(BACKUP_UPGRADES[6]({ recipes: [{ id: 'b', description: IMPORTED }, { id: 'c', description: 'x' }, { id: 'd' }] })).toEqual({
      recipes: [
        { id: 'b', description: IMPORTED, source_url: LINK },
        { id: 'c', description: 'x', source_url: null },
        { id: 'd', source_url: null },
      ],
    })
  })

  for (const version of [1, 2, 3, 4, 5] as const) {
    it(`restores a shipped v${version} backup: the importer's Source line fills source_url, descriptions unchanged`, async () => {
      const backup = await oldBackup(version)
      await seedRich(db, 'x-')
      await seedLinks(db, 'x-')
      const { counts } = await importBackup(db, JSON.stringify(backup))
      expect(counts.households).toBe(1)
      expect(await db.all(`SELECT id, description, source_url FROM recipes WHERE id IN ('ri', 'rn') ORDER BY id`)).toEqual([
        { id: 'ri', description: IMPORTED, source_url: LINK },
        { id: 'rn', description: 'Source: Grandma', source_url: null },
      ])
      // Every other recipe from the backup restores with no link; this device's recipes are replaced.
      expect(await db.all(`SELECT id FROM recipes WHERE source_url IS NOT NULL`)).toEqual([{ id: 'ri' }])
      expect(await count(db, 'recipes')).toBe((backup.tables as Record<string, unknown[]>).recipes.length)
      expect(await db.all('PRAGMA foreign_key_check')).toEqual([])
    })
  }

  it.each([
    ['a NUL character', `${LINK}\u0000x`, /recipes\.source_url contains a NUL character/],
    ['an ftp link', 'ftp://files.example.com/r', /a recipe has an invalid source link/],
    ['a javascript: link', 'javascript:alert(1)', /a recipe has an invalid source link/],
    ['an empty link', '', /a recipe has an invalid source link/],
    ['a link over 2048 characters', `https://example.com/${'a'.repeat(2048)}`, /a recipe source link is longer than 2048 characters/],
    ['a number', 5, /recipes\.source_url must be text/],
  ])('refuses a recipe with %s and changes nothing', async (_label, value, message) => {
    await seedRich(db)
    await seedLinks(db)
    const backup = await exportJson(db)
    ;(backup.tables.recipes!.find((r) => r.id === 'rs1') as Record<string, unknown>).source_url = value
    const before = await snapshot(db)
    await expect(validateBackup(db, backup)).rejects.toThrow(message)
    await expect(importBackup(db, JSON.stringify(backup))).rejects.toBeInstanceOf(BackupError)
    expect(await snapshot(db)).toEqual(before)
  })

  it('restores a stored link the app would no longer offer (schema rule only), so every backup made restores', async () => {
    await seedRich(db)
    // Only possible through raw SQL: the repository refuses spaces.
    await db.run(`UPDATE recipes SET source_url = 'HTTPS://a.example.com/a b' WHERE id = 'r1'`)
    const { exportBackup, assertRestorable } = await import('./backup')
    const exported = await exportBackup(db)
    const text = JSON.stringify(exported.backup)
    await expect(assertRestorable(db, exported, text)).resolves.toBeUndefined()
    const other = openNodeDriver()
    try {
      await runMigrations(other)
      await importBackup(other, text)
      expect(await other.get(`SELECT source_url FROM recipes WHERE id = 'r1'`)).toEqual({ source_url: 'HTTPS://a.example.com/a b' })
    } finally {
      other.close()
    }
  })

  it('a v6 backup with links fails cleanly on an app that only knows v5', async () => {
    await seedRich(db)
    await seedLinks(db)
    const backup = await exportJson(db)
    // An app at v5 sees schemaVersion 6 > 5: simulate with a version above this app's.
    const newer = { ...backup, schemaVersion: SCHEMA_VERSION + 1 }
    const before = await snapshot(db)
    const err = await importBackup(db, JSON.stringify(newer)).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(BackupError)
    expect((err as Error).message).toContain(`data version ${SCHEMA_VERSION + 1}; this app supports up to ${SCHEMA_VERSION}`)
    expect(await snapshot(db)).toEqual(before)
  })
})

describe('schema v7 backups (task_completions.completed_by)', () => {
  /** seedRich plus who marked each completion done: c1 by Mom (m1) for Bo, c2 by Bo himself, c3 by a removed member. */
  async function seedActors(d: Driver, prefix = ''): Promise<void> {
    const id = (s: string) => `${prefix}${s}`
    await d.run(`UPDATE task_completions SET completed_by = ? WHERE id = ?`, [id('m1'), id('c1')])
    await d.run(`UPDATE task_completions SET completed_by = ? WHERE id = ?`, [id('m2'), id('c2')])
    await d.run(`INSERT INTO task_completions (id, task_id, member_id, stars_earned, completed_by) VALUES (?, ?, ?, 1, ?)`, [
      id('c3'),
      id('t2'),
      id('m2'),
      id('m3'), // soft-deleted in seedRich
    ])
  }

  /** A backup written by a database at a shipped older schema, with completions. */
  async function oldBackup(version: 1 | 2 | 3 | 4 | 5 | 6): Promise<Record<string, unknown>> {
    const build = { 1: buildShippedV1, 2: buildShippedV2, 3: buildShippedV3, 4: buildShippedV4, 5: buildShippedV5, 6: buildShippedV6 }[version]
    const old = openNodeDriver()
    try {
      await build(old)
      await seedRich(old)
      const tables: Record<string, unknown[]> = {}
      for (const t of BACKUP_TABLES) {
        if ((version < 5 && isV5Table(t)) || (version < 4 && isV4JoinTable(t)) || (version === 1 && t === 'pantry_items')) continue
        tables[t] = await old.all(`SELECT * FROM "${t}" ORDER BY rowid`)
      }
      tables.kv = await old.all(`SELECT key, value FROM kv WHERE key = 'current_member_id'`)
      for (const r of tables.task_completions as Record<string, unknown>[]) expect(r).not.toHaveProperty('completed_by')
      return { format: BACKUP_FORMAT, schemaVersion: version, appVersion: '1.0.0', exportedAt: '2026-12-01T00:00:00.000Z', tables }
    } finally {
      old.close()
    }
  }

  it('the backup format is 7: exports completed_by with every completion row', async () => {
    await seedRich(db)
    await seedActors(db)
    const backup = await exportJson(db)
    expect(SCHEMA_VERSION).toBe(7)
    expect(backup.schemaVersion).toBe(7)
    const byId = new Map(backup.tables.task_completions!.map((r) => [r.id, r.completed_by]))
    expect(Object.fromEntries(byId)).toEqual({ c1: 'm1', c2: 'm2', c3: 'm3' })
  })

  it('round-trips completed_by exactly (a removed actor included), into a database with other data, and passes the pre-share check', async () => {
    const { exportBackup, assertRestorable } = await import('./backup')
    await seedRich(db)
    await seedActors(db)
    const before = await snapshot(db)
    const exported = await exportBackup(db)
    expect(exported).toMatchObject({ nulledReferences: 0, brokenReferences: [] })
    const text = JSON.stringify(exported.backup)
    await expect(assertRestorable(db, exported, text)).resolves.toBeUndefined()
    const other = openNodeDriver()
    try {
      await runMigrations(other)
      await seedRich(other, 'x-')
      await seedActors(other, 'x-')
      const { counts } = await importBackup(other, text)
      expect(counts.task_completions).toBe(3)
      expect(await snapshot(other)).toEqual(before)
      expect(await other.all(`SELECT id, completed_by FROM task_completions ORDER BY id`)).toEqual([
        { id: 'c1', completed_by: 'm1' },
        { id: 'c2', completed_by: 'm2' },
        { id: 'c3', completed_by: 'm3' },
      ])
      expect(await other.all('PRAGMA foreign_key_check')).toEqual([])
    } finally {
      other.close()
    }
  })

  it('BACKUP_UPGRADES[7] gives every completion row the column as NULL, keeps rows that have it, and tolerates odd input', () => {
    expect(typeof BACKUP_UPGRADES[7]).toBe('function')
    expect(BACKUP_UPGRADES[7]({})).toEqual({})
    const odd = { task_completions: 'junk' }
    expect(BACKUP_UPGRADES[7](odd)).toEqual(odd)
    // A mix (a hand-edited row already has the column): all rows end with one shape.
    expect(
      BACKUP_UPGRADES[7]({ task_completions: [{ id: 'a' }, { id: 'b', completed_by: 'm1' }, 'junk', null], members: [{ id: 'm1' }] })
    ).toEqual({
      task_completions: [{ id: 'a', completed_by: null }, { id: 'b', completed_by: 'm1' }, 'junk', null],
      members: [{ id: 'm1' }],
    })
  })

  it('a v6 backup with a mix of rows with and without completed_by still restores (column uniformity)', async () => {
    const backup = await oldBackup(6)
    const rows = (backup.tables as Record<string, Record<string, unknown>[]>).task_completions
    rows[0] = { ...rows[0], completed_by: 'm1' }
    await importBackup(db, JSON.stringify(backup))
    expect(await db.all(`SELECT id, completed_by FROM task_completions ORDER BY id`)).toEqual([
      { id: 'c1', completed_by: 'm1' },
      { id: 'c2', completed_by: null },
    ])
  })

  for (const version of [6, 5, 4, 3, 2, 1] as const) {
    it(`restores a shipped v${version} backup with every completion kept and completed_by NULL`, async () => {
      const backup = await oldBackup(version)
      await seedRich(db, 'x-')
      await seedActors(db, 'x-')
      const { counts } = await importBackup(db, JSON.stringify(backup))
      expect(counts.task_completions).toBe(2)
      expect(await db.all(`SELECT id, member_id, stars_earned, completed_by FROM task_completions ORDER BY id`)).toEqual([
        { id: 'c1', member_id: 'm2', stars_earned: 3, completed_by: null },
        { id: 'c2', member_id: 'm2', stars_earned: 5, completed_by: null },
      ])
      expect(await db.all('PRAGMA foreign_key_check')).toEqual([])
    })
  }

  it('clears a completed_by that names a missing member in the backup only (foreign keys once off), and it restores', async () => {
    const { exportBackup, assertRestorable } = await import('./backup')
    await seedRich(db)
    await db.exec('PRAGMA foreign_keys = OFF')
    await db.run(`UPDATE task_completions SET completed_by = 'gone-member' WHERE id = 'c1'`)
    await db.exec('PRAGMA foreign_keys = ON')
    const exported = await exportBackup(db)
    expect(exported.nulledReferences).toBe(1)
    expect(exported.backup.tables.task_completions!.find((r) => r.id === 'c1')!.completed_by).toBeNull()
    const text = JSON.stringify(exported.backup)
    await expect(assertRestorable(db, exported, text)).resolves.toBeUndefined()
    expect(await db.get(`SELECT completed_by FROM task_completions WHERE id = 'c1'`)).toEqual({ completed_by: 'gone-member' })
  })

  it.each([
    ['a member that is not in the backup', 'nobody', /broken reference/],
    ['a number', 7, /task_completions\.completed_by must be text/],
    ['a NUL character', 'm1\u0000', /task_completions\.completed_by contains a NUL character/],
  ])('refuses a completion whose completed_by is %s and changes nothing', async (_label, value, message) => {
    await seedRich(db)
    await seedActors(db)
    const backup = await exportJson(db)
    ;(backup.tables.task_completions!.find((r) => r.id === 'c1') as Record<string, unknown>).completed_by = value
    const before = await snapshot(db)
    await expect(importBackup(db, JSON.stringify(backup))).rejects.toThrow(message)
    expect(await snapshot(db)).toEqual(before)
  })

  it('a v7 backup fails cleanly on an older app (a newer data version) and changes nothing', async () => {
    await seedRich(db)
    await seedActors(db)
    const backup = await exportJson(db)
    const newer = { ...backup, schemaVersion: SCHEMA_VERSION + 1 }
    const before = await snapshot(db)
    const err = await importBackup(db, JSON.stringify(newer)).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(BackupError)
    expect((err as Error).message).toContain(`data version ${SCHEMA_VERSION + 1}; this app supports up to ${SCHEMA_VERSION}`)
    expect(await snapshot(db)).toEqual(before)
  })
})
