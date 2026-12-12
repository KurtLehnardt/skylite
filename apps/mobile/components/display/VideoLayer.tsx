import { useEffect, useRef, useState } from 'react'
import { Animated, StyleSheet } from 'react-native'
import { VideoView, useVideoPlayer } from 'expo-video'
import { useAppTheme } from '../../theme'
import { useAppActive } from '../../hooks/useAppActive'
import { videoShouldPlay } from '../../lib/screensaver/video-playback'
import type { Slide } from '../../lib/screensaver/slideshow'

interface VideoLayerProps {
  slide: Slide
  /** Sound off (the default for the screensaver; the toggle turns it on). */
  muted: boolean
  /** Videos play (false with Reduce Motion: the first frame stays on screen). */
  play: boolean
  /** Play again from the start when it ends (a lone video: there is no next slide). */
  loop: boolean
  /** The first video after another video starts fully opaque on black: a fade would show the old photo. */
  instant: boolean
  /** Crossfade length; 0 shows it in one frame. */
  fadeMs: number
  /** The slideshow has moved on to a photo: pause this video at once (it only stays on screen until the photo can fade in). */
  leaving: boolean
  /** That photo has loaded and is fading in: fade this video out, then release it. */
  fadeOut: boolean
  onEnded: (id: string) => void
  onFailed: (id: string) => void
  /** The fade-out finished: the parent may remove this layer (and so release the player). */
  onGone: () => void
}

/**
 * ONE video, drawn over the image layers. It lives only while its slide is
 * current (and while it fades out): the parent keys it by slide id, so a new
 * video gets a new player and the old player is released on unmount
 * (useVideoPlayer releases it). Never more than one player exists, and none
 * for the next slide: the next video's file is opened when it becomes current.
 *
 * The container is black and fades in as a whole once the player reports it
 * is ready, so a video letterboxed on black crossfades over the previous photo
 * and the first frame shows (a still, with Reduce Motion) before it plays.
 * Playing starts from 0 each time because every video has a fresh player.
 * Playback is paused when the app leaves the foreground; the scheduler pauses
 * its timer at the same moment (hooks/useSlideshow).
 */
export function VideoLayer({ slide, muted, play, loop, instant, fadeMs, leaving, fadeOut, onEnded, onFailed, onGone }: VideoLayerProps) {
  const { colors } = useAppTheme()
  const appActive = useAppActive()
  const [ready, setReady] = useState(false)
  const opacity = useRef(new Animated.Value(instant ? 1 : 0)).current
  const id = slide.id

  const player = useVideoPlayer({ uri: slide.uri }, (p) => {
    p.muted = true
    p.loop = false
    // A short buffer is plenty for a local file, and keeps memory low on a 2 GB iPad.
    p.bufferOptions = { preferredForwardBufferDuration: 4 }
    // Nothing may leave the iPad (privacy policy): no AirPlay or other external playback.
    p.allowsExternalPlayback = false
    // Muted playback must never pause the family's music (see the effect below for sound on).
    p.audioMixingMode = 'mixWithOthers'
  })

  useEffect(() => {
    player.muted = muted
    // Sound on lowers other apps' audio instead of playing over it; muted leaves it alone.
    player.audioMixingMode = muted ? 'mixWithOthers' : 'duckOthers'
  }, [player, muted])
  useEffect(() => {
    player.loop = loop
  }, [player, loop])

  useEffect(() => {
    const onStatus = ({ status }: { status: string }) => {
      if (status === 'readyToPlay') setReady(true)
      else if (status === 'error') onFailed(id)
    }
    if (player.status === 'readyToPlay') setReady(true)
    else if (player.status === 'error') onFailed(id)
    const status = player.addListener('statusChange', onStatus)
    const end = player.addListener('playToEnd', () => onEnded(id))
    return () => {
      status.remove()
      end.remove()
    }
    // The ids and callbacks are stable for this player's life; the parent keys the layer by slide id.
  }, [player, id])

  useEffect(() => {
    if (videoShouldPlay({ allowed: play, appActive, ready, leaving })) player.play()
    else player.pause()
  }, [player, play, appActive, ready, leaving])

  // Fade in once the first frame can be shown.
  useEffect(() => {
    if (!ready || instant) return
    if (fadeMs <= 0) {
      opacity.setValue(1)
      return
    }
    const anim = Animated.timing(opacity, { toValue: 1, duration: fadeMs, useNativeDriver: true })
    anim.start()
    return () => anim.stop()
  }, [ready, instant, fadeMs, opacity])

  // Fade out when the photo taking over has loaded; then the parent releases the player.
  useEffect(() => {
    if (!fadeOut) return
    if (fadeMs <= 0) {
      onGone()
      return
    }
    const anim = Animated.timing(opacity, { toValue: 0, duration: fadeMs, useNativeDriver: true })
    anim.start((r) => {
      if (r.finished) onGone()
    })
    return () => anim.stop()
  }, [fadeOut, fadeMs, opacity])

  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, styles.layer, { opacity, backgroundColor: colors.black }]}
      pointerEvents="none"
      accessible={false}
    >
      <VideoView
        player={player}
        style={StyleSheet.absoluteFill}
        contentFit="contain"
        nativeControls={false}
        allowsPictureInPicture={false}
        accessible={false}
      />
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  layer: { zIndex: 3 },
})
