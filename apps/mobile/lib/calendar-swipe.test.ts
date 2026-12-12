import { describe, expect, it } from 'vitest'
import { PERIOD_ACTIONS, periodActionDelta, shouldClaimSwipe, swipeDelta, SWIPE_THRESHOLD } from './calendar-swipe'

describe('swipeDelta', () => {
  it('swipe left goes to the next period, right to the previous', () => {
    expect(swipeDelta(-80, 0)).toBe(1)
    expect(swipeDelta(80, 0)).toBe(-1)
  })

  it('needs more than the threshold', () => {
    expect(swipeDelta(-SWIPE_THRESHOLD, 0)).toBeNull()
    expect(swipeDelta(SWIPE_THRESHOLD, 0)).toBeNull()
    expect(swipeDelta(-(SWIPE_THRESHOLD + 1), 0)).toBe(1)
    expect(swipeDelta(0, 0)).toBeNull()
  })

  it('ignores a long vertical or diagonal drag', () => {
    expect(swipeDelta(-60, 200)).toBeNull()
    expect(swipeDelta(60, -90)).toBeNull()
    expect(swipeDelta(-90, 80)).toBeNull()
    expect(swipeDelta(-90, 40)).toBe(1)
  })
})

describe('shouldClaimSwipe', () => {
  it('does not claim a vertical scroll', () => {
    expect(shouldClaimSwipe(2, 40)).toBe(false)
    expect(shouldClaimSwipe(20, 60)).toBe(false)
  })

  it('claims a clearly horizontal move once it travels far enough', () => {
    expect(shouldClaimSwipe(10, 0)).toBe(false)
    expect(shouldClaimSwipe(20, 4)).toBe(true)
    expect(shouldClaimSwipe(-20, 4)).toBe(true)
  })

  it('does not claim a diagonal move', () => {
    expect(shouldClaimSwipe(20, 18)).toBe(false)
  })
})

describe('periodActionDelta', () => {
  it('maps the custom accessibility actions', () => {
    expect(periodActionDelta('nextPeriod')).toBe(1)
    expect(periodActionDelta('previousPeriod')).toBe(-1)
    expect(periodActionDelta('activate')).toBeNull()
    expect(PERIOD_ACTIONS.map((a) => a.label)).toEqual(['Next period', 'Previous period'])
  })
})
