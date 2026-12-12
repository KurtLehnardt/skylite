/**
 * Backup, restore and erase-all for the local database (openslate.db).
 *
 * A backup is one JSON document:
 *
 *   { format: 'openslate-backup', schemaVersion, appVersion, exportedAt,
 *     tables: { households: [...rows], members: [...], ..., kv: [...] } }
 *
 * Rows are the raw SQLite rows (booleans as 0/1, JSON columns as TEXT), so a
 * restore writes back exactly what was read. schemaVersion is the backup's
 * format number: the schema version that wrote it (7 since
 * task_completions.completed_by). An older backup is upgraded step by step
 * (BACKUP_UPGRADES); a newer one is refused before anything is changed.
 *
 * What is NOT in a backup:
 *   - change_log: it is this device's pending-sync state, not user data.
 *   - notification_prefs: device-only settings (whether THIS iPad reminds,
 *     its quiet hours); a restore keeps the device's own row.
 *   - Photo and video FILES (albums and media, v5). A backup carries the media
 *     rows, which hold a file name only (media.file_name), never the picture
 *     itself, the same rule as reward pictures (rewards.image_url 'file:').
 *     Copying every photo into one JSON document would make backups too large
 *     to share or restore. With Settings > Backup > Include photos (issue
 *     #207, off by default) the backup is instead a tar archive holding this
 *     JSON plus the files, streamed file to file (lib/backup/archive.ts); this
 *     module only ever sees the JSON part. A restore onto another device (or after the files
 *     were lost) brings back the albums, captions and order, and each row
 *     whose file is missing shows a placeholder (lib/media-files.ts
 *     mediaFileUri resolves null); nothing fails. After a restore the app
 *     first moves back from photos-trash every file a restored row names,
 *     then MOVES every file in photos/ that no restored row names to
 *     photos-trash, where it is kept for 30 days in case a newer backup is
 *     restored (lib/backup/orphan-files.ts). Photo files are never deleted
 *     by a restore; reward pictures no reward names are.
 *   - Any PIN material: the PIN record, lockout state and reset audit live in
 *     SecureStore (SECURE_KEYS in ./kv) and are never read here. A restore and
 *     an erase both wipe SECURE_KEYS, so the PIN has to be set again.
 *   - Device-specific kv keys. Only BACKUP_KV_KEYS (current_member_id, the
 *     "who am I" choice, so a restored iPad opens as the same person) are
 *     exported or restored. device_id (sync identity of THIS device),
 *     secure_reset_done / secure_reset_pending (THIS Keychain's state),
 *     last_backup_at (when THIS device last backed up) and backgrounded_at
 *     (THIS device's session state) are excluded on export and ignored on
 *     import. onboarding_complete is not carried either: a restore always
 *     sets it, because a backup must contain a household. Any kv key a later
 *     task adds stays out of backups until it is added to BACKUP_KV_KEYS.
 *
 * Restore and change_log: a restore is a full local rewrite. The sync triggers
 * stay on, so change_log gets a 'D' for every row that was replaced and an 'I'
 * for every restored row. Collapsed per row (as compactChangeLog and the
 * future sync engine do), that is exactly "make the cloud match this backup":
 * rows present in the backup are upserted, rows only in the old data are
 * deleted. Suspending the triggers and clearing change_log instead would
 * silently drop both the deletions and any edits not yet pushed, leaving the
 * cloud and the device disagreeing with nothing left to reconcile them.
 *
 * Erase and change_log: eraseAll clears change_log after deleting. The device
 * is starting over (back to onboarding); it must never push "delete the whole
 * household" to a shared cloud copy that other devices still use.
 *
 * Keychain: restore and erase set kv secure_reset_pending INSIDE their
 * transaction, then run ensureFreshInstallSecureReset (which honours it).
 * If the app dies or the Keychain is locked after the commit, the wipe is
 * retried at the next launch and before any PIN write (assertSecureReady).
 */
import { assertTimeZone } from './repos/households'
import { isWallClock } from '../wallclock'
import { isDateKey, pantryNameKey } from '../pantry-key'
import { INGREDIENT_KEY_VERSION } from '@skylite/shared'
import { foldDuplicates, type PantryFields } from './pantry-keys'
import { isListType } from '../list-types'
import { MAX_CAPTION_CHARS, MAX_MEDIA_ITEMS, isIsoUtc, isMediaType, isSafeMediaFileName } from '../media'
import { generateId } from '../utils'
import { emitAll } from './bus'
import type { Driver, SqlParams, SqlValue } from './driver'
import { KV_KEYS, ensureFreshInstallSecureReset } from './kv'
import { LOCAL_TOUCHED_TABLES, SCHEMA_VERSION, SYNCED_TABLES, v6SourceFromDescription } from './migrations'
import { isStorableSourceUrl, MAX_SOURCE_URL_CHARS } from '../recipe-source-url'

export const BACKUP_FORMAT = 'openslate-backup'

/**
 * Every table a backup carries, parents before children (foreign-key order).
 * Inserts run in this order and deletes in reverse, so events (which
 * references meals through meal_id since v2) comes after meals. events also
 * references itself (recurrence_parent_id); the import defers FK checks to the
 * end of its transaction, so the order of rows inside a table does not matter.
 * event_members and task_members (v4) come next: they reference events, tasks
 * and members. albums and media (v5) come last. They reference each other
 * (media.album_id, and the cover albums.cover_media_id); the import defers FK
 * checks, so that is fine, and a delete in reverse order removes media first,
 * which nulls the covers of albums deleted right after.
 */
