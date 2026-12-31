import type {
  Page,
  SessionReferenceItem,
  SessionReferenceProjectPage,
  SessionReferenceProjectsInput,
  SessionReferenceSource,
} from '@hi-harness/contracts';

export const referenceMenuLimit = 3;

export function chatReferenceSources(
  catalog: readonly SessionReferenceSource[],
  profileId?: string,
) {
  const rank = (source: SessionReferenceSource) =>
    !source.profileId ? 1 : source.profileId === profileId ? 0 : 2;
  return catalog
    .filter((source) => source.crossProfile || !source.profileId || source.profileId === profileId)
    .sort((a, b) => rank(a) - rank(b));
}

export function isSearchableReferenceSource(source: SessionReferenceSource) {
  return source.searchable === true;
}

export type ReadSessions = (input: {
  sourceId: string;
  query: string;
  cursor?: string;
}) => Promise<Page<SessionReferenceItem>>;

/** Reuse the warmed first page within this composer and identity, never reference bodies. */
export function createReferenceSessionReader(read: ReadSessions, identity: () => string | null) {
  let scope = identity();
  const firstPages = new Map<string, { result: ReturnType<ReadSessions>; expiresAt: number }>();
  return (input: Parameters<ReadSessions>[0]) => {
    const current = identity();
    if (current !== scope) {
      scope = current;
      firstPages.clear();
    }
    if (input.query || input.cursor) return read(input);
    const cached = firstPages.get(input.sourceId);
    if (cached && cached.expiresAt > Date.now()) return cached.result;
    const entry = { result: read(input), expiresAt: Infinity };
    firstPages.set(input.sourceId, entry);
    void entry.result.then(
      () => {
        entry.expiresAt = Date.now() + 30_000;
      },
      () => {
        if (firstPages.get(input.sourceId) === entry) firstPages.delete(input.sourceId);
      },
    );
    return entry.result;
  };
}

// Only stable service codes become user-facing feedback. Native errors may carry private data.
export function referenceFailure(error: unknown) {
  const code = error instanceof Error ? error.message : error;
  switch (code) {
    case 'harness_cli_missing':
    case 'harness_startup_failed':
    case 'rate_limited':
    case 'not_found':
    case 'unavailable':
      return code;
    case 'unauthorized':
    case 'unauthenticated':
    case 'not_connected':
      return 'not_connected';
    case 'forbidden':
    case 'insufficient_scope':
      return 'forbidden';
    default:
      return 'unknown';
  }
}
export type ReferenceFailure = ReturnType<typeof referenceFailure>;

export interface ReferencePage {
  source: SessionReferenceSource;
  items: readonly SessionReferenceItem[];
  nextCursor: string | undefined;
  failure?: ReferenceFailure;
}

function needsRuntimeSettings(failure: ReferenceFailure) {
  return failure === 'harness_cli_missing' || failure === 'harness_startup_failed';
}

export function referenceMenuState(
  pages: readonly ReferencePage[],
  pendingSources: readonly string[],
) {
  const failures = [
    ...new Set(pages.map((page) => page.failure).filter((value) => value !== undefined)),
  ];
  const needsSetup = failures.some(needsRuntimeSettings);
  const usable = pages.some(({ source, failure }) => {
    if (pendingSources.includes(source.id)) return false;
    if (!failure) return true;
    // Project libraries query a separate endpoint from the menu's flat session list.
    return (
      source.hasProjects &&
      !needsRuntimeSettings(failure) &&
      failure !== 'not_connected' &&
      failure !== 'forbidden'
    );
  });
  const action = usable ? 'more' : needsSetup ? 'settings' : undefined;
  const busy = pages.some((page) => pendingSources.includes(page.source.id));
  return { action, busy, failures, needsSetup } as const;
}

/** Each source has its own cursor; a failed source must not discard the others. */
export async function loadReferencePages(
  sources: readonly SessionReferenceSource[],
  query: string,
  read: ReadSessions,
  previous?: readonly ReferencePage[],
  onPage?: (page: ReferencePage) => void,
): Promise<ReferencePage[]> {
  const pages = previous ?? sources.map((source) => ({ source, items: [], nextCursor: undefined }));
  return Promise.all(
    pages.map(async (page) => {
      if (previous && !page.nextCursor) return page;
      let next: ReferencePage;
      try {
        const result = await read({
          sourceId: page.source.id,
          query,
          ...(page.nextCursor ? { cursor: page.nextCursor } : {}),
        });
        const unique = new Map([...page.items, ...result.items].map((item) => [item.id, item]));
        next = {
          source: page.source,
          items: [...unique.values()],
          nextCursor: result.nextCursor,
        };
      } catch (error) {
        next = { ...page, failure: referenceFailure(error) };
      }
      onPage?.(next);
      return next;
    }),
  );
}

