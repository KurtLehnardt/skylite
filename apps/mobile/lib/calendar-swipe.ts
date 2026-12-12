/**
 * The swipe-to-change-period decision, kept apart from React Native so it
 * can be tested under plain node. Used by the Month, Week and Day views.
 *
 * Mirrors apps/web/src/lib/hooks/use-swipe.ts (a horizontal swipe longer
 * than the threshold, with the horizontal movement dominant), and adds the
 * claim rule so a vertical scroll is never taken over.
 */

/** Minimum horizontal travel, in points, for a swipe to change the period. */
export const SWIPE_THRESHOLD = 50
/** Horizontal travel before the gesture may take over from a scroll. */
export const SWIPE_CLAIM_DISTANCE = 15
/** The horizontal movement must beat the vertical one by this factor to claim or count. */
export const SWIPE_DOMINANCE = 1.5

/** +1 = next period (swipe left), -1 = previous period (swipe right). */
export type PeriodDelta = 1 | -1

/**
 * Whether a moving touch should become a period swipe. False for a mostly
 * vertical move, so the day and week time grids keep scrolling.
 */
export function shouldClaimSwipe(dx: number, dy: number): boolean {
  return Math.abs(dx) > SWIPE_CLAIM_DISTANCE && Math.abs(dx) > Math.abs(dy) * SWIPE_DOMINANCE
}

/**
 * The period change for a finished gesture, or null when it was too short or
 * too diagonal. Swipe left (negative dx) goes forward, swipe right back.
 */
export function swipeDelta(dx: number, dy: number): PeriodDelta | null {
  if (Math.abs(dx) <= SWIPE_THRESHOLD) return null
  if (Math.abs(dx) <= Math.abs(dy) * SWIPE_DOMINANCE) return null
  return dx < 0 ? 1 : -1
}

/**
 * VoiceOver and Switch Control cannot swipe the calendar body, so the period
 * title also offers these two custom actions.
 */
export const PERIOD_ACTIONS = [
  { name: 'nextPeriod', label: 'Next period' },
  { name: 'previousPeriod', label: 'Previous period' },
] as const

/** The period change for a custom accessibility action name, or null for any other. */
export function periodActionDelta(name: string): PeriodDelta | null {
  if (name === 'nextPeriod') return 1
  if (name === 'previousPeriod') return -1
  return null
}
