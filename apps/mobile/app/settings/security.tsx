import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet, ScrollView, ActivityIndicator,
} from 'react-native'
import { ScreenContainer } from '../../components/layout/ScreenContainer'
import { useAppTheme, MIN_TAP_TARGET } from '../../theme'
import { type DeviceAuthFailure } from '../../lib/auth/biometric'
import { useHousehold } from '../../contexts/HouseholdContext'
import { canManagePin } from '../../lib/pin-guard'
import {
  authorizePinReset, changePin, hasPin, isPinOk, isValidPin, removePin, setPin, verifyPin,
  type VerifyResult,
} from '../../lib/pin'
import { logError } from '../../lib/logger'

type Notice = { tone: 'error' | 'ok'; text: string } | null

function describeFailure(r: Exclude<VerifyResult, { ok: true }>): string {
  if ('locked' in r) {
    const mins = Math.max(1, Math.ceil((r.unlockAtMs - Date.now()) / 60_000))
    return `Too many wrong PINs. Try again in about ${mins} minute${mins === 1 ? '' : 's'}.`
  }
  return `Current PIN is incorrect. ${r.attemptsLeft} ${r.attemptsLeft === 1 ? 'try' : 'tries'} left before a lockout.`
}

function describeDeviceAuth(reason: DeviceAuthFailure): Notice {
  switch (reason) {
    case 'cancelled': return null
    case 'unavailable': return { tone: 'error', text: 'This iPad has no passcode. Set one in Settings to reset the PIN.' }
    case 'lockout': return { tone: 'error', text: 'Device authentication is locked. Unlock the iPad with its passcode first.' }
    default: return { tone: 'error', text: 'Device authentication failed. Please try again.' }
  }
}

