import { beforeEach, describe, expect, it, vi } from 'vitest'

// The Keychain, as a Map that outlives module reloads (vi.resetModules).
const secure = vi.hoisted(() => ({
  store: new Map<string, string>(),
  options: new Map<string, unknown>(),
  /** Throw on the next setItemAsync for this key (simulates the app dying mid-write). */
  crashOnSet: null as string | null,
  crashOnDelete: null as string | null,
}))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  getItemAsync: async (key: string) => secure.store.get(key) ?? null,
  setItemAsync: async (key: string, value: string, options?: unknown) => {
    if (secure.crashOnSet === key) {
      secure.crashOnSet = null
      throw new Error('app killed')
    }
    secure.store.set(key, value)
    secure.options.set(key, options)
  },
  deleteItemAsync: async (key: string) => {
    if (secure.crashOnDelete === key) {
      secure.crashOnDelete = null
      throw new Error('app killed')
    }
    secure.store.delete(key)
  },
}))

const localAuth = vi.hoisted(() => ({
  result: { success: true } as { success: true } | { success: false; error: string },
  calls: [] as unknown[],
}))
vi.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
  authenticateAsync: async (opts: unknown) => {
    localAuth.calls.push(opts)
    return localAuth.result
  },
  getEnrolledLevelAsync: async () => 1,
  hasHardwareAsync: async () => true,
  isEnrolledAsync: async () => true,
}))

// lib/pin reaches the app database through lib/db/client; serve an in-memory one.
vi.mock('./db/expo-driver', () => ({
  openExpoDriver: async () => {
    throw new Error('tests use resetDbForTests')
  },
  deleteLegacyDatabase: async () => true,
}))

type PinModule = typeof import('./pin')
const { KV_KEYS, SECURE_KEYS, kvGet, kvSet } = await import('./db/kv')
const { runMigrations } = await import('./db/migrations')
const { openNodeDriver } = await import('./db/testing/node-driver')
let db: ReturnType<typeof openNodeDriver>

// Controllable clocks shared by every module instance.
const time = { wall: 1_750_000_000_000, mono: 1_000 }
function advance(ms: number) {
  time.wall += ms
  time.mono += ms
}

async function load(): Promise<PinModule> {
  vi.resetModules()
  const m = await import('./pin')
  ;(await import('./db/client')).resetDbForTests(db)
  m.setPinClockForTests({ wall: () => time.wall, mono: () => time.mono })
  return m
}

let pin: PinModule

beforeEach(async () => {
  db?.close()
  db = openNodeDriver()
  await runMigrations(db)
  await kvSet(db, KV_KEYS.secureResetDone, '1')
  secure.store.clear()
  secure.options.clear()
  secure.crashOnSet = null
  secure.crashOnDelete = null
  localAuth.result = { success: true }
  localAuth.calls = []
  time.wall = 1_750_000_000_000
  time.mono = 1_000
  pin = await load()
})

async function failTimes(p: PinModule, n: number) {
  let last: Awaited<ReturnType<PinModule['verifyPin']>> | undefined
  for (let i = 0; i < n; i++) last = await p.verifyPin('0000')
  return last
}

