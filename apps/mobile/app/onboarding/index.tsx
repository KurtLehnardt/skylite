import React, { useEffect, useMemo, useRef, useState } from 'react'
import { View, Text, TextInput, TouchableOpacity, StyleSheet, ScrollView, ActivityIndicator } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { useHousehold } from '../../contexts/HouseholdContext'
import { useContentStyle } from '../../components/layout/ScreenContainer'
import { getDb, getRepos } from '../../lib/db/client'
import { logError } from '../../lib/logger'
import { hasPin, isValidPin, PinAlreadySetError, SecureStoreNotReadyError, setPin } from '../../lib/pin'
import { MEMBER_COLORS, nextMemberColor } from '../../lib/member-colors'
import { ROLE_LABELS } from '../../lib/household/member-picker'
import { notificationScheduler, type PermissionState } from '../../lib/notifications/scheduler'
import {
  canonicalTimeZone,
  filterTimeZones,
  finishOnboarding,
  onboardingResumeStep,
  OnboardingValidationError,
  saveOnboarding,
  timeZoneOptions,
  validateHouseholdName,
  validateMembers,
  WIZARD_STEPS,
  type DraftMember,
  type MemberRole,
  type WizardStep,
} from '../../lib/onboarding/setup'
import { deviceTimeZone } from '../../lib/wallclock'
import { useAppTheme, MIN_TAP_TARGET } from '../../theme'

const ROLE_HINTS: Record<MemberRole, string> = {
  admin: 'A parent: manages members, rewards and settings',
  member: 'Can view and edit household content',
  child: 'Limited access, earns stars for tasks',
}

const STEP_TITLES: Record<WizardStep, string> = {
  household: 'Set up your household',
  members: 'Who lives here?',
  pin: 'Parental controls',
  notifications: 'Reminders',
}

/** Zones listed under the timezone search box at once. */
const TZ_RESULTS = 30

/**
 * First-run wizard. Nothing is written until Finish: then the household and
 * every member are created in one transaction (lib/onboarding/setup.ts), and
 * only after it commits are kv current_member_id and onboarding_complete set.
 * If the app died between the two, the household already exists and the
 * wizard resumes at the members step.
 */
