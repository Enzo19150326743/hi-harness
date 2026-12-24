import { useEffect, useState, type ReactNode } from 'react';
import QRCode from 'qrcode';
import { Button } from '@heroui/react/button';
import { ToggleButton } from '@heroui/react/toggle-button';
import { ToggleButtonGroup } from '@heroui/react/toggle-button-group';
import type {
  DirectAccessStatusView,
  DeviceGrantView,
  PairingTicketView,
} from '@hi-harness/contracts';
import { deviceClient } from '../../host/chat-client.js';
import { t } from '../../i18n/locale.js';
import { Icon, IconButton } from '../../ui/components.js';
import { LoadingLabel } from '../../ui/loading.js';
import { UiEmptyState } from '../../ui/ui-empty-state.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { DirectAddress } from './multi-device-forms.js';
import { deviceLabels } from './multi-device-labels.js';
import { SettingsFormDialog } from './settings-form-dialog.js';

export type Channel = 'direct' | 'hub';
type Transport = 'direct-e2ee' | 'tls' | 'hub';
type Ticket = Pick<PairingTicketView, 'pairingUri' | 'expiresAt'> & { known: Set<string> };

function formatCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

type PairProps = {
  status: DirectAccessStatusView;
  devices: DeviceGrantView[];
  initial: Channel;
  endpoints: string[];
  endpoint: string;
  onSelect(value: string): void;
  onEnable(channel: Channel): void;
  onConfigure(channel: Channel): void;
  onClose(): void;
  copy(text: string, message: string): void;
  busy: boolean;
  refreshFailed: boolean;
  conflict: boolean;
  hubState: string;
  feedback: ReactNode;
};

