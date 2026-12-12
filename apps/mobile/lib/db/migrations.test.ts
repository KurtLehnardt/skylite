import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Driver } from './driver'
import {
  CHANGE_LOG_COMPACT_THRESHOLD,
  LOCAL_TOUCHED_TABLES,
  MIGRATIONS,
  SCHEMA_VERSION,
  SYNCED_TABLES,
  compactChangeLog,
  installSyncTriggers,
  runMigrations,
  type Migration,
} from './migrations'
import type { Patch } from './repos/types'
import {
  POSTGRES_ONLY,
  TABLES,
  decodeRow,
  encodeRow,
  toJson,
  type EventRecord,
  type HouseholdRecord,
  type LocalTable,
  type MemberRecord,
} from './rows'
import { openNodeDriver } from './testing/node-driver'

// The real module pulls in react-native; Node already has crypto.getRandomValues.
vi.mock('react-native-get-random-values', () => ({}))

const { generateId } = await import('../utils')

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const ISO_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const OLD = '2000-01-01T00:00:00.000Z'

let db: ReturnType<typeof openNodeDriver>

beforeEach(async () => {
  db = openNodeDriver()
  await runMigrations(db)
})
afterEach(() => db.close())

async function seed(d: Driver) {
  await d.run(`INSERT INTO households (id, name, timezone) VALUES ('h1', 'Home', 'America/Denver')`)
  await d.run(`INSERT INTO members (id, household_id, name, role, color) VALUES ('m1', 'h1', 'Ann', 'admin', '#f00')`)
  await d.run(
    `INSERT INTO events (id, household_id, member_id, title, start_time) VALUES ('e1', 'h1', 'm1', 'Soccer', '2026-12-05T09:00:00')`
  )
}

/** The version a test-only step appended after the real migrations gets. */
const NEXT = SCHEMA_VERSION + 1

const pragma = async (name: string) =>
  Object.values((await db.get<Record<string, unknown>>(`PRAGMA ${name}`)) ?? {})[0]

