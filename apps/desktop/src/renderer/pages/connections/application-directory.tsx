import { remoteGateway } from '../../host/gateway-state.js';
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Tabs } from '@heroui/react/tabs';
import * as Popover from '@radix-ui/react-popover';
import type { ChannelApplication, ChannelConnectionView } from '@hi-harness/contracts';
import { localizeChannelPresentation } from '@hi-harness/plugin-sdk/browser';
import { client } from '../../host/chat-client.js';
import { windowsHost } from '../../host/desktop-bridge.js';
import { nativeDesktop } from '../../host/native-channels.js';
import { ApplicationLogo, ConnectionState } from './connection-progress.js';
import { LoadingLabel, LoadingSpinner } from '../../ui/loading.js';
import { Icon, IconButton } from '../../ui/components.js';
import { connectionAccountLabel, desktopLanguage, t } from '../../i18n/locale.js';
import { UiSearchField } from '../../ui/ui-search-field.js';

import type { useChannelAuthorization } from './channel-authorization.js';
import { en, zhCN } from '../../i18n/locale-messages.js';
import {
  appKey,
  applicationOf,
  categoryMessage,
  categoryShortcuts,
  mergeApplications,
  preferredAccounts,
  shortCaption,
} from './directory-entries.js';

type CatalogPage = Awaited<ReturnType<typeof client.channelApplications>>;
type CatalogAuthorization = Pick<ReturnType<typeof useChannelAuthorization>, 'version' | 'busyId'>;

