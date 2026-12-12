/**
 * Forward-only schema migrations for openslate.db.
 *
 * The schema version is `PRAGMA user_version`. Each step runs in its own
 * transaction together with the version bump, so a failing step leaves the
 * database exactly at the previous version. Never edit a shipped step; append
 * a new one. v1 has shipped to real devices: it is frozen, like every later
 * step once it ships. Each step's `sql` and `run` must only use the tables as
 * they were at that version: v1 installs its triggers from frozen copies
 * (V1_SYNCED_TABLES, V1_LOCAL_TOUCHED_TABLES, installSyncTriggersV1), never
 * from SYNCED_TABLES / installSyncTriggers, which later steps extend. A
 * golden test (migrations-v1-golden.test.ts) pins v1's sqlite_master to the
 * schema that shipped (lib/db/testing/v1-schema.json); v2 has shipped too and
 * is pinned the same way (v2-schema.json), as is v3 (v3-schema.json), in
 * migrations-v3.test.ts, v4 (v4-schema.json) in migrations-v4.test.ts, v5
 * (v5-schema.json) in migrations-v5.test.ts, v6 (v6-schema.json) in
 * migrations-v6.test.ts, and v7 (v7-schema.json) in migrations-v7.test.ts.
 *
 * Conventions (v1):
 *   - ids: TEXT uuid v4 (generated in JS by lib/utils generateId)
 *   - timestamps: ISO-8601 UTC TEXT with millis and Z, e.g. 2026-12-05T17:04:11.123Z
 *   - event start_time/end_time/original_start and exdates entries: naive wall
 *     clock 'YYYY-MM-DDTHH:mm:ss' (no offset, no Z, no millis) -- shape enforced
 *     by CHECK. They are interpreted in the HOUSEHOLD timezone,
 *     households.timezone (an IANA name). The column default is 'UTC' only as a
 *     neutral placeholder: households.create fills it from the device
 *     (deviceTimeZone() in lib/wallclock). Convert with lib/wallclock's
 *     toWallClock / parseWallClock, passing households.timezone.
 *   - meals.date and pantry_items.expires_on: 'YYYY-MM-DD' -- enforced by CHECK
 *   - booleans: INTEGER 0/1
 *   - JSON: TEXT; array columns CHECK json_type = 'array', object columns
 *     CHECK json_type = 'object'. A NULL JSON value is SQL NULL, never 'null'.
 *   - Upserts on synced tables use INSERT ... ON CONFLICT (...) DO UPDATE.
 *     Never use the OR-REPLACE conflict resolution (or its REPLACE-statement
 *     alias): it deletes the old row without firing the delete trigger, so no
 *     'D' is logged for the old id (a ghost record in the cloud), and with
 *     foreign keys on it cascades the delete to children. A unit test greps
 *     lib/db for it.
 *
 * ---------------------------------------------------------------------------
 * Sync readiness (no sync is built; a later, optional, user-provided
 * sync target would read change_log)
 * ---------------------------------------------------------------------------
 * Every syncable table carries created_at + updated_at. A single AFTER UPDATE
 * trigger per table (a) bumps updated_at to now when the statement did not
 * change it, and (b) appends to change_log. It has a WHEN guard comparing the
 * whole OLD and NEW rows, so an UPDATE that changes nothing neither bumps
 * updated_at nor logs a 'U'. AFTER INSERT / AFTER DELETE triggers append
 * 'I' / 'D'. FK cascades fire the child tables' DELETE triggers, so cascaded
 * rows are logged too. `kv`, `change_log` and the device-local
 * `notification_prefs` row are not logged.
 *
 * The triggers are generated from `PRAGMA table_info` by
 * `installSyncTriggers()`, so the WHEN guard always lists the table's real
 * columns. Any later step that adds, drops or rebuilds a table's columns MUST
 * call `installSyncTriggers()` for that table again, or an update touching
 * only the new column would be treated as a no-op. A unit test checks that
 * every guard covers every column.
 *
 * The touch and the log share one trigger on purpose: with
 * PRAGMA recursive_triggers off (SQLite's default) a trigger cannot re-fire
 * itself, so the touch UPDATE neither loops nor writes a second 'U' row.
 *
 * Migrations never write change_log: every device runs the same steps, so
 * whatever a step changes is not a user edit. `runMigrations` deletes any
 * change_log rows a step produced before committing it.
 *
 * A future sync engine works like this:
 *   1. Read a batch:  SELECT seq, table_name, row_id, op FROM change_log
 *                     WHERE seq <= :high ORDER BY seq
 *      Collapse by (table_name, row_id) keeping the last op. For 'I'/'U' read
 *      the current row from table_name and upsert it (treat 'I' and 'U'
 *      alike: compaction may have folded an 'I' into a later 'U'; the row may
 *      since have been deleted -- the later 'D' wins); for 'D' send a
 *      delete for that row id, tolerating "row not found".
 *   2. Push to the user's own sync target (table = table_name, primary key = row id).
 *   3. Ack:           DELETE FROM change_log WHERE seq <= :high
 *      Rows appended while pushing have seq > :high and survive the ack.
 *   Applying *remote* changes must not echo them back: do the writes, then
 *   delete the change_log rows they produced (all inside one tx), and carry
 *   the server's updated_at explicitly so the touch trigger leaves it alone.
 *   kv 'device_id' identifies this device to the sync engine.
 *   Apply each remote batch in ONE transaction (every row, and the deletion of
 *   the change_log rows those writes produced). Partly applied batches would
 *   leave rows that reference parents the batch has not delivered yet, and
 *   would let the echo-removal miss rows, so a failure must roll back the whole
 *   batch and the batch be retried.
 *   Recompute pantry_items.name_key from `name` (pantryNameKey, lib/pantry-key)
 *   when applying remote pantry rows; never trust the remote value. Another
 *   device may run another INGREDIENT_KEY_VERSION.storage, and a stale key
 *   would break the UNIQUE (household_id, name_key). Rows whose recomputed keys
 *   collide must be folded with the pantry merge rule (lib/db/pantry-keys.ts,
 *   foldDuplicates), as backup restore does. A re-key on this device keeps its
 *   change_log rows on purpose (see pantry-keys.ts), so the cloud copy
 *   converges.
 *
 * `compactChangeLog()` (run at startup) folds the log down to the latest row
 * per (table_name, row_id) once it grows past a threshold.
 */
