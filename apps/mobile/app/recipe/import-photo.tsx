import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { MIN_TAP_TARGET, spacing, useAppTheme, type Palette } from '../../theme'
import { useContentStyle } from '../../components/layout/ScreenContainer'
import { openAppSettings, pickRecipePhotoText } from '../../components/recipes/importPhoto'
import { clearPendingDraft, hasPendingDraft, setPendingDraft } from '../../lib/recipe-import/draft'
import { draftFromText } from '../../lib/recipe-import/review'
import type { PhotoSource } from '../../lib/recipe-import/photo-flow'

/**
 * Import from a photo. The user picks a picture (or takes one); the iPad reads
 * the text in it with Apple Vision, on the device, and shows it in a box to
 * correct. Continue parses the text (OCR repairs on) and opens the recipe form
 * filled in. The photo is deleted as soon as it is read; nothing is saved here
 * and nothing is sent anywhere.
 */
export default function ImportPhotoScreen() {
  const { host } = useLocalSearchParams<{ host?: string }>()
  const router = useRouter()
  const { accent, colors } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const contentStyle = useContentStyle('form')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  // A short message under the buttons: why nothing was read, or what to do next.
  const [message, setMessage] = useState<string | null>(null)
  // The camera permission was refused: offer a way to the Settings page where it can be turned on.
  const [cameraDenied, setCameraDenied] = useState(false)
  const canContinue = text.trim().length > 0 && !busy
  const continued = useRef(false)
  // Set at once on the first tap, before React re-renders, so a double tap opens one picker.
  const running = useRef(false)
  const mounted = useRef(true)

  useEffect(
    () => () => {
      mounted.current = false
      // Leaving without Continue must not leave a draft behind for a later screen.
      if (!continued.current) clearPendingDraft()
    },
    []
  )

  const applyRecognised = (recognised: string) => {
    setText(recognised)
    setMessage('Check the text below against your photo and fix any mistakes, then tap Continue.')
  }

  const readPhoto = async (source: PhotoSource) => {
    if (running.current) return
    running.current = true
    setBusy(true)
    setMessage(null)
    setCameraDenied(false)
    try {
      const result = await pickRecipePhotoText(source)
      if (!mounted.current) return
      if (result.kind === 'text') {
        if (text.trim() === '') {
          applyRecognised(result.text)
        } else {
          // Do not silently throw away what the user typed or corrected.
          Alert.alert('Replace the text?', 'Replace the text in the box with the text from this photo?', [
            { text: 'Keep mine', style: 'cancel' },
            { text: 'Replace', style: 'destructive', onPress: () => applyRecognised(result.text) },
          ])
        }
      } else if (result.kind !== 'cancelled') {
        setMessage(result.message)
        setCameraDenied(result.kind === 'denied')
      }
    } finally {
      running.current = false
      if (mounted.current) setBusy(false)
    }
  }

  const handleContinue = () => {
    if (!canContinue) return
    const draft = draftFromText(text, { ocr: true })
    if (draft.empty) {
      Alert.alert('No recipe found', 'Could not find a title, ingredients or steps in that text.')
      return
    }
    continued.current = true
    setPendingDraft(draft)
    // From the form, the form is open underneath and takes the draft at once.
    // If nobody took it (this screen was opened by a link), open the review.
    if (host === 'form' && !hasPendingDraft()) router.back()
    else router.replace('/recipe/new?import=1')
  }

  return (
    <View style={styles.container}>
      <Stack.Screen
        options={{
          title: 'Recipe from a photo',
          headerRight: () => (
            <TouchableOpacity
              style={styles.headerButton}
              onPress={handleContinue}
              disabled={!canContinue}
              accessibilityRole="button"
              accessibilityLabel="Continue to review"
              accessibilityState={{ disabled: !canContinue }}
            >
              <Text style={[styles.headerButtonText, { color: canContinue ? accent : colors.textDisabled }]}>Continue</Text>
            </TouchableOpacity>
          ),
        }}
      />
      <ScrollView
        contentContainerStyle={[contentStyle, styles.content]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <Text style={styles.help}>
          Choose a photo of a printed recipe or a recipe card, or take one. The iPad reads the text itself: the photo is
          not uploaded, and it is not kept. Printed text works best; handwriting may need more corrections. You can edit
          everything before saving.
        </Text>
        <View style={styles.buttons}>
          <TouchableOpacity
            style={[styles.button, { borderColor: accent }, busy && styles.buttonDisabled]}
            onPress={() => void readPhoto('library')}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="Choose a photo from your library"
            accessibilityState={{ disabled: busy }}
          >
            <Text style={[styles.buttonText, { color: accent }]}>Choose a photo</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.button, { borderColor: accent }, busy && styles.buttonDisabled]}
            onPress={() => void readPhoto('camera')}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="Take a photo of the recipe"
            accessibilityState={{ disabled: busy }}
          >
            <Text style={[styles.buttonText, { color: accent }]}>Take a photo</Text>
          </TouchableOpacity>
        </View>
        {busy ? (
          <View style={styles.busyRow} accessibilityLiveRegion="polite">
            <ActivityIndicator color={accent} />
            <Text style={styles.busyText}>Reading the photo on this iPad...</Text>
          </View>
        ) : null}
        {message ? (
          <Text style={styles.message} accessibilityLiveRegion="polite">
            {message}
          </Text>
        ) : null}
        {cameraDenied ? (
          <TouchableOpacity
            style={[styles.button, { borderColor: accent, alignSelf: 'flex-start' }]}
            onPress={() => void openAppSettings()}
            accessibilityRole="button"
            accessibilityLabel="Open Settings to allow the camera"
          >
            <Text style={[styles.buttonText, { color: accent }]}>Open Settings</Text>
          </TouchableOpacity>
        ) : null}
        <TextInput
          style={styles.input}
          value={text}
          onChangeText={setText}
          placeholder="The text from the photo appears here. You can also type or paste a recipe."
          placeholderTextColor={colors.placeholder}
          accessibilityLabel="Recipe text read from the photo"
          multiline
          editable={!busy}
          textAlignVertical="top"
        />
      </ScrollView>
    </View>
  )
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    content: { paddingVertical: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.md },
    help: { fontSize: 14, color: colors.textSecondary },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
    button: {
      minHeight: MIN_TAP_TARGET,
      borderRadius: 10,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.lg,
    },
    buttonDisabled: { opacity: 0.5 },
    buttonText: { fontSize: 16, fontWeight: '600' },
    busyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    busyText: { fontSize: 15, color: colors.textSecondary },
    message: { fontSize: 15, color: colors.textPrimary },
    input: {
      backgroundColor: colors.surface,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      color: colors.textPrimary,
      fontSize: 16,
      padding: 14,
      minHeight: 240,
      maxHeight: 420,
    },
    headerButton: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.sm },
    headerButtonText: { fontSize: 17, fontWeight: '600' },
  })
