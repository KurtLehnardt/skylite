/**
 * The hours of the day the screensaver is allowed to start, in the household
 * timezone (not the device's: the wall iPad and the household agree on what
 * "night" is, whatever zone the device reports).
 *
 * A window is [fromHour, toHour): fromHour is allowed, toHour is not. When
 * fromHour > toHour the window crosses midnight (21 -> 6 is 21:00..05:59).
 */
import { toWallClock } from '../wallclock'
import { NIGHT_WINDOW, type ScreensaverSettings } from './settings'

/** The hour 0-23 at `ms` in zone `tz`; an unusable zone falls back to the device's local hour. */
export function hourInZone(ms: number, tz: string): number {
  try {
    return Number(toWallClock(new Date(ms), tz).slice(11, 13))
  } catch {
    return new Date(ms).getHours()
  }
}

/** Whether `hour` is inside [fromHour, toHour), crossing midnight when fromHour > toHour. Equal hours: always. */
export function hourInWindow(hour: number, fromHour: number, toHour: number): boolean {
  if (fromHour === toHour) return true
  if (fromHour < toHour) return hour >= fromHour && hour < toHour
  return hour >= fromHour || hour < toHour
}

type HoursSettings = Pick<ScreensaverSettings, 'hoursMode' | 'fromHour' | 'toHour'>

/** May the screensaver show at instant `ms` for a household in `tz`? */
export function isWithinAllowedHours(settings: HoursSettings, ms: number, tz: string): boolean {
  if (settings.hoursMode === 'always') return true
  const hour = hourInZone(ms, tz)
  if (settings.hoursMode === 'night') return hourInWindow(hour, NIGHT_WINDOW.fromHour, NIGHT_WINDOW.toHour)
  return hourInWindow(hour, settings.fromHour, settings.toHour)
}
