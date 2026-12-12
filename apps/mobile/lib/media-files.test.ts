import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeFs as fs } from './db/testing/fake-fs'

// lib/utils imports the React Native polyfill (Flow source); Node has crypto already.
vi.mock('react-native-get-random-values', () => ({}))
vi.mock('expo-file-system', async () => (await import('./db/testing/fake-fs')).fakeExpoFileSystem)

const {
  MEDIA_TRASH_DAYS,
  deleteMediaFile,
  deleteMediaFolder,
  deleteUnreferencedMediaFiles,
  mediaFileUri,
  parseTrashStamp,
  purgeMediaTrash,
  recoverMediaFromTrash,
  resetMediaSessionForTests,
  storeMediaFile,
  sweepOrphanMediaFiles,
  sweepPickerCache,
  trashStamp,
} = await import('./media-files')
const { runMigrations } = await import('./db/migrations')
const { openNodeDriver } = await import('./db/testing/node-driver')

beforeEach(() => {
  fs.reset()
  resetMediaSessionForTests()
})

const DIR = '/docs/photos'
const TRASH = '/docs/photos-trash'
const NOW = new Date('2026-12-09T21:47:41.123Z')
const STAMP = '20261209T214741123Z'
const DAY = 24 * 60 * 60 * 1000
const files = () => [...fs.files.keys()].sort()

async function dbWith(names: string[]) {
  const d = openNodeDriver()
  await runMigrations(d)
  await d.run(`INSERT INTO households (id, name) VALUES ('h1', 'Home')`)
  for (const [i, n] of names.entries()) {
    await d.run(`INSERT INTO media (id, household_id, file_name) VALUES (?, 'h1', ?)`, [`m${i}`, n])
  }
  return d
}

function put(...uris: string[]) {
  for (const u of uris) {
    fs.files.set(u, 5)
    let p = u.slice(0, u.lastIndexOf('/'))
    while (p) {
      fs.dirs.add(p)
      p = p.slice(0, p.lastIndexOf('/'))
    }
  }
}

describe('storeMediaFile', () => {
  it('copies into photos/ and creates the folder', () => {
    fs.files.set('/cache/pick.heic', 1000)
    expect(storeMediaFile('/cache/pick.heic', 'abc.heic')).toBe('abc.heic')
    expect(fs.files.has(`${DIR}/abc.heic`)).toBe(true)
    expect(fs.dirs.has(DIR)).toBe(true)
  })

  it.each(['../x.png', 'a/b.png', 'x.exe', '.hidden.jpg', 'a..b.jpg', ''])('refuses %j before touching the file system', (name) => {
    fs.files.set('/cache/x.png', 10)
    expect(() => storeMediaFile('/cache/x.png', name)).toThrow('Invalid photo file name.')
    expect(files()).toEqual(['/cache/x.png'])
    expect(fs.dirs.size).toBe(0)
  })
})

describe('mediaFileUri', () => {
  it('resolves an existing file at render time and returns null for a missing or unsafe one', () => {
    put(`${DIR}/a.jpg`, '/docs/secret.jpg')
    expect(mediaFileUri('a.jpg')).toBe(`${DIR}/a.jpg`)
    expect(mediaFileUri('gone.jpg')).toBeNull() // restored row, file not on this device
    expect(mediaFileUri('../secret.jpg')).toBeNull()
    expect(mediaFileUri('/docs/secret.jpg')).toBeNull()
  })
})

