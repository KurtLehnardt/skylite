import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runMigrations } from './db/migrations'
import { openNodeDriver } from './db/testing/node-driver'
import { createRepos } from './db/repos/index'
import type { Repos } from './db/repos/types'
import { householdDayWindow } from './taskDay'
import {
  AdminAccessDeniedError,
  canMarkDoneForAnyone,
  completeTaskFor,
  decideCreditAccess,
  markDoneForLabel,
  markDoneRoute,
  markDoneTargets,
  type CompleteForDeps,
} from './mark-done-for'

describe('decideCreditAccess (the admin gate decision)', () => {
  it('crediting yourself is free', () => {
    expect(decideCreditAccess('ann', 'ann')).toBe('self')
  })
  it('crediting anyone else needs admin access', () => {
    expect(decideCreditAccess('mom', 'ann')).toBe('admin')
  })
  it('with no current member every credit needs admin access', () => {
    expect(decideCreditAccess(null, 'ann')).toBe('admin')
    expect(decideCreditAccess(undefined, 'ann')).toBe('admin')
  })
})

describe('markDoneRoute (what plain Mark Done does)', () => {
  const active = ['mom', 'ann', 'bo']
  const task = (ids: string[], legacy: string | null = ids[0] ?? null) => ({ assigned_member_id: legacy, memberIds: ids })

  it('a parent on a child single-member chore is sent to the sheet with the child preselected', () => {
    expect(markDoneRoute(task(['ann']), 'mom', active)).toEqual({ kind: 'sheet', preselectId: 'ann' })
  })
  it('the assignee completes for themself', () => {
    expect(markDoneRoute(task(['ann']), 'ann', active)).toEqual({ kind: 'self' })
    expect(markDoneRoute(task(['ann', 'bo']), 'bo', active)).toEqual({ kind: 'self' })
  })
  it('a non-member of a shared task is sent to the sheet with nobody preselected', () => {
    expect(markDoneRoute(task(['ann', 'bo']), 'mom', active)).toEqual({ kind: 'sheet', preselectId: null })
  })
  it('unassigned keeps the current behaviour', () => {
    expect(markDoneRoute(task([], null), 'mom', active)).toEqual({ kind: 'self' })
  })
  it('removed assignees are ignored: only-removed counts as unassigned, one left is the sole assignee', () => {
    expect(markDoneRoute(task(['ex']), 'mom', active)).toEqual({ kind: 'self' })
    expect(markDoneRoute(task(['ex', 'ann']), 'mom', active)).toEqual({ kind: 'sheet', preselectId: 'ann' })
  })
  it('uses the legacy column and handles no viewer', () => {
    expect(markDoneRoute({ assigned_member_id: 'ann' }, 'mom', active)).toEqual({ kind: 'sheet', preselectId: 'ann' })
    expect(markDoneRoute(task(['ann']), null, active)).toEqual({ kind: 'sheet', preselectId: 'ann' })
  })
})