describe('schema', () => {
  it('reaches user_version = 7 on a fresh database', async () => {
    expect(SCHEMA_VERSION).toBe(7)
    expect(MIGRATIONS.map((m) => m.v)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(await pragma('user_version')).toBe(7)
  })

  it('creates every table', async () => {
    const rows = await db.all<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`
    )
    const names = rows.map((r) => r.name).sort()
    expect(names).toEqual(
      [...SYNCED_TABLES, 'notification_prefs', 'kv', 'change_log'].sort()
    )
    expect(names.length).toBeGreaterThanOrEqual(14)
  })

  it('runs with foreign_keys on, synchronous NORMAL and recursive_triggers off', async () => {
    expect(await pragma('foreign_keys')).toBe(1)
    expect(await pragma('synchronous')).toBe(1) // NORMAL
    expect(await pragma('recursive_triggers')).toBe(0)
  })

  it('is a no-op when run again', async () => {
    const before = await db.get<{ n: number }>(`SELECT count(*) AS n FROM sqlite_master`)
    const deviceId = await db.get<{ value: string }>(`SELECT value FROM kv WHERE key = 'device_id'`)
    expect(await runMigrations(db)).toBe(SCHEMA_VERSION)
    expect(await db.get(`SELECT count(*) AS n FROM sqlite_master`)).toEqual(before)
    expect(await db.get(`SELECT value FROM kv WHERE key = 'device_id'`)).toEqual(deviceId)
  })

  it('seeds a v4 device_id in kv', async () => {
    const row = await db.get<{ value: string }>(`SELECT value FROM kv WHERE key = 'device_id'`)
    expect(row?.value).toMatch(UUID_V4)
  })

  it('rolls a failing step back and leaves user_version unchanged', async () => {
    const fresh = openNodeDriver()
    await runMigrations(fresh)
    const bad = [...MIGRATIONS, { v: NEXT, sql: `CREATE TABLE ok_table (x); SELECT * FROM no_such_table;` }]
    await expect(runMigrations(fresh, bad)).rejects.toThrow()
    expect(
      Object.values((await fresh.get<Record<string, unknown>>('PRAGMA user_version')) ?? {})[0]
    ).toBe(SCHEMA_VERSION)
    expect(await fresh.get(`SELECT name FROM sqlite_master WHERE name = 'ok_table'`)).toBeNull()
    fresh.close()
  })

  it('names the failing step in the error', async () => {
    const fresh = openNodeDriver()
    await runMigrations(fresh)
    const named = [...MIGRATIONS, { v: NEXT, name: 'add_widgets', sql: `SELECT * FROM no_such_table;` }]
    await expect(runMigrations(fresh, named)).rejects.toThrow(`Migration v${NEXT} (add_widgets) failed: `)
    await expect(runMigrations(fresh, [...MIGRATIONS, { v: NEXT, sql: 'SELECT * FROM nope;' }])).rejects.toThrow(
      new RegExp(`^Migration v${NEXT} failed: .*nope`)
    )
    fresh.close()
  })

  it('refuses a gap in the migration list', async () => {
    const fresh = openNodeDriver()
    await expect(runMigrations(fresh, [{ v: 2, sql: 'SELECT 1' }])).rejects.toThrow(/gap/)
    fresh.close()
  })
})

describe('constraints', () => {
  beforeEach(() => seed(db))

  it('cascades a household delete to members and events', async () => {
    await db.run(`DELETE FROM households WHERE id = 'h1'`)
    expect(await db.get(`SELECT count(*) AS n FROM members`)).toEqual({ n: 0 })
    expect(await db.get(`SELECT count(*) AS n FROM events`)).toEqual({ n: 0 })
  })

  it('sets events.member_id to null when the member is deleted', async () => {
    await db.run(`DELETE FROM members WHERE id = 'm1'`)
    expect(await db.get(`SELECT member_id FROM events WHERE id = 'e1'`)).toEqual({ member_id: null })
  })

  it('rejects a bad member role', async () => {
    await expect(
      db.run(`INSERT INTO members (id, household_id, name, role, color) VALUES ('m2', 'h1', 'X', 'owner', '#000')`)
    ).rejects.toThrow(/CHECK/)
  })

  it('rejects star_value outside 0..100', async () => {
    for (const v of [-1, 101]) {
      await expect(
        db.run(`INSERT INTO tasks (id, household_id, title, star_value) VALUES (?, 'h1', 'T', ?)`, [`t${v}`, v])
      ).rejects.toThrow(/CHECK/)
    }
    await db.run(`INSERT INTO tasks (id, household_id, title, star_value) VALUES ('t100', 'h1', 'T', 100)`)
  })

  it('keeps redemptions (and what they spent) when their reward is deleted', async () => {
    await db.run(`INSERT INTO rewards (id, household_id, title, star_cost) VALUES ('r1', 'h1', 'Toy', 5)`)
    await db.run(`INSERT INTO reward_redemptions (id, reward_id, member_id, stars_spent) VALUES ('x', 'r1', 'm1', 5)`)
    await db.run(`DELETE FROM rewards WHERE id = 'r1'`)
    expect(await db.get(`SELECT reward_id, stars_spent FROM reward_redemptions WHERE id = 'x'`)).toEqual({
      reward_id: null,
      stars_spent: 5,
    })
  })

  it('keeps completions (and what they earned) when their task is deleted', async () => {
    await db.run(`INSERT INTO tasks (id, household_id, title, star_value) VALUES ('t1', 'h1', 'Dishes', 4)`)
    await db.run(`INSERT INTO task_completions (id, task_id, member_id, stars_earned) VALUES ('c1', 't1', 'm1', 4)`)
    await db.run(`DELETE FROM tasks WHERE id = 't1'`)
    expect(await db.get(`SELECT task_id, member_id, stars_earned FROM task_completions WHERE id = 'c1'`)).toEqual({
      task_id: null,
      member_id: 'm1',
      stars_earned: 4,
    })
    // The SET NULL is logged as an update of the completion, not a delete.
    expect(await db.get(`SELECT op FROM change_log WHERE row_id = 'c1' ORDER BY seq DESC LIMIT 1`)).toEqual({ op: 'U' })
  })

  it('defaults households.timezone to UTC, never a hard-coded local zone', async () => {
    await db.run(`DELETE FROM households`)
    await db.run(`INSERT INTO households (id, name) VALUES ('h2', 'Other')`)
    expect(await db.get(`SELECT timezone FROM households`)).toEqual({ timezone: 'UTC' })
  })

  it('rejects a bad redemption status and a non-positive star_cost', async () => {
    await expect(
      db.run(`INSERT INTO rewards (id, household_id, title, star_cost) VALUES ('r0', 'h1', 'Free', 0)`)
    ).rejects.toThrow(/CHECK/)
    await db.run(`INSERT INTO rewards (id, household_id, title, star_cost) VALUES ('r1', 'h1', 'Toy', 5)`)
    await expect(
      db.run(
        `INSERT INTO reward_redemptions (id, reward_id, member_id, stars_spent, status) VALUES ('x', 'r1', 'm1', 5, 'done')`
      )
    ).rejects.toThrow(/CHECK/)
  })

  it('allows only one household', async () => {
    await expect(db.run(`INSERT INTO households (id, name) VALUES ('h2', 'Other')`)).rejects.toThrow(/UNIQUE/)
  })

  it('allows one meal per household/date/meal_type', async () => {
    const sql = `INSERT INTO meals (id, household_id, date, meal_type, title) VALUES (?, 'h1', '2026-12-05', 'dinner', 'Tacos')`
    await db.run(sql, ['meal1'])
    await expect(db.run(sql, ['meal2'])).rejects.toThrow(/UNIQUE/)
  })

  it('keeps notification_prefs to the single device row', async () => {
    await db.run(`INSERT INTO notification_prefs DEFAULT VALUES`)
    await expect(db.run(`INSERT INTO notification_prefs (id) VALUES ('other')`)).rejects.toThrow(/CHECK/)
  })
})

describe('sync readiness', () => {
  beforeEach(() => seed(db))

  it('bumps updated_at on UPDATE unless the statement set it', async () => {
    await db.run(`UPDATE events SET updated_at = ? WHERE id = 'e1'`, [OLD])
    expect(await db.get(`SELECT updated_at FROM events WHERE id = 'e1'`)).toEqual({ updated_at: OLD })

    await db.run(`UPDATE events SET title = 'Practice' WHERE id = 'e1'`)
    const row = await db.get<{ updated_at: string }>(`SELECT updated_at FROM events WHERE id = 'e1'`)
    expect(row?.updated_at).not.toBe(OLD)
    expect(row?.updated_at).toMatch(ISO_Z)
  })

  it('writes I/U/D rows to change_log with the right table and id', async () => {
    await db.run(`DELETE FROM change_log`)
    await db.run(`INSERT INTO lists (id, household_id, name) VALUES ('l1', 'h1', 'Groceries')`)
    await db.run(`INSERT INTO list_items (id, list_id, text) VALUES ('li1', 'l1', 'Milk')`)
    await db.run(`UPDATE list_items SET checked = 1 WHERE id = 'li1'`)
    await db.run(`DELETE FROM lists WHERE id = 'l1'`) // cascades to li1

    const log = await db.all<{ table_name: string; row_id: string; op: string; at: string }>(
      `SELECT table_name, row_id, op, at FROM change_log ORDER BY seq`
    )
    expect(log.map(({ table_name, row_id, op }) => [table_name, row_id, op])).toEqual([
      ['lists', 'l1', 'I'],
      ['list_items', 'li1', 'I'],
      ['list_items', 'li1', 'U'], // exactly one, despite the touch UPDATE
      ['list_items', 'li1', 'D'],
      ['lists', 'l1', 'D'],
    ])
    for (const r of log) expect(r.at).toMatch(ISO_Z)
  })

  it('does not log kv or notification_prefs', async () => {
    await db.run(`DELETE FROM change_log`)
    await db.run(`INSERT INTO kv (key, value) VALUES ('k', 'v')`)
    await db.run(`INSERT INTO notification_prefs DEFAULT VALUES`)
    await db.run(`UPDATE notification_prefs SET task_digest = 0`)
    expect(await db.get(`SELECT count(*) AS n FROM change_log`)).toEqual({ n: 0 })
  })

  it('has an I/U/D trigger trio on every synced table', async () => {
    const rows = await db.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'trigger'`)
    const names = new Set(rows.map((r) => r.name))
    for (const t of SYNCED_TABLES) {
      for (const s of ['ai', 'au', 'ad']) expect(names.has(`${t}_${s}`)).toBe(true)
    }
  })
})

