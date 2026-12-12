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
const TIME_GUTTER_WIDTH = 56
const TOTAL_HEIGHT = HOUR_HEIGHT * 24
const MINUTES_PER_DAY = 24 * 60
const MIN_BLOCK_HEIGHT = 24
const CHIP_HIT_SLOP = { top: 10, bottom: 10, left: 6, right: 6 }

interface CalendarEvent {
  id: string
  title: string
  start_time: string
  end_time?: string
  all_day?: boolean
  color_override?: string
  members?: { name: string; color: string } | null
  isSynced?: boolean
}

interface DayViewProps {
  events: CalendarEvent[]
  selectedDate: Date
  onSelectEvent: (event: CalendarEvent) => void
  onCreateAtTime: (date: Date, hour: number, minute: number) => void
  onDayChange: (date: Date) => void
}

/** An event clipped to the rendered day. See WeekView for the same shape. */
interface DaySegment {
  event: CalendarEvent
  top: number
  height: number
  continuesBefore: boolean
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
  return `${fmt(start)} - ${fmt(end)}`
}

function formatDayHeader(date: Date): string {
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ]
  return `${days[date.getDay()]}, ${months[date.getMonth()]} ${date.getDate()}`
}

/** Resolve an event's end. Falls back to +1h, and never lets end precede start. */
function resolveEnd(event: CalendarEvent, start: Date): Date {
  const end = event.end_time ? new Date(event.end_time) : new Date(start.getTime() + 3600000)
  if (Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) {
    return new Date(start.getTime() + 3600000)
  }
  return end
}