describe('deletes', () => {
  it('deletes one file by name, never an unsafe name, and never throws for a missing file', () => {
    put(`${DIR}/a.jpg`, '/docs/keep.jpg')
    expect(deleteMediaFile('../keep.jpg')).toBe(false)
    expect(deleteMediaFile('a.jpg')).toBe(true)
    expect(deleteMediaFile('nope.jpg')).toBe(true)
    expect(files()).toEqual(['/docs/keep.jpg'])
  })

  it('Erase all data deletes photos/ and photos-trash/, and is a no-op without them', () => {
    expect(() => deleteMediaFolder()).not.toThrow()
    put(`${DIR}/a.jpg`, `${DIR}/b.mov`, `${TRASH}/${STAMP}/old.jpg`, '/docs/reward-images/r.png')
    deleteMediaFolder()
    expect(fs.dirs.has(DIR)).toBe(false)
    expect(fs.dirs.has(TRASH)).toBe(false)
    expect(files()).toEqual(['/docs/reward-images/r.png'])
  })

  it('still deletes the trash when photos/ cannot be deleted, then reports it', () => {
    put(`${DIR}/a.jpg`, `${TRASH}/${STAMP}/old.jpg`)
    fs.failDirDelete.add(DIR)
    expect(() => deleteMediaFolder()).toThrow(/EACCES/)
    expect(fs.dirs.has(TRASH)).toBe(false)
  })
})

describe('trash stamps', () => {
  it('round-trips a time and rejects other names', () => {
    expect(trashStamp(NOW)).toBe(STAMP)
    expect(parseTrashStamp(STAMP)).toBe(NOW.getTime())
    for (const bad of ['x', '2026-12-09', '20261309T214741123Z', `${STAMP}.jpg`]) expect(parseTrashStamp(bad), bad).toBeNull()
  })
})

describe('sweepOrphanMediaFiles never deletes a photo', () => {
  it('moves files no media row names to photos-trash/<stamp>/, keeps named ones and everything outside the folder', async () => {
    const d = await dbWith(['keep.jpg', 'missing.png'])
    put(`${DIR}/keep.jpg`, `${DIR}/orphan.jpg`, `${DIR}/old.mov`, `${DIR}/stray.txt`, '/docs/reward-images/r.png')
    fs.dirs.add(`${DIR}/sub`)
    expect(await sweepOrphanMediaFiles(d, { now: NOW })).toBe(3)
    expect(files()).toEqual(
      [
        `${DIR}/keep.jpg`,
        `${TRASH}/${STAMP}/old.mov`,
        `${TRASH}/${STAMP}/orphan.jpg`,
        `${TRASH}/${STAMP}/stray.txt`,
        '/docs/reward-images/r.png',
      ].sort()
    )
    expect(fs.dirs.has(`${DIR}/sub`)).toBe(true)
    d.close()
  })

  it('compares names without case: a row naming A.jpg keeps the file listed as a.jpg', async () => {
    const d = await dbWith(['A.jpg'])
    put(`${DIR}/a.jpg`, `${DIR}/b.jpg`)
    expect(await sweepOrphanMediaFiles(d, { now: NOW })).toBe(1)
    expect(files()).toEqual([`${DIR}/a.jpg`, `${TRASH}/${STAMP}/b.jpg`].sort())
    d.close()
  })

  it('is a no-op without a folder or without orphans (no empty trash folder)', async () => {
    const d = await dbWith(['a.jpg'])
    expect(await sweepOrphanMediaFiles(d, { now: NOW })).toBe(0)
    put(`${DIR}/a.jpg`)
    expect(await sweepOrphanMediaFiles(d, { now: NOW })).toBe(0)
    expect(fs.dirs.has(TRASH)).toBe(false)
    d.close()
  })

  it('leaves a file that cannot be moved where it is', async () => {
    const d = await dbWith([])
    put(`${DIR}/a.jpg`, `${DIR}/b.jpg`)
    fs.failMove.add('a.jpg')
    expect(await sweepOrphanMediaFiles(d, { now: NOW })).toBe(1)
    expect(files()).toEqual([`${DIR}/a.jpg`, `${TRASH}/${STAMP}/b.jpg`].sort())
    d.close()
  })

  it('keeps a file stored by this session whose row is not saved yet (an import in progress)', async () => {
    const d = await dbWith([])
    fs.files.set('/cache/p.jpg', 5)
    storeMediaFile('/cache/p.jpg', 'new.jpg')
    put(`${DIR}/crash-leftover.jpg`)
    expect(await sweepOrphanMediaFiles(d, { now: NOW })).toBe(1)
    expect(fs.files.has(`${DIR}/new.jpg`)).toBe(true)
    // The next launch (a new session) trashes it if its row never arrived.
    resetMediaSessionForTests()
    expect(await sweepOrphanMediaFiles(d, { now: NOW })).toBe(1)
    expect(fs.files.has(`${TRASH}/${STAMP}/new.jpg`)).toBe(true)
    d.close()
  })

  it('moves nothing when the media rows cannot be read', async () => {
    put(`${DIR}/a.jpg`)
    const broken = {
      all: async () => {
        throw new Error('locked')
      },
    } as unknown as Parameters<typeof sweepOrphanMediaFiles>[0]
    await expect(sweepOrphanMediaFiles(broken)).rejects.toThrow(/locked/)
    expect(files()).toEqual([`${DIR}/a.jpg`])
  })
})