import type { Driver } from './driver'

export interface Migration {
  v: number
  /** Short label for the step, for reading the list and in error messages. */
  name?: string
  /** DDL/DML executed first, inside the step's transaction. */
  sql?: string
  /** Further work after `sql`, on the step's transaction driver. */
  run?: (t: Driver) => Promise<void>
  /**
   * Table-rebuild step (CREATE new / copy / DROP old / RENAME), needed
   * whenever a column definition or CHECK changes. With foreign keys on, the
   * DROP would cascade-delete or null out every child row, so the step runs
   * with `PRAGMA foreign_keys = OFF` (set before BEGIN -- the pragma is a
   * no-op inside a transaction), then `PRAGMA foreign_key_check` must come
   * back empty or the step is rolled back and throws. Foreign keys are
   * switched back on afterwards either way.
   *
   * DROP TABLE removes the old table's indexes and triggers. The step must
   * recreate the indexes itself and call `installSyncTriggers(t, table)` in
   * `run` to recreate the triggers. Nothing the step does is logged.
   *
   * Only call `runMigrations` before the driver is shared (as `getDb` does):
   * a call queued between the PRAGMA and BEGIN would run without FKs.
   */
  fkOff?: boolean
}

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`

/**
 * Tables whose changes are recorded in change_log, parents before children
 * (foreign-key order): backup restores insert in this order and erase/restore
 * delete in reverse. events comes after meals because events.meal_id (v2)
 * references meals.
 */
export const SYNCED_TABLES = [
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
] as const

export type SyncedTable = (typeof SYNCED_TABLES)[number]

/** Tables with an updated_at touch trigger but no change_log entries. */
export const LOCAL_TOUCHED_TABLES = ['notification_prefs'] as const

const timestamps = `
  created_at TEXT NOT NULL DEFAULT (${NOW}),
  updated_at TEXT NOT NULL DEFAULT (${NOW})`

const bool = (col: string, dflt: 0 | 1) => `${col} INTEGER NOT NULL DEFAULT ${dflt} CHECK (${col} IN (0, 1))`

// json_type() raises on malformed input, so test validity first.
const jsonOf = (col: string, type: 'array' | 'object') =>
  `CHECK (CASE WHEN json_valid(${col}) THEN json_type(${col}) = '${type}' ELSE 0 END)`
const jsonArray = (col: string) => `${col} TEXT NOT NULL DEFAULT '[]' ${jsonOf(col, 'array')}`

const D = '[0-9]'
const DATE_GLOB = `'${D}${D}${D}${D}-${D}${D}-${D}${D}'`
const WALL_CLOCK_GLOB = `'${D}${D}${D}${D}-${D}${D}-${D}${D}T${D}${D}:${D}${D}:${D}${D}'`
const wallClock = (col: string) => `CHECK (${col} GLOB ${WALL_CLOCK_GLOB})`

const IDENT = /^[a-z_][a-z0-9_]*$/

/**
 * (Re)create a table's triggers from its current columns: the AFTER UPDATE
 * touch trigger (with the no-op WHEN guard) and, when `log` is true, the
 * change_log I/U/D triggers. Idempotent. Call it from a migration step for
 * every table whose columns the step changes.
 */
export async function installSyncTriggers(t: Driver, table: string, opts: { log?: boolean } = {}): Promise<void> {
  const log = opts.log ?? true
  if (!IDENT.test(table)) throw new Error(`installSyncTriggers: bad table name ${table}`)
  const cols = (await t.all<{ name: string }>(`PRAGMA table_info("${table}")`)).map((c) => c.name)
  if (!cols.includes('id') || !cols.includes('updated_at')) {
    throw new Error(`installSyncTriggers: ${table} needs id and updated_at columns`)
  }
  const tuple = (alias: 'OLD' | 'NEW') => `(${cols.map((c) => `${alias}."${c}"`).join(', ')})`
  const logRow = (ref: 'NEW' | 'OLD', op: 'I' | 'U' | 'D') =>
    `INSERT INTO change_log (table_name, row_id, op) VALUES ('${table}', ${ref}.id, '${op}');`

  await t.exec(`
