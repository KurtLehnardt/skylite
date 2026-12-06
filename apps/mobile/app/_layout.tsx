import { useEffect, useRef, useState } from 'react'
import { Stack, useRouter } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { StyleSheet } from 'react-native'
import { HouseholdProvider, useHousehold } from '../contexts/HouseholdContext'
import { ThemeProvider } from '../contexts/ThemeContext'
import { useFirstRunGate } from '../hooks/useFirstRunGate'
import { useHouseholdDayRollover } from '../hooks/useHouseholdDayRollover'
import { useLocalInvalidation } from '../hooks/useLocalInvalidation'
import { useNotificationScheduler } from '../hooks/useNotificationScheduler'
import { useAdminAutoLock } from '../hooks/useAdminAutoLock'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { PinPromptHost } from '../components/PinPromptHost'
import { MemberPickerSheet } from '../components/household/MemberPickerSheet'
import { createMemberSwitchGuard } from '../lib/pin-guard'
import { logError, logWarn } from '../lib/logger'
import { createTapRouter } from '../lib/notifications/tap-route'
import { decideShellRoute } from '../lib/shell/route'
import { watchDeviceTimeZone } from '../lib/wallclock'

// Refresh the cached device timezone whenever the app returns to the
// foreground (idempotent; deviceTimeZone() may already have started it).
watchDeviceTimeZone()

// Lazy-load notifications to avoid a crash where the native module is missing
// (Expo Go on Android). Only the tap listener lives here: the foreground
// presentation handler is installed by useNotificationScheduler (one place).
let Notifications: typeof import('expo-notifications') | null = null
try {
  Notifications = require('expo-notifications')
} catch (err) {
  logWarn('notifications', 'expo-notifications unavailable', {
    reason: err instanceof Error ? err.message : String(err),
  })
}

// All data is local (SQLite). Queries never wait for a network, and they stay
// fresh until the db bus says otherwise: useLocalInvalidation invalidates the
// keys that read each changed table, so a time-based refetch would only redo
// identical reads.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      networkMode: 'always',
      staleTime: Infinity,
      retry: 1,
    },
    mutations: {
      networkMode: 'always',
    },
  },
})

// Switching to an admin profile (or a child switching up) asks for the
// parental PIN when one is set; see lib/pin-guard.ts. One instance, so the
// provider's guard identity never changes.
const memberSwitchGuard = createMemberSwitchGuard()

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={styles.container}>
      <QueryClientProvider client={queryClient}>
        <HouseholdProvider canSwitchMember={memberSwitchGuard}>
          <ThemeProvider>
            <RootLayoutInner />
          </ThemeProvider>
        </HouseholdProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  )
}

// One router for both the cold-start response and the listener, so a tap is
// routed once even when both deliver it.
const routeTap = createTapRouter()

/** Inner component so hooks can use the QueryClient and Household providers. */
function RootLayoutInner() {
  const router = useRouter()
  const { household, members, currentMember, onboardingComplete, loading, error } = useHousehold()
  const ready = decideShellRoute({ loading, error, hasHousehold: !!household, onboardingComplete }) === 'ready'

  // With a parental PIN set, a missing or stale current member resolves to a
  // non-admin, or to nobody when every member is an admin
  // (lib/household/current-member.ts). Nobody: ask who is using the iPad.
  const needsMember = ready && currentMember == null && members.length > 0
  const [pickerDismissed, setPickerDismissed] = useState(false)
  useEffect(() => {
    if (!needsMember) setPickerDismissed(false)
  }, [needsMember])

  // With a PIN set, an admin left idle in the background drops back to a non-admin.
  useAdminAutoLock()

  // Route between the Retry screen, the first-run wizard and the tab shell.
  useFirstRunGate()

  // Turn db bus events into TanStack Query invalidations. HouseholdContext
  // subscribes to the bus itself, so no onHouseholdChange here.
  useLocalInvalidation()

  // Keep the OS's pending local notifications in step with the database
  // (also installs the single foreground notification handler).
  useNotificationScheduler()

  // Refetch "done today" data at household midnight (idle until ready).
  useHouseholdDayRollover()

  const readyRef = useRef(ready)
  useEffect(() => {
    readyRef.current = ready
  }, [ready])

  // Notification taps while running: the planner puts a route in data.url
  // (events also carry eventId). A tap delivered before the shell is ready
  // is left to the cold-start effect below (it is still the last response).
  useEffect(() => {
    if (!Notifications) return
    const responseListener = Notifications.addNotificationResponseReceivedListener((response) => {
      if (!readyRef.current) return
      const target = routeTap(response)
      if (target) router.push(target as never)
    })
    return () => {
      responseListener.remove()
    }
  }, [router])

  // Cold start: the tap that launched the app. Routed once, after the shell
  // is ready (before that the first-run gate owns navigation), then cleared
  // so a later remount does not replay it.
  const coldStartHandled = useRef(false)
  useEffect(() => {
    if (!ready || coldStartHandled.current || !Notifications) return
    coldStartHandled.current = true
    try {
      const target = routeTap(Notifications.getLastNotificationResponse())
      Notifications.clearLastNotificationResponse()
      if (target) router.push(target as never)
    } catch (err) {
      logError('notifications', err, { step: 'cold-start-response' })
    }
  }, [ready, router])

  return (
    <ErrorBoundary>
      {/*
        Every route needs an explicit entry. Unregistered routes fall back to a
        default header showing the raw route name ("settings/appearance") above
        the screen's own in-body title.
      */}
      <Stack>
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="onboarding/index" options={{ headerShown: false }} />

        <Stack.Screen
          name="event/[id]"
          options={{ presentation: 'modal', title: 'Event' }}
        />
        <Stack.Screen
          name="task/[id]"
          options={{ presentation: 'modal', title: 'Task' }}
        />

        <Stack.Screen name="list/[id]" options={{ title: 'List' }} />
        <Stack.Screen name="recipe/[id]" options={{ title: 'Recipe' }} />
        <Stack.Screen
          name="recipe/new"
          options={{ presentation: 'modal', title: 'New Recipe' }}
        />
        <Stack.Screen name="rewards/index" options={{ title: 'Rewards' }} />

        <Stack.Screen name="settings/profile" options={{ title: 'Profile' }} />
        <Stack.Screen name="settings/household" options={{ title: 'Household' }} />
        <Stack.Screen name="settings/notifications" options={{ title: 'Notifications' }} />
        <Stack.Screen name="settings/appearance" options={{ title: 'Appearance' }} />
        <Stack.Screen name="settings/about" options={{ title: 'About' }} />
        <Stack.Screen name="settings/security" options={{ title: 'Parental PIN' }} />
      </Stack>
      {/*
        Pinned dark (dark glyphs) rather than "auto": every screen paints an
        opaque light background while DARK_MODE_ENABLED is false in
        theme/useAppTheme.ts. "auto" reads the *OS* color scheme, not the JS
        palette, so on a dark-mode device it paints white glyphs onto a light
        page and the status bar becomes unreadable.
        REVERT TO style="auto" WHEN DARK_MODE_ENABLED FLIPS TO TRUE.
      */}
      <StatusBar style="dark" />
      <MemberPickerSheet
        visible={needsMember && !pickerDismissed}
        onClose={() => setPickerDismissed(true)}
        // A denied or cancelled switch leaves nobody current: ask again. The
        // PIN modal is gone by now (ParentalLock settles after dismissal).
        onSwitchResult={(ok) => {
          if (!ok) setPickerDismissed(false)
        }}
      />
      {/* The one PIN modal requestPin() opens (member-switch guard). */}
      <PinPromptHost />
    </ErrorBoundary>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
})