describe('recoverMediaFromTrash', () => {
  it('moves back every file a row names that photos/ lacks, newest trashed copy first, and leaves the rest', async () => {
    const d = await dbWith(['a.jpg', 'b.jpg', 'c.jpg'])
    const older = trashStamp(new Date(NOW.getTime() - 5 * DAY))
    put(`${DIR}/c.jpg`, `${TRASH}/${STAMP}/a.jpg`, `${TRASH}/${older}/a.jpg`, `${TRASH}/${older}/b.jpg`, `${TRASH}/${older}/c.jpg`, `${TRASH}/${older}/z.jpg`)
    fs.files.set(`${TRASH}/${STAMP}/a.jpg`, 7) // the newer copy
    expect(await recoverMediaFromTrash(d)).toBe(2)
    expect(fs.files.get(`${DIR}/a.jpg`)).toBe(7)
    expect(files()).toEqual(
      [`${DIR}/a.jpg`, `${DIR}/b.jpg`, `${DIR}/c.jpg`, `${TRASH}/${older}/a.jpg`, `${TRASH}/${older}/c.jpg`, `${TRASH}/${older}/z.jpg`].sort()
    )
    d.close()
  })

  it('compares names without case and brings the file back under the name the row holds', async () => {
    const d = await dbWith(['IMG_1.HEIC', 'b.jpg'])
    put(`${DIR}/B.JPG`, `${TRASH}/${STAMP}/img_1.heic`, `${TRASH}/${STAMP}/b.jpg`)
    expect(await recoverMediaFromTrash(d)).toBe(1)
    expect(files()).toEqual([`${DIR}/B.JPG`, `${DIR}/IMG_1.HEIC`, `${TRASH}/${STAMP}/b.jpg`].sort())
    d.close()
  })

  it('is a no-op without a trash, and ignores folders that are not trash stamps', async () => {
    const d = await dbWith(['a.jpg'])
    expect(await recoverMediaFromTrash(d)).toBe(0)
    put(`${TRASH}/other/a.jpg`)
    expect(await recoverMediaFromTrash(d)).toBe(0)
    expect(files()).toEqual([`${TRASH}/other/a.jpg`])
    d.close()
  })
})

