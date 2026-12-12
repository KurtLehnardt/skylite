import React, { useMemo } from 'react'
import { StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native'
import { useAlbumsQuery } from '../../hooks/queries/usePhotosQuery'
import { photoCountLabel } from '../../lib/photo-albums'
import { INTERVAL_SECONDS_OPTIONS, type AlbumMode, type ScreensaverSettings } from '../../lib/screensaver/settings'
import { useAppTheme, type Palette } from '../../theme'

interface Props {
  settings: ScreensaverSettings
  /** Saves a patch (the screen's admin-checked change). */
  change: (patch: Partial<ScreensaverSettings>) => void
  disabled?: boolean
}

const MODE_LABELS: Record<AlbumMode, string> = { marked: 'Albums marked for the screensaver', chosen: 'Choose albums' }
const MODES: AlbumMode[] = ['marked', 'chosen']

/**
 * The photo slideshow options of the screensaver settings (#178): which
 * albums, how long each photo stays, shuffle and captions. Rendered by
 * app/settings/screensaver.tsx when the source is Photos. "Use for
 * screensaver" is the switch on each album (albums.is_screensaver).
 */
export function PhotoSourceSettings({ settings, change, disabled = false }: Props) {
  const { colors, accent } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const { albums } = useAlbumsQuery()

  const chip = (label: string, selected: boolean, onPress: () => void, key: string, role: 'radio' | 'checkbox' = 'radio') => (
    <TouchableOpacity
      key={key}
      style={[styles.chip, selected && { backgroundColor: accent }]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityState={{ selected, checked: selected, disabled }}
    >
      <Text style={[styles.chipText, selected && { color: colors.textOnAccent }]}>{label}</Text>
    </TouchableOpacity>
  )

  const toggleAlbum = (id: string) => {
    const has = settings.albumIds.includes(id)
    change({ albumIds: has ? settings.albumIds.filter((x) => x !== id) : [...settings.albumIds, id] })
  }

  const markedCount = albums.filter((a) => a.is_screensaver).length
  const chosenCount = albums.filter((a) => settings.albumIds.includes(a.id)).length
  const empty = settings.albumMode === 'marked' ? markedCount === 0 : chosenCount === 0

  return (
    <View>
      <Text style={[styles.title, styles.spaced]}>Photos from</Text>
      <View style={styles.chipRow} accessibilityRole="radiogroup">
        {MODES.map((m) => chip(MODE_LABELS[m], settings.albumMode === m, () => change({ albumMode: m }), m))}
      </View>
      {settings.albumMode === 'chosen' &&
        (albums.length === 0 ? (
          <Text style={styles.hint}>There are no albums yet. Create one in Photos.</Text>
        ) : (
          <View style={[styles.chipRow, styles.gap]}>
            {albums.map((a) =>
              chip(`${a.title} (${photoCountLabel(a.mediaCount)})`, settings.albumIds.includes(a.id), () => toggleAlbum(a.id), a.id, 'checkbox')
            )}
          </View>
        ))}
      {settings.albumMode === 'marked' && (
        <Text style={styles.hint}>
          {markedCount === 0
            ? 'No album is marked yet. Turn on Use for screensaver on an album in Photos.'
            : `${markedCount} ${markedCount === 1 ? 'album is' : 'albums are'} marked in Photos.`}
        </Text>
      )}
      {empty && <Text style={styles.hint}>With no photos or videos to show, the screensaver shows the clock alone.</Text>}

      <Text style={[styles.title, styles.spaced]}>Show each photo for</Text>
      <View style={styles.chipRow} accessibilityRole="radiogroup">
        {INTERVAL_SECONDS_OPTIONS.map((s) => chip(`${s} sec`, settings.intervalSeconds === s, () => change({ intervalSeconds: s }), `i${s}`))}
      </View>
      <Text style={styles.hint}>
        Videos in the albums play muted, and stay until they end or this time has passed, whichever is longer. Tap the speaker button to hear one.
        With Reduce Motion on, photos stay twice as long and change without a fade, and videos show their first frame without playing.
      </Text>

      <View style={[styles.row, styles.spaced]}>
        <Text style={styles.label}>Shuffle</Text>
        <Switch value={settings.shuffle} onValueChange={(shuffle) => change({ shuffle })} disabled={disabled} accessibilityLabel="Shuffle photos" />
      </View>
      <View style={styles.row}>
        <Text style={styles.label}>Show captions</Text>
        <Switch
          value={settings.showCaption}
          onValueChange={(showCaption) => change({ showCaption })}
          disabled={disabled}
          accessibilityLabel="Show captions"
        />
      </View>
    </View>
  )
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    title: { fontSize: 15, fontWeight: '700', color: colors.textPrimary, marginBottom: 12 },
    spaced: { marginTop: 20 },
    gap: { marginTop: 12 },
    label: { fontSize: 16, fontWeight: '500', color: colors.textPrimary },
    row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, gap: 12 },
    hint: { fontSize: 13, color: colors.textSecondary, marginTop: 6 },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: {
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderRadius: 20,
      backgroundColor: colors.surfaceSecondary,
      minHeight: 44,
      justifyContent: 'center',
    },
    chipText: { fontSize: 14, fontWeight: '600', color: colors.textSecondary },
  })
