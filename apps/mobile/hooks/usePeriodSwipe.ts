import { useMemo, useRef } from 'react'
import { PanResponder, type AccessibilityActionEvent, type GestureResponderHandlers } from 'react-native'
import { periodActionDelta, shouldClaimSwipe, swipeDelta, type PeriodDelta } from '../lib/calendar-swipe'

/**
 * Horizontal swipe on a calendar body: left goes to the next period, right to
 * the previous. The decision lives in lib/calendar-swipe: a mostly vertical
 * move is never claimed, so the day and week grids keep scrolling.
 *
 * `accessibilityAction` is the handler for the period title's custom actions
 * (lib/calendar-swipe PERIOD_ACTIONS), the VoiceOver way to do the same.
 */
export function usePeriodSwipe(onDelta: (delta: PeriodDelta) => void): {
  panHandlers: GestureResponderHandlers
  accessibilityAction: (event: AccessibilityActionEvent) => void
} {
  const latest = useRef(onDelta)
  latest.current = onDelta
  return useMemo(() => {
    const responder = PanResponder.create({
      onMoveShouldSetPanResponder: (_, gs) => shouldClaimSwipe(gs.dx, gs.dy),
      onPanResponderRelease: (_, gs) => {
        const delta = swipeDelta(gs.dx, gs.dy)
        if (delta) latest.current(delta)
      },
    })
    return {
      panHandlers: responder.panHandlers,
      accessibilityAction: (event: AccessibilityActionEvent) => {
        const delta = periodActionDelta(event.nativeEvent.actionName)
        if (delta) latest.current(delta)
      },
    }
  }, [])
}
