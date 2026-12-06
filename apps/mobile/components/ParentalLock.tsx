import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  View, Text, TouchableOpacity, Modal, StyleSheet, ActivityIndicator, ScrollView,
} from 'react-native'
import { type DeviceAuthFailure } from '../lib/auth/biometric'
import { createAfterDismiss } from '../lib/after-dismiss'
import {
  authorizePinReset, getLockout, hasPinOrUnknown, isValidPin, PinRecordUnreadableError,
  SecureStoreNotReadyError, verifyPin, type PinResetGrant,
} from '../lib/pin'
import { decideActionGate } from '../lib/pin-guard'
import { logError } from '../lib/logger'
import { useAppTheme, MIN_TAP_TARGET } from '../theme'

interface ParentalLockProps {
  visible: boolean
  /** Modal title — defaults to "Parental Lock" */
  title?: string
  /**
   * Called once the PIN is verified (or immediately when no PIN is set), and
   * only AFTER the lock's own modal has been dismissed, so the caller may open
   * another modal right away.
   */
  onUnlock: () => void
  /** Called after the lock's modal has been dismissed. */
  onCancel: () => void
}

type Mode =
  | { kind: 'checking' }
  | { kind: 'enter' }
  /** "Forgot PIN": device auth passed; choosing a new PIN (first entry, then confirmation). */
  | { kind: 'new'; step: 'first' | 'confirm'; first?: string; grant: PinResetGrant }

const MAX_LEN = 6

function deviceAuthMessage(reason: DeviceAuthFailure): string | null {
  switch (reason) {
    case 'cancelled': return null
    case 'unavailable': return 'This iPad has no passcode, so the PIN cannot be reset here. Set a device passcode in Settings first.'
    case 'lockout': return 'Device authentication is locked. Unlock the iPad with its passcode, then try again.'
    default: return 'Device authentication failed. Please try again.'
  }
}

function formatWait(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  const m = Math.floor(s / 60)
  return m > 0 ? `${m}:${String(s % 60).padStart(2, '0')}` : `${s}s`
}

/**
 * PIN entry modal for parent-only actions. The PIN lives on this device only
 * (lib/pin.ts). One rule (lib/pin-guard.ts): with no PIN set the lock opens
 * without showing anything; with a PIN set it must be entered.
 */
export function ParentalLock({ visible, title: modalTitle = 'Parental Lock', onUnlock, onCancel }: ParentalLockProps) {
  const { accent, colors } = useAppTheme()
  const [mode, setMode] = useState<Mode>({ kind: 'checking' })
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [unlockAt, setUnlockAt] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [closing, setClosing] = useState(false)
  const settledRef = useRef(false)
  const shownRef = useRef(false)
  const [afterDismiss] = useState(() => createAfterDismiss())
  useEffect(() => () => afterDismiss.cancel(), [afterDismiss])

  const modalVisible = visible && !closing && (mode.kind === 'enter' || mode.kind === 'new')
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
        setMessage(`Incorrect PIN. ${r.attemptsLeft} ${r.attemptsLeft === 1 ? 'try' : 'tries'} left before a lockout.`)
      }
    } catch (err) {
      setPin('')
      if (err instanceof SecureStoreNotReadyError) {
        setMessage('Secure storage is not ready. Unlock the iPad and try again, or use "Forgot PIN?".')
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
    setBusy(true)
    setMessage(null)
    try {
      const grant = await authorizePinReset('Reset your parental PIN')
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
          ? 'Secure storage is not ready. Unlock the iPad and try again.'
          : 'Could not save the PIN. Please try again.'
      )
      setMode({ kind: 'enter' })
    } finally {
      setBusy(false)
    }
  }

  const locked = unlockAt != null && now < unlockAt
  const onSubmit = () => (mode.kind === 'new' ? submitNew(pin) : submitEntered(pin))

  const press = (d: string) => {
    if (busy || locked) return
    setPin((p) => (p.length >= MAX_LEN ? p : p + d))
  }
  const backspace = () => !busy && setPin((p) => p.slice(0, -1))

  const subtitle =
    mode.kind === 'new'
      ? (mode.step === 'first' ? 'Choose a new 4-6 digit PIN' : 'Enter the new PIN again')
      : 'Enter PIN to continue'

  return (
    <Modal
      visible={modalVisible}
      transparent
      animationType="fade"
      supportedOrientations={['portrait', 'landscape']}
      onRequestClose={cancel}
      onDismiss={() => {
        shownRef.current = false
        afterDismiss.dismissed()
      }}
    >
      <View style={styles.overlay}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <View style={[styles.modal, { backgroundColor: colors.surface }]}>
            <Text style={[styles.title, { color: colors.textPrimary }]} accessibilityRole="header">{modalTitle}</Text>
            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>{subtitle}</Text>

            <View
              style={styles.dots}
              accessible
              accessibilityLabel={`${pin.length} of up to ${MAX_LEN} digits entered`}
            >
              {Array.from({ length: MAX_LEN }, (_, i) => (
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
              <Text style={[styles.message, { color: colors.danger }]} accessibilityLiveRegion="polite">
                Too many wrong PINs. Try again in {formatWait((unlockAt ?? 0) - now)}.
              </Text>
            ) : message ? (
              <Text style={[styles.message, { color: colors.danger }]} accessibilityLiveRegion="polite">{message}</Text>
            ) : (
              <View style={styles.messageSpacer} />
            )}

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
                style={[styles.button, { backgroundColor: accent }, (busy || locked || pin.length < 4) && styles.disabled]}
                onPress={onSubmit}
                disabled={busy || locked || pin.length < 4}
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
                accessibilityLabel="Forgot PIN? Reset it with Touch ID or the device passcode"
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
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)' },
  scroll: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  modal: { borderRadius: 16, padding: 24, width: '100%', maxWidth: 360, alignItems: 'center' },
  title: { fontSize: 20, fontWeight: 'bold', marginBottom: 4 },
  subtitle: { fontSize: 14, marginBottom: 16, textAlign: 'center' },
  dots: { flexDirection: 'row', gap: 12, marginBottom: 8 },
  dot: { width: 14, height: 14, borderRadius: 7, borderWidth: 2 },
  message: { fontSize: 13, textAlign: 'center', marginVertical: 8, minHeight: 18 },
  messageSpacer: { height: 34 },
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
