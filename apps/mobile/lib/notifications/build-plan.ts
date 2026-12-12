/**
 * Everything between the database rows and the planner, pure: expands the
 * events with the SAME expansion the calendar uses (lib/recurrence
 * expandEventRows: exdates and override rows honoured, occurrence ids), in the
 * household timezone, then plans. The hook only fetches the rows and calls
 * this.
 */
import type { EventRecord, HouseholdRecord, NotificationPrefsRecord, TaskCompletionRecord, TaskRecord } from '../db/rows'
import type { TimeFormatPreference } from '../dates'
import { expandEventRows } from '../recurrence'
import { householdDayWindow } from '../taskDay'
import { toWallClock } from '../wallclock'
import { DEFAULT_WINDOW_DAYS, planNotifications, type PlannedNotification, type PlannerEvent, type PlannerTask } from './planner'

const DAY_MS = 86_400_000
/** Reminders can lead their event by days; look this far past the window for events. */
export const LOOKAHEAD_EXTRA_DAYS = 2

/** Wall-clock [start, end) in the household timezone the events must be fetched and expanded for. */
export function eventWindow(now: Date, tz: string, windowDays = DEFAULT_WINDOW_DAYS): { start: string; end: string } {
  return {
    start: toWallClock(now, tz),
    end: toWallClock(new Date(now.getTime() + (windowDays + LOOKAHEAD_EXTRA_DAYS) * DAY_MS), tz),
  }
}

/** A task row with its completions (tasks.listWithCompletions, no `since`). */
export type PlanTask = Pick<TaskRecord, 'id' | 'title' | 'recurrence' | 'created_at'> & {
  completions: readonly Pick<TaskCompletionRecord, 'completed_at'>[]
}

export interface BuildPlanInput {
  /** events.listRange rows for eventWindow(): masters, overrides and single events. */
  eventRows: readonly EventRecord[]
  tasks: readonly PlanTask[]
  prefs: NotificationPrefsRecord
  household: Pick<HouseholdRecord, 'timezone' | 'sleep_start' | 'sleep_end'>
  now: Date
  /** How times in the text are written (the household's choice). */
  timeFormat?: TimeFormatPreference
}

export function buildNotificationPlan(input: BuildPlanInput): PlannedNotification[] {
  const { prefs, household, now } = input
  const tz = household.timezone
  const win = eventWindow(now, tz)
  const events: PlannerEvent[] = prefs.event_reminders
    ? expandEventRows(input.eventRows, win.start, win.end).map((o) => ({
        id: o.id, // occurrence id for series entries, so the app can open that occurrence
        title: o.title,
        start_time: o.start_time,
        all_day: !!o.all_day,
        reminder_minutes: o.reminder_minutes,
        location: o.location,
      }))
    : []
  return planNotifications({
    events,
    tasks: prefs.task_digest ? input.tasks.map((t) => toPlannerTask(t, tz, now)) : [],
    prefs,
    now,
    tz,
    household,
    timeFormat: input.timeFormat,
  })
}

function toPlannerTask(t: PlanTask, tz: string, now: Date): PlannerTask {
  const day = householdDayWindow(tz, now)
  return {
    id: t.id,
    title: t.title,
    recurrence: t.recurrence,
    created_at: t.created_at,
    done_ever: t.completions.length > 0,
    done_today: t.completions.some((c) => c.completed_at >= day.startIso && c.completed_at < day.endIso),
  }
}
