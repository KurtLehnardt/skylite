/**
 * Importing photos from the photo library (issue #176), pure helpers.
 *
 * The system picker hands back temporary copies; each one is checked here,
 * then copied into <documents>/photos under a generated name
 * (lib/photo-import-run.ts). Nothing in this file touches the file system.
 */
import { imageExtensionOf } from './reward-image'
import { MAX_MEDIA_ITEMS, PHOTO_EXTENSIONS, isIsoUtc, toTakenAt, type MediaType } from './media'
import { VIDEO_TYPE_REASON, durationSecondsOf, videoExtensionOf, videoLimitReason } from './video'

/** Most photos one pick can add. The picker enforces it and the plan checks it again. */
export const MAX_IMPORT_BATCH = 50

/**
 * Longest side, in pixels, a stored photo may have. A bigger photo (a 48 MP
 * iPhone photo is 8064 x 6048) is shrunk on import with expo-image-manipulator,
 * keeping its aspect ratio, because a 4096 px photo is already about 64 MB
 * decoded and the iPad has 2 GB of memory.
 */
export const MAX_PHOTO_SIDE = 4096

/** JPEG quality of a shrunk photo (0 to 1). */
export const DOWNSCALE_JPEG_QUALITY = 0.85

/**
 * How many photos the picker may offer: at most MAX_IMPORT_BATCH and at most
 * the room left in the household. 0 means the household is full and the
 * picker should not open.
 */
export function pickerSelectionLimit(room: number): number {
  return Math.min(MAX_IMPORT_BATCH, Math.max(0, Math.floor(room)))
}

export const LIBRARY_FULL_TITLE = 'No room for more photos'
export const LIBRARY_FULL_MESSAGE = `This household already has ${MAX_MEDIA_ITEMS.toLocaleString('en-US')} photos and videos, the most a backup can hold. Delete some to add more.`

/** What the picker reports about one chosen item (a subset of ImagePickerAsset). */
export interface PickedAsset {
  uri: string
  fileName?: string | null
  mimeType?: string | null
  type?: string | null
  width?: number | null
  height?: number | null
  exif?: Record<string, unknown> | null
  /** Videos: length in milliseconds, as the picker reports it. */
  duration?: number | null
  /** Videos: file size in bytes, when the picker reports it. */
  fileSize?: number | null
}

/** A picked photo that passed the checks and is ready to copy. */
export interface ImportItem {
  /** 'video' items are copied as they are (no shrinking) and carry a duration. */
  kind: MediaType
  uri: string
  /** Lower-case extension of the stored file ('jpeg' becomes 'jpg'; 'jpg' when downscale is set). */
  ext: string
  /** The size that is stored: the target size when the photo is shrunk. Null for a video whose size is unknown. */
  width: number | null
  height: number | null
  /** Whole seconds, videos only (null for photos and for a video of unknown length). */
  durationSeconds: number | null
  /** Set when the photo is longer than MAX_PHOTO_SIDE: shrink to this size, saved as JPEG. */
  downscale: { width: number; height: number } | null
  /** ISO-8601 UTC, or null when the photo carries no usable date. */
  takenAt: string | null
  /** Shown in messages: the original file name, else 'Photo n'. */
  label: string
}

export interface SkippedItem {
  label: string
  reason: string
}

const MIME_EXTENSION: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
}

