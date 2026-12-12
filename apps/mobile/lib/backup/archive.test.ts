/**
 * Backups with photos (issue #207), end to end: real SQL (node driver), the
 * real backup and restore flows, and a byte-accurate in-memory file system
 * that records the largest buffer ever read or written.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '../db/migrations'
import { openNodeDriver } from '../db/testing/node-driver'
import { FAKE_PATHS as P, makeFakeBackupIo, virtualByte, type FakeBackupIo } from '../db/testing/fake-backup-io'

vi.mock('expo-secure-store', () => ({
  deleteItemAsync: async () => undefined,
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
}))

const { backupFlow, eraseFlow, restoreFlow, INCLUDE_PHOTOS_PRIVACY_NOTE, RESTORE_FILES_FAILED } = await import('./flows')
const { currentBackupJob } = await import('./busy')
const archive = await import('./archive')
const { ARCHIVE_JSON_ENTRY, archiveFileName, estimatePhotoBackup, formatBytes, isArchiveFile, MAX_ARCHIVE_ENTRIES, MAX_ARCHIVE_REWARD_IMAGE_BYTES } = archive
const { BLOCK, CHUNK_BYTES, encodeHeader, entryBytes, finishArchive, writeEntry } = await import('./tar')
const { exportJson, BACKUP_KV_KEYS } = await import('../db/backup')
const { MAX_VIDEO_BYTES } = await import('../video')
const { KV_KEYS, kvGet } = await import('../db/kv')
const { getIncludePhotos, setIncludePhotos } = await import('./include-photos')

type Db = ReturnType<typeof openNodeDriver>
const NOW = new Date('2026-12-11T09:00:00.000Z')
const PICKED = '/cache/DocumentPicker/picked.tar'
const ONBOARDING = { requireAdmin: false, pin: false }

let src: Db
let dst: Db
let srcIo: FakeBackupIo
let dstIo: FakeBackupIo
beforeEach(async () => {
  src = openNodeDriver()
  dst = openNodeDriver()
  await runMigrations(src)
  await runMigrations(dst)
  srcIo = makeFakeBackupIo()
  dstIo = makeFakeBackupIo()
})
afterEach(() => {
  src.close()
  dst.close()
})

async function seed(d: Db, opts: { name?: string; photos?: string[]; reward?: string; badAlbum?: boolean } = {}) {
  await d.run(`INSERT INTO households (id, name) VALUES ('h1', ?)`, [opts.name ?? 'Home'])
  await d.run(`INSERT INTO members (id, household_id, name, role, color) VALUES ('m1', 'h1', 'Ann', 'admin', '#f00')`)
  await d.run(`INSERT INTO kv (key, value) VALUES ('onboarding_complete', '1')`)
  for (const [i, n] of (opts.photos ?? []).entries()) {
    await d.run(`INSERT INTO media (id, household_id, type, file_name) VALUES (?, 'h1', ?, ?)`, [
      `p${i}`,
      /\.(mov|mp4|m4v)$/i.test(n) ? 'video' : 'photo',
      n,
    ])
  }
  if (opts.reward) {
    await d.run(`INSERT INTO rewards (id, household_id, title, star_cost, image_url) VALUES ('r1', 'h1', 'R', 1, ?)`, [
      `file:${opts.reward}`,
    ])
  }
  await d.run(`INSERT INTO rewards (id, household_id, title, star_cost, image_url) VALUES ('r2', 'h1', 'Icon', 1, 'icon:star')`)
}

const householdName = async (d: Db) => (await d.get<{ name: string }>('SELECT name FROM households'))?.name ?? null

function ui(confirm: boolean[] = [true]) {
  const answers = [...confirm]
  const log: string[] = []
  return {
    log,
    confirm: vi.fn(async (title: string, _message?: string, _confirmText?: string, _style?: string) => {
      log.push(`confirm:${title}`)
      return answers.shift() ?? false
    }),
    alert: vi.fn(async (title: string, message: string) => {
      log.push(`alert:${title}:${message}`)
    }),
  }
}

/** Run backupFlow on `src`; resolves the shared file's bytes (null when nothing was shared). */
async function runBackup(opts: { includePhotos: boolean; confirm?: boolean[]; io?: FakeBackupIo }) {
  const io = opts.io ?? srcIo
  const u = ui(opts.confirm)
  let shared: Uint8Array | null = null
  let sharedUri: string | null = null
  const writeFile = vi.fn((name: string, text: string) => {
    io.makeDir(P.cache)
    io.writeText(`${P.cache}/${name}`, text)
    return `${P.cache}/${name}`
  })
  const ok = await backupFlow({
    ...u,
    getDb: async () => src,
    appVersion: '1.0',
    now: () => NOW,
    writeFile,
    share: async (uri) => {
      sharedUri = uri
      shared = io.discard.has(uri) ? null : io.bytes(uri)
      return true
    },
    deleteFile: (uri) => io.remove(uri),
    includePhotos: opts.includePhotos,
    archive: { io, paths: P },
  })
  return { ok, shared: shared as Uint8Array | null, sharedUri: sharedUri as string | null, ui: u, writeFile }
}

/** Run restoreFlow on `dst` with `bytes` as the picked file. */
async function runRestore(bytes: Uint8Array, opts: { confirm?: boolean[]; afterRestore?: () => Promise<unknown> } = {}) {
  const u = ui(opts.confirm)
  dstIo.put(PICKED, bytes)
  const readText = vi.fn(async (uri: string) => new TextDecoder().decode(dstIo.bytes(uri)))
  const result = await restoreFlow(
    {
      ...u,
      currentMember: () => ({ role: 'admin' as const }),
      isPinSet: async () => false,
      requestPin: async () => true,
      hasAdminAccessNow: async () => true,
      getDb: async () => dst,
      pickFile: async () => ({ uri: PICKED, size: bytes.length }),
      readText,
      deleteFile: (uri) => dstIo.remove(uri),
      afterRestore: opts.afterRestore,
      archive: { io: dstIo, paths: P },
    },
    ONBOARDING
  )
  return { result, ui: u, readText }
}

