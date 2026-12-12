/**
 * Which member is using this device, and the household snapshot that
 * HouseholdContext renders. Kept out of the React file so it can be tested
 * against a real database.
 *
 * The current member id lives in kv (KV_KEYS.currentMemberId). The Repos
 * interface has no kv access, so these helpers take the Driver explicitly
 * (the app-wide one from getDb(), never from inside repos.tx()).
 */
import type { Driver } from '../db/driver'
import { KV_KEYS, kvGet, kvSet } from '../db/kv'
import type { HouseholdRecord, MemberRecord } from '../db/rows'
import type { Repos } from '../db/repos/types'

/**
 * The stored member when it is still an active member of the list; otherwise
 * (nothing stored, or the stored member was removed or soft-deleted) the
 * first member in list order; null when the list is empty. Profiles only
 * attribute tasks and meals, so no role is preferred and no PIN is involved
 * (issue #96): admin areas are guarded by the PIN itself (lib/pin-guard.ts).
 */
export function resolveCurrentMember<M extends Pick<MemberRecord, 'id'>>(
  members: readonly M[],
  storedId: string | null
): M | null {
  if (storedId) {
    const stored = members.find((m) => m.id === storedId)
    if (stored) return stored
  }
  return members[0] ?? null
}

/**
 * Show the "who is using the iPad?" picker at start-up? Only when no profile
 * has ever been chosen on this device (`memberChosen`: kv current_member_id
 * has never been set) and there is more than
 * one member to choose from. A stored profile that no longer exists just
 * falls back to the first member (resolveCurrentMember), without a picker.
 */
export function needsMemberPicker(memberChosen: boolean, memberCount: number): boolean {
  return !memberChosen && memberCount > 1
}

export function readCurrentMemberId(d: Driver): Promise<string | null> {
  return kvGet(d, KV_KEYS.currentMemberId)
}

/**
 * Persist the device's current member. Writes (and so emits 'kv' on the db
 * bus) only when the stored id actually changes: HouseholdContext refetches
 * on 'kv', so an unconditional write would make every no-op switch cost a
 * refetch. Resolves true when it wrote.
 */
export function setCurrentMemberId(d: Driver, memberId: string): Promise<boolean> {
  return d.tx(async (t) => {
    if ((await kvGet(t, KV_KEYS.currentMemberId)) === memberId) return false
    await kvSet(t, KV_KEYS.currentMemberId, memberId)
    return true
  })
}

export interface HouseholdSnapshot {
  household: HouseholdRecord | null
  /** Active members, sort_order asc (soft-deleted excluded). */
  members: MemberRecord[]
  currentMember: MemberRecord | null
  /** kv onboarding_complete is '1'. Routing needs both this and a household. */
  onboardingComplete: boolean
  /** A profile has been chosen on this device before (kv current_member_id is set). */
  memberChosen: boolean
  /**
   * currentMember is the stored profile itself (kv current_member_id names an
   * active member), not the first-member fallback. Only then is it recorded
   * as who did something (task_completions.completed_by, schema v7).
   */
  currentMemberStored: boolean
}

/** Read-only: never writes, so refetching on a bus event cannot loop. */
export async function loadHouseholdSnapshot(repos: Repos, d: Driver): Promise<HouseholdSnapshot> {
  const [household, onboardingFlag] = await Promise.all([
    repos.households.get(),
    kvGet(d, KV_KEYS.onboardingComplete),
  ])
  const onboardingComplete = onboardingFlag === '1'
  if (!household) {
    return { household: null, members: [], currentMember: null, onboardingComplete, memberChosen: false, currentMemberStored: false }
  }
  const [members, storedId] = await Promise.all([repos.members.list(household.id), readCurrentMemberId(d)])
  return {
    household,
    members,
    currentMember: resolveCurrentMember(members, storedId),
    onboardingComplete,
    memberChosen: storedId != null,
    currentMemberStored: storedId != null && members.some((m) => m.id === storedId),
  }
}

type Versioned = { id: string; updated_at: string }

/**
 * True when two records are the same row at the same version (id and
 * updated_at). The update trigger bumps updated_at on every real change, so
 * an equal pair means nothing a screen shows has changed.
 */
export function sameVersion(a: Versioned | null, b: Versioned | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.id === b.id && a.updated_at === b.updated_at
}

/** sameVersion for two lists, element by element (order matters). */
export function sameVersions(a: readonly Versioned[], b: readonly Versioned[]): boolean {
  return a === b || (a.length === b.length && a.every((x, i) => sameVersion(x, b[i])))
}

/** Asked before switching; resolve false to stay on the current member. */
export type MemberSwitchGuard = (to: MemberRecord, from: MemberRecord | null) => boolean | Promise<boolean>

export interface MemberSwitcherDeps {
  /** The current members and current member (read at call time). */
  getState(): { members: readonly MemberRecord[]; currentMember: MemberRecord | null }
  /** The guard to consult (read at call time), if any. */
  getGuard(): MemberSwitchGuard | undefined
  /** Persist the new current member id (setCurrentMemberId on the app db). */
  persist(memberId: string): Promise<unknown>
  /** Make the switch visible to the UI right away (optimistic state). */
  apply(member: MemberRecord): void
  onError?(err: unknown, memberId: string): void
}

/**
 * The context's setCurrentMember. Resolves true once `memberId` is the
 * current member, false when it is not an active member, the guard denied or
 * threw, persisting failed, or another switch is still in progress (so a
 * double tap cannot open two PIN prompts). Switching to the member who is
 * already current skips the guard; persist() is still called and writes
 * nothing then, which pins a defaulted member.
 */
export function createMemberSwitcher(deps: MemberSwitcherDeps): (memberId: string) => Promise<boolean> {
  let inFlight = false
  return async (memberId) => {
    if (inFlight) return false
    inFlight = true
    try {
      const { members, currentMember: from } = deps.getState()
      const to = members.find((m) => m.id === memberId)
      if (!to) return false
      const guard = deps.getGuard()
      if (guard && from?.id !== to.id) {
        let allowed = false
        try {
          allowed = (await guard(to, from)) === true
        } catch (err) {
          deps.onError?.(err, memberId)
          return false
        }
        if (!allowed) return false
      }
      try {
        await deps.persist(to.id)
      } catch (err) {
        deps.onError?.(err, memberId)
        return false
      }
      // Before resolving, so a caller reading isAdmin right after sees `to`.
      deps.apply(to)
      return true
    } finally {
      inFlight = false
    }
  }
}
