import { posix, win32 } from 'node:path';
import { ApplicationError, type SessionReferenceProvider } from '@hi-harness/contracts';
import {
  ActionUnavailableError,
  formatReferenceContent,
  WorkspaceError,
  type Harness,
} from '@hi-harness/harness-adapter';

const defaultMaxSearchPages = 5;

export function dshReferences(
  profileId: string,
  resource: () => Promise<Harness>,
  options?: { maxSearchPages?: number },
): SessionReferenceProvider {
  return nativeReferences(
    {
      id: 'dsh:' + profileId,
      profileId,
      label: 'DeepSeek Harness',
      crossProfile: true,
      iconUrl: '/source-deepseek.svg',
      searchable: true,
    },
    resource,
    options,
  );
}

export function nativeReferences(
  source: import('@hi-harness/contracts').SessionReferenceSource,
  resource: () => Promise<Harness>,
  options?: {
    maxSearchPages?: number;
    pageSize?: number;
    readTranscript?: import('./api.js').ReadConversationTranscript | undefined;
  },
): SessionReferenceProvider {
  const maxPages = options?.maxSearchPages ?? defaultMaxSearchPages;
  return {
    ...source,
    async list(query, cursor, listOptions) {
      listOptions?.signal?.throwIfAborted();
      const harness = await resource().catch((error) => {
        if (!(error instanceof ApplicationError && error.code === 'not_found')) throw error;
      });
      if (!harness) return { items: [] };
      const visited = new Set<string>();
      let pages = 0;
      do {
        listOptions?.signal?.throwIfAborted();
        if (cursor) visited.add(cursor);
        const page = await harness
          .searchHistory({
            allProjects: true,
            ...(options?.pageSize && { limit: options.pageSize }),
            query,
            ...(cursor ? { cursor } : {}),
          })
          .catch((error) => {
            if (error instanceof WorkspaceError && error.code === 'rejected')
              throw new ApplicationError('invalid_request', 'Invalid native history cursor');
            if (error instanceof ActionUnavailableError)
              throw new ApplicationError('unavailable', 'Native history is unavailable');
            throw error;
          });
        pages += 1;
        cursor = page.nextCursor;
        if (cursor && visited.has(cursor)) throw new Error('Native history cursor did not advance');
        const items = page.items.map(({ nativeSessionId, title, cwd, updatedAt }) => ({
          id: nativeSessionId,
          title,
          ...(cwd
            ? {
                project: {
                  id: cwd,
                  name: (posix.isAbsolute(cwd) ? posix : win32).basename(cwd) || cwd,
                },
              }
            : {}),
          ...(updatedAt === undefined ? {} : { updatedAt: new Date(updatedAt).toISOString() }),
        }));
        if (items.length || !query || pages >= maxPages) {
          return { items, ...(cursor ? { nextCursor: cursor } : {}) };
        }
      } while (cursor);
      return { items: [] };
    },
    async read({ id, url }) {
      if (!id || url) throw new ApplicationError('invalid_request', 'Expected a native session ID');
      const stored = await options?.readTranscript?.(id);
      if (stored && !stored.external)
        return {
          id,
          title: stored.session.title,
          content: formatReferenceContent(stored.messages),
        };
      try {
        const reference = await (await resource()).readReference(id);
        return {
          id: reference.id,
          title: reference.title,
          // Imported sessions keep their external prefix. Locally submitted turns use saved messages.
          content: stored
            ? formatReferenceContent(
                [
                  ...reference.messages.filter((message) => !message.nativeRunId),
                  ...stored.messages,
                ].sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '')),
              )
            : reference.content,
          ...(reference.updatedAt ? { updatedAt: reference.updatedAt } : {}),
        };
      } catch (error) {
        if (error instanceof WorkspaceError && error.code === 'unavailable')
          throw new ApplicationError('not_found', 'Native transcript is unavailable');
        if (error instanceof WorkspaceError && error.code === 'rejected')
          throw new ApplicationError('invalid_request', error.message);
        if (error instanceof WorkspaceError && ['unknown', 'unsupported'].includes(error.code))
          throw new ApplicationError('unavailable', error.message);
        throw error;
      }
    },
  };
}
