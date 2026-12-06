/**
 * On-device parental PIN.
 *
 * Storage: only expo-secure-store (the iOS Keychain), under SECURE_KEYS from
 * lib/db/kv.ts plus PIN_RESET_AT_KEY below. Never SQLite, never logged. Items
 * are written with WHEN_UNLOCKED_THIS_DEVICE_ONLY, so they never leave this
 * device in a backup: restoring to a new iPad yields a household with no PIN.
 *
 * Gate rule (lib/pin-guard.ts): with no PIN set nothing is gated; with a PIN
 * set, admin actions and switching to an admin need it.
 *
 * Record format (SECURE_KEYS.pinHash), versioned so the KDF can be raised later:
 *
 *   pbkdf2-sha256$<iterations>$<salt hex>$<derived key hex>
 *
 * The salt lives inside the record rather than in SECURE_KEYS.pinSalt so a PIN
 * change is a single Keychain write: two separate writes could crash in between
 * and leave a hash paired with the wrong salt. pinSalt is only deleted (by
 * removePin and clearSecureKeys) so nothing stale lingers there.
 *
 * KDF cost -- PIN_KDF_ITERATIONS (raise it here after timing on a real iPad;
 * stored records are re-hashed at the new count on the next correct PIN):
 * PBKDF2-HMAC-SHA256 from @noble/hashes (pure JS; Hermes on iOS has no JIT).
 * Measured with the Hermes VM shipped in react-native 0.81
 * (sdks/hermesc/osx-bin/hermes, bytecode built with -O) on an Apple M1 Max:
 * about 100 microseconds per iteration (1,000 -> ~105 ms, 10,000 -> ~1.1 s),
 * roughly 80x slower than V8 with its JIT on the same machine (~1.25 us).
 * An iPad 6 (A10 Fusion) is roughly 2.3x slower single-core than an M1 Max,
 * so about 235 us per iteration there. 1,200 iterations gives about 280 ms per
 * derivation on that iPad: under the 400 ms budget with ~30% headroom for
 * thermal throttling. These are estimates; nothing was timed on a real iPad.
 *
 * OWASP's Password Storage Cheat Sheet asks for 600,000 PBKDF2-HMAC-SHA256
 * iterations. That would take over two minutes here, and it would not make a
 * 4-6 digit PIN (at most 10^6 candidates) safe against an offline attacker in
 * any case: whoever can read the Keychain item can try every PIN on a GPU in
 * well under a minute at 600k iterations. The real protections are (1) the
 * Keychain itself (hardware-backed, this-device-only, readable only while
 * unlocked) and (2) the online lockout below. The KDF only stops the stored
 * value from being the PIN or a trivially reversible digest of it.
 *
 * Lockout: every 5th consecutive wrong PIN locks entry for 60 s, doubling with
 * each further lockout (120 s, 240 s, ...) up to 15 min. A correct PIN resets
 * everything.
 *
 * Lockout clock: the lock is stored as REMAINING time, not as a wall-clock
 * deadline, and counts down only on the in-process monotonic clock
 * (performance.now) while the app runs. Changing the device clock therefore
 * has no effect, and the countdown pauses while the app is closed: killing the
 * app or moving the clock forward and relaunching never ends a lockout early.
 * Progress is saved by checkpointLockout() (called when the app goes to the
 * background) and on each attempt; progress since the last save is lost if the
 * app is killed, which only makes the lock longer. Residual risk: none from the
 * clock; a determined child can still wait out each lockout. Parents can also
 * lock Date & Time with Screen Time (the Security screen says so).
 *
 * Crash safety: the failure count is incremented BEFORE the PIN is checked
 * (killing the app mid-check cannot buy a free try). SECURE_KEYS.pinLockedUntil
 * holds "<failure count>:<remaining ms>" for the lock that belongs to that
 * count. A count that is a multiple of 5 with no matching lock record (the app
 * died between the two writes, or the record was removed) is treated as locked
 * for the full duration from now.
 *
 * Secure-storage readiness: lib/db/client.ts resolves even when the
 * fresh-install Keychain reset failed (e.g. the device was locked), so a stale
 * PIN from an earlier install may still be present. Every PIN write (set,
 * change, remove, lockout counters, reset) first calls assertSecureReady() from
 * lib/db/kv.ts and rejects with SecureStoreNotReadyError when it throws; a PIN
 * written before the reset completes would be deleted by that later reset.
 * The device-auth reset is the explicit recovery: after authentication it
 * clears SECURE_KEYS and retries the readiness check before writing.
 *
 * Device-auth reset ("Forgot PIN") is open to anyone who can pass Touch ID /
 * Face ID or knows the iPad passcode. No new secret exists to prevent that, so
 * every reset is recorded (PIN_RESET_AT_KEY) and admins see a banner until one
 * acknowledges it; the UI tells parents to keep the passcode from children.
 */
