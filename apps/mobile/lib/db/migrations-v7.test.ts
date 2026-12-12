/**
 * Schema v7 (task_completions.completed_by): above all, the upgrade of
 * existing databases. Real iPads hold v6 data (and possibly v1-v5 data, on a
 * device that skipped updates), so each upgrade starts from the SHIPPED schema
 * of that version (testing/vN-schema.json), not from the current code's steps.
 * Everything runs real SQL on node:sqlite with the device's pragmas.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Driver } from './driver'
import { MIGRATIONS, SCHEMA_VERSION, runMigrations, type Migration } from './migrations'
import { openNodeDriver } from './testing/node-driver'
import {
  V6_SCHEMA,
  V7_SCHEMA,
  buildShippedV1,
  buildShippedV2,
  buildShippedV3,
  buildShippedV4,
  buildShippedV5,
  buildShippedV6,
  schemaObjects,
  sha256,
} from './testing/v1-fixture'

// lib/utils imports the React Native polyfill (Flow source); Node has crypto already.
vi.mock('react-native-get-random-values', () => ({}))

const UP_TO_V6 = MIGRATIONS.filter((m) => m.v <= 6)
// Pinned to the steps this file tests: later steps have their own files.
const UP_TO_V7 = MIGRATIONS.filter((m) => m.v <= 7)
const V7_STEP = MIGRATIONS.find((m) => m.v === 7)!

/** Every table that existed at v6 (the same set as v5). */
const V6_TABLES = [
  'households',
  'members',
  'tasks',
  'task_completions',
  'lists',
  'list_items',
  'recipes',
  'meals',
  'events',
  'rewards',
  'reward_redemptions',
  'pantry_items',
  'event_members',
  'task_members',
  'albums',
  'media',
  'notification_prefs',
] as const

const OLD = '2000-01-01T00:00:00.000Z'

type TestDb = ReturnType<typeof openNodeDriver>
const open: TestDb[] = []
function track(d: TestDb): TestDb {
  open.push(d)
  return d
}
function untrack(d: TestDb): void {
  d.close()
  open.splice(open.indexOf(d), 1)
}
afterEach(() => {
  for (const d of open.splice(0)) d.close()
})

const userVersion = async (d: Driver) => (await d.get<{ user_version: number }>('PRAGMA user_version'))!.user_version
const changeLog = (d: Driver) => d.all<Record<string, unknown>>('SELECT * FROM change_log ORDER BY seq')
const columns = async (d: Driver, table: string) =>
  (await d.all<{ name: string }>(`PRAGMA table_info("${table}")`)).map((c) => c.name)
const tableExists = async (d: Driver, name: string) =>
  !!(await d.get(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, [name]))
async function tablesOf(d: Driver): Promise<string[]> {
  const out: string[] = []
  for (const t of V6_TABLES) if (await tableExists(d, t)) out.push(t)
  return out
}

async function snapshot(d: Driver, tables: readonly string[]): Promise<Record<string, Record<string, unknown>[]>> {
  const out: Record<string, Record<string, unknown>[]> = {}
  for (const t of tables) out[t] = await d.all(`SELECT * FROM "${t}" ORDER BY id`)
  out.kv = await d.all('SELECT key, value FROM kv ORDER BY key')
  return out
}

async function counts(d: Driver, tables: readonly string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  for (const t of [...tables, 'kv', 'change_log']) {
    out[t] = (await d.get<{ n: number }>(`SELECT count(*) AS n FROM "${t}"`))!.n
  }
  return out
}

async function schemaByName(d: Driver) {
  return d.all<{ type: string; name: string; tbl_name: string; sql: string | null }>(
    `SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`
  )
}

