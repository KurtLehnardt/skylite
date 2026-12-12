import { useEffect, useMemo, useRef, useState } from 'react'
import { AccessibilityInfo, Animated, Modal, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { setStatusBarHidden } from 'expo-status-bar'
import { MIN_TAP_TARGET, useAppTheme, type Palette } from '../../theme'
import { useReduceMotion } from '../../hooks/useReduceMotion'
import { useScreensaverPlaylist } from '../../hooks/useScreensaverPlaylist'
import { useSlideshow } from '../../hooks/useSlideshow'
import { DEFAULT_TIME_FORMAT, type TimeFormatPreference } from '../../lib/dates'
import { formatClock, msToNextMinute } from '../../lib/screensaver/clock'
import { BURN_IN_MARGIN, burnInPosition, burnInStep, placeBox, shouldGlide } from '../../lib/screensaver/burnin'
import {
  CLOCK_SCRIM_OPACITY,
  CLOCK_SCRIM_PADDING,
  CLOCK_SCRIM_RADIUS,
  DATE_OPACITY_ON_PHOTO,
  PHOTO_SCRIM_OPACITY,
} from '../../lib/screensaver/legibility'
import { clockGlideMs, crossfadeMs, effectiveIntervalMs } from '../../lib/screensaver/motion'
import { slideshowResume } from '../../lib/screensaver/resume'
import { SCREENSAVER_MODAL_PROPS, overlayAnnouncement } from '../../lib/screensaver/overlay'
import type { ScreensaverSettings } from '../../lib/screensaver/settings'
import { MUTE_TOGGLE_HINT, muteToggleLabel, showMuteToggle } from '../../lib/screensaver/video-playback'
import { SlideshowLayers } from './SlideshowLayers'

interface ScreensaverProps {
  /** The overlay is on screen (the idle store says "shown"). The Modal stays mounted so its onDismiss can fire. */
  visible: boolean
  /** The household timezone: the clock and date are shown in it. */
  tz: string
  /** How the clock is written (12-hour, 24-hour or the device locale). Defaults to 12-hour. */
  timeFormat?: TimeFormatPreference
  /** What to show and how (source, albums, interval, shuffle, caption). */
  settings: ScreensaverSettings
  /** Called by the tap that dismisses the overlay (and by VoiceOver's activate). */
  onDismiss: () => void
  /** The Modal finished dismissing (iOS onDismiss): anything waiting to be presented may go. */
  onDismissed: () => void
}

/** Space kept clear at the bottom for a caption, so the clock never lands on it. */
const CAPTION_RESERVE = 96

/**
 * The full-screen screensaver overlay. It is the one place the screensaver's
 * look lives. With the clock source it is a large clock and the date on a
 * black screen. With the photos source (#178) a photo slideshow fills the
 * screen behind the same clock, under a subtle scrim so the digits read on
 * any photo; with no photo that can play (none chosen, every file missing)
 * it is the clock alone, as before.
 *
 * It is a transparent over-full-screen Modal, so it covers the navigation
 * content and the tab bar. It is NOT presented over other modals: iOS refuses
 * to present a second modal view controller, so while a sheet, an RN Modal or
 * a modal route is up the idle machine is blocked and this never shows
 * (lib/screensaver/presented.ts). The Modal stays mounted (hidden it renders
 * nothing) so onDismiss can tell the presentation gate when it is gone.
 *
 * A Modal is a separate native window: the root touch listener never sees
 * touches in it, so the overlay dismisses itself. The tap that dismisses it
 * begins in this window, so nothing below sees it. While it shows the status
 * bar is hidden, VoiceOver is told once, and accessibilityViewIsModal keeps
 * VoiceOver inside it.
 *
 * Everything that costs memory or timers (the playlist queries, the
 * slideshow store, the photo layers) mounts only while the overlay is up and
 * is released when it goes (see SlideshowLayers and lib/screensaver/slideshow).
 */
export function Screensaver({ visible, tz, timeFormat = DEFAULT_TIME_FORMAT, settings, onDismiss, onDismissed }: ScreensaverProps) {
  return (
    <Modal
      {...SCREENSAVER_MODAL_PROPS}
      supportedOrientations={[...SCREENSAVER_MODAL_PROPS.supportedOrientations]}
      visible={visible}
      onRequestClose={onDismiss}
      onDismiss={onDismissed}
    >
      {visible && <ScreensaverContent tz={tz} timeFormat={timeFormat} settings={settings} onDismiss={onDismiss} />}
    </Modal>
  )
}

function ScreensaverContent({ tz, timeFormat, settings, onDismiss }: Pick<ScreensaverProps, 'tz' | 'timeFormat' | 'settings' | 'onDismiss'>) {
  const { colors } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const reduceMotion = useReduceMotion()
  const [now, setNow] = useState(() => Date.now())
  const [hasPhoto, setHasPhoto] = useState(false)
  const [caption, setCaption] = useState<string | null>(null)
  const [hasVideo, setHasVideo] = useState(false)
  // Videos start muted every time the overlay appears; the toggle is for this showing only.
  const [muted, setMuted] = useState(true)
  const photos = settings.source === 'photos'

  // Redraw on the minute, not every second.
  useEffect(() => {
    const id = setTimeout(() => setNow(Date.now()), msToNextMinute(now))
    return () => clearTimeout(id)
  }, [now])

  const { time, date } = formatClock(now, tz, timeFormat ?? DEFAULT_TIME_FORMAT)

  // Hide the status bar for as long as the overlay is mounted.
  useEffect(() => {
    setStatusBarHidden(true, 'fade')
    return () => setStatusBarHidden(false, 'fade')
  }, [])

  // Announce once, when it appears (the text is read from the first render, not each minute).
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(overlayAnnouncement(time, date))
  }, [])

  // Burn-in protection: the clock moves to its next place every few minutes.
  const [area, setArea] = useState({ width: 0, height: 0 })
  const [box, setBox] = useState({ width: 0, height: 0 })
  const reserve = photos && settings.showCaption ? CAPTION_RESERVE : 0
  const target = useMemo(
    () => placeBox(burnInPosition(now), { width: area.width, height: Math.max(0, area.height - reserve) }, box, BURN_IN_MARGIN),
    [now, area.width, area.height, reserve, box.width, box.height]
  )
  const glide = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current
  const lastStep = useRef<number | null>(null)
  // Hidden until it has a place, so it never flashes at the corner before the first layout.
  const [placed, setPlaced] = useState(false)
  const step = burnInStep(now)
  useEffect(() => {
    if (area.width === 0 || box.width === 0) return
    const ms = clockGlideMs(reduceMotion)
    const glideNow = shouldGlide({ placed, lastStep: lastStep.current, step, glideMs: ms })
    lastStep.current = step
    if (!glideNow) {
      // The first placement, Reduce Motion, or a new screen size (rotation): jump.
      glide.setValue({ x: target.left, y: target.top })
      if (!placed) setPlaced(true)
      return
    }
    // Only a burn-in step glides.
    const anim = Animated.timing(glide, { toValue: { x: target.left, y: target.top }, duration: ms, useNativeDriver: true })
    anim.start()
    return () => anim.stop()
  }, [target.left, target.top, step, area.width, box.width, reduceMotion, glide, placed])

  const onAreaLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout
    setArea((a) => (a.width === width && a.height === height ? a : { width, height }))
  }
  const onBoxLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout
    setBox((b) => (b.width === width && b.height === height ? b : { width, height }))
  }

  const big = !(photos && hasPhoto)

  // The overlay is a plain view with the dismiss Pressable BEHIND the mute toggle (not around it):
  // a Pressable groups its children for VoiceOver, which would hide the toggle, and a tap on the
  // toggle must not dismiss.
  return (
    <View style={styles.overlay} onLayout={onAreaLayout} accessibilityViewIsModal>
      {photos && (
        <PhotoBackdrop
          settings={settings}
          reduceMotion={reduceMotion}
          muted={muted}
          onState={(has, text, video) => {
            setHasPhoto(has)
            setCaption(text)
            setHasVideo(video)
          }}
        />
      )}
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onDismiss}
        onTouchEnd={onDismiss}
        accessibilityRole="button"
        accessibilityLabel={`Screensaver. ${time}, ${date}`}
        accessibilityHint="Double tap to dismiss"
        testID="screensaver-overlay"
      />
      <Animated.View
        style={[styles.clock, { opacity: placed ? 1 : 0, transform: glide.getTranslateTransform() }, big ? styles.clockBig : styles.clockOnPhoto]}
        onLayout={onBoxLayout}
        pointerEvents="none"
        // Read once through the dismiss button's label.
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {!big && <View style={styles.clockScrim} pointerEvents="none" />}
        <Text style={[styles.time, big ? styles.timeBig : styles.timeOnPhoto, !big && styles.shadow]} adjustsFontSizeToFit numberOfLines={1}>
          {time}
        </Text>
        <Text style={[styles.date, big ? styles.dateBig : styles.dateOnPhoto, !big && styles.shadow]} numberOfLines={1}>
          {date}
        </Text>
      </Animated.View>
      {photos && settings.showCaption && caption ? (
        <View style={styles.captionWrap} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Text style={[styles.caption, styles.shadow]} numberOfLines={2}>
            {caption}
          </Text>
        </View>
      ) : null}
      {photos && showMuteToggle({ isVideo: hasVideo, reduceMotion }) ? (
        <Pressable
          style={styles.muteButton}
          onPress={() => setMuted((m) => !m)}
          // A sibling above the dismiss Pressable: a touch on it is the toggle's alone and never dismisses.
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={muteToggleLabel(muted)}
          accessibilityHint={MUTE_TOGGLE_HINT}
          testID="screensaver-mute-toggle"
        >
          <Ionicons name={muted ? 'volume-mute' : 'volume-high'} size={26} color={colors.white} />
        </Pressable>
      ) : null}
    </View>
  )
}