export const BACKUP_TABLES = SYNCED_TABLES
export type BackupTable = (typeof BACKUP_TABLES)[number]

/** Device-only tables: never in a backup, kept by a restore, wiped by eraseAll. */
export const DEVICE_ONLY_TABLES = LOCAL_TOUCHED_TABLES

/** kv keys that travel with a backup. See the header comment. */
export const BACKUP_KV_KEYS = [KV_KEYS.currentMemberId] as const

/** Upper bound on the backup text the importer will parse (characters). */
export const MAX_BACKUP_CHARS = 16 * 1024 * 1024
/** Upper bound on rows in any one table (the v4 join tables have their own). */
export const MAX_ROWS_PER_TABLE = 50_000
/**
 * Upper bound on rows across the whole backup, join tables not counted: a
 * household near the limits with a few members per event or task must not
 * have its backup refused because of the join rows (MAX_BACKUP_CHARS still
 * bounds the file as a whole).
 */
export const MAX_TOTAL_ROWS = 100_000
/** Upper bound on rows in each v4 join table (event_members, task_members). */
export const MAX_JOIN_ROWS_PER_TABLE = 10 * MAX_ROWS_PER_TABLE
/**
 * Upper bound on media rows (v5). Not counted toward MAX_TOTAL_ROWS, so a
 * large photo library never makes the rest of a backup unrestorable; the
 * media repository refuses to add more than this, so every backup it can
 * produce restores.
 */
export const MAX_MEDIA_ROWS = MAX_MEDIA_ITEMS
/** Largest accepted events.reminder_minutes: four weeks. */
export const MAX_REMINDER_MINUTES = 4 * 7 * 24 * 60

export type BackupRow = Record<string, string | number | null>
type BackupTables = Partial<Record<BackupTable | 'kv', BackupRow[]>>

export interface BackupFile {
  format: typeof BACKUP_FORMAT
  schemaVersion: number
  appVersion: string
  /** UTC ISO-8601. */
  exportedAt: string
  tables: BackupTables
}

export type BackupCounts = Record<BackupTable | 'kv', number>

/**
 * A backup that passed validateBackup. importBackup accepts it as-is (no
 * second validation pass); anything else is validated first.
 */
export interface ValidatedBackup {
  backup: BackupFile
  counts: BackupCounts
  /** Free-text values (names, titles, notes) that had a NUL character stripped; see FREE_TEXT_COLUMNS. */
  strippedFields: number
}
const validated = new WeakSet<object>()

/** Thrown for any backup the importer refuses. `message` is fit to show the user. */
export class BackupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackupError'
  }
}

/**
 * Backup upgrades, one per schema version: BACKUP_UPGRADES[v] turns the
 * tables of a backup written at version v-1 into version v's shape (v1, the
 * first, is the identity). A backup at version n is upgraded with every step
 * n+1..SCHEMA_VERSION before validation. Every migration MUST add its entry
 * here (a unit test checks); versions with no entry are rejected.
 */
export const BACKUP_UPGRADES: Readonly<Record<number, (tables: Record<string, unknown>) => Record<string, unknown>>> = {
  1: (tables) => tables,
  // v2 added pantry_items and events.meal_id. A v1 backup has neither: the
  // missing table restores as empty and the missing column as NULL (an
  // unlinked event), which is exactly what v1 data means. Nothing to rewrite.
  2: (tables) => tables,
  // v3 added lists.list_type. A v1 or v2 backup has no such column: its lists
  // restore with the column default, 'shopping', which is what every list was
  // before v3 (the same thing the v3 migration does to an installed database).
  // Nothing to rewrite.
  3: (tables) => tables,
  // v4 added event_members and task_members, the full member set of an event
  // or a task. A v1-v3 backup has neither table, only the single member in
  // events.member_id / tasks.assigned_member_id. Without a rewrite those
  // assignments would restore into the legacy columns only, so the step adds
  // one join row per assigned event and task: exactly what the v4 migration
  // back-fills on an installed database. Rows are only read when they have the
  // expected shape; anything else is left for validateBackup to reject.
  4: (tables) => withLegacyMembersJoined(tables),
  // v5 added albums and media. A v1-v4 backup has neither: both restore as
  // empty, which is what that data means (the device had no photos). The
  // orphan sweep after the restore then removes any photo files left on this
  // device from before. Nothing to rewrite.
  5: (tables) => tables,
  // v6 added recipes.source_url. A v1-v5 backup has no such column; its
  // recipes restore with NULL, except that a recipe whose description ends
  // with a "Source: <address>" line (the web-link importer, #204, wrote the
  // address there before the column existed) gets that address, by the same
  // frozen rule as the v6 migration, so a restored backup reads exactly like
  // an upgraded device. The description is kept as it is.
  6: (tables) => withSourceUrlBackfilled(tables),
  // v7 added task_completions.completed_by (who marked the chore done). A
  // v1-v6 backup has no such column, and who completed those chores was never
  // recorded, so every completion restores with NULL: no guess, exactly what
  // the v7 migration leaves on an upgraded device.
  7: (tables) => withCompletedByNull(tables),
}