const bytesOf = (n: number, seed: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff)

/** An archive built by hand: [path, body] entries in order. */
function tarOf(entries: [string, Uint8Array][]): Uint8Array {
  const io = makeFakeBackupIo()
  io.makeDir('/t')
  const sink = io.openWrite('/t/a.tar')
  for (const [i, [path, body]] of entries.entries()) {
    io.put(`/t/${i}`, body)
    const s = io.openRead(`/t/${i}`)
    writeEntry(sink, path, body.length, s)
    s.close()
  }
  finishArchive(sink)
  sink.close()
  return io.bytes('/t/a.tar')
}

/** A header with any name and type (bypassing the writer's checks), with a valid checksum. */
function rawHeader(name: string, size: number, type = '0'): Uint8Array {
  const h = encodeHeader('x', size)
  h.fill(0, 0, 100)
  for (let i = 0; i < name.length && i < 100; i++) h[i] = name.charCodeAt(i)
  h[156] = type.charCodeAt(0)
  h.fill(0x20, 148, 156)
  let sum = 0
  for (const b of h) sum += b
  const s = sum.toString(8).padStart(6, '0')
  for (let i = 0; i < 6; i++) h[148 + i] = s.charCodeAt(i)
  h[154] = 0
  return h
}

/** `good` with a raw entry spliced in after its first entry. */
function withRawEntry(good: Uint8Array, header: Uint8Array, body: Uint8Array, firstEntryBytes: number): Uint8Array {
  const pad = (BLOCK - (body.length % BLOCK)) % BLOCK
  const out = new Uint8Array(good.length + BLOCK + body.length + pad)
  out.set(good.subarray(0, firstEntryBytes))
  out.set(header, firstEntryBytes)
  out.set(body, firstEntryBytes + BLOCK)
  out.set(good.subarray(firstEntryBytes), firstEntryBytes + BLOCK + body.length + pad)
  return out
}

async function jsonOf(d: Db) {
  return new TextEncoder().encode(JSON.stringify(await exportJson(d)))
}

/** Restore must have changed nothing on the target device. */
async function expectUnchanged(before: string[]) {
  expect(await householdName(dst)).toBe('Before')
  expect(dstIo.under('/docs')).toEqual(before)
  expect(dstIo.under(P.staging)).toEqual([])
  expect(dstIo.fileSize(PICKED)).toBeNull()
  expect(dstIo.openHandles).toBe(0)
}

describe('Include photos setting', () => {
  it('is off by default, turns on and off, and is never part of a backup', async () => {
    expect(await getIncludePhotos(dst)).toBe(false)
    await setIncludePhotos(dst, true)
    expect(await getIncludePhotos(dst)).toBe(true)
    expect(await kvGet(dst, KV_KEYS.backupIncludePhotos)).toBe('1')
    expect(BACKUP_KV_KEYS as readonly string[]).not.toContain(KV_KEYS.backupIncludePhotos)
    await setIncludePhotos(dst, false)
    expect(await getIncludePhotos(dst)).toBe(false)
  })

  it('a backup without the option is the plain JSON file, as before', async () => {
    await seed(src, { photos: ['a.jpg'] })
    srcIo.put(`${P.photos}/a.jpg`, bytesOf(100, 1))
    const { ok, shared, writeFile, ui: u } = await runBackup({ includePhotos: false })
    expect(ok).toBe(true)
    expect(writeFile).toHaveBeenCalledWith('openslate-backup-2026-12-11.json', expect.any(String))
    expect(JSON.parse(new TextDecoder().decode(shared!)).format).toBe('openslate-backup')
    expect(u.confirm).not.toHaveBeenCalled()
  })
})

