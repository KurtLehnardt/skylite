/**
 * Pure planner for local notifications. No React, no expo, no database.
 *
 * Input is what the screens already have: event OCCURRENCES (recurring series
 * already expanded by the caller, see occurrences.ts), tasks, the device's
 * notification prefs, `now` and the household timezone. Output is the list of
 * notifications to hand to the OS, earliest first.
 *
 * Rules:
 *   - Rolling window: fire times in (now, now + windowDays days].
 *   - Cap: at most MAX_NOTIFICATIONS (60). iOS keeps only 64 pending local
 *     notifications; the margin is for anything else the app schedules.
 *   - Event reminder fires `reminder_minutes` before the event, nothing when
 *     it is null ("None" in the event form). prefs.event_reminder_minutes is
 *     only the form's default for NEW events, never applied here. An all-day
 *     event counts as starting at ALL_DAY_REMINDER_TIME (09:00 household
 *     time) on its day, so "15 minutes before" fires at 08:45.
 *   - Daily digest at prefs.task_digest_time in the household timezone, one
 *     per day of the window, listing only the tasks due that day (see
 *     tasksDueOn) and skipped on days with none.
 *   - Quiet hours: prefs.quiet_hours_start/end when both are set, else the
 *     household's sleep_start/sleep_end. A notification that would fire inside
 *     the window is pushed to the window's end. An event reminder whose pushed
 *     time would be after the event has started is dropped instead (a
 *     "starts in 15 minutes" alert after the start is noise).
 *   - All wall-clock handling goes through lib/wallclock with the explicit
 *     household timezone, so DST days come out right.
 */
import { DEFAULT_TIME_FORMAT, formatHHmm, type TimeFormatPreference } from '../dates'
import { parseWallClock, toWallClock } from '../wallclock'

/** iOS caps pending local notifications at 64; stay below it. */
export const MAX_NOTIFICATIONS = 60
export const DEFAULT_WINDOW_DAYS = 7
export const ALL_DAY_REMINDER_TIME = '09:00'
export const DEFAULT_DIGEST_TIME = '08:00'

const DAY_MS = 86_400_000
const MINUTE_MS = 60_000

/** One occurrence of an event (a recurring series arrives already expanded). */
export interface PlannerEvent {
  id: string
  title: string
  /** Wall-clock 'YYYY-MM-DDTHH:mm:ss' in the household timezone. */
  start_time: string
  all_day: boolean
  /** Minutes before the start; null means use prefs.event_reminder_minutes. */
  reminder_minutes: number | null
  location?: string | null
}

export interface PlannerTask {
  id: string
  title: string
  /**
   * 'daily' | 'weekly' | 'monthly', or null/'none' for a one-off task.
   * Undefined means unknown: the task is listed every day.
   */
  recurrence?: string | null
  /** UTC ISO; anchors the weekday (weekly) and day of month (monthly). */
  created_at?: string | null
  /** A one-off task that was completed at some point is never listed again. */
  done_ever?: boolean
  /** Completed on the household's current day: left out of today's digest. */
  done_today?: boolean
}

/** The subset of notification_prefs the planner reads. */
export interface PlannerPrefs {
  event_reminders: boolean
  event_reminder_minutes: number
  task_digest: boolean
  /** 'HH:mm' in the household timezone. */
  task_digest_time: string
  quiet_hours_start: string | null
  quiet_hours_end: string | null
}

export interface PlannerHousehold {
  sleep_start: string | null
  sleep_end: string | null
}

export type NotificationKind = 'event' | 'digest'

export interface PlannedNotification {
  /** Stable across plans: same occurrence, same identifier. */
  id: string
  fireAt: Date
  title: string
  body: string
  data: {
    kind: NotificationKind
    eventId?: string
    day?: string
    /** expo-router path the root layout opens when the notification is tapped. */
    url: string
  }
}

export interface PlanInput {
  events: readonly PlannerEvent[]
  tasks: readonly PlannerTask[]
  prefs: PlannerPrefs
  now: Date
  /** Household timezone (IANA). */
  tz: string
  /** Household sleep window, used when the prefs set no quiet hours. */
  household?: PlannerHousehold | null
  limit?: number
  windowDays?: number
  /** How times in the notification text are written. Defaults to 12-hour. */
  timeFormat?: TimeFormatPreference
}

