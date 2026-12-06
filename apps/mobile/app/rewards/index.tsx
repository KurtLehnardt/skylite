import React, { useState } from 'react'
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  RefreshControl,
  Alert,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { getRepos } from '../../lib/db/client'
import { useHousehold } from '../../contexts/HouseholdContext'
import { useRewardsQuery, type Reward } from '../../hooks/queries/useRewardsQuery'
import { RewardCard } from '../../components/rewards/RewardCard'
import { RewardForm } from '../../components/rewards/RewardForm'
import { ParentalLock } from '../../components/ParentalLock'
import { isAdminMember } from '../../lib/pin-guard'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useAppTheme, MIN_TAP_TARGET } from '../../theme'
import { useContentStyle } from '../../components/layout/ScreenContainer'
import { useLayoutWidth } from '../../hooks/useLayoutWidth'
import { breakpoint as toBreakpoint, getColumns, maxContentWidth, sidePadding } from '../../lib/layout'

const GRID_GAP = 12

export default function RewardsScreen() {
  const { currentMember, members } = useHousehold()
  const { accent, colors } = useAppTheme()
  const insets = useSafeAreaInsets()
  const [listWidth, onListLayout] = useLayoutWidth()
  const pad = sidePadding(toBreakpoint(listWidth))
  const contentStyle = useContentStyle('wide')
  const available = Math.min(listWidth, maxContentWidth('wide')) - 2 * pad
  const cols = getColumns(available, 300, 3, GRID_GAP)
  const itemWidth = cols > 1 ? (available - GRID_GAP * (cols - 1)) / cols : undefined
  const { rewards, redemptions, starBalances, loading, refresh } = useRewardsQuery()
  const [refreshing, setRefreshing] = useState(false)
  // What the parental lock is guarding right now (null = lock closed).
  const [lockIntent, setLockIntent] = useState<
    { type: 'create' } | { type: 'decide'; id: string; action: 'approve' | 'reject' } | null
  >(null)
  const [showRewardForm, setShowRewardForm] = useState(false)
  const [redeeming, setRedeeming] = useState<string | null>(null)

  const myBalance = currentMember ? (starBalances[currentMember.id]?.balance ?? 0) : 0
  const isAdmin = isAdminMember(currentMember)
  // Admin actions go through the parental PIN (ParentalLock), and the role is
  // re-checked when each one runs, not only by hiding its buttons.
  const requestAdmin = (intent: NonNullable<typeof lockIntent>) => {
    if (isAdminMember(currentMember)) setLockIntent(intent)
  }

  // My redemption history
  const myRedemptions = currentMember
    ? redemptions.filter((r) => r.member_id === currentMember.id)
    : []

  const pendingRedemptions = redemptions.filter((r) => r.status === 'pending')
  const memberName = (id: string) => members.find((m) => m.id === id)?.name ?? 'Member'
  const rewardTitle = (id: string | null) => rewards.find((rw) => rw.id === id)?.title ?? 'Unknown Reward'

  const onRefresh = async () => {
    setRefreshing(true)
    await refresh()
    setRefreshing(false)
  }

  const handleRedeem = async (reward: Reward) => {
    if (!currentMember) return

    Alert.alert(
      'Redeem Reward',
      `Spend ${reward.star_cost} stars on "${reward.title}"?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Redeem',
          onPress: async () => {
            setRedeeming(reward.id)
            try {
              const repos = await getRepos()
              const res = await repos.rewards.redeem(reward.id, currentMember.id)
              if (res.ok) {
                Alert.alert('Success', `"${reward.title}" redeemed! Pending approval.`)
              } else if (res.reason === 'insufficient_stars') {
                Alert.alert('Insufficient Stars', `You need ${reward.star_cost} stars.`)
              } else {
                Alert.alert('Not Available', 'This reward is no longer available.')
              }
              await refresh()
            } catch (err) {
              Alert.alert('Error', err instanceof Error ? err.message : 'Could not redeem this reward.')
            }
            setRedeeming(null)
          },
        },
      ]
    )
  }

  const decide = async (id: string, action: 'approve' | 'reject') => {
    if (!currentMember || !isAdminMember(currentMember)) return
    try {
      const repos = await getRepos()
      const out =
        action === 'approve'
          ? await repos.redemptions.approve(id, currentMember.id)
          : await repos.redemptions.reject(id, currentMember.id)
      if (!out) Alert.alert('Already decided', 'This request is no longer pending.')
      await refresh()
    } catch (err) {
      Alert.alert('Error', err instanceof Error ? err.message : 'Could not update this request.')
    }
  }

  const statusColor = (status: string) => {
    switch (status) {
      case 'approved':
        return colors.success
      case 'rejected':
        return colors.danger
      default:
        return colors.warning
    }
  }

  const statusLabel = (status: string) => {
    switch (status) {
      case 'approved':
        return 'Approved'
      case 'rejected':
        return 'Rejected'
      default:
        return 'Pending'
    }
  }

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={accent} />
      </View>
    )
  }

  return (
    <View style={styles.container}>
      {/* Star Balance Header */}
      <View style={[styles.balanceHeader, { backgroundColor: accent }]}>
        <Text style={styles.balanceLabel}>Your Star Balance</Text>
        <View style={styles.balanceRow}>
          <Ionicons name="star" size={28} color={colors.gold} />
          <Text style={styles.balanceValue}>{myBalance}</Text>
        </View>
      </View>

      <View style={styles.listWrapper} onLayout={onListLayout}>
      <FlatList
        key={cols}
        numColumns={cols}
        columnWrapperStyle={cols > 1 ? styles.columnWrapper : undefined}
        data={rewards}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <View style={itemWidth ? { width: itemWidth } : styles.gridItemFull}>
          <RewardCard
            title={item.title}
            description={item.description}
            starCost={item.star_cost}
            imageUrl={item.image_url}
            currentBalance={myBalance}
            onRedeem={() => handleRedeem(item)}
            redeemDisabled={redeeming === item.id}
          />
          </View>
        )}
        contentContainerStyle={[contentStyle, styles.list, { paddingBottom: 100 + insets.bottom, paddingHorizontal: pad }]}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
        }
        ListHeaderComponent={
          rewards.length > 0 ? (
            <Text style={styles.sectionTitle}>Available Rewards</Text>
          ) : null
        }
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Text style={styles.emptyTitle}>No rewards yet</Text>
            <Text style={styles.emptySubtitle}>
              {isAdmin
                ? 'Create rewards to motivate your family!'
                : 'Ask a parent to create some rewards.'}
            </Text>
          </View>
        }
        ListFooterComponent={
          myRedemptions.length > 0 || (isAdmin && pendingRedemptions.length > 0) ? (
            <View style={styles.historySection}>
              {isAdmin && pendingRedemptions.length > 0 && (
                <View style={styles.approvalSection}>
                  <Text style={styles.sectionTitle}>Pending Approval</Text>
                  {pendingRedemptions.map((r) => (
                    <View key={r.id} style={styles.historyItem}>
                      <View style={styles.historyInfo}>
                        <Text style={styles.historyTitle}>{rewardTitle(r.reward_id)}</Text>
                        <Text style={styles.historyMeta}>
                          {memberName(r.member_id)} - {r.stars_spent} stars
                        </Text>
                      </View>
                      <View style={styles.decisionButtons}>
                        <TouchableOpacity
                          style={[styles.decisionButton, { backgroundColor: colors.success }]}
                          onPress={() => requestAdmin({ type: 'decide', id: r.id, action: 'approve' })}
                          accessibilityRole="button"
                          accessibilityLabel={`Approve ${rewardTitle(r.reward_id)} for ${memberName(r.member_id)}`}
                        >
                          <Text style={styles.decisionText}>Approve</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.decisionButton, { backgroundColor: colors.danger }]}
                          onPress={() => requestAdmin({ type: 'decide', id: r.id, action: 'reject' })}
                          accessibilityRole="button"
                          accessibilityLabel={`Reject ${rewardTitle(r.reward_id)} for ${memberName(r.member_id)}`}
                        >
                          <Text style={styles.decisionText}>Reject</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ))}
                </View>
              )}
              {myRedemptions.length > 0 && (
              <Text style={styles.sectionTitle}>Redemption History</Text>
              )}
              {myRedemptions.map((r) => {
                const reward = rewards.find((rw) => rw.id === r.reward_id)
                return (
                  <View
                    key={r.id}
                    style={styles.historyItem}
                    accessible
                    accessibilityLabel={`${reward?.title ?? 'Reward'}, ${r.stars_spent} stars, ${statusLabel(r.status)}`}
                  >
                    <View style={styles.historyInfo}>
                      <Text style={styles.historyTitle}>
                        {reward?.title ?? 'Unknown Reward'}
                      </Text>
                      <Text style={styles.historyMeta}>
                        {r.stars_spent} stars - {new Date(r.created_at).toLocaleDateString()}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.statusBadge,
                        { backgroundColor: statusColor(r.status) + '20' },
                      ]}
                    >
                      <Text style={[styles.statusText, { color: statusColor(r.status) }]}>
                        {statusLabel(r.status)}
                      </Text>
                    </View>
                  </View>
                )
              })}
            </View>
          ) : null
        }
      />
      </View>

      {/* Admin: Create Reward */}
      {isAdmin && (
        <View
          style={[styles.createWrapper, { bottom: insets.bottom + 24, paddingHorizontal: pad }]}
          pointerEvents="box-none"
        >
          <TouchableOpacity
            style={[styles.createButton, { backgroundColor: accent, shadowColor: accent }]}
            onPress={() => requestAdmin({ type: 'create' })}
            accessibilityLabel="Create a new reward"
            accessibilityRole="button"
          >
            <Text style={styles.createButtonText}>+ Create Reward</Text>
          </TouchableOpacity>
        </View>
      )}

      <ParentalLock
        visible={lockIntent !== null}
        title="Admin Action"
        onUnlock={() => {
          const intent = lockIntent
          setLockIntent(null)
          if (!isAdminMember(currentMember)) return
          if (intent?.type === 'create') setShowRewardForm(true)
          else if (intent?.type === 'decide') void decide(intent.id, intent.action)
        }}
        onCancel={() => setLockIntent(null)}
      />

      <RewardForm
        visible={showRewardForm}
        onClose={() => setShowRewardForm(false)}
        onSaved={refresh}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f8f9fa',
  },
  centered: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  balanceHeader: {
    paddingHorizontal: 20,
    paddingVertical: 24,
    alignItems: 'center',
  },
  balanceLabel: {
    fontSize: 14,
    color: 'rgba(255,255,255,0.8)',
    fontWeight: '500',
  },
  balanceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
  },
  balanceValue: {
    fontSize: 36,
    fontWeight: '800',
    color: '#fff',
  },
  listWrapper: {
    flex: 1,
  },
  list: {
    paddingVertical: 20,
  },
  columnWrapper: {
    gap: GRID_GAP,
  },
  gridItemFull: {
    flex: 1,
  },
  sectionTitle: {
    fontSize: 17,
    fontWeight: '700',
    marginBottom: 12,
    color: '#333',
  },
  emptyState: {
    alignItems: 'center',
    paddingVertical: 60,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '600',
    color: '#333',
    marginBottom: 8,
  },
  emptySubtitle: {
    fontSize: 14,
    color: '#888',
    textAlign: 'center',
    paddingHorizontal: 40,
  },
  historySection: {
    marginTop: 24,
  },
  approvalSection: {
    marginBottom: 24,
  },
  decisionButtons: {
    flexDirection: 'row',
    gap: 8,
  },
  decisionButton: {
    paddingHorizontal: 14,
    borderRadius: 8,
    minHeight: MIN_TAP_TARGET,
    justifyContent: 'center',
  },
  decisionText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '600',
  },
  historyItem: {
    backgroundColor: '#fff',
    borderRadius: 10,
    padding: 14,
    marginBottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  historyInfo: {
    flex: 1,
  },
  historyTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: '#333',
  },
  historyMeta: {
    fontSize: 12,
    color: '#888',
    marginTop: 2,
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  statusText: {
    fontSize: 12,
    fontWeight: '600',
  },
  createWrapper: {
    position: 'absolute',
    left: 0,
    right: 0,
    paddingHorizontal: 20,
    alignItems: 'center',
  },
  createButton: {
    width: '100%',
    maxWidth: 480,
    padding: 16,
    borderRadius: 12,
    alignItems: 'center',
    minHeight: 52,
    justifyContent: 'center',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 6,
  },
  createButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
})
