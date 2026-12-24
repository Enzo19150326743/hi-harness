import { Button } from '@heroui/react/button';
import { useEffect, useId, useRef, useState } from 'react';
import {
  mobileNoticeKinds,
  type DeviceGrantView,
  type MobileReminderView,
  type MobileNoticeKind,
  type MobileReminderSettings,
} from '@hi-harness/contracts';
import { deviceClient } from '../../host/chat-client.js';
import { t, desktopLanguage } from '../../i18n/locale.js';
import { useResultToast } from '../../ui/result-toast.js';
import { UiTooltip } from '../../ui/ui-tooltip.js';
import { UiSelect } from '../../ui/ui-select.js';
import { UiSwitch } from '../../ui/ui-switch.js';
import { LoadingLabel } from '../../ui/loading.js';
import { ChannelActions } from './multi-device-forms.js';
import { IconButton } from '../../ui/components.js';
import { SettingsFormDialog } from './settings-form-dialog.js';
import { SettingsFormGroup, SettingsFormRow } from './settings-form-row.js';
import './mobile-reminder-settings.css';

const revealAt = 20;
const hintAfter = 10;

function ReminderTitle({ onReveal }: { onReveal: () => void }) {
  const [clicks, setClicks] = useState(0);
  const [showHint, setShowHint] = useState(false);
  const id = useId();
  const remaining = revealAt - clicks;
  useEffect(() => {
    if (!showHint) return;
    const timer = window.setTimeout(() => setShowHint(false), 3000);
    return () => window.clearTimeout(timer);
  }, [clicks, showHint]);
  function countClick() {
    if (!remaining) return;
    const next = clicks + 1;
    setClicks(next);
    setShowHint(next >= hintAfter && next < revealAt);
    if (next === revealAt) onReveal();
  }
  return (
    <span className="mobile-reminder-title">
      <button
        type="button"
        onClick={countClick}
        aria-describedby={showHint ? id : undefined}
        onBlur={() => setShowHint(false)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && showHint) {
            e.stopPropagation();
            setShowHint(false);
          }
        }}
      >
        {t('settings.mobilePush.title')}
      </button>
      {showHint && (
        <UiTooltip id={id} role="tooltip" aria-live="polite" className="mobile-reminder-count">
          {remaining === 1
            ? t('settings.mobilePush.revealLast')
            : t('settings.mobilePush.reveal', { count: remaining })}
        </UiTooltip>
      )}
    </span>
  );
}

function kindNames(kinds: readonly MobileNoticeKind[]) {
  return mobileNoticeKinds
    .filter((kind) => kinds.includes(kind))
    .map((kind) => t(`settings.mobilePush.${kind}`))
    .join(desktopLanguage() === 'zh-CN' ? '、' : ', ');
}

export function phonePreferences(
  device: DeviceGrantView,
  settings: MobileReminderSettings | undefined,
) {
  if (settings && !settings.deviceIds.includes(device.deviceId))
    return t('settings.mobilePush.deviceOff');
  const kinds = device.mobileReminderKinds;
  if (!kinds)
    return t(
      device.mobilePushRegistered
        ? 'settings.mobilePush.registered'
        : 'settings.mobilePush.unknown',
    );
  if (!kinds.length) return t('settings.mobilePush.muted');
  return t('settings.mobilePush.allow', { types: kindNames(kinds) });
}

function summary(settings: MobileReminderSettings) {
  if (settings.enabled === false) return t('settings.devices.off');
  const delayed = kindNames(mobileNoticeKinds.filter((kind) => settings[kind] === 'normal'));
  const immediate = kindNames(mobileNoticeKinds.filter((kind) => settings[kind] === 'urgent'));
  return (
    [
      delayed &&
        t('settings.mobilePush.delayedSummary', { types: delayed, count: settings.delaySeconds }),
      immediate && t('settings.mobilePush.immediateSummary', { types: immediate }),
    ]
      .filter(Boolean)
      .join(' · ') || t('settings.mobilePush.none')
  );
}

