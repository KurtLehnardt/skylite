/**
 * The Import menu entries and which of them are switched on.
 *
 * Entries whose work is not merged yet stay hidden. Turn one on by flipping its
 * flag in IMPORT_FEATURES (R4 did this for 'web', R7 did it for 'photo').
 */
import { pinterestGuidance, type PinterestGuidance } from '@skylite/shared'

export type ImportSourceId = 'paste' | 'file' | 'web' | 'photo'

export interface ImportSource {
  id: ImportSourceId
  label: string
  hint: string
}

/** Every entry in menu order, shown or not. */
export const IMPORT_SOURCES: readonly ImportSource[] = [
  { id: 'paste', label: 'Paste text', hint: 'Paste a recipe you copied' },
  { id: 'file', label: 'From a file', hint: 'Choose a plain text or Markdown file' },
  { id: 'web', label: 'From a web page', hint: 'Fetch a recipe from a link' },
  { id: 'photo', label: 'From a photo', hint: 'Read a recipe from a picture, on this iPad' },
]

export type ImportFeatures = Readonly<Record<ImportSourceId, boolean>>

/** `web` is on since R4 (#150) and `photo` since R7 (#153). */
export const IMPORT_FEATURES: ImportFeatures = {
  paste: true,
  file: true,
  web: true,
  photo: true,
}

/**
 * The flags with photo import limited to builds that can read a photo. Expo Go,
 * Android and the web have no text recognition module, so there the menu and the
 * Pinterest guidance offer Paste text instead of a photo entry that cannot work.
 */
export function withPhotoAvailability(photoAvailable: boolean, features: ImportFeatures = IMPORT_FEATURES): ImportFeatures {
  return { ...features, photo: features.photo && photoAvailable }
}

/** The entries the menu shows, in order. */
export function visibleImportSources(features: ImportFeatures = IMPORT_FEATURES): ImportSource[] {
  return IMPORT_SOURCES.filter((s) => features[s.id])
}

/**
 * What the app says when the user pastes a Pinterest pin. It never opens the pin
 * (Pinterest's terms forbid it). "Import from a photo" is offered only when the
 * photo entry is switched on; until then it offers Paste text.
 */
export function pinterestIpadGuidance(features: ImportFeatures = IMPORT_FEATURES): PinterestGuidance {
  return pinterestGuidance({ platform: 'ipad', photoImport: features.photo })
}
