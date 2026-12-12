import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { refreshDeviceTimeZone } from '../wallclock'
import { hourInWindow, hourInZone, isWithinAllowedHours } from './hours'

// The device zone must not matter: pin it somewhere unrelated to the household zones below.
const savedTz = process.env.TZ
beforeAll(() => {
  process.env.TZ = 'Pacific/Auckland'
  refreshDeviceTimeZone()
})
afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ
  else process.env.TZ = savedTz
  refreshDeviceTimeZone()
})

const DEN = 'America/Denver'
const at = (iso: string) => Date.parse(iso)

describe('hourInWindow', () => {
  it('a same-day window includes the start and excludes the end', () => {
    expect(hourInWindow(9, 9, 17)).toBe(true)
    expect(hourInWindow(16, 9, 17)).toBe(true)
    expect(hourInWindow(17, 9, 17)).toBe(false)
    expect(hourInWindow(8, 9, 17)).toBe(false)
  })

  it('a window across midnight', () => {
    expect(hourInWindow(21, 21, 6)).toBe(true)
    expect(hourInWindow(23, 21, 6)).toBe(true)
    expect(hourInWindow(0, 21, 6)).toBe(true)
    expect(hourInWindow(5, 21, 6)).toBe(true)
    expect(hourInWindow(6, 21, 6)).toBe(false)
    expect(hourInWindow(12, 21, 6)).toBe(false)
    expect(hourInWindow(20, 21, 6)).toBe(false)
  })

  it('a window ending at midnight (from 18 to 0)', () => {
    expect(hourInWindow(18, 18, 0)).toBe(true)
    expect(hourInWindow(23, 18, 0)).toBe(true)
    expect(hourInWindow(0, 18, 0)).toBe(false)
    expect(hourInWindow(12, 18, 0)).toBe(false)
  })

  it('equal hours mean all day, not never', () => {
    expect(hourInWindow(3, 7, 7)).toBe(true)
  })
})

describe('hourInZone', () => {
  it('reads the hour in the household zone, not the device zone or UTC', () => {
    // 2026-12-06T03:00Z is 20:00 in Denver (UTC-7) and 03:00 in UTC.
    expect(hourInZone(at('2026-12-06T03:00:00Z'), DEN)).toBe(20)
    expect(hourInZone(at('2026-12-06T03:00:00Z'), 'UTC')).toBe(3)
  })

  it('midnight is hour 0, not 24', () => {
    expect(hourInZone(at('2026-12-06T07:00:00Z'), DEN)).toBe(0)
  })

  it('follows DST', () => {
    // 2026-07-01T03:00Z is 21:00 MDT (UTC-6); in December the same UTC time is 20:00 MST.
    expect(hourInZone(at('2026-07-01T03:00:00Z'), DEN)).toBe(21)
    expect(hourInZone(at('2026-12-01T03:00:00Z'), DEN)).toBe(20)
  })

  it('an unusable zone falls back to the device local hour instead of throwing', () => {
    const ms = at('2026-12-06T03:00:00Z')
    expect(hourInZone(ms, 'Not/AZone')).toBe(new Date(ms).getHours())
  })
})

describe('isWithinAllowedHours', () => {
  const always = { hoursMode: 'always', fromHour: 21, toHour: 6 } as const
  const night = { hoursMode: 'night', fromHour: 9, toHour: 17 } as const // from/to ignored for 'night'
  const custom = { hoursMode: 'custom', fromHour: 22, toHour: 7 } as const

  it('always is always', () => {
    expect(isWithinAllowedHours(always, at('2026-12-06T19:00:00Z'), DEN)).toBe(true)
  })

  it('night: 21:00 to 06:00 household time, across midnight', () => {
    // Denver is UTC-7 in December.
    expect(isWithinAllowedHours(night, at('2026-12-06T03:59:00Z'), DEN)).toBe(false) // 20:59
    expect(isWithinAllowedHours(night, at('2026-12-06T04:00:00Z'), DEN)).toBe(true) // 21:00
    expect(isWithinAllowedHours(night, at('2026-12-06T06:59:00Z'), DEN)).toBe(true) // 23:59
    expect(isWithinAllowedHours(night, at('2026-12-06T07:00:00Z'), DEN)).toBe(true) // 00:00
    expect(isWithinAllowedHours(night, at('2026-12-06T12:59:00Z'), DEN)).toBe(true) // 05:59
    expect(isWithinAllowedHours(night, at('2026-12-06T13:00:00Z'), DEN)).toBe(false) // 06:00
  })

  it('custom window across midnight uses its own hours', () => {
    expect(isWithinAllowedHours(custom, at('2026-12-06T05:30:00Z'), DEN)).toBe(true) // 22:30
    expect(isWithinAllowedHours(custom, at('2026-12-06T05:00:00Z'), DEN)).toBe(true) // 22:00
    expect(isWithinAllowedHours(custom, at('2026-12-06T04:59:00Z'), DEN)).toBe(false) // 21:59
    expect(isWithinAllowedHours(custom, at('2026-12-06T13:59:00Z'), DEN)).toBe(true) // 06:59
    expect(isWithinAllowedHours(custom, at('2026-12-06T14:00:00Z'), DEN)).toBe(false) // 07:00
  })

  it('the household zone decides, whatever the device zone is', () => {
    const t = at('2026-12-06T04:30:00Z') // 21:30 in Denver; the device zone (Auckland) would say 17:30
    expect(isWithinAllowedHours(night, t, DEN)).toBe(true)
    expect(isWithinAllowedHours(night, t, 'Asia/Tokyo')).toBe(false) // 13:30 in Tokyo
  })

  it('crossing a DST change: 21:00 is 21:00 in both seasons', () => {
    expect(isWithinAllowedHours(night, at('2026-07-01T03:00:00Z'), DEN)).toBe(true) // 21:00 MDT
    expect(isWithinAllowedHours(night, at('2026-07-01T02:59:00Z'), DEN)).toBe(false) // 20:59 MDT
  })
})
