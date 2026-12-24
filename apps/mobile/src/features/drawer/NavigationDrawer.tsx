import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { GestureDetector } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type {
  GoalSummary,
  SidechatFolder,
  SidechatSummary,
  SidechatWorkspace,
} from '@hi-harness/contracts';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { FolderSheet } from './FolderSheet';
import { RuntimeIcon } from '../chat/RuntimeIcon';
import {
  folderPaths,
  groupByFolder,
  matchesProject,
  type FolderNode,
} from '../chat/sidechat-folders';
import {
  projectsFor,
  projectFor,
  sidechatGroup,
  sidechatSource,
  sidechatKind,
} from '../chat/sidechats';
import {
  Divider,
  HaiAvatar,
  InitialAvatar,
  IconButton,
  ListRow,
  MobileIcon,
  SectionHeader,
} from '../../ui';
import { useChatCoordinator, type ActiveChatTarget } from '../../session/chat-coordinator';
import { useConnection } from '../../session/connection-manager';
import { RemoteStatusDot } from '../connection/RemoteStatusDot';
import { methodLabel } from '../connection/SavedLogins';
import type { useDrawerMotion } from './useDrawerMotion';

export type DrawerDestination =
  | 'main-chat'
  | 'work'
  | 'notifications'
  | 'settings'
  | 'account'
  | 'workbench';

