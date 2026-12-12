import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  View,
  Text,
  Switch,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Alert,
  AppState,
  Linking,
} from 'react-native'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getRepos } from '../../lib/db/client'
import type { NotificationPrefsRecord } from '../../lib/db/rows'
import { notificationScheduler, type PermissionState } from '../../lib/notifications/scheduler'
import { rescheduleNotifications } from '../../hooks/useNotificationScheduler'
import { useAppTheme, type Palette } from '../../theme'
import { ScreenContainer } from '../../components/layout/ScreenContainer'
import { useTwoPane } from '../../components/layout/TwoPane'
import { useTimeFormat } from '../../hooks/useTimeFormat'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { usePaneWidth } from '../../components/layout/PaneWidthContext'
import { breakpoint as breakpointFor } from '../../lib/layout'

const REMINDER_OPTIONS = [5, 10, 15, 30, 60]

type NotificationPrefs = Pick<
  NotificationPrefsRecord,
  | 'event_reminders'
  | 'event_reminder_minutes'
  | 'task_digest'
  | 'task_digest_time'
  | 'quiet_hours_start'
  | 'quiet_hours_end'
>

const PREFS_KEY = ['notification-prefs'] as const

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, i) => {
  const h = i.toString().padStart(2, '0')
  return `${h}:00`
})

/** Wrapping row from medium up; a horizontal scroller on compact widths. */
function ChipScroller({ wrap, children }: { wrap: boolean; children: React.ReactNode }) {
  if (wrap) return <>{children}</>
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      {children}
    </ScrollView>
  )
}

/** The OS permission, re-read whenever the app comes back to the foreground (e.g. from Settings). */
function usePermission(): [PermissionState | null, (p: PermissionState) => void] {
  const [permission, setPermission] = useState<PermissionState | null>(null)
  useEffect(() => {
    let alive = true
    const read = () => {
      void notificationScheduler.getPermission().then((p) => alive && setPermission(p))
    }
    read()
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') read()
    })
    return () => {
      alive = false
      sub.remove()
    }
  }, [])
  return [permission, setPermission]
}

function PermissionBanner({
  permission,
  onAllow,
}: {
  permission: PermissionState | null
  onAllow: () => void
}) {
  const { colors } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  if (permission === null || permission === 'granted') return null
  const text =
    permission === 'denied'
      ? 'Notifications are turned off for OpenSlate in iPadOS Settings, so no reminders will appear.'
      : permission === 'undetermined'
        ? 'Allow notifications so OpenSlate can remind you of events and tasks, even when the app is closed.'
        : 'Notifications are not available on this device.'
  return (
    <View style={styles.banner} accessibilityRole="alert">
      <Text style={styles.bannerText}>{text}</Text>
      {permission === 'undetermined' && (
        <TouchableOpacity
          style={styles.bannerButton}
          onPress={onAllow}
          accessibilityRole="button"
          accessibilityLabel="Allow notifications"
        >
          <Text style={styles.bannerButtonText}>Allow notifications</Text>
        </TouchableOpacity>
      )}
      {permission === 'denied' && (
        <TouchableOpacity
          style={styles.bannerButton}
          onPress={() => void Linking.openSettings()}
          accessibilityRole="button"
          accessibilityLabel="Open Settings"
        >
          <Text style={styles.bannerButtonText}>Open Settings</Text>
        </TouchableOpacity>
      )}
    </View>
  )
}

