import { nativeApplicationVersion, nativeBuildVersion } from 'expo-application';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { OutputSettings } from '@hi-harness/contracts';
import { useTheme, type AppearancePreference } from '../../theme/theme';
import { ComputerUseSettings, getComputerUse } from './ComputerUseSettings';
import { PushSettings } from './PushSettings';
import { dictationPreference } from '../chat/useDictation';
import { PrivacyPolicy } from '../privacy/PrivacyPolicy';
import { useLocale } from '../../i18n/locale';
import type { SettingsView } from '../../state/navigation';
import { SavedLogins, methodLabel } from '../connection/SavedLogins';
import { useConnection } from '../../session/connection-manager';
import { useChatCoordinator } from '../../session/chat-coordinator';
import {
  AppBar,
  AppBottomSheet,
  Button,
  FieldInput,
  HaiAvatar,
  IconButton,
  InitialAvatar,
  ListRow,
  SectionHeader,
  StatusLabel,
} from '../../ui';

const REMINDER_INTERVALS = [0, 5, 10, 15, 30, 60, 120] as const;

function pad2(n: number): string {
  return String(Math.max(0, Math.min(59, Math.trunc(n)))).padStart(2, '0');
}

function formatHm(hour: number, minute: number): string {
  return `${pad2(Math.min(23, hour))}:${pad2(minute)}`;
}

