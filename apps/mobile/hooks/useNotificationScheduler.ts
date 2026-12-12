import { useEffect } from 'react'
import { AppState, type AppStateStatus } from 'react-native'
import { getDb, getRepos } from '../lib/db/client'
import { loadTimeFormat } from '../lib/time-format-store'
import { subscribe } from '../lib/db/bus'
import { logError } from '../lib/logger'
import { eventWindow } from '../lib/notifications/build-plan'
import { affectsNotifications, createDebouncer } from '../lib/notifications/debounce'
import { createRescheduler, type RescheduleResult } from '../lib/notifications/reschedule'
import { nextRescheduleAt } from '../lib/notifications/schedule-timer'
import { notificationScheduler } from '../lib/notifications/scheduler'

const DEBOUNCE_MS = 1000

const rescheduler = createRescheduler({
  scheduler: notificationScheduler,
  // The household timezone comes from the households repo, never the device.
  async load(now) {
    const repos = await getRepos()
    const household = await repos.households.get()
    if (!household) return null // before onboarding there is nothing to remind about
    const prefs = await repos.notificationPrefs.get()
    if (!prefs.event_reminders && !prefs.task_digest) return { prefs, household, eventRows: [], tasks: [] }
    const win = eventWindow(now, household.timezone)
    const [eventRows, tasks] = await Promise.all([
      prefs.event_reminders ? repos.events.listRange(household.id, win.start, win.end) : Promise.resolve([]),
      prefs.task_digest ? repos.tasks.listWithCompletions(household.id) : Promise.resolve([]),
    ])
    return { prefs, household, eventRows, tasks, timeFormat: await loadTimeFormat(await getDb()) }
  },
})

/**
 * Read the database, plan, and replace the OS's pending notifications.
 * Exported for the shell and Settings (e.g. right after the user grants
 * permission); the hook below calls it for you. Overlapping calls are safe:
 * only the newest one's result is applied.
 */
export function rescheduleNotifications(now = new Date()): Promise<RescheduleResult> {
  return rescheduler.run(now)
}

/**
 * Cancel every pending notification now and drop any reschedule in flight
 * (its reads may predate the change). Used by erase-all.
 */
export function cancelScheduledNotifications(): Promise<void> {
  return rescheduler.cancelAll()
}

/**
 * Keeps the OS's pending local notifications in step with the database:
 * reschedules on mount, when the app returns to the foreground, and 1s after
 * the last change to events, tasks, notification prefs or the household.
 *
 * Mount it ONCE near the root, after the database is usable (the shell task
 * wires it into app/_layout.tsx; this hook is deliberately not mounted yet).
 * It never asks for permission: scheduling is a no-op until the user has
 * enabled notifications from Settings and granted the OS prompt.
 */
export function useNotificationScheduler(): void {
  useEffect(() => {
    notificationScheduler.installForegroundHandler()
    let active = true
    let timer: ReturnType<typeof setTimeout> | null = null

    const run = () => {
      if (!active) return
      const now = new Date()
      rescheduleNotifications(now)
        .then((result) => {
          if (!active || result.status === 'stale') return // a newer run owns the timer
          if (timer) clearTimeout(timer)
          timer = null
          if (result.status !== 'scheduled') return // nothing to refill; a db change re-runs us
          // An always-on iPad never leaves the foreground: refill the 60-slot
          // plan when its last notification has fired, and roll the window and
          // the digest at household midnight.
          const delay = nextRescheduleAt(result.plan, now, result.tz).getTime() - now.getTime()
          timer = setTimeout(run, delay)
        })
        .catch((err) => logError('notifications', err, { step: 'reschedule' }))
    }
    const debounced = createDebouncer(run, DEBOUNCE_MS)

    run()
    const unsubscribe = subscribe((table) => {
      if (affectsNotifications(table)) debounced.trigger()
    })
    const sub = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'active') run()
    })

    return () => {
      active = false
      if (timer) clearTimeout(timer)
      debounced.cancel()
      unsubscribe()
      sub.remove()
    }
  }, [])
}