export function useMobileReminders(
  agentId: string | undefined,
  devices: DeviceGrantView[],
  showError: (message: string) => void,
  showNotice: (message: string) => void,
) {
  const [view, setView] = useState<MobileReminderView>();
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState<string>();
  const [showTests, setShowTests] = useState(false);
  const generation = useRef(0);
  const phones = devices.filter((d) => d.platform === 'ios');
  const paired = JSON.stringify(phones.map((d) => d.deviceId).sort());
  useEffect(() => {
    if (!agentId) return;
    const request = ++generation.current;
    setView(undefined);
    setBusy(false);
    setFailed(false);
    deviceClient.pushSettings().then(
      (result) => {
        if (generation.current === request) setView(result);
      },
      () => {
        if (generation.current === request) setFailed(true);
      },
    );
    return () => {
      generation.current++;
    };
  }, [agentId, paired, reload]);

  const settings = view?.settings;
  async function change(patch: Partial<MobileReminderSettings>, onError = showError) {
    if (!settings || busy) return false;
    const request = generation.current;
    setBusy(true);
    const deviceIds = settings.deviceIds.filter((id) =>
      phones.some((phone) => phone.deviceId === id),
    );
    try {
      const result = await deviceClient.setPushSettings({ ...settings, deviceIds, ...patch });
      if (request !== generation.current) return false;
      setView(result);
      return true;
    } catch {
      if (request === generation.current) onError(t('settings.mobilePush.saveFailed'));
      return false;
    } finally {
      if (request === generation.current) setBusy(false);
    }
  }
  async function testPush(id: string) {
    if (testing || busy) return;
    setTesting(id);
    try {
      const result = await deviceClient.testDevicePush(id);
      if (!result.traceId) throw new Error('unknown_outcome');
      if (result.accepted === false && result.muted) {
        showNotice(t('settings.mobilePush.filtered', { trace: result.traceId.slice(0, 8) }));
        return;
      }
      if (result.accepted !== true) throw new Error('unknown_outcome');
      showNotice(t('settings.mobilePush.accepted', { trace: result.traceId.slice(0, 8) }));
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      showError(
        t(
          code === 'unavailable'
            ? 'settings.mobilePush.serviceUnavailable'
            : code === 'rate_limited'
              ? 'settings.mobilePush.wait'
              : code === 'conflict'
                ? 'settings.mobilePush.missing'
                : code === 'forbidden'
                  ? 'settings.mobilePush.blocked'
                  : 'settings.mobilePush.unavailable',
        ),
      );
    } finally {
      setTesting(undefined);
    }
  }
  return {
    settings,
    deliveryEnabled: view?.deliveryEnabled,
    failed,
    busy,
    change,
    reload: () => setReload((count) => count + 1),
    testing,
    testPush,
    showTests,
    reveal: () => setShowTests(true),
  };
}

type Reminders = ReturnType<typeof useMobileReminders>;

export function DeviceReminderActions({
  reminders,
  device,
  label,
}: {
  reminders: Reminders;
  device: DeviceGrantView;
  label: string;
}) {
  const { settings, busy, testing, showTests, testPush, change } = reminders;
  if (device.platform !== 'ios' || !settings) return null;
  const { deviceId } = device;
  const checked = settings.deviceIds.includes(deviceId);
  return (
    <>
      {showTests && (
        <Button
          size="sm"
          variant="outline"
          className="mobile-reminder-test"
          aria-label={t('settings.mobilePush.testPhone', { name: label })}
          isDisabled={busy || !!testing}
          onPress={() => void testPush(deviceId)}
        >
          {t(testing === deviceId ? 'settings.mobilePush.testing' : 'settings.mobilePush.test')}
        </Button>
      )}
      <IconButton
        className="mobile-reminder-bell"
        icon={checked ? 'bell' : 'bell-off'}
        label={t('settings.mobilePush.receive', { name: label })}
        title={
          settings.enabled === false
            ? ''
            : t(checked ? 'settings.mobilePush.turnOff' : 'settings.mobilePush.turnOn')
        }
        aria-pressed={checked}
        disabled={settings.enabled === false}
        aria-disabled={busy || settings.enabled === false}
        onClick={() =>
          void change({
            deviceIds: checked
              ? settings.deviceIds.filter((id) => id !== deviceId)
              : [...settings.deviceIds, deviceId],
          })
        }
      />
    </>
  );
}

