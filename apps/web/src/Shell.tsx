import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ApprovalCard,
  ConnectionStatusBanner,
  ConversationRow,
  GoalTaskRow,
  HaiAvatar,
  Icon,
  MessageBubble,
  NotificationRow,
  RunStepsTimeline,
  useCopy,
  type ConnectionState,
} from './ui/index';
import type { Preferences, Session } from './main';
import {
  runtime,
  runDetails,
  extractMedia,
  type Agent,
  type Conversation,
  type Permission,
  type Runtime,
} from './runtime';
import { DeviceField, StatusPill } from './Connection';
import { deviceProfile, syncProfile } from './device-info';
import { AttachmentView, InlineImage } from './AttachmentView';
import { demo } from './demo';

export function Brand({ welcomeSize }: { welcomeSize?: number }) {
  return (
    <div className="brand">
      <HaiAvatar size={welcomeSize ?? 30} unclipped={!!welcomeSize} />
      hi harness
    </div>
  );
}
type Props = Preferences & { session: Session | 'demo'; leave: (id?: string | null) => void };
type Page = 'chat' | 'work' | 'feed' | 'settings';

// Serialize projection reads. Invalidations arriving during a read request one more pass.
function useRead<T>(load: () => Promise<T>, version = 0) {
  const [data, setData] = useState<T>(),
    [error, setError] = useState('');
  const refresh = useRef(() => {});
  useEffect(() => {
    let disposed = false,
      reading = false,
      dirty = false;
    async function run() {
      if (reading) {
        dirty = true;
        return;
      }
      reading = true;
      do {
        dirty = false;
        try {
          const result = await load();
          if (!disposed) {
            setData(result);
            setError('');
          }
        } catch (e) {
          if (!disposed) setError((e as Error).message);
        }
      } while (dirty && !disposed);
      reading = false;
    }
    refresh.current = run;
    return () => {
      disposed = true;
      refresh.current = () => {};
    };
  }, []);
  useEffect(() => {
    refresh.current();
  }, [version]);
  return { data, error, retry: () => refresh.current() };
}
function Feedback({
  error,
  retry,
  loading,
}: {
  error: string;
  retry: () => void;
  loading?: boolean;
}) {
  const t = useCopy();
  if (error)
    return (
      <div role="alert">
        {error} <button onClick={retry}>{t('重试', 'Retry')}</button>
      </div>
    );
  return loading ? <p role="status">{t('正在加载…', 'Loading…')}</p> : null;
}
export function Shell(props: Props) {
  const { session, leave } = props,
    t = useCopy();
  const [selected, select] = useState('');
  const agents = useRead(async () =>
    session === 'demo'
      ? [{ agentId: 'demo', name: 'Hai' }]
      : (await session.connection.gateway.agents()).items,
  );
  const id = selected || agents.data?.[0]?.agentId;
  if (!id)
    return (
      <main className="pair">
        <Brand />
        <Feedback {...agents} loading={!agents.data} />
        {agents.data && <p>{t('主机还没有 Agent', 'No agents on this host')}</p>}
        <button onClick={() => leave()}>{t('断开连接', 'Disconnect')}</button>
      </main>
    );
  return <Workspace key={id} {...props} id={id} agents={agents.data!} select={select} />;
}

