import React, { useMemo, useState } from 'react'
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native'
import { Image } from 'expo-image'
import { Ionicons } from '@expo/vector-icons'
import { mediaFileUri } from '../../lib/media-files'
import { PHOTO_MISSING_LABEL } from '../../lib/photo-albums'
import { formatDuration, spokenDuration } from '../../lib/video'
import { useAppTheme } from '../../theme'

interface PhotoThumbProps {
  fileName: string
  /** Edge in points when the parent does not size it (the grid passes a style instead). */
  size?: number
  style?: StyleProp<ViewStyle>
  /** 'cover' fills the square; 'contain' shows the whole photo (the viewer). */
  fit?: 'cover' | 'contain'
  /**
   * A grid cell or cover: keep the decoded thumbnail in the memory cache so
   * scrolling back is instant. Otherwise (the viewer) nothing is cached.
   */
  thumbnail?: boolean
  label?: string
  /**
   * A video (#179): a still tile with a play mark and its length instead of an
   * image (expo-image cannot decode a video, and no poster is made: opening a
   * player per grid cell would cost far more memory than a 2 GB iPad can spare).
   */
  video?: boolean
  durationSeconds?: number | null
}

/**
 * One photo from <documents>/photos, resolved at render time. A file that is
 * missing (a row restored from a backup made on another device) or that fails
 * to load shows a quiet placeholder, never an error.
 *
 * expo-image, not React Native's Image, because it caches in memory and
 * recycles views in long lists. Every photo is decoded at the
 * size of its view (enforceEarlyResizing), never at full size first: a
 * 4096 x 3072 photo is about 50 MB decoded, a grid cell a few hundred KB, the
 * viewer one screen. Local files are never copied into expo-image's disk
 * cache (they are already on disk), and the viewer keeps nothing in the memory
 * cache either. That is what keeps a grid
 * of 2,000 photos smooth on a 2 GB iPad. expo-image has no size cap setting for
 * its memory cache; iOS empties it on a memory warning.
 */
function PhotoThumbComponent({ fileName, size, style, fit = 'cover', thumbnail = false, label, video = false, durationSeconds = null }: PhotoThumbProps) {
  const { colors } = useAppTheme()
  const [failed, setFailed] = useState(false)
  const uri = useMemo(() => mediaFileUri(fileName), [fileName])
  const box: StyleProp<ViewStyle> = [size ? { width: size, height: size } : styles.fill, style]

  if (!uri || failed) {
    return (
      <View
        style={[box, styles.placeholder, { backgroundColor: colors.surfaceSecondary }]}
        accessible
        accessibilityLabel={video ? 'Video not on this iPad' : PHOTO_MISSING_LABEL}
        accessibilityRole="image"
      >
        <Ionicons name={video ? 'videocam-outline' : 'image-outline'} size={size && size < 80 ? 20 : 32} color={colors.textTertiary} />
      </View>
    )
  }
  if (video) {
    const length = formatDuration(durationSeconds)
    return (
      <View
        style={[box, styles.placeholder, { backgroundColor: colors.surfaceSecondary }]}
        accessible
        accessibilityRole="image"
        accessibilityLabel={label ?? `Video${length ? `, ${spokenDuration(durationSeconds)}` : ''}`}
      >
        <Ionicons name="play-circle" size={size && size < 80 ? 28 : 48} color={colors.textSecondary} />
        {length ? (
          <View style={[styles.badge, { backgroundColor: colors.overlayDark }]}>
            <Text style={[styles.badgeText, { color: colors.white }]}>{length}</Text>
          </View>
        ) : null}
      </View>
    )
  }
  return (
    <Image
      source={{ uri }}
      style={box as never}
      contentFit={fit}
      cachePolicy={thumbnail ? 'memory' : 'none'}
      recyclingKey={fileName}
      enforceEarlyResizing
      transition={0}
      onError={() => setFailed(true)}
      accessible
      accessibilityRole="image"
      accessibilityLabel={label ?? 'Photo'}
    />
  )
}

export const PhotoThumb = React.memo(PhotoThumbComponent)

const styles = StyleSheet.create({
  fill: { width: '100%', height: '100%' },
  placeholder: { alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', right: 4, bottom: 4, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1 },
  badgeText: { fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
})
