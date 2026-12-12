/**
 * The kv key names. Split from kv.ts so code that only needs a name (repos,
 * pantry-keys) does not import expo-secure-store.
 */
export const KV_KEYS = {
  /** The member using this device (the "who am I" picker). */
  currentMemberId: 'current_member_id',
  /** '1' once onboarding has finished. */
  onboardingComplete: 'onboarding_complete',
  /**
   * The chosen color theme: a theme name or 'auto' (theme/themes.ts ThemeMode).
   * Device preference; not in BACKUP_KV_KEYS, so backups do not carry it.
   */
  themeMode: 'theme_mode',
  /** UTC ISO-8601 time of the last successful backup. */
  lastBackupAt: 'last_backup_at',
  /** Seeded by migration v1; identifies this device to a future sync engine. Do not remove. */
  deviceId: 'device_id',
  /**
   * '1' once ensureFreshInstallSecureReset() has cleared SECURE_KEYS for this
   * database. Absent means the database is new (first run, reinstall).
   */
  secureResetDone: 'secure_reset_done',
  /**
   * UNUSED since issue #96 (the cold-start admin check was removed: the app
   * always restores the last used profile). Kept so existing values are
   * harmless and backup import still resets it.
   */
  backgroundedAt: 'backgrounded_at',
  /**
   * '1' while an explicit Keychain wipe is owed: set INSIDE the restore and
   * erase-all transactions (lib/db/backup.ts), so the request survives a
   * crash or a Keychain failure after the commit. While it is set,
   * ensureFreshInstallSecureReset clears SECURE_KEYS even after onboarding,
   * and assertSecureReady refuses PIN writes until the clear is verified.
   */
  secureResetPending: 'secure_reset_pending',
  /**
   * INGREDIENT_KEY_VERSION.storage the pantry name_keys were made with
   * (lib/db/pantry-keys.ts). Device-local; not in BACKUP_KV_KEYS (a restore
   * recomputes the keys and stamps the running version).
   */
  pantryKeyVersion: 'pantry.keyVersion',
  /**
   * The Tasks sections the user collapsed on this device: a JSON array of
   * group keys (lib/tasks-group.ts). Device preference; not in BACKUP_KV_KEYS.
   */
  tasksCollapsedGroups: 'tasks.collapsedGroups',
  /**
   * The member chips picked on the Calendar screen: a JSON array of member ids
   * (lib/calendar-filter.ts). Empty or absent means every member shows.
   * Device preference; not in BACKUP_KV_KEYS.
   */
  calendarMemberFilter: 'calendar.memberFilter',
  /**
   * The screensaver settings: one JSON object (lib/screensaver/settings.ts).
   * Device preference (each wall iPad decides for itself); not in BACKUP_KV_KEYS.
   */
  screensaverSettings: 'screensaver.settings',
  /**
   * Set while Erase all data still owes the deletion of its files (photos,
   * cached backup copies): JSON { at: erase time ISO, attempts }, written
   * INSIDE the erase transaction (lib/db/backup.ts eraseAll) and cleared once
   * the files are gone. Only the LAUNCH sweep acts on it
   * (lib/backup/orphan-files.ts), deleting only files from before `at`; a
   * restore never does. Given up and logged after 3 failed launches. Device
   * state; not in BACKUP_KV_KEYS.
   */
  fileErasePending: 'file_erase_pending',
  /**
   * '1' when Settings > Backup > Include photos is on (issue #207). Absent or
   * anything else means off, the default. Device preference; not in
   * BACKUP_KV_KEYS.
   */
  backupIncludePhotos: 'backup.includePhotos',
  /**
   * Launches that failed to move a killed restore's staged files into place
   * (lib/backup/orphan-files.ts). After ERASE_FILE_ATTEMPTS the staging
   * folder is deleted anyway, so private pictures never stay in Caches.
   * Device state; not in BACKUP_KV_KEYS.
   */
  restoreStagingAttempts: 'backup.stagingAttempts',
} as const

export type KvKey = (typeof KV_KEYS)[keyof typeof KV_KEYS]
