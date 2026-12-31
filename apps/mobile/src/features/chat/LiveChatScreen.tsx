import { iosPushModule } from '../../session/ios-push';
import { syncDelivered } from '../../session/push-inbox';
import { selectRuntimeModel } from '@hi-harness/contracts/model';
import { harnessName, projectsFor, projectFor, sidechatSource } from './sidechats';
import { GestureDetector, type PanGesture } from 'react-native-gesture-handler';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import type {
  ChatMessage,
  ChatProfile,
  ConversationArtifact,
  ConversationRun,
  MessageQuoteInput,
  MessageReference,
  RuntimePermission,
} from '@hi-harness/contracts';
import { useLocale } from '../../i18n/locale';
import { useChatCoordinator } from '../../session/chat-coordinator';
import { useConnection } from '../../session/connection-manager';
import { useTheme } from '../../theme/theme';
import {
  AppBar,
  AppBottomSheet,
  IconButton,
  ListRow,
  MobileIcon,
  Screen,
  UnderlineTabs,
} from '../../ui';
import { SwitchLoginButton } from '../connection/SwitchLoginButton';
import { RemoteStatusDot } from '../connection/RemoteStatusDot';
import { ImageVisibilityContext } from './ChatImage';
import { Composer, type PendingAttachmentChip } from './Composer';
import { ComputerUseWindow } from './ComputerUseWindow';
import { MessageList, type MessageListHandle } from './MessageList';
import { PermissionPickerSheet } from './PermissionPickerSheet';
import { RunStepsBottomSheet } from './RunStepsTimeline';
import { ReferenceChatSheet } from './SidechatSheets';
import {
  derivePendingApprovals,
  deriveRunHistory,
  deriveRunSteps,
  deriveStreamingText,
  formatDetailedTime,
  harnessSubtitle,
  visibleChatMessages,
} from './chat-projection';

export type { PendingAttachmentChip } from './Composer';