/** Keep sources grouped, including when several configurations share one source label. */
export function referenceGroups(pages: readonly ReferencePage[]) {
  const groups = new Map<string, ReferencePage[]>();
  for (const page of pages) {
    const group = groups.get(page.source.label) ?? [];
    group.push(page);
    groups.set(page.source.label, group);
  }
  return [...groups].map(([label, pages]) => {
    const items = pages.flatMap(({ source, items }) => items.map((item) => ({ ...item, source })));
    items.sort(
      (a, b) =>
        (b.updatedAt ? Date.parse(b.updatedAt) : 0) - (a.updatedAt ? Date.parse(a.updatedAt) : 0),
    );
    return { label, pages, items };
  });
}

export type ReadProjects = (
  input: SessionReferenceProjectsInput,
) => Promise<SessionReferenceProjectPage[]>;

type LibraryItems = ReturnType<typeof referenceGroups>[number]['items'];
interface LibrarySectionBase {
  key: string;
  items: LibraryItems;
}
export interface LibraryProject extends LibrarySectionBase {
  source: SessionReferenceSource;
  project: SessionReferenceProjectPage['project'];
  nextCursor?: string;
}
interface LibrarySource extends LibrarySectionBase {
  pages: ReferencePage[];
}
export type LibrarySection = LibraryProject | LibrarySource;

/** Flat native cursors can span multiple projects. Group the loaded rows without consuming the next page. */
export function libraryProjectGroups(section: LibrarySection) {
  if ('project' in section)
    return [{ key: section.key, project: section.project, items: section.items }];
  if (!section.items.some((item) => item.source.profileId && item.project))
    return [{ key: section.key, project: undefined, items: section.items }];
  const groups = new Map<
    string,
    { key: string; project: SessionReferenceItem['project'] | null; items: LibraryItems }
  >();
  for (const item of section.items) {
    const key = JSON.stringify([item.source.id, item.project?.id]);
    let group = groups.get(key);
    if (!group) {
      group = { key, project: item.project ?? null, items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  return [...groups.values()];
}

export async function loadReferenceLibrary(
  sources: readonly SessionReferenceSource[],
  query: string,
  readSessions: ReadSessions,
  readProjects: ReadProjects,
): Promise<{ sections: LibrarySection[]; failed: boolean }> {
  const [flat, grouped] = await Promise.all([
    loadReferencePages(
      sources.filter((source) => !source.hasProjects),
      query,
      readSessions,
    ),
    Promise.allSettled(
      sources
        .filter((source) => source.hasProjects)
        .map(async (source) => {
          const groups = await readProjects({ sourceId: source.id, query });
          return groups.map(
            ({ project, items, nextCursor }): LibraryProject => ({
              key: JSON.stringify([source.id, project?.id ?? null]),
              source,
              project,
              items: items.map((item) => ({ ...item, source })),
              ...(nextCursor ? { nextCursor } : {}),
            }),
          );
        }),
    ),
  ]);
  const projects = grouped.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
  projects.sort(
    (a, b) =>
      Number(b.project !== null) - Number(a.project !== null) ||
      (b.items[0]?.updatedAt ?? '').localeCompare(a.items[0]?.updatedAt ?? ''),
  );
  const source = referenceGroups(flat)[0];
  return {
    sections: [
      ...projects,
      ...(source ? [{ key: 'source', pages: flat, items: source.items }] : []),
    ],
    failed:
      flat.some((page) => page.failure) || grouped.some(({ status }) => status === 'rejected'),
  };
}

export async function expandReferenceProject(
  section: LibraryProject,
  query: string,
  readProjects: ReadProjects,
): Promise<LibraryProject> {
  const [page] = await readProjects({
    sourceId: section.source.id,
    query,
    projectId: section.project?.id ?? null,
    cursor: section.nextCursor,
  });
  const unique = new Map(section.items.map((item) => [item.id, item]));
  for (const item of page?.items ?? []) unique.set(item.id, { ...item, source: section.source });
  const { nextCursor: _previousCursor, ...rest } = section;
  return {
    ...rest,
    items: [...unique.values()],
    ...(page?.nextCursor ? { nextCursor: page.nextCursor } : {}),
  };
}