function parseHm(value: string): { hour: number; minute: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

function DictationSetting() {
  const { t } = useLocale();
  const { theme } = useTheme();
  const setting = dictationPreference;
  const [allowed, setAllowed] = useState(() => setting?.get() ?? false);
  if (!setting) return null;
  return (
    <>
      <SectionHeader label={t('settings.dictation')} />
      <View style={[styles.switchRow, { borderBottomColor: theme.colors.border }]}>
        <Text style={[styles.switchLabel, styles.flexOne, { color: theme.colors.inkStrong }]}>
          {t('settings.dictation.online')}
        </Text>
        <Switch
          accessibilityLabel={t('settings.dictation.online')}
          value={allowed}
          onValueChange={(value) => {
            setting.set(value);
            setAllowed(setting.get());
          }}
        />
      </View>
      <Text style={[styles.hintText, { color: theme.colors.inkSecondary }]}>
        {t(allowed ? 'settings.dictation.automatic' : 'settings.dictation.local')}
      </Text>
    </>
  );
}

export function SettingsScreen({
  view,
  onBack,
  onOpen,
  onOpenActivity,
  onAddConnection,
}: {
  view: SettingsView;
  onBack(): void;
  onOpen(view: SettingsView): void;
  onOpenActivity(): void;
  onAddConnection(): void;
}) {
  const { theme, preference, setPreference } = useTheme();
  const { language, languagePreference, setLanguage, t } = useLocale();
  const isZh = language === 'zh-CN';
  const { session, activeProfile, selectAgent, signOut, iosPush } = useConnection();
  const profile = session?.profile ?? activeProfile;
  const { client, syncState } = useChatCoordinator();

  const [assistantSheetOpen, setAssistantSheetOpen] = useState(false);
  const [appearanceSheetOpen, setAppearanceSheetOpen] = useState(false);
  const [languageSheetOpen, setLanguageSheetOpen] = useState(false);
  const [signOutSheetOpen, setSignOutSheetOpen] = useState(false);

  const [outputSettings, setOutputSettings] = useState<OutputSettings | null>(null);
  const [loadingOutput, setLoadingOutput] = useState(false);
  const [savingOutput, setSavingOutput] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [quietSheetOpen, setQuietSheetOpen] = useState(false);
  const [startDraft, setStartDraft] = useState('22:00');
  const [endDraft, setEndDraft] = useState('08:00');
  const [quietError, setQuietError] = useState<string | null>(null);
  const [intervalSheetOpen, setIntervalSheetOpen] = useState(false);

  const loadOutputSettings = useCallback(async () => {
    if (!client) return;
    setLoadingOutput(true);
    try {
      const settings = await client.outputSettings();
      setOutputSettings(settings);
      setStartDraft(formatHm(settings.quietStart, settings.quietStartMinute));
      setEndDraft(formatHm(settings.quietEnd, settings.quietEndMinute));
    } catch {
      // Keep prior state
    } finally {
      setLoadingOutput(false);
    }
  }, [client]);

  useEffect(() => {
    if (view === 'output-rules') {
      void loadOutputSettings();
    }
  }, [loadOutputSettings, view]);

  const updateOutput = async (patch: Partial<OutputSettings>) => {
    if (savingOutput) return false;
    if (!client) {
      setSaveFailed(true);
      return false;
    }
    setSavingOutput(true);
    setSaveFailed(false);
    try {
      const next = await client.saveOutputSettings(patch);
      setOutputSettings(next);
      return true;
    } catch {
      setSaveFailed(true);
      return false;
    } finally {
      setSavingOutput(false);
    }
  };

  const activeAgent = session?.agents.find((a) => a.agentId === session.agentId);
  const assistantName = activeAgent?.name || t('assistantName');
  const displayName = profile?.accountName || profile?.accountEmail || 'Account';

  const appearanceLabel =
    preference === 'light'
      ? t('settings.appearanceLight')
      : preference === 'dark'
        ? t('settings.appearanceDark')
        : t('settings.appearanceSystem');

  const languageLabels = {
    system: t('settings.langSystem'),
    'zh-CN': t('settings.langZh'),
    en: t('settings.langEn'),
  };

  const backButton = (
    <IconButton icon="chevron-left" onPress={onBack} accessibilityLabel={t('common.back')} />
  );

  if (view === 'about') {
    const version = nativeApplicationVersion;
    const build = nativeBuildVersion;
    return (
      <SafeAreaView
        style={[styles.screen, { backgroundColor: theme.colors.canvas }]}
        edges={['top', 'bottom']}
      >
        <AppBar title={t('settings.about')} left={backButton} />
        <View style={styles.aboutContainer}>
          <HaiAvatar size={64} />
          <Text style={[styles.aboutBrand, { color: theme.colors.inkStrong }]}>{t('brand')}</Text>
          {version && (
            <Text selectable style={[styles.aboutVersion, { color: theme.colors.inkMuted }]}>
              {t('settings.version', { version: build ? `${version} (${build})` : version })}
            </Text>
          )}
          <PrivacyPolicy />
        </View>
      </SafeAreaView>
    );
  }

  if (view === 'account') {
    return (
      <SafeAreaView
        style={[styles.screen, { backgroundColor: theme.colors.canvas }]}
        edges={['top', 'bottom']}
      >
        <AppBar title={t('settings.account')} left={backButton} />
        <ScrollView contentContainerStyle={styles.scrollPadded}>
          <View style={styles.accountHeader}>
            <InitialAvatar label={displayName} size={46} />
            <View style={styles.accountMeta}>
              <Text style={[styles.accountName, { color: theme.colors.inkStrong }]}>
                {displayName}
              </Text>
              {profile?.accountEmail && profile.accountEmail !== displayName ? (
                <Text style={[styles.accountEmail, { color: theme.colors.inkMuted }]}>
                  {profile.accountEmail}
                </Text>
              ) : null}
            </View>
          </View>

          <View style={styles.metaTable}>
            <View style={[styles.metaRow, { borderBottomColor: theme.colors.border }]}>
              <Text style={[styles.metaKey, { color: theme.colors.inkMuted }]}>
                {t('settings.runtime')}
              </Text>
              <Text style={[styles.metaVal, { color: theme.colors.inkStrong }]} numberOfLines={1}>
                {profile?.hostName || profile?.endpoint || '—'}
              </Text>
            </View>
            <View style={[styles.metaRow, { borderBottomColor: theme.colors.border }]}>
              <Text style={[styles.metaKey, { color: theme.colors.inkMuted }]}>
                {t('settings.trust')}
              </Text>
              {profile && 'hostId' in profile ? (
                <StatusLabel
                  tone="success"
                  icon="shield-check"
                  label={t(
                    profile.transportKind === 'hub' ? 'connect.hubE2ee' : 'connect.directE2ee',
                  )}
                />
              ) : (
                <Text style={[styles.metaVal, { color: theme.colors.inkStrong }]}>
                  {profile?.trustMode === 'pin'
                    ? t('connect.pasteTrustPin')
                    : t('connect.pasteTrustCa')}
                </Text>
              )}
            </View>
          </View>

          <SavedLogins syncState={syncState} />

          <ListRow
            title={t('connect.addRuntime')}
            icon="plus"
            showChevron
            showDivider
            onPress={onAddConnection}
          />

          <Pressable
            onPress={() => setSignOutSheetOpen(true)}
            style={({ pressed }) => [styles.signOutButton, pressed && { opacity: 0.65 }]}
            accessibilityRole="button"
          >
            <Text style={[styles.signOutText, { color: theme.colors.danger }]}>
              {t('settings.signOut')}
            </Text>
          </Pressable>
        </ScrollView>

        <AppBottomSheet
          visible={signOutSheetOpen}
          title={t('settings.signOutConfirmTitle')}
          onClose={() => setSignOutSheetOpen(false)}
        >
          <View style={styles.confirmSheetBody}>
            <Text style={[styles.confirmSheetCopy, { color: theme.colors.inkSecondary }]}>
              {profile
                ? [profile.hostName, profile.accountEmail, t(methodLabel(profile))].join(' · ') +
                  '\n\n'
                : ''}
              {t('settings.signOutConfirmBody')}
            </Text>
            <View style={styles.confirmSheetRow}>
              <View style={styles.flexOne}>
                <Button
                  label={t('common.cancel')}
                  variant="secondary"
                  fullWidth
                  onPress={() => setSignOutSheetOpen(false)}
                />
              </View>
              <View style={styles.flexOne}>
                <Button
                  label={t('settings.signOut')}
                  variant="destructive"
                  fullWidth
                  onPress={() => {
                    setSignOutSheetOpen(false);
                    void signOut().catch(() => Alert.alert(t('connect.cleanupError')));
                  }}
                />
              </View>
            </View>
          </View>
        </AppBottomSheet>
      </SafeAreaView>
    );
  }

  if (view === 'output-rules') {
    const startStr = outputSettings
      ? formatHm(outputSettings.quietStart, outputSettings.quietStartMinute)
      : '22:00';
    const endStr = outputSettings
      ? formatHm(outputSettings.quietEnd, outputSettings.quietEndMinute)
      : '08:00';
    const isOvernight =
      outputSettings != null &&
      outputSettings.quietStart * 60 + outputSettings.quietStartMinute >=
        outputSettings.quietEnd * 60 + outputSettings.quietEndMinute;
    const endDisplay = isOvernight ? (isZh ? `次日 ${endStr}` : `${endStr} next day`) : endStr;

    const cooldown = outputSettings?.cooldownMinutes ?? 15;
    const intervalLabel =
      cooldown <= 0 ? t('settings.noInterval') : t('settings.minutes', { count: String(cooldown) });

    const saveError = saveFailed ? (
      <Text accessibilityRole="alert" style={[styles.quietError, { color: theme.colors.danger }]}>
        {t('common.saveFailed')}
      </Text>
    ) : null;
    const editQuietHours = () => {
      setQuietError(null);
      setSaveFailed(false);
      setQuietSheetOpen(true);
    };
    const saveQuietHours = async () => {
      const parsedStart = parseHm(startDraft);
      const parsedEnd = parseHm(endDraft);
      if (!parsedStart || !parsedEnd) {
        setQuietError(
          isZh ? '请输入有效的 HH:MM 时间（如 22:00）' : 'Enter valid HH:MM times (e.g. 22:00)',
        );
        return;
      }
      setQuietError(null);
      const saved = await updateOutput({
        quietStart: parsedStart.hour,
        quietStartMinute: parsedStart.minute,
        quietEnd: parsedEnd.hour,
        quietEndMinute: parsedEnd.minute,
      });
      if (saved) setQuietSheetOpen(false);
    };

    return (
      <SafeAreaView
        style={[styles.screen, { backgroundColor: theme.colors.canvas }]}
        edges={['top', 'bottom']}
      >
        <AppBar title={t('settings.outputRules')} left={backButton} />
        {loadingOutput && !outputSettings ? (
          <View style={styles.centered}>
            <ActivityIndicator color={theme.colors.calloutBar} />
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.scrollPadded}>
            <SectionHeader label={t('settings.delivery')} />
            {!quietSheetOpen && !intervalSheetOpen ? saveError : null}
            <View style={[styles.switchRow, { borderBottomColor: theme.colors.border }]}>
              <Text style={[styles.switchLabel, { color: theme.colors.inkStrong }]}>
                {t('settings.quietHours')}
              </Text>
              <Switch
                value={outputSettings?.quietEnabled ?? false}
                disabled={savingOutput}
                onValueChange={(value) => void updateOutput({ quietEnabled: value })}
                trackColor={{ false: theme.colors.borderStrong, true: theme.colors.inkStrong }}
                thumbColor={theme.colors.canvas}
              />
            </View>
            <ListRow
              title={t('settings.start')}
              trailingText={startStr}
              showChevron
              showDivider
              onPress={savingOutput ? undefined : editQuietHours}
            />
            <ListRow
              title={t('settings.end')}
              trailingText={endDisplay}
              showChevron
              onPress={savingOutput ? undefined : editQuietHours}
            />
            <Text style={[styles.hintText, { color: theme.colors.inkMuted }]}>
              {t('settings.quietHoursHint')}
            </Text>

            <SectionHeader label={t('settings.proactiveReminders')} />
            <ListRow
              title={t('settings.reminderInterval')}
              trailingText={intervalLabel}
              showChevron
              onPress={
                savingOutput
                  ? undefined
                  : () => {
                      setSaveFailed(false);
                      setIntervalSheetOpen(true);
                    }
              }
            />
          </ScrollView>
        )}

        <AppBottomSheet
          visible={quietSheetOpen}
          title={t('settings.quietHours')}
          onClose={() => {
            setQuietSheetOpen(false);
            setSaveFailed(false);
          }}
        >
          <View style={styles.quietSheetBody}>
            <View style={styles.quietRow}>
              <View style={styles.flexOne}>
                <Text style={[styles.quietFieldLabel, { color: theme.colors.inkSecondary }]}>
                  {t('settings.start')}
                </Text>
                <FieldInput
                  editable={!savingOutput}
                  value={startDraft}
                  onChangeText={setStartDraft}
                  placeholder="22:00"
                  placeholderTextColor={theme.colors.inkFaint}
                  keyboardType="numbers-and-punctuation"
                  style={[
                    styles.timeInput,
                    {
                      borderColor: theme.colors.borderStrong,
                      color: theme.colors.inkStrong,
                      backgroundColor: theme.colors.canvas,
                    },
                  ]}
                />
              </View>
              <View style={styles.flexOne}>
                <Text style={[styles.quietFieldLabel, { color: theme.colors.inkSecondary }]}>
                  {t('settings.end')}
                </Text>
                <FieldInput
                  editable={!savingOutput}
                  value={endDraft}
                  onChangeText={setEndDraft}
                  placeholder="08:00"
                  placeholderTextColor={theme.colors.inkFaint}
                  keyboardType="numbers-and-punctuation"
                  style={[
                    styles.timeInput,
                    {
                      borderColor: theme.colors.borderStrong,
                      color: theme.colors.inkStrong,
                      backgroundColor: theme.colors.canvas,
                    },
                  ]}
                />
              </View>
            </View>
            {quietError ? (
              <Text style={[styles.quietError, { color: theme.colors.danger }]}>{quietError}</Text>
            ) : (
              saveError
            )}
            <Button
              label={t('common.save')}
              variant="primary"
              fullWidth
              disabled={savingOutput}
              onPress={() => void saveQuietHours()}
            />
          </View>
        </AppBottomSheet>

        <AppBottomSheet
          visible={intervalSheetOpen}
          title={t('settings.reminderInterval')}
          onClose={() => {
            setIntervalSheetOpen(false);
            setSaveFailed(false);
          }}
        >
          {saveError}
          {REMINDER_INTERVALS.map((minutes, idx) => (
            <ListRow
              key={minutes}
              title={
                minutes === 0
                  ? t('settings.noInterval')
                  : t('settings.minutes', { count: String(minutes) })
              }
              selected={cooldown === minutes}
              showDivider={idx < REMINDER_INTERVALS.length - 1}
              onPress={
                savingOutput
                  ? undefined
                  : async () => {
                      if (await updateOutput({ cooldownMinutes: minutes }))
                        setIntervalSheetOpen(false);
                    }
              }
            />
          ))}
        </AppBottomSheet>
      </SafeAreaView>
    );
  }

  if (view === 'push' && iosPush) {
    return (
      <SafeAreaView
        style={[styles.screen, { backgroundColor: theme.colors.canvas }]}
        edges={['top', 'bottom']}
      >
        <AppBar title={t('push.title')} left={backButton} />
        <ScrollView contentContainerStyle={styles.scrollPadded}>
          <PushSettings />
        </ScrollView>
      </SafeAreaView>
    );
  }

  const computerUse = getComputerUse();
  if (view === 'computer-use' && computerUse) {
    return (
      <SafeAreaView
        style={[styles.screen, { backgroundColor: theme.colors.canvas }]}
        edges={['top', 'bottom']}
      >
        <AppBar title={t('settings.accessibility')} left={backButton} />
        <ScrollView contentContainerStyle={styles.scrollPadded}>
          <ComputerUseSettings native={computerUse} />
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (view === 'general') {
    return (
      <SafeAreaView
        style={[styles.screen, { backgroundColor: theme.colors.canvas }]}
        edges={['top', 'bottom']}
      >
        <AppBar title={t('settings.general')} left={backButton} />
        <ScrollView contentContainerStyle={styles.scrollPadded}>
          <Pressable
            disabled={!session?.agents.length}
            onPress={() => setAssistantSheetOpen(true)}
            style={({ pressed }) => [styles.profileRow, pressed && { opacity: 0.7 }]}
          >
            <HaiAvatar size={32} />
            <View style={styles.profileRowMeta}>
              <Text style={[styles.profileRowTitle, { color: theme.colors.inkStrong }]}>
                {t('settings.currentAssistant')}
              </Text>
            </View>
            <Text style={[styles.rightValue, { color: theme.colors.inkMuted }]}>
              {assistantName}
            </Text>
            <Text style={[styles.chevronText, { color: theme.colors.inkFaint }]}>›</Text>
          </Pressable>

          <SectionHeader label={t('settings.thisDevice')} />
          <ListRow
            title={t('settings.appearance')}
            icon="sun"
            trailingText={appearanceLabel}
            showChevron
            showDivider
            onPress={() => setAppearanceSheetOpen(true)}
          />
          <ListRow
            title={t('settings.language')}
            icon="globe"
            trailingText={languageLabels[languagePreference]}
            showChevron
            showDivider
            onPress={() => setLanguageSheetOpen(true)}
          />
          {computerUse && (
            <ListRow
              title={t('settings.accessibility')}
              icon="accessibility"
              showChevron
              showDivider
              onPress={() => onOpen('computer-use')}
            />
          )}
          <ListRow
            title={t('settings.about')}
            icon="info"
            trailingText="1.0.0"
            showChevron
            onPress={() => onOpen('about')}
          />
          {dictationPreference && <DictationSetting />}
        </ScrollView>

        <AppBottomSheet
          visible={assistantSheetOpen}
          title={t('settings.currentAssistant')}
          onClose={() => setAssistantSheetOpen(false)}
        >
          {(session?.agents ?? []).map((agent, idx, arr) => (
            <ListRow
              key={agent.agentId}
              title={agent.name}
              selected={agent.agentId === session?.agentId}
              showDivider={idx < arr.length - 1}
              onPress={() => {
                setAssistantSheetOpen(false);
                void selectAgent(agent.agentId);
              }}
            />
          ))}
        </AppBottomSheet>

        <AppBottomSheet
          visible={appearanceSheetOpen}
          title={t('settings.appearance')}
          onClose={() => setAppearanceSheetOpen(false)}
        >
          {(
            [
              ['system', t('settings.appearanceSystem')],
              ['light', t('settings.appearanceLight')],
              ['dark', t('settings.appearanceDark')],
            ] as readonly [AppearancePreference, string][]
          ).map(([val, label], idx, arr) => (
            <ListRow
              key={val}
              title={label}
              selected={preference === val}
              showDivider={idx < arr.length - 1}
              onPress={() => {
                setPreference(val);
                setAppearanceSheetOpen(false);
              }}
            />
          ))}
        </AppBottomSheet>

        <AppBottomSheet
          visible={languageSheetOpen}
          title={t('settings.language')}
          onClose={() => setLanguageSheetOpen(false)}
        >
          {(['system', 'zh-CN', 'en'] as const).map((value, index, options) => (
            <ListRow
              key={value}
              title={languageLabels[value]}
              selected={languagePreference === value}
              showDivider={index < options.length - 1}
              onPress={() => {
                setLanguage(value);
                setLanguageSheetOpen(false);
              }}
            />
          ))}
        </AppBottomSheet>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: theme.colors.canvas }]} edges={['top']}>
      <AppBar title={t('settings.title')} left={backButton} />
      <ScrollView contentContainerStyle={styles.scrollPadded}>
        <ListRow
          title={t('settings.account')}
          leading={<InitialAvatar label={displayName} size={26} />}
          subtitle={[displayName, profile?.hostName].filter(Boolean).join(' · ')}
          showDivider
          showChevron
          onPress={() => onOpen('account')}
        />
        <ListRow
          title={t('settings.general')}
          icon="settings"
          showChevron
          showDivider
          onPress={() => onOpen('general')}
        />
        {iosPush && (
          <ListRow
            title={t('push.title')}
            icon="bell"
            showChevron
            showDivider
            onPress={() => onOpen('push')}
          />
        )}
        <ListRow
          title={t('settings.outputRules')}
          icon="bell"
          showChevron
          showDivider
          onPress={() => onOpen('output-rules')}
        />
        <ListRow
          title={t('settings.activity')}
          icon="activity"
          showChevron
          onPress={onOpenActivity}
        />

        <View style={[styles.hostNoteBox, { backgroundColor: theme.colors.surfaceSubtle }]}>
          <Text style={[styles.hostNoteText, { color: theme.colors.inkMuted }]}>
            {t('settings.hostOnlyNote')}
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  scrollPadded: { paddingHorizontal: 16, paddingBottom: 40 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  profileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    paddingVertical: 14,
    gap: 12,
  },
  profileRowMeta: { flex: 1, gap: 2 },
  profileRowTitle: { fontSize: 15, fontWeight: '500' },
  rightValue: { fontSize: 14, marginRight: 4 },
  chevronText: { fontSize: 18 },
  accountHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    paddingTop: 22,
    paddingBottom: 16,
    gap: 14,
  },
  accountMeta: { flex: 1, gap: 2 },
  accountName: { fontSize: 18, fontWeight: '700' },
  accountEmail: { fontSize: 13 },
  metaTable: { paddingHorizontal: 4, marginBottom: 8 },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  metaKey: { fontSize: 14 },
  metaVal: { fontSize: 14, fontWeight: '500', flexShrink: 1, textAlign: 'right' },
  signOutButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 18,
    marginTop: 12,
  },
  signOutText: { fontSize: 15, fontWeight: '600' },
  confirmSheetBody: { paddingHorizontal: 4, paddingBottom: 12, gap: 18 },
  confirmSheetCopy: { fontSize: 14, lineHeight: 20 },
  confirmSheetRow: { flexDirection: 'row', gap: 10 },
  flexOne: { flex: 1 },
  aboutContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingBottom: 60,
  },
  aboutBrand: { fontSize: 22, fontWeight: '700', letterSpacing: -0.4, marginTop: 4 },
  aboutVersion: { fontSize: 14 },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  switchLabel: { fontSize: 15, fontWeight: '500' },
  hintText: {
    fontSize: 12.5,
    lineHeight: 18,
    paddingHorizontal: 4,
    paddingTop: 10,
    paddingBottom: 8,
  },
  quietSheetBody: { paddingHorizontal: 4, paddingBottom: 12, gap: 14 },
  quietRow: { flexDirection: 'row', gap: 12 },
  quietFieldLabel: { fontSize: 13, marginBottom: 6 },
  timeInput: {
    height: 46,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    fontSize: 16,
    fontWeight: '500',
  },
  quietError: { fontSize: 13 },
  hostNoteBox: { marginTop: 24, padding: 14, borderRadius: 12 },
  hostNoteText: { fontSize: 13, lineHeight: 19 },
});
