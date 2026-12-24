import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import type { RuntimePermission } from '@hi-harness/contracts';
import { PushDiagnostics } from './PushDiagnostics';
import { useLocale } from '../i18n/locale';
import { useTheme } from '../theme/theme';
import {
  AppBar,
  AppBottomSheet,
  Button,
  DateSeparator,
  Divider,
  EmptyState,
  ErrorState,
  HaiAvatar,
  IconButton,
  InitialAvatar,
  ListRow,
  LoadingState,
  Screen,
  SearchField,
  SectionHeader,
  StatusLabel,
  TextField,
  UnderlineTabs,
} from '../ui';
import { Composer, type PendingAttachmentChip } from '../features/chat/Composer';
import { getChatFixtures, type ChatDemoMode } from '../features/chat/fixtures';
import { MessageList } from '../features/chat/MessageList';
import { PermissionPickerSheet } from '../features/chat/PermissionPickerSheet';
import { RunStepsBottomSheet } from '../features/chat/RunStepsTimeline';

type WorkbenchComposerPreset = 'idle' | 'running-text' | 'running-attachment' | 'offline';
type WorkbenchTab = 'all' | 'unread';

/**
 * Built-in development UI Workbench (DEV-only, unreachable in Release builds).
 *
 * Directly imports and renders the EXACT SAME production UI primitives and chat domain components
 * used by LiveChatScreen—differing ONLY in local fixture data and callback logging (UI-01, UI-09).
 */
