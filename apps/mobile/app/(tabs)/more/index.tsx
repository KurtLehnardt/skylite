import React, { useEffect, useRef, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, Keyboard } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import Constants from 'expo-constants'
import { Ionicons } from '@expo/vector-icons'
import { useHousehold } from '../../../contexts/HouseholdContext'
import { useAppTheme } from '../../../theme'
import { ScreenContainer } from '../../../components/layout/ScreenContainer'
import { TwoPane, useTwoPane } from '../../../components/layout/TwoPane'
import { MemberPickerSheet } from '../../../components/household/MemberPickerSheet'
import { PinNoticeBanner } from '../../../components/PinNoticeBanner'
import { DETAIL_MIN_WIDTH } from '../../../lib/layout'
import ProfileScreen from '../../settings/profile'
import HouseholdSettingsScreen from '../../settings/household'
import NotificationPreferencesScreen from '../../settings/notifications'

/** The split layout starts at the expanded breakpoint (900): master + DETAIL_MIN_WIDTH. */
const EXPANDED_MIN_WIDTH = 900
const MASTER_WIDTH = EXPANDED_MIN_WIDTH - DETAIL_MIN_WIDTH

function SplitAware({ children }: { children: (isSplit: boolean) => React.ReactNode }) {
  const { isSplit } = useTwoPane()
  // The detail pane hides when the split turns off; a focused field in it
  // would otherwise keep the keyboard up over the menu.
  const wasSplit = useRef(isSplit)
  useEffect(() => {
    if (wasSplit.current && !isSplit) Keyboard.dismiss()
    wasSplit.current = isSplit
  }, [isSplit])
  return <>{children(isSplit)}</>
}

/** Settings screens that can be embedded in the detail pane at expanded width. */
type DetailKey = 'profile' | 'household' | 'notifications'

interface MenuItem {
  label: string
  subtitle?: string
  route?: string
  /** When set, expanded layouts show this screen in the detail pane instead of pushing the route. */
  detail?: DetailKey
  onPress?: () => void
  destructive?: boolean
  /** Shown but not tappable (a feature that a later task adds). */
  placeholder?: boolean
}

interface MenuSection {
  title: string
  items: MenuItem[]
}