describe('driver transactions', () => {
  beforeEach(() => seed(db))

  it('rolls back the whole transaction on error', async () => {
    await expect(
      db.tx(async (t) => {
        await t.run(`UPDATE events SET title = 'Changed' WHERE id = 'e1'`)
        throw new Error('boom')
      })
    ).rejects.toThrow('boom')
    expect(await db.get(`SELECT title FROM events WHERE id = 'e1'`)).toEqual({ title: 'Soccer' })
  })

  it('rolls back only the inner savepoint of a nested tx', async () => {
    const result = await db.tx(async (t) => {
      await t.run(`UPDATE events SET title = 'Outer' WHERE id = 'e1'`)
      await t
        .tx(async (inner) => {
          await inner.run(`UPDATE events SET location = 'Gym' WHERE id = 'e1'`)
          throw new Error('inner')
        })
        .catch(() => undefined)
      return 'done'
    })
    expect(result).toBe('done')
    expect(await db.get(`SELECT title, location FROM events WHERE id = 'e1'`)).toEqual({
      title: 'Outer',
      location: null,
    })
  })

  it('keeps foreign keys enforced inside a transaction', async () => {
    await db.tx(async (t) => {
      await t.run(`DELETE FROM members WHERE id = 'm1'`)
    })
    expect(await db.get(`SELECT member_id FROM events WHERE id = 'e1'`)).toEqual({ member_id: null })
  })

  it('serialises statements issued while a transaction is open', async () => {
    const order: string[] = []
    const tx = db.tx(async (t) => {
      await t.run(`UPDATE events SET title = 'A' WHERE id = 'e1'`)
      await new Promise((r) => setTimeout(r, 5))
      order.push('tx')
    })
    const read = db.get<{ title: string }>(`SELECT title FROM events WHERE id = 'e1'`).then((r) => {
      order.push('read')
      return r
    })
    await Promise.all([tx, read])
    expect(order).toEqual(['tx', 'read'])
    expect(await read).toEqual({ title: 'A' })
  })
})

