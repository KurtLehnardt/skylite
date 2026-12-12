import React, { useMemo, useCallback, useRef, useEffect, useState } from 'react'
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useAppTheme, readableOnLoose, withAlpha, type Palette } from '../../theme'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useLayoutWidth } from '../../hooks/useLayoutWidth'
import { calendarFontSize, dayColumnWidth } from '../../lib/calendar-layout'
import { usePeriodSwipe } from '../../hooks/usePeriodSwipe'
import { PERIOD_ACTIONS } from '../../lib/calendar-swipe'

const HOUR_HEIGHT = 60
const TIME_GUTTER_WIDTH = 50
const TOTAL_HEIGHT = HOUR_HEIGHT * 24
const MINUTES_PER_DAY = 24 * 60
const MIN_BLOCK_HEIGHT = 20
const CHIP_HIT_SLOP = { top: 12, bottom: 12, left: 6, right: 6 }

interface CalendarEvent {
  id: string
  title: string
  start_time: string
  end_time?: string
  all_day?: boolean
  color_override?: string
  members?: { name: string; color: string } | null
  member_id?: string
  isSynced?: boolean
}

interface WeekViewProps {
  events: CalendarEvent[]
  onSelectEvent: (event: CalendarEvent) => void
  onCreateAtTime: (date: Date, hour: number, minute: number) => void
  currentWeekStart: Date
  onWeekChange: (date: Date) => void
}

/**
 * One event clipped to a single rendered day. A multi-day or overnight event
 * produces one segment per day it covers, each positioned from that day's
 * midnight rather than from the event's original start hour.
 */
interface DaySegment {
  event: CalendarEvent
  /** Offset from the rendered day's midnight, in pixels. */
  top: number
  height: number
  /** True when the event started before this day (render as a continuation). */
  continuesBefore: boolean
  /** True when the event runs past this day's end. */
  continuesAfter: boolean
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

function getEventColor(event: CalendarEvent, fallback: string): string {
  return event.color_override || event.members?.color || fallback
}

function formatShortDay(date: Date): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  return `${days[date.getDay()]} ${date.getDate()}`
}

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "Dec 6 - Dec 12, 2026" for the days shown. */
function formatWeekRange(days: Date[]): string {
  const first = days[0]
  const last = days[days.length - 1]
  if (!first || !last) return ''
  const short = (d: Date) => `${MONTH_ABBR[d.getMonth()]} ${d.getDate()}`
  return `${short(first)} - ${short(last)}, ${last.getFullYear()}`
}

function formatHour(hour: number): string {
  if (hour === 0) return '12 AM'
  if (hour === 12) return '12 PM'
  return hour < 12 ? `${hour} AM` : `${hour - 12} PM`
}

function formatTimeRange(start: Date, end: Date | null): string {
  const fmt = (d: Date) => {
    const h = d.getHours()
    const m = d.getMinutes()
    const ampm = h < 12 ? 'AM' : 'PM'
    const hour12 = h === 0 ? 12 : h > 12 ? h - 12 : h
    return `${hour12}:${m.toString().padStart(2, '0')} ${ampm}`
  }
  if (!end) return fmt(start)
  return `${fmt(start)} to ${fmt(end)}`
}

/** Resolve an event's end. Falls back to +1h, and never lets end precede start. */
function resolveEnd(event: CalendarEvent, start: Date): Date {
  const end = event.end_time ? new Date(event.end_time) : new Date(start.getTime() + 3600000)
  if (Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) {
    return new Date(start.getTime() + 3600000)
  }
  return end
}

/** Compute overlap groups for events on a given day */
function computeOverlapLayout(
  dayEvents: DaySegment[]
): Array<DaySegment & { col: number; totalCols: number }> {
  if (dayEvents.length === 0) return []

  const sorted = [...dayEvents].sort((a, b) => a.top - b.top)
  const result: Array<DaySegment & { col: number; totalCols: number }> = []

  // Group overlapping events
  const groups: Array<typeof sorted> = []
  let currentGroup = [sorted[0]]

  for (let i = 1; i < sorted.length; i++) {
    const last = currentGroup[currentGroup.length - 1]
    if (sorted[i].top < last.top + last.height) {
      currentGroup.push(sorted[i])
    } else {
      groups.push(currentGroup)
      currentGroup = [sorted[i]]
    }
  }
  groups.push(currentGroup)

  for (const group of groups) {
    const totalCols = group.length
    group.forEach((item, col) => {
      result.push({ ...item, col, totalCols })
    })
  }

  return result
}