export default function OnboardingScreen() {
  const { household, members: storedMembers, refresh } = useHousehold()
  const { accent, colors } = useAppTheme()
  const contentStyle = useContentStyle('form', 24)

  // Decided once: the gate only routes here after the household loaded.
  const [step, setStep] = useState<WizardStep>(() => onboardingResumeStep(!!household))
  const [householdName, setHouseholdName] = useState(household?.name ?? '')
  const [timezone, setTimezone] = useState(() => household?.timezone ?? deviceTimeZone())
  const [tzQuery, setTzQuery] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)

  const existing = household ? storedMembers : []
  const [drafts, setDrafts] = useState<DraftMember[]>([])
  const [memberName, setMemberName] = useState('')
  const [memberColor, setMemberColor] = useState<string>(() => nextMemberColor(existing.map((m) => m.color)))
  const [memberRole, setMemberRole] = useState<MemberRole>(() =>
    existing.some((m) => m.role === 'admin') ? 'member' : 'admin'
  )
  const [membersError, setMembersError] = useState<string | null>(null)

  const [permission, setPermission] = useState<PermissionState | null>(null)
  const [asking, setAsking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [finishError, setFinishError] = useState<string | null>(null)
  const finishing = useRef(false)

  // Optional parental PIN (step 3). Saved to the Keychain right away; it does
  // not depend on the household rows written at Finish.
  const [pinFirst, setPinFirst] = useState('')
  const [pinConfirm, setPinConfirm] = useState('')
  const [pinError, setPinError] = useState<string | null>(null)
  const [pinSaving, setPinSaving] = useState(false)
  const [pinAlreadySet, setPinAlreadySet] = useState(false)

  const zones = useMemo(() => timeZoneOptions(deviceTimeZone()), [])
  const tzMatches = useMemo(() => filterTimeZones(zones, tzQuery, TZ_RESULTS), [zones, tzQuery])
  const tzValid = canonicalTimeZone(timezone) !== null

  useEffect(() => {
    if (step !== 'notifications' || permission !== null) return
    let active = true
    notificationScheduler
      .getPermission()
      .then((p) => active && setPermission(p))
      .catch(() => active && setPermission('unavailable'))
    return () => {
      active = false
    }
  }, [step, permission])

  useEffect(() => {
    if (step !== 'pin') return
    let active = true
    hasPin()
      .then((set) => active && setPinAlreadySet(set))
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [step])

  const savePin = async () => {
    if (!isValidPin(pinFirst)) {
      setPinError('The PIN must be 4 to 6 digits.')
      return
    }
    if (pinFirst !== pinConfirm) {
      setPinError('The two PINs do not match.')
      setPinConfirm('')
      return
    }
    setPinSaving(true)
    setPinError(null)
    try {
      await setPin(pinFirst)
      setPinFirst('')
      setPinConfirm('')
      setPinAlreadySet(true)
      setStep('notifications')
    } catch (err) {
      if (err instanceof PinAlreadySetError) {
        setPinAlreadySet(true)
        setPinFirst('')
        setPinConfirm('')
        return
      }
      if (!(err instanceof SecureStoreNotReadyError)) logError('onboarding', err, { step: 'pin' })
      setPinError(
        err instanceof SecureStoreNotReadyError
          ? 'Secure storage is not ready. Unlock the iPad and try again, or skip for now.'
          : 'Could not save the PIN. Try again, or skip and set it later in More > Parental PIN.'
      )
    } finally {
      setPinSaving(false)
    }
  }

  const stepIndex = WIZARD_STEPS.indexOf(step)
  const goBack = () => {
    if (stepIndex > 0 && !saving) setStep(WIZARD_STEPS[stepIndex - 1])
  }

  const nextFromHousehold = () => {
    const name = validateHouseholdName(householdName)
    if (!name.ok) {
      setNameError(name.error)
      return
    }
    if (!tzValid) {
      setNameError('Pick a timezone from the list.')
      return
    }
    setNameError(null)
    setHouseholdName(name.value)
    setStep('members')
  }

  const addDraft = () => {
    const name = memberName.trim()
    if (!name) {
      setMembersError('Enter a name for this member.')
      return
    }
    const next = [...drafts, { name, color: memberColor, role: memberRole }]
    setDrafts(next)
    setMembersError(null)
    setMemberName('')
    setMemberRole('child')
    setMemberColor(nextMemberColor([...existing.map((m) => m.color), ...next.map((m) => m.color)]))
  }

  const removeDraft = (index: number) => setDrafts((prev) => prev.filter((_, i) => i !== index))

  const nextFromMembers = () => {
    // A name typed but not added yet counts: people expect Next to keep it.
    const pending = memberName.trim() ? [{ name: memberName.trim(), color: memberColor, role: memberRole }] : []
    try {
      const all = validateMembers(existing, [...drafts, ...pending])
      if (pending.length > 0) {
        setDrafts(all)
        setMemberName('')
      }
      setMembersError(null)
      setStep('pin')
    } catch (err) {
      setMembersError(err instanceof Error ? err.message : String(err))
    }
  }

  const askPermission = async () => {
    if (asking) return
    setAsking(true)
    try {
      setPermission(await notificationScheduler.requestPermission())
    } catch (err) {
      logError('onboarding', err, { phase: 'notification-permission' })
      setPermission('unavailable')
    } finally {
      setAsking(false)
    }
  }

  const finish = async () => {
    if (finishing.current) return
    finishing.current = true
    setSaving(true)
    setFinishError(null)
    try {
      const repos = await getRepos()
      const saved = await saveOnboarding(repos, { householdName, timezone, members: drafts })
      // Committed: the drafts are stored members now. A retry after a failure
      // below must not create them a second time.
      setDrafts([])
      await finishOnboarding(await getDb(), saved.currentMemberId)
      // The kv write emits on the bus too; refresh so the gate sees
      // onboardingComplete right away and moves to the tab shell.
      await refresh()
    } catch (err) {
      logError('onboarding', err, { phase: 'finish' })
      setFinishError(
        err instanceof OnboardingValidationError
          ? err.message
          : 'Setup could not be saved. Please try again.'
      )
      setSaving(false)
    } finally {
      finishing.current = false
    }
  }

  const primary = (label: string, onPress: () => void, opts: { disabled?: boolean; busy?: boolean } = {}) => (
    <TouchableOpacity
      style={[styles.primaryButton, { backgroundColor: accent }, opts.disabled && styles.disabled]}
      onPress={onPress}
      disabled={opts.disabled || opts.busy}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!opts.disabled, busy: !!opts.busy }}
    >
      {opts.busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryButtonText}>{label}</Text>}
    </TouchableOpacity>
  )

  const renderHousehold = () => (
    <>
      <Text style={styles.label}>Household name</Text>
      <TextInput
        style={styles.input}
        value={householdName}
        onChangeText={(t) => {
          setHouseholdName(t)
          if (nameError) setNameError(null)
        }}
        placeholder="e.g. The Smith Family"
        accessibilityLabel="Household name"
        autoCapitalize="words"
        returnKeyType="next"
        maxLength={120}
        autoFocus={!household}
      />

      <Text style={styles.label}>Timezone</Text>
      <View style={[styles.selectedTz, !tzValid && styles.invalidBorder]}>
        <Ionicons name="globe-outline" size={18} color={colors.textTertiary} />
        <Text style={styles.selectedTzText} accessibilityLabel={`Selected timezone ${timezone}`}>
          {timezone.replace(/_/g, ' ')}
        </Text>
      </View>
      <TextInput
        style={styles.input}
        value={tzQuery}
        onChangeText={setTzQuery}
        placeholder="Search timezones (city or region)"
        accessibilityLabel="Search timezones"
        autoCapitalize="none"
        autoCorrect={false}
      />
      <View style={styles.tzList}>
        {tzMatches.length === 0 ? <Text style={styles.hint}>No timezone matches "{tzQuery}".</Text> : null}
        {tzMatches.map((z) => {
          const selected = z === timezone
          return (
            <TouchableOpacity
              key={z}
              style={[styles.tzRow, selected && { backgroundColor: colors.primaryLight }]}
              onPress={() => {
                setTimezone(z)
                if (nameError) setNameError(null)
              }}
              accessibilityRole="radio"
              accessibilityLabel={z.replace(/_/g, ' ')}
              accessibilityState={{ selected, checked: selected }}
            >
              <Text style={styles.tzRowText}>{z.replace(/_/g, ' ')}</Text>
              {selected ? <Ionicons name="checkmark" size={18} color={accent} /> : null}
            </TouchableOpacity>
          )
        })}
      </View>

      {nameError ? <Text style={styles.error}>{nameError}</Text> : null}
      {primary('Next', nextFromHousehold)}

      {/* TODO(backup task): link to app/settings/data once that route exists. */}
      <Text style={[styles.hint, styles.restoreNote]}>Restore from a backup will be available in Settings soon</Text>
    </>
  )

  const memberRow = (key: string, m: { name: string; color: string; role: MemberRole }, onRemove?: () => void) => (
    <View key={key} style={styles.memberRow}>
      <View style={[styles.avatar, { backgroundColor: m.color }]}>
        <Text style={styles.avatarText}>{(m.name[0] ?? '?').toUpperCase()}</Text>
      </View>
      <View style={styles.memberText}>
        <Text style={styles.memberName}>{m.name}</Text>
        <Text style={styles.hint}>{ROLE_LABELS[m.role]}{onRemove ? '' : ' (saved)'}</Text>
      </View>
      {onRemove ? (
        <TouchableOpacity
          onPress={onRemove}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel={`Remove ${m.name}`}
        >
          <Ionicons name="close-circle" size={22} color={colors.textTertiary} />
        </TouchableOpacity>
      ) : null}
    </View>
  )

  const renderMembers = () => (
    <>
      <Text style={styles.body}>
        Add everyone who will use OpenSlate. At least one admin (a parent) is needed. You can add more later in
        Settings.
      </Text>

      {existing.map((m) => memberRow(m.id, m))}
      {drafts.map((m, i) => memberRow(`draft-${i}`, m, () => removeDraft(i)))}

      <View style={styles.card}>
        <Text style={styles.label}>Name</Text>
        <TextInput
          style={styles.input}
          value={memberName}
          onChangeText={(t) => {
            setMemberName(t)
            if (membersError) setMembersError(null)
          }}
          placeholder="Name"
          accessibilityLabel="Member name"
          autoCapitalize="words"
          autoCorrect={false}
          returnKeyType="done"
          onSubmitEditing={addDraft}
          maxLength={60}
        />

        <Text style={styles.label}>Colour</Text>
        <View style={styles.colorGrid}>
          {MEMBER_COLORS.map((c) => (
            <TouchableOpacity
              key={c}
              style={[styles.colorSwatch, { backgroundColor: c }, memberColor === c && styles.colorSwatchSelected]}
              onPress={() => setMemberColor(c)}
              accessibilityLabel={`Colour ${c}`}
              accessibilityRole="button"
              accessibilityState={{ selected: memberColor === c }}
            />
          ))}
        </View>

        <Text style={styles.label}>Role</Text>
        {(['admin', 'member', 'child'] as const).map((r) => {
          const selected = memberRole === r
          return (
            <TouchableOpacity
              key={r}
              style={[styles.roleRow, selected && { borderColor: accent, backgroundColor: colors.primaryLight }]}
              onPress={() => setMemberRole(r)}
              accessibilityRole="radio"
              accessibilityLabel={`${ROLE_LABELS[r]}. ${ROLE_HINTS[r]}`}
              accessibilityState={{ selected, checked: selected }}
            >
              <Ionicons
                name={selected ? 'radio-button-on' : 'radio-button-off'}
                size={20}
                color={selected ? accent : colors.textTertiary}
              />
              <View style={styles.memberText}>
                <Text style={styles.memberName}>{ROLE_LABELS[r]}</Text>
                <Text style={styles.hint}>{ROLE_HINTS[r]}</Text>
              </View>
            </TouchableOpacity>
          )
        })}

        <TouchableOpacity
          style={[styles.secondaryButton, { borderColor: accent }, !memberName.trim() && styles.disabled]}
          onPress={addDraft}
          disabled={!memberName.trim()}
          accessibilityRole="button"
          accessibilityLabel="Add member"
          accessibilityState={{ disabled: !memberName.trim() }}
        >
          <Text style={[styles.secondaryButtonText, { color: accent }]}>Add member</Text>
        </TouchableOpacity>
      </View>

      {membersError ? <Text style={styles.error}>{membersError}</Text> : null}
      {primary('Next', nextFromMembers)}
    </>
  )

  const pinField = (label: string, value: string, onChange: (v: string) => void) => (
    <>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        style={styles.input}
        value={value}
        onChangeText={(t) => {
          onChange(t.replace(/\D/g, '').slice(0, 6))
          if (pinError) setPinError(null)
        }}
        keyboardType="number-pad"
        secureTextEntry
        maxLength={6}
        autoComplete="off"
        textContentType="oneTimeCode"
        editable={!pinSaving}
        accessibilityLabel={label}
      />
    </>
  )

  const renderPin = () =>
    pinAlreadySet ? (
      <>
        <Text style={styles.body}>
          A parental PIN is set on this iPad. You can change it later in More &gt; Parental PIN.
        </Text>
        {primary('Next', () => setStep('notifications'))}
      </>
    ) : (
      <>
        <Text style={styles.body}>
          A 4-6 digit PIN protects parent-only actions: adding members, approving rewards and switching to a
          parent profile. It is stored only on this iPad. This step is optional: without a PIN nothing is
          locked.
        </Text>
        <Text style={styles.hint}>
          Anyone who knows the iPad passcode (or has a fingerprint enrolled in Touch ID) can reset this PIN, so
          keep the passcode private from children.
        </Text>
        {pinField('PIN', pinFirst, setPinFirst)}
        {pinField('Enter the PIN again', pinConfirm, setPinConfirm)}
        {pinError ? <Text style={styles.error}>{pinError}</Text> : null}
        {primary('Set PIN', savePin, { busy: pinSaving, disabled: pinFirst.length < 4 || pinConfirm.length < 4 })}
        <TouchableOpacity
          style={[styles.secondaryButton, { borderColor: accent }]}
          onPress={() => {
            setPinFirst('')
            setPinConfirm('')
            setPinError(null)
            setStep('notifications')
          }}
          disabled={pinSaving}
          accessibilityRole="button"
          accessibilityLabel="Skip, set a PIN later"
        >
          <Text style={[styles.secondaryButtonText, { color: accent }]}>Skip for now</Text>
        </TouchableOpacity>
      </>
    )

  const permissionText: Record<PermissionState, string> = {
    granted: 'Notifications are on.',
    denied: 'Notifications are off. You can turn them on in the iPad Settings app.',
    undetermined: '',
    unavailable: 'Notifications are not available on this device.',
  }

  const renderNotifications = () => (
    <>
      <Text style={styles.body}>
        OpenSlate can remind you about events and send a daily task digest. Everything is scheduled on this
        device. This step is optional.
      </Text>
      {permission && permissionText[permission] ? <Text style={styles.hint}>{permissionText[permission]}</Text> : null}
      {permission === 'undetermined' ? (
        <TouchableOpacity
          style={[styles.secondaryButton, { borderColor: accent }]}
          onPress={askPermission}
          disabled={asking || saving}
          accessibilityRole="button"
          accessibilityLabel="Turn on notifications"
          accessibilityState={{ busy: asking }}
        >
          {asking ? (
            <ActivityIndicator color={accent} />
          ) : (
            <Text style={[styles.secondaryButtonText, { color: accent }]}>Turn on notifications</Text>
          )}
        </TouchableOpacity>
      ) : null}

      {finishError ? <Text style={styles.error}>{finishError}</Text> : null}
      {primary(permission === 'undetermined' ? 'Skip and finish' : 'Finish setup', finish, { busy: saving })}
    </>
  )

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top', 'bottom']}>
      <ScrollView
        contentContainerStyle={[styles.content, contentStyle]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <View style={styles.topBar}>
          {stepIndex > 0 ? (
            <TouchableOpacity
              onPress={goBack}
              style={styles.iconButton}
              disabled={saving}
              accessibilityRole="button"
              accessibilityLabel="Back"
            >
              <Ionicons name="chevron-back" size={24} color={accent} />
            </TouchableOpacity>
          ) : (
            <View style={styles.iconButton} />
          )}
          <Text style={styles.stepCount} accessibilityLabel={`Step ${stepIndex + 1} of ${WIZARD_STEPS.length}`}>
            Step {stepIndex + 1} of {WIZARD_STEPS.length}
          </Text>
          <View style={styles.iconButton} />
        </View>

        <Text style={styles.title} accessibilityRole="header">
          {stepIndex === 0 ? 'Welcome to OpenSlate' : STEP_TITLES[step]}
        </Text>
        {stepIndex === 0 ? <Text style={styles.subtitle}>{STEP_TITLES.household}</Text> : null}

        {step === 'household' && renderHousehold()}
        {step === 'members' && renderMembers()}
        {step === 'pin' && renderPin()}
        {step === 'notifications' && renderNotifications()}
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { paddingVertical: 24, paddingBottom: 48 },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  iconButton: { minWidth: MIN_TAP_TARGET, minHeight: MIN_TAP_TARGET, alignItems: 'center', justifyContent: 'center' },
  stepCount: { fontSize: 13, color: '#888' },
  title: { fontSize: 28, fontWeight: '700', color: '#111827', marginBottom: 4 },
  subtitle: { fontSize: 17, color: '#4B5563', marginBottom: 8 },
  body: { fontSize: 16, color: '#4B5563', lineHeight: 22, marginVertical: 12 },
  label: { fontSize: 14, fontWeight: '600', color: '#333', marginBottom: 6, marginTop: 16 },
  input: {
    backgroundColor: '#FFF',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    borderWidth: 1,
    borderColor: '#E0E0E0',
    minHeight: MIN_TAP_TARGET,
  },
  selectedTz: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
    paddingHorizontal: 14,
    minHeight: MIN_TAP_TARGET,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E0E0E0',
    backgroundColor: '#F3F4F6',
  },
  selectedTzText: { fontSize: 16, fontWeight: '600', color: '#111827' },
  invalidBorder: { borderColor: '#DC2626' },
  tzList: {
    marginTop: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E0E0E0',
    backgroundColor: '#FFF',
    overflow: 'hidden',
  },
  tzRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    minHeight: MIN_TAP_TARGET,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E5E7EB',
  },
  tzRowText: { fontSize: 15, color: '#111827' },
  hint: { fontSize: 13, color: '#6B7280', marginTop: 2 },
  restoreNote: { textAlign: 'center', marginTop: 16, color: '#9CA3AF' },
  error: { fontSize: 14, color: '#DC2626', marginTop: 12 },
  primaryButton: {
    marginTop: 24,
    minHeight: 48,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonText: { color: '#fff', fontSize: 17, fontWeight: '600' },
  secondaryButton: {
    marginTop: 16,
    minHeight: MIN_TAP_TARGET,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButtonText: { fontSize: 16, fontWeight: '600' },
  disabled: { opacity: 0.4 },
  card: {
    backgroundColor: '#FFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    padding: 16,
    marginTop: 12,
  },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#FFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    padding: 12,
    marginTop: 8,
  },
  avatar: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#fff', fontSize: 18, fontWeight: '700' },
  memberText: { flex: 1 },
  memberName: { fontSize: 16, fontWeight: '600', color: '#1A1A1A' },
  colorGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  colorSwatch: { width: MIN_TAP_TARGET, height: MIN_TAP_TARGET, borderRadius: MIN_TAP_TARGET / 2 },
  colorSwatchSelected: { borderWidth: 3, borderColor: '#1a1a1a' },
  roleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E0E0E0',
    padding: 12,
    marginBottom: 8,
    minHeight: MIN_TAP_TARGET,
  },
})