describe('rows', () => {
  beforeEach(() => seed(db))

  it('decodes booleans and JSON and has no Postgres-only fields', async () => {
    await db.run(`UPDATE events SET all_day = 1, exdates = '["2026-12-12T09:00:00"]' WHERE id = 'e1'`)
    const raw = await db.get<Record<string, unknown>>(`SELECT * FROM events WHERE id = 'e1'`)
    const ev = decodeRow('events', raw!)
    expect(ev.all_day).toBe(true)
    expect(ev.exdates).toEqual(['2026-12-12T09:00:00'])
    expect('google_event_id' in ev).toBe(false)

    const hh = decodeRow('households', (await db.get<Record<string, unknown>>(`SELECT * FROM households`))!)
    expect(hh.settings).toEqual({})
    for (const col of POSTGRES_ONLY.households) expect(col in hh).toBe(false)
    expect('singleton' in hh).toBe(false)
  })

  it('encodes booleans and JSON and drops unknown columns', () => {
    expect(
      encodeRow('recipes', { title: 'Soup', tags: ['quick'], ingredients: [], instructions: ['boil'] })
    ).toEqual({ title: 'Soup', tags: '["quick"]', ingredients: '[]', instructions: '["boil"]' })
    // A cloud-shaped row still encodes; its Postgres-only fields are dropped.
    const cloudMember = { name: 'Ann', user_id: 'u1', email: null } as Partial<MemberRecord>
    expect(encodeRow('members', cloudMember)).toEqual({ name: 'Ann' })
    expect(encodeRow('list_items', { checked: true, sort_order: 2 })).toEqual({ checked: 1, sort_order: 2 })
  })

  it('removes the PIN and other Postgres-only columns from the record and patch types', () => {
    // A worker cannot "set the PIN" into a silent no-op: these do not compile.
    // @ts-expect-error parental_lock_pin_hash is not a local column (PIN lives in SecureStore)
    const pinPatch: Patch<HouseholdRecord> = { parental_lock_pin_hash: 'x' }
    // @ts-expect-error parental_lock_pin_salt is not a local column
    const saltPatch: Patch<HouseholdRecord> = { parental_lock_pin_salt: 'x' }
    // @ts-expect-error location_zip is not a local column
    const zip: Partial<HouseholdRecord> = { location_zip: '80202' }
    // @ts-expect-error members.email is not a local column
    const email: Partial<MemberRecord> = { email: 'a@b.c' }
    // @ts-expect-error events.google_event_id is not a local column
    const gid: Partial<EventRecord> = { google_event_id: 'g' }
    for (const p of [pinPatch, saltPatch, zip, email, gid]) expect(Object.keys(p)).toHaveLength(1)
    // And none of them is a stored column.
    for (const [table, cols] of Object.entries(POSTGRES_ONLY)) {
      for (const col of cols) expect(TABLES[table as keyof typeof POSTGRES_ONLY].columns).not.toContain(col)
    }
  })
})