describe('size estimate', () => {
  it('counts the files present that rows name, with archive overhead, and leaves out icons and missing files', async () => {
    await seed(src, { photos: ['a.jpg', 'b.mov', 'gone.jpg'], reward: 'r.png' })
    srcIo.put(`${P.photos}/a.jpg`, bytesOf(1000, 1))
    srcIo.putVirtual(`${P.photos}/b.mov`, 5_000_000)
    srcIo.put(`${P.rewardImages}/r.png`, bytesOf(10, 2))
    srcIo.put(`${P.photos}/unreferenced.jpg`, bytesOf(10, 3))
    const est = await estimatePhotoBackup(src, srcIo, P)
    expect(est).toEqual({ count: 3, bytes: entryBytes(1000) + entryBytes(5_000_000) + entryBytes(10) })
  })

  it('formats sizes for people', () => {
    expect(formatBytes(0)).toBe('0 KB')
    expect(formatBytes(300)).toBe('1 KB')
    expect(formatBytes(850 * 1024)).toBe('850 KB')
    expect(formatBytes(12 * 1024 ** 2)).toBe('12 MB')
    expect(formatBytes(1.4 * 1024 ** 3)).toBe('1.4 GB')
  })

  it('the backup asks first, showing the extra size and the privacy note; cancelling writes nothing', async () => {
    await seed(src, { photos: ['a.jpg'] })
    srcIo.putVirtual(`${P.photos}/a.jpg`, 3 * 1024 * 1024)
    const { ok, ui: u } = await runBackup({ includePhotos: true, confirm: [false] })
    expect(ok).toBe(false)
    const message = String(u.confirm.mock.calls[0][1])
    expect(message).toMatch(/1 photo, video and picture file\(s\), about 3 MB more/)
    expect(message).toMatch(/much larger/)
    expect(message).toContain(INCLUDE_PHOTOS_PRIVACY_NOTE)
    expect(u.confirm.mock.calls[0][2]).toBe('Back up')
    expect(u.confirm.mock.calls[0][3]).toBe('default') // not a red, destructive button
    expect(srcIo.filesUnder(P.cache)).toEqual([])
    expect(await kvGet(src, KV_KEYS.lastBackupAt)).toBeNull()
  })

  it('counts files missing from the device apart from names too long for the archive', async () => {
    const long = `${'a'.repeat(105)}.jpg`
    await seed(src, { photos: ['a.jpg', 'gone.jpg', long] })
    srcIo.put(`${P.photos}/a.jpg`, bytesOf(10, 1))
    srcIo.put(`${P.photos}/${long}`, bytesOf(10, 2))
    const { ui: u } = await runBackup({ includePhotos: true, confirm: [false] })
    const message = String(u.confirm.mock.calls[0][1])
    expect(message).toMatch(/includes 1 photo, video and picture file\(s\)/)
    expect(message).toMatch(/ 1 file\(s\) are not on this iPad and are left out\./)
    expect(message).toMatch(/ 1 file\(s\) have names too long for a backup and are left out\./)
  })

  it('refuses before writing anything when the device lacks the free space', async () => {
    await seed(src, { photos: ['a.jpg'] })
    srcIo.putVirtual(`${P.photos}/a.jpg`, 50 * 1024 * 1024)
    srcIo.free = 100 * 1024 * 1024
    const { ok, ui: u } = await runBackup({ includePhotos: true })
    expect(ok).toBe(false)
    expect(u.confirm).not.toHaveBeenCalled()
    expect(u.log.at(-1)).toMatch(/^alert:Backup failed:There is not enough free space/)
    expect(srcIo.filesUnder(P.cache)).toEqual([])
  })
})

describe('round trip with photos', () => {
  it('backs up the JSON first and every named file, and restores them byte for byte', async () => {
    await seed(src, { name: 'From backup', photos: ['a.jpg', 'B.mov', 'gone.jpg'], reward: 'r.png' })
    srcIo.put(`${P.photos}/a.jpg`, bytesOf(700, 1))
    srcIo.put(`${P.photos}/B.mov`, bytesOf(CHUNK_BYTES * 2 + 5, 2))
    srcIo.put(`${P.rewardImages}/r.png`, bytesOf(10, 3))
    srcIo.put(`${P.photos}/unreferenced.jpg`, bytesOf(10, 4))

    const { ok, shared, sharedUri, ui: bu } = await runBackup({ includePhotos: true })
    expect(ok).toBe(true)
    expect(sharedUri).toBe(`${P.cache}/${archiveFileName(NOW)}`)
    expect(sharedUri).toMatch(/openslate-backup-2026-12-11-with-photos\.tar$/)
    expect(String(bu.confirm.mock.calls[0][1])).toMatch(/1 file\(s\) are not on this iPad/)
    expect(srcIo.filesUnder(P.cache)).toEqual([]) // share copy and temporary JSON removed
    expect(srcIo.openHandles).toBe(0)
    expect(await kvGet(src, KV_KEYS.lastBackupAt)).toBe(NOW.toISOString())
    expect(String.fromCharCode(...shared!.subarray(0, ARCHIVE_JSON_ENTRY.length))).toBe(ARCHIVE_JSON_ENTRY)

    await seed(dst, { name: 'Before' })
    const afterRestore = vi.fn(async () => {
      // Files are in place before the sweep runs, so it never trashes them.
      expect(dstIo.fileSize(`${P.photos}/a.jpg`)).toBe(700)
    })
    const { result, ui: ru, readText } = await runRestore(shared!, { afterRestore })
    expect(result?.counts.media).toBe(3)
    expect(String(ru.confirm.mock.calls[0][1])).toMatch(/also contains 3 photo, video and picture file\(s\)/)
    expect(afterRestore).toHaveBeenCalledOnce()
    expect(readText).not.toHaveBeenCalled() // the archive is never read as text
    expect(await householdName(dst)).toBe('From backup')
    expect(dstIo.bytes(`${P.photos}/a.jpg`)).toEqual(bytesOf(700, 1))
    expect(dstIo.bytes(`${P.photos}/B.mov`)).toEqual(bytesOf(CHUNK_BYTES * 2 + 5, 2))
    expect(dstIo.bytes(`${P.rewardImages}/r.png`)).toEqual(bytesOf(10, 3))
    expect(dstIo.fileSize(`${P.photos}/unreferenced.jpg`)).toBeNull()
    expect(dstIo.under(P.staging)).toEqual([])
    expect(dstIo.fileSize(PICKED)).toBeNull()
    expect(dstIo.openHandles).toBe(0)
  })

  it('keeps a file already on the device under the same name', async () => {
    await seed(src, { photos: ['a.jpg'] })
    srcIo.put(`${P.photos}/a.jpg`, bytesOf(10, 1))
    const { shared } = await runBackup({ includePhotos: true })
    await seed(dst, { name: 'Before' })
    dstIo.put(`${P.photos}/a.jpg`, bytesOf(10, 9))
    await runRestore(shared!)
    expect(dstIo.bytes(`${P.photos}/a.jpg`)).toEqual(bytesOf(10, 9))
  })

  it('restoring on the same device copies only missing photos, so it fits in little free space', async () => {
    const names = Array.from({ length: 10 }, (_, i) => `p${i}.jpg`)
    await seed(src, { name: 'From backup', photos: names })
    for (const [i, n] of names.entries()) srcIo.putVirtual(`${P.photos}/${n}`, 1024 * 1024, i)
    const { shared } = await runBackup({ includePhotos: true })
    await seed(dst, { name: 'Before', photos: names.slice(0, 9) })
    for (const [i, n] of names.slice(0, 9).entries()) dstIo.putVirtual(`${P.photos}/${n}`, 1024 * 1024, i)
    // Room for one photo only: re-extracting all ten would be refused.
    dstIo.free = archive.DISK_MARGIN_BYTES + 2 * 1024 * 1024
    const staged: string[] = []
    const realOpenWrite = dstIo.openWrite.bind(dstIo)
    dstIo.openWrite = (uri) => {
      if (uri.startsWith(`${P.staging}/photos/`)) staged.push(uri)
      return realOpenWrite(uri)
    }
    const { result, ui: u } = await runRestore(shared!)
    expect(result?.counts.media).toBe(10)
    expect(String(u.confirm.mock.calls[0][1])).toMatch(/10 photo, video and picture file\(s\)\. 9 of them are already on this iPad\. About 1 MB will be copied/)
    expect(staged).toEqual([`${P.staging}/photos/p9.jpg`])
    expect(dstIo.fileSize(`${P.photos}/p9.jpg`)).toBe(1024 * 1024)
  })

  it('a file that cannot be moved into place is reported; the data is still restored', async () => {
    await seed(src, { name: 'From backup', photos: ['a.jpg'] })
    srcIo.put(`${P.photos}/a.jpg`, bytesOf(10, 1))
    const { shared } = await runBackup({ includePhotos: true })
    await seed(dst, { name: 'Before' })
    dstIo.failMove.add(`${P.staging}/photos/a.jpg`)
    const { result, ui: u } = await runRestore(shared!)
    expect(result).not.toBeNull()
    expect(await householdName(dst)).toBe('From backup')
    expect(u.log.at(-1)).toContain(RESTORE_FILES_FAILED)
    expect(dstIo.under(P.staging)).toEqual([])
  })
})

