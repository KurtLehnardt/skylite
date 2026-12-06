import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAfterDismiss } from './after-dismiss'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('createAfterDismiss', () => {
  it('runs the follow-up on dismiss, once', () => {
    const a = createAfterDismiss(500)
    const fn = vi.fn()
    a.arm(fn)
    expect(fn).not.toHaveBeenCalled()
    a.dismissed()
    a.dismissed()
    vi.advanceTimersByTime(1_000)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('falls back to a timer when onDismiss never fires', () => {
    const a = createAfterDismiss(500)
    const fn = vi.fn()
    a.arm(fn)
    vi.advanceTimersByTime(499)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledTimes(1)
    a.dismissed()
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('a later arm replaces the queued follow-up; cancel drops it', () => {
    const a = createAfterDismiss(500)
    const first = vi.fn()
    const second = vi.fn()
    a.arm(first)
    a.arm(second)
    a.dismissed()
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
    const third = vi.fn()
    a.arm(third)
    a.cancel()
    vi.advanceTimersByTime(1_000)
    a.dismissed()
    expect(third).not.toHaveBeenCalled()
  })
})
