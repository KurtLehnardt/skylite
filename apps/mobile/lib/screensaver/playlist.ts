/**
 * The screensaver photo playlist (#178), pure: which photos play, in what
 * order, and where the slideshow continues when the photo set changes under
 * it. No React, no files, no database: the callers pass rows in and a
 * file-resolver where a file is needed, so every rule here is unit tested.
 *
 * Only ids, file names, captions and a video's length are kept (PlaylistEntry),
 * never the full media rows, so a playlist of thousands of photos stays a few hundred KB.
 */
import type { MediaRecord } from '../db/rows'
import type { MediaType } from '../media'
import type { AlbumMode } from './settings'

export interface PlaylistEntry {
  id: string
  fileName: string
  caption: string | null
  /** 'video' entries play instead of showing a still (#179). */
  kind: MediaType
  /** A video's length in whole seconds, or null when unknown (and for photos). */
  durationSeconds: number | null
}

/** The album fields selection needs. */
export interface AlbumFlags {
  id: string
  is_screensaver: boolean
}

export interface Selection {
  mode: AlbumMode
  /** Album ids, used when mode is 'chosen'. */
  albumIds: readonly string[]
}

/**
 * The photos and videos that may play, in the order given. Items in no album never play (an album is how a photo opts in);
 * in 'marked' mode only albums with is_screensaver count, in 'chosen' mode
 * only the albums named (an album that no longer exists simply matches nothing).
 */
export function selectPhotos(media: readonly MediaRecord[], albums: readonly AlbumFlags[], selection: Selection): PlaylistEntry[] {
  const allowed = new Set<string>()
  if (selection.mode === 'chosen') {
    const known = new Set(albums.map((a) => a.id))
    for (const id of selection.albumIds) if (known.has(id)) allowed.add(id)
  } else {
    for (const a of albums) if (a.is_screensaver) allowed.add(a.id)
  }
  const out: PlaylistEntry[] = []
  for (const m of media) {
    if (m.album_id === null || !allowed.has(m.album_id)) continue
    const video = m.type === 'video'
    out.push({ id: m.id, fileName: m.file_name, caption: m.caption, kind: video ? 'video' : 'photo', durationSeconds: video ? m.duration_seconds : null })
  }
  return out
}

/** 32-bit mixing of a string and a seed (FNV-1a, then the murmur3 finalizer). Deterministic, well spread. */
export function shuffleKey(id: string, seed: number): number {
  let h = (0x811c9dc5 ^ (seed | 0)) >>> 0
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b) >>> 0
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35) >>> 0
  h ^= h >>> 16
  return h >>> 0
}

/**
 * The playing order. Not shuffled: the order given (the screensaver passes
 * all photos newest first, see hooks/useScreensaverPlaylist). Shuffled:
 * sorted by a seeded hash of each id. That is a uniform shuffle, the same
 * seed gives the same order, and (unlike a Fisher-Yates pass) adding or
 * deleting a photo does not reorder the others, so the slideshow does not
 * jump when the library changes while it is showing.
 */
export function buildPlaylist(entries: readonly PlaylistEntry[], opts: { shuffle: boolean; seed: number }): PlaylistEntry[] {
  if (!opts.shuffle) return entries.slice()
  return entries
    .map((e) => ({ e, k: shuffleKey(e.id, opts.seed) }))
    .sort((a, b) => a.k - b.k || (a.e.id < b.e.id ? -1 : a.e.id > b.e.id ? 1 : 0))
    .map((x) => x.e)
}

/** The seed of pass `pass` (0, 1, 2, ...): a new order each time the playlist has been played through. Pass 0 is `seed` itself. */
export function passSeed(seed: number, pass: number): number {
  return pass === 0 ? seed : shuffleKey(`pass-${pass}`, seed)
}

/**
 * Where playback continues after the list changed. The photo on screen stays
 * (its new index) when it is still in the list; when it was removed, the first
 * photo after it in the OLD order that survived; failing that, the start.
 */
export function reconcileStart(prev: readonly PlaylistEntry[], prevCurrentId: string | null, next: readonly PlaylistEntry[]): number {
  if (next.length === 0 || prevCurrentId === null) return 0
  const nextIndex = new Map(next.map((e, i) => [e.id, i]))
  const same = nextIndex.get(prevCurrentId)
  if (same !== undefined) return same
  const from = prev.findIndex((e) => e.id === prevCurrentId)
  if (from < 0) return 0
  for (let step = 1; step < prev.length; step++) {
    const i = nextIndex.get(prev[(from + step) % prev.length].id)
    if (i !== undefined) return i
  }
  return 0
}

/**
 * The first entry at or after `from` (wrapping) that can play: not in
 * `skip` and with a file that resolves. `skip` is searched by id. Null when
 * none can (an empty list, every file gone): the overlay then shows the clock alone.
 */
export function firstPlayable<T extends PlaylistEntry>(
  entries: readonly T[],
  from: number,
  resolveUri: (entry: T) => string | null,
  skip: ReadonlySet<string> = new Set()
): { index: number; uri: string } | null {
  const n = entries.length
  for (let step = 0; step < n; step++) {
    const index = (((from + step) % n) + n) % n
    const e = entries[index]
    if (skip.has(e.id)) continue
    const uri = resolveUri(e)
    if (uri) return { index, uri }
  }
  return null
}

/**
 * Like firstPlayable but from `from` to the end only, without wrapping: the
 * slideshow uses it to find out whether the current pass has a next photo or
 * the playlist has to be played again (in a new order).
 */
export function firstPlayableAfter<T extends PlaylistEntry>(
  entries: readonly T[],
  from: number,
  resolveUri: (entry: T) => string | null,
  skip: ReadonlySet<string> = new Set()
): { index: number; uri: string } | null {
  for (let index = Math.max(0, from); index < entries.length; index++) {
    const e = entries[index]
    if (skip.has(e.id)) continue
    const uri = resolveUri(e)
    if (uri) return { index, uri }
  }
  return null
}
