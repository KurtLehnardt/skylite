import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import { mediaFileUri } from '../lib/media-files'
import type { PlaylistEntry } from '../lib/screensaver/playlist'
import { createSlideshow, type Arrange, type Slideshow, type SlideshowSnapshot } from '../lib/screensaver/slideshow'

/**
 * React binding for the slideshow store (lib/screensaver/slideshow.ts). The
 * store lives as long as the overlay content does: it starts on mount and
 * stops (timer released, listeners gone) on unmount. It pauses while the app
 * is not active (the video layer pauses its player at the same moment), and applies a new playlist or interval without restarting.
 */
export function useSlideshow(
  entries: readonly PlaylistEntry[],
  arrange: Arrange,
  intervalMs: number,
  /** The photo to start at (resume), read once when the overlay appears. */
  startId: string | null,
  /** Videos play (false with Reduce Motion: a video is held like a photo). */
  videosPlay = true
): SlideshowSnapshot & { reportFailed: (id: string) => void; reportVideoEnded: (id: string) => void } {
  const [store] = useState<Slideshow>(() =>
    createSlideshow({ resolveUri: (e) => mediaFileUri(e.fileName), arrange }, intervalMs, { startId })
  )
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)

  useEffect(() => {
    store.setIntervalMs(intervalMs)
  }, [store, intervalMs])

  useEffect(() => {
    store.setVideosPlay(videosPlay)
  }, [store, videosPlay])

  useEffect(() => {
    store.setArrange(arrange)
  }, [store, arrange])

  useEffect(() => {
    store.setEntries(entries)
  }, [store, entries])

  useEffect(() => {
    store.start()
    if (AppState.currentState !== 'active') store.pause()
    const sub = AppState.addEventListener('change', (s) => (s === 'active' ? store.resume() : store.pause()))
    return () => {
      sub.remove()
      store.stop()
    }
  }, [store])

  const reportFailed = useCallback((id: string) => store.reportFailed(id), [store])
  const reportVideoEnded = useCallback((id: string) => store.reportVideoEnded(id), [store])
  return { current: snapshot.current, next: snapshot.next, reportFailed, reportVideoEnded }
}