DROP TRIGGER IF EXISTS ${table}_ai;
DROP TRIGGER IF EXISTS ${table}_ad;
DROP TRIGGER IF EXISTS ${table}_au;
CREATE TRIGGER ${table}_au AFTER UPDATE ON ${table} FOR EACH ROW
WHEN ${tuple('OLD')} IS NOT ${tuple('NEW')}
BEGIN
  UPDATE ${table} SET updated_at = ${NOW}
    WHERE id = NEW.id AND NEW.updated_at IS OLD.updated_at;${log ? `\n  ${logRow('NEW', 'U')}` : ''}
END;${
    log
      ? `
CREATE TRIGGER ${table}_ai AFTER INSERT ON ${table} FOR EACH ROW BEGIN
  ${logRow('NEW', 'I')}
END;
CREATE TRIGGER ${table}_ad AFTER DELETE ON ${table} FOR EACH ROW BEGIN
  ${logRow('OLD', 'D')}
END;`
      : ''
  }`)
}

// A v4 uuid built from SQLite's CSPRNG-seeded randomblob(), used once to seed
// kv.device_id so the id exists the moment the schema does.
const SQL_UUID_V4 = `lower(
  hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' ||
  substr(hex(randomblob(2)), 2) || '-' ||
  substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' ||
  hex(randomblob(6))
)`

const V1 = `
CREATE TABLE kv (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE change_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  table_name TEXT NOT NULL,
  row_id TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('I', 'U', 'D')),
  at TEXT NOT NULL DEFAULT (${NOW})
);

-- The parental PIN hash and salt are NOT stored here: they live in SecureStore
-- (lib/pin.ts, keys in lib/db/kv.ts SECURE_KEYS).
CREATE TABLE households (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  -- IANA zone the events' wall-clock times are in; see the header comment.
  timezone TEXT NOT NULL DEFAULT 'UTC',
  sleep_start TEXT,
  sleep_end TEXT,
  settings TEXT NOT NULL DEFAULT '{}' ${jsonOf('settings', 'object')},${timestamps},
  singleton INTEGER NOT NULL DEFAULT 1 UNIQUE CHECK (singleton = 1)
);

CREATE TABLE members (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member', 'child')),
  color TEXT NOT NULL,
  avatar_url TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,${timestamps}
);
CREATE INDEX members_household ON members (household_id, sort_order);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  start_time TEXT NOT NULL ${wallClock('start_time')},
  end_time TEXT ${wallClock('end_time')},
  ${bool('all_day', 0)},
  location TEXT,
  color_override TEXT,
  reminder_minutes INTEGER,
  recurrence_rule TEXT,
  recurrence_parent_id TEXT REFERENCES events(id) ON DELETE CASCADE,
  ${jsonArray('exdates')},
  original_start TEXT ${wallClock('original_start')},${timestamps}
);
CREATE INDEX events_household_start ON events (household_id, start_time);
CREATE INDEX events_recurring ON events (household_id) WHERE recurrence_rule IS NOT NULL;
CREATE INDEX events_parent ON events (recurrence_parent_id) WHERE recurrence_parent_id IS NOT NULL;
CREATE INDEX events_member ON events (member_id) WHERE member_id IS NOT NULL;

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  assigned_member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  category TEXT,
  recurrence TEXT,
  star_value INTEGER NOT NULL DEFAULT 1 CHECK (star_value BETWEEN 0 AND 100),${timestamps}
);
CREATE INDEX tasks_household ON tasks (household_id, created_at);
CREATE INDEX tasks_assignee ON tasks (assigned_member_id) WHERE assigned_member_id IS NOT NULL;

CREATE TABLE task_completions (
  id TEXT PRIMARY KEY,
  -- SET NULL, not CASCADE: deleting a task must not take away stars already
  -- earned (redemptions paid for with them survive, so the balance would go
  -- negative). stars_earned is the star_value snapshot taken at completion
  -- time; balances read it, never tasks.star_value.
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  completed_at TEXT NOT NULL DEFAULT (${NOW}),
  stars_earned INTEGER NOT NULL DEFAULT 0 CHECK (stars_earned >= 0),${timestamps}
);
-- Prefixes also serve the plain task_id / member_id lookups and FK checks.
CREATE INDEX task_completions_task ON task_completions (task_id, completed_at);
CREATE INDEX task_completions_member ON task_completions (member_id, completed_at);

CREATE TABLE lists (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  ${bool('is_default', 0)},
  sort_order INTEGER NOT NULL DEFAULT 0,${timestamps}
);
CREATE INDEX lists_household ON lists (household_id, sort_order);

CREATE TABLE list_items (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  ${bool('checked', 0)},
  sort_order INTEGER NOT NULL DEFAULT 0,${timestamps}
);
CREATE INDEX list_items_list ON list_items (list_id, sort_order);

CREATE TABLE recipes (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  ${jsonArray('ingredients')},
  ${jsonArray('instructions')},
  image_url TEXT,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'ai_generated', 'imported')),
  ${jsonArray('tags')},${timestamps}
);
CREATE INDEX recipes_household ON recipes (household_id, title);

