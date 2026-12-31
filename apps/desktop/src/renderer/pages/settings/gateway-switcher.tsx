import { useState, useRef } from 'react';
import * as Popover from '@radix-ui/react-popover';

import { gatewayOrigin } from '../../host/gateway-url.js';
import { desktopBridge } from '../../host/desktop-bridge.js';
import { Icon } from '../../ui/components.js';
import {
  selectGateway,
  type GatewayListPayload,
  type useGateway,
} from '../../host/gateway-state.js';
import { t } from '../../i18n/locale.js';
export function errorLabel(code: string | undefined): string {
  switch (code) {
    case 'timeout':
      return t('settings.gateways.timeout');
    case 'invalid_protocol':
      return t('settings.gateways.protocol');
    case 'sync_failed':
      return t('settings.gateways.sync');
    case 'invalid_gateway_url':
      return t('settings.gateways.errorInvalidUrl');
    case 'invalid_token':
      return t('settings.gateways.errorInvalidToken');
    case 'unauthenticated':
      return t('settings.gateways.errorUnauthenticated');
    case 'unreachable':
      return t('settings.gateways.errorUnreachable');
    case 'cannot_delete_active':
      return t('settings.gateways.errorCannotDeleteActive');
    case 'gateway_store_corrupt':
      return t('settings.gateways.errorStoreCorrupt');
    default:
      return t('settings.gateways.errorGeneric');
  }
}

export function environments(list: GatewayListPayload) {
  const entries = [...list.items];
  if (list.activeId === 'connection')
    entries.unshift({
      id: 'connection',
      name: list.activeName,
      url: list.activeUrl,
      isActive: true,
    });
  if (list.hasLocalRuntime)
    entries.unshift({
      id: 'local',
      name: t('settings.gateways.localName'),
      url: t('settings.gateways.localDescription'),
      isActive: list.activeId === 'local',
    });
  return entries;
}

