// @vitest-environment jsdom
/**
 * SlideshowLayers wiring (#179): at most one video player, no player for the
 * next slide, the old video paused at once and released after the photo that
 * replaces it has faded in, and a video never handed to an image layer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { act } from 'react'
import type { Slide } from '../../lib/screensaver/slideshow'
import { mount } from '../testing/mount'
import { images, resetImages } from '../testing/expo-image-mock'
import { livePlayers, players, resetPlayers } from '../testing/expo-video-mock'

vi.mock('react-native', async () => (await import('../testing/rn-dom-mock')).reactNativeMock)
vi.mock('expo-video', async () => await import('../testing/expo-video-mock'))
vi.mock('expo-image', async () => await import('../testing/expo-image-mock'))
vi.mock('../../theme', () => ({
  MIN_TAP_TARGET: 44,
  useAppTheme: () => ({ colors: new Proxy({}, { get: (_t, k) => String(k) }) }),
}))

const { SlideshowLayers } = await import('./SlideshowLayers')

const photo = (id: string): Slide => ({ id, uri: `file:///photos/${id}.jpg`, caption: null, kind: 'photo', durationSeconds: null })
const video = (id: string): Slide => ({ id, uri: `file:///photos/${id}.mov`, caption: null, kind: 'video', durationSeconds: 8 })

type Props = Parameters<typeof SlideshowLayers>[0]
const layers = (current: Slide, next: Slide | null, over: Partial<Props> = {}) =>
  createElement(SlideshowLayers, { current, next, fadeMs: 1200, onFailed: vi.fn(), muted: true, playVideos: true, onVideoEnded: vi.fn(), ...over })

const load = (s: Slide) => act(() => images.get(s.id)?.onLoad?.({ source: { url: s.uri } }))

beforeEach(() => {
  resetPlayers()
  resetImages()
})
afterEach(() => {
  document.body.innerHTML = ''
})

describe('SlideshowLayers with videos', () => {
  it('creates no player for a next slide that is a video, and no image for it either', () => {
    const m = mount(layers(photo('a'), video('v')))
    expect(players).toHaveLength(0)
    expect(images.has('v')).toBe(false)
    m.unmount()
  })

  it('a video current gets one player, never an image layer, and the next photo is prepared', () => {
    const m = mount(layers(video('v'), photo('b')))
    expect(livePlayers()).toHaveLength(1)
    expect(images.has('v')).toBe(false)
    expect(images.has('b')).toBe(true) // the next photo is decoded hidden behind the video
    m.unmount()
  })

  it('video to video leaves exactly one live player and releases the old one', () => {
    const m = mount(layers(video('v1'), video('v2')))
    const first = players[0]
    m.rerender(layers(video('v2'), video('v3')))
    expect(livePlayers()).toHaveLength(1)
    expect(first.released).toBe(true)
    expect(players[1].source).toEqual({ uri: 'file:///photos/v2.mov' })
    expect(players).toHaveLength(2) // v3 has no player yet
    m.unmount()
    expect(livePlayers()).toHaveLength(0)
  })

  it('video to photo: paused at once, kept as the backdrop until the photo has loaded, then released', () => {
    const m = mount(layers(video('v'), photo('p')))
    const p = players[0]
    act(() => p.emit('statusChange', { status: 'readyToPlay' }))
    expect(p.playing).toBe(true)

    m.rerender(layers(photo('p'), null))
    expect(p.playing).toBe(false) // paused before the photo has decoded
    expect(p.released).toBe(false)

    load(photo('p')) // the photo can fade in: the video fades out and is released
    expect(p.released).toBe(true)
    expect(livePlayers()).toHaveLength(0)
    m.unmount()
  })

  it('the overlay closing (unmount) releases the player', () => {
    const m = mount(layers(video('v'), null))
    expect(livePlayers()).toHaveLength(1)
    m.unmount()
    expect(livePlayers()).toHaveLength(0)
  })

  it('a lone video loops; with a next slide it does not', () => {
    const m = mount(layers(video('v'), null))
    expect(players[0].loop).toBe(true)
    m.rerender(layers(video('v'), photo('b')))
    expect(players[0].loop).toBe(false)
    m.unmount()
  })

  it('reports the end of the video with its id', () => {
    const onVideoEnded = vi.fn()
    const m = mount(layers(video('v'), photo('b'), { onVideoEnded }))
    act(() => players[0].emit('playToEnd'))
    expect(onVideoEnded).toHaveBeenCalledWith('v')
    m.unmount()
  })
})
