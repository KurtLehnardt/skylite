/**
 * Pure logic for the Calendar screen's member filter chips. No react-native
 * import, so it stays unit-testable under plain node.
 *
 * Rules (as on the web calendar, issue #163):
 * - No chip selected (the "All" chip) shows every event.
 * - With chips selected, an event shows when ANY of its active members is
 *   selected.
 * - An event with no active member is unassigned and always shows. A member
 *   who was removed (soft-deleted) no longer counts, so an event whose only
 *   members were removed is unassigned too (the same rule as the Tasks
 *   filters in lib/tasks-segment.ts).
 */
import { assignedIds, joinNames } from './member-assign'

export interface FilterableEvent {
  member_id?: string | null
  /** Every member of the event (schema v4); falls back to member_id when absent. */
  memberIds?: readonly string[] | null
}

/** Add the member when absent, remove it when present. Never mutates. */
export function toggleFilterMember(selected: readonly string[], memberId: string): string[] {
  return selected.includes(memberId) ? selected.filter((id) => id !== memberId) : [...selected, memberId]
}

/**
 * Tap on a chip: toggles the member in the selection that is in force, so ids
 * of members who are no longer active are dropped at the same time.
 */
export function toggleActiveMember(
  selected: readonly string[],
  memberId: string,
  activeMemberIds: readonly string[],
): string[] {
  return toggleFilterMember(effectiveSelection(selected, activeMemberIds), memberId)
}

/**
 * The selection that is in force: the stored ids that are still active
 * members, in the members' order, without duplicates. A removed member's id
 * is dropped, so a stale selection can never hide everything.
 */
export function effectiveSelection(selected: readonly string[], activeMemberIds: readonly string[]): string[] {
  const chosen = new Set(selected)
  return activeMemberIds.filter((id) => chosen.has(id))
}

/** True when the event shows under the selection (see the rules at the top). */
export function eventMatchesFilter(
  event: FilterableEvent,
  selected: readonly string[],
  activeMemberIds: readonly string[],
): boolean {
  const effective = effectiveSelection(selected, activeMemberIds)
  if (effective.length === 0) return true
  const active = new Set(activeMemberIds)
  const members = assignedIds(event, event.member_id).filter((id) => active.has(id))
  if (members.length === 0) return true
  return members.some((id) => effective.includes(id))
}

/** The events that show under the selection. Returns the same array when nothing filters. */
export function filterEvents<T extends FilterableEvent>(
  events: T[],
  selected: readonly string[],
  activeMemberIds: readonly string[],
): T[] {
  if (effectiveSelection(selected, activeMemberIds).length === 0) return events
  return events.filter((e) => eventMatchesFilter(e, selected, activeMemberIds))
}

/** Accessibility label of a member chip; its selected state is announced separately. */
export function memberChipLabel(name: string, isCurrent: boolean): string {
  return isCurrent ? `${name} (you)` : name
}

/** Hint of a chip: what a tap does. */
export function memberChipHint(selected: boolean): string {
  return selected ? 'Tap to stop filtering by this member' : 'Tap to show only events with this member'
}

/** One line saying what the chips show; read out after a chip changes. */
export function filterSummary(selectedNames: readonly string[]): string {
  return selectedNames.length === 0 ? 'Showing all members' : `Showing events for ${joinNames(selectedNames)}`
}
