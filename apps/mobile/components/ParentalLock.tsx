import { usePresented } from '../hooks/usePresented'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  View, Text, TouchableOpacity, Modal, StyleSheet, ActivityIndicator, ScrollView,
} from 'react-native'
import { type DeviceAuthFailure } from '../lib/auth/biometric'
import { createAfterDismiss } from '../lib/after-dismiss'
import {
  authorizePinReset, getLockout, getPinResetNotice, hasPinOrUnknown, isValidPin, PinRecordUnreadableError,
  isPinOk, SecureStoreNotReadyError, verifyPin, type PinResetGrant,
} from '../lib/pin'
import { decideActionGate } from '../lib/pin-guard'
import { appendPinDigit, canSubmitPin, deletePinDigit, pinDotCount, pinDotsLabel } from '../lib/pin-entry'
import { logError } from '../lib/logger'
import { useAppTheme, MIN_TAP_TARGET } from '../theme'
import { useTimeFormat } from '../hooks/useTimeFormat'

interface ParentalLockProps {
  visible: boolean
  /** Modal title — defaults to "Security PIN" */
  title?: string
  /**
   * Called once the PIN is verified (or immediately when no PIN is set), and
   * only AFTER the lock's own modal has been dismissed, so the caller may open
   * another modal right away.
   */
  onUnlock: () => void
  /** Called after the lock's modal has been dismissed. */
  onCancel: () => void
  /** Optional: called on every key press (PinPromptHost restarts its idle timeout). */
  onActivity?: () => void
}

type Mode =
  | { kind: 'checking' }
  | { kind: 'enter' }
  /** "Forgot PIN": device auth passed; choosing a new PIN (first entry, then confirmation). */
  | { kind: 'new'; step: 'first' | 'confirm'; first?: string; grant: PinResetGrant }

function deviceAuthMessage(reason: DeviceAuthFailure): string | null {
  switch (reason) {
    case 'cancelled': return null
    case 'unavailable': return 'This iPad has no passcode, so the PIN cannot be reset.'
    case 'lockout': return 'Device authentication is locked.'
    default: return 'Device authentication failed. Try again.'
  }
}

function formatWait(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  const m = Math.floor(s / 60)
  return m > 0 ? `${m}:${String(s % 60).padStart(2, '0')}` : `${s}s`
}

/**
 * PIN entry modal for admin-only actions. The PIN lives on this device only
 * (lib/pin.ts). One rule (lib/pin-guard.ts): with no PIN set the lock opens
 * without showing anything; with a PIN set it must be entered.
 */