import 'react-native-get-random-values'
import { pbkdf2Async } from '@noble/hashes/pbkdf2'
import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils'
import * as SecureStore from 'expo-secure-store'
// biometric.ts is loaded on demand: expo-local-authentication pulls in
// react-native, and lib/household (which reads hasPin) must stay importable
// from plain Node tests.
import type { DeviceAuthResult } from './auth/biometric'
import { assertSecureReady, clearSecureKeys, SECURE_KEYS } from './db/kv'

/** PBKDF2 iterations for new records. Raise after on-device timing; see the header. */
export const PIN_KDF_ITERATIONS = 1200
/** Stored records outside this range are treated as corrupt. */
export const PIN_KDF_MIN_ITERATIONS = 1_000
export const PIN_KDF_MAX_ITERATIONS = 10_000_000
export const PIN_KDF_ALGORITHM = 'pbkdf2-sha256'
const SALT_BYTES = 16
const KEY_BYTES = 32

export const MAX_ATTEMPTS_BEFORE_LOCKOUT = 5
export const BASE_LOCKOUT_MS = 60_000
export const MAX_LOCKOUT_MS = 15 * 60_000

/**
 * UTC ISO-8601 time of the last device-auth PIN reset, until an admin
 * acknowledges it. Not in SECURE_KEYS (lib/db/kv.ts is owned elsewhere);
 * clearSecureKeys() should delete it too -- see the PR notes.
 */
export const PIN_RESET_AT_KEY = 'openslate.parental_pin_reset_at'

const storeOptions = (): SecureStore.SecureStoreOptions => ({
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
})

export type VerifyResult =
  | { ok: true }
  | { ok: false; attemptsLeft: number }
  | { locked: true; unlockAtMs: number }

export type ChangePinResult = { ok: true } | Exclude<VerifyResult, { ok: true }>

/** Narrow a verify/change result to success. */
export function isPinOk<T extends VerifyResult | ChangePinResult>(r: T): r is Extract<T, { ok: true }> {
  return 'ok' in r && r.ok === true
}

export class InvalidPinError extends Error {
  constructor() {
    super('A PIN must be 4 to 6 digits')
    this.name = 'InvalidPinError'
  }
}

export class PinAlreadySetError extends Error {
  constructor() {
    super('A PIN is already set; change it or reset it with device authentication')
    this.name = 'PinAlreadySetError'
  }
}

/** Secure storage is not ready (fresh-install Keychain reset incomplete). Retry once the device is unlocked. */
export class SecureStoreNotReadyError extends Error {
  constructor(cause?: unknown) {
    super('Secure storage is not ready. Unlock the device and try again.')
    this.name = 'SecureStoreNotReadyError'
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause
  }
}

/** The stored PIN record cannot be parsed. "Forgot PIN" (device auth) replaces it. */
export class PinRecordUnreadableError extends Error {
  constructor() {
    super('The stored PIN record is unreadable')
    this.name = 'PinRecordUnreadableError'
  }
}