/**
 * The v7 upgrade: every task_completions row that has no completed_by column
 * yet gets it as NULL. Every row, not only some: validateBackup requires all
 * rows of a table to carry the same columns (the v6 lesson), and a row that
 * already has the column (a hand edit) is kept as it is. Rows are only read
 * when they have the expected shape; anything else is left for validateBackup.
 */
function withCompletedByNull(tables: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(tables.task_completions)) return tables
  return {
    ...tables,
    task_completions: tables.task_completions.map((row: unknown) =>
      !isPlainObject(row) || has(row, 'completed_by') ? row : { ...row, completed_by: null }
    ),
  }
}

/**
 * The v6 upgrade: every recipe row that has no source_url column yet gets one,
 * the address on the description's last `Source: ` line or NULL. Rows are only read when
 * they have the expected shape; anything else is left for validateBackup.
 */
function withSourceUrlBackfilled(tables: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(tables.recipes)) return tables
  return {
    ...tables,
    recipes: tables.recipes.map((row: unknown) => {
      // Every row gets the column (NULL when nothing matches): validateBackup
      // requires all rows of a table to carry the same columns.
      if (!isPlainObject(row) || has(row, 'source_url')) return row
      return { ...row, source_url: v6SourceFromDescription(row.description) }
    }),
  }
}

/**
 * One join row for every event and task whose legacy single-member column
 * names a member that has no join row yet. For a v1-v3 backup that is the
 * v4 back-fill; validateBackup also runs it on every backup, so a v4 backup
 * whose legacy column was changed without its join rows (an app build from
 * before v4 restored onto, or a hand edit) restores reconciled, the same
 * rule the repositories apply on read (lib/db/repos/assignees.ts).
 * Idempotent.
 */
function withLegacyMembersJoined(tables: Record<string, unknown>): Record<string, unknown> {
  return {
    ...tables,
    event_members: backfillMembers(tables.events, 'member_id', 'event_id', tables.event_members),
    task_members: backfillMembers(tables.tasks, 'assigned_member_id', 'task_id', tables.task_members),
  }
}

/**
 * Join rows for the v4 upgrade: one { id, parentKey, member_id } per parent
 * row whose `legacyCol` is a string, after any rows `existing` already holds
 * (kept as they are). A parent list that is not an array is returned as-is.
 */
function backfillMembers(
  parents: unknown,
  legacyCol: string,
  parentKey: 'event_id' | 'task_id',
  existing: unknown
): unknown {
  if (existing !== undefined && !Array.isArray(existing)) return existing
  const out: unknown[] = Array.isArray(existing) ? [...existing] : []
  if (!Array.isArray(parents)) return out
  const seen = new Set(
    out.filter(isPlainObject).map((r) => JSON.stringify([r[parentKey], r.member_id]))
  )
  for (const p of parents) {
    if (!isPlainObject(p) || typeof p.id !== 'string' || typeof p[legacyCol] !== 'string') continue
    const pair = JSON.stringify([p.id, p[legacyCol]])
    if (seen.has(pair)) continue
    seen.add(pair)
    const row: Record<string, unknown> = { id: generateId(), [parentKey]: p.id, member_id: p[legacyCol] }
    if (typeof p.created_at === 'string') {
      row.created_at = p.created_at
      row.updated_at = p.created_at
    }
    out.push(row)
  }
  return out
}

/** Join tables: the parent column of each, for the duplicate-pair check. */
const JOIN_PARENT: Readonly<Record<string, 'event_id' | 'task_id'>> = {
  event_members: 'event_id',
  task_members: 'task_id',
}

const quoteIdent = (name: string) => `"${name}"`

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

interface ColumnInfo {
  name: string
  type: string
}