CREATE TABLE meals (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  date TEXT NOT NULL CHECK (date GLOB ${DATE_GLOB}),
  meal_type TEXT NOT NULL CHECK (meal_type IN ('breakfast', 'lunch', 'dinner', 'snack')),
  title TEXT NOT NULL,
  recipe_id TEXT REFERENCES recipes(id) ON DELETE SET NULL,${timestamps},
  UNIQUE (household_id, date, meal_type)
);
CREATE INDEX meals_recipe ON meals (recipe_id) WHERE recipe_id IS NOT NULL;

CREATE TABLE rewards (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  star_cost INTEGER NOT NULL CHECK (star_cost > 0),
  image_url TEXT,
  ${bool('is_active', 1)},${timestamps}
);
CREATE INDEX rewards_household ON rewards (household_id);

CREATE TABLE reward_redemptions (
  id TEXT PRIMARY KEY,
  -- SET NULL, not CASCADE: deleting a reward must not refund what was spent.
  -- stars_spent is the cost snapshot taken at redemption time; balances read
  -- it, never rewards.star_cost.
  reward_id TEXT REFERENCES rewards(id) ON DELETE SET NULL,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  stars_spent INTEGER NOT NULL CHECK (stars_spent >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  approved_by TEXT REFERENCES members(id) ON DELETE SET NULL,${timestamps}
);
CREATE INDEX reward_redemptions_reward ON reward_redemptions (reward_id) WHERE reward_id IS NOT NULL;
CREATE INDEX reward_redemptions_member ON reward_redemptions (member_id, status);
CREATE INDEX reward_redemptions_approver ON reward_redemptions (approved_by) WHERE approved_by IS NOT NULL;

-- Device-local: one row, never synced.
CREATE TABLE notification_prefs (
  id TEXT PRIMARY KEY DEFAULT 'device' CHECK (id = 'device'),
  ${bool('event_reminders', 1)},
  event_reminder_minutes INTEGER NOT NULL DEFAULT 15 CHECK (event_reminder_minutes >= 0),
  ${bool('task_digest', 1)},
  task_digest_time TEXT NOT NULL DEFAULT '08:00',
  quiet_hours_start TEXT,
  quiet_hours_end TEXT,${timestamps}
);

INSERT INTO kv (key, value) VALUES ('device_id', ${SQL_UUID_V4});
`

/** The synced tables as of v1. Frozen: v1's trigger install must never see later tables. */
const V1_SYNCED_TABLES = [
  'households',
  'members',
  'events',
  'tasks',
  'task_completions',
  'lists',
  'list_items',
  'recipes',
  'meals',
  'rewards',
  'reward_redemptions',
] as const

/** The touched-but-not-logged tables as of v1. Frozen. */
const V1_LOCAL_TOUCHED_TABLES = ['notification_prefs'] as const

/**
 * installSyncTriggers exactly as it was when v1 shipped. Frozen: v1 must keep
 * producing the same triggers even if the live generator changes. Do not
 * edit; a later step that needs different triggers regenerates them itself.
 */
async function installSyncTriggersV1(t: Driver, table: string, log: boolean): Promise<void> {
  const now = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`
  const cols = (await t.all<{ name: string }>(`PRAGMA table_info("${table}")`)).map((c) => c.name)
  const tuple = (alias: 'OLD' | 'NEW') => `(${cols.map((c) => `${alias}."${c}"`).join(', ')})`
  const logRow = (ref: 'NEW' | 'OLD', op: 'I' | 'U' | 'D') =>
    `INSERT INTO change_log (table_name, row_id, op) VALUES ('${table}', ${ref}.id, '${op}');`

  await t.exec(`
DROP TRIGGER IF EXISTS ${table}_ai;
DROP TRIGGER IF EXISTS ${table}_ad;
DROP TRIGGER IF EXISTS ${table}_au;
CREATE TRIGGER ${table}_au AFTER UPDATE ON ${table} FOR EACH ROW
WHEN ${tuple('OLD')} IS NOT ${tuple('NEW')}
BEGIN
  UPDATE ${table} SET updated_at = ${now}
    WHERE id = NEW.id AND NEW.updated_at IS OLD.updated_at;${log ? `\n  ${logRow('NEW', 'U')}` : ''}
END;${
    log
      ? `
CREATE TRIGGER ${table}_ai AFTER INSERT ON ${table} FOR EACH ROW BEGIN
  ${logRow('NEW', 'I')}
END;
CREATE TRIGGER ${table}_ad AFTER DELETE ON ${table} FOR EACH ROW BEGIN
  ${logRow('OLD', 'D')}
END;`
      : ''
  }`)
}

async function installV1Triggers(t: Driver): Promise<void> {
  for (const table of V1_SYNCED_TABLES) await installSyncTriggersV1(t, table, true)
  for (const table of V1_LOCAL_TOUCHED_TABLES) await installSyncTriggersV1(t, table, false)
}

/**
 * v2: pantry items and meal-linked events.
 *
 * events.meal_id is added in place with ADD COLUMN, not a table rebuild:
 * SQLite allows ADD COLUMN with a REFERENCES clause while foreign keys are on
 * as long as the column's default is NULL, and the change only appends to the
 * stored CREATE TABLE text, so no row is copied, deleted or rewritten (no
 * cascade can fire and nothing is logged). Each linked event belongs to one
 * meal (UNIQUE partial index) and is deleted with it (ON DELETE CASCADE, which
 * fires events_ad, so the delete is logged). Only a single event can be
 * linked: CHECK events_meal_single rejects a meal_id on a recurring master or
 * an override (every existing row has meal_id NULL, so it holds on upgrade).
 *
 * pantry_items.quantity is TEXT ("1/2", "a pinch"), which also keeps it within
 * the INTEGER/TEXT types the backup validator accepts. name_key is
 * pantryNameKey(name) (lib/pantry-key.ts), derived by the repository and
 * recomputed by the backup importer, for the (household, name) UNIQUE.
 */