export default function MoreScreen() {
  const router = useRouter()
  const { currentMember, household } = useHousehold()
  const { colors } = useAppTheme()
  const [showMemberPicker, setShowMemberPicker] = useState(false)
  const [selected, setSelected] = useState<DetailKey>('profile')
  // Detail screens mount on first visit and then stay mounted (hidden), so
  // unsaved edits survive switching between rows.
  const [visited, setVisited] = useState<DetailKey[]>(['profile'])

  // Notification preferences save on every toggle from a local copy, so they
  // are re-fetched (remounted) each time the row is selected.
  const [notificationsKey, setNotificationsKey] = useState(0)

  const selectDetail = (key: DetailKey) => {
    // The previously shown pane stays mounted but hidden; drop its keyboard.
    Keyboard.dismiss()
    if (key === 'notifications') setNotificationsKey((n) => n + 1)
    setSelected(key)
    setVisited((prev) => (prev.includes(key) ? prev : [...prev, key]))
  }

  const appVersion =
    Constants.expoConfig?.version ?? Constants.manifest2?.extra?.expoClient?.version ?? '1.0.0'

  const sections: MenuSection[] = [
    {
      title: 'Profile',
      items: [
        {
          label: 'Switch profile',
          subtitle: currentMember ? `Using OpenSlate as ${currentMember.name}` : 'Choose who is using this device',
          onPress: () => setShowMemberPicker(true),
        },
        {
          label: 'Profile',
          subtitle: currentMember?.name ?? '',
          route: '/settings/profile',
          detail: 'profile',
        },
      ],
    },
    {
      title: 'Household',
      items: [
        {
          label: 'Household',
          subtitle: household?.name ?? '',
          route: '/settings/household',
          detail: 'household',
        },
      ],
    },
    {
      title: 'Notifications',
      items: [
        {
          label: 'Notifications',
          subtitle: 'Reminders, digest, quiet hours',
          route: '/settings/notifications',
          detail: 'notifications',
        },
      ],
    },
    {
      title: 'Preferences',
      items: [
        {
          label: 'Appearance',
          subtitle: 'Accent color',
          route: '/settings/appearance',
        },
      ],
    },
    {
      title: 'Security & Data',
      items: [
        {
          label: 'Parental PIN',
          subtitle: 'Set, change or reset the PIN',
          route: '/settings/security',
        },
        // TODO(backup task): replace this placeholder with a link to
        // app/settings/data (backup, restore and erase).
        {
          label: 'Backup & Restore',
          subtitle: 'Coming soon',
          placeholder: true,
        },
      ],
    },
    {
      title: 'Rewards',
      items: [
        {
          label: 'Rewards',
          subtitle: 'Star balance and redemptions',
          route: '/rewards',
        },
      ],
    },
    {
      title: 'About',
      items: [
        {
          label: 'About',
          subtitle: `Version ${appVersion}`,
          route: '/settings/about',
        },
      ],
    },
  ]

  const renderMenu = (split: boolean) => (
    <>
      <Text style={styles.screenTitle}>More</Text>
      <PinNoticeBanner suggestPin />

      {sections.map((section) => (
        <View key={section.title} style={styles.section}>
          <Text style={styles.sectionTitle}>{section.title}</Text>
          <View style={styles.sectionCard}>
            {section.items.map((item, index) => {
              const embedded = split && item.detail !== undefined
              const isSelected = embedded && item.detail === selected
              return (
                <TouchableOpacity
                  key={item.label}
                  style={[
                    styles.menuItem,
                    index < section.items.length - 1 && styles.menuItemBorder,
                    isSelected && { backgroundColor: colors.primaryLight },
                    item.placeholder && styles.placeholderItem,
                  ]}
                  disabled={item.placeholder}
                  onPress={
                    item.placeholder
                      ? undefined
                      : item.onPress
                      ? item.onPress
                      : embedded
                      ? () => selectDetail(item.detail as DetailKey)
                      : item.route
                      ? () => router.push(item.route as any)
                      : undefined
                  }
                  accessibilityLabel={item.label}
                  accessibilityHint={item.subtitle}
                  accessibilityRole="button"
                  accessibilityState={
                    item.placeholder ? { disabled: true } : embedded ? { selected: isSelected } : undefined
                  }
                >
                  <View style={styles.menuItemContent}>
                    <Text
                      style={[
                        styles.menuItemLabel,
                        item.destructive && styles.destructiveLabel,
                      ]}
                    >
                      {item.label}
                    </Text>
                    {item.subtitle ? (
                      <Text style={styles.menuItemSubtitle} numberOfLines={1}>
                        {item.subtitle}
                      </Text>
                    ) : null}
                  </View>
                  {item.route && !embedded && (
                    <Ionicons
                      name="chevron-forward"
                      size={16}
                      color={colors.textDisabled}
                      accessibilityElementsHidden
                    />
                  )}
                </TouchableOpacity>
              )
            })}
          </View>
        </View>
      ))}
    </>
  )

  const detailScreens: Record<DetailKey, React.ReactElement> = {
    profile: <ProfileScreen />,
    household: <HouseholdSettingsScreen />,
    notifications: <NotificationPreferencesScreen key={notificationsKey} />,
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top']}>
      {/* One tree at every width so rotation / Split View never unmounts the panes. */}
      <TwoPane
        masterWidth={MASTER_WIDTH}
        master={
          <ScreenContainer variant="list">
            <ScrollView
              style={styles.container}
              contentContainerStyle={styles.contentInset}
              keyboardShouldPersistTaps="handled"
            >
              <SplitAware>{renderMenu}</SplitAware>
            </ScrollView>
          </ScreenContainer>
        }
        detail={
          <View style={styles.detail}>
            {visited.map((key) => (
              <View key={key} style={key === selected ? styles.detailBody : styles.detailHidden}>
                {detailScreens[key]}
              </View>
            ))}
          </View>
        }
      />
      <MemberPickerSheet visible={showMemberPicker} onClose={() => setShowMemberPicker(false)} />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  // Side padding comes from ScreenContainer.
  contentInset: {
    paddingVertical: 20,
    paddingBottom: 24,
  },
  detail: {
    flex: 1,
  },
  detailBody: {
    flex: 1,
  },
  detailHidden: {
    display: 'none',
  },
  screenTitle: {
    fontSize: 28,
    fontWeight: '700',
    marginBottom: 20,
  },
  section: {
    marginBottom: 20,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: '#888',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 8,
    marginLeft: 4,
  },
  sectionCard: {
    backgroundColor: '#fff',
    borderRadius: 12,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    minHeight: 52,
  },
  menuItemBorder: {
    borderBottomWidth: 1,
    borderBottomColor: '#f0f0f0',
  },
  menuItemContent: {
    flex: 1,
  },
  menuItemLabel: {
    fontSize: 16,
    fontWeight: '500',
    color: '#1a1a1a',
  },
  destructiveLabel: {
    color: '#DC2626',
  },
  menuItemSubtitle: {
    fontSize: 13,
    color: '#888',
    marginTop: 2,
  },
  placeholderItem: {
    opacity: 0.5,
  },
})