describe('generateId', () => {
  it('returns unique 36-char v4 uuids', () => {
    const ids = new Set<string>()
    for (let i = 0; i < 1000; i++) {
      const id = generateId()
      expect(id).toHaveLength(36)
      expect(id).toMatch(UUID_V4)
      ids.add(id)
    }
    expect(ids.size).toBe(1000)
  })
})

// ---------------------------------------------------------------------------
// Rebuild migrations (fkOff)
// ---------------------------------------------------------------------------

async function seedFamily(d: Driver) {
  await d.exec(`
    INSERT INTO households (id, name) VALUES ('h1', 'Home');
    INSERT INTO members (id, household_id, name, role, color) VALUES ('m1', 'h1', 'Ann', 'admin', '#f00');
    INSERT INTO members (id, household_id, name, role, color) VALUES ('m2', 'h1', 'Bo', 'child', '#0f0');
    INSERT INTO events (id, household_id, member_id, title, start_time) VALUES ('e1', 'h1', 'm1', 'Soccer', '2026-12-05T09:00:00');
    INSERT INTO tasks (id, household_id, assigned_member_id, title) VALUES ('t1', 'h1', 'm2', 'Dishes');
    INSERT INTO task_completions (id, task_id, member_id, stars_earned) VALUES ('c1', 't1', 'm2', 3);
    INSERT INTO rewards (id, household_id, title, star_cost) VALUES ('r1', 'h1', 'Toy', 2);
    INSERT INTO reward_redemptions (id, reward_id, member_id, stars_spent, approved_by) VALUES ('rd1', 'r1', 'm2', 2, 'm1');
  `)
}

// Widen members.role (a v1 CHECK enum) the only way SQLite allows: rebuild.
const REBUILD_MEMBERS_SQL = `
CREATE TABLE members_new (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member', 'child', 'guest')),
  color TEXT NOT NULL,
  avatar_url TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO members_new SELECT * FROM members;
DROP TABLE members;
ALTER TABLE members_new RENAME TO members;
CREATE INDEX members_household ON members (household_id, sort_order);
`

const rebuildStep = (fkOff: boolean): Migration => ({
  v: NEXT,
  sql: REBUILD_MEMBERS_SQL,
  run: (t) => installSyncTriggers(t, 'members'),
  fkOff,
})

const children = (d: Driver) =>
  Promise.all([
    d.all(`SELECT id, member_id FROM task_completions ORDER BY id`),
    d.all(`SELECT id, member_id, approved_by FROM reward_redemptions ORDER BY id`),
    d.all(`SELECT id, member_id FROM events ORDER BY id`),
    d.all(`SELECT id, assigned_member_id FROM tasks ORDER BY id`),
  ])
const changeLog = (d: Driver) => d.all(`SELECT * FROM change_log ORDER BY seq`)

