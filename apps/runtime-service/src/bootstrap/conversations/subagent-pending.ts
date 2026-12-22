import type { RequestContext } from '@hi-harness/contracts';
import type { SqliteStorageHandle, StoredRecord } from '@hi-harness/storage';

type Pending = { pending: boolean; context: RequestContext };
const pageSize = 100;
const parallelReads = 4;
const maxIdleScopes = 64;

// The bridge owns all writes. Cache identities only, and always re-read the payload.
// Cold scans rebuild the index from SQLite. A partially read index is never reused.
export function pendingChildren<T extends Pending>(
  storage: SqliteStorageHandle,
  collection: string,
) {
  const scopes = new Map<string, { ids: Set<string>; ready: boolean }>();
  const idle = new Set<string>();
  function scan(context: RequestContext, key: string) {
    idle.delete(key);
    const index = scopes.get(key) ?? { ids: new Set<string>(), ready: false };
    scopes.set(key, index);
    const snapshot = index.ready ? [...index.ids] : undefined;
    const active = (row: StoredRecord<T>) =>
      row.value.pending && row.value.context.principalId === context.principalId;
    return async (cursor?: string) => {
      if (!snapshot) {
        const page = await storage.transaction(context, (tx) =>
          tx.list<T>(collection, { limit: pageSize, ...(cursor ? { cursor } : {}) }),
        );
        const items = page.items.filter(active);
        for (const row of items) index.ids.add(row.id);
        index.ready = !page.nextCursor;
        return { items, nextCursor: page.nextCursor };
      }
      const offset = Number(cursor ?? 0);
      const batch = snapshot.slice(offset, offset + pageSize);
      // Delete before reading so concurrent observations can put a changed ID back.
      for (const id of batch) index.ids.delete(id);
      try {
        const items = await storage.transaction(context, async (tx) => {
          const rows: StoredRecord<T>[] = [];
          for (const id of batch) {
            const row = await tx.get<T>(collection, id);
            if (row && active(row)) rows.push(row);
          }
          return rows;
        });
        for (const row of items) index.ids.add(row.id);
        const end = offset + batch.length;
        return { items, nextCursor: end < snapshot.length ? String(end) : undefined };
      } catch (error) {
        for (const id of batch) index.ids.add(id);
        throw error;
      }
    };
  }
  return {
    scan,
    observe(key: string, id: string) {
      idle.delete(key);
      scopes.get(key)?.ids.add(id);
    },
    idle(key: string) {
      // Evict only settled owners. The next scan rebuilds from durable rows.
      idle.add(key);
      if (idle.size > maxIdleScopes) {
        const oldest = idle.values().next().value!;
        idle.delete(oldest);
        scopes.delete(oldest);
      }
    },
    async consume(
      rows: StoredRecord<T>[],
      worker: (rows: IterableIterator<StoredRecord<T>>) => Promise<void>,
    ) {
      // Each worker claims the next distinct thread. Join all workers before
      // releasing the scope lease, even if one of them fails during shutdown.
      const iterator = rows.values();
      const settled = await Promise.allSettled(
        Array.from({ length: Math.min(parallelReads, rows.length) }, () => worker(iterator)),
      );
      for (const result of settled) if (result.status === 'rejected') throw result.reason;
    },
    close() {
      scopes.clear();
      idle.clear();
    },
  };
}
