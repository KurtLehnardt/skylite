/**
 * The overlay's clock and date text, in the household timezone. Pure and
 * locale-injectable so tests do not depend on the machine's locale.
 */
import { formatTime, type TimeFormatPreference } from '../dates'

export interface ClockText {
  time: string
  date: string
}

export function formatClock(ms: number, tz: string, timeFormat: TimeFormatPreference, locale?: string): ClockText {
  const d = new Date(ms)
  const date = { weekday: 'long', month: 'long', day: 'numeric' } as const
  // The time goes through the shared formatter (lib/dates.ts), which also falls back to the device zone.
  const time = formatTime(d, timeFormat, { timeZone: tz, locale })
  try {
    return { time, date: new Intl.DateTimeFormat(locale, { ...date, timeZone: tz }).format(d) }
  } catch {
    // An unknown zone: show the device's date rather than nothing.
    return { time, date: new Intl.DateTimeFormat(locale, date).format(d) }
  }
}

/** Milliseconds until the next minute boundary (so the clock redraws on the minute, not every second). */
export function msToNextMinute(ms: number): number {
  return 60_000 - (ms % 60_000)
}
