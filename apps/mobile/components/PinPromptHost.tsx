import React, { useEffect, useRef, useState } from 'react'
import { ParentalLock } from './ParentalLock'
import { registerPinPrompter } from '../lib/pin-guard'

/**
 * Mount once near the root. Renders the single ParentalLock that
 * lib/pin-guard's requestPin() opens (used by the member-switch guard, which
 * runs outside any screen). Callers must make sure no other modal is up when
 * they ask (MemberPickerSheet closes itself first); requestPin() denies after
 * a timeout and aborts this prompt, so a request can never hang. A second
 * request while one is open is denied.
 */
export function PinPromptHost() {
  const [title, setTitle] = useState<string | null>(null)
  const pending = useRef<((ok: boolean) => void) | null>(null)
  const settleRef = useRef<(ok: boolean) => void>(() => undefined)

  useEffect(() => {
    const finish = (ok: boolean) => {
      const resolve = pending.current
      pending.current = null
      setTitle(null)
      resolve?.(ok)
    }
    const unregister = registerPinPrompter(
      (t, signal) =>
        new Promise<boolean>((resolve) => {
          if (pending.current || signal.aborted) {
            resolve(false)
            return
          }
          pending.current = resolve
          signal.addEventListener('abort', () => {
            if (pending.current === resolve) finish(false)
          })
          setTitle(t)
        })
    )
    settleRef.current = finish
    return () => {
      unregister()
      finish(false)
    }
  }, [])

  return (
    <ParentalLock
      visible={title != null}
      title={title ?? undefined}
      onUnlock={() => settleRef.current(true)}
      onCancel={() => settleRef.current(false)}
    />
  )
}
