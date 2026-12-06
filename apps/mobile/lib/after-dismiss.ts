/**
 * iOS presents one modal view controller at a time. Showing a second RN
 * <Modal> in the same render that hides the first (or while a pageSheet is up)
 * is refused and the second never appears. So the follow-up must run after
 * the first modal is gone: from its onDismiss (iOS), with a timer fallback for
 * platforms or cases where onDismiss never fires (Android has no onDismiss).
 */
export const DISMISS_FALLBACK_MS = 700

export interface AfterDismiss {
  /** Queue `fn` to run once the modal is dismissed (replaces any queued one). */
  arm(fn: () => void): void
  /** Call from the Modal's onDismiss. */
  dismissed(): void
  /** Drop anything queued (unmount). */
  cancel(): void
}

export function createAfterDismiss(
  fallbackMs = DISMISS_FALLBACK_MS,
  timers: { set: typeof setTimeout; clear: typeof clearTimeout } = { set: setTimeout, clear: clearTimeout },
): AfterDismiss {
  let pending: (() => void) | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const run = () => {
    if (timer) timers.clear(timer)
    timer = null
    const fn = pending
    pending = null
    fn?.()
  }

  return {
    arm(fn) {
      if (timer) timers.clear(timer)
      pending = fn
      timer = timers.set(run, fallbackMs)
    },
    dismissed: run,
    cancel() {
      if (timer) timers.clear(timer)
      timer = null
      pending = null
    },
  }
}
