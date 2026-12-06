import * as LocalAuth from 'expo-local-authentication'
import * as SecureStore from 'expo-secure-store'

const BIOMETRIC_ENABLED_KEY = 'skylite_biometric_enabled'

/**
 * Check if biometric authentication is available on this device.
 */
export async function isBiometricAvailable(): Promise<boolean> {
  try {
    const hasHardware = await LocalAuth.hasHardwareAsync()
    const isEnrolled = await LocalAuth.isEnrolledAsync()
    return hasHardware && isEnrolled
  } catch {
    return false
  }
}

/**
 * Check if user has enabled biometric unlock.
 */
export async function isBiometricEnabled(): Promise<boolean> {
  const value = await SecureStore.getItemAsync(BIOMETRIC_ENABLED_KEY)
  return value === 'true'
}

/**
 * Enable or disable biometric unlock.
 */
export async function setBiometricEnabled(enabled: boolean): Promise<void> {
  await SecureStore.setItemAsync(BIOMETRIC_ENABLED_KEY, enabled ? 'true' : 'false')
}

/**
 * Prompt for biometric authentication.
 * Returns true if authenticated, false if cancelled or failed.
 */
export async function authenticateWithBiometric(): Promise<boolean> {
  return (await authenticateWithDevice('Unlock OpenSlate')).ok
}

/**
 * Why device authentication did not succeed:
 * - cancelled: the user (or the system, e.g. app backgrounded) dismissed the prompt;
 * - unavailable: the device has no passcode set, or the API is unavailable;
 * - lockout: too many failed biometric attempts (iOS then asks for the passcode;
 *   reaching this means that also did not happen);
 * - failed: anything else.
 */
export type DeviceAuthFailure = 'cancelled' | 'unavailable' | 'lockout' | 'failed'
export type DeviceAuthResult = { ok: true } | { ok: false; reason: DeviceAuthFailure }

/**
 * Whether the device owner can authenticate at all (a passcode is set; Touch
 * ID / Face ID need one too):
 * - 'available': a passcode (and maybe biometrics) is set;
 * - 'unavailable': the API answered explicitly that no passcode is set;
 * - 'unknown': the check failed. Never read this as "no passcode": callers
 *   that would skip device authentication must fail closed and ask to retry.
 */
export type DeviceAuthAvailability = 'available' | 'unavailable' | 'unknown'

export async function getDeviceAuthAvailability(): Promise<DeviceAuthAvailability> {
  try {
    const level = await LocalAuth.getEnrolledLevelAsync()
    return level === LocalAuth.SecurityLevel.NONE ? 'unavailable' : 'available'
  } catch {
    return 'unknown'
  }
}

/**
 * Authenticate the device owner: Touch ID / Face ID when enrolled, with the
 * device passcode allowed as a fallback (disableDeviceFallback: false). Never
 * throws. On iOS, Face ID needs NSFaceIDUsageDescription in Info.plist (set in
 * app.config.ts); Touch ID and the passcode do not.
 */
export async function authenticateWithDevice(promptMessage: string): Promise<DeviceAuthResult> {
  try {
    const result = await LocalAuth.authenticateAsync({
      promptMessage,
      cancelLabel: 'Cancel',
      disableDeviceFallback: false,
    })
    if (result.success) return { ok: true }
    switch (result.error) {
      case 'user_cancel':
      case 'system_cancel':
      case 'app_cancel':
      case 'user_fallback':
        return { ok: false, reason: 'cancelled' }
      case 'passcode_not_set':
      case 'not_available':
      case 'not_enrolled':
        return { ok: false, reason: 'unavailable' }
      case 'lockout':
        return { ok: false, reason: 'lockout' }
      default:
        return { ok: false, reason: 'failed' }
    }
  } catch {
    return { ok: false, reason: 'failed' }
  }
}