/** Prefs a fresh install behaves with (mirrors the notification_prefs defaults). */
export const DEFAULT_PLANNER_PREFS: PlannerPrefs = {
  event_reminders: true,
  event_reminder_minutes: 15,
  task_digest: true,
  task_digest_time: DEFAULT_DIGEST_TIME,
  quiet_hours_start: null,
  quiet_hours_end: null,
}

const pad = (n: number) => String(n).padStart(2, '0')

/** 'HH:mm' or 'HH:mm:ss' -> minutes since midnight, or null when malformed. */
export function parseTimeOfDay(value: string | null | undefined): number | null {
  if (typeof value !== 'string') return null
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(value.trim())
  if (!m) return null
  const h = Number(m[1])
  const mi = Number(m[2])
  if (h > 23 || mi > 59) return null
  return h * 60 + mi
}

export interface QuietWindow {
  /** Minutes since midnight. start > end means the window crosses midnight. */
  start: number
  end: number
}

/** Prefs override the household sleep window; incomplete or empty windows mean none. */
export function resolveQuietWindow(prefs: PlannerPrefs, household?: PlannerHousehold | null): QuietWindow | null {
  const fromPrefs = windowOf(prefs.quiet_hours_start, prefs.quiet_hours_end)
  if (fromPrefs) return fromPrefs
  // Only fall back when the prefs set no quiet hours at all.
  if (prefs.quiet_hours_start || prefs.quiet_hours_end) return null
  return windowOf(household?.sleep_start, household?.sleep_end)
}

function windowOf(a: string | null | undefined, b: string | null | undefined): QuietWindow | null {
  const start = parseTimeOfDay(a)
  const end = parseTimeOfDay(b)
  if (start === null || end === null || start === end) return null
  return { start, end }
}

/** Calendar day 'YYYY-MM-DD' plus `n` days (pure calendar arithmetic, no zone). */
function addDays(day: string, n: number): string {
  const [y, mo, d] = day.split('-').map(Number)
  const t = new Date(Date.UTC(y, mo - 1, d + n))
  return `${t.getUTCFullYear().toString().padStart(4, '0')}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`
}

const atTime = (day: string, minutes: number) => `${day}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}:00`

/**
 * When is `fire` allowed to go off? Returns `fire` itself outside quiet hours,
 * else the instant the window ends.
 */
export function afterQuietHours(fire: Date, win: QuietWindow | null, tz: string): Date {
  if (!win) return fire
  const wall = toWallClock(fire, tz)
  const day = wall.slice(0, 10)
  const minutes = Number(wall.slice(11, 13)) * 60 + Number(wall.slice(14, 16))
  const overnight = win.start > win.end
  const inside = overnight ? minutes >= win.start || minutes < win.end : minutes >= win.start && minutes < win.end
  if (!inside) return fire
  const endDay = overnight && minutes >= win.start ? addDays(day, 1) : day
  const end = parseWallClock(atTime(endDay, win.end), tz)
  if (end.getTime() > fire.getTime()) return end
  // Ambiguous fall-back hour: the wall time resolved to its first occurrence,
  // which is already behind us. Walk forward by the wall-clock minutes left.
  return new Date(fire.getTime() + Math.max(1, win.end - minutes) * MINUTE_MS)
}