function Workspace(
  props: Props & { id: string; agents: readonly Agent[]; select: (id: string) => void },
) {
  const { session, id, agents, select, leave } = props,
    t = useCopy();
  const api = useMemo(
    () => (session === 'demo' ? demo(t) : runtime(session.connection, id)),
    [session, id],
  );
  const [state, setState] = useState<ConnectionState>('connecting'),
    [page, setPage] = useState<Page>('chat'),
    [active, setActive] = useState(''),
    [drawer, setDrawer] = useState(false);
  const [version, setVersion] = useState(0);
  const [catalogVersion, refreshCatalog] = useState(0);
  useEffect(() => {
    if (session === 'demo') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sync = session.connection.forAgent(id).connect({
      onEvent: (event) => {
        if (event.type === 'pong') return;
        if (
          event.type === 'error' &&
          ['unauthenticated', 'device_revoked', 'unauthorized'].includes(event.code)
        ) {
          setState('unauthorized');
          return;
        }
        if (event.type === 'invalidate' && !event.conversationIds) refreshCatalog((n) => n + 1);
        if (!timer)
          timer = setTimeout(() => {
            timer = undefined;
            setVersion((n) => n + 1);
          }, 350);
      },
      onState: (state) =>
        setState((last) =>
          state === 'disconnected' ? (last === 'unauthorized' ? last : 'offline') : state,
        ),
    });
    return () => {
      clearTimeout(timer);
      sync.close();
    };
  }, [session, id]);
  const list = useRead(api.conversations, catalogVersion);
  const chatId = active || list.data?.[0]?.conversationId;
  const current = list.data?.find((c) => c.conversationId === chatId);
  const pages = [
    ['chat', 'chat', t('对话', 'Chat')],
    ['work', 'work', t('目标与待办', 'Work')],
    ['feed', 'bell', t('通知与动态', 'Activity')],
    ['settings', 'settings', t('设置', 'Settings')],
  ] as const;
  function go(p: Page) {
    setPage(p);
    setDrawer(false);
  }
  function navigationButton([key, icon, label]: (typeof pages)[number]) {
    return (
      <button key={key} aria-current={page === key ? 'page' : undefined} onClick={() => go(key)}>
        <Icon name={icon} size={18} />
        {label}
      </button>
    );
  }
  function open(cid: string) {
    setActive(cid);
    go('chat');
  }
  const disconnect = () => leave();
  return (
    <div
      className={'shell' + (drawer ? ' expanded' : '')}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setDrawer(false);
      }}
    >
      {drawer && (
        <button
          className="scrim"
          aria-label={t('收起', 'Close')}
          onClick={() => setDrawer(false)}
        />
      )}
      <aside>
        <Brand />
        <nav>{pages.slice(0, -1).map(navigationButton)}</nav>
        <section className="catalog">
          <div className="row">
            <h3>{t('会话', 'Conversations')}</h3>
            <button aria-label={t('刷新', 'Refresh')} onClick={list.retry}>
              <Icon name="refresh" size={16} />
            </button>
          </div>
          <Feedback {...list} loading={!list.data} />
          {list.data?.map((c) => {
            const kind =
              c.purpose === 'goal' ? 'goal' : c.purpose === 'history' ? 'sidechat' : 'main';
            return (
              <ConversationRow
                key={c.conversationId}
                title={c.title || c.conversationId}
                kind={kind}
                preview={
                  kind === 'main'
                    ? t('主聊', 'Main')
                    : kind === 'goal'
                      ? t('目标对话', 'Goal')
                      : t('旁聊', 'Sidechat')
                }
                active={page === 'chat' && c.conversationId === chatId}
                onPress={() => open(c.conversationId)}
              />
            );
          })}
        </section>
        <footer>
          <select value={id} aria-label="Agent" onChange={(e) => select(e.target.value)}>
            {agents.map((a) => (
              <option key={a.agentId} value={a.agentId}>
                {a.name}
              </option>
            ))}
          </select>
          {navigationButton(pages[3])}
          <button className="exit" onClick={disconnect}>
            <Icon name="server" size={18} />
            {session === 'demo' ? t('退出演示', 'Exit demo') : t('切换主机', 'Switch host')}
          </button>
        </footer>
      </aside>
      <main className="workspace">
        <header>
          <button className="mobile" aria-label={t('菜单', 'Menu')} onClick={() => setDrawer(true)}>
            <Icon name="menu" />
          </button>
          <strong>
            {(page === 'chat' && current?.title) || pages.find((p) => p[0] === page)?.[2]}
          </strong>
          <small className="signal">
            {session === 'demo' ? (
              t('离线演示', 'Demo Mode')
            ) : (
              <>
                <b>{session.host.hostName}</b>
                <StatusPill
                  host={session.host}
                  sync={state}
                  route={session.connection.transportKind}
                />
              </>
            )}
          </small>
        </header>
        {session !== 'demo' && state !== 'connected' && (
          <ConnectionStatusBanner
            state={state}
            transport={
              session.connection.transportKind === 'direct-e2ee' ? 'Direct E2EE' : 'Hub E2EE'
            }
          />
        )}
        {page === 'chat' ? (
          chatId ? (
            <Chat key={chatId} api={api} id={chatId} version={version} />
          ) : (
            <section className="content">
              <Feedback {...list} loading={!list.data} />
              {list.data && t('暂无会话', 'No conversations')}
            </section>
          )
        ) : (
          <section className="scroll">
            <div className="content">
              {page === 'work' ? (
                <Work api={api} version={version} list={list.data ?? []} open={open} />
              ) : page === 'feed' ? (
                <Feed api={api} version={version} open={open} />
              ) : (
                <Settings {...props} />
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
function Settings({ mode, toggleTheme, toggleLanguage, session, leave }: Props) {
  const t = useCopy();
  const [name, setName] = useState(() => deviceProfile().deviceName);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  async function save() {
    if (session === 'demo') return;
    setSaving(true);
    setMessage('');
    try {
      setName(await syncProfile(session.connection, name));
      setMessage(t('已同步', 'Synced'));
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <h2>{t('偏好设置', 'Preferences')}</h2>
      <div className="setting">
        {t('外观', 'Appearance')}
        <button onClick={toggleTheme}>
          <Icon name={mode === 'light' ? 'moon' : 'sun'} />
          {mode === 'light' ? t('切换深色', 'Dark mode') : t('切换浅色', 'Light mode')}
        </button>
      </div>
      <div className="setting">
        {t('语言', 'Language')}
        <button onClick={toggleLanguage}>{t('English', '简体中文')}</button>
      </div>
      <h2>{session === 'demo' ? t('离线演示', 'Demo Mode') : session.host.hostName}</h2>
      {session !== 'demo' && (
        <>
          <fieldset disabled={saving} className="profile">
            <DeviceField name={name} setName={setName} />
            <button className="primary" disabled={!name.trim()} onClick={save}>
              {t('保存并同步到电脑', 'Save & Sync')}
            </button>
            <span role="status">{message}</span>
          </fieldset>
          <dl>
            <dt>hostId</dt>
            <dd>{session.host.hostId}</dd>
            <dt>deviceId</dt>
            <dd>{session.host.identity.id}</dd>
            <dt>
              {session.connection.transportKind === 'direct-e2ee' ? 'Direct E2EE' : 'Hub E2EE'}
            </dt>
            <dd>{session.connection.activeUrl}</dd>
          </dl>
        </>
      )}
      <div className="actions">
        <button onClick={() => leave()}>{t('断开连接', 'Disconnect')}</button>
        {session !== 'demo' && (
          <>
            <button
              className="danger"
              onClick={() => {
                if (confirm(t('删除此主机在本机的密钥？', 'Remove this host and local key?')))
                  leave(session.host.profileId);
              }}
            >
              {t('取消配对', 'Unpair')}
            </button>
            <button
              className="danger"
              onClick={() => {
                if (
                  confirm(
                    t('删除所有已保存主机与本机密钥？', 'Delete all saved hosts and local keys?'),
                  )
                )
                  leave(null);
              }}
            >
              {t('退出登录', 'Sign out')}
            </button>
          </>
        )}
      </div>
    </>
  );
}
type DataProps = { api: Runtime; version: number };
function Work({
  api,
  version,
  list,
  open,
}: DataProps & { list: Conversation[]; open: (id: string) => void }) {
  const t = useCopy(),
    result = useRead(api.work, version);
  const labels = [t('目标', 'Goals'), t('待办', 'Tasks'), t('待确认', 'Pending confirmations')];
  return (
    <>
      <Feedback {...result} loading={!result.data} />
      {result.data?.map((items, i) => (
        <section key={i}>
          <h2>
            {labels[i]} · {items.length}
          </h2>
          {items.map((item, j) => {
            const c = item.goalId && list.find((c) => c.goalId === item.goalId);
            return (
              <GoalTaskRow
                key={item.taskId ?? item.goalId ?? j}
                title={item.title}
                pending={i === 2}
                owner={item.worker ?? item.state}
                status={
                  ['done', 'completed', 'succeeded', 'achieved'].includes(item.state)
                    ? 'done'
                    : ['active', 'running', 'in_progress'].includes(item.state)
                      ? 'running'
                      : item.state === 'failed'
                        ? 'failed'
                        : 'todo'
                }
                onPress={c ? () => open(c.conversationId) : undefined}
              />
            );
          })}
        </section>
      ))}
    </>
  );
}
function Feed({ api, version, open }: DataProps & { open: (id: string) => void }) {
  const t = useCopy(),
    result = useRead(api.feed, version);
  return (
    <>
      <Feedback {...result} loading={!result.data} />
      {result.data?.length === 0 && <p>{t('暂无动态', 'No activity yet')}</p>}
      {result.data?.map((n, i) => (
        <NotificationRow
          key={i}
          title={n.title}
          body={n.summary}
          time={new Date(n.createdAt).toLocaleDateString()}
          icon={n.seen ? 'calendar' : 'bell'}
          unread={!n.seen}
          action={n.conversationId ? t('查看', 'Open') : undefined}
          onPress={() => {
            if (n.conversationId) open(n.conversationId);
          }}
        />
      ))}
    </>
  );
}

function Chat({ id, api, version }: DataProps & { id: string }) {
  const t = useCopy(),
    result = useRead(() => api.snapshot(id), version);
  const [text, setText] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [files, setFiles] = useState<{ id: string; name: string }[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const pending = useRef<{ text: string; key: string } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const chat = result.data;
  useEffect(() => {
    const viewport = scroll.current;
    if (!viewport) return;
    viewport.scrollTop = viewport.scrollHeight;
    if (!viewport.firstElementChild || typeof ResizeObserver === 'undefined') return;
    // Keep the last message visible as images load, unless the reader scrolled up.
    let height = viewport.scrollHeight;
    const observer = new ResizeObserver(() => {
      const atEnd = height - viewport.clientHeight - viewport.scrollTop <= 1;
      height = viewport.scrollHeight;
      if (atEnd) viewport.scrollTop = height;
    });
    observer.observe(viewport.firstElementChild);
    return () => observer.disconnect();
  }, [chat?.messages.length, chat?.status]);
  if (!chat) return <Feedback {...result} loading />;
  const { steps, approvals } = runDetails(chat);
  const running = ['queued', 'starting', 'running', 'awaiting_approval'].includes(chat.status);
  async function act(command: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await command();
      result.retry();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function send() {
    if ((!text.trim() && !files.length) || busy || running || chat?.canSend === false) return;
    if (pending.current?.text !== text) pending.current = { text, key: crypto.randomUUID() };
    const key = pending.current.key;
    void act(async () => {
      await api.send(
        id,
        text,
        key,
        files.map((f) => f.id),
      );
      setFiles([]);
      pending.current = null;
      setText('');
    });
  }
  return (
    <>
      <div ref={scroll} className="scroll">
        <div className="content messages">
          <Feedback {...result} />
          {!chat.messages.length && <p>{t('开始对话', 'Start a conversation')}</p>}
          {chat.messages.map((m) => {
            const media = extractMedia(m);
            const read = api.attachments?.read;
            return (
              <MessageBubble
                key={m.id}
                role={m.role}
                text={media.text}
                inlineImages={
                  read && m.role === 'assistant'
                    ? {
                        conversationId: chat.conversationId,
                        messageId: m.id,
                        render: (path, name) => (
                          <InlineImage key={path} item={{ path, name, image: true }} read={read} />
                        ),
                      }
                    : undefined
                }
                attachments={
                  read &&
                  media.items.map((item) => (
                    <AttachmentView key={item.path} item={item} read={read} />
                  ))
                }
                timestamp={
                  m.createdAt
                    ? new Date(m.createdAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : undefined
                }
              />
            );
          })}
          {!!steps.length && <RunStepsTimeline steps={steps} />}
          {approvals.map((a) => (
            <fieldset key={a.id} disabled={busy} inert={busy}>
              <ApprovalCard
                request={{
                  type: 'tool_call',
                  tool: a.kind,
                  parameters: JSON.stringify(a.details, null, 2),
                }}
                onDecision={(decision) => act(() => api.approve(id, a.id, decision))}
              />
            </fieldset>
          ))}
          {running && (
            <small>
              {chat.status === 'awaiting_approval'
                ? t('等待批准', 'Waiting for approval')
                : t('正在执行…', 'Running…')}
            </small>
          )}
        </div>
      </div>
      <div className="content compose">
        {error && <p role="alert">{error}</p>}
        {files.map((file) => (
          <button
            key={file.id}
            disabled={busy}
            onClick={() => {
              pending.current = null;
              setFiles(files.filter((f) => f !== file));
            }}
          >
            {file.name} <Icon name="close" size={16} />
          </button>
        ))}
        <div className="editor">
          <textarea
            value={text}
            disabled={busy}
            placeholder={t('输入消息…', 'Message…')}
            aria-label={t('消息', 'Message')}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          {api.attachments && (
            <>
              <input
                hidden
                type="file"
                ref={picker}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file)
                    void act(async () => {
                      const uploaded = await api.attachments!.upload(file);
                      pending.current = null;
                      setFiles((prev) => [...prev, uploaded]);
                    });
                }}
              />
              <button
                className="add"
                disabled={busy || running}
                aria-label={t('添加附件', 'Add attachment')}
                onClick={() => picker.current?.click()}
              >
                <Icon name="plus" />
              </button>
            </>
          )}
          <div className={chat.permission === 'full' ? 'permission danger' : 'permission'}>
            <Icon
              name={
                chat.permission === 'full'
                  ? 'shield-alert'
                  : chat.permission === 'auto'
                    ? 'shield-check'
                    : 'shield'
              }
              size={14}
            />
            <select
              aria-label={t('权限', 'Permissions')}
              value={chat.permission ?? 'ask'}
              disabled={busy || running || !chat.profileId}
              onChange={(e) => {
                const permission = e.target.value as Permission;
                void act(() => api.permission(id, chat.profileId, permission));
              }}
            >
              <option value="ask">{t('每次询问', 'Always ask')}</option>
              <option value="auto">{t('自动', 'Auto')}</option>
              <option value="full">{t('完全访问', 'Full access')}</option>
            </select>
          </div>
          {running ? (
            <button
              className="primary send"
              aria-label={t('停止', 'Stop')}
              title={t('停止', 'Stop')}
              disabled={busy}
              onClick={() => act(() => api.interrupt(id))}
            >
              <Icon name="stop" size={17} />
            </button>
          ) : (
            <button
              className="primary send"
              aria-label={t('发送', 'Send')}
              title={t('发送', 'Send')}
              disabled={busy || (!text.trim() && !files.length) || chat.canSend === false}
              onClick={send}
            >
              <Icon name="send" size={17} />
            </button>
          )}
        </div>
      </div>
    </>
  );
}