const V2 = `
CREATE TABLE pantry_items (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  quantity TEXT,
  unit TEXT,
  category TEXT,
  expires_on TEXT CHECK (expires_on IS NULL OR expires_on GLOB ${DATE_GLOB}),
  ${bool('is_staple', 0)},${timestamps},
  UNIQUE (household_id, name_key)
);
CREATE INDEX pantry_items_expiry ON pantry_items (household_id, expires_on) WHERE expires_on IS NOT NULL;

ALTER TABLE events ADD COLUMN meal_id TEXT REFERENCES meals(id) ON DELETE CASCADE
  CONSTRAINT events_meal_single CHECK (meal_id IS NULL OR (recurrence_rule IS NULL AND recurrence_parent_id IS NULL));
CREATE UNIQUE INDEX events_meal ON events (meal_id) WHERE meal_id IS NOT NULL;
`

async function installV2Triggers(t: Driver): Promise<void> {
  await installSyncTriggers(t, 'pantry_items')
  // events gained a column: regenerate its no-op guard so it covers meal_id.
  await installSyncTriggers(t, 'events')
}

/**
 * v3: list types (shopping, to-do, other).
 *
 * lists.list_type is added in place with ADD COLUMN, not a table rebuild:
 * SQLite accepts a NOT NULL column with a constant default and a CHECK, and
 * the change only appends to the stored CREATE TABLE text. Existing rows read
 * the default, so every list that existed before v3 becomes a shopping list
 * (today's behaviour). No row is copied, deleted or rewritten, so no cascade
 * fires, no updated_at is touched and nothing is logged.
 *
 * Every list type keeps the checklist behaviour; only shopping lists are
 * offered to flows that send items to a store or groceries (lib/list-types).
 */
const V3 = `
ALTER TABLE lists ADD COLUMN list_type TEXT NOT NULL DEFAULT 'shopping'
  CONSTRAINT lists_list_type CHECK (list_type IN ('shopping', 'todo', 'other'));
`

async function installV3Triggers(t: Driver): Promise<void> {
  // lists gained a column: regenerate its no-op guard so it covers list_type.
  await installSyncTriggers(t, 'lists')
}

/**
 * v4: several members per event and per task (event_members, task_members),
 * as the web app has them (its migration 00026, multi-member events).
 *
 * Two new tables only; no existing table is rebuilt or altered, so no row of
 * an existing table is copied, deleted or rewritten, no cascade fires and no
 * updated_at is touched. The step does not need fkOff.
 *
 * Shape: a TEXT uuid `id` primary key plus UNIQUE (parent, member_id), not a
 * composite primary key. change_log identifies a row by one TEXT id (row_id),
 * installSyncTriggers needs `id` and `updated_at`, the backup validator keys
 * rows by `id`, and the web tables have the same id + UNIQUE pair. The UNIQUE
 * index also serves lookups by parent; a second index serves "by member"
 * (filters, and the FK check when a member is deleted). Both foreign keys
 * cascade: deleting an event, a task or a member removes its join rows, and
 * each removal is logged as a 'D' by the join table's delete trigger.
 *
 * Back-fill: one join row for every event with a member_id and every task
 * with an assigned_member_id, so every existing assignment reads the same
 * through the new tables. The ids are random (like every other id), so two
 * devices that run this step get different ids for the same pair: a future
 * sync engine must apply remote join rows by the (parent, member_id) pair
 * (ON CONFLICT (event_id, member_id) / (task_id, member_id)), not by id.
 *
 * The legacy columns events.member_id and tasks.assigned_member_id STAY, and
 * are KEPT IN SYNC by the repositories (lib/db/repos/assignees.ts), not
 * deprecated. The join table is the source of truth for "who is in this";
 * the legacy column mirrors its primary member (the first id given to
 * setMembers, as the web app's member_id is the first of member_ids), or NULL
 * when there are none. Why keep them in sync until a later cleanup migration
 * drops them:
 *   - Readers not yet converted (the calendar views colour an event by
 *     events.member_id's member; the meal planner and notification code read
 *     the row as a whole) keep working unchanged.
 *   - Rollback: steps are forward-only, but v4 only ADDS tables, so an app
 *     build from before v4 (installed by hand; the App Store does not
 *     downgrade) still opens a v4 database: runMigrations skips every step
 *     at or below user_version, the old code ignores the two new tables and
 *     reads the legacy columns, which hold every primary member. Only the
 *     extra members are invisible to it. (Member changes made by such a build
 *     touch the legacy column alone; the v4 code then still reads the join
 *     table, so a later cleanup migration must reconcile the two before it
 *     drops anything.)
 * Deleting the primary member nulls the legacy column (ON DELETE SET NULL,
 * v1) while the other join rows stay: readers use the join table first and
 * the legacy column only as a fallback, so that never hides a member.
 */
