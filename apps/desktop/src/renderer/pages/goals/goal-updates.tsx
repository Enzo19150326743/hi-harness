import { FeedbackToast } from '../../ui/result-toast.js';
import { OverlayPresence } from '../../ui/overlay-presence.js';
import { desktopLanguage, t } from '../../i18n/locale.js';
import { LoadingLabel } from '../../ui/loading.js';
import { useEffect, useId, useRef, useState } from 'react';
import { dataScopeKey, type DataScope, type GoalUpdate } from '@hh/contracts';
import { client } from '../../host/chat-client.js';
import { Button } from '@heroui/react/button';
import { Icon, Drawer } from '../../ui/components.js';
import { UiEmptyState } from '../../ui/ui-empty-state.js';
import { MessageMarkdown, MessagePreview } from '../chat/messages/message-markdown.js';
import { EvidenceLinks } from '../chat/followup-links.js';
import { TopicIcon } from '../../ui/topic-icon.js';
import './goal-updates-grid.css';

function readUpdateIds(key: string): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(value)) return new Set(value.filter((id) => typeof id === 'string'));
  } catch {
    // A disabled or damaged local store must not block the feed.
  }
  return new Set();
}

/** 按 updateId 去重，按发布时间倒序；updateId 不再携带时间顺序。 */
function mergeUpdates(old: readonly GoalUpdate[], next: readonly GoalUpdate[]) {
  return [...new Map([...old, ...next].map((item) => [item.updateId, item])).values()].sort(
    (a, b) => b.publishedAt.localeCompare(a.publishedAt) || b.updateId.localeCompare(a.updateId),
  );
}

