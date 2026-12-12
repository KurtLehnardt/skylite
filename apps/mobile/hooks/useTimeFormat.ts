import { useCallback, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getDb } from '../lib/db/client'
import {
  DEFAULT_TIME_FORMAT,
  formatDateTime,
  formatHHmm,
  formatHour,
  formatTime,
  formatTimeRange,
  timeOptions5Min,
  type TimeFormatOptions,
  type TimeFormatPreference,
} from '../lib/dates'
import { loadTimeFormat, saveTimeFormat } from '../lib/time-format-store'
import { logError } from '../lib/logger'

/** Query key; the db bus invalidates it when kv changes (hooks/useLocalInvalidation.ts). */
export const TIME_FORMAT_KEY = ['time-format'] as const

/**
 * The time format choice (kv, this device only) and formatters bound to it.
 * Every screen that shows a time calls this and uses the returned functions,
 * so changing the setting re-renders them all. `preference` is the default
 * (12-hour) until the first read finishes.
 */
export function useTimeFormat() {
  const queryClient = useQueryClient()
  const { data } = useQuery({
    queryKey: TIME_FORMAT_KEY,
    queryFn: async () => loadTimeFormat(await getDb()),
  })
  const preference: TimeFormatPreference = data ?? DEFAULT_TIME_FORMAT

  const setPreference = useCallback(
    async (next: TimeFormatPreference) => {
      // Show it at once; the write follows and the bus confirms it.
      queryClient.setQueryData(TIME_FORMAT_KEY, next)
      try {
        queryClient.setQueryData(TIME_FORMAT_KEY, await saveTimeFormat(await getDb(), next))
      } catch (err) {
        logError('time-format', err, { op: 'save' })
        await queryClient.invalidateQueries({ queryKey: TIME_FORMAT_KEY })
      }
    },
    [queryClient]
  )

  const formatters = useMemo(
    () => ({
      /** '3:30 PM' / '15:30' */
      formatTime: (date: Date, o?: TimeFormatOptions) => formatTime(date, preference, o),
      /** '3 PM' / '15:00' for hour gutters (0-23) */
      formatHour: (hour: number, o?: TimeFormatOptions) => formatHour(hour, preference, o),
      /** a stored 'HH:mm' as display text */
      formatHHmm: (value: string, o?: TimeFormatOptions) => formatHHmm(value, preference, o),
      formatTimeRange: (start: Date, end: Date | null | undefined, o?: TimeFormatOptions & { separator?: string }) =>
        formatTimeRange(start, end, preference, o),
      formatDateTime: (date: Date, o?: TimeFormatOptions) => formatDateTime(date, preference, o),
      /** five-minute picker steps: value 'HH:mm', label per the setting */
      timeOptions: () => timeOptions5Min(preference),
    }),
    [preference]
  )

  return { preference, setPreference, ...formatters }
}