const V4 = `
CREATE TABLE event_members (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,${timestamps},
  UNIQUE (event_id, member_id)
);
CREATE INDEX event_members_member ON event_members (member_id);

CREATE TABLE task_members (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,${timestamps},
  UNIQUE (task_id, member_id)
);
CREATE INDEX task_members_member ON task_members (member_id);
`

/**
 * v4 back-fill and triggers. The back-fill runs before the triggers exist, so
 * it is not logged (runMigrations would delete the rows anyway). A legacy
 * value that names no member (only possible if foreign keys were ever off) is
 * skipped rather than failing the step: a failing step would leave the
 * device stuck at v3 on every launch, and the value stays in the legacy
 * column, so nothing is lost.
 */
async function runV4(t: Driver): Promise<void> {
  await t.exec(`
INSERT INTO event_members (id, event_id, member_id, created_at, updated_at)
  SELECT ${SQL_UUID_V4}, e.id, e.member_id, e.created_at, e.created_at
    FROM events e WHERE e.member_id IN (SELECT id FROM members);
INSERT INTO task_members (id, task_id, member_id, created_at, updated_at)
  SELECT ${SQL_UUID_V4}, t.id, t.assigned_member_id, t.created_at, t.created_at
    FROM tasks t WHERE t.assigned_member_id IN (SELECT id FROM members);
`)
  await installSyncTriggers(t, 'event_members')
  await installSyncTriggers(t, 'task_members')
}

/**
 * v5: photo albums and media (photos, later videos), as the web app has them
 * (its migration 00007, media albums), for the Photos screen and the
 * screensaver (issues #175-#179).
 *
 * Two new tables only; no existing table is rebuilt or altered, so no row of
 * an existing table is copied, deleted or rewritten, no cascade fires and no
 * updated_at is touched. The step does not need fkOff, has no back-fill, and
 * an app build from before v5 still opens a v5 database (it ignores the two
 * tables; deleting the household there still cascades to them).
 *
 * Files: a media row holds a FILE NAME only (media.file_name), never a path or
 * a uri. The file lives in <documents>/photos/<file_name>; the documents
 * folder changes between installs and updates, so the path is resolved at
 * render time (lib/media-files.ts), as reward pictures do. The CHECK below
 * admits only a bare name of safe characters (no '/', no '..'), a second line
 * of defence behind isSafeMediaFileName (lib/media.ts), which also checks the
 * extension. A UNIQUE index on file_name COLLATE NOCASE: two rows never share
 * a file, even on a case-insensitive file system ('A.jpg' and 'a.jpg' are one
 * file there), so deleting one row's file can never take another row's
 * picture. NOCASE folds ASCII only, and the CHECK admits ASCII only.
 *
 * Foreign keys and ON DELETE:
 *   - albums.household_id, media.household_id -> households CASCADE (as
 *     every household-scoped table).
 *   - media.album_id -> albums SET NULL: deleting an album keeps its photos
 *     (they move to "no album", as on the web). The albums repository can
 *     delete them instead, by option, and then removes their files.
 *   - albums.cover_media_id -> media SET NULL: deleting the cover photo
 *     leaves the album without an explicit cover (the repository falls back
 *     to the album's first item). This back-reference makes albums and media
 *     reference each other; backup restore defers foreign key checks to the
 *     end of its transaction, so the table order does not matter for it.
 * The repositories check that an album, its media and its cover share one
 * household (SQL cannot express that with SET NULL).
 *
 * Columns: type 'photo' or 'video' (#179); width/height in pixels, NULL when
 * unknown; duration_seconds for videos only; taken_at is when the picture was
 * taken (ISO-8601 UTC with millis and Z, like every timestamp; NULL when the
 * picture has no date), created_at is when it was added; caption is optional
 * free text; sort_order orders an album (and an album list) by hand.
 */
const ISO_UTC_GLOB = `'${D}${D}${D}${D}-${D}${D}-${D}${D}T${D}${D}:${D}${D}:${D}${D}.${D}${D}${D}Z'`
const V5 = `
CREATE TABLE albums (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  ${bool('is_screensaver', 0)},
  sort_order INTEGER NOT NULL DEFAULT 0,
  cover_media_id TEXT REFERENCES media(id) ON DELETE SET NULL,${timestamps}
);
CREATE INDEX albums_household ON albums (household_id, sort_order);
CREATE INDEX albums_cover ON albums (cover_media_id) WHERE cover_media_id IS NOT NULL;

CREATE TABLE media (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  album_id TEXT REFERENCES albums(id) ON DELETE SET NULL,
  type TEXT NOT NULL DEFAULT 'photo' CHECK (type IN ('photo', 'video')),
  file_name TEXT NOT NULL
    CHECK (length(file_name) BETWEEN 1 AND 121 AND file_name GLOB '[A-Za-z0-9]*'
      AND file_name NOT GLOB '*[^A-Za-z0-9._-]*' AND instr(file_name, '..') = 0),
  width INTEGER CHECK (width IS NULL OR width > 0),
  height INTEGER CHECK (height IS NULL OR height > 0),
  duration_seconds INTEGER CHECK (duration_seconds IS NULL OR (type = 'video' AND duration_seconds >= 0)),
  taken_at TEXT CHECK (taken_at IS NULL OR taken_at GLOB ${ISO_UTC_GLOB}),
  caption TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,${timestamps}
);
CREATE UNIQUE INDEX media_file_name ON media (file_name COLLATE NOCASE);
CREATE INDEX media_household_taken ON media (household_id, taken_at);
CREATE INDEX media_album ON media (album_id, sort_order) WHERE album_id IS NOT NULL;
`

