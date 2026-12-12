import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TIME_FORMAT,
  TIME_FORMAT_CHOICES,
  formatDateTime,
  formatHHmm,
  formatHour,
  formatTime,
  formatTimeRange,
  parseTimeFormat,
  timeOptions5Min,
} from './dates'

// Local-time Dates: every assertion reads the Date's own wall clock, so the
// suite passes in any TZ (CI also runs it under Pacific/Auckland).
const at = (h: number, m = 0) => new Date(2026, 0, 15, h, m)

describe('parseTimeFormat / defaults', () => {
  it('defaults to 12-hour so nothing changes for existing users', () => {
    expect(DEFAULT_TIME_FORMAT).toBe('12h')
    expect(parseTimeFormat(null)).toBe('12h')
    expect(parseTimeFormat(undefined)).toBe('12h')
    expect(parseTimeFormat('banana')).toBe('12h')
  })
  it('accepts the three choices', () => {
    for (const c of ['auto', '12h', '24h'] as const) expect(parseTimeFormat(c)).toBe(c)
    expect(TIME_FORMAT_CHOICES.map((c) => c.value)).toEqual(['auto', '12h', '24h'])
  })
})

describe('formatTime', () => {
  it('12h', () => {
    expect(formatTime(at(15, 0), '12h')).toBe('3:00 PM')
    expect(formatTime(at(9, 5), '12h')).toBe('9:05 AM')
  })
  it('24h', () => {
    expect(formatTime(at(15, 0), '24h')).toBe('15:00')
    expect(formatTime(at(9, 5), '24h')).toBe('09:05')
  })
  it('midnight and noon', () => {
    expect(formatTime(at(0, 0), '12h')).toBe('12:00 AM')
    expect(formatTime(at(0, 30), '12h')).toBe('12:30 AM')
    expect(formatTime(at(12, 0), '12h')).toBe('12:00 PM')
    expect(formatTime(at(12, 59), '12h')).toBe('12:59 PM')
    expect(formatTime(at(23, 59), '12h')).toBe('11:59 PM')
    expect(formatTime(at(0, 0), '24h')).toBe('00:00')
    expect(formatTime(at(12, 0), '24h')).toBe('12:00')
    expect(formatTime(at(23, 59), '24h')).toBe('23:59')
  })
  it('auto follows the locale', () => {
    expect(formatTime(at(15, 30), 'auto', { locale: 'en-US' })).toBe('3:30 PM')
    expect(formatTime(at(15, 30), 'auto', { locale: 'de-DE' })).toBe('15:30')
    expect(formatTime(at(15, 30), 'auto', { locale: 'en-GB' })).toBe('15:30')
    expect(formatTime(at(0, 0), 'auto', { locale: 'en-US' })).toBe('12:00 AM')
    expect(formatTime(at(12, 0), 'auto', { locale: 'en-US' })).toBe('12:00 PM')
    expect(formatTime(at(0, 5), 'auto', { locale: 'de-DE' })).toBe('0:05')
  })
  it('auto uses one plain space before AM/PM whatever the engine emits', () => {
    expect(formatTime(at(15, 30), 'auto', { locale: 'en-US' })).not.toMatch(new RegExp('[\\u00a0\\u202f]'))
  })
  it('an explicit setting ignores the locale', () => {
    expect(formatTime(at(15, 30), '12h', { locale: 'de-DE' })).toBe('3:30 PM')
    expect(formatTime(at(15, 30), '24h', { locale: 'en-US' })).toBe('15:30')
  })
  it('reads the wall clock of a given zone', () => {
    const instant = new Date('2026-01-15T20:30:00Z')
    expect(formatTime(instant, '24h', { timeZone: 'America/New_York' })).toBe('15:30')
    expect(formatTime(instant, '12h', { timeZone: 'America/New_York' })).toBe('3:30 PM')
    expect(formatTime(instant, 'auto', { timeZone: 'America/New_York', locale: 'en-US' })).toBe('3:30 PM')
    expect(formatTime(instant, '24h', { timeZone: 'Pacific/Auckland' })).toBe('09:30')
  })
  it('an unknown zone falls back to the device zone instead of throwing', () => {
    const d = at(15, 30)
    expect(formatTime(d, '24h', { timeZone: 'Not/AZone' })).toBe('15:30')
    expect(formatTime(d, 'auto', { timeZone: 'Not/AZone', locale: 'en-US' })).toBe('3:30 PM')
  })
  it('an invalid Date gives an empty string', () => {
    expect(formatTime(new Date('nope'), '12h')).toBe('')
  })
  it('around a DST boundary (US spring forward, 2026-03-08 in New York)', () => {
    const tz = { timeZone: 'America/New_York' }
    // 06:59Z is 01:59 EST; one minute later the clocks read 03:00 EDT (02:xx does not exist).
    expect(formatTime(new Date('2026-03-08T06:59:00Z'), '24h', tz)).toBe('01:59')
    expect(formatTime(new Date('2026-03-08T07:00:00Z'), '24h', tz)).toBe('03:00')
    expect(formatTime(new Date('2026-03-08T07:00:00Z'), '12h', tz)).toBe('3:00 AM')
    // Fall back (2026-11-01): 05:30Z is 01:30 EDT, 06:30Z is 01:30 EST: the same label twice.
    expect(formatTime(new Date('2026-11-01T05:30:00Z'), '12h', tz)).toBe('1:30 AM')
    expect(formatTime(new Date('2026-11-01T06:30:00Z'), '12h', tz)).toBe('1:30 AM')
    expect(formatTime(new Date('2026-11-01T07:00:00Z'), '24h', tz)).toBe('02:00')
  })
  it('around the Auckland DST boundary (2026-09-27, 02:00 NZST -> 03:00 NZDT)', () => {
    const tz = { timeZone: 'Pacific/Auckland' }
    expect(formatTime(new Date('2026-09-26T13:59:00Z'), '24h', tz)).toBe('01:59')
    expect(formatTime(new Date('2026-09-26T14:00:00Z'), '24h', tz)).toBe('03:00')
    expect(formatTime(new Date('2026-09-26T14:00:00Z'), '12h', tz)).toBe('3:00 AM')
  })
})

