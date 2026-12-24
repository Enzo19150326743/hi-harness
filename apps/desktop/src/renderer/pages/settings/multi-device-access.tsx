import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DeviceReminderActions,
  MobileReminderSettingsPanel,
  phonePreferences,
  useMobileReminders,
} from './mobile-reminder-settings.js';
import { Button } from '@heroui/react/button';
import type {
  AccountView,
  AgentView,
  DeviceGrantView,
  DevicePlatform,
  DirectAccessStatusView,
  DirectAccessSettingsUpdate,
  HubAccessSettingsUpdate,
} from '@hi-harness/contracts';
import { deviceClient } from '../../host/chat-client.js';
import { desktopLanguage, t } from '../../i18n/locale.js';
import { desktopBridge } from '../../host/desktop-bridge.js';
import { desktopIdentity } from '../../host/account-client.js';
import { Icon, IconButton } from '../../ui/components.js';
import { UiEmptyState } from '../../ui/ui-empty-state.js';
import { deviceLabels, labeledDevices } from './multi-device-labels.js';
import { PairingDialog, type Channel } from './multi-device-pairing.js';
import {
  ChannelActions,
  DirectSettingsForm,
  HubSettingsForm,
  ServiceNameForm,
} from './multi-device-forms.js';
import { LoadingLabel } from '../../ui/loading.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { GuestUpgradeDialog } from '../accounts/guest-upgrade-drawer.js';
import { SettingsFieldGroup } from './settings-field-group.js';
import { SettingsFormDialog } from './settings-form-dialog.js';
import { SettingsFormCopy, SettingsFormRow } from './settings-form-row.js';
import './multi-device-access.css';

interface MultiDeviceAccessSettingsProps {
  session: { account: AccountView; agent: AgentView };
  onAccountChange(account: AccountView): void;
  onAgentChange(agent: AgentView): void;
}

function formatPlatform(platform: DevicePlatform): string {
  switch (platform) {
    case 'ios':
      return t('settings.devices.platform.ios');
    case 'android':
      return t('settings.devices.platform.android');
    case 'web':
      return t('settings.devices.platform.web');
    case 'desktop':
      return t('settings.devices.platform.desktop');
  }
}

function DeviceStatusDot({ online }: { online: DeviceGrantView['online'] }) {
  if (typeof online !== 'boolean') return null;
  const label = t(online ? 'settings.devices.online' : 'settings.devices.offline');
  return (
    <span
      className="multi-device-status-dot"
      role="img"
      aria-label={label}
      data-ui-tooltip={label}
      data-online={online}
    />
  );
}

function formatLastActive(iso: string, nowMs: number): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return iso;
  const deltaSeconds = Math.max(0, Math.floor((nowMs - time) / 1000));
  if (deltaSeconds < 60) {
    return t('settings.devices.lastSeenJustNow');
  }
  const deltaMinutes = Math.floor(deltaSeconds / 60);
  if (deltaMinutes < 60) {
    return t('settings.devices.lastSeenMinutesAgo', { count: deltaMinutes });
  }
  return new Intl.DateTimeFormat(desktopLanguage(), {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(time));
}