/** Gate for every PIN write: see "Secure-storage readiness" above. */
async function ensureSecureReady(): Promise<void> {
  try {
    // Loaded on demand for the same reason as biometric.ts (expo-sqlite).
    const { getDb } = await import('./db/client')
    await assertSecureReady(await getDb())
  } catch (err) {
    throw new SecureStoreNotReadyError(err)
  }
}

export function isValidPin(pin: string): boolean {
  return /^\d{4,6}$/.test(pin)
}

/**
 * Constant-time equality for byte arrays: the time taken depends only on the
 * lengths, never on where the first difference is.
 */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  const len = Math.max(a.length, b.length)
  let diff = a.length ^ b.length
  for (let i = 0; i < len; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0)
  return diff === 0
}

/** Lockout length for a given consecutive-failure count (0 when not at a lockout boundary). */
export function lockoutMsFor(failedAttempts: number): number {
  const lockouts = Math.floor(failedAttempts / MAX_ATTEMPTS_BEFORE_LOCKOUT)
  if (lockouts < 1) return 0
  // 2^(lockouts-1) overflows to Infinity for huge counts; min() still caps it.
  return Math.min(BASE_LOCKOUT_MS * 2 ** (lockouts - 1), MAX_LOCKOUT_MS)
}

const isLockBoundary = (failed: number) => failed > 0 && failed % MAX_ATTEMPTS_BEFORE_LOCKOUT === 0

// ---- clocks (replaceable in tests) -----------------------------------------

export interface PinClock {
  /** Wall-clock epoch ms: only for display and the reset timestamp. */
  wall(): number
  /** Monotonic ms within this process: drives the lockout countdown. */
  mono(): number
}

const defaultClock: PinClock = {
  wall: () => Date.now(),
  mono: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
}
let clock: PinClock = defaultClock

/** Test hook: replace the time source. Pass null to restore the default. */
export function setPinClockForTests(c: PinClock | null): void {
  clock = c ?? defaultClock
}

// ---- serialisation: one PIN operation at a time -----------------------------

let queue: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn)
  queue = run.catch(() => undefined)
  return run
}

// ---- record encoding --------------------------------------------------------

interface PinRecord {
  iterations: number
  salt: Uint8Array
  key: Uint8Array
}

function encodeRecord(r: PinRecord): string {
  return `${PIN_KDF_ALGORITHM}$${r.iterations}$${bytesToHex(r.salt)}$${bytesToHex(r.key)}`
}

/** Exported for tests. Throws PinRecordUnreadableError for anything malformed. */
export function decodePinRecord(s: string): PinRecord {
  const parts = s.split('$')
  if (parts.length !== 4 || parts[0] !== PIN_KDF_ALGORITHM) throw new PinRecordUnreadableError()
  // Digits only: Number() would accept '1e3', '0x10', ' 12', '1.0'.
  if (!/^[0-9]{1,8}$/.test(parts[1])) throw new PinRecordUnreadableError()
  const iterations = Number(parts[1])
  if (iterations < PIN_KDF_MIN_ITERATIONS || iterations > PIN_KDF_MAX_ITERATIONS) throw new PinRecordUnreadableError()
  if (!/^(?:[0-9a-f]{2})+$/.test(parts[2]) || !/^(?:[0-9a-f]{2})+$/.test(parts[3])) throw new PinRecordUnreadableError()
  const salt = hexToBytes(parts[2])
  const key = hexToBytes(parts[3])
  if (salt.length < SALT_BYTES || key.length !== KEY_BYTES) throw new PinRecordUnreadableError()
  return { iterations, salt, key }
}

function randomSalt(): Uint8Array {
  // Read globalThis.crypto at call time: react-native-get-random-values
  // installs it on import, and @noble/hashes/crypto snapshots it at load.
  return globalThis.crypto.getRandomValues(new Uint8Array(SALT_BYTES))
}

async function derive(pin: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  // Async variant yields to the event loop every few ms so a spinner keeps animating.
  return pbkdf2Async(sha256, pin, salt, { c: iterations, dkLen: KEY_BYTES })
}