/** Columns of `table`, read from the live schema. `table` must come from BACKUP_TABLES/kv. */
async function columnsOf(d: Driver, table: BackupTable | 'kv'): Promise<Map<string, ColumnInfo>> {
  const rows = await d.all<ColumnInfo>(`PRAGMA table_info(${quoteIdent(table)})`)
  return new Map(rows.map((r) => [r.name, { name: r.name, type: r.type.toUpperCase() }]))
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export interface ExportOptions {
  appVersion?: string
  now?: Date
}

/** A row whose reference names a row that does not exist (PRAGMA foreign_key_check). */
export interface DanglingReference {
  table: string
  /** The row's id. */
  id: string
  column: string
  /** The table it should point into. */
  parent: string
  /** The column allows NULL, so the export can clear it. */
  nullable: boolean
}

/**
 * Every broken reference in the backed-up tables, from PRAGMA
 * foreign_key_check. Only possible if foreign keys were ever off (an old
 * build, a hand edit), but a backup that carried one would fail to restore.
 */
export async function danglingReferences(t: Driver): Promise<DanglingReference[]> {
  const found = await t.all<{ table: string; rowid: number | null; parent: string; fkid: number }>('PRAGMA foreign_key_check')
  if (found.length === 0) return []
  const known = new Set<string>(BACKUP_TABLES)
  const fkCache = new Map<string, { id: number; from: string }[]>()
  const notNull = new Map<string, Set<string>>()
  const out: DanglingReference[] = []
  for (const f of found) {
    // Table names come from SQLite itself, checked against the whitelist before use.
    if (!known.has(f.table) || f.rowid === null) continue
    if (!fkCache.has(f.table)) {
      fkCache.set(f.table, await t.all<{ id: number; from: string }>(`PRAGMA foreign_key_list(${quoteIdent(f.table)})`))
      const cols = await t.all<{ name: string; notnull: number }>(`PRAGMA table_info(${quoteIdent(f.table)})`)
      notNull.set(f.table, new Set(cols.filter((c) => c.notnull === 1).map((c) => c.name)))
    }
    const column = fkCache.get(f.table)!.find((k) => k.id === f.fkid)?.from
    const row = await t.get<{ id: string }>(`SELECT id FROM ${quoteIdent(f.table)} WHERE rowid = ?`, [f.rowid])
    if (!column || !row) continue
    out.push({ table: f.table, id: row.id, column, parent: f.parent, nullable: !notNull.get(f.table)!.has(column) })
  }
  return out
}

export interface ExportResult {
  backup: BackupFile
  /** Nullable references to missing rows, cleared in the backup (the device's data is unchanged). */
  nulledReferences: number
  /** References to missing rows that cannot be cleared: such a backup cannot be restored. */
  brokenReferences: DanglingReference[]
}

/**
 * Read every backed-up table in one transaction (a consistent snapshot) into
 * a BackupFile, with PRAGMA foreign_key_check in the same snapshot. A
 * reference to a missing row in a column that allows NULL (a completion's
 * task, a cover photo, an event's series) is cleared in the BACKUP, so the
 * restore does not fail on it; the device's own data is not changed. One in
 * a required column is reported in brokenReferences (assertRestorable then
 * refuses the backup). Never touches SecureStore.
 */
export async function exportBackup(d: Driver, opts: ExportOptions = {}): Promise<ExportResult> {
  const { tables, dangling } = await d.tx(async (t) => {
    const out: BackupTables = {}
    for (const table of BACKUP_TABLES) {
      out[table] = await t.all<BackupRow>(`SELECT * FROM ${quoteIdent(table)} ORDER BY rowid`)
    }
    const placeholders = BACKUP_KV_KEYS.map(() => '?').join(', ')
    out.kv = await t.all<BackupRow>(
      `SELECT key, value FROM kv WHERE key IN (${placeholders}) ORDER BY key`,
      BACKUP_KV_KEYS
    )
    return { tables: out, dangling: await danglingReferences(t) }
  })
  let nulledReferences = 0
  const brokenReferences: DanglingReference[] = []
  for (const ref of dangling) {
    if (!ref.nullable) {
      brokenReferences.push(ref)
      continue
    }
    const row = tables[ref.table as BackupTable]?.find((r) => r.id === ref.id)
    if (row && row[ref.column] !== null) {
      row[ref.column] = null
      nulledReferences++
    }
  }
  return {
    backup: {
      format: BACKUP_FORMAT,
      schemaVersion: SCHEMA_VERSION,
      appVersion: opts.appVersion ?? 'unknown',
      exportedAt: (opts.now ?? new Date()).toISOString(),
      tables,
    },
    nulledReferences,
    brokenReferences,
  }
}

/** exportBackup's file alone (dangling nullable references cleared). */
export async function exportJson(d: Driver, opts: ExportOptions = {}): Promise<BackupFile> {
  return (await exportBackup(d, opts)).backup
}

/** Size of `text` in UTF-8 bytes (the size of the backup file), without allocating a copy. */
export function utf8Length(text: string): number {
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        n += 4
        i++
      } else n += 3
    } else n += 3
  }
  return n
}

export const BACKUP_TOO_LARGE_MESSAGE =
  'This backup would be too large to restore (more than 16 MB), so it was not made. Delete old events, lists, ' +
  'photos or other things you no longer need, then try again.'

const REPORT_THIS = 'Please report this with More > Report an issue.'

/**
 * Refuse a backup this app could not restore, before it is saved or shared,
 * so no family keeps a backup that fails when they need it:
 *   - no reference to a missing row in a required column (exportBackup's
 *     PRAGMA foreign_key_check; nullable ones were cleared in the backup),
 *   - the file (UTF-8 bytes, which the restore picker compares with
 *     MAX_BACKUP_CHARS, and never fewer than the characters the importer
 *     counts) must fit,
 *   - the backup must pass validateBackup (row limits, file names, captions).
 * CHECK, NOT NULL and UNIQUE hold already: the rows come from the database
 * that enforces them. Throws BackupError with a message fit to show.
 */
export async function assertRestorable(d: Driver, exported: ExportResult, text: string): Promise<void> {
  const { backup, brokenReferences } = exported
  if (brokenReferences.length > 0) {
    const first = brokenReferences[0]
    throw new BackupError(
      `This backup was not made because some data on this iPad is damaged: ${brokenReferences.length} ` +
        `broken link(s), first in ${first.table}.${first.column} (to ${first.parent}). ${REPORT_THIS}`
    )
  }
  if (utf8Length(text) > MAX_BACKUP_CHARS) throw new BackupError(BACKUP_TOO_LARGE_MESSAGE)
  try {
    await validateBackup(d, backup)
  } catch (err) {
    if (!(err instanceof BackupError)) throw err
    throw new BackupError(
      `This backup could not be restored, so it was not made (${err.message.replace(/\.$/, '')}). ${REPORT_THIS}`
    )
  }
}

