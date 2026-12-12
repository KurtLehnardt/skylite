import { usePresented } from '../../../hooks/usePresented'
import React, { useState, useCallback, useMemo } from 'react'
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Modal,
  AccessibilityInfo,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import { formatDateForInput } from '@skylite/shared'
import { useHousehold } from '../../../contexts/HouseholdContext'
import { useAppTheme, type Palette } from '../../../theme'
import { useEventsQuery } from '../../../hooks/queries/useEventsQuery'
import { useCreateEvent } from '../../../hooks/mutations/useEventMutations'
import MonthView from '../../../components/calendar/MonthView'
import WeekView from '../../../components/calendar/WeekView'
import DayView from '../../../components/calendar/DayView'
import ScheduleView from '../../../components/calendar/ScheduleView'
import MemberFilterBar from '../../../components/calendar/MemberFilterBar'
import { useCalendarMemberFilter } from '../../../hooks/useCalendarMemberFilter'
import { effectiveSelection, filterEvents, filterSummary } from '../../../lib/calendar-filter'
import EventForm from '../../../components/events/EventForm'
import { TwoPane } from '../../../components/layout/TwoPane'
import { useBreakpoint } from '../../../hooks/useBreakpoint'
import { useLayoutWidth } from '../../../hooks/useLayoutWidth'
import {
  localDayStart,
  monthMasterWidth,
  monthQueryRange,
  selectedDayQueryRange,
  weekQueryRange,
} from '../../../lib/calendar-layout'

type CalendarViewType = 'month' | 'week' | 'day' | 'schedule'

const VIEW_TABS: { key: CalendarViewType; label: string }[] = [
  { key: 'month', label: 'Month' },
  { key: 'week', label: 'Week' },
  { key: 'day', label: 'Day' },
  { key: 'schedule', label: 'Schedule' },
]

function getWeekStart(date: Date): Date {
  const d = new Date(date)
  d.setDate(d.getDate() - d.getDay())
  d.setHours(0, 0, 0, 0)
  return d
}