export function EnvironmentIcon({ local }: { local: boolean }) {
  return (
    <svg
      className="environment-icon"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinejoin="round"
      aria-hidden
    >
      {local ? (
        <>
          <rect x="3.5" y="4" width="17" height="13" rx="1.5" />
          <path d="M2 17h20v1a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z" />
        </>
      ) : (
        <>
          <rect x="2" y="3" width="20" height="7" rx="2" />
          <rect x="2" y="14" width="20" height="7" rx="2" />
          <path strokeLinecap="round" d="M6 6.5h.1M6 17.5h.1M18 6.5h.1M18 17.5h.1" />
        </>
      )}
    </svg>
  );
}
export function GatewaySwitcher({
  gateway,
  hasDraft,
  manage,
}: {
  hasDraft: () => boolean;
  gateway: ReturnType<typeof useGateway>;
  manage: (add: boolean) => void;
}) {
  const { list, offline, online, latency, syncLatency } = gateway;
  const guard = useGatewayDraftGuard(hasDraft);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const [error, setError] = useState('');
  if (!desktopBridge() || !list) return null;
  const items = environments(list);
  const active = items.find((item) => item.isActive);
  if (!active || items.length < 2) return null;
  const local = active.id === 'local';
  const title = local ? t('settings.gateways.localShort') : active.name;
  const stateText = t(
    offline
      ? 'settings.gateways.offline'
      : online
        ? 'settings.gateways.online'
        : 'settings.gateways.syncing',
  );
  const timing = online
    ? [
        syncLatency !== undefined ? 'WS ' + syncLatency + ' ms' : null,
        latency !== undefined ? 'HTTP ' + latency + ' ms' : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';
  async function connect(id: string) {
    if (!list || busy || guard.pending()) return;
    setBusy(true);
    setError('');
    try {
      if (!(await guard.run(() => selectGateway(id, list, guard.confirmDraft)))) {
        setBusy(false);
        return;
      }
    } catch (err) {
      setError(errorLabel(err instanceof Error ? err.message : undefined));
      setBusy(false);
    }
  }
  return (
    <Popover.Root
      open={open}
      onOpenChange={(value) => {
        if (!busy) {
          setOpen(value);
          setError('');
        }
      }}
    >
      <Popover.Trigger asChild>
        <button
          className="gateway-pill"
          aria-label={t('settings.gateways.savedTitle') + ' · ' + title + ' · ' + stateText}
          title={[title, stateText, gatewayOrigin(list.activeUrl), timing]
            .filter(Boolean)
            .join(' · ')}
        >
          <Icon name={local ? 'computer' : 'globe'} />
          <strong>{title}</strong>
          <span
            className="gateway-health"
            data-state={offline ? 'offline' : online ? 'online' : 'pending'}
          >
            {stateText}
          </span>
          <Icon name="chevron" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="gateway-menu"
          onKeyDown={(event) => event.stopPropagation()}
          align="start"
          sideOffset={7}
          collisionPadding={12}
          aria-label={t('settings.nav.gateways')}
        >
          <div className="gateway-menu-heading">
            <strong>{t('settings.gateways.connections')}</strong>
            <button disabled={busy} onClick={gateway.retry}>
              {t('settings.gateways.refresh')}
            </button>
          </div>
          {items.map((item) => {
            const isLocal = item.id === 'local';
            const name = isLocal ? t('settings.gateways.localGateway') : item.name;
            const detail = isLocal
              ? t('settings.gateways.localRuntimeHint')
              : gatewayOrigin(item.url);
            return (
              <button
                key={item.id}
                title={[name, detail].filter(Boolean).join(' · ')}
                aria-current={item.isActive}
                disabled={busy || item.isActive}
                onClick={() => void connect(item.id)}
              >
                <span>
                  <strong>{name}</strong>
                  {detail && <small>{detail}</small>}
                  {item.isActive && (
                    <small>{[stateText, timing].filter(Boolean).join(' · ')}</small>
                  )}
                </span>
                {item.isActive && <Icon name="check" />}
              </button>
            );
          })}
          {guard.dialog}
          {guard.loading}
          {busy && <p role="status">{t('settings.gateways.testing')}</p>}
          {error && <p role="alert">{error}</p>}
          <div className="gateway-menu-footer">
            <Popover.Close disabled={busy} onClick={() => manage(true)}>
              {t('settings.gateways.addGateway')}
            </Popover.Close>
            <Popover.Close disabled={busy} onClick={() => manage(false)}>
              {t('settings.gateways.manageConnections')}
            </Popover.Close>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function useGatewayDraftGuard(hasDraft?: () => boolean) {
  const dialog = useRef<HTMLDialogElement>(null);
  const overlay = useRef<HTMLDialogElement>(null);
  async function run<T>(operation: () => Promise<T>) {
    const node = overlay.current;
    if (!node || node.open) throw Error('conflict');
    node.showModal();
    try {
      const result = await operation();
      if (!result) node.close();
      return result;
    } catch (err) {
      node.close();
      throw err;
    }
  }
  function confirmDraft() {
    if (!hasDraft?.()) return Promise.resolve(true);
    const node = dialog.current;
    if (!node || node.open) return Promise.resolve(false);
    node.returnValue = '';
    return new Promise<boolean>((resolve) => {
      node.addEventListener('close', () => resolve(node.returnValue === 'switch'), { once: true });
      node.showModal();
    });
  }
  return {
    confirmDraft,
    pending: () => !!overlay.current?.open,
    run,
    loading: (
      <dialog
        ref={overlay}
        className="gateway-transition"
        aria-label={t('settings.gateways.switching')}
        onCancel={(event) => event.preventDefault()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <span role="status">{t('settings.gateways.switching')}</span>
      </dialog>
    ),
    dialog: hasDraft && (
      <dialog ref={dialog} className="gateway-draft" aria-label={t('settings.gateways.switch')}>
        <p>{t('settings.gateways.draft')}</p>
        <form method="dialog">
          <button className="pill" value="cancel">
            {t('desktop.action.cancel')}
          </button>
          <button className="pill primary" value="switch">
            {t('settings.gateways.switch')}
          </button>
        </form>
      </dialog>
    ),
  };
}