/** File name for a backup taken at `now`, e.g. openslate-backup-2026-12-05.json. */
export function backupFileName(now: Date = new Date()): string {
  return `${BACKUP_FORMAT}-${now.toISOString().slice(0, 10)}.json`
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const damaged = (what: string) => new BackupError(`This backup is damaged: ${what}.`)

/**
 * The free-text columns, where a NUL character (U+0000) is stripped instead of
 * failing the restore: the driver refuses NUL in bound text (iOS would cut the
 * value at it), and a stray NUL in a name or a note is not worth losing the
 * whole backup. Every other text column (ids, keys, dates and times, enums,
 * JSON, urls, colors, zones) must not contain NUL: stripping there would
 * change what the value means, so the backup is refused as damaged.
 */
const FREE_TEXT_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  households: ['name'],
  members: ['name'],
  events: ['title', 'description', 'location'],
  tasks: ['title', 'description', 'category'],
  lists: ['name'],
  list_items: ['text'],
  recipes: ['title', 'description'],
  meals: ['title'],
  rewards: ['title', 'description'],
  pantry_items: ['name', 'quantity', 'unit', 'category'],
  albums: ['title'],
  media: ['caption'],
}

/** Storage-class check against the column's declared type. `onStrip` is told about each NUL-stripped value. */
function checkType(table: string, col: ColumnInfo, v: unknown, onStrip: () => void): string | number | null {
  if (v === null) return null
  if (col.type === 'INTEGER') {
    if (typeof v === 'number' && Number.isSafeInteger(v)) return v
    throw damaged(`${table}.${col.name} must be a whole number`)
  }
  if (col.type === 'TEXT') {
    if (typeof v !== 'string') throw damaged(`${table}.${col.name} must be text`)
    if (!v.includes('\u0000')) return v
    if (!FREE_TEXT_COLUMNS[table]?.includes(col.name)) throw damaged(`${table}.${col.name} contains a NUL character`)
    onStrip()
    return v.replaceAll('\u0000', '')
  }
  // No other declared types exist in the schema; refuse rather than guess.
  throw damaged(`${table}.${col.name} has an unsupported type`)
}

/** Rules the SQL CHECKs do not cover. */
function checkSemantics(table: string, row: BackupRow): void {
  if (table === 'pantry_items') {
    if (has(row, 'expires_on') && row.expires_on !== null && !isDateKey(row.expires_on)) {
      throw damaged('a pantry item has an invalid expiry date')
    }
    // name_key is always recomputed from name (the file's value is ignored),
    // so a restored pantry follows this app's normaliser.
    if (typeof row.name !== 'string') throw damaged('a pantry item has no name')
    const key = pantryNameKey(row.name)
    if (key === '') throw damaged('a pantry item has an empty name')
    row.name_key = key
  }
  if (table === 'media') {
    // The file name is joined to the photos folder: only a bare, known name
    // whose extension matches the type ever gets that far. Every media row
    // has a file name (NOT NULL; a missing one is left to SQLite to reject).
    // A row without a type column gets the default, 'photo'; an unknown type
    // is left to the CHECK.
    const type = has(row, 'type') ? row.type : 'photo'
    if (has(row, 'file_name') && !isSafeMediaFileName(row.file_name, isMediaType(type) ? type : undefined)) {
      throw damaged('a photo has an invalid file name')
    }
    if (has(row, 'taken_at') && row.taken_at !== null && !isIsoUtc(row.taken_at)) {
      throw damaged('a photo has an invalid date')
    }
    if (typeof row.caption === 'string' && row.caption.length > MAX_CAPTION_CHARS) {
      throw damaged(`a photo caption is longer than ${MAX_CAPTION_CHARS} characters`)
    }
  }
  // A source link must meet the schema's rule (http:// or https://, at most
  // MAX_SOURCE_URL_CHARS), checked here so the message is clear. It is not
  // free text, so a NUL in it refuses the backup (checkType) rather than being
  // stripped. The stricter app rule (no spaces or credentials) is not applied:
  // every row the database accepted must back up and restore.
  if (table === 'recipes' && has(row, 'source_url') && row.source_url !== null) {
    if (typeof row.source_url === 'string' && row.source_url.length > MAX_SOURCE_URL_CHARS) {
      throw damaged(`a recipe source link is longer than ${MAX_SOURCE_URL_CHARS} characters`)
    }
    if (!isStorableSourceUrl(row.source_url)) throw damaged('a recipe has an invalid source link')
  }
  if (table === 'lists' && has(row, 'list_type') && !isListType(row.list_type)) {
    throw damaged('a list has an unknown type')
  }
  if (table === 'households' && has(row, 'timezone')) {
    try {
      assertTimeZone(row.timezone)
    } catch {
      throw damaged('the household timezone is not a valid timezone')
    }
  }
  if (table === 'events') {
    const r = row.reminder_minutes
    if (typeof r === 'number' && (r < 0 || r > MAX_REMINDER_MINUTES)) {
      throw damaged('an event has an out-of-range reminder')
    }
    if (has(row, 'exdates') && row.exdates !== null) {
      let list: unknown
      try {
        list = JSON.parse(row.exdates as string)
      } catch {
        throw damaged('an event has unreadable excluded dates')
      }
      if (!Array.isArray(list) || !list.every((x) => isWallClock(x))) {
        throw damaged('an event has invalid excluded dates')
      }
    }
  }
}

function upgradeTables(from: number, tables: Record<string, unknown>): Record<string, unknown> {
  let out = tables
  for (let v = from + 1; v <= SCHEMA_VERSION; v++) out = BACKUP_UPGRADES[v](out)
  return out
}

