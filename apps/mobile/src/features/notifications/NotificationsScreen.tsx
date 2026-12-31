import { useDetailBack } from '../../ui/NavigationPage';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { AttentionItem, AttentionSnapshot } from '@hi-harness/contracts';
import { useTheme } from '../../theme/theme';
import { useLocale } from '../../i18n/locale';
import { useConnection } from '../../session/connection-manager';
import { useChatCoordinator } from '../../session/chat-coordinator';
import {
  AppBar,
  Button,
  Divider,
  EmptyState,
  ErrorState,
  IconButton,
  ListRow,
  LoadingState,
  Screen,
  SectionHeader,
  UnderlineTabs,
} from '../../ui';

function formatNotifTime(iso: string, isZh: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const timeStr = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  ) {
    return timeStr;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return isZh ? `昨天 ${timeStr}` : `Yesterday at ${timeStr}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()} ${timeStr}`;
}

export function NotificationsScreen({
  onOpenDrawer,
  onOpenGoalChat,
  onOpenConversation,
  onOpenGoalDetails,
}: {
  onOpenDrawer(): void;
  onOpenGoalChat(goalId: string, title?: string): void;
  onOpenConversation(conversationId: string, title?: string): void;
  onOpenGoalDetails(goalId: string): void;
}) {
  const { theme } = useTheme();
  const { language, t } = useLocale();
  const isZh = language === 'zh-CN';
  const { session } = useConnection();
  const { client, refreshWorkspaceLists } = useChatCoordinator();

  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const [items, setItems] = useState<AttentionItem[]>([]);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [markReadError, setMarkReadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<AttentionItem | null>(null);
  const [locallySeen, setLocallySeen] = useState<Record<string, true>>({});

  const loadNotifications = useCallback(
    async (isRefresh = false) => {
      if (!session) {
        setLoading(false);
        setRefreshing(false);
        setLoadError(t('common.loadError'));
        return;
      }
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setLoadError(null);
      try {
        const snap = (await session.transport.request('/v1/notifications')) as AttentionSnapshot;
        setItems([...(snap.items ?? [])]);
        setHasLoaded(true);
      } catch (error) {
        setLoadError(
          error instanceof Error && error.message ? error.message : t('common.loadError'),
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [session, t],
  );

  useEffect(() => {
    void loadNotifications(false);
  }, [loadNotifications]);

  const markItemSeen = useCallback(
    async (item: AttentionItem) => {
      if (!session) return;
      setMarkReadError(null);
      if (!item.messageId || !client) {
        try {
          await session.transport.request('/v1/outputs/presence', 'POST', {
            deviceId: session.profile.deviceId,
            observedAt: Date.now(),
            foreground: true,
            active: true,
            conversationId: item.conversationId,
          });
        } catch {
          // Non-blocking presence update for items without a persisted messageId
        }
        return;
      }

      setLocallySeen((prev) => ({ ...prev, [item.key]: true }));
      try {
        await client.markNotificationsRead(item.conversationId, [item.messageId]);
        setItems((prev) =>
          prev.map((entry) => (entry.key === item.key ? { ...entry, seen: true } : entry)),
        );
        setSelected((prev) => (prev && prev.key === item.key ? { ...prev, seen: true } : prev));
        void refreshWorkspaceLists();
        void session.transport
          .request('/v1/outputs/presence', 'POST', {
            deviceId: session.profile.deviceId,
            observedAt: Date.now(),
            foreground: true,
            active: true,
            conversationId: item.conversationId,
          })
          .catch(() => {
            // Presence is supplementary; authoritative read receipt already persisted above.
          });
      } catch {
        setLocallySeen((prev) => {
          const next = { ...prev };
          delete next[item.key];
          return next;
        });
        setMarkReadError(t('notifications.markReadFailed'));
      }
    },
    [client, refreshWorkspaceLists, session, t],
  );

  const openDetail = (item: AttentionItem) => {
    setSelected(item);
    setMarkReadError(null);
    if (!item.seen && !locallySeen[item.key]) {
      void markItemSeen(item);
    }
  };

  const displaySourceLabel = (item: AttentionItem): string => {
    if (item.presentation?.conversationTitle) return item.presentation.conversationTitle;
    if (item.presentation?.source === 'main' || item.sourceLabel === '主聊') {
      return t('nav.mainChat');
    }
    return item.sourceLabel;
  };

  const displayTitle = (item: AttentionItem): string => {
    if (item.title === '主聊' && item.presentation?.source === 'main') {
      return t('nav.mainChat');
    }
    return item.title;
  };

  const closeDetail = () => {
    setSelected(null);
    setMarkReadError(null);
    void loadNotifications(true);
  };
  useDetailBack(selected ? closeDetail : null);
  if (selected) {
    const isGoal = Boolean(selected.goalId);
    const ctaLabel = selected.requiresAction
      ? t('notifications.reviewTask')
      : isGoal
        ? t('notifications.openGoalChat')
        : t('nav.mainChat');

    return (
      <Screen edges={['top', 'bottom']}>
        <AppBar
          title={t('notifications.details')}
          left={
            <IconButton
              icon="chevron-left"
              onPress={closeDetail}
              accessibilityLabel={t('common.back')}
            />
          }
        />
        {markReadError ? (
          <View
            style={[
              styles.inlineBanner,
              {
                backgroundColor: theme.colors.dangerSoft,
                borderBottomColor: theme.colors.border,
                paddingHorizontal: theme.spacing.lg,
                paddingVertical: theme.spacing.sm,
                gap: theme.spacing.sm,
              },
            ]}
          >
            <Text style={[theme.typography.meta, { color: theme.colors.danger, flex: 1 }]}>
              {markReadError}
            </Text>
            <Button
              label={t('common.retry')}
              size="pill-sm"
              variant="secondary"
              onPress={() => void markItemSeen(selected)}
            />
          </View>
        ) : null}
        <ScrollView contentContainerStyle={styles.detailScroll}>
          <Text style={[styles.detailHeading, { color: theme.colors.inkStrong }]}>
            {displayTitle(selected)}
          </Text>
          <Text style={[styles.detailMeta, { color: theme.colors.inkMuted }]}>
            {formatNotifTime(selected.createdAt, isZh)}
          </Text>
          <Text style={[styles.detailBody, { color: theme.colors.ink }]}>{selected.summary}</Text>

          <SectionHeader label={t('notifications.from')} />
          <ListRow
            title={displaySourceLabel(selected)}
            icon={isGoal ? 'target' : 'chat'}
            showChevron
            onPress={() => {
              if (selected.goalId) {
                onOpenGoalDetails(selected.goalId);
              } else {
                onOpenConversation(selected.conversationId, selected.sourceLabel);
              }
            }}
          />
        </ScrollView>

        <View style={[styles.bottomCtaBar, { borderTopColor: theme.colors.border }]}>
          <Button
            label={ctaLabel}
            variant="primary"
            fullWidth
            onPress={() => {
              if (selected.goalId) {
                onOpenGoalChat(
                  selected.goalId,
                  selected.presentation?.conversationTitle ?? selected.sourceLabel,
                );
              } else {
                onOpenConversation(
                  selected.conversationId,
                  selected.presentation?.conversationTitle ?? selected.sourceLabel,
                );
              }
            }}
          />
        </View>
      </Screen>
    );
  }

  const visible =
    tab === 'unread' ? items.filter((item) => !item.seen && !locallySeen[item.key]) : items;

  return (
    <Screen edges={['top', 'bottom']}>
      <AppBar
        title={t('notifications.title')}
        left={
          <IconButton icon="menu" onPress={onOpenDrawer} accessibilityLabel={t('common.menu')} />
        }
      />

      <UnderlineTabs<'all' | 'unread'>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'all', label: t('notifications.all') },
          { id: 'unread', label: t('notifications.unread') },
        ]}
      />

      {loadError && hasLoaded && items.length > 0 ? (
        <View
          style={[
            styles.inlineBanner,
            {
              backgroundColor: theme.colors.dangerSoft,
              borderBottomColor: theme.colors.border,
              paddingHorizontal: theme.spacing.lg,
              paddingVertical: theme.spacing.sm,
            },
          ]}
        >
          <Text style={[theme.typography.meta, { color: theme.colors.danger }]}>
            {t('common.refreshError')}
          </Text>
        </View>
      ) : null}

      {loading && !hasLoaded ? (
        <LoadingState />
      ) : loadError && !hasLoaded ? (
        <ErrorState
          message={loadError}
          onRetry={() => void loadNotifications(false)}
          refreshing={refreshing}
          onRefresh={() => void loadNotifications(true)}
        />
      ) : visible.length === 0 ? (
        <EmptyState
          icon="bell"
          title={tab === 'unread' ? t('notifications.emptyUnread') : t('notifications.empty')}
          refreshing={refreshing}
          onRefresh={() => void loadNotifications(true)}
        />
      ) : (
        <ScrollView
          contentContainerStyle={styles.listScroll}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadNotifications(true)}
            />
          }
        >
          {visible.map((item, idx) => {
            const isUnread = !item.seen && !locallySeen[item.key];
            return (
              <View key={item.key}>
                <Pressable
                  onPress={() => openDetail(item)}
                  style={({ pressed }) => [styles.notifRow, pressed && { opacity: 0.7 }]}
                >
                  <View style={styles.notifHeader}>
                    <View style={styles.notifSourceRow}>
                      {isUnread ? (
                        <View
                          style={[styles.unreadDot, { backgroundColor: theme.colors.calloutBar }]}
                        />
                      ) : null}
                      <Text
                        style={[styles.notifSource, { color: theme.colors.inkMuted }]}
                        numberOfLines={1}
                      >
                        {displaySourceLabel(item)}
                      </Text>
                    </View>
                    <Text style={[styles.notifTime, { color: theme.colors.inkMuted }]}>
                      {formatNotifTime(item.createdAt, isZh)}
                    </Text>
                  </View>
                  <Text style={[styles.notifTitle, { color: theme.colors.inkStrong }]}>
                    {displayTitle(item)}
                  </Text>
                  <Text
                    style={[styles.notifSummary, { color: theme.colors.inkSecondary }]}
                    numberOfLines={2}
                  >
                    {item.summary}
                  </Text>
                </Pressable>
                {idx < visible.length - 1 ? <Divider insetLeft={20} /> : null}
              </View>
            );
          })}
        </ScrollView>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  inlineBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  listScroll: { paddingBottom: 32 },
  notifRow: { paddingHorizontal: 20, paddingVertical: 16, gap: 4 },
  notifHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  notifSourceRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 },
  unreadDot: { width: 6, height: 6, borderRadius: 3 },
  notifSource: { fontSize: 12.5, flex: 1 },
  notifTime: { fontSize: 12 },
  notifTitle: { fontSize: 15, fontWeight: '600', lineHeight: 21 },
  notifSummary: { fontSize: 13.5, lineHeight: 19 },
  detailScroll: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 40 },
  detailHeading: { fontSize: 22, fontWeight: '700', lineHeight: 28, letterSpacing: -0.3 },
  detailMeta: { fontSize: 13, marginTop: 6 },
  detailBody: { fontSize: 15, lineHeight: 23, marginTop: 18, marginBottom: 14 },
  bottomCtaBar: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  emptyBox: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 96,
    gap: 12,
  },
  emptyText: { fontSize: 14 },
});
