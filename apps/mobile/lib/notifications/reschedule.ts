/**
 * One reschedule run, as a unit tests can drive: load -> plan -> schedule.
 *
 * Runs can overlap (foreground, bus change, timer). Each run takes a number
 * when it starts; after its (slow) database reads it checks that it is still
 * the newest run and, if not, drops its result instead of touching the OS.
 * The check and the scheduler call happen in the same synchronous step, and
 * the scheduler executes its calls in order, so an older plan can never land
 * after a newer run's cancelAll or plan.
 *
 * With no household (before onboarding, or right after erase-all) a run
 * cancels everything still pending. `cancelAll()` does the same at once and
 * also invalidates every run in flight, so a run whose reads started before an
 * erase can never schedule after it.
 */
import type { EventRecord, HouseholdRecord, NotificationPrefsRecord } from '../db/rows'
import type { TimeFormatPreference } from '../dates'
import { buildNotificationPlan, type PlanTask } from './build-plan'
import type { PlannedNotification } from './planner'
import type { Scheduler } from './scheduler'

export interface RescheduleInputs {
  prefs: NotificationPrefsRecord
  household: Pick<HouseholdRecord, 'timezone' | 'sleep_start' | 'sleep_end'>
  eventRows: readonly EventRecord[]
  tasks: readonly PlanTask[]
  timeFormat?: TimeFormatPreference
}

export type RescheduleResult =
  | { status: 'stale' }
  | { status: 'no-household' }
  | { status: 'cancelled' }
  | { status: 'scheduled'; plan: PlannedNotification[]; tz: string }

export interface Rescheduler {
  run(now?: Date): Promise<RescheduleResult>
  /** Drop every run in flight and cancel all pending notifications. */
  cancelAll(): Promise<void>
}

export function createRescheduler(deps: {
  /** Read what the plan needs; null when there is no household yet. */
  load(now: Date): Promise<RescheduleInputs | null>
  scheduler: Pick<Scheduler, 'cancelAll' | 'schedulePlan'>
}): Rescheduler {
  let latest = 0
  return {
    async run(now = new Date()) {
      const me = ++latest
      const inputs = await deps.load(now)
      if (me !== latest) return { status: 'stale' }
      if (!inputs) {
        await deps.scheduler.cancelAll()
        return { status: 'no-household' }
      }
      const { prefs, household } = inputs
      if (!prefs.event_reminders && !prefs.task_digest) {
        await deps.scheduler.cancelAll()
        return { status: 'cancelled' }
      }
      const plan = buildNotificationPlan({ eventRows: inputs.eventRows, tasks: inputs.tasks, prefs, household, now, timeFormat: inputs.timeFormat })
      await deps.scheduler.schedulePlan(plan)
      return { status: 'scheduled', plan, tz: household.timezone }
    },
    cancelAll() {
      ++latest
      return deps.scheduler.cancelAll()
    },
  }
}
