import React, { useMemo, useRef, useState } from 'react'
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Alert,
  ActivityIndicator,
} from 'react-native'
import { useHousehold, Member } from '../../contexts/HouseholdContext'
import { AddMemberModal } from '../../components/household/AddMemberModal'
import { ParentalLock } from '../../components/ParentalLock'
import { isAdminMember } from '../../lib/pin-guard'
import { PinNoticeBanner } from '../../components/PinNoticeBanner'
import { getRepos } from '../../lib/db/client'
import type { Patch } from '../../lib/db/repos/types'
import type { HouseholdRecord } from '../../lib/db/rows'
import { deviceTimeZone } from '../../lib/wallclock'
import { useAppTheme } from '../../theme'
import { ScreenContainer } from '../../components/layout/ScreenContainer'
import { useTwoPane } from '../../components/layout/TwoPane'
import { useSyncedForm } from '../../hooks/useSyncedForm'
import { changedFields } from '../../lib/form-sync'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { usePaneWidth } from '../../components/layout/PaneWidthContext'
import { breakpoint as breakpointFor } from '../../lib/layout'

const TIMEZONE_OPTIONS = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Phoenix',
  'America/Anchorage',
  'Pacific/Honolulu',
  'Europe/London',
  'Europe/Paris',
  'Asia/Tokyo',
]

const DURATION_OPTIONS = [15, 30, 45, 60, 90, 120]

