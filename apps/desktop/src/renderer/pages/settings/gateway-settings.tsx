import { SettingsPageActions } from './settings.js';
import { Icon } from '../../ui/components.js';
import * as Popover from '@radix-ui/react-popover';
import { createPortal } from 'react-dom';
import { useEffect, useState, useRef } from 'react';
import { Button } from '@heroui/react/button';
import { Card } from '@heroui/react/card';
import type { GatewayStatus } from '@hi-harness/contracts';
import { RemoteSetup } from '../harnesses/remote-setup.js';
import { desktopBridge } from '../../host/desktop-bridge.js';
import { t, useDesktopLanguage } from '../../i18n/locale.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { ModelSettingsPanel } from '../models/model-settings.js';
import { OverlayPresence } from '../../ui/overlay-presence.js';
import './gateway-settings.css';
import { gatewayOrigin } from '../../host/gateway-url.js';
import {
  remoteGateway,
  selectGateway as switchTo,
  type GatewayListItem,
  type GatewayListPayload,
  type GatewayTestResult,
} from '../../host/gateway-state.js';
import {
  errorLabel,
  environments,
  EnvironmentIcon,
  useGatewayDraftGuard,
} from './gateway-switcher.js';

function executorLabel(status: GatewayTestResult['status'], kind: 'codex' | 'antigravity') {
  const ready = status?.[kind === 'codex' ? 'codexReady' : 'antigravityReady'];
  if (ready) return t('settings.gateways.ready');
  if (status?.[kind] === undefined) return t('settings.gateways.unknown');
  return t(status[kind] ? 'settings.gateways.installed' : 'settings.gateways.missing');
}

