import { useEffect, useId, useRef, useState } from 'react';
import { I18nProvider } from '@heroui/react/rac';
import { Button } from '@heroui/react/button';
import { Switch } from '@heroui/react/switch';
import {
  E164_PHONE_PATTERN,
  type VoiceCallEventCategory,
  type VoiceCallLocale,
  type VoiceCallProviderDescriptor,
  type VoiceCallProviderFieldDescriptor,
  type VoiceCallQuietMode,
  type VoiceCallRecord,
  type VoiceCallRecordState,
  type VoiceCallSettings,
  type VoiceCallSettingsUpdate,
} from '@hi-harness/contracts';
import { client } from '../../host/chat-client.js';
import { desktopLanguage, t } from '../../i18n/locale.js';
import { LoadingLabel } from '../../ui/loading.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { SettingsChoice } from './settings-choice.js';
import { SettingsFieldGroup } from './settings-field-group.js';
import { SettingsFormRow } from './settings-form-row.js';
import { SettingsTimeSelect } from './settings-time-select.js';
import {
  applyVoiceCallUpdateToDrafts,
  initialVoiceCallDrafts,
  type VoiceCallDraftState,
} from './voice-call-drafts.js';
import './voice-call-settings.css';

const delayPresets = [5, 10, 15, 30, 60];

function formatCategory(category: VoiceCallEventCategory): string {
  if (category === 'approval_pending') return t('settings.voiceCall.category.approvalPending');
  if (category === 'urgent_alert') return t('settings.voiceCall.category.urgentAlert');
  return t('settings.voiceCall.category.taskAttention');
}

function formatState(state: VoiceCallRecordState): string {
  switch (state) {
    case 'scheduled':
      return t('settings.voiceCall.state.scheduled');
    case 'dialing':
      return t('settings.voiceCall.state.dialing');
    case 'placed':
      return t('settings.voiceCall.state.placed');
    case 'answered':
      return t('settings.voiceCall.state.answered');
    case 'unanswered':
      return t('settings.voiceCall.state.unanswered');
    case 'failed':
      return t('settings.voiceCall.state.failed');
    case 'unknown_outcome':
      return t('settings.voiceCall.state.unknownOutcome');
    case 'skipped':
      return t('settings.voiceCall.state.skipped');
    case 'cancelled':
      return t('settings.voiceCall.state.cancelled');
  }
}

function stateToneClass(state: VoiceCallRecordState): string {
  if (state === 'answered' || state === 'placed') return 'voice-call-status-ok';
  if (state === 'failed' || state === 'unanswered' || state === 'unknown_outcome') {
    return 'voice-call-status-danger';
  }
  return 'voice-call-status-muted';
}

function localizedProviderName(descriptor: VoiceCallProviderDescriptor): string {
  if (desktopLanguage() === 'zh-CN' && descriptor.localization?.['zh-CN']?.name) {
    return descriptor.localization['zh-CN'].name;
  }
  return descriptor.name;
}

function localizedFieldLabel(field: VoiceCallProviderFieldDescriptor): string {
  if (desktopLanguage() === 'zh-CN' && field.localization?.['zh-CN']?.label) {
    return field.localization['zh-CN'].label;
  }
  return field.label;
}

function localizedFieldPlaceholder(field: VoiceCallProviderFieldDescriptor): string | undefined {
  if (desktopLanguage() === 'zh-CN' && field.localization?.['zh-CN']?.placeholder) {
    return field.localization['zh-CN'].placeholder;
  }
  return field.placeholder;
}

function providerReady(
  settings: VoiceCallSettings,
  providers: readonly VoiceCallProviderDescriptor[],
): boolean {
  if (!settings.provider) return false;
  const descriptor = providers.find((item) => item.id === settings.provider?.id);
  if (!descriptor) return false;
  for (const field of descriptor.fields) {
    if (!field.required) continue;
    if (field.kind === 'secret') {
      if (!settings.provider.configuredSecrets[field.key]) return false;
    } else if (!settings.provider.config[field.key]) {
      return false;
    }
  }
  return true;
}