describe('storage', () => {
  it('stores a salted, versioned PBKDF2 record, never the PIN, this-device-only', async () => {
    await pin.setPin('482915')
    const stored = secure.store.get(SECURE_KEYS.pinHash)!
    expect(stored).not.toContain('482915')
    const [alg, iterations, salt, key] = stored.split('$')
    expect(alg).toBe('pbkdf2-sha256')
    expect(Number(iterations)).toBe(pin.PIN_KDF_ITERATIONS)
    expect(salt).toMatch(/^[0-9a-f]{32}$/)
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    for (const v of secure.store.values()) expect(v).not.toContain('482915')
    expect(secure.options.get(SECURE_KEYS.pinHash)).toEqual({ keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY' })
  })

  it('uses a fresh random salt each time', async () => {
    await pin.setPin('1234')
    const a = secure.store.get(SECURE_KEYS.pinHash)
    await pin.removePin()
    await pin.setPin('1234')
    expect(secure.store.get(SECURE_KEYS.pinHash)).not.toBe(a)
  })

  it('accepts 4-6 digits only', async () => {
    for (const bad of ['123', '1234567', '12a4', '', ' 1234']) {
      await expect(pin.setPin(bad)).rejects.toBeInstanceOf(pin.InvalidPinError)
    }
    expect(await pin.hasPin()).toBe(false)
    await pin.setPin('1234')
    expect(await pin.hasPin()).toBe(true)
  })

  it('refuses to overwrite an existing PIN through setPin', async () => {
    await pin.setPin('1234')
    await expect(pin.setPin('5678')).rejects.toBeInstanceOf(pin.PinAlreadySetError)
    expect(await pin.verifyPin('1234')).toEqual({ ok: true })
  })

  it('verifies with the iteration count stored in the record, and upgrades it on success', async () => {
    // A record written by an older release with fewer iterations.
    const { pbkdf2 } = await import('@noble/hashes/pbkdf2')
    const { sha256 } = await import('@noble/hashes/sha2')
    const { bytesToHex } = await import('@noble/hashes/utils')
    const salt = new Uint8Array(16).fill(7)
    const key = pbkdf2(sha256, '2468', salt, { c: 1000, dkLen: 32 })
    secure.store.set(SECURE_KEYS.pinHash, `pbkdf2-sha256$1000$${bytesToHex(salt)}$${bytesToHex(key)}`)

    expect(await pin.verifyPin('1357')).toEqual({ ok: false, attemptsLeft: 4 })
    expect(await pin.verifyPin('2468')).toEqual({ ok: true })
    expect(secure.store.get(SECURE_KEYS.pinHash)!.split('$')[1]).toBe(String(pin.PIN_KDF_ITERATIONS))
    expect(await pin.verifyPin('2468')).toEqual({ ok: true })
  })

  it('rejects an unreadable record instead of opening the gate', async () => {
    secure.store.set(SECURE_KEYS.pinHash, 'deadbeef')
    await expect(pin.verifyPin('1234')).rejects.toBeInstanceOf(pin.PinRecordUnreadableError)
  })
})

describe('verifyPin', () => {
  it('opens the gate when no PIN is set', async () => {
    expect(await pin.verifyPin('9999')).toEqual({ ok: true })
  })

  it('accepts the right PIN and counts down wrong ones', async () => {
    await pin.setPin('1234')
    expect(await pin.verifyPin('1234')).toEqual({ ok: true })
    expect(await pin.verifyPin('4321')).toEqual({ ok: false, attemptsLeft: 4 })
    expect(await pin.verifyPin('12345')).toEqual({ ok: false, attemptsLeft: 3 })
  })

  it('locks for 60 s after 5 wrong tries, refusing even the right PIN', async () => {
    await pin.setPin('1234')
    const fifth = await failTimes(pin, 5)
    expect(fifth).toEqual({ locked: true, unlockAtMs: time.wall + 60_000 })
    expect(await pin.verifyPin('1234')).toEqual({ locked: true, unlockAtMs: time.wall + 60_000 })
    advance(59_999)
    expect(await pin.verifyPin('1234')).toMatchObject({ locked: true })
    advance(1)
    expect(await pin.verifyPin('1234')).toEqual({ ok: true })
  })

  it('keeps the lockout across an app restart, paused while the app was closed', async () => {
    await pin.setPin('1234')
    await failTimes(pin, 5)
    advance(10_000)
    await pin.checkpointLockout() // app goes to the background: 50 s left
    time.wall += 3_600_000 // closed for an hour: the lock does not run down
    pin = await load()
    expect(await pin.verifyPin('1234')).toEqual({ locked: true, unlockAtMs: time.wall + 50_000 })
    advance(49_999)
    expect(await pin.verifyPin('1234')).toMatchObject({ locked: true })
    advance(1)
    // The failure count survived too: the next lockout is the doubled one.
    expect(await pin.verifyPin('0000')).toEqual({ ok: false, attemptsLeft: 4 })
    pin = await load()
    expect(await failTimes(pin, 4)).toEqual({ locked: true, unlockAtMs: time.wall + 120_000 })
  })

  it('without a checkpoint, a relaunch resumes from the last saved remaining time (never shorter)', async () => {
    await pin.setPin('1234')
    await failTimes(pin, 5)
    advance(30_000)
    pin = await load()
    expect(await pin.verifyPin('1234')).toEqual({ locked: true, unlockAtMs: time.wall + 60_000 })
  })

  it('doubles each repeat lockout and caps it at 15 minutes', async () => {
    await pin.setPin('1234')
    const expected = [60_000, 120_000, 240_000, 480_000, 900_000, 900_000]
    for (const ms of expected) {
      const r = await failTimes(pin, 5)
      expect(r).toEqual({ locked: true, unlockAtMs: time.wall + ms })
      advance(ms)
    }
  })

  it('resets the counter and lockout after a correct PIN', async () => {
    await pin.setPin('1234')
    await failTimes(pin, 5)
    advance(60_000)
    expect(await pin.verifyPin('1234')).toEqual({ ok: true })
    expect(secure.store.has(SECURE_KEYS.pinFailedAttempts)).toBe(false)
    expect(secure.store.has(SECURE_KEYS.pinLockedUntil)).toBe(false)
    // Back to a first 60 s lockout, not a doubled one.
    expect(await failTimes(pin, 5)).toEqual({ locked: true, unlockAtMs: time.wall + 60_000 })
  })

  it('ignores wall-clock changes, in the app and across a relaunch', async () => {
    await pin.setPin('1234')
    await failTimes(pin, 5)
    time.wall += 24 * 3_600_000 // clock set a day ahead; monotonic time barely moves
    time.mono += 1_000
    expect(await pin.verifyPin('1234')).toMatchObject({ locked: true })
    pin = await load() // relaunch after moving the clock
    expect(await pin.verifyPin('1234')).toMatchObject({ locked: true })
    time.wall -= 48 * 3_600_000 // and backwards
    expect(await pin.verifyPin('1234')).toMatchObject({ locked: true })
    time.mono += 59_000
    expect(await pin.verifyPin('1234')).toEqual({ ok: true })
  })

  it('clamps a tampered remaining time to the lockout it belongs to', async () => {
    await pin.setPin('1234')
    await failTimes(pin, 5)
    secure.store.set(SECURE_KEYS.pinLockedUntil, '5:999999999')
    pin = await load()
    expect(await pin.verifyPin('1234')).toEqual({ locked: true, unlockAtMs: time.wall + 60_000 })
  })

  it('cannot skip a lock by dying between the count and lock writes', async () => {
    await pin.setPin('1234')
    await failTimes(pin, 4)
    secure.crashOnSet = SECURE_KEYS.pinLockedUntil
    await expect(pin.verifyPin('0000')).rejects.toThrow('app killed')
    expect(secure.store.get(SECURE_KEYS.pinFailedAttempts)).toBe('5')
    pin = await load()
    expect(await pin.verifyPin('1234')).toEqual({ locked: true, unlockAtMs: time.wall + 60_000 })
  })

  it('counts an attempt before checking it, so dying mid-check buys no free try', async () => {
    await pin.setPin('1234')
    await failTimes(pin, 4)
    // The right PIN, but the app dies before the counter is cleared.
    secure.crashOnDelete = SECURE_KEYS.pinFailedAttempts
    await expect(pin.verifyPin('1234')).rejects.toThrow('app killed')
    expect(secure.store.get(SECURE_KEYS.pinFailedAttempts)).toBe('5')
  })

  it('reports lockout status without consuming an attempt', async () => {
    await pin.setPin('1234')
    expect(await pin.getLockout()).toBeNull()
    await failTimes(pin, 5)
    advance(5_000)
    expect(await pin.getLockout()).toEqual({ unlockAtMs: time.wall + 55_000 })
    expect(secure.store.get(SECURE_KEYS.pinFailedAttempts)).toBe('5')
  })

  it('serialises concurrent attempts so none is lost', async () => {
    await pin.setPin('1234')
    await Promise.all([1, 2, 3].map(() => pin.verifyPin('0000')))
    expect(secure.store.get(SECURE_KEYS.pinFailedAttempts)).toBe('3')
  })
})

describe('changePin / removePin', () => {
  it('changes the PIN only with the old one, counting wrong guesses', async () => {
    await pin.setPin('1234')
    expect(await pin.changePin('1111', '5678')).toEqual({ ok: false, attemptsLeft: 4 })
    expect(await pin.verifyPin('5678')).toEqual({ ok: false, attemptsLeft: 3 })
    expect(await pin.changePin('1234', '5678')).toEqual({ ok: true })
    expect(await pin.verifyPin('5678')).toEqual({ ok: true })
    expect(await pin.verifyPin('1234')).toEqual({ ok: false, attemptsLeft: 4 })
  })

  it('rejects an invalid new PIN without consuming an attempt', async () => {
    await pin.setPin('1234')
    await expect(pin.changePin('1234', '12')).rejects.toBeInstanceOf(pin.InvalidPinError)
    expect(secure.store.has(SECURE_KEYS.pinFailedAttempts)).toBe(false)
  })

  it('removes every PIN key', async () => {
    await pin.setPin('1234')
    await pin.verifyPin('0000')
    secure.store.set(SECURE_KEYS.pinSalt, 'legacy')
    await pin.removePin()
    for (const k of Object.values(SECURE_KEYS)) expect(secure.store.has(k)).toBe(false)
    expect(await pin.hasPin()).toBe(false)
  })
})

describe('needsPinSetup', () => {
  it('is true only when onboarded with no PIN on this device', async () => {
    expect(await pin.needsPinSetup(false)).toBe(false)
    expect(await pin.needsPinSetup(true)).toBe(true)
    await pin.setPin('1234')
    expect(await pin.needsPinSetup(true)).toBe(false)
  })
})

describe('forgot PIN: device authentication reset', () => {
  it('sets a new PIN without the old one, clears the lockout and records the reset', async () => {
    await pin.setPin('1234')
    await failTimes(pin, 5)
    expect(await pin.getPinResetNotice()).toBeNull()
    expect(await pin.resetPinWithDeviceAuth('8642')).toEqual({ ok: true })
    expect(await pin.getPinResetNotice()).toEqual({ resetAtMs: time.wall })
    await pin.acknowledgePinReset()
    expect(await pin.getPinResetNotice()).toBeNull()
    expect(localAuth.calls[0]).toMatchObject({ disableDeviceFallback: false, promptMessage: expect.any(String) })
    expect(await pin.verifyPin('8642')).toEqual({ ok: true })
    expect(await pin.verifyPin('1234')).toEqual({ ok: false, attemptsLeft: 4 })
  })

  it('leaves the PIN alone when the prompt is cancelled', async () => {
    await pin.setPin('1234')
    localAuth.result = { success: false, error: 'user_cancel' }
    expect(await pin.resetPinWithDeviceAuth('8642')).toEqual({ ok: false, reason: 'cancelled' })
    expect(await pin.getPinResetNotice()).toBeNull()
    expect(await pin.verifyPin('1234')).toEqual({ ok: true })
  })

  it('reports a device without a passcode as unavailable', async () => {
    localAuth.result = { success: false, error: 'passcode_not_set' }
    expect(await pin.authorizePinReset()).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('grants a single-use, time-limited reset', async () => {
    await pin.setPin('1234')
    const grant = await pin.authorizePinReset()
    if (!grant.ok) throw new Error('expected a grant')
    await expect(grant.setNewPin('1')).rejects.toBeInstanceOf(pin.InvalidPinError)
    await grant.setNewPin('2222')
    await expect(grant.setNewPin('3333')).rejects.toThrow(/already used/)
    expect(await pin.verifyPin('2222')).toEqual({ ok: true })

    const late = await pin.authorizePinReset()
    if (!late.ok) throw new Error('expected a grant')
    advance(pin.RESET_GRANT_TTL_MS + 1)
    await expect(late.setNewPin('4444')).rejects.toThrow(/expired/)
    expect(await pin.verifyPin('2222')).toEqual({ ok: true })
  })
})

describe('timingSafeEqual', () => {
  it('compares bytes', () => {
    const a = new Uint8Array([1, 2, 3])
    expect(pin.timingSafeEqual(a, new Uint8Array([1, 2, 3]))).toBe(true)
    expect(pin.timingSafeEqual(a, new Uint8Array([1, 2, 4]))).toBe(false)
    expect(pin.timingSafeEqual(a, new Uint8Array([1, 2]))).toBe(false)
    expect(pin.timingSafeEqual(new Uint8Array(), new Uint8Array())).toBe(true)
  })

  it('reads every byte whatever the first difference', () => {
    // Count element reads through a Proxy: equal for an early and a late mismatch.
    const counting = (bytes: number[]) => {
      let reads = 0
      const arr = new Proxy(new Uint8Array(bytes), {
        get(t, p) {
          if (typeof p === 'string' && /^\d+$/.test(p)) reads++
          const v = Reflect.get(t, p)
          return typeof v === 'function' ? v.bind(t) : v
        },
      })
      return { arr, reads: () => reads }
    }
    const ref = new Uint8Array(32).fill(5)
    const early = counting([9, ...new Array(31).fill(5)])
    const late = counting([...new Array(31).fill(5), 9])
    pin.timingSafeEqual(early.arr, ref)
    pin.timingSafeEqual(late.arr, ref)
    expect(early.reads()).toBe(32)
    expect(late.reads()).toBe(32)
  })
})

describe('KDF cost', () => {
  it('records the lockout schedule', () => {
    expect([4, 5, 9, 10, 15, 20, 25, 500].map(pin.lockoutMsFor)).toEqual([
      0, 60_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000,
    ])
  })

  // Relative cost only, and opt-in (PIN_BENCH=1): timings under a parallel
  // test run are noise, and wall-clock budgets on a JIT runner say nothing
  // about Hermes on an iPad. Derivation time scales linearly with iterations,
  // so the device budget follows from the per-iteration Hermes figure in pin.ts.
  it.skipIf(!process.env.PIN_BENCH)('scales with the iteration count (PIN_BENCH=1)', async () => {
    const { pbkdf2 } = await import('@noble/hashes/pbkdf2')
    const { sha256 } = await import('@noble/hashes/sha2')
    const salt = new Uint8Array(16)
    const time = (c: number) => {
      pbkdf2(sha256, '1234', salt, { c, dkLen: 32 }) // warm up
      const t = performance.now()
      for (let i = 0; i < 3; i++) pbkdf2(sha256, '1234', salt, { c, dkLen: 32 })
      return performance.now() - t
    }
    const small = time(pin.PIN_KDF_ITERATIONS)
    const big = time(pin.PIN_KDF_ITERATIONS * 8)
    expect(big / small).toBeGreaterThan(3)
  })
})

describe('secure-storage readiness (assertSecureReady)', () => {
  async function staleInstall(onboarded: boolean) {
    await db.run('DELETE FROM kv WHERE key = ?', [KV_KEYS.secureResetDone])
    if (onboarded) await kvSet(db, KV_KEYS.onboardingComplete, '1')
    // A PIN left in the Keychain by an earlier install.
    secure.store.set(SECURE_KEYS.pinHash, 'pbkdf2-sha256$1000$' + '00'.repeat(16) + '$' + '11'.repeat(32))
    secure.store.set(SECURE_KEYS.pinFailedAttempts, '3')
  }

  it('before onboarding, the first write completes the fresh-install reset, then sets the PIN', async () => {
    await staleInstall(false)
    await pin.removePin() // clears the stale record through the gate
    await pin.setPin('1234')
    expect(await kvGet(db, KV_KEYS.secureResetDone)).toBe('1')
    expect(secure.store.has(SECURE_KEYS.pinFailedAttempts)).toBe(false)
    expect(await pin.verifyPin('1234')).toEqual({ ok: true })
  })

  it('refuses every PIN write while the reset cannot complete', async () => {
    await staleInstall(true)
    await expect(pin.setPin('1234')).rejects.toBeInstanceOf(pin.SecureStoreNotReadyError)
    await expect(pin.verifyPin('1234')).rejects.toBeInstanceOf(pin.SecureStoreNotReadyError)
    await expect(pin.changePin('1234', '5678')).rejects.toBeInstanceOf(pin.SecureStoreNotReadyError)
    await expect(pin.removePin()).rejects.toBeInstanceOf(pin.SecureStoreNotReadyError)
    // Nothing was written: the stale counter is untouched.
    expect(secure.store.get(SECURE_KEYS.pinFailedAttempts)).toBe('3')
  })

  it('device-auth reset clears the stale keys, completes the reset and sets the new PIN', async () => {
    await staleInstall(true)
    expect(await pin.resetPinWithDeviceAuth('2468')).toEqual({ ok: true })
    expect(await kvGet(db, KV_KEYS.secureResetDone)).toBe('1')
    expect(secure.store.has(SECURE_KEYS.pinFailedAttempts)).toBe(false)
    expect(await pin.verifyPin('2468')).toEqual({ ok: true })
  })

  it('without device auth the stale keys stay', async () => {
    await staleInstall(true)
    localAuth.result = { success: false, error: 'user_cancel' }
    expect(await pin.resetPinWithDeviceAuth('2468')).toEqual({ ok: false, reason: 'cancelled' })
    expect(secure.store.get(SECURE_KEYS.pinFailedAttempts)).toBe('3')
  })
})

describe('hasPinOrUnknown', () => {
  it('answers true when the Keychain cannot be read', async () => {
    expect(await pin.hasPinOrUnknown()).toBe(false)
    const SecureStore = await import('expo-secure-store')
    const spy = vi.spyOn(SecureStore, 'getItemAsync').mockRejectedValueOnce(new Error('locked'))
    expect(await pin.hasPinOrUnknown()).toBe(true)
    spy.mockRestore()
  })
})

describe('record parsing', () => {
  const rec = (iter: string) => `pbkdf2-sha256$${iter}$${'00'.repeat(16)}$${'11'.repeat(32)}`

  it('accepts decimal iteration counts within 1,000..10,000,000', () => {
    expect(pin.decodePinRecord(rec('1000')).iterations).toBe(1000)
    expect(pin.decodePinRecord(rec('10000000')).iterations).toBe(10_000_000)
  })

  it.each(['1e3', '0x10', '1', '999', '10000001', '99999999999', '', ' 1200', '1200.0', '-1200', '+1200'])(
    'rejects iterations %j as corrupt',
    (iter) => {
      expect(() => pin.decodePinRecord(rec(iter))).toThrow(pin.PinRecordUnreadableError)
    },
  )

  it('rejects bad hex, short salts and wrong key lengths', () => {
    expect(() => pin.decodePinRecord(`pbkdf2-sha256$1200$${'zz'.repeat(16)}$${'11'.repeat(32)}`)).toThrow(
      pin.PinRecordUnreadableError,
    )
    expect(() => pin.decodePinRecord(`pbkdf2-sha256$1200$${'00'.repeat(8)}$${'11'.repeat(32)}`)).toThrow(
      pin.PinRecordUnreadableError,
    )
    expect(() => pin.decodePinRecord(`pbkdf2-sha256$1200$${'00'.repeat(16)}$${'11'.repeat(31)}`)).toThrow(
      pin.PinRecordUnreadableError,
    )
    expect(() => pin.decodePinRecord(`pbkdf2-sha512$1200$${'00'.repeat(16)}$${'11'.repeat(32)}`)).toThrow(
      pin.PinRecordUnreadableError,
    )
  })

  it('exposes the iteration constant', () => {
    expect(pin.PIN_KDF_ITERATIONS).toBe(1200)
    expect(pin.PIN_KDF_ITERATIONS).toBeGreaterThanOrEqual(pin.PIN_KDF_MIN_ITERATIONS)
  })
})
