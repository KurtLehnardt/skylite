/**
 * Backup, restore and erase-all for the local database (openslate.db).
 *
 * A backup is one JSON document:
 *
 *   { format: 'openslate-backup', schemaVersion, appVersion, exportedAt,
 *     tables: { households: [...rows], members: [...], ..., kv: [...] } }
 *
 * Rows are the raw SQLite rows (booleans as 0/1, JSON columns as TEXT), so a
 * restore writes back exactly what was read.
 *
 * What is NOT in a backup:
 *   - change_log: it is this device's pending-sync state, not user data.
 *   - The parental PIN hash/salt and lockout state: they live in SecureStore
 *     (SECURE_KEYS in ./kv) and are never read here. After a restore or an
 *     erase the PIN has to be set again.
 *   - Device-specific kv keys. Only BACKUP_KV_KEYS are exported or restored:
 *     onboarding_complete and current_member_id (the "who am I" choice, kept
 *     so a restored iPad opens as the same person). device_id (sync identity
 *     of THIS device), secure_reset_done (whether THIS Keychain was cleared)
 *     and last_backup_at (when THIS device last backed up) are excluded on
 *     export and ignored on import. Any kv key a later task adds stays out of
 *     backups until it is added to BACKUP_KV_KEYS.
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
 */
import { emitAll } from './bus'
import type { Driver, SqlParams, SqlValue } from './driver'
import { KV_KEYS, ensureFreshInstallSecureReset } from './kv'
import { LOCAL_TOUCHED_TABLES, SCHEMA_VERSION, SYNCED_TABLES } from './migrations'

export const BACKUP_FORMAT = 'openslate-backup'

/**
 * Every user table, parents before children (foreign-key order). Inserts run
 * in this order and deletes in reverse. events references itself
 * (recurrence_parent_id); the import defers FK checks to the end of its
 * transaction, so the order of rows inside a table does not matter.
 */
export const BACKUP_TABLES = [...SYNCED_TABLES, ...LOCAL_TOUCHED_TABLES] as const
export type BackupTable = (typeof BACKUP_TABLES)[number]

/** kv keys that travel with a backup. See the header comment. */
export const BACKUP_KV_KEYS = [KV_KEYS.onboardingComplete, KV_KEYS.currentMemberId] as const

/** Upper bound on the backup text the importer will parse (characters). */
export const MAX_BACKUP_CHARS = 32 * 1024 * 1024
/** Upper bound on rows in any one table. */
export const MAX_ROWS_PER_TABLE = 100_000
/** Upper bound on rows across the whole backup. */
export const MAX_TOTAL_ROWS = 250_000

export type BackupRow = Record<string, string | number | null>

export interface BackupFile {
  format: typeof BACKUP_FORMAT
  schemaVersion: number
  appVersion: string
  /** UTC ISO-8601. */
  exportedAt: string
  tables: Partial<Record<BackupTable | 'kv', BackupRow[]>>
}

export type BackupCounts = Record<BackupTable | 'kv', number>

export interface ValidatedBackup {
  backup: BackupFile
  counts: BackupCounts
}

/** Thrown for any backup the importer refuses. `message` is fit to show the user. */
export class BackupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackupError'
  }
}

const quoteIdent = (name: string) => `"${name}"`

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

