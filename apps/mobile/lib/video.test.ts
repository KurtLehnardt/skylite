import { describe, expect, it } from 'vitest'
import {
  MAX_VIDEO_BYTES,
  MAX_VIDEO_SECONDS,
  VIDEO_END_GRACE_MS,
  durationSecondsOf,
  formatDuration,
  spokenDuration,
  videoExtensionOf,
  videoLimitReason,
  videoMaxHoldMs,
} from './video'

describe('videoExtensionOf', () => {
  it('reads the name, then the MIME type, then the uri', () => {
    expect(videoExtensionOf({ uri: 'file:///x', fileName: 'A.MOV' })).toBe('mov')
    expect(videoExtensionOf({ uri: 'file:///x', fileName: null, mimeType: 'video/quicktime' })).toBe('mov')
    expect(videoExtensionOf({ uri: 'file:///x/clip.m4v?x=1' })).toBe('m4v')
  })
  it('is null for photos and unknown types', () => {
    expect(videoExtensionOf({ uri: 'file:///x.jpg', fileName: 'a.jpg', mimeType: 'image/jpeg' })).toBeNull()
    expect(videoExtensionOf({ uri: 'file:///x.avi', fileName: 'a.avi', mimeType: 'video/x-msvideo' })).toBeNull()
  })
})

describe('durationSecondsOf', () => {
  it('rounds milliseconds to whole seconds and rejects nonsense', () => {
    expect(durationSecondsOf(12_400)).toBe(12)
    expect(durationSecondsOf(12_600)).toBe(13)
    expect(durationSecondsOf(0)).toBe(0)
    for (const bad of [null, undefined, -1, NaN, Infinity]) expect(durationSecondsOf(bad)).toBeNull()
  })
})

describe('videoLimitReason', () => {
  it('allows a clip at the caps and one of unknown length or size', () => {
    expect(videoLimitReason(MAX_VIDEO_SECONDS * 1000, MAX_VIDEO_BYTES)).toBeNull()
    expect(videoLimitReason(null, null)).toBeNull()
    expect(videoLimitReason(undefined, undefined)).toBeNull()
  })
  it('refuses a clip just over a cap, using the exact milliseconds', () => {
    expect(videoLimitReason(MAX_VIDEO_SECONDS * 1000 + 1, 1)).toMatch(/at most 120 seconds/)
    expect(videoLimitReason(1000, MAX_VIDEO_BYTES + 1)).toMatch(/at most 200 MB/)
  })
})

describe('duration labels', () => {
  it('formats a badge and a spoken length', () => {
    expect(formatDuration(7)).toBe('0:07')
    expect(formatDuration(65)).toBe('1:05')
    expect(formatDuration(null)).toBe('')
    expect(spokenDuration(65)).toBe('1 minute 5 seconds')
    expect(spokenDuration(60)).toBe('1 minute')
    expect(spokenDuration(1)).toBe('1 second')
    expect(spokenDuration(0)).toBe('0 seconds')
    expect(spokenDuration(undefined)).toBe('')
  })
})

describe('videoMaxHoldMs', () => {
  it('is the clip length plus the grace, never below the interval', () => {
    expect(videoMaxHoldMs(30, 20_000)).toBe(30_000 + VIDEO_END_GRACE_MS)
    expect(videoMaxHoldMs(2, 20_000)).toBe(20_000)
  })
  it('never exceeds the longest allowed clip plus the grace, whatever the row says', () => {
    const ceiling = MAX_VIDEO_SECONDS * 1000 + VIDEO_END_GRACE_MS
    expect(videoMaxHoldMs(99_999, 20_000)).toBe(ceiling)
    expect(videoMaxHoldMs(null, 20_000)).toBe(ceiling)
    expect(videoMaxHoldMs(NaN, 20_000)).toBe(ceiling)
  })
  it('a long interval still wins over the ceiling', () => {
    expect(videoMaxHoldMs(null, 600_000)).toBe(600_000)
  })
})