async function hashPin(pin: string): Promise<string> {
  const salt = randomSalt()
  const key = await derive(pin, salt, PIN_KDF_ITERATIONS)
  return encodeRecord({ iterations: PIN_KDF_ITERATIONS, salt, key })
}

/** Derive with the record's own parameters and compare in constant time. */
async function matches(pin: string, record: PinRecord): Promise<boolean> {
  const key = await derive(pin, record.salt, record.iterations)
  return timingSafeEqual(key, record.key)
}

// ---- persisted state ---------------------------------------------------------

async function readRecord(): Promise<PinRecord | null> {
  const raw = await SecureStore.getItemAsync(SECURE_KEYS.pinHash)
  return raw ? decodePinRecord(raw) : null
}

async function writeRecord(pin: string): Promise<void> {
  await SecureStore.setItemAsync(SECURE_KEYS.pinHash, await hashPin(pin), storeOptions())
}

async function readFailed(): Promise<number> {
  const raw = await SecureStore.getItemAsync(SECURE_KEYS.pinFailedAttempts)
  if (raw == null || !/^[0-9]{1,9}$/.test(raw)) return 0
  return Number(raw)
}

interface LockRecord {
  count: number
  remainingMs: number
}

function parseLock(raw: string | null): LockRecord | null {
  const m = raw ? /^([0-9]{1,9}):([0-9]{1,9})$/.exec(raw) : null
  return m ? { count: Number(m[1]), remainingMs: Number(m[2]) } : null
}

async function writeLock(count: number, remainingMs: number): Promise<void> {
  await SecureStore.setItemAsync(
    SECURE_KEYS.pinLockedUntil,
    `${count}:${Math.max(0, Math.ceil(remainingMs))}`,
    storeOptions(),
  )
}

/** The lock in force in this process, anchored to the monotonic clock. */
let anchor: { count: number; remainingAtAnchor: number; monoAtAnchor: number } | null = null

const remainingOf = (a: NonNullable<typeof anchor>) => a.remainingAtAnchor - (clock.mono() - a.monoAtAnchor)

/**
 * Remaining lockout ms for the current failure count (0 when unlocked). Loads
 * and clamps the persisted record on first use in this process; persists a
 * full lock when the count is at a boundary with no matching record.
 * `persist` false keeps it read-only (status display).
 */
async function lockRemaining(failed: number, persist: boolean): Promise<number> {
  if (!anchor || anchor.count !== failed) {
    const rec = parseLock(await SecureStore.getItemAsync(SECURE_KEYS.pinLockedUntil))
    if (!isLockBoundary(failed)) {
      anchor = null
      return 0
    }
    const full = lockoutMsFor(failed)
    const remaining = rec && rec.count === failed ? Math.min(rec.remainingMs, full) : full
    anchor = { count: failed, remainingAtAnchor: remaining, monoAtAnchor: clock.mono() }
    if (persist && !(rec && rec.count === failed && rec.remainingMs <= full)) await writeLock(failed, remaining)
  }
  return Math.max(0, remainingOf(anchor))
}

async function clearLockout(): Promise<void> {
  anchor = null
  await SecureStore.deleteItemAsync(SECURE_KEYS.pinFailedAttempts)
  await SecureStore.deleteItemAsync(SECURE_KEYS.pinLockedUntil)
}

// ---- public API --------------------------------------------------------------

/** True when a PIN record exists (readable or not). */
export async function hasPin(): Promise<boolean> {
  return (await SecureStore.getItemAsync(SECURE_KEYS.pinHash)) != null
}

/**
 * hasPin() for access decisions: never throws, and when the Keychain cannot
 * be read it answers true (assume protected), so an error never grants admin.
 */
export async function hasPinOrUnknown(): Promise<boolean> {
  try {
    return await hasPin()
  } catch {
    return true
  }
}

/**
 * Informational: onboarding has finished but this device holds no PIN (e.g.
 * restored to a new iPad; Keychain items are this-device-only). The gates do
 * not special-case this (no PIN means nothing is gated); the More tab shows a
 * "set a PIN" banner instead when the household has a child.
 */
