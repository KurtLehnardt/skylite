import { usePresented } from '../../hooks/usePresented'
import React, { useState, useCallback, useMemo, useRef } from 'react'
import {
  Alert,
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  Modal,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getRepos } from '../../lib/db/client'
import { loadEventDetail } from '../../lib/event-series'
import { useHousehold } from '../../contexts/HouseholdContext'
import { useUpdateEvent, useDeleteEvent } from '../../hooks/mutations/useEventMutations'
import EventForm from '../../components/events/EventForm'
import { ScreenContainer } from '../../components/layout/ScreenContainer'
import { assignedIds, assigneesLabel, membersFor } from '../../lib/member-assign'
import { useTimeFormat } from '../../hooks/useTimeFormat'
import { useAppTheme, readableOnLoose, type Palette } from '../../theme'

function formatDate(iso: string): string {
  const d = new Date(iso)
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ]
  return `${days[d.getDay()]}, ${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`
}

function describeRecurrence(rule: string): string {
  if (rule.includes('DAILY')) return 'Repeats daily'
  if (rule.includes('WEEKLY')) return 'Repeats weekly'
  if (rule.includes('MONTHLY')) return 'Repeats monthly'
  if (rule.includes('YEARLY')) return 'Repeats yearly'
  return 'Repeats'
}