function inputTypeForField(kind: VoiceCallProviderFieldDescriptor['kind']): string {
  if (kind === 'secret') return 'password';
  if (kind === 'tel') return 'tel';
  if (kind === 'url') return 'url';
  return 'text';
}

export function VoiceCallSettings() {
  const [providers, setProviders] = useState<readonly VoiceCallProviderDescriptor[]>([]);
  const [settings, setSettings] = useState<VoiceCallSettings>();
  const [records, setRecords] = useState<readonly VoiceCallRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'default' | 'danger'; text: string } | null>(
    null,
  );

  const [drafts, setDrafts] = useState<VoiceCallDraftState>({
    phoneInput: '',
    selectedProviderId: '',
    configDrafts: {},
    secretDrafts: {},
  });
  const { phoneInput, selectedProviderId, configDrafts, secretDrafts } = drafts;

  const [verificationSentTo, setVerificationSentTo] = useState<string | null>(null);
  const [verificationCode, setVerificationCode] = useState('');
  const [invalidCustomQuiet, setInvalidCustomQuiet] = useState(false);
  const quietErrorId = useId();
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const latestSave = useRef(0);

  async function refreshRecords() {
    try {
      const page = await client.voiceCallRecords({ limit: 10 });
      setRecords(page.items);
    } catch {
      // Keep previously loaded call history visible on transient refresh failure.
    }
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadFailed(false);
    Promise.all([
      client.voiceCallProviders(),
      client.voiceCallSettings(),
      client.voiceCallRecords({ limit: 10 }),
    ]).then(
      ([loadedProviders, loadedSettings, loadedRecords]) => {
        if (!active) return;
        setProviders(loadedProviders);
        setSettings(loadedSettings);
        setDrafts(initialVoiceCallDrafts(loadedSettings, loadedProviders));
        setRecords(loadedRecords.items);
        setLoading(false);
      },
      () => {
        if (!active) return;
        setLoadFailed(true);
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  // Ordered writes let controls that stay enabled (such as quiet hours) be edited again
  // while an earlier write is in flight without the requests racing each other. Only the
  // newest write may replace the settings the panel shows.
  function enqueueSettingsWrite(write: () => Promise<VoiceCallSettings>) {
    const sequence = ++latestSave.current;
    const request = saveQueue.current.then(write, write);
    saveQueue.current = request;
    return { sequence, request };
  }

  async function saveUpdate(update: VoiceCallSettingsUpdate, successMessage?: string) {
    setBusy(true);
    setFeedback(null);
    const { sequence, request } = enqueueSettingsWrite(() => client.saveVoiceCallSettings(update));
    try {
      const updated = await request;
      // An older response would overwrite optimistic edits that are still being saved.
      if (sequence === latestSave.current) setSettings(updated);
      setDrafts((current) => applyVoiceCallUpdateToDrafts(current, update, updated, providers));
      if (successMessage) setFeedback({ tone: 'default', text: successMessage });
      await refreshRecords();
      return updated;
    } catch (error) {
      setFeedback({
        tone: 'danger',
        text:
          error instanceof Error && error.message
            ? error.message
            : t('settings.voiceCall.saveFailed'),
      });
      if (sequence === latestSave.current) {
        // Replace optimistic edits with what the service actually stored, unless a newer
        // write started while this read was in flight.
        const stored = await client.voiceCallSettings().catch(() => null);
        if (stored && sequence === latestSave.current) setSettings(stored);
      }
      return null;
    } finally {
      if (sequence === latestSave.current) setBusy(false);
    }
  }

  if (loadFailed) {
    return (
      <SettingsFieldGroup
        title={t('settings.voiceCall.groupTitle')}
        description={t('settings.voiceCall.groupHint')}
        cardClassName="settings-form-group settings-rows-card"
      >
        <FeedbackToast
          tone="danger"
          timeout={0}
          action={{
            children: t('settings.connections.retry'),
            onPress: () => setAttempt((count) => count + 1),
          }}
        >
          {t('settings.voiceCall.loadFailed')}
        </FeedbackToast>
      </SettingsFieldGroup>
    );
  }

  if (loading || !settings) {
    return (
      <SettingsFieldGroup
        title={t('settings.voiceCall.groupTitle')}
        description={t('settings.voiceCall.groupHint')}
        cardClassName="settings-form-group settings-rows-card"
      >
        <LoadingLabel>{t('settings.memory.loading')}</LoadingLabel>
      </SettingsFieldGroup>
    );
  }

  const activeDescriptor =
    providers.find((item) => item.id === selectedProviderId) ?? providers[0] ?? null;
  const canVerify = Boolean(settings.phoneNumber && providerReady(settings, providers));
  const canEnable = Boolean(
    settings.phoneNumber && settings.phoneNumberVerified && providerReady(settings, providers),
  );
  const delayChoices = delayPresets.includes(settings.events.approvalDelayMinutes)
    ? delayPresets
    : [...delayPresets, settings.events.approvalDelayMinutes].sort((a, b) => a - b);

  function handleSelectProvider(providerId: string) {
    setDrafts((current) => ({
      ...current,
      selectedProviderId: providerId,
      secretDrafts: {},
      configDrafts: settings?.provider?.id === providerId ? { ...settings.provider.config } : {},
    }));
  }

  async function handleSavePhone() {
    const trimmed = phoneInput.trim();
    if (!trimmed) {
      const updated = await saveUpdate({ phoneNumber: null }, t('settings.voiceCall.phoneCleared'));
      if (updated) {
        setVerificationSentTo(null);
        setVerificationCode('');
      }
      return;
    }
    if (!E164_PHONE_PATTERN.test(trimmed)) {
      setFeedback({ tone: 'danger', text: t('settings.voiceCall.invalidPhone') });
      return;
    }
    const updated = await saveUpdate({ phoneNumber: trimmed }, t('settings.voiceCall.phoneSaved'));
    if (updated) {
      setVerificationSentTo(null);
      setVerificationCode('');
    }
  }

  const sameTarget = Boolean(
    activeDescriptor &&
      settings.provider?.id === activeDescriptor.id &&
      activeDescriptor.fields
        .filter((field) => field.kind !== 'secret')
        .every(
          (field) =>
            (configDrafts[field.key] ?? '').trim() ===
            (settings.provider?.config[field.key] ?? '').trim(),
        ),
  );

  async function handleSaveProvider() {
    if (!activeDescriptor) return;
    const config: Record<string, string> = {};
    const secrets: Record<string, string> = {};

    for (const field of activeDescriptor.fields) {
      if (field.kind === 'secret') {
        const value = (secretDrafts[field.key] ?? '').trim();
        const hasSaved = Boolean(sameTarget && settings?.provider?.configuredSecrets[field.key]);
        if (value) {
          secrets[field.key] = value;
        } else if (field.required && !hasSaved) {
          setFeedback({ tone: 'danger', text: t('settings.voiceCall.providerFieldsIncomplete') });
          return;
        }
      } else {
        const value = (configDrafts[field.key] ?? '').trim();
        if (!value) {
          if (field.required) {
            setFeedback({ tone: 'danger', text: t('settings.voiceCall.providerFieldsIncomplete') });
            return;
          }
        } else {
          if (field.kind === 'tel' && !E164_PHONE_PATTERN.test(value)) {
            setFeedback({ tone: 'danger', text: t('settings.voiceCall.invalidPhone') });
            return;
          }
          if (
            field.kind === 'url' &&
            !value.startsWith('https://') &&
            !value.startsWith('http://')
          ) {
            setFeedback({ tone: 'danger', text: t('settings.voiceCall.providerFieldsIncomplete') });
            return;
          }
          config[field.key] = value;
        }
      }
    }

    const updated = await saveUpdate(
      {
        provider: {
          id: activeDescriptor.id,
          config,
          ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
        },
      },
      t('settings.voiceCall.providerSaved'),
    );
    if (updated) {
      setVerificationSentTo(null);
      setVerificationCode('');
    }
  }

  async function handleStartVerification() {
    setBusy(true);
    setFeedback(null);
    try {
      const started = await client.startVoiceCallVerification();
      setVerificationSentTo(started.maskedPhoneNumber);
      setVerificationCode('');
      setFeedback({
        tone: 'default',
        text: t('settings.voiceCall.verificationSent', { phone: started.maskedPhoneNumber }),
      });
    } catch (error) {
      setFeedback({
        tone: 'danger',
        text:
          error instanceof Error && error.message
            ? error.message
            : t('settings.voiceCall.verificationFailed'),
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmVerification() {
    const code = verificationCode.trim();
    if (!/^\d{6}$/.test(code)) {
      setFeedback({ tone: 'danger', text: t('settings.voiceCall.invalidCode') });
      return;
    }
    setBusy(true);
    setFeedback(null);
    const { sequence, request } = enqueueSettingsWrite(() =>
      client.confirmVoiceCallVerification(code),
    );
    try {
      const updated = await request;
      if (sequence === latestSave.current) setSettings(updated);
      setVerificationSentTo(null);
      setVerificationCode('');
      setFeedback({ tone: 'default', text: t('settings.voiceCall.verifiedFeedback') });
    } catch (error) {
      setFeedback({
        tone: 'danger',
        text:
          error instanceof Error && error.message
            ? error.message
            : t('settings.voiceCall.verificationFailed'),
      });
    } finally {
      if (sequence === latestSave.current) setBusy(false);
    }
  }

  async function handleTestCall() {
    setBusy(true);
    setFeedback(null);
    try {
      const record = await client.sendVoiceCallTest();
      await refreshRecords();
      if (record.state === 'answered') {
        setFeedback({ tone: 'default', text: t('settings.voiceCall.testAnswered') });
      } else if (record.state === 'placed') {
        setFeedback({ tone: 'default', text: t('settings.voiceCall.testAccepted') });
      } else if (record.state === 'unknown_outcome') {
        setFeedback({
          tone: 'danger',
          text: record.errorMessage ?? t('settings.voiceCall.testUncertain'),
        });
      } else {
        setFeedback({
          tone: 'danger',
          text: record.errorMessage ?? t('settings.voiceCall.testFailed'),
        });
      }
    } catch (error) {
      setFeedback({
        tone: 'danger',
        text:
          error instanceof Error && error.message
            ? error.message
            : t('settings.voiceCall.testFailed'),
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleCancelCall(callId: string) {
    setBusy(true);
    setFeedback(null);
    try {
      await client.cancelVoiceCall(callId);
      await refreshRecords();
      setFeedback({ tone: 'default', text: t('settings.voiceCall.callCancelled') });
    } catch (error) {
      setFeedback({
        tone: 'danger',
        text:
          error instanceof Error && error.message
            ? error.message
            : t('settings.voiceCall.saveFailed'),
      });
    } finally {
      setBusy(false);
    }
  }

  function updateCustomQuiet(patch: Partial<VoiceCallSettings['quietHours']>) {
    if (!settings) return;
    const next = { ...settings.quietHours, ...patch };
    if (
      next.mode === 'custom' &&
      next.quietStart === next.quietEnd &&
      next.quietStartMinute === next.quietEndMinute
    ) {
      setInvalidCustomQuiet(true);
      return;
    }
    setInvalidCustomQuiet(false);
    // Show the edit right away and send only the changed fields, so an edit made before an
    // earlier save returns builds on the latest draft instead of the last saved window.
    setSettings((current) =>
      current ? { ...current, quietHours: { ...current.quietHours, ...patch } } : current,
    );
    void saveUpdate({ quietHours: patch });
  }

  const customStart = settings.quietHours.quietStart * 60 + settings.quietHours.quietStartMinute;
  const customEnd = settings.quietHours.quietEnd * 60 + settings.quietHours.quietEndMinute;

  return (
    <div className="voice-call-settings">
      <SettingsFieldGroup
        title={t('settings.voiceCall.groupTitle')}
        description={t('settings.voiceCall.groupHint')}
        cardClassName="settings-form-group settings-rows-card"
      >
        <SettingsFormRow
          label={t('settings.voiceCall.enable')}
          description={
            canEnable
              ? t('settings.voiceCall.enableReady')
              : t('settings.voiceCall.enableRequiresVerification')
          }
          action={
            <Switch
              aria-label={t('settings.voiceCall.enable')}
              isSelected={settings.enabled}
              isDisabled={busy || (!settings.enabled && !canEnable)}
              onChange={(enabled) => void saveUpdate({ enabled })}
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          }
        />

        <SettingsFormRow
          label={t('settings.voiceCall.phoneNumber')}
          description={
            settings.phoneNumberVerified ? (
              <span className="voice-call-status-ok">{t('settings.voiceCall.phoneVerified')}</span>
            ) : (
              t('settings.voiceCall.phoneHint')
            )
          }
          action={
            <div className="voice-call-inline-form">
              <input
                type="tel"
                className="voice-call-input"
                aria-label={t('settings.voiceCall.phoneNumber')}
                placeholder="+14155550199"
                value={phoneInput}
                disabled={busy}
                onChange={(event) =>
                  setDrafts((current) => ({ ...current, phoneInput: event.target.value }))
                }
              />
              <Button
                className="pill"
                size="sm"
                variant="secondary"
                isDisabled={busy}
                onPress={() => void handleSavePhone()}
              >
                {t('settings.voiceCall.save')}
              </Button>
            </div>
          }
        >
          {settings.phoneNumber && (
            <div className="voice-call-actions">
              {!settings.phoneNumberVerified && (
                <Button
                  className="pill"
                  size="sm"
                  variant="secondary"
                  isDisabled={busy || !canVerify}
                  onPress={() => void handleStartVerification()}
                >
                  {t('settings.voiceCall.sendVerification')}
                </Button>
              )}
              {settings.phoneNumberVerified && (
                <Button
                  className="pill"
                  size="sm"
                  variant="secondary"
                  isDisabled={busy || !canVerify}
                  onPress={() => void handleTestCall()}
                >
                  {t('settings.voiceCall.testCall')}
                </Button>
              )}
            </div>
          )}
          {verificationSentTo && !settings.phoneNumberVerified && (
            <div className="voice-call-actions">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                className="voice-call-input voice-call-input-code"
                aria-label={t('settings.voiceCall.verificationCode')}
                placeholder="123456"
                value={verificationCode}
                disabled={busy}
                onChange={(event) => setVerificationCode(event.target.value)}
              />
              <Button
                className="pill"
                size="sm"
                variant="primary"
                isDisabled={busy}
                onPress={() => void handleConfirmVerification()}
              >
                {t('settings.voiceCall.confirmCode')}
              </Button>
            </div>
          )}
        </SettingsFormRow>

        {activeDescriptor && (
          <SettingsFormRow
            label={t('settings.voiceCall.provider')}
            description={t('settings.voiceCall.providerHint')}
            action={
              <SettingsChoice
                label={t('settings.voiceCall.provider')}
                value={activeDescriptor.id}
                options={providers.map((item) => ({
                  value: item.id,
                  label: localizedProviderName(item),
                }))}
                onChange={handleSelectProvider}
              />
            }
          >
            <div className="voice-call-fields">
              {activeDescriptor.fields.map((field) => {
                const isSecret = field.kind === 'secret';
                const hasSavedSecret = Boolean(
                  isSecret && sameTarget && settings.provider?.configuredSecrets[field.key],
                );
                const placeholder = isSecret
                  ? hasSavedSecret
                    ? t('settings.voiceCall.secretSavedPlaceholder')
                    : field.required
                      ? ''
                      : t('settings.voiceCall.optional')
                  : (localizedFieldPlaceholder(field) ??
                    (field.required ? '' : t('settings.voiceCall.optional')));
                return (
                  <label className="voice-call-field" key={`${activeDescriptor.id}:${field.key}`}>
                    {localizedFieldLabel(field)}
                    <input
                      type={inputTypeForField(field.kind)}
                      className="voice-call-input"
                      placeholder={placeholder}
                      value={
                        isSecret ? (secretDrafts[field.key] ?? '') : (configDrafts[field.key] ?? '')
                      }
                      disabled={busy}
                      onChange={(event) => {
                        const nextValue = event.target.value;
                        if (isSecret) {
                          setDrafts((current) => ({
                            ...current,
                            secretDrafts: { ...current.secretDrafts, [field.key]: nextValue },
                          }));
                        } else {
                          setDrafts((current) => ({
                            ...current,
                            configDrafts: { ...current.configDrafts, [field.key]: nextValue },
                          }));
                        }
                      }}
                    />
                  </label>
                );
              })}
              <div className="voice-call-actions">
                <Button
                  className="pill"
                  size="sm"
                  variant="secondary"
                  isDisabled={busy}
                  onPress={() => void handleSaveProvider()}
                >
                  {t('settings.voiceCall.saveProvider')}
                </Button>
              </div>
            </div>
          </SettingsFormRow>
        )}

        <SettingsFormRow
          label={t('settings.voiceCall.eventApproval')}
          description={t('settings.voiceCall.eventApprovalHint')}
          action={
            <Switch
              aria-label={t('settings.voiceCall.eventApproval')}
              isSelected={settings.events.approvalPending}
              isDisabled={busy}
              onChange={(approvalPending) => void saveUpdate({ events: { approvalPending } })}
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          }
        />

        <SettingsFormRow
          className="output-cooldown"
          label={t('settings.voiceCall.approvalDelay')}
          description={t('settings.voiceCall.approvalDelayHint')}
          action={
            <SettingsChoice
              label={t('settings.voiceCall.approvalDelay')}
              value={String(settings.events.approvalDelayMinutes)}
              options={delayChoices.map((minutes) => ({
                value: String(minutes),
                label: t('settings.output.minutes', { minutes }),
              }))}
              onChange={(value) =>
                void saveUpdate({ events: { approvalDelayMinutes: Number(value) } })
              }
            />
          }
        />

        <SettingsFormRow
          label={t('settings.voiceCall.eventUrgent')}
          description={t('settings.voiceCall.eventUrgentHint')}
          action={
            <Switch
              aria-label={t('settings.voiceCall.eventUrgent')}
              isSelected={settings.events.urgentAlert}
              isDisabled={busy}
              onChange={(urgentAlert) => void saveUpdate({ events: { urgentAlert } })}
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          }
        />

        <SettingsFormRow
          label={t('settings.voiceCall.eventTaskAttention')}
          description={t('settings.voiceCall.eventTaskAttentionHint')}
          action={
            <Switch
              aria-label={t('settings.voiceCall.eventTaskAttention')}
              isSelected={settings.events.taskAttention}
              isDisabled={busy}
              onChange={(taskAttention) => void saveUpdate({ events: { taskAttention } })}
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          }
        />

        <SettingsFormRow
          className="output-cooldown"
          label={t('settings.voiceCall.quietMode')}
          description={t('settings.voiceCall.quietModeHint')}
          action={
            <SettingsChoice
              label={t('settings.voiceCall.quietMode')}
              value={settings.quietHours.mode}
              options={[
                { value: 'inherit', label: t('settings.voiceCall.quietMode.inherit') },
                { value: 'custom', label: t('settings.voiceCall.quietMode.custom') },
                { value: 'off', label: t('settings.voiceCall.quietMode.off') },
              ]}
              onChange={(value) => updateCustomQuiet({ mode: value as VoiceCallQuietMode })}
            />
          }
        />

        {settings.quietHours.mode === 'custom' && (
          <I18nProvider locale={desktopLanguage()}>
            <SettingsFormRow
              label={t('settings.output.start')}
              action={
                <SettingsTimeSelect
                  label={t('settings.output.start')}
                  hideLabel
                  hour={settings.quietHours.quietStart}
                  minute={settings.quietHours.quietStartMinute}
                  errorId={invalidCustomQuiet ? quietErrorId : undefined}
                  onTime={(quietStart, quietStartMinute) =>
                    updateCustomQuiet({ quietStart, quietStartMinute })
                  }
                />
              }
            />
            <SettingsFormRow
              label={t('settings.output.end')}
              action={
                <div className="settings-inline-actions">
                  {customEnd < customStart && (
                    <small className="settings-form-description">
                      {t('settings.output.nextDay')}
                    </small>
                  )}
                  <SettingsTimeSelect
                    label={t('settings.output.end')}
                    hideLabel
                    hour={settings.quietHours.quietEnd}
                    minute={settings.quietHours.quietEndMinute}
                    errorId={invalidCustomQuiet ? quietErrorId : undefined}
                    onTime={(quietEnd, quietEndMinute) =>
                      updateCustomQuiet({ quietEnd, quietEndMinute })
                    }
                  />
                </div>
              }
            />
          </I18nProvider>
        )}

        <SettingsFormRow
          className="output-cooldown"
          label={t('settings.voiceCall.locale')}
          description={t('settings.voiceCall.localeHint')}
          action={
            <SettingsChoice
              label={t('settings.voiceCall.locale')}
              value={settings.locale}
              options={[
                { value: 'en', label: t('settings.voiceCall.locale.en') },
                { value: 'zh-CN', label: t('settings.voiceCall.locale.zhCN') },
              ]}
              onChange={(value) => void saveUpdate({ locale: value as VoiceCallLocale })}
            />
          }
        />

        {invalidCustomQuiet && (
          <FeedbackToast tone="danger" id={quietErrorId}>
            {t('settings.output.invalid')}
          </FeedbackToast>
        )}
        {feedback && <FeedbackToast tone={feedback.tone}>{feedback.text}</FeedbackToast>}
      </SettingsFieldGroup>

      <SettingsFieldGroup
        title={t('settings.voiceCall.historyGroup')}
        description={t('settings.voiceCall.historyHint')}
        cardClassName="settings-form-group settings-rows-card"
        actions={
          <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => void refreshRecords()}>
            {t('settings.voiceCall.refresh')}
          </Button>
        }
      >
        {records.length === 0 ? (
          <div className="voice-call-history-empty">{t('settings.voiceCall.historyEmpty')}</div>
        ) : (
          <div className="voice-call-history-list">
            {records.map((record) => (
              <div className="voice-call-history-row" key={record.callId}>
                <div className="voice-call-history-copy">
                  <span className="voice-call-history-title">
                    {formatCategory(record.category)}
                  </span>
                  <div className="voice-call-history-meta">
                    <span className={stateToneClass(record.state)}>
                      {formatState(record.state)}
                    </span>
                    {record.maskedPhoneNumber && <span>{record.maskedPhoneNumber}</span>}
                    <span>{new Date(record.updatedAt).toLocaleString()}</span>
                    {record.errorMessage && <span>{record.errorMessage}</span>}
                  </div>
                </div>
                {record.state === 'scheduled' && (
                  <Button
                    className="pill"
                    size="sm"
                    variant="secondary"
                    isDisabled={busy}
                    onPress={() => void handleCancelCall(record.callId)}
                  >
                    {t('settings.voiceCall.cancelCall')}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </SettingsFieldGroup>
    </div>
  );
}