export function NavigationDrawer({
  motion,
  activeDestination,
  activeChatTarget,
  goals,
  sidechats,
  unreadNotifications,
  onClose,
  onSelectDestination,
  onSelectGoalChat,
  onSelectSidechat,
  onNewSidechat,
  onOpenSidechatActions,
}: {
  motion: ReturnType<typeof useDrawerMotion>;
  activeDestination: DrawerDestination;
  activeChatTarget: ActiveChatTarget;
  goals: readonly GoalSummary[];
  sidechats: SidechatWorkspace | null;
  unreadNotifications: number;
  onClose: () => void;
  onSelectDestination: (destination: DrawerDestination) => void;
  onSelectGoalChat: (goal: GoalSummary) => void;
  onSelectSidechat: (session: SidechatSummary) => void;
  onNewSidechat: (folderId?: string) => void;
  onOpenSidechatActions: (session: SidechatSummary) => void;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const insets = useSafeAreaInsets();
  const { progress, drawerWidth, visible, closeGesture } = motion;
  const { session, activeProfile, isOfflineBrowsing, isNetworkOnline } = useConnection();
  const { syncState, refreshWorkspaceLists, client, loadMoreSidechats, sidechatPaging } =
    useChatCoordinator();
  const profile = session?.profile ?? activeProfile;
  const account = profile?.accountName || profile?.accountEmail || t('connect.account');
  const [goalsCollapsed, setGoalsCollapsed] = useState(false);
  const [sideChatsCollapsed, setSideChatsCollapsed] = useState(false);
  const [shelves, setShelves] = useState({ external: false, settled: false, archived: false });
  const [projectId, setProjectId] = useState<string>();
  const [folderSheet, setFolderSheet] = useState<SidechatFolder | null>();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const paths = useMemo(() => folderPaths(sidechats?.folders ?? []), [sidechats?.folders]);
  const height = useRef(0);
  const scroll = useRef<ScrollView>(null);
  const body = useRef<View>(null);
  const currentRow = useRef<View>(null);
  const backdropStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
  const drawerStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: (progress.value - 1) * drawerWidth }],
  }));
  const target = activeDestination === 'main-chat' ? activeChatTarget : null;
  const current =
    target?.kind === 'conversation'
      ? sidechats?.sessions.find((s) => s.conversationId === target.conversationId)
      : undefined;
  const group = current && sidechatGroup(current);
  const projects = useMemo(() => projectsFor(sidechats), [sidechats]);
  const currentFolder = current?.folderId;
  const project = projects.find((p) => p.id === projectId);
  // A thread reached via the main chat or a new draft may be outside the previous filter.
  const hiddenTarget = current && !matchesProject(current, project, paths);
  useEffect(() => {
    if (hiddenTarget) setProjectId(undefined);
  }, [current?.conversationId, currentFolder]);
  const currentShelf = group === 'working' || group === 'active' ? 'main' : group;
  useEffect(() => {
    if (!visible) return;
    if (currentFolder && currentShelf) {
      const path = paths.get(currentFolder);
      if (path)
        setExpanded((old) => new Set([...old, ...path.map((f) => currentShelf + ':' + f.id)]));
    }
  }, [visible, currentFolder, currentShelf, current?.conversationId]);
  useEffect(() => {
    if (!visible) return;
    if (target?.kind === 'goal') setGoalsCollapsed(false);
    if (target?.kind === 'conversation') {
      setSideChatsCollapsed(false);
      if (group && group !== 'working' && group !== 'active')
        setShelves((v) => ({ ...v, [group]: true }));
    }
  }, [visible, target, group]);
  const revealCurrent = () => {
    if (body.current && currentRow.current) {
      currentRow.current.measureLayout(body.current, (_, y, _width, h) => {
        if (height.current && y + h > height.current)
          scroll.current?.scrollTo({ y: Math.max(0, y - 80), animated: false });
      });
    }
  };

  if (!visible) return null;
  const sessions = sidechats?.sessions ?? [];
  const currentProject = sidechats?.folders.find((f) => f.id === project?.id);
  const main = groupByFolder(
    paths,
    [
      ...sessions.filter((s) => sidechatGroup(s) === 'working'),
      ...sessions.filter((s) => sidechatGroup(s) === 'active'),
    ],
    project,
    true,
  );
  const more = (archived: boolean) => {
    const state = sidechatPaging[archived ? 'archived' : 'active'];
    if (!client || (!state.cursor && !state.failed)) return null;
    return (
      <ListRow
        compact
        title={
          state.pending
            ? t('common.loading')
            : state.failed
              ? t('common.retry')
              : t(archived ? 'chat.sidechat.moreArchived' : 'chat.sidechat.more')
        }
        subtitle={
          state.failed ? t(archived ? 'chat.sidechat.archiveError' : 'common.loadError') : undefined
        }
        onPress={state.pending ? undefined : () => void loadMoreSidechats(archived)}
      />
    );
  };
  const renderChat = (item: SidechatSummary) => {
    const selected = item.conversationId === current?.conversationId;
    const status =
      item.status === 'attention'
        ? t('chat.sidechat.attention')
        : item.status === 'running'
          ? t('chat.sidechat.working')
          : item.status === 'review' && !item.autoSettled
            ? t('chat.sidechat.review')
            : item.status === 'done'
              ? t('chat.completed')
              : undefined;
    const subtitle = [
      sidechatSource(item, sidechats),
      status,
      !project && !item.folderId && projectFor(item, projects)?.name,
    ]
      .filter(Boolean)
      .join(' · ');
    return (
      <View
        key={item.conversationId}
        ref={selected ? currentRow : undefined}
        onLayout={selected ? revealCurrent : undefined}
        collapsable={false}
      >
        <ListRow
          compact
          title={item.title || t('chat.sidechat.untitled')}
          subtitle={subtitle}
          leading={<RuntimeIcon kind={sidechatKind(item, sidechats)} status={item.status} />}
          active={selected}
          onPress={() => onSelectSidechat(item)}
          trailing={
            !item.external &&
            client && (
              <IconButton
                icon="more"
                size={17}
                color={theme.colors.inkMuted}
                accessibilityLabel={
                  t(item.archived ? 'chat.sidechat.archivedActions' : 'chat.sidechat.actions') +
                  ' · ' +
                  item.title
                }
                onPress={() => onOpenSidechatActions(item)}
              />
            )
          }
        />
      </View>
    );
  };
  const folderActions = (folder: SidechatFolder) =>
    client ? (
      <IconButton
        icon="more"
        size={17}
        color={theme.colors.inkMuted}
        accessibilityLabel={t('chat.sidechat.folderActions') + ' · ' + folder.name}
        onPress={() => setFolderSheet(folder)}
      />
    ) : null;
  function tree(node: FolderNode, section: string, depth = 0): ReactNode {
    return (
      <>
        {node.children.map((child) => {
          const f = child.folder!;
          const key = section + ':' + f.id;
          const open = expanded.has(key);
          return (
            <View key={key}>
              <ListRow
                compact
                icon="folder"
                title={f.name}
                expanded={open}
                trailingText={String(child.count)}
                trailing={section === 'main' ? folderActions(f) : null}
                onPress={() =>
                  setExpanded((prev) => {
                    const next = new Set(prev);
                    if (open) next.delete(key);
                    else next.add(key);
                    return next;
                  })
                }
              />
              {open && (
                <View style={{ paddingLeft: depth < 3 ? 12 : 0 }}>
                  {tree(child, section, depth + 1)}
                  {!child.count && !child.children.length && (
                    <ListRow compact title={t('chat.sidechat.empty')} />
                  )}
                </View>
              )}
            </View>
          );
        })}
        {node.items.map(renderChat)}
      </>
    );
  }

  return (
    <GestureDetector gesture={closeGesture}>
      <View
        style={StyleSheet.absoluteFill}
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
      >
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: theme.colors.backdrop },
            backdropStyle,
          ]}
        >
          <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />
        </Animated.View>
        <Animated.View
          style={[
            styles.drawer,
            {
              width: drawerWidth,
              backgroundColor: theme.colors.drawerCanvas,
              paddingTop: insets.top + 4,
              paddingBottom: Math.max(insets.bottom, 12),
            },
            drawerStyle,
          ]}
        >
          <View style={styles.brandRow}>
            <HaiAvatar size={27} />
            <Text style={[theme.typography.title, styles.flex, { color: theme.colors.inkStrong }]}>
              {t('brand')}
            </Text>
            <IconButton
              icon="sidebar-close"
              accessibilityLabel={t('nav.closeDrawer')}
              size={19}
              onPress={onClose}
            />
          </View>
          <ListRow
            compact
            icon="chat"
            title={t('nav.mainChat')}
            active={target?.kind === 'main'}
            onPress={() => onSelectDestination('main-chat')}
          />
          <ListRow
            compact
            icon="work"
            title={t('nav.work')}
            active={activeDestination === 'work'}
            onPress={() => onSelectDestination('work')}
          />
          <ListRow
            compact
            icon="bell"
            title={t('nav.notifications')}
            trailingText={unreadNotifications > 0 ? String(unreadNotifications) : undefined}
            active={activeDestination === 'notifications'}
            onPress={() => onSelectDestination('notifications')}
          />
          <Divider />
          <ScrollView
            ref={scroll}
            onLayout={(e) => {
              height.current = e.nativeEvent.layout.height;
              revealCurrent();
            }}
            style={styles.flex}
            contentContainerStyle={{ paddingBottom: 14 }}
            directionalLockEnabled
          >
            <View ref={body} collapsable={false}>
              {goals.length > 0 && (
                <>
                  <SectionHeader
                    label={t('nav.goalChats')}
                    collapsible
                    collapsed={goalsCollapsed}
                    onToggleCollapse={() => setGoalsCollapsed((v) => !v)}
                  />
                  {!goalsCollapsed &&
                    goals.map((goal) => {
                      const selected = target?.kind === 'goal' && target.goalId === goal.goalId;
                      return (
                        <View
                          key={goal.goalId}
                          ref={selected ? currentRow : undefined}
                          onLayout={selected ? revealCurrent : undefined}
                          collapsable={false}
                        >
                          <ListRow
                            title={goal.title}
                            compact
                            active={selected}
                            onPress={() => onSelectGoalChat(goal)}
                          />
                        </View>
                      );
                    })}
                </>
              )}
              <SectionHeader
                label={t('nav.sideChats')}
                collapsible
                collapsed={sideChatsCollapsed}
                onToggleCollapse={() => setSideChatsCollapsed((v) => !v)}
                onAdd={() => onNewSidechat(project?.virtual ? undefined : project?.id)}
                addAccessibilityLabel={t('chat.sidechat.new')}
              />
              {!sideChatsCollapsed && (
                <>
                  {(client || projects.length > 0) && (
                    <ListRow
                      compact
                      icon="folder"
                      title={project?.name ?? t('chat.sidechat.projects')}
                      showChevron
                      trailing={currentProject ? folderActions(currentProject) : null}
                      onPress={() => setFolderSheet(null)}
                    />
                  )}
                  {sidechats?.pendingOrigins ? (
                    <ListRow
                      compact
                      title={t('common.retry')}
                      subtitle={t('chat.sidechat.unverified')}
                      onPress={() => void refreshWorkspaceLists()}
                    />
                  ) : null}
                  {!main.count && !main.children.length && (
                    <Text
                      style={[
                        theme.typography.subtext,
                        { padding: 12, color: theme.colors.inkMuted },
                      ]}
                    >
                      {t(sidechats ? 'chat.sidechat.empty' : 'common.empty')}
                    </Text>
                  )}
                  {tree(main, 'main')}
                  {more(false)}
                  {(['settled', 'external', 'archived'] as const).map((section) => {
                    const items = groupByFolder(
                      paths,
                      sessions.filter((item) => sidechatGroup(item) === section),
                      project,
                      false,
                    );
                    if (
                      !items.count &&
                      !(
                        section === 'archived' &&
                        (sidechatPaging.archived.cursor || sidechatPaging.archived.failed)
                      )
                    )
                      return null;
                    return (
                      <View key={section}>
                        <SectionHeader
                          label={
                            t(
                              section === 'archived'
                                ? 'nav.archived'
                                : section === 'external'
                                  ? 'chat.sidechat.external'
                                  : 'chat.sidechat.settled',
                            ) +
                            ' · ' +
                            items.count
                          }
                          collapsible
                          collapsed={!shelves[section]}
                          onToggleCollapse={() =>
                            setShelves((v) => ({ ...v, [section]: !v[section] }))
                          }
                        />
                        {shelves[section] && (
                          <>
                            {tree(items, section)}
                            {section === 'archived' && more(true)}
                          </>
                        )}
                      </View>
                    );
                  })}
                </>
              )}
            </View>
          </ScrollView>
          <Divider />
          {__DEV__ && (
            <ListRow
              icon="workbench"
              title={t('nav.workbench')}
              compact
              onPress={() => onSelectDestination('workbench')}
            />
          )}
          <View style={styles.footer}>
            <Pressable
              accessibilityRole="button"
              accessibilityHint={t('nav.switchAccount')}
              onPress={() => onSelectDestination('account')}
              style={({ pressed }) => [styles.profile, pressed && { opacity: 0.6 }]}
            >
              <InitialAvatar label={account} size={34} />
              <View style={styles.flex}>
                <View style={styles.line}>
                  <Text
                    numberOfLines={1}
                    style={[
                      theme.typography.bodyStrong,
                      { color: theme.colors.inkStrong, flexShrink: 1 },
                    ]}
                  >
                    {account}
                  </Text>
                  <MobileIcon name="chevron-down" size={14} color={theme.colors.inkMuted} />
                </View>
                <View style={styles.line}>
                  <RemoteStatusDot
                    state={isNetworkOnline && !isOfflineBrowsing ? syncState : 'disconnected'}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      theme.typography.meta,
                      styles.flex,
                      { color: theme.colors.inkSecondary },
                    ]}
                  >
                    {profile && [profile.hostName, t(methodLabel(profile, 'short'))].join(' · ')}
                  </Text>
                </View>
              </View>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => onSelectDestination('settings')}
              style={({ pressed }) => [styles.settings, pressed && { opacity: 0.6 }]}
            >
              <MobileIcon name="settings" size={18} color={theme.colors.ink} />
              <Text style={[theme.typography.subtext, { color: theme.colors.ink }]}>
                {t('nav.settings')}
              </Text>
            </Pressable>
          </View>
        </Animated.View>
        {folderSheet !== undefined && (
          <FolderSheet
            folder={folderSheet}
            paths={paths}
            projects={projects}
            selected={project}
            onSelect={(id) => {
              setProjectId(id);
              setFolderSheet(undefined);
            }}
            onNew={(id) => {
              setFolderSheet(undefined);
              onNewSidechat(id);
            }}
            onClose={() => setFolderSheet(undefined)}
          />
        )}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  drawer: { position: 'absolute', top: 0, bottom: 0, left: 0, paddingHorizontal: 10 },
  brandRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 6,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 6,
    paddingHorizontal: 6,
    gap: 8,
  },
  profile: { flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: 54, gap: 10 },
  settings: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: 6,
  },
  line: { flexDirection: 'row', alignItems: 'center', gap: 5 },
});