export function MultiDeviceAccessSettings(props: MultiDeviceAccessSettingsProps) {
  const { session } = props;
  return (
    <AccountDeviceSettings
      key={JSON.stringify([session.account.tenantId, session.account.accountId])}
      {...props}
    />
  );
}
function AccountDeviceSettings({ session }: MultiDeviceAccessSettingsProps) {
  const isLocalGuest = session.account.kind === 'local';
  const [panel, setPanel] = useState<'name' | 'pair' | Channel>();
  const [returnChannel, setReturnChannel] = useState<Channel>();
  const authGeneration = useRef(0);
  const [accountModalOpen, setAccountModalOpen] = useState(false);

  const [status, setStatus] = useState<DirectAccessStatusView>();
  const [devices, setDevices] = useState<DeviceGrantView[]>([]);
  const [loading, setLoading] = useState(!isLocalGuest);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);

  const [savingSettings, setSavingSettings] = useState(false);
  const [selectedEndpoint, setSelectedEndpoint] = useState('');
  const [renaming, setRenaming] = useState<DeviceGrantView>();
  const [refreshFailed, setRefreshFailed] = useState(false);

  const [nowMs, setNowMs] = useState(() => Date.now());

  const [confirmRevoke, setConfirmRevoke] = useState<DeviceGrantView>();
  const [revokingId, setRevokingId] = useState('');

  const [notice, setNotice] = useState<{ id: number; text: string }>();
  const [errorMessage, setErrorMessage] = useState<{ id: number; text: string }>();

  const showNotice = useCallback((text: string) => {
    setNotice({ id: Date.now(), text });
  }, []);

  const showError = useCallback((text: string) => {
    setErrorMessage({ id: Date.now(), text });
  }, []);

  const reminders = useMobileReminders(
    !isLocalGuest && status ? session.agent.agentId : undefined,
    devices,
    showError,
    showNotice,
  );

  useEffect(() => {
    if (isLocalGuest) {
      setLoading(false);
      setLoadFailed(false);
      return;
    }
    let active = true;
    setLoading(true);
    setLoadFailed(false);
    Promise.all([deviceClient.directAccessStatus(), deviceClient.listDevices()]).then(
      ([nextStatus, nextDevices]) => {
        if (!active) return;
        setStatus(nextStatus);
        setDevices([...nextDevices.items]);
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
  }, [isLocalGuest, reloadCount]);

  useEffect(() => {
    function lock() {
      authGeneration.current++;
      setPanel((current) => (current === 'name' ? current : undefined));
      setReturnChannel(undefined);
    }
    window.addEventListener('hh-device-access-locked', lock);
    return () => {
      authGeneration.current++;
      window.removeEventListener('hh-device-access-locked', lock);
    };
  }, []);

  async function authorize() {
    const native = desktopBridge();
    if (!native) return true;
    const generation = authGeneration.current;
    const identity = desktopIdentity();
    try {
      const result = await native.postMessage({ method: 'authorizeDeviceAccess', identity });
      if (generation !== authGeneration.current || identity !== desktopIdentity()) return false;
      if (result === true || result === false) return result;
    } catch {
      if (generation !== authGeneration.current) return false;
    }
    showError(t('settings.devices.authFailed'));
    return false;
  }

  const busy = savingSettings || Boolean(revokingId);
  const pairing = panel === 'pair';
  const watching = Boolean(status?.hub?.enabled || status?.enabled || pairing);
  useEffect(() => {
    if (isLocalGuest || busy || !watching) return;
    let active = true;
    let timer: number;
    async function refresh() {
      try {
        if (document.visibilityState !== 'hidden') {
          const [next, list] = await Promise.all([
            deviceClient.directAccessStatus(),
            deviceClient.listDevices(),
          ]);
          if (!active) return;
          setRefreshFailed(false);
          setStatus(next);
          setDevices([...list.items]);
          setNowMs(Date.now());
        }
      } catch {
        if (active) setRefreshFailed(true);
      }
      if (active) timer = window.setTimeout(refresh, pairing ? 1000 : 3000);
    }
    timer = window.setTimeout(refresh, pairing ? 1000 : 1800);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [isLocalGuest, busy, watching, pairing]);

  if (isLocalGuest) {
    return (
      <div className="multi-device-access grouped-settings">
        <SettingsFieldGroup
          title={t('settings.devices.guestTitle')}
          description={t('settings.devices.guestSubtitle')}
          cardClassName="settings-rows-card"
        >
          <div className="multi-device-guest-card">
            <p>{t('settings.devices.guestBody')}</p>
            <div className="multi-device-actions">
              <Button
                className="pill primary"
                variant="primary"
                size="sm"
                onPress={() => setAccountModalOpen(true)}
              >
                {t('settings.devices.guestAction')}
              </Button>
            </div>
          </div>
        </SettingsFieldGroup>
        <GuestUpgradeDialog open={accountModalOpen} onClose={() => setAccountModalOpen(false)} />
      </div>
    );
  }

  if (loadFailed) {
    return (
      <UiEmptyState
        className="multi-device-load-error"
        media={<Icon name="shield-alert" />}
        title={t('settings.devices.loadErrorTitle')}
        description={t('settings.devices.loadFailed')}
      >
        <Button
          className="ui-empty-action"
          variant="secondary"
          onPress={() => setReloadCount((count) => count + 1)}
        >
          {t('settings.connections.retry')}
        </Button>
      </UiEmptyState>
    );
  }

  if (loading || !status) {
    return <LoadingLabel>{t('settings.devices.loading')}</LoadingLabel>;
  }

  const hub = status.hub;
  const relayOrigin = hub?.relayUrl.replace(/^wss:/, 'https:');
  const conflict = Boolean(
    relayOrigin &&
      (status.customEndpoints.includes(relayOrigin) || status.publicUrl === relayOrigin),
  );
  const endpoints = (
    status.listening ? status.endpoints : status.publicUrl ? [status.publicUrl] : []
  ).filter((url) => url !== relayOrigin);
  const endpoint = (endpoints.includes(selectedEndpoint) ? selectedEndpoint : endpoints[0]) ?? '';
  const canPair = status.enabled && Boolean(endpoint) && !refreshFailed;
  const connected = Boolean(hub?.enabled && hub.state === 'connected') && !refreshFailed;
  const canAdd = connected || canPair;
  const tlsLabel =
    status.tlsSource === 'imported'
      ? t('settings.devices.imported')
      : status.tlsMode === 'custom_cert'
        ? t('settings.devices.configured')
        : t('settings.devices.selfSigned');

  async function openPanel(next: 'pair' | Channel, back?: Channel) {
    if (busy || !(await authorize())) return;
    setErrorMessage(undefined);
    setNotice(undefined);
    setReturnChannel(back);
    setPanel(next);
  }
  function closePanel() {
    setErrorMessage(undefined);
    setNotice(undefined);
    setPanel(returnChannel && panel !== 'pair' ? 'pair' : undefined);
    if (panel === 'pair') setReturnChannel(undefined);
  }
  async function updateSettings(
    change: () => Promise<DirectAccessStatusView>,
    failure: string,
    path: 'direct' | 'hub' | 'name',
  ) {
    if (busy || (path !== 'name' && !(await authorize()))) return false;
    const generation = authGeneration.current;
    setSavingSettings(true);
    setErrorMessage(undefined);
    try {
      const updated = await change();
      if (path !== 'name' && generation !== authGeneration.current) return false;
      setStatus(updated);
      setRefreshFailed(false);
      if (panel && panel !== 'pair') closePanel();
      if (panel !== 'pair' && !returnChannel) showNotice(t('settings.devices.saved'));
      return true;
    } catch {
      if (path !== 'name' && generation !== authGeneration.current) return false;
      showError(failure);
      try {
        setStatus(await deviceClient.directAccessStatus());
      } catch {
        setRefreshFailed(true);
      }
      return false;
    } finally {
      setSavingSettings(false);
    }
  }
  function saveDirect(input: DirectAccessSettingsUpdate) {
    return updateSettings(
      () => deviceClient.updateDirectAccess(input),
      t(
        input.tls?.source === 'imported'
          ? 'settings.devices.importError'
          : 'settings.devices.updateFailed',
      ),
      input.serviceName === undefined ? 'direct' : 'name',
    );
  }
  function saveHub(input: HubAccessSettingsUpdate) {
    return updateSettings(
      () => deviceClient.updateHubAccess(input),
      t('settings.devices.hubFailed'),
      'hub',
    );
  }

  async function handleCopyText(text: string, message: string) {
    try {
      if (!(await authorize())) return;
      await navigator.clipboard.writeText(text);
      showNotice(message);
    } catch {
      showError(t('settings.devices.copyFailed'));
    }
  }

  async function handleRevokeDevice(device: DeviceGrantView) {
    if (revokingId) return;
    setRevokingId(device.deviceId);
    try {
      const result = await deviceClient.revokeDevice(device.deviceId);
      if (!result.revoked) throw new Error('Device unavailable');
      setDevices((items) => items.filter((item) => item.deviceId !== device.deviceId));
      setConfirmRevoke(undefined);
      showNotice(t('settings.devices.revokedToast', { name: deviceLabels(device).name }));
    } catch {
      showError(t('settings.devices.revokeFailed'));
    } finally {
      setRevokingId('');
    }
  }

  const hubState = !hub?.relayUrl
    ? t('settings.devices.unconfigured')
    : !hub.enabled
      ? t('settings.devices.off')
      : t(`settings.devices.hub.${hub.state}`);

  const feedback = (
    <>
      {notice && (
        <FeedbackToast key={notice.id} onDismiss={() => setNotice(undefined)}>
          {notice.text}
        </FeedbackToast>
      )}
      {errorMessage && (
        <FeedbackToast
          key={errorMessage.id}
          tone="danger"
          onDismiss={() => setErrorMessage(undefined)}
        >
          {errorMessage.text}
        </FeedbackToast>
      )}
    </>
  );
  const forms = { status, busy, save: saveDirect, error: showError, onClose: closePanel, feedback };
  const directState = refreshFailed
    ? t('settings.devices.unknown')
    : status.listening && status.listenAddress
      ? t('settings.devices.listeningAt', { address: status.listenAddress })
      : status.enabled && status.publicUrl && !conflict
        ? status.publicUrl
        : t(status.enabled ? 'settings.devices.tlsNotReady' : 'settings.devices.off');
  const name = status.serviceName || status.computerName || status.hostName;
  const summary = refreshFailed
    ? t('settings.devices.unknown')
    : connected && canPair
      ? t('settings.devices.bothReady')
      : canPair
        ? t('settings.devices.directReady')
        : connected
          ? t('settings.devices.hubReady')
          : t('settings.devices.noneReady');
  const toggle = (channel: Channel) =>
    channel === 'direct'
      ? saveDirect({ enabled: !status.enabled })
      : saveHub({ enabled: !hub?.enabled });
  function connection(
    channel: Channel,
    label: string,
    summary: string,
    ready: boolean,
    checked: boolean,
  ) {
    return (
      <SettingsFormRow
        className="multi-device-channel"
        label={label}
        description={
          <span className="multi-device-status-inline" data-listening={ready}>
            <span className="multi-device-status-dot" aria-hidden="true" />
            {summary}
          </span>
        }
        action={
          <ChannelActions
            label={label}
            checked={checked}
            toggle={
              busy || (channel === 'hub' && !hub?.relayUrl) ? undefined : () => void toggle(channel)
            }
            configure={
              busy || (channel === 'hub' && !hub) ? undefined : () => void openPanel(channel)
            }
          />
        }
      />
    );
  }
  return (
    <div className="multi-device-access grouped-settings">
      <div className="settings-group multi-device-host">
        <div className="multi-device-host-info">
          <button
            type="button"
            className="multi-device-name"
            aria-label={t('settings.devices.editName', { name })}
            disabled={busy}
            onClick={() => setPanel('name')}
          >
            {name}
            <Icon name="edit" />
          </button>
          <span
            className="multi-device-status-inline settings-form-description"
            data-listening={canAdd}
          >
            <span aria-hidden="true" className="multi-device-status-dot" />
            {summary}
          </span>
        </div>
        <Button
          variant="primary"
          className="pill primary multi-device-add"
          isDisabled={busy || !canAdd}
          onPress={() => void openPanel('pair')}
        >
          <Icon name="plus" />
          {t('settings.devices.add')}
        </Button>
      </div>
      <SettingsFieldGroup
        title={t('settings.devices.channels')}
        cardClassName="settings-rows-card settings-form-group multi-device-channels"
      >
        {connection(
          'direct',
          t('settings.devices.encryptedPair'),
          directState + ' · ' + tlsLabel,
          canPair,
          status.enabled,
        )}
        {connection(
          'hub',
          t('settings.devices.hubPair'),
          !hub
            ? t('settings.devices.upgrade')
            : (refreshFailed ? t('settings.devices.unknown') : hubState) +
                (hub.relayUrl ? ' · ' + hub.relayUrl : ''),
          connected,
          Boolean(hub?.enabled),
        )}
      </SettingsFieldGroup>
      {conflict && (
        <p className="multi-device-warning" role="alert">
          {t('settings.devices.conflict', { address: relayOrigin! })}
        </p>
      )}
      {refreshFailed && !panel && (
        <FeedbackToast tone="danger" timeout={0}>
          {t('settings.devices.loadFailed')}
        </FeedbackToast>
      )}
      {panel === 'name' && <ServiceNameForm {...forms} />}
      {panel === 'direct' && (
        <DirectSettingsForm
          {...forms}
          copy={handleCopyText}
          endpoint={endpoint}
          endpoints={endpoints}
          onSelect={setSelectedEndpoint}
          showRoot={Boolean(
            endpoint &&
              !conflict &&
              !refreshFailed &&
              !status.error &&
              status.enabled &&
              status.listening &&
              status.tlsMode === 'self_signed' &&
              status.tlsSource === 'self_signed' &&
              status.selfSignedRoot,
          )}
        />
      )}
      {panel === 'hub' && hub && (
        <HubSettingsForm
          hub={hub}
          busy={busy}
          onClose={closePanel}
          feedback={feedback}
          save={saveHub}
          error={showError}
        />
      )}
      {panel === 'pair' && (
        <PairingDialog
          status={status}
          devices={devices}
          initial={returnChannel ?? (!canPair && connected ? 'hub' : 'direct')}
          onClose={closePanel}
          onConfigure={(channel) => void openPanel(channel, channel)}
          onEnable={(channel) => void toggle(channel)}
          endpoint={endpoint}
          endpoints={endpoints}
          onSelect={setSelectedEndpoint}
          copy={handleCopyText}
          conflict={conflict}
          refreshFailed={refreshFailed}
          busy={busy}
          hubState={hubState}
          feedback={feedback}
        />
      )}
      <MobileReminderSettingsPanel key={session.agent.agentId} reminders={reminders} />
      <SettingsFieldGroup
        title={t('settings.devices.authorizedTitle')}
        cardClassName="settings-rows-card"
      >
        {devices.length === 0 ? (
          <UiEmptyState
            size="sm"
            media={<Icon name="smartphone" />}
            title={t('settings.devices.noDevices')}
            description={canAdd && t('settings.devices.noDevicesHint')}
          />
        ) : (
          <ul className="multi-device-list">
            {labeledDevices(devices).map(({ device, label }) => (
              <li key={device.deviceId} className="multi-device-row">
                <span className="multi-device-icon">
                  <Icon
                    name={
                      device.platform === 'web'
                        ? 'globe'
                        : device.platform === 'desktop'
                          ? 'computer'
                          : 'smartphone'
                    }
                  />
                </span>
                <SettingsFormCopy
                  label={
                    <>
                      {label}
                      <DeviceStatusDot online={device.online} />
                    </>
                  }
                  description={
                    <>
                      {t(
                        device.grantSource === 'password'
                          ? 'settings.devices.deviceMeta.password'
                          : 'settings.devices.deviceMeta',
                        {
                          platform: formatPlatform(device.platform),
                          lastSeen: formatLastActive(device.lastSeenAt, nowMs),
                        },
                      )}
                      {device.platform === 'ios' && (
                        <span className="mobile-reminder-preferences">
                          {phonePreferences(device, reminders.settings)}
                        </span>
                      )}
                    </>
                  }
                />
                <div className="multi-device-actions">
                  <DeviceReminderActions device={device} reminders={reminders} label={label} />
                  {device.online !== undefined && (
                    <IconButton
                      icon="edit"
                      label={t('settings.devices.rename')}
                      disabled={busy}
                      onClick={() => setRenaming(device)}
                    />
                  )}
                  <IconButton
                    icon="trash"
                    className="multi-device-danger-btn"
                    disabled={Boolean(revokingId)}
                    onClick={() => setConfirmRevoke(device)}
                    label={
                      revokingId === device.deviceId && !renaming
                        ? t('settings.devices.revoking')
                        : t('settings.devices.revoke')
                    }
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </SettingsFieldGroup>

      {renaming && (
        <SettingsFormDialog
          title={t('settings.devices.rename')}
          busy={busy}
          onClose={() => setRenaming(undefined)}
          submitLabel={t('desktop.action.save')}
          onSubmit={async (form) => {
            const alias = String(new FormData(form).get('alias')).trim();
            setRevokingId(renaming.deviceId);
            try {
              const { device } = await deviceClient.renameDevice(renaming.deviceId, alias);
              if (!device) throw new Error('Device unavailable');
              setDevices((items) =>
                items.map((item) =>
                  item.deviceId === device.deviceId ? { ...item, ...device } : item,
                ),
              );
              setRenaming(undefined);
            } catch {
              showError(t('settings.devices.renameFailed'));
            } finally {
              setRevokingId('');
            }
          }}
        >
          <input
            name="alias"
            maxLength={64}
            required
            defaultValue={deviceLabels(renaming).name}
            aria-label={t('settings.devices.rename')}
          />
          {feedback}
        </SettingsFormDialog>
      )}

      {confirmRevoke && (
        <SettingsFormDialog
          title={t('settings.devices.revokeConfirmTitle', {
            name: deviceLabels(confirmRevoke).name,
          })}
          onClose={() => setConfirmRevoke(undefined)}
          submitVariant="danger"
          submitLabel={t('settings.devices.revokeConfirmAction')}
          busy={revokingId === confirmRevoke.deviceId}
          onSubmit={() => handleRevokeDevice(confirmRevoke)}
        >
          <p>
            {t('settings.devices.revokeConfirmBody', {
              name: deviceLabels(confirmRevoke).name,
            })}
          </p>
          {feedback}
        </SettingsFormDialog>
      )}

      {!panel && !renaming && !confirmRevoke && feedback}
    </div>
  );
}
