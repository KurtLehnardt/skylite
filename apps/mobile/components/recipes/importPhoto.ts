/**
 * The real platform pieces for importing a recipe from a photo: the system
 * picker or the camera, the native recogniser (Apple Vision, on the device),
 * and removing the temporary copy of the picture. The flow itself is pure and
 * lives in lib/recipe-import/photo-flow.ts.
 */
import { Linking } from 'react-native'
import * as ImagePicker from 'expo-image-picker'
import { deleteFileQuietly } from '../../lib/backup/cache-files'
import { importTextFromPhoto, type PhotoImportDeps, type PhotoImportResult, type PhotoSource, type PickOutcome } from '../../lib/recipe-import/photo-flow'
import { IMPORT_FEATURES, withPhotoAvailability, type ImportFeatures } from '../../lib/recipe-import/sources'
import { getTextRecognition } from '../../modules/openslate-text-recognition'

/** True when this build can read text from a photo (the native module is present). */
export function photoRecognitionAvailable(): boolean {
  return getTextRecognition() !== null
}

/** The import flags for this build: photo import only where the text recognition module is present. */
export function currentImportFeatures(): ImportFeatures {
  return withPhotoAvailability(photoRecognitionAvailable(), IMPORT_FEATURES)
}

async function pickPhoto(source: PhotoSource): Promise<PickOutcome> {
  const options: ImagePicker.ImagePickerOptions = {
    mediaTypes: ['images'],
    allowsEditing: false,
    allowsMultipleSelection: false,
    exif: false,
  }
  if (source === 'camera') {
    const permission = await ImagePicker.requestCameraPermissionsAsync()
    if (!permission.granted) return { kind: 'denied' }
    const shot = await ImagePicker.launchCameraAsync(options)
    const asset = shot.canceled ? null : shot.assets?.[0]
    return asset ? { kind: 'picked', uri: asset.uri } : { kind: 'cancelled' }
  }
  // The library uses the system picker, which needs no permission and shows the app only the chosen photo.
  const picked = await ImagePicker.launchImageLibraryAsync(options)
  const asset = picked.canceled ? null : picked.assets?.[0]
  return asset ? { kind: 'picked', uri: asset.uri } : { kind: 'cancelled' }
}

/** Picks a photo (library or camera), reads its text on the device and removes the cache copy. */
export function pickRecipePhotoText(source: PhotoSource): Promise<PhotoImportResult> {
  const deps: PhotoImportDeps = {
    recogniser: getTextRecognition(),
    pick: pickPhoto,
    discard: (uri) => void deleteFileQuietly(uri),
  }
  return importTextFromPhoto(source, deps)
}

/** Opens this app's page in iOS Settings (where the camera permission can be turned on). Never throws. */
export async function openAppSettings(): Promise<boolean> {
  try {
    await Linking.openSettings()
    return true
  } catch {
    return false
  }
}
