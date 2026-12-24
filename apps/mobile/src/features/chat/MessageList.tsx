import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import {
  ActivityIndicator,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type {
  ChatMessage,
  SidechatWorkspace,
  ConversationArtifact,
  RuntimeApproval,
  RuntimeUserInputAnswers,
  RuntimeUserInputRequest,
} from '@hi-harness/contracts';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { EmptyState, ErrorState, HaiAvatar, LoadingState, MobileIcon } from '../../ui';
import type { FailedSendItem } from '../../state/app-state';
import { linkedArtifact } from '../../ui/markdown';
import { RuntimeIcon } from './RuntimeIcon';
import { sidechatKind, sidechatMatcher, sidechatSource } from './sidechats';
import { runLinks, visibleReplyIds } from './chat-projection';
import { createImageViewport } from './image-viewport';
import {
  AssistantMessage,
  FailedSendBubble,
  OptimisticUserBubble,
  StreamingAssistantBlock,
  UserMessageBubble,
  type OptimisticUserMessageItem,
} from './MessageItem';

const noArtifacts: readonly ConversationArtifact[] = [];

export interface MessageListHandle {
  scrollToBottom(animated?: boolean): void;
}

/**
 * Single canonical MessageList shared by LiveChatScreen and UiWorkbenchScreen (UI-01).
 *
 * Preserves the reader's scroll position when reading earlier messages or loading older pages:
 * automatic follow-to-bottom triggers ONLY while the reader is already near the bottom (`< 120px`)
 * and not actively loading an earlier page.
 */
export function MessageList({
  listRef,
  conversationId,
  messages,
  sidechats,
  onOpenSidechat,
  artifacts = noArtifacts,
  optimisticSends = [],
  failedSends = [],
  assistantName,
  loading = false,
  error = null,
  onRetryLoad,
  hasEarlier = false,
  loadingEarlier = false,
  onLoadEarlier,
  isRunning = false,
  runStatus = 'running',
  streamingText = '',
  pendingApprovals = [],
  submittingApproval = false,
  onApprovalDecision,
  userInputRequests = [],
  submittingInput = false,
  onSubmitUserInput,
  onLongPressMessage,
  onCopyMessage,
  onOpenArtifact,
  onViewSteps,
  onRead,
  activeRunId,
  onRetryFailedSend,
  onDismissFailedSend,
}: {
  listRef?: Ref<MessageListHandle>;
  conversationId?: string | undefined;
  messages: readonly ChatMessage[];
  sidechats?: SidechatWorkspace | null | undefined;
  onOpenSidechat?: (conversationId: string, title: string) => void;
  artifacts?: readonly ConversationArtifact[] | undefined;
  optimisticSends?: readonly OptimisticUserMessageItem[];
  failedSends?: readonly FailedSendItem[];
  assistantName: string;
  loading?: boolean;
  error?: string | null;
  onRetryLoad?: (() => void) | undefined;
  hasEarlier?: boolean;
  loadingEarlier?: boolean;
  onLoadEarlier?: (() => void) | undefined;
  isRunning?: boolean;
  runStatus?: 'running' | 'awaiting_approval';
  streamingText?: string;
  pendingApprovals?: readonly RuntimeApproval[];
  submittingApproval?: boolean;
  onApprovalDecision?: (approvalId: string, decision: 'allow' | 'deny' | 'allow-always') => void;
  userInputRequests?: readonly (RuntimeUserInputRequest & { runId: string })[];
  submittingInput?: boolean;
  onSubmitUserInput?: (runId: string, requestId: string, answers: RuntimeUserInputAnswers) => void;
  onLongPressMessage?: ((message: ChatMessage) => void) | undefined;
  onCopyMessage?: ((message: ChatMessage) => void) | undefined;
  onOpenArtifact?: ((artifact: ConversationArtifact) => void) | undefined;
  onViewSteps?: ((runId?: string, conversationId?: string) => void) | undefined;
  onRead?: ((ids: string[]) => Promise<void>) | undefined;
  activeRunId?: string | undefined;
  onRetryFailedSend?: ((clientMessageId: string) => void) | undefined;
  onDismissFailedSend?: ((clientMessageId: string) => void) | undefined;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const scrollRef = useRef<ScrollView>(null);
  const nearBottomRef = useRef(true);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const matchThreads = useMemo(
    () => (sidechats?.sessions.length ? sidechatMatcher(sidechats.sessions) : undefined),
    [sidechats],
  );
  const related = useMemo(() => {
    const results = new Map<string, SidechatWorkspace['sessions']>();
    if (matchThreads)
      for (const m of messages) {
        if (m.role !== 'assistant') continue;
        const links = matchThreads(m.text);
        if (links.length) results.set(m.id, links);
      }
    return results;
  }, [messages, matchThreads]);
  const links = useMemo(() => runLinks(messages), [messages]);
  const frames = useRef(new Map<string, { y: number; height: number }>());
  const acknowledged = useRef(new Set<string>());
  const viewport = useRef({ top: 0, height: 0 });
  const imageViewport = useMemo(createImageViewport, []);
  const imageScope = useMemo(
    () => (conversationId ? { conversationId, viewport: imageViewport } : undefined),
    [conversationId, imageViewport],
  );
  const openFile = useCallback(
    (path: string) => {
      if (!onOpenArtifact) return false;
      const artifact = linkedArtifact(path, artifacts);
      if (!artifact) return false;
      onOpenArtifact(artifact);
      return true;
    },
    [artifacts, onOpenArtifact],
  );
  const readTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const scheduleRead = useCallback(() => {
    if (readTimer.current !== undefined) clearTimeout(readTimer.current);
    if (!onRead || AppState.currentState !== 'active') return;
    // Wait for scrolling and the initial scroll-to-end to settle.
    readTimer.current = setTimeout(() => {
      if (AppState.currentState !== 'active') return;
      const { top, height } = viewport.current;
      const ids = visibleReplyIds(frames.current, top, height).filter(
        (id) => !acknowledged.current.has(id),
      );
      if (!ids.length) return;
      for (const id of ids) acknowledged.current.add(id);
      void onRead(ids).catch(() => {
        // Leave failed receipts unread and retry the next time they enter view.
        for (const id of ids) acknowledged.current.delete(id);
      });
    }, 350);
  }, [onRead]);

  useEffect(() => {
    if (!onRead) return;
    scheduleRead();
    const subscription = AppState.addEventListener('change', scheduleRead);
    return () => {
      subscription.remove();
      if (readTimer.current !== undefined) clearTimeout(readTimer.current);
    };
  }, [onRead, scheduleRead]);

  useEffect(() => {
    const current = new Set(messages.map((message) => message.id));
    for (const id of frames.current.keys()) {
      if (!current.has(id)) {
        frames.current.delete(id);
        acknowledged.current.delete(id);
      }
    }
  }, [messages]);

  useImperativeHandle(listRef, () => ({
    scrollToBottom(animated = true) {
      nearBottomRef.current = true;
      setShowScrollToBottom(false);
      scrollRef.current?.scrollToEnd({ animated });
    },
  }));

  return (
    <View style={styles.flex}>
      <ScrollView
        ref={scrollRef}
        innerViewRef={imageViewport.innerViewRef}
        directionalLockEnabled
        nestedScrollEnabled
        // When a page is prepended, keep the first visible message anchored, not the paging button.
        maintainVisibleContentPosition={{ minIndexForVisible: hasEarlier && onLoadEarlier ? 1 : 0 }}
        style={styles.flex}
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingHorizontal: theme.spacing.lg,
            paddingTop: theme.spacing.sm,
            paddingBottom: theme.spacing.xl,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={100}
        onLayout={({ nativeEvent }) => {
          viewport.current.height = nativeEvent.layout.height;
          imageViewport.scroll(viewport.current);
          scheduleRead();
        }}
        onScroll={(event) => {
          const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
          viewport.current = { top: contentOffset.y, height: layoutMeasurement.height };
          imageViewport.scroll(viewport.current);
          scheduleRead();
          const distanceFromBottom =
            contentSize.height - (contentOffset.y + layoutMeasurement.height);
          nearBottomRef.current = distanceFromBottom < 120;
          setShowScrollToBottom(distanceFromBottom > 240);
        }}
        onContentSizeChange={() => {
          imageViewport.layout();
          if (nearBottomRef.current && !loadingEarlier) {
            scrollRef.current?.scrollToEnd({ animated: false });
          }
        }}
      >
        {hasEarlier && onLoadEarlier ? (
          <Pressable
            onPress={onLoadEarlier}
            disabled={loadingEarlier}
            style={styles.loadEarlierBtn}
            accessibilityRole="button"
          >
            {loadingEarlier ? (
              <ActivityIndicator size="small" color={theme.colors.inkMuted} />
            ) : (
              <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
                {t('chat.loadEarlier')}
              </Text>
            )}
          </Pressable>
        ) : null}

        {loading && messages.length === 0 ? (
          <LoadingState label={t('common.loading')} />
        ) : error && messages.length === 0 ? (
          <ErrorState message={error} onRetry={onRetryLoad} />
        ) : messages.length === 0 &&
          optimisticSends.length === 0 &&
          failedSends.length === 0 &&
          !isRunning &&
          !streamingText ? (
          <View style={styles.emptyWrap}>
            <HaiAvatar size={48} />
            <EmptyState title={t('chat.emptyMain', { assistant: assistantName })} />
          </View>
        ) : null}

        {messages.map((msg) => {
          const runId = links.get(msg.id);
          const viewSteps =
            runId && runId !== activeRunId && onViewSteps
              ? () => onViewSteps(runId, msg.source?.conversationId)
              : undefined;
          if (msg.role === 'user') {
            return (
              <UserMessageBubble
                key={msg.id}
                message={msg}
                onViewSteps={viewSteps}
                onLongPress={onLongPressMessage ? () => onLongPressMessage(msg) : undefined}
              />
            );
          }
          const msgArtifacts = runId ? artifacts.filter((art) => art.runId === runId) : [];
          return (
            <AssistantMessage
              key={msg.id}
              message={msg}
              imageScope={imageScope}
              related={related.get(msg.id)?.map((s) => (
                <Pressable
                  key={s.conversationId}
                  accessibilityRole="button"
                  onPress={() => onOpenSidechat?.(s.conversationId, s.title)}
                  style={[styles.thread, { backgroundColor: theme.colors.surfaceSubtle }]}
                >
                  <RuntimeIcon
                    kind={sidechatKind(s, sidechats ?? null)}
                    size={18}
                    status={s.status}
                  />
                  <Text
                    style={[
                      theme.typography.subtext,
                      styles.flex,
                      { color: theme.colors.inkStrong },
                    ]}
                    numberOfLines={1}
                  >
                    {s.title}
                  </Text>
                  <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
                    {sidechatSource(s, sidechats ?? null)}
                  </Text>
                  <MobileIcon name="chevron-right" size={14} color={theme.colors.inkSecondary} />
                </Pressable>
              ))}
              onFile={openFile}
              onLayout={({ nativeEvent }) => {
                frames.current.set(msg.id, nativeEvent.layout);
                scheduleRead();
              }}
              assistantName={assistantName}
              artifacts={msgArtifacts}
              onOpenArtifact={onOpenArtifact}
              onViewSteps={viewSteps}
              onCopy={onCopyMessage ? () => onCopyMessage(msg) : undefined}
              onLongPressMessage={onLongPressMessage}
            />
          );
        })}

        {optimisticSends.map((pending) => (
          <OptimisticUserBubble key={pending.clientMessageId} item={pending} />
        ))}

        {failedSends.map((failed) => (
          <FailedSendBubble
            key={failed.clientMessageId}
            item={failed}
            onRetry={() => onRetryFailedSend?.(failed.clientMessageId)}
            onDismiss={() => onDismissFailedSend?.(failed.clientMessageId)}
          />
        ))}

        {isRunning ? (
          <StreamingAssistantBlock
            assistantName={assistantName}
            status={runStatus}
            streamingText={streamingText}
            pendingApprovals={pendingApprovals}
            submittingApproval={submittingApproval}
            onApprovalDecision={onApprovalDecision}
            userInputRequests={userInputRequests}
            submittingInput={submittingInput}
            onSubmitUserInput={onSubmitUserInput}
            onViewSteps={onViewSteps ? () => onViewSteps(undefined) : undefined}
          />
        ) : null}
      </ScrollView>

      {showScrollToBottom ? (
        <Pressable
          onPress={() => {
            nearBottomRef.current = true;
            setShowScrollToBottom(false);
            scrollRef.current?.scrollToEnd({ animated: true });
          }}
          accessibilityRole="button"
          accessibilityLabel={t('common.scrollToBottom')}
          style={[
            styles.scrollBottomBtn,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.borderStrong,
              borderRadius: theme.radius.pill,
            },
          ]}
        >
          <MobileIcon name="arrow-down" size={16} color={theme.colors.inkStrong} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  thread: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    minHeight: 44,
    borderRadius: 10,
    paddingHorizontal: 12,
  },
  scrollContent: {
    flexGrow: 1,
  },
  loadEarlierBtn: {
    alignSelf: 'center',
    minHeight: 44,
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  emptyWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 56,
  },
  scrollBottomBtn: {
    position: 'absolute',
    right: 16,
    bottom: 12,
    width: 36,
    height: 36,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