/** The photo extension for a picked item (file name first, then MIME type, then the uri), or null. */
export function photoExtensionOf(asset: Pick<PickedAsset, 'fileName' | 'mimeType' | 'uri'>): string | null {
  const known = (e: string | null | undefined): string | null => {
    const v = e?.toLowerCase() ?? null
    if (!v || !(PHOTO_EXTENSIONS as readonly string[]).includes(v)) return null
    return v === 'jpeg' ? 'jpg' : v
  }
  const fromName = known(asset.fileName ? imageExtensionOf(asset.fileName) : null)
  if (fromName) return fromName
  const fromMime = known(asset.mimeType ? MIME_EXTENSION[asset.mimeType.toLowerCase()] : null)
  if (fromMime) return fromMime
  return known(imageExtensionOf(asset.uri.split(/[?#]/)[0]))
}

export type SizeDecision =
  | { action: 'keep' }
  | { action: 'downscale'; width: number; height: number }
  | { action: 'reject'; reason: string }

export const PHOTO_UNREADABLE_REASON = 'The picture could not be read.'
export const PHOTO_TYPE_REASON = 'Only JPG, PNG, GIF, WebP and HEIC pictures can be added.'

/**
 * The size with the longest side at most MAX_PHOTO_SIDE and the same aspect
 * ratio (each side at least 1). A photo that already fits keeps its size.
 */
export function downscaleTarget(width: number, height: number): { width: number; height: number } {
  const longest = Math.max(width, height)
  if (longest <= MAX_PHOTO_SIDE) return { width, height }
  const k = MAX_PHOTO_SIDE / longest
  return {
    width: Math.max(1, Math.min(MAX_PHOTO_SIDE, Math.round(width * k))),
    height: Math.max(1, Math.min(MAX_PHOTO_SIDE, Math.round(height * k))),
  }
}

/**
 * What to do with a photo of this size: keep the file as it is (up to
 * MAX_PHOTO_SIDE), shrink it to the target size, or refuse it because its
 * size is missing or nonsense (the picture is unreadable).
 */
export function downscaleDecision(width: number | null | undefined, height: number | null | undefined): SizeDecision {
  if (!Number.isFinite(width) || !Number.isFinite(height) || !width || !height || width <= 0 || height <= 0) {
    return { action: 'reject', reason: PHOTO_UNREADABLE_REASON }
  }
  if (Math.max(width, height) <= MAX_PHOTO_SIDE) return { action: 'keep' }
  return { action: 'downscale', ...downscaleTarget(width, height) }
}

/** Items the household can still take before it reaches MAX_MEDIA_ITEMS. */
export function importRoom(existingCount: number): number {
  return Math.max(0, MAX_MEDIA_ITEMS - Math.max(0, Math.floor(existingCount)))
}

const EXIF_DATE = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/
const EXIF_OFFSET = /^([+-])(\d{2}):?(\d{2})$/
const FIRST_YEAR = 1900

function exifString(exif: Record<string, unknown>, key: string): string | null {
  const direct = exif[key]
  if (typeof direct === 'string') return direct
  // iOS nests the Exif block under '{Exif}'.
  const nested = exif['{Exif}']
  if (nested && typeof nested === 'object') {
    const v = (nested as Record<string, unknown>)[key]
    if (typeof v === 'string') return v
  }
  return null
}

/**
 * The date a photo was taken, from its EXIF data, as ISO-8601 UTC; null when
 * missing, unreadable, before 1900 or more than a day in the future. EXIF
 * stores local wall-clock time ('2026:12:05 17:04:11'); when the photo also
 * records its UTC offset that is used, otherwise the time is read in the
 * device's time zone.
 */
export function takenAtFromExif(exif: Record<string, unknown> | null | undefined, now: Date = new Date()): string | null {
  if (!exif || typeof exif !== 'object') return null
  // Each date has its own offset field; never pair a date with another one's offset.
  const pairs: Array<[string, string]> = [
    ['DateTimeOriginal', 'OffsetTimeOriginal'],
    ['DateTimeDigitized', 'OffsetTimeDigitized'],
    ['DateTime', 'OffsetTime'],
  ]
  let m: RegExpExecArray | null = null
  let offsetRaw: string | null = null
  for (const [dateKey, offsetKey] of pairs) {
    const raw = exifString(exif, dateKey)
    const found = raw ? EXIF_DATE.exec(raw.trim()) : null
    if (found) {
      m = found
      offsetRaw = exifString(exif, offsetKey)
      break
    }
  }
  if (!m) return null
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number)
  if (hour > 23 || minute > 59 || second > 59) return null
  // A date such as February 31 would roll over to March; refuse it.
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null
  const off = offsetRaw ? EXIF_OFFSET.exec(offsetRaw.trim()) : null
  let ms: number
  if (off) {
    const minutes = (off[1] === '-' ? -1 : 1) * (Number(off[2]) * 60 + Number(off[3]))
    ms = Date.UTC(year, month - 1, day, hour, minute, second) - minutes * 60_000
  } else {
    ms = new Date(year, month - 1, day, hour, minute, second).getTime()
  }
  if (!Number.isFinite(ms)) return null
  if (year < FIRST_YEAR || ms > now.getTime() + 24 * 60 * 60 * 1000) return null
  try {
    const iso = toTakenAt(ms)
    return isIsoUtc(iso) ? iso : null
  } catch {
    return null
  }
}

export type PhotoCheck = { ok: true; item: ImportItem } | { ok: false; skipped: SkippedItem }

/** Check one picked item: a photo type and a readable size (a big photo is marked for shrinking). */
export function checkPickedPhoto(asset: PickedAsset, index: number, now: Date = new Date()): PhotoCheck {
  const label = asset.fileName?.trim() || `Photo ${index + 1}`
  const skip = (reason: string): PhotoCheck => ({ ok: false, skipped: { label, reason } })
  if (asset.type === 'video' || (asset.mimeType ?? '').toLowerCase().startsWith('video/')) {
    const vext = videoExtensionOf(asset)
    if (!vext) return skip(VIDEO_TYPE_REASON)
    const why = videoLimitReason(asset.duration, asset.fileSize)
    if (why) return skip(why)
    const w = Number.isFinite(asset.width) && (asset.width as number) > 0 ? Math.round(asset.width as number) : null
    const h = Number.isFinite(asset.height) && (asset.height as number) > 0 ? Math.round(asset.height as number) : null
    return {
      ok: true,
      item: {
        kind: 'video',
        uri: asset.uri,
        ext: vext,
        width: w !== null && h !== null ? w : null,
        height: w !== null && h !== null ? h : null,
        durationSeconds: durationSecondsOf(asset.duration),
        downscale: null,
        takenAt: null,
        label,
      },
    }
  }
  const ext = photoExtensionOf(asset)
  if (!ext) return skip(PHOTO_TYPE_REASON)
  const size = downscaleDecision(asset.width, asset.height)
  if (size.action === 'reject') return skip(size.reason)
  const shrunk = size.action === 'downscale'
  return {
    ok: true,
    item: {
      kind: 'photo',
      uri: asset.uri,
      durationSeconds: null,
      ext: shrunk ? 'jpg' : ext,
      width: shrunk ? size.width : Math.round(asset.width as number),
      height: shrunk ? size.height : Math.round(asset.height as number),
      downscale: shrunk ? { width: size.width, height: size.height } : null,
      // Read from the picker's EXIF now, before any conversion drops it.
      takenAt: takenAtFromExif(asset.exif, now),
      label,
    },
  }
}

export interface ImportPlan {
  items: ImportItem[]
  skipped: SkippedItem[]
}

/**
 * Turn the picker's answer into what to copy and what to skip. At most
 * MAX_IMPORT_BATCH items and at most `room` (importRoom) are kept; the rest
 * are skipped with a reason, in the order they were picked.
 */
export function planImport(assets: readonly PickedAsset[], room: number, now: Date = new Date()): ImportPlan {
  const items: ImportItem[] = []
  const skipped: SkippedItem[] = []
  assets.forEach((asset, i) => {
    const label = asset.fileName?.trim() || `Photo ${i + 1}`
    if (i >= MAX_IMPORT_BATCH) {
      skipped.push({ label, reason: `Only ${MAX_IMPORT_BATCH} photos can be added at a time.` })
      return
    }
    const checked = checkPickedPhoto(asset, i, now)
    if (!checked.ok) {
      skipped.push(checked.skipped)
      return
    }
    if (items.length >= room) {
      skipped.push({ label, reason: `This household already has ${MAX_MEDIA_ITEMS} photos and videos, the most a backup can hold.` })
      return
    }
    items.push(checked.item)
  })
  return { items, skipped }
}

export interface ImportResult {
  /** Rows saved. */
  imported: number
  /**
   * Photos whose row could not be confirmed after an error (the check itself
   * failed). Their files are kept; they may or may not be in the album.
   */
  uncertain: number
  /** Items picked, including skipped ones. */
  total: number
  skipped: SkippedItem[]
  /** The user pressed Cancel before every item was done. */
  cancelled: boolean
}

/** "Adding 3 of 12" while a batch runs (done = items finished so far). */
export function importProgressLabel(done: number, total: number): string {
  const shown = Math.min(Math.max(done + 1, 1), Math.max(total, 1))
  return `Adding ${shown} of ${total}`
}

const photoWord = (n: number) => (n === 1 ? '1 photo' : `${n} photos`)

/** Most skipped items listed by name in the summary. */
const MAX_LISTED = 5

/**
 * The message shown after an import, or null when nothing needs saying
 * (everything was added and it was not cancelled).
 */
export function importSummary(result: ImportResult): { title: string; message: string } | null {
  const { imported, skipped, cancelled, uncertain } = result
  if (!cancelled && skipped.length === 0 && uncertain === 0) return null
  const lines: string[] = []
  lines.push(cancelled ? `Stopped after ${photoWord(imported)}.` : `Added ${photoWord(imported)}.`)
  if (skipped.length > 0) {
    lines.push(`${photoWord(skipped.length)} not added:`)
    for (const s of skipped.slice(0, MAX_LISTED)) lines.push(`${s.label}: ${s.reason}`)
    if (skipped.length > MAX_LISTED) lines.push(`and ${skipped.length - MAX_LISTED} more.`)
  }
  if (uncertain > 0) {
    lines.push(`${photoWord(uncertain)} could not be confirmed. Look in the album to see whether they were added.`)
  }
  return { title: cancelled ? 'Import cancelled' : imported === 0 ? 'Nothing was added' : 'Some photos were not added', message: lines.join('\n') }
}
