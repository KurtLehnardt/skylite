import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { subscribe } from '../bus'
import { runMigrations } from '../migrations'
import { openNodeDriver } from '../testing/node-driver'
import { householdDayWindow, isCompletedToday } from '../../taskDay'
import { createRepos } from './index'
import type { Repos } from './types'

let db: ReturnType<typeof openNodeDriver>
let repos: Repos

beforeEach(async () => {
  db = openNodeDriver()
  await runMigrations(db)
  await db.exec(`
    INSERT INTO households (id, name, timezone) VALUES ('h1', 'Home', 'Pacific/Auckland');
    INSERT INTO members (id, household_id, name, color, sort_order) VALUES ('ann', 'h1', 'Ann', '#f00', 0);
    INSERT INTO members (id, household_id, name, color, sort_order) VALUES ('bo', 'h1', 'Bo', '#0f0', 1);
  `)
  repos = createRepos(db)
})
afterEach(() => db.close())

const task = (title: string, extra: Record<string, unknown> = {}) =>
  repos.tasks.create({ household_id: 'h1', title, ...extra })

describe('tasks CRUD', () => {
  it('creates with defaults, assignment and a generated id', async () => {
    const t = await task('Dishes', { assigned_member_id: 'ann', star_value: 3, recurrence: 'daily' })
    expect(t.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(t).toMatchObject({ title: 'Dishes', assigned_member_id: 'ann', star_value: 3, recurrence: 'daily', description: null })
    expect((await task('Plain')).star_value).toBe(1)
    expect(await repos.tasks.get(t.id)).toEqual(t)
    expect(await repos.tasks.get('nope')).toBeNull()
  })

  it('update changes only given fields, null clears, unknown id gives null', async () => {
    const t = await task('Dishes', { assigned_member_id: 'ann', category: 'kitchen', star_value: 2 })
    const u = await repos.tasks.update(t.id, { title: 'Dishes!', assigned_member_id: null, category: undefined })
    expect(u).toMatchObject({ title: 'Dishes!', assigned_member_id: null, category: 'kitchen', star_value: 2 })
    expect(await repos.tasks.update('nope', { title: 'x' })).toBeNull()
    expect(await repos.tasks.update(t.id, {})).toMatchObject({ title: 'Dishes!' })
  })

  it('rejects an out-of-range star_value', async () => {
    await expect(task('Bad', { star_value: 101 })).rejects.toThrow()
  })

  it('list is created_at desc', async () => {
    await task('old', { created_at: '2026-01-01T00:00:00.000Z' })
    await task('new', { created_at: '2026-03-01T00:00:00.000Z' })
    await task('mid', { created_at: '2026-02-01T00:00:00.000Z' })
    expect((await repos.tasks.list('h1')).map((t) => t.title)).toEqual(['new', 'mid', 'old'])
  })
})

describe('complete / uncomplete', () => {
  it('takes stars from the task, not the caller, and snapshots the value', async () => {
    const t = await task('Vacuum', { star_value: 4 })
    const c = await repos.tasks.complete(t.id, 'ann')
    expect(c).toMatchObject({ task_id: t.id, member_id: 'ann', stars_earned: 4 })
    await repos.tasks.update(t.id, { star_value: 9 })
    const c2 = await repos.tasks.complete(t.id, 'ann')
    expect(c2.stars_earned).toBe(9)
    // The first snapshot is unchanged by the later price change.
    expect((await repos.taskCompletions.get(c.id))?.stars_earned).toBe(4)
    expect((await repos.balances.forMember('ann')).earned).toBe(13)
  })

  it('taskCompletions.create snapshots the star value too', async () => {
    const t = await task('Mow', { star_value: 5 })
    const c = await repos.taskCompletions.create({ task_id: t.id, member_id: 'bo' })
    expect(c.stars_earned).toBe(5)
  })

  it('cannot take stars from the caller (compile time and hostile input)', async () => {
    const t = await task('Typed', { star_value: 2 })
    // @ts-expect-error stars_earned always comes from tasks.star_value
    const c = await repos.tasks.complete(t.id, 'ann', { stars_earned: 99 })
    expect(c.stars_earned).toBe(2)
    // @ts-expect-error stars_earned always comes from tasks.star_value
    const c2 = await repos.taskCompletions.create({ task_id: t.id, member_id: 'ann', stars_earned: 99 })
    expect(c2.stars_earned).toBe(2)
    const c3 = await repos.taskCompletions.create({ task_id: t.id, member_id: 'ann', stars_earned: 99 } as never)
    expect(c3.stars_earned).toBe(2)
    expect((await repos.balances.forMember('ann')).earned).toBe(6)
  })

  it('rejects an unknown task or member', async () => {
    const t = await task('X')
    await expect(repos.tasks.complete('nope', 'ann')).rejects.toThrow(/not found/)
    await expect(repos.tasks.complete(t.id, 'ghost')).rejects.toThrow(/not found/)
    expect(await repos.taskCompletions.listForTask(t.id)).toEqual([])
  })

  it('rejects a malformed completedAt and normalises a valid one', async () => {
    const t = await task('X')
    await expect(repos.tasks.complete(t.id, 'ann', { completedAt: 'yesterday' })).rejects.toThrow(/completedAt/)
    // No offset: would be read in the device zone, so it is refused (any TZ).
    await expect(repos.tasks.complete(t.id, 'ann', { completedAt: '2026-12-05T10:00:00' })).rejects.toThrow(/offset/)
    await expect(repos.tasks.complete(t.id, 'ann', { completedAt: '2026-12-05' })).rejects.toThrow(/offset/)
    await expect(repos.tasks.uncomplete(t.id, 'ann', '2026-12-05T10:00:00')).rejects.toThrow(/offset/)
    const off = await repos.tasks.complete(t.id, 'ann', { completedAt: '2026-12-05T23:00:00+13:00' })
    expect(off.completed_at).toBe('2026-12-05T10:00:00.000Z')
    const c = await repos.tasks.complete(t.id, 'ann', { completedAt: '2026-12-05T10:00:00Z' })
    expect(c.completed_at).toBe('2026-12-05T10:00:00.000Z')
  })

  it('uncomplete removes only that member\'s newest completion inside the window', async () => {
    const t = await task('Trash', { star_value: 2 })
    await repos.tasks.complete(t.id, 'ann', { completedAt: '2026-12-04T09:00:00.000Z' })
    const today1 = await repos.tasks.complete(t.id, 'ann', { completedAt: '2026-12-05T08:00:00.000Z' })
    const today2 = await repos.tasks.complete(t.id, 'ann', { completedAt: '2026-12-05T09:00:00.000Z' })
    const bo = await repos.tasks.complete(t.id, 'bo', { completedAt: '2026-12-05T09:30:00.000Z' })

    expect(await repos.tasks.uncomplete(t.id, 'ann', '2026-12-05T00:00:00.000Z')).toBe(true)
    const ids = (await repos.taskCompletions.listForTask(t.id)).map((c) => c.id)
    expect(ids).toContain(today1.id)
    expect(ids).toContain(bo.id)
    expect(ids).not.toContain(today2.id)
    expect((await repos.balances.forMember('ann')).earned).toBe(4)

    expect(await repos.tasks.uncomplete(t.id, 'ann', '2026-12-05T00:00:00.000Z')).toBe(true)
    // Only yesterday's is left, outside the window: nothing to undo.
    expect(await repos.tasks.uncomplete(t.id, 'ann', '2026-12-05T00:00:00.000Z')).toBe(false)
    expect((await repos.taskCompletions.listForMember('ann')).length).toBe(1)
  })
})

describe('completed_by (schema v7)', () => {
  beforeEach(async () => {
    await db.exec(
      `INSERT INTO members (id, household_id, name, color, sort_order, deleted_at) VALUES ('ex', 'h1', 'Ex', '#00f', 2, '2026-01-01T00:00:00.000Z')`
    )
  })

  it('defaults to the member themselves (a self-completion), on complete and create', async () => {
    const t = await task('Dishes')
    expect(await repos.tasks.complete(t.id, 'ann')).toMatchObject({ member_id: 'ann', completed_by: 'ann' })
    expect(await repos.taskCompletions.create({ task_id: t.id, member_id: 'bo' })).toMatchObject({ completed_by: 'bo' })
  })

  it('records another acting member, or nobody when null is given', async () => {
    const t = await task('Dishes')
    expect(await repos.tasks.complete(t.id, 'bo', { completedBy: 'ann' })).toMatchObject({ member_id: 'bo', completed_by: 'ann' })
    expect(await repos.tasks.complete(t.id, 'bo', { completedBy: null })).toMatchObject({ member_id: 'bo', completed_by: null })
    const since = householdDayWindow('Pacific/Auckland').startIso
    expect(await repos.tasks.complete(t.id, 'ann', { onceSinceIso: since, completedBy: 'bo' })).toMatchObject({ completed_by: 'bo' })
  })

  it('every reader returns completed_by', async () => {
    const t = await task('Dishes')
    const c = await repos.tasks.complete(t.id, 'bo', { completedBy: 'ann' })
    expect((await repos.taskCompletions.get(c.id))?.completed_by).toBe('ann')
    expect((await repos.taskCompletions.listForTask(t.id))[0].completed_by).toBe('ann')
    expect((await repos.taskCompletions.listForMember('bo'))[0].completed_by).toBe('ann')
    expect((await repos.taskCompletions.listForHousehold('h1'))[0].completed_by).toBe('ann')
    const [withCompletions] = await repos.tasks.listWithCompletions('h1')
    expect(withCompletions.completions[0]).toEqual(c)
  })

  it('refuses a removed or unknown actor and records nothing', async () => {
    const t = await task('Dishes')
    await expect(repos.tasks.complete(t.id, 'bo', { completedBy: 'ex' })).rejects.toThrow(/actor ex is missing, removed/)
    await expect(repos.tasks.complete(t.id, 'bo', { completedBy: 'ghost' })).rejects.toThrow(/actor ghost/)
    const since = householdDayWindow('Pacific/Auckland').startIso
    await expect(repos.tasks.complete(t.id, 'bo', { onceSinceIso: since, completedBy: 'ghost' })).rejects.toThrow(/actor ghost/)
    expect(await repos.taskCompletions.listForTask(t.id)).toEqual([])
  })

  it('cannot be changed afterwards (the same value is a no-op)', async () => {
    const t = await task('Dishes')
    const c = await repos.tasks.complete(t.id, 'bo', { completedBy: 'ann' })
    await expect(repos.taskCompletions.update(c.id, { completed_by: 'bo' })).rejects.toThrow(/completed_by cannot be changed/)
    await expect(repos.taskCompletions.update(c.id, { completed_by: null })).rejects.toThrow(/completed_by cannot be changed/)
    expect(await repos.taskCompletions.update(c.id, { completed_by: 'ann' })).toEqual(c)
  })
})

describe('once per household day', () => {
  const tz = 'Pacific/Auckland'
  const day1 = new Date('2026-12-05T20:00:00.000Z') // Dec 6, 09:00 in Auckland
  const day2 = new Date('2026-12-06T20:00:00.000Z') // Dec 7, 09:00 in Auckland

  it('two rapid complete() calls award once', async () => {
    const t = await task('Dishes', { star_value: 3 })
    const since = householdDayWindow(tz, day1).startIso
    const results = await Promise.all([
      repos.tasks.complete(t.id, 'ann', { onceSinceIso: since, completedAt: day1.toISOString() }),
      repos.tasks.complete(t.id, 'ann', { onceSinceIso: since, completedAt: day1.toISOString() }),
      repos.tasks.complete(t.id, 'ann', { onceSinceIso: since, completedAt: day1.toISOString() }),
    ])
    expect(results.filter((r) => r !== null)).toHaveLength(1)
    expect(results.filter((r) => r === null)).toHaveLength(2)
    expect((await repos.balances.forMember('ann')).earned).toBe(3)
  })

  it('the next household day awards again', async () => {
    const t = await task('Dishes', { star_value: 3 })
    await repos.tasks.complete(t.id, 'ann', { onceSinceIso: householdDayWindow(tz, day1).startIso, completedAt: day1.toISOString() })
    const nextStart = householdDayWindow(tz, day2).startIso
    expect(nextStart).toBe('2026-12-06T11:00:00.000Z')
    expect(await repos.tasks.complete(t.id, 'ann', { onceSinceIso: nextStart, completedAt: day2.toISOString() })).not.toBeNull()
    expect(await repos.tasks.complete(t.id, 'ann', { onceSinceIso: nextStart, completedAt: day2.toISOString() })).toBeNull()
    expect((await repos.balances.forMember('ann')).earned).toBe(6)
  })

  it('two different members each earn', async () => {
    const t = await task('Dishes', { star_value: 2 })
    const since = householdDayWindow(tz, day1).startIso
    const [a, b] = await Promise.all([
      repos.tasks.complete(t.id, 'ann', { onceSinceIso: since }),
      repos.tasks.complete(t.id, 'bo', { onceSinceIso: since }),
    ])
    expect(a).not.toBeNull()
    expect(b).not.toBeNull()
    expect((await repos.balances.forHousehold('h1')).map((x) => x.earned)).toEqual([2, 2])
  })

  it('still rejects unknown tasks and members instead of reporting "already"', async () => {
    const t = await task('Dishes')
    const since = '2026-12-05T00:00:00.000Z'
    await expect(repos.tasks.complete('nope', 'ann', { onceSinceIso: since })).rejects.toThrow(/not found/)
    await expect(repos.tasks.complete(t.id, 'ghost', { onceSinceIso: since })).rejects.toThrow(/missing/)
  })

  it('rejects a soft-deleted member, with and without the guard', async () => {
    const t = await task('Dishes')
    await db.run("UPDATE members SET deleted_at = '2026-12-01T00:00:00.000Z' WHERE id = 'bo'")
    await expect(repos.tasks.complete(t.id, 'bo')).rejects.toThrow(/removed/)
    await expect(repos.tasks.complete(t.id, 'bo', { onceSinceIso: '2026-12-05T00:00:00.000Z' })).rejects.toThrow(/removed/)
    expect(await repos.taskCompletions.listForTask(t.id)).toEqual([])
  })
})

describe('household-day windows', () => {
  // 2026-12-05T20:00Z is Dec 6, 09:00 in Auckland (NZDT, +13) but Dec 5, 15:00 in New York (EST, -5).
  const now = new Date('2026-12-05T20:00:00.000Z')

  it('computes the day in the household zone', () => {
    expect(householdDayWindow('Pacific/Auckland', now)).toEqual({
      startIso: '2026-12-05T11:00:00.000Z',
      endIso: '2026-12-06T11:00:00.000Z',
    })
    expect(householdDayWindow('America/New_York', now)).toEqual({
      startIso: '2026-12-05T05:00:00.000Z',
      endIso: '2026-12-06T05:00:00.000Z',
    })
    expect(householdDayWindow('UTC', now).startIso).toBe('2026-12-05T00:00:00.000Z')
  })

  it('handles a 23 hour DST day and an unknown zone', () => {
    const w = householdDayWindow('America/New_York', new Date('2026-03-08T18:00:00.000Z'))
    expect(w).toEqual({ startIso: '2026-03-08T05:00:00.000Z', endIso: '2026-03-09T04:00:00.000Z' })
    expect(() => householdDayWindow('Not/AZone', now)).not.toThrow()
  })

  it('the day boundary follows the household zone, not UTC or another zone', async () => {
    const t = await task('Dishes')
    // 2026-12-05T12:00Z = Dec 6 01:00 Auckland, Dec 5 07:00 New York.
    await repos.tasks.complete(t.id, 'ann', { completedAt: '2026-12-05T12:00:00.000Z' })
    const at = (await repos.taskCompletions.listForTask(t.id)).map((c) => c.completed_at)
    // Now: Dec 6 09:00 Auckland / Dec 5 15:00 NY. Both see it as today.
    expect(isCompletedToday(at, 'Pacific/Auckland', now)).toBe(true)
    expect(isCompletedToday(at, 'America/New_York', now)).toBe(true)
    // An hour before NY midnight, NY still counts it; Auckland (already Dec 6 +13h later) does not.
    const later = new Date('2026-12-06T04:30:00.000Z') // Dec 5 23:30 NY, Dec 6 17:30 Auckland
    expect(isCompletedToday(at, 'America/New_York', later)).toBe(true)
    expect(isCompletedToday(at, 'Pacific/Auckland', later)).toBe(true)
    // 2026-12-06T05:30Z: NY is Dec 6 00:30 (a new day); Auckland is Dec 6 18:30 (same day as the completion).
    const nyMidnight = new Date('2026-12-06T05:30:00.000Z')
    expect(isCompletedToday(at, 'America/New_York', nyMidnight)).toBe(false)
    expect(isCompletedToday(at, 'Pacific/Auckland', nyMidnight)).toBe(true)
    // And the UTC day would have said "yesterday" in Auckland at 00:30 local:
    expect(isCompletedToday(['2026-12-05T11:30:00.000Z'], 'Pacific/Auckland', new Date('2026-12-05T11:45:00.000Z'))).toBe(true)
    expect(isCompletedToday(['2026-12-05T10:30:00.000Z'], 'Pacific/Auckland', new Date('2026-12-05T11:45:00.000Z'))).toBe(false)
  })

  it('daily chore: yesterday does not count, today does, via listWithCompletions windows', async () => {
    const t = await task('Make bed', { recurrence: 'daily' })
    const { startIso } = householdDayWindow('America/New_York', now)
    await repos.tasks.complete(t.id, 'ann', { completedAt: '2026-12-05T04:59:59.999Z' }) // 23:59:59.999 yesterday NY
    expect(isCompletedToday(['2026-12-05T04:59:59.999Z'], 'America/New_York', now)).toBe(false)
    const [before] = await repos.tasks.listWithCompletions('h1', { completionsSinceIso: startIso })
    expect(before.completions).toEqual([])
    await repos.tasks.complete(t.id, 'ann', { completedAt: '2026-12-05T05:00:00.000Z' }) // 00:00:00 today NY
    const [after] = await repos.tasks.listWithCompletions('h1', { completionsSinceIso: startIso })
    expect(after.completions.map((c) => c.completed_at)).toEqual(['2026-12-05T05:00:00.000Z'])
    expect(isCompletedToday(after.completions.map((c) => c.completed_at), 'America/New_York', now)).toBe(true)
  })

  it('weekly chore: a 7 day window keeps a completion 7 days back and drops one 8 days back', async () => {
    const t = await task('Mop', { recurrence: 'weekly' })
    await repos.tasks.complete(t.id, 'ann', { completedAt: '2026-11-28T12:00:00.000Z' })
    await repos.tasks.complete(t.id, 'ann', { completedAt: '2026-11-27T12:00:00.000Z' })
    const weekStart = new Date(Date.parse(householdDayWindow('UTC', now).startIso) - 7 * 86_400_000).toISOString()
    const [row] = await repos.tasks.listWithCompletions('h1', { completionsSinceIso: weekStart })
    expect(row.completions.map((c) => c.completed_at)).toEqual(['2026-11-28T12:00:00.000Z'])
  })
})

describe('listWithCompletions', () => {
  it('returns every task newest first with completions newest first', async () => {
    const a = await task('A', { created_at: '2026-01-01T00:00:00.000Z' })
    const b = await task('B', { created_at: '2026-02-01T00:00:00.000Z' })
    await task('C-none', { created_at: '2026-03-01T00:00:00.000Z' })
    await repos.tasks.complete(a.id, 'ann', { completedAt: '2026-12-01T00:00:00.000Z' })
    await repos.tasks.complete(a.id, 'bo', { completedAt: '2026-12-03T00:00:00.000Z' })
    await repos.tasks.complete(b.id, 'ann', { completedAt: '2026-12-02T00:00:00.000Z' })
    const rows = await repos.tasks.listWithCompletions('h1')
    expect(rows.map((r) => r.title)).toEqual(['C-none', 'B', 'A'])
    expect(rows[0].completions).toEqual([])
    expect(rows[2].completions.map((c) => c.member_id)).toEqual(['bo', 'ann'])
    const since = await repos.tasks.listWithCompletions('h1', { completionsSinceIso: '2026-12-02T00:00:00.000Z' })
    expect(since.map((r) => r.title)).toEqual(['C-none', 'B', 'A']) // every task still returned
    expect(since[2].completions.map((c) => c.member_id)).toEqual(['bo'])
    expect(since[1].completions).toHaveLength(1)
  })

  it('is one query regardless of task count', async () => {
    for (let i = 0; i < 5; i++) await repos.tasks.complete((await task(`T${i}`)).id, 'ann')
    const spy = vi.spyOn(db, 'all')
    await repos.tasks.listWithCompletions('h1')
    expect(spy).toHaveBeenCalledTimes(1)
  })
})

describe('taskCompletions listing', () => {
  it('listForTask is completed_at desc and honours limit', async () => {
    const t = await task('T')
    for (const d of ['01', '03', '02']) await repos.tasks.complete(t.id, 'ann', { completedAt: `2026-12-${d}T00:00:00.000Z` })
    expect((await repos.taskCompletions.listForTask(t.id)).map((c) => c.completed_at.slice(8, 10))).toEqual(['03', '02', '01'])
    expect((await repos.taskCompletions.listForTask(t.id, { limit: 2 })).map((c) => c.completed_at.slice(8, 10))).toEqual(['03', '02'])
    await expect(repos.taskCompletions.listForTask(t.id, { limit: -1 })).rejects.toThrow(/limit/)
  })

  it('listForMember and listForHousehold filter by member and sinceIso', async () => {
    const t = await task('T')
    await repos.tasks.complete(t.id, 'ann', { completedAt: '2026-12-01T00:00:00.000Z' })
    await repos.tasks.complete(t.id, 'bo', { completedAt: '2026-12-03T00:00:00.000Z' })
    expect((await repos.taskCompletions.listForMember('ann')).length).toBe(1)
    expect((await repos.taskCompletions.listForMember('ann', { sinceIso: '2026-12-02T00:00:00.000Z' })).length).toBe(0)
    const house = await repos.taskCompletions.listForHousehold('h1')
    expect(house.map((c) => c.member_id)).toEqual(['bo', 'ann'])
    expect((await repos.taskCompletions.listForHousehold('h1', { sinceIso: '2026-12-02T00:00:00.000Z' })).map((c) => c.member_id)).toEqual(['bo'])
    expect(await repos.taskCompletions.listForHousehold('nope')).toEqual([])
  })

  it('update moves a completion but never its stars; remove deletes', async () => {
    const t = await task('T', { star_value: 3 })
    const c = await repos.tasks.complete(t.id, 'ann')
    await expect(repos.taskCompletions.update(c.id, { stars_earned: 50 })).rejects.toThrow(/stars_earned/)
    await expect(repos.taskCompletions.update(c.id, { member_id: 'bo' })).rejects.toThrow(/member_id/)
    const u = await repos.taskCompletions.update(c.id, { member_id: 'ann', completed_at: '2026-12-01T00:00:00Z' })
    expect(u).toMatchObject({ member_id: 'ann', completed_at: '2026-12-01T00:00:00.000Z', stars_earned: 3 })
    expect(await repos.taskCompletions.update('nope', { completed_at: '2026-12-01T00:00:00Z' })).toBeNull()
    expect(await repos.taskCompletions.remove(c.id)).toBe(true)
    expect(await repos.taskCompletions.remove(c.id)).toBe(false)
  })
})

describe('deleting a task', () => {
  it('keeps completions (task_id null) and the earned balance', async () => {
    const t = await task('Gone soon', { star_value: 6 })
    const c = await repos.tasks.complete(t.id, 'ann')
    expect((await repos.balances.forMember('ann')).balance).toBe(6)
    expect(await repos.tasks.remove(t.id)).toBe(true)
    expect(await repos.tasks.remove(t.id)).toBe(false)
    expect(await repos.tasks.get(t.id)).toBeNull()
    expect(await repos.taskCompletions.get(c.id)).toMatchObject({ task_id: null, stars_earned: 6 })
    expect((await repos.balances.forMember('ann')).balance).toBe(6)
    expect((await repos.taskCompletions.listForMember('ann')).length).toBe(1)
    expect((await repos.taskCompletions.listForHousehold('h1')).length).toBe(1)
    expect((await repos.balances.forHousehold('h1')).find((b) => b.memberId === 'ann')).toMatchObject({ earned: 6, balance: 6 })
  })
})

describe('balances after completion', () => {
  it('per-member earned stars, and uncomplete takes them back', async () => {
    const a = await task('A', { star_value: 2 })
    const b = await task('B', { star_value: 5 })
    await repos.tasks.complete(a.id, 'ann')
    await repos.tasks.complete(b.id, 'ann')
    await repos.tasks.complete(b.id, 'bo')
    expect(await repos.balances.forHousehold('h1')).toEqual([
      { memberId: 'ann', earned: 7, spent: 0, balance: 7 },
      { memberId: 'bo', earned: 5, spent: 0, balance: 5 },
    ])
    await repos.tasks.uncomplete(b.id, 'ann', '2000-01-01T00:00:00.000Z')
    expect((await repos.balances.forMember('ann')).balance).toBe(2)
  })

  it('complete inside repos.tx rolls back with the transaction', async () => {
    const t = await task('A', { star_value: 2 })
    await expect(
      repos.tx(async (r) => {
        await r.tasks.complete(t.id, 'ann')
        throw new Error('boom')
      })
    ).rejects.toThrow('boom')
    expect(await repos.taskCompletions.listForTask(t.id)).toEqual([])
  })
})

describe('bus', () => {
  it('emits tasks / task_completions after writes (and both on task delete)', async () => {
    const flush = () => new Promise((r) => setTimeout(r, 5))
    await flush() // let earlier tests' emits drain
    const seen: string[] = []
    const off = subscribe((t) => seen.push(t))
    const t = await task('A')
    await flush()
    expect(seen).toEqual(['tasks'])
    seen.length = 0
    await repos.tasks.complete(t.id, 'ann')
    await flush()
    expect(seen).toEqual(['task_completions'])
    seen.length = 0
    await repos.tasks.remove(t.id)
    await flush()
    expect(seen.sort()).toEqual(['task_completions', 'task_members', 'tasks'])
    off()
  })
})