export default function EventDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const router = useRouter()
  const { members } = useHousehold()
  const { colors } = useAppTheme()
  const timeFmt = useTimeFormat()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const queryClient = useQueryClient()
  const updateEvent = useUpdateEvent()
  const deleteEvent = useDeleteEvent()

  const [showEditForm, setShowEditForm] = useState(false)
  const editFormVisible = usePresented(showEditForm)

  // `id` may be an occurrence id (`${seriesId}~${yyyymmddThhmmss}`): the
  // detail then shows that occurrence's own date and time.
  const { data: event, isLoading } = useQuery({
    queryKey: ['event', id],
    queryFn: async () => loadEventDetail(await getRepos(), id!),
    enabled: !!id,
  })

  // An occurrence or an edited single occurrence of a series offers the
  // this / this-and-following / all choice.
  const isRecurring = useMemo(() => {
    return !!event?.recurrence_rule || !!event?.series_id
  }, [event])

  // Every member of the event (schema v4), primary first.
  const assigned = useMemo(
    () => (event ? membersFor(assignedIds(event, event.member_id), members) : []),
    [event, members]
  )
  const memberInfo = assigned[0] ?? null

  const eventColor = useMemo(() => {
    return event?.color_override || memberInfo?.color || colors.primary
  }, [event, memberInfo, colors.primary])

  /*
   * `EventForm` fires `onSave` / `onDelete` without awaiting them, so nothing
   * downstream can observe a rejection. Both mutations can reject (a
   * validation error, or the event was deleted meanwhile). Unguarded, that
   * left the sheet open, skipped `router.back()` and told the user nothing.
   * Mirrors `app/settings/notifications.tsx`.
   */
  const submittingRef = useRef(false)

  const handleSaveEdit = useCallback(
    async (values: Record<string, unknown>, editMode?: string) => {
      if (!event || submittingRef.current) return
      submittingRef.current = true
      try {
        const result = await updateEvent.mutateAsync({
          ...values,
          id: event.id,
          editMode: editMode as 'this' | 'thisAndFollowing' | 'all' | undefined,
        })
        setShowEditForm(false)
        // Editing one occurrence (or splitting the series) gives the entry a
        // new id; follow it so the detail shows what was saved.
        if (result.id !== id) router.replace(`/event/${result.id}`)
        else queryClient.invalidateQueries({ queryKey: ['event', id] })
      } catch (err) {
        // Leave the sheet open so the edits are not lost on the way out.
        Alert.alert(
          'Could not save event',
          err instanceof Error ? err.message : 'Please try again.'
        )
      } finally {
        submittingRef.current = false
      }
    },
    [event, updateEvent, queryClient, id, router]
  )

  const handleDelete = useCallback(
    async (editMode?: string) => {
      if (!event || submittingRef.current) return
      submittingRef.current = true
      try {
        await deleteEvent.mutateAsync({
          id: event.id,
          editMode: editMode as 'this' | 'thisAndFollowing' | 'all' | undefined,
        })
        setShowEditForm(false)
        router.back()
      } catch (err) {
        Alert.alert(
          'Could not delete event',
          err instanceof Error ? err.message : 'Please try again.'
        )
      } finally {
        submittingRef.current = false
      }
    },
    [event, deleteEvent, router]
  )

  if (isLoading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    )
  }

  if (!event) {
    return (
      <View style={styles.loadingContainer}>
        <Text style={styles.errorText}>Event not found</Text>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => router.back()}
          accessibilityLabel="Go back"
          accessibilityRole="button"
        >
          <Text style={styles.backButtonText}>Go Back</Text>
        </TouchableOpacity>
      </View>
    )
  }

  return (
    <View style={styles.container}>
      <ScreenContainer variant="form" style={styles.content}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        {/* Color banner */}
        <View style={[styles.banner, { backgroundColor: eventColor }]}>
          <Text
            style={[styles.bannerTitle, { color: readableOnLoose(eventColor) }]}
            accessibilityRole="header"
          >
            {event.title}
          </Text>
        </View>

        {/* Date & Time */}
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Date</Text>
          <Text style={styles.sectionValue}>{formatDate(event.start_time)}</Text>
        </View>
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Time</Text>
          <Text style={styles.sectionValue}>
            {event.all_day
              ? 'All Day'
              : timeFmt.formatTimeRange(new Date(event.start_time), event.end_time ? new Date(event.end_time) : null)}
          </Text>
        </View>

        {/* Location */}
        {event.location && (
          <View style={styles.section}>
            <Text style={styles.sectionLabel}>Location</Text>
            <Text style={styles.sectionValue}>{event.location}</Text>
          </View>
        )}

        {/* Assigned member */}
        {assigned.length > 0 && (
          <View
            style={styles.section}
            accessible
            accessibilityLabel={assigneesLabel(assigned.map((m) => m.name))}
          >
            <Text style={styles.sectionLabel}>Assigned To</Text>
            {assigned.map((m) => (
              <View key={m.id} style={styles.memberRow}>
                <View style={[styles.memberDot, { backgroundColor: m.color || colors.primary }]} />
                <Text style={styles.sectionValue}>{m.name}</Text>
              </View>
            ))}
          </View>
        )}

        {/* Recurrence */}
        {event.recurrence_rule && (
          <View style={styles.section}>
            <Text style={styles.sectionLabel}>Recurrence</Text>
            <Text style={styles.sectionValue}>{describeRecurrence(event.recurrence_rule)}</Text>
          </View>
        )}

        {/* Reminder */}
        {event.reminder_minutes && (
          <View style={styles.section}>
            <Text style={styles.sectionLabel}>Reminder</Text>
            <Text style={styles.sectionValue}>
              {event.reminder_minutes >= 60
                ? `${event.reminder_minutes / 60} hour${event.reminder_minutes > 60 ? 's' : ''} before`
                : `${event.reminder_minutes} minutes before`}
            </Text>
          </View>
        )}

        {/* Description */}
        {event.description && (
          <View style={styles.section}>
            <Text style={styles.sectionLabel}>Description</Text>
            <Text style={styles.descriptionText}>{event.description}</Text>
          </View>
        )}

        {/* Action Buttons */}
        <View style={styles.actions}>
          <TouchableOpacity
            style={styles.editButton}
            onPress={() => setShowEditForm(true)}
            accessibilityLabel="Edit event"
            accessibilityRole="button"
          >
            <Text style={styles.editButtonText}>Edit Event</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
      </ScreenContainer>

      {/* Edit Modal */}
      <Modal
        visible={editFormVisible}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setShowEditForm(false)}
      >
        <SafeAreaView style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Edit Event</Text>
          </View>
          <EventForm
            initialValues={{
              id: event.id,
              title: event.title,
              start_time: event.start_time,
              end_time: event.end_time,
              all_day: event.all_day,
              location: event.location,
              description: event.description,
              member_id: event.member_id,
              memberIds: event.memberIds,
              color_override: event.color_override,
              recurrence_rule: event.recurrence_rule,
              reminder_minutes: event.reminder_minutes,
            }}
            members={members.map((m) => ({
              id: m.id,
              name: m.name,
              color: m.color,
            }))}
            isRecurring={isRecurring}
            onSave={handleSaveEdit}
            onDelete={handleDelete}
            onCancel={() => setShowEditForm(false)}
          />
        </SafeAreaView>
      </Modal>
    </View>
  )
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  errorText: {
    fontSize: 16,
    color: colors.textSecondary,
    marginBottom: 16,
  },
  backButton: {
    backgroundColor: colors.primary,
    borderRadius: 8,
    paddingHorizontal: 20,
    paddingVertical: 10,
    minHeight: 44,
    justifyContent: 'center',
  },
  backButtonText: {
    color: colors.textOnAccent,
    fontSize: 15,
    fontWeight: '600',
  },
  // Content sits flush to the capped column; sections carry their own padding.
  content: {
    paddingHorizontal: 0,
    backgroundColor: colors.surface,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: 40,
  },
  banner: {
    paddingHorizontal: 20,
    paddingVertical: 24,
    paddingTop: 16,
  },
  bannerTitle: {
    fontSize: 24,
    fontWeight: '700',
    color: colors.textOnAccent,
  },
  section: {
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderLight,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.textTertiary,
    marginBottom: 4,
    textTransform: 'uppercase',
  },
  sectionValue: {
    fontSize: 16,
    color: colors.textPrimary,
  },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  memberDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
  },
  descriptionText: {
    fontSize: 15,
    color: colors.textSecondary,
    lineHeight: 22,
  },
  actions: {
    padding: 20,
    gap: 12,
  },
  editButton: {
    backgroundColor: colors.primary,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    minHeight: 48,
    justifyContent: 'center',
  },
  editButtonText: {
    color: colors.textOnAccent,
    fontSize: 16,
    fontWeight: '600',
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