export default function NotificationPreferencesScreen() {
  const { accent, colors } = useAppTheme()
  const { formatHHmm } = useTimeFormat()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const { width: windowWidth } = useBreakpoint()
  const wrapChips = breakpointFor(usePaneWidth() ?? windowWidth) !== 'compact'
  const { isSplit } = useTwoPane()
  const queryClient = useQueryClient()
  const [permission, setPermission] = usePermission()
  const [saving, setSaving] = useState(false)

  const { data: prefs, isLoading } = useQuery({
    queryKey: PREFS_KEY,
    queryFn: async (): Promise<NotificationPrefs> => (await getRepos()).notificationPrefs.get(),
  })
  const loading = isLoading || !prefs
  const quietHoursEnabled = !!prefs?.quiet_hours_start && !!prefs?.quiet_hours_end

  const savePrefs = useCallback(
    async (patch: Partial<NotificationPrefs>) => {
      setSaving(true)
      try {
        // Ask the OS only because the user just switched a category on.
        if ((patch.event_reminders === true || patch.task_digest === true) && permission !== 'granted') {
          setPermission(await notificationScheduler.requestPermission())
        }
        const saved = await (await getRepos()).notificationPrefs.update(patch)
        queryClient.setQueryData(PREFS_KEY, saved)
      } catch (err) {
        Alert.alert('Could not save preferences', err instanceof Error ? err.message : 'Please try again.')
      } finally {
        setSaving(false)
      }
    },
    [permission, queryClient, setPermission]
  )

  // The OS prompt only ever comes from a user tap: this button, or switching a category on.
  const allowNotifications = useCallback(async () => {
    try {
      setPermission(await notificationScheduler.requestPermission())
      await rescheduleNotifications()
    } catch (err) {
      Alert.alert('Could not enable notifications', err instanceof Error ? err.message : 'Please try again.')
    }
  }, [setPermission])

  const updatePref = <K extends keyof NotificationPrefs>(key: K, value: NotificationPrefs[K]) => {
    void savePrefs({ [key]: value } as Partial<NotificationPrefs>)
  }

  const toggleQuietHours = (enabled: boolean) => {
    void savePrefs(
      enabled
        ? {
            quiet_hours_start: prefs?.quiet_hours_start || '22:00',
            quiet_hours_end: prefs?.quiet_hours_end || '07:00',
          }
        : { quiet_hours_start: null, quiet_hours_end: null }
    )
  }

  if (loading || !prefs) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={accent} />
      </View>
    )
  }

  return (
    <ScreenContainer variant="form">
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {isSplit && (
        <Text style={styles.paneTitle} accessibilityRole="header">
          Notification Preferences
        </Text>
      )}

      <PermissionBanner permission={permission} onAllow={allowNotifications} />

      {saving && (
        <View style={styles.savingBanner}>
          <ActivityIndicator size="small" color={accent} />
          <Text style={[styles.savingText, { color: accent }]}>Saving...</Text>
        </View>
      )}

      {/* Event Reminders */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Event Reminders</Text>

        <View style={styles.row}>
          <Text style={styles.label}>Enable event reminders</Text>
          <Switch
            value={prefs.event_reminders}
            onValueChange={(v) => updatePref('event_reminders', v)}
            accessibilityLabel="Toggle event reminders"
          />
        </View>

        {prefs.event_reminders && (
          <View style={styles.optionGroup}>
            <Text style={styles.subLabel}>Remind me before event</Text>
            <View style={styles.chipRow}>
              {REMINDER_OPTIONS.map((mins) => (
                <TouchableOpacity
                  key={mins}
                  style={[
                    styles.chip,
                    prefs.event_reminder_minutes === mins && { backgroundColor: accent },
                  ]}
                  onPress={() => updatePref('event_reminder_minutes', mins)}
                  accessibilityLabel={`${mins} minutes before`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: prefs.event_reminder_minutes === mins }}
                >
                  <Text
                    style={[
                      styles.chipText,
                      prefs.event_reminder_minutes === mins && [styles.chipTextActive, { color: colors.textOnAccent }],
                    ]}
                  >
                    {mins < 60 ? `${mins}m` : '1hr'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        )}
      </View>

      {/* Task Digest */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Task Digest</Text>

        <View style={styles.row}>
          <Text style={styles.label}>Daily task digest</Text>
          <Switch
            value={prefs.task_digest}
            onValueChange={(v) => updatePref('task_digest', v)}
            accessibilityLabel="Toggle daily task digest"
          />
        </View>

        {prefs.task_digest && (
          <View style={styles.optionGroup}>
            <Text style={styles.subLabel}>Digest time</Text>
            <ChipScroller wrap={wrapChips}>
              <View style={styles.chipRow}>
                {['07:00', '08:00', '09:00', '10:00', '18:00', '20:00'].map((time) => (
                  <TouchableOpacity
                    key={time}
                    style={[
                      styles.chip,
                      prefs.task_digest_time === time && { backgroundColor: accent },
                    ]}
                    onPress={() => updatePref('task_digest_time', time)}
                    accessibilityLabel={`Digest at ${formatHHmm(time)}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: prefs.task_digest_time === time }}
                  >
                    <Text
                      style={[
                        styles.chipText,
                        prefs.task_digest_time === time && [styles.chipTextActive, { color: colors.textOnAccent }],
                      ]}
                    >
                      {formatHHmm(time)}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </ChipScroller>
          </View>
        )}
      </View>

      {/* Quiet Hours */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Quiet Hours</Text>

        <View style={styles.row}>
          <Text style={styles.label}>Enable quiet hours</Text>
          <Switch
            value={quietHoursEnabled}
            onValueChange={toggleQuietHours}
            accessibilityLabel="Toggle quiet hours"
          />
        </View>
        <Text style={styles.hint}>
          Reminders that fall inside quiet hours wait until they end. With quiet hours off, your household sleep hours
          apply when set.
        </Text>

        {quietHoursEnabled && (
          <View style={styles.optionGroup}>
            <View style={styles.timeRow}>
              <View style={styles.timeBlock}>
                <Text style={styles.subLabel}>Start</Text>
                <ChipScroller wrap={wrapChips}>
                  <View style={styles.chipRow}>
                    {HOUR_OPTIONS.filter((h) => parseInt(h) >= 20 || parseInt(h) <= 2).map(
                      (time) => (
                        <TouchableOpacity
                          key={`start-${time}`}
                          style={[
                            styles.chipSmall,
                            prefs.quiet_hours_start === time && { backgroundColor: accent },
                          ]}
                          onPress={() => updatePref('quiet_hours_start', time)}
                          accessibilityLabel={`Quiet hours start at ${formatHHmm(time)}`}
                          accessibilityRole="button"
                        >
                          <Text
                            style={[
                              styles.chipText,
                              prefs.quiet_hours_start === time && [styles.chipTextActive, { color: colors.textOnAccent }],
                            ]}
                          >
                            {formatHHmm(time)}
                          </Text>
                        </TouchableOpacity>
                      )
                    )}
                  </View>
                </ChipScroller>
              </View>

              <View style={styles.timeBlock}>
                <Text style={styles.subLabel}>End</Text>
                <ChipScroller wrap={wrapChips}>
                  <View style={styles.chipRow}>
                    {HOUR_OPTIONS.filter((h) => parseInt(h) >= 5 && parseInt(h) <= 10).map(
                      (time) => (
                        <TouchableOpacity
                          key={`end-${time}`}
                          style={[
                            styles.chipSmall,
                            prefs.quiet_hours_end === time && { backgroundColor: accent },
                          ]}
                          onPress={() => updatePref('quiet_hours_end', time)}
                          accessibilityLabel={`Quiet hours end at ${formatHHmm(time)}`}
                          accessibilityRole="button"
                        >
                          <Text
                            style={[
                              styles.chipText,
                              prefs.quiet_hours_end === time && [styles.chipTextActive, { color: colors.textOnAccent }],
                            ]}
                          >
                            {formatHHmm(time)}
                          </Text>
                        </TouchableOpacity>
                      )
                    )}
                  </View>
                </ChipScroller>
              </View>
            </View>
          </View>
        )}
      </View>
    </ScrollView>
    </ScreenContainer>
  )
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  container: {
    flex: 1,
  },
  // Side padding comes from ScreenContainer.
  content: {
    paddingVertical: 20,
    paddingBottom: 40,
  },
  paneTitle: {
    fontSize: 28,
    fontWeight: '700',
    color: colors.textPrimary,
    marginBottom: 20,
  },
  centered: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  savingBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  savingText: {
    fontSize: 13,
  },
  banner: {
    backgroundColor: colors.warningLight,
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    gap: 12,
  },
  bannerText: {
    fontSize: 15,
    color: colors.goldText,
  },
  bannerButton: {
    alignSelf: 'flex-start',
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderRadius: 20,
    backgroundColor: colors.warning,
  },
  bannerButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.textOnWarning,
  },
  section: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    shadowColor: colors.black,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
  },
  sectionTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: colors.textPrimary,
    marginBottom: 12,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 44,
  },
  label: {
    fontSize: 15,
    color: colors.textPrimary,
  },
  subLabel: {
    fontSize: 13,
    color: colors.textSecondary,
    marginBottom: 8,
  },
  hint: {
    fontSize: 13,
    color: colors.textSecondary,
    marginTop: 4,
  },
  optionGroup: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
  },
  chipRow: {
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
  },
  chip: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 20,
    backgroundColor: colors.surfaceSecondary,
    minHeight: 44,
    justifyContent: 'center',
  },
  chipSmall: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 16,
    backgroundColor: colors.surfaceSecondary,
    minHeight: 44,
    justifyContent: 'center',
  },
  chipText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  chipTextActive: {
    color: colors.textOnAccent,
  },
  timeRow: {
    gap: 16,
  },
  timeBlock: {
    marginBottom: 8,
  },
})