export async function needsPinSetup(onboardingComplete: boolean): Promise<boolean> {
  return onboardingComplete && !(await hasPin())
}

/**
 * Set the first PIN. Rejects with PinAlreadySetError when one exists (use
 * changePin, or the device-auth reset when it is forgotten). Callers enforce
 * who may do this (lib/pin-guard.ts canManagePin).
 */
export function setPin(pin: string): Promise<void> {
  return serial(async () => {
    if (!isValidPin(pin)) throw new InvalidPinError()
    await ensureSecureReady()
    if (await hasPin()) throw new PinAlreadySetError()
    await writeRecord(pin)
    await clearLockout()
  })
}

/** Read-only lockout status for display: { unlockAtMs } while locked, else null. */
export function getLockout(): Promise<{ unlockAtMs: number } | null> {
  return serial(async () => {
    if (!(await hasPin())) return null
    const remaining = await lockRemaining(await readFailed(), false)
    return remaining > 0 ? { unlockAtMs: clock.wall() + remaining } : null
  })
}

/**
 * Save lockout countdown progress (call when the app goes to the background).
 * Never throws.
 */
export function checkpointLockout(): Promise<void> {
  return serial(async () => {
    try {
      if (!anchor) return
      const remaining = Math.max(0, remainingOf(anchor))
      await ensureSecureReady()
      await writeLock(anchor.count, remaining)
      anchor = { count: anchor.count, remainingAtAnchor: remaining, monoAtAnchor: clock.mono() }
    } catch {
      // Unsaved progress only makes the lock longer.
    }
  })
}

/**
 * Verify a PIN attempt.
 * - No PIN set: { ok: true } (nothing is gated).
 * - Locked out: { locked: true, unlockAtMs } without checking the PIN.
 * - Wrong PIN: { ok: false, attemptsLeft }, or { locked: true, ... } when this
 *   failure starts a lockout.
 * Rejects with PinRecordUnreadableError when the stored record is corrupt,
 * SecureStoreNotReadyError when secure storage is not ready.
 */
export function verifyPin(pin: string): Promise<VerifyResult> {
  return serial(() => verifyUnlocked(pin))
}

async function verifyUnlocked(pin: string): Promise<VerifyResult> {
  const record = await readRecord()
  if (!record) return { ok: true }
  await ensureSecureReady()

  const failed = await readFailed()
  const remaining = await lockRemaining(failed, true)
  if (remaining > 0) {
    // Save countdown progress on every refused attempt as well.
    await writeLock(failed, remaining)
    return { locked: true, unlockAtMs: clock.wall() + remaining }
  }

  // Count the attempt before checking it (see "Crash safety").
  const nowFailed = failed + 1
  await SecureStore.setItemAsync(SECURE_KEYS.pinFailedAttempts, String(nowFailed), storeOptions())

  if (isValidPin(pin) && (await matches(pin, record))) {
    await clearLockout()
    if (record.iterations < PIN_KDF_ITERATIONS) await writeRecord(pin)
    return { ok: true }
  }

  if (isLockBoundary(nowFailed)) {
    const lockMs = lockoutMsFor(nowFailed)
    await writeLock(nowFailed, lockMs)
    anchor = { count: nowFailed, remainingAtAnchor: lockMs, monoAtAnchor: clock.mono() }
    return { locked: true, unlockAtMs: clock.wall() + lockMs }
  }
  return { ok: false, attemptsLeft: MAX_ATTEMPTS_BEFORE_LOCKOUT - (nowFailed % MAX_ATTEMPTS_BEFORE_LOCKOUT) }
}

/**
 * Replace the PIN after verifying the old one (wrong guesses count toward the
 * lockout). With no PIN set this behaves like setPin. Callers enforce who may
 * do this (canManagePin).
 */
export function changePin(oldPin: string, newPin: string): Promise<ChangePinResult> {
  return serial(async () => {
    if (!isValidPin(newPin)) throw new InvalidPinError()
    await ensureSecureReady()
    const result = await verifyUnlocked(oldPin)
    if (!isPinOk(result)) return result
    await writeRecord(newPin)
    await clearLockout()
    return { ok: true }
  })
}

