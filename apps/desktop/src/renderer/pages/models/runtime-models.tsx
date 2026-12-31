import { FeedbackToast } from '../../ui/result-toast.js';
import { useEffect, useMemo, useState } from 'react';
import type { RuntimeKind, RuntimeModel, RuntimeModelSelection } from '@hi-harness/contracts';
import { client } from '../../host/chat-client.js';
import { LoadingLabel } from '../../ui/loading.js';
import { t, useDesktopLanguage } from '../../i18n/locale.js';

import {
  currentModelChoice,
  groupAntigravityModels,
  modelBaseKey,
  modelKey,
  modelSourceLabel,
} from './model-catalog.js';
import { pickerSections, visibleGroups } from './model-picker-groups.js';

export function RuntimeModelList({
  kind,
  query,
  profileId,
  revision,
  showProfileName,
  current,
  selected,
  showUnlistedSelection,
  showSavedConfigurations = false,
}: {
  kind: RuntimeKind;
  query: string;
  profileId: string;
  revision: number;
  showProfileName: boolean;
  current: boolean;
  selected: RuntimeModelSelection | undefined;
  showUnlistedSelection: boolean;
  showSavedConfigurations?: boolean;
}) {
  const [result, setResult] = useState<{ models: RuntimeModel[]; catalogUnavailable?: true }>();
  useEffect(() => {
    let active = true;
    client.models(profileId).then(
      (items) => {
        if (active) setResult({ models: items });
      },
      async () => {
        if (!active) return;
        if (!showSavedConfigurations) {
          setResult({ models: [], catalogUnavailable: true });
          return;
        }
        try {
          const saved = await client.modelConfigurations();
          if (active)
            setResult({
              catalogUnavailable: true,
              models: saved.map((item) => ({
                id: item.model,
                configurationId: item.id,
                name: item.name,
                source: 'custom',
              })),
            });
        } catch {
          if (active) setResult({ models: [], catalogUnavailable: true });
        }
      },
    );
    return () => {
      active = false;
    };
  }, [profileId, revision, showSavedConfigurations]);

  const language = useDesktopLanguage();
  const models = result?.models;
  const { groups, selectedModel, commonSource } = useMemo(() => {
    const entries = groupAntigravityModels(models ?? [], kind);
    const effort = selected?.reasoningEffort;
    const selectedModel =
      currentModelChoice(entries, selected, kind) ??
      (selected && effort
        ? entries.find(
            (m) =>
              !m.reasoningEffort &&
              modelBaseKey(m) === modelBaseKey(selected) &&
              m.reasoningEfforts?.includes(effort),
          )
        : undefined);
    const ordered = selectedModel
      ? [selectedModel, ...entries.filter((m) => m !== selectedModel)]
      : entries;
    // Only combine native effort variants. Preserve per-model reasons and distinct configurations.
    const groups =
      kind === 'antigravity' && ordered.every((m) => m.source === 'native' && !m.reasoningEffort)
        ? pickerSections(ordered, t('desktop.chat.nativeRuntimeModel')).flatMap((s) => s.groups)
        : ordered.map((m) => ({ id: modelKey(m), models: [m] }));
    const source = entries[0] && modelSourceLabel(entries[0]);
    return {
      groups,
      selectedModel,
      commonSource: entries.every((m) => modelSourceLabel(m) === source) ? source : undefined,
    };
  }, [models, kind, selected, language]);
  const visible = visibleGroups(groups, query, true).items;
  const showUnlisted =
    showUnlistedSelection &&
    selected &&
    !selectedModel &&
    selected.id.toLowerCase().includes(query.trim().toLowerCase());
  const inUse = <span className="runtime-model-in-use">{t('settings.runtimeModels.inUse')}</span>;
  return (
    <div className="runtime-model-group">
      {showProfileName && <h4>{profileId}</h4>}
      {showUnlisted && selected && (
        <div className="runtime-model-item">
          <span>{selected.id}</span>
          {inUse}
        </div>
      )}
      {models === undefined ? (
        <div role="status">
          <LoadingLabel>{t('settings.harnessSettings.loading')}</LoadingLabel>
        </div>
      ) : result?.catalogUnavailable ? (
        <FeedbackToast blocking>
          {t(
            models.length
              ? 'settings.runtimeModels.showingSavedConfigurations'
              : 'desktop.chat.modelListUnavailable',
          )}
        </FeedbackToast>
      ) : models.length === 0 ? (
        <p>{t('settings.runtimeModels.empty')}</p>
      ) : null}
      {!!visible.length && (
        <>
          {commonSource && <p className="runtime-model-source">{commonSource}</p>}
          <ul className="runtime-model-list">
            {visible.map((group) => {
              const first = group.models[0]!;
              const combined =
                first.groupLabel &&
                group.models.length > 1 &&
                group.models.every(
                  (m) =>
                    m.levelLabel &&
                    m.groupLabel === first.groupLabel &&
                    m.available !== false &&
                    modelSourceLabel(m) === modelSourceLabel(first),
                );
              return (combined ? [first] : group.models).map((model) => (
                <li className="runtime-model-item" key={modelKey(model)}>
                  <div>
                    <span
                      className="runtime-model-name"
                      data-ui-tooltip={combined ? undefined : model.id}
                    >
                      {combined ? model.groupLabel : model.name}
                    </span>
                    {!commonSource && (
                      <small className="runtime-model-source">{modelSourceLabel(model)}</small>
                    )}
                    {combined && (
                      <small className="runtime-model-levels">
                        {group.models.map((level) => (
                          <span
                            key={modelKey(level)}
                            className={level === selectedModel ? 'runtime-model-in-use' : undefined}
                            data-ui-tooltip={level.id}
                            aria-current={level === selectedModel || undefined}
                          >
                            {level.levelKey === 'xhigh' && language === 'en'
                              ? 'XHigh'
                              : level.levelLabel}
                            {level === selectedModel && <> · {t('settings.runtimeModels.inUse')}</>}
                          </span>
                        ))}
                      </small>
                    )}
                    {model.available === false && (
                      <small className="runtime-model-reason">
                        {model.unavailableReason || t('desktop.chat.unavailable')}
                      </small>
                    )}
                  </div>
                  {!combined && model === selectedModel && inUse}
                </li>
              ));
            })}
          </ul>
        </>
      )}
      {!visible.length && !showUnlisted && !!models?.length && (
        <p role="status">{t('desktop.modelPicker.noMatch')}</p>
      )}
      {current && !(showUnlistedSelection ? selected : selectedModel) && !!models?.length && (
        <p>{t('settings.runtimeModels.noSelection')}</p>
      )}
    </div>
  );
}