interface PhotoBackdropProps {
  settings: ScreensaverSettings
  reduceMotion: boolean
  /** Videos: sound off. */
  muted: boolean
  /** Whether a photo or video is showing, its caption, and whether it is a video. */
  onState: (hasPhoto: boolean, caption: string | null, isVideo: boolean) => void
}

/** The photo layers and the scrim. Renders nothing while no photo can play (the clock then shows alone on black). */
function PhotoBackdrop({ settings, reduceMotion, muted, onState }: PhotoBackdropProps) {
  const { colors } = useAppTheme()
  const { entries, arrange } = useScreensaverPlaylist(settings)
  // Read once, when the overlay appears: with shuffle off it resumes where it stopped last time.
  const [startId] = useState(() => slideshowResume.startId(settings.shuffle))
  // With Reduce Motion a video does not move: its first frame stays for the interval like a photo.
  const { current, next, reportFailed, reportVideoEnded } = useSlideshow(
    entries,
    arrange,
    effectiveIntervalMs(settings.intervalSeconds, reduceMotion),
    startId,
    !reduceMotion
  )
  const caption = current?.caption ?? null
  const has = current !== null
  const isVideo = current?.kind === 'video'
  const currentId = current?.id ?? null
  useEffect(() => {
    slideshowResume.shown(currentId, settings.shuffle)
  }, [currentId, settings.shuffle])
  useEffect(() => {
    onState(has, caption, isVideo)
    // onState is recreated each render; only the values matter.
  }, [has, caption, isVideo])
  if (!current) return null
  return (
    <>
      <SlideshowLayers
        current={current}
        next={next}
        fadeMs={crossfadeMs(reduceMotion)}
        onFailed={reportFailed}
        muted={muted}
        playVideos={!reduceMotion}
        onVideoEnded={reportVideoEnded}
      />
      {/* A light scrim over the whole photo; the clock has its own, stronger one (legibility.ts). black is a fixed token. */}
      <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.black, opacity: PHOTO_SCRIM_OPACITY }]} pointerEvents="none" />
    </>
  )
}