export function useGoalUpdates(scope: DataScope, isOpen: boolean) {
  const key = 'hh:goal-updates-read:v1:' + dataScopeKey(scope);
  const [readIds, setReadIds] = useState(() => readUpdateIds(key));
  const [items, setItems] = useState<GoalUpdate[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  const morePending = useRef(false);
  const loadedOlder = useRef(false);
  useEffect(() => {
    const syncReadIds = (event: StorageEvent) => {
      if (event.key === key) setReadIds(readUpdateIds(key));
    };
    setReadIds(readUpdateIds(key));
    window.addEventListener('storage', syncReadIds);
    return () => window.removeEventListener('storage', syncReadIds);
  }, [key]);
  useEffect(() => {
    mounted.current = true;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    // 切换过滤时重新从第一页读取，避免混入另一种过滤的分页。
    loadedOlder.current = false;
    setItems([]);
    setCursor(undefined);
    setLoading(true);
    async function refresh() {
      try {
        const page = await client.goalUpdates();
        if (!stopped) {
          setItems((old) => mergeUpdates(old, page.items));
          if (!loadedOlder.current) setCursor(page.nextCursor);
          setError('');
        }
      } catch {
        if (!stopped) setError(t('desktop.goal.reconnecting'));
      } finally {
        if (!stopped) {
          setLoading(false);
          timer = setTimeout(() => void refresh(), 4000);
        }
      }
    }
    void refresh();
    return () => {
      mounted.current = false;
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  async function more() {
    if (morePending.current || !cursor) return;
    morePending.current = true;
    loadedOlder.current = true;
    setLoadingMore(true);
    try {
      const page = await client.goalUpdates(cursor);
      if (mounted.current) {
        setItems((old) => mergeUpdates(old, page.items));
        setCursor(page.nextCursor);
        setError('');
      }
    } catch {
      if (mounted.current) setError(t('desktop.goal.olderUpdatesFailed'));
    } finally {
      morePending.current = false;
      if (mounted.current) setLoadingMore(false);
    }
  }
  const hasUnread = items.some((item) => !readIds.has(item.updateId));
  useEffect(() => {
    if (!isOpen || !hasUnread) return;
    const next = new Set([
      ...readUpdateIds(key),
      ...readIds,
      ...items.map((item) => item.updateId),
    ]);
    setReadIds(next);
    try {
      localStorage.setItem(key, JSON.stringify([...next]));
    } catch {
      // Reading still clears the badge in this window when storage is unavailable.
    }
  }, [isOpen, hasUnread, items, key, readIds]);
  return {
    items,
    cursor,
    loading,
    loadingMore,
    error,
    more,
    hasUnread: !isOpen && hasUnread,
  };
}

export function GoalUpdatesPanel({
  feed,
  onGoal,
  onOpenMessage,
  onIdeas,
}: {
  feed: ReturnType<typeof useGoalUpdates>;
  onOpenMessage(source: import('@hh/contracts').ChatEvidenceSource): void;
  onGoal(id: string): boolean;
  onIdeas(): void;
}) {
  const { items, cursor, loading, loadingMore, error, more } = feed;
  const [selected, setSelected] = useState<GoalUpdate>();
  const [goalError, setGoalError] = useState(false);
  const updateTimeId = useId();

  function openUpdate(item: GoalUpdate) {
    setGoalError(false);
    setSelected(item);
  }
  function openGoal(id: string) {
    if (onGoal(id)) {
      setSelected(undefined);
      setGoalError(false);
    } else setGoalError(true);
  }
  if (!loading && !items.length && !cursor && !error) {
    return (
      <UiEmptyState title={t('desktop.goal.updatesEmpty')} media={<Icon name="progress-feed" />}>
        <Button type="button" variant="secondary" className="ui-empty-action" onPress={onIdeas}>
          {t('desktop.goal.startWithIdeas')}
        </Button>
      </UiEmptyState>
    );
  }
  return (
    <div className="updates-feed items-progress">
      {error && <FeedbackToast tone="danger">{error}</FeedbackToast>}
      {loading && (
        <p role="status">
          <LoadingLabel>{t('desktop.goal.updatesLoading')}</LoadingLabel>
        </p>
      )}
      {goalError && !selected && (
        <FeedbackToast tone="danger">{t('desktop.goal.openFailed')}</FeedbackToast>
      )}
      {items.length > 0 && (
        <div className="card-tab-grid update-list">
          {items.map((item) => (
            <article className="tab-card update-card" key={item.updateId}>
              <button
                type="button"
                className="tab-card-hit update-card-open"
                aria-haspopup="dialog"
                aria-label={t('desktop.goal.viewNamed', { title: item.title })}
                aria-describedby={`${updateTimeId}-${item.updateId}`}
                onClick={() => openUpdate(item)}
              >
                <span className="tab-card-body update-card-body">
                  <TopicIcon kind="progress" />
                  <span className="update-card-copy">
                    <span className="update-card-heading">
                      <strong>{item.title}</strong>
                      <time id={`${updateTimeId}-${item.updateId}`} dateTime={item.publishedAt}>
                        {formatUpdateTime(item.publishedAt)}
                      </time>
                    </span>
                    <span className="update-card-preview">
                      <MessagePreview text={item.content} />
                    </span>
                  </span>
                </span>
              </button>
              <div className="update-card-actions">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="pill update-goal"
                  aria-haspopup="dialog"
                  data-ui-tooltip={item.goalTitle}
                  onPress={() => openGoal(item.goalId)}
                >
                  <span>{item.goalTitle}</span>
                </Button>
                {item.card && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="pill update-card-metrics"
                    aria-haspopup="dialog"
                    onPress={() => openUpdate(item)}
                  >
                    <small>{item.card.title}</small>
                    {item.card.metrics.map((metric, index) => (
                      <span className="update-card-metric" key={index}>
                        <span>{metric.label}</span>
                        <strong>{metric.value}</strong>
                      </span>
                    ))}
                  </Button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
      {cursor && (
        <button className="pill" disabled={loadingMore} onClick={() => void more()}>
          {loadingMore ? (
            <LoadingLabel>{t('desktop.action.loading')}</LoadingLabel>
          ) : (
            t('desktop.goal.olderUpdates')
          )}
        </button>
      )}
      <OverlayPresence>
        {selected && (
          <Drawer
            title={selected.title}
            className="prd-dialog update-detail-dialog"
            onClose={() => {
              setSelected(undefined);
              setGoalError(false);
            }}
          >
            <MessageMarkdown text={selected.content} />
            {selected.card && (
              <div className="update-result">
                <UpdateMetrics card={selected.card} />
              </div>
            )}
            <EvidenceLinks refs={selected.evidenceRefs} onOpenMessage={onOpenMessage} />
            {goalError && (
              <FeedbackToast tone="danger">{t('desktop.goal.openFailed')}</FeedbackToast>
            )}
            <footer className="detail-actions">
              <Button
                type="button"
                variant="secondary"
                className="pill"
                fullWidth
                aria-haspopup="dialog"
                onPress={() => openGoal(selected.goalId)}
              >
                {selected.goalTitle}
              </Button>
            </footer>
          </Drawer>
        )}
      </OverlayPresence>
    </div>
  );
}
function formatUpdateTime(value: string) {
  const date = new Date(value);
  const time = date.toLocaleTimeString(desktopLanguage(), { hour: '2-digit', minute: '2-digit' });
  return `${date.toDateString() === new Date().toDateString() ? t('desktop.goal.today') : date.toLocaleDateString(desktopLanguage(), { month: 'long', day: 'numeric' })} ${time}`;
}
function UpdateMetrics({ card }: { card: NonNullable<GoalUpdate['card']> }) {
  return (
    <>
      <small>{card.title}</small>
      {card.metrics.map((metric, index) => (
        <div className="update-metric" key={index}>
          <div>
            <strong>{metric.label}</strong>
            <p>{metric.target}</p>
            <p>{metric.note}</p>
          </div>
          <b>{metric.value}</b>
        </div>
      ))}
    </>
  );
}
