import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { getDb, getRepos } from '../lib/db/client'
import { ALL_TABLES, subscribe } from '../lib/db/bus'
import type { HouseholdRecord, MemberRecord } from '../lib/db/rows'
import { HOUSEHOLD_CONTEXT_TABLES } from '../hooks/useLocalInvalidation'
import {
  createMemberSwitcher,
  loadHouseholdSnapshot,
  sameVersion,
  sameVersions,
  setCurrentMemberId,
  type MemberSwitchGuard as SwitchGuard,
} from '../lib/household/current-member'
import { deviceTimeZone } from '../lib/wallclock'
import { logError } from '../lib/logger'

export type Member = MemberRecord
export type Household = HouseholdRecord

/**
 * Asked before the device switches to another member. Resolve false to keep
 * the current member; a guard that throws counts as false. Called only for a
 * real switch: never when `to` is already the current member. The app
 * installs none: switching profiles never asks for the parental PIN (issue
 * #96); the PIN guards admin areas and actions only (lib/pin-guard.ts).
 */
export type MemberSwitchGuard = SwitchGuard

interface HouseholdContextType {
  household: Household | null
  /** Active members, sort_order asc. */
  members: Member[]
  /** The member using this device: kv current_member_id, else the first member. */
  currentMember: Member | null
  /**
   * A profile has been chosen on this device before (kv current_member_id is
   * set). The start-up picker shows only when this is false and there are
   * several members (lib/household/current-member.ts needsMemberPicker).
   */
  memberChosen: boolean
  /**
   * currentMember is the stored profile (kv current_member_id), not the
   * first-member fallback. Record currentMember as an actor (completed_by)
   * only when this is true.
   */
  currentMemberStored: boolean
  /**
   * The household's IANA timezone; every wall-clock string is in it. Pass it
   * explicitly to lib/wallclock helpers. The device zone before onboarding.
   */
  timezone: string
  /**
   * kv onboarding_complete is set. The first-run gate (lib/shell/route.ts)
   * sends the app to the wizard until a household exists AND this is true.
   */
  onboardingComplete: boolean
  loading: boolean
  /** Alias of `loading`, kept for existing screens. */
  isLoading: boolean
  /**
   * Set when the local database could not be opened, migrated or read. Do
   * not treat `household === null` as "fresh install" while this is set:
   * creating a household then would fail on the singleton constraint.
   */
  error: Error | null
  refresh: () => Promise<void>
  /** Alias of `refresh`. */
  refetch: () => Promise<void>
  /** Try again after `error` (re-opens the database; getDb() does not cache a failure). */
  retry: () => Promise<void>
  /**
   * Make `memberId` this device's current member (persisted in kv). Resolves
   * false when the id is not an active member, the switch guard refused or
   * threw, or another switch is still in progress. When it resolves true the
   * context already shows the new member. Switching to the member who is
   * already current writes nothing.
   */
  setCurrentMember: (memberId: string) => Promise<boolean>
}

const noop = async () => {}
const HouseholdContext = createContext<HouseholdContextType>({
  household: null,
  members: [],
  currentMember: null,
  timezone: deviceTimeZone(),
  onboardingComplete: false,
  memberChosen: false,
  currentMemberStored: false,
  loading: true,
  isLoading: true,
  error: null,
  refresh: noop,
  refetch: noop,
  retry: noop,
  setCurrentMember: async () => false,
})

interface HouseholdProviderProps {
  children: React.ReactNode
  /**
   * Optional switch guard. The app installs none: switching profiles never
   * asks for the parental PIN (issue #96); the PIN guards admin areas only.
   */
  canSwitchMember?: MemberSwitchGuard
}

const toError = (err: unknown) => (err instanceof Error ? err : new Error(String(err)))

