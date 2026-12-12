import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Alert, FlatList, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useHousehold } from '../../contexts/HouseholdContext'
import { useLayoutWidth } from '../../hooks/useLayoutWidth'
import { usePhotoImport } from '../../hooks/usePhotoImport'
import { ALL_PHOTOS, useAlbumsQuery, useMediaQuery } from '../../hooks/queries/usePhotosQuery'
import { getRepos } from '../../lib/db/client'
import type { MediaRecord } from '../../lib/db/rows'
import { requireAdminAccess } from '../../lib/pin-guard'
import {
  GRID_BATCH_ROWS,
  GRID_GAP,
  GRID_INITIAL_ROWS,
  gridRowLayout,
  photoAccessibilityLabel,
  photoCountLabel,
  photoDeleteMessage,
  photoGridLayout,
  planAlbumDelete,
} from '../../lib/photo-albums'
import { MIN_TAP_TARGET, useAppTheme, type Palette } from '../../theme'
import { AlbumChooserSheet } from './AlbumChooser'
import { AlbumNameModal } from './AlbumNameModal'
import { ImportProgressBar } from './ImportProgressBar'
import { PhotoThumb } from './PhotoThumb'
import { PhotoViewer } from './PhotoViewer'
import { PhotosNotes } from './PhotosNotes'

interface AlbumPhotosPaneProps {
  /** ALL_PHOTOS or an album id. */
  albumId: string
  /** The album no longer exists (deleted here): the caller shows something else. */
  onGone: () => void
  /** Show the album name above the grid (the pushed screen has it in the header). */
  showTitle?: boolean
}

interface CellProps {
  item: MediaRecord
  size: number
  index: number
  total: number
  selecting: boolean
  selected: boolean
  onPress: (index: number) => void
  onLongPress: (index: number) => void
}

const Cell = React.memo(function Cell({ item, size, index, total, selecting, selected, onPress, onLongPress }: CellProps) {
  const { colors, accent } = useAppTheme()
  return (
    <TouchableOpacity
      activeOpacity={0.8}
      onPress={() => onPress(index)}
      onLongPress={() => onLongPress(index)}
      style={{ width: size, height: size, margin: GRID_GAP / 2 }}
      accessibilityRole="imagebutton"
      accessibilityLabel={photoAccessibilityLabel(item, index, total)}
      accessibilityHint={selecting ? 'Selects or deselects the item' : item.type === 'video' ? 'Opens the video full screen' : 'Opens the photo full screen'}
      accessibilityState={{ selected: selecting ? selected : undefined }}
    >
      <PhotoThumb
        fileName={item.file_name}
        thumbnail
        video={item.type === 'video'}
        durationSeconds={item.duration_seconds}
        style={{ width: size, height: size, borderRadius: 4 }}
      />
      {selecting ? (
        <View
          style={[
            cellStyles.check,
            { backgroundColor: selected ? accent : colors.overlayDark, borderColor: colors.white },
          ]}
        >
          {selected ? <Ionicons name="checkmark" size={16} color={colors.textOnAccent} /> : null}
        </View>
      ) : null}
    </TouchableOpacity>
  )
})

const cellStyles = StyleSheet.create({
  check: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
})

/**
 * The photos of one album (or All photos) as a lazy, virtualised grid, with
 * add, select (move, delete), the full-screen viewer, and album management.
 * Delete confirmations follow the #175 copy: removed from this iPad, not
 * recoverable from a backup.
 */
