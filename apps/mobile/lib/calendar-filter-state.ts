/**
 * Persisting the Calendar member filter in kv (device-level, never synced,
 * and not in BACKUP_KV_KEYS). Parsing lives in ./calendar-filter.
 */
import type { Driver } from './db/driver'
import { KV_KEYS, kvGet, kvRemove, kvSet } from './db/kv'
import { parseFilter, serializeFilter } from './calendar-filter'

export async function loadCalendarFilter(d: Driver): Promise<string[]> {
  return parseFilter(await kvGet(d, KV_KEYS.calendarMemberFilter))
}

/** An empty selection removes the row, so "All" leaves nothing behind. */
export async function saveCalendarFilter(d: Driver, selected: readonly string[]): Promise<void> {
  if (selected.length === 0) {
    await kvRemove(d, KV_KEYS.calendarMemberFilter)
    return
  }
  await kvSet(d, KV_KEYS.calendarMemberFilter, serializeFilter(selected))
}