describe('rebuild migrations (fkOff)', () => {
  beforeEach(() => seedFamily(db))

  it('rebuilds members without touching children or change_log', async () => {
    const before = await children(db)
    const logBefore = await changeLog(db)
    const membersBefore = await db.all(`SELECT * FROM members ORDER BY id`)

    expect(await runMigrations(db, [...MIGRATIONS, rebuildStep(true)])).toBe(NEXT)

    expect(await children(db)).toEqual(before)
    expect(await changeLog(db)).toEqual(logBefore)
    expect(await db.all(`SELECT * FROM members ORDER BY id`)).toEqual(membersBefore)
    expect(await pragma('foreign_keys')).toBe(1)
    expect(await db.all(`PRAGMA foreign_key_check`)).toEqual([])

    // The new table is live: new CHECK, triggers back, FKs still enforced.
    await db.run(`INSERT INTO members (id, household_id, name, role, color) VALUES ('m3', 'h1', 'Cy', 'guest', '#00f')`)
    expect(await db.get(`SELECT op FROM change_log WHERE row_id = 'm3'`)).toEqual({ op: 'I' })
    await expect(
      db.run(`INSERT INTO task_completions (id, task_id, member_id) VALUES ('c9', 't1', 'nobody')`)
    ).rejects.toThrow(/FOREIGN KEY/)
    await db.run(`DELETE FROM members WHERE id = 'm2'`)
    expect(await db.get(`SELECT count(*) AS n FROM task_completions`)).toEqual({ n: 0 }) // cascade still wired
  })

  it('(control) the same rebuild with foreign keys on destroys child rows', async () => {
    await runMigrations(db, [...MIGRATIONS, rebuildStep(false)])
    expect(await db.get(`SELECT count(*) AS n FROM task_completions`)).toEqual({ n: 0 })
    expect(await db.get(`SELECT member_id FROM events WHERE id = 'e1'`)).toEqual({ member_id: null })
  })

  it('rolls back and throws when the step leaves a foreign key violation', async () => {
    const before = await children(db)
    const bad: Migration = { v: NEXT, fkOff: true, sql: `DELETE FROM members WHERE id = 'm2'` }
    await expect(runMigrations(db, [...MIGRATIONS, bad])).rejects.toThrow(/^Migration v\d+ left \d+ foreign key violation/)
    expect(await pragma('user_version')).toBe(SCHEMA_VERSION)
    expect(await pragma('foreign_keys')).toBe(1)
    expect(await db.get(`SELECT count(*) AS n FROM members`)).toEqual({ n: 2 })
    expect(await children(db)).toEqual(before)
  })

  it('never logs what a migration step changes', async () => {
    const logBefore = await changeLog(db)
    const step: Migration = { v: NEXT, sql: `UPDATE members SET color = '#000'; INSERT INTO lists (id, household_id, name) VALUES ('l1', 'h1', 'L');` }
    await runMigrations(db, [...MIGRATIONS, step])
    expect(await db.get(`SELECT count(*) AS n FROM members WHERE color = '#000'`)).toEqual({ n: 2 })
    expect(await changeLog(db)).toEqual(logBefore)
  })
})

// ---------------------------------------------------------------------------
// No-op updates, trigger coverage, compaction
// ---------------------------------------------------------------------------

describe('no-op updates', () => {
  beforeEach(async () => {
    await seed(db)
    await db.run(`UPDATE events SET updated_at = ? WHERE id = 'e1'`, [OLD])
    await db.run(`DELETE FROM change_log`)
  })

  const state = async () => ({
    updated_at: (await db.get<{ updated_at: string }>(`SELECT updated_at FROM events WHERE id = 'e1'`))?.updated_at,
    log: (await db.all<{ op: string }>(`SELECT op FROM change_log WHERE row_id = 'e1'`)).map((r) => r.op),
  })

  it('neither bumps updated_at nor logs when nothing changes (incl. NULL = NULL)', async () => {
    await db.run(`UPDATE events SET title = title WHERE id = 'e1'`)
    await db.run(`UPDATE events SET title = 'Soccer', location = NULL, all_day = 0 WHERE id = 'e1'`)
    expect(await state()).toEqual({ updated_at: OLD, log: [] })
  })

  it('bumps and logs exactly once on a real change', async () => {
    await db.run(`UPDATE events SET location = 'Field' WHERE id = 'e1'`)
    const s = await state()
    expect(s.updated_at).not.toBe(OLD)
    expect(s.log).toEqual(['U'])
  })

  it('logs but does not re-bump when only updated_at is set explicitly (remote apply)', async () => {
    const remote = '2026-01-01T00:00:00.000Z'
    await db.run(`UPDATE events SET updated_at = ? WHERE id = 'e1'`, [remote])
    expect(await state()).toEqual({ updated_at: remote, log: ['U'] })
  })

  it('does not bump notification_prefs on a no-op update', async () => {
    await db.run(`INSERT INTO notification_prefs (updated_at) VALUES (?)`, [OLD])
    await db.run(`UPDATE notification_prefs SET task_digest = task_digest`)
    expect(await db.get(`SELECT updated_at FROM notification_prefs`)).toEqual({ updated_at: OLD })
    await db.run(`UPDATE notification_prefs SET task_digest = 0`)
    expect(await db.get(`SELECT updated_at FROM notification_prefs`)).not.toEqual({ updated_at: OLD })
  })

  it('every _au guard lists every column of its table', async () => {
    for (const table of [...SYNCED_TABLES, ...LOCAL_TOUCHED_TABLES]) {
      const trig = await db.get<{ sql: string }>(`SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?`, [
        `${table}_au`,
      ])
      const cols = await db.all<{ name: string }>(`PRAGMA table_info("${table}")`)
      expect(cols.length).toBeGreaterThan(2)
      for (const { name } of cols) {
        expect(trig?.sql, `${table}.${name}`).toContain(`OLD."${name}"`)
        expect(trig?.sql, `${table}.${name}`).toContain(`NEW."${name}"`)
      }
    }
  })

  it('rows.TABLES lists exactly the schema columns of every table', async () => {
    for (const table of Object.keys(TABLES) as LocalTable[]) {
      const cols = (await db.all<{ name: string }>(`PRAGMA table_info("${table}")`))
        .map((c) => c.name)
        .filter((c) => c !== 'singleton')
      expect(cols, table).toEqual([...TABLES[table].columns])
    }
  })
})

