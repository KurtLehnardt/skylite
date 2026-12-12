import React, { useEffect, useMemo, useState } from 'react'
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { VideoView, useVideoPlayer } from 'expo-video'
import { mediaFileUri } from '../../lib/media-files'
import { formatDuration } from '../../lib/video'
import { MIN_TAP_TARGET, useAppTheme, type Palette } from '../../theme'

interface VideoPageProps {
  fileName: string
  durationSeconds: number | null
  /** This page is the one on screen. Playback stops, and the player is released, when it is not. */
  active: boolean
  label: string
  /** Space the viewer's bars take at the top and bottom; the player stays between them. */
  insetTop: number
  insetBottom: number
}

/**
 * One video page of the photo viewer (#179). It shows a still tile with a
 * Play button; the player exists only after Play is pressed, only for the page
 * on screen, and is released when the page is swiped away, the viewer closes
 * or the video is left (one player at a time on a 2 GB iPad). The sound is on
 * and the system's own controls are shown: this is the family choosing to
 * watch, unlike the muted screensaver.
 */
function VideoPageComponent({ fileName, durationSeconds, active, label, insetTop, insetBottom }: VideoPageProps) {
  const { colors } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const [playing, setPlaying] = useState(false)
  const uri = useMemo(() => mediaFileUri(fileName), [fileName])

  useEffect(() => {
    if (!active) setPlaying(false)
  }, [active])

  if (!uri) {
    return (
      <View style={styles.page} accessible accessibilityRole="image" accessibilityLabel="Video not on this iPad">
        <Ionicons name="videocam-outline" size={48} color={colors.textTertiary} />
      </View>
    )
  }
  if (active && playing) return <PlayingVideo uri={uri} label={label} insetTop={insetTop} insetBottom={insetBottom} onFailed={() => setPlaying(false)} />
  const length = formatDuration(durationSeconds)
  return (
    <View style={styles.page}>
      <TouchableOpacity
        style={styles.play}
        onPress={() => setPlaying(true)}
        accessibilityRole="button"
        accessibilityLabel={`Play video${length ? `, ${length}` : ''}`}
        accessibilityHint={label}
      >
        <Ionicons name="play-circle" size={72} color={colors.white} />
        {length ? <Text style={styles.length}>{length}</Text> : null}
      </TouchableOpacity>
    </View>
  )
}

function PlayingVideo({
  uri,
  label,
  insetTop,
  insetBottom,
  onFailed,
}: {
  uri: string
  label: string
  insetTop: number
  insetBottom: number
  onFailed: () => void
}) {
  const { colors } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const player = useVideoPlayer({ uri }, (p) => {
    p.muted = false
    p.loop = false
    // Nothing may leave the iPad (privacy policy): no AirPlay or other external playback.
    p.allowsExternalPlayback = false
    // The family chose to watch with sound: lower other apps' audio rather than play over it.
    p.audioMixingMode = 'duckOthers'
    p.bufferOptions = { preferredForwardBufferDuration: 4 }
    p.play()
  })
  useEffect(() => {
    const sub = player.addListener('statusChange', ({ status }) => {
      if (status === 'error') onFailed()
    })
    return () => sub.remove()
  }, [player, onFailed])
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.black, paddingTop: insetTop, paddingBottom: insetBottom }]}>
      <VideoView
        player={player}
        style={styles.video}
        contentFit="contain"
        nativeControls
        allowsPictureInPicture={false}
        accessibilityLabel={label}
      />
    </View>
  )
}

export const VideoPage = React.memo(VideoPageComponent)

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    video: { flex: 1 },
    page: { width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center', backgroundColor: colors.black },
    play: { minWidth: MIN_TAP_TARGET, minHeight: MIN_TAP_TARGET, alignItems: 'center', justifyContent: 'center', padding: 24 },
    length: { color: colors.white, fontSize: 16, fontWeight: '600', marginTop: 4, fontVariant: ['tabular-nums'] },
  })
