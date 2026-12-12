// @vitest-environment jsdom
/**
 * VideoLayer wiring (#179): one player, privacy and audio settings, pause and
 * fade rules, and release on unmount. react-native and expo-video are replaced
 * by the DOM stand-ins in components/testing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { act } from 'react'
import type { Slide } from '../../lib/screensaver/slideshow'
import { mount } from '../testing/mount'
import { FakePlayer, livePlayers, players, resetPlayers } from '../testing/expo-video-mock'

vi.mock('react-native', async () => (await import('../testing/rn-dom-mock')).reactNativeMock)
vi.mock('expo-video', async () => await import('../testing/expo-video-mock'))
vi.mock('../../theme', () => ({
  MIN_TAP_TARGET: 44,
  useAppTheme: () => ({ colors: new Proxy({}, { get: (_t, k) => String(k) }) }),
}))

const { VideoLayer } = await import('./VideoLayer')

const slide: Slide = { id: 'v1', uri: 'file:///photos/v1.mov', caption: null, kind: 'video', durationSeconds: 10 }

type Props = Parameters<typeof VideoLayer>[0]
const props = (over: Partial<Props> = {}): Props => ({
  slide,
  muted: true,
  play: true,
  loop: false,
  instant: false,
  fadeMs: 1200,
  leaving: false,
  fadeOut: false,
  onEnded: vi.fn(),
  onFailed: vi.fn(),
  onGone: vi.fn(),
  ...over,
})
const layer = (p: Props) => createElement(VideoLayer, p)
const only = (): FakePlayer => {
  expect(players).toHaveLength(1)
  return players[0]
}

beforeEach(() => resetPlayers())
afterEach(() => {
  document.body.innerHTML = ''
})

describe('VideoLayer', () => {
  it('creates exactly one player for its slide and releases it when it unmounts', () => {
    const m = mount(layer(props()))
    expect(livePlayers()).toHaveLength(1)
    expect(only().source).toEqual({ uri: slide.uri })
    m.unmount()
    expect(livePlayers()).toHaveLength(0)
    expect(only().released).toBe(true)
  })

  it('starts muted, keeps playback on the device (no AirPlay) and uses a short buffer', () => {
    const m = mount(layer(props()))
    const p = only()
    expect(p.muted).toBe(true)
    expect(p.allowsExternalPlayback).toBe(false)
    expect(p.audioMixingMode).toBe('mixWithOthers')
    expect(p.bufferOptions).toEqual({ preferredForwardBufferDuration: 4 })
    m.unmount()
  })

  it('sound on ducks other apps instead of playing over them; muted again mixes', () => {
    const m = mount(layer(props()))
    const p = only()
    m.rerender(layer(props({ muted: false })))
    expect(p.muted).toBe(false)
    expect(p.audioMixingMode).toBe('duckOthers')
    m.rerender(layer(props({ muted: true })))
    expect(p.muted).toBe(true)
    expect(p.audioMixingMode).toBe('mixWithOthers')
    m.unmount()
  })

  it('plays only once the player is ready, and not when videos are not allowed', () => {
    const m = mount(layer(props()))
    const p = only()
    expect(p.playing).toBe(false)
    act(() => p.emit('statusChange', { status: 'readyToPlay' }))
    expect(p.playing).toBe(true)
    m.unmount()

    resetPlayers()
    const still = mount(layer(props({ play: false })))
    const q = only()
    act(() => q.emit('statusChange', { status: 'readyToPlay' }))
    expect(q.playing).toBe(false) // Reduce Motion: first frame only
    still.unmount()
  })

  it('pauses at once when the slideshow moves to a photo, and only fades out when told to', () => {
    const onGone = vi.fn()
    const m = mount(layer(props({ onGone })))
    const p = only()
    act(() => p.emit('statusChange', { status: 'readyToPlay' }))
    expect(p.playing).toBe(true)

    m.rerender(layer(props({ onGone, leaving: true, fadeOut: false })))
    expect(p.playing).toBe(false) // paused before the next photo has even loaded
    expect(onGone).not.toHaveBeenCalled()
    expect(p.released).toBe(false) // still on screen as the backdrop

    m.rerender(layer(props({ onGone, leaving: true, fadeOut: true })))
    expect(onGone).toHaveBeenCalledOnce()
    m.unmount()
    expect(p.released).toBe(true)
  })

  it('reports the end and a failure with the slide id', () => {
    const onEnded = vi.fn()
    const onFailed = vi.fn()
    const m = mount(layer(props({ onEnded, onFailed })))
    const p = only()
    act(() => p.emit('playToEnd'))
    expect(onEnded).toHaveBeenCalledWith('v1')
    act(() => p.emit('statusChange', { status: 'error' }))
    expect(onFailed).toHaveBeenCalledWith('v1')
    m.unmount()
  })

  it('loops a lone video', () => {
    const m = mount(layer(props({ loop: true })))
    expect(only().loop).toBe(true)
    m.rerender(layer(props({ loop: false })))
    expect(only().loop).toBe(false)
    m.unmount()
  })
})