export function MobileReminderSettingsPanel({ reminders }: { reminders: Reminders }) {
  const { settings, deliveryEnabled, failed, busy, change } = reminders;
  const [editing, setEditing] = useState(false);
  const title = t('settings.mobilePush.title');
  const enabled = !!settings && settings.enabled !== false;
  const active =
    enabled && deliveryEnabled && mobileNoticeKinds.some((kind) => settings[kind] !== 'off');
  return (
    <>
      <SettingsFormGroup className="settings-group settings-rows-card mobile-reminder-card">
        <SettingsFormRow
          className="multi-device-channel"
          label={<ReminderTitle onReveal={reminders.reveal} />}
          description={
            settings ? (
              <span className="multi-device-status-inline" data-listening={active}>
                <span className="multi-device-status-dot" aria-hidden="true" />
                {summary(settings)}
              </span>
            ) : failed ? (
              t('settings.mobilePush.loadFailed')
            ) : (
              <LoadingLabel>{t('settings.devices.loading')}</LoadingLabel>
            )
          }
          action={
            failed ? (
              <Button size="sm" variant="ghost" onPress={reminders.reload}>
                {t('settings.connections.retry')}
              </Button>
            ) : (
              <ChannelActions
                label={title}
                checked={enabled}
                toggle={settings && !busy ? () => void change({ enabled: !enabled }) : undefined}
                configure={enabled && !busy ? () => setEditing(true) : undefined}
              />
            )
          }
        />
      </SettingsFormGroup>
      {editing && enabled && settings && (
        <ReminderDialog settings={settings} reminders={reminders} close={() => setEditing(false)} />
      )}
    </>
  );
}

function ReminderDialog({
  settings,
  reminders,
  close,
}: {
  settings: MobileReminderSettings;
  reminders: Reminders;
  close: () => void;
}) {
  const { busy, deliveryEnabled, change } = reminders;
  const { toast, showToast } = useResultToast('danger', 5000, { placement: 'top' });
  const [draft, setDraft] = useState(() => {
    const { speak, progress, todo, delaySeconds } = settings;
    return { speak, progress, todo, delaySeconds };
  });
  const modes = (['normal', 'urgent'] as const).map((value) => ({
    value,
    label: t(`settings.mobilePush.${value}`),
  }));
  const delays = [5, 15, 30, 60] as const;
  const normal = mobileNoticeKinds.some((kind) => draft[kind] === 'normal');
  const urgent = mobileNoticeKinds.some((kind) => draft[kind] === 'urgent');
  return (
    <SettingsFormDialog
      title={t('settings.mobilePush.title')}
      description={t(deliveryEnabled ? 'settings.mobilePush.hint' : 'settings.mobilePush.paused')}
      onClose={close}
      busy={busy}
      submitLabel={t('desktop.action.save')}
      onSubmit={async () => {
        if (await change(draft, showToast)) close();
      }}
    >
      {toast}
      <SettingsFormGroup className="mobile-reminder-options">
        {mobileNoticeKinds.map((kind) => {
          const label = t(`settings.mobilePush.${kind}`);
          const checked = draft[kind] !== 'off';
          return (
            <SettingsFormRow
              key={kind}
              label={label}
              action={
                <div className="settings-inline-actions mobile-reminder-controls">
                  {checked && (
                    <UiSelect
                      appearance="compact"
                      label={t('settings.mobilePush.timing', { type: label })}
                      value={draft[kind]}
                      options={modes}
                      disabled={busy}
                      onChange={(value) => {
                        if (value === 'normal' || value === 'urgent')
                          setDraft({ ...draft, [kind]: value });
                      }}
                    />
                  )}
                  <UiSwitch
                    aria-label={label}
                    checked={checked}
                    disabled={busy}
                    onClick={() => setDraft({ ...draft, [kind]: checked ? 'off' : 'normal' })}
                  />
                </div>
              }
            />
          );
        })}
        <SettingsFormRow
          label={t('settings.mobilePush.delay')}
          description={t('settings.mobilePush.delayHint')}
          action={
            <UiSelect
              appearance="compact"
              label={t('settings.mobilePush.delay')}
              value={String(draft.delaySeconds)}
              options={delays.map((n) => ({
                value: String(n),
                label: t('settings.mobilePush.seconds', { count: String(n) }),
              }))}
              disabled={busy || !normal}
              onChange={(value) => {
                const delaySeconds = delays.find((n) => String(n) === value);
                if (delaySeconds) setDraft({ ...draft, delaySeconds });
              }}
            />
          }
        />
        {urgent && (
          <p className="settings-form-description mobile-reminder-note">
            {t('settings.mobilePush.urgentHint')}
          </p>
        )}
      </SettingsFormGroup>
    </SettingsFormDialog>
  );
}