describe('old plain backups still restore with the archive reader in place', () => {
  it('a current JSON backup', async () => {
    await seed(src, { name: 'From backup', photos: ['a.jpg'] })
    await seed(dst, { name: 'Before' })
    const json = await jsonOf(src)
    expect(isArchiveFile(dstIo, (dstIo.put('/x.json', json), '/x.json'))).toBe(false)
    const { result, readText } = await runRestore(json)
    expect(result?.counts.media).toBe(1)
    expect(readText).toHaveBeenCalledWith(PICKED)
    expect(await householdName(dst)).toBe('From backup')
  })

  it('a v1 backup and a v5 backup (no recipes.source_url)', async () => {
    const v1 = {
      format: 'openslate-backup',
      schemaVersion: 1,
      appVersion: '0.0.1',
      exportedAt: '2026-01-01T00:00:00.000Z',
      tables: {
        households: [{ id: 'h9', name: 'Version one' }],
        members: [{ id: 'm9', household_id: 'h9', name: 'Old', role: 'admin', color: '#f00' }],
      },
    }
    await seed(dst, { name: 'Before' })
    expect((await runRestore(new TextEncoder().encode(JSON.stringify(v1)))).result).not.toBeNull()
    expect(await householdName(dst)).toBe('Version one')

    const v5 = {
      ...v1,
      schemaVersion: 5,
      tables: {
        ...v1.tables,
        households: [{ id: 'h9', name: 'Version five' }],
        recipes: [{ id: 'rc', household_id: 'h9', title: 'Soup', description: 'Hot\nSource: https://example.com/soup' }],
      },
    }
    expect((await runRestore(new TextEncoder().encode(JSON.stringify(v5)))).result).not.toBeNull()
    expect(await householdName(dst)).toBe('Version five')
    expect((await dst.get<{ source_url: string }>('SELECT source_url FROM recipes'))?.source_url).toBe('https://example.com/soup')
  })
})