export function LiveChatScreen({
  readOnly,
  covered,
  onOpenDrawer,
  openGesture,
  onNewSidechat,
  onOpenSchedules,
  onOpenArtifact,
  onPickPhoto,
  onPickFile,
  pendingAttachments = [],
  onRemovePendingAttachment,
  uploadingAttachment = false,
  uploadError = null,
}: {
  readOnly: boolean;
  covered: boolean;
  onOpenDrawer(): void;
  openGesture: PanGesture;
  onNewSidechat(folderId?: string): void;
  onOpenSchedules?(): void;
  onOpenArtifact?(conversationId: string, artifact: ConversationArtifact): void;
  onPickPhoto?(): void;
  onPickFile?(): void;
  pendingAttachments?: readonly PendingAttachmentChip[];
  onRemovePendingAttachment?(attachmentId: string): void;
  uploadingAttachment?: boolean;
  uploadError?: string | null;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const { session, isOfflineBrowsing, isNetworkOnline, retryLastConnection } = useConnection();
  const {
    client,
    target,
    sidechats,
    openConversation,
    snapshot,
    loading,
    loadingEarlier,
    syncState,
    chatError,
    profiles,
    models,
    draft,
    optimisticSends,
    failedSends,
    setDraft,
    refreshCurrentChat,
    loadEarlierMessages,
    sendMessage,
    retryFailedSend,
    dismissFailedSend,
    steerRun,
    interruptRun,
    respondApproval,
    respondUserInput,
    selectRuntime,
    fetchRunDetail,
    loadReferenceSources,
    listReferenceSessions,
    prepareReference,
  } = useChatCoordinator();

  const messageListRef = useRef<MessageListHandle>(null);
  const [actionMessage, setActionMessage] = useState<ChatMessage | null>(null);
  const [activeQuote, setActiveQuote] = useState<{
    input: MessageQuoteInput;
    previewText: string;
  } | null>(null);
  const [references, setReferences] = useState<MessageReference[]>([]);

  const [imageOpen, setImageOpen] = useState(false);
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [refSheetOpen, setRefSheetOpen] = useState(false);
  const [optionsSheetOpen, setOptionsSheetOpen] = useState(false);
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [harnessSheetOpen, setHarnessSheetOpen] = useState(false);
  const [switchingProfile, setSwitchingProfile] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [permissionSheetOpen, setPermissionSheetOpen] = useState(false);
  const [artifactsSheetOpen, setArtifactsSheetOpen] = useState(false);

  const [historyScope, setHistoryScope] = useState<'human' | 'all' | null>(null);
  const [stepsRunId, setStepsRunId] = useState<string | undefined>(undefined);
  const stepsSheetOpen = Boolean(historyScope || stepsRunId);
  const [stepsConversationId, setStepsConversationId] = useState<string | undefined>(undefined);
  const [runDetail, setRunDetail] = useState<ConversationRun | null>(null);
  const [loadingRunDetail, setLoadingRunDetail] = useState(false);

  const [submittingComposer, setSubmittingComposer] = useState(false);
  const [submittingApproval, setSubmittingApproval] = useState(false);
  const [submittingInput, setSubmittingInput] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 2400);
  }, []);

  useEffect(() => {
    if (uploadError) {
      showToast(uploadError);
    }
  }, [showToast, uploadError]);

  const visibleMessages = useMemo(() => visibleChatMessages(snapshot), [snapshot]);
  const pendingApprovals = useMemo(() => derivePendingApprovals(snapshot), [snapshot]);
  const streamingText = useMemo(() => deriveStreamingText(snapshot), [snapshot]);
  const isRunning = Boolean(
    snapshot && ['queued', 'starting', 'running', 'awaiting_approval'].includes(snapshot.status),
  );

  const activeAgent = useMemo(
    () => session?.agents.find((a) => a.agentId === session.agentId),
    [session],
  );
  const assistantDisplayName =
    activeAgent?.name && activeAgent.name !== 'hi bot' ? activeAgent.name : t('assistantName');

  const headerTitle = useMemo(() => {
    if (target.kind === 'main') return t('nav.mainChat');
    if (target.kind === 'goal') return target.title || snapshot?.title || t('nav.goalChats');
    return snapshot?.title || target.title || t('nav.sideChats');
  }, [snapshot?.title, t, target]);

  const currentThread =
    target.kind === 'conversation'
      ? sidechats?.sessions.find((s) => s.conversationId === target.conversationId)
      : undefined;
  const project = currentThread && projectFor(currentThread, projectsFor(sidechats));
  const sideChat = snapshot?.purpose === 'history' || !!currentThread;
  const sourceName = currentThread
    ? sidechatSource(currentThread, sidechats)
    : snapshot?.kind && harnessName(snapshot.kind);
  const threadSubtitle = sideChat
    ? [project?.name, sourceName].filter(Boolean).join(' · ')
    : undefined;
  const activePermission: RuntimePermission = snapshot?.permission ?? 'auto';
  const activeModelLabel = snapshot?.model?.id || snapshot?.kind || 'default';
  const activeProfileKind = snapshot?.kind ?? profiles[0]?.kind ?? 'codex';

  const openRunSteps = useCallback(
    (runId?: string, conversationId?: string) => {
      const rid = runId ?? snapshot?.runId;
      if (!rid) return;
      setStepsRunId(rid);
      setStepsConversationId(conversationId);
      setRunDetail(null);
      setLoadingRunDetail(true);
    },
    [snapshot?.runId],
  );

  const closeRunSteps = () => {
    setStepsRunId(undefined);
    setStepsConversationId(undefined);
    setRunDetail(null);
    setLoadingRunDetail(false);
  };

  useEffect(() => {
    if (!loadingRunDetail || !stepsRunId) return;
    let current = true;
    void fetchRunDetail(stepsRunId, stepsConversationId).then((detail) => {
      if (!current) return;
      setRunDetail(detail);
      setLoadingRunDetail(false);
    });
    return () => {
      current = false;
    };
  }, [loadingRunDetail, stepsRunId, stepsConversationId, fetchRunDetail]);

  const conversationId = snapshot?.conversationId;
  const showArtifact = useCallback(
    (artifact: ConversationArtifact) => {
      if (conversationId) onOpenArtifact?.(conversationId, artifact);
    },
    [conversationId, onOpenArtifact],
  );
  const markRead = useCallback(
    async (ids: string[]) => {
      if (client && conversationId && session) {
        await client.markNotificationsRead(conversationId, ids);
        syncDelivered(session);
      }
    },
    [client, conversationId, session],
  );
  const chatVisible =
    !covered &&
    !imageOpen &&
    !actionMessage &&
    !addSheetOpen &&
    !refSheetOpen &&
    !optionsSheetOpen &&
    !modelSheetOpen &&
    !harnessSheetOpen &&
    !permissionSheetOpen &&
    !artifactsSheetOpen &&
    !stepsSheetOpen;

  useEffect(() => {
    if (!session || !chatVisible || !conversationId || isOfflineBrowsing || !isNetworkOnline)
      return;
    const native = iosPushModule();
    if (!native) return;
    const id = session.profile.deviceId;
    const warn = () => console.warn('Could not update the visible chat for notifications');
    void native.setVisibleChat(id, conversationId).catch(warn);
    return () => {
      void native.setVisibleChat(id, null).catch(warn);
    };
  }, [session, chatVisible, conversationId, isOfflineBrowsing, isNetworkOnline]);
  const history = useMemo(
    () => (historyScope && snapshot ? deriveRunHistory(snapshot, historyScope, t) : []),
    [historyScope, snapshot, t],
  );
  const derivedSteps = useMemo(
    () => (stepsRunId ? deriveRunSteps(snapshot, runDetail, stepsRunId, t) : []),
    [runDetail, snapshot, stepsRunId, t],
  );

  const handleSend = async () => {
    if (submittingComposer) return;
    const trimmed = draft.trim();
    const attachmentIds = pendingAttachments.map((a) => a.attachmentId);
    if (!trimmed && attachmentIds.length === 0) return;

    const prevQuote = activeQuote;
    const prevRefs = references;
    setSubmittingComposer(true);
    setDraft('');
    setActiveQuote(null);
    setReferences([]);
    for (const att of pendingAttachments) {
      onRemovePendingAttachment?.(att.attachmentId);
    }
    messageListRef.current?.scrollToBottom(true);

    try {
      const ok = await sendMessage({
        text: trimmed,
        quote: prevQuote?.input,
        quotePreviewText: prevQuote?.previewText,
        references: prevRefs.length ? prevRefs : undefined,
        attachmentIds: attachmentIds.length ? attachmentIds : undefined,
      });
      if (!ok) {
        showToast(t('chat.sendFailed'));
      }
    } finally {
      setSubmittingComposer(false);
    }
  };

  const handleSteer = async () => {
    if (submittingComposer) return;
    const trimmed = draft.trim();
    if (!trimmed) return;
    setSubmittingComposer(true);
    try {
      const ok = await steerRun(trimmed);
      if (ok) {
        setDraft('');
        messageListRef.current?.scrollToBottom(true);
      } else {
        showToast(t('chat.sendFailed'));
      }
    } finally {
      setSubmittingComposer(false);
    }
  };

  const handleStop = async () => {
    if (submittingComposer) return;
    setSubmittingComposer(true);
    try {
      await interruptRun();
    } finally {
      setSubmittingComposer(false);
    }
  };

  const handlePermissionPick = async (permission: RuntimePermission) => {
    if (!snapshot) return;
    setPermissionSheetOpen(false);
    try {
      const ok = await selectRuntime({
        profileId: snapshot.profileId,
        model: snapshot.model ?? null,
        permission,
      });
      if (!ok) showToast(t('connect.failedGeneric'));
    } catch {
      showToast(t('connect.failedGeneric'));
    }
  };

  const handleHarnessPick = async (profile: ChatProfile) => {
    if (switchingProfile) return;
    setSwitchError(null);
    const harness = profile.profileId;
    if (profile.profileId === snapshot?.profileId) {
      setHarnessSheetOpen(false);
      showToast(t('chat.harnessCurrent', { harness }));
      return;
    }
    setSwitchingProfile(profile.profileId);
    try {
      const ok = await selectRuntime({
        profileId: profile.profileId,
        permission: snapshot?.permission ?? null,
      });
      if (!ok) {
        setSwitchError(t('chat.harnessFailed', { harness }));
        return;
      }
      setHarnessSheetOpen(false);
      showToast(t('chat.harnessSwitched', { harness }));
    } catch {
      setSwitchError(t('chat.harnessFailed', { harness }));
    } finally {
      setSwitchingProfile(null);
    }
  };

  const header = (
    <>
      <AppBar
        title={currentThread?.title || headerTitle}
        subtitle={threadSubtitle}
        titleLeading={
          <RemoteStatusDot
            state={isNetworkOnline && !isOfflineBrowsing ? syncState : 'disconnected'}
          />
        }
        titleDropdown={!readOnly}
        {...(!readOnly ? { onTitlePress: () => setOptionsSheetOpen(true) } : {})}
        left={
          <IconButton icon="menu" accessibilityLabel={t('common.menu')} onPress={onOpenDrawer} />
        }
        right={
          <IconButton
            icon="history"
            accessibilityLabel={t('chat.sheet.runHistory')}
            onPress={() => setHistoryScope('human')}
          />
        }
      />

      {isOfflineBrowsing || (!isNetworkOnline && syncState !== 'connected') ? (
        <View style={[styles.banner, { backgroundColor: theme.colors.drawerActive }]}>
          <MobileIcon name="wifi-off" size={14} color={theme.colors.calloutBar} />
          <Text style={[theme.typography.meta, styles.flex, { color: theme.colors.inkSecondary }]}>
            {t('connect.offlineBanner')}
          </Text>
          {isNetworkOnline && isOfflineBrowsing ? (
            <Pressable
              onPress={() => void retryLastConnection()}
              style={({ pressed }) => [styles.bannerRetryBtn, pressed && { opacity: 0.7 }]}
            >
              <Text
                style={[
                  theme.typography.meta,
                  { fontWeight: '600', color: theme.colors.inkStrong },
                ]}
              >
                {t('common.retry')}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : syncState === 'reconnecting' || (syncState === 'disconnected' && chatError) ? (
        <View style={[styles.banner, { backgroundColor: theme.colors.surfaceSubtle }]}>
          {syncState === 'reconnecting' && (
            <ActivityIndicator size="small" color={theme.colors.inkMuted} />
          )}
          <Text style={[theme.typography.meta, styles.flex, { color: theme.colors.inkMuted }]}>
            {t(syncState === 'reconnecting' ? 'connect.reconnectingBanner' : 'connect.offline')}
          </Text>
          <SwitchLoginButton compact />
        </View>
      ) : null}
    </>
  );

  return (
    <Screen edges={['top', 'bottom']} keyboardAvoiding header={header}>
      <ImageVisibilityContext.Provider value={setImageOpen}>
        <GestureDetector gesture={openGesture}>
          <View style={styles.flex}>
            <MessageList
              key={conversationId}
              conversationId={conversationId}
              activeRunId={isRunning ? snapshot?.runId : undefined}
              onRead={
                chatVisible &&
                !readOnly &&
                client &&
                conversationId &&
                !isOfflineBrowsing &&
                isNetworkOnline
                  ? markRead
                  : undefined
              }
              listRef={messageListRef}
              messages={visibleMessages}
              sidechats={target.kind === 'main' ? sidechats : undefined}
              onOpenSidechat={openConversation}
              artifacts={snapshot?.artifacts}
              optimisticSends={optimisticSends}
              failedSends={failedSends}
              assistantName={assistantDisplayName}
              loading={loading}
              error={chatError}
              onRetryLoad={() => void refreshCurrentChat()}
              hasEarlier={Boolean(snapshot?.hasEarlier)}
              loadingEarlier={loadingEarlier}
              onLoadEarlier={() => void loadEarlierMessages()}
              isRunning={isRunning && !readOnly}
              runStatus={snapshot?.status === 'awaiting_approval' ? 'awaiting_approval' : 'running'}
              streamingText={streamingText}
              pendingApprovals={pendingApprovals}
              submittingApproval={submittingApproval}
              onApprovalDecision={(approvalId, decision) => {
                setSubmittingApproval(true);
                void respondApproval(approvalId, decision)
                  .then(() =>
                    showToast(
                      decision === 'deny'
                        ? t('chat.approval.deniedNotice')
                        : t('chat.approval.approvedNotice'),
                    ),
                  )
                  .catch(() => showToast(t('connect.failedGeneric')))
                  .finally(() => setSubmittingApproval(false));
              }}
              userInputRequests={snapshot?.userInputRequests ?? []}
              submittingInput={submittingInput}
              onSubmitUserInput={(runId, requestId, answers) => {
                setSubmittingInput(true);
                void respondUserInput(runId, requestId, answers)
                  .catch(() => showToast(t('connect.failedGeneric')))
                  .finally(() => setSubmittingInput(false));
              }}
              onLongPressMessage={readOnly ? undefined : setActionMessage}
              onCopyMessage={(msg) => {
                void Clipboard.setStringAsync(msg.text);
                showToast(t('chat.copied'));
              }}
              onOpenArtifact={showArtifact}
              onViewSteps={openRunSteps}
              onRetryFailedSend={(id) => void retryFailedSend(id)}
              onDismissFailedSend={dismissFailedSend}
            />
            <ComputerUseWindow runId={snapshot?.runId} running={isRunning} onStop={handleStop} />
          </View>
        </GestureDetector>
      </ImageVisibilityContext.Provider>
      {toast ? (
        <View
          style={[
            styles.toastPill,
            { backgroundColor: theme.colors.primaryButton, borderRadius: theme.radius.pill },
          ]}
        >
          <Text style={[theme.typography.meta, { color: theme.colors.primaryButtonText }]}>
            {toast}
          </Text>
        </View>
      ) : null}

      {readOnly ? (
        <Text
          style={[
            theme.typography.subtext,
            { padding: 14, textAlign: 'center', color: theme.colors.inkMuted },
          ]}
        >
          {t('chat.sidechat.external')}
        </Text>
      ) : (
        <Composer
          dictationScope={conversationId}
          dictationPaused={!chatVisible}
          assistantName={assistantDisplayName}
          value={draft}
          onChangeText={setDraft}
          isRunning={isRunning}
          isOffline={
            isOfflineBrowsing || !snapshot || (!isNetworkOnline && syncState !== 'connected')
          }
          uploadingAttachment={uploadingAttachment}
          submitting={submittingComposer}
          activeQuote={activeQuote ? { previewText: activeQuote.previewText } : null}
          onClearQuote={() => setActiveQuote(null)}
          pendingAttachments={pendingAttachments}
          onRemovePendingAttachment={onRemovePendingAttachment}
          references={references}
          onRemoveReference={(idx) => setReferences((prev) => prev.filter((_, i) => i !== idx))}
          modelLabel={activeModelLabel}
          permission={activePermission}
          onOpenAdd={() => setAddSheetOpen(true)}
          onOpenModel={() => setModelSheetOpen(true)}
          onOpenPermission={() => setPermissionSheetOpen(true)}
          onSend={() => void handleSend()}
          onSteer={() => void handleSteer()}
          onStop={() => void handleStop()}
        />
      )}

      {/* Message Long-press Sheet */}
      <AppBottomSheet
        visible={Boolean(actionMessage)}
        title={t('chat.sheet.messageActions')}
        onClose={() => setActionMessage(null)}
      >
        <ListRow
          title={t('chat.sheet.quoteMessage')}
          icon="quote"
          showDivider
          onPress={() => {
            if (actionMessage) {
              setActiveQuote({
                input: { mode: 'message', messageId: actionMessage.id },
                previewText: actionMessage.text.slice(0, 120),
              });
            }
            setActionMessage(null);
          }}
        />
        <ListRow
          title={t('chat.sheet.copyText')}
          icon="copy"
          onPress={() => {
            if (actionMessage) {
              void Clipboard.setStringAsync(actionMessage.text);
              showToast(t('chat.copied'));
            }
            setActionMessage(null);
          }}
        />
      </AppBottomSheet>

      {/* Composer + Add Sheet */}
      <AppBottomSheet
        visible={addSheetOpen}
        title={t('chat.sheet.addToMessage')}
        onClose={() => setAddSheetOpen(false)}
      >
        <ListRow
          title={t('chat.sheet.choosePhoto')}
          icon="photo"
          showDivider
          onPress={() => {
            setAddSheetOpen(false);
            if (onPickPhoto) onPickPhoto();
            else showToast(t('chat.attachmentPending'));
          }}
        />
        <ListRow
          title={t('chat.sheet.chooseFile')}
          icon="file"
          showDivider
          onPress={() => {
            setAddSheetOpen(false);
            if (onPickFile) onPickFile();
            else showToast(t('chat.attachmentPending'));
          }}
        />
        <ListRow
          title={t('chat.sheet.referenceChat')}
          icon="reference-chat"
          showChevron
          onPress={() => {
            setAddSheetOpen(false);
            setRefSheetOpen(true);
          }}
        />
      </AppBottomSheet>

      {/* Reference a Chat Sheet */}
      <ReferenceChatSheet
        visible={refSheetOpen}
        onClose={() => setRefSheetOpen(false)}
        loadSources={loadReferenceSources}
        listSessions={listReferenceSessions}
        prepareReference={prepareReference}
        onPickReference={(ref) => setReferences((prev) => [...prev, ref])}
      />

      {/* Chat Options Header Sheet */}
      <AppBottomSheet
        visible={optionsSheetOpen}
        title={t('chat.sheet.chatOptions')}
        onClose={() => setOptionsSheetOpen(false)}
      >
        <ListRow
          title={t('chat.sheet.model')}
          subtitle={activeModelLabel}
          icon="model"
          showChevron
          showDivider
          onPress={() => {
            setOptionsSheetOpen(false);
            setModelSheetOpen(true);
          }}
        />
        {sideChat ? (
          <ListRow
            title={t('chat.sidechat.another')}
            subtitle={sourceName}
            icon="plus"
            showChevron
            showDivider
            onPress={() => {
              setOptionsSheetOpen(false);
              onNewSidechat(currentThread?.folderId ?? undefined);
            }}
          />
        ) : (
          <ListRow
            title={t('chat.sheet.harness')}
            subtitle={harnessName(activeProfileKind)}
            icon="harness"
            showChevron
            showDivider
            onPress={() => {
              setOptionsSheetOpen(false);
              setSwitchError(null);
              setHarnessSheetOpen(true);
            }}
          />
        )}
        <ListRow
          title={t('chat.sheet.artifacts')}
          trailingText={String(snapshot?.artifacts?.length ?? 0)}
          icon="file"
          showChevron
          showDivider={Boolean(onOpenSchedules)}
          onPress={() => {
            setOptionsSheetOpen(false);
            setArtifactsSheetOpen(true);
          }}
        />
        {onOpenSchedules ? (
          <ListRow
            title={t('chat.sheet.schedules')}
            icon="calendar"
            showChevron
            onPress={() => {
              setOptionsSheetOpen(false);
              onOpenSchedules();
            }}
          />
        ) : null}
      </AppBottomSheet>

      {/* Artifacts Sheet */}
      <AppBottomSheet
        visible={artifactsSheetOpen}
        title={t('chat.sheet.artifacts')}
        onClose={() => setArtifactsSheetOpen(false)}
      >
        {snapshot?.artifacts?.length ? (
          snapshot.artifacts.map((art, idx) => (
            <ListRow
              key={art.id}
              title={art.title}
              subtitle={art.summary || art.type}
              icon="file"
              showChevron
              showDivider={idx < (snapshot.artifacts?.length ?? 0) - 1}
              onPress={() => {
                setArtifactsSheetOpen(false);
                onOpenArtifact?.(snapshot.conversationId, art);
              }}
            />
          ))
        ) : (
          <Text
            style={[theme.typography.subtext, styles.emptySheet, { color: theme.colors.inkMuted }]}
          >
            {t('chat.artifactsEmpty')}
          </Text>
        )}
      </AppBottomSheet>

      {/* Model Picker Sheet */}
      <AppBottomSheet
        visible={modelSheetOpen}
        title={t('chat.sheet.selectModel')}
        onClose={() => setModelSheetOpen(false)}
      >
        {models.length === 0 ? (
          <Text
            style={[theme.typography.subtext, styles.emptySheet, { color: theme.colors.inkMuted }]}
          >
            {activeModelLabel}
          </Text>
        ) : (
          models.map((m, idx) => (
            <ListRow
              key={JSON.stringify(selectRuntimeModel(m))}
              title={m.name || m.id}
              subtitle={m.provider}
              selected={
                snapshot?.model?.id === m.id &&
                snapshot.model.provider === m.provider &&
                snapshot.model.configurationId === m.configurationId &&
                snapshot.model.accountProviderId === m.accountProviderId
              }
              showDivider={idx < models.length - 1}
              onPress={async () => {
                if (!snapshot) return;
                setModelSheetOpen(false);
                try {
                  const ok = await selectRuntime({
                    profileId: snapshot.profileId,
                    model: selectRuntimeModel(m),
                    permission: snapshot.permission ?? null,
                  });
                  if (!ok) showToast(t('connect.failedGeneric'));
                } catch {
                  showToast(t('connect.failedGeneric'));
                }
              }}
            />
          ))
        )}
      </AppBottomSheet>

      {/* Harness Picker Sheet */}
      <AppBottomSheet
        visible={harnessSheetOpen}
        title={t('chat.sheet.selectHarness')}
        onClose={() => {
          if (!switchingProfile) setHarnessSheetOpen(false);
        }}
      >
        {switchError ? (
          <Text
            accessibilityRole="alert"
            style={[
              theme.typography.subtext,
              { color: theme.colors.danger, paddingVertical: theme.spacing.sm },
            ]}
          >
            {switchError}
          </Text>
        ) : null}
        {profiles.map((prof, idx) => (
          <ListRow
            key={prof.profileId}
            title={prof.kind}
            subtitle={
              switchingProfile === prof.profileId
                ? t('chat.harnessSwitching')
                : harnessSubtitle(prof)
            }
            trailing={
              switchingProfile === prof.profileId ? (
                <ActivityIndicator color={theme.colors.inkMuted} />
              ) : null
            }
            icon="harness"
            selected={snapshot?.profileId === prof.profileId}
            showDivider={idx < profiles.length - 1}
            onPress={switchingProfile ? undefined : () => void handleHarnessPick(prof)}
          />
        ))}
      </AppBottomSheet>

      {/* Shared Permission Picker Sheet */}
      <PermissionPickerSheet
        visible={permissionSheetOpen}
        activePermission={activePermission}
        harnessLabel={activeProfileKind}
        scopeHint={
          target.kind === 'conversation'
            ? t('chat.permission.scopeSidechat')
            : t('chat.permission.scopeMain')
        }
        onSelect={(permission) => void handlePermissionPick(permission)}
        onClose={() => setPermissionSheetOpen(false)}
      />

      {/* Shared Run Steps Bottom Sheet */}
      <RunStepsBottomSheet
        visible={stepsSheetOpen}
        heading={history.find((row) => row.runId === stepsRunId)?.title ?? headerTitle}
        steps={derivedSteps}
        loading={loadingRunDetail}
        onRetry={() => setLoadingRunDetail(true)}
        onBack={historyScope && stepsRunId ? closeRunSteps : undefined}
        onClose={() => {
          closeRunSteps();
          setHistoryScope(null);
        }}
      >
        {historyScope && !stepsRunId ? (
          <>
            <UnderlineTabs<'human' | 'all'>
              tabs={[
                { id: 'human', label: t('chat.history.mine') },
                { id: 'all', label: t('chat.history.all') },
              ]}
              value={historyScope}
              onChange={setHistoryScope}
            />
            {history.map((row) => (
              <ListRow
                key={row.runId}
                title={row.title}
                subtitle={
                  new Date(row.at).toLocaleDateString() + ' · ' + formatDetailedTime(row.at)
                }
                trailingText={row.status}
                showChevron
                onPress={() => openRunSteps(row.runId, row.conversationId)}
              />
            ))}
            {!history.length && !chatError ? (
              <ListRow title={loading ? t('common.loading') : t('chat.history.empty')} />
            ) : null}
            {chatError ? (
              <ListRow
                title={t('common.loadError')}
                trailingText={t('common.retry')}
                onPress={() => void refreshCurrentChat()}
              />
            ) : null}
            {snapshot?.hasEarlier ? (
              <ListRow
                title={loadingEarlier ? t('common.loading') : t('chat.history.earlier')}
                onPress={loadingEarlier ? undefined : () => void loadEarlierMessages()}
              />
            ) : null}
          </>
        ) : null}
      </RunStepsBottomSheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 7,
    paddingHorizontal: 14,
  },
  bannerRetryBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  toastPill: {
    alignSelf: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    marginBottom: 6,
  },
  emptySheet: {
    paddingVertical: 20,
    textAlign: 'center',
  },
});