describe('markDoneTargets', () => {
  const members = [
    { id: 'mom', name: 'Mom', color: '#111' },
    { id: 'ann', name: ' Ann ', color: '#222' },
    { id: 'bo', name: 'Bo', color: null },
    { id: 'ex', name: 'Ex', color: '#333', deleted_at: '2026-01-01T00:00:00.000Z' },
  ]
  const today = { isCompletedToday: false, completedTodayBy: [] as string[] }

  it('lists the active assigned members in assigned order', () => {
    const t = { id: 't', category: null, assigned_member_id: 'bo', memberIds: ['bo', 'ann', 'ex'], ...today }
    expect(markDoneTargets(t, members, 'mom').map((x) => x.id)).toEqual(['bo', 'ann'])
  })

  it('lists every active member for an unassigned task', () => {
    const t = { id: 't', category: null, assigned_member_id: null, memberIds: [], ...today }
    expect(markDoneTargets(t, members, 'mom').map((x) => x.id)).toEqual(['mom', 'ann', 'bo'])
  })

  it('a task whose only members were removed lists every active member', () => {
    const t = { id: 't', category: null, assigned_member_id: 'ex', memberIds: ['ex'], ...today }
    expect(markDoneTargets(t, members, 'mom').map((x) => x.id)).toEqual(['mom', 'ann', 'bo'])
  })

  it('uses the legacy column when memberIds is absent, trims names, marks the viewer', () => {
    const t = { id: 't', category: null, assigned_member_id: 'ann', ...today }
    expect(markDoneTargets(t, members, 'ann')).toEqual([{ id: 'ann', name: 'Ann', color: '#222', isSelf: true, done: false }])
  })

  it('marks per-member done state for a shared task', () => {
    const t = { id: 't', category: null, assigned_member_id: 'ann', memberIds: ['ann', 'bo'], isCompletedToday: true, completedTodayBy: ['ann'] }
    const rows = markDoneTargets(t, members, 'mom')
    expect(rows.map((r) => [r.id, r.done])).toEqual([['ann', true], ['bo', false]])
    expect(canMarkDoneForAnyone(rows)).toBe(true)
    expect(canMarkDoneForAnyone(rows.map((r) => ({ ...r, done: true })))).toBe(false)
  })

  it('a single-member task done today has nobody left to credit', () => {
    const t = { id: 't', category: null, assigned_member_id: 'ann', memberIds: ['ann'], isCompletedToday: true, completedTodayBy: ['ann'] }
    expect(canMarkDoneForAnyone(markDoneTargets(t, members, 'mom'))).toBe(false)
  })

  it('labels rows for VoiceOver', () => {
    expect(markDoneForLabel({ name: 'Ann', isSelf: false, done: false })).toBe('Mark done for Ann')
    expect(markDoneForLabel({ name: 'Ann', isSelf: true, done: false })).toBe('Mark done for Ann (you)')
    expect(markDoneForLabel({ name: 'Ann', isSelf: false, done: true })).toBe('Ann, already done today')
  })
})