function computeOverlapLayout(
  items: DaySegment[]
): Array<DaySegment & { col: number; totalCols: number }> {
  if (items.length === 0) return []
  const sorted = [...items].sort((a, b) => a.top - b.top)
  const result: Array<DaySegment & { col: number; totalCols: number }> = []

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

export default function DayView({
  events,
  selectedDate,
  onSelectEvent,
  onCreateAtTime,
  onDayChange,
}: DayViewProps) {
  // Measured container width, so blocks stay correct inside a pane.
  const [containerWidth, onContainerLayout] = useLayoutWidth()
  const { breakpoint: bp } = useBreakpoint()
  const { accent, colors } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const eventAreaWidth = useMemo(
    () => dayColumnWidth(containerWidth, TIME_GUTTER_WIDTH + 16, 1),
    [containerWidth]
  )
  const memberFont = calendarFontSize(10, bp)
  const scrollRef = useRef<ScrollView>(null)
  const [currentTime, setCurrentTime] = useState(new Date())

  useEffect(() => {
    const now = new Date()
    const scrollY = Math.max(0, now.getHours() * HOUR_HEIGHT - 100)
    setTimeout(() => {
      scrollRef.current?.scrollTo({ y: scrollY, animated: false })
    }, 100)
  }, [])

  useEffect(() => {
    const interval = setInterval(() => setCurrentTime(new Date()), 60000)
    return () => clearInterval(interval)
  }, [])

  const navigateDay = useCallback(
    (delta: number) => {
      const newDate = new Date(selectedDate)
      newDate.setDate(newDate.getDate() + delta)
      onDayChange(newDate)
    },
    [selectedDate, onDayChange]
  )

  const swipe = usePeriodSwipe(navigateDay)

  /**
   * Split events into all-day chips and timed segments clipped to this day.
   *
   * Clipping before measuring is what keeps an overnight event honest: a
   * 23:00 -> 01:00 event measured from its own start hour would yield
   * `endMinutes - startMinutes = 60 - 1380 = -1320`, which the old
   * `Math.max(..., 24)` silently turned into a 24px sliver. Measured from the
   * rendered day's midnight it is a real 23:00-24:00 block on the start day and
   * a real 00:00-01:00 block on the next.
   */
  const { allDayEvents, layoutEvents } = useMemo(() => {
    const dayStart = new Date(
      selectedDate.getFullYear(),
      selectedDate.getMonth(),
      selectedDate.getDate()
    )
    // Exclusive: an event ending exactly at midnight belongs to the day ending.
    const dayEnd = new Date(
      selectedDate.getFullYear(),
      selectedDate.getMonth(),
      selectedDate.getDate() + 1
    )

    const allDay: CalendarEvent[] = []
    const segments: DaySegment[] = []

    for (const event of events) {
      const start = new Date(event.start_time)
      if (Number.isNaN(start.getTime())) continue

      if (event.all_day) {
        const allDayEnd = event.end_time ? new Date(event.end_time) : start
        if (start < dayEnd && allDayEnd >= dayStart) allDay.push(event)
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

      segments.push({
        event,
        top: (startMinutes / 60) * HOUR_HEIGHT,
        height: Math.max(((endMinutes - startMinutes) / 60) * HOUR_HEIGHT, MIN_BLOCK_HEIGHT),
        continuesBefore: start < dayStart,
        continuesAfter: end > dayEnd,
      })
    }

    return { allDayEvents: allDay, layoutEvents: computeOverlapLayout(segments) }
  }, [events, selectedDate])

  const isToday = isSameDay(selectedDate, new Date())
  const currentTimeTop = useMemo(() => {
    return currentTime.getHours() * HOUR_HEIGHT + (currentTime.getMinutes() / 60) * HOUR_HEIGHT
  }, [currentTime])

  return (
    <View style={styles.container} onLayout={onContainerLayout} {...swipe.panHandlers}>
      {/* Day header */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => navigateDay(-1)}
          style={styles.navButton}
          accessibilityLabel="Previous day"
          accessibilityRole="button"
        >
          <Ionicons name="chevron-back" size={22} color={accent} />
        </TouchableOpacity>
        <Text
          style={[styles.headerText, isToday && { color: accent }]}
          accessible
          accessibilityRole="header"
          accessibilityActions={PERIOD_ACTIONS.map((a) => ({ ...a }))}
          onAccessibilityAction={swipe.accessibilityAction}
        >
          {formatDayHeader(selectedDate)}
        </Text>
        <TouchableOpacity
          onPress={() => navigateDay(1)}
          style={styles.navButton}
          accessibilityLabel="Next day"
          accessibilityRole="button"
        >
          <Ionicons name="chevron-forward" size={22} color={accent} />
        </TouchableOpacity>
      </View>

      {/* All-day section */}
      {allDayEvents.length > 0 && (
        <View style={styles.allDaySection}>
          <Text style={styles.allDayLabel}>All Day</Text>
          {allDayEvents.map((event) => (
            <TouchableOpacity
              key={event.id}
              style={[styles.allDayChip, { backgroundColor: getEventColor(event, accent) }]}
              onPress={() => onSelectEvent(event)}
              hitSlop={CHIP_HIT_SLOP}
              accessibilityLabel={`${event.title}, all day`}
              accessibilityRole="button"
            >
              <Text
                style={[styles.allDayChipText, { color: readableOnLoose(getEventColor(event, accent)) }]}
                numberOfLines={1}
              >
                {event.title}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      )}

      {/* Time grid */}
      <ScrollView ref={scrollRef} style={styles.scrollArea} showsVerticalScrollIndicator={false}>
        <View style={[styles.gridContainer, { height: TOTAL_HEIGHT }]}>
          {/* Hour lines */}
          {Array.from({ length: 24 }, (_, hour) => (
            <TouchableOpacity
              key={hour}
              style={[styles.hourRow, { top: hour * HOUR_HEIGHT }]}
              onPress={() => onCreateAtTime(selectedDate, hour, 0)}
              accessibilityLabel={`Create event at ${formatHour(hour)}`}
              accessibilityRole="button"
            >
              <View style={styles.timeGutter}>
                <Text style={styles.hourLabel}>{formatHour(hour)}</Text>
              </View>
              <View style={styles.hourLine} />
            </TouchableOpacity>
          ))}

          {/* Event blocks */}
          {layoutEvents.map(({ event, top, height, col, totalCols, continuesBefore, continuesAfter }) => {
            const colWidth = eventAreaWidth / totalCols
            const left = TIME_GUTTER_WIDTH + col * colWidth
            const start = new Date(event.start_time)
            const end = event.end_time ? new Date(event.end_time) : null
            const memberName = event.members?.name || ''
            const continuation = continuesBefore
              ? ', continued from previous day'
              : continuesAfter
              ? ', continues next day'
              : ''

            const blockColor = getEventColor(event, accent)
            const onBlock = readableOnLoose(blockColor)

            return (
              <TouchableOpacity
                key={event.id}
                style={[
                  styles.eventBlock,
                  {
                    top,
                    left,
                    width: colWidth - 4,
                    height,
                    backgroundColor: blockColor,
                  },
                  continuesBefore && styles.continuesBefore,
                  continuesAfter && styles.continuesAfter,
                ]}
                onPress={() => onSelectEvent(event)}
                accessibilityLabel={`${event.title}, ${formatTimeRange(start, end)}${memberName ? `, ${memberName}` : ''}${continuation}`}
                accessibilityRole="button"
              >
                <Text style={[styles.eventTitle, { color: onBlock }]} numberOfLines={1}>
                  {continuesBefore ? `… ${event.title}` : event.title}
                </Text>
                {height > 36 && (
                  <Text style={[styles.eventTime, { color: withAlpha(onBlock, 0.85) }]} numberOfLines={1}>
                    {formatTimeRange(start, end)}
                  </Text>
                )}
                {height > 52 && event.members?.name && (
                  <Text
                    style={[styles.eventMember, { fontSize: memberFont, color: withAlpha(onBlock, 0.75) }]}
                    numberOfLines={1}
                  >
                    {event.members.name}
                  </Text>
                )}
              </TouchableOpacity>
            )
          })}

          {/* Current time indicator */}
          {isToday && (
            <View
              style={[styles.currentTimeLine, { top: currentTimeTop }]}
              pointerEvents="none"
            >
              <View style={[styles.currentTimeDot, { backgroundColor: colors.currentTime }]} />
              <View style={[styles.currentTimeBar, { backgroundColor: colors.currentTime }]} />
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
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  navButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerText: {
    fontSize: 16,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  allDaySection: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    flexWrap: 'wrap',
    gap: 4,
  },
  allDayLabel: {
    fontSize: 11,
    color: colors.textTertiary,
    marginRight: 8,
  },
  allDayChip: {
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    minHeight: 24,
    justifyContent: 'center',
  },
  allDayChipText: {
    fontSize: 12,
    color: colors.textOnAccent,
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
    paddingRight: 8,
  },
  hourLabel: {
    fontSize: 11,
    color: colors.textTertiary,
    marginTop: -7,
  },
  hourLine: {
    flex: 1,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  eventBlock: {
    position: 'absolute',
    borderRadius: 6,
    padding: 6,
    overflow: 'hidden',
    borderLeftWidth: 4,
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
  eventTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.textOnAccent,
  },
  eventTime: {
    fontSize: 11,
    color: withAlpha(colors.textOnAccent, 0.85),
    marginTop: 2,
  },
  eventMember: {
    fontSize: 10,
    color: withAlpha(colors.textOnAccent, 0.75),
    marginTop: 1,
  },
  currentTimeLine: {
    position: 'absolute',
    left: TIME_GUTTER_WIDTH - 4,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    zIndex: 10,
  },
  currentTimeDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  currentTimeBar: {
    flex: 1,
    height: 2,
  },
})
