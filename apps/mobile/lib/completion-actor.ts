/**
 * "Marked done by …" in the task history (issue #219). A completion's
 * member_id earns the stars; completed_by (schema v7) is who marked it done.
 * Pure logic, no react-native import, so it stays unit-testable under node.
 */

export interface ActorMember {
  id: string
  name: string
  /** Set when the member was removed (soft-deleted). */
  deleted_at?: string | null
}

export interface ActorCompletion {
  member_id: string
  completed_by?: string | null
}

/** Shown for an actor who was removed from the family, or is unknown here. */
export const FORMER_MEMBER = 'a former member'

/**
 * The history line for who marked a completion done, or null when there is
 * nothing to add:
 *   - completed_by NULL: recorded before v7 (or with nobody picked on the
 *     device); nobody is named, never a guess;
 *   - completed_by is the member themselves: the row already names them.
 * Otherwise "Marked done by <display name>", or "Marked done by a former
 * member" when the actor was removed (soft-deleted) or is not in `members`.
 * `members` should include removed members (members.list includeDeleted).
 */
export function completedByLabel(completion: ActorCompletion, members: readonly ActorMember[]): string | null {
  const actorId = completion.completed_by
  if (!actorId || actorId === completion.member_id) return null
  const actor = members.find((m) => m.id === actorId)
  if (!actor || actor.deleted_at) return `Marked done by ${FORMER_MEMBER}`
  return `Marked done by ${actor.name.trim() || 'Someone'}`
}
