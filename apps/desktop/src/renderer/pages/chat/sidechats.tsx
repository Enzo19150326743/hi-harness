import { FeedbackToast } from '../../ui/result-toast.js';
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Input } from '@heroui/react/input';
import type { createChatClient } from '@hi-harness/client-sdk';
import type {
  ChatSnapshot,
  SidechatCommand,
  SidechatFolder,
  SidechatSummary,
  SidechatWorkspace,
} from '@hi-harness/contracts';
import { Icon } from '../../ui/components.js';
import { LoadingLabel } from '../../ui/loading.js';
import { UiSelect } from '../../ui/ui-select.js';
import { UiSearchField } from '../../ui/ui-search-field.js';
import { UiEmptyState } from '../../ui/ui-empty-state.js';
import { sidechatEmptyCopy } from './sidechat-empty-copy.js';
import { sidechatDisplayTitle } from './chat-timeline.js';
import { SidechatCreateMenu } from './sidechat-create-menu.js';
import { harnessLabels } from '../harnesses/harness-settings.js';
import { SettingsFormDialog } from '../settings/settings-form-dialog.js';
import { t } from '../../i18n/locale.js';
import './sidechats.css';

type Client = ReturnType<typeof createChatClient>;
type Edit = (
  | { kind: 'create'; id: string; unconfirmed?: true }
  | { kind: 'folder-create'; id: string }
  | { kind: 'folder'; folder: SidechatFolder }
  | { kind: 'session'; session: SidechatSummary }
) & { anchor: HTMLButtonElement };
type DragItem = { kind: 'session' | 'folder'; id: string };
type SidebarError = { kind: 'load' | 'open' | 'runtime' | 'move'; message: string };

function folderAncestors(folders: ReadonlyMap<string, SidechatFolder>, id: string | null) {
  const ancestors: SidechatFolder[] = [];
  for (let folder = folders.get(id ?? ''); folder; folder = folders.get(folder.parentId ?? ''))
    ancestors.push(folder);
  return ancestors;
}

export function SidechatRuntimePlaceholder({ onConfigure }: { onConfigure?: () => void }) {
  return (
    <button type="button" className="sidechat-runtime-placeholder" onClick={onConfigure}>
      <span>{sidechatEmptyCopy('runtime').title}</span>
      <Icon name="chevron" />
    </button>
  );
}

