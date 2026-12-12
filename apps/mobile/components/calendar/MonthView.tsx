import React, { useMemo, useCallback, useRef, useState } from 'react'
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Animated,
  useWindowDimensions,
  type LayoutChangeEvent,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useAppTheme, readableOnLoose, type Palette } from '../../theme'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useReduceMotion } from '../../hooks/useReduceMotion'
import { usePeriodSwipe } from '../../hooks/usePeriodSwipe'
import { PERIOD_ACTIONS } from '../../lib/calendar-swipe'
import { usePaneWidth } from '../layout/PaneWidthContext'
import {
  calendarFontSize,
  dayColumnWidth,
  FLOATING_BUTTON_CLEARANCE,
  MAX_CELL_EVENTS,
  monthCellMode,
  monthRowHeight,
  monthRowMinHeight,
  toHouseholdDate as toHouseholdDateIn,
} from '../../lib/calendar-layout'

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/** Horizontal padding of the grid (8pt each side). */
const GRID_PADDING = 16

/**
 * Multi-day bar geometry. Bars stack in lanes so they never overlap. Bars are
 * taller at medium and expanded so their 11pt titles fit.
 */
const BAR_HEIGHT = 14
const BAR_HEIGHT_LARGE = 16
const BAR_GAP = 2
const BAR_TOP_OFFSET = 22
const MAX_BAR_LANES = 2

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

interface MonthViewProps {
  events: CalendarEvent[]
  selectedDate: Date
  onSelectDate: (date: Date) => void
  onQuickCreate: (date: Date) => void
  onSelectEvent?: (event: CalendarEvent) => void
  householdTimezone?: string
  currentMonth: Date
  onMonthChange: (date: Date) => void
}

interface Cell {
  day: number | null
  date: Date | null
}

/** A multi-day event clipped to one week row, placed in a non-overlapping lane. */
interface RowBar {
  event: CalendarEvent
  startCol: number
  span: number
  lane: number
  continuesBefore: boolean
  continuesAfter: boolean
}

function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate()
}

function getFirstDayOfWeek(year: number, month: number): number {
  return new Date(year, month, 1).getDay()
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

function formatMonthYear(date: Date): string {
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ]
  return `${months[date.getMonth()]} ${date.getFullYear()}`
}

function formatDateLabel(date: Date, eventCount: number): string {
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ]
  const suffix = eventCount === 1 ? 'event' : 'events'
  return `${months[date.getMonth()]} ${date.getDate()}, ${eventCount} ${suffix}`
}

function getEventColor(event: CalendarEvent, fallback: string): string {
  return event.color_override || event.members?.color || fallback
}

