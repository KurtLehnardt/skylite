import { describe, expect, it, vi } from 'vitest'
import { ALL_TABLES, createBus } from '../lib/db/bus'
import { SYNCED_TABLES } from '../lib/db/migrations'
import {
  HOUSEHOLD_CONTEXT_TABLES,
  LOCAL_TABLE_QUERY_KEYS,
  createInvalidationBatcher,
  planInvalidation,
  type InvalidationPlan,
} from './useLocalInvalidation'

/**
 * The query-key table of the removed cloud realtime hook, inlined so the local
 * mapping is checked against it. The local mapping must keep every one of
 * these keys.
 */
const REALTIME_TABLE_QUERY_KEYS: Readonly<Record<string, readonly string[]>> = {
  events: ['events', 'event'],
  synced_events: ['events'],
  tasks: ['tasks', 'star-balances'],
  task_completions: ['tasks', 'star-balances', 'rewards', 'reward-redemptions'],
  lists: ['lists'],
  list_items: ['lists', 'list-detail'],
  meals: ['meals'],
  recipes: ['recipes', 'recipe', 'meals'],
  rewards: ['rewards'],
  reward_redemptions: ['rewards', 'reward-redemptions', 'star-balances'],
}

const sorted = (xs: string[]) => [...xs].sort()

describe('planInvalidation (local table -> query keys)', () => {
  it('maps one table to its keys', () => {
    expect(planInvalidation(['events'])).toEqual({ keys: ['events', 'event'], household: false })
    expect(sorted(planInvalidation(['reward_redemptions']).keys)).toEqual(
      sorted(['rewards', 'reward-redemptions', 'star-balances'])
    )
  })

  it('dedupes keys across tables', () => {
    const { keys } = planInvalidation(['lists', 'list_items', 'lists'])
    expect(sorted(keys)).toEqual(['list-detail', 'lists'])
  })

  it('refreshes event views (joined member name/color) and balances when members change', () => {
    const plan = planInvalidation(['members'])
    expect(plan.household).toBe(true)
    for (const key of ['events', 'event', 'star-balances', 'task-completions']) expect(plan.keys).toContain(key)
  })

  it('flags HouseholdContext for households, which has no query keys', () => {
    expect(planInvalidation(['households'])).toEqual({ keys: [], household: true })
  })

  it('ignores tables nobody queries', () => {
    expect(planInvalidation(['change_log'])).toEqual({ keys: [], household: false })
  })

  it('refreshes HouseholdContext when kv changes (current member, onboarding)', () => {
    expect(planInvalidation(['kv'])).toEqual({ keys: ['screensaver-settings', 'time-format'], household: true })
  })

  it('has a key family for pantry_items', () => {
    expect(planInvalidation(['pantry_items'])).toEqual({ keys: ['pantry'], household: false })
  })

  it('meals also invalidates events and event (meal-linked events change and cascade with meals)', () => {
    expect(planInvalidation(['meals'])).toEqual({ keys: ['meals', 'events', 'event'], household: false })
  })

  it('has a key family for notification_prefs', () => {
    expect(planInvalidation(['notification_prefs'])).toEqual({ keys: ['notification-prefs'], household: false })
  })

  it('tasks also invalidates rewards and task-completions', () => {
    const { keys } = planInvalidation(['tasks'])
    for (const key of ['tasks', 'task', 'star-balances', 'rewards', 'task-completions']) expect(keys).toContain(key)
  })

  it('ALL_TABLES invalidates every key and the household', () => {
    const plan = planInvalidation([ALL_TABLES])
    const every = new Set(Object.values(LOCAL_TABLE_QUERY_KEYS).flat())
    expect(sorted(plan.keys)).toEqual(sorted([...every]))
    expect(plan.household).toBe(true)
  })

  it('covers every synced local table', () => {
    for (const table of SYNCED_TABLES) {
      const covered = table in LOCAL_TABLE_QUERY_KEYS || HOUSEHOLD_CONTEXT_TABLES.includes(table)
      expect(covered, table).toBe(true)
    }
  })

  it('has no synced_events entry (dropped locally)', () => {
    expect('synced_events' in LOCAL_TABLE_QUERY_KEYS).toBe(false)
  })

  it('keeps every key the removed realtime hook invalidated for the tables both know', () => {
    for (const [table, keys] of Object.entries(REALTIME_TABLE_QUERY_KEYS)) {
      if (table === 'synced_events') continue
      for (const key of keys) expect(LOCAL_TABLE_QUERY_KEYS[table], `${table} -> ${key}`).toContain(key)
    }
  })
})

describe('createInvalidationBatcher (the hook flush)', () => {
  // A bus whose flush runs when the test says so, synchronously.
  function manualBus() {
    let pending: (() => void) | null = null
    const bus = createBus({ schedule: (flush) => (pending = flush) })
    return { bus, flush: () => pending?.() }
  }

  it('applies one plan per bus flush, after a microtask, covering every table in it', async () => {
    const { bus, flush } = manualBus()
    const plans: InvalidationPlan[] = []
    const batcher = createInvalidationBatcher((p) => plans.push(p))
    bus.subscribe(batcher.listener)
    bus.emit('lists')
    bus.emit('kv')
    bus.emit('list_items')
    flush()
    expect(plans).toEqual([]) // nothing yet: the listener only collects
    await Promise.resolve()
    expect(plans).toHaveLength(1)
    expect([...plans[0].keys].sort()).toEqual(['list-detail', 'lists', 'screensaver-settings', 'time-format'])
    expect(plans[0].household).toBe(true)
  })

  it('starts a new batch for the next flush', async () => {
    const { bus, flush } = manualBus()
    const apply = vi.fn()
    bus.subscribe(createInvalidationBatcher(apply).listener)
    bus.emit('meals')
    flush()
    await Promise.resolve()
    bus.emit('events')
    flush()
    await Promise.resolve()
    expect(apply.mock.calls.map(([p]) => p.keys)).toEqual([['meals', 'events', 'event'], ['events', 'event']])
  })

  it('drops a pending batch after dispose (unmount)', async () => {
    const { bus, flush } = manualBus()
    const apply = vi.fn()
    const batcher = createInvalidationBatcher(apply)
    bus.subscribe(batcher.listener)
    bus.emit('meals')
    flush()
    batcher.dispose()
    await Promise.resolve()
    expect(apply).not.toHaveBeenCalled()
  })
})