/**
 * Pantry rows whose recomputed name_key collides (two names that are the same
 * product, or a backup made with another key version) are merged into one,
 * in place: the oldest row survives (keeps its id and name) and the others
 * are folded in with the pantry merge rule (lib/db/pantry-keys.ts). Only the
 * columns the backup carries are touched.
 */
function mergePantryCollisions(rows: BackupRow[]): void {
  const groups = new Map<string, BackupRow[]>()
  for (const r of rows) {
    const k = JSON.stringify([r.household_id, r.name_key])
    const g = groups.get(k)
    if (g) g.push(r)
    else groups.set(k, [r])
  }
  if (groups.size === rows.length) return
  const drop = new Set<BackupRow>()
  const fieldsOf = (r: BackupRow): PantryFields => ({
    quantity: (r.quantity ?? null) as string | null,
    unit: (r.unit ?? null) as string | null,
    category: (r.category ?? null) as string | null,
    expires_on: (r.expires_on ?? null) as string | null,
    is_staple: r.is_staple === 1 || (r.is_staple as unknown) === true,
  })
  for (const g of groups.values()) {
    if (g.length < 2) continue
    const { survivor, fields, losers } = foldDuplicates(g, fieldsOf)
    for (const dup of losers) {
      drop.add(dup)
      if (has(survivor, 'updated_at') && String(dup.updated_at ?? '') > String(survivor.updated_at ?? '')) {
        survivor.updated_at = dup.updated_at
      }
    }
    if (has(survivor, 'quantity')) survivor.quantity = fields.quantity
    if (has(survivor, 'unit')) survivor.unit = fields.unit
    if (has(survivor, 'category')) survivor.category = fields.category
    if (has(survivor, 'expires_on')) survivor.expires_on = fields.expires_on
    if (has(survivor, 'is_staple')) survivor.is_staple = fields.is_staple ? 1 : 0
  }
  const kept = rows.filter((r) => !drop.has(r))
  rows.length = 0
  rows.push(...kept)
}

/**
 * A join table may name the same (parent, member) pair once (UNIQUE). A
 * repeated pair carries no extra meaning, so later copies are dropped instead
 * of failing the restore; the first row (and its id) is kept.
 */