export default function WeekView({
  events,
  onSelectEvent,
  onCreateAtTime,
  currentWeekStart,
  onWeekChange,
}: WeekViewProps) {
  // Measured container width, so columns stay correct inside a pane.
  const [containerWidth, onContainerLayout] = useLayoutWidth()
  const { breakpoint: bp } = useBreakpoint()
  const { accent, colors } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const dayColWidth = useMemo(
    () => dayColumnWidth(containerWidth, TIME_GUTTER_WIDTH),
    [containerWidth]
  )
  const smallFont = calendarFontSize(9, bp)
  const labelFont = calendarFontSize(10, bp)
  // Title plus time line needs a little more height once the time is 11pt.
  const minHeightForTime = bp === 'compact' ? 30 : 34
  const scrollRef = useRef<ScrollView>(null)
  const [currentTime, setCurrentTime] = useState(new Date())

  // Auto-scroll to current hour on mount
  useEffect(() => {
    const now = new Date()
    const scrollY = Math.max(0, now.getHours() * HOUR_HEIGHT - 100)
    setTimeout(() => {
      scrollRef.current?.scrollTo({ y: scrollY, animated: false })
    }, 100)
  }, [])

  // Update current time every minute
  useEffect(() => {
    const interval = setInterval(() => setCurrentTime(new Date()), 60000)
    return () => clearInterval(interval)
  }, [])

  const weekDays = useMemo(() => {
    const days: Date[] = []
    for (let i = 0; i < 7; i++) {
      const d = new Date(currentWeekStart)
      d.setDate(d.getDate() + i)
      days.push(d)
    }
    return days
  }, [currentWeekStart])

  const navigateWeek = useCallback(
    (delta: number) => {
      const newStart = new Date(currentWeekStart)
      newStart.setDate(newStart.getDate() + delta * 7)
      onWeekChange(newStart)
    },
    [currentWeekStart, onWeekChange]
  )

  const swipe = usePeriodSwipe(navigateWeek)

  /**
   * Bucket events per day, clipping each timed event to that day's bounds.
   *
   * A 23:00 -> 01:00 event yields two segments: 23:00-24:00 on the start day
   * and 00:00-01:00 on the next. A 3-day event yields a full-height segment on
   * each interior day. Neither can produce a negative height, because the
   * segment is always measured from the *rendered* day's midnight.
   */
  const { allDayByDay, timedByDay } = useMemo(() => {
    const allDay: Record<number, CalendarEvent[]> = {}
    const timed: Record<number, DaySegment[]> = {}
    for (let i = 0; i < 7; i++) {
      allDay[i] = []
      timed[i] = []
    }

    for (const event of events) {
      const start = new Date(event.start_time)
      if (Number.isNaN(start.getTime())) continue

      for (let i = 0; i < 7; i++) {
        const day = weekDays[i]
        if (!day) continue
        const dayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate())
        // Exclusive upper bound: an event ending exactly at midnight belongs to
        // the day that is ending, not the one that is starting.
        const dayEnd = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)

        if (event.all_day) {
          const allDayEnd = event.end_time ? new Date(event.end_time) : start
          if (start < dayEnd && allDayEnd >= dayStart) allDay[i].push(event)
          continue
        }

        const end = resolveEnd(event, start)
        if (!(start < dayEnd && end > dayStart)) continue

        const segStart = start > dayStart ? start : dayStart
        const segEnd = end < dayEnd ? end : dayEnd

        // Wall-clock offsets, not elapsed milliseconds: the grid is a fixed
        // 24x{HOUR_HEIGHT}px of wall-clock hours, so a DST day (23 or 25 real hours)
        // would shift every block by an hour if we subtracted timestamps. A
        // wall-clock 23:00 event on a fall-back day computed top === TOTAL_HEIGHT
        // and rendered off the bottom of the grid. This also matches how
        // currentTimeTop is computed below.
        const startMinutes = Math.min(
          MINUTES_PER_DAY,
          Math.max(
            0,
            segStart <= dayStart ? 0 : segStart.getHours() * 60 + segStart.getMinutes()
          )
        )
        const endMinutes = Math.min(
          MINUTES_PER_DAY,
          Math.max(
            startMinutes,
            segEnd >= dayEnd ? MINUTES_PER_DAY : segEnd.getHours() * 60 + segEnd.getMinutes()
          )
        )

        timed[i].push({
          event,
          top: (startMinutes / 60) * HOUR_HEIGHT,
          height: Math.max(((endMinutes - startMinutes) / 60) * HOUR_HEIGHT, MIN_BLOCK_HEIGHT),
          continuesBefore: start < dayStart,
          continuesAfter: end > dayEnd,
        })
      }
    }
    return { allDayByDay: allDay, timedByDay: timed }
  }, [events, weekDays])

  // Current time line position
  const currentTimeTop = useMemo(() => {
    return (
      currentTime.getHours() * HOUR_HEIGHT +
      (currentTime.getMinutes() / 60) * HOUR_HEIGHT
    )
  }, [currentTime])

  const todayIndex = useMemo(() => {
    const today = new Date()
    return weekDays.findIndex((d) => isSameDay(d, today))
  }, [weekDays])

  const handleTimeSlotPress = useCallback(
    (dayIndex: number, hour: number) => {
      const day = weekDays[dayIndex]
      if (day) onCreateAtTime(day, hour, 0)
    },
    [weekDays, onCreateAtTime]
  )

  return (
    <View style={styles.container} onLayout={onContainerLayout} {...swipe.panHandlers}>
      {/* Week navigation: the accessible alternative to swiping */}
      <View style={styles.weekNav}>
        <TouchableOpacity
          onPress={() => navigateWeek(-1)}
          style={styles.navButton}
          accessibilityLabel="Previous week"
          accessibilityRole="button"
        >
          <Ionicons name="chevron-back" size={22} color={accent} />
        </TouchableOpacity>
        <Text
          style={styles.weekNavText}
          accessible
          accessibilityRole="header"
          accessibilityActions={PERIOD_ACTIONS.map((a) => ({ ...a }))}
          onAccessibilityAction={swipe.accessibilityAction}
        >
          {formatWeekRange(weekDays)}
        </Text>
        <TouchableOpacity
          onPress={() => navigateWeek(1)}
          style={styles.navButton}
          accessibilityLabel="Next week"
          accessibilityRole="button"
        >
          <Ionicons name="chevron-forward" size={22} color={accent} />
        </TouchableOpacity>
      </View>

      {/* Day column headers */}
      <View style={styles.headerRow}>
        <View style={styles.timeGutterHeader} />
        {weekDays.map((day, i) => {
          const today = isSameDay(day, new Date())
          return (
            <View
              key={i}
              style={[styles.dayHeader, today && { backgroundColor: colors.primaryLight }]}
            >
              <Text style={[styles.dayHeaderText, today && { color: accent, fontWeight: '700' }]}>
                {formatShortDay(day)}
              </Text>
            </View>
          )
        })}
      </View>

      {/* All-day events row */}
      {Object.values(allDayByDay).some((arr) => arr.length > 0) && (
        <View style={styles.allDayRow}>
          <View style={styles.timeGutterHeader}>
            <Text style={[styles.allDayLabel, { fontSize: labelFont }]}>All day</Text>
          </View>
          {weekDays.map((_, i) => (
            <View key={i} style={styles.allDayCol}>
              {(allDayByDay[i] || []).map((event) => (
                <TouchableOpacity
                  key={event.id}
                  onPress={() => onSelectEvent(event)}
                  hitSlop={CHIP_HIT_SLOP}
                  style={[
                    styles.allDayChip,
                    { backgroundColor: getEventColor(event, accent) },
                  ]}
                  accessibilityLabel={`${event.title}, all day`}
                  accessibilityRole="button"
                >
                  <Text
                    style={[
                      styles.allDayChipText,
                      { fontSize: labelFont, color: readableOnLoose(getEventColor(event, accent)) },
                    ]}
                    numberOfLines={1}
                  >
                    {event.title}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          ))}
        </View>
      )}

      {/* Time grid */}
      <ScrollView ref={scrollRef} style={styles.scrollArea} showsVerticalScrollIndicator={false}>
        <View style={[styles.gridContainer, { height: TOTAL_HEIGHT }]}>
          {/* Hour lines and labels */}
          {Array.from({ length: 24 }, (_, hour) => (
            <View key={hour} style={[styles.hourRow, { top: hour * HOUR_HEIGHT }]}>
              <View style={styles.timeGutter}>
                <Text style={[styles.hourLabel, { fontSize: labelFont }]}>{formatHour(hour)}</Text>
              </View>
              <View style={styles.hourLine} />
            </View>
          ))}

          {/* Day columns with tap targets */}
          <View style={styles.dayColumnsContainer}>
            {weekDays.map((_, dayIndex) => (
              <View key={dayIndex} style={[styles.dayColumn, { left: dayIndex * dayColWidth, width: dayColWidth }]}>
                {Array.from({ length: 24 }, (__, hour) => (
                  <TouchableOpacity
                    key={hour}
                    style={[styles.hourSlot, { top: hour * HOUR_HEIGHT }]}
                    onPress={() => handleTimeSlotPress(dayIndex, hour)}
                    accessibilityLabel={`Create event on ${formatShortDay(weekDays[dayIndex])} at ${formatHour(hour)}`}
                    accessibilityRole="button"
                  />
                ))}
              </View>
            ))}
          </View>

          {/* Event blocks — one per (event, day) segment */}
          {weekDays.map((_, dayIndex) => {
            const layout = computeOverlapLayout(timedByDay[dayIndex] || [])

            return layout.map(({ event, top, height, col, totalCols, continuesBefore, continuesAfter }) => {
              const colWidth = dayColWidth / totalCols
              const left = TIME_GUTTER_WIDTH + dayIndex * dayColWidth + col * colWidth
              const start = new Date(event.start_time)
              const end = event.end_time ? new Date(event.end_time) : null
              const memberName = event.members?.name || ''
              const eventColor = getEventColor(event, accent)
              const onEvent = readableOnLoose(eventColor)
              const continuation = continuesBefore
                ? ', continued from previous day'
                : continuesAfter
                ? ', continues next day'
                : ''

              return (
                <TouchableOpacity
                  key={`${event.id}-${dayIndex}`}
                  style={[
                    styles.eventBlock,
                    {
                      top,
                      left,
                      width: colWidth - 2,
                      height,
                      backgroundColor: eventColor,
                    },
                    // Square off the edge that runs into the day boundary so the
                    // block reads as continuing rather than ending there.
                    continuesBefore && styles.continuesBefore,
                    continuesAfter && styles.continuesAfter,
                  ]}
                  onPress={() => onSelectEvent(event)}
                  accessibilityLabel={`${event.title}, ${formatTimeRange(start, end)}${memberName ? `, ${memberName}` : ''}${continuation}`}
                  accessibilityRole="button"
                >
                  <Text style={[styles.eventBlockTitle, { color: onEvent }]} numberOfLines={1}>
                    {continuesBefore ? `… ${event.title}` : event.title}
                  </Text>
                  {height > minHeightForTime && (
                    <Text
                      style={[
                        styles.eventBlockTime,
                        { fontSize: smallFont, color: withAlpha(onEvent, 0.85) },
                      ]}
                      numberOfLines={1}
                    >
                      {formatTimeRange(start, end)}
                    </Text>
                  )}
                </TouchableOpacity>
              )
            })
          })}

          {/* Current time line */}
          {todayIndex >= 0 && (
            <View
              style={[
                styles.currentTimeLine,
                {
                  top: currentTimeTop,
                  left: TIME_GUTTER_WIDTH + todayIndex * dayColWidth,
                  width: dayColWidth,
                },
              ]}
              pointerEvents="none"
            >
              <View style={styles.currentTimeDot} />
              <View style={styles.currentTimeBar} />
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  )
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  weekNav: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  navButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  weekNavText: {
    fontSize: 16,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  headerRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  timeGutterHeader: {
    width: TIME_GUTTER_WIDTH,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
  },
  dayHeader: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
  },
  dayHeaderText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  allDayRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    minHeight: 32,
    paddingVertical: 2,
  },
  allDayLabel: {
    fontSize: 10,
    color: colors.textTertiary,
  },
  allDayCol: {
    flex: 1,
    paddingHorizontal: 1,
  },
  allDayChip: {
    borderRadius: 3,
    paddingHorizontal: 4,
    paddingVertical: 2,
    marginBottom: 1,
    minHeight: 20,
    justifyContent: 'center',
  },
  allDayChipText: {
    fontSize: 10,
    fontWeight: '600',
  },
  scrollArea: {
    flex: 1,
  },
  gridContainer: {
    position: 'relative',
  },
  hourRow: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: HOUR_HEIGHT,
    flexDirection: 'row',
  },
  timeGutter: {
    width: TIME_GUTTER_WIDTH,
    alignItems: 'flex-end',
    paddingRight: 6,
  },
  hourLabel: {
    fontSize: 10,
    color: colors.textTertiary,
    marginTop: -6,
  },
  hourLine: {
    flex: 1,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  dayColumnsContainer: {
    position: 'absolute',
    top: 0,
    left: TIME_GUTTER_WIDTH,
    right: 0,
    bottom: 0,
  },
  dayColumn: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.borderLight,
  },
  hourSlot: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: HOUR_HEIGHT,
  },
  eventBlock: {
    position: 'absolute',
    borderRadius: 4,
    padding: 4,
    overflow: 'hidden',
    borderLeftWidth: 3,
    borderLeftColor: withAlpha(colors.black, 0.15),
  },
  continuesBefore: {
    borderTopLeftRadius: 0,
    borderTopRightRadius: 0,
  },
  continuesAfter: {
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  eventBlockTitle: {
    fontSize: 11,
    fontWeight: '600',
  },
  eventBlockTime: {
    fontSize: 9,
    marginTop: 1,
  },
  currentTimeLine: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    zIndex: 10,
  },
  currentTimeDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.currentTime,
    marginLeft: -4,
  },
  currentTimeBar: {
    flex: 1,
    height: 2,
    backgroundColor: colors.currentTime,
  },
})
