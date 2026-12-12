import { describe, expect, it } from 'vitest'
import { backOf, incomingSlot, initialLayers, layersReducer, uriKey, videoLayerLingers, type LayersAction, type LayersState } from './layers'
import type { Slide } from './slideshow'

const slide = (id: string): Slide => ({ id, uri: `file:///photos/${id}.jpg`, caption: null, kind: 'photo', durationSeconds: null })
const run = (actions: LayersAction[], from: LayersState = initialLayers) => actions.reduce(layersReducer, from)
const A = slide('a')
const B = slide('b')
const C = slide('c')

/** The first photo, loaded and faded in: a is in front, b is preloaded behind. */
const showingA = (): LayersState =>
  run([
    { type: 'sync', current: A, next: B },
    { type: 'loaded', slot: 1, uri: A.uri },
    { type: 'swapStart' },
    { type: 'swapDone' },
    { type: 'sync', current: A, next: B },
  ])

describe('first photo', () => {
  it('loads behind, then fades in', () => {
    let s = run([{ type: 'sync', current: A, next: B }])
    expect(s.slots).toEqual([null, A])
    expect(incomingSlot(s, A)).toBeNull() // not loaded yet: no fade
    s = run([{ type: 'loaded', slot: 1, uri: A.uri }], s)
    expect(incomingSlot(s, A)).toBe(1)
  })

  it('after the fade it is in front and the other layer prepares the next photo', () => {
    const s = showingA()
    expect(s.front).toBe(1)
    expect(s.slots[1]).toEqual(A)
    expect(s.slots[0]).toEqual(B)
    expect(s.swapping).toBe(false)
    expect(incomingSlot(s, A)).toBeNull()
  })
})

describe('advancing', () => {
  it('the preloaded next photo fades in only once it has loaded', () => {
    let s = showingA()
    s = run([{ type: 'sync', current: B, next: C }], s)
    expect(s.slots[0]).toEqual(B) // already behind
    expect(incomingSlot(s, B)).toBeNull()
    s = run([{ type: 'loaded', slot: 0, uri: B.uri }], s)
    expect(incomingSlot(s, B)).toBe(0)
  })

  it('swaps the roles each time and never holds more than two photos', () => {
    let s = showingA()
    const ids = ['a', 'b', 'c', 'd', 'e', 'f']
    for (let i = 1; i < ids.length; i++) {
      const cur = slide(ids[i])
      const nxt = slide(ids[(i + 1) % ids.length])
      s = run([{ type: 'sync', current: cur, next: nxt }, { type: 'loaded', slot: backOf(s.front), uri: cur.uri }], s)
      expect(incomingSlot(s, cur)).toBe(backOf(s.front))
      s = run([{ type: 'swapStart' }, { type: 'swapDone' }, { type: 'sync', current: cur, next: nxt }], s)
      expect(s.slots[s.front]).toEqual(cur)
      expect(s.slots.filter(Boolean)).toHaveLength(2)
    }
  })

  it('a single photo leaves the other layer empty (nothing held for a next)', () => {
    let s = run([{ type: 'sync', current: A, next: null }, { type: 'loaded', slot: 1, uri: A.uri }, { type: 'swapStart' }, { type: 'swapDone' }])
    s = run([{ type: 'sync', current: A, next: null }], s)
    expect(s.slots[backOf(s.front)]).toBeNull()
  })

  it('leaves the layers alone while a fade runs', () => {
    let s = showingA()
    s = run([{ type: 'sync', current: B, next: C }, { type: 'loaded', slot: 0, uri: B.uri }, { type: 'swapStart' }], s)
    const during = run([{ type: 'sync', current: C, next: A }], s)
    expect(during).toBe(s)
  })
})

