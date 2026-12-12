import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { useSegments } from 'expo-router'
import { useHousehold } from '../../contexts/HouseholdContext'
import { useIdle } from '../../hooks/useIdle'
import { useScreensaverSettings } from '../../hooks/useScreensaverSettings'
import { overlayWiring } from '../../lib/screensaver/overlay'
import { isModalRoute, presentation } from '../../lib/screensaver/presented'
import { deviceTimeZone } from '../../lib/wallclock'
import { Screensaver } from './Screensaver'
import { useTimeFormat } from '../../hooks/useTimeFormat'

interface ScreensaverControls {
  /** Show the overlay now, even when the screensaver is off (the settings Preview). */
  preview: () => void
}

const ScreensaverContext = createContext<ScreensaverControls>({ preview: () => {} })

export function useScreensaver(): ScreensaverControls {
  return useContext(ScreensaverContext)
}

/**
 * Wraps the whole app (app/_layout.tsx). The root view listens for touches in
 * the CAPTURE phase (onTouchStartCapture), so every touch on every screen
 * restarts the idle countdown without any screen knowing about it, and the
 * overlay is drawn over everything below.
 *
 * Touches inside an RN Modal never reach this view (a Modal is its own native
 * window), and the overlay cannot be presented over one. So while anything is
 * presented (every Modal calls usePresented, and a modal route is detected
 * from the route segments) the idle machine is blocked: no idle, no
 * keep-awake, normal Auto-Lock (lib/screensaver/presented.ts). The overlay is
 * a Modal itself and dismisses itself.
 */
export function ScreensaverProvider({ children }: { children: ReactNode }) {
  const { household } = useHousehold()
  const { settings } = useScreensaverSettings()
  const { preference: timeFormat } = useTimeFormat()
  const tz = household?.timezone ?? deviceTimeZone()
  const idle = useIdle(settings, tz)
  const controls = useMemo(() => ({ preview: idle.preview }), [idle.preview])
  const wiring = overlayWiring(idle)

  // A modal route (event, task, new recipe) on top blocks the screensaver like any Modal does.
  const segments = useSegments() as string[]
  const onModalRoute = isModalRoute(segments)
  useEffect(() => {
    presentation.setRouteModal(onModalRoute)
  }, [onModalRoute])

  // Tell the presentation gate where the overlay is, and how to take it down when something needs the screen.
  useEffect(() => {
    presentation.setDismissHandler(idle.dismiss)
    return () => presentation.setDismissHandler(null)
  }, [idle.dismiss])
  useEffect(() => {
    if (wiring.mounted) presentation.overlayShown()
    else presentation.overlayHidden()
  }, [wiring.mounted])

  return (
    <ScreensaverContext.Provider value={controls}>
      <View style={styles.root} {...touchCapture(idle.onTouch)}>
        {children}
        <Screensaver visible={wiring.mounted} tz={tz} timeFormat={timeFormat} settings={settings} onDismiss={idle.dismiss} onDismissed={presentation.overlayDismissed} />
      </View>
    </ScreensaverContext.Provider>
  )
}

/**
 * React Native supports onTouchStartCapture on every View (BaseViewConfig, and
 * ViewPropTypes.js types it), but @types/react-native leaves it out. Spread as
 * props so the typecheck does not need a cast on the View itself.
 */
function touchCapture(onTouch: () => void): object {
  return { onTouchStartCapture: onTouch }
}

const styles = StyleSheet.create({
  root: { flex: 1 },
})