describe('who marked a chore done (schema v7) in backups with photos', () => {
  async function seedCompletions(d: Db) {
    await d.run(`INSERT INTO members (id, household_id, name, role, color) VALUES ('m2', 'h1', 'Bo', 'child', '#0f0')`)
    await d.run(`INSERT INTO tasks (id, household_id, title) VALUES ('t1', 'h1', 'Dishes')`)
    await d.run(
      `INSERT INTO task_completions (id, task_id, member_id, stars_earned, completed_by) VALUES
         ('c1', 't1', 'm2', 1, 'm1'), ('c2', 't1', 'm2', 1, 'm2'), ('c3', 't1', 'm2', 1, NULL)`
    )
  }

  it('an archive round trip keeps completed_by on every completion', async () => {
    await seed(src, { name: 'From backup', photos: ['a.jpg'] })
    await seedCompletions(src)
    srcIo.put(`${P.photos}/a.jpg`, bytesOf(10, 1))
    const { shared } = await runBackup({ includePhotos: true })
    await seed(dst, { name: 'Before' })
    const { result } = await runRestore(shared!)
    expect(result?.counts.task_completions).toBe(3)
    expect(await dst.all('SELECT id, completed_by FROM task_completions ORDER BY id')).toEqual([
      { id: 'c1', completed_by: 'm1' },
      { id: 'c2', completed_by: 'm2' },
      { id: 'c3', completed_by: null },
    ])
    expect(dstIo.bytes(`${P.photos}/a.jpg`)).toEqual(bytesOf(10, 1))
  })

  it('an archive holding a v6 backup restores its completions with completed_by NULL', async () => {
    const v6 = {
      format: 'openslate-backup',
      schemaVersion: 6,
      appVersion: '1.6.0',
      exportedAt: '2026-12-10T00:00:00.000Z',
      tables: {
        households: [{ id: 'h9', name: 'Version six' }],
        members: [{ id: 'm9', household_id: 'h9', name: 'Old', role: 'admin', color: '#f00' }],
        tasks: [{ id: 't9', household_id: 'h9', title: 'Trash' }],
        task_completions: [{ id: 'c9', task_id: 't9', member_id: 'm9', stars_earned: 1 }],
        media: [{ id: 'p9', household_id: 'h9', type: 'photo', file_name: 'old.jpg' }],
      },
    }
    const tar = tarOf([
      [ARCHIVE_JSON_ENTRY, new TextEncoder().encode(JSON.stringify(v6))],
      ['photos/old.jpg', bytesOf(20, 5)],
    ])
    await seed(dst, { name: 'Before' })
    const { result } = await runRestore(tar)
    expect(result).not.toBeNull()
    expect(await householdName(dst)).toBe('Version six')
    expect(await dst.all('SELECT id, completed_by FROM task_completions')).toEqual([{ id: 'c9', completed_by: null }])
    expect(dstIo.bytes(`${P.photos}/old.jpg`)).toEqual(bytesOf(20, 5))
  })

  it('an archive from a newer app is refused before any file is staged, and nothing changes', async () => {
    await seed(src, { name: 'From backup', photos: ['a.jpg'] })
    await seedCompletions(src)
    srcIo.put(`${P.photos}/a.jpg`, bytesOf(10, 1))
    const backup = await exportJson(src)
    const newer = { ...backup, schemaVersion: backup.schemaVersion + 1 }
    const tar = tarOf([
      [ARCHIVE_JSON_ENTRY, new TextEncoder().encode(JSON.stringify(newer))],
      ['photos/a.jpg', bytesOf(10, 1)],
    ])
    await seed(dst, { name: 'Before' })
    const before = dstIo.under('/docs')
    const { result, ui: u } = await runRestore(tar)
    expect(result).toBeNull()
    expect(u.confirm).not.toHaveBeenCalled()
    expect(u.log.at(-1)).toContain(`newer version of OpenSlate (data version ${backup.schemaVersion + 1}`)
    await expectUnchanged(before)
  })
})

describe('videos in a backup with photos (#179)', () => {
  const VIDEOS = ['clip.mov', 'Beach.MP4', 'kids.m4v']

  it('writes every video type next to the photos and restores them byte for byte with their rows', async () => {
    await seed(src, { name: 'From backup', photos: ['a.jpg', ...VIDEOS] })
    await src.run(`UPDATE media SET duration_seconds = 12, width = 1920, height = 1080 WHERE type = 'video'`)
    srcIo.put(`${P.photos}/a.jpg`, bytesOf(300, 1))
    srcIo.put(`${P.photos}/clip.mov`, bytesOf(CHUNK_BYTES + 17, 2))
    srcIo.put(`${P.photos}/Beach.MP4`, bytesOf(CHUNK_BYTES * 2, 3))
    srcIo.put(`${P.photos}/kids.m4v`, bytesOf(5, 4))

    const { ok, shared } = await runBackup({ includePhotos: true })
    expect(ok).toBe(true)
    await seed(dst, { name: 'Before' })
    const { result } = await runRestore(shared!)
    expect(result?.counts.media).toBe(4)
    expect(dstIo.bytes(`${P.photos}/clip.mov`)).toEqual(bytesOf(CHUNK_BYTES + 17, 2))
    expect(dstIo.bytes(`${P.photos}/Beach.MP4`)).toEqual(bytesOf(CHUNK_BYTES * 2, 3))
    expect(dstIo.bytes(`${P.photos}/kids.m4v`)).toEqual(bytesOf(5, 4))
    const rows = await dst.all<{ type: string; duration_seconds: number | null; file_name: string }>(
      `SELECT type, duration_seconds, file_name FROM media WHERE type = 'video' ORDER BY file_name`
    )
    expect(rows).toEqual([
      { type: 'video', duration_seconds: 12, file_name: 'Beach.MP4' },
      { type: 'video', duration_seconds: 12, file_name: 'clip.mov' },
      { type: 'video', duration_seconds: 12, file_name: 'kids.m4v' },
    ])
    expect(dstIo.openHandles).toBe(0)
  })

  it('the estimate counts video files and their bytes, and a plain backup leaves them out', async () => {
    await seed(src, { photos: ['a.jpg', 'v.mov'] })
    srcIo.put(`${P.photos}/a.jpg`, bytesOf(100, 1))
    srcIo.putVirtual(`${P.photos}/v.mov`, 5_000_000, 2)
    const est = await estimatePhotoBackup(src, srcIo, P)
    expect(est.count).toBe(2)
    expect(est.bytes).toBe(entryBytes(100) + entryBytes(5_000_000))
    const { ok, shared } = await runBackup({ includePhotos: false })
    expect(ok).toBe(true)
    expect(String.fromCharCode(shared![0])).toBe('{') // plain JSON, not a tar archive
    expect(shared!.length).toBeLessThan(100_000) // JSON only: no video bytes
  })

  it('a large video streams in chunks both ways and never as text', async () => {
    await seed(src, { photos: ['big.mov'] })
    srcIo.putVirtual(`${P.photos}/big.mov`, 96 * 1024 * 1024 + 3, 9)
    const archiveUri = `${P.cache}/${archiveFileName(NOW)}`
    const { ok } = await runBackup({ includePhotos: true, io: srcIo })
    expect(ok).toBe(true)
    expect(srcIo.peakRead).toBeLessThanOrEqual(CHUNK_BYTES)
    expect(srcIo.peakWrite).toBeLessThanOrEqual(CHUNK_BYTES)
    expect(srcIo.readTextCalls).toEqual([])
    expect(archiveUri).toContain('with-photos')
  }, 120_000)

  it('the per-file limit leaves room for every video the importer accepts', () => {
    expect(MAX_VIDEO_BYTES).toBeLessThan(archive.MAX_ARCHIVE_PHOTO_BYTES)
  })

  it('a video the rows do not name, and a video named like a photo row, are skipped and not written', async () => {
    await seed(src, { name: 'From backup', photos: ['a.jpg'] })
    const data = tarOf([
      [ARCHIVE_JSON_ENTRY, await jsonOf(src)],
      ['photos/a.jpg', bytesOf(10, 1)],
      ['photos/unreferenced.mov', bytesOf(10, 2)],
      ['photos/sneaky.mp4', bytesOf(10, 3)],
      ['reward-images/clip.mov', bytesOf(10, 4)],
    ])
    await seed(dst, { name: 'Before' })
    const { result } = await runRestore(data)
    expect(result).not.toBeNull()
    expect(dstIo.under('/docs')).toEqual(['/docs', `${P.photos}`, `${P.photos}/a.jpg`])
  })

  it('places a video under the name the row holds, whatever case the archive used', async () => {
    await seed(src, { photos: ['Holiday.MOV'] })
    const data = tarOf([
      [ARCHIVE_JSON_ENTRY, await jsonOf(src)],
      ['photos/holiday.mov', bytesOf(10, 1)],
    ])
    await runRestore(data)
    expect(dstIo.fileSize(`${P.photos}/Holiday.MOV`)).toBe(10)
  })
})