export function GatewaySettingsPanel({
  hasDraft,
  onCodex,
  onModelsChanged,
  onRemoteModelSaved,
  focusAdd = false,
  status: liveStatus,
}: {
  hasDraft?: () => boolean;
  status?: GatewayStatus | undefined;
  onCodex?: () => void;
  onModelsChanged?: () => void;
  onRemoteModelSaved?: (id: string) => void;
  focusAdd?: boolean;
}) {
  const [showForm, setShowForm] = useState(focusAdd);
  const guard = useGatewayDraftGuard(hasDraft);
  const [models, setModels] = useState(false);
  const diagnosis = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);
  function invalidate() {
    sequence.current++;
    setTestResult(null);
    setTesting(false);
    setError(null);
  }
  function focusForm() {
    requestAnimationFrame(() => {
      address.current?.focus({ preventScroll: true });
      address.current?.closest('.gateway-form-card')?.scrollIntoView({ block: 'end' });
    });
  }
  const bridge = desktopBridge();
  const [data, setData] = useState<GatewayListPayload | null>(null);
  const requests = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (showForm && !loading) focusForm();
  }, [showForm, loading]);
  const [busy, setBusy] = useState(false);

  const [error, setError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<GatewayTestResult | null>(null);

  useEffect(() => {
    if (testResult) diagnosis.current?.scrollIntoView({ block: 'nearest' });
  }, [testResult]);
  useEffect(() => {
    const controller = new AbortController();
    requests.current = controller;
    if (bridge) {
      void bridge
        .postMessage({ method: 'gatewayList' })
        .then((list) => {
          if (!controller.signal.aborted) setData(list as GatewayListPayload);
        })
        .catch((err) => {
          if (!controller.signal.aborted)
            setError(errorLabel(err instanceof Error ? err.message : undefined));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    } else setLoading(false);
    return () => {
      controller.abort();
      sequence.current++;
    };
  }, [bridge]);

  function resetForm() {
    setShowForm(false);
    invalidate();
    setEditingId(null);
    setName('');
    setUrl('');
    setToken('');
    setTestResult(null);
    setError(null);
  }

  function startEdit(item: GatewayListItem) {
    invalidate();
    setShowForm(true);
    setEditingId(item.id);
    setName(item.name);
    setUrl(item.url);
    setToken('');
    setTestResult(null);
    setError(null);
  }

  const normalized = gatewayOrigin(url);
  const existing = data?.items.find((item) => item.id === editingId);
  const validToken = token
    ? token.trim().length >= 16 && !/[\x00-\x1f\x7f]/.test(token)
    : !!existing && existing.url === normalized;
  const disabled = busy || testing || !normalized || !validToken;
  async function runTest(quick = false) {
    if (!bridge) return;
    const id = ++sequence.current;
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      const result = (await bridge.postMessage({
        method: 'gatewayTest',
        quick,
        url: normalized,
        ...(token.trim() ? { token: token.trim() } : {}),
        ...(editingId ? { id: editingId } : {}),
      })) as GatewayTestResult;
      if (id !== sequence.current) return false;
      if (!quick || !result.ok) setTestResult(result);
      return result.ok;
    } catch (err) {
      if (id !== sequence.current) return false;
      setTestResult({ ok: false, error: err instanceof Error ? err.message : 'unreachable' });
    } finally {
      if (id === sequence.current) setTesting(false);
    }
  }

  async function saveGateway(connect: boolean) {
    if (!bridge || busy || guard.pending()) return;
    setBusy(true);
    setError(null);
    try {
      const save = async () => {
        if (connect && (!(await runTest(true)) || !(await guard.confirmDraft()))) return false;
        const result = (await bridge.postMessage({
          method: 'gatewaySave',
          ...(editingId ? { id: editingId } : {}),
          name,
          url: normalized,
          ...(token.trim() ? { token: token.trim() } : {}),
          select: connect,
        })) as GatewayListPayload & { switched?: boolean };
        if (connect) {
          if (!result.switched) throw Error('unavailable');
          return true;
        }
        window.dispatchEvent(new Event('hh-gateways-changed'));
        setData(result);
        resetForm();
        return false;
      };
      if (connect) await guard.run(save);
      else await save();
    } catch (err) {
      setError(errorLabel(err instanceof Error ? err.message : undefined));
    } finally {
      setBusy(false);
    }
  }

  async function selectGateway(id: string) {
    if (!bridge || busy || guard.pending()) return;
    setBusy(true);
    setError(null);
    try {
      const list = data;
      if (!list) throw Error('unavailable');
      if (
        !(await guard.run(() => switchTo(id, list, guard.confirmDraft, requests.current?.signal)))
      ) {
        setBusy(false);
        return;
      }
    } catch (err) {
      setError(errorLabel(err instanceof Error ? err.message : undefined));
      setBusy(false);
    }
  }

  async function deleteGateway(id: string) {
    if (!bridge) return;
    setBusy(true);
    setError(null);
    try {
      const result = (await bridge.postMessage({
        method: 'gatewayDelete',
        id,
      })) as GatewayListPayload;
      window.dispatchEvent(new Event('hh-gateways-changed'));
      setData(result);
      if (editingId === id) resetForm();
    } catch (err) {
      setError(errorLabel(err instanceof Error ? err.message : undefined));
    } finally {
      setBusy(false);
    }
  }

  const runtimeMode =
    remoteGateway() || (data && data.activeId !== 'local' && data.activeId !== 'connection')
      ? 'remote'
      : (liveStatus?.runtimeMode ?? 'local');

  const addAction = !showForm && (
    <button
      className="pill gateway-add"
      disabled={busy || loading}
      onClick={() => setShowForm(true)}
    >
      <Icon name="plus" />
      {t('settings.gateways.addTitle')}
    </button>
  );
  return (
    <section className="page gateway-settings">
      {guard.dialog}
      {guard.loading}
      {busy && !testing && <FeedbackToast>{t('settings.gateways.testing')}</FeedbackToast>}
      {error && <FeedbackToast tone="danger">{error}</FeedbackToast>}

      <OverlayPresence>
        {models && onModelsChanged && (
          <ModelSettingsPanel
            protocols={['responses', 'chat-completions']}
            onChanged={onModelsChanged}
            dialog={{ onClose: () => setModels(false) }}
          />
        )}
      </OverlayPresence>
      {!bridge ? (
        <FeedbackToast>{t('settings.gateways.desktopOnly')}</FeedbackToast>
      ) : (
        <>
          {hasDraft ? (
            <SettingsPageActions>{addAction}</SettingsPageActions>
          ) : (
            !showForm && addAction
          )}
          {!showForm && (
            <>
              <div className="gateway-explanation">
                {t('settings.gateways.savedHint')}
                <br />
                {t('settings.gateways.isolation')}
              </div>
              <div className="gateway-list">
                {loading && <p>{t('settings.gateways.loading')}</p>}
                {data &&
                  environments(data).map((item) => (
                    <div key={item.id} className="gateway-item">
                      <EnvironmentIcon local={item.id === 'local'} />
                      <div className="gateway-item-meta">
                        <div className="gateway-item-title">
                          <span>{item.name}</span>
                        </div>
                        <span className="gateway-item-url" title={item.url}>
                          {item.id === 'local' ? item.url : item.url.replace(/^https?:\/\//, '')}
                        </span>
                      </div>
                      <div className="gateway-item-actions">
                        {item.isActive ? (
                          <span className="gateway-current">{t('settings.gateways.active')}</span>
                        ) : (
                          <Button
                            size="sm"
                            variant="secondary"
                            isDisabled={busy}
                            onPress={() => void selectGateway(item.id)}
                          >
                            {t('settings.gateways.switch')}
                          </Button>
                        )}
                        {item.id !== 'local' && item.id !== 'connection' && (
                          <Popover.Root>
                            <Popover.Trigger
                              className="gateway-more"
                              disabled={busy}
                              aria-label={t('settings.gateways.manage') + ' · ' + item.name}
                            >
                              <Icon name="more" />
                            </Popover.Trigger>
                            <Popover.Content
                              className="gateway-actions-menu"
                              align="end"
                              sideOffset={4}
                            >
                              <Popover.Close onClick={() => startEdit(item)}>
                                {t('settings.gateways.edit')}
                              </Popover.Close>
                              <Popover.Close
                                disabled={item.isActive}
                                onClick={() => void deleteGateway(item.id)}
                              >
                                {t('settings.gateways.delete')}
                              </Popover.Close>
                            </Popover.Content>
                          </Popover.Root>
                        )}
                      </div>
                    </div>
                  ))}
                {data && !environments(data).length && (
                  <p className="gateway-item-url">{t('settings.gateways.empty')}</p>
                )}
              </div>
            </>
          )}
          {data?.activeId && runtimeMode === 'remote' && onCodex && !showForm && (
            <Card className="settings-group gateway-current-card">
              {liveStatus && runtimeMode === 'remote' && (
                <p className="gateway-item-url">
                  {t('settings.gateways.statusLine').replace('{execution}', liveStatus.execution)}
                </p>
              )}
              {runtimeMode === 'remote' && onCodex && (
                <>
                  <p className="gateway-item-url">{t('settings.gateways.remoteHint')}</p>
                  <div className="gateway-form-actions">
                    <Button size="sm" variant="outline" onPress={onCodex}>
                      {t('settings.gateways.checkCodex')}
                    </Button>
                    {liveStatus?.capabilities?.modelProviders && (
                      <Button size="sm" variant="outline" onPress={() => setModels(true)}>
                        {t('settings.nav.models')}
                      </Button>
                    )}
                  </div>
                  <RemoteSetup
                    onReady={(_, id) => {
                      if (id) onRemoteModelSaved?.(id);
                      onModelsChanged?.();
                    }}
                  />
                </>
              )}
            </Card>
          )}

          {showForm && (
            <Card className="settings-group gateway-form-card">
              <div className="gateway-header-copy">
                <h3>
                  {t(editingId ? 'settings.gateways.editTitle' : 'settings.gateways.addTitle')}
                </h3>
                <p>{t('settings.gateways.addHint')}</p>
              </div>
              <div className="gateway-form">
                <label className="gateway-field">
                  <span>{t('settings.gateways.fieldName')}</span>
                  <input
                    disabled={busy}
                    type="text"
                    value={name}
                    placeholder={t('settings.gateways.placeholderName')}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                <label className="gateway-field">
                  <span>{t('settings.gateways.fieldUrl')}</span>
                  <input
                    disabled={busy}
                    type="url"
                    ref={address}
                    aria-invalid={!!url && !normalized}
                    onBlur={() => {
                      if (normalized) setUrl(normalized);
                    }}
                    value={url}
                    placeholder="http://sandbox.local:8080"
                    onChange={(event) => {
                      invalidate();
                      setUrl(event.target.value);
                    }}
                  />
                  {!!url && !normalized && (
                    <span role="alert">{errorLabel('invalid_gateway_url')}</span>
                  )}
                </label>
                <label className="gateway-field">
                  <span>{t('settings.gateways.fieldToken')}</span>
                  <input
                    disabled={busy}
                    autoComplete="new-password"
                    type="password"
                    onCopy={(e) => e.preventDefault()}
                    onCut={(e) => e.preventDefault()}
                    value={token}
                    placeholder={
                      editingId && normalized === existing?.url
                        ? t('settings.gateways.placeholderTokenKeep')
                        : t('settings.gateways.placeholderToken')
                    }
                    onChange={(event) => {
                      invalidate();
                      setToken(event.target.value);
                    }}
                  />
                </label>

                {existing && normalized && existing.url !== normalized && !token && (
                  <small role="alert">{t('settings.gateways.newKey')}</small>
                )}
                {!!token && !validToken && (
                  <small role="alert">{errorLabel('invalid_token')}</small>
                )}
                {testResult && (
                  <div role="status" className="gateway-test-result" data-ok={testResult.ok}>
                    {testResult.ok ? (
                      <>
                        <strong>
                          {t('settings.gateways.testSuccess').replace(
                            '{latency}',
                            String(testResult.latencyMs ?? '—'),
                          )}{' '}
                          · HTTP + WS
                        </strong>
                        <span>
                          {testResult.status?.runtimeMode === 'remote'
                            ? t('settings.gateways.remote')
                            : testResult.status?.runtimeMode === 'local'
                              ? t('settings.gateways.local')
                              : '—'}{' '}
                          · API v{testResult.status?.protocolVersion ?? '—'}
                        </span>
                        <span>
                          Codex · {executorLabel(testResult.status, 'codex')}　Antigravity ·{' '}
                          {executorLabel(testResult.status, 'antigravity')}
                        </span>
                        {testResult.status?.loginRequired && (
                          <span>Codex · {t('settings.gateways.needLogin')}</span>
                        )}
                        {testResult.status?.modelsConfigured === false && (
                          <span>{t('settings.gateways.needModel')}</span>
                        )}
                      </>
                    ) : (
                      errorLabel(testResult.error)
                    )}
                  </div>
                )}

                <div ref={diagnosis} className="gateway-form-actions">
                  <Button
                    size="sm"
                    variant="outline"
                    isDisabled={disabled}
                    onPress={() => void runTest()}
                  >
                    {t(
                      testing
                        ? 'settings.gateways.testing'
                        : testResult && !testResult.ok
                          ? 'settings.gateways.retry'
                          : 'settings.gateways.test',
                    )}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    isDisabled={disabled || !!existing?.isActive}
                    onPress={() => void saveGateway(false)}
                  >
                    {t('settings.gateways.saveOnly')}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    isDisabled={disabled}
                    onPress={() => void saveGateway(true)}
                  >
                    {t('settings.gateways.saveAndConnect')}
                  </Button>
                  {showForm && (
                    <Button
                      size="sm"
                      variant="ghost"
                      isDisabled={testing || busy}
                      onPress={resetForm}
                    >
                      {t('desktop.action.cancel')}
                    </Button>
                  )}
                </div>
              </div>
            </Card>
          )}
        </>
      )}
    </section>
  );
}

export function GatewayRecovery() {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  if (!desktopBridge()) return null;
  const label = t('settings.gateways.recovery');
  return (
    <>
      <button type="button" className="pill" onClick={() => setOpen(true)}>
        {label}
      </button>
      {open &&
        createPortal(
          <dialog
            ref={dialog}
            className="gateway-repair"
            aria-label={label}
            onClose={() => setOpen(false)}
          >
            <button type="button" className="pill" onClick={() => dialog.current?.close()}>
              {t('settings.gateways.close')}
            </button>
            <GatewaySettingsPanel />
          </dialog>,
          document.body,
        )}
    </>
  );
}

export function DisconnectedDesktop() {
  const [settings, setSettings] = useState(false);
  const [add, setAdd] = useState(false);
  const [fileError, setFileError] = useState(false);
  useDesktopLanguage();
  const label = t('settings.nav.gateways');
  return (
    <main className="gateway-home">
      <header>
        <strong>hi harness</strong>
        <Button
          variant="outline"
          onPress={() => {
            setAdd(false);
            setSettings(!settings);
          }}
        >
          {settings ? t('settings.gateways.close') : label}
        </Button>
      </header>
      {settings ? (
        <div className="gateway-preferences">
          <h2>{label}</h2>
          <GatewaySettingsPanel focusAdd={add} />
        </div>
      ) : (
        <div className="gateway-welcome">
          <h1>{t('settings.gateways.welcome')}</h1>
          <p>{t('settings.gateways.offlineHint')}</p>
          <Button
            onPress={() => {
              setAdd(true);
              setSettings(true);
            }}
          >
            {t('settings.gateways.addTitle')}
          </Button>
          <Button
            variant="ghost"
            onPress={async () => {
              setFileError(false);
              try {
                const bridge = desktopBridge();
                if (!bridge) throw Error('unavailable');
                await bridge.postMessage({ method: 'chooseConnectionFile' });
              } catch {
                setFileError(true);
              }
            }}
          >
            {t('settings.gateways.chooseFile')}
          </Button>
          {fileError && <p role="alert">{t('settings.gateways.fileError')}</p>}
        </div>
      )}
    </main>
  );
}
