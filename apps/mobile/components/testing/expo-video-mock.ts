/**
 * A stand-in for expo-video for component tests. useVideoPlayer behaves like
 * the real hook in the way these tests depend on: it creates the player while
 * rendering and releases it when the component unmounts. Every player created
 * is recorded so a test can count the live ones.
 */
import { useEffect, useState } from 'react'

type Listener = (payload?: unknown) => void

export class FakePlayer {
  muted = false
  loop = false
  allowsExternalPlayback = true
  audioMixingMode = 'auto'
  bufferOptions: unknown = null
  status = 'loading'
  released = false
  playing = false
  playCalls = 0
  pauseCalls = 0
  private listeners = new Map<string, Set<Listener>>()
  constructor(public source: unknown) {}
  play() {
    this.playing = true
    this.playCalls++
  }
  pause() {
    this.playing = false
    this.pauseCalls++
  }
  addListener(event: string, fn: Listener) {
    const set = this.listeners.get(event) ?? new Set<Listener>()
    set.add(fn)
    this.listeners.set(event, set)
    return { remove: () => void set.delete(fn) }
  }
  emit(event: string, payload?: unknown) {
    for (const fn of [...(this.listeners.get(event) ?? [])]) fn(payload)
  }
}

export const players: FakePlayer[] = []
export const livePlayers = () => players.filter((p) => !p.released)
export const resetPlayers = () => {
  players.length = 0
}

export function useVideoPlayer(source: unknown, setup?: (p: FakePlayer) => void): FakePlayer {
  const [player] = useState(() => {
    const p = new FakePlayer(source)
    setup?.(p)
    players.push(p)
    return p
  })
  useEffect(
    () => () => {
      player.released = true
    },
    [player]
  )
  return player
}

export const VideoView = () => null