function useApplicationCatalog(
  search: string,
  category: string,
  authorization: CatalogAuthorization,
) {
  const [page, setPage] = useState<CatalogPage>(),
    [catalog, setCatalog] = useState<CatalogPage>(),
    [failed, setFailed] = useState(false),
    [more, setMore] = useState(false),
    [loading, setLoading] = useState(true),
    [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const firstPage = useRef<Promise<CatalogPage> | undefined>(undefined);
  const [loadedFor, setLoadedFor] = useState('');
  // A project can be bound before app authorization finishes, even if the user cancels.
  // Never reuse a public catalog offset as a project cursor.
  const query = JSON.stringify([search, category, revision, authorization.version]);
  const paging = useRef(false);
  const previousCursors = useRef(new Set<string>());
  useEffect(() => {
    const refresh = () => setRevision((value) => value + 1);
    window.addEventListener('hh-plugins-changed', refresh);
    return () => window.removeEventListener('hh-plugins-changed', refresh);
  }, []);
  // Keep the unfiltered page for local devices and category names during a search.
  useEffect(() => {
    setCatalog(undefined);
    const request = client.channelApplications({ logos: 'deferred' });
    let current = true;
    firstPage.current = request;
    void request.then(
      (page) => {
        if (current) setCatalog(page);
      },
      () => {
        if (current) setCatalog(undefined);
      },
    );
    return () => {
      current = false;
      firstPage.current = undefined;
    };
  }, [revision, authorization.version]);
  useEffect(() => {
    const version = ++generation.current;

    paging.current = false;
    previousCursors.current.clear();
    setLoadedFor('');
    setLoading(true);
    setMore(false);
    setFailed(false);
    const timer = setTimeout(
      () => {
        const request =
          !search && !category && firstPage.current
            ? firstPage.current
            : client.channelApplications({ logos: 'deferred', search, category });
        // Share the initial request once. Returning to All needs current
        // cache entries and keys, even after paging through a large catalog.
        firstPage.current = undefined;
        void request.then(
          (next) => {
            if (generation.current !== version) return;
            setLoadedFor(query);
            setPage(next);
            setLoading(false);
          },
          () => {
            if (generation.current === version) {
              setLoading(false);
              setFailed(true);
            }
          },
        );
      },
      search ? 150 : 0,
    );
    return () => {
      clearTimeout(timer);
      generation.current++;
    };
  }, [query, search, category]);
  async function loadMore() {
    if (
      !page?.nextCursor ||
      paging.current ||
      loading ||
      loadedFor !== query ||
      authorization.busyId
    )
      return;
    const version = generation.current;
    paging.current = true;
    setMore(true);
    setFailed(false);
    try {
      const next = await client.channelApplications({
        logos: 'deferred',
        search,
        category,
        cursor: page.nextCursor,
      });
      if (version !== generation.current) return;

      previousCursors.current.add(page.nextCursor);
      if (next.nextCursor && previousCursors.current.has(next.nextCursor)) {
        setFailed(true);
        return;
      }
      setPage({
        ...next,
        unavailable: [...new Set([...page.unavailable, ...next.unavailable])],
        categories: [...new Set([...page.categories, ...next.categories])],
        applications: mergeApplications(page.applications, next.applications),
      });
    } catch {
      if (version === generation.current) setFailed(true);
    } finally {
      if (version === generation.current) {
        paging.current = false;
        setMore(false);
      }
    }
  }

  return {
    page: loadedFor === query ? page : undefined,
    catalog,
    failed,
    more,
    loading,
    loadMore,
    retry: () => setRevision((n) => n + 1),
  };
}

function categoryLabel(name: string) {
  const key = categoryMessage(name);
  return key ? t(key) : name;
}

export function ApplicationCard({
  name,
  logo,
  description,
  open,
  linked,
  notice,
  busy,
  expired,
  attention,
}: {
  name: string;
  logo: ReactNode;
  description: string;
  open(): void;
  linked: boolean;
  notice?: string | undefined;
  busy?: boolean;
  expired?: boolean;
  attention?: ReactNode;
}) {
  const status =
    notice ||
    t(
      expired
        ? 'settings.connections.signInAgain'
        : linked
          ? 'settings.connections.connected'
          : 'settings.connections.connect',
    );
  const detail = notice || description;
  const action = notice
    ? t('settings.connections.details')
    : linked && !expired
      ? t('settings.models.manage')
      : status;
  return (
    <button
      type="button"
      className="market-card"
      data-notice={!!notice || undefined}
      data-expired={expired || undefined}
      aria-haspopup="dialog"
      onClick={open}
    >
      {logo}
      <strong title={name}>
        {name}
        {attention}
      </strong>
      <small title={detail}>{detail}</small>
      <span
        className="market-status"
        role="img"
        aria-label={status}
        title={busy ? status : action}
        data-linked={(linked && !notice && !expired) || undefined}
      >
        {busy && notice ? (
          <LoadingSpinner />
        ) : (
          <>
            <Icon name={notice ? 'sliders' : expired ? 'refresh' : linked ? 'check' : 'plus'} />
            <span className="market-intent">{action}</span>
          </>
        )}
      </span>
    </button>
  );
}

export interface AccountDirectory {
  authorization: CatalogAuthorization;
  items: readonly ChannelConnectionView[];
  accounts: readonly ChannelConnectionView[];
  pending: string[];
  progress(row: ChannelConnectionView): string | undefined;
  remove(row: ChannelConnectionView, name: string): void;
  device(row: ChannelConnectionView): boolean;
  connected(row: ChannelConnectionView): boolean;
  browser(owned: boolean): ReactNode;
  attention(app: ChannelApplication): ReactNode;
}

export function ApplicationDirectory({
  directory,
  onSelect,
}: {
  directory: AccountDirectory;
  onSelect(app: ChannelApplication, record?: ChannelConnectionView): void;
}) {
  const { authorization } = directory;
  const [directorySearch, setDirectorySearch] = useState(''),
    [accountSearch, setAccountSearch] = useState(''),
    [category, setCategory] = useState('');
  const [tab, setTab] = useState('discover');
  const owned = tab === 'owned';
  const search = owned ? accountSearch : directorySearch;
  const setSearch = owned ? setAccountSearch : setDirectorySearch;
  const query = search.trim().toLowerCase();
  const { page, catalog, failed, more, loading, loadMore, retry } = useApplicationCatalog(
    directorySearch.trim(),
    category,
    authorization,
  );
  // A provider outage can coexist with a valid cursor from another provider.
  const error = failed
    ? t('market.loadFailed')
    : page?.unavailable.length
      ? t(
          page.applications.length || page.nextCursor
            ? 'connection.catalogPartial'
            : 'market.loadFailed',
        )
      : '';
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const categoryTrigger = useRef<HTMLButtonElement>(null);
  const [categoryBoundary, setCategoryBoundary] = useState<HTMLElement | null>(null);
  const [categoryQuery, setCategoryQuery] = useState('');
  const categories = catalog?.categories ?? page?.categories ?? [];
  const shortcuts = categoryShortcuts(categories, catalog?.applications ?? []);
  const selectedMore = !!category && !shortcuts.includes(category);
  const moreLabel = selectedMore ? categoryLabel(category) : t('market.moreCategories');
  const term = categoryQuery.trim().toLowerCase();
  const filteredCategories = categories.filter(
    (name) => name.toLowerCase().includes(term) || categoryLabel(name).toLowerCase().includes(term),
  );
  useEffect(() => {
    if (
      !category ||
      !catalog ||
      catalog.unavailable.length ||
      catalog.categories.includes(category)
    )
      return;
    setCategory(catalog.categories.find((c) => c.toLowerCase() === category.toLowerCase()) ?? '');
  }, [catalog, category]);
  const visible = (app: ChannelApplication) =>
    !(remoteGateway() && app.presentation.deviceCapability === 'system-notifications') &&
    (nativeDesktop || Boolean(windowsHost()) || !app.presentation.nativeOnly);
  function matches(app: ChannelApplication, item?: ChannelConnectionView) {
    if (!query) return true;
    const p = localizeChannelPresentation(app.presentation, desktopLanguage());
    const caption = shortCaption(app);
    return [
      p.name,
      p.description,
      app.applicationId,
      item?.account,
      item?.identity?.name,
      caption && zhCN[caption],
      caption && en[caption],
    ].some((value) => value?.toLowerCase().includes(query));
  }
  const localMatch = query === t('connections.directory.device').toLowerCase();
  const records = directory.accounts.filter(
    (row) => (localMatch && directory.device(row)) || matches(applicationOf(row), row),
  );
  const items = directory.items;
  const existing = preferredAccounts(items, directory.pending, query ? records : []);
  const device = (app: ChannelApplication) => {
    const row = existing.get(appKey(app));
    return (
      app.presentation.deviceCapability === 'system-notifications' ||
      !!(row && directory.device(row))
    );
  };
  const showBrowser =
    localMatch ||
    [
      'chrome',
      en['browser.sideChat'],
      zhCN['browser.sideChat'],
      t('browser.scopeWithExtensionRequirement'),
    ].some((term) => term.toLowerCase().includes(query));
  const known = mergeApplications(catalog?.applications ?? [], items.map(applicationOf));
  const local = known.filter((app) => device(app) && visible(app) && (localMatch || matches(app)));
  // Supplement the full registry search with localized captions and matching accounts.
  const supplements =
    query && !owned
      ? known.filter(
          (app) =>
            (!category || app.presentation.categories?.includes(category)) &&
            (matches(app) || records.some((row) => appKey(row) === appKey(app))),
        )
      : [];
  const apps = owned
    ? []
    : mergeApplications(page?.applications ?? [], supplements).filter(
        (app) => visible(app) && !device(app),
      );
  const grid = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const listOffsets = useRef<Record<string, number>>({});
  function chooseCategory(next: string) {
    setCategory(next);
    setCategoriesOpen(false);
    grid.current?.closest('.settings-body')?.scrollTo(0, 0);
  }
  function changeTab(next: string) {
    if (next === tab) return;
    listOffsets.current[tab] = grid.current?.closest('.settings-body')?.scrollTop ?? 0;
    setTab(next);
  }
  useLayoutEffect(() => {
    grid.current?.closest('.settings-body')?.scrollTo(0, listOffsets.current[tab] ?? 0);
  }, [tab]);
  useLayoutEffect(() => {
    const dialog = searchInput.current?.closest('dialog');
    if (!dialog) return;
    const handleKey = (event: KeyboardEvent) => {
      const input = searchInput.current;
      const target = event.target;
      if (
        !input ||
        !(target instanceof HTMLElement) ||
        event.isComposing ||
        event.defaultPrevented ||
        target.closest('.settings-subpage')
      )
        return;
      const key = event.key;
      const use = () => {
        event.preventDefault();
        event.stopPropagation();
      };
      if (categoriesOpen) {
        if (key === 'Escape') {
          use();
          setCategoriesOpen(false);
          categoryTrigger.current?.focus({ preventScroll: true });
        }
        return;
      }
      if (
        (key.toLowerCase() === 'f' && (event.metaKey || event.ctrlKey)) ||
        (key === '/' &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !target.matches('input,textarea,[contenteditable]'))
      ) {
        use();
        input.focus({ preventScroll: true });
        input.select();
        return;
      }
      const row = target.closest<HTMLButtonElement>('.market-card');
      if (key === 'Escape' && (row || target.closest('.market-search-wrap'))) {
        use();
        if (row) {
          input.focus({ preventScroll: true });
        } else if (search) {
          setSearch('');
          input.focus({ preventScroll: true });
          grid.current?.closest('.settings-body')?.scrollTo(0, 0);
        } else {
          dialog
            .querySelector<HTMLElement>('.market-tabs [aria-selected="true"]')
            ?.focus({ preventScroll: true });
        }
        return;
      }
      if (!row && target !== input) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (target === input && !['ArrowDown', 'Enter'].includes(key)) return;
      if (row && !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key)) return;
      const rows = Array.from(
        dialog.querySelectorAll<HTMLButtonElement>('.market-directory .market-card'),
      ).filter((node) => node.getClientRects().length);
      if (!rows.length) return;
      use();
      if (!row) {
        if (key === 'Enter' && query && (owned || page)) rows[0]!.click();
        else rows[0]!.focus();
        return;
      }
      const index = rows.indexOf(row);
      const columns = getComputedStyle(row.parentElement!).gridTemplateColumns.split(' ').length;
      const step =
        key === 'ArrowDown'
          ? columns
          : key === 'ArrowUp'
            ? -columns
            : key === 'ArrowRight'
              ? 1
              : -1;
      const next = index + step;
      if (next < 0) input.focus({ preventScroll: true });
      else rows[Math.min(next, rows.length - 1)]?.focus();
    };
    dialog.addEventListener('keydown', handleKey, true);
    return () => dialog.removeEventListener('keydown', handleKey, true);
  }, [categoriesOpen, search, query, owned, page, setSearch]);
  const fillViewport = useEffectEvent(() => {
    const list = grid.current,
      container = list?.closest<HTMLElement>('.settings-body');
    if (!container?.clientHeight || !list?.closest('.market-directory')?.getClientRects().length)
      return;
    if (!list.childElementCount) {
      void loadMore();
      return;
    }
    const bottom =
      list.getBoundingClientRect().bottom -
      container.getBoundingClientRect().top +
      container.scrollTop;
    if (bottom <= container.clientHeight) void loadMore();
  });
  useEffect(() => {
    if (owned || !page?.nextCursor || loading || more || failed || authorization.busyId) return;
    const list = grid.current,
      container = list?.closest<HTMLElement>('.settings-body');
    if (!list || !container) return;
    const observer = new ResizeObserver(fillViewport);
    observer.observe(container);
    observer.observe(list);
    return () => observer.disconnect();
  }, [owned, page, loading, more, failed, authorization.busyId]);

  function card(app: ChannelApplication, record = existing.get(appKey(app))) {
    const p = localizeChannelPresentation(app.presentation, desktopLanguage());
    const localMac = nativeDesktop && p.deviceCapability === 'system-notifications';
    const caption = shortCaption(app);
    const identity = owned ? record?.identity : undefined;
    const linked = !!record && directory.connected(record);
    const expired = record?.state === 'reauthorization_required';
    const account =
      owned && record && (identity?.name ? p.name : connectionAccountLabel(record, localMac));
    const entry = (
      <ApplicationCard
        key={owned && record ? record.connectionId : appKey(app)}
        name={identity?.name || p.name}
        logo={
          localMac ? (
            <span className="notification-os-mark" />
          ) : (
            <span className="market-brand">
              <ApplicationLogo
                app={app}
                logo={identity?.logo || p.logo}
                fallback={p.name.slice(0, 1)}
              />
            </span>
          )
        }
        description={
          account ||
          (owned
            ? t(
                expired
                  ? 'settings.connections.reconnectRequired'
                  : linked
                    ? 'settings.connections.connected'
                    : 'settings.connections.disconnected',
              )
            : caption
              ? t(caption)
              : p.description)
        }
        linked={linked}
        notice={record && directory.progress(record)}
        busy={
          !!record &&
          (record.connectionId === authorization.busyId || record.state === 'connecting')
        }
        expired={expired}
        attention={directory.attention(app)}
        open={() => onSelect({ ...app, presentation: p }, record)}
      />
    );
    if (!owned || !record || directory.device(record)) return entry;
    const name = [p.name, identity?.name || account].filter(Boolean).join(' · ');
    return (
      <div className="market-account" key={record.connectionId}>
        {entry}
        <IconButton
          className="market-remove"
          icon="trash"
          label={t('connections.directory.remove', { name })}
          aria-haspopup="dialog"
          disabled={
            directory.pending.includes(record.connectionId) || record.state === 'connecting'
          }
          onClick={() => directory.remove(record, name)}
        />
      </div>
    );
  }
  const devices = (
    <>
      {showBrowser && directory.browser(owned)}
      {!owned && local.map((app) => card(app))}
    </>
  );
  const searchLabel = t('connections.directory.search');
  return (
    <div
      className="market-directory"
      data-owned={owned || undefined}
      data-local-only={
        (!owned && query && !category && page && !page.nextCursor && !error && !apps.length) ||
        undefined
      }
    >
      <header className="market-heading">
        <Tabs
          className="market-tabs"
          selectedKey={tab}
          onSelectionChange={(key) => changeTab(String(key))}
        >
          <Tabs.ListContainer>
            <Tabs.List aria-label={t('settings.nav.connections')}>
              <Tabs.Tab id="discover">
                {t('connections.directory.discover')}
                <Tabs.Indicator />
              </Tabs.Tab>
              <Tabs.Tab id="owned">
                {t('connections.directory.mine')}
                {directory.accounts.length > 0 && (
                  <span className="market-account-count">{directory.accounts.length}</span>
                )}
                <Tabs.Indicator />
              </Tabs.Tab>
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
        <div className="market-search-wrap">
          <UiSearchField
            ref={searchInput}
            className="market-search"
            ariaLabel={searchLabel}
            placeholder={searchLabel}
            value={search}
            maxLength={256}
            onChange={(value) => {
              setSearch(value);
              grid.current?.closest('.settings-body')?.scrollTo(0, 0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && search && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                setSearch('');
              }
            }}
          />
          {!search && <kbd aria-hidden="true">/</kbd>}
        </div>
      </header>
      {!owned && (
        <section className="market-devices">
          <div className="market-section-heading">
            <h3>{t('connections.directory.device')}</h3>
          </div>
          <div className="market-grid">{devices}</div>
        </section>
      )}
      <section>
        {!owned && (
          <div className="market-section-heading market-browse">
            <div className="market-filters" aria-label={t('market.category')} role="group">
              {['', ...shortcuts].map((name) => {
                const text = name ? categoryLabel(name) : t('connections.directory.allApps');
                return (
                  <button
                    key={name}
                    type="button"
                    className="market-chip"
                    aria-pressed={category === name}
                    title={text}
                    onClick={() => chooseCategory(name)}
                  >
                    <span>{text}</span>
                  </button>
                );
              })}
              {(categories.length > 0 || selectedMore) && (
                <Popover.Root
                  open={categoriesOpen}
                  onOpenChange={(open) => {
                    setCategoryQuery('');
                    setCategoryBoundary(
                      categoryTrigger.current?.closest<HTMLElement>('dialog, .settings-subpage') ??
                        null,
                    );
                    setCategoriesOpen(open);
                  }}
                >
                  <Popover.Trigger
                    ref={categoryTrigger}
                    className="market-chip"
                    aria-pressed={selectedMore}
                    title={moreLabel}
                  >
                    <span>{moreLabel}</span>
                    <Icon name="chevron" />
                  </Popover.Trigger>
                  <Popover.Portal container={categoryBoundary}>
                    <Popover.Content
                      className="market-categories market-directory-menu"
                      sideOffset={5}
                      collisionPadding={12}
                      collisionBoundary={categoryBoundary}
                      align="end"
                      aria-label={t('market.category')}
                      onKeyDownCapture={(event) => {
                        if (
                          event.nativeEvent.isComposing ||
                          !['ArrowUp', 'ArrowDown', 'Enter'].includes(event.key)
                        )
                          return;
                        const target = event.target as HTMLElement;
                        const input = event.currentTarget.querySelector('input');
                        const options = Array.from(
                          event.currentTarget.querySelectorAll<HTMLButtonElement>(
                            '.market-category-list button',
                          ),
                        );
                        const index = options.findIndex((option) => option === target);
                        if (target !== input && index === -1) return;
                        if (event.key === 'Enter' && target !== input) return;
                        event.preventDefault();
                        event.stopPropagation();
                        if (event.key === 'Enter') options[0]?.click();
                        else if (event.key === 'ArrowUp') (options[index - 1] ?? input)?.focus();
                        else options[index + 1]?.focus();
                      }}
                      onEscapeKeyDown={(e) => {
                        e.preventDefault();
                        setCategoriesOpen(false);
                      }}
                    >
                      <UiSearchField
                        ariaLabel={t('market.findCategory')}
                        placeholder={t('market.findCategory')}
                        value={categoryQuery}
                        onChange={setCategoryQuery}
                      />
                      <div className="market-category-list">
                        {filteredCategories.map((c) => (
                          <button
                            key={c}
                            aria-pressed={c === category}
                            onClick={() => chooseCategory(c)}
                          >
                            {categoryLabel(c)}
                            {c === category && <Icon name="check" />}
                          </button>
                        ))}
                        {term && !filteredCategories.length && <p>{t('market.noCategory')}</p>}
                      </div>
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
              )}
            </div>
            {query && page && !page.nextCursor && apps.length > 0 && (
              <span className="market-search-count" role="status">
                {t(
                  apps.length === 1
                    ? 'connections.directory.result'
                    : 'connections.directory.results',
                  { count: apps.length },
                )}
              </span>
            )}
          </div>
        )}
        <div className="market-grid" ref={grid}>
          {owned && devices}
          {owned ? records.map((row) => card(applicationOf(row), row)) : apps.map((a) => card(a))}
        </div>
        {!owned && loading && !page && !error && (
          <ConnectionState
            compact
            tone="busy"
            icon="search"
            title={t('settings.connections.findingApplications')}
          />
        )}
        {(owned
          ? !records.length
          : !loading && page && !page.nextCursor && !apps.length && !error) && (
          <div className="market-empty">
            <ConnectionState
              compact
              icon="search"
              title={t(
                search || (!owned && category)
                  ? 'settings.connections.noMatchingApplications'
                  : owned
                    ? 'market.noAccounts'
                    : 'settings.connections.noAppsAreAvailableTo',
              )}
              {...(search || (!owned && category)
                ? { description: t('connection.noMatchHelp') }
                : {})}
            >
              {(search || category || owned) && (
                <button
                  className="pill"
                  onClick={() => {
                    setSearch('');
                    if (!owned) setCategory('');
                    if (!query && owned) changeTab('discover');
                  }}
                >
                  {t(!query && owned ? 'connections.directory.explore' : 'connection.clear')}
                </button>
              )}
            </ConnectionState>
          </div>
        )}
        {!owned && error && (
          <ConnectionState compact tone="error" title={error}>
            <button className="pill" onClick={retry}>
              {t('market.retry')}
            </button>
          </ConnectionState>
        )}
        {!owned && !failed && page?.nextCursor && (
          <button
            className="pill market-more"
            disabled={more || loading || !!authorization.busyId}
            onClick={() => void loadMore()}
          >
            {more ? <LoadingLabel>{t('market.more')}</LoadingLabel> : t('market.more')}
          </button>
        )}
      </section>
    </div>
  );
}
