/**
 * Videos in the family's albums (issue #179), pure helpers.
 *
 * A video is a media row of type 'video' whose file lives next to the photos
 * (lib/media-files). The caps below keep an iPad with 2 GB of RAM and a
 * limited disk comfortable: a clip is played one at a time and streamed from
 * its file, never loaded whole, but a clip of an hour would also make every
 * backup with photos huge.
 */
import { imageExtensionOf } from './reward-image'
import { VIDEO_EXTENSIONS } from './media'

/** Largest video file one import accepts, in bytes. */
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024

/** Longest video one import accepts, in seconds. Longer clips are skipped, not cut. */
export const MAX_VIDEO_SECONDS = 120

/**
 * How long past its own length a video may hold the screen when it does not
 * report that it ended (a stalled decoder). After this the slideshow moves on.
 */
export const VIDEO_END_GRACE_MS = 5000

export const VIDEO_TYPE_REASON = 'Only MOV, MP4 and M4V videos can be added.'
export const VIDEO_UNREADABLE_REASON = 'The video could not be read.'
export const videoTooLongReason = (): string => `Videos can be at most ${MAX_VIDEO_SECONDS} seconds long.`
export const videoTooBigReason = (): string => `Videos can be at most ${Math.round(MAX_VIDEO_BYTES / 1024 / 1024)} MB.`

const MIME_EXTENSION: Readonly<Record<string, string>> = {
  'video/quicktime': 'mov',
  'video/mp4': 'mp4',
  'video/x-m4v': 'm4v',
  'video/m4v': 'm4v',
}

/** The video extension for a picked item (file name first, then MIME type, then the uri), or null. */
export function videoExtensionOf(asset: { fileName?: string | null; mimeType?: string | null; uri: string }): string | null {
  const known = (e: string | null | undefined): string | null => {
    const v = e?.toLowerCase() ?? null
    return v && (VIDEO_EXTENSIONS as readonly string[]).includes(v) ? v : null
  }
  const fromName = known(asset.fileName ? imageExtensionOf(asset.fileName) : null)
  if (fromName) return fromName
  const fromMime = known(asset.mimeType ? MIME_EXTENSION[asset.mimeType.toLowerCase()] : null)
  if (fromMime) return fromMime
  return known(imageExtensionOf(asset.uri.split(/[?#]/)[0]))
}

/**
 * Whole seconds for the media row from the picker's milliseconds, or null when
 * the duration is missing or nonsense (the column accepts null).
 */
export function durationSecondsOf(durationMs: number | null | undefined): number | null {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return null
  return Math.round(durationMs / 1000)
}

/**
 * Why a video is refused, or null when it may be added. A missing duration is
 * allowed (the clip then plays until it ends or the hold limit); a missing file
 * size is checked by the caller before this is asked, when it can be.
 */
export function videoLimitReason(durationMs: number | null | undefined, fileBytes: number | null | undefined): string | null {
  const seconds = durationSecondsOf(durationMs)
  // Compare the exact milliseconds so 120.4 s is not rounded into range.
  if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > MAX_VIDEO_SECONDS * 1000) return videoTooLongReason()
  if (seconds === null && durationMs !== null && durationMs !== undefined) return VIDEO_UNREADABLE_REASON
  if (typeof fileBytes === 'number' && Number.isFinite(fileBytes) && fileBytes > MAX_VIDEO_BYTES) return videoTooBigReason()
  return null
}

/** "0:07", "1:05", "12:30": a clip length for a badge. */
export function formatDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return ''
  const s = Math.round(seconds)
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${String(r).padStart(2, '0')}`
}

/** Spoken form of a clip length for VoiceOver: "1 minute 5 seconds". */
export function spokenDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return ''
  const s = Math.round(seconds)
  const m = Math.floor(s / 60)
  const r = s % 60
  const parts: string[] = []
  if (m > 0) parts.push(`${m} ${m === 1 ? 'minute' : 'minutes'}`)
  if (r > 0 || m === 0) parts.push(`${r} ${r === 1 ? 'second' : 'seconds'}`)
  return parts.join(' ')
}

/**
 * The most a video slide may stay on screen, in ms. A video normally ends on
 * its own and the slideshow moves on then (once the cycle interval has also
 * passed). This is the limit for a clip that never reports its end: its own
 * length plus a little, never below the interval and never more than
 * MAX_VIDEO_SECONDS plus the grace (a stored row's duration may be wrong or
 * missing, so the cap does not trust it).
 */
export function videoMaxHoldMs(durationSeconds: number | null | undefined, intervalMs: number): number {
  const ceiling = MAX_VIDEO_SECONDS * 1000 + VIDEO_END_GRACE_MS
  const own =
    typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds >= 0
      ? durationSeconds * 1000 + VIDEO_END_GRACE_MS
      : ceiling
  return Math.max(intervalMs, Math.min(own, ceiling))
}