export function UiWorkbenchScreen({
  demoMode,
  onChangeDemoMode,
  onBackToChat,
}: {
  demoMode: ChatDemoMode;
  onChangeDemoMode: (mode: ChatDemoMode) => void;
  onBackToChat: () => void;
}) {
  const { theme, mode, setPreference } = useTheme();
  const { language, setLanguage, t } = useLocale();
  const { height } = useWindowDimensions();
  const fixtures = useMemo(() => getChatFixtures(language), [language]);

  const [searchValue, setSearchValue] = useState('');
  const [textFieldValue, setTextFieldValue] = useState('');
  const [sampleTab, setSampleTab] = useState<WorkbenchTab>('all');
  const [composerValue, setComposerValue] = useState('');
  const [composerPreset, setComposerPreset] = useState<WorkbenchComposerPreset>('idle');
  const [permission, setPermission] = useState<RuntimePermission>('auto');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [permissionOpen, setPermissionOpen] = useState(false);
  const [actionLog, setActionLog] = useState<string[]>([]);

  const recordAction = (entry: string) => {
    setActionLog((prev) => [entry, ...prev].slice(0, 6));
  };

  const composerIsRunning =
    composerPreset === 'running-text' || composerPreset === 'running-attachment';
  const composerAttachments: readonly PendingAttachmentChip[] =
    composerPreset === 'running-attachment' ? [fixtures.sampleAttachment] : [];

  return (
    <Screen
      edges={['top', 'bottom']}
      keyboardAvoiding
      header={
        <AppBar
          title={t('workbench.title')}
          left={
            <IconButton
              icon="chevron-left"
              accessibilityLabel={t('common.back')}
              onPress={onBackToChat}
            />
          }
        />
      }
    >
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingHorizontal: theme.spacing.lg, paddingBottom: theme.spacing.xxl },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <SectionHeader label={t('workbench.theme')} />
        <View style={[styles.pillRow, { gap: theme.spacing.xs }]}>
          <Button
            label={t('workbench.light')}
            size="pill-sm"
            variant={mode === 'light' ? 'primary' : 'outline'}
            onPress={() => setPreference('light')}
          />
          <Button
            label={t('workbench.dark')}
            size="pill-sm"
            variant={mode === 'dark' ? 'primary' : 'outline'}
            onPress={() => setPreference('dark')}
          />
          <Button
            label="EN"
            size="pill-sm"
            variant={language === 'en' ? 'primary' : 'outline'}
            onPress={() => setLanguage('en')}
          />
          <Button
            label="中文"
            size="pill-sm"
            variant={language === 'zh-CN' ? 'primary' : 'outline'}
            onPress={() => setLanguage('zh-CN')}
          />
        </View>

        {__DEV__ && <PushDiagnostics />}
        <SectionHeader label={t('workbench.callbackLog')} />
        <View
          style={[
            styles.logBox,
            {
              backgroundColor: theme.colors.surfaceSubtle,
              borderColor: theme.colors.border,
              borderRadius: theme.radius.md,
              padding: theme.spacing.sm,
            },
          ]}
        >
          {actionLog.length === 0 ? (
            <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
              {t('workbench.noActionsYet')}
            </Text>
          ) : (
            actionLog.map((line, idx) => (
              <Text key={idx} style={[theme.typography.mono, { color: theme.colors.inkStrong }]}>
                {`• ${line}`}
              </Text>
            ))
          )}
        </View>

        <SectionHeader label={t('workbench.demoStates')} />
        <View style={styles.column}>
          <ListRow
            title={t('workbench.stateDefault')}
            selected={demoMode === 'default'}
            showDivider
            onPress={() => {
              onChangeDemoMode('default');
              recordAction('demoMode -> default');
            }}
          />
          <ListRow
            title={t('workbench.stateRunning')}
            selected={demoMode === 'running'}
            showDivider
            onPress={() => {
              onChangeDemoMode('running');
              recordAction('demoMode -> running');
            }}
          />
          <ListRow
            title={t('workbench.stateApproval')}
            selected={demoMode === 'approval'}
            onPress={() => {
              onChangeDemoMode('approval');
              recordAction('demoMode -> approval');
            }}
          />
        </View>

        <Divider />

        <SectionHeader label={t('workbench.primitives')} />
        <View style={[styles.pillRow, { gap: theme.spacing.xs }]}>
          <Button
            label="Primary"
            variant="primary"
            size="pill-sm"
            onPress={() => recordAction('Button: primary')}
          />
          <Button
            label="Outline"
            variant="outline"
            size="pill-sm"
            onPress={() => recordAction('Button: outline')}
          />
          <Button
            label="Secondary"
            variant="secondary"
            size="pill-sm"
            onPress={() => recordAction('Button: secondary')}
          />
          <Button
            label="Danger"
            variant="destructive"
            size="pill-sm"
            onPress={() => recordAction('Button: destructive')}
          />
        </View>

        <View style={[styles.block, { gap: theme.spacing.xs }]}>
          <Button
            label={t('workbench.openSheet')}
            variant="outline"
            fullWidth
            onPress={() => setSheetOpen(true)}
          />
          <Button
            label={t('workbench.openRunSteps')}
            variant="outline"
            fullWidth
            onPress={() => setStepsOpen(true)}
          />
          <Button
            label={t('workbench.openPermission')}
            variant="outline"
            fullWidth
            onPress={() => setPermissionOpen(true)}
          />
        </View>

        <View style={styles.block}>
          <SearchField
            value={searchValue}
            onChangeText={setSearchValue}
            placeholder={t('chat.sheet.searchChats')}
          />
        </View>

        <View style={styles.block}>
          <TextField
            label={t('chat.sidechat.nameLabel')}
            value={textFieldValue}
            onChangeText={setTextFieldValue}
            placeholder={t('chat.messagePlaceholder', { assistant: t('assistantName') })}
          />
        </View>

        <View style={styles.edgeToEdge}>
          <UnderlineTabs
            tabs={[
              { id: 'all', label: t('notifications.all') },
              { id: 'unread', label: t('notifications.unread') },
            ]}
            value={sampleTab}
            onChange={(next) => {
              setSampleTab(next);
              recordAction(`UnderlineTabs -> ${next}`);
            }}
          />
        </View>

        <View style={styles.statusGrid}>
          <StatusLabel tone="success" label={t('chat.completed')} meta="16:12" />
          <StatusLabel tone="neutral" label={t('chat.running')} />
          <StatusLabel tone="warning" label={t('chat.waitingApproval')} />
          <StatusLabel tone="danger" label={t('chat.permission.full')} />
        </View>

        <View style={styles.avatarRow}>
          <HaiAvatar size={28} />
          <InitialAvatar label="Lin" size={32} />
          <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
            {`${theme.mode.toUpperCase()} · ${theme.colors.canvas}`}
          </Text>
        </View>

        <SectionHeader label={t('workbench.stateViews')} />
        <View
          style={[
            styles.statePreviewCard,
            {
              backgroundColor: theme.colors.surfaceSubtle,
              borderColor: theme.colors.border,
              borderRadius: theme.radius.md,
            },
          ]}
        >
          <LoadingState label={t('common.loading')} />
          <Divider />
          <EmptyState icon="bell" title={t('notifications.empty')} />
          <Divider />
          <ErrorState
            message={t('connect.failedGeneric')}
            onRetry={() => recordAction('ErrorState: retry')}
          />
        </View>

        <DateSeparator label="2026-12-12" />

        <SectionHeader label={t('workbench.domain')} />
        <View style={[styles.edgeToEdge, { height: height * 0.65 }]}>
          <MessageList
            messages={[fixtures.userMessage, fixtures.assistantMessage]}
            artifacts={fixtures.sampleArtifacts}
            assistantName={t('assistantName')}
            failedSends={[fixtures.failedSend]}
            isRunning={demoMode !== 'default'}
            runStatus={demoMode === 'approval' ? 'awaiting_approval' : 'running'}
            streamingText={
              demoMode !== 'running'
                ? ''
                : language === 'zh-CN'
                  ? '正在核对最新构建日志与双端测试结果…'
                  : 'Checking latest build logs and cross-platform test output…'
            }
            pendingApprovals={
              demoMode === 'approval'
                ? [fixtures.commandApproval, fixtures.fileChangeApproval, fixtures.oneTimeApproval]
                : []
            }
            userInputRequests={demoMode === 'approval' ? [fixtures.userInputRequest] : []}
            onApprovalDecision={(id, decision) => recordAction(`Approval(${id}) -> ${decision}`)}
            onSubmitUserInput={(_runId, id, answers) =>
              recordAction(`UserInput(${id}) -> ${JSON.stringify(answers)}`)
            }
            onLongPressMessage={(msg) => recordAction(`Long press: ${msg.id}`)}
            onCopyMessage={(msg) => recordAction(`Copy: ${msg.id}`)}
            onOpenArtifact={(art) => recordAction(`Artifact: ${art.title}`)}
            onViewSteps={() => {
              recordAction('AssistantMessage: viewSteps');
              setStepsOpen(true);
            }}
            onRetryFailedSend={(id) => recordAction(`FailedSend: retry(${id})`)}
            onDismissFailedSend={(id) => recordAction(`FailedSend: dismiss(${id})`)}
          />
        </View>

        <SectionHeader label={t('workbench.composerState')} />
        <View style={[styles.pillRow, { gap: theme.spacing.xs, marginBottom: theme.spacing.sm }]}>
          {(
            [
              ['idle', t('workbench.stateIdle')],
              ['running-text', t('workbench.stateRunningText')],
              ['running-attachment', t('workbench.stateRunningAttachment')],
              ['offline', t('workbench.stateOffline')],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              label={label}
              size="pill-sm"
              variant={composerPreset === id ? 'primary' : 'outline'}
              onPress={() => {
                setComposerPreset(id);
                if (id === 'running-text' && !composerValue) {
                  setComposerValue(language === 'zh-CN' ? '补充检查 Android' : 'Check Android too');
                }
                if (id === 'running-attachment') {
                  setComposerValue('');
                }
                recordAction(`Composer preset -> ${id}`);
              }}
            />
          ))}
        </View>

        <View style={styles.edgeToEdge}>
          <Composer
            assistantName={t('assistantName')}
            value={composerValue}
            onChangeText={setComposerValue}
            isRunning={composerIsRunning}
            isOffline={composerPreset === 'offline'}
            pendingAttachments={composerAttachments}
            onRemovePendingAttachment={() => {
              setComposerPreset('idle');
              recordAction('Composer: removeAttachment');
            }}
            modelLabel="gpt-5.4"
            permission={permission}
            onOpenAdd={() => {
              recordAction('Composer: openAdd');
              setSheetOpen(true);
            }}
            onOpenModel={() => {
              recordAction('Composer: openModel');
              setSheetOpen(true);
            }}
            onOpenPermission={() => {
              recordAction('Composer: openPermission');
              setPermissionOpen(true);
            }}
            onSend={() => {
              recordAction(`Composer: onSend("${composerValue}")`);
              setComposerValue('');
            }}
            onSteer={() => {
              recordAction(`Composer: onSteer("${composerValue}")`);
              setComposerValue('');
            }}
            onStop={() => {
              recordAction('Composer: onStop');
            }}
          />
        </View>
      </ScrollView>

      <AppBottomSheet
        visible={sheetOpen}
        title={t('workbench.sheetSampleTitle')}
        onClose={() => setSheetOpen(false)}
      >
        <Text
          style={[
            theme.typography.body,
            { color: theme.colors.inkSecondary, marginBottom: theme.spacing.md },
          ]}
        >
          {t('workbench.sheetSampleBody')}
        </Text>
        <Button label={t('common.done')} fullWidth onPress={() => setSheetOpen(false)} />
      </AppBottomSheet>

      <RunStepsBottomSheet
        visible={stepsOpen}
        heading={t('nav.mainChat')}
        steps={fixtures.runSteps}
        onClose={() => setStepsOpen(false)}
      />

      <PermissionPickerSheet
        visible={permissionOpen}
        activePermission={permission}
        harnessLabel="codex"
        scopeHint={t('chat.permission.scopeMain')}
        onSelect={(next) => {
          setPermission(next);
          setPermissionOpen(false);
          recordAction(`PermissionPicker -> ${next}`);
        }}
        onClose={() => setPermissionOpen(false)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingTop: 6,
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  column: {
    marginHorizontal: -18,
  },
  block: {
    marginTop: 12,
  },
  logBox: {
    borderWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  statusGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 14,
    marginTop: 14,
  },
  avatarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 14,
    marginBottom: 8,
  },
  statePreviewCard: {
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  edgeToEdge: {
    marginHorizontal: -18,
  },
});