function formatLead(minutes: number): string {
  if (minutes <= 0) return 'Starting now'
  if (minutes < 60) return `Starts in ${minutes} min`
  if (minutes % 60 === 0) {
    const h = minutes / 60
    return h === 1 ? 'Starts in 1 hour' : h < 48 ? `Starts in ${h} hours` : `Starts in ${h / 24} days`
  }
  return `Starts in ${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

function eventBody(ev: PlannerEvent, lead: number, timeFormat: TimeFormatPreference): string {
  // start_time is a household wall-clock string ('YYYY-MM-DDTHH:mm:ss'); its time part is already local to the household.
  const when = ev.all_day ? 'All day today' : `${formatLead(lead)} (${formatHHmm(ev.start_time.slice(11, 16), timeFormat)})`
  return ev.location ? `${when} - ${ev.location}` : when
}

function digestBody(tasks: readonly PlannerTask[]): string {
  const shown = tasks.slice(0, 3).map((t) => t.title)
  const more = tasks.length - shown.length
  const list = shown.join(', ') + (more > 0 ? ` and ${more} more` : '')
  return `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}: ${list}`
}

const weekdayOf = (day: string) => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}
const daysInMonth = (day: string) => {
  const [y, m] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

/**
 * The tasks worth listing in the digest of `day` ('YYYY-MM-DD', household
 * zone). Tasks carry no due date, so recurrence says when they come up:
 * daily every day; weekly on the weekday, monthly on the day of the month
 * (clamped to the month's last day) of created_at in the household zone; a
 * one-off (no recurrence) every day until it is completed. A task done on the
 * household's current day is left out of today's digest.
 */
export function tasksDueOn(tasks: readonly PlannerTask[], day: string, isToday: boolean, tz: string): PlannerTask[] {
  return tasks.filter((t) => {
    if (isToday && t.done_today) return false
    if (t.recurrence === undefined) return true
    if (t.recurrence === null || t.recurrence === 'none' || t.recurrence === '') return !t.done_ever
    if (t.recurrence === 'daily') return true
    const created = t.created_at ? new Date(t.created_at) : null
    if (!created || Number.isNaN(created.getTime())) return true
    const anchor = toWallClock(created, tz).slice(0, 10)
    if (t.recurrence === 'weekly') return weekdayOf(anchor) === weekdayOf(day)
    if (t.recurrence === 'monthly') {
      return Math.min(Number(anchor.slice(8, 10)), daysInMonth(day)) === Number(day.slice(8, 10))
    }
    return true
  })
}

/** Plan up to `limit` notifications, earliest first. Never throws on bad rows; it skips them. */
export function planNotifications(input: PlanInput): PlannedNotification[] {
  const { events, tasks, prefs, now, tz } = input
  const limit = Math.min(input.limit ?? MAX_NOTIFICATIONS, MAX_NOTIFICATIONS)
  const windowDays = input.windowDays ?? DEFAULT_WINDOW_DAYS
  const nowMs = now.getTime()
  const endMs = nowMs + windowDays * DAY_MS
  const quiet = resolveQuietWindow(prefs, input.household)
  const byId = new Map<string, PlannedNotification>()

  const inWindow = (d: Date) => d.getTime() > nowMs && d.getTime() <= endMs

  if (prefs.event_reminders) {
    for (const ev of events) {
      try {
        const id = `event:${ev.id}:${ev.start_time}`
        // null = no reminder ("None"), for timed and all-day events alike.
        if (ev.reminder_minutes === null || ev.reminder_minutes === undefined) continue
        const lead = Math.max(0, ev.reminder_minutes)
        let fire: Date
        let deadline: number
        if (ev.all_day) {
          const day = ev.start_time.slice(0, 10)
          const nominal = parseWallClock(`${day}T${ALL_DAY_REMINDER_TIME}:00`, tz)
          fire = new Date(nominal.getTime() - lead * MINUTE_MS)
          deadline = parseWallClock(`${addDays(day, 1)}T00:00:00`, tz).getTime()
        } else {
          const start = parseWallClock(ev.start_time, tz)
          fire = new Date(start.getTime() - lead * MINUTE_MS)
          deadline = start.getTime()
        }
        // Past reminders are dropped as they are; only upcoming ones get pushed.
        if (fire.getTime() <= nowMs) continue
        const pushed = afterQuietHours(fire, quiet, tz)
        if (pushed.getTime() > deadline || !inWindow(pushed)) continue
        byId.set(id, {
          id,
          fireAt: pushed,
          title: ev.title,
          body: eventBody(ev, lead, input.timeFormat ?? DEFAULT_TIME_FORMAT),
          data: { kind: 'event', eventId: ev.id, url: `/event/${ev.id}` },
        })
      } catch {
        // A malformed wall-clock string or zone must not take the others down.
      }
    }
  }

  if (prefs.task_digest && tasks.length > 0) {
    const digestMinutes = parseTimeOfDay(prefs.task_digest_time) ?? parseTimeOfDay(DEFAULT_DIGEST_TIME)!
    const today = toWallClock(now, tz).slice(0, 10)
    // windowDays + 1 days cover a window that ends mid-day; inWindow trims.
    for (let i = 0; i <= windowDays; i++) {
      const day = addDays(today, i)
      const fire = afterQuietHours(parseWallClock(atTime(day, digestMinutes), tz), quiet, tz)
      if (fire.getTime() <= nowMs || !inWindow(fire)) continue
      const due = tasksDueOn(tasks, day, day === today, tz)
      if (due.length === 0) continue
      const id = `digest:${day}`
      byId.set(id, {
        id,
        fireAt: fire,
        title: 'Tasks for today',
        body: digestBody(due),
        data: { kind: 'digest', day, url: '/(tabs)/tasks?segment=tasks' },
      })
    }
  }

  return [...byId.values()]
    .sort((a, b) => a.fireAt.getTime() - b.fireAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, limit)
}
