import { detectPinterestLink, isPinterestLinkOnly, pinterestPasteNotice } from '@skylite/shared'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { spacing, useAppTheme, type Palette } from '../../theme'
import { useContentStyle } from '../../components/layout/ScreenContainer'
import { clearPendingDraft, hasPendingDraft, setPendingDraft } from '../../lib/recipe-import/draft'
import { draftFromText } from '../../lib/recipe-import/review'
import { PinterestGuidance } from '../../components/recipes/PinterestGuidance'

/**
 * Paste text import. The paste itself uses the system menu (touch and hold in
 * the box, then Paste): no clipboard module is installed. Continue parses the
 * text and opens the recipe form filled in; nothing is saved here.
 */
export default function ImportPasteScreen() {
  const { host } = useLocalSearchParams<{ host?: string }>()
  const router = useRouter()
  const { accent, colors } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const contentStyle = useContentStyle('form')
  const [text, setText] = useState('')
  // Only a bare Pinterest link blocks Continue (nothing can be read from it). A recipe that
  // merely mentions or links to Pinterest still imports, with a notice.
  const pinterestOnly = isPinterestLinkOnly(text)
  const pinterestInside = !pinterestOnly && detectPinterestLink(text) !== null
  const canContinue = text.trim().length > 0 && !pinterestOnly
  const continued = useRef(false)

  // Leaving without Continue must not leave a draft behind for a later screen.
  useEffect(
    () => () => {
      if (!continued.current) clearPendingDraft()
    },
    []
  )

  const handleContinue = () => {
    if (!canContinue) return
    const draft = draftFromText(text)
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
          title: 'Paste recipe',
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
          Paste a recipe below: touch and hold in the box, then choose Paste. You can edit everything on the next screen
          before saving.
        </Text>
        <TextInput
          style={styles.input}
          value={text}
          onChangeText={setText}
          placeholder="Paste the recipe text here"
          placeholderTextColor={colors.placeholder}
          accessibilityLabel="Recipe text to import"
          multiline
          autoFocus
          textAlignVertical="top"
        />
        {pinterestOnly ? <PinterestGuidance message={pinterestPasteNotice(true)} /> : null}
        {pinterestInside ? <PinterestGuidance notice message={pinterestPasteNotice(false)} /> : null}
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
      minHeight: 200,
      maxHeight: 360,
    },
    headerButton: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.sm },
    headerButtonText: { fontSize: 17, fontWeight: '600' },
  })
