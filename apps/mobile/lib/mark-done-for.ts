/**
 * "Mark done for…" (issue #202): a parent completes a chore for a family
 * member and that member earns the stars. Pure logic, no react-native import,
 * so it stays unit-testable under plain node.
 *
 * Access (PIN rules, issue #96): completing a task for yourself is free;
 * crediting anyone else changes their rewards, so it is an admin action and
 * goes through requireAdminAccess (a PIN, or the open unlock window; with no
 * PIN set it is open, like every other admin action).
 */
import { assignedIds } from './member-assign'
import { completionState } from './tasks-segment'

export type CreditAccess = 'self' | 'admin'

/**
 * Who may credit `targetId`: the current member crediting themselves needs
 * nothing; any other member needs admin access. With no current member
 * (nobody picked on this device) every credit needs admin access.
 */
export function decideCreditAccess(actorId: string | null | undefined, targetId: string): CreditAccess {
  return actorId && actorId === targetId ? 'self' : 'admin'
}

interface MarkDoneTask {
  id: string
  assigned_member_id: string | null
  /** Every member of the task (schema v4); falls back to assigned_member_id when absent. */
  memberIds?: readonly string[] | null
  /** Only so the task fits completionState's input; not used here. */
  category: string | null
}

export interface MarkDoneMember {
  id: string
  name: string
  color?: string | null
  deleted_at?: string | null
}

export interface TodayCompletions {
  isCompletedToday: boolean
  completedTodayBy?: readonly string[] | null
}

export interface MarkDoneTarget {
  id: string
  name: string
  color: string | null
  /** The current member: crediting them needs no admin access. */
  isSelf: boolean
  /** Already done today for this member (one completion per member and household day). */
  done: boolean
}

/**
 * The members "Mark done for…" lists: the task's ACTIVE assigned members (in
 * the order they are assigned), or every active member when the task has no
 * active assigned member (unassigned, or all of them removed). Soft-deleted
 * members are never listed.
 */
export function markDoneTargets(
  task: MarkDoneTask & TodayCompletions,
  members: readonly MarkDoneMember[],
  viewerId: string | null | undefined,
): MarkDoneTarget[] {
  const active = members.filter((m) => !m.deleted_at)
  const activeIds = active.map((m) => m.id)
  const byId = new Map(active.map((m) => [m.id, m]))
  const assigned = (task.memberIds && task.memberIds.length > 0 ? [...task.memberIds] : task.assigned_member_id ? [task.assigned_member_id] : [])
    .filter((id) => byId.has(id))
  const candidates = assigned.length > 0 ? assigned : activeIds
  return [...new Set(candidates)].map((id) => {
    const m = byId.get(id)!
    return {
      id,
      name: m.name.trim() || 'Someone',
      color: m.color ?? null,
      isSelf: id === viewerId,
      done: completionState(task, id, activeIds).done,
    }
  })
}

export type MarkDoneRoute =
  | { kind: 'self' }
  | { kind: 'sheet'; /** The sole active assignee, highlighted in the sheet; null when there are several. */ preselectId: string | null }

/**
 * What plain Mark Done (tap or swipe) does. A task with active assignees that
 * the viewer is not one of must not credit the viewer: that is the parent
 * completing a child's chore, so it opens "Mark done for…" instead, with the
 * sole assignee preselected. The viewer being an assignee, or the task having
 * no active assignee (unassigned, or all removed), completes for the viewer as
 * before.
 */
export function markDoneRoute(
  task: Pick<MarkDoneTask, 'assigned_member_id' | 'memberIds'>,
  viewerId: string | null | undefined,
  activeMemberIds: readonly string[],
): MarkDoneRoute {
  const active = new Set(activeMemberIds)
  const ids = assignedIds(task, task.assigned_member_id).filter((id) => active.has(id))
  if (ids.length === 0 || (viewerId && ids.includes(viewerId))) return { kind: 'self' }
  return { kind: 'sheet', preselectId: ids.length === 1 ? ids[0] : null }
}

