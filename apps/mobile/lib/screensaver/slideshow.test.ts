import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlaylistEntry } from './playlist'
import { buildPlaylist, passSeed } from './playlist'
import { MAX_VIDEO_SECONDS, VIDEO_END_GRACE_MS } from '../video'
import { MIN_INTERVAL_MS, createSlideshow, type Arrange, type Slideshow, type SlideshowOptions } from './slideshow'

const entry = (id: string, caption: string | null = null): PlaylistEntry => ({ id, fileName: `${id}.jpg`, caption, kind: 'photo', durationSeconds: null })
const list = (...ids: string[]) => ids.map((i) => entry(i))

let missing: Set<string>
const resolveUri = (e: PlaylistEntry) => (missing.has(e.id) ? null : `file:///${e.fileName}`)
const make = (intervalMs = 10_000, arrange?: Arrange, options?: SlideshowOptions): Slideshow =>
  createSlideshow({ resolveUri, arrange }, intervalMs, options)
const cur = (s: Slideshow) => s.getSnapshot().current?.id ?? null
const nxt = (s: Slideshow) => s.getSnapshot().next?.id ?? null

beforeEach(() => {
  vi.useFakeTimers()
  missing = new Set()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('interval', () => {
  it('shows the first photo, prepares the second, and advances every interval', () => {
    const s = make(10_000)
    s.setEntries(list('a', 'b', 'c'))
    s.start()
    expect([cur(s), nxt(s)]).toEqual(['a', 'b'])
    vi.advanceTimersByTime(9_999)
    expect(cur(s)).toBe('a')
    vi.advanceTimersByTime(1)
    expect([cur(s), nxt(s)]).toEqual(['b', 'c'])
    vi.advanceTimersByTime(10_000)
    expect([cur(s), nxt(s)]).toEqual(['c', 'a'])
    vi.advanceTimersByTime(10_000)
    expect(cur(s)).toBe('a')
  })

  it('a changed interval applies from the next photo on', () => {
    const s = make(10_000)
    s.setEntries(list('a', 'b', 'c'))
    s.start()
    s.setIntervalMs(60_000)
    vi.advanceTimersByTime(59_999)
    expect(cur(s)).toBe('a')
    vi.advanceTimersByTime(1)
    expect(cur(s)).toBe('b')
    vi.advanceTimersByTime(60_000)
    expect(cur(s)).toBe('c')
  })

  it('never goes below the minimum interval', () => {
    const s = make(0)
    s.setEntries(list('a', 'b'))
    s.start()
    vi.advanceTimersByTime(MIN_INTERVAL_MS - 1)
    expect(cur(s)).toBe('a')
    vi.advanceTimersByTime(1)
    expect(cur(s)).toBe('b')
  })

  it('does not advance before start, and stop ends it', () => {
    const s = make()
    s.setEntries(list('a', 'b'))
    vi.advanceTimersByTime(60_000)
    expect(cur(s)).toBe('a') // set, but the first photo is ready
    s.start()
    s.stop()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(cur(s)).toBe('a')
  })

  it('one photo stays up with no timer at all', () => {
    const s = make()
    s.setEntries(list('a'))
    s.start()
    expect([cur(s), nxt(s)]).toEqual(['a', null])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('pause and resume (overlay hidden)', () => {
  it('pause stops the timer; resume gives the photo a full interval', () => {
    const s = make(10_000)
    s.setEntries(list('a', 'b', 'c'))
    s.start()
    vi.advanceTimersByTime(8_000)
    s.pause()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(3_600_000)
    expect(cur(s)).toBe('a')
    s.resume()
    vi.advanceTimersByTime(9_999)
    expect(cur(s)).toBe('a')
    vi.advanceTimersByTime(1)
    expect(cur(s)).toBe('b')
  })

  it('resume without a pause, and a second pause, change nothing', () => {
    const s = make(10_000)
    s.setEntries(list('a', 'b'))
    s.start()
    s.resume()
    expect(vi.getTimerCount()).toBe(1)
    s.pause()
    s.pause()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a pause before start keeps it quiet until both start and resume', () => {
    const s = make(10_000)
    s.pause()
    s.setEntries(list('a', 'b'))
    s.start()
    expect(vi.getTimerCount()).toBe(0)
    s.resume()
    expect(vi.getTimerCount()).toBe(1)
  })
})

describe('missing files', () => {
  it('shows the next photo when the first file is missing', () => {
    missing.add('a')
    const s = make()
    s.setEntries(list('a', 'b', 'c'))
    s.start()
    expect([cur(s), nxt(s)]).toEqual(['b', 'c'])
  })

  it('skips a file that went missing while waiting', () => {
    const s = make(10_000)
    s.setEntries(list('a', 'b', 'c'))
    s.start()
    missing.add('b')
    vi.advanceTimersByTime(10_000)
    expect(cur(s)).toBe('c')
  })

  it('every file missing: nothing to show, no timer', () => {
    missing = new Set(['a', 'b'])
    const s = make()
    s.setEntries(list('a', 'b'))
    s.start()
    expect(s.getSnapshot()).toEqual({ current: null, next: null })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('an empty playlist shows nothing', () => {
    const s = make()
    s.setEntries([])
    s.start()
    expect(cur(s)).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a photo that fails to decode is skipped at once and never picked again', () => {
    const s = make(10_000)
    s.setEntries(list('a', 'b', 'c'))
    s.start()
    s.reportFailed('a')
    expect([cur(s), nxt(s)]).toEqual(['b', 'c'])
    vi.advanceTimersByTime(10_000)
    expect([cur(s), nxt(s)]).toEqual(['c', 'b'])
    vi.advanceTimersByTime(10_000)
    expect(cur(s)).toBe('b')
  })

  it('a failed next photo is replaced without disturbing the current one or its timer', () => {
    const s = make(10_000)
    s.setEntries(list('a', 'b', 'c'))
    s.start()
    vi.advanceTimersByTime(4_000)
    s.reportFailed('b')
    expect([cur(s), nxt(s)]).toEqual(['a', 'c'])
    vi.advanceTimersByTime(6_000)
    expect(cur(s)).toBe('c')
  })

  it('failing the last playable photo falls back to the clock alone', () => {
    const s = make()
    s.setEntries(list('a'))
    s.start()
    s.reportFailed('a')
    expect(cur(s)).toBeNull()
  })

  it('ignores a failure for an id that is not in the playlist', () => {
    const s = make()
    s.setEntries(list('a', 'b'))
    s.start()
    const before = s.getSnapshot()
    s.reportFailed('zzz')
    expect(s.getSnapshot()).toBe(before)
  })
})

describe('the photo set changes while showing', () => {
  it('keeps the photo on screen when it is still there', () => {
    const s = make(10_000)
    s.setEntries(list('a', 'b', 'c'))
    s.start()
    vi.advanceTimersByTime(10_000) // on b
    s.setEntries(list('x', 'b', 'c', 'd'))
    expect([cur(s), nxt(s)]).toEqual(['b', 'c'])
  })

  it('moves on when the photo on screen was deleted', () => {
    const s = make(10_000)
    s.setEntries(list('a', 'b', 'c'))
    s.start()
    vi.advanceTimersByTime(10_000) // on b
    s.setEntries(list('a', 'c'))
    expect(cur(s)).toBe('c')
    expect(vi.getTimerCount()).toBe(1)
  })

  it('goes to the clock when every photo is deleted, and recovers when photos come back', () => {
    const s = make(10_000)
    s.setEntries(list('a', 'b'))
    s.start()
    s.setEntries([])
    expect(cur(s)).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    s.setEntries(list('n1', 'n2'))
    expect([cur(s), nxt(s)]).toEqual(['n1', 'n2'])
    vi.advanceTimersByTime(10_000)
    expect(cur(s)).toBe('n2')
  })

  it('an identical list does not notify or restart the timer', () => {
    const s = make(10_000)
    s.setEntries(list('a', 'b'))
    s.start()
    vi.advanceTimersByTime(7_000)
    const fn = vi.fn()
    s.subscribe(fn)
    s.setEntries(list('a', 'b'))
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(3_000)
    expect(cur(s)).toBe('b')
  })

  it('a caption edit reaches the screen', () => {
    const s = make()
    s.setEntries([entry('a'), entry('b')])
    s.start()
    s.setEntries([entry('a', 'New caption'), entry('b')])
    expect(s.getSnapshot().current?.caption).toBe('New caption')
  })

  it('forgets failures of photos that are gone', () => {
    const s = make(10_000)
    s.setEntries(list('a', 'b', 'c'))
    s.start()
    s.reportFailed('a')
    s.setEntries(list('b', 'c'))
    s.setEntries(list('a', 'b', 'c')) // a returns (re-imported): it may play again
    const seen = new Set<string | null>()
    for (let i = 0; i < 3; i++) {
      seen.add(cur(s))
      vi.advanceTimersByTime(10_000)
    }
    expect(seen).toEqual(new Set(['a', 'b', 'c']))
  })
})

describe('subscribers', () => {
  it('notify on a change and stop after unsubscribe', () => {
    const s = make(10_000)
    const fn = vi.fn()
    const off = s.subscribe(fn)
    s.setEntries(list('a', 'b'))
    s.start()
    const n = fn.mock.calls.length
    expect(n).toBeGreaterThan(0)
    vi.advanceTimersByTime(10_000)
    expect(fn.mock.calls.length).toBe(n + 1)
    off()
    vi.advanceTimersByTime(10_000)
    expect(fn.mock.calls.length).toBe(n + 1)
  })
})

describe('long run (a wall iPad all night)', () => {
  it('eight hours at 10 s: one timer at most, the right photo each step, nothing left behind', () => {
    const photos = Array.from({ length: 500 }, (_, i) => entry(`p${i}`))
    const s = make(10_000)
    s.setEntries(photos)
    const listener = vi.fn()
    const off = s.subscribe(listener)
    s.start()
    const steps = (8 * 3600) / 10
    for (let i = 1; i <= steps; i++) {
      vi.advanceTimersByTime(10_000)
      expect(vi.getTimerCount()).toBe(1)
      expect(cur(s)).toBe(`p${i % 500}`)
      expect(nxt(s)).toBe(`p${(i + 1) % 500}`)
    }
    // One notification per advance: no extra renders.
    expect(listener.mock.calls.length).toBe(steps)
    s.stop()
    off()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('survives churn: 200 pause/resume cycles, list edits and failures over simulated hours, still one timer', () => {
    const s = make(10_000)
    let photos = Array.from({ length: 50 }, (_, i) => entry(`p${i}`))
    s.setEntries(photos)
    s.start()
    for (let i = 0; i < 200; i++) {
      vi.advanceTimersByTime(25_000)
      if (i % 3 === 0) {
        s.pause()
        expect(vi.getTimerCount()).toBe(0)
        vi.advanceTimersByTime(600_000)
        s.resume()
      }
      if (i % 5 === 0) photos = photos.filter((_, j) => j !== i % photos.length).concat(entry(`n${i}`))
      s.setEntries(photos)
      if (i % 7 === 0 && cur(s)) s.reportFailed(cur(s) as string)
      expect(vi.getTimerCount()).toBeLessThanOrEqual(1)
      expect(cur(s)).not.toBeNull()
    }
    s.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('an interval change mid-run never leaves two timers', () => {
    const s = make(10_000)
    s.setEntries(list('a', 'b', 'c'))
    s.start()
    for (let i = 0; i < 50; i++) {
      s.setIntervalMs(i % 2 ? 10_000 : 60_000)
      vi.advanceTimersByTime(7_000)
      expect(vi.getTimerCount()).toBe(1)
    }
  })
})

describe('a new order each pass (shuffle)', () => {
  const shuffled: Arrange = (entries, pass) => buildPlaylist(entries, { shuffle: true, seed: passSeed(7, pass) })
  const photos = Array.from({ length: 12 }, (_, i) => entry(`p${i}`))

  /** The ids shown over `passes` full passes. */
  const play = (s: Slideshow, passes: number): string[] => {
    const seen: string[] = []
    for (let i = 0; i < passes * photos.length; i++) {
      seen.push(cur(s) as string)
      vi.advanceTimersByTime(10_000)
    }
    return seen
  }

  it('every pass shows every photo once, in an order that differs from the previous pass', () => {
    const s = make(10_000, shuffled)
    s.setEntries(photos)
    s.start()
    const seen = play(s, 3)
    const passes = [seen.slice(0, 12), seen.slice(12, 24), seen.slice(24, 36)]
    for (const p of passes) expect([...p].sort()).toEqual(photos.map((e) => e.id).sort())
    expect(passes[1]).not.toEqual(passes[0])
    expect(passes[2]).not.toEqual(passes[1])
  })

  it('each pass is the order its own seed gives', () => {
    const s = make(10_000, shuffled)
    s.setEntries(photos)
    s.start()
    const seen = play(s, 2)
    expect(seen.slice(12)).toEqual(shuffled(photos, 1).map((e) => e.id))
    expect(seen.slice(0, 12)).toEqual(shuffled(photos, 0).map((e) => e.id))
  })

  it('the photo that ends a pass is never shown twice in a row', () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const arr: Arrange = (e, pass) => buildPlaylist(e, { shuffle: true, seed: passSeed(seed, pass) })
      const two = [entry('a'), entry('b')]
      const s = make(10_000, arr)
      s.setEntries(two)
      s.start()
      let prev = cur(s)
      for (let i = 0; i < 20; i++) {
        vi.advanceTimersByTime(10_000)
        expect(cur(s)).not.toBe(prev)
        prev = cur(s)
      }
    }
  })

  it('the last photo of a pass prepares the first of the next pass', () => {
    const s = make(10_000, shuffled)
    s.setEntries(photos)
    s.start()
    play(s, 1) // now on the first photo of pass 1
    expect(cur(s)).toBe(shuffled(photos, 1)[0].id)
    vi.advanceTimersByTime(10_000 * 10)
    // on the last photo of pass 1
    expect(cur(s)).toBe(shuffled(photos, 1)[10].id)
    vi.advanceTimersByTime(10_000)
    expect(cur(s)).toBe(shuffled(photos, 1)[11].id)
    expect(nxt(s)).toBe(shuffled(photos, 2)[0].id)
  })

  it('stays on one timer across many passes', () => {
    const s = make(10_000, shuffled)
    s.setEntries(photos)
    s.start()
    for (let i = 0; i < 12 * 20; i++) {
      vi.advanceTimersByTime(10_000)
      expect(vi.getTimerCount()).toBe(1)
    }
  })

  it('changing the arrangement keeps the photo on screen', () => {
    const s = make(10_000)
    s.setEntries(photos)
    s.start()
    vi.advanceTimersByTime(30_000)
    const showing = cur(s)
    s.setArrange(shuffled)
    expect(cur(s)).toBe(showing)
  })
})

describe('resume (shuffle off)', () => {
  it('starts at the photo that was showing last time when it is still there', () => {
    const s = make(10_000, undefined, { startId: 'c' })
    s.setEntries(list('a', 'b', 'c', 'd'))
    s.start()
    expect([cur(s), nxt(s)]).toEqual(['c', 'd'])
  })

  it('starts at the beginning when that photo is gone', () => {
    const s = make(10_000, undefined, { startId: 'zzz' })
    s.setEntries(list('a', 'b'))
    s.start()
    expect(cur(s)).toBe('a')
  })

  it('waits for the first non-empty list, and then only uses it once', () => {
    const s = make(10_000, undefined, { startId: 'b' })
    s.setEntries([])
    s.start()
    expect(cur(s)).toBeNull()
    s.setEntries(list('a', 'b', 'c'))
    expect(cur(s)).toBe('b')
    vi.advanceTimersByTime(10_000)
    s.setEntries(list('a', 'b', 'c')) // an unrelated change later does not jump back
    expect(cur(s)).toBe('c')
  })
})

describe('videos (#179)', () => {
  const video = (id: string, durationSeconds: number | null = 30): PlaylistEntry => ({
    id,
    fileName: `${id}.mov`,
    caption: null,
    kind: 'video',
    durationSeconds,
  })

  it('exposes the kind and length of the slide on screen', () => {
    const s = make(10_000)
    s.setEntries([video('v', 14), entry('a')])
    s.start()
    expect(s.getSnapshot().current).toMatchObject({ id: 'v', kind: 'video', durationSeconds: 14 })
    expect(s.getSnapshot().next).toMatchObject({ id: 'a', kind: 'photo' })
  })

  it('a video that ends before the interval still stays the whole interval', () => {
    const s = make(10_000)
    s.setEntries([video('v'), entry('a')])
    s.start()
    vi.advanceTimersByTime(3_000)
    s.reportVideoEnded('v')
    expect(cur(s)).toBe('v')
    vi.advanceTimersByTime(6_999)
    expect(cur(s)).toBe('v')
    vi.advanceTimersByTime(1)
    expect(cur(s)).toBe('a')
  })

  it('a video longer than the interval plays to its end, then the show moves on at once', () => {
    const s = make(10_000)
    s.setEntries([video('v', 40), entry('a')])
    s.start()
    vi.advanceTimersByTime(10_000)
    expect(cur(s)).toBe('v')
    vi.advanceTimersByTime(20_000)
    expect(cur(s)).toBe('v')
    s.reportVideoEnded('v')
    expect(cur(s)).toBe('a')
  })

  it('a video that never ends is left after its length plus the grace, and no timer is left over', () => {
    const s = make(10_000)
    s.setEntries([video('v', 40), entry('a')])
    s.start()
    vi.advanceTimersByTime(40_000 + VIDEO_END_GRACE_MS - 1)
    expect(cur(s)).toBe('v')
    vi.advanceTimersByTime(1)
    expect(cur(s)).toBe('a')
    expect(vi.getTimerCount()).toBe(1) // the photo's own interval
  })

  it('a video with an unknown length is capped at the longest allowed clip plus the grace', () => {
    const s = make(10_000)
    s.setEntries([video('v', null), entry('a')])
    s.start()
    vi.advanceTimersByTime(MAX_VIDEO_SECONDS * 1000 + VIDEO_END_GRACE_MS - 1)
    expect(cur(s)).toBe('v')
    vi.advanceTimersByTime(1)
    expect(cur(s)).toBe('a')
  })

  it('an end reported for another slide, or after it moved on, changes nothing', () => {
    const s = make(10_000)
    s.setEntries([video('v', 40), entry('a'), entry('b')])
    s.start()
    s.reportVideoEnded('a')
    s.reportVideoEnded('nope')
    vi.advanceTimersByTime(10_000)
    expect(cur(s)).toBe('v')
    vi.advanceTimersByTime(30_000 + VIDEO_END_GRACE_MS)
    expect(cur(s)).toBe('a')
    s.reportVideoEnded('v')
    expect(cur(s)).toBe('a')
  })

  it('keeps at most one timer while a video plays', () => {
    const s = make(10_000)
    s.setEntries([video('v', 40), entry('a')])
    s.start()
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(10_000)
    expect(vi.getTimerCount()).toBe(1)
    s.reportVideoEnded('v')
    expect(vi.getTimerCount()).toBe(1)
  })

  it('with videos not playing (Reduce Motion) a video is held for the interval like a photo', () => {
    const s = make(10_000)
    s.setVideosPlay(false)
    s.setEntries([video('v', 40), entry('a')])
    s.start()
    vi.advanceTimersByTime(10_000)
    expect(cur(s)).toBe('a')
  })

  it('turning videos off while one is on screen re-arms it as a still', () => {
    const s = make(10_000)
    s.setEntries([video('v', 40), entry('a')])
    s.start()
    vi.advanceTimersByTime(10_000)
    s.setVideosPlay(false)
    vi.advanceTimersByTime(10_000)
    expect(cur(s)).toBe('a')
  })

  it('a lone video has no timer (the view loops it)', () => {
    const s = make(10_000)
    s.setEntries([video('v')])
    s.start()
    expect(cur(s)).toBe('v')
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(600_000)
    expect(cur(s)).toBe('v')
  })

  it('pause cancels the timer and resume starts the video interval again', () => {
    const s = make(10_000)
    s.setEntries([video('v', 40), entry('a')])
    s.start()
    s.pause()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(cur(s)).toBe('v')
    s.resume()
    vi.advanceTimersByTime(9_999)
    expect(cur(s)).toBe('v')
    vi.advanceTimersByTime(1)
    expect(cur(s)).toBe('v') // minimum passed, still playing: waits for the end
    s.reportVideoEnded('v')
    expect(cur(s)).toBe('a')
  })

  it('a video that fails to load is skipped', () => {
    const s = make(10_000)
    s.setEntries([video('v'), entry('a')])
    s.start()
    s.reportFailed('v')
    expect(cur(s)).toBe('a')
  })

  it('a video then the next pass: two videos in a row each play to their end', () => {
    const s = make(10_000)
    s.setEntries([video('v', 25), video('w', 25)])
    s.start()
    vi.advanceTimersByTime(12_000)
    s.reportVideoEnded('v')
    expect(cur(s)).toBe('w')
    vi.advanceTimersByTime(12_000)
    s.reportVideoEnded('w')
    expect(cur(s)).toBe('v')
  })
})
