import { usePresented } from '../../hooks/usePresented'
import React, { useEffect, useMemo, useState } from 'react'
import { Alert, Modal, Pressable, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { useRouter } from 'expo-router'
import { MIN_TAP_TARGET, spacing, useAppTheme, type Palette } from '../../theme'
import { visibleImportSources, type ImportSourceId } from '../../lib/recipe-import/sources'
import { setPendingDraft } from '../../lib/recipe-import/draft'
import { draftFromText } from '../../lib/recipe-import/review'
import { runAfterMenuClosed } from '../../lib/recipe-import/menu-flow'
import { createAfterDismiss } from '../../lib/after-dismiss'
import { pickRecipeText } from './importFile'
import { currentImportFeatures } from './importPhoto'

interface ImportButtonProps {
  /** Where the button sits: on the form the draft fills it in place, elsewhere it opens the form. */
  host: 'form' | 'manager'
  /** Called before an import starts; return false to stop (for example, the form has typing in it). */
  confirmStart?: () => Promise<boolean>
}

/** Import button with a menu of the import choices that are switched on. */
export function ImportButton({ host, confirmStart }: ImportButtonProps) {
  const router = useRouter()
  const { accent, colors } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const [open, setOpen] = useState(false)
  const modalVisible = usePresented(open)
  // The picker and the paste screen must wait until the menu Modal is gone.
  const [afterDismiss] = useState(() => createAfterDismiss())
  useEffect(() => () => afterDismiss.cancel(), [afterDismiss])
  const sources = visibleImportSources(currentImportFeatures())

  const deliver = (text: string) => {
    const draft = draftFromText(text)
    if (draft.empty) {
      Alert.alert('No recipe found', 'Could not find a title, ingredients or steps in that text.')
      return
    }
    setPendingDraft(draft)
    if (host === 'manager') router.push('/recipe/new?import=1')
  }

  const perform = async (id: ImportSourceId) => {
    if (id === 'paste') {
      router.push({ pathname: '/recipe/import', params: { host } })
    } else if (id === 'web') {
      router.push({ pathname: '/recipe/import-link', params: { host } })
    } else if (id === 'photo') {
      router.push({ pathname: '/recipe/import-photo', params: { host } })
    } else if (id === 'file') {
      const result = await pickRecipeText()
      if (result.kind === 'error') Alert.alert('Could not import file', result.message)
      else if (result.kind === 'text') deliver(result.text)
    }
  }

  const choose = (id: ImportSourceId) => runAfterMenuClosed(afterDismiss, () => setOpen(false), () => void perform(id))

  // Any "replace what you typed?" question comes before the menu opens, so no
  // alert is ever shown while the menu is closing.
  const openMenu = async () => {
    if (confirmStart && !(await confirmStart())) return
    setOpen(true)
  }

  return (
    <>
      <TouchableOpacity
        style={[styles.button, { borderColor: accent }]}
        onPress={() => void openMenu()}
        accessibilityRole="button"
        accessibilityLabel="Import a recipe"
        accessibilityHint="Choose how to import"
      >
        <Text style={[styles.buttonText, { color: accent }]}>Import</Text>
      </TouchableOpacity>
      <Modal
        visible={modalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
        onDismiss={() => afterDismiss.dismissed()}
      >
        <View style={styles.backdrop} accessibilityViewIsModal>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setOpen(false)}
            accessibilityRole="button"
            accessibilityLabel="Close import menu"
          />
          <View style={styles.sheet}>
            <Text style={styles.title} accessibilityRole="header">
              Import a recipe
            </Text>
            {sources.map((s) => (
              <TouchableOpacity
                key={s.id}
                style={styles.row}
                onPress={() => choose(s.id)}
                accessibilityRole="button"
                accessibilityLabel={s.label}
                accessibilityHint={s.hint}
              >
                <Text style={styles.rowLabel}>{s.label}</Text>
                <Text style={styles.rowHint}>{s.hint}</Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity
              style={styles.cancel}
              onPress={() => setOpen(false)}
              accessibilityRole="button"
              accessibilityLabel="Cancel import"
            >
              <Text style={styles.cancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </>
  )
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    button: {
      minHeight: MIN_TAP_TARGET,
      minWidth: MIN_TAP_TARGET,
      paddingHorizontal: spacing.lg,
      borderRadius: 10,
      borderWidth: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    buttonText: { fontSize: 15, fontWeight: '600' },
    backdrop: { flex: 1, backgroundColor: colors.overlay, justifyContent: 'center', alignItems: 'center', padding: spacing.lg },
    sheet: {
      width: '100%',
      maxWidth: 420,
      backgroundColor: colors.surface,
      borderRadius: 14,
      padding: spacing.lg,
      gap: spacing.xs,
    },
    title: { fontSize: 17, fontWeight: '700', color: colors.textPrimary, marginBottom: spacing.sm },
    row: { minHeight: MIN_TAP_TARGET, justifyContent: 'center', paddingVertical: spacing.sm },
    rowLabel: { fontSize: 16, fontWeight: '600', color: colors.textPrimary },
    rowHint: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
    cancel: { minHeight: MIN_TAP_TARGET, justifyContent: 'center', alignItems: 'center', marginTop: spacing.sm },
    cancelText: { fontSize: 16, fontWeight: '600', color: colors.textSecondary },
  })