describe('compactChangeLog', () => {
  const ops = async () =>
    (await db.all<{ table_name: string; row_id: string; op: string }>(
      `SELECT table_name, row_id, op FROM change_log ORDER BY seq`
    )).map((r) => `${r.table_name}:${r.row_id}:${r.op}`)

  beforeEach(async () => {
    await db.batch(`INSERT INTO change_log (table_name, row_id, op) VALUES (?, ?, ?)`, [
      ['lists', 'a', 'I'],
      ['lists', 'b', 'I'],
      ['lists', 'a', 'U'],
      ['list_items', 'a', 'I'], // same row_id, different table: kept apart
      ['lists', 'b', 'D'],
      ['lists', 'a', 'U'],
    ])
  })

  it('does nothing at or below the threshold', async () => {
    expect(CHANGE_LOG_COMPACT_THRESHOLD).toBe(5000)
    expect(await compactChangeLog(db)).toBe(0)
    expect(await compactChangeLog(db, { threshold: 6 })).toBe(0)
    expect(await ops()).toHaveLength(6)
  })

  it('keeps only the latest row per (table_name, row_id), in seq order', async () => {
    expect(await compactChangeLog(db, { threshold: 0 })).toBe(3)
    expect(await ops()).toEqual(['list_items:a:I', 'lists:b:D', 'lists:a:U'])
  })
})

// ---------------------------------------------------------------------------
// v1 CHECK hardening, indexes, upserts
// ---------------------------------------------------------------------------