export default function HouseholdSettingsScreen() {
  const { household, members, currentMember, isAdmin } = useHousehold()
  const { accent, colors } = useAppTheme()
  const { width: windowWidth } = useBreakpoint()
  // Chips wrap from medium up; compact keeps the horizontal scroller.
  const wrapChips = breakpointFor(usePaneWidth() ?? windowWidth) !== 'compact'
  const { isSplit } = useTwoPane()
  const serverDuration =
    ((household?.settings as Record<string, unknown> | null)?.default_event_duration as
      | number
      | undefined) ?? 60
  // Follows local household updates while the form is clean; keeps the
  // user's edits while it is dirty.
  const serverValues = useMemo(
    () => ({
      name: household?.name ?? '',
      timezone: household?.timezone ?? deviceTimeZone(),
      defaultDuration: serverDuration,
    }),
    [household?.name, household?.timezone, serverDuration]
  )
  const { values, base, set, saved, dirty: hasChanges } = useSyncedForm(serverValues)
  const { name, timezone, defaultDuration } = values
  const setName = (v: string) => set({ name: v })
  const setTimezone = (v: string) => set({ timezone: v })
  const setDefaultDuration = (v: number) => set({ defaultDuration: v })
  const [saving, setSaving] = useState(false)
  const [showAddForm, setShowAddForm] = useState(false)
  // What the parental lock is guarding right now (null = lock closed). Every
  // admin action goes through it, and the role is re-checked when the action
  // runs (memberRef), not only by hiding its button.
  const [lockIntent, setLockIntent] = useState<
    { type: 'add' } | { type: 'save' } | { type: 'remove'; member: Member } | null
  >(null)
  const memberRef = useRef(currentMember)
  memberRef.current = currentMember
  const adminNow = () => isAdminMember(memberRef.current)
  const requestAdmin = (intent: NonNullable<typeof lockIntent>) => {
    if (adminNow()) setLockIntent(intent)
  }
  // The stored zone may be one the short list does not offer (set from the
  // device at onboarding); keep it selectable.
  const timezoneOptions = useMemo(() => {
    const extra = [household?.timezone, timezone].filter(
      (tz): tz is string => !!tz && !TIMEZONE_OPTIONS.includes(tz)
    )
    return [...new Set(extra), ...TIMEZONE_OPTIONS]
  }, [household?.timezone, timezone])

  const handleSave = async () => {
    if (!adminNow()) return
    if (!household || !name.trim()) {
      Alert.alert('Error', 'Household name is required.')
      return
    }

    // Send only what the user changed, so fields another admin changed in
    // the meantime are not overwritten with stale local values.
    const changes = changedFields(base, { ...values, name: name.trim() })
    // Show the trimmed name so the form is clean once the save lands.
    set({ name: name.trim() })
    if (Object.keys(changes).length === 0) return

    setSaving(true)

    const patch: Patch<HouseholdRecord> = {}
    if (changes.name !== undefined) patch.name = changes.name
    if (changes.timezone !== undefined) patch.timezone = changes.timezone
    // Merged into the stored settings (json_patch), so other keys are kept.
    if (changes.defaultDuration !== undefined) {
      patch.settings = { default_event_duration: changes.defaultDuration }
    }

    try {
      // The repo emits on the db bus, which refreshes HouseholdContext.
      const repos = await getRepos()
      const updated = await repos.households.update(patch)
      if (!updated) throw new Error('No household found.')
      saved(changes)
      Alert.alert('Saved', 'Household settings updated.')
    } catch (err) {
      Alert.alert(
        'Could not save settings',
        err instanceof Error ? err.message : 'Please try again.'
      )
    } finally {
      setSaving(false)
    }
  }

  const roleLabel = (role: string) => {
    switch (role) {
      case 'admin':
        return 'Admin'
      case 'child':
        return 'Child'
      default:
        return 'Member'
    }
  }

  const roleColor = (role: string) => {
    switch (role) {
      case 'admin':
        return accent
      case 'child':
        return colors.warning
      default:
        return colors.success
    }
  }

  const confirmRemove = (member: Member) => {
    Alert.alert(
      `Remove ${member.name}?`,
      'Their profile is hidden from the household. Completed tasks and earned stars are kept.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            if (!adminNow()) return
            try {
              const repos = await getRepos()
              await repos.members.softDelete(member.id)
            } catch (err) {
              Alert.alert(
                'Could not remove member',
                err instanceof Error ? err.message : 'Please try again.'
              )
            }
          },
        },
      ]
    )
  }

  const renderMember = ({ item }: { item: Member }) => (
    <View style={styles.memberRow}>
      <View
        style={styles.memberMain}
        accessible
        accessibilityLabel={`${item.name}, ${roleLabel(item.role)}`}
      >
        <View style={[styles.memberAvatar, { backgroundColor: item.color ?? colors.textTertiary }]}>
          <Text style={styles.memberInitial}>{(item.name.trim()[0] ?? '?').toUpperCase()}</Text>
        </View>
        <View style={styles.memberInfo}>
          <Text style={styles.memberName}>
            {item.name}
            {item.id === currentMember?.id ? ' (You)' : ''}
          </Text>
        </View>
        <View style={[styles.roleBadge, { backgroundColor: roleColor(item.role) + '20' }]}>
          <Text style={[styles.roleText, { color: roleColor(item.role) }]}>
            {roleLabel(item.role)}
          </Text>
        </View>
      </View>
      {isAdmin && item.id !== currentMember?.id && (
        <TouchableOpacity
          style={styles.removeButton}
          onPress={() => requestAdmin({ type: 'remove', member: item })}
          accessibilityLabel={`Remove ${item.name}`}
          accessibilityRole="button"
        >
          <Text style={[styles.removeText, { color: colors.danger }]}>Remove</Text>
        </TouchableOpacity>
      )}
    </View>
  )

  const timezoneChips = (
    <View style={styles.chipRow}>
    {timezoneOptions.map((tz) => {
      const shortLabel = tz.split('/').pop()?.replace(/_/g, ' ') ?? tz
      return (
        <TouchableOpacity
          key={tz}
          style={[
            styles.chip,
            timezone === tz && { backgroundColor: accent },
            !isAdmin && styles.chipDisabled,
          ]}
          onPress={() => isAdmin && setTimezone(tz)}
          disabled={!isAdmin}
          accessibilityLabel={`Timezone: ${shortLabel}`}
          accessibilityRole="button"
          accessibilityState={{ selected: timezone === tz }}
        >
          <Text
            style={[
              styles.chipText,
              timezone === tz && styles.chipTextActive,
            ]}
          >
            {shortLabel}
          </Text>
        </TouchableOpacity>
      )
    })}
  </View>
  )

  return (
    <ScreenContainer variant="form">
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {isSplit && (
        <Text style={styles.paneTitle} accessibilityRole="header">
          Household Settings
        </Text>
      )}
      <PinNoticeBanner />
      {/* Household Name */}
      <View style={styles.field}>
        <Text style={styles.label}>Household Name</Text>
        <TextInput
          style={[styles.input, !isAdmin && styles.readOnly]}
          value={name}
          onChangeText={setName}
          placeholder="Family name"
          editable={isAdmin}
          accessibilityLabel="Household name"
        />
      </View>

      {/* Timezone */}
      <View style={styles.field}>
        <Text style={styles.label}>Timezone</Text>
        {wrapChips ? (
          timezoneChips
        ) : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            {timezoneChips}
          </ScrollView>
        )}
      </View>

      {/* Default Event Duration */}
      <View style={styles.field}>
        <Text style={styles.label}>Default Event Duration</Text>
        <View style={styles.chipRow}>
          {DURATION_OPTIONS.map((mins) => (
            <TouchableOpacity
              key={mins}
              style={[
                styles.chip,
                defaultDuration === mins && { backgroundColor: accent },
                !isAdmin && styles.chipDisabled,
              ]}
              onPress={() => isAdmin && setDefaultDuration(mins)}
              disabled={!isAdmin}
              accessibilityLabel={`${mins} minutes`}
              accessibilityRole="button"
              accessibilityState={{ selected: defaultDuration === mins }}
            >
              <Text
                style={[
                  styles.chipText,
                  defaultDuration === mins && styles.chipTextActive,
                ]}
              >
                {mins < 60 ? `${mins}m` : `${mins / 60}h`}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      {/* Save Button (admin only) */}
      {isAdmin && (
        <TouchableOpacity
          style={[styles.saveButton, { backgroundColor: accent }, (!hasChanges || saving) && styles.saveDisabled]}
          onPress={() => requestAdmin({ type: 'save' })}
          disabled={!hasChanges || saving}
          accessibilityLabel="Save household settings"
          accessibilityRole="button"
        >
          {saving ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.saveButtonText}>Save Settings</Text>
          )}
        </TouchableOpacity>
      )}

      {/* Members Section */}
      <View style={styles.membersSection}>
        <View style={styles.membersHeader}>
          <Text style={styles.sectionTitle}>Members ({members.length})</Text>
          {isAdmin && (
            <TouchableOpacity
              style={[styles.inviteButton, { backgroundColor: colors.primaryLight }]}
              onPress={() => requestAdmin({ type: 'add' })}
              accessibilityLabel="Add a member"
              accessibilityRole="button"
            >
              <Text style={[styles.inviteButtonText, { color: accent }]}>+ Add</Text>
            </TouchableOpacity>
          )}
        </View>

        {members.map((m) => (
          <View key={m.id}>{renderMember({ item: m })}</View>
        ))}
      </View>

      <ParentalLock
        visible={lockIntent !== null}
        title={lockIntent?.type === 'add' ? 'Add Member' : lockIntent?.type === 'remove' ? 'Remove Member' : 'Save Settings'}
        // ParentalLock calls back after its modal is dismissed, so opening the
        // Add Member modal or a confirmation alert here is safe on iOS.
        onUnlock={() => {
          const intent = lockIntent
          setLockIntent(null)
          if (!intent || !adminNow()) return
          if (intent.type === 'add') setShowAddForm(true)
          else if (intent.type === 'save') void handleSave()
          else confirmRemove(intent.member)
        }}
        onCancel={() => setLockIntent(null)}
      />

      <AddMemberModal
        visible={showAddForm}
        onClose={() => setShowAddForm(false)}
      />
    </ScrollView>
    </ScreenContainer>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  // Side padding comes from ScreenContainer.
  content: {
    paddingVertical: 20,
    paddingBottom: 40,
  },
  paneTitle: {
    fontSize: 28,
    fontWeight: '700',
    marginBottom: 20,
  },
  field: {
    marginBottom: 20,
  },
  label: {
    fontSize: 14,
    fontWeight: '600',
    color: '#555',
    marginBottom: 8,
  },
  input: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 12,
    padding: 14,
    fontSize: 16,
    minHeight: 48,
  },
  readOnly: {
    backgroundColor: '#f0f0f0',
    color: '#888',
  },
  chipRow: {
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 20,
    backgroundColor: '#f0f0f0',
    minHeight: 44,
    justifyContent: 'center',
  },
  chipDisabled: {
    opacity: 0.6,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#666',
  },
  chipTextActive: {
    color: '#fff',
  },
  saveButton: {
    padding: 16,
    borderRadius: 12,
    alignItems: 'center',
    marginBottom: 32,
    minHeight: 52,
    justifyContent: 'center',
  },
  saveDisabled: {
    opacity: 0.5,
  },
  saveButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  membersSection: {
    marginTop: 8,
  },
  membersHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  sectionTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  inviteButton: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 20,
    minHeight: 44,
    justifyContent: 'center',
  },
  inviteButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
  memberRow: {
    backgroundColor: '#fff',
    borderRadius: 12,
    padding: 14,
    marginBottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
  },
  memberAvatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  memberInitial: {
    fontSize: 18,
    fontWeight: '700',
    color: '#fff',
  },
  memberInfo: {
    flex: 1,
  },
  memberName: {
    fontSize: 15,
    fontWeight: '600',
    color: '#1a1a1a',
  },
  memberMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  removeButton: {
    marginLeft: 8,
    paddingHorizontal: 10,
    minHeight: 44,
    justifyContent: 'center',
  },
  removeText: {
    fontSize: 14,
    fontWeight: '600',
  },
  roleBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  roleText: {
    fontSize: 12,
    fontWeight: '600',
  },
})
