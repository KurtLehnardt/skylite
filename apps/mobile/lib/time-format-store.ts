/**
 * Loading and saving the time format choice in kv (device-level, never synced,
 * not in BACKUP_KV_KEYS). The formatting itself lives in lib/dates.ts.
 */
import type { Driver } from './db/driver'
import { KV_KEYS, kvGet, kvSet } from './db/kv'
import { parseTimeFormat, type TimeFormatPreference } from './dates'

/** The stored choice; the default (12-hour) when nothing or something unknown is stored. */
export async function loadTimeFormat(d: Driver): Promise<TimeFormatPreference> {
  return parseTimeFormat(await kvGet(d, KV_KEYS.timeFormat))
}

/** Save a choice. An unknown value is stored as the default, never as junk. */
export async function saveTimeFormat(d: Driver, pref: TimeFormatPreference): Promise<TimeFormatPreference> {
  const valid = parseTimeFormat(pref)
  await kvSet(d, KV_KEYS.timeFormat, valid)
  return valid
}
