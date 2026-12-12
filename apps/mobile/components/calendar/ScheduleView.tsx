import React, { useMemo, useCallback } from 'react'
import {
  View,
  Text,
  TouchableOpacity,
  SectionList,
  StyleSheet,
  ActivityIndicator,
} from 'react-native'
import { useAppTheme, type Palette } from '../../theme'
import { MemberAvatarStack } from '../household/MemberAvatarStack'
import { useTimeFormat } from '../../hooks/useTimeFormat'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { calendarFontSize, eventsOnDay } from '../../lib/calendar-layout'

interface CalendarEvent {
  id: string
  title: string
  start_time: string
  end_time?: string
  all_day?: boolean
  location?: string
  color_override?: string
  members?: { name: string; color: string } | null
  /** Every member (schema v4), primary first. */
  assignees?: { id: string; name: string; color: string }[]
  isSynced?: boolean
}

interface ScheduleViewProps {
  events: CalendarEvent[]
  selectedDate: Date
  onSelectEvent: (event: CalendarEvent) => void
  onLoadMore?: () => void
  isLoadingMore?: boolean
  /** Show only the selected day (used beside the month grid on wide screens). */
  singleDay?: boolean
  /** Household timezone, used by `singleDay` to match the month grid's days. */
  householdTimezone?: string
}

function getEventColor(event: CalendarEvent, fallback: string): string {
  return event.color_override || event.members?.color || fallback
}

/**
 * Local YYYY-MM-DD key for a Date.
 *
 * Section keys, `isToday` and the grouping key must all be derived the same
 * way. `start_time.slice(0, 10)` reads the *UTC* date out of the stored ISO
 * string, so at UTC-8 an event at 2026-01-15T03:30:00Z (local Jan 14, 7:30 PM)
 * grouped under "2026-01-15" while its section key was "2026-01-14" — every
 * evening event landed in tomorrow's section.
 */
function toLocalDateKey(date: Date): string {
  const y = date.getFullYear()
  const m = (date.getMonth() + 1).toString().padStart(2, '0')
  const d = date.getDate().toString().padStart(2, '0')
  return `${y}-${m}-${d}`
}

function formatSectionDate(dateStr: string): string {
  const date = new Date(dateStr + 'T00:00:00')
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ]
  return `${days[date.getDay()]}, ${months[date.getMonth()]} ${date.getDate()}`
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

function isToday(dateStr: string): boolean {
  const date = new Date(dateStr + 'T00:00:00')
  return isSameDay(date, new Date())
}

interface Section {
  title: string
  dateKey: string
  data: CalendarEvent[]
}