export function PairingDialog(props: PairProps) {
  const {
    status,
    devices,
    initial,
    endpoint,
    endpoints,
    conflict,
    refreshFailed,
    hubState,
    onEnable,
    onSelect,
    onConfigure,
    onClose,
    feedback,
    copy,
  } = props;
  const [transport, setTransport] = useState<Transport>(initial === 'hub' ? 'hub' : 'direct-e2ee');
  const [refresh, setRefresh] = useState(0);
  const [existing] = useState(() => devices.map((device) => device.deviceId));
  const [ticket, setTicket] = useState<Ticket>();
  const [paired, setPaired] = useState<DeviceGrantView>();
  const [failed, setFailed] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearFailed, setClearFailed] = useState(false);
  const [now, setNow] = useState(Date.now);
  const channel = transport === 'hub' ? 'hub' : 'direct';
  const direct = channel === 'direct';
  const enabled = direct ? status.enabled : Boolean(status.hub?.enabled);
  const ready =
    enabled &&
    (direct
      ? Boolean(endpoint) && (transport !== 'tls' || !conflict)
      : status.hub?.state === 'connected');
  const configured = direct || Boolean(status.hub?.relayUrl);
  const address =
    transport === 'direct-e2ee' && (endpoints.length > 1 || conflict) ? endpoint : undefined;
  const route = direct ? endpoint : status.hub?.relayUrl;
  const remaining = ticket ? Date.parse(ticket.expiresAt) - now : 0;
  const expired = !!ticket && !(remaining > 0);
  const generating = ready && !failed && !ticket && !paired && !refreshFailed;
  const busy = props.busy || clearing || generating;

  useEffect(() => {
    if (!ticket) return;
    // Password logins, renames and changes to the online indicator are not a pairing.
    const added = devices.find(
      (device) => device.grantSource === 'pairing' && !ticket.known.has(device.deviceId),
    );
    if (added) {
      setPaired(added);
      setTicket(undefined);
    }
  }, [devices, ticket]);

  useEffect(() => {
    if (!ticket || expired) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticket, expired]);

  useEffect(() => {
    if (paired) return;
    setTicket(undefined);
    setFailed(false);
    setClearFailed(false);
    if (!ready) return;
    let active = true;
    async function issue() {
      try {
        // Get a fresh baseline before issuing. The settings list can be idle while both routes are off.
        const before = await deviceClient.listDevices();
        if (!active) return;
        const issued = await deviceClient.createPairing(
          transport === 'hub'
            ? { transport }
            : transport === 'tls'
              ? undefined
              : { transport, ...(address ? { endpoint: address } : {}) },
        );
        if (!active) return;
        setNow(Date.now());
        setTicket({
          pairingUri: issued.pairingUri,
          expiresAt: issued.expiresAt,
          known: new Set([...existing, ...before.items.map((d) => d.deviceId)]),
        });
      } catch {
        if (active) setFailed(true);
      }
    }
    void issue();
    return () => {
      active = false;
    };
  }, [transport, address, route, ready, refresh, paired, existing]);

  function change(next: Transport) {
    if (next === transport) return;
    setTicket(undefined);
    setTransport(next);
  }
  async function revoke() {
    setClearing(true);
    try {
      await deviceClient.clearPairing();
      onClose();
    } catch {
      setClearFailed(true);
    } finally {
      setClearing(false);
    }
  }
  const canEnable = !enabled && configured;
  const connecting = !direct && status.hub?.state === 'connecting';
  return (
    <SettingsFormDialog
      title={t('settings.devices.add')}
      className="multi-device-pair"
      onClose={() => {
        if (!clearing) onClose();
      }}
    >
      {paired ? (
        <div className="multi-device-success" role="status">
          <UiEmptyState
            media={<Icon name="check" />}
            title={t('settings.devices.paired')}
            description={deviceLabels(paired).name}
          >
            <Button className="pill primary" variant="primary" onPress={onClose}>
              {t('settings.devices.done')}
            </Button>
          </UiEmptyState>
        </div>
      ) : (
        <>
          <ToggleButtonGroup
            className="multi-device-segments"
            aria-label={t('settings.devices.channels')}
            isDetached
            selectionMode="single"
            disallowEmptySelection
            isDisabled={busy}
            selectedKeys={[channel]}
            onSelectionChange={(keys) => {
              if (keys.has('hub')) change('hub');
              if (keys.has('direct')) change('direct-e2ee');
            }}
          >
            <ToggleButton id="direct">{t('settings.devices.local')}</ToggleButton>
            <ToggleButton id="hub">{t('settings.devices.remote')}</ToggleButton>
          </ToggleButtonGroup>
          {refreshFailed ? (
            <UiEmptyState
              title={t('settings.devices.unknown')}
              description={t('settings.devices.loadFailed')}
            />
          ) : !ready ? (
            <UiEmptyState
              className="multi-device-guidance"
              media={<Icon name={direct ? 'computer' : 'globe'} />}
              title={
                direct ? (
                  t(
                    status.enabled
                      ? 'settings.devices.tlsNotReady'
                      : 'settings.devices.tlsEnableDirect',
                  )
                ) : connecting ? (
                  <LoadingLabel>{hubState}</LoadingLabel>
                ) : (
                  hubState
                )
              }
              description={
                direct
                  ? t('settings.devices.directAccessDescription')
                  : !status.hub
                    ? t('settings.devices.upgrade')
                    : t('settings.devices.hubHint')
              }
            >
              {!connecting && (direct || status.hub) && (
                <Button
                  className="pill primary"
                  variant="primary"
                  isDisabled={props.busy}
                  onPress={() => (canEnable ? onEnable(channel) : onConfigure(channel))}
                >
                  {canEnable
                    ? t(direct ? 'settings.devices.enableDirect' : 'settings.devices.enableHub')
                    : t('settings.devices.configureNow')}
                </Button>
              )}
            </UiEmptyState>
          ) : failed ? (
            <UiEmptyState title={t('settings.devices.pairingFailed')}>
              <Button
                className="ui-empty-action"
                variant="secondary"
                onPress={() => setRefresh((v) => v + 1)}
              >
                {t('settings.connections.retry')}
              </Button>
            </UiEmptyState>
          ) : ticket ? (
            <div className="multi-device-qr-panel">
              <h4 className="settings-form-label">{t(`settings.devices.qrTitle.${transport}`)}</h4>
              {!expired && (
                <PairingImage
                  key={ticket.pairingUri}
                  uri={ticket.pairingUri}
                  transport={transport}
                />
              )}
              <div className="multi-device-countdown" data-expired={expired} role="timer">
                {expired
                  ? t('settings.devices.pairingExpired')
                  : t('settings.devices.pairingCountdown', { time: formatCountdown(remaining) })}
              </div>
              {transport === 'direct-e2ee' && (
                <DirectAddress
                  status={status}
                  endpoints={endpoints}
                  endpoint={endpoint}
                  onChange={(value) => {
                    if (value !== endpoint) {
                      setTicket(undefined);
                      onSelect(value);
                    }
                  }}
                  disabled={busy}
                />
              )}
              <p className="settings-form-description">{t('settings.devices.qrHint')}</p>
              <div className="multi-device-actions">
                <Button
                  variant="primary"
                  className="pill primary"
                  isDisabled={expired || busy}
                  onPress={() => copy(ticket.pairingUri, t('settings.devices.pairingCopied'))}
                >
                  {t('settings.devices.copyPairingUri')}
                </Button>
                <IconButton
                  icon="refresh"
                  label={t('settings.devices.refreshQr')}
                  disabled={busy}
                  onClick={() => {
                    setTicket(undefined);
                    setRefresh((v) => v + 1);
                  }}
                />
                <IconButton
                  icon="trash"
                  className="multi-device-danger-btn"
                  label={t('settings.devices.revokeQrAndHide')}
                  disabled={busy}
                  onClick={() => void revoke()}
                />
              </div>
            </div>
          ) : (
            <LoadingLabel>{t('settings.devices.generating')}</LoadingLabel>
          )}
          {direct && ready && !refreshFailed && (
            <div className="multi-device-legacy">
              <button
                className="multi-device-text-action"
                type="button"
                disabled={busy || conflict}
                onClick={() => change(transport === 'tls' ? 'direct-e2ee' : 'tls')}
              >
                {t(
                  transport === 'tls'
                    ? 'settings.devices.backToDirect'
                    : 'settings.devices.tlsPair',
                )}
              </button>
              {conflict && (
                <p className="settings-form-description">{t('settings.devices.tlsConflict')}</p>
              )}
            </div>
          )}
          {clearFailed && (
            <FeedbackToast tone="danger" onDismiss={() => setClearFailed(false)}>
              {t('settings.devices.pairingClearFailed')}
            </FeedbackToast>
          )}
        </>
      )}
      {feedback}
    </SettingsFormDialog>
  );
}

function PairingImage({ uri, transport }: { uri: string; transport: Transport }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    let active = true;
    QRCode.toDataURL(uri, { width: 640, margin: 4, errorCorrectionLevel: 'M' }).then(
      (value) => {
        if (active) setUrl(value);
      },
      () => {
        if (active) setUrl('');
      },
    );
    return () => {
      active = false;
    };
  }, [uri]);
  return url === '' ? (
    <FeedbackToast tone="danger">{t('settings.devices.qrFailed')}</FeedbackToast>
  ) : (
    <div className="multi-device-qr-frame" aria-busy={!url}>
      {url && <img src={url} alt={t(`settings.devices.qrTitle.${transport}`)} />}
    </div>
  );
}