function dropDuplicatePairs(rows: BackupRow[], parentKey: 'event_id' | 'task_id'): void {
  const seen = new Set<string>()
  const kept = rows.filter((r) => {
    const k = JSON.stringify([r[parentKey], r.member_id])
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
  rows.length = 0
  rows.push(...kept)
}

/**
 * Check a backup (JSON text or an already-parsed object) against the format,
 * the schema version and the live schema, without writing anything. Table and
 * column names are only ever accepted from the whitelist (BACKUP_TABLES plus
 * the columns PRAGMA table_info reports), so nothing from the file reaches SQL
 * except as a bound parameter. Every value is checked against its column's
 * declared type, plus the rules SQL cannot express (timezone, exdates,
 * reminder range, pantry expiry dates, list types, media file names and
 * dates, recipe source links; pantry name_key is
 * recomputed from name and rows that collide are merged; a repeated
 * event_members / task_members pair is dropped); CHECK / NOT NULL / UNIQUE / FK are enforced by SQLite at
 * import time.
 *
 * Resolves a normalised copy (the parsed input can be dropped right away) and
 * row counts; rejects with BackupError.
 */
export async function validateBackup(d: Driver, input: unknown): Promise<ValidatedBackup> {
  let raw: unknown = input
  if (typeof input === 'string') {
    if (input.length > MAX_BACKUP_CHARS) throw new BackupError('This file is too large to be an OpenSlate backup.')
    try {
      raw = JSON.parse(input)
    } catch {
      throw new BackupError('This file is not an OpenSlate backup (it is not valid JSON).')
    }
  }
  if (!isPlainObject(raw) || raw.format !== BACKUP_FORMAT) {
    throw new BackupError('This file is not an OpenSlate backup.')
  }

  const { schemaVersion } = raw
  if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion) || schemaVersion < 1) {
    throw damaged('it has no valid schema version')
  }
  if (schemaVersion > SCHEMA_VERSION) {
    throw new BackupError(
      `This backup was made by a newer version of OpenSlate (data version ${schemaVersion}; this app supports ` +
        `up to ${SCHEMA_VERSION}). Update the app, then restore again.`
    )
  }
  if (!has(BACKUP_UPGRADES, String(schemaVersion))) {
    throw new BackupError(`This backup has an unknown data version (${schemaVersion}) and cannot be restored.`)
  }

  if (!isPlainObject(raw.tables)) throw damaged('it has no tables')
  const srcTables = withLegacyMembersJoined(upgradeTables(schemaVersion, raw.tables))
  const known = new Set<string>([...BACKUP_TABLES, 'kv'])
  for (const name of Object.keys(srcTables)) {
    if (!known.has(name)) throw damaged(`unknown table "${name.slice(0, 40)}"`)
  }

  const tables: BackupTables = {}
  const counts = {} as BackupCounts
  let strippedFields = 0
  const onStrip = () => void strippedFields++
  let total = 0

  for (const table of [...BACKUP_TABLES, 'kv'] as const) {
    const src = has(srcTables, table) ? srcTables[table] : []
    if (!Array.isArray(src)) throw damaged(`${table} is not a list of rows`)
    const isJoin = has(JOIN_PARENT, table)
    const ownLimit = isJoin ? MAX_JOIN_ROWS_PER_TABLE : table === 'media' ? MAX_MEDIA_ROWS : null
    if (src.length > (ownLimit ?? MAX_ROWS_PER_TABLE)) {
      throw new BackupError(`This backup has too many ${table} rows.`)
    }
    if (ownLimit === null) total += src.length
    if (total > MAX_TOTAL_ROWS) throw new BackupError('This backup has too many rows.')

    const columns = await columnsOf(d, table)
    const keyCol = table === 'kv' ? 'key' : 'id'
    let shape: string | null = null
    const rows: BackupRow[] = []
    const keys = new Set<string>()

    for (const r of src) {
      if (!isPlainObject(r)) throw damaged(`a ${table} row is not an object`)
      const cols = Object.keys(r)
      for (const c of cols) {
        if (!columns.has(c)) throw damaged(`unknown column "${c.slice(0, 40)}" in ${table}`)
      }
      if (typeof r[keyCol] !== 'string') throw damaged(`a ${table} row has no ${keyCol}`)
      // A repeated id would fail the INSERT with a raw UNIQUE error; say so plainly.
      if (keys.has(r[keyCol] as string)) throw damaged(`two ${table} rows have the same ${keyCol}`)
      keys.add(r[keyCol] as string)
      const sig = [...cols].sort().join(',')
      if (shape === null) shape = sig
      else if (sig !== shape) throw damaged(`${table} rows have different columns`)

      const row: BackupRow = {}
      for (const c of cols) row[c] = checkType(table, columns.get(c)!, r[c], onStrip)
      // Device-specific and unknown kv keys are ignored, never restored.
      if (table === 'kv' && !(BACKUP_KV_KEYS as readonly string[]).includes(row.key as string)) continue
      checkSemantics(table, row)
      rows.push(row)
    }
    if (table === 'pantry_items') mergePantryCollisions(rows)
    if (table === 'media') {
      // The UNIQUE index ignores case (a case-insensitive file system holds
      // 'A.jpg' and 'a.jpg' as one file): say so plainly instead of a raw
      // constraint error.
      const names = new Set<string>()
      for (const r of rows) {
        const key = String(r.file_name).toLowerCase()
        if (names.has(key)) throw damaged('two photos name the same file')
        names.add(key)
      }
    }
    if (has(JOIN_PARENT, table)) dropDuplicatePairs(rows, JOIN_PARENT[table])
    tables[table] = rows
    counts[table] = rows.length
  }

  if ((tables.households ?? []).length !== 1) throw damaged('it does not contain a household')

  // A "who am I" pointing at a member that is not in the backup is dropped.
  const memberIds = new Set((tables.members ?? []).map((m) => m.id))
  tables.kv = (tables.kv ?? []).filter(
    (r) => r.key !== KV_KEYS.currentMemberId || (typeof r.value === 'string' && memberIds.has(r.value))
  )
  counts.kv = tables.kv.length

  const result: ValidatedBackup = {
    backup: {
      format: BACKUP_FORMAT,
      schemaVersion: SCHEMA_VERSION,
      appVersion: typeof raw.appVersion === 'string' ? raw.appVersion.slice(0, 64) : 'unknown',
      exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt.slice(0, 40) : '',
      tables,
    },
    counts,
    strippedFields,
  }
  validated.add(result)
  return result
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

async function insertRows(t: Driver, table: BackupTable | 'kv', rows: readonly BackupRow[]): Promise<void> {
  if (rows.length === 0) return
  // Column names were whitelisted against PRAGMA table_info by validateBackup.
  const cols = Object.keys(rows[0])
  const sql =
    `INSERT INTO ${quoteIdent(table)} (${cols.map(quoteIdent).join(', ')}) ` +
    `VALUES (${cols.map(() => '?').join(', ')})`
  const params: SqlParams[] = rows.map((r) => cols.map((c) => r[c] as SqlValue))
  await t.batch(sql, params)
}

const upsertKv = (t: Driver, key: string, value: string) =>
  t.run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, value])

export interface ImportResult {
  counts: BackupCounts
  /** Free-text values restored with a NUL character stripped (see FREE_TEXT_COLUMNS). */
  strippedFields: number
  /**
   * False when the old parental PIN could not be wiped from the Keychain yet.
   * The data is restored either way; kv secure_reset_pending stays set, so
   * the wipe is retried at the next launch and before any PIN write.
   */
  secureCleared: boolean
}

/**
 * Replace ALL backed-up data with a backup. Works on a fresh install too (no
 * household yet): the backup always carries the household and its members.
 *
 * Pass the ValidatedBackup from validateBackup (not re-validated) or raw input
 * (validated first). Then in ONE transaction: deletes every backed-up row in
 * reverse FK order, inserts the backup in FK order, sets kv
 * onboarding_complete and secure_reset_pending. Any bad row (CHECK, NOT NULL,
 * UNIQUE or a broken reference) rolls the whole import back and leaves the old
 * data untouched. After the commit it wipes SECURE_KEYS (the old PIN belonged
 * to the replaced data) and calls emitAll().
 */
