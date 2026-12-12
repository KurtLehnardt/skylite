import { toHouseholdTime } from '@skylite/shared'
import { toWallClock } from './wallclock'

/**
 * Calendar-day helpers for the mobile app.
 *
 * `task_completions.completed_at` is stored as a UTC instant. Deciding whether
 * a task is "done today" therefore means picking a *day boundary*, and the two
 * screens that ask the question were picking different ones:
 *
 *   - `useTasksQuery` sliced the ISO string (`completed_at.split('T')[0]`),
 *     which reads the **UTC** day.
 *   - `app/task/[id].tsx` built a key from `getFullYear()/getMonth()/getDate()`,
 *     which reads the **device-local** day.
 *
 * Between 00:00 UTC and local midnight those two disagree, so the tasks list
 * and the task detail screen showed different completion states for the same
 * task — and the detail screen's "Mark Done" button re-enabled itself for a
 * task the list already considered finished.
 *
 * Both now go through `householdDateKey`, which follows the convention
 * `components/calendar/MonthView.tsx` already established: re-express the UTC
 * instant as wall-clock time in the household's timezone so that two members in
 * different zones agree about which day something happened on. When no
 * household timezone is available the device's own zone is used, which is
 * still strictly better than UTC.
 */

/** `YYYY-MM-DD` built from a Date's *local* calendar fields (never UTC). */
function localDateKey(date: Date): string {
  const y = date.getFullYear()
  const m = (date.getMonth() + 1).toString().padStart(2, '0')
  const d = date.getDate().toString().padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * The calendar day `date` falls on, as seen from the household's timezone.
 *
 * @param date     any Date (typically parsed from a stored UTC ISO string)
 * @param timezone IANA zone from `households.timezone`; falsy or invalid zones
 *                 fall back to the device's local zone rather than throwing.
 */
export function householdDateKey(date: Date, timezone?: string | null): string {
  if (Number.isNaN(date.getTime())) return ''
  if (!timezone) return localDateKey(date)
  try {
    return localDateKey(toHouseholdTime(date, timezone))
  } catch {
    // Intl rejects unknown zone identifiers; a stale or hand-edited
    // `households.timezone` must not break the tasks list.
    return localDateKey(date)
  }
}

/** Today's `YYYY-MM-DD` in the household's timezone. */
export function householdTodayKey(timezone?: string | null): string {
  return householdDateKey(new Date(), timezone)
}

/**
 * Whether any of `completedAt` (UTC ISO strings) falls on the household's
 * current calendar day.
 */
export function isCompletedOnHouseholdToday(
  completedAt: readonly string[],
  timezone?: string | null
): boolean {
  if (completedAt.length === 0) return false
  const today = householdTodayKey(timezone)
  return completedAt.some((iso) => householdDateKey(new Date(iso), timezone) === today)
}

/* -------------------------------------------------------------------------- */
/* Time of day                                                                */
/* -------------------------------------------------------------------------- */

/**
 * THE place the app turns a time of day into text. Screens never build "3:30
 * PM" by hand (and never call Intl or toLocaleTimeString for a time): they get
 * the household's choice from hooks/useTimeFormat.ts and call these. A guard
 * test (lib/time-format-guard.test.ts) fails when a screen formats a time
 * itself, so a new screen cannot quietly ignore the setting.
 *
 *   'auto'  follow the device locale (Intl): 3:30 PM in en-US, 15:30 in de-DE
 *   '12h'   3:30 PM
 *   '24h'   15:30
 *
 * The default is '12h', so nothing changes for people who never open the
 * setting. The choice is a device preference stored in kv (time_format).
 */
export type TimeFormatPreference = 'auto' | '12h' | '24h'

export const DEFAULT_TIME_FORMAT: TimeFormatPreference = '12h'

export const TIME_FORMAT_CHOICES: readonly { value: TimeFormatPreference; label: string; example: string }[] = [
  { value: 'auto', label: 'Automatic', example: 'Follows the device region' },
  { value: '12h', label: '12-hour', example: '3:00 PM' },
  { value: '24h', label: '24-hour', example: '15:00' },
]

/** A stored or typed value as a preference; anything unknown is the default. */
export function parseTimeFormat(raw: unknown): TimeFormatPreference {
  return raw === 'auto' || raw === '12h' || raw === '24h' ? raw : DEFAULT_TIME_FORMAT
}

export interface TimeFormatOptions {
  /** BCP 47 tag for 'auto'. Defaults to the device locale; tests inject one. */
  locale?: string
  /** IANA zone to read the wall clock in. Defaults to the Date's own (device) zone. */
  timeZone?: string
}

const pad2 = (n: number): string => n.toString().padStart(2, '0')

/** Intl puts U+202F / U+00A0 before AM/PM on newer engines; keep one plain space. */
const plainSpaces = (s: string): string => s.replace(/[\u00a0\u202f]/g, ' ')

/** Hour (0-23) and minute of `date` on the wall clock of `timeZone` (device zone when omitted or unknown). */
function wallParts(date: Date, timeZone?: string): { h: number; m: number } {
  if (timeZone) {
    try {
      const t = toWallClock(date, timeZone).slice(11, 16)
      return { h: Number(t.slice(0, 2)), m: Number(t.slice(3, 5)) }
    } catch {
      // An unknown zone: show the device's time rather than nothing.
    }
  }
  return { h: date.getHours(), m: date.getMinutes() }
}

function autoFormat(date: Date, style: Intl.DateTimeFormatOptions, o: TimeFormatOptions): string {
  const withZone = o.timeZone ? { ...style, timeZone: o.timeZone } : style
  try {
    return plainSpaces(new Intl.DateTimeFormat(o.locale, withZone).format(date))
  } catch {
    return plainSpaces(new Intl.DateTimeFormat(o.locale, style).format(date))
  }
}

/** A time of day: '3:30 PM' or '15:30'. An invalid Date gives ''. */
export function formatTime(date: Date, pref: TimeFormatPreference, o: TimeFormatOptions = {}): string {
  if (Number.isNaN(date.getTime())) return ''
  if (pref === 'auto') return autoFormat(date, { hour: 'numeric', minute: '2-digit' }, o)
  const { h, m } = wallParts(date, o.timeZone)
  if (pref === '24h') return `${pad2(h)}:${pad2(m)}`
  return `${h % 12 === 0 ? 12 : h % 12}:${pad2(m)} ${h < 12 ? 'AM' : 'PM'}`
}

/** An hour on the hour for a gutter label: '3 PM' or '15:00' (hour 0-23). */
export function formatHour(hour: number, pref: TimeFormatPreference, o: TimeFormatOptions = {}): string {
  if (pref === '24h') return `${pad2(hour)}:00`
  if (pref === '12h') return `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? 'AM' : 'PM'}`
  return autoFormat(new Date(2000, 0, 1, hour), { hour: 'numeric' }, { ...o, timeZone: undefined })
}

/** A stored 'HH:mm' value as display text; a malformed value is returned unchanged. */
export function formatHHmm(value: string, pref: TimeFormatPreference, o: TimeFormatOptions = {}): string {
  const m = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(value)
  if (!m) return value
  return formatTime(new Date(2000, 0, 1, Number(m[1]), Number(m[2])), pref, { ...o, timeZone: undefined })
}

/** 'start - end', or just the start when there is no end. */
export function formatTimeRange(
  start: Date,
  end: Date | null | undefined,
  pref: TimeFormatPreference,
  o: TimeFormatOptions & { separator?: string } = {}
): string {
  const { separator = ' - ', ...rest } = o
  const from = formatTime(start, pref, rest)
  return end ? `${from}${separator}${formatTime(end, pref, rest)}` : from
}

/** A date and a time together ('1/15/2026, 3:30 PM'); the date part follows the device locale. */
export function formatDateTime(date: Date, pref: TimeFormatPreference, o: TimeFormatOptions = {}): string {
  if (Number.isNaN(date.getTime())) return ''
  return `${plainSpaces(date.toLocaleDateString(o.locale))}, ${formatTime(date, pref, o)}`
}

const optionCache = new Map<string, { value: string; label: string }[]>()

/**
 * Five-minute steps for the time pickers: value is always 'HH:mm' (what the
 * form stores), label follows the preference.
 */
export function timeOptions5Min(pref: TimeFormatPreference, o: TimeFormatOptions = {}): { value: string; label: string }[] {
  const key = `${pref}|${o.locale ?? ''}`
  let list = optionCache.get(key)
  if (!list) {
    list = []
    for (let h = 0; h < 24; h++) {
      for (let m = 0; m < 60; m += 5) {
        const value = `${pad2(h)}:${pad2(m)}`
        list.push({ value, label: formatHHmm(value, pref, o) })
      }
    }
    optionCache.set(key, list)
  }
  return list
}
