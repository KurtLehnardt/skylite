import React, { useCallback, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { useFocusEffect, useRouter } from 'expo-router'
import { useHousehold } from '../contexts/HouseholdContext'
import { acknowledgePinReset, getPinResetNotice, hasPinOrUnknown } from '../lib/pin'
import { isAdminMember, pinBanners } from '../lib/pin-guard'
import { logError } from '../lib/logger'
import { useAppTheme, MIN_TAP_TARGET } from '../theme'
import { useTimeFormat } from '../hooks/useTimeFormat'

// "No PIN" suggestion dismissed for this app session (all screens).
let noPinDismissedThisSession = false

interface PinNoticeBannerProps {
  /** Also suggest setting a PIN when none exists and the household has a child (More tab). */
  suggestPin?: boolean
}

/**
 * PIN banners (rules in lib/pin-guard.ts pinBanners):
 * - an unacknowledged "Forgot PIN" reset, shown to admins until one acknowledges it;
 * - optionally, "Set a security PIN" when the household has a child.
 */
export function PinNoticeBanner({ suggestPin = false }: PinNoticeBannerProps) {
  const router = useRouter()
  const { colors, accent } = useAppTheme()
  const { formatDateTime } = useTimeFormat()
  const { currentMember, members } = useHousehold()
  const [resetAtMs, setResetAtMs] = useState<number | null>(null)
  const [pinSet, setPinSet] = useState(true)
  const [noPinDismissed, setNoPinDismissed] = useState(noPinDismissedThisSession)

  const load = useCallback(() => {
    let active = true
    ;(async () => {
      const [notice, set] = await Promise.all([getPinResetNotice().catch(() => null), hasPinOrUnknown()])
      if (!active) return
      // The banner is for unacknowledged resets; the reset time itself stays
      // visible on the PIN prompt and the Security screen.
      setResetAtMs(notice && !notice.acknowledged ? notice.resetAtMs : null)
      setPinSet(set)
    })()
    return () => {
      active = false
    }
  }, [])
  useFocusEffect(load)

  const isAdmin = isAdminMember(currentMember)
  const show = pinBanners({
    isAdmin,
    pinSet,
    hasChild: members.some((m) => m.role === 'child'),
    resetAtMs,
    noPinDismissed,
  })

  const acknowledge = async () => {
    // Re-checked here, not only by hiding the banner.
    if (!isAdminMember(currentMember)) return
    try {
      await acknowledgePinReset()
      setResetAtMs(null)
    } catch (err) {
      logError('pin-banner', err)
    }
  }

  return (
    <>
      {show.resetNotice && resetAtMs != null ? (
        <View
          style={[styles.banner, { backgroundColor: colors.warningLight, borderColor: colors.warning }]}
          accessibilityRole="alert"
        >
          <Text style={[styles.title, { color: colors.textPrimary }]}>
            Security PIN reset on {formatDateTime(new Date(resetAtMs))}
          </Text>
          <View style={styles.actions}>
            <TouchableOpacity
              style={styles.action}
              onPress={() => router.push('/settings/security' as never)}
              accessibilityRole="button"
              accessibilityLabel="Review Security PIN"
            >
              <Text style={[styles.actionText, { color: accent }]}>Review PIN</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.action}
              onPress={acknowledge}
              accessibilityRole="button"
              accessibilityLabel="Acknowledge the PIN reset"
            >
              <Text style={[styles.actionText, { color: accent }]}>It was me</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}

      {suggestPin && show.noPin ? (
        <View style={[styles.banner, { backgroundColor: colors.primaryLight, borderColor: colors.border }]}>
          <Text style={[styles.title, { color: colors.textPrimary }]}>Set a security PIN</Text>
          <View style={styles.actions}>
            <TouchableOpacity
              style={styles.action}
              onPress={() => router.push('/settings/security' as never)}
              accessibilityRole="button"
              accessibilityLabel="Set a security PIN"
            >
              <Text style={[styles.actionText, { color: accent }]}>Set</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.action}
              onPress={() => {
                noPinDismissedThisSession = true
                setNoPinDismissed(true)
              }}
              accessibilityRole="button"
              accessibilityLabel="Dismiss"
            >
              <Text style={[styles.actionText, { color: colors.textSecondary }]}>Not now</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}
    </>
  )
}

const styles = StyleSheet.create({
  banner: { borderWidth: 1, borderRadius: 12, padding: 12, marginBottom: 12, gap: 4 },
  title: { fontSize: 15, fontWeight: '700' },
  actions: { flexDirection: 'row', gap: 16, marginTop: 4 },
  action: { minHeight: MIN_TAP_TARGET, justifyContent: 'center' },
  actionText: { fontSize: 15, fontWeight: '600' },
})
