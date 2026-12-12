import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Image as RNImage } from 'react-native'
import * as ImagePicker from 'expo-image-picker'
import { File } from 'expo-file-system'
import { deleteMediaFile, storeMediaFile } from '../lib/media-files'
import { downscalePhoto } from '../lib/photo-downscale'
import {
  LIBRARY_FULL_MESSAGE,
  LIBRARY_FULL_TITLE,
  importRoom,
  pickerSelectionLimit,
  importSummary,
  type PickedAsset,
} from '../lib/photo-import'
import { runPhotoImport, type PhotoImportDeps } from '../lib/photo-import-run'
import { generateId } from '../lib/utils'
import { logError } from '../lib/logger'
import { releaseImportLock, tryAcquireImportLock } from '../lib/photo-import-lock'
import { getDb, getRepos } from '../lib/db/client'

export interface ImportProgress {
  done: number
  total: number
  cancelling: boolean
}

function readSize(uri: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => RNImage.getSize(uri, (width, height) => resolve({ width, height }), reject))
}

function readFileSize(uri: string): number | null {
  try {
    const f = new File(uri)
    return f.exists ? f.size : null
  } catch {
    return null
  }
}

function discardTemp(uri: string): void {
  try {
    const f = new File(uri)
    if (f.exists) f.delete()
  } catch {
    // the system clears its cache
  }
}

/**
 * Add photos and videos from the photo library: permission check, the system picker
 * (multi-select, up to MAX_IMPORT_BATCH), then runPhotoImport with progress
 * and Cancel. `progress` is null when no import is running.
 */
export function usePhotoImport(householdId: string | undefined): {
  progress: ImportProgress | null
  busy: boolean
  start: (albumId: string | null) => Promise<void>
  cancel: () => void
} {
  const [progress, setProgress] = useState<ImportProgress | null>(null)
  const [picking, setPicking] = useState(false)
  const cancelled = useRef(false)
  const holdsLock = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      // Leaving the screen stops the import; what was added stays.
      cancelled.current = true
    }
  }, [])

  const start = useCallback(
    async (albumId: string | null) => {
      if (!householdId) return
      if (!tryAcquireImportLock()) {
        Alert.alert('Already adding photos', 'Wait for the photos that are being added to finish.')
        return
      }
      holdsLock.current = true
      setPicking(true)
      try {
        // Check the room first: with the household full the picker must not open.
        const row = await (await getDb()).get<{ n: number }>('SELECT count(*) AS n FROM media WHERE household_id = ?', [householdId])
        const limit = pickerSelectionLimit(importRoom(row?.n ?? 0))
        if (limit === 0) {
          Alert.alert(LIBRARY_FULL_TITLE, LIBRARY_FULL_MESSAGE)
          return
        }
        const result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images', 'videos'],
          allowsMultipleSelection: true,
          selectionLimit: limit,
          orderedSelection: true,
          exif: true,
          quality: 1,
        })
        if (result.canceled || result.assets.length === 0) return
        const assets: PickedAsset[] = result.assets.map((a) => ({
          uri: a.uri,
          fileName: a.fileName,
          mimeType: a.mimeType,
          type: a.type,
          width: a.width,
          height: a.height,
          exif: a.exif ?? null,
          duration: a.duration ?? null,
          fileSize: a.fileSize ?? null,
        }))
        setPicking(false)
        cancelled.current = false
        setProgress({ done: 0, total: assets.length, cancelling: false })
        const repos = await getRepos()
        const deps: PhotoImportDeps = {
          newId: generateId,
          readSize,
          readFileSize,
          downscale: downscalePhoto,
          storeFile: storeMediaFile,
          deleteFile: deleteMediaFile,
          discardTemp,
          countExisting: async () =>
            ((await (await getDb()).get<{ n: number }>('SELECT count(*) AS n FROM media WHERE household_id = ?', [householdId]))?.n ?? 0),
          createRow: (input) => repos.media.create(input),
          rowExists: async (id) => (await repos.media.get(id)) !== null,
        }
        const outcome = await runPhotoImport(deps, assets, {
          householdId,
          albumId,
          isCancelled: () => cancelled.current,
          onProgress: (done, total) => mounted.current && setProgress({ done, total, cancelling: cancelled.current }),
        })
        const summary = importSummary(outcome)
        if (summary && mounted.current) Alert.alert(summary.title, summary.message)
      } catch (err) {
        logError('photo-import', err)
        Alert.alert('Could not add photos', err instanceof Error ? err.message : 'Please try again.')
      } finally {
        if (holdsLock.current) {
          holdsLock.current = false
          releaseImportLock()
        }
        if (mounted.current) {
          setPicking(false)
          setProgress(null)
        }
      }
    },
    [householdId]
  )

  const cancel = useCallback(() => {
    cancelled.current = true
    setProgress((p) => (p ? { ...p, cancelling: true } : p))
  }, [])

  return { progress, busy: picking || progress !== null, start, cancel }
}