describe('completeTaskFor', () => {
  let db: ReturnType<typeof openNodeDriver>
  let repos: Repos
  const requireAdmin = vi.fn<(reason: string) => Promise<boolean>>()

  beforeEach(async () => {
    requireAdmin.mockReset()
    db = openNodeDriver()
    await runMigrations(db)
    await db.exec(`
      INSERT INTO households (id, name, timezone) VALUES ('h1', 'Home', 'Pacific/Auckland');
      INSERT INTO members (id, household_id, name, color, sort_order, role) VALUES ('mom', 'h1', 'Mom', '#111', 0, 'admin');
      INSERT INTO members (id, household_id, name, color, sort_order, role) VALUES ('ann', 'h1', 'Ann', '#222', 1, 'child');
      INSERT INTO members (id, household_id, name, color, sort_order, role) VALUES ('bo', 'h1', 'Bo', '#333', 2, 'child');
      INSERT INTO members (id, household_id, name, color, sort_order, role, deleted_at) VALUES ('ex', 'h1', 'Ex', '#444', 3, 'child', '2026-01-01T00:00:00.000Z');
    `)
    repos = createRepos(db)
  })
  afterEach(() => db.close())

  const deps = (actorId: string | null, actorIsStored = true): CompleteForDeps<unknown> => ({
    actorId,
    actorIsStored,
    activeMemberIds: ['mom', 'ann', 'bo'],
    dayStartIso: householdDayWindow('Pacific/Auckland').startIso,
    requireAdmin,
    alreadyDone: async (taskId, memberId, sinceIso) =>
      (await repos.taskCompletions.listForMember(memberId, { sinceIso })).some((c) => c.task_id === taskId),
    complete: (taskId, memberId, opts) => repos.tasks.complete(taskId, memberId, opts),
  })
  const mk = (extra: Record<string, unknown> = {}) =>
    repos.tasks.create({ household_id: 'h1', title: 'Dishes', star_value: 3, ...extra })

  it('credits the chosen member, not the current profile', async () => {
    requireAdmin.mockResolvedValue(true)
    const t = await mk({ assigned_member_id: 'ann', memberIds: ['ann'] })
    const c = await completeTaskFor(t, 'ann', { ...deps('mom'), targetName: 'Ann' })
    expect(c).toMatchObject({ member_id: 'ann', stars_earned: 3 })
    expect(requireAdmin).toHaveBeenCalledWith('Mark done for Ann')
    expect((await repos.balances.forMember('ann')).balance).toBe(3)
    expect((await repos.balances.forMember('mom')).balance).toBe(0)
  })

  it('completing for yourself never asks for admin access', async () => {
    const t = await mk({ assigned_member_id: 'ann', memberIds: ['ann'] })
    await completeTaskFor(t, 'ann', deps('ann'))
    expect(requireAdmin).not.toHaveBeenCalled()
    expect((await repos.balances.forMember('ann')).balance).toBe(3)
  })

  it('refuses and changes nothing when the PIN is denied', async () => {
    requireAdmin.mockResolvedValue(false)
    const t = await mk({ assigned_member_id: 'ann', memberIds: ['ann'] })
    await expect(completeTaskFor(t, 'ann', deps('bo'))).rejects.toBeInstanceOf(AdminAccessDeniedError)
    expect((await repos.balances.forMember('ann')).balance).toBe(0)
    expect(await repos.taskCompletions.listForTask(t.id)).toEqual([])
  })

  it('is once per member and household day, also across actors', async () => {
    requireAdmin.mockResolvedValue(true)
    const t = await mk({ assigned_member_id: 'ann', memberIds: ['ann'] })
    expect(await completeTaskFor(t, 'ann', deps('mom'))).not.toBeNull()
    expect(await completeTaskFor(t, 'ann', deps('mom'))).toBeNull()
    expect(await completeTaskFor(t, 'ann', deps('ann'))).toBeNull()
    expect((await repos.taskCompletions.listForTask(t.id)).length).toBe(1)
    expect((await repos.balances.forMember('ann')).balance).toBe(3)
  })

  it('an already-done member resolves null without asking for the PIN', async () => {
    requireAdmin.mockResolvedValue(true)
    const t = await mk({ assigned_member_id: 'ann', memberIds: ['ann'] })
    await completeTaskFor(t, 'ann', deps('ann'))
    expect(await completeTaskFor(t, 'ann', deps('mom'))).toBeNull()
    expect(requireAdmin).not.toHaveBeenCalled()
  })

  it('a shared task is completed per member: each assigned member earns once', async () => {
    requireAdmin.mockResolvedValue(true)
    const t = await mk({ assigned_member_id: 'ann', memberIds: ['ann', 'bo'] })
    await completeTaskFor(t, 'ann', deps('mom'))
    await completeTaskFor(t, 'bo', deps('mom'))
    expect((await repos.balances.forMember('ann')).balance).toBe(3)
    expect((await repos.balances.forMember('bo')).balance).toBe(3)
  })

  it('refuses a non-member of a shared task, admin or not, before any PIN prompt', async () => {
    requireAdmin.mockResolvedValue(true)
    const t = await mk({ assigned_member_id: 'ann', memberIds: ['ann', 'bo'] })
    await expect(completeTaskFor(t, 'mom', deps('mom'))).rejects.toThrow(/assigned to this task/)
    await expect(completeTaskFor(t, 'mom', deps('ann'))).rejects.toThrow(/assigned to this task/)
    expect(requireAdmin).not.toHaveBeenCalled()
    expect(await repos.taskCompletions.listForTask(t.id)).toEqual([])
  })

  it('refuses a removed or unknown member', async () => {
    requireAdmin.mockResolvedValue(true)
    const t = await mk()
    await expect(completeTaskFor(t, 'ex', deps('mom'))).rejects.toThrow(/not in this household/)
    await expect(completeTaskFor(t, 'ghost', deps('mom'))).rejects.toThrow(/not in this household/)
  })

  it('an unassigned task can be credited to any active member', async () => {
    requireAdmin.mockResolvedValue(true)
    const t = await mk()
    await completeTaskFor(t, 'bo', deps('mom'))
    expect((await repos.balances.forMember('bo')).balance).toBe(3)
  })

  it('with no current member, crediting still needs admin access', async () => {
    requireAdmin.mockResolvedValue(true)
    const t = await mk()
    await completeTaskFor(t, 'bo', deps(null))
    expect(requireAdmin).toHaveBeenCalledTimes(1)
  })

  describe('completed_by (schema v7): who marked it done', () => {
    const stored = async (taskId: string) =>
      db.all<{ member_id: string; completed_by: string | null }>(
        'SELECT member_id, completed_by FROM task_completions WHERE task_id = ? ORDER BY member_id',
        [taskId]
      )

    it('a self-completion records the member themselves', async () => {
      const t = await mk({ assigned_member_id: 'ann', memberIds: ['ann'] })
      const c = await completeTaskFor(t, 'ann', deps('ann'))
      expect(c).toMatchObject({ member_id: 'ann', completed_by: 'ann' })
      expect(await stored(t.id)).toEqual([{ member_id: 'ann', completed_by: 'ann' }])
    })

    it('"Mark done for…" records the acting member, and the target earns the stars', async () => {
      requireAdmin.mockResolvedValue(true)
      const t = await mk({ assigned_member_id: 'ann', memberIds: ['ann', 'bo'] })
      const c = await completeTaskFor(t, 'ann', deps('mom'))
      expect(c).toMatchObject({ member_id: 'ann', completed_by: 'mom', stars_earned: 3 })
      await completeTaskFor(t, 'bo', deps('bo'))
      expect(await stored(t.id)).toEqual([
        { member_id: 'ann', completed_by: 'mom' },
        { member_id: 'bo', completed_by: 'bo' },
      ])
      expect((await repos.balances.forMember('mom')).balance).toBe(0)
    })

    it('a sibling crediting another (with admin access) is recorded as that sibling', async () => {
      requireAdmin.mockResolvedValue(true)
      const t = await mk()
      await completeTaskFor(t, 'bo', deps('ann'))
      expect(await stored(t.id)).toEqual([{ member_id: 'bo', completed_by: 'ann' }])
    })

    it('with nobody picked on the device, nobody is recorded (no guess)', async () => {
      requireAdmin.mockResolvedValue(true)
      const t = await mk()
      await completeTaskFor(t, 'bo', deps(null))
      expect(await stored(t.id)).toEqual([{ member_id: 'bo', completed_by: null }])
    })

    it('records nobody when the current member is only the first-member fallback (stored profile did not resolve)', async () => {
      requireAdmin.mockResolvedValue(true)
      const self = await mk({ assigned_member_id: 'mom', memberIds: ['mom'] })
      const c = await completeTaskFor(self, 'mom', deps('mom', false))
      expect(c).toMatchObject({ member_id: 'mom', completed_by: null })
      expect(requireAdmin).not.toHaveBeenCalled() // access still follows the current member
      const other = await mk()
      await completeTaskFor(other, 'bo', deps('mom', false))
      expect(await stored(other.id)).toEqual([{ member_id: 'bo', completed_by: null }])
      expect(requireAdmin).toHaveBeenCalledTimes(1)
    })

    it('a denied PIN records nothing', async () => {
      requireAdmin.mockResolvedValue(false)
      const t = await mk()
      await expect(completeTaskFor(t, 'bo', deps('ann'))).rejects.toBeInstanceOf(AdminAccessDeniedError)
      expect(await stored(t.id)).toEqual([])
    })
  })
})
