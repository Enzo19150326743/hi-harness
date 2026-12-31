import { Icon } from '../../../ui/components.js';
import { SettingsPageActions } from '../settings.js';
import { FeedbackToast } from '../../../ui/result-toast.js';
import { desktopBridge, installedWindows, windowsRequest } from '../../../host/desktop-bridge.js';
import { t } from '../../../i18n/locale.js';
import { LoadingLabel } from '../../../ui/loading.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { desktopIdentity } from '../../../host/account-client.js';
import { SettingsFormDialog } from '../settings-form-dialog.js';
import { StorageInstancesSection } from './storage-instances.js';
import './storage-space.css';

const categories = [
  ['data', 'settings.storageSpace.businessData'],
  ['runtime', 'settings.storageSpace.runtimeComponents'],
  ['history', 'settings.storageSpace.sessionsAndRuns'],
  ['cache', 'settings.storageSpace.cacheAndUpdates'],
  ['logs', 'settings.storageSpace.logsAndDiagnostics'],
  ['other', 'settings.storageSpace.workspaceAndOtherFiles'],
] as const;

const cleanups = {
  logs: {
    get label() {
      return t('settings.storageSpace.logs');
    },
    get detail() {
      return t('settings.storageSpace.keepsTheCurrentAndPrevious');
    },
  },
  packages: {
    get label() {
      return t('settings.storageSpace.updatePackages');
    },
    get detail() {
      return t('settings.storageSpace.removeInstallersThatAreNo');
    },
  },
} as const;

type CleanupKind = keyof typeof cleanups;
type Snapshot = {
  id: string;
  usage: Record<(typeof categories)[number][0], number>;
  cleanable: Record<CleanupKind, number>;
};
type CleanupResult = { removed: number; skipped: number; failed: number };

function size(bytes: number) {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GiB';
  if (bytes >= 1024 ** 2) return Math.round(bytes / 1024 ** 2) + ' MiB';
  if (bytes >= 1024) return Math.round(bytes / 1024) + ' KiB';
  return bytes + ' B';
}

async function request<T>(
  method: 'storageSpace' | 'cleanStorageSpace',
  payload?: { kind: CleanupKind; id: string },
) {
  const input = { method, identity: desktopIdentity(), ...payload };
  const bridge = desktopBridge();
  if (installedWindows()) {
    const response = await windowsRequest(method, JSON.stringify(input));
    if (response === null) throw new Error('invalid_response');
    return JSON.parse(response) as T;
  }
  if (!bridge) throw new Error('unavailable');
  return (await bridge.postMessage(input)) as T;
}

export function useStorageSpace(active: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [busy, setBusy] = useState<'refresh' | CleanupKind>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [previewValid, setPreviewValid] = useState(false);
  const running = useRef(false);

  const update = useCallback(async (cleanup?: { kind: CleanupKind; id: string }) => {
    if (running.current) return;
    running.current = true;
    setBusy(cleanup?.kind ?? 'refresh');
    setError('');
    setNotice('');
    setPreviewValid(false);
    try {
      if (cleanup) {
        try {
          const result = await request<CleanupResult>('cleanStorageSpace', cleanup);
          if (result.removed)
            setNotice(t('settings.storageSpace.removedFiles', { removed: result.removed }));
          if (result.skipped || result.failed)
            setError(t('settings.storageSpace.someFilesCouldNotBe'));
        } catch {
          setError(t('settings.storageSpace.theCleanupResultIsUnconfirmed'));
        }
      }
      try {
        setSnapshot(await request<Snapshot>('storageSpace'));
        setPreviewValid(true);
      } catch {
        setError((previous) =>
          [previous, t('settings.storageSpace.couldNotReadStorageUsage')].filter(Boolean).join(''),
        );
      }
    } finally {
      running.current = false;
      setBusy(undefined);
    }
  }, []);

  const clearNotice = useCallback(() => setNotice(''), []);
  const clearError = useCallback(() => setError(''), []);

  useEffect(() => {
    if (active && !snapshot) void update();
  }, [active, snapshot, update]);

  useEffect(() => {
    if (!active) {
      setNotice('');
      setError('');
    }
  }, [active]);

  return {
    active,
    refresh: () => void update(),
    clean: (kind: CleanupKind) => {
      if (snapshot && previewValid) void update({ kind, id: snapshot.id });
    },
    clearNotice,
    clearError,
    snapshot,
    busy,
    error,
    notice,
    previewValid,
  };
}