export function Sidechats({
  client,
  visible,
  query,
  onQueryChange,
  selectedId,
  onOpen,
  onArchived,
  onConfigureRuntime,
  children,
}: {
  client: Client;
  visible: boolean;
  query: string;
  onQueryChange(value: string): void;
  selectedId?: string | undefined;
  onOpen(chat: ChatSnapshot): void;
  onArchived(id: string): void;
  onConfigureRuntime(): void;
  children: ReactNode;
}) {
  const [workspace, setWorkspace] = useState<SidechatWorkspace>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<SidebarError>();
  const [opening, setOpening] = useState(false);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const [edit, setEdit] = useState<Edit>();
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [showArchived, setShowArchived] = useState(false);
  const [dragged, setDragged] = useState<DragItem>();
  const [dropTarget, setDropTarget] = useState<string | null>();
  const [moving, setMoving] = useState(false);
  const [moveUnconfirmed, setMoveUnconfirmed] = useState(false);
  const dragHover = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | undefined>(
    undefined,
  );
  const version = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      version.current++;
      clearTimeout(dragHover.current?.timer);
    };
  }, []);
  async function refresh() {
    const request = ++version.current;
    setLoading(true);
    try {
      const next = await client.sidechats();
      if (request !== version.current || !mounted.current) return;
      setWorkspace(next);
      setMoveUnconfirmed(false);
      setError(undefined);
    } catch {
      if (request === version.current && mounted.current)
        setError({ kind: 'load', message: t('desktop.sidechats.loadFailed') });
    } finally {
      if (request === version.current && mounted.current) setLoading(false);
    }
  }
  useEffect(() => {
    if (!visible) return;
    void refresh();
    const changed = () => void refresh();
    window.addEventListener('hh-sidechats-changed', changed);
    return () => {
      version.current++;
      window.removeEventListener('hh-sidechats-changed', changed);
    };
  }, [visible, client]);

  async function open(id: string) {
    setOpening(true);
    setError(undefined);
    try {
      const chat = await client.get(id);
      if (mounted.current) onOpen(chat);
    } catch {
      if (mounted.current) setError({ kind: 'open', message: t('desktop.sidechats.openFailed') });
    } finally {
      if (mounted.current) setOpening(false);
    }
  }
  function created(chat: ChatSnapshot) {
    if (!mounted.current) return;
    version.current++;
    setLoading(false);
    setWorkspace(
      (current) =>
        current && {
          ...current,
          sessions: [
            {
              conversationId: chat.conversationId,
              title: chat.title ?? t('settings.App.newSideChat'),
              profileId: chat.profileId,
              folderId: null,
              archived: false,
              createdAt: new Date().toISOString(),
            },
            ...current.sessions.filter((session) => session.conversationId !== chat.conversationId),
          ],
        },
    );
    onQueryChange('');
    setShowArchived(false);
    onOpen(chat);
  }
  async function createChat(anchor: HTMLButtonElement) {
    if (creatingRef.current) return;
    if (!workspace?.sources.length) {
      setError({ kind: 'runtime', message: t('desktop.sidechats.noRuntime') });
      return;
    }
    const edit: Edit = { kind: 'create', id: crypto.randomUUID(), anchor };
    if (workspace.sources.length > 1) {
      setEdit(edit);
      return;
    }
    creatingRef.current = true;
    setCreating(true);
    setError(undefined);
    try {
      created(await client.createHistoryDraft(workspace.sources[0]!.profileId, edit.id));
    } catch {
      // Keep unknown writes non-retryable until the user has read back the catalog.
      if (mounted.current) setEdit({ ...edit, unconfirmed: true });
    } finally {
      creatingRef.current = false;
      if (mounted.current) setCreating(false);
    }
  }
  async function manage(command: SidechatCommand) {
    await client.manageSidechats(command);
    if (!mounted.current) return;
    // The confirmed write wins over a list request that started before it.
    version.current++;
    setLoading(false);
    setWorkspace((current) => {
      if (!current) return current;
      if (command.action === 'folder-create')
        return {
          ...current,
          folders: [
            ...current.folders,
            { id: command.folderId, name: command.name, parentId: command.parentId ?? null },
          ],
        };
      if (command.action === 'folder-rename')
        return {
          ...current,
          folders: current.folders.map((folder) =>
            folder.id === command.folderId ? { ...folder, name: command.name } : folder,
          ),
        };
      if (command.action === 'folder-move')
        return {
          ...current,
          folders: current.folders.map((folder) =>
            folder.id === command.folderId ? { ...folder, parentId: command.parentId } : folder,
          ),
        };
      if (command.action === 'folder-delete') {
        const parentId = current.folders.find((folder) => folder.id === command.folderId)!.parentId;
        return {
          ...current,
          folders: current.folders
            .filter((folder) => folder.id !== command.folderId)
            .map((folder) =>
              folder.parentId === command.folderId ? { ...folder, parentId } : folder,
            ),
          sessions: current.sessions.map((session) =>
            session.folderId === command.folderId ? { ...session, folderId: parentId } : session,
          ),
        };
      }
      return {
        ...current,
        sessions: current.sessions.map((session) => {
          if (session.conversationId !== command.conversationId) return session;
          if (command.action === 'rename') return { ...session, title: command.name };
          if (command.action === 'move') return { ...session, folderId: command.folderId };
          return { ...session, archived: command.archived };
        }),
      };
    });
    if (command.action === 'folder-create') onQueryChange('');
    if (command.action === 'rename' && selectedId === command.conversationId)
      await open(command.conversationId);
    if (command.action === 'archive' && command.archived) onArchived(command.conversationId);
  }
  const needle = query.trim().toLocaleLowerCase();
  const matches = (title: string) =>
    sidechatDisplayTitle(title).toLocaleLowerCase().includes(needle);
  const sessions = workspace?.sessions.filter((session) => session.archived === showArchived) ?? [];
  const folders = workspace?.folders ?? [];
  const listEmpty =
    !sessions.some((session) => matches(session.title)) &&
    !folders.some((folder) => matches(folder.name));
  const noRuntime = Boolean(workspace && !workspace.sources.length);
  // 配置缺失由占位入口承接，实际请求失败继续显示错误提示。
  const runtimeMissingError = noRuntime && error?.kind === 'runtime';
  const visibleError = !loading && !runtimeMissingError ? error : undefined;
  const showPendingOrigins = Boolean(
    !loading && !visibleError && !noRuntime && workspace?.pendingOrigins,
  );
  const showEmptyStates = !loading && !creating && !moving && !visibleError && !showPendingOrigins;
  const emptyKind = needle ? 'search' : showArchived ? 'archived' : 'chats';
  const showRuntimePlaceholder = showEmptyStates && emptyKind === 'chats' && noRuntime;
  const showListEmptyState = showEmptyStates && listEmpty && !showRuntimePlaceholder;
  const emptyCopy = sidechatEmptyCopy(emptyKind);
  const foldersById = new Map(folders.map((folder) => [folder.id, folder]));
  const visibleFolders = new Set<string>();
  for (const folder of folders)
    if (matches(folder.name))
      for (const ancestor of folderAncestors(foldersById, folder.id))
        visibleFolders.add(ancestor.id);
  for (const session of sessions)
    if (matches(session.title))
      for (const ancestor of folderAncestors(foldersById, session.folderId))
        visibleFolders.add(ancestor.id);
  const canDrag = !creating && !edit && !moving && !moveUnconfirmed;
  const createDisabled = !workspace || !canDrag || Boolean(dragged);
  function finishDrag() {
    clearTimeout(dragHover.current?.timer);
    dragHover.current = undefined;
    setDragged(undefined);
    setDropTarget(undefined);
  }
  function canDrop(parentId: string | null) {
    if (!dragged || !canDrag) return false;
    if (dragged.kind === 'session') {
      const session = sessions.find((session) => session.conversationId === dragged.id);
      return Boolean(session && session.folderId !== parentId);
    }
    const source = foldersById.get(dragged.id);
    return Boolean(
      source &&
        source.parentId !== parentId &&
        !folderAncestors(foldersById, parentId).some((folder) => folder.id === dragged.id),
    );
  }
  function startDrag(event: DragEvent, item: DragItem) {
    event.stopPropagation();
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-hh-sidechat', `${item.kind}:${item.id}`);
    setDragged(item);
  }
  function dragOver(event: DragEvent, parentId: string | null) {
    if (!dragged) return;
    event.stopPropagation();
    if (!canDrop(parentId)) {
      event.dataTransfer.dropEffect = 'none';
      setDropTarget(undefined);
      clearTimeout(dragHover.current?.timer);
      dragHover.current = undefined;
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDropTarget(parentId);
    if (parentId && collapsed.has(parentId) && dragHover.current?.id !== parentId) {
      clearTimeout(dragHover.current?.timer);
      dragHover.current = {
        id: parentId,
        timer: setTimeout(
          () =>
            setCollapsed((previous) => {
              const next = new Set(previous);
              next.delete(parentId);
              return next;
            }),
          600,
        ),
      };
    }
  }
  function dragLeave(event: DragEvent) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    clearTimeout(dragHover.current?.timer);
    dragHover.current = undefined;
    setDropTarget(undefined);
  }
  async function drop(event: DragEvent, parentId: string | null) {
    event.preventDefault();
    event.stopPropagation();
    if (!canDrop(parentId)) return;
    const item = dragged!;
    finishDrag();
    setMoving(true);
    try {
      await manage(
        item.kind === 'session'
          ? { action: 'move', conversationId: item.id, folderId: parentId }
          : { action: 'folder-move', folderId: item.id, parentId },
      );
      if (mounted.current && parentId)
        setCollapsed((previous) => {
          const next = new Set(previous);
          next.delete(parentId);
          return next;
        });
    } catch {
      if (mounted.current) {
        setMoveUnconfirmed(true);
        setError({ kind: 'move', message: t('desktop.sidechats.moveUnconfirmed') });
      }
    } finally {
      if (mounted.current) setMoving(false);
    }
  }
  const rows = (items: SidechatSummary[]) =>
    items.map((session) => (
      <div className="sidechat-row" key={session.conversationId}>
        <button
          type="button"
          className="sidechat-open"
          draggable={canDrag}
          data-dragging={
            (dragged?.kind === 'session' && dragged.id === session.conversationId) || undefined
          }
          onDragStart={(event) => startDrag(event, { kind: 'session', id: session.conversationId })}
          onDragEnd={finishDrag}
          aria-current={selectedId === session.conversationId ? 'page' : undefined}
          data-ui-tooltip={sidechatDisplayTitle(session.title)}
          disabled={opening}
          onClick={() => void open(session.conversationId)}
        >
          <span>{sidechatDisplayTitle(session.title)}</span>
        </button>
        <button
          type="button"
          className="icon-button sidechat-row-actions"
          aria-label={t('desktop.sidechats.manageSession', {
            title: sidechatDisplayTitle(session.title),
          })}
          disabled={!canDrag}
          onClick={(event) => setEdit({ kind: 'session', session, anchor: event.currentTarget })}
        >
          <Icon name="more" />
        </button>
      </div>
    ));
  function folderRows(parentId: string | null, ancestorMatches = false): ReactNode[] {
    return folders
      .filter((folder) => folder.parentId === parentId)
      .flatMap((folder) => {
        const showAll = ancestorMatches || matches(folder.name);
        if (needle && !showAll && !visibleFolders.has(folder.id)) return [];
        const items = sessions.filter(
          (session) => session.folderId === folder.id && (showAll || matches(session.title)),
        );
        const children = folderRows(folder.id, showAll);
        const expanded = Boolean(needle) || !collapsed.has(folder.id);
        return [
          <section className="sidechat-folder" key={folder.id}>
            <div
              className="sidechat-row"
              data-drop-active={dropTarget === folder.id || undefined}
              onDragOver={(event) => dragOver(event, folder.id)}
              onDragLeave={dragLeave}
              onDrop={(event) => void drop(event, folder.id)}
            >
              <button
                type="button"
                className="sidechat-folder-toggle"
                draggable={canDrag}
                data-dragging={
                  (dragged?.kind === 'folder' && dragged.id === folder.id) || undefined
                }
                onDragStart={(event) => startDrag(event, { kind: 'folder', id: folder.id })}
                onDragEnd={finishDrag}
                aria-expanded={expanded}
                onClick={() =>
                  setCollapsed((previous) => {
                    const next = new Set(previous);
                    if (next.has(folder.id)) next.delete(folder.id);
                    else next.add(folder.id);
                    return next;
                  })
                }
              >
                <Icon name="chevron" />
                <Icon name="folder" />
                <span>{folder.name}</span>
              </button>
              <button
                type="button"
                className="icon-button sidechat-row-actions"
                aria-label={t('desktop.sidechats.manageFolder', { name: folder.name })}
                disabled={!canDrag}
                onClick={(event) =>
                  setEdit({ kind: 'folder', folder, anchor: event.currentTarget })
                }
              >
                <Icon name="more" />
              </button>
            </div>
            {expanded && (
              <div className="sidechat-folder-items">
                {rows(items)}
                {children}
                {showEmptyStates && !items.length && !children.length && (
                  <p className="sidechat-empty">{t('desktop.sidechats.emptyFolder')}</p>
                )}
              </div>
            )}
          </section>,
        ];
      });
  }
  return (
    <>
      <UiSearchField
        className="session-search"
        ariaLabel={t('desktop.sidechats.search')}
        placeholder={t('desktop.sidechats.search')}
        value={query}
        onChange={onQueryChange}
      />
      {children}
      <section className="sidechat-list" aria-label={t('settings.App.sideChats')}>
        <div
          className="sidechat-section-heading"
          data-drop-active={dropTarget === null || undefined}
          onDragOver={(event) => dragOver(event, null)}
          onDragLeave={dragLeave}
          onDrop={(event) => void drop(event, null)}
        >
          <h2 className="session-section-title">{t('settings.App.sideChats')}</h2>
          {dragged && (
            <span className="sidechat-drop-hint">{t('desktop.sidechats.dropAtRoot')}</span>
          )}
          <SidechatCreateMenu
            disabled={createDisabled}
            chatDisabled={noRuntime}
            onCreateChat={(anchor) => void createChat(anchor)}
            onCreateFolder={(anchor) =>
              setEdit({ kind: 'folder-create', id: crypto.randomUUID(), anchor })
            }
          />
        </div>
        {(creating || moving) && (
          <p role="status">
            <LoadingLabel>{t('desktop.sidechats.saving')}</LoadingLabel>
          </p>
        )}
        {visibleError && (
          <FeedbackToast
            tone="danger"
            timeout={0}
            action={{
              children: t('first.retry'),
              onPress: () => void refresh(),
            }}
          >
            {visibleError.message}
          </FeedbackToast>
        )}
        {showPendingOrigins && (
          <FeedbackToast
            timeout={0}
            action={{
              children: t('first.retry'),
              onPress: () => void refresh(),
            }}
          >
            {t('desktop.sidechats.pendingOrigins')}
          </FeedbackToast>
        )}
        {loading && (
          <p role="status">
            <LoadingLabel>{t('settings.App.loadingSessions')}</LoadingLabel>
          </p>
        )}
        {workspace && (
          <>
            {rows(sessions.filter((session) => !session.folderId && matches(session.title)))}
            {folderRows(null)}
            {showListEmptyState && (
              <UiEmptyState
                className={
                  emptyKind === 'chats'
                    ? 'sidechat-list-empty sidechat-list-welcome'
                    : 'sidechat-list-empty'
                }
                size="sm"
                media={<Icon name={emptyKind === 'search' ? 'search' : 'sidechats'} />}
                title={
                  emptyKind === 'chats' ? t('desktop.sidechats.welcomeTitle') : emptyCopy.title
                }
                description={
                  emptyKind === 'chats'
                    ? t('desktop.sidechats.welcomeDescription')
                    : emptyCopy.description
                }
              >
                {emptyKind === 'chats' && (
                  <button
                    type="button"
                    className="button button--sm button--secondary ui-empty-action"
                    disabled={createDisabled}
                    onClick={(event) => void createChat(event.currentTarget)}
                  >
                    {t('settings.App.newSideChat')}
                  </button>
                )}
              </UiEmptyState>
            )}
            {showRuntimePlaceholder && (
              <SidechatRuntimePlaceholder onConfigure={onConfigureRuntime} />
            )}
            {(showArchived || workspace.sessions.some((session) => session.archived)) && (
              <button
                className="sidechat-archive-toggle"
                onClick={() => setShowArchived(!showArchived)}
              >
                {t(
                  showArchived ? 'desktop.sidechats.showActive' : 'desktop.sidechats.showArchived',
                )}
              </button>
            )}
          </>
        )}
      </section>
      {edit && workspace && (
        <SidechatEditor
          key={
            edit.kind +
            ('id' in edit
              ? edit.id
              : edit.kind === 'folder'
                ? edit.folder.id
                : edit.session.conversationId)
          }
          edit={edit}
          workspace={workspace}
          client={client}
          manage={manage}
          onClose={() => {
            setEdit(undefined);
            void refresh();
          }}
          onCreated={created}
        />
      )}
    </>
  );
}

