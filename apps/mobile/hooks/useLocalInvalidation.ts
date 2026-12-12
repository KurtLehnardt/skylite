import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ALL_TABLES, subscribe, type BusListener } from '../lib/db/bus'

/**
 * Query key prefixes that read each local table. The local successor of
 * the query-key table of the removed cloud realtime hook (same keys), with these changes:
 *   - no synced_events: external calendars are dropped locally
 *   - members: events.listRange joins member name/color, and balances and
 *     task/reward screens show members, so a member change refreshes those
 *   - task_completions / tasks also refresh the task detail screen
 *     (['task', id], ['task-completions', id] in app/task/[id].tsx)
 *   - members also refreshes 'task-completions': the task history names who
 *     marked each completion done (schema v7), removed members included
 *   - tasks also refreshes 'task-completions' and 'rewards': deleting a task
 *     nulls its completions' task_id (ON DELETE SET NULL), and reward screens
 *     show balances and what tasks are worth
 *   - notification_prefs -> 'notification-prefs' (device-local settings)
 *   - meals also refreshes 'events' / 'event': a meal can have a linked
 *     calendar event (events.meal_id, v2), which changes and is deleted
 *     (ON DELETE CASCADE) with its meal
 *   - pantry_items -> 'pantry' (v2)
 *
 * Keys in use (hooks/queries/*, app/task/[id].tsx):
 *   ['events', householdId, start, end]   ['event', id]
 *   ['tasks', householdId, tz]            ['task', id]   ['task-completions', id]
 *   ['star-balances', householdId]
 *   ['lists', householdId]                ['list-detail', listId]
 *   ['meals', householdId, start, end]
 *   ['recipes', householdId]              ['recipe', id]
 *   ['rewards', householdId]              ['reward-redemptions', householdId]
 *   ['notification-prefs']                ['pantry', ...] (pantry screens, a later task)
 *   ['albums', ...]  ['media', ...]       (Photos screens, issue #176)
 *   ['screensaver-settings']              (kv: hooks/useScreensaverSettings.ts)
 *   ['time-format']                       (kv: hooks/useTimeFormat.ts)
 */
export const LOCAL_TABLE_QUERY_KEYS: Readonly<Record<string, readonly string[]>> = {
  events: ['events', 'event'],
  tasks: ['tasks', 'task', 'task-completions', 'star-balances', 'rewards'],
  task_completions: ['tasks', 'task', 'task-completions', 'star-balances', 'rewards', 'reward-redemptions'],
  lists: ['lists', 'list-detail'],
  list_items: ['lists', 'list-detail'],
  meals: ['meals', 'events', 'event'],
  recipes: ['recipes', 'recipe', 'meals'],
  rewards: ['rewards', 'reward-redemptions'],
  reward_redemptions: ['rewards', 'reward-redemptions', 'star-balances'],
  members: ['events', 'event', 'tasks', 'task', 'task-completions', 'star-balances', 'rewards', 'reward-redemptions'],
  notification_prefs: ['notification-prefs'],
  // kv also feeds HouseholdContext (HOUSEHOLD_CONTEXT_TABLES); this key is the screensaver settings (device-local).
  kv: ['screensaver-settings', 'time-format'],
  pantry_items: ['pantry'],
  // Schema v4 member sets: read as part of events and tasks.
  event_members: ['events', 'event'],
  task_members: ['tasks', 'task'],
  // Schema v5 photos: albums show a cover and a count, so both refresh both.
  albums: ['albums', 'media'],
  media: ['albums', 'media'],
}

/**
 * Tables whose data lives in HouseholdContext rather than TanStack Query.
 * kv is here because HouseholdContext holds the device's current member
 * (kv current_member_id) and onboarding state (kv onboarding_complete).
 */
export const HOUSEHOLD_CONTEXT_TABLES: readonly string[] = ['households', 'members', 'kv']

export interface InvalidationPlan {
  /** Query key prefixes to invalidate, each once. */
  keys: string[]
  /** True when HouseholdContext must refetch. */
  household: boolean
}

/**
 * Pure: the invalidations a set of changed tables (as delivered by the db
 * bus, ALL_TABLES included) calls for. Unknown tables (change_log) map to
 * nothing.
 */
export function planInvalidation(tables: Iterable<string>): InvalidationPlan {
  const keys = new Set<string>()
  let household = false
  for (const table of tables) {
    if (table === ALL_TABLES) {
      for (const k of Object.values(LOCAL_TABLE_QUERY_KEYS)) k.forEach((key) => keys.add(key))
      household = true
      continue
    }
    LOCAL_TABLE_QUERY_KEYS[table]?.forEach((key) => keys.add(key))
    if (HOUSEHOLD_CONTEXT_TABLES.includes(table)) household = true
  }
  return { keys: [...keys], household }
}

export interface LocalInvalidationOptions {
  /** Called when households/members/kv changed (HouseholdContext refetch). */
  onHouseholdChange?: () => void
}

/**
 * A bus listener that gathers the tables of one synchronous bus flush and,
 * in a microtask, hands `apply` a single plan for all of them. After
 * `dispose()` a pending batch is dropped.
 */
export function createInvalidationBatcher(apply: (plan: InvalidationPlan) => void): {
  listener: BusListener
  dispose(): void
} {
  let batch: Set<string> | null = null
  let active = true
  return {
    listener: (table) => {
      if (batch) {
        batch.add(table)
        return
      }
      batch = new Set([table])
      // The bus delivers one flush synchronously; collect it, then act once.
      queueMicrotask(() => {
        const tables = batch ?? new Set<string>()
        batch = null
        if (active) apply(planInvalidation(tables))
      })
    },
    dispose: () => {
      active = false
    },
  }
}

/**
 * Subscribes to the local db bus and invalidates the TanStack Query keys that
 * read each changed table. The bus already coalesces a tick's emits; the
 * tables of one flush are gathered here and invalidated together, each key
 * once. Mount once, inside QueryClientProvider (wired in by a later task).
 */
export function useLocalInvalidation(opts: LocalInvalidationOptions = {}): void {
  const queryClient = useQueryClient()
  const onHouseholdChangeRef = useRef(opts.onHouseholdChange)

  useEffect(() => {
    onHouseholdChangeRef.current = opts.onHouseholdChange
  }, [opts.onHouseholdChange])

  useEffect(() => {
    const batcher = createInvalidationBatcher((plan) => {
      for (const key of plan.keys) void queryClient.invalidateQueries({ queryKey: [key] })
      if (plan.household) onHouseholdChangeRef.current?.()
    })
    const unsubscribe = subscribe(batcher.listener)
    return () => {
      batcher.dispose()
      unsubscribe()
    }
  }, [queryClient])
}