async function installV5Triggers(t: Driver): Promise<void> {
  await installSyncTriggers(t, 'albums')
  await installSyncTriggers(t, 'media')
}

/**
 * v6: recipes.source_url, the web page a recipe was imported from (#148).
 *
 * Added in place with ADD COLUMN, not a table rebuild: the column is nullable
 * with no default, so SQLite only appends to the stored CREATE TABLE text and
 * no row is copied, deleted or rewritten by the ALTER (no cascade fires, the
 * step does not need fkOff). The CHECK is a second line of defence behind the
 * repository's validation (lib/recipe-source-url.ts): NULL, or 1 to 2048
 * characters starting with http:// or https:// (any case). Every existing row
 * is NULL when the column is added, so the CHECK holds on upgrade. An app
 * build from before v6 still opens a v6 database: it selects * and drops the
 * unknown column (rows.ts decodeRow), and its updates leave the column alone.
 *
 * Back-fill: the web-link importer (#204) shipped before this column and put
 * the address on the description's LAST line as `Source: <address>`. For
 * every recipe whose description ends with such a line, and whose address
 * passes the frozen rule below, source_url is set to that address. The
 * description is NOT changed: it is free text the family may have edited, an
 * older build or a v5 backup still shows the link there, and removing text
 * cannot be undone, whereas a duplicated line is harmless and can be deleted
 * by hand. The source column ('imported' or not) is not consulted: the match
 * is only ever additive, and a hand-typed line of the same shape means the
 * same thing.
 *
 * The back-fill must not bump updated_at or log: every device runs the same
 * step on the same data. recipes_au is dropped before the UPDATE and
 * recreated by installSyncTriggers afterwards (which must run anyway so the
 * no-op guard covers source_url); the runner also deletes any change_log row
 * a step writes.
 */
const V6 = `
ALTER TABLE recipes ADD COLUMN source_url TEXT
  CONSTRAINT recipes_source_url CHECK (source_url IS NULL OR (length(source_url) BETWEEN 1 AND 2048
    AND (lower(substr(source_url, 1, 7)) = 'http://' OR lower(substr(source_url, 1, 8)) = 'https://')));
`

/**
 * The address rule of the v6 back-fill, frozen with the step (do not import
 * the app's validator here: a later change to it must not change what this
 * shipped step does). http(s), a host, no whitespace, no C0 or C1 control
 * characters, no user name or password, at most 2048 characters. Every value
 * it admits also passes the app's isValidSourceUrl (a test checks), so a
 * back-filled link is never refused when the recipe is saved again.
 */
const V6_SOURCE_LINE = /(?:^|\n)Source: ([^\n]*)$/
const V6_URL = /^https?:\/\/[^\s/?#@\\]+(?:[/?#][^\s]*)?$/i
// eslint-disable-next-line no-control-regex
const V6_CONTROL = /[\u0000-\u001f\u007f-\u009f]/

/** The address on a description's last `Source: ` line, or null. Exported for tests only. */
export function v6SourceFromDescription(description: unknown): string | null {
  if (typeof description !== 'string') return null
  const m = V6_SOURCE_LINE.exec(description.replace(/\r\n/g, '\n').replace(/\s+$/, ''))
  if (!m) return null
  const url = m[1].trim()
  if (url.length === 0 || url.length > 2048 || V6_CONTROL.test(url) || !V6_URL.test(url)) return null
  return url
}

async function runV6(t: Driver): Promise<void> {
  await t.exec('DROP TRIGGER IF EXISTS recipes_au')
  const rows = await t.all<{ id: string; description: string }>(
    `SELECT id, description FROM recipes WHERE description LIKE '%Source: %' ORDER BY id`
  )
  for (const r of rows) {
    const url = v6SourceFromDescription(r.description)
    // The WHERE repeats the column CHECK, so a value it would refuse is
    // skipped (the row keeps NULL) instead of aborting the step and leaving
    // the device stuck at v5 on every launch.
    if (url !== null) {
      await t.run(
        `UPDATE recipes SET source_url = ? WHERE id = ? AND length(?) BETWEEN 1 AND 2048
           AND (lower(substr(?, 1, 7)) = 'http://' OR lower(substr(?, 1, 8)) = 'https://')`,
        [url, r.id, url, url, url]
      )
    }
  }
  // recipes gained a column: regenerate its triggers so the guard covers source_url.
  await installSyncTriggers(t, 'recipes')
}

/**
 * v7: task_completions.completed_by, the member who marked the chore done
 * (#219). member_id is who earns the stars; completed_by is who tapped Mark
 * Done. They differ when a parent uses "Mark done for…" (#218) to credit a
 * child, so the history can say "Marked done by Mom": the audit trail rewards
 * already have in reward_redemptions.approved_by.
 *
 * Added in place with ADD COLUMN, not a table rebuild: the column is nullable
 * with no default, so SQLite allows the REFERENCES clause while foreign keys
 * are on and only appends to the stored CREATE TABLE text. No row is copied,
 * deleted or rewritten, no cascade fires, no updated_at is touched, and the
 * step does not need fkOff.
 *
 * No back-fill: who completed an existing row was never recorded, and a guess
 * (say, "the member themselves") would put a false statement in the family's
 * audit trail. Existing rows keep NULL, which the app shows as nothing.
 *
 * ON DELETE SET NULL, as approved_by: members are soft-deleted (deleted_at),
 * so a former member stays named in the history; only a hard delete (erasing
 * the household) clears the column, and that deletes the completion anyway.
 * The partial index serves the FK check when a member row is deleted.
 *
 * An app build from before v7 still opens a v7 database: it selects * and
 * drops the unknown column (rows.ts decodeRow), and its inserts leave it NULL.
 */
const V7 = `
ALTER TABLE task_completions ADD COLUMN completed_by TEXT REFERENCES members(id) ON DELETE SET NULL;
CREATE INDEX task_completions_completed_by ON task_completions (completed_by) WHERE completed_by IS NOT NULL;
`

async function installV7Triggers(t: Driver): Promise<void> {
  // task_completions gained a column: regenerate its triggers so the no-op
  // guard covers completed_by.
  await installSyncTriggers(t, 'task_completions')
}

/** Ordered, append-only. */
export const MIGRATIONS: readonly Migration[] = [
  { v: 1, name: 'initial', sql: V1, run: installV1Triggers },
  { v: 2, name: 'pantry_and_meal_events', sql: V2, run: installV2Triggers },
  { v: 3, name: 'list_types', sql: V3, run: installV3Triggers },
  { v: 4, name: 'multi_member', sql: V4, run: runV4 },
  { v: 5, name: 'photos', sql: V5, run: installV5Triggers },
  { v: 6, name: 'recipe_source_url', sql: V6, run: runV6 },
  { v: 7, name: 'completion_completed_by', sql: V7, run: installV7Triggers },
]

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].v

