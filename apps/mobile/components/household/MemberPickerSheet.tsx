import React, { useEffect, useMemo, useState } from 'react'
import { View, Text, Modal, TouchableOpacity, ScrollView, StyleSheet, Platform, ActivityIndicator } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useHousehold } from '../../contexts/HouseholdContext'
import { memberPickerItems } from '../../lib/household/member-picker'
import { createAfterDismiss } from '../../lib/after-dismiss'
import { useAppTheme, MIN_TAP_TARGET } from '../../theme'

interface MemberPickerSheetProps {
  visible: boolean
  onClose: () => void
  /** Called with the outcome of a switch (false: denied, cancelled, timed out or failed). */
  onSwitchResult?: (ok: boolean) => void
}

/**
 * "Who is using the iPad?" Switches this device's current member through
 * HouseholdContext.setCurrentMember, which consults the canSwitchMember guard
 * (the parental PIN, lib/pin-guard.ts). The guard shows its own modal, and iOS
 * presents one modal at a time, so the sheet closes FIRST and the switch runs
 * after the sheet has been dismissed.
 */
export function MemberPickerSheet({ visible, onClose, onSwitchResult }: MemberPickerSheetProps) {
  const { members, currentMember, setCurrentMember } = useHousehold()
  const { accent, colors } = useAppTheme()
  const [switchingTo, setSwitchingTo] = useState<string | null>(null)
  const items = useMemo(() => memberPickerItems(members, currentMember?.id), [members, currentMember?.id])
  const [afterDismiss] = useState(() => createAfterDismiss())
  useEffect(() => () => afterDismiss.cancel(), [afterDismiss])

  const choose = (id: string) => {
    if (switchingTo) return
    if (id === currentMember?.id) {
      onClose()
      return
    }
    setSwitchingTo(id)
    afterDismiss.arm(() => {
      void (async () => {
        let ok = false
        try {
          ok = await setCurrentMember(id)
        } catch {
          ok = false
        } finally {
          setSwitchingTo(null)
          onSwitchResult?.(ok)
        }
      })()
    })
    onClose()
  }

  const close = () => {
    if (!switchingTo) onClose()
  }

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={close}
      onDismiss={() => afterDismiss.dismissed()}
    >
      <View style={styles.container}>
        <View style={styles.header}>
          <View style={styles.headerSide} />
          <Text style={styles.headerTitle} accessibilityRole="header">
            Switch profile
          </Text>
          <TouchableOpacity
            onPress={close}
            style={[styles.headerSide, styles.headerRight]}
            accessibilityRole="button"
            accessibilityLabel="Done"
          >
            <Text style={[styles.doneText, { color: accent }]}>Done</Text>
          </TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={styles.list}>
          {items.length === 0 ? <Text style={styles.empty}>No members yet.</Text> : null}
          {items.map((item) => (
            <TouchableOpacity
              key={item.id}
              style={[styles.row, item.isCurrent && { borderColor: accent, backgroundColor: colors.primaryLight }]}
              onPress={() => choose(item.id)}
              disabled={!!switchingTo}
              accessibilityRole="radio"
              accessibilityLabel={`${item.name}, ${item.roleLabel}`}
              accessibilityState={{ selected: item.isCurrent, checked: item.isCurrent, busy: switchingTo === item.id }}
            >
              <View style={[styles.avatar, { backgroundColor: item.color }]}>
                <Text style={styles.avatarText}>{item.initial}</Text>
              </View>
              <View style={styles.rowText}>
                <Text style={styles.name}>{item.name}</Text>
                <Text style={styles.role}>{item.roleLabel}</Text>
              </View>
              {switchingTo === item.id ? (
                <ActivityIndicator size="small" color={accent} />
              ) : item.isCurrent ? (
                <Ionicons name="checkmark-circle" size={22} color={accent} />
              ) : null}
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8F9FA' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: Platform.OS === 'ios' ? 16 : 12,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#E0E0E0',
    backgroundColor: '#FFF',
  },
  headerSide: { minWidth: 72, minHeight: MIN_TAP_TARGET, justifyContent: 'center' },
  headerRight: { alignItems: 'flex-end' },
  headerTitle: { fontSize: 17, fontWeight: '600', color: '#1A1A1A' },
  doneText: { fontSize: 16, fontWeight: '600' },
  list: { padding: 16, width: '100%', maxWidth: 560, alignSelf: 'center' },
  empty: { fontSize: 15, color: '#888', textAlign: 'center', marginTop: 24 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#FFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E0E0E0',
    padding: 12,
    marginBottom: 8,
    minHeight: MIN_TAP_TARGET + 12,
  },
  avatar: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#fff', fontSize: 18, fontWeight: '700' },
  rowText: { flex: 1 },
  name: { fontSize: 16, fontWeight: '600', color: '#1A1A1A' },
  role: { fontSize: 13, color: '#888', marginTop: 2 },
})
