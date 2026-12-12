import { describe, expect, it } from 'vitest'
import type { MediaRecord } from '../db/rows'
import { buildPlaylist, firstPlayable, firstPlayableAfter, passSeed, reconcileStart, selectPhotos, shuffleKey, type PlaylistEntry } from './playlist'

const media = (id: string, album: string | null, over: Partial<MediaRecord> = {}): MediaRecord => ({
  id,
  household_id: 'h',
  album_id: album,
  type: 'photo',
  file_name: `${id}.jpg`,
  width: null,
  height: null,
  duration_seconds: null,
  taken_at: null,
  caption: null,
  sort_order: 0,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  ...over,
})
const albums = [
  { id: 'a', is_screensaver: true },
  { id: 'b', is_screensaver: false },
  { id: 'c', is_screensaver: true },
]
const entry = (id: string): PlaylistEntry => ({ id, fileName: `${id}.jpg`, caption: null, kind: 'photo', durationSeconds: null })
const ids = (l: readonly PlaylistEntry[]) => l.map((e) => e.id)

describe('selectPhotos', () => {
  const all = [media('1', 'a'), media('2', 'b'), media('3', 'c'), media('4', null), media('5', 'a', { type: 'video', file_name: '5.mp4' })]

  it("'marked' takes photos and videos of the albums marked for the screensaver", () => {
    expect(ids(selectPhotos(all, albums, { mode: 'marked', albumIds: ['b'] }))).toEqual(['1', '3', '5'])
  })

  it("'chosen' takes exactly the named albums, marked or not", () => {
    expect(ids(selectPhotos(all, albums, { mode: 'chosen', albumIds: ['b', 'c'] }))).toEqual(['2', '3'])
  })

  it('plays videos of the chosen albums too, and skips items in no album', () => {
    expect(ids(selectPhotos(all, albums, { mode: 'chosen', albumIds: ['a'] }))).toEqual(['1', '5'])
    expect(ids(selectPhotos(all, albums, { mode: 'chosen', albumIds: [] }))).toEqual([])
  })

  it('marks a video entry with its kind and length', () => {
    const rows = [media('v', 'a', { type: 'video', file_name: 'v.mov', duration_seconds: 14 }), media('w', 'a', { type: 'video', file_name: 'w.mp4', duration_seconds: null })]
    expect(selectPhotos(rows, albums, { mode: 'marked', albumIds: [] })).toEqual([
      { id: 'v', fileName: 'v.mov', caption: null, kind: 'video', durationSeconds: 14 },
      { id: 'w', fileName: 'w.mp4', caption: null, kind: 'video', durationSeconds: null },
    ])
  })

  it('an album that was deleted matches nothing', () => {
    expect(selectPhotos(all, albums, { mode: 'chosen', albumIds: ['gone'] })).toEqual([])
  })

  it('keeps the order given and carries file name and caption', () => {
    const rows = [media('z', 'a', { caption: 'Beach' }), media('y', 'a')]
    expect(selectPhotos(rows, albums, { mode: 'marked', albumIds: [] })).toEqual([
      { id: 'z', fileName: 'z.jpg', caption: 'Beach', kind: 'photo', durationSeconds: null },
      { id: 'y', fileName: 'y.jpg', caption: null, kind: 'photo', durationSeconds: null },
    ])
  })

  it('no marked albums gives an empty playlist', () => {
    expect(selectPhotos(all, [{ id: 'a', is_screensaver: false }], { mode: 'marked', albumIds: [] })).toEqual([])
  })
})

describe('buildPlaylist', () => {
  const list = Array.from({ length: 40 }, (_, i) => entry(`photo-${i}`))

  it('without shuffle keeps the order and returns a copy', () => {
    const out = buildPlaylist(list, { shuffle: false, seed: 1 })
    expect(out).toEqual(list)
    expect(out).not.toBe(list)
  })

  it('the same seed gives the same order', () => {
    expect(ids(buildPlaylist(list, { shuffle: true, seed: 42 }))).toEqual(ids(buildPlaylist(list, { shuffle: true, seed: 42 })))
  })

  it('another seed gives another order', () => {
    expect(ids(buildPlaylist(list, { shuffle: true, seed: 1 }))).not.toEqual(ids(buildPlaylist(list, { shuffle: true, seed: 2 })))
  })

  it('is a permutation: nothing lost, nothing doubled', () => {
    expect(ids(buildPlaylist(list, { shuffle: true, seed: 7 })).sort()).toEqual(ids(list).sort())
  })

  it('actually reorders', () => {
    expect(ids(buildPlaylist(list, { shuffle: true, seed: 7 }))).not.toEqual(ids(list))
  })

  it('removing a photo does not reorder the others', () => {
    const full = ids(buildPlaylist(list, { shuffle: true, seed: 9 }))
    const without = ids(buildPlaylist(list.filter((e) => e.id !== 'photo-5'), { shuffle: true, seed: 9 }))
    expect(without).toEqual(full.filter((id) => id !== 'photo-5'))
  })

  it('handles an empty list', () => {
    expect(buildPlaylist([], { shuffle: true, seed: 1 })).toEqual([])
  })

  it('shuffleKey is deterministic and an unsigned 32-bit number', () => {
    expect(shuffleKey('x', 3)).toBe(shuffleKey('x', 3))
    expect(shuffleKey('x', 3)).not.toBe(shuffleKey('x', 4))
    const k = shuffleKey('some-id', 123456)
    expect(Number.isInteger(k) && k >= 0 && k < 2 ** 32).toBe(true)
  })

  it('spreads positions: the first photo does not always land first', () => {
    const firsts = new Set<string>()
    for (let seed = 0; seed < 30; seed++) firsts.add(buildPlaylist(list, { shuffle: true, seed })[0].id)
    expect(firsts.size).toBeGreaterThan(5)
  })
})

