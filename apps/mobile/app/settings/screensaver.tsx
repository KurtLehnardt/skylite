import React, { useCallback, useMemo, useState } from 'react'
import { View, Text, Switch, TouchableOpacity, StyleSheet, ScrollView, Alert } from 'react-native'
import { useRouter } from 'expo-router'
import { useHousehold } from '../../contexts/HouseholdContext'
import { useAdminGate } from '../../hooks/useAdminGate'
import { useScreensaverSettings } from '../../hooks/useScreensaverSettings'
import { useScreensaver } from '../../components/display/ScreensaverProvider'
import { PhotoSourceSettings } from '../../components/display/PhotoSourceSettings'
import { useContentStyle } from '../../components/layout/ScreenContainer'
import { requireAdminAccess } from '../../lib/pin-guard'
import { useTimeFormat } from '../../hooks/useTimeFormat'
import {
  IDLE_MINUTES_OPTIONS,
  KEEP_AWAKE_HINT,
  NIGHT_WINDOW,
  type HoursMode,
  type ScreensaverSettings,
  type ScreensaverSource,
} from '../../lib/screensaver/settings'
import { useAppTheme, type Palette } from '../../theme'

const HOURS_MODE_ORDER: HoursMode[] = ['always', 'night', 'custom']

const SOURCE_LABELS: Record<ScreensaverSource, string> = { clock: 'Clock and date', photos: 'Photos with clock' }
const SOURCE_ORDER: ScreensaverSource[] = ['clock', 'photos']

const HOURS = Array.from({ length: 24 }, (_, h) => h)

/**
 * Screensaver settings (device-level, kv). An admin area (issue #96): with a
 * parental PIN set, entering asks for it unless the unlock window is open
 * (useAdminGate), and each change re-checks with requireAdminAccess, like the
 * household settings. With no PIN set nothing is asked.
 */
