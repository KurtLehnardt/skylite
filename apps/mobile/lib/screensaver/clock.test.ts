import { describe, expect, it } from 'vitest'
import { formatClock, msToNextMinute } from './clock'

describe('formatClock', () => {
  const at = Date.parse('2026-12-06T04:05:30Z') // 21:05 on Saturday the 5th in Denver

  it('formats time and date in the household zone', () => {
    expect(formatClock(at, 'America/Denver', 'auto', 'en-US')).toEqual({ time: '9:05 PM', date: 'Saturday, December 5' })
  })

  it('a different zone shows its own day', () => {
    expect(formatClock(at, 'Asia/Tokyo', 'auto', 'en-US')).toEqual({ time: '1:05 PM', date: 'Sunday, December 6' })
  })

  it('follows the time format setting', () => {
    expect(formatClock(at, 'America/Denver', '24h')).toEqual({ time: '21:05', date: 'Saturday, December 5' })
    expect(formatClock(at, 'America/Denver', '12h').time).toBe('9:05 PM')
    expect(formatClock(at, 'America/Denver', 'auto', 'de-DE').time).toBe('21:05')
    expect(formatClock(at, 'Asia/Tokyo', '24h').time).toBe('13:05')
  })

  it('an unknown zone still returns text instead of throwing', () => {
    const c = formatClock(at, 'Not/AZone', 'auto', 'en-US')
    expect(c.time).toMatch(/\d/)
    expect(c.date).toMatch(/December/)
  })
})

describe('msToNextMinute', () => {
  it('counts to the next minute boundary', () => {
    expect(msToNextMinute(0)).toBe(60_000)
    expect(msToNextMinute(59_999)).toBe(1)
    expect(msToNextMinute(Date.parse('2026-12-06T04:05:30Z'))).toBe(30_000)
  })
})