describe('reconcileStart', () => {
  const prev = ['a', 'b', 'c', 'd'].map(entry)

  it('stays on the photo showing when it is still there', () => {
    expect(reconcileStart(prev, 'c', ['x', 'c', 'a'].map(entry))).toBe(1)
  })

  it('moves to the next surviving photo when the current one was removed', () => {
    expect(reconcileStart(prev, 'b', ['d', 'a'].map(entry))).toBe(0)
    expect(reconcileStart(prev, 'b', ['a', 'd'].map(entry))).toBe(1)
  })

  it('wraps past the end of the old list', () => {
    expect(reconcileStart(prev, 'd', ['b', 'c'].map(entry))).toBe(0)
  })

  it('starts at 0 with nothing showing, nothing in common, or an unknown id', () => {
    expect(reconcileStart(prev, null, prev)).toBe(0)
    expect(reconcileStart(prev, 'a', ['q', 'r'].map(entry))).toBe(0)
    expect(reconcileStart(prev, 'zzz', prev)).toBe(0)
    expect(reconcileStart(prev, 'a', [])).toBe(0)
  })
})

describe('firstPlayable', () => {
  const list = ['a', 'b', 'c'].map(entry)
  const files = (present: string[]) => (e: PlaylistEntry) => (present.includes(e.id) ? `file:///${e.fileName}` : null)

  it('returns the entry at the index when its file exists', () => {
    expect(firstPlayable(list, 1, files(['a', 'b', 'c']))).toEqual({ index: 1, uri: 'file:///b.jpg' })
  })

  it('skips a missing file and shows the next photo', () => {
    expect(firstPlayable(list, 1, files(['a', 'c']))).toEqual({ index: 2, uri: 'file:///c.jpg' })
  })

  it('wraps around the end', () => {
    expect(firstPlayable(list, 2, files(['a']))).toEqual({ index: 0, uri: 'file:///a.jpg' })
  })

  it('skips ids marked failed', () => {
    expect(firstPlayable(list, 0, files(['a', 'b', 'c']), new Set(['a', 'b']))).toEqual({ index: 2, uri: 'file:///c.jpg' })
  })

  it('is null for an empty list or when every file is missing', () => {
    expect(firstPlayable([], 0, files([]))).toBeNull()
    expect(firstPlayable(list, 0, files([]))).toBeNull()
  })

  it('tolerates an out-of-range or negative start', () => {
    expect(firstPlayable(list, 7, files(['a', 'b', 'c']))?.index).toBe(1)
    expect(firstPlayable(list, -1, files(['a', 'b', 'c']))?.index).toBe(2)
  })
})

describe('passSeed', () => {
  it('pass 0 is the seed itself, later passes differ from it and from each other', () => {
    expect(passSeed(123, 0)).toBe(123)
    const seeds = new Set([0, 1, 2, 3, 4, 5].map((p) => passSeed(123, p)))
    expect(seeds.size).toBe(6)
  })

  it('is deterministic', () => {
    expect(passSeed(9, 4)).toBe(passSeed(9, 4))
  })
})

describe('firstPlayableAfter', () => {
  const list = ['a', 'b', 'c'].map(entry)
  const all = (e: PlaylistEntry) => `file:///${e.fileName}`

  it('finds the first playable entry from the index to the end, and does not wrap', () => {
    expect(firstPlayableAfter(list, 1, all)).toEqual({ index: 1, uri: 'file:///b.jpg' })
    expect(firstPlayableAfter(list, 3, all)).toBeNull()
    expect(firstPlayableAfter(list, 2, (e) => (e.id === 'c' ? null : all(e)))).toBeNull()
  })

  it('skips failed ids', () => {
    expect(firstPlayableAfter(list, 0, all, new Set(['a', 'b']))).toEqual({ index: 2, uri: 'file:///c.jpg' })
  })
})
