import { useCallback, useEffect, useRef, useState } from 'react'
import { getDb } from '../lib/db/client'
import { logError } from '../lib/logger'
import { toggleFilterMember } from '../lib/calendar-filter'
import { loadCalendarFilter, saveCalendarFilter } from '../lib/calendar-filter-state'

/**
 * The Calendar's selected member ids, remembered in kv on this device.
 *
 * Nothing is saved until the stored value has been read: a save made first
 * would overwrite it with only what was tapped since launch. A tap made
 * before the read finishes wins over the stored value. If the read fails,
 * nothing is saved this session (the stored value is unknown); memory works.
 * Saves run one at a time, in order.
 */
export function useCalendarMemberFilter(): {
  selected: readonly string[]
  toggle: (memberId: string) => void
  clear: () => void
} {
  const [selected, setSelected] = useState<readonly string[]>([])
  const current = useRef<readonly string[]>([])
  const state = useRef({ loaded: false, loadFailed: false, touched: false })
  const chain = useRef<Promise<void>>(Promise.resolve())

  const persist = useCallback(() => {
    const { loaded, loadFailed } = state.current
    if (!loaded || loadFailed) return
    const snapshot = current.current
    chain.current = chain.current
      .then(async () => saveCalendarFilter(await getDb(), snapshot))
      .catch((err) => logError('calendar', err, { op: 'save-member-filter' }))
  }, [])

  useEffect(() => {
    let alive = true
    getDb()
      .then(loadCalendarFilter)
      .catch((err) => {
        state.current.loadFailed = true
        logError('calendar', err, { op: 'load-member-filter' })
        return null
      })
      .then((stored) => {
        if (!alive) return
        state.current.loaded = true
        if (stored && !state.current.touched) {
          current.current = stored
          setSelected(stored)
        } else if (state.current.touched) {
          persist()
        }
      })
    return () => {
      alive = false
    }
  }, [persist])

  const apply = useCallback(
    (next: readonly string[]) => {
      state.current.touched = true
      current.current = next
      setSelected(next)
      persist()
    },
    [persist]
  )
  const toggle = useCallback((memberId: string) => apply(toggleFilterMember(current.current, memberId)), [apply])
  const clear = useCallback(() => apply([]), [apply])
  return { selected, toggle, clear }
}
