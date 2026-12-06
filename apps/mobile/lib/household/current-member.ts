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
import { KV_KEYS, kvGet, kvRemove, kvSet } from '../db/kv'
import type { HouseholdRecord, MemberRecord } from '../db/rows'
import type { Repos } from '../db/repos/types'
import { hasPinOrUnknown } from '../pin'

/**
 * The stored member when it is still an active member of the list. Otherwise
 * (nothing stored, or the stored member was removed or soft-deleted):
 * - no parental PIN on this device: the first admin (list order), else the
 *   first member, so a household without a PIN keeps working as before;
 * - a PIN is set: the first NON-admin member, else null (the app then shows
 *   the member picker, whose switch to an admin asks for the PIN). Falling
 *   back to an admin here would hand out admin power without the PIN.
 * Null when the list is empty.
 */
export function resolveCurrentMember<M extends Pick<MemberRecord, 'id' | 'role'>>(
  members: readonly M[],
  storedId: string | null,
  pinSet = false
): M | null {
  if (storedId) {
    const stored = members.find((m) => m.id === storedId)
    if (stored) return stored
  }
  if (pinSet) return members.find((m) => m.role !== 'admin') ?? null
  return members.find((m) => m.role === 'admin') ?? members[0] ?? null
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

/**
 * Forget the device's current member (admin auto-lock). The next snapshot
 * falls back as resolveCurrentMember describes: with a PIN set, to a
 * non-admin, or to nobody (the member picker opens). Emits 'kv' when it
 * removed something, so HouseholdContext refetches. Resolves true then.
 */
export function clearCurrentMemberId(d: Driver): Promise<boolean> {
  return kvRemove(d, KV_KEYS.currentMemberId)
}

export interface HouseholdSnapshot {
  household: HouseholdRecord | null
  /** Active members, sort_order asc (soft-deleted excluded). */
  members: MemberRecord[]
  currentMember: MemberRecord | null
  /** kv onboarding_complete is '1'. Routing needs both this and a household. */
  onboardingComplete: boolean
}

/**
 * Read-only: never writes, so refetching on a bus event cannot loop.
 * `isPinSet` decides the current-member fallback (see resolveCurrentMember);
 * it defaults to hasPinOrUnknown, which answers true when the Keychain cannot
 * be read, so an error never falls back to an admin.
 */
export async function loadHouseholdSnapshot(
  repos: Repos,
  d: Driver,
  isPinSet: () => Promise<boolean> = hasPinOrUnknown
): Promise<HouseholdSnapshot> {
  const [household, onboardingFlag] = await Promise.all([
    repos.households.get(),
    kvGet(d, KV_KEYS.onboardingComplete),
  ])
  const onboardingComplete = onboardingFlag === '1'
  if (!household) return { household: null, members: [], currentMember: null, onboardingComplete }
  const [members, storedId] = await Promise.all([repos.members.list(household.id), readCurrentMemberId(d)])
  const stored = storedId ? members.find((m) => m.id === storedId) : undefined
  // Only consult the Keychain when the fallback is actually needed.
  const currentMember = stored ?? resolveCurrentMember(members, null, await isPinSet())
  return { household, members, currentMember, onboardingComplete }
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