/**
 * Delete the PIN and its lockout state. Callers must have verified the PIN
 * first and enforce who may do this; this function does not. The reset notice
 * is kept so admins still see an unacknowledged reset.
 */
export function removePin(): Promise<void> {
  return serial(async () => {
    await ensureSecureReady()
    await SecureStore.deleteItemAsync(SECURE_KEYS.pinHash)
    await SecureStore.deleteItemAsync(SECURE_KEYS.pinSalt)
    await clearLockout()
  })
}

/** The last unacknowledged device-auth reset, or null. */
export async function getPinResetNotice(): Promise<{ resetAtMs: number } | null> {
  const raw = await SecureStore.getItemAsync(PIN_RESET_AT_KEY)
  const t = raw ? Date.parse(raw) : NaN
  return Number.isFinite(t) ? { resetAtMs: t } : null
}

/** Clear the reset notice. The UI calls this only for an admin member. */
export async function acknowledgePinReset(): Promise<void> {
  await SecureStore.deleteItemAsync(PIN_RESET_AT_KEY)
}

/**
 * Readiness for the device-authenticated reset. When the plain check fails
 * because an earlier install's keys survived (onboarding complete, so the
 * automatic reset will not delete them), the owner has just authenticated:
 * clear SECURE_KEYS and check again. If the Keychain is locked the deletes
 * fail silently, the keys stay, and this still rejects (nothing is lost).
 */
async function ensureReadyForReset(): Promise<void> {
  try {
    await ensureSecureReady()
  } catch {
    try {
      await clearSecureKeys()
    } catch {
      // A locked Keychain; the check below reports it.
    }
    anchor = null
    await ensureSecureReady()
  }
}

export type PinResetGrant = {
  ok: true
  /** Set the new PIN. Usable once, within RESET_GRANT_TTL_MS of authenticating. */
  setNewPin(pin: string): Promise<void>
}
export type AuthorizeResetResult = PinResetGrant | Exclude<DeviceAuthResult, { ok: true }>

export const RESET_GRANT_TTL_MS = 5 * 60_000

/**
 * "Forgot PIN": authenticate the device owner (Touch ID / Face ID, falling
 * back to the device passcode), then hand back a single-use grant that sets a
 * new PIN without the old one. Clears any lockout and records the reset time
 * (PIN_RESET_AT_KEY) for the admin banner. Split in two so the UI can
 * authenticate first and collect the new PIN afterwards.
 */
export async function authorizePinReset(promptMessage = 'Reset your parental PIN'): Promise<AuthorizeResetResult> {
  const { authenticateWithDevice } = await import('./auth/biometric')
  const auth = await authenticateWithDevice(promptMessage)
  if (!auth.ok) return auth
  const issuedAt = clock.mono()
  let used = false
  return {
    ok: true,
    setNewPin: (pin: string) =>
      serial(async () => {
        if (used) throw new Error('This PIN reset was already used')
        if (clock.mono() - issuedAt > RESET_GRANT_TTL_MS) throw new Error('This PIN reset has expired')
        if (!isValidPin(pin)) throw new InvalidPinError()
        await ensureReadyForReset()
        used = true
        // Record first: a reset must never go unnoticed.
        await SecureStore.setItemAsync(PIN_RESET_AT_KEY, new Date(clock.wall()).toISOString(), storeOptions())
        await writeRecord(pin)
        await clearLockout()
      }),
  }
}

/** One-call form of authorizePinReset + setNewPin. */
export async function resetPinWithDeviceAuth(
  newPin: string,
  promptMessage?: string,
): Promise<{ ok: true } | Exclude<DeviceAuthResult, { ok: true }>> {
  if (!isValidPin(newPin)) throw new InvalidPinError()
  const grant = await authorizePinReset(promptMessage)
  if (!grant.ok) return grant
  await grant.setNewPin(newPin)
  return { ok: true }
}
