import { useEffect, useState } from 'react';
import type { ChatEvidenceSource } from '@hi-harness/contracts';
import { client } from '../../host/chat-client.js';
import { desktopLanguage, t } from '../../i18n/locale.js';
import { MessageMarkdown } from './messages/message-markdown.js';
import './followups.css';

const messageId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function EvidenceLinks({
  refs,
  onOpenMessage,
}: {
  refs: readonly string[];
  onOpenMessage?: ((source: ChatEvidenceSource) => void) | undefined;
}) {
  const sources = refs.filter((ref) => ref.trim());
  const ids = onOpenMessage
    ? [...new Set(sources.filter((ref) => messageId.test(ref)))].join(',')
    : '';
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ ids: string; rows: readonly ChatEvidenceSource[] }>();
  const messages = result?.ids === ids ? result.rows : undefined;
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open || !ids || messages) return;
    let current = true;
    setFailed(false);
    void client.chatEvidenceSources(ids.split(',')).then(
      (rows) => {
        if (current) setResult({ ids, rows });
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [open, ids, attempt, messages]);
  if (!sources.length) return null;
  return (
    <details
      className="followup-evidence ui-disclosure"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{t('desktop.followupLinks.summary', { count: sources.length })}</summary>
      {sources.map((ref, index) => {
        if (!onOpenMessage || !messageId.test(ref))
          return (
            <div key={index}>
              <MessageMarkdown text={/^https?:\/\/\S+$/.test(ref) ? `[${ref}](${ref})` : ref} />
            </div>
          );
        if (!messages && !failed) return null;
        const source = messages?.find((item) => item.messageId === ref);
        if (!source) return <p key={index}>{ref}</p>;
        return (
          <button
            className="evidence-message"
            type="button"
            key={index}
            onClick={() => onOpenMessage(source)}
          >
            <span>
              {source.purpose === 'main' ? t('desktop.chat.mainChat') : source.title} ·{' '}
              {new Date(source.createdAt).toLocaleString(desktopLanguage())}
            </span>
            <span>{source.preview || t('desktop.quotes.jumpToOriginal')}</span>
          </button>
        );
      })}
      {open &&
        ids &&
        !messages &&
        (failed ? (
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>
            {t('desktop.evidence.retry')}
          </button>
        ) : (
          <p role="status">{t('desktop.action.loading')}</p>
        ))}
    </details>
  );
}