/** Set, change or remove the on-device parental PIN. */
export default function SecuritySettingsScreen() {
  const { accent, colors } = useAppTheme()
  const { currentMember, onboardingComplete } = useHousehold()
  // Re-read when a handler runs, so a profile switch in between is honoured.
  const allowed = useRef({ currentMember, onboardingComplete })
  allowed.current = { currentMember, onboardingComplete }
  const mayManage = () => canManagePin(allowed.current.onboardingComplete, allowed.current.currentMember)
  const notAllowed = () =>
    setNotice({ tone: 'error', text: 'Only a parent (admin) profile can set, change or remove the PIN.' })
  const [pinSet, setPinSet] = useState<boolean | null>(null)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice>(null)

  const refresh = useCallback(async () => {
    try {
      setPinSet(await hasPin())
    } catch (err) {
      logError('security-settings', err, { step: 'has-pin' })
      setPinSet(true)
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  const clearFields = () => { setCurrent(''); setNext(''); setConfirm('') }

  const validateNew = (): boolean => {
    if (!isValidPin(next)) {
      setNotice({ tone: 'error', text: 'The new PIN must be 4 to 6 digits.' })
      return false
    }
    if (next !== confirm) {
      setNotice({ tone: 'error', text: 'The new PINs do not match.' })
      return false
    }
    return true
  }

  const run = async (step: string, fn: () => Promise<void>) => {
    setBusy(true)
    setNotice(null)
    try {
      await fn()
    } catch (err) {
      logError('security-settings', err, { step })
      setNotice({ tone: 'error', text: 'Something went wrong. Please try again.' })
    } finally {
      setBusy(false)
      await refresh()
    }
  }

  /** First PIN: admin profiles only (enforced here, not only in the UI). */
  const onSetFirst = () => {
    if (!mayManage()) { notAllowed(); return }
    if (!validateNew()) return
    run('set', async () => {
      await setPin(next)
      clearFields()
      setNotice({ tone: 'ok', text: 'Parental PIN set.' })
    })
  }

  const onChange = () => {
    if (!mayManage()) { notAllowed(); return }
    if (!validateNew()) return
    run('change', async () => {
      const r = await changePin(current, next)
      if (!isPinOk(r)) { setCurrent(''); setNotice({ tone: 'error', text: describeFailure(r) }); return }
      clearFields()
      setNotice({ tone: 'ok', text: 'Parental PIN changed.' })
    })
  }

  const onRemove = () => {
    if (!mayManage()) { notAllowed(); return }
    run('remove', async () => {
      const r = await verifyPin(current)
      if (!isPinOk(r)) { setCurrent(''); setNotice({ tone: 'error', text: describeFailure(r) }); return }
      await removePin()
      clearFields()
      setNotice({
        tone: 'ok',
        text: 'Parental PIN removed. Until a new PIN is set, anyone can switch to a parent profile and use parent-only actions.',
      })
    })
  }

  const onForgot = () => {
    if (!validateNew()) return
    run('reset', async () => {
      const grant = await authorizePinReset('Reset your parental PIN')
      if (!grant.ok) { setNotice(describeDeviceAuth(grant.reason)); return }
      await grant.setNewPin(next)
      clearFields()
      setNotice({ tone: 'ok', text: 'Parental PIN reset. Parent profiles will see a notice about this reset.' })
    })
  }

  const inputStyle = [styles.input, { borderColor: colors.borderInput, backgroundColor: colors.surface, color: colors.textPrimary }]
  const pinInput = (label: string, value: string, onChange: (v: string) => void) => (
    <View style={styles.field}>
      <Text style={[styles.label, { color: colors.textSecondary }]}>{label}</Text>
      <TextInput
        style={inputStyle}
        value={value}
        onChangeText={(v) => onChange(v.replace(/\D/g, '').slice(0, 6))}
        keyboardType="number-pad"
        secureTextEntry
        maxLength={6}
        textContentType="oneTimeCode"
        autoComplete="off"
        editable={!busy}
        accessibilityLabel={label}
      />
    </View>
  )

  const button = (label: string, onPress: () => void, kind: 'primary' | 'danger' | 'link' = 'primary') => (
    <TouchableOpacity
      style={[
        styles.button,
        kind === 'primary' && { backgroundColor: accent },
        kind === 'danger' && { backgroundColor: colors.dangerLight },
        busy && styles.disabled,
      ]}
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Text
        style={[
          styles.buttonText,
          { color: kind === 'primary' ? colors.textOnAccent : kind === 'danger' ? colors.danger : accent },
        ]}
      >
        {label}
      </Text>
    </TouchableOpacity>
  )

  return (
    <ScreenContainer variant="form">
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={[styles.heading, { color: colors.textPrimary }]} accessibilityRole="header">Parental PIN</Text>
        <Text style={[styles.body, { color: colors.textSecondary }]}>
          The PIN protects parent-only actions on this iPad. It is stored only on this device, in the iOS
          Keychain, and is not included in backups: after restoring to a new iPad, set it again.
        </Text>
        <View style={[styles.warning, { backgroundColor: colors.warningLight, borderColor: colors.warning }]}>
          <Text style={[styles.warningTitle, { color: colors.textPrimary }]}>Keep the iPad passcode private</Text>
          <Text style={[styles.body, { color: colors.textSecondary }]}>
            Anyone who knows the iPad passcode, or whose fingerprint is enrolled in Touch ID, can reset this PIN
            with "Forgot PIN". Parent profiles are told when that happens. Do not share the passcode with
            children, and only enrol parents' fingerprints.
          </Text>
          <Text style={[styles.body, { color: colors.textSecondary }]}>
            After 5 wrong PINs, entry is locked for a minute, then longer. To stop the lock being worked around
            with the clock, you can also lock Date & Time in Settings &gt; Screen Time &gt; Content &amp; Privacy
            Restrictions.
          </Text>
        </View>

        {pinSet == null ? (
          <ActivityIndicator style={styles.spinner} color={accent} />
        ) : (
          <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            {pinSet && pinInput('Current PIN', current, setCurrent)}
            {pinInput(pinSet ? 'New PIN (4-6 digits)' : 'PIN (4-6 digits)', next, setNext)}
            {pinInput(pinSet ? 'Confirm new PIN' : 'Confirm PIN', confirm, setConfirm)}

            {notice ? (
              <Text
                style={[styles.notice, { color: notice.tone === 'error' ? colors.danger : colors.success }]}
                accessibilityLiveRegion="polite"
              >
                {notice.text}
              </Text>
            ) : null}

            {busy && <ActivityIndicator style={styles.spinner} color={accent} />}

            <View style={styles.actions}>
              {pinSet ? (
                <>
                  {button('Change PIN', onChange)}
                  {button('Remove PIN', onRemove, 'danger')}
                </>
              ) : (
                button('Set PIN', onSetFirst)
              )}
            </View>

            {pinSet && (
              <>
                <Text style={[styles.hint, { color: colors.textTertiary }]}>
                  Forgot the current PIN? Enter a new PIN above, then confirm with Touch ID or the iPad passcode.
                </Text>
                {button('Reset with Touch ID or passcode', onForgot, 'link')}
              </>
            )}
          </View>
        )}
      </ScrollView>
    </ScreenContainer>
  )
}

const styles = StyleSheet.create({
  content: { paddingVertical: 24, gap: 12 },
  heading: { fontSize: 22, fontWeight: '700' },
  body: { fontSize: 14, lineHeight: 20 },
  spinner: { marginVertical: 12 },
  card: { borderRadius: 12, borderWidth: 1, padding: 16, gap: 12 },
  field: { gap: 4 },
  label: { fontSize: 13, fontWeight: '600' },
  input: { borderWidth: 1, borderRadius: 8, padding: 12, fontSize: 20, letterSpacing: 6, minHeight: MIN_TAP_TARGET },
  notice: { fontSize: 14 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  button: { borderRadius: 8, paddingVertical: 12, paddingHorizontal: 16, minHeight: MIN_TAP_TARGET, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontSize: 16, fontWeight: '600' },
  disabled: { opacity: 0.5 },
  hint: { fontSize: 13 },
  warning: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 6 },
  warningTitle: { fontSize: 15, fontWeight: '700' },
})