export default function MonthView({
  events,
  selectedDate,
  onSelectDate,
  onQuickCreate,
  onSelectEvent,
  householdTimezone,
  currentMonth,
  onMonthChange,
}: MonthViewProps) {
  // Measured container width, so the grid stays correct inside a pane. Until
  // the first layout, seed from the pane width (or the window outside a pane).
  const paneWidth = usePaneWidth()
  const { width: windowWidth } = useWindowDimensions()
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null)
  const onContainerLayout = useCallback((e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width
    setMeasuredWidth((prev) => (prev === w ? prev : w))
  }, [])
  const containerWidth = measuredWidth ?? paneWidth ?? windowWidth
  const { breakpoint: bp } = useBreakpoint()
  const isLarge = bp !== 'compact'
  const [gridHeight, setGridHeight] = useState(0)
  const onGridLayout = useCallback((e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height
    setGridHeight((prev) => (prev === h ? prev : h))
  }, [])
  const { accent, colors } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const translateX = useRef(new Animated.Value(0)).current

  const year = currentMonth.getFullYear()
  const month = currentMonth.getMonth()

  /**
   * Re-express a UTC instant as wall-clock time in the household's timezone.
   *
   * Without this, two members in different zones disagree about which calendar
   * day an event lands on: an 8 PM Pacific event is already "tomorrow" for a
   * member whose device is in London. The returned Date carries the household's
   * wall-clock fields in local slots, so it can be compared against the
   * device-local midnights used to build the grid.
   */
  const toHouseholdDate = useCallback(
    (iso: string): Date => toHouseholdDateIn(iso, householdTimezone),
    [householdTimezone]
  )

  const today = useMemo(
    () => toHouseholdDate(new Date().toISOString()),
    [toHouseholdDate]
  )

  const reduceMotion = useReduceMotion()
  const navigateMonth = useCallback(
    (delta: number) => {
      // Reduce Motion: change the month at once instead of sliding the grid.
      if (reduceMotion) {
        onMonthChange(new Date(year, month + delta, 1))
        return
      }
      const direction = delta > 0 ? -containerWidth : containerWidth
      Animated.timing(translateX, {
        toValue: direction,
        duration: 200,
        useNativeDriver: true,
      }).start(() => {
        const newDate = new Date(year, month + delta, 1)
        onMonthChange(newDate)
        translateX.setValue(0)
      })
    },
    [year, month, onMonthChange, translateX, containerWidth, reduceMotion]
  )

  const swipe = usePeriodSwipe(navigateMonth)

  /** Events with household-local start/end resolved once. */
  const resolved = useMemo(
    () =>
      events.map((event) => {
        const start = toHouseholdDate(event.start_time)
        const end = event.end_time ? toHouseholdDate(event.end_time) : start
        return {
          event,
          start,
          end: end < start ? start : end,
          isMultiDay: !!event.end_time && !isSameDay(start, end),
        }
      }),
    [events, toHouseholdDate]
  )

  // Build events-by-date lookup
  const eventsByDate = useMemo(() => {
    const map: Record<string, CalendarEvent[]> = {}
    const daysInMonth = getDaysInMonth(year, month)
    for (let d = 1; d <= daysInMonth; d++) {
      const dayStart = new Date(year, month, d)
      const dayEnd = new Date(year, month, d, 23, 59, 59)
      map[`${year}-${month}-${d}`] = resolved
        .filter((r) => r.start <= dayEnd && r.end >= dayStart)
        .map((r) => r.event)
    }
    return map
  }, [resolved, year, month])

  const singleDayByDate = useMemo(() => {
    const map: Record<string, CalendarEvent[]> = {}
    const daysInMonth = getDaysInMonth(year, month)
    for (let d = 1; d <= daysInMonth; d++) {
      const dayStart = new Date(year, month, d)
      const dayEnd = new Date(year, month, d, 23, 59, 59)
      map[`${year}-${month}-${d}`] = resolved
        .filter((r) => !r.isMultiDay && r.start <= dayEnd && r.end >= dayStart)
        .map((r) => r.event)
    }
    return map
  }, [resolved, year, month])

  // Build grid rows
  const rows = useMemo(() => {
    const daysInMonth = getDaysInMonth(year, month)
    const firstDay = getFirstDayOfWeek(year, month)
    const cells: Cell[] = []

    // Leading blanks
    for (let i = 0; i < firstDay; i++) {
      cells.push({ day: null, date: null })
    }
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ day: d, date: new Date(year, month, d) })
    }
    // Trailing blanks
    while (cells.length % 7 !== 0) {
      cells.push({ day: null, date: null })
    }

    const result: Cell[][] = []
    for (let i = 0; i < cells.length; i += 7) {
      result.push(cells.slice(i, i + 7))
    }
    return result
  }, [year, month])

  /**
   * Lay out multi-day bars per week row.
   *
   * Two things the old version got wrong: every bar was absolutely positioned
   * with no `top`, so overlapping bars rendered exactly on top of one another;
   * and a bar was only emitted on the event's true start day, so an event
   * crossing a week boundary vanished from the second week. Here each row gets
   * its own clipped segment, and segments are packed into lanes so they stack.
   */
  const barsByRow = useMemo(() => {
    const multiDay = resolved.filter((r) => r.isMultiDay)

    return rows.map((row) => {
      const firstCell = row.find((c) => c.date)
      const lastCell = [...row].reverse().find((c) => c.date)
      if (!firstCell?.date || !lastCell?.date) return [] as RowBar[]

      const rowStart = new Date(
        firstCell.date.getFullYear(),
        firstCell.date.getMonth(),
        firstCell.date.getDate()
      )
      const rowEnd = new Date(
        lastCell.date.getFullYear(),
        lastCell.date.getMonth(),
        lastCell.date.getDate(),
        23, 59, 59
      )

      const segments: Omit<RowBar, 'lane'>[] = []

      for (const { event, start, end } of multiDay) {
        if (start > rowEnd || end < rowStart) continue

        // Clip the event to this row, then translate to column indices.
        let startCol = -1
        let endCol = -1
        row.forEach((cell, col) => {
          if (!cell.date) return
          const cellStart = new Date(
            cell.date.getFullYear(),
            cell.date.getMonth(),
            cell.date.getDate()
          )
          const cellEnd = new Date(
            cell.date.getFullYear(),
            cell.date.getMonth(),
            cell.date.getDate(),
            23, 59, 59
          )
          if (start <= cellEnd && end >= cellStart) {
            if (startCol === -1) startCol = col
            endCol = col
          }
        })
        if (startCol === -1) continue

        segments.push({
          event,
          startCol,
          span: endCol - startCol + 1,
          continuesBefore: start < rowStart,
          continuesAfter: end > rowEnd,
        })
      }

      // Longest-first within a start column keeps the layout stable.
      segments.sort((a, b) => a.startCol - b.startCol || b.span - a.span)

      const laneFreeFrom: number[] = []
      const placed: RowBar[] = []
      for (const seg of segments) {
        let lane = 0
        while (lane < laneFreeFrom.length && laneFreeFrom[lane] > seg.startCol) lane++
        if (lane >= MAX_BAR_LANES) continue // overflow is surfaced by the "+N" dot count
        laneFreeFrom[lane] = seg.startCol + seg.span
        placed.push({ ...seg, lane })
      }
      return placed
    })
  }, [resolved, rows])

  /** Tallest lane stack in the month — drives how much headroom cells reserve. */
  const laneCount = useMemo(() => {
    let max = 0
    for (const bars of barsByRow) {
      for (const bar of bars) max = Math.max(max, bar.lane + 1)
    }
    return max
  }, [barsByRow])

  const barHeight = isLarge ? BAR_HEIGHT_LARGE : BAR_HEIGHT
  const barLaneHeight = barHeight + BAR_GAP
  const barAreaHeight = laneCount * barLaneHeight
  const cellWidth = dayColumnWidth(containerWidth, GRID_PADDING)
  const cellMode = monthCellMode(cellWidth)
  // At medium and expanded the rows share the available height, less the
  // bottom inset kept clear for the floating Today and + buttons; phones keep
  // the compact fixed height.
  const gridBottomInset = isLarge ? FLOATING_BUTTON_CLEARANCE : 0
  const rowHeight = monthRowHeight(
    gridHeight - gridBottomInset,
    rows.length,
    monthRowMinHeight(cellMode, barAreaHeight),
    isLarge
  )
  const smallFont = calendarFontSize(9, bp)

  return (
    <View style={styles.container} onLayout={onContainerLayout}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => navigateMonth(-1)}
          style={styles.navButton}
          accessibilityLabel="Previous month"
          accessibilityRole="button"
        >
          <Ionicons name="chevron-back" size={22} color={accent} />
        </TouchableOpacity>
        <Text
          style={styles.monthTitle}
          accessible
          accessibilityRole="header"
          accessibilityActions={PERIOD_ACTIONS.map((a) => ({ ...a }))}
          onAccessibilityAction={swipe.accessibilityAction}
        >
          {formatMonthYear(currentMonth)}
        </Text>
        <TouchableOpacity
          onPress={() => navigateMonth(1)}
          style={styles.navButton}
          accessibilityLabel="Next month"
          accessibilityRole="button"
        >
          <Ionicons name="chevron-forward" size={22} color={accent} />
        </TouchableOpacity>
      </View>

      {/* Day headers */}
      <View style={styles.dayHeaders}>
        {DAY_NAMES.map((name) => (
          <View key={name} style={styles.dayHeaderCell}>
            <Text style={styles.dayHeaderText}>{name}</Text>
          </View>
        ))}
      </View>

      {/* Calendar grid */}
      <View
        style={[styles.gridArea, gridBottomInset > 0 && { paddingBottom: gridBottomInset }]}
        onLayout={onGridLayout}
      >
      <Animated.View
        {...swipe.panHandlers}
        style={{ transform: [{ translateX }] }}
      >
        {rows.map((row, rowIndex) => (
          <View key={rowIndex} style={styles.weekRow}>
            {/* Multi-day bars, one lane per overlapping event */}
            {barAreaHeight > 0 && (
              <View
                style={[styles.multiDayBarContainer, { height: barAreaHeight }]}
                pointerEvents="box-none"
              >
                {barsByRow[rowIndex].map((bar) => (
                  <TouchableOpacity
                    key={`bar-${bar.event.id}-${rowIndex}-${bar.startCol}`}
                    style={[
                      styles.multiDayBar,
                      {
                        top: bar.lane * barLaneHeight,
                        height: barHeight,
                        left: bar.startCol * cellWidth + 2,
                        width: Math.max(0, bar.span * cellWidth - 4),
                        backgroundColor: getEventColor(bar.event, accent),
                      },
                      bar.continuesBefore && styles.barContinuesBefore,
                      bar.continuesAfter && styles.barContinuesAfter,
                    ]}
                    onPress={() => onSelectEvent?.(bar.event)}
                    disabled={!onSelectEvent}
                    accessibilityRole="button"
                    accessibilityLabel={`${bar.event.title}, multi-day event${
                      bar.continuesBefore ? ', continued from previous week' : ''
                    }${bar.continuesAfter ? ', continues next week' : ''}`}
                  >
                    <Text
                      style={[
                        styles.multiDayBarText,
                        { fontSize: smallFont, color: readableOnLoose(getEventColor(bar.event, accent)) },
                      ]}
                      numberOfLines={1}
                    >
                      {bar.continuesBefore ? `… ${bar.event.title}` : bar.event.title}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}

            {row.map((cell, colIndex) => {
              if (!cell.date || cell.day === null) {
                return (
                  <View
                    key={colIndex}
                    style={[styles.dayCell, { minHeight: rowHeight }]}
                  />
                )
              }

              const key = `${year}-${month}-${cell.day}`
              const dayEvents = eventsByDate[key] || []
              const singleDayEvents = singleDayByDate[key] || []
              const isToday = isSameDay(cell.date, today)
              const isSelected = isSameDay(cell.date, selectedDate)
              const eventCount = dayEvents.length

              return (
                <TouchableOpacity
                  key={colIndex}
                  style={[
                    styles.dayCell,
                    { minHeight: rowHeight },
                    isToday && [styles.roundedCell, { backgroundColor: colors.primaryLight }],
                    isSelected && [styles.roundedCell, { backgroundColor: colors.primarySelected }],
                  ]}
                  onPress={() => onSelectDate(cell.date!)}
                  onLongPress={() => onQuickCreate(cell.date!)}
                  accessibilityLabel={formatDateLabel(cell.date, eventCount)}
                  accessibilityRole="button"
                  activeOpacity={0.7}
                >
                  <Text
                    style={[
                      styles.dayNumber,
                      isToday && { color: accent, fontWeight: '700' },
                      isSelected && { color: accent, fontWeight: '700' },
                    ]}
                  >
                    {cell.day}
                  </Text>
                  {/* Push dots / chips clear of the bar lanes above them */}
                  {cellMode === 'chips' ? (
                    <View style={[styles.chipContainer, { marginTop: 2 + barAreaHeight }]}>
                      {singleDayEvents.slice(0, MAX_CELL_EVENTS).map((event) => (
                        <View
                          key={event.id}
                          style={[
                            styles.titleChip,
                            { backgroundColor: getEventColor(event, accent) },
                          ]}
                        >
                          <Text
                            style={[
                              styles.titleChipText,
                              { color: readableOnLoose(getEventColor(event, accent)) },
                            ]}
                            numberOfLines={1}
                          >
                            {event.title}
                          </Text>
                        </View>
                      ))}
                    </View>
                  ) : (
                    <View style={[styles.dotContainer, { marginTop: 2 + barAreaHeight }]}>
                      {singleDayEvents.slice(0, MAX_CELL_EVENTS).map((event) => (
                        <View
                          key={event.id}
                          style={[
                            styles.eventDot,
                            { backgroundColor: getEventColor(event, accent) },
                          ]}
                        />
                      ))}
                    </View>
                  )}
                  {eventCount > MAX_CELL_EVENTS && (
                    <Text style={[styles.moreText, { fontSize: smallFont }]}>
                      +{eventCount - MAX_CELL_EVENTS}
                    </Text>
                  )}
                </TouchableOpacity>
              )
            })}
          </View>
        ))}
      </Animated.View>
      </View>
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
    paddingVertical: 12,
  },
  navButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  dayHeaders: {
    flexDirection: 'row',
    paddingHorizontal: 8,
  },
  dayHeaderCell: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 4,
  },
  dayHeaderText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  gridArea: {
    flex: 1,
  },
  weekRow: {
    flexDirection: 'row',
    paddingHorizontal: 8,
    position: 'relative',
  },
  multiDayBarContainer: {
    position: 'absolute',
    top: BAR_TOP_OFFSET,
    left: 8,
    right: 8,
    zIndex: 1,
  },
  multiDayBar: {
    position: 'absolute',
    borderRadius: 3,
    paddingHorizontal: 4,
    justifyContent: 'center',
  },
  barContinuesBefore: {
    borderTopLeftRadius: 0,
    borderBottomLeftRadius: 0,
  },
  barContinuesAfter: {
    borderTopRightRadius: 0,
    borderBottomRightRadius: 0,
  },
  multiDayBarText: {
    fontSize: 9,
    color: colors.textOnAccent,
    fontWeight: '600',
  },
  dayCell: {
    flex: 1,
    alignItems: 'center',
    paddingTop: 4,
    paddingBottom: 2,
  },
  roundedCell: {
    borderRadius: 8,
  },
  dayNumber: {
    fontSize: 14,
    fontWeight: '500',
    color: colors.textPrimary,
  },
  dotContainer: {
    flexDirection: 'row',
    gap: 2,
  },
  chipContainer: {
    alignSelf: 'stretch',
    paddingHorizontal: 3,
    gap: 2,
  },
  titleChip: {
    height: 16,
    borderRadius: 3,
    paddingHorizontal: 4,
    justifyContent: 'center',
  },
  titleChipText: {
    fontSize: 11,
    color: colors.textOnAccent,
    fontWeight: '600',
  },
  eventDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
  },
  moreText: {
    fontSize: 9,
    color: colors.textTertiary,
    marginTop: 1,
  },
})