/** A realistic household in plain SQL every version since v1 accepts, with completions. */
async function seedCommon(d: Driver): Promise<void> {
  await d.exec(`
    INSERT INTO households (id, name, timezone, settings) VALUES ('h1', 'Home "quoted" é', 'Pacific/Auckland', '{"week_start":1}');
    INSERT INTO members (id, household_id, name, role, color, sort_order) VALUES
      ('m1', 'h1', 'Mom', 'admin', '#f00', 0), ('m2', 'h1', 'Bo', 'child', '#0f0', 1);
    INSERT INTO members (id, household_id, name, role, color, sort_order, deleted_at) VALUES
      ('m3', 'h1', 'Old', 'member', '#00f', 2, '2026-11-01T00:00:00.000Z');
    INSERT INTO events (id, household_id, member_id, title, start_time) VALUES ('e1', 'h1', 'm2', 'Soccer', '2026-12-01T17:00:00');
    INSERT INTO tasks (id, household_id, assigned_member_id, title, star_value) VALUES
      ('t1', 'h1', 'm2', 'Dishes', 3), ('t2', 'h1', NULL, 'Trash', 1);
    INSERT INTO task_completions (id, task_id, member_id, completed_at, stars_earned) VALUES
      ('c1', 't1', 'm2', '2026-12-01T08:00:00.000Z', 3),
      ('c2', 't1', 'm1', '2026-12-02T08:00:00.000Z', 3),
      ('c3', 't2', 'm3', '2026-10-02T08:00:00.000Z', 1),
      ('c4', NULL, 'm2', '2026-09-02T08:00:00.000Z', 2);
    INSERT INTO lists (id, household_id, name, is_default) VALUES ('l1', 'h1', 'Groceries', 1);
    INSERT INTO list_items (id, list_id, text, checked) VALUES ('li1', 'l1', 'Milk', 1);
    INSERT INTO recipes (id, household_id, title, tags) VALUES ('r1', 'h1', 'Chili', '["dinner"]');
    INSERT INTO meals (id, household_id, date, meal_type, title, recipe_id) VALUES ('ml1', 'h1', '2026-12-06', 'dinner', 'Chili', 'r1');
    INSERT INTO rewards (id, household_id, title, star_cost) VALUES ('rw1', 'h1', 'Ice cream', 5);
    INSERT INTO reward_redemptions (id, reward_id, member_id, stars_spent, status, approved_by) VALUES
      ('rd1', 'rw1', 'm2', 5, 'approved', 'm1');
    INSERT INTO notification_prefs (id, event_reminder_minutes) VALUES ('device', 30);
    INSERT INTO kv (key, value) VALUES ('onboarding_complete', '1'), ('current_member_id', 'm1');
  `)
}

/** A database at exactly the shipped v6 schema, populated like a real device. */
async function v6Database(location?: string): Promise<TestDb> {
  const d = track(openNodeDriver(location))
  await buildShippedV6(d)
  expect(await userVersion(d)).toBe(6)
  expect(await columns(d, 'task_completions')).not.toContain('completed_by')
  await seedCommon(d)
  await d.exec(`
    UPDATE recipes SET source_url = 'https://chili.example.com/' WHERE id = 'r1';
    INSERT INTO pantry_items (id, household_id, name, name_key) VALUES ('p1', 'h1', 'Rice', 'rice');
    INSERT INTO event_members (id, event_id, member_id) VALUES ('j1', 'e1', 'm2');
    INSERT INTO task_members (id, task_id, member_id) VALUES ('j2', 't1', 'm2');
    INSERT INTO albums (id, household_id, title) VALUES ('a1', 'h1', 'Summer');
    INSERT INTO media (id, household_id, album_id, file_name, caption) VALUES ('x1', 'h1', 'a1', 'x1.jpg', 'Beach');
  `)
  for (const t of V6_TABLES) await d.run(`UPDATE "${t}" SET updated_at = ?`, [OLD])
  await d.run(`DELETE FROM change_log WHERE seq % 3 = 0`)
  return d
}

const freshV7 = async () => {
  const d = track(openNodeDriver())
  await runMigrations(d, UP_TO_V7)
  return d
}

/** Rows without the new column, to compare with the pre-upgrade snapshot. */
const withoutCompletedBy = (rows: Record<string, unknown>[]) =>
  rows.map((r) => {
    const { completed_by: _c, ...rest } = r
    return rest
  })

async function expectHealthyV7(d: Driver): Promise<void> {
  expect(await userVersion(d)).toBe(7)
  expect(await d.all('PRAGMA foreign_key_check')).toEqual([])
  expect(await d.get('PRAGMA integrity_check')).toEqual({ integrity_check: 'ok' })
  expect(await d.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 })
}

/** No guess was written: every pre-v7 completion reads completed_by NULL. */
async function expectAllNull(d: Driver): Promise<void> {
  const rows = await d.all<{ id: string; completed_by: string | null }>(`SELECT id, completed_by FROM task_completions`)
  expect(rows.length).toBeGreaterThan(0)
  for (const r of rows) expect(r.completed_by, r.id).toBeNull()
}

