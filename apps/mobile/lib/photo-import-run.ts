/**
 * Runs one photo import (issue #176): copy each checked item into
 * <documents>/photos, then save its row right away.
 *
 * The file system and database are passed in (PhotoImportDeps) so this runs
 * under vitest with the node SQLite driver. The app binds them to
 * storeMediaFile / deleteMediaFile (lib/media-files) and repos.media.create.
 *
 * Photos are handled strictly one at a time (a loop of awaits): a big photo is
 * shrunk, copied, saved, and its temporary files are deleted before the next
 * one is opened, so at most one decoded photo is in memory on a 2 GB iPad.
 *
 * Post-commit file pattern, as for reward pictures: the file is copied first
 * and the row follows at once. A file stored by the running app is never swept
 * in between (lib/media-files storedThisSession); if the row cannot be saved
 * the file is deleted here, and a crash between the two leaves a file the
 * next launch moves to photos-trash. One failing item never stops the rest.
 */
import { mediaFileName } from './media'
import { PHOTO_UNREADABLE_REASON, importRoom, planImport, type ImportResult, type PickedAsset, type SkippedItem } from './photo-import'
import type { MediaCreate } from './db/repos/types'

export interface PhotoImportDeps {
  newId(): string
  /** The size of a picked item whose size the picker did not report. */
  readSize(uri: string): Promise<{ width: number; height: number }>
  /** Size in bytes of a picked file (a video whose size the picker did not report), or null when unknown. */
  readFileSize?(uri: string): number | null
  /** Copy a picked file into photos/<name>; throws on failure. */
  storeFile(sourceUri: string, name: string): string
  deleteFile(name: string): boolean
  /**
   * Shrink the photo at `uri` to `target` (same aspect ratio) and save it as a
   * JPEG in a temporary file; resolves that file and its size. Must free the
   * decoded image before it resolves. Throws when the photo cannot be decoded.
   */
  downscale(uri: string, target: { width: number; height: number }): Promise<{ uri: string; width: number; height: number }>
  /** Delete a temporary copy (the picker's, or a shrunk one); must not throw. */
  discardTemp(uri: string): void
  /** Items the household already has (media rows). */
  countExisting(): Promise<number>
  createRow(input: MediaCreate): Promise<unknown>
  /** Whether a media row with this id exists (checked before a file is deleted after createRow threw). */
  rowExists(id: string): Promise<boolean>
}

export interface PhotoImportOptions {
  householdId: string
  /** Album the photos land in; null for none (All photos only). */
  albumId: string | null
  /** Called before each item starts: done items so far, and how many will be copied. */
  onProgress?: (done: number, total: number) => void
  /** Checked before each item; true stops the import (items already added stay). */
  isCancelled?: () => boolean
  now?: Date
}

/** Delete a temporary copy; best effort (the system clears its cache, and the launch sweep too). */
function discard(deps: PhotoImportDeps, uri: string): void {
  try {
    deps.discardTemp(uri)
  } catch {
    // ignore
  }
}

const errorText = (err: unknown) => (err instanceof Error && err.message ? err.message : 'It could not be added.')

export async function runPhotoImport(
  deps: PhotoImportDeps,
  picked: readonly PickedAsset[],
  opts: PhotoImportOptions
): Promise<ImportResult> {
  try {
    // Fill in sizes the picker left out, so the size limit can be checked.
    const assets: PickedAsset[] = []
    for (const a of picked) {
      if (a.type === 'video' || a.mimeType?.toLowerCase().startsWith('video/')) {
        // Videos keep the size the picker gave (none is fine), but their file size must be known for the cap.
        let fileSize = a.fileSize ?? null
        if (fileSize === null) {
          try {
            fileSize = deps.readFileSize?.(a.uri) ?? null
          } catch {
            fileSize = null
          }
        }
        assets.push({ ...a, fileSize })
        continue
      }
      if (a.width && a.height) {
        assets.push(a)
        continue
      }
      try {
        const size = await deps.readSize(a.uri)
        assets.push({ ...a, width: size.width, height: size.height })
      } catch {
        assets.push({ ...a, width: 0, height: 0 })
      }
    }

    const plan = planImport(assets, importRoom(await deps.countExisting()), opts.now)
    const skipped: SkippedItem[] = [...plan.skipped]
    // Copies of items that will not be imported are not needed any more.
    const wanted = new Set(plan.items.map((it) => it.uri))
    for (const a of assets) if (!wanted.has(a.uri)) discard(deps, a.uri)
    let imported = 0
    let uncertain = 0
    let cancelled = false

    for (let i = 0; i < plan.items.length; i++) {
      if (opts.isCancelled?.()) {
        cancelled = true
        break
      }
      opts.onProgress?.(i, plan.items.length)
      const item = plan.items[i]
      let name: string | null = null
      let rowId: string | null = null
      let shrunkUri: string | null = null
      try {
        let source = item.uri
        let { width, height } = item
        if (item.downscale) {
          try {
            const out = await deps.downscale(item.uri, item.downscale)
            shrunkUri = out.uri
            source = out.uri
            if (out.width > 0 && out.height > 0) ({ width, height } = out)
          } catch {
            // Only a photo that fails to decode is refused.
            skipped.push({ label: item.label, reason: PHOTO_UNREADABLE_REASON })
            continue
          }
        }
        name = mediaFileName(deps.newId(), item.ext)
        const stored = deps.storeFile(source, name)
        rowId = deps.newId()
        await deps.createRow({
          id: rowId,
          household_id: opts.householdId,
          album_id: opts.albumId,
          type: item.kind,
          file_name: stored,
          width,
          height,
          ...(item.kind === 'video' ? { duration_seconds: item.durationSeconds } : {}),
          taken_at: item.takenAt,
        })
        imported++
      } catch (err) {
        // createRow can throw after its transaction committed (it reads the
        // row back). Delete the file only when no row names it; a check that
        // itself fails keeps the file, because a leftover file is harmless
        // (the launch sweep moves it to photos-trash) and a lost photo is not.
        let rowSaved = false
        let unknown = false
        if (rowId) {
          try {
            rowSaved = await deps.rowExists(rowId)
          } catch {
            unknown = true
          }
        }
        if (unknown) {
          // Neither added nor failed as far as we know: say so.
          uncertain++
        } else if (rowSaved) {
          imported++
        } else {
          if (name) deps.deleteFile(name)
          skipped.push({ label: item.label, reason: errorText(err) })
        }
      } finally {
        // Each temporary copy goes as soon as its photo is done, not at the end of the batch.
        if (shrunkUri) discard(deps, shrunkUri)
        discard(deps, item.uri)
      }
    }
    opts.onProgress?.(imported, plan.items.length)
    return { imported, uncertain, total: picked.length, skipped, cancelled }
  } finally {
    // Anything left (a cancelled batch, or a failure before the loop).
    for (const a of picked) discard(deps, a.uri)
  }
}
