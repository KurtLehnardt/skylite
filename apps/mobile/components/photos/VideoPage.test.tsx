// @vitest-environment jsdom
/**
 * VideoPage wiring (#179): no player until Play is pressed, one player for the
 * page on screen, kept on the device (no AirPlay), released when the page is
 * swiped away.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { mount } from '../testing/mount'
import { livePlayers, players, resetPlayers } from '../testing/expo-video-mock'

vi.mock('react-native', async () => (await import('../testing/rn-dom-mock')).reactNativeMock)
vi.mock('expo-video', async () => await import('../testing/expo-video-mock'))
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
vi.mock('../../lib/media-files', () => ({ mediaFileUri: (n: string) => (n === 'gone.mov' ? null : `file:///photos/${n}`) }))
vi.mock('../../theme', () => ({
  MIN_TAP_TARGET: 44,
  useAppTheme: () => ({ colors: new Proxy({}, { get: (_t, k) => String(k) }) }),
}))

const { VideoPage } = await import('./VideoPage')

const page = (over: Partial<Parameters<typeof VideoPage>[0]> = {}) =>
  createElement(VideoPage, { fileName: 'a.mov', durationSeconds: 65, active: true, label: 'Video 1 of 2', insetTop: 60, insetBottom: 180, ...over })
const play = (host: HTMLElement) => host.querySelector<HTMLElement>('[role="button"]')

beforeEach(() => resetPlayers())
afterEach(() => {
  document.body.innerHTML = ''
})

describe('VideoPage', () => {
  it('has no player until Play is pressed, and the button names the length', () => {
    const m = mount(page())
    expect(players).toHaveLength(0)
    expect(play(m.host)!.getAttribute('aria-label')).toBe('Play video, 1:05')
    m.unmount()
  })

  it('Play creates one player with sound, ducking other audio and no external playback', () => {
    const m = mount(page())
    m.act(() => play(m.host)!.click())
    expect(livePlayers()).toHaveLength(1)
    const p = players[0]
    expect(p.muted).toBe(false)
    expect(p.allowsExternalPlayback).toBe(false)
    expect(p.audioMixingMode).toBe('duckOthers')
    expect(p.playing).toBe(true)
    m.unmount()
    expect(p.released).toBe(true)
  })

  it('swiping to another page releases the player', () => {
    const m = mount(page())
    m.act(() => play(m.host)!.click())
    const p = players[0]
    m.rerender(page({ active: false }))
    expect(p.released).toBe(true)
    expect(livePlayers()).toHaveLength(0)
    m.unmount()
  })

  it('a video file that is not on the device shows a placeholder and never a player', () => {
    const m = mount(page({ fileName: 'gone.mov' }))
    expect(m.host.querySelector('[aria-label="Video not on this iPad"]')).not.toBeNull()
    expect(players).toHaveLength(0)
    m.unmount()
  })
})
