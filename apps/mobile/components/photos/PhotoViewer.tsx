import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { usePresented } from '../../hooks/usePresented'
import { getRepos } from '../../lib/db/client'
import type { MediaRecord } from '../../lib/db/rows'
import type { AlbumSummary } from '../../lib/db/repos/types'
import { MAX_CAPTION_CHARS } from '../../lib/media'
import { clampIndex, indexAfterRemoval, photoAccessibilityLabel, photoDeleteMessage, validateCaption } from '../../lib/photo-albums'
import { MIN_TAP_TARGET, useAppTheme, type Palette } from '../../theme'
import { AlbumChooserList } from './AlbumChooser'
import { PhotoThumb } from './PhotoThumb'
import { VideoPage } from './VideoPage'

interface PhotoViewerProps {
  visible: boolean
  items: readonly MediaRecord[]
  startIndex: number
  albums: readonly AlbumSummary[]
  onClose: () => void
}

const dateLabel = (m: MediaRecord) => {
  const iso = m.taken_at ?? m.created_at
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
}

/**
 * Full-screen viewer: swipe between photos, edit the caption, move to an
 * album, delete. One Modal only (iOS shows one at a time), so moving shows
 * the album list inside it rather than opening a sheet.
 */
export function PhotoViewer({ visible, items, startIndex, albums, onClose }: PhotoViewerProps) {
  const modalVisible = usePresented(visible)
  const { colors } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const { width, height } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const listRef = useRef<FlatList<MediaRecord>>(null)
  const [index, setIndex] = useState(startIndex)
  const [moving, setMoving] = useState(false)
  const [draft, setDraft] = useState('')
  const [captionError, setCaptionError] = useState<string | null>(null)

  const current = items[clampIndex(index, items.length)]

  useEffect(() => {
    if (visible) {
      setIndex(clampIndex(startIndex, items.length))
      setMoving(false)
    }
    // Only when it opens; later changes to the list are handled below.
  }, [visible, startIndex])

  // The caption box follows the photo on screen.
  useEffect(() => {
    setDraft(current?.caption ?? '')
    setCaptionError(null)
  }, [current?.id, current?.caption])

  // The list shrank under us (a delete or a move): stay in range, close when empty.
  useEffect(() => {
    if (!visible) return
    if (items.length === 0) {
      onClose()
      return
    }
    if (index > items.length - 1) {
      const next = clampIndex(index, items.length)
      setIndex(next)
      listRef.current?.scrollToOffset({ offset: next * width, animated: false })
    }
  }, [visible, items.length, index, width, onClose])

  // The caption being typed is saved before the page changes or the viewer closes,
  // so a swipe never throws it away. The box allows at most MAX_CAPTION_CHARS, so it is always valid.
  const draftRef = useRef(draft)
  draftRef.current = draft
  const currentRef = useRef(current)
  currentRef.current = current
  const flushCaption = useCallback(async () => {
    const item = currentRef.current
    if (!item) return
    const check = validateCaption(draftRef.current)
    if (!check.ok || check.caption === (item.caption ?? null)) return
    try {
      await (await getRepos()).media.update(item.id, { caption: check.caption })
    } catch {
      // The caption box shows the error next time it is saved on its own.
    }
  }, [])

  const onScrollEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      void flushCaption()
      setIndex(clampIndex(Math.round(e.nativeEvent.contentOffset.x / Math.max(1, width)), items.length))
    },
    [width, items.length, flushCaption]
  )

  const saveCaption = async () => {
    if (!current) return
    const check = validateCaption(draft)
    if (!check.ok) {
      setCaptionError(check.error)
      return
    }
    if (check.caption === (current.caption ?? null)) {
      setCaptionError(null)
      return
    }
    try {
      await (await getRepos()).media.update(current.id, { caption: check.caption })
      setCaptionError(null)
    } catch (err) {
      setCaptionError(err instanceof Error ? err.message : 'Could not save the caption.')
    }
  }

  const confirmDelete = () => {
    if (!current) return
    const { title, message } = photoDeleteMessage(1, current.type === 'video' ? 'video' : 'photo')
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          const at = index
          void (async () => {
            try {
              await (await getRepos()).media.remove(current.id)
              setIndex(indexAfterRemoval(at, items.length))
            } catch (err) {
              Alert.alert('Could not delete', err instanceof Error ? err.message : 'Please try again.')
            }
          })()
        },
      },
    ])
  }

  const moveTo = async (albumId: string | null) => {
    if (!current) return
    try {
      await (await getRepos()).media.moveToAlbum([current.id], albumId)
      setMoving(false)
    } catch (err) {
      Alert.alert('Could not move', err instanceof Error ? err.message : 'Please try again.')
    }
  }

  return (
    <Modal visible={modalVisible} animationType="fade" presentationStyle="fullScreen" onRequestClose={() => (moving ? setMoving(false) : onClose())}>
      <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <FlatList
          // A new width (rotation) needs a new list: pages are one window wide.
          key={width}
          ref={listRef}
          data={items as MediaRecord[]}
          keyExtractor={(m) => m.id}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          initialScrollIndex={clampIndex(index, items.length)}
          getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
          onMomentumScrollEnd={onScrollEnd}
          windowSize={3}
          initialNumToRender={1}
          maxToRenderPerBatch={2}
          removeClippedSubviews
          renderItem={({ item, index: page }) => (
            <View style={{ width, height }} accessible={false}>
              {item.type === 'video' ? (
                <VideoPage
                  fileName={item.file_name}
                  durationSeconds={item.duration_seconds}
                  active={page === clampIndex(index, items.length)}
                  // Keep the system's controls clear of the top bar and the caption bar.
                  insetTop={insets.top + 64}
                  insetBottom={insets.bottom + 180}
                  label={photoAccessibilityLabel(item, page, items.length)}
                />
              ) : (
                <PhotoThumb
                  fileName={item.file_name}
                  fit="contain"
                  style={styles.page}
                  label={photoAccessibilityLabel(item, page, items.length)}
                />
              )}
            </View>
          )}
        />

        <View style={[styles.topBar, { paddingTop: insets.top + 8 }]} pointerEvents="box-none">
          <TouchableOpacity style={styles.iconButton} onPress={() => {
              void flushCaption()
              onClose()
            }}
            accessibilityRole="button"
            accessibilityLabel="Close viewer">
            <Ionicons name="close" size={26} color={colors.white} />
          </TouchableOpacity>
          <View style={styles.counter} accessibilityLiveRegion="polite">
            <Text style={styles.counterText}>
              {items.length > 0 ? `${clampIndex(index, items.length) + 1} of ${items.length}` : ''}
            </Text>
            {current ? <Text style={styles.dateText}>{dateLabel(current)}</Text> : null}
          </View>
          <View style={styles.iconButton} />
        </View>

        {current && !moving ? (
          <View style={[styles.bottomBar, { paddingBottom: insets.bottom + 12 }]}>
            <TextInput
              style={styles.caption}
              value={draft}
              onChangeText={(t) => {
                setDraft(t)
                setCaptionError(null)
              }}
              onEndEditing={saveCaption}
              placeholder="Add a caption"
              placeholderTextColor={colors.placeholderOnDark}
              multiline
              maxLength={MAX_CAPTION_CHARS}
              returnKeyType="done"
              blurOnSubmit
              accessibilityLabel="Caption"
              accessibilityHint={`Up to ${MAX_CAPTION_CHARS} characters`}
            />
            {captionError ? (
              <Text style={styles.error} accessibilityRole="alert">
                {captionError}
              </Text>
            ) : null}
            <View style={styles.actions}>
              <TouchableOpacity style={styles.action} onPress={() => setMoving(true)} accessibilityRole="button" accessibilityLabel="Move to album">
                <Ionicons name="albums-outline" size={22} color={colors.white} />
                <Text style={styles.actionText}>Move</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.action} onPress={confirmDelete} accessibilityRole="button" accessibilityLabel={current.type === 'video' ? 'Delete video' : 'Delete photo'}>
                <Ionicons name="trash-outline" size={22} color={colors.white} />
                <Text style={styles.actionText}>Delete</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        {moving && current ? (
          <View style={[styles.movePanel, { top: insets.top + 60, paddingBottom: insets.bottom }]} accessibilityViewIsModal>
            <View style={styles.moveHeader}>
              <Text style={styles.moveTitle} accessibilityRole="header">
                Move to album
              </Text>
              <TouchableOpacity style={styles.iconButton} onPress={() => setMoving(false)} accessibilityRole="button" accessibilityLabel="Cancel move">
                <Ionicons name="close" size={24} color={colors.white} />
              </TouchableOpacity>
            </View>
            <AlbumChooserList albums={albums} currentAlbumId={current.album_id} onChoose={moveTo} onDark />
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </Modal>
  )
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.black },
    page: { width: '100%', height: '100%' },
    topBar: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 12,
      paddingBottom: 8,
      backgroundColor: colors.overlayDark,
    },
    iconButton: { width: MIN_TAP_TARGET, height: MIN_TAP_TARGET, alignItems: 'center', justifyContent: 'center' },
    counter: { flex: 1, alignItems: 'center' },
    counterText: { color: colors.white, fontSize: 16, fontWeight: '600' },
    dateText: { color: colors.white, fontSize: 12, marginTop: 2 },
    bottomBar: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      paddingHorizontal: 16,
      paddingTop: 10,
      backgroundColor: colors.overlayDark,
    },
    caption: {
      minHeight: MIN_TAP_TARGET,
      maxHeight: 120,
      color: colors.white,
      fontSize: 16,
      paddingVertical: 8,
    },
    error: { color: colors.white, fontSize: 13, marginBottom: 4 },
    actions: { flexDirection: 'row', justifyContent: 'center', gap: 32, marginTop: 4 },
    action: { minHeight: MIN_TAP_TARGET, minWidth: MIN_TAP_TARGET, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 },
    actionText: { color: colors.white, fontSize: 16, fontWeight: '600' },
    movePanel: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: colors.black },
    moveHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 20, paddingRight: 8 },
    moveTitle: { color: colors.white, fontSize: 18, fontWeight: '700' },
  })