export function AlbumPhotosPane({ albumId, onGone, showTitle = true }: AlbumPhotosPaneProps) {
  const { colors, accent } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const { household } = useHousehold()
  const { albums, loading: albumsLoading } = useAlbumsQuery()
  const { media, loading } = useMediaQuery(albumId)
  const importer = usePhotoImport(household?.id)
  const [width, onLayout] = useLayoutWidth()
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [viewerIndex, setViewerIndex] = useState<number | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [choosing, setChoosing] = useState(false)

  const isAll = albumId === ALL_PHOTOS
  const album = isAll ? null : albums.find((a) => a.id === albumId) ?? null
  const { columns, size } = useMemo(() => photoGridLayout(width), [width])
  const rowHeight = size + GRID_GAP
  const listState = useMemo(() => ({ selecting, selected }), [selecting, selected])

  // Leave select mode when the album changes.
  useEffect(() => {
    setSelecting(false)
    setSelected(new Set())
    setViewerIndex(null)
  }, [albumId])

  // The album was deleted (here or elsewhere). Only an album that was in the
  // list before can be gone: right after creating one the list may not have it yet.
  const seenAlbum = useRef<string | null>(null)
  useEffect(() => {
    if (isAll) return
    if (album) {
      seenAlbum.current = albumId
      return
    }
    if (!albumsLoading && seenAlbum.current === albumId) onGone()
  }, [isAll, albumId, albumsLoading, album, onGone])

  // Photos that disappear drop out of the selection.
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev
      const ids = new Set(media.map((m) => m.id))
      const next = new Set([...prev].filter((id) => ids.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [media])

  const onPress = useCallback(
    (index: number) => {
      if (selecting) {
        const id = media[index]?.id
        if (!id) return
        setSelected((prev) => {
          const next = new Set(prev)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return next
        })
      } else {
        setViewerIndex(index)
      }
    },
    [selecting, media]
  )
  const onLongPress = useCallback(
    (index: number) => {
      const id = media[index]?.id
      if (!id) return
      setSelecting(true)
      setSelected((prev) => new Set(prev).add(id))
    },
    [media]
  )

  const stopSelecting = () => {
    setSelecting(false)
    setSelected(new Set())
  }

  const deleteSelected = () => {
    const ids = [...selected]
    if (ids.length === 0) return
    const { title, message } = photoDeleteMessage(ids.length)
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await (await getRepos()).media.removeMany(ids)
              stopSelecting()
            } catch (err) {
              Alert.alert('Could not delete', err instanceof Error ? err.message : 'Please try again.')
            }
          })()
        },
      },
    ])
  }

  const moveSelected = async (target: string | null) => {
    setChoosing(false)
    try {
      await (await getRepos()).media.moveToAlbum([...selected], target)
      stopSelecting()
    } catch (err) {
      Alert.alert('Could not move', err instanceof Error ? err.message : 'Please try again.')
    }
  }

  const renameAlbum = async (title: string) => {
    if (!album) return
    await (await getRepos()).albums.update(album.id, { title })
    setRenaming(false)
  }

  const deleteAlbum = async () => {
    if (!album) return
    // The PIN comes first: its prompt is a modal and must not meet an alert.
    if (!(await requireAdminAccess('Delete album'))) return
    const plan = planAlbumDelete(album.title, album.mediaCount)
    const run = async (deleteMedia: boolean) => {
      try {
        await (await getRepos()).albums.remove(album.id, { deleteMedia })
      } catch (err) {
        Alert.alert('Could not delete the album', err instanceof Error ? err.message : 'Please try again.')
      }
    }
    Alert.alert(
      plan.title,
      plan.message,
      plan.choices.map((c) => ({
        text: c.label,
        style: c.key === 'cancel' ? ('cancel' as const) : c.destructive ? ('destructive' as const) : ('default' as const),
        onPress: c.key === 'cancel' ? undefined : () => void run(c.key === 'delete'),
      }))
    )
  }

  const albumMenu = () => {
    if (!album) return
    Alert.alert(album.title, undefined, [
      { text: 'Rename', onPress: () => setRenaming(true) },
      {
        text: album.is_screensaver ? 'Stop using for screensaver' : 'Use for screensaver',
        onPress: () => {
          void (async () => {
            try {
              await (await getRepos()).albums.update(album.id, { is_screensaver: !album.is_screensaver })
            } catch (err) {
              Alert.alert('Could not save', err instanceof Error ? err.message : 'Please try again.')
            }
          })()
        },
      },
      { text: 'Delete album', style: 'destructive', onPress: () => void deleteAlbum() },
      { text: 'Cancel', style: 'cancel' },
    ])
  }

  const title = isAll ? 'All photos' : album?.title ?? 'Album'
  const empty = !loading && media.length === 0

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        {showTitle ? (
          <View style={styles.titleBlock}>
            <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
              {title}
            </Text>
            <Text style={styles.subtitle}>
              {photoCountLabel(media.length)}
              {album?.is_screensaver ? ' - used for the screensaver' : ''}
            </Text>
          </View>
        ) : (
          <View style={styles.titleBlock}>
            <Text style={styles.subtitle}>
              {photoCountLabel(media.length)}
              {album?.is_screensaver ? ' - used for the screensaver' : ''}
            </Text>
          </View>
        )}
        {selecting ? (
          <TouchableOpacity style={styles.headerButton} onPress={stopSelecting} accessibilityRole="button" accessibilityLabel="Done selecting">
            <Text style={[styles.headerButtonText, { color: accent }]}>Done</Text>
          </TouchableOpacity>
        ) : (
          <>
            {media.length > 0 ? (
              <TouchableOpacity style={styles.headerButton} onPress={() => setSelecting(true)} accessibilityRole="button" accessibilityLabel="Select photos">
                <Text style={[styles.headerButtonText, { color: accent }]}>Select</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              style={[styles.addButton, { backgroundColor: accent }, importer.busy && styles.disabled]}
              onPress={() => void importer.start(isAll ? null : albumId)}
              disabled={importer.busy}
              accessibilityRole="button"
              accessibilityLabel={isAll ? 'Add photos' : `Add photos to ${title}`}
              accessibilityState={{ disabled: importer.busy, busy: importer.busy }}
            >
              <Ionicons name="add" size={20} color={colors.textOnAccent} />
              <Text style={[styles.addText, { color: colors.textOnAccent }]}>Add photos</Text>
            </TouchableOpacity>
            {album ? (
              <TouchableOpacity style={styles.iconButton} onPress={albumMenu} accessibilityRole="button" accessibilityLabel={`Album options for ${album.title}`}>
                <Ionicons name="ellipsis-horizontal-circle-outline" size={26} color={accent} />
              </TouchableOpacity>
            ) : null}
          </>
        )}
      </View>

      {importer.progress ? <ImportProgressBar progress={importer.progress} onCancel={importer.cancel} /> : null}

      <View style={styles.gridBox} onLayout={onLayout}>
        {loading ? (
          <ActivityIndicator style={styles.loading} color={accent} accessibilityLabel="Loading photos" />
        ) : empty ? (
          <View style={styles.empty}>
            <Ionicons name="images-outline" size={48} color={colors.textTertiary} />
            <Text style={styles.emptyTitle}>{isAll ? 'No photos yet' : 'This album is empty'}</Text>
            <Text style={styles.emptyText}>Tap Add photos to copy pictures and short videos from your photo library onto this iPad.</Text>
            <PhotosNotes />
          </View>
        ) : (
          <FlatList
            // numColumns cannot change on the fly.
            key={columns}
            data={media}
            numColumns={columns}
            keyExtractor={(m) => m.id}
            extraData={listState}
            renderItem={({ item, index }) => (
              <Cell
                item={item}
                index={index}
                total={media.length}
                size={size}
                selecting={selecting}
                selected={selected.has(item.id)}
                onPress={onPress}
                onLongPress={onLongPress}
              />
            )}
            // With numColumns the list asks for ROW layouts (lib/photo-albums gridRowLayout).
            getItemLayout={(_, row) => gridRowLayout(rowHeight, row)}
            initialNumToRender={GRID_INITIAL_ROWS}
            maxToRenderPerBatch={GRID_BATCH_ROWS}
            updateCellsBatchingPeriod={40}
            windowSize={7}
            removeClippedSubviews
            contentContainerStyle={styles.gridContent}
            ListFooterComponent={<PhotosNotes />}
          />
        )}
      </View>

      {selecting ? (
        <View style={styles.selectBar}>
          <Text style={styles.selectCount}>{selected.size === 0 ? 'Select photos' : `${selected.size} selected`}</Text>
          <TouchableOpacity
            style={[styles.barButton, selected.size === 0 && styles.disabled]}
            onPress={() => setChoosing(true)}
            disabled={selected.size === 0}
            accessibilityRole="button"
            accessibilityLabel="Move selected photos to an album"
            accessibilityState={{ disabled: selected.size === 0 }}
          >
            <Ionicons name="albums-outline" size={20} color={accent} />
            <Text style={[styles.barText, { color: accent }]}>Move</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.barButton, selected.size === 0 && styles.disabled]}
            onPress={deleteSelected}
            disabled={selected.size === 0}
            accessibilityRole="button"
            accessibilityLabel="Delete selected photos"
            accessibilityState={{ disabled: selected.size === 0 }}
          >
            <Ionicons name="trash-outline" size={20} color={colors.dangerText} />
            <Text style={[styles.barText, { color: colors.dangerText }]}>Delete</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <PhotoViewer
        visible={viewerIndex !== null}
        items={media}
        startIndex={viewerIndex ?? 0}
        albums={albums}
        onClose={() => setViewerIndex(null)}
      />
      <AlbumChooserSheet
        visible={choosing}
        albums={albums}
        currentAlbumId={isAll ? undefined : albumId}
        onChoose={(id) => void moveSelected(id)}
        onClose={() => setChoosing(false)}
      />
      <AlbumNameModal
        visible={renaming}
        album={album ? { id: album.id, title: album.title } : null}
        existingTitles={albums.filter((a) => a.id !== albumId).map((a) => a.title)}
        onSubmit={renameAlbum}
        onClose={() => setRenaming(false)}
      />
    </View>
  )
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.background, paddingHorizontal: 16, paddingTop: 12 },
    header: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' },
    titleBlock: { flex: 1, minWidth: 160 },
    title: { color: colors.textPrimary, fontSize: 24, fontWeight: '700' },
    subtitle: { color: colors.textSecondary, fontSize: 14, marginTop: 2 },
    headerButton: { minHeight: MIN_TAP_TARGET, minWidth: MIN_TAP_TARGET, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 8 },
    headerButtonText: { fontSize: 16, fontWeight: '600' },
    iconButton: { width: MIN_TAP_TARGET, height: MIN_TAP_TARGET, alignItems: 'center', justifyContent: 'center' },
    addButton: {
      minHeight: MIN_TAP_TARGET,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 14,
      borderRadius: 10,
    },
    addText: { fontSize: 16, fontWeight: '600' },
    disabled: { opacity: 0.4 },
    gridBox: { flex: 1 },
    gridContent: { paddingBottom: 24 },
    loading: { marginTop: 40 },
    empty: { alignItems: 'center', paddingTop: 40, paddingHorizontal: 16 },
    emptyTitle: { color: colors.textPrimary, fontSize: 18, fontWeight: '600', marginTop: 12 },
    emptyText: { color: colors.textSecondary, fontSize: 15, textAlign: 'center', marginTop: 6, marginBottom: 16 },
    selectBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingVertical: 6,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
      backgroundColor: colors.surface,
      marginHorizontal: -16,
      paddingHorizontal: 16,
    },
    selectCount: { flex: 1, color: colors.textPrimary, fontSize: 15, fontWeight: '600' },
    barButton: { minHeight: MIN_TAP_TARGET, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12 },
    barText: { fontSize: 16, fontWeight: '600' },
  })