export function HouseholdProvider({ children, canSwitchMember }: HouseholdProviderProps) {
  const [household, setHousehold] = useState<Household | null>(null)
  const [members, setMembers] = useState<Member[]>([])
  const [currentMember, setCurrentMemberState] = useState<Member | null>(null)
  const [onboardingComplete, setOnboardingComplete] = useState(false)
  const [memberChosen, setMemberChosen] = useState(false)
  const [currentMemberStored, setCurrentMemberStored] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)

  // Fetches can overlap (mount, bus events, post-save refresh). Only the most
  // recently started one may write state, otherwise a slower earlier read
  // lands last and rolls the UI back to older data.
  const requestId = useRef(0)
  const failing = useRef(false)

  const refresh = useCallback(async () => {
    const myRequest = ++requestId.current
    const isStale = () => myRequest !== requestId.current
    try {
      const [repos, d] = await Promise.all([getRepos(), getDb()])
      const snapshot = await loadHouseholdSnapshot(repos, d)
      if (isStale()) return
      // Keep the previous objects when nothing changed (same ids and
      // updated_at), so an unrelated kv emit does not re-render the tree.
      setHousehold((prev) => (sameVersion(prev, snapshot.household) ? prev : snapshot.household))
      setMembers((prev) => (sameVersions(prev, snapshot.members) ? prev : snapshot.members))
      setCurrentMemberState((prev) => (sameVersion(prev, snapshot.currentMember) ? prev : snapshot.currentMember))
      setOnboardingComplete(snapshot.onboardingComplete)
      setMemberChosen(snapshot.memberChosen)
      setCurrentMemberStored(snapshot.currentMemberStored)
      failing.current = false
      setError(null)
    } catch (err) {
      if (isStale()) return
      // Log once per failure streak: a broken database fails every bus-driven
      // refetch, and the stale data stays on screen meanwhile.
      if (!failing.current) logError('household', err)
      failing.current = true
      setError(toError(err))
    } finally {
      if (!isStale()) setLoading(false)
    }
  }, [])

  const retry = useCallback(async () => {
    setLoading(true)
    await refresh()
  }, [refresh])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Refetch when households, members or kv change. The bus delivers one
  // flush synchronously; collect it and refetch once. refresh() only reads,
  // so this cannot loop.
  useEffect(() => {
    let scheduled = false
    let active = true
    const unsubscribe = subscribe((table) => {
      if (scheduled || (table !== ALL_TABLES && !HOUSEHOLD_CONTEXT_TABLES.includes(table))) return
      scheduled = true
      queueMicrotask(() => {
        scheduled = false
        if (active) void refresh()
      })
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [refresh])

  // The switcher reads the latest state and guard through this ref, so
  // setCurrentMember keeps one identity (and one in-flight flag) for the
  // provider's lifetime.
  const latest = useRef({ members, currentMember, canSwitchMember })
  useEffect(() => {
    latest.current = { members, currentMember, canSwitchMember }
  }, [members, currentMember, canSwitchMember])

  const [setCurrentMember] = useState(() =>
    createMemberSwitcher({
      getState: () => latest.current,
      getGuard: () => latest.current.canSwitchMember,
      persist: async (id) => setCurrentMemberId(await getDb(), id),
      apply: (member) => {
        // A refetch that started before the write would land with the old
        // member; drop it (the kv emit triggers a fresh one).
        requestId.current++
        latest.current = { ...latest.current, currentMember: member }
        setCurrentMemberState(member)
        // persist() stored it (or it was stored already): no longer a fallback.
        setCurrentMemberStored(true)
      },
      onError: (err, memberId) => logError('household', err, { memberId }),
    })
  )

  const value = useMemo<HouseholdContextType>(
    () => ({
      household,
      members,
      currentMember,
      timezone: household?.timezone ?? deviceTimeZone(),
      onboardingComplete,
      memberChosen,
      currentMemberStored,
      loading,
      isLoading: loading,
      error,
      refresh,
      refetch: refresh,
      retry,
      setCurrentMember,
    }),
    [household, members, currentMember, onboardingComplete, memberChosen, currentMemberStored, loading, error, refresh, retry, setCurrentMember]
  )

  return <HouseholdContext.Provider value={value}>{children}</HouseholdContext.Provider>
}

export const useHousehold = () => useContext(HouseholdContext)
