import { FeedbackToast } from '../../ui/result-toast.js';
import { TextArea } from '@heroui/react/textarea';
import { localizePluginDisplay } from '@hh/plugin-sdk/browser';
import { desktopLanguage, t } from '../../i18n/locale.js';
import { SettingsFormDialog } from '../settings/settings-form-dialog.js';
import { HoverPopover, useRowPopover } from '../../ui/hover-popover.js';
import { LoadingLabel } from '../../ui/loading.js';
import { useEffect, useState } from 'react';
import type { JsonValue, PluginCatalogEntry, PluginView } from '@hh/contracts';
import { client } from '../../host/chat-client.js';

const stateNames = {
  registered: 'plugins.state.registered',
  enabling: 'plugins.state.enabling',
  enabled: 'plugins.state.enabled',
  disabling: 'plugins.state.disabling',
  error: 'plugins.state.error',
} as const;
const kinds = {
  pet: 'plugins.kind.pet',
  extension: 'plugins.kind.extension',
  channel: 'plugins.kind.channel',
  decision: 'plugins.kind.decision',
  runtime: 'plugins.kind.runtime',
  'agent-definition': 'plugins.kind.agentDefinition',
  storage: 'plugins.kind.storage',
} as const;
export function PluginsPanel({ onConnections }: { onConnections(): void }) {
  const [catalog, setCatalog] = useState<readonly PluginCatalogEntry[]>();
  const [instances, setInstances] = useState<readonly PluginView[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState('');
  const [draft, setDraft] = useState('');
  const detailsFor = useRowPopover();
  async function refresh() {
    const [list, views] = await Promise.all([client.pluginCatalog(), client.plugins()]);
    setCatalog(list);
    setInstances(views.items);
  }
  useEffect(() => {
    let active = true;
    void Promise.all([client.pluginCatalog(), client.plugins()])
      .then(([list, views]) => {
        if (active) {
          setCatalog(list);
          setInstances(views.items);
        }
      })
      .catch(() => {
        if (active) setError(t('plugins.loadError'));
      });
    return () => {
      active = false;
    };
  }, []);
  async function action(id: string, run: () => Promise<unknown>) {
    setBusy(id);
    setError('');
    try {
      await run();
      return true;
    } catch {
      setError(t('plugins.actionUnconfirmed'));
      return false;
    } finally {
      try {
        await refresh();
      } catch {
        setError(t('plugins.refreshError'));
      }
      window.dispatchEvent(new Event('hh-plugins-changed'));
      setBusy('');
    }
  }
  function closeEditor() {
    setEditing('');
    setDraft('');
  }
  async function saveConfig() {
    let config: unknown;
    try {
      config = JSON.parse(draft);
      if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error();
    } catch {
      setError(t('plugins.invalidConfig'));
      return;
    }
    const saved = await action(editing, () =>
      client.configurePlugin(editing, config as Record<string, JsonValue>),
    );
    if (saved) closeEditor();
  }
  const groups = new Map<keyof typeof kinds, PluginCatalogEntry[]>();
  for (const entry of catalog ?? []) {
    const kind = entry.manifest.kind;
    const entries = groups.get(kind);
    if (entries) entries.push(entry);
    else groups.set(kind, [entry]);
  }
  return (
    <section className="page plugin-manager grouped-settings">
      {error && !editing && <FeedbackToast tone="danger">{error}</FeedbackToast>}
      {!catalog && !error && (
        <p role="status">
          <LoadingLabel>{t('plugins.loading')}</LoadingLabel>
        </p>
      )}
      {Array.from(groups, ([kind, entries]) => (
        <section
          className="plugin-group settings-group"
          key={kind}
          aria-labelledby={`plugins-kind-${kind}`}
        >
          <h2 id={`plugins-kind-${kind}`}>{t(kinds[kind])}</h2>
          <ul className="plugin-list">
            {entries.map((entry) => {
              const manifest = localizePluginDisplay(entry.manifest, desktopLanguage());
              const view = instances.find((item) => item.manifest.id === manifest.id);
              const locked = view?.configurationSource === 'file';
              const enabled = view?.desiredEnabled || view?.state === 'enabled';
              const name = manifest.name ?? manifest.id;
              const issue = Boolean(view?.error || entry.installation?.error);
              const note = locked
                ? t('plugins.fileManaged')
                : enabled
                  ? t('plugins.disableToEdit')
                  : !view && manifest.kind !== 'channel'
                    ? t('plugins.serviceManaged')
                    : null;
              return (
                <li className="plugin-item" key={manifest.id}>
                  <HoverPopover
                    {...detailsFor(manifest.id)}
                    kind="description"
                    className="plugin-details"
                    trigger={
                      <button type="button" className="plugin-identity">
                        <strong>{name}</strong>
                        <small>
                          {manifest.version}
                          {manifest.ui && <> · {t('plugins.hasInterface')}</>}
                        </small>
                      </button>
                    }
                  >
                    <p>{manifest.description || manifest.id}</p>
                    {issue && <p className="runtime-error">{t('plugins.issue')}</p>}
                    {note && <p className="plugin-note">{note}</p>}
                  </HoverPopover>
                  <div className="plugin-actions">
                    <span
                      className={
                        'plugin-state' +
                        (view?.state === 'error' || entry.installation?.state === 'error'
                          ? ' danger'
                          : '')
                      }
                    >
                      {view
                        ? t(stateNames[view.state])
                        : entry.installation?.state === 'error'
                          ? t('plugins.state.unavailable')
                          : t('plugins.state.installed')}
                    </span>
                    {view ? (
                      <>
                        <button
                          type="button"
                          className="settings-row-action"
                          disabled={
                            Boolean(busy) || locked || manifest.implementation === 'scaffold'
                          }
                          onClick={() =>
                            void action(manifest.id, () =>
                              client.setPluginEnabled(manifest.id, !enabled).then((value) => {
                                window.dispatchEvent(new Event('hh-speech-settings-changed'));
                                return value;
                              }),
                            )
                          }
                        >
                          {busy === manifest.id ? (
                            <LoadingLabel>{t('plugins.working')}</LoadingLabel>
                          ) : (
                            t(enabled ? 'plugins.disable' : 'plugins.enable')
                          )}
                        </button>
                        <button
                          type="button"
                          className="settings-row-action"
                          disabled={Boolean(busy) || locked || enabled}
                          onClick={() => {
                            setError('');
                            setDraft(JSON.stringify(view.config, null, 2));
                            setEditing(manifest.id);
                          }}
                        >
                          {t('plugins.configure')}
                        </button>
                      </>
                    ) : (
                      manifest.kind === 'channel' && (
                        <button
                          type="button"
                          className="settings-row-action"
                          onClick={onConnections}
                        >
                          {t('plugins.manageConnections')}
                        </button>
                      )
                    )}
                  </div>
                  {editing === manifest.id && view && (
                    <SettingsFormDialog
                      title={t('plugins.configureName', { name })}
                      onClose={() => {
                        setError('');
                        closeEditor();
                      }}
                      onSubmit={saveConfig}
                      submitLabel={t('plugins.saveConfig')}
                      busy={Boolean(busy)}
                    >
                      <label className="settings-form-field">
                        {t('plugins.configLabel')}
                        <TextArea
                          variant="secondary"
                          className="plugin-config-input"
                          value={draft}
                          onChange={(event) => {
                            setDraft(event.target.value);
                            setError('');
                          }}
                          rows={6}
                          disabled={Boolean(busy)}
                          spellCheck={false}
                        />
                      </label>
                      <p className="plugin-note">{t('plugins.credentialsHelp')}</p>
                      {error && <FeedbackToast tone="danger">{error}</FeedbackToast>}
                    </SettingsFormDialog>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </section>
  );
}