describe('only files the restored rows name are written', () => {
  it('skips unknown, unreferenced and wrongly named entries without writing them anywhere', async () => {
    await seed(src, { name: 'From backup', photos: ['a.jpg'] })
    const data = tarOf([
      [ARCHIVE_JSON_ENTRY, await jsonOf(src)],
      ['photos/a.jpg', bytesOf(10, 1)],
      ['photos/unreferenced.jpg', bytesOf(10, 2)],
      ['photos/evil.exe', bytesOf(10, 3)],
      ['notes/readme.txt', bytesOf(10, 4)],
      ['photos/nested/a.jpg', bytesOf(10, 5)],
      ['reward-images/a.jpg', bytesOf(10, 6)],
    ])
    await seed(dst, { name: 'Before' })
    const { result } = await runRestore(data)
    expect(result).not.toBeNull()
    expect(dstIo.under('/docs')).toEqual(['/docs', `${P.photos}`, `${P.photos}/a.jpg`])
    expect(dstIo.bytes(`${P.photos}/a.jpg`)).toEqual(bytesOf(10, 1))
  })

  it('places a file under the name the row holds, whatever case the archive used', async () => {
    await seed(src, { photos: ['Photo.JPG'] })
    const data = tarOf([
      [ARCHIVE_JSON_ENTRY, await jsonOf(src)],
      ['photos/photo.jpg', bytesOf(10, 1)],
    ])
    await runRestore(data)
    expect(dstIo.fileSize(`${P.photos}/Photo.JPG`)).toBe(10)
  })
})

