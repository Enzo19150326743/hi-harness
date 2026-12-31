const retryDelays = [500, 1000, 2000];
const batchSize = 100;

// Each observer owns its pending requests and timers. Only successful receipts
// survive temporarily hiding a tab within the same account and conversation.
export function observeVisibleReceipts(
  targets: ReadonlyMap<HTMLElement, string>,
  completed: Set<string>,
  onVisible: (ids: string[]) => void,
  send: (ids: string[]) => Promise<unknown>,
) {
  const visible = new Set<HTMLElement>();
  const pending = new Set<string>();
  const retries = new Set<number>();
  let debounce: number | undefined;
  let disposed = false;

  function visibleIds() {
    const ids = new Set<string>();
    if (disposed || document.visibilityState !== 'visible' || !document.hasFocus()) return ids;
    for (const node of visible) {
      const id = targets.get(node);
      if (!id || !node.isConnected) visible.delete(node);
      else if (!completed.has(id)) ids.add(id);
    }
    return ids;
  }

  async function submit(batch: string[], attempt: number) {
    try {
      await send(batch);
      if (disposed) return;
      for (const id of batch) {
        pending.delete(id);
        completed.add(id);
      }
    } catch {
      if (disposed) return;
      const delay = retryDelays[attempt];
      if (delay === undefined) {
        for (const id of batch) pending.delete(id);
        return;
      }
      // Keep this batch reserved during backoff so scrolling cannot submit it twice.
      const timer = window.setTimeout(() => {
        retries.delete(timer);
        const current = visibleIds();
        const remaining = batch.filter((id) => current.has(id));
        for (const id of batch) if (!current.has(id)) pending.delete(id);
        if (remaining.length) void submit(remaining, attempt + 1);
      }, delay);
      retries.add(timer);
    }
  }

  function flush() {
    const ids = [...visibleIds()].filter((id) => !pending.has(id));
    if (!ids.length) return;
    const batch = ids.slice(0, batchSize);
    for (const id of batch) pending.add(id);
    onVisible(batch);
    void submit(batch, 0);
    if (ids.length > batchSize) schedule();
  }

  function schedule() {
    if (disposed) return;
    window.clearTimeout(debounce);
    debounce = window.setTimeout(flush, 150);
  }

  const observer = new window.IntersectionObserver((entries) => {
    for (const entry of entries) {
      const node = entry.target as HTMLElement;
      if (entry.isIntersecting && entry.intersectionRect.height > 0) visible.add(node);
      else visible.delete(node);
    }
    schedule();
  });
  for (const node of targets.keys()) observer.observe(node);
  window.addEventListener('focus', schedule);
  document.addEventListener('visibilitychange', schedule);
  return {
    observer,
    dispose() {
      disposed = true;
      window.clearTimeout(debounce);
      for (const timer of retries) window.clearTimeout(timer);
      window.removeEventListener('focus', schedule);
      document.removeEventListener('visibilitychange', schedule);
      observer.disconnect();
    },
  };
}
