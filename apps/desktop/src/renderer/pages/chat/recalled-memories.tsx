import { useId, useRef, useState } from 'react';
import type { MemoryEntry } from '@hh/client-sdk';
import type { RecalledMemorySummary } from '@hh/contracts';
import { client } from '../../host/chat-client.js';
import { t } from '../../i18n/locale.js';
import { Icon, IconButton } from '../../ui/components.js';
import { LoadingLabel } from '../../ui/loading.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { MemoryDetail, MemoryDialog } from '../memory/memory-page.js';
import {
  recalledMemoryAge,
  recalledMemorySourceLabel,
  recalledMemoryTriggerLabel,
} from './recalled-memories-format.js';
import './recalled-memories.css';

export function RecalledMemories({
  memories,
  replyCreatedAt,
}: {
  memories: readonly RecalledMemorySummary[];
  replyCreatedAt: string;
}) {
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<{
    item: RecalledMemorySummary;
    trigger: HTMLButtonElement;
  }>();
  const [detail, setDetail] = useState<MemoryEntry>();
  const [detailError, setDetailError] = useState('');
  const opening = useRef(0);
  const listId = useId();

  if (!memories.length) return null;

  function closeDetail() {
    ++opening.current;
    setSelection(undefined);
    setDetail(undefined);
    setDetailError('');
  }

  async function openMemory(item: RecalledMemorySummary, trigger: HTMLButtonElement) {
    if (!item.memoryId) return;
    const request = ++opening.current;
    setSelection({ item, trigger });
    setDetail(undefined);
    setDetailError('');
    try {
      const full = await client.memoryEntry(item.memoryId);
      if (request === opening.current) setDetail(full);
    } catch (reason) {
      if (request === opening.current)
        setDetailError(reason instanceof Error ? reason.message : t('desktop.memory.readFailed'));
    }
  }

  return (
    <div className="recalled-memories">
      <button
        type="button"
        className="recalled-memories-toggle"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((current) => !current)}
      >
        <Icon name="memory" />
        <span>{recalledMemoryTriggerLabel(memories.length)}</span>
        <span className="recalled-memories-chevron" aria-hidden="true">
          <Icon name="chevron" />
        </span>
      </button>
      {open && (
        <ul
          id={listId}
          className="recalled-memories-list"
          aria-label={t('desktop.chat.recalledMemories.listLabel')}
        >
          {memories.map((item, index) => {
            const source = recalledMemorySourceLabel(item.source);
            const age = recalledMemoryAge(item.occurredAt, replyCreatedAt);
            const heading = item.title || item.excerpt;
            const body = (
              <>
                <span className="recalled-memory-meta">
                  <span>{source}</span>
                  {age && (
                    <>
                      <span aria-hidden="true">·</span>
                      <time dateTime={item.occurredAt} data-ui-tooltip={item.occurredAt}>
                        {age}
                      </time>
                    </>
                  )}
                </span>
                {item.title && <span className="recalled-memory-title">{item.title}</span>}
                <p className="recalled-memory-excerpt">{item.excerpt}</p>
              </>
            );
            return (
              <li
                key={item.memoryId ?? item.path ?? `${item.source}:${index}`}
                className="recalled-memory-item"
              >
                {item.memoryId ? (
                  <button
                    type="button"
                    className="recalled-memory-card recalled-memory-button"
                    aria-label={t('desktop.chat.recalledMemories.open', { title: heading })}
                    onClick={(event) => void openMemory(item, event.currentTarget)}
                  >
                    {body}
                  </button>
                ) : (
                  <div className="recalled-memory-card">{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {selection && (
        <MemoryDialog
          className="memory-dialog memory-entry-dialog"
          label={detail?.title ?? selection.item.title ?? selection.item.excerpt}
          trigger={selection.trigger}
          onClose={closeDetail}
        >
          {detail ? (
            <MemoryDetail
              entry={detail}
              onClose={closeDetail}
              onChanged={(updated, action) => {
                if (action === 'deleted') closeDetail();
                else setDetail(updated);
              }}
            />
          ) : (
            <section>
              <header className="memory-detail-head">
                <h2 tabIndex={-1}>{selection.item.title ?? selection.item.excerpt}</h2>
                <IconButton icon="close" label={t('desktop.memory.close')} onClick={closeDetail} />
              </header>
              <div className="memory-dialog-body">
                {detailError ? (
                  <FeedbackToast tone="danger">{detailError}</FeedbackToast>
                ) : (
                  <LoadingLabel>{t('desktop.memory.loading')}</LoadingLabel>
                )}
              </div>
            </section>
          )}
        </MemoryDialog>
      )}
    </div>
  );
}