describe('hostile archives change nothing', () => {
  let before: string[]
  let json: Uint8Array
  beforeEach(async () => {
    await seed(src, { name: 'From backup', photos: ['a.jpg'], reward: 'r.png' })
    json = await jsonOf(src)
    await seed(dst, { name: 'Before' })
    dstIo.put(`${P.photos}/mine.jpg`, bytesOf(10, 7))
    before = dstIo.under('/docs')
  })

  const refused = async (data: Uint8Array, message: RegExp) => {
    const { result, ui: u } = await runRestore(data)
    expect(result).toBeNull()
    expect(u.log.at(-1)).toMatch(message)
    await expectUnchanged(before)
  }

  const goodFirst = () => tarOf([[ARCHIVE_JSON_ENTRY, json]])
  const firstBytes = () => entryBytes(json.length)

  it('path traversal and absolute names', async () => {
    for (const name of ['../../Documents/photos/a.jpg', 'photos/../../a.jpg', '/docs/photos/a.jpg', 'photos\\a.jpg']) {
      await refused(withRawEntry(goodFirst(), rawHeader(name, 10), bytesOf(10, 1), firstBytes()), /^alert:Cannot restore:This backup is damaged/)
    }
  })

  it('symlinks and hardlinks', async () => {
    await refused(withRawEntry(goodFirst(), rawHeader('photos/a.jpg', 0, '2'), new Uint8Array(0), firstBytes()), /contains a link/)
    await refused(withRawEntry(goodFirst(), rawHeader('photos/a.jpg', 0, '1'), new Uint8Array(0), firstBytes()), /contains a link/)
  })

  it('non-ASCII names', async () => {
    const h = rawHeader('photos/x.jpg', 10)
    h[7] = 0xc3
    h.fill(0x20, 148, 156)
    let sum = 0
    for (const b of h) sum += b
    const s = sum.toString(8).padStart(6, '0')
    for (let i = 0; i < 6; i++) h[148 + i] = s.charCodeAt(i)
    h[154] = 0
    await refused(withRawEntry(goodFirst(), h, bytesOf(10, 1), firstBytes()), /unsafe name/)
  })

  it('a huge size in a header', async () => {
    await refused(withRawEntry(goodFirst(), rawHeader('photos/a.jpg', 8 ** 11 - 1), new Uint8Array(0), firstBytes()), /truncated/)
  })

  it('an oversized entry a row names', async () => {
    const data = tarOf([
      [ARCHIVE_JSON_ENTRY, json],
      ['reward-images/r.png', new Uint8Array(MAX_ARCHIVE_REWARD_IMAGE_BYTES + 1)],
    ])
    await refused(data, /a file in it is too large/)
  })

  it('a truncated archive, wherever it is cut', async () => {
    const data = tarOf([
      [ARCHIVE_JSON_ENTRY, json],
      ['photos/a.jpg', bytesOf(5000, 1)],
    ])
    for (const cut of [BLOCK + 10, firstBytes() + 100, firstBytes() + BLOCK + 4000, data.length - 2 * BLOCK - 1]) {
      await refused(data.slice(0, cut), /damaged|not an OpenSlate backup/)
    }
  })

  it('duplicate names, including a case variant and a second JSON entry', async () => {
    await refused(tarOf([[ARCHIVE_JSON_ENTRY, json], ['photos/a.jpg', bytesOf(1, 1)], ['photos/a.jpg', bytesOf(1, 2)]]), /same name/)
    await refused(tarOf([[ARCHIVE_JSON_ENTRY, json], ['photos/a.jpg', bytesOf(1, 1)], ['photos/A.JPG', bytesOf(1, 2)]]), /same name/)
    await refused(tarOf([[ARCHIVE_JSON_ENTRY, json], [ARCHIVE_JSON_ENTRY, json]]), /same name/)
  })

  it('more entries than any backup can hold, even empty ones, is refused before the confirmation', async () => {
    const first = goodFirst().subarray(0, firstBytes())
    const n = MAX_ARCHIVE_ENTRIES // + the JSON entry = one over the cap
    const data = new Uint8Array(first.length + n * BLOCK + 2 * BLOCK)
    data.set(first)
    for (let i = 0; i < n; i++) data.set(encodeHeader(`junk/${i}`, 0), first.length + i * BLOCK)
    const ticks = vi.fn(async () => undefined)
    const u = ui()
    dstIo.put(PICKED, data)
    const result = await restoreFlow(
      {
        ...u,
        currentMember: () => ({ role: 'admin' as const }),
        isPinSet: async () => false,
        requestPin: async () => true,
        hasAdminAccessNow: async () => true,
        getDb: async () => dst,
        pickFile: async () => ({ uri: PICKED, size: data.length }),
        readText: async () => '',
        deleteFile: (uri) => dstIo.remove(uri),
        archive: { io: dstIo, paths: P, tick: ticks },
      },
      ONBOARDING
    )
    expect(result).toBeNull()
    expect(u.confirm).not.toHaveBeenCalled()
    expect(u.log.at(-1)).toMatch(/holds too many files/)
    expect(ticks.mock.calls.length).toBeGreaterThan(100) // the walk yielded to the event loop
    await expectUnchanged(before)
  }, 60_000)

  it('repeated names nobody asks for are skipped, not remembered', async () => {
    const data = tarOf([
      [ARCHIVE_JSON_ENTRY, json],
      ['junk/x', bytesOf(1, 1)],
      ['junk/x', bytesOf(1, 2)],
      ['photos/a.jpg', bytesOf(3, 3)],
    ])
    expect((await runRestore(data)).result).not.toBeNull()
    expect(dstIo.bytes(`${P.photos}/a.jpg`)).toEqual(bytesOf(3, 3))
  })

  it('an archive whose first entry is not the backup', async () => {
    await refused(tarOf([['photos/a.jpg', bytesOf(1, 1)], [ARCHIVE_JSON_ENTRY, json]]), /not an OpenSlate backup/)
  })

  it('a JSON entry that is not a valid backup', async () => {
    await refused(tarOf([[ARCHIVE_JSON_ENTRY, new TextEncoder().encode('{"format":"nope"}')]]), /not an OpenSlate backup/)
  })
})

describe('staging and rollback', () => {
  it('a database failure after extraction removes the staging folder and changes nothing', async () => {
    await seed(src, { name: 'From backup', photos: ['a.jpg'] })
    const backup = await exportJson(src)
    // Passes validation, but fails the foreign key check inside the transaction.
    backup.tables.media![0].album_id = 'no-such-album'
    const data = tarOf([
      [ARCHIVE_JSON_ENTRY, new TextEncoder().encode(JSON.stringify(backup))],
      ['photos/a.jpg', bytesOf(10, 1)],
    ])
    await seed(dst, { name: 'Before' })
    const before = dstIo.under('/docs')
    let stagedDuringImport = false
    const realMakeDir = dstIo.makeDir.bind(dstIo)
    dstIo.makeDir = (uri) => {
      if (uri === `${P.staging}/photos`) stagedDuringImport = true
      realMakeDir(uri)
    }
    const { result, ui: u } = await runRestore(data)
    expect(result).toBeNull()
    expect(stagedDuringImport).toBe(true) // the file was extracted, then thrown away
    expect(u.log.at(-1)).toMatch(/broken reference.*Nothing was changed/)
    await expectUnchanged(before)
  })

  it('running out of space while extracting removes the staging folder and changes nothing', async () => {
    await seed(src, { name: 'From backup', photos: ['a.jpg', 'b.jpg'] })
    const data = tarOf([
      [ARCHIVE_JSON_ENTRY, await jsonOf(src)],
      ['photos/a.jpg', bytesOf(10, 1)],
      ['photos/b.jpg', bytesOf(10, 2)],
    ])
    await seed(dst, { name: 'Before' })
    const before = dstIo.under('/docs')
    const u = ui()
    // Space runs out after the confirmation (the check before it passed).
    const realFree = dstIo.freeBytes.bind(dstIo)
    let calls = 0
    dstIo.freeBytes = () => (++calls > 2 ? 0 : realFree())
    dstIo.put(PICKED, data)
    const result = await restoreFlow(
      {
        ...u,
        currentMember: () => ({ role: 'admin' as const }),
        isPinSet: async () => false,
        requestPin: async () => true,
        hasAdminAccessNow: async () => true,
        getDb: async () => dst,
        pickFile: async () => ({ uri: PICKED, size: data.length }),
        readText: async () => '',
        deleteFile: (uri) => dstIo.remove(uri),
        archive: { io: dstIo, paths: P },
      },
      ONBOARDING
    )
    expect(result).toBeNull()
    expect(u.log.at(-1)).toMatch(/not enough free space/)
    await expectUnchanged(before)
  })

  it('cancelling the confirmation removes the staging folder and the picked copy', async () => {
    await seed(src, { photos: ['a.jpg'] })
    const data = tarOf([
      [ARCHIVE_JSON_ENTRY, await jsonOf(src)],
      ['photos/a.jpg', bytesOf(10, 1)],
    ])
    await seed(dst, { name: 'Before' })
    const before = dstIo.under('/docs')
    expect((await runRestore(data, { confirm: [false] })).result).toBeNull()
    await expectUnchanged(before)
  })
})