// ---------------------------------------------------------------------------
// golden schemas
// ---------------------------------------------------------------------------

describe('v7 golden schema', () => {
  const strip = (objs: { type: string; name: string; tbl_name: string; sha256: string | null }[]) =>
    objs.map(({ type, name, tbl_name, sha256: h }) => ({ type, name, tbl_name, sha256: h }))

  it('the fixture is self-consistent (each sha256 matches its SQL)', () => {
    expect(V7_SCHEMA.userVersion).toBe(7)
    for (const o of V7_SCHEMA.objects) expect(o.sha256, o.name).toBe(o.sql === null ? null : sha256(o.sql))
  })

  it("the current code's steps up to v6 still produce exactly the shipped v6 sqlite_master", async () => {
    const d = track(openNodeDriver())
    expect(await runMigrations(d, UP_TO_V6)).toBe(6)
    expect(strip(await schemaObjects(d))).toEqual(strip(V6_SCHEMA.objects))
  })

  it('a fresh install produces exactly the v7 golden sqlite_master', async () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(7)
    expect(V7_STEP.name).toBe('completion_completed_by')
    expect(V7_STEP.fkOff).toBeUndefined()
    const d = await freshV7()
    expect(strip(await schemaObjects(d))).toEqual(strip(V7_SCHEMA.objects))
  })

  it('v7 changes only task_completions and its update trigger, and adds one index', () => {
    const byName = (f: typeof V6_SCHEMA) => new Map(f.objects.map((o) => [`${o.type}:${o.name}`, o.sha256]))
    const v6 = byName(V6_SCHEMA)
    const v7 = byName(V7_SCHEMA)
    const added = [...v7.keys()].filter((k) => !v6.has(k))
    expect(added).toEqual(['index:task_completions_completed_by'])
    expect([...v6.keys()].filter((k) => !v7.has(k))).toEqual([])
    const changed = [...v6.keys()].filter((k) => v7.get(k) !== v6.get(k)).sort()
    expect(changed).toEqual(['table:task_completions', 'trigger:task_completions_au'])
  })

  it('appends a nullable completed_by that references members with ON DELETE SET NULL', async () => {
    const d = await freshV7()
    expect(await columns(d, 'task_completions')).toEqual([
      'id', 'task_id', 'member_id', 'completed_at', 'stars_earned', 'created_at', 'updated_at', 'completed_by',
    ])
    const col = (await d.all<{ name: string; notnull: number; dflt_value: unknown }>(`PRAGMA table_info(task_completions)`)).find(
      (c) => c.name === 'completed_by'
    )!
    expect(col).toMatchObject({ notnull: 0, dflt_value: null })
    const fk = (await d.all<{ from: string; table: string; to: string; on_delete: string }>(
      `PRAGMA foreign_key_list(task_completions)`
    )).find((k) => k.from === 'completed_by')
    expect(fk).toMatchObject({ table: 'members', to: 'id', on_delete: 'SET NULL' })
  })
})

// ---------------------------------------------------------------------------
// upgrades from every shipped version
// ---------------------------------------------------------------------------

