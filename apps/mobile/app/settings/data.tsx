import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Share,
  Platform,
  Alert,
  ActivityIndicator,
  Switch,
  findNodeHandle,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import Constants from 'expo-constants'
import { useFocusEffect, useRouter } from 'expo-router'
import { useAppTheme } from '../../theme'
import { useTimeFormat } from '../../hooks/useTimeFormat'
import { useContentStyle } from '../../components/layout/ScreenContainer'
import { appArchiveDeps, appEraseDeps, appUi, runRestoreFlow } from '../../components/backup/restoreFlow'
import { useHousehold } from '../../contexts/HouseholdContext'
import { getDb } from '../../lib/db/client'
import { subscribe } from '../../lib/db/bus'
import { KV_KEYS, kvGet } from '../../lib/db/kv'
import { isBackupStale } from '../../lib/db/backup'
import { backupFlow, eraseFlow, NOT_ADMIN_MESSAGE } from '../../lib/backup/flows'
import { deleteFileQuietly, writeCacheFile } from '../../lib/backup/cache-files'
import { estimatePhotoBackup, formatBytes, type PhotoEstimate } from '../../lib/backup/archive'
import { INCLUDE_PHOTOS_HINT, getIncludePhotos, setIncludePhotos } from '../../lib/backup/include-photos'
import { currentBackupJob, subscribeBackupJob } from '../../lib/backup/busy'
import { showAdminControls } from '../../lib/pin-guard'
import { usePinSet } from '../../hooks/useAdminGate'
import { logError } from '../../lib/logger'
import { HOME_PATH, ONBOARDING_PATH } from '../../lib/shell/route'

type Busy = null | 'backup' | 'restore' | 'erase'

/**
 * Backup & Restore. "Back up now" is open to every profile (it changes
 * nothing). Restore and erase are gated in lib/backup/flows: by the parental
 * PIN when one is set (any profile), else by an admin profile, re-checked
 * right before writing, so a deep link here from a child profile cannot act.
 */