export default function CalendarScreen() {
  const router = useRouter()
  const { household, members, currentMember } = useHousehold()
  const { accent, colors } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const { breakpoint: bp } = useBreakpoint()
  const [calendarWidth, onCalendarLayout] = useLayoutWidth()

  const [viewType, setViewType] = useState<CalendarViewType>('month')
  const [selectedDate, setSelectedDate] = useState(new Date())
  const [currentMonth, setCurrentMonth] = useState(new Date())
  const [currentWeekStart, setCurrentWeekStart] = useState(getWeekStart(new Date()))
  const [showEventForm, setShowEventForm] = useState(false)
  const eventFormVisible = usePresented(showEventForm)
  const [newEventDefaults, setNewEventDefaults] = useState<{
    start_time: string
    end_time: string
  } | null>(null)

  // Expanded (>= 900pt window): month grid beside the selected day's schedule.
  const splitMonth = bp === 'expanded' && viewType === 'month'

  // Compute date range for query based on view
  const dateRange = useMemo(() => {
    if (viewType === 'month') return monthQueryRange(currentMonth)
    if (viewType === 'week') return weekQueryRange(currentWeekStart)
    if (viewType === 'day') {
      const start = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate())
      const end = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate() + 1)
      return { start: localDayStart(start), end: localDayStart(end) }
    }
    // schedule: fetch 60 days
    const start = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate() - 1)
    const end = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate() + 60)
    return { start: localDayStart(start), end: localDayStart(end) }
  }, [viewType, currentMonth, currentWeekStart, selectedDate])

  const { data: fetchedEvents = [] } = useEventsQuery(dateRange.start, dateRange.end)

  // Member filter chips: the stored selection reduced to active members, so a
  // removed member can never hide the whole calendar.
  const { selected: storedFilter, toggle: toggleFilter, clear: clearFilter } = useCalendarMemberFilter()
  const activeMemberIds = useMemo(() => members.map((m) => m.id), [members])
  const filterSelection = useMemo(
    () => effectiveSelection(storedFilter, activeMemberIds),
    [storedFilter, activeMemberIds]
  )
  const events = useMemo(
    () => filterEvents(fetchedEvents, filterSelection, activeMemberIds),
    [fetchedEvents, filterSelection, activeMemberIds]
  )
  const announceFilter = useCallback(
    (next: readonly string[]) => {
      const names = members.filter((m) => next.includes(m.id)).map((m) => m.name)
      AccessibilityInfo.announceForAccessibility(filterSummary(names))
    },
    [members]
  )
  const handleToggleMember = useCallback(
    (memberId: string) => {
      toggleFilter(memberId)
      const base = filterSelection.includes(memberId)
        ? filterSelection.filter((id) => id !== memberId)
        : [...filterSelection, memberId]
      announceFilter(base)
    },
    [toggleFilter, filterSelection, announceFilter]
  )
  const handleClearFilter = useCallback(() => {
    clearFilter()
    announceFilter([])
  }, [clearFilter, announceFilter])

  // The split view's schedule pane shows the selected day, which may sit
  // outside the browsed month. Fetch just that day separately rather than
  // widening the month query. When the month already covers it, pass the
  // month range so React Query dedupes onto the same cache entry.
  const dayQueryRange = useMemo(
    () => (splitMonth ? selectedDayQueryRange(selectedDate, dateRange) : null),
    [splitMonth, selectedDate, dateRange]
  )
  const dayQuery = dayQueryRange ?? dateRange
  const { data: dayQueryEvents } = useEventsQuery(dayQuery.start, dayQuery.end)
  // ScheduleView (singleDay) filters these down to the selected day.
  const scheduleEvents = useMemo(
    () =>
      dayQueryRange
        ? filterEvents(dayQueryEvents ?? [], filterSelection, activeMemberIds)
        : events,
    [dayQueryRange, dayQueryEvents, filterSelection, activeMemberIds, events]
  )
  const createEvent = useCreateEvent()

  const handleSelectDate = useCallback((date: Date) => {
    setSelectedDate(date)
  }, [])

  const handleQuickCreate = useCallback((date: Date) => {
    setNewEventDefaults({
      start_time: `${formatDateForInput(date)}T09:00:00`,
      end_time: `${formatDateForInput(date)}T10:00:00`,
    })
    setShowEventForm(true)
  }, [])

  const handleCreateAtTime = useCallback((date: Date, hour: number, minute: number) => {
    const startDate = formatDateForInput(date)
    const startTime = `${hour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')}`
    const endHour = hour + 1
    const endTime = `${endHour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')}`
    setNewEventDefaults({
      start_time: `${startDate}T${startTime}:00`,
      end_time: `${startDate}T${endTime}:00`,
    })
    setShowEventForm(true)
  }, [])

  const handleSelectEvent = useCallback(
    (event: { id: string; isSynced?: boolean }) => {
      if (event.isSynced) return // Can't edit synced events
      router.push(`/event/${event.id}`)
    },
    [router]
  )

  const handleSaveNewEvent = useCallback(
    async (values: Record<string, unknown>) => {
      await createEvent.mutateAsync(values as Parameters<typeof createEvent.mutateAsync>[0])
      setShowEventForm(false)
      setNewEventDefaults(null)
    },
    [createEvent]
  )

  const handleJumpToToday = useCallback(() => {
    const today = new Date()
    setSelectedDate(today)
    setCurrentMonth(new Date(today.getFullYear(), today.getMonth(), 1))
    setCurrentWeekStart(getWeekStart(today))
  }, [])

  const handleMonthChange = useCallback((date: Date) => {
    setCurrentMonth(date)
  }, [])

  const handleWeekChange = useCallback((date: Date) => {
    setCurrentWeekStart(date)
  }, [])

  const handleDayChange = useCallback((date: Date) => {
    setSelectedDate(date)
  }, [])

  return (
    <SafeAreaView style={{ flex: 1 }} edges={['top']}>
    <View style={styles.container} accessible accessibilityLabel="Calendar screen">
      {/* View Switcher, capped at 480pt and centred on wide screens */}
      <View style={styles.viewSwitcherBar}>
      <View style={styles.viewSwitcher}>
        {VIEW_TABS.map((tab) => (
          <TouchableOpacity
            key={tab.key}
            style={[styles.viewTab, viewType === tab.key && { backgroundColor: accent }]}
            onPress={() => setViewType(tab.key)}
            accessibilityLabel={`${tab.label} view`}
            accessibilityRole="button"
            accessibilityState={{ selected: viewType === tab.key }}
          >
            <Text style={[styles.viewTabText, viewType === tab.key && [styles.viewTabTextActive, { color: colors.textOnAccent }]]}>
              {tab.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
      </View>

      {/* Member filter chips: All plus each active member; several can be on. */}
      <MemberFilterBar
        members={members}
        selected={filterSelection}
        currentMemberId={currentMember?.id}
        onToggle={handleToggleMember}
        onClear={handleClearFilter}
      />

      {/* Calendar View */}
      <View style={styles.calendarContainer} onLayout={onCalendarLayout}>
        {splitMonth && (
          <TwoPane
            masterWidth={monthMasterWidth(calendarWidth)}
            master={
              <MonthView
                events={events}
                selectedDate={selectedDate}
                onSelectDate={handleSelectDate}
                onQuickCreate={handleQuickCreate}
                onSelectEvent={handleSelectEvent}
                householdTimezone={household?.timezone}
                currentMonth={currentMonth}
                onMonthChange={handleMonthChange}
              />
            }
            detail={
              <ScheduleView
                events={scheduleEvents}
                selectedDate={selectedDate}
                onSelectEvent={handleSelectEvent}
                householdTimezone={household?.timezone}
                singleDay
              />
            }
          />
        )}
        {viewType === 'month' && !splitMonth && (
          <MonthView
            events={events}
            selectedDate={selectedDate}
            onSelectDate={handleSelectDate}
            onQuickCreate={handleQuickCreate}
            onSelectEvent={handleSelectEvent}
            householdTimezone={household?.timezone}
            currentMonth={currentMonth}
            onMonthChange={handleMonthChange}
          />
        )}
        {viewType === 'week' && (
          <WeekView
            events={events}
            onSelectEvent={handleSelectEvent}
            onCreateAtTime={handleCreateAtTime}
            currentWeekStart={currentWeekStart}
            onWeekChange={handleWeekChange}
          />
        )}
        {viewType === 'day' && (
          <DayView
            events={events}
            selectedDate={selectedDate}
            onSelectEvent={handleSelectEvent}
            onCreateAtTime={handleCreateAtTime}
            onDayChange={handleDayChange}
          />
        )}
        {viewType === 'schedule' && (
          <ScheduleView
            events={events}
            selectedDate={selectedDate}
            onSelectEvent={handleSelectEvent}
          />
        )}
      </View>

      {/* Today Button */}
      <TouchableOpacity
        style={[styles.todayButton, { borderColor: accent }]}
        onPress={handleJumpToToday}
        accessibilityLabel="Jump to today"
        accessibilityRole="button"
      >
        <Text style={[styles.todayButtonText, { color: accent }]}>Today</Text>
      </TouchableOpacity>

      {/* FAB - Create Event */}
      <TouchableOpacity
        style={[styles.fab, { backgroundColor: accent }]}
        onPress={() => {
          setNewEventDefaults(null)
          setShowEventForm(true)
        }}
        accessibilityLabel="Create new event"
        accessibilityRole="button"
      >
        <Text style={[styles.fabText, { color: colors.textOnAccent }]}>+</Text>
      </TouchableOpacity>

      {/* Event Form Modal */}
      <Modal
        visible={eventFormVisible}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setShowEventForm(false)}
      >
        <SafeAreaView style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>New Event</Text>
          </View>
          <EventForm
            initialValues={newEventDefaults || undefined}
            members={members.map((m) => ({
              id: m.id,
              name: m.name,
              color: m.color,
            }))}
            onSave={handleSaveNewEvent}
            onCancel={() => {
              setShowEventForm(false)
              setNewEventDefaults(null)
            }}
          />
        </SafeAreaView>
      </Modal>
    </View>
    </SafeAreaView>
  )
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  viewSwitcherBar: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  viewSwitcher: {
    flexDirection: 'row',
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 4,
  },
  viewTab: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
    backgroundColor: colors.surfaceSecondary,
    minHeight: 44,
    justifyContent: 'center',
  },
  viewTabText: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.textSecondary,
  },
  viewTabTextActive: {
    color: colors.textOnAccent,
    fontWeight: '600',
  },
  calendarContainer: {
    flex: 1,
  },
  todayButton: {
    position: 'absolute',
    bottom: 24,
    left: 20,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 8,
    minHeight: 44,
    justifyContent: 'center',
    elevation: 4,
    shadowColor: colors.black,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
  },
  todayButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
  fab: {
    position: 'absolute',
    bottom: 24,
    right: 20,
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 6,
    shadowColor: colors.black,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
  },
  fabText: {
    fontSize: 28,
    color: colors.textOnAccent,
    fontWeight: '400',
    lineHeight: 30,
  },
  modalContainer: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  modalHeader: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: colors.textPrimary,
  },
})