describe('upgrading a populated v6 database to v7', () => {
  it('keeps every row and count, back-fills nothing, logs nothing and touches no timestamp', async () => {
    const db = await v6Database()
    const before = await snapshot(db, V6_TABLES)
    const countsBefore = await counts(db, V6_TABLES)
    const logBefore = await changeLog(db)
    expect(logBefore.length).toBeGreaterThan(5)

    expect(await runMigrations(db, UP_TO_V7)).toBe(7)
    await expectHealthyV7(db)

    expect(await counts(db, V6_TABLES)).toEqual(countsBefore)
    const after = await snapshot(db, V6_TABLES)
    for (const t of [...V6_TABLES, 'kv'] as const) {
      expect(t === 'task_completions' ? withoutCompletedBy(after[t]) : after[t], t).toEqual(before[t])
    }
    for (const t of V6_TABLES) for (const r of after[t]) expect(r.updated_at, t).toBe(OLD)
    await expectAllNull(db)
    expect(await changeLog(db)).toEqual(logBefore)
  })

  it('ends with exactly the schema of a fresh v7 install (every name and SQL, triggers included)', async () => {
    const db = await v6Database()
    await runMigrations(db, UP_TO_V7)
    expect(await schemaByName(db)).toEqual(await schemaByName(await freshV7()))
  })

  it('upgrades an on-disk v6 file across a close and reopen (as on the device)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openslate-v7-'))
    try {
      const file = join(dir, 'openslate.db')
      const v6 = await v6Database(file)
      const before = await snapshot(v6, V6_TABLES)
      const countsBefore = await counts(v6, V6_TABLES)
      const logBefore = await changeLog(v6)
      untrack(v6)

      const reopened = track(openNodeDriver(file))
      expect(await userVersion(reopened)).toBe(6)
      expect(await runMigrations(reopened, UP_TO_V7)).toBe(7)
      untrack(reopened)

      const again = track(openNodeDriver(file))
      expect(await runMigrations(again, UP_TO_V7)).toBe(7) // idempotent
      await expectHealthyV7(again)
      expect(await counts(again, V6_TABLES)).toEqual(countsBefore)
      const after = await snapshot(again, V6_TABLES)
      expect(withoutCompletedBy(after.task_completions)).toEqual(before.task_completions)
      await expectAllNull(again)
      expect(await changeLog(again)).toEqual(logBefore)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('upgrading older shipped databases straight to v7', () => {
  for (const [label, build] of [
    ['v1', buildShippedV1],
    ['v2', buildShippedV2],
    ['v3', buildShippedV3],
    ['v4', buildShippedV4],
    ['v5', buildShippedV5],
  ] as const) {
    it(`a populated shipped ${label} database reaches v7 with every row kept and completed_by NULL`, async () => {
      const d = track(openNodeDriver())
      await build(d)
      await seedCommon(d)
      const tables = await tablesOf(d)
      const before = await snapshot(d, tables)
      const countsBefore = await counts(d, tables)
      const logBefore = await changeLog(d)

      expect(await runMigrations(d, UP_TO_V7)).toBe(7)
      await expectHealthyV7(d)
      // Later steps only add columns (meal_id v2, list_type v3, source_url v6, completed_by v7).
      const strip = (rows: Record<string, unknown>[]) =>
        rows.map((r) => {
          const { meal_id: _m, list_type: _l, source_url: _s, completed_by: _c, ...rest } = r
          return rest
        })
      const after = await snapshot(d, tables)
      for (const t of [...tables, 'kv']) expect(strip(after[t]), t).toEqual(strip(before[t]))
      // v4 back-fills task_members / event_members from older databases; every other count is unchanged.
      const countsAfter = await counts(d, tables)
      for (const t of Object.keys(countsBefore)) expect(countsAfter[t], t).toBe(countsBefore[t])
      expect(await changeLog(d)).toEqual(logBefore)
      await expectAllNull(d)
      expect(await schemaByName(d)).toEqual(await schemaByName(await freshV7()))
    })
  }

  it('an empty v6 database (onboarding not finished) upgrades cleanly', async () => {
    const d = track(openNodeDriver())
    await buildShippedV6(d)
    expect(await runMigrations(d, UP_TO_V7)).toBe(7)
    await expectHealthyV7(d)
  })
})

// ---------------------------------------------------------------------------
// interrupted migration
// ---------------------------------------------------------------------------

describe('an interrupted v7 migration', () => {
  async function expectStillV6(db: Driver, before: unknown, logBefore: unknown[], schema: unknown) {
    expect(await userVersion(db)).toBe(6)
    expect(await columns(db, 'task_completions')).not.toContain('completed_by')
    expect(await schemaByName(db)).toEqual(schema)
    expect(await snapshot(db, V6_TABLES)).toEqual(before)
    expect(await changeLog(db)).toEqual(logBefore)
    expect(await db.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 })
  }

  it('rolls back a crash after the triggers, then succeeds on the next launch', async () => {
    const db = await v6Database()
    const before = await snapshot(db, V6_TABLES)
    const logBefore = await changeLog(db)
    const schema = await schemaByName(db)
    const failing: Migration = {
      ...V7_STEP,
      run: async (t) => {
        await V7_STEP.run!(t)
        // Writes that would be logged, then the app dies.
        await t.run(`UPDATE task_completions SET completed_by = 'm1' WHERE id = 'c1'`)
        await t.run(`DELETE FROM task_completions WHERE id = 'c2'`)
        throw new Error('power cut')
      },
    }
    await expect(runMigrations(db, [...UP_TO_V6, failing])).rejects.toThrow(
      'Migration v7 (completion_completed_by) failed: power cut'
    )
    await expectStillV6(db, before, logBefore, schema)

    expect(await runMigrations(db, UP_TO_V7)).toBe(7)
    await expectHealthyV7(db)
    expect(withoutCompletedBy((await snapshot(db, ['task_completions'])).task_completions)).toEqual(before.task_completions)
    await expectAllNull(db)
    expect(await changeLog(db)).toEqual(logBefore)
  })

  it('rolls back a failure in the SQL after the ALTER TABLE', async () => {
    const db = await v6Database()
    const before = await snapshot(db, V6_TABLES)
    const logBefore = await changeLog(db)
    const schema = await schemaByName(db)
    const failing: Migration = { ...V7_STEP, sql: `${V7_STEP.sql}\nSELECT * FROM no_such_table;` }
    await expect(runMigrations(db, [...UP_TO_V6, failing])).rejects.toThrow(/no_such_table/)
    await expectStillV6(db, before, logBefore, schema)
  })
})

// ---------------------------------------------------------------------------
// behaviour of the new column
// ---------------------------------------------------------------------------

describe('task_completions.completed_by at v7', () => {
  it('the change_log triggers cover completed_by: a change is logged and bumps updated_at, a no-op is not', async () => {
    const db = await v6Database()
    await runMigrations(db, UP_TO_V7)
    const sql = (await db.get<{ sql: string }>(
      `SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'task_completions_au'`
    ))!.sql
    for (const col of await columns(db, 'task_completions')) {
      expect(sql).toContain(`OLD."${col}"`)
      expect(sql).toContain(`NEW."${col}"`)
    }
    await db.run('DELETE FROM change_log')
    await db.run(`UPDATE task_completions SET completed_by = completed_by WHERE id = 'c1'`)
    expect(await changeLog(db)).toEqual([])
    await db.run(`UPDATE task_completions SET completed_by = 'm1' WHERE id = 'c1'`)
    expect((await db.get<{ updated_at: string }>(`SELECT updated_at FROM task_completions WHERE id = 'c1'`))!.updated_at).not.toBe(OLD)
    await db.run(
      `INSERT INTO task_completions (id, task_id, member_id, stars_earned, completed_by) VALUES ('c9', 't1', 'm2', 3, 'm1')`
    )
    await db.run(`DELETE FROM task_completions WHERE id = 'c9'`)
    expect(await db.all('SELECT table_name, row_id, op FROM change_log ORDER BY seq')).toEqual([
      { table_name: 'task_completions', row_id: 'c1', op: 'U' },
      { table_name: 'task_completions', row_id: 'c9', op: 'I' },
      { table_name: 'task_completions', row_id: 'c9', op: 'D' },
    ])
  })

  it('refuses a completed_by that names no member', async () => {
    const db = await v6Database()
    await runMigrations(db, UP_TO_V7)
    await expect(
      db.run(`INSERT INTO task_completions (id, task_id, member_id, stars_earned, completed_by) VALUES ('c9', 't1', 'm2', 3, 'nobody')`)
    ).rejects.toThrow(/FOREIGN KEY/)
  })

  it('soft-deleting the actor keeps completed_by; a hard delete of the actor clears it (SET NULL, logged)', async () => {
    const db = await v6Database()
    await runMigrations(db, UP_TO_V7)
    await db.run(`UPDATE task_completions SET completed_by = 'm1' WHERE id = 'c1'`)
    await db.run(`UPDATE members SET deleted_at = '2026-12-10T00:00:00.000Z' WHERE id = 'm1'`)
    expect(await db.get(`SELECT completed_by FROM task_completions WHERE id = 'c1'`)).toEqual({ completed_by: 'm1' })
    // A hard delete only happens when the household is erased, but the rule must hold.
    await db.run(`DELETE FROM reward_redemptions WHERE member_id = 'm1' OR approved_by = 'm1'`)
    await db.run(`DELETE FROM task_completions WHERE member_id = 'm1'`)
    await db.run('DELETE FROM change_log')
    await db.run(`DELETE FROM members WHERE id = 'm1'`)
    expect(await db.get(`SELECT completed_by FROM task_completions WHERE id = 'c1'`)).toEqual({ completed_by: null })
    expect(await db.all(`SELECT table_name, row_id, op FROM change_log WHERE table_name = 'task_completions'`)).toEqual([
      { table_name: 'task_completions', row_id: 'c1', op: 'U' },
    ])
  })
})