/** Column names of `table`, read from the live schema. `table` must come from BACKUP_TABLES/kv. */
async function columnsOf(d: Driver, table: BackupTable | 'kv'): Promise<Set<string>> {
  const rows = await d.all<{ name: string }>(`PRAGMA table_info(${quoteIdent(table)})`)
  return new Set(rows.map((r) => r.name))
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export interface ExportOptions {
  appVersion?: string
  now?: Date
}

/**
 * Read every user table in one transaction (a consistent snapshot) into a
 * BackupFile. Never touches SecureStore.
 */
export async function exportJson(d: Driver, opts: ExportOptions = {}): Promise<BackupFile> {
  const tables = await d.tx(async (t) => {
    const out: BackupFile['tables'] = {}
    for (const table of BACKUP_TABLES) {
      out[table] = await t.all<BackupRow>(`SELECT * FROM ${quoteIdent(table)} ORDER BY rowid`)
    }
    const placeholders = BACKUP_KV_KEYS.map(() => '?').join(', ')
    out.kv = await t.all<BackupRow>(
      `SELECT key, value FROM kv WHERE key IN (${placeholders}) ORDER BY key`,
      BACKUP_KV_KEYS
    )
    return out
  })
  return {
    format: BACKUP_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    appVersion: opts.appVersion ?? 'unknown',
    exportedAt: (opts.now ?? new Date()).toISOString(),
    tables,
  }
}

/** File name for a backup taken at `now`, e.g. openslate-backup-2026-12-05.json. */
export function backupFileName(now: Date = new Date()): string {
  return `${BACKUP_FORMAT}-${now.toISOString().slice(0, 10)}.json`
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function validateValue(table: string, col: string, v: unknown): string | number | null {
  if (v === null || typeof v === 'string') return v
  if (typeof v === 'number' && Number.isFinite(v)) return v
  throw new BackupError(`Backup is damaged: ${table}.${col} has an unsupported value.`)
}

/**
 * Check a backup (JSON text or an already-parsed object) against the format,
 * the schema version and the live schema, without writing anything. Table and
 * column names are only ever accepted from the whitelist (BACKUP_TABLES plus
 * the columns PRAGMA table_info reports), so nothing from the file reaches SQL
 * except as a bound parameter. Resolves the normalised backup and row counts;
 * rejects with BackupError.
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
    throw new BackupError('This backup is damaged: it has no valid schema version.')
  }
  if (schemaVersion > SCHEMA_VERSION) {
    throw new BackupError(
      `This backup was made by a newer version of OpenSlate (data version ${schemaVersion}; this app supports ` +
        `up to ${SCHEMA_VERSION}). Update the app, then restore again.`
    )
  }

  if (!isPlainObject(raw.tables)) throw new BackupError('This backup is damaged: it has no tables.')
  const srcTables = raw.tables
  const known = new Set<string>([...BACKUP_TABLES, 'kv'])
  for (const name of Object.keys(srcTables)) {
    if (!known.has(name)) throw new BackupError(`This backup is damaged: unknown table "${name.slice(0, 40)}".`)
  }

  const tables: BackupFile['tables'] = {}
  const counts = {} as BackupCounts
  let total = 0

  for (const table of [...BACKUP_TABLES, 'kv'] as const) {
    const src = has(srcTables, table) ? srcTables[table] : []
    if (!Array.isArray(src)) throw new BackupError(`This backup is damaged: ${table} is not a list of rows.`)
    if (src.length > MAX_ROWS_PER_TABLE) throw new BackupError(`This backup has too many ${table} rows.`)
    total += src.length
    if (total > MAX_TOTAL_ROWS) throw new BackupError('This backup has too many rows.')

    const allowed = await columnsOf(d, table)
    const keyCol = table === 'kv' ? 'key' : 'id'
    let shape: string | null = null
    const rows: BackupRow[] = []

    for (const r of src) {
      if (!isPlainObject(r)) throw new BackupError(`This backup is damaged: a ${table} row is not an object.`)
      const cols = Object.keys(r)
      for (const c of cols) {
        if (!allowed.has(c)) {
          throw new BackupError(`This backup is damaged: unknown column "${c.slice(0, 40)}" in ${table}.`)
        }
      }
      if (!cols.includes(keyCol) || typeof r[keyCol] !== 'string') {
        throw new BackupError(`This backup is damaged: a ${table} row has no ${keyCol}.`)
      }
      const sig = [...cols].sort().join(',')
      if (shape === null) shape = sig
      else if (sig !== shape) throw new BackupError(`This backup is damaged: ${table} rows have different columns.`)

      const row: BackupRow = {}
      for (const c of cols) row[c] = validateValue(table, c, r[c])
      // Device-specific and unknown kv keys are ignored, never restored.
      if (table === 'kv' && !(BACKUP_KV_KEYS as readonly string[]).includes(row.key as string)) continue
      rows.push(row)
    }
    tables[table] = rows
    counts[table] = rows.length
  }

  // A "who am I" pointing at a member that is not in the backup is dropped.
  const memberIds = new Set((tables.members ?? []).map((m) => m.id))
  tables.kv = (tables.kv ?? []).filter(
    (r) => r.key !== KV_KEYS.currentMemberId || (typeof r.value === 'string' && memberIds.has(r.value))
  )
  counts.kv = tables.kv.length

  return {
    backup: {
      format: BACKUP_FORMAT,
      schemaVersion,
      appVersion: typeof raw.appVersion === 'string' ? raw.appVersion : 'unknown',
      exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : '',
      tables,
    },
    counts,
  }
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

/**
 * Replace ALL local data with a backup. Validates first (see validateBackup),
 * then in ONE transaction deletes every row in reverse FK order and inserts the
 * backup in FK order; any bad row (CHECK, NOT NULL, UNIQUE or a broken
 * reference) rolls the whole import back and leaves the old data untouched.
 *
 * After the commit it clears the parental PIN from SecureStore (it belonged to
 * the replaced data; it has to be set again) and emits emitAll(). The sync
 * triggers stay on during the import; see the header comment for why.
 */
export async function importBackup(d: Driver, input: unknown): Promise<BackupCounts> {
  const { backup, counts } = await validateBackup(d, input)

  await d.tx(async (t) => {
    // Checked at COMMIT instead of per statement: rows inside a table (events
    // series and their exceptions) may come in any order. Reset by SQLite at
    // the end of the transaction.
    await t.exec('PRAGMA defer_foreign_keys = ON')

    for (const table of [...BACKUP_TABLES].reverse()) await t.run(`DELETE FROM ${quoteIdent(table)}`)
    // Portable keys are replaced wholesale; secure_reset_done is removed so the
    // PIN clear below is retried on next launch if it fails now.
    const reset = [...BACKUP_KV_KEYS, KV_KEYS.secureResetDone]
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
  })

  try {
    await ensureFreshInstallSecureReset(d)
  } finally {
    emitAll()
  }
  return counts
}

// ---------------------------------------------------------------------------
// Erase
// ---------------------------------------------------------------------------

export interface EraseOptions {
  /**
   * Cancels every scheduled local notification. Defaults to
   * expo-notifications' cancelAllScheduledNotificationsAsync, loaded lazily
   * and skipped when the module is unavailable (Expo Go, tests).
   */
  cancelNotifications?: () => Promise<void>
}

async function defaultCancelNotifications(): Promise<void> {
  let Notifications: typeof import('expo-notifications') | null = null
  try {
    Notifications = require('expo-notifications')
  } catch {
    return
  }
  await Notifications?.cancelAllScheduledNotificationsAsync()
}

export interface EraseResult {
  /** False when cancelling scheduled notifications failed (the data is still erased). */
  notificationsCancelled: boolean
}

/**
 * Erase all local data. In one transaction: deletes every row of every user
 * table, every kv key except device_id (so onboarding_complete is gone and the
 * app routes to onboarding), and change_log (see the header comment). Then
 * clears SecureStore (parental PIN and lockout), cancels scheduled
 * notifications and emits emitAll().
 *
 * Navigation back to onboarding is the caller's job.
 *
 * Rejects if the database transaction or the SecureStore clear fails. In the
 * latter case kv.secure_reset_done is already gone, so the clear is retried by
 * ensureFreshInstallSecureReset on next launch.
 */
export async function eraseAll(d: Driver, opts: EraseOptions = {}): Promise<EraseResult> {
  await d.tx(async (t) => {
    for (const table of [...BACKUP_TABLES].reverse()) await t.run(`DELETE FROM ${quoteIdent(table)}`)
    await t.run('DELETE FROM kv WHERE key <> ?', [KV_KEYS.deviceId])
    await t.run('DELETE FROM change_log')
  })

  try {
    await ensureFreshInstallSecureReset(d)
    let notificationsCancelled = true
    try {
      await (opts.cancelNotifications ?? defaultCancelNotifications)()
    } catch {
      notificationsCancelled = false
    }
    return { notificationsCancelled }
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
