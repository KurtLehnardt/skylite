/**
 * Import a recipe from a photo (issue #153), the flow without the platform.
 *
 * Pick a picture, read its text on the device, put the lines in reading order,
 * and hand back plain text for the user to correct. The picker, the native
 * recogniser and the file clean-up are passed in (components/recipes/importPhoto.ts
 * binds the real ones), so this runs in unit tests and nothing here touches the
 * network.
 */
import { blocksToText, type OcrBlock } from './ocr-order'

/** Longest side, in pixels, of the picture the recogniser reads. Bigger photos are shrunk while decoding. */
export const OCR_MAX_DIMENSION = 3072

export type PhotoSource = 'library' | 'camera'

export type PickOutcome = { kind: 'picked'; uri: string } | { kind: 'cancelled' } | { kind: 'denied' }

/** What the native recogniser returns (a subset: boxes are fractions of the image, top left origin). */
export interface RecognisedImage {
  /** Pixel size of the image that was read (gives the aspect ratio for straightening). */
  width?: number
  height?: number
  blocks: readonly OcrBlock[]
}

export interface PhotoImportDeps {
  /** The native recogniser, or null when this build has none (Expo Go, tests, Android). */
  recogniser: { recognizeAsync(uri: string, maxDimension: number): Promise<RecognisedImage> } | null
  pick(source: PhotoSource): Promise<PickOutcome>
  /** Removes the picker's temporary copy of the photo. Must not throw. */
  discard(uri: string): void
}

export type PhotoImportResult =
  | { kind: 'cancelled' }
  | { kind: 'unavailable'; message: string }
  | { kind: 'denied'; message: string }
  | { kind: 'empty'; message: string }
  | { kind: 'error'; message: string }
  | { kind: 'text'; text: string }

export const PHOTO_UNAVAILABLE_MESSAGE =
  'Reading text from a photo is not available in this version of the app. You can type or paste the recipe here instead.'
export const CAMERA_DENIED_MESSAGE =
  'OpenSlate does not have permission to use the camera. Allow it in Settings, or choose a photo from your library.'
export const NO_TEXT_MESSAGE = 'No text was found in that photo. Try a sharper, well lit picture, or type the recipe.'
export const RECOGNISE_FAILED_MESSAGE = 'Could not read text from that photo. Try another one, or type the recipe.'

/** Picks a photo, reads it on the device, and returns the text in reading order. Never throws. */
export async function importTextFromPhoto(source: PhotoSource, deps: PhotoImportDeps): Promise<PhotoImportResult> {
  // Check before opening the picker, so nobody picks a photo that cannot be read.
  const recogniser = deps.recogniser
  if (!recogniser) return { kind: 'unavailable', message: PHOTO_UNAVAILABLE_MESSAGE }

  let uri: string | null = null
  try {
    const picked = await deps.pick(source)
    if (picked.kind === 'cancelled') return { kind: 'cancelled' }
    if (picked.kind === 'denied') return { kind: 'denied', message: CAMERA_DENIED_MESSAGE }
    uri = picked.uri
    const result = await recogniser.recognizeAsync(uri, OCR_MAX_DIMENSION)
    const aspect = result && result.width && result.height ? result.width / result.height : 1
    const text = blocksToText(Array.isArray(result?.blocks) ? result.blocks : [], { aspect })
    if (text.trim() === '') return { kind: 'empty', message: NO_TEXT_MESSAGE }
    return { kind: 'text', text }
  } catch {
    return { kind: 'error', message: RECOGNISE_FAILED_MESSAGE }
  } finally {
    // The photo is never kept: only the text the user checks goes on.
    if (uri) deps.discard(uri)
  }
}