export default function ScheduleView({
  events,
  selectedDate,
  onSelectEvent,
  onLoadMore,
  isLoadingMore,
  singleDay = false,
  householdTimezone,
}: ScheduleViewProps) {
  const { accent, colors } = useAppTheme()
  const timeFmt = useTimeFormat()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const { breakpoint: bp } = useBreakpoint()
  const badgeFont = calendarFontSize(10, bp)

  const sections: Section[] = useMemo(() => {
    if (singleDay) {
      // Same household-timezone day test as the month grid, so the pane lists
      // exactly what the selected cell shows, multi-day spans included.
      const key = toLocalDateKey(selectedDate)
      const dayEvents = eventsOnDay(events, selectedDate, householdTimezone)
      return [
        {
          title: formatSectionDate(key),
          dateKey: key,
          data: dayEvents.length > 0 ? dayEvents : [{ id: `empty-${key}`, title: '', start_time: key, _empty: true } as CalendarEvent & { _empty: boolean }],
        },
      ]
    }

    // Group events by date
    const grouped: Record<string, CalendarEvent[]> = {}

    for (const event of events) {
      const start = new Date(event.start_time)
      if (Number.isNaN(start.getTime())) continue
      // All-day events are stored at local midnight; timed events need the
      // local calendar day, not the UTC one.
      const date = toLocalDateKey(start)
      if (!grouped[date]) grouped[date] = []
      grouped[date].push(event)
    }

    // Build sections with dates over a range, showing empty days too
    const startDate = new Date(selectedDate)
    startDate.setDate(startDate.getDate() - 1)
    const endDate = new Date(selectedDate)
    endDate.setDate(endDate.getDate() + 30)

    const result: Section[] = []
    const cursor = new Date(startDate)

    while (cursor <= endDate) {
      const key = toLocalDateKey(cursor)
      const dayEvents = grouped[key] || []
      result.push({
        title: formatSectionDate(key),
        dateKey: key,
        data: dayEvents.length > 0 ? dayEvents : [{ id: `empty-${key}`, title: '', start_time: key, _empty: true } as CalendarEvent & { _empty: boolean }],
      })
      cursor.setDate(cursor.getDate() + 1)
    }

    return result
  }, [events, selectedDate, singleDay, householdTimezone])

  const renderSectionHeader = useCallback(
    ({ section }: { section: Section }) => {
      const today = isToday(section.dateKey)
      return (
        <View
          style={[styles.sectionHeader, today && { backgroundColor: colors.primaryLight }]}
        >
          <Text style={[styles.sectionHeaderText, today && { color: accent }]}>
            {section.title}
          </Text>
          {today && (
            <View style={[styles.todayBadge, { backgroundColor: accent }]}>
              <Text style={[styles.todayBadgeText, { fontSize: badgeFont }]}>Today</Text>
            </View>
          )}
        </View>
      )
    },
    [accent, colors.primaryLight, badgeFont, styles]
  )

  const eventTimes = useCallback(
    (event: CalendarEvent): string => {
      if (event.all_day) return 'All day'
      return timeFmt.formatTimeRange(new Date(event.start_time), event.end_time ? new Date(event.end_time) : null)
    },
    [timeFmt]
  )

  const renderItem = useCallback(
    ({ item }: { item: CalendarEvent & { _empty?: boolean } }) => {
      if (item._empty) {
        return (
          <View style={styles.emptyItem}>
            <Text style={styles.emptyText}>No events</Text>
          </View>
        )
      }

      const event = item
      return (
        <TouchableOpacity
          style={styles.eventItem}
          onPress={() => onSelectEvent(event)}
          accessibilityLabel={`${event.title}, ${eventTimes(event)}${event.location ? `, at ${event.location}` : ''}${event.members?.name ? `, ${event.members.name}` : ''}`}
          accessibilityRole="button"
        >
          <View style={[styles.colorDot, { backgroundColor: getEventColor(event, accent) }]} />
          <View style={styles.eventContent}>
            <Text style={styles.eventTime}>{eventTimes(event)}</Text>
            <Text style={styles.eventTitle} numberOfLines={1}>{event.title}</Text>
            {event.location && (
              <Text style={styles.eventLocation} numberOfLines={1}>{event.location}</Text>
            )}
          </View>
          {event.assignees && event.assignees.length > 0 ? (
            <View style={styles.avatars}>
              <MemberAvatarStack members={event.assignees} size={28} />
            </View>
          ) : null}
        </TouchableOpacity>
      )
    },
    [onSelectEvent, accent, styles, eventTimes]
  )

  const renderFooter = useCallback(() => {
    if (!isLoadingMore) return null
    return (
      <View style={styles.loadingFooter}>
        <ActivityIndicator size="small" color={accent} />
      </View>
    )
  }, [isLoadingMore, accent, styles])

  return (
    <SectionList
      sections={sections}
      renderSectionHeader={renderSectionHeader}
      renderItem={renderItem}
      extraData={timeFmt.preference}
      keyExtractor={(item) => item.id}
      stickySectionHeadersEnabled
      onEndReached={onLoadMore}
      onEndReachedThreshold={0.5}
      ListFooterComponent={renderFooter}
      style={styles.container}
      contentContainerStyle={styles.contentContainer}
    />
  )
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  contentContainer: {
    paddingBottom: 80,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  sectionHeaderText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  todayBadge: {
    marginLeft: 8,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  todayBadgeText: {
    fontSize: 10,
    color: colors.textOnAccent,
    fontWeight: '700',
  },
  eventItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderLight,
    minHeight: 56,
  },
  colorDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    marginRight: 12,
  },
  eventContent: {
    flex: 1,
  },
  eventTime: {
    fontSize: 12,
    color: colors.textSecondary,
    marginBottom: 2,
  },
  eventTitle: {
    fontSize: 15,
    fontWeight: '500',
    color: colors.textPrimary,
  },
  eventLocation: {
    fontSize: 12,
    color: colors.textTertiary,
    marginTop: 2,
  },
  avatars: {
    marginLeft: 12,
  },
  emptyItem: {
    paddingHorizontal: 16,
    paddingVertical: 16,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 13,
    color: colors.textDisabled,
    fontStyle: 'italic',
  },
  loadingFooter: {
    paddingVertical: 20,
    alignItems: 'center',
  },
})