export default function ScreensaverSettingsScreen() {
  const router = useRouter()
  const { allowed } = useAdminGate('Screensaver settings')
  const { colors, accent } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const contentStyle = useContentStyle('form')
  const { household } = useHousehold()
  const { settings, loading, update } = useScreensaverSettings()
  const { formatHour: hourLabel } = useTimeFormat()
  const HOURS_MODE_LABELS: Record<HoursMode, string> = {
    always: 'Any time',
    night: `Night only (${hourLabel(NIGHT_WINDOW.fromHour)} to ${hourLabel(NIGHT_WINDOW.toHour)})`,
    custom: 'Choose hours',
  }
  const { preview } = useScreensaver()
  const [saving, setSaving] = useState(false)

  const change = useCallback(
    async (patch: Partial<ScreensaverSettings>) => {
      if (!(await requireAdminAccess('Change screensaver settings'))) return
      setSaving(true)
      try {
        await update(patch)
      } catch (err) {
        Alert.alert('Could not save', err instanceof Error ? err.message : 'Please try again.')
      } finally {
        setSaving(false)
      }
    },
    [update]
  )

  const showPreview = useCallback(() => {
    // The overlay is drawn over this screen; a touch on it dismisses it.
    preview()
  }, [preview])

  if (!allowed || loading) return <View style={styles.container} />

  const chip = (label: string, selected: boolean, onPress: () => void, key: string, hint?: string, disabled = false) => (
    <TouchableOpacity
      key={key}
      style={[styles.chip, selected && { backgroundColor: accent }, disabled && styles.chipDisabled]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityHint={disabled ? 'Not available: From and Until must differ' : hint}
      accessibilityState={{ selected, disabled }}
    >
      <Text style={[styles.chipText, selected && { color: colors.textOnAccent }]}>{label}</Text>
    </TouchableOpacity>
  )

  return (
    <ScrollView style={styles.container} contentContainerStyle={[contentStyle, styles.content]}>
      <View style={styles.section}>
        <View style={styles.row}>
          <View style={styles.rowText}>
            <Text style={styles.label}>Enable screensaver</Text>
            <Text style={styles.hint}>Show a clock when nobody has touched the screen for a while.</Text>
          </View>
          <Switch
            value={settings.enabled}
            onValueChange={(enabled) => void change({ enabled })}
            disabled={saving}
            accessibilityLabel="Enable screensaver"
          />
        </View>
        <Text style={styles.hint}>{KEEP_AWAKE_HINT}</Text>
      </View>

      <View style={[styles.section, !settings.enabled && styles.dimmed]}>
        <Text style={styles.sectionTitle}>Start after</Text>
        <View style={styles.chipRow} accessibilityRole="radiogroup">
          {IDLE_MINUTES_OPTIONS.map((m) =>
            chip(`${m} min`, settings.idleMinutes === m, () => void change({ idleMinutes: m }), String(m), 'Idle time before it starts')
          )}
        </View>

        <Text style={[styles.sectionTitle, styles.spaced]}>Allowed hours</Text>
        <View style={styles.chipRow} accessibilityRole="radiogroup">
          {HOURS_MODE_ORDER.map((mode) =>
            chip(HOURS_MODE_LABELS[mode], settings.hoursMode === mode, () => void change({ hoursMode: mode }), mode)
          )}
        </View>
        <Text style={styles.hint}>
          {household?.timezone ? `Hours are in the household timezone (${household.timezone}).` : 'Hours are in the household timezone.'}
        </Text>

        {settings.hoursMode === 'custom' && (
          <>
            <Text style={[styles.subLabel, styles.spaced]}>From</Text>
            <View style={styles.chipRow} accessibilityRole="radiogroup">
              {HOURS.map((h) =>
                chip(
                  hourLabel(h),
                  settings.fromHour === h,
                  () => void change({ fromHour: h }),
                  `from-${h}`,
                  'First hour it may start',
                  h === settings.toHour
                )
              )}
            </View>
            <Text style={[styles.subLabel, styles.spaced]}>Until</Text>
            <View style={styles.chipRow} accessibilityRole="radiogroup">
              {HOURS.map((h) =>
                chip(
                  hourLabel(h),
                  settings.toHour === h,
                  () => void change({ toHour: h }),
                  `to-${h}`,
                  'First hour it may not start',
                  h === settings.fromHour
                )
              )}
            </View>
            <Text style={styles.hint}>
              {settings.fromHour > settings.toHour
                ? `Runs overnight, from ${hourLabel(settings.fromHour)} to ${hourLabel(settings.toHour)} the next day.`
                : `Runs from ${hourLabel(settings.fromHour)} to ${hourLabel(settings.toHour)}.`}
            </Text>
            <Text style={styles.hint}>From and Until must differ, so the hour chosen for one is unavailable for the other.</Text>
          </>
        )}

        <Text style={[styles.sectionTitle, styles.spaced]}>Shows</Text>
        <View style={styles.chipRow} accessibilityRole="radiogroup">
          {SOURCE_ORDER.map((s) => chip(SOURCE_LABELS[s], settings.source === s, () => void change({ source: s }), s))}
        </View>
        {settings.source === 'photos' && <PhotoSourceSettings settings={settings} change={(patch) => void change(patch)} disabled={saving} />}
      </View>

      <View style={styles.section}>
        <TouchableOpacity
          style={[styles.button, { backgroundColor: accent }]}
          onPress={showPreview}
          accessibilityRole="button"
          accessibilityLabel="Preview screensaver"
          accessibilityHint="Shows the screensaver now. Touch the screen to close it."
        >
          <Text style={[styles.buttonText, { color: colors.textOnAccent }]}>Preview</Text>
        </TouchableOpacity>
        <Text style={styles.hint}>Touch the screen to close the preview.</Text>
      </View>

      <TouchableOpacity onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Done" style={styles.done}>
        <Text style={[styles.doneText, { color: accent }]}>Done</Text>
      </TouchableOpacity>
    </ScrollView>
  )
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    content: { paddingVertical: 20, paddingBottom: 40 },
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
    dimmed: { opacity: 0.6 },
    sectionTitle: { fontSize: 15, fontWeight: '700', color: colors.textPrimary, marginBottom: 12 },
    spaced: { marginTop: 20 },
    row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, gap: 12 },
    rowText: { flex: 1 },
    label: { fontSize: 16, fontWeight: '500', color: colors.textPrimary },
    subLabel: { fontSize: 13, color: colors.textSecondary, marginBottom: 8 },
    hint: { fontSize: 13, color: colors.textSecondary, marginTop: 6 },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: {
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderRadius: 20,
      backgroundColor: colors.surfaceSecondary,
      minHeight: 44,
      justifyContent: 'center',
    },
    chipDisabled: { opacity: 0.35 },
    chipText: { fontSize: 14, fontWeight: '600', color: colors.textSecondary },
    button: { minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
    buttonText: { fontSize: 16, fontWeight: '700' },
    done: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
    doneText: { fontSize: 16, fontWeight: '600' },
  })