export function StorageSpacePanel({ storage }: { storage: ReturnType<typeof useStorageSpace> }) {
  const [confirm, setConfirm] = useState<{ kind: CleanupKind; snapshotId: string }>();
  const { snapshot, busy } = storage;
  const rows = snapshot
    ? categories.map(([key, label]) => ({ key, label: t(label), bytes: snapshot.usage[key] }))
    : [];
  const total = rows.reduce((sum, row) => sum + row.bytes, 0);
  let offset = 0;
  const slices = rows
    .filter(({ bytes }) => bytes > 0)
    .map(({ key, bytes }) => {
      const start = offset;
      offset += (bytes / total) * 100;
      return `var(--storage-${key}) ${start}% ${offset}%`;
    });
  const cleanupKinds = (Object.keys(cleanups) as CleanupKind[]).filter(
    (kind) => snapshot && snapshot.cleanable[kind] > 0 && (kind === 'logs' || !installedWindows()),
  );
  return (
    <>
      <SettingsPageActions>
        <button
          type="button"
          className="icon-button storage-refresh"
          aria-label={
            busy === 'refresh' ? t('settings.App.refreshing2') : t('settings.App.refreshStorage')
          }
          aria-busy={busy === 'refresh'}
          data-ui-tooltip={t('settings.App.refreshStorage')}
          disabled={Boolean(busy)}
          onClick={storage.refresh}
        >
          <Icon name="refresh" />
        </button>
      </SettingsPageActions>
      <div className="storage-space">
        {!snapshot && busy && (
          <p className="storage-loading" role="status">
            <LoadingLabel>{t('settings.storageSpace.calculatingStorageUsage')}</LoadingLabel>
          </p>
        )}
        {snapshot && (
          <>
            <div className="storage-usage">
              <div
                className="storage-ring"
                style={
                  slices.length ? { background: `conic-gradient(${slices.join(',')})` } : undefined
                }
              >
                <strong>{size(total)}</strong>
              </div>
              <ul className="storage-legend">
                {rows.map(({ key, label, bytes }) => (
                  <li key={key}>
                    <i style={{ background: `var(--storage-${key})` }} aria-hidden="true" />
                    <span>{label}</span>
                    <span>{size(bytes)}</span>
                    <small>{total ? Math.round((bytes / total) * 100) : 0}%</small>
                  </li>
                ))}
              </ul>
            </div>
            <section
              className="storage-cleanup grouped-settings"
              aria-labelledby="storage-cleanup-title"
            >
              <div className="settings-group">
                <div className="storage-cleanup-heading">
                  <h3 id="storage-cleanup-title">{t('settings.storageSpace.cleanUp')}</h3>
                  {!cleanupKinds.length && (
                    <span>{t('settings.storageSpace.noFilesToRemove')}</span>
                  )}
                </div>
                {cleanupKinds.map((kind) => (
                  <div className="storage-cleanup-row" key={kind}>
                    <div>
                      <strong>{cleanups[kind].label}</strong>
                      <p>{cleanups[kind].detail}</p>
                    </div>
                    <span className="storage-cleanup-size">{size(snapshot.cleanable[kind])}</span>
                    <button
                      type="button"
                      className="storage-cleanup-action"
                      aria-label={t('settings.storageSpace.cleanUp2', {
                        label: cleanups[kind].label,
                      })}
                      aria-haspopup="dialog"
                      disabled={Boolean(busy) || !storage.previewValid}
                      onClick={() => setConfirm({ kind, snapshotId: snapshot.id })}
                    >
                      {busy === kind ? (
                        <LoadingLabel>{t('settings.storageSpace.cleaningUp')}</LoadingLabel>
                      ) : (
                        t('settings.storageSpace.cleanUp')
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          </>
        )}
        <StorageInstancesSection active={storage.active} />
        {storage.notice && (
          <FeedbackToast onDismiss={storage.clearNotice}>{storage.notice}</FeedbackToast>
        )}
        {storage.error && (
          <FeedbackToast tone="danger" onDismiss={storage.clearError}>
            {storage.error}
          </FeedbackToast>
        )}
      </div>
      {confirm && snapshot?.id === confirm.snapshotId && storage.previewValid && (
        <SettingsFormDialog
          title={t('settings.storageSpace.cleanUp3', { label: cleanups[confirm.kind].label })}
          onClose={() => setConfirm(undefined)}
          submitLabel={t('settings.storageSpace.confirmCleanup')}
          onSubmit={() => {
            setConfirm(undefined);
            storage.clean(confirm.kind);
          }}
        >
          <p>
            {t('settings.storageSpace.cleanupSize', {
              size: size(snapshot.cleanable[confirm.kind]),
            })}
          </p>
          <p className="run-muted">{cleanups[confirm.kind].detail}</p>
        </SettingsFormDialog>
      )}
    </>
  );
}
