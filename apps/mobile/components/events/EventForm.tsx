import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { DateChipStrip } from '../ui/DateChipStrip'
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Switch,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  Alert,
  ActionSheetIOS,
  findNodeHandle,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useQuery } from '@tanstack/react-query'
import { getRepos } from '../../lib/db/client'
import { useAppTheme, readableOnLoose, MIN_TAP_TARGET, type Palette } from '../../theme'
import { useTimeFormat } from '../../hooks/useTimeFormat'
import { pickerInitialIds, toggleMemberId } from '../../lib/member-assign'
import { ScreenContainer } from '../layout/ScreenContainer'
import {
  addMinutesToTime,
  formatDateForInput,
  formatTimeForInput,
  roundTo5Min,
} from '@skylite/shared'
import { DURATION_OPTIONS } from '@skylite/shared'
import type { EditMode } from '@skylite/shared'

interface Member {
  id: string
  name: string
  color: string | null
}

interface EventFormProps {
  /**
   * Accepts values straight off a typed database row, where a nullable column
   * is `string | null` rather than `string | undefined`. Every field below is
   * already coalesced before use.
   */
  initialValues?: {
    id?: string
    title?: string | null
    start_time?: string | null
    end_time?: string | null
    all_day?: boolean | null
    location?: string | null
    description?: string | null
    member_id?: string | null
    /** Every member (schema v4), primary first; falls back to member_id. */
    memberIds?: string[] | null
    color_override?: string | null
    recurrence_rule?: string | null
    reminder_minutes?: number | null
  }
  members: Member[]
  isRecurring?: boolean
  onSave: (values: Record<string, unknown>, editMode?: EditMode) => void
  onDelete?: (editMode?: EditMode) => void
  onCancel: () => void
}

const RECURRENCE_OPTIONS = [
  { value: null, label: 'None' },
  { value: 'RRULE:FREQ=DAILY', label: 'Daily' },
  { value: 'RRULE:FREQ=WEEKLY', label: 'Weekly' },
  { value: 'RRULE:FREQ=MONTHLY', label: 'Monthly' },
  { value: 'RRULE:FREQ=YEARLY', label: 'Yearly' },
]

const REMINDER_OPTIONS = [
  { value: null, label: 'None' },
  { value: 5, label: '5 minutes before' },
  { value: 10, label: '10 minutes before' },
  { value: 15, label: '15 minutes before' },
  { value: 30, label: '30 minutes before' },
  { value: 60, label: '1 hour before' },
]

function parseDate(iso: string): Date {
  return new Date(iso)
}

function formatDisplayDate(date: Date): string {
  const months = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ]
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  return `${days[date.getDay()]}, ${months[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`
}