describe('v1 CHECK constraints', () => {
  beforeEach(() => seed(db))

  const ev = (cols: string, vals: unknown[]) =>
    db.run(`INSERT INTO events (id, household_id, title, start_time${cols}) VALUES (?, 'h1', 'X', ?${',?'.repeat(vals.length - 2)})`, vals as never)

  it('requires events.exdates to be a JSON array (default [], NULL rejected)', async () => {
    for (const bad of ['{}', 'null', '"x"', 'not json', '[1,']) {
      await expect(ev(', exdates', ['x', '2026-12-05T09:00:00', bad]), bad).rejects.toThrow(/CHECK/)
    }
    await expect(ev(', exdates', ['x', '2026-12-05T09:00:00', null])).rejects.toThrow(/NOT NULL/)
    await ev('', ['ok1', '2026-12-05T09:00:00'])
    await ev(', exdates', ['ok2', '2026-12-05T09:00:00', '["2026-12-12T09:00:00"]'])
    expect(await db.get(`SELECT exdates FROM events WHERE id = 'ok1'`)).toEqual({ exdates: '[]' })
  })

  it('requires naive wall-clock start_time / end_time / original_start', async () => {
    for (const bad of ['2026-12-05', '2026-12-05 09:00:00', '2026-12-05T09:00:00Z', '2026-12-05T09:00:00.000', '2026-12-5T09:00:00', 'soon']) {
      await expect(ev('', ['x', bad]), `start ${bad}`).rejects.toThrow(/CHECK/)
      await expect(ev(', end_time', ['x', '2026-12-05T09:00:00', bad]), `end ${bad}`).rejects.toThrow(/CHECK/)
      await expect(ev(', original_start', ['x', '2026-12-05T09:00:00', bad]), `orig ${bad}`).rejects.toThrow(/CHECK/)
    }
    await ev(', end_time, original_start', ['ok', '2026-12-05T09:00:00', '2026-12-05T10:30:00', '2026-12-05T09:00:00'])
    await ev(', end_time, original_start', ['ok-null', '2026-12-05T09:00:00', null, null])
  })

  it('requires meals.date as YYYY-MM-DD', async () => {
    const meal = (id: string, date: string) =>
      db.run(`INSERT INTO meals (id, household_id, date, meal_type, title) VALUES (?, 'h1', ?, 'dinner', 'Tacos')`, [id, date])
    for (const bad of ['2026-12-5', '2026/12/05', '2026-12-05T00:00:00', '20261205']) {
      await expect(meal(`x${bad}`, bad), bad).rejects.toThrow(/CHECK/)
    }
    await meal('ok', '2026-12-05')
  })

  it('requires recipes ingredients / instructions / tags to be JSON arrays', async () => {
    for (const col of ['ingredients', 'instructions', 'tags']) {
      for (const bad of ['{}', 'null', '3', 'oops']) {
        await expect(
          db.run(`INSERT INTO recipes (id, household_id, title, ${col}) VALUES ('r', 'h1', 'Soup', ?)`, [bad]),
          `${col} ${bad}`
        ).rejects.toThrow(/CHECK/)
      }
    }
    await db.run(`INSERT INTO recipes (id, household_id, title, tags) VALUES ('r', 'h1', 'Soup', '["quick"]')`)
  })

  it('requires households.settings to be a JSON object', async () => {
    for (const bad of ['[]', 'null', 'oops', '1']) {
      await expect(db.run(`UPDATE households SET settings = ? WHERE id = 'h1'`, [bad]), bad).rejects.toThrow(/CHECK/)
    }
    await db.run(`UPDATE households SET settings = '{"theme":"dark"}' WHERE id = 'h1'`)
  })
})

describe('indexes', () => {
  it('indexes task_completions by (member_id, completed_at) and (task_id, completed_at)', async () => {
    const indexes = await db.all<{ name: string }>(`PRAGMA index_list(task_completions)`)
    const cols: string[][] = []
    for (const { name } of indexes) {
      if (name.startsWith('sqlite_autoindex')) continue
      cols.push((await db.all<{ name: string }>(`PRAGMA index_info("${name}")`)).map((c) => c.name))
    }
    expect(cols).toEqual(expect.arrayContaining([['member_id', 'completed_at'], ['task_id', 'completed_at']]))
  })
})

describe('upserts', () => {
  beforeEach(() => seed(db))

  it('ON CONFLICT DO UPDATE keeps the slot id and logs a single U (no D)', async () => {
    const upsert = `INSERT INTO meals (id, household_id, date, meal_type, title) VALUES (?, 'h1', '2026-12-05', 'dinner', ?)
      ON CONFLICT (household_id, date, meal_type) DO UPDATE SET title = excluded.title, recipe_id = excluded.recipe_id`
    await db.run(upsert, ['meal1', 'Tacos'])
    await db.run(`DELETE FROM change_log`)
    await db.run(upsert, ['meal2', 'Pizza'])
    expect(await db.all(`SELECT id, title FROM meals`)).toEqual([{ id: 'meal1', title: 'Pizza' }])
    expect(await db.all(`SELECT row_id, op FROM change_log`)).toEqual([{ row_id: 'meal1', op: 'U' }])
  })
})

describe('rows JSON encoding', () => {
  it('stores null JSON as SQL NULL, never the text null', () => {
    expect(toJson(null)).toBeNull()
    expect(toJson(undefined)).toBeNull()
    expect(toJson([])).toBe('[]')
    expect(encodeRow('events', { exdates: null as unknown as string[] })).toEqual({ exdates: null })
    expect(encodeRow('households', { settings: null as never })).toEqual({ settings: null })
  })
})
