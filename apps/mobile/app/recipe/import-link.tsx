import { detectPinterestLink } from '@skylite/shared'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { MIN_TAP_TARGET, spacing, useAppTheme, type Palette } from '../../theme'
import { useContentStyle } from '../../components/layout/ScreenContainer'
import { importRecipeFromLink } from '../../components/recipes/importWeb'
import { clearPendingDraft, hasPendingDraft, setPendingDraft } from '../../lib/recipe-import/draft'
import { draftFromWeb } from '../../lib/recipe-import/web-draft'
import { checkWebUrl, normalizeWebUrlInput } from '../../lib/recipe-import/url-policy'
import { pinterestIpadGuidance } from '../../lib/recipe-import/sources'
import { currentImportFeatures } from '../../components/recipes/importPhoto'
import { PinterestGuidance } from '../../components/recipes/PinterestGuidance'

/**
 * Import from a web page. The user types or pastes a link; Continue fetches that
 * page straight from the device (nothing goes to the developer), reads the recipe
 * and opens the recipe form filled in. Nothing is saved here. While it works, a
 * Cancel button stops the request.
 */
export default function ImportLinkScreen() {
  const { host } = useLocalSearchParams<{ host?: string }>()
  const router = useRouter()
  const { accent, colors } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const contentStyle = useContentStyle('form')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Where a front-page link led, so the user can see it and paste the recipe address instead.
  const [destination, setDestination] = useState<string | null>(null)
  // A Pinterest pin is never fetched: guidance shows instead.
  const pinterest = detectPinterestLink(url) !== null
  const canContinue = url.trim().length > 0 && !busy && !pinterest
  const continued = useRef(false)
  // Set at once on the first tap, before React re-renders, so a double tap starts one fetch.
  const running = useRef(false)
  const mounted = useRef(true)
  const controller = useRef<AbortController | null>(null)

  useEffect(
    () => () => {
      mounted.current = false
      controller.current?.abort()
      // Leaving without Continue must not leave a draft behind for a later screen.
      if (!continued.current) clearPendingDraft()
    },
    []
  )

  const handleContinue = async () => {
    if (!canContinue || running.current) return
    if (detectPinterestLink(url)) return
    const typed = normalizeWebUrlInput(url)
    // The same check the fetch makes, so a bad address answers at once.
    const check = checkWebUrl(typed)
    if (!check.ok) {
      setError(check.message)
      return
    }
    setError(null)
    setDestination(null)
    running.current = true
    setBusy(true)
    const ac = new AbortController()
    controller.current = ac
    const result = await importRecipeFromLink(typed, ac.signal)
    running.current = false
    if (!mounted.current) return
    controller.current = null
    setBusy(false)
    if (!result.ok) {
      if (result.error !== 'cancelled') {
        setError(result.message)
        setDestination(result.destination ?? null)
      }
      return
    }
    const draft = draftFromWeb(result.recipe)
    if (draft.empty) {
      setError('Could not find a recipe on that page.')
      return
    }
    continued.current = true
    setPendingDraft(draft)
    // From the form, the form is open underneath and takes the draft at once.
    // If nobody took it (this screen was opened by a link), open the review.
    if (host === 'form' && !hasPendingDraft()) router.back()
    else router.replace('/recipe/new?import=1')
  }

  const handleCancel = () => controller.current?.abort()

  // Paste text and Import from a photo each have a screen of their own.
  const handlePinterestAlternative = () => {
    const pathname = pinterestIpadGuidance(currentImportFeatures()).alternative === 'photo' ? '/recipe/import-photo' : '/recipe/import'
    router.replace({ pathname, params: { host } })
  }

  return (
    <View style={styles.container}>
      <Stack.Screen
        options={{
          title: 'Recipe from a web page',
          headerRight: () => (
            <TouchableOpacity
              style={styles.headerButton}
              onPress={() => void handleContinue()}
              disabled={!canContinue}
              accessibilityRole="button"
              accessibilityLabel="Fetch the recipe and continue to review"
              accessibilityState={{ disabled: !canContinue, busy }}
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
          Paste or type the link to a recipe page. The app downloads that page directly from the site, reads the recipe and
          shows it for you to check. Nothing is saved until you tap Save Recipe.
        </Text>
        <TextInput
          style={styles.input}
          value={url}
          onChangeText={(t) => {
            setUrl(t)
            if (error) setError(null)
            if (destination) setDestination(null)
          }}
          placeholder="https://example.com/my-favorite-recipe"
          placeholderTextColor={colors.placeholder}
          accessibilityLabel="Web address of the recipe"
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          keyboardType="url"
          textContentType="URL"
          returnKeyType="go"
          editable={!busy}
          onSubmitEditing={() => void handleContinue()}
        />
        {busy ? (
          <View style={styles.busyRow} accessibilityLiveRegion="polite">
            <ActivityIndicator color={accent} />
            <Text style={styles.busyText}>Fetching the recipe...</Text>
          </View>
        ) : null}
        {pinterest ? <PinterestGuidance onAlternative={handlePinterestAlternative} /> : null}
        {error && !pinterest ? (
          <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="assertive">
            {error}
          </Text>
        ) : null}
        {destination && !pinterest ? <Text style={styles.destination}>The link led to {destination}.</Text> : null}
        {busy ? (
          <TouchableOpacity
            style={[styles.cancelButton, { borderColor: accent }]}
            onPress={handleCancel}
            accessibilityRole="button"
            accessibilityLabel="Cancel fetching the recipe"
          >
            <Text style={[styles.cancelText, { color: accent }]}>Cancel</Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>
    </View>
  )
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    content: { paddingVertical: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.md },
    help: { fontSize: 14, color: colors.textSecondary },
    input: {
      backgroundColor: colors.surface,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      color: colors.textPrimary,
      fontSize: 16,
      padding: 14,
      minHeight: MIN_TAP_TARGET,
    },
    busyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    busyText: { fontSize: 15, color: colors.textSecondary },
    error: { fontSize: 15, fontWeight: '600', color: colors.dangerText },
    destination: { fontSize: 14, color: colors.textSecondary },
    cancelButton: {
      minHeight: MIN_TAP_TARGET,
      borderRadius: 10,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.lg,
      alignSelf: 'flex-start',
    },
    cancelText: { fontSize: 16, fontWeight: '600' },
    headerButton: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.sm },
    headerButtonText: { fontSize: 17, fontWeight: '600' },
  })