describe('memory stays flat', () => {
  it('backs up 200 large photos reading and writing at most CHUNK_BYTES at a time, never as text', async () => {
    const names = Array.from({ length: 200 }, (_, i) => `photo-${i}.jpg`)
    await seed(src, { photos: names })
    for (const [i, n] of names.entries()) srcIo.putVirtual(`${P.photos}/${n}`, 1024 * 1024 + i, i)
    const archiveUri = `${P.cache}/${archiveFileName(NOW)}`
    srcIo.discard.add(archiveUri) // count the bytes only
    const { ok } = await runBackup({ includePhotos: true })
    expect(ok).toBe(true)
    expect(srcIo.peakRead).toBeLessThanOrEqual(CHUNK_BYTES)
    expect(srcIo.peakWrite).toBeLessThanOrEqual(CHUNK_BYTES)
    expect(srcIo.readTextCalls).toEqual([])
    const photoTotal = names.reduce((n, _, i) => n + entryBytes(1024 * 1024 + i), 0)
    expect(srcIo.discarded.get(archiveUri)).toBeGreaterThan(photoTotal)
    expect(srcIo.openHandles).toBe(0)
  }, 60_000)

  it('restores 200 photos the same way; only the JSON entry is read as text', async () => {
    const names = Array.from({ length: 200 }, (_, i) => `photo-${i}.jpg`)
    await seed(src, { photos: names })
    for (const [i, n] of names.entries()) srcIo.putVirtual(`${P.photos}/${n}`, 50_000 + i, i)
    const { shared } = await runBackup({ includePhotos: true })
    dstIo.peakRead = 0
    dstIo.peakWrite = 0
    const { result } = await runRestore(shared!)
    expect(result?.counts.media).toBe(200)
    expect(dstIo.peakRead).toBeLessThanOrEqual(CHUNK_BYTES)
    expect(dstIo.peakWrite).toBeLessThanOrEqual(CHUNK_BYTES)
    expect(dstIo.readTextCalls).toEqual([`${P.staging}/${ARCHIVE_JSON_ENTRY}`])
    const sample = dstIo.bytes(`${P.photos}/photo-123.jpg`)
    expect(sample.length).toBe(50_123)
    expect(sample[49_999]).toBe(virtualByte(123, 49_999))
    expect(dstIo.openHandles).toBe(0)
  }, 60_000)
})

describe('one backup, restore or erase at a time', () => {
  it('erase and backup are refused while a restore runs (whatever screen started it), and work after it ends', async () => {
    await seed(src, { name: 'From backup', photos: ['a.jpg'] })
    srcIo.put(`${P.photos}/a.jpg`, bytesOf(10, 1))
    const { shared } = await runBackup({ includePhotos: true })
    await seed(dst, { name: 'Before' })

    let answer!: (ok: boolean) => void
    const u = ui()
    u.confirm.mockImplementationOnce(() => new Promise<boolean>((resolve) => (answer = resolve)))
    dstIo.put(PICKED, shared!)
    const restoring = restoreFlow(
      {
        ...u,
        currentMember: () => ({ role: 'admin' as const }),
        isPinSet: async () => false,
        requestPin: async () => true,
        hasAdminAccessNow: async () => true,
        getDb: async () => dst,
        pickFile: async () => ({ uri: PICKED, size: shared!.length }),
        readText: async () => '',
        deleteFile: (uri) => dstIo.remove(uri),
        archive: { io: dstIo, paths: P },
      },
      ONBOARDING
    )
    await vi.waitFor(() => expect(u.confirm).toHaveBeenCalled())
    expect(currentBackupJob()).toBe('restore')

    const e = ui([true, true])
    const sweepCaches = vi.fn()
    const erased = await eraseFlow(
      {
        ...e,
        currentMember: () => ({ role: 'admin' as const }),
        isPinSet: async () => false,
        requestPin: async () => true,
        hasAdminAccessNow: async () => true,
        getDb: async () => dst,
        cancelNotifications: async () => undefined,
        sweepCaches,
      },
      { stale: false }
    )
    expect(erased).toBeNull()
    expect(e.confirm).not.toHaveBeenCalled()
    expect(e.log).toEqual(['alert:Please wait:A restore is still running. Try again when it has finished.'])
    expect(sweepCaches).not.toHaveBeenCalled()
    const b = await runBackup({ includePhotos: false })
    expect(b.ok).toBe(false)
    expect(b.ui.log.at(-1)).toMatch(/^alert:Please wait/)

    answer(true)
    expect(await restoring).not.toBeNull()
    expect(currentBackupJob()).toBeNull()
    expect(await householdName(dst)).toBe('From backup')
    expect((await runBackup({ includePhotos: false })).ok).toBe(true)
  })
})
