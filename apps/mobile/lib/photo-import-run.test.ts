/** The import orchestration on real SQL (node driver) with a fake file store. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runMigrations } from './db/migrations'
import { createRepos } from './db/repos'
import { openNodeDriver } from './db/testing/node-driver'
import type { Repos } from './db/repos/types'
import { runPhotoImport, type PhotoImportDeps } from './photo-import-run'
import type { PickedAsset } from './photo-import'
import { MAX_MEDIA_ITEMS } from './media'

vi.mock('react-native-get-random-values', () => ({}))

let db: ReturnType<typeof openNodeDriver>
let repos: Repos
let files: Set<string>
let discarded: string[]
let released: string[]
let seq: number

const deps = (over: Partial<PhotoImportDeps> = {}): PhotoImportDeps => ({
  newId: () => `id${++seq}`,
  readSize: async () => ({ width: 800, height: 600 }),
  storeFile: (_src, name) => {
    files.add(name)
    return name
  },
  deleteFile: (name) => files.delete(name),
  downscale: async (uri, target) => ({ uri: `file:///cache/shrunk-${++seq}.jpg`, ...target }),
  discardTemp: (uri) => void discarded.push(uri),
  countExisting: async () => (await repos.media.list('h1')).length,
  createRow: (input) => repos.media.create(input),
  rowExists: async (id) => (await repos.media.get(id)) !== null,
  ...over,
})

const pick = (n: number, over: Partial<PickedAsset> = {}): PickedAsset[] =>
  Array.from({ length: n }, (_, i) => ({ uri: `file:///cache/${i}.jpg`, fileName: `p${i}.jpg`, width: 4000, height: 3000, ...over }))

beforeEach(async () => {
  db = openNodeDriver()
  await runMigrations(db)
  released = []
  repos = createRepos(db, { releaseMediaFile: (n) => void released.push(n) })
  await db.exec(`INSERT INTO households (id, name) VALUES ('h1', 'Home');`)
  files = new Set()
  discarded = []
  seq = 0
})
afterEach(() => db.close())

describe('runPhotoImport', () => {
  it('copies each file, saves each row in the album with size and date, and discards the temp copies', async () => {
    const album = await repos.albums.create({ household_id: 'h1', title: 'Trip' })
    const progress: Array<[number, number]> = []
    const assets = pick(3).map((a, i) => ({ ...a, exif: { DateTimeOriginal: `2026:12:0${i + 1} 10:00:00`, OffsetTimeOriginal: '+00:00' } }))
    const r = await runPhotoImport(deps(), assets, { householdId: 'h1', albumId: album.id, onProgress: (d, t) => progress.push([d, t]) })
    expect(r).toEqual({ imported: 3, uncertain: 0, total: 3, skipped: [], cancelled: false })
    const rows = await repos.media.list('h1', { albumId: album.id })
    expect(rows.map((m) => m.file_name)).toEqual(['id1.jpg', 'id3.jpg', 'id5.jpg'])
    expect(rows[0]).toMatchObject({ width: 4000, height: 3000, taken_at: '2026-12-01T10:00:00.000Z', type: 'photo', album_id: album.id })
    expect([...files]).toEqual(['id1.jpg', 'id3.jpg', 'id5.jpg'])
    expect(new Set(discarded).size).toBe(3)
    expect(progress[0]).toEqual([0, 3])
    expect(progress.at(-1)).toEqual([3, 3])
  })

  it('imports into no album and reads a missing size', async () => {
    const r = await runPhotoImport(deps(), pick(1, { width: 0, height: 0 }), { householdId: 'h1', albumId: null })
    expect(r.imported).toBe(1)
    expect(await repos.media.list('h1', { albumId: null })).toEqual([expect.objectContaining({ width: 800, height: 600 })])
  })

  it('skips a photo that cannot be sized and keeps going', async () => {
    const r = await runPhotoImport(deps({ readSize: async () => { throw new Error('nope') } }), [...pick(1, { fileName: 'ok.jpg' }), { uri: 'file:///x.jpg', fileName: 'nosize.jpg' }], {
      householdId: 'h1',
      albumId: null,
    })
    expect(r.imported).toBe(1)
    expect(r.skipped.map((s) => s.label)).toEqual(['nosize.jpg'])
    expect(files.size).toBe(1)
  })

  it('deletes the copied file when the row cannot be saved, and carries on', async () => {
    let n = 0
    const r = await runPhotoImport(
      deps({
        createRow: async (input) => {
          if (++n === 2) throw new Error('disk full')
          return repos.media.create(input)
        },
      }),
      pick(3),
      { householdId: 'h1', albumId: null }
    )
    expect(r.imported).toBe(2)
    expect(r.skipped).toEqual([{ label: 'p1.jpg', reason: 'disk full' }])
    expect([...files].sort()).toEqual(['id1.jpg', 'id5.jpg'])
    expect((await repos.media.list('h1')).map((m) => m.file_name).sort()).toEqual(['id1.jpg', 'id5.jpg'])
  })

  it('deletes a half-copied file when the copy fails', async () => {
    const r = await runPhotoImport(
      deps({
        storeFile: (_s, name) => {
          files.add(name)
          throw new Error('copy failed')
        },
      }),
      pick(1),
      { householdId: 'h1', albumId: null }
    )
    expect(r.imported).toBe(0)
    expect(files.size).toBe(0)
    expect(await repos.media.list('h1')).toEqual([])
  })

  it('stops on Cancel, keeping what was added', async () => {
    let done = 0
    const r = await runPhotoImport(deps(), pick(5), {
      householdId: 'h1',
      albumId: null,
      onProgress: (d) => void (done = d),
      isCancelled: () => done >= 1, // progress reports the index that just started
    })
    expect(r).toMatchObject({ imported: 2, total: 5, cancelled: true })
    expect(await repos.media.list('h1')).toHaveLength(2)
    expect(new Set(discarded).size).toBe(5)
  })

  it('respects the 20,000 item cap', async () => {
    const r = await runPhotoImport(deps({ countExisting: async () => MAX_MEDIA_ITEMS - 1 }), pick(3), { householdId: 'h1', albumId: null })
    expect(r.imported).toBe(1)
    expect(r.skipped).toHaveLength(2)
  })

  it('never lets a row name an unsafe file', async () => {
    const r = await runPhotoImport(deps({ newId: () => '../evil' }), pick(1), { householdId: 'h1', albumId: null })
    expect(r.imported).toBe(0)
    expect(files.size).toBe(0)
  })
})

describe('row check before a file is deleted', () => {
  it('keeps the file and counts the photo when createRow threw after the row was committed', async () => {
    const r = await runPhotoImport(
      deps({
        createRow: async (input) => {
          await repos.media.create(input)
          throw new Error('read back failed')
        },
      }),
      pick(1),
      { householdId: 'h1', albumId: null }
    )
    expect(r).toMatchObject({ imported: 1, skipped: [] })
    expect(files.size).toBe(1)
    expect(await repos.media.list('h1')).toHaveLength(1)
  })
  it('keeps the file and counts the photo as uncertain, not added, when the check itself fails', async () => {
    const r = await runPhotoImport(
      deps({
        createRow: async () => {
          throw new Error('boom')
        },
        rowExists: async () => {
          throw new Error('db gone')
        },
      }),
      pick(2),
      { householdId: 'h1', albumId: null }
    )
    expect(files.size).toBe(2)
    expect(r).toMatchObject({ imported: 0, uncertain: 2, skipped: [] })
  })
  it('passes the row id it checks, and the file is named from a different id', async () => {
    const ids: string[] = []
    await runPhotoImport(deps({ createRow: async (i) => (ids.push(i.id as string), repos.media.create(i)) }), pick(1), { householdId: 'h1', albumId: null })
    expect(ids).toHaveLength(1)
    expect((await repos.media.get(ids[0]))?.id).toBe(ids[0])
  })
})

describe('temporary picker copies', () => {
  it('deletes each picker copy as soon as its photo is done, before the next starts', async () => {
    const log: string[] = []
    await runPhotoImport(
      deps({
        storeFile: (src, name) => (log.push(`store ${src}`), files.add(name), name),
        discardTemp: (uri) => void log.push(`discard ${uri}`),
      }),
      pick(3),
      { householdId: 'h1', albumId: null }
    )
    expect(log.indexOf('discard file:///cache/0.jpg')).toBeLessThan(log.indexOf('store file:///cache/1.jpg'))
    expect(log.indexOf('discard file:///cache/1.jpg')).toBeLessThan(log.indexOf('store file:///cache/2.jpg'))
  })
  it('deletes the copies of skipped items at once', async () => {
    const log: string[] = []
    await runPhotoImport(
      deps({ storeFile: (src, name) => (log.push(`store ${src}`), files.add(name), name), discardTemp: (u) => void log.push(`discard ${u}`) }),
      [{ uri: 'file:///cache/bad.bmp', fileName: 'bad.bmp', width: 10, height: 10 }, ...pick(1)],
      { householdId: 'h1', albumId: null }
    )
    expect(log.indexOf('discard file:///cache/bad.bmp')).toBeLessThan(log.indexOf('store file:///cache/0.jpg'))
  })
})

describe('large photos are shrunk', () => {
  const big = (n: number, over: Partial<PickedAsset> = {}) => pick(n, { width: 8064, height: 6048, ...over })

  it('stores the shrunk JPEG, the target size and the EXIF date taken before conversion, then deletes the temp files', async () => {
    const copied: Array<{ src: string; name: string }> = []
    const r = await runPhotoImport(
      deps({
        downscale: async (uri, target) => {
          expect(uri).toBe('file:///cache/0.jpg')
          expect(target).toEqual({ width: 4096, height: 3072 })
          // The shrunk file carries no EXIF; the date must come from the picker.
          return { uri: 'file:///cache/shrunk.jpg', width: 4096, height: 3072 }
        },
        storeFile: (src, name) => {
          copied.push({ src, name })
          files.add(name)
          return name
        },
      }),
      big(1, { fileName: 'IMG_9000.HEIC', mimeType: 'image/heic', exif: { DateTimeOriginal: '2026:12:05 17:04:11', OffsetTimeOriginal: '+00:00' } }),
      { householdId: 'h1', albumId: null }
    )
    expect(r).toMatchObject({ imported: 1, skipped: [] })
    expect(copied).toEqual([{ src: 'file:///cache/shrunk.jpg', name: 'id1.jpg' }])
    const [row] = await repos.media.list('h1')
    expect(row).toMatchObject({ file_name: 'id1.jpg', width: 4096, height: 3072, taken_at: '2026-12-05T17:04:11.000Z' })
    expect(discarded).toContain('file:///cache/shrunk.jpg')
    expect(discarded).toContain('file:///cache/0.jpg')
  })

  it('does not shrink a photo that fits and copies the original', async () => {
    const down = vi.fn()
    const copied: string[] = []
    await runPhotoImport(
      deps({ downscale: down, storeFile: (src, name) => (copied.push(src), files.add(name), name) }),
      pick(1),
      { householdId: 'h1', albumId: null }
    )
    expect(down).not.toHaveBeenCalled()
    expect(copied).toEqual(['file:///cache/0.jpg'])
  })

  it('works on one photo at a time: each is shrunk, copied and cleaned up before the next starts', async () => {
    const log: string[] = []
    let open = 0
    let maxOpen = 0
    const r = await runPhotoImport(
      deps({
        downscale: async (uri, target) => {
          open++
          maxOpen = Math.max(maxOpen, open)
          log.push(`down ${uri}`)
          await new Promise((res) => setTimeout(res, 5))
          open--
          return { uri: `${uri}.shrunk`, ...target }
        },
        storeFile: (src, name) => (log.push(`store ${src}`), files.add(name), name),
        discardTemp: (uri) => void log.push(`discard ${uri}`),
      }),
      big(3),
      { householdId: 'h1', albumId: null }
    )
    expect(r.imported).toBe(3)
    expect(maxOpen).toBe(1)
    // The order for photo 0 is complete before photo 1 is opened.
    expect(log.indexOf('discard file:///cache/0.jpg.shrunk')).toBeLessThan(log.indexOf('down file:///cache/1.jpg'))
    expect(log.indexOf('discard file:///cache/1.jpg.shrunk')).toBeLessThan(log.indexOf('down file:///cache/2.jpg'))
    expect(log.filter((l) => l.startsWith('down '))).toHaveLength(3)
  })

  it('refuses only a photo that fails to decode, with the unreadable message, and carries on', async () => {
    let n = 0
    const r = await runPhotoImport(
      deps({
        downscale: async (uri, target) => {
          if (++n === 2) throw new Error('decode failed')
          return { uri: `${uri}.shrunk`, ...target }
        },
      }),
      big(3),
      { householdId: 'h1', albumId: null }
    )
    expect(r.imported).toBe(2)
    expect(r.skipped).toEqual([{ label: 'p1.jpg', reason: 'The picture could not be read.' }])
    expect(await repos.media.list('h1')).toHaveLength(2)
    expect(files.size).toBe(2)
  })

  it('deletes the stored file and the shrunk temp file when the row fails', async () => {
    const r = await runPhotoImport(
      deps({ createRow: async () => { throw new Error('disk full') } }),
      big(1),
      { householdId: 'h1', albumId: null }
    )
    expect(r.imported).toBe(0)
    expect(files.size).toBe(0)
    expect(discarded.some((u) => u.includes('shrunk-'))).toBe(true)
  })
})

describe('runPhotoImport: videos (#179)', () => {
  const clip = (i: number, over: Partial<PickedAsset> = {}): PickedAsset => ({
    uri: `file:///cache/c${i}.mov`,
    fileName: `c${i}.mov`,
    mimeType: 'video/quicktime',
    type: 'video',
    width: 1920,
    height: 1080,
    duration: 9_600,
    fileSize: 10_000_000,
    ...over,
  })
  it('stores a video as a video row with its duration, never shrinks it, and discards the temp copy', async () => {
    const downscale = vi.fn()
    const r = await runPhotoImport(deps({ downscale }), [clip(0)], { householdId: 'h1', albumId: null })
    expect(r).toMatchObject({ imported: 1, skipped: [] })
    expect(downscale).not.toHaveBeenCalled()
    const [row] = await repos.media.list('h1')
    expect(row).toMatchObject({ type: 'video', file_name: 'id1.mov', width: 1920, height: 1080, duration_seconds: 10 })
    expect(files.has('id1.mov')).toBe(true)
    expect(discarded).toContain('file:///cache/c0.mov')
  })
  it('reads the file size when the picker gives none, and refuses a file over the cap', async () => {
    const readFileSize = vi.fn(() => 300 * 1024 * 1024)
    const r = await runPhotoImport(deps({ readFileSize }), [clip(0, { fileSize: null })], { householdId: 'h1', albumId: null })
    expect(readFileSize).toHaveBeenCalled()
    expect(r.imported).toBe(0)
    expect(r.skipped[0].reason).toMatch(/at most 200 MB/)
    expect(files.size).toBe(0)
    expect(discarded).toContain('file:///cache/c0.mov')
  })
  it('does not ask the image decoder for the size of a video and mixes with photos', async () => {
    const readSize = vi.fn(async () => ({ width: 800, height: 600 }))
    const r = await runPhotoImport(deps({ readSize }), [clip(0, { width: null, height: null }), ...pick(1, { width: 800, height: 600 })], {
      householdId: 'h1',
      albumId: null,
    })
    expect(readSize).not.toHaveBeenCalled()
    expect(r.imported).toBe(2)
    const rows = await repos.media.list('h1', { order: 'oldest' })
    expect(rows.map((m) => m.type).sort()).toEqual(['photo', 'video'])
    expect(rows.find((m) => m.type === 'video')).toMatchObject({ width: null, height: null })
  })
  it('deletes the stored video file when its row cannot be saved', async () => {
    const r = await runPhotoImport(deps({ createRow: async () => { throw new Error('disk full') } }), [clip(0)], { householdId: 'h1', albumId: null })
    expect(r.imported).toBe(0)
    expect(files.size).toBe(0)
  })
})

describe('deleting through the repos releases the file after commit', () => {
  it('releases the file names of deleted photos and of an album deleted with its photos', async () => {
    const album = await repos.albums.create({ household_id: 'h1', title: 'A' })
    await runPhotoImport(deps(), pick(3), { householdId: 'h1', albumId: album.id })
    const [first] = await repos.media.list('h1', { albumId: album.id })
    expect(await repos.media.removeMany([first.id])).toBe(1)
    expect(released).toEqual([first.file_name])
    await repos.albums.remove(album.id, { deleteMedia: true })
    expect(released).toHaveLength(3)
    expect(await repos.media.list('h1')).toEqual([])
  })
  it('keeps the photos when an album is deleted without deleteMedia', async () => {
    const album = await repos.albums.create({ household_id: 'h1', title: 'A' })
    await runPhotoImport(deps(), pick(2), { householdId: 'h1', albumId: album.id })
    await repos.albums.remove(album.id)
    expect(released).toEqual([])
    expect(await repos.media.list('h1', { albumId: null })).toHaveLength(2)
  })
})