/** Highest change_log seq, or null when the table does not exist yet. */
async function changeLogHighWater(t: Driver): Promise<number | null> {
  const exists = await t.get(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'change_log'`)
  if (!exists) return null
  const row = await t.get<{ seq: number }>(`SELECT coalesce(max(seq), 0) AS seq FROM change_log`)
  return row?.seq ?? 0
}

/** 'v2 (pantry_and_meal_events)', or 'v2' for an unnamed step. */
const stepLabel = (step: Migration) => (step.name ? `v${step.v} (${step.name})` : `v${step.v}`)

async function applyStep(d: Driver, step: Migration): Promise<void> {
  if (step.fkOff) await d.exec('PRAGMA foreign_keys = OFF')
  try {
    await d.tx(async (t) => {
      const highWater = await changeLogHighWater(t)
      if (step.sql) await t.exec(step.sql)
      if (step.run) await step.run(t)
      if (step.fkOff) {
        const violations = await t.all<Record<string, unknown>>('PRAGMA foreign_key_check')
        if (violations.length > 0) {
          throw new Error(
            `Migration ${stepLabel(step)} left ${violations.length} foreign key violation(s), first: ${JSON.stringify(violations[0])}`
          )
        }
      }
      if (highWater !== null) await t.run('DELETE FROM change_log WHERE seq > ?', [highWater])
      // Integer literal, not user input: PRAGMA does not take bound params.
      await t.exec(`PRAGMA user_version = ${Math.trunc(step.v)}`)
    })
  } finally {
    if (step.fkOff) await d.exec('PRAGMA foreign_keys = ON')
  }
}

/**
 * Bring the database up to the newest version. Idempotent: an up-to-date
 * database costs one PRAGMA read. Returns the resulting user_version.
 */
export async function runMigrations(d: Driver, migrations: readonly Migration[] = MIGRATIONS): Promise<number> {
  const row = await d.get<{ user_version: number }>('PRAGMA user_version')
  let current = row?.user_version ?? 0

  for (const step of migrations) {
    if (step.v <= current) continue
    if (step.v !== current + 1) {
      throw new Error(`Migration gap: database at v${current}, next step is v${step.v}`)
    }
    try {
      await applyStep(d, step)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message.startsWith(`Migration ${stepLabel(step)} `)) throw err
      throw new Error(`Migration ${stepLabel(step)} failed: ${message}`, { cause: err })
    }
    current = step.v
  }
  return current
}

/** change_log size above which `compactChangeLog` does any work. */
export const CHANGE_LOG_COMPACT_THRESHOLD = 5000

/**
 * Keep only the latest change_log row per (table_name, row_id); surviving
 * rows keep their seq, so the log stays in order. A no-op (one COUNT) while
 * the log has at most `threshold` rows. Resolves the number of rows removed.
 *
 * Safe whenever no sync push is in flight (it runs at startup, before sync).
 */
export async function compactChangeLog(
  d: Driver,
  opts: { threshold?: number } = {}
): Promise<number> {
  const threshold = opts.threshold ?? CHANGE_LOG_COMPACT_THRESHOLD
  const row = await d.get<{ n: number }>('SELECT count(*) AS n FROM change_log')
  if (!row || row.n <= threshold) return 0
  const { changes } = await d.run(
    `DELETE FROM change_log
      WHERE seq NOT IN (SELECT max(seq) FROM change_log GROUP BY table_name, row_id)`
  )
  return changes
}