export default function DataSettingsScreen() {
  const { accent, colors } = useAppTheme()
  const { formatDateTime } = useTimeFormat()
  const formatDate = (iso: string | null): string => {
    if (!iso) return 'Never'
    const d = new Date(iso)
    return Number.isNaN(d.getTime()) ? 'Unknown' : formatDateTime(d)
  }
  const contentStyle = useContentStyle('form')
  const router = useRouter()
  const { refresh, currentMember, household, onboardingComplete } = useHousehold()
  // The flows read the profile at the moment of each check, not at render.
  const memberRef = useRef(currentMember)
  memberRef.current = currentMember
  const currentMemberNow = useCallback(() => memberRef.current, [])
  // With a PIN set, any profile may restore or erase after the PIN (issue #96).
  const pinSet = usePinSet()
  const isAdmin = showAdminControls(currentMember, pinSet === true)
  // Outside onboarding (always, on this screen) restore and erase need an admin.
  const requireAdmin = !!household && onboardingComplete

  const backupButtonRef = useRef<React.ElementRef<typeof TouchableOpacity>>(null)
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(null)
  const [localBusy, setBusy] = useState<Busy>(null)
  // The app-wide lock (lib/backup/busy): a restore started before this screen
  // was opened again, or from onboarding, still disables every button.
  const job = useSyncExternalStore(subscribeBackupJob, currentBackupJob)
  const busy: Busy = localBusy ?? job
  // Off by default (issue #207); stored per device.
  const [includePhotos, setIncludePhotosState] = useState(false)
  const [estimate, setEstimate] = useState<PhotoEstimate | null>(null)

  const appVersion = Constants.expoConfig?.version ?? 'unknown'

  const loadLastBackup = useCallback(async () => {
    try {
      const d = await getDb()
      setLastBackupAt(await kvGet(d, KV_KEYS.lastBackupAt))
    } catch {
      setLastBackupAt(null)
    }
  }, [])

  useEffect(() => {
    void loadLastBackup()
    return subscribe(() => void loadLastBackup())
  }, [loadLastBackup])

  useEffect(() => {
    void (async () => {
      try {
        setIncludePhotosState(await getIncludePhotos(await getDb()))
      } catch {
        setIncludePhotosState(false)
      }
    })()
  }, [])

  // The extra size, shown under the switch while it is on. Worked out when the
  // switch turns on and each time the screen gains focus (photos may have
  // been added meanwhile), not on every data change (one size lookup per photo).
  const loadEstimate = useCallback(async () => {
    try {
      const archive = appArchiveDeps()
      setEstimate(await estimatePhotoBackup(await getDb(), archive.io, archive.paths))
    } catch {
      setEstimate(null)
    }
  }, [])

  useFocusEffect(
    useCallback(() => {
      if (includePhotos) void loadEstimate()
    }, [includePhotos, loadEstimate])
  )

  const toggleIncludePhotos = async (on: boolean) => {
    setIncludePhotosState(on)
    try {
      await setIncludePhotos(await getDb(), on)
    } catch (err) {
      logError('backup', err, { op: 'include-photos' })
    }
  }

  const stale = isBackupStale(lastBackupAt, new Date())

  // ---------------------------------------------------------------- back up
  const share = async (uri: string): Promise<boolean> => {
    // iPad presents the share sheet as a popover, which needs an anchor view
    // (iPhone ignores it). Any lookup failure falls back to no anchor.
    let anchor: number | undefined
    try {
      if (Platform.OS === 'ios' && Platform.isPad) anchor = findNodeHandle(backupButtonRef.current) ?? undefined
    } catch {
      anchor = undefined
    }
    const result = await Share.share({ url: uri, title: 'OpenSlate backup' }, anchor === undefined ? undefined : { anchor })
    // Only a completed share counts; dismissing the sheet is not a backup.
    return result.action === Share.sharedAction
  }

  const handleBackup = async () => {
    if (Platform.OS !== 'ios') {
      Alert.alert('Not available', 'Backups can only be shared from iPad or iPhone for now.')
      return
    }
    setBusy('backup')
    try {
      await backupFlow({
        alert: appUi.alert,
        getDb,
        appVersion,
        now: () => new Date(),
        writeFile: (name, text) => writeCacheFile(name, text).uri,
        share,
        deleteFile: (uri) => void deleteFileQuietly(uri),
        onError: (err) => logError('backup', err, { op: 'backup' }),
        includePhotos,
        archive: appArchiveDeps(),
        confirm: appUi.confirm,
      })
      await loadLastBackup()
    } finally {
      setBusy(null)
    }
  }

  // ---------------------------------------------------------------- restore
  const handleRestore = async () => {
    setBusy('restore')
    try {
      if (await runRestoreFlow(currentMemberNow, { requireAdmin, pin: true })) {
        await refresh()
        router.replace(HOME_PATH as never)
      }
    } finally {
      setBusy(null)
    }
  }

  // ---------------------------------------------------------------- erase
  const handleErase = async () => {
    setBusy('erase')
    try {
      if (await eraseFlow(appEraseDeps(currentMemberNow), { stale })) {
        await refresh()
        router.replace(ONBOARDING_PATH as never)
      }
    } finally {
      setBusy(null)
    }
  }

  const disabled = busy !== null
  // Hidden behind the role only as a courtesy: the flows enforce it.
  const adminLocked = requireAdmin && !isAdmin

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.background }} contentContainerStyle={[contentStyle, styles.content]}>
      <View style={[styles.card, { backgroundColor: colors.surface, shadowColor: colors.black }]}>
        <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>Backup</Text>
        <Text style={[styles.body, { color: colors.textPrimary }]}>
          Last backup: <Text style={styles.bold}>{formatDate(lastBackupAt)}</Text>
        </Text>
        {stale && (
          <View style={[styles.nudge, { backgroundColor: colors.warningLight }]} accessibilityRole="alert">
            <Ionicons name="warning-outline" size={18} color={colors.warning} />
            <Text style={[styles.nudgeText, { color: colors.textPrimary }]}>
              {lastBackupAt
                ? 'It has been more than two weeks since your last backup.'
                : 'You have never backed up. Your data lives only on this iPad.'}
            </Text>
          </View>
        )}
        <Text style={[styles.hint, { color: colors.textSecondary }]}>
          Saves everything to a file you can keep in Files, iCloud Drive or AirDrop to another device. The Security PIN
          is never included. Photo, video and reward picture files are included only when Include photos is on;
          otherwise the backup keeps references to them.
        </Text>
        <View style={styles.switchRow}>
          <View style={styles.switchText}>
            <Text style={[styles.body, { color: colors.textPrimary }]}>Include photos</Text>
            <Text style={[styles.hint, { color: colors.textSecondary }]}>{INCLUDE_PHOTOS_HINT}</Text>
            {includePhotos && (
              <Text style={[styles.hint, { color: colors.textPrimary }]} accessibilityLiveRegion="polite">
                {estimate
                  ? `Adds about ${formatBytes(estimate.bytes)} (${estimate.count} file${estimate.count === 1 ? '' : 's'}).`
                  : 'Working out the extra size...'}
              </Text>
            )}
          </View>
          <Switch
            value={includePhotos}
            onValueChange={(on) => void toggleIncludePhotos(on)}
            disabled={disabled}
            accessibilityLabel="Include photos in backups"
          />
        </View>
        <TouchableOpacity
          ref={backupButtonRef}
          style={[styles.button, { backgroundColor: accent }, disabled && styles.disabled]}
          onPress={handleBackup}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel="Back up now"
        >
          {busy === 'backup' ? (
            <ActivityIndicator color={colors.textOnAccent} />
          ) : (
            <>
              <Ionicons name="share-outline" size={20} color={colors.textOnAccent} style={styles.icon} />
              <Text style={[styles.buttonText, { color: colors.textOnAccent }]}>Back up now</Text>
            </>
          )}
        </TouchableOpacity>
      </View>

      {adminLocked && (
        <View style={[styles.nudge, { backgroundColor: colors.surfaceSecondary }]}>
          <Ionicons name="lock-closed-outline" size={18} color={colors.textSecondary} />
          <Text style={[styles.nudgeText, { color: colors.textPrimary }]}>{NOT_ADMIN_MESSAGE}</Text>
        </View>
      )}

      <View style={[styles.card, { backgroundColor: colors.surface, shadowColor: colors.black }]}>
        <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>Restore</Text>
        <Text style={[styles.hint, { color: colors.textSecondary }]}>
          Replaces all data on this iPad with a backup file. You will see what the backup contains before anything is
          changed.
        </Text>
        <TouchableOpacity
          style={[styles.button, styles.outline, { borderColor: accent }, (disabled || adminLocked) && styles.disabled]}
          onPress={handleRestore}
          disabled={disabled || adminLocked}
          accessibilityRole="button"
          accessibilityLabel="Restore from backup"
        >
          {busy === 'restore' ? (
            <ActivityIndicator color={accent} />
          ) : (
            <>
              <Ionicons name="download-outline" size={20} color={accent} style={styles.icon} />
              <Text style={[styles.buttonText, { color: accent }]}>Restore from backup</Text>
            </>
          )}
        </TouchableOpacity>
      </View>

      <View style={[styles.card, { backgroundColor: colors.surface, shadowColor: colors.black }]}>
        <Text style={[styles.sectionTitle, { color: colors.dangerText }]}>Danger zone</Text>
        <Text style={[styles.hint, { color: colors.textSecondary }]}>
          Deletes all data on this iPad and starts setup again. This cannot be undone.
        </Text>
        <TouchableOpacity
          style={[styles.button, { backgroundColor: colors.danger }, (disabled || adminLocked) && styles.disabled]}
          onPress={handleErase}
          disabled={disabled || adminLocked}
          accessibilityRole="button"
          accessibilityLabel="Erase all data"
        >
          {busy === 'erase' ? (
            <ActivityIndicator color={colors.textOnDanger} />
          ) : (
            <>
              <Ionicons name="trash-outline" size={20} color={colors.textOnDanger} style={styles.icon} />
              <Text style={[styles.buttonText, { color: colors.textOnDanger }]}>Erase all data</Text>
            </>
          )}
        </TouchableOpacity>
      </View>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  // Side padding and max width come from useContentStyle.
  content: { paddingVertical: 24, gap: 16 },
  card: {
    borderRadius: 12,
    padding: 16,
    gap: 12,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
  },
  sectionTitle: { fontSize: 13, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5 },
  body: { fontSize: 16 },
  bold: { fontWeight: '600' },
  hint: { fontSize: 14, lineHeight: 20 },
  nudge: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 8, padding: 12 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  switchText: { flex: 1, gap: 4 },
  nudgeText: { flex: 1, fontSize: 14, lineHeight: 20 },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    paddingHorizontal: 24,
    paddingVertical: 14,
    minHeight: 52,
  },
  outline: { borderWidth: 2, backgroundColor: 'transparent' },
  disabled: { opacity: 0.5 },
  icon: { marginRight: 8 },
  buttonText: { fontSize: 16, fontWeight: '700' },
})