export async function importBackup(d: Driver, input: ValidatedBackup | unknown): Promise<ImportResult> {
  const { backup, counts, strippedFields } =
    typeof input === 'object' && input !== null && validated.has(input)
      ? (input as ValidatedBackup)
      : await validateBackup(d, input)

  await d.tx(async (t) => {
    // Checked at COMMIT instead of per statement: rows inside a table (events
    // series and their exceptions) may come in any order. Reset by SQLite at
    // the end of the transaction.
    await t.exec('PRAGMA defer_foreign_keys = ON')

    for (const table of [...BACKUP_TABLES].reverse()) await t.run(`DELETE FROM ${quoteIdent(table)}`)
    // Portable keys are replaced wholesale; backgrounded_at belonged to the
    // old session.
    const reset = [...BACKUP_KV_KEYS, KV_KEYS.backgroundedAt]
    await t.run(`DELETE FROM kv WHERE key IN (${reset.map(() => '?').join(', ')})`, reset)

    for (const table of BACKUP_TABLES) await insertRows(t, table, backup.tables[table] ?? [])
    await insertRows(t, 'kv', backup.tables.kv ?? [])

    const broken = await t.all<{ table: string; parent: string }>('PRAGMA foreign_key_check')
    if (broken.length > 0) {
      throw new BackupError(
        `This backup is damaged: ${broken.length} broken reference(s), first in ${broken[0].table} ` +
          `(to ${broken[0].parent}). Nothing was changed.`
      )
    }
    await upsertKv(t, KV_KEYS.onboardingComplete, '1')
    await upsertKv(t, KV_KEYS.secureResetPending, '1')
    // Restored pantry keys were recomputed with the running key version.
    await upsertKv(t, KV_KEYS.pantryKeyVersion, String(INGREDIENT_KEY_VERSION.storage))
  })

  try {
    return { counts, strippedFields, secureCleared: await ensureFreshInstallSecureReset(d) }
  } finally {
    emitAll()
  }
}

// ---------------------------------------------------------------------------
// Erase
// ---------------------------------------------------------------------------

export interface EraseOptions {
  /**
   * Cancels every scheduled local notification. The app passes
   * cancelScheduledNotifications (hooks/useNotificationScheduler), which also
   * invalidates an in-flight reschedule. Without it nothing is cancelled here.
   */
  cancelNotifications?: () => Promise<void>
  /**
   * Deletes the files that go with the data: plaintext backup copies, reward
   * pictures and photos (lib/backup/erase-files). Until it succeeds, kv
   * file_erase_pending stays set and the next launch finishes the deletion.
   */
  sweepCaches?: () => void | Promise<void>
  /** The erase time stored in kv file_erase_pending (tests). */
  now?: Date
}

export interface EraseResult {
  /** False when cancelling scheduled notifications failed (the data is still erased). */
  notificationsCancelled: boolean
  /** False when deleting cached backup files failed. */
  cachesSwept: boolean
  /**
   * False when the Keychain could not be wiped now. kv secure_reset_pending
   * stays set, so it is retried at the next launch and before any PIN write.
   */
  secureCleared: boolean
}

/**
 * Erase all local data and return the app to onboarding. In one transaction:
 * deletes every row of every user table (device-only ones included), every kv
 * key except device_id (so onboarding_complete and current_member_id are
 * gone), and change_log (see the header comment), and sets
 * secure_reset_pending. Then wipes SECURE_KEYS (PIN, lockout and reset audit),
 * cancels scheduled notifications, sweeps cached backup files and calls
 * emitAll(). The app shell routes to onboarding once it sees no household.
 *
 * Rejects only if the database transaction fails (then nothing was erased).
 */
export async function eraseAll(d: Driver, opts: EraseOptions = {}): Promise<EraseResult> {
  await d.tx(async (t) => {
    for (const table of [...BACKUP_TABLES, ...DEVICE_ONLY_TABLES].reverse()) {
      await t.run(`DELETE FROM ${quoteIdent(table)}`)
    }
    await t.run('DELETE FROM kv WHERE key <> ?', [KV_KEYS.deviceId])
    await t.run('DELETE FROM change_log')
    await upsertKv(t, KV_KEYS.secureResetPending, '1')
    // Cleared below once the files are gone; until then the next launch
    // finishes the job for files older than this erase (lib/backup/orphan-files.ts).
    await upsertKv(t, KV_KEYS.fileErasePending, JSON.stringify({ at: (opts.now ?? new Date()).toISOString(), attempts: 0 }))
  })

  try {
    const secureCleared = await ensureFreshInstallSecureReset(d)
    let notificationsCancelled = true
    try {
      await opts.cancelNotifications?.()
    } catch {
      notificationsCancelled = false
    }
    let cachesSwept = true
    try {
      await opts.sweepCaches?.()
    } catch {
      cachesSwept = false
    }
    if (cachesSwept && opts.sweepCaches) {
      try {
        await d.run('DELETE FROM kv WHERE key = ?', [KV_KEYS.fileErasePending])
      } catch {
        // the next launch sweeps again; harmless
      }
    }
    return { notificationsCancelled, cachesSwept, secureCleared }
  } finally {
    emitAll()
  }
}

// ---------------------------------------------------------------------------
// Backup reminder
// ---------------------------------------------------------------------------

export const BACKUP_STALE_DAYS = 14

/**
 * True when the user should be nudged to back up: never backed up, an
 * unreadable timestamp, or the last backup is at least `days` old.
 */
export function isBackupStale(lastBackupIso: string | null | undefined, now: Date, days = BACKUP_STALE_DAYS): boolean {
  if (!lastBackupIso) return true
  const last = Date.parse(lastBackupIso)
  if (Number.isNaN(last)) return true
  return now.getTime() - last >= days * 24 * 60 * 60 * 1000
}
