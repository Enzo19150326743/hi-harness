import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { client, deviceClient } from './chat-client.js';
import { observeVisibleReceipts } from './visible-receipts.js';

// A mounted background tab, a preloaded card and a system banner are not reads.
type ReceiptSource =
  | { kind: 'speak'; conversationId: string | undefined }
  | { kind: 'progress'; onVisible: (ids: string[]) => void }
  | { kind: 'todo' };

export function useVisibleReceipts(scopeKey: string, active: boolean, source: ReceiptSource) {
  const { kind } = source;
  const conversationId = source.kind === 'speak' ? source.conversationId : undefined;
  const onVisible = source.kind === 'progress' ? source.onVisible : undefined;
  const targets = useRef(new Map<HTMLElement, string>());
  const observer = useRef<IntersectionObserver | undefined>(undefined);
  const completed = useMemo(() => new Set<string>(), [scopeKey, kind, conversationId]);
  const onRead = useRef(onVisible);
  useLayoutEffect(() => {
    onRead.current = onVisible;
  }, [onVisible]);
  const attach = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return;
      const id = node.dataset.chatMessage ?? node.dataset.updateId ?? node.dataset.taskId;
      if (!id) return;
      targets.current.set(node, id);
      observer.current?.observe(node);
      return () => {
        observer.current?.unobserve(node);
        targets.current.delete(node);
        completed.delete(id);
      };
    },
    [completed],
  );
  useLayoutEffect(() => {
    if (!active || !window.IntersectionObserver || (kind === 'speak' && !conversationId)) return;
    const receipts = observeVisibleReceipts(
      targets.current,
      completed,
      (ids) => onRead.current?.(ids),
      (ids) =>
        kind === 'speak'
          ? client.markNotificationsRead(conversationId!, ids)
          : deviceClient.markItemsRead(kind, ids),
    );
    observer.current = receipts.observer;
    return () => {
      receipts.dispose();
      observer.current = undefined;
    };
  }, [active, completed, conversationId, kind]);
  return attach;
}