/** Whether the "Mark done for…" action is worth offering: someone can still be credited. */
export function canMarkDoneForAnyone(targets: readonly MarkDoneTarget[]): boolean {
  return targets.some((t) => !t.done)
}

/** Accessibility label of a picker row, for example "Mark done for Ann". */
export function markDoneForLabel(target: Pick<MarkDoneTarget, 'name' | 'isSelf' | 'done'>): string {
  if (target.done) return `${target.name}, already done today`
  return `Mark done for ${target.name}${target.isSelf ? ' (you)' : ''}`
}

/** Thrown when the PIN prompt was cancelled or denied: nothing was changed. */
export class AdminAccessDeniedError extends Error {
  constructor() {
    super('Security PIN needed. Nothing was changed.')
    this.name = 'AdminAccessDeniedError'
  }
}

export interface CompleteForDeps<C> {
  /** The device's current member, or null. */
  actorId: string | null | undefined
  /**
   * actorId is the profile stored on this device (HouseholdContext
   * currentMemberStored), not the first-member fallback used when the stored
   * profile did not resolve. Only a stored profile is recorded as
   * completed_by; a fallback is not known to be the person at the iPad.
   */
  actorIsStored: boolean
  /** The household's active member ids. */
  activeMemberIds: readonly string[]
  /** Start of the household's current day (UTC ISO): one completion per member and day. */
  dayStartIso: string
  /** requireAdminAccess (or a stand-in): true when the PIN was accepted or is not needed. */
  requireAdmin: (reason: string) => Promise<boolean>
  /**
   * Whether `memberId` already completed the task since `sinceIso`. Checked
   * before the PIN is asked, so nobody enters a PIN for a completion that
   * cannot happen.
   */
  alreadyDone: (taskId: string, memberId: string, sinceIso: string) => Promise<boolean>
  /**
   * repos.tasks.complete; resolves null when the member already completed it
   * this day. completedBy is who marked it done (schema v7): the actor.
   */
  complete: (taskId: string, memberId: string, opts: { onceSinceIso: string; completedBy: string | null }) => Promise<C | null>
  /** Name for the PIN prompt ("Mark done for Ann"). */
  targetName?: string
}

/**
 * Completes `task` for `targetId`, who earns the stars (the completion row's
 * member_id is the target, never the actor; completed_by is the actor when
 * it is the device's stored profile, otherwise NULL).
 * Backstops, in order:
 * 1. the target must be an active member (a removed member earns nothing);
 * 2. the target must be allowed to complete it: a member of a shared task
 *    (completionState canComplete), so a non-member is refused even by an
 *    admin; unassigned and single-member tasks stay open to any member;
 * 3. a member who already completed it today resolves null at once, before
 *    any PIN prompt;
 * 4. crediting someone other than the actor needs admin access
 *    (AdminAccessDeniedError when it is refused; the PIN is only asked once the
 *    action is known to be valid).
 * Resolves null when the target already completed it today.
 */
export async function completeTaskFor<C>(
  task: MarkDoneTask,
  targetId: string,
  deps: CompleteForDeps<C>,
): Promise<C | null> {
  const self = decideCreditAccess(deps.actorId, targetId) === 'self'
  if (!deps.activeMemberIds.includes(targetId)) throw new Error('That member is not in this household')
  const { canComplete } = completionState({ ...task, isCompletedToday: false }, targetId, deps.activeMemberIds)
  if (!canComplete) throw new Error('Only the members assigned to this task can complete it')
  if (await deps.alreadyDone(task.id, targetId, deps.dayStartIso)) return null
  if (!self && !(await deps.requireAdmin(`Mark done for ${deps.targetName ?? 'a family member'}`))) {
    throw new AdminAccessDeniedError()
  }
  // completed_by (schema v7) records the actor, and only a real one: the
  // stored profile of this device (the target themselves for a
  // self-completion, the parent for "Mark done for…"). NULL when nobody is
  // picked, or when the current member is only the first-member fallback
  // because the stored profile did not resolve: never a guess.
  const completedBy = deps.actorIsStored && deps.actorId ? deps.actorId : null
  return deps.complete(task.id, targetId, { onceSinceIso: deps.dayStartIso, completedBy })
}
