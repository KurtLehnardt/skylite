import { useEffect, useReducer, useRef, useState } from 'react'
import { Animated, StyleSheet, View } from 'react-native'
import { Image } from 'expo-image'
import { incomingSlot, initialLayers, layersReducer, videoLayerLingers } from '../../lib/screensaver/layers'
import type { Slide } from '../../lib/screensaver/slideshow'
import { VideoLayer } from './VideoLayer'

interface SlideshowLayersProps {
  /** The photo to show. */
  current: Slide
  /** The one photo to prepare behind it (null: none). */
  next: Slide | null
  /** Crossfade length; 0 swaps in one frame (Reduce Motion). */
  fadeMs: number
  /** A photo could not be decoded (or a video loaded): the scheduler skips it. */
  onFailed: (id: string) => void
  /** Videos: sound off, as the toggle says. */
  muted: boolean
  /** Videos play (false with Reduce Motion). */
  playVideos: boolean
  /** A video reached its end. */
  onVideoEnded: (id: string) => void
}

/**
 * Two full-screen image layers. The front one shows the current photo; the
 * back one holds ONLY the next photo, loaded and decoded at screen size while
 * hidden (expo-image enforceEarlyResizing), so the crossfade has nothing to
 * wait for. After the fade the old front layer is reused for the new "next".
 * That is the whole memory story: two screen-size bitmaps, whatever the
 * length of the playlist and however many hours it runs. Nothing goes to
 * expo-image's memory or disk cache (cachePolicy 'none'; the files are local).
 *
 * Which photo sits in which layer, and when a loaded photo may fade in, is
 * decided by the tested reducer in lib/screensaver/layers.ts; this component
 * draws that state and plays the fade. The crossfade starts only when the
 * incoming layer reports THAT photo loaded (a late event from an earlier
 * photo is ignored); a photo that fails to load is reported and the scheduler
 * moves on.
 */
export function SlideshowLayers({ current, next, fadeMs, onFailed, muted, playVideos, onVideoEnded }: SlideshowLayersProps) {
  const [state, dispatch] = useReducer(layersReducer, initialLayers)
  const opacity = useRef([new Animated.Value(0), new Animated.Value(0)]).current

  // Only photos go in the image layers; the next slide is prepared only when it is a photo.
  const nextPhoto = next && next.kind === 'photo' ? next : null
  // Put the right photos in the layers. A video current is drawn by the video layer below.
  useEffect(() => {
    if (current.kind === 'video') dispatch({ type: 'syncVideo', next: nextPhoto })
    else dispatch({ type: 'sync', current, next: nextPhoto })
  }, [current, nextPhoto, state.swapping, state.front])

  // The video layer: the current video, or the one just left until the photo after it is in front.
  const [lastVideo, setLastVideo] = useState<Slide | null>(null)
  // The kind of the slide before the current one, and (fixed when a video becomes current) whether that was a video.
  const prevKind = useRef<'photo' | 'video' | null>(null)
  const mount = useRef<{ id: string | null; instant: boolean }>({ id: null, instant: false })
  if (current.kind === 'video' && mount.current.id !== current.id) {
    // A video that follows a video starts opaque on black: a fade would show the old photo underneath.
    mount.current = { id: current.id, instant: prevKind.current === 'video' }
  }
  useEffect(() => {
    if (current.kind === 'video') setLastVideo(current)
    else if (state.slots[state.front]?.id === current.id) setLastVideo(null)
  }, [current, state.slots, state.front])
  useEffect(() => {
    prevKind.current = current.kind
  }, [current.id, current.kind])
  const lingering = videoLayerLingers(lastVideo, current, state)
  const videoSlide = current.kind === 'video' ? current : lingering ? lastVideo : null

  // The incoming photo is loaded: fade it in. The old photo stays fully visible underneath until the new one is opaque: no dip to black.
  const incoming = current.kind === 'video' ? null : incomingSlot(state, current)
  const front = state.front
  useEffect(() => {
    if (incoming === null) return
    let finished = false
    dispatch({ type: 'swapStart' })
    const done = () => {
      finished = true
      opacity[front].setValue(0)
      dispatch({ type: 'swapDone' })
    }
    if (fadeMs <= 0) {
      opacity[incoming].setValue(1)
      done()
      return
    }
    Animated.timing(opacity[incoming], { toValue: 1, duration: fadeMs, useNativeDriver: true }).start((r) => {
      if (r.finished) done()
    })
    return () => {
      if (finished) return
      // Interrupted (the photo changed again, or Reduce Motion flipped): drop the half-faded layer and unlock the layers.
      opacity[incoming].stopAnimation()
      opacity[incoming].setValue(0)
      dispatch({ type: 'swapCancel' })
    }
  }, [incoming, front, fadeMs, opacity])

  const layer = (i: 0 | 1) => {
    const slide = state.slots[i]
    if (!slide) return null
    return (
      <Animated.View
        key={i}
        style={[StyleSheet.absoluteFill, { opacity: opacity[i], zIndex: i === front ? 1 : 2 }]}
        pointerEvents="none"
      >
        <Image
          source={{ uri: slide.uri }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          cachePolicy="none"
          recyclingKey={slide.id}
          enforceEarlyResizing
          transition={0}
          onLoad={(e) => dispatch({ type: 'loaded', slot: i, uri: e.source?.url ?? slide.uri })}
          onError={() => onFailed(slide.id)}
          accessible={false}
        />
      </Animated.View>
    )
  }

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {layer(0)}
      {layer(1)}
      {videoSlide && (
        <VideoLayer
          key={videoSlide.id}
          slide={videoSlide}
          muted={muted}
          play={playVideos}
          // A lone video loops: there is no next slide to move to.
          loop={next === null}
          instant={mount.current.id === videoSlide.id && mount.current.instant}
          fadeMs={fadeMs}
          // The slide is a photo now: pause the video at once. It fades out once that photo has loaded.
          leaving={current.kind !== 'video'}
          fadeOut={current.kind !== 'video' && incoming !== null}
          onEnded={onVideoEnded}
          onFailed={onFailed}
          onGone={() => setLastVideo(null)}
        />
      )}
    </View>
  )
}