describe('purgeMediaTrash', () => {
  it(`deletes trash folders ${MEDIA_TRASH_DAYS} days old or older and keeps newer ones and unknown entries`, () => {
    const old = trashStamp(new Date(NOW.getTime() - MEDIA_TRASH_DAYS * DAY))
    const young = trashStamp(new Date(NOW.getTime() - (MEDIA_TRASH_DAYS * DAY - 1000)))
    put(`${TRASH}/${old}/a.jpg`, `${TRASH}/${young}/b.jpg`, `${TRASH}/other/c.jpg`)
    expect(purgeMediaTrash(NOW)).toBe(1)
    expect(files()).toEqual([`${TRASH}/${young}/b.jpg`, `${TRASH}/other/c.jpg`].sort())
    expect(purgeMediaTrash(new Date(NOW.getTime() + 60 * DAY))).toBe(1)
    expect(files()).toEqual([`${TRASH}/other/c.jpg`])
  })

  it('retries a folder that cannot be deleted next time', () => {
    const old = trashStamp(new Date(NOW.getTime() - 40 * DAY))
    put(`${TRASH}/${old}/a.jpg`)
    fs.failDirDelete.add(`${TRASH}/${old}`)
    expect(purgeMediaTrash(NOW)).toBe(0)
    fs.failDirDelete.clear()
    expect(purgeMediaTrash(NOW)).toBe(1)
  })
})

describe('deleteUnreferencedMediaFiles (finishing an erase)', () => {
  const ERASED = NOW.getTime()

  it('deletes only unnamed photos and trash folders from before the erase', async () => {
    const d = await dbWith(['named-old.jpg'])
    const before = trashStamp(new Date(ERASED - DAY))
    const after = trashStamp(new Date(ERASED + DAY))
    put(`${DIR}/named-old.jpg`, `${DIR}/old.jpg`, `${DIR}/new.jpg`, `${TRASH}/${before}/a.jpg`, `${TRASH}/${after}/b.jpg`)
    fs.mtimes.set(`${DIR}/named-old.jpg`, ERASED - DAY)
    fs.mtimes.set(`${DIR}/old.jpg`, ERASED - 1)
    fs.mtimes.set(`${DIR}/new.jpg`, ERASED + 1000) // added after the erase, row not saved (crash)
    expect(await deleteUnreferencedMediaFiles(d, ERASED)).toBe(1)
    expect(files()).toEqual([`${DIR}/named-old.jpg`, `${DIR}/new.jpg`, `${TRASH}/${after}/b.jpg`].sort())
    d.close()
  })

  it('never deletes a file stored by this session', async () => {
    const d = await dbWith([])
    fs.files.set('/cache/p.jpg', 5)
    storeMediaFile('/cache/p.jpg', 'p.jpg')
    expect(await deleteUnreferencedMediaFiles(d, ERASED)).toBe(0)
    expect(fs.files.has(`${DIR}/p.jpg`)).toBe(true)
    d.close()
  })

  it('attempts every item and reports a file or folder that cannot be deleted', async () => {
    const d = await dbWith([])
    const stamp = trashStamp(new Date(ERASED - DAY))
    put(`${DIR}/stuck.jpg`, `${DIR}/gone.jpg`, `${TRASH}/${stamp}/a.jpg`)
    fs.failDelete.add('stuck.jpg')
    await expect(deleteUnreferencedMediaFiles(d, ERASED)).rejects.toThrow(/1 photo file\(s\) or trash folder\(s\) could not be deleted/)
    expect(files()).toEqual([`${DIR}/stuck.jpg`])
    d.close()
  })
})

describe('sweepPickerCache and the import lock', () => {
  it('does nothing while an import holds the lock, and sweeps after it is released', async () => {
    const { tryAcquireImportLock, releaseImportLock } = await import('./photo-import-lock')
    put('/cache/ImagePicker/a.jpg', '/cache/ImageManipulator/b.jpg')
    expect(tryAcquireImportLock()).toBe(true)
    try {
      expect(sweepPickerCache()).toBe(0)
      expect(files()).toEqual(['/cache/ImageManipulator/b.jpg', '/cache/ImagePicker/a.jpg'])
    } finally {
      releaseImportLock()
    }
    expect(sweepPickerCache()).toBe(2)
    expect(files()).toEqual([])
  })
})