function SidechatEditor({
  edit,
  workspace,
  client,
  manage,
  onClose,
  onCreated,
}: {
  edit: Edit;
  workspace: SidechatWorkspace;
  client: Client;
  manage(command: SidechatCommand): Promise<void>;
  onClose(): void;
  onCreated(chat: ChatSnapshot): void;
}) {
  const [name, setName] = useState(
    edit.kind === 'folder' ? edit.folder.name : edit.kind === 'session' ? edit.session.title : '',
  );
  const sources = [...workspace.sources].sort(
    (left, right) => Number(right.kind === 'codex') - Number(left.kind === 'codex'),
  );
  const [profileId, setProfileId] = useState(sources[0]?.profileId ?? '');
  const [folderId, setFolderId] = useState(
    edit.kind === 'session'
      ? (edit.session.folderId ?? '')
      : edit.kind === 'folder'
        ? (edit.folder.parentId ?? '')
        : '',
  );
  const foldersById = new Map(workspace.folders.map((folder) => [folder.id, folder]));
  const folderOptions = workspace.folders.flatMap((folder) => {
    const ancestors = folderAncestors(foldersById, folder.id);
    if (edit.kind === 'folder' && ancestors.some((ancestor) => ancestor.id === edit.folder.id))
      return [];
    return [
      {
        value: JSON.stringify(folder.id),
        label: ancestors
          .reverse()
          .map((ancestor) => ancestor.name)
          .join(' / '),
      },
    ];
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(
    edit.kind === 'create' && edit.unconfirmed ? t('desktop.sidechats.saveUnconfirmed') : '',
  );
  const mounted = useRef(true);
  const submitting = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const title = t(
    edit.kind === 'create'
      ? 'desktop.sidechats.newChat'
      : edit.kind === 'folder-create'
        ? 'desktop.sidechats.newFolder'
        : edit.kind === 'folder'
          ? 'desktop.sidechats.editFolder'
          : 'desktop.sidechats.editChat',
  );
  async function run(action: () => Promise<void>) {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError('');
    try {
      await action();
      if (mounted.current) onClose();
    } catch {
      if (mounted.current) setError(t('desktop.sidechats.saveUnconfirmed'));
    } finally {
      submitting.current = false;
      if (mounted.current) setPending(false);
    }
  }
  function save() {
    return run(async () => {
      if (edit.kind === 'create') {
        onCreated(await client.createHistoryDraft(profileId, edit.id));
      } else if (edit.kind === 'folder-create') {
        await manage({
          action: 'folder-create',
          folderId: edit.id,
          name,
          parentId: folderId || null,
        });
      } else if (edit.kind === 'folder') {
        if (name.trim() !== edit.folder.name)
          await manage({ action: 'folder-rename', folderId: edit.folder.id, name });
        if ((folderId || null) !== edit.folder.parentId)
          await manage({
            action: 'folder-move',
            folderId: edit.folder.id,
            parentId: folderId || null,
          });
      } else {
        if (name.trim() && name.trim() !== edit.session.title)
          await manage({ action: 'rename', conversationId: edit.session.conversationId, name });
        if ((folderId || null) !== edit.session.folderId)
          await manage({
            action: 'move',
            conversationId: edit.session.conversationId,
            folderId: folderId || null,
          });
      }
    });
  }
  const locked = pending || Boolean(error);
  const needsName = edit.kind !== 'session' || Boolean(edit.session.title);
  const submitDisabled =
    Boolean(error) || (edit.kind === 'create' ? !profileId : needsName && !name.trim());
  return (
    <SettingsFormDialog
      className="sidechat-editor"
      title={title}
      returnFocusTo={edit.anchor}
      onClose={onClose}
      onSubmit={save}
      busy={pending}
      submitDisabled={submitDisabled}
      submitLabel={
        pending ? (
          <LoadingLabel>{t('desktop.sidechats.saving')}</LoadingLabel>
        ) : (
          t(
            edit.kind === 'create' || edit.kind === 'folder-create'
              ? 'desktop.sidechats.create'
              : 'desktop.sidechats.save',
          )
        )
      }
      leadingAction={
        edit.kind === 'folder' ? (
          <button
            type="button"
            className="pill danger sidechat-editor-remove"
            disabled={locked}
            onClick={() =>
              void run(() => manage({ action: 'folder-delete', folderId: edit.folder.id }))
            }
          >
            {t('desktop.sidechats.removeFolder')}
          </button>
        ) : edit.kind === 'session' ? (
          <button
            type="button"
            className="pill"
            disabled={locked}
            onClick={() =>
              void run(() =>
                manage({
                  action: 'archive',
                  conversationId: edit.session.conversationId,
                  archived: !edit.session.archived,
                }),
              )
            }
          >
            {t(edit.session.archived ? 'desktop.sidechats.restore' : 'desktop.sidechats.archive')}
          </button>
        ) : null
      }
    >
      {edit.kind === 'create' ? (
        <UiSelect
          label={t('desktop.sidechats.runtime')}
          value={profileId}
          onChange={setProfileId}
          disabled={locked}
          options={sources.map((source) => ({
            value: source.profileId,
            label:
              (Object.hasOwn(harnessLabels, source.kind)
                ? harnessLabels[source.kind as keyof typeof harnessLabels]
                : source.kind) +
              (workspace.sources.filter((item) => item.kind === source.kind).length > 1
                ? ' · ' + source.profileId
                : ''),
          }))}
        />
      ) : (
        <label className="settings-form-field">
          {t(
            edit.kind === 'session' ? 'desktop.sidechats.chatName' : 'desktop.sidechats.folderName',
          )}
          <Input
            variant="secondary"
            required={needsName}
            {...(edit.kind === 'session'
              ? { placeholder: t('desktop.chatTimeline.untitledSideChat') }
              : {})}
            maxLength={120}
            value={name}
            disabled={locked}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
      )}
      {edit.kind !== 'create' && (
        <UiSelect
          label={t(
            edit.kind === 'session' ? 'desktop.sidechats.folder' : 'desktop.sidechats.parentFolder',
          )}
          value={JSON.stringify(folderId)}
          onChange={(value) => setFolderId(JSON.parse(value))}
          disabled={locked}
          options={[
            { value: JSON.stringify(''), label: t('desktop.sidechats.topLevel') },
            ...folderOptions,
          ]}
        />
      )}
      {edit.kind === 'folder' && (
        <p className="connection-hint">{t('desktop.sidechats.removeFolderHint')}</p>
      )}
      {error && <FeedbackToast tone="danger">{error}</FeedbackToast>}
    </SettingsFormDialog>
  );
}
