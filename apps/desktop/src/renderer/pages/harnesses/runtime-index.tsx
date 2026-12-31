import type { ChatProfile, RuntimeKind } from '@hi-harness/contracts';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../i18n/locale.js';
import { Icon } from '../../ui/components.js';
import { UiSelect } from '../../ui/ui-select.js';
import { UiSearchField } from '../../ui/ui-search-field.js';
import { useResultToast } from '../../ui/result-toast.js';
import { SettingsListRow } from '../settings/settings-list-row.js';
import { harnessLabels, runtimeIcons, runtimeSearch } from './runtime-labels.js';
import './runtime-layout.css';

export type RuntimeSettingsRow = {
  kind: keyof typeof harnessLabels;
  missing: boolean;
  description: string;
  status: ReactNode;
  action?:
    | { label: string; title?: string | undefined; disabled: boolean; run(): void }
    | undefined;
  progress: ReactNode;
  detail(): ReactNode;
  choices: ChatProfile[];
};

export function RuntimeGroups({
  recheck,
  checking,
  rows,
  selectedKind,
  onView,
  currentProfileId,
  locked,
  pending,
  onChoose,
  countSlot,
}: {
  recheck(): void;
  checking: boolean;
  pending: ChatProfile | null;
  rows: RuntimeSettingsRow[];
  countSlot: HTMLSpanElement | null;
  selectedKind: RuntimeKind | null;
  onView(kind: RuntimeKind | null): void;
  currentProfileId: string;
  locked: boolean;
  onChoose(profile: ChatProfile): void;
}) {
  const [query, setQuery] = useState('');
  const returnTo = useRef<{ offset: number; kind: RuntimeKind } | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  const { toast, showToast, dismissToast } = useResultToast('default', 1800);
  const [pointed, setPointed] = useState<RuntimeKind | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const index = useRef<HTMLDivElement>(null);
  const { term, matches } = runtimeSearch(query);
  const ordered = rows.filter(({ kind }) => matches(kind));
  const available = ordered.filter((r) => !r.missing);
  const more = ordered.filter((r) => r.missing);
  const [adding, setAdding] = useState(false);
  const canCollapse = !term && available.length > 0 && rows.some((r) => r.choices.length);
  const showInstall = adding || !canCollapse;
  const list = [...available, ...(showInstall ? more : [])];
  const viewed = rows.find((r) => r.kind === selectedKind);
  const pointedRow = list.find((r) => r.kind === pointed);
  const open = (r: RuntimeSettingsRow) => {
    if (r.missing && !term) setAdding(true);
    returnTo.current = {
      offset: index.current?.scrollTop ?? returnTo.current?.offset ?? 0,
      kind: r.kind,
    };
    onView(r.kind);
    setPointed(null);
    dismissToast();
  };
  const close = () => onView(null);
  useLayoutEffect(() => {
    if (viewed) {
      back.current?.focus({ preventScroll: true });
      return;
    }
    const listEl = index.current;
    const target = returnTo.current;
    if (!listEl || !target) return;
    listEl.scrollTop = target.offset;
    const item = listEl.querySelector<HTMLButtonElement>(
      '[data-runtime="' + target.kind + '"] button',
    );
    item?.focus({ preventScroll: true });
    item?.scrollIntoView({ block: 'nearest' });
    returnTo.current = null;
  }, [selectedKind]);
  const choices = rows.flatMap(({ kind, choices: profiles }) =>
    profiles.map((profile) => ({
      profile,
      value: profile.profileId,
      icon: runtimeIcons[kind],
      label: harnessLabels[kind],
      ...(profiles.length > 1 && { detail: profile.profileId }),
    })),
  );
  const main = choices.find(({ value }) => value === currentProfileId);
  const search = t('settings.runtime.searchRuntimes');
  const selector = t('settings.runtime.selector');
  const updateQuery = (value: string) => {
    setQuery(value);
    setPointed(null);
    if (index.current) index.current.scrollTop = 0;
  };
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        document.querySelector(
          'dialog[open]:not(.settings-dialog),[data-radix-popper-content-wrapper]',
        )
      )
        return;
      if (
        e.defaultPrevented ||
        e.isComposing ||
        document.querySelector(
          '.settings-subpage,[role=listbox],[role=menu],[aria-modal=true]:not(.settings-dialog):not(:has(.runtime-inspector))',
        )
      )
        return;
      if (viewed && e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      }
      if (!viewed && e.key === 'Escape' && adding && !query && field.current !== e.target) {
        e.preventDefault();
        e.stopPropagation();
        setAdding(false);
        index.current?.querySelector<HTMLButtonElement>('button.rt-library')?.focus();
        return;
      }
      if (
        e.key === 'Escape' &&
        (field.current === e.target ||
          (query &&
            e.target instanceof Element &&
            e.target.closest('.rt-search, .runtime-index, .runtime-empty')))
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (query) {
          updateQuery('');
          field.current?.focus();
        } else field.current?.blur();
        return;
      }
      if (
        (e.target as HTMLElement)?.closest('input,textarea,[contenteditable]') &&
        e.target !== field.current
      )
        return;
      if (
        ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') ||
        (e.key === '/' && !(e.target as HTMLElement)?.closest('input,textarea,[contenteditable]'))
      ) {
        e.preventDefault();
        if (viewed) {
          close();
          requestAnimationFrame(() => {
            field.current?.focus();
            field.current?.select();
          });
        } else {
          field.current?.focus();
          field.current?.select();
        }
      }
    }
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [query, selectedKind, adding]);
  // ChatView sets the target optimistically, then reverts on failure.
  const requested = useRef<ChatProfile | null>(null);
  useEffect(() => {
    if (pending) {
      requested.current = pending;
    } else if (requested.current) {
      if (requested.current.profileId === currentProfileId && main && !viewed) {
        showToast(t('settings.runtime.next', { runtime: main.label }));
      }
      requested.current = null;
    }
  }, [pending, currentProfileId]);
  useEffect(() => {
    if (!toast) return;
    document.addEventListener('pointerdown', dismissToast);
    return () => document.removeEventListener('pointerdown', dismissToast);
  }, [!!toast, dismissToast]);
  const move = (by: number) => {
    if (!list.length) return;
    const i = pointedRow ? list.indexOf(pointedRow) : by === 1 ? -1 : 0;
    const next = list[(i + by + list.length) % list.length];
    if (!next) return;
    setPointed(next.kind);
    index.current
      ?.querySelector('[data-runtime="' + next.kind + '"]')
      ?.scrollIntoView({ block: 'nearest' });
  };

  const block = (items: RuntimeSettingsRow[]) => (
    <div className="connection-list">
      {items.map((r) => {
        const ready = !!r.choices.length;
        return (
          <div
            className="rt-row"
            key={r.kind}
            data-ready={ready || undefined}
            data-runtime={r.kind}
            data-pointed={r === pointedRow || undefined}
          >
            <SettingsListRow
              name={harnessLabels[r.kind]}
              logo={runtimeIcons[r.kind]}
              action={
                r.action && (
                  <button
                    type="button"
                    className="rt-go"
                    title={r.action.title}
                    disabled={r.action.disabled}
                    aria-label={r.action.label + ' ' + harnessLabels[r.kind]}
                    onClick={() => {
                      open(r);
                      r.action?.run();
                    }}
                  >
                    {r.action.label}
                  </button>
                )
              }
              hideChevron={!!r.action || ready}
              rowActionLabel={
                r.progress ||
                (ready ? (
                  <span className="rt-manage">
                    {t('desktop.sidechats.configureRuntime')}
                    <Icon name="chevron" />
                  </span>
                ) : (
                  <span className="settings-list-status">{r.status}</span>
                ))
              }
              description={r.description}
              ready={ready}
              onOpen={() => open(r)}
            />
          </div>
        );
      })}
    </div>
  );
  return (
    <>
      {countSlot &&
        createPortal(
          <button className="rt-refresh" disabled={checking} onClick={recheck}>
            <Icon name="refresh" />
            {checking ? t('settings.onboarding.checking') : t('settings.connections.checkAgain')}
          </button>,
          countSlot,
        )}
      {viewed ? (
        <>
          <div className="rt-route">
            <button type="button" className="rt-return" onClick={close} ref={back}>
              <Icon name="back" />
              {t('settings.runtime.all')}
            </button>
            {rows
              .filter((r) => r.progress && r !== viewed)
              .map((r) => (
                <button className="rt-running" key={r.kind} onClick={() => open(r)}>
                  <img src={runtimeIcons[r.kind]} alt="" />
                  <span className="rt-run-name">{harnessLabels[r.kind]}</span>
                  {r.progress}
                </button>
              ))}
          </div>
          <div className="runtime-split" data-detail="true">
            {viewed.detail()}
          </div>
        </>
      ) : (
        <>
          <div className="runtime-toolbar">
            <div className="rt-main-label">
              <span title={t('desktop.chat.runtimeAppliesNext')}>{selector}</span>
              {toast && <div className="chat-runtime-toast rt-receipt">{toast}</div>}
            </div>
            <UiSelect
              appearance="compact"
              label={selector}
              triggerIcon={main && <img src={main.icon} alt="" />}
              value={main?.value ?? ''}
              disabled={locked || !choices.length}
              placeholder={t(choices.length ? 'settings.runtime.choose' : 'settings.runtime.none')}
              options={choices}
              onChange={(value) => {
                const choice = choices.find((p) => p.value === value);
                if (!choice || choice === main) return;

                onChoose(choice.profile);
              }}
            />
          </div>
          <div className="rt-search">
            <UiSearchField
              className="runtime-filter"
              ref={field}
              ariaLabel={search}
              placeholder={search}
              value={query}
              onChange={updateQuery}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  if (query) updateQuery('');
                  else field.current?.blur();
                } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  move(e.key === 'ArrowDown' ? 1 : -1);
                } else if (e.key === 'Enter' && list.length) {
                  e.preventDefault();
                  open(pointedRow ?? list[0]!);
                }
              }}
            />
            {!query && <kbd aria-hidden="true">/</kbd>}
          </div>
          {list.length ? (
            <div className="runtime-split">
              <div
                className="runtime-index"
                ref={index}
                role="group"
                aria-label={t('settings.runtime.list')}
                onPointerMove={() => {
                  if (pointed) setPointed(null);
                }}
                onKeyDown={(e) => {
                  if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
                  const buttons = Array.from(
                    index.current?.querySelectorAll<HTMLButtonElement>(
                      'button.settings-list-row',
                    ) ?? [],
                  );
                  const pos = buttons.indexOf(e.target as HTMLButtonElement);
                  if (pos < 0) return;
                  e.preventDefault();
                  if (pos === 0 && e.key === 'ArrowUp') {
                    field.current?.focus();
                    return;
                  }
                  buttons[pos + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
                }}
              >
                {available.length > 0 && (
                  <section className="runtime-settings-group">
                    <h3>{t('settings.runtime.added')}</h3>
                    {block(available)}
                  </section>
                )}
                {more.length > 0 && (
                  <section className="runtime-settings-group rt-others">
                    {canCollapse ? (
                      <button
                        className="rt-library"
                        aria-expanded={adding}
                        onClick={() => setAdding(!adding)}
                      >
                        <span>{t('settings.onboarding.addRuntime')}</span>
                        <small>
                          {t('settings.onboarding.installableCount', { count: more.length })}
                        </small>
                        <Icon name="chevron" />
                      </button>
                    ) : (
                      <h3>
                        {t(
                          term
                            ? 'settings.onboarding.addRuntime'
                            : 'settings.onboarding.installable',
                        )}
                      </h3>
                    )}
                    {showInstall && block(more)}
                  </section>
                )}
              </div>
            </div>
          ) : (
            <div className="runtime-empty" role="status">
              <Icon name="search" />
              <p>{t('settings.onboarding.noMatchingRuntimes')}</p>
              <button
                onClick={() => {
                  updateQuery('');
                  field.current?.focus();
                }}
              >
                {t('desktop.memory.clearSearch')}
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
