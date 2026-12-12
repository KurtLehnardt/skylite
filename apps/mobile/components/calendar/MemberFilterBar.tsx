import React, { useMemo } from 'react'
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { useAppTheme, MIN_TAP_TARGET, type Palette } from '../../theme'
import { memberChipHint, memberChipLabel } from '../../lib/calendar-filter'

export interface FilterMember {
  id: string
  name: string
  color: string
}

interface Props {
  /** Active members, in display order. */
  members: readonly FilterMember[]
  /** The selected member ids already reduced to active members (effectiveSelection). */
  selected: readonly string[]
  currentMemberId?: string | null
  onToggle: (memberId: string) => void
  onClear: () => void
}

/**
 * The Calendar's member filter: an "All" chip plus one chip per active member
 * in their colour. Chips are toggles (several can be on); with none on, "All"
 * is on and every event shows. Each chip is at least 44pt tall.
 */
export default function MemberFilterBar({ members, selected, currentMemberId, onToggle, onClear }: Props) {
  const { accent, colors } = useAppTheme()
  const styles = useMemo(() => makeStyles(colors), [colors])
  if (members.length === 0) return null
  const allOn = selected.length === 0

  return (
    <View style={styles.wrap}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.bar}
        accessibilityLabel="Filter events by member"
      >
        <TouchableOpacity
          style={[styles.chip, allOn && { borderColor: accent, backgroundColor: accent }]}
          onPress={onClear}
          accessibilityRole="button"
          accessibilityLabel="All members"
          accessibilityHint="Tap to show events for every member"
          accessibilityState={{ selected: allOn }}
        >
          <Text style={[styles.chipName, allOn && { color: colors.textOnAccent, fontWeight: '700' }]}>All</Text>
        </TouchableOpacity>
        {members.map((m) => {
          const on = selected.includes(m.id)
          return (
            <TouchableOpacity
              key={m.id}
              style={[styles.chip, on && { borderColor: m.color, backgroundColor: m.color + '22' }]}
              onPress={() => onToggle(m.id)}
              accessibilityRole="button"
              accessibilityLabel={memberChipLabel(m.name, m.id === currentMemberId)}
              accessibilityHint={memberChipHint(on)}
              accessibilityState={{ selected: on }}
            >
              <View style={[styles.dot, { backgroundColor: m.color }]} />
              <Text style={[styles.chipName, on && styles.chipNameOn]} numberOfLines={1}>
                {m.name}
              </Text>
            </TouchableOpacity>
          )
        })}
      </ScrollView>
    </View>
  )
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    wrap: {
      backgroundColor: colors.surface,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    bar: {
      flexDirection: 'row',
      paddingHorizontal: 12,
      paddingVertical: 8,
      gap: 8,
    },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      minHeight: MIN_TAP_TARGET,
      minWidth: MIN_TAP_TARGET,
      paddingHorizontal: 14,
      borderRadius: 22,
      borderWidth: 1.5,
      borderColor: colors.border,
      backgroundColor: colors.background,
    },
    dot: {
      width: 12,
      height: 12,
      borderRadius: 6,
    },
    chipName: {
      fontSize: 14,
      color: colors.textPrimary,
      maxWidth: 140,
    },
    chipNameOn: {
      fontWeight: '700',
    },
  })
