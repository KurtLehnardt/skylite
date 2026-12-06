import React, { useCallback, useEffect, useRef, useState } from 'react'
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
  findNodeHandle,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import Constants from 'expo-constants'
import * as DocumentPicker from 'expo-document-picker'
import { File, Paths } from 'expo-file-system'
import { useRouter } from 'expo-router'
import { useAppTheme } from '../../theme'
import { useContentStyle } from '../../components/layout/ScreenContainer'
import { ParentalLock } from '../../components/ParentalLock'
import { getDb } from '../../lib/db/client'
import { subscribe } from '../../lib/db/bus'
import { KV_KEYS, kvGet, kvSet } from '../../lib/db/kv'
import {
  BackupError,
  MAX_BACKUP_CHARS,
  backupFileName,
  eraseAll,
  exportJson,
  importBackup,
  isBackupStale,
  validateBackup,
  type BackupCounts,
} from '../../lib/db/backup'

type Busy = null | 'backup' | 'restore' | 'erase'

const COUNT_LABELS: [keyof BackupCounts, string][] = [
  ['members', 'members'],
  ['events', 'events'],
  ['tasks', 'chores'],
  ['task_completions', 'chore completions'],
  ['lists', 'lists'],
  ['list_items', 'list items'],
  ['recipes', 'recipes'],
  ['meals', 'meals'],
  ['rewards', 'rewards'],
  ['reward_redemptions', 'redemptions'],
]

function describeCounts(counts: BackupCounts): string {
  return COUNT_LABELS.map(([key, label]) => `${counts[key] ?? 0} ${label}`).join('\n')
}

function formatDate(iso: string | null): string {
  if (!iso) return 'Never'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? 'Unknown' : d.toLocaleString()
}

function errorMessage(err: unknown): string {
  if (err instanceof BackupError) return err.message
  return err instanceof Error ? err.message : String(err)
}

/** Promise-wrapped two-button Alert; resolves true when the destructive button is pressed. */
function confirm(title: string, message: string, confirmText: string): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: confirmText, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    )
  })
}

export default function DataSettingsScreen() {
  const { accent, colors } = useAppTheme()
  const contentStyle = useContentStyle('form')
  const router = useRouter()
  const backupButtonRef = useRef<React.ElementRef<typeof TouchableOpacity>>(null)
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [lockVisible, setLockVisible] = useState(false)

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

  const stale = isBackupStale(lastBackupAt, new Date())

  // ---------------------------------------------------------------- back up
  const handleBackup = async () => {
    if (Platform.OS !== 'ios') {
      Alert.alert('Not available', 'Backups can only be shared from iPad or iPhone for now.')
      return
    }
    setBusy('backup')
    try {
      const d = await getDb()
      const now = new Date()
      const text = JSON.stringify(await exportJson(d, { appVersion, now }))
      const file = new File(Paths.cache, backupFileName(now))
      if (file.exists) file.delete()
      file.create()
      file.write(text)

      // iPad presents the share sheet as a popover, which needs an anchor view
      // (iPhone ignores it). Any lookup failure falls back to no anchor.
      let anchor: number | undefined
      try {
        if (Platform.isPad) anchor = findNodeHandle(backupButtonRef.current) ?? undefined
      } catch {
        anchor = undefined
      }
      const result = await Share.share(
        { url: file.uri, title: 'OpenSlate backup' },
        anchor === undefined ? undefined : { anchor }
      )
      // Only a completed share counts; dismissing the sheet is not a backup.
      if (result.action === Share.sharedAction) {
        await kvSet(d, KV_KEYS.lastBackupAt, new Date().toISOString())
        await loadLastBackup()
      }
    } catch (err) {
      Alert.alert('Backup failed', errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  // ---------------------------------------------------------------- restore
  const handleRestore = async () => {
    setBusy('restore')
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: 'application/json',
        copyToCacheDirectory: true,
        multiple: false,
      })
      if (picked.canceled || !picked.assets?.[0]) return
      const asset = picked.assets[0]
      if (asset.size !== undefined && asset.size > MAX_BACKUP_CHARS) {
        Alert.alert('Cannot restore', 'This file is too large to be an OpenSlate backup.')
        return
      }
      const text = await new File(asset.uri).text()
      const d = await getDb()
      const { backup, counts } = await validateBackup(d, text)

      const exported = backup.exportedAt ? formatDate(backup.exportedAt) : 'an unknown date'
      const ok = await confirm(
        'Replace all data on this iPad?',
        `This backup from ${exported} contains:\n\n${describeCounts(counts)}\n\n` +
          'Everything currently on this iPad will be replaced. The parental PIN will need to be set again.',
        'Replace'
      )
      if (!ok) return

      await importBackup(d, backup)
      Alert.alert('Restore complete', 'Your data has been restored. Set the parental PIN again in Settings.')
    } catch (err) {
      Alert.alert('Cannot restore', errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  // ---------------------------------------------------------------- erase
  const handleErasePress = async () => {
    const first = await confirm(
      'Erase all data?',
      'This deletes every member, event, chore, list, meal, recipe and reward on this iPad, and the parental PIN.',
      'Continue'
    )
    if (!first) return
    const second = await confirm(
      'Are you absolutely sure?',
      stale
        ? 'You have not backed up recently. Erased data cannot be recovered without a backup.'
        : 'Erased data cannot be recovered without a backup.',
      'Erase everything'
    )
    if (!second) return
    setLockVisible(true)
  }

  const runErase = async () => {
    setLockVisible(false)
    setBusy('erase')
    try {
      const d = await getDb()
      await eraseAll(d)
      // The app shell decides where an empty database routes (onboarding).
      router.replace('/')
    } catch (err) {
      Alert.alert('Erase failed', errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const disabled = busy !== null

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.background }} contentContainerStyle={[contentStyle, styles.content]}>
      <View style={[styles.card, { backgroundColor: colors.surface }]}>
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
          Saves everything to a file you can keep in Files, iCloud Drive or AirDrop to another device. The parental PIN
          is not included.
        </Text>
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

      <View style={[styles.card, { backgroundColor: colors.surface }]}>
        <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>Restore</Text>
        <Text style={[styles.hint, { color: colors.textSecondary }]}>
          Replaces all data on this iPad with a backup file. You will see what the backup contains before anything is
          changed.
        </Text>
        <TouchableOpacity
          style={[styles.button, styles.outline, { borderColor: accent }, disabled && styles.disabled]}
          onPress={handleRestore}
          disabled={disabled}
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

      <View style={[styles.card, { backgroundColor: colors.surface }]}>
        <Text style={[styles.sectionTitle, { color: colors.danger }]}>Danger zone</Text>
        <Text style={[styles.hint, { color: colors.textSecondary }]}>
          Deletes all data on this iPad and starts setup again. This cannot be undone.
        </Text>
        <TouchableOpacity
          style={[styles.button, { backgroundColor: colors.danger }, disabled && styles.disabled]}
          onPress={handleErasePress}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel="Erase all data"
        >
          {busy === 'erase' ? (
            <ActivityIndicator color={colors.textOnAccent} />
          ) : (
            <>
              <Ionicons name="trash-outline" size={20} color={colors.textOnAccent} style={styles.icon} />
              <Text style={[styles.buttonText, { color: colors.textOnAccent }]}>Erase all data</Text>
            </>
          )}
        </TouchableOpacity>
      </View>

      <ParentalLock
        visible={lockVisible}
        title="Erase all data"
        onUnlock={runErase}
        onCancel={() => setLockVisible(false)}
      />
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
    shadowColor: '#000',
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
