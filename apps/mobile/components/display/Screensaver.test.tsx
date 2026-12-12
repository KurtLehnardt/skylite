// @vitest-environment jsdom
/**
 * Screensaver overlay wiring (#179): the mute toggle is its own control, so a
 * tap on it never dismisses the overlay; it shows only for a video and not
 * with Reduce Motion; and it flips the sound the layers are given.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { SCREENSAVER_DEFAULTS } from '../../lib/screensaver/settings'
import type { Slide } from '../../lib/screensaver/slideshow'
import { byTestId, mount } from '../testing/mount'

const state = vi.hoisted(() => ({
  reduceMotion: false,
  current: null as Slide | null,
  layerProps: null as null | { muted: boolean; playVideos: boolean },
}))

vi.mock('react-native', async () => (await import('../testing/rn-dom-mock')).reactNativeMock)
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
vi.mock('expo-status-bar', () => ({ setStatusBarHidden: () => {} }))
vi.mock('../../theme', () => ({
  MIN_TAP_TARGET: 44,
  useAppTheme: () => ({ colors: new Proxy({}, { get: (_t, k) => String(k) }) }),
}))
vi.mock('../../hooks/useReduceMotion', () => ({ useReduceMotion: () => state.reduceMotion }))
vi.mock('../../hooks/useScreensaverPlaylist', () => ({ useScreensaverPlaylist: () => ({ entries: [], arrange: (l: unknown) => l, loading: false }) }))
vi.mock('../../hooks/useSlideshow', () => ({
  useSlideshow: () => ({ current: state.current, next: null, reportFailed: () => {}, reportVideoEnded: () => {} }),
}))
vi.mock('./SlideshowLayers', () => ({
  SlideshowLayers: (props: { muted: boolean; playVideos: boolean }) => {
    state.layerProps = props
    return null
  },
}))

const { Screensaver } = await import('./Screensaver')

const photo: Slide = { id: 'p', uri: 'file:///photos/p.jpg', caption: null, kind: 'photo', durationSeconds: null }
const video: Slide = { id: 'v', uri: 'file:///photos/v.mov', caption: null, kind: 'video', durationSeconds: 9 }

const settings = { ...SCREENSAVER_DEFAULTS, enabled: true, source: 'photos' as const }
function overlay(onDismiss = vi.fn()) {
  const m = mount(createElement(Screensaver, { visible: true, tz: 'UTC', settings, onDismiss, onDismissed: () => {} }))
  return { m, onDismiss }
}
const toggle = (host: HTMLElement) => byTestId(host, 'screensaver-mute-toggle')

beforeEach(() => {
  state.reduceMotion = false
  state.current = video
  state.layerProps = null
})
afterEach(() => {
  document.body.innerHTML = ''
})

describe('Screensaver mute toggle', () => {
  it('is a button that starts as "Unmute video" and only a video shows it', () => {
    const { m } = overlay()
    const t = toggle(m.host)!
    expect(t).not.toBeNull()
    expect(t.getAttribute('role')).toBe('button')
    expect(t.getAttribute('aria-label')).toBe('Unmute video')
    expect(state.layerProps?.muted).toBe(true)
    m.unmount()

    state.current = photo
    const p = overlay()
    expect(toggle(p.m.host)).toBeNull()
    p.m.unmount()
  })

  it('a tap flips the sound and does NOT dismiss the overlay', () => {
    const { m, onDismiss } = overlay()
    const t = toggle(m.host)!
    m.act(() => t.click())
    expect(onDismiss).not.toHaveBeenCalled()
    expect(toggle(m.host)!.getAttribute('aria-label')).toBe('Mute video')
    expect(state.layerProps?.muted).toBe(false)
    m.act(() => toggle(m.host)!.click())
    expect(onDismiss).not.toHaveBeenCalled()
    expect(state.layerProps?.muted).toBe(true)
    m.unmount()
  })

  it('a touch ending on the toggle does not reach the dismiss button either', () => {
    const { m, onDismiss } = overlay()
    const dismiss = byTestId(m.host, 'screensaver-overlay')!
    const t = toggle(m.host)!
    // The toggle is a sibling of the dismiss button, not inside it, so a touch on one never bubbles to the other.
    expect(dismiss.contains(t)).toBe(false)
    expect(t.contains(dismiss)).toBe(false)
    m.act(() => t.dispatchEvent(new Event('touchend', { bubbles: true })))
    expect(onDismiss).not.toHaveBeenCalled()
    m.unmount()
  })

  it('a tap on the rest of the overlay still dismisses it', () => {
    const { m, onDismiss } = overlay()
    m.act(() => byTestId(m.host, 'screensaver-overlay')!.click())
    expect(onDismiss).toHaveBeenCalledOnce()
    m.unmount()
  })

  it('is hidden with Reduce Motion (the video does not play), and videos are told not to play', () => {
    state.reduceMotion = true
    const { m } = overlay()
    expect(toggle(m.host)).toBeNull()
    expect(state.layerProps?.playVideos).toBe(false)
    m.unmount()
  })

  it('every showing starts muted again', () => {
    const first = overlay()
    first.m.act(() => toggle(first.m.host)!.click())
    expect(state.layerProps?.muted).toBe(false)
    first.m.unmount()
    const second = overlay()
    expect(state.layerProps?.muted).toBe(true)
    expect(toggle(second.m.host)!.getAttribute('aria-label')).toBe('Unmute video')
    second.m.unmount()
  })
})