describe('late load events', () => {
  it('a load from an earlier photo does not start the fade', () => {
    // b is placed behind, then replaced by c before b reports loaded.
    let s = showingA()
    s = run([{ type: 'sync', current: B, next: C }], s)
    s = run([{ type: 'sync', current: C, next: A }], s) // the playlist moved on: c now loads behind (b was skipped)
    expect(s.slots[backOf(s.front)]).toEqual(C)
    s = run([{ type: 'loaded', slot: backOf(s.front), uri: B.uri }], s) // late event for b
    expect(incomingSlot(s, C)).toBeNull()
    s = run([{ type: 'loaded', slot: backOf(s.front), uri: C.uri }], s)
    expect(incomingSlot(s, C)).toBe(backOf(s.front))
  })

  it('refilling a layer forgets that the old photo had loaded', () => {
    let s = showingA()
    s = run([{ type: 'sync', current: B, next: C }, { type: 'loaded', slot: 0, uri: B.uri }], s)
    s = run([{ type: 'sync', current: C, next: A }], s)
    expect(incomingSlot(s, C)).toBeNull()
  })

  it('an event for an empty layer is ignored', () => {
    expect(run([{ type: 'loaded', slot: 0, uri: A.uri }])).toBe(initialLayers)
  })

  it('a repeated load event changes nothing', () => {
    const s = run([{ type: 'sync', current: A, next: B }, { type: 'loaded', slot: 1, uri: A.uri }])
    expect(run([{ type: 'loaded', slot: 1, uri: A.uri }], s)).toBe(s)
  })

  it('matches the reported uri by file name: encoding and scheme do not matter', () => {
    const odd: Slide = { id: 'x', uri: 'file:///var/mobile/Documents/photos/my%20pic.jpg', caption: null, kind: 'photo', durationSeconds: null }
    let s = run([{ type: 'sync', current: odd, next: null }])
    s = run([{ type: 'loaded', slot: 1, uri: '/var/mobile/Documents/photos/my pic.jpg' }], s)
    expect(incomingSlot(s, odd)).toBe(1)
  })

  it('uriKey takes the file name and drops the query', () => {
    expect(uriKey('file:///a/b/c.jpg?x=1')).toBe('c.jpg')
    expect(uriKey('c%20d.jpg')).toBe('c d.jpg')
    expect(uriKey('%E0%A4%A.jpg')).toBe('%E0%A4%A.jpg')
  })
})

describe('swap bookkeeping', () => {
  it('a cancelled fade unlocks the layers so the next sync can refill them', () => {
    let s = showingA()
    s = run([{ type: 'sync', current: B, next: C }, { type: 'loaded', slot: 0, uri: B.uri }, { type: 'swapStart' }], s)
    s = run([{ type: 'swapCancel' }, { type: 'sync', current: C, next: A }], s)
    expect(s.swapping).toBe(false)
    expect(s.slots[backOf(s.front)]).toEqual(C)
    expect(s.front).toBe(1)
  })

  it('swapDone and swapCancel without a fade do nothing', () => {
    const s = showingA()
    expect(run([{ type: 'swapDone' }], s)).toBe(s)
    expect(run([{ type: 'swapCancel' }], s)).toBe(s)
  })

  it('the same photo already in front is never faded in again', () => {
    expect(incomingSlot(showingA(), A)).toBeNull()
  })
})

describe('videos (#179)', () => {
  const V: Slide = { id: 'v', uri: 'file:///photos/v.mov', caption: null, kind: 'video', durationSeconds: 9 }

  it('syncVideo prepares only the next photo in the back layer and never the video', () => {
    const s = run([{ type: 'sync', current: A, next: B }, { type: 'syncVideo', next: C }])
    expect(s.slots[backOf(s.front)]?.id).toBe('c')
    expect(s.slots.some((x) => x?.id === 'v')).toBe(false)
  })

  it('syncVideo with no next photo empties the back layer and keeps the front photo as backdrop', () => {
    const s = run([{ type: 'syncVideo', next: null }], showingA())
    expect(s.slots[backOf(s.front)]).toBeNull()
    expect(s.slots[s.front]?.id).toBe('a')
  })

  it('syncVideo does nothing while a fade runs', () => {
    const s = run([{ type: 'sync', current: A, next: B }, { type: 'swapStart' }])
    expect(layersReducer(s, { type: 'syncVideo', next: C })).toBe(s)
  })

  it('a photo prepared during a video is faded in when it becomes current', () => {
    let s = run([{ type: 'sync', current: A, next: null }, { type: 'loaded', slot: 0, uri: A.uri }])
    s = run([{ type: 'syncVideo', next: B }, { type: 'loaded', slot: backOf(s.front), uri: B.uri }], s)
    s = run([{ type: 'sync', current: B, next: null }], s)
    expect(incomingSlot(s, B)).toBe(backOf(s.front))
  })

  it('the video layer lingers until the photo after it is in front', () => {
    const s = showingA()
    expect(videoLayerLingers(V, B, s)).toBe(true)
    expect(videoLayerLingers(V, A, s)).toBe(false)
    expect(videoLayerLingers(null, B, s)).toBe(false)
    expect(videoLayerLingers(V, V, s)).toBe(false)
  })
})