// The screensaver is dark in every theme (it is a dim display for a dark room), so it uses the fixed
// black and white tokens rather than the page and surface colors.
const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: colors.black,
    },
    clock: {
      position: 'absolute',
      left: 0,
      top: 0,
      maxWidth: '86%',
    },
    clockBig: { alignItems: 'center' },
    clockOnPhoto: { alignItems: 'flex-start' },
    time: {
      color: colors.white,
      fontWeight: '200',
      fontVariant: ['tabular-nums'],
    },
    timeBig: { fontSize: 144 },
    timeOnPhoto: { fontSize: 104, fontWeight: '300' },
    date: {
      color: colors.white,
      opacity: 0.85,
      fontWeight: '300',
      marginTop: 4,
    },
    dateBig: { fontSize: 32, marginTop: 8 },
    dateOnPhoto: { fontSize: 30, opacity: DATE_OPACITY_ON_PHOTO },
    // Behind the digits only, so the rest of the photo keeps its brightness: 4.5:1 for white text on a white photo.
    clockScrim: {
      position: 'absolute',
      top: -CLOCK_SCRIM_PADDING.vertical,
      bottom: -CLOCK_SCRIM_PADDING.vertical,
      left: -CLOCK_SCRIM_PADDING.horizontal,
      right: -CLOCK_SCRIM_PADDING.horizontal,
      borderRadius: CLOCK_SCRIM_RADIUS,
      backgroundColor: colors.black,
      opacity: CLOCK_SCRIM_OPACITY,
    },
    // A soft dark halo, a second guarantee of legibility beside the scrim.
    shadow: {
      textShadowColor: colors.black,
      textShadowOffset: { width: 0, height: 1 },
      textShadowRadius: 8,
    },
    // 44pt (MIN_TAP_TARGET) circle at the bottom right, on a dark scrim so the icon reads on any video.
    muteButton: {
      position: 'absolute',
      right: 32,
      bottom: 32,
      width: MIN_TAP_TARGET + 8,
      height: MIN_TAP_TARGET + 8,
      borderRadius: (MIN_TAP_TARGET + 8) / 2,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.overlayDark,
    },
    captionWrap: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 32,
      paddingHorizontal: 48,
      alignItems: 'center',
    },
    caption: {
      color: colors.white,
      fontSize: 24,
      fontWeight: '400',
      textAlign: 'center',
    },
  })
