import { useCallback, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import type {
  ChatMessage,
  ConversationArtifact,
  RuntimeApproval,
  RuntimeUserInputAnswers,
  RuntimeUserInputRequest,
} from '@hi-harness/contracts';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { HaiAvatar, IconButton, MobileIcon, StatusLabel } from '../../ui';
import type { FailedSendItem } from '../../state/app-state';
import { ApprovalCard, UserInputCard } from './ApprovalCard';
import { MessageAttachmentsRow } from './AttachmentView';
import { ChatMarkdown } from './ChatMarkdown';
import type { ChatImageScope } from './image-viewport';
import { formatShortTime } from './chat-projection';

export interface OptimisticUserMessageItem {
  readonly clientMessageId: string;
  readonly text: string;
  readonly createdAt: string;
  readonly quoteText?: string | undefined;
}

/**
 * Single canonical UserMessageBubble shared by LiveChatScreen and UiWorkbenchScreen (UI-01).
 */
export function UserMessageBubble({
  message,
  onViewSteps,
  onLongPress,
}: {
  message: ChatMessage;
  onViewSteps?: (() => void) | undefined;
  onLongPress?: (() => void) | undefined;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const [expanded, setExpanded] = useState(false);
  const isLong = message.text.length > 220;

  return (
    <View style={styles.userRow}>
      <Pressable
        onLongPress={onLongPress}
        style={({ pressed }) => [
          styles.userBubble,
          {
            backgroundColor: theme.colors.userBubble,
            borderRadius: theme.radius.lg,
            paddingHorizontal: theme.spacing.md,
            paddingVertical: theme.spacing.sm,
            gap: theme.spacing.xs,
          },
          pressed && onLongPress && { opacity: 0.85 },
        ]}
      >
        {message.quote ? (
          <View style={[styles.quoteInside, { borderLeftColor: theme.colors.calloutBar }]}>
            <Text
              numberOfLines={2}
              style={[theme.typography.meta, { color: theme.colors.inkMuted }]}
            >
              {message.quote.text}
            </Text>
          </View>
        ) : null}

        {message.references?.length ? (
          <View style={[styles.refRow, { gap: theme.spacing.xs }]}>
            {message.references.map((ref, idx) => (
              <View
                key={`${ref.sourceId}-${ref.id}-${idx}`}
                style={[
                  styles.refChip,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: theme.colors.border,
                    borderRadius: theme.radius.pill,
                  },
                ]}
              >
                <MobileIcon name="reference-chat" size={12} color={theme.colors.inkMuted} />
                <Text
                  numberOfLines={1}
                  style={[
                    styles.refChipText,
                    theme.typography.meta,
                    { color: theme.colors.inkSecondary },
                  ]}
                >
                  {ref.title}
                </Text>
              </View>
            ))}
          </View>
        ) : null}

        {message.attachments?.length ? (
          <MessageAttachmentsRow attachments={message.attachments} />
        ) : null}

        {message.text ? (
          <Text
            numberOfLines={isLong && !expanded ? 4 : undefined}
            style={[theme.typography.body, { color: theme.colors.inkStrong }]}
          >
            {message.text}
          </Text>
        ) : null}

        {isLong ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setExpanded((prev) => !prev)}
            hitSlop={6}
            style={styles.showMoreBtn}
          >
            <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
              {expanded ? t('chat.showLess') : t('chat.showMore')}
            </Text>
            <View style={expanded ? styles.rotated : undefined}>
              <MobileIcon name="chevron-down" size={12} color={theme.colors.inkMuted} />
            </View>
          </Pressable>
        ) : null}
      </Pressable>
      {onViewSteps ? (
        <Pressable onPress={onViewSteps} style={styles.viewStepsBtn} accessibilityRole="button">
          <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
            {t('chat.viewSteps')}
          </Text>
          <MobileIcon name="chevron-down" size={13} color={theme.colors.inkMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * Single canonical AssistantMessage shared by LiveChatScreen and UiWorkbenchScreen (UI-01).
 */
export function AssistantMessage({
  message,
  imageScope,
  related,
  onFile,
  onLayout,
  assistantName,
  artifacts = [],
  onOpenArtifact,
  onViewSteps,
  onCopy,
  onLongPressMessage,
}: {
  message: ChatMessage;
  imageScope?: ChatImageScope | undefined;
  related?: ReactNode;
  onFile?: ((path: string) => boolean) | undefined;
  onLayout?: (event: LayoutChangeEvent) => void;
  assistantName: string;
  artifacts?: readonly ConversationArtifact[];
  onOpenArtifact?: ((artifact: ConversationArtifact) => void) | undefined;
  onViewSteps?: (() => void) | undefined;
  onCopy?: (() => void) | undefined;
  onLongPressMessage?: ((message: ChatMessage) => void) | undefined;
}) {
  const showActions = useCallback(
    () => onLongPressMessage?.(message),
    [message, onLongPressMessage],
  );
  const onLongPress = onLongPressMessage ? showActions : undefined;
  const { theme } = useTheme();
  const { t } = useLocale();

  return (
    <View onLayout={onLayout} style={[styles.assistantBlock, { gap: theme.spacing.xs }]}>
      <Pressable
        onLongPress={onLongPress}
        style={[styles.assistantMeta, { gap: theme.spacing.xs }]}
      >
        <HaiAvatar size={22} />
        <Text
          style={[theme.typography.subtext, { fontWeight: '600', color: theme.colors.inkStrong }]}
        >
          {assistantName}
        </Text>
        {message.createdAt ? (
          <Text style={[theme.typography.meta, { color: theme.colors.inkFaint }]}>
            {formatShortTime(message.createdAt)}
          </Text>
        ) : null}
      </Pressable>

      {message.text ? (
        <ChatMarkdown
          onLongPress={onLongPress}
          onFile={onFile}
          content={message.text}
          source={imageScope && { ...imageScope, messageId: message.id }}
        />
      ) : null}
      {message.attachments?.length ? (
        <MessageAttachmentsRow attachments={message.attachments} />
      ) : null}

      {related}
      {artifacts.length > 0 ? (
        <View style={[styles.artifactList, { gap: theme.spacing.xs, marginTop: theme.spacing.xs }]}>
          {artifacts.map((artifact) => (
            <Pressable
              key={artifact.id}
              accessibilityRole="button"
              onPress={() => onOpenArtifact?.(artifact)}
              style={({ pressed }) => [
                styles.artifactCard,
                {
                  backgroundColor: theme.colors.surfaceSubtle,
                  borderColor: theme.colors.border,
                  borderRadius: theme.radius.md,
                  paddingHorizontal: theme.spacing.md,
                  paddingVertical: theme.spacing.sm,
                },
                pressed && { opacity: 0.78 },
              ]}
            >
              <MobileIcon name="file" size={16} color={theme.colors.calloutBar} />
              <View style={styles.flex}>
                <Text
                  numberOfLines={1}
                  style={[
                    theme.typography.subtext,
                    { fontWeight: '500', color: theme.colors.inkStrong },
                  ]}
                >
                  {artifact.title}
                </Text>
                {artifact.summary ? (
                  <Text
                    numberOfLines={1}
                    style={[theme.typography.meta, { color: theme.colors.inkMuted }]}
                  >
                    {artifact.summary}
                  </Text>
                ) : null}
              </View>
              <MobileIcon name="chevron-right" size={15} color={theme.colors.inkMuted} />
            </Pressable>
          ))}
        </View>
      ) : null}

      <View style={[styles.assistantFooter, { marginTop: theme.spacing.xxs }]}>
        <View style={[styles.assistantFooterLeft, { gap: theme.spacing.sm }]}>
          <StatusLabel tone="success" label={t('chat.completed')} />
          {onViewSteps ? (
            <Pressable onPress={onViewSteps} style={styles.viewStepsBtn} accessibilityRole="button">
              <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
                {t('chat.viewSteps')}
              </Text>
              <MobileIcon name="chevron-down" size={13} color={theme.colors.inkMuted} />
            </Pressable>
          ) : null}
        </View>
        {onCopy ? (
          <IconButton
            icon="copy"
            size={16}
            color={theme.colors.inkMuted}
            accessibilityLabel={t('chat.sheet.copyText')}
            onPress={onCopy}
          />
        ) : null}
      </View>
    </View>
  );
}

export function OptimisticUserBubble({ item }: { item: OptimisticUserMessageItem }) {
  const { theme } = useTheme();
  return (
    <View style={styles.userRow}>
      <View
        style={[
          styles.userBubble,
          {
            backgroundColor: theme.colors.userBubble,
            borderRadius: theme.radius.lg,
            paddingHorizontal: theme.spacing.md,
            paddingVertical: theme.spacing.sm,
            opacity: 0.72,
          },
        ]}
      >
        {item.quoteText ? (
          <View style={[styles.quoteInside, { borderLeftColor: theme.colors.calloutBar }]}>
            <Text
              numberOfLines={2}
              style={[theme.typography.meta, { color: theme.colors.inkMuted }]}
            >
              {item.quoteText}
            </Text>
          </View>
        ) : null}
        <Text style={[theme.typography.body, { color: theme.colors.inkStrong }]}>{item.text}</Text>
      </View>
    </View>
  );
}

export function FailedSendBubble({
  item,
  onRetry,
  onDismiss,
}: {
  item: FailedSendItem;
  onRetry(): void;
  onDismiss(): void;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const attachmentCount = item.attachmentIds?.length ?? 0;
  const referenceCount = item.references?.length ?? 0;

  return (
    <View style={styles.userRow}>
      <View
        style={[
          styles.userBubble,
          {
            backgroundColor: theme.colors.dangerSoft,
            borderWidth: 1,
            borderColor: theme.colors.dangerBorder,
            borderRadius: theme.radius.lg,
            paddingHorizontal: theme.spacing.md,
            paddingVertical: theme.spacing.sm,
            gap: theme.spacing.xs,
          },
        ]}
      >
        {item.quoteText ? (
          <View style={[styles.quoteInside, { borderLeftColor: theme.colors.danger }]}>
            <Text
              numberOfLines={2}
              style={[theme.typography.meta, { color: theme.colors.inkMuted }]}
            >
              {item.quoteText}
            </Text>
          </View>
        ) : null}
        {attachmentCount > 0 || referenceCount > 0 ? (
          <View style={[styles.refRow, { gap: theme.spacing.xs }]}>
            {attachmentCount > 0 ? (
              <Text style={[theme.typography.meta, { color: theme.colors.inkSecondary }]}>
                {t('chat.failedAttachments', { count: String(attachmentCount) })}
              </Text>
            ) : null}
            {referenceCount > 0 ? (
              <Text style={[theme.typography.meta, { color: theme.colors.inkSecondary }]}>
                {t('chat.failedReferences', { count: String(referenceCount) })}
              </Text>
            ) : null}
          </View>
        ) : null}
        {item.text ? (
          <Text style={[theme.typography.body, { color: theme.colors.inkStrong }]}>
            {item.text}
          </Text>
        ) : null}
        <View style={[styles.failedActions, { gap: theme.spacing.md }]}>
          <Pressable onPress={onRetry} accessibilityRole="button">
            <Text
              style={[theme.typography.meta, { fontWeight: '600', color: theme.colors.danger }]}
            >
              {t('chat.retry')}
            </Text>
          </Pressable>
          <Pressable onPress={onDismiss} accessibilityRole="button">
            <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
              {t('common.delete')}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

export function StreamingAssistantBlock({
  assistantName,
  status,
  streamingText,
  pendingApprovals = [],
  submittingApproval = false,
  onApprovalDecision,
  userInputRequests = [],
  submittingInput = false,
  onSubmitUserInput,
  onViewSteps,
}: {
  assistantName: string;
  status: 'running' | 'awaiting_approval';
  streamingText?: string;
  pendingApprovals?: readonly RuntimeApproval[];
  submittingApproval?: boolean;
  onApprovalDecision?:
    | ((approvalId: string, decision: 'allow' | 'deny' | 'allow-always') => void)
    | undefined;
  userInputRequests?: readonly (RuntimeUserInputRequest & { runId: string })[];
  submittingInput?: boolean;
  onSubmitUserInput?:
    | ((runId: string, requestId: string, answers: RuntimeUserInputAnswers) => void)
    | undefined;
  onViewSteps?: (() => void) | undefined;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();

  return (
    <View style={[styles.assistantBlock, { gap: theme.spacing.xs }]}>
      <View style={[styles.assistantMeta, { gap: theme.spacing.xs }]}>
        <HaiAvatar size={22} />
        <Text
          style={[theme.typography.subtext, { fontWeight: '600', color: theme.colors.inkStrong }]}
        >
          {assistantName}
        </Text>
        <StatusLabel
          tone={status === 'awaiting_approval' ? 'warning' : 'neutral'}
          label={status === 'awaiting_approval' ? t('chat.waitingApproval') : t('chat.running')}
        />
      </View>

      {streamingText ? <ChatMarkdown content={streamingText} /> : null}

      {pendingApprovals.map((approval) => (
        <ApprovalCard
          key={approval.id}
          approval={approval}
          submitting={submittingApproval}
          onDecision={(decision) => onApprovalDecision?.(approval.id, decision)}
        />
      ))}

      {userInputRequests.slice(0, 1).map((req) => (
        <UserInputCard
          key={req.id}
          request={req}
          submitting={submittingInput}
          onSubmit={(answers) => onSubmitUserInput?.(req.runId, req.id, answers)}
        />
      ))}

      {onViewSteps ? (
        <Pressable onPress={onViewSteps} style={styles.viewStepsBtn} accessibilityRole="button">
          <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
            {t('chat.viewSteps')}
          </Text>
          <MobileIcon name="chevron-down" size={13} color={theme.colors.inkMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  userRow: {
    alignItems: 'flex-end',
    marginVertical: 6,
  },
  userBubble: {
    maxWidth: '86%',
  },
  quoteInside: {
    borderLeftWidth: 2,
    paddingLeft: 8,
  },
  refRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  refChip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 8,
    paddingVertical: 3,
    gap: 4,
    maxWidth: 220,
  },
  refChipText: {
    flexShrink: 1,
  },
  showMoreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 4,
    paddingTop: 2,
  },
  rotated: {
    transform: [{ rotate: '180deg' }],
  },
  assistantBlock: {
    marginVertical: 10,
  },
  assistantMeta: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  artifactList: {},
  artifactCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  assistantFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  assistantFooterLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  viewStepsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingVertical: 4,
  },
  failedActions: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 4,
  },
});
