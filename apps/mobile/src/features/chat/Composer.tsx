import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { MessageReference, RuntimePermission } from '@hi-harness/contracts';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { IconButton, MobileIcon } from '../../ui';
import { resolveComposerAction } from './composer-action';
import { useDictation } from './useDictation';
import { DictationControls } from './DictationControls';

const ios = Platform.OS === 'ios';

export interface PendingAttachmentChip {
  readonly attachmentId: string;
  readonly name: string;
  readonly kind: 'image' | 'file';
  readonly sourceKey?: string | undefined;
  readonly previewUri?: string | undefined;
}

export interface ActiveQuoteDraft {
  readonly previewText: string;
}

/**
 * Single canonical Composer shared by LiveChatScreen and UiWorkbenchScreen (UI-01, UI-02).
 * All primary action visuals, accessibility labels, disabled states, and click dispatch are
 * derived from `resolveComposerAction()` so the displayed control can never diverge from behavior.
 */
export function Composer({
  value,
  dictationScope,
  dictationPaused = false,
  assistantName,
  onChangeText,
  isRunning = false,
  isOffline = false,
  uploadingAttachment = false,
  submitting = false,
  activeQuote = null,
  onClearQuote,
  pendingAttachments = [],
  onRemovePendingAttachment,
  references = [],
  onRemoveReference,
  modelLabel,
  permission,
  onOpenAdd,
  onOpenModel,
  onOpenPermission,
  onSend,
  onSteer,
  onStop,
}: {
  value: string;
  dictationScope?: string | undefined;
  dictationPaused?: boolean;
  assistantName: string;
  onChangeText(text: string): void;
  isRunning?: boolean;
  isOffline?: boolean;
  uploadingAttachment?: boolean;
  submitting?: boolean;
  activeQuote?: ActiveQuoteDraft | null;
  onClearQuote?: (() => void) | undefined;
  pendingAttachments?: readonly PendingAttachmentChip[];
  onRemovePendingAttachment?: ((attachmentId: string) => void) | undefined;
  references?: readonly MessageReference[];
  onRemoveReference?: ((index: number) => void) | undefined;
  modelLabel: string;
  permission: RuntimePermission;
  onOpenAdd(): void;
  onOpenModel(): void;
  onOpenPermission(): void;
  onSend(): void;
  onSteer(): void;
  onStop(): void;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();

  const dictation = useDictation(
    value,
    onChangeText,
    dictationScope,
    dictationPaused || submitting,
  );
  const action = resolveComposerAction({
    text: value,
    isRunning,
    hasAttachments: pendingAttachments.length > 0,
    hasReferences: references.length > 0,
    hasQuote: Boolean(activeQuote),
    uploading: uploadingAttachment,
    offline: isOffline,
    submitting,
  });

  const recording = dictation.phase === 'listening';
  const overlay = recording || dictation.phase === 'finishing';
  const capsuleLayout = ios || !!dictation.phase;
  const showPrimary =
    !capsuleLayout || submitting || isRunning || !!value.trim() || pendingAttachments.length > 0;
  const primaryDisabled =
    action.disabled || recording || dictation.phase === 'finishing' || dictation.phase === 'review';
  const handlePrimaryPress = () => {
    if (primaryDisabled) return;
    if (action.kind === 'stop') onStop();
    else if (action.kind === 'steer') onSteer();
    else if (action.kind === 'send') onSend();
  };

  const addButton = (
    <IconButton
      icon="plus"
      size={ios ? 28 : 20}
      color={theme.colors.ink}
      accessibilityLabel={t('chat.sheet.addToMessage')}
      disabled={isOffline || recording}
      onPress={onOpenAdd}
    />
  );
  const primaryButton = (
    <Pressable
      disabled={primaryDisabled}
      onPress={handlePrimaryPress}
      accessibilityRole="button"
      accessibilityLabel={t(action.labelKey)}
      accessibilityState={{ disabled: primaryDisabled, busy: submitting }}
      style={({ pressed }) => [
        styles.sendBtn,
        ios && styles.sendCircle,
        {
          backgroundColor: primaryDisabled ? theme.colors.sendDisabled : theme.colors.primaryButton,
          borderRadius: theme.radius.pill,
        },
        pressed && !primaryDisabled && { opacity: 0.85 },
      ]}
    >
      {submitting ? (
        <ActivityIndicator size="small" color={theme.colors.inkMuted} />
      ) : (
        <MobileIcon
          name={action.icon}
          size={ios ? 22 : 17}
          strokeWidth={ios ? 2 : 1.5}
          color={primaryDisabled ? theme.colors.inkMuted : theme.colors.primaryButtonText}
        />
      )}
    </Pressable>
  );

  const permissionLabel =
    permission === 'ask'
      ? t('chat.permission.ask')
      : permission === 'full'
        ? t('chat.permission.full')
        : t('chat.permission.auto');

  const permissionIcon =
    permission === 'full' ? 'shield-alert' : permission === 'ask' ? 'shield' : 'shield-check';

  const metaColor = ios ? theme.colors.inkMuted : theme.colors.inkSecondary;
  const meta = (
    <View
      style={[
        styles.metaRow,
        ios && styles.infoRow,
        { gap: ios ? theme.spacing.lg : theme.spacing.md },
      ]}
    >
      <Pressable
        onPress={onOpenModel}
        disabled={recording}
        style={[styles.metaChip, ios && styles.infoControl]}
        accessibilityRole="button"
        accessibilityLabel={t('chat.sheet.selectModel')}
      >
        <Text
          numberOfLines={1}
          style={[
            theme.typography.meta,
            ios && styles.infoText,
            styles.metaText,
            { color: metaColor },
          ]}
        >
          {modelLabel}
        </Text>
        <MobileIcon name="chevron-down" size={12} color={theme.colors.inkMuted} />
      </Pressable>
      <Pressable
        onPress={onOpenPermission}
        disabled={recording}
        style={[styles.metaChip, ios && styles.infoControl]}
        accessibilityRole="button"
        accessibilityLabel={t('chat.sheet.permission')}
      >
        <MobileIcon
          name={permissionIcon}
          size={14}
          color={permission === 'full' ? theme.colors.danger : metaColor}
        />
        <Text
          numberOfLines={1}
          style={[
            theme.typography.meta,
            ios && styles.infoText,
            styles.metaText,
            {
              color: permission === 'full' ? theme.colors.danger : metaColor,
            },
          ]}
        >
          {permissionLabel}
        </Text>
        <MobileIcon name="chevron-down" size={12} color={theme.colors.inkMuted} />
      </Pressable>
    </View>
  );
  const capsule = [
    styles.capsule,
    { backgroundColor: theme.colors.inputBackground, borderColor: theme.colors.border },
  ];
  const microphone = dictation.visible && (
    <IconButton
      icon="microphone"
      size={ios ? 24 : 21}
      color={theme.colors.ink}
      accessibilityLabel={t('chat.dictate')}
      disabled={dictationPaused || submitting}
      onPress={dictation.prepare}
    />
  );
  const actions = (
    <View style={styles.actions}>
      {capsuleLayout && <View style={styles.iconSlot}>{addButton}</View>}
      {showPrimary && <View style={capsuleLayout && styles.iconSlot}>{primaryButton}</View>}
    </View>
  );
  return (
    <View
      style={{
        backgroundColor: theme.colors.canvas,
        paddingHorizontal: theme.spacing.md,
        paddingTop: ios ? 0 : theme.spacing.xs,
        paddingBottom: theme.spacing.sm,
      }}
    >
      <View
        style={overlay && styles.concealed}
        pointerEvents={overlay ? 'none' : 'auto'}
        accessibilityElementsHidden={overlay}
      >
        {activeQuote ? (
          <View
            style={[
              styles.quoteBar,
              {
                backgroundColor: theme.colors.surfaceSubtle,
                borderColor: theme.colors.border,
                borderRadius: theme.radius.md,
                marginBottom: theme.spacing.xs,
              },
            ]}
          >
            <View style={styles.flex}>
              <Text style={[theme.typography.sectionLabel, { color: theme.colors.inkMuted }]}>
                {t('chat.quoting')}
              </Text>
              <Text
                numberOfLines={1}
                style={[theme.typography.meta, { color: theme.colors.inkSecondary }]}
              >
                {activeQuote.previewText}
              </Text>
            </View>
            {onClearQuote ? (
              <IconButton
                icon="close"
                size={15}
                accessibilityLabel={t('common.close')}
                onPress={onClearQuote}
              />
            ) : null}
          </View>
        ) : null}

        {references.length > 0 || pendingAttachments.length > 0 || uploadingAttachment ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={[styles.chipsScroll, { gap: theme.spacing.xs }]}
          >
            {uploadingAttachment ? (
              <View
                style={[
                  styles.chip,
                  {
                    backgroundColor: theme.colors.surfaceSubtle,
                    borderColor: theme.colors.border,
                    borderRadius: theme.radius.pill,
                  },
                ]}
              >
                <ActivityIndicator size="small" color={theme.colors.inkMuted} />
                <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
                  {t('chat.uploading')}
                </Text>
              </View>
            ) : null}
            {pendingAttachments.map((att) => (
              <View
                key={att.attachmentId}
                style={[
                  styles.chip,
                  {
                    backgroundColor: theme.colors.surfaceSubtle,
                    borderColor: theme.colors.border,
                    borderRadius: theme.radius.pill,
                  },
                ]}
              >
                {att.previewUri ? (
                  <Image
                    source={{ uri: att.previewUri }}
                    style={styles.thumbnail}
                    resizeMode="cover"
                  />
                ) : (
                  <MobileIcon
                    name={att.kind === 'image' ? 'photo' : 'file'}
                    size={13}
                    color={theme.colors.inkSecondary}
                  />
                )}
                <Text
                  numberOfLines={1}
                  style={[styles.chipText, theme.typography.meta, { color: theme.colors.ink }]}
                >
                  {att.name}
                </Text>
                {onRemovePendingAttachment ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('common.close')}
                    hitSlop={6}
                    onPress={() => onRemovePendingAttachment(att.attachmentId)}
                  >
                    <MobileIcon name="close" size={12} color={theme.colors.inkMuted} />
                  </Pressable>
                ) : null}
              </View>
            ))}
            {references.map((ref, idx) => (
              <View
                key={`${ref.sourceId}-${ref.id}-${idx}`}
                style={[
                  styles.chip,
                  {
                    backgroundColor: theme.colors.surfaceSubtle,
                    borderColor: theme.colors.border,
                    borderRadius: theme.radius.pill,
                  },
                ]}
              >
                <MobileIcon name="reference-chat" size={13} color={theme.colors.inkSecondary} />
                <Text
                  numberOfLines={1}
                  style={[styles.chipText, theme.typography.meta, { color: theme.colors.ink }]}
                >
                  {ref.title}
                </Text>
                {onRemoveReference ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('common.close')}
                    hitSlop={6}
                    onPress={() => onRemoveReference(idx)}
                  >
                    <MobileIcon name="close" size={12} color={theme.colors.inkMuted} />
                  </Pressable>
                ) : null}
              </View>
            ))}
          </ScrollView>
        ) : null}

        {action.blockedReasonKey ? (
          <Text
            style={[
              theme.typography.meta,
              {
                color: theme.colors.warning,
                marginBottom: theme.spacing.xs,
                paddingHorizontal: theme.spacing.xs,
              },
            ]}
          >
            {t(action.blockedReasonKey)}
          </Text>
        ) : null}

        {capsuleLayout && meta}
      </View>
      {dictation.phase ? (
        <DictationControls
          phase={dictation.phase}
          draft={value}
          transcript={dictation.transcript}
          meter={dictation.meter}
          capsule={capsule}
          actions={actions}
          hasPrimary={showPrimary}
          onKeyboard={dictation.keyboard}
          onStart={dictation.start}
          onFinish={dictation.finish}
          onCancel={dictation.cancel}
          onEnterCancel={dictation.enteredCancelTarget}
        />
      ) : (
        <View
          style={
            ios
              ? capsule
              : [
                  styles.card,
                  {
                    backgroundColor: theme.colors.composer,
                    borderColor: theme.colors.border,
                    borderRadius: theme.radius.xl,
                  },
                ]
          }
        >
          <View style={ios ? styles.capsuleRow : styles.topRow}>
            {ios ? microphone && <View style={styles.iconSlot}>{microphone}</View> : addButton}
            <TextInput
              ref={dictation.input}
              value={value}
              onSelectionChange={(event) =>
                dictation.onSelectionChange(event.nativeEvent.selection)
              }
              onChangeText={onChangeText}
              placeholder={
                isRunning
                  ? t('chat.steerPlaceholder')
                  : t('chat.messagePlaceholder', { assistant: assistantName })
              }
              placeholderTextColor={theme.colors.inkFaint}
              multiline
              editable={!submitting}
              style={[
                styles.input,
                theme.typography.body,
                ios && styles.capsuleInput,
                { color: theme.colors.inkStrong },
              ]}
            />

            {!ios && microphone}
            {actions}
          </View>
          {!ios && meta}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  thumbnail: { width: 28, height: 28, borderRadius: 6 },
  concealed: { opacity: 0 },
  flex: { flex: 1 },
  quoteBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 12,
    paddingRight: 4,
    paddingVertical: 6,
    gap: 8,
  },
  chipsScroll: {
    paddingBottom: 8,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 5,
    gap: 6,
    maxWidth: 210,
  },
  chipText: {
    flexShrink: 1,
  },
  card: {
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingTop: 6,
    paddingBottom: 8,
    gap: 6,
  },
  capsule: {
    borderWidth: 1,
    borderRadius: 27,
    paddingHorizontal: 5,
    paddingVertical: 4,
  },
  capsuleRow: { flexDirection: 'row', alignItems: 'flex-end' },
  iconSlot: { width: 42, height: 44, alignItems: 'center', justifyContent: 'center' },
  actions: { flexDirection: 'row', alignItems: 'center' },
  capsuleInput: { minHeight: 44, fontSize: 16, paddingVertical: 10, paddingHorizontal: 5 },
  sendCircle: { width: 36, height: 36, marginBottom: 0 },
  infoRow: { paddingHorizontal: 10, marginBottom: 2 },
  infoControl: { minHeight: 34, gap: 3 },
  infoText: { fontSize: 12.5, fontWeight: '500' },
  topRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 6,
  },
  input: {
    flex: 1,
    maxHeight: 120,
    paddingTop: 8,
    paddingBottom: 8,
    paddingHorizontal: 4,
  },
  sendBtn: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
  },
  metaChip: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    maxWidth: '48%',
  },
  metaText: {
    flexShrink: 1,
  },
});