export default function EventForm({
  initialValues,
  members,
  isRecurring,
  onSave,
  onDelete,
  onCancel,
}: EventFormProps) {
  const { accent, colors } = useAppTheme()
  const timeFmt = useTimeFormat()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const isEditing = !!initialValues?.id

  // Buttons that open the recurring-edit action sheet. On iPad the sheet is a
  // popover and needs an anchor view, or it appears detached from the tap.
  const saveButtonRef = useRef<View>(null)
  const deleteButtonRef = useRef<View>(null)

  const now = new Date()
  const defaultStartDate = formatDateForInput(now)
  const defaultStartTime = roundTo5Min(formatTimeForInput(now))
  const defaultEndResult = addMinutesToTime(defaultStartTime, 60)

  const [title, setTitle] = useState(initialValues?.title || '')
  const [allDay, setAllDay] = useState(initialValues?.all_day || false)
  const [startDate, setStartDate] = useState(
    initialValues?.start_time ? formatDateForInput(parseDate(initialValues.start_time)) : defaultStartDate
  )
  const [startTime, setStartTime] = useState(
    initialValues?.start_time ? roundTo5Min(formatTimeForInput(parseDate(initialValues.start_time))) : defaultStartTime
  )
  const [endDate, setEndDate] = useState(
    initialValues?.end_time ? formatDateForInput(parseDate(initialValues.end_time)) : defaultStartDate
  )
  const [endTime, setEndTime] = useState(
    initialValues?.end_time
      ? roundTo5Min(formatTimeForInput(parseDate(initialValues.end_time)))
      : defaultEndResult.time
  )
  const [location, setLocation] = useState(initialValues?.location || '')
  const [description, setDescription] = useState(initialValues?.description || '')
  // Every assigned member, primary first (schema v4: several members per event).
  const [memberIds, setMemberIds] = useState<string[]>(() =>
    // Soft-deleted members are not in the picker: leave them out of the state.
    initialValues ? pickerInitialIds(initialValues, initialValues.member_id, members) : []
  )
  const [recurrenceRule, setRecurrenceRule] = useState<string | null>(
    initialValues?.recurrence_rule || null
  )
  const [reminderMinutes, setReminderMinutes] = useState<number | null>(
    initialValues?.reminder_minutes ?? null
  )

  // A NEW event starts with the reminder lead from Settings (when reminders
  // are on) until the user picks one themselves; "None" stays available.
  const reminderTouched = useRef(false)
  const { data: notificationPrefs } = useQuery({
    queryKey: ['notification-prefs'],
    queryFn: async () => (await getRepos()).notificationPrefs.get(),
    enabled: !isEditing,
  })
  useEffect(() => {
    if (isEditing || reminderTouched.current || !notificationPrefs?.event_reminders) return
    if (initialValues?.reminder_minutes != null) return
    setReminderMinutes(notificationPrefs.event_reminder_minutes)
  }, [isEditing, notificationPrefs, initialValues?.reminder_minutes])

  // Picker state — only one open at a time to prevent overlap on small screens
  const [showStartTimePicker, setShowStartTimePicker] = useState(false)
  const [showEndTimePicker, setShowEndTimePicker] = useState(false)
  const [showStartDatePicker, setShowStartDatePicker] = useState(false)
  const [showEndDatePicker, setShowEndDatePicker] = useState(false)
  const [showRecurrencePicker, setShowRecurrencePicker] = useState(false)
  const [showReminderPicker, setShowReminderPicker] = useState(false)

  // Close all pickers except the one being toggled
  const togglePicker = useCallback((picker: string, currentValue: boolean) => {
    setShowStartTimePicker(picker === 'startTime' ? !currentValue : false)
    setShowEndTimePicker(picker === 'endTime' ? !currentValue : false)
    setShowStartDatePicker(picker === 'startDate' ? !currentValue : false)
    setShowEndDatePicker(picker === 'endDate' ? !currentValue : false)
    setShowRecurrencePicker(picker === 'recurrence' ? !currentValue : false)
    setShowReminderPicker(picker === 'reminder' ? !currentValue : false)
  }, [])

  const { timeOptions } = timeFmt
  const timeIntervals = useMemo(() => timeOptions(), [timeOptions])

  // Auto-bump end date on midnight crossing
  const handleDurationSelect = useCallback(
    (minutes: number) => {
      const result = addMinutesToTime(startTime, minutes)
      setEndTime(result.time)
      if (result.crossesMidnight) {
        const sd = new Date(startDate + 'T00:00:00')
        sd.setDate(sd.getDate() + 1)
        setEndDate(formatDateForInput(sd))
      } else {
        setEndDate(startDate)
      }
    },
    [startTime, startDate]
  )

  const handleStartTimeSelect = useCallback(
    (time: string) => {
      setStartTime(time)
      setShowStartTimePicker(false)
      // Recalculate end time with same duration
      const startMins = parseInt(startTime.split(':')[0]) * 60 + parseInt(startTime.split(':')[1])
      const endMins = parseInt(endTime.split(':')[0]) * 60 + parseInt(endTime.split(':')[1])
      let duration = endMins - startMins
      if (duration <= 0) duration = 60
      const result = addMinutesToTime(time, duration)
      setEndTime(result.time)
      if (result.crossesMidnight) {
        const sd = new Date(startDate + 'T00:00:00')
        sd.setDate(sd.getDate() + 1)
        setEndDate(formatDateForInput(sd))
      }
    },
    [startTime, endTime, startDate]
  )

  const handleEndTimeSelect = useCallback(
    (time: string) => {
      setEndTime(time)
      setShowEndTimePicker(false)

      // Picking an end time at or before the start time on the same day means
      // the user wants an overnight event — roll the end date forward rather
      // than leaving a range that ends before it begins.
      if (endDate === startDate) {
        const toMins = (t: string) => {
          const [h, m] = t.split(':').map(Number)
          return h * 60 + m
        }
        if (toMins(time) <= toMins(startTime)) {
          const sd = new Date(startDate + 'T00:00:00')
          sd.setDate(sd.getDate() + 1)
          setEndDate(formatDateForInput(sd))
        }
      }
    },
    [startDate, startTime, endDate]
  )

  const handleSave = useCallback(
    (editMode?: EditMode) => {
      if (!title.trim()) {
        Alert.alert('Title Required', 'Please enter an event title.')
        return
      }

      const startISO = allDay
        ? `${startDate}T00:00:00`
        : `${startDate}T${startTime}:00`
      const endISO = allDay
        ? `${endDate || startDate}T23:59:59`
        : `${endDate || startDate}T${endTime}:00`

      // Backstop: never let an event be saved that ends before it begins.
      // Downstream the calendar measures blocks from these two values, so a
      // reversed range renders as a negative-height sliver rather than an error.
      const startAt = new Date(startISO)
      const endAt = new Date(endISO)
      if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime())) {
        Alert.alert('Invalid Date', 'Please check the start and end date and time.')
        return
      }
      if (endAt.getTime() <= startAt.getTime()) {
        Alert.alert(
          'Invalid Time Range',
          'The event must end after it starts. Move the end date to the next day for an overnight event.'
        )
        return
      }

      onSave(
        {
          title: title.trim(),
          start_time: startISO,
          end_time: endISO,
          all_day: allDay,
          location: location.trim() || undefined,
          description: description.trim() || undefined,
          member_id: memberIds[0],
          memberIds,
          recurrence_rule: recurrenceRule || undefined,
          reminder_minutes: reminderMinutes || undefined,
        },
        editMode
      )
    },
    [title, allDay, startDate, startTime, endDate, endTime, location, description, memberIds, recurrenceRule, reminderMinutes, onSave]
  )

  const handleDelete = useCallback(
    (editMode?: EditMode) => {
      if (onDelete) onDelete(editMode)
    },
    [onDelete]
  )

  const showEditModePrompt = useCallback(
    (action: 'save' | 'delete') => {
      if (!isRecurring) {
        if (action === 'save') handleSave(undefined)
        else handleDelete(undefined)
        return
      }

      if (Platform.OS === 'ios') {
        const options =
          action === 'save'
            ? ['Edit this event only', 'This and following events', 'All events', 'Cancel']
            : ['Delete this event only', 'This and following events', 'All events', 'Cancel']

        const anchorRef = action === 'save' ? saveButtonRef : deleteButtonRef
        const anchor = Platform.isPad
          ? (findNodeHandle(anchorRef.current) ?? undefined)
          : undefined

        ActionSheetIOS.showActionSheetWithOptions(
          {
            options,
            destructiveButtonIndex: action === 'delete' ? 0 : undefined,
            cancelButtonIndex: 3,
            anchor,
          },
          (buttonIndex) => {
            const modes: EditMode[] = ['this', 'thisAndFollowing', 'all']
            if (buttonIndex < 3) {
              if (action === 'save') handleSave(modes[buttonIndex])
              else handleDelete(modes[buttonIndex])
            }
          }
        )
      } else {
        // Android: use Alert
        Alert.alert(
          action === 'save' ? 'Edit Recurring Event' : 'Delete Recurring Event',
          'How would you like to apply this change?',
          [
            { text: 'This event only', onPress: () => action === 'save' ? handleSave('this') : handleDelete('this') },
            { text: 'This and following', onPress: () => action === 'save' ? handleSave('thisAndFollowing') : handleDelete('thisAndFollowing') },
            { text: 'All events', onPress: () => action === 'save' ? handleSave('all') : handleDelete('all') },
            { text: 'Cancel', style: 'cancel' },
          ]
        )
      }
    },
    [isRecurring, handleSave, handleDelete]
  )

  const recurrenceLabel = useMemo(() => {
    const opt = RECURRENCE_OPTIONS.find((o) => o.value === recurrenceRule)
    return opt?.label || 'None'
  }, [recurrenceRule])

  const reminderLabel = useMemo(() => {
    const opt = REMINDER_OPTIONS.find((o) => o.value === reminderMinutes)
    return opt?.label || 'None'
  }, [reminderMinutes])

  return (
    <AndroidKeyboardAvoider>
    <ScreenContainer variant="form" style={styles.container}>
      {/* On iOS the scroll view insets itself for the keyboard, which stays
          correct inside an iPad pageSheet where a fixed KeyboardAvoidingView
          offset does not. Android keeps the KeyboardAvoidingView below. */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
      >
        {/* Title */}
        <View style={styles.field}>
          <Text style={styles.label}>Title</Text>
          <TextInput
            style={styles.textInput}
            value={title}
            onChangeText={setTitle}
            placeholder="Event title"
            placeholderTextColor={colors.placeholder}
            accessibilityLabel="Event title"
            autoFocus={!isEditing}
          />
        </View>

        {/* All Day Switch */}
        <View style={styles.switchRow}>
          <Text style={styles.label}>All Day</Text>
          <Switch
            value={allDay}
            onValueChange={setAllDay}
            accessibilityLabel="All day event"
          />
        </View>

        {/* Start Date */}
        <View style={styles.field}>
          <Text style={styles.label}>Start Date</Text>
          <TouchableOpacity
            style={styles.pickerButton}
            onPress={() => togglePicker('startDate', showStartDatePicker)}
            accessibilityLabel={`Start date: ${formatDisplayDate(new Date(startDate + 'T00:00:00'))}`}
            accessibilityRole="button"
            accessibilityState={{ expanded: showStartDatePicker }}
          >
            <Text style={styles.pickerButtonText}>
              {formatDisplayDate(new Date(startDate + 'T00:00:00'))}
            </Text>
          </TouchableOpacity>
          {showStartDatePicker && (
            <DateChipStrip
              anchor={formatDateForInput(new Date())}
              daysBefore={7}
              value={startDate}
              onChange={(val) => { setStartDate(val); setShowStartDatePicker(false) }}
            />
          )}
        </View>

        {/* Start Time (if not all-day) */}
        {!allDay && (
          <View style={styles.field}>
            <Text style={styles.label}>Start Time</Text>
            <TouchableOpacity
              style={styles.pickerButton}
              onPress={() => togglePicker('startTime', showStartTimePicker)}
              accessibilityLabel={`Start time: ${timeFmt.formatHHmm(startTime)}`}
              accessibilityRole="button"
              accessibilityState={{ expanded: showStartTimePicker }}
            >
              <Text style={styles.pickerButtonText}>{timeFmt.formatHHmm(startTime)}</Text>
            </TouchableOpacity>
            {showStartTimePicker && (
              <ScrollView style={styles.timePickerScroll} nestedScrollEnabled>
                {timeIntervals.map((interval) => {
                  const selected = interval.value === startTime
                  return (
                    <TouchableOpacity
                      key={interval.value}
                      style={[
                        styles.timeOption,
                        selected && { backgroundColor: colors.primaryLight },
                      ]}
                      onPress={() => handleStartTimeSelect(interval.value)}
                      accessibilityRole="button"
                      accessibilityLabel={`Start at ${interval.label}`}
                      accessibilityState={{ selected }}
                    >
                      <Text style={[styles.timeOptionText, selected && { color: accent, fontWeight: '600' }]}>
                        {interval.label}
                      </Text>
                    </TouchableOpacity>
                  )
                })}
              </ScrollView>
            )}
          </View>
        )}

        {/* End Date — previously unreachable: the picker state existed but no
            control ever opened it, so overnight and multi-day events could not
            be expressed at all. */}
        <View style={styles.field}>
          <Text style={styles.label}>End Date</Text>
          <TouchableOpacity
            style={styles.pickerButton}
            onPress={() => togglePicker('endDate', showEndDatePicker)}
            accessibilityLabel={`End date: ${formatDisplayDate(new Date((endDate || startDate) + 'T00:00:00'))}`}
            accessibilityRole="button"
            accessibilityState={{ expanded: showEndDatePicker }}
          >
            <Text style={styles.pickerButtonText}>
              {formatDisplayDate(new Date((endDate || startDate) + 'T00:00:00'))}
            </Text>
          </TouchableOpacity>
          {showEndDatePicker && (
            <DateChipStrip
              anchor={startDate}
              value={endDate}
              onChange={(val) => { setEndDate(val); setShowEndDatePicker(false) }}
            />
          )}
        </View>

        {/* End Time (if not all-day) */}
        {!allDay && (
          <View style={styles.field}>
            <Text style={styles.label}>End Time</Text>
            <TouchableOpacity
              style={styles.pickerButton}
              onPress={() => togglePicker('endTime', showEndTimePicker)}
              accessibilityLabel={`End time: ${timeFmt.formatHHmm(endTime)}`}
              accessibilityRole="button"
              accessibilityState={{ expanded: showEndTimePicker }}
            >
              <Text style={styles.pickerButtonText}>{timeFmt.formatHHmm(endTime)}</Text>
            </TouchableOpacity>
            {showEndTimePicker && (
              <ScrollView style={styles.timePickerScroll} nestedScrollEnabled>
                {timeIntervals.map((interval) => {
                  const selected = interval.value === endTime
                  return (
                    <TouchableOpacity
                      key={interval.value}
                      style={[
                        styles.timeOption,
                        selected && { backgroundColor: colors.primaryLight },
                      ]}
                      onPress={() => handleEndTimeSelect(interval.value)}
                      accessibilityRole="button"
                      accessibilityLabel={`End at ${interval.label}`}
                      accessibilityState={{ selected }}
                    >
                      <Text style={[styles.timeOptionText, selected && { color: accent, fontWeight: '600' }]}>
                        {interval.label}
                      </Text>
                    </TouchableOpacity>
                  )
                })}
              </ScrollView>
            )}
          </View>
        )}

        {/* Duration Quick Select (if not all-day) */}
        {!allDay && (
          <View style={styles.field}>
            <Text style={styles.label}>Duration</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.durationRow}>
              {DURATION_OPTIONS.map((opt) => {
                const result = addMinutesToTime(startTime, opt.minutes)
                const isActive = endTime === result.time
                return (
                  <TouchableOpacity
                    key={opt.minutes}
                    style={[styles.durationChip, isActive && { backgroundColor: accent }]}
                    onPress={() => handleDurationSelect(opt.minutes)}
                    accessibilityLabel={`Set duration to ${opt.label}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isActive }}
                  >
                    <Text style={[styles.durationChipText, isActive && styles.durationChipTextActive]}>
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                )
              })}
            </ScrollView>
          </View>
        )}

        {/* Location */}
        <View style={styles.field}>
          <Text style={styles.label}>Location</Text>
          <TextInput
            style={styles.textInput}
            value={location}
            onChangeText={setLocation}
            placeholder="Add location"
            placeholderTextColor={colors.placeholder}
            accessibilityLabel="Event location"
          />
        </View>

        {/* Member Picker: several members can share one event */}
        {members.length > 0 && (
          <View style={styles.field}>
            <Text style={styles.label}>Assign To</Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.memberRow}
              accessibilityLabel="Assign to, choose one or more members"
            >
              <TouchableOpacity
                style={[
                  styles.memberAvatar,
                  { backgroundColor: colors.surfaceSecondary },
                  memberIds.length === 0 && [styles.memberAvatarActive, { borderColor: accent }],
                ]}
                onPress={() => setMemberIds([])}
                accessibilityLabel="Nobody, no member assigned"
                accessibilityRole="button"
                accessibilityState={{ selected: memberIds.length === 0 }}
              >
                <Ionicons name="person-outline" size={20} color={colors.textSecondary} />
              </TouchableOpacity>
              {members.map((member) => {
                const on = memberIds.includes(member.id)
                return (
                  <TouchableOpacity
                    key={member.id}
                    style={[
                      styles.memberAvatar,
                      { backgroundColor: member.color || accent },
                      on && [styles.memberAvatarActive, { borderColor: accent }],
                    ]}
                    onPress={() => setMemberIds((ids) => toggleMemberId(ids, member.id))}
                    accessibilityLabel={`Assign to ${member.name}`}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                  >
                    <Text style={[styles.memberInitialText, { color: readableOnLoose(member.color || accent) }]}>
                      {member.name.charAt(0).toUpperCase()}
                    </Text>
                    {on ? (
                      <View style={[styles.memberCheck, { backgroundColor: accent, borderColor: colors.surface }]}>
                        <Ionicons name="checkmark" size={10} color={readableOnLoose(accent)} />
                      </View>
                    ) : null}
                  </TouchableOpacity>
                )
              })}
            </ScrollView>
          </View>
        )}

        {/* Recurrence */}
        <View style={styles.field}>
          <Text style={styles.label}>Repeat</Text>
          <TouchableOpacity
            style={styles.pickerButton}
            onPress={() => togglePicker('recurrence', showRecurrencePicker)}
            accessibilityLabel={`Repeat: ${recurrenceLabel}`}
            accessibilityRole="button"
            accessibilityState={{ expanded: showRecurrencePicker }}
          >
            <Text style={styles.pickerButtonText}>{recurrenceLabel}</Text>
          </TouchableOpacity>
          {showRecurrencePicker && (
            <View style={styles.optionsList}>
              {RECURRENCE_OPTIONS.map((opt) => {
                const selected = recurrenceRule === opt.value
                return (
                  <TouchableOpacity
                    key={opt.label}
                    style={[styles.optionItem, selected && { backgroundColor: colors.primaryLight }]}
                    onPress={() => {
                      setRecurrenceRule(opt.value)
                      setShowRecurrencePicker(false)
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`Repeat ${opt.label}`}
                    accessibilityState={{ selected }}
                  >
                    <Text style={[styles.optionItemText, selected && { color: accent, fontWeight: '600' }]}>
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                )
              })}
            </View>
          )}
        </View>

        {/* Reminder */}
        <View style={styles.field}>
          <Text style={styles.label}>Reminder</Text>
          <TouchableOpacity
            style={styles.pickerButton}
            onPress={() => togglePicker('reminder', showReminderPicker)}
            accessibilityLabel={`Reminder: ${reminderLabel}`}
            accessibilityRole="button"
            accessibilityState={{ expanded: showReminderPicker }}
          >
            <Text style={styles.pickerButtonText}>{reminderLabel}</Text>
          </TouchableOpacity>
          {showReminderPicker && (
            <View style={styles.optionsList}>
              {REMINDER_OPTIONS.map((opt) => {
                const selected = reminderMinutes === opt.value
                return (
                  <TouchableOpacity
                    key={opt.label}
                    style={[styles.optionItem, selected && { backgroundColor: colors.primaryLight }]}
                    onPress={() => {
                      reminderTouched.current = true
                      setReminderMinutes(opt.value)
                      setShowReminderPicker(false)
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`Reminder ${opt.label}`}
                    accessibilityState={{ selected }}
                  >
                    <Text style={[styles.optionItemText, selected && { color: accent, fontWeight: '600' }]}>
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                )
              })}
            </View>
          )}
        </View>

        {/* Description */}
        <View style={styles.field}>
          <Text style={styles.label}>Description</Text>
          <TextInput
            style={[styles.textInput, styles.textArea]}
            value={description}
            onChangeText={setDescription}
            placeholder="Add description"
            placeholderTextColor={colors.placeholder}
            multiline
            numberOfLines={4}
            accessibilityLabel="Event description"
          />
        </View>

        {/* Action Buttons */}
        <View style={styles.actions}>
          <TouchableOpacity
            ref={saveButtonRef}
            style={[styles.saveButton, { backgroundColor: accent }]}
            onPress={() => isRecurring ? showEditModePrompt('save') : handleSave(undefined)}
            accessibilityLabel="Save event"
            accessibilityRole="button"
          >
            <Text style={styles.saveButtonText}>{isEditing ? 'Update' : 'Create'} Event</Text>
          </TouchableOpacity>

          {isEditing && onDelete && (
            <TouchableOpacity
              ref={deleteButtonRef}
              style={styles.deleteButton}
              onPress={() => {
                Alert.alert(
                  'Delete Event',
                  'Are you sure you want to delete this event?',
                  [
                    { text: 'Cancel', style: 'cancel' },
                    {
                      text: 'Delete',
                      style: 'destructive',
                      onPress: () => isRecurring ? showEditModePrompt('delete') : handleDelete(undefined),
                    },
                  ]
                )
              }}
              accessibilityLabel="Delete event"
              accessibilityRole="button"
            >
              <Text style={styles.deleteButtonText}>Delete Event</Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            style={styles.cancelButton}
            onPress={onCancel}
            accessibilityLabel="Cancel"
            accessibilityRole="button"
          >
            <Text style={styles.cancelButtonText}>Cancel</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </ScreenContainer>
    </AndroidKeyboardAvoider>
  )
}

/**
 * Android only: with edge-to-edge (the SDK 54 default) adjustResize does not
 * shrink a Modal, so the form still needs a KeyboardAvoidingView there. iOS
 * renders the children unwrapped and relies on automaticallyAdjustKeyboardInsets.
 */
const keyboardAvoiderStyles = StyleSheet.create({
  root: { flex: 1 },
})

function AndroidKeyboardAvoider({ children }: { children: React.ReactNode }) {
  if (Platform.OS !== 'android') return <>{children}</>
  return (
    <KeyboardAvoidingView style={keyboardAvoiderStyles.root} behavior="height" keyboardVerticalOffset={100}>
      {children}
    </KeyboardAvoidingView>
  )
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  scroll: {
    flex: 1,
  },
  // ScreenContainer supplies the side padding.
  scrollContent: {
    paddingTop: 16,
    paddingBottom: 40,
  },
  field: {
    marginBottom: 16,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.textPrimary,
    marginBottom: 6,
  },
  textInput: {
    borderWidth: 1,
    borderColor: colors.borderInput,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    color: colors.textPrimary,
    backgroundColor: colors.background,
  },
  textArea: {
    minHeight: 80,
    textAlignVertical: 'top',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
    paddingVertical: 4,
  },
  pickerButton: {
    borderWidth: 1,
    borderColor: colors.borderInput,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: colors.background,
    minHeight: 44,
    justifyContent: 'center',
  },
  pickerButtonText: {
    fontSize: 15,
    color: colors.textPrimary,
  },
  timePickerScroll: {
    maxHeight: 160,
    marginTop: 8,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
  },
  timeOption: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderLight,
    minHeight: 44,
    justifyContent: 'center',
  },
  timeOptionText: {
    fontSize: 15,
    color: colors.textSecondary,
  },
  durationRow: {
    flexDirection: 'row',
  },
  durationChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: colors.surfaceSecondary,
    marginRight: 8,
    minHeight: MIN_TAP_TARGET,
    justifyContent: 'center',
  },
  durationChipText: {
    fontSize: 13,
    color: colors.textSecondary,
    fontWeight: '500',
  },
  durationChipTextActive: {
    color: colors.textOnAccent,
    fontWeight: '600',
  },
  memberRow: {
    flexDirection: 'row',
  },
  memberAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  memberAvatarActive: {
    borderWidth: 3,
  },
  memberInitialText: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.textOnAccent,
  },
  memberCheck: {
    position: 'absolute',
    right: -4,
    bottom: -4,
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionsList: {
    marginTop: 8,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    overflow: 'hidden',
  },
  optionItem: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderLight,
    minHeight: 44,
    justifyContent: 'center',
  },
  optionItemText: {
    fontSize: 15,
    color: colors.textSecondary,
  },
  actions: {
    marginTop: 24,
    gap: 12,
  },
  saveButton: {
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    minHeight: 48,
    justifyContent: 'center',
  },
  saveButtonText: {
    color: colors.textOnAccent,
    fontSize: 16,
    fontWeight: '600',
  },
  deleteButton: {
    backgroundColor: colors.dangerLight,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    minHeight: 48,
    justifyContent: 'center',
  },
  deleteButtonText: {
    color: colors.dangerText,
    fontSize: 16,
    fontWeight: '600',
  },
  cancelButton: {
    paddingVertical: 14,
    alignItems: 'center',
    minHeight: 48,
    justifyContent: 'center',
  },
  cancelButtonText: {
    color: colors.textSecondary,
    fontSize: 16,
  },
})