describe('sweepPickerCache', () => {
  it('deletes the picker and manipulator copies in <caches> and nothing else', () => {
    put('/cache/ImagePicker/a.jpg', '/cache/ImagePicker/b.heic', '/cache/ImageManipulator/c.jpg', '/cache/other/keep.jpg', `${DIR}/keep.jpg`)
    expect(sweepPickerCache()).toBe(3)
    expect(files()).toEqual(['/cache/other/keep.jpg', `${DIR}/keep.jpg`].sort())
  })
  it('does nothing when the folder is missing', () => {
    expect(sweepPickerCache()).toBe(0)
  })
})

describe('videos follow the same rules as photos (#179)', () => {
  async function dbWithVideos(names: string[]) {
    const d = openNodeDriver()
    await runMigrations(d)
    await d.run(`INSERT INTO households (id, name) VALUES ('h1', 'Home')`)
    for (const [i, n] of names.entries()) {
      await d.run(`INSERT INTO media (id, household_id, type, file_name, duration_seconds) VALUES (?, 'h1', 'video', ?, 12)`, [`v${i}`, n])
    }
    return d
  }

  it.each(['clip.mov', 'clip.MP4', 'clip.m4v'])('stores %s and resolves it at render time', (name) => {
    fs.files.set('/cache/pick', 1000)
    expect(storeMediaFile('/cache/pick', name)).toBe(name)
    expect(mediaFileUri(name)).toBe(`${DIR}/${name}`)
    expect(fs.files.has(`${DIR}/${name}`)).toBe(true)
  })

  it('never moves a video a row names, and moves one no row names to photos-trash, not to the bin', async () => {
    const d = await dbWithVideos(['keep.mov'])
    put(`${DIR}/keep.mov`, `${DIR}/orphan.mp4`, `${DIR}/old.m4v`)
    expect(await sweepOrphanMediaFiles(d, { now: NOW })).toBe(2)
    expect(files()).toEqual([`${DIR}/keep.mov`, `${TRASH}/${STAMP}/old.m4v`, `${TRASH}/${STAMP}/orphan.mp4`].sort())
    d.close()
  })

  it('compares video names without case, and a restored row brings its video back from the trash', async () => {
    const d = await dbWithVideos(['Clip.MOV'])
    put(`${DIR}/clip.mov`)
    expect(await sweepOrphanMediaFiles(d, { now: NOW })).toBe(0)
    fs.reset()
    put(`${TRASH}/${STAMP}/clip.mov`)
    expect(await recoverMediaFromTrash(d)).toBe(1)
    expect(files()).toEqual([`${DIR}/Clip.MOV`])
    d.close()
  })

  it('Erase all data finishes by deleting only unnamed videos from before the erase', async () => {
    const d = await dbWithVideos(['named.mov'])
    const erased = NOW.getTime()
    put(`${DIR}/named.mov`, `${DIR}/old.mp4`, `${DIR}/new.mov`)
    fs.mtimes.set(`${DIR}/named.mov`, erased - DAY)
    fs.mtimes.set(`${DIR}/old.mp4`, erased - 1)
    fs.mtimes.set(`${DIR}/new.mov`, erased + 1000)
    expect(await deleteUnreferencedMediaFiles(d, erased)).toBe(1)
    expect(files()).toEqual([`${DIR}/named.mov`, `${DIR}/new.mov`])
    d.close()
  })

  it('a video stored by this session is kept by the sweep until its row is saved', async () => {
    const d = await dbWithVideos([])
    fs.files.set('/cache/pick', 1000)
    storeMediaFile('/cache/pick', 'fresh.mov')
    expect(await sweepOrphanMediaFiles(d, { now: NOW })).toBe(0)
    expect(files()).toContain(`${DIR}/fresh.mov`)
    d.close()
  })

  it('deleteMediaFile removes a video by name', () => {
    put(`${DIR}/gone.mov`)
    expect(deleteMediaFile('gone.mov')).toBe(true)
    expect(files()).toEqual([])
  })
})