describe('formatHour', () => {
  it('12h', () => {
    expect(formatHour(0, '12h')).toBe('12 AM')
    expect(formatHour(1, '12h')).toBe('1 AM')
    expect(formatHour(12, '12h')).toBe('12 PM')
    expect(formatHour(15, '12h')).toBe('3 PM')
    expect(formatHour(23, '12h')).toBe('11 PM')
  })
  it('24h', () => {
    expect(formatHour(0, '24h')).toBe('00:00')
    expect(formatHour(9, '24h')).toBe('09:00')
    expect(formatHour(12, '24h')).toBe('12:00')
    expect(formatHour(23, '24h')).toBe('23:00')
  })
  it('auto follows the locale', () => {
    expect(formatHour(15, 'auto', { locale: 'en-US' })).toBe('3 PM')
    expect(formatHour(0, 'auto', { locale: 'en-US' })).toBe('12 AM')
    expect(formatHour(15, 'auto', { locale: 'en-GB' })).toBe('15')
  })
})

describe('formatHHmm', () => {
  it('formats a stored HH:mm per the setting', () => {
    expect(formatHHmm('15:00', '12h')).toBe('3:00 PM')
    expect(formatHHmm('15:00', '24h')).toBe('15:00')
    expect(formatHHmm('00:00', '12h')).toBe('12:00 AM')
    expect(formatHHmm('12:00', '12h')).toBe('12:00 PM')
    expect(formatHHmm('07:05', '24h')).toBe('07:05')
    expect(formatHHmm('22:00', 'auto', { locale: 'de-DE' })).toBe('22:00')
    expect(formatHHmm('22:00', 'auto', { locale: 'en-US' })).toBe('10:00 PM')
  })
  it('accepts HH:mm:ss', () => {
    expect(formatHHmm('18:30:00', '12h')).toBe('6:30 PM')
  })
  it('returns a malformed value unchanged', () => {
    expect(formatHHmm('25:00', '12h')).toBe('25:00')
    expect(formatHHmm('soon', '24h')).toBe('soon')
    expect(formatHHmm('', '24h')).toBe('')
  })
})

describe('formatTimeRange', () => {
  it('joins start and end with the separator', () => {
    expect(formatTimeRange(at(9), at(10, 30), '12h')).toBe('9:00 AM - 10:30 AM')
    expect(formatTimeRange(at(9), at(10, 30), '24h')).toBe('09:00 - 10:30')
    expect(formatTimeRange(at(9), at(10, 30), '12h', { separator: ' to ' })).toBe('9:00 AM to 10:30 AM')
  })
  it('is just the start without an end', () => {
    expect(formatTimeRange(at(9), null, '24h')).toBe('09:00')
    expect(formatTimeRange(at(9), undefined, '12h')).toBe('9:00 AM')
  })
  it('spans midnight', () => {
    expect(formatTimeRange(at(23), new Date(2026, 0, 16, 0, 30), '12h')).toBe('11:00 PM - 12:30 AM')
    expect(formatTimeRange(at(23), new Date(2026, 0, 16, 0, 30), '24h')).toBe('23:00 - 00:30')
  })
})

describe('formatDateTime', () => {
  it('puts the setting-aware time after the date', () => {
    expect(formatDateTime(at(15, 30), '24h', { locale: 'en-US' })).toBe('1/15/2026, 15:30')
    expect(formatDateTime(at(15, 30), '12h', { locale: 'en-US' })).toBe('1/15/2026, 3:30 PM')
    expect(formatDateTime(new Date('x'), '12h')).toBe('')
  })
})

describe('timeOptions5Min', () => {
  it('has 288 steps: value is always HH:mm, the label follows the setting', () => {
    const h12 = timeOptions5Min('12h')
    const h24 = timeOptions5Min('24h')
    expect(h12).toHaveLength(288)
    expect(h12[0]).toEqual({ value: '00:00', label: '12:00 AM' })
    expect(h12[1]).toEqual({ value: '00:05', label: '12:05 AM' })
    expect(h12[180]).toEqual({ value: '15:00', label: '3:00 PM' })
    expect(h24[180]).toEqual({ value: '15:00', label: '15:00' })
    expect(h24[287]).toEqual({ value: '23:55', label: '23:55' })
    expect(h12.map((o) => o.value)).toEqual(h24.map((o) => o.value))
  })
  it('auto follows the locale', () => {
    expect(timeOptions5Min('auto', { locale: 'de-DE' })[180].label).toBe('15:00')
    expect(timeOptions5Min('auto', { locale: 'en-US' })[180].label).toBe('3:00 PM')
  })
})