export function ParentalLock({ visible, title: modalTitle = 'Security PIN', onUnlock, onCancel, onActivity }: ParentalLockProps) {
  const { accent, colors } = useAppTheme()
  const { formatDateTime } = useTimeFormat()
  const [mode, setMode] = useState<Mode>({ kind: 'checking' })
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [unlockAt, setUnlockAt] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [closing, setClosing] = useState(false)
  // Permanent "last reset" line, shown after a wrong PIN (not dismissible).
  const [lastResetAt, setLastResetAt] = useState<number | null>(null)
  const settledRef = useRef(false)
  const shownRef = useRef(false)
  const [afterDismiss] = useState(() => createAfterDismiss())
  useEffect(() => () => afterDismiss.cancel(), [afterDismiss])

  const modalVisible = visible && !closing && (mode.kind === 'enter' || mode.kind === 'new')
  const presentedVisible = usePresented(modalVisible)
  useEffect(() => {
    if (modalVisible) shownRef.current = true
  }, [modalVisible])

  /** Settle once: hide our modal first when it is up, then call back after it is gone. */
  const settle = useCallback((fn: () => void) => {
    if (settledRef.current) return
    settledRef.current = true
    setPin('')
    if (!shownRef.current) {
      fn()
      return
    }
    setClosing(true)
    afterDismiss.arm(() => {
      shownRef.current = false
      fn()
    })
  }, [afterDismiss])

  // Decide what to show each time the lock opens.
  useEffect(() => {
    if (!visible) return
    let cancelled = false
    settledRef.current = false
    setClosing(false)
    setPin('')
    setMessage(null)
    setUnlockAt(null)
    setLastResetAt(null)
    setMode({ kind: 'checking' })
    ;(async () => {
      try {
        if (decideActionGate(await hasPinOrUnknown()) === 'open') {
          if (!cancelled) settle(onUnlock)
          return
        }
        const lock = await getLockout().catch(() => null)
        if (cancelled) return
        if (lock) {
          setUnlockAt(lock.unlockAtMs)
          setNow(Date.now())
        }
        setMode({ kind: 'enter' })
      } catch (err) {
        logError('parental-lock', err, { step: 'open' })
        if (!cancelled) {
          setMode({ kind: 'enter' })
          setMessage('Could not read the PIN. Use "Forgot PIN?" to set a new one.')
        }
      }
    })()
    return () => { cancelled = true }
    // Deliberately keyed on `visible` only: onUnlock is a fresh closure on every
    // parent render, and reacting to it would re-run the check.
  }, [visible])

  // Lockout countdown.
  useEffect(() => {
    if (unlockAt == null) return
    const id = setInterval(() => {
      const t = Date.now()
      setNow(t)
      if (t >= unlockAt) {
        setUnlockAt(null)
        setMessage(null)
      }
    }, 1000)
    return () => clearInterval(id)
  }, [unlockAt])

  const cancel = () => settle(onCancel)

  const submitEntered = async (value: string) => {
    if (!isValidPin(value)) {
      setMessage('Enter your 4-6 digit PIN')
      return
    }
    setBusy(true)
    try {
      const r = await verifyPin(value)
      setPin('')
      if ('locked' in r) {
        setUnlockAt(r.unlockAtMs)
        setNow(Date.now())
        setMessage(null)
      } else if (r.ok) {
        setMessage(null)
        settle(onUnlock)
      } else {
        setMessage(`Incorrect PIN. ${r.attemptsLeft} ${r.attemptsLeft === 1 ? 'try' : 'tries'} left.`)
      }
      if (!isPinOk(r)) {
        const notice = await getPinResetNotice().catch(() => null)
        setLastResetAt(notice?.resetAtMs ?? null)
      }
    } catch (err) {
      setPin('')
      if (err instanceof SecureStoreNotReadyError) {
        setMessage('Secure storage is not ready. Try again.')
        return
      }
      if (!(err instanceof PinRecordUnreadableError)) logError('parental-lock', err, { step: 'verify' })
      setMessage('Could not check the PIN. Use "Forgot PIN?" to set a new one.')
    } finally {
      setBusy(false)
    }
  }

  /** "Forgot PIN?": device authentication (Touch ID / passcode), then choose a new PIN. */
  const startReset = async () => {
    onActivity?.()
    setBusy(true)
    setMessage(null)
    try {
      const grant = await authorizePinReset('Reset your Security PIN')
      if (!grant.ok) {
        setMessage(deviceAuthMessage(grant.reason))
        return
      }
      setPin('')
      setUnlockAt(null)
      setMode({ kind: 'new', step: 'first', grant })
    } finally {
      setBusy(false)
    }
  }

  const submitNew = async (value: string) => {
    if (mode.kind !== 'new') return
    if (!isValidPin(value)) {
      setMessage('Choose a PIN of 4 to 6 digits')
      return
    }
    if (mode.step === 'first') {
      setPin('')
      setMessage(null)
      setMode({ ...mode, step: 'confirm', first: value })
      return
    }
    if (value !== mode.first) {
      setPin('')
      setMessage('The PINs did not match. Start again.')
      setMode({ ...mode, step: 'first', first: undefined })
      return
    }
    setBusy(true)
    try {
      await mode.grant.setNewPin(value)
      setMessage(null)
      settle(onUnlock)
    } catch (err) {
      if (!(err instanceof SecureStoreNotReadyError)) logError('parental-lock', err, { step: 'reset' })
      setPin('')
      setMessage(
        err instanceof SecureStoreNotReadyError
          ? 'Secure storage is not ready. Try again.'
          : 'Could not save the PIN. Please try again.'
      )
      setMode({ kind: 'enter' })
    } finally {
      setBusy(false)
    }
  }

  const locked = unlockAt != null && now < unlockAt
  const onSubmit = () => {
    onActivity?.()
    return mode.kind === 'new' ? submitNew(pin) : submitEntered(pin)
  }

  const press = (d: string) => {
    onActivity?.()
    if (busy || locked) return
    setPin((p) => appendPinDigit(p, d))
  }
  const backspace = () => {
    onActivity?.()
    if (!busy) setPin(deletePinDigit)
  }

  const subtitle =
    mode.kind === 'new'
      ? (mode.step === 'first' ? 'Choose a new PIN' : 'Enter it again')
      : null

  return (
    <Modal
      visible={presentedVisible}
      transparent
      animationType="fade"
      supportedOrientations={['portrait', 'landscape']}
      onRequestClose={cancel}
      onDismiss={() => {
        shownRef.current = false
        afterDismiss.dismissed()
      }}
    >
      <View style={[styles.overlay, { backgroundColor: colors.overlay }]}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <View style={[styles.modal, { backgroundColor: colors.surface }]}>
            <Text style={[styles.title, { color: colors.textPrimary }]} accessibilityRole="header">{modalTitle}</Text>
            {subtitle ? <Text style={[styles.subtitle, { color: colors.textSecondary }]}>{subtitle}</Text> : <View style={styles.titleGap} />}

            <View
              style={styles.dots}
              accessible
              accessibilityLabel={pinDotsLabel(pin.length)}
            >
              {Array.from({ length: pinDotCount(pin.length) }, (_, i) => (
                <View
                  key={i}
                  style={[
                    styles.dot,
                    { borderColor: colors.borderInput },
                    i < pin.length && { backgroundColor: accent, borderColor: accent },
                  ]}
                />
              ))}
            </View>

            {locked ? (
              <Text style={[styles.message, { color: colors.dangerText }]} accessibilityLiveRegion="polite">
                Too many wrong PINs. Try again in {formatWait((unlockAt ?? 0) - now)}.
              </Text>
            ) : message ? (
              <Text style={[styles.message, { color: colors.dangerText }]} accessibilityLiveRegion="polite">{message}</Text>
            ) : (
              <View style={styles.messageSpacer} />
            )}

            {lastResetAt != null && mode.kind === 'enter' ? (
              <Text style={[styles.resetLine, { color: colors.textSecondary }]}>
                PIN last reset on {formatDateTime(new Date(lastResetAt))}
              </Text>
            ) : null}

            <View style={styles.keypad}>
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'].map((k, i) =>
                k === '' ? (
                  <View key={i} style={styles.key} />
                ) : (
                  <TouchableOpacity
                    key={i}
                    style={[styles.key, { backgroundColor: colors.surfaceSecondary }, (busy || locked) && styles.disabled]}
                    onPress={() => (k === 'del' ? backspace() : press(k))}
                    disabled={busy || (locked && k !== 'del')}
                    accessibilityRole="button"
                    accessibilityLabel={k === 'del' ? 'Delete digit' : k}
                  >
                    <Text style={[styles.keyText, { color: colors.textPrimary }]}>{k === 'del' ? '⌫' : k}</Text>
                  </TouchableOpacity>
                ),
              )}
            </View>

            <View style={styles.buttonRow}>
              <TouchableOpacity
                style={[styles.button, { backgroundColor: colors.surfaceSecondary }]}
                onPress={cancel}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel="Cancel"
              >
                <Text style={[styles.buttonText, { color: colors.textSecondary }]}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.button, { backgroundColor: accent }, (busy || locked || !canSubmitPin(pin)) && styles.disabled]}
                onPress={onSubmit}
                disabled={busy || locked || !canSubmitPin(pin)}
                accessibilityRole="button"
                accessibilityLabel={mode.kind === 'new' ? (mode.step === 'first' ? 'Next' : 'Save PIN') : 'Unlock'}
              >
                {busy ? (
                  <ActivityIndicator color={colors.textOnAccent} />
                ) : (
                  <Text style={[styles.buttonText, { color: colors.textOnAccent }]}>
                    {mode.kind === 'new' ? (mode.step === 'first' ? 'Next' : 'Save') : 'Unlock'}
                  </Text>
                )}
              </TouchableOpacity>
            </View>

            {mode.kind === 'enter' && (
              <TouchableOpacity
                style={styles.linkButton}
                onPress={startReset}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel="Forgot PIN?"
              >
                <Text style={[styles.linkText, { color: accent }]}>Forgot PIN?</Text>
              </TouchableOpacity>
            )}
          </View>
        </ScrollView>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  overlay: { flex: 1 },
  scroll: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  modal: { borderRadius: 16, padding: 24, width: '100%', maxWidth: 360, alignItems: 'center' },
  title: { fontSize: 20, fontWeight: 'bold', marginBottom: 4 },
  subtitle: { fontSize: 14, marginBottom: 16, textAlign: 'center' },
  titleGap: { height: 12 },
  dots: { flexDirection: 'row', gap: 12, marginBottom: 8 },
  dot: { width: 14, height: 14, borderRadius: 7, borderWidth: 2 },
  message: { fontSize: 13, textAlign: 'center', marginVertical: 8, minHeight: 18 },
  messageSpacer: { height: 34 },
  resetLine: { fontSize: 12, textAlign: 'center', marginBottom: 8 },
  keypad: { flexDirection: 'row', flexWrap: 'wrap', width: 3 * 72 + 2 * 12, gap: 12, justifyContent: 'center' },
  key: { width: 72, height: 56, minHeight: MIN_TAP_TARGET, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  keyText: { fontSize: 24, fontWeight: '500' },
  disabled: { opacity: 0.5 },
  buttonRow: { flexDirection: 'row', marginTop: 20, gap: 12 },
  button: { borderRadius: 8, padding: 12, minHeight: MIN_TAP_TARGET, minWidth: 100, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontSize: 16, fontWeight: '600' },
  linkButton: { marginTop: 12, minHeight: MIN_TAP_TARGET, justifyContent: 'center', paddingHorizontal: 8 },
  linkText: { fontSize: 14, fontWeight: '600' },
})
