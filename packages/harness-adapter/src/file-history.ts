import { constants } from 'node:fs';
import { lstat, open, opendir, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { DriverPort, HistoryReferenceContent } from './api.js';
import { WorkspaceError } from './workspace.js';

type Transcript = Pick<HistoryReferenceContent, 'id' | 'cwd' | 'messages'> & { title?: string };
type Entry = { group: string; name: string; path: string; updatedAt: number };
type Summary = Omit<Transcript, 'messages'> & { title: string };
interface FileHistory {
  root: string;
  /** Use this directory only if the primary root has no matching transcripts. */
  fallbackRoot?: string;
  /** Fixed subdirectory within each native project or conversation directory. */
  subdirectory?: string;
  filename: RegExp;
  summaryRequiresFullLog?: boolean;
  parse(
    file: Pick<Entry, 'group' | 'name'>,
    records: Record<string, unknown>[],
  ): Transcript | undefined;
}

export function visibleText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap((part) =>
      typeof part?.text === 'string' && (!part.type || part.type === 'text') && !part.thought
        ? [part.text]
        : [],
    )
    .join('\n');
}

/** A native user turn can include the host's private instructions before the actual request. */
export function referenceInput(text: string) {
  if (!/^(?:\[System Instructions\]|<system-reminder>)/.test(text)) return text;
  const marker = '[Turn initiated directly by the user]\n</system-reminder>\n\n';
  const boundary = text.indexOf(marker);
  return boundary < 0 ? '' : text.slice(boundary + marker.length);
}

export function visibleReferenceMessages(messages: HistoryReferenceContent['messages']) {
  let hidden = false;
  return messages.flatMap((message) => {
    if (message.role !== 'user') return hidden ? [] : [message];
    const text = referenceInput(message.text);
    hidden = !text.trim();
    return hidden ? [] : [{ ...message, text }];
  });
}

function missing(error: unknown) {
  return ['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '');
}

const maxLogBytes = 64 * 1024 * 1024;

async function entries(config: FileHistory, rootPath: string, firstOnly: boolean) {
  const files: Entry[] = [];
  const root = await realpath(rootPath).catch((error) => {
    if (!missing(error)) throw error;
  });
  if (!root) return files;
  for await (const group of await opendir(root)) {
    if (!group.isDirectory()) continue;
    const dir = join(root, group.name, config.subdirectory ?? '');
    try {
      if ((await realpath(dir)) !== dir) continue;
      const names = (await readdir(dir, { withFileTypes: true })).filter(
        (file) => file.isFile() && config.filename.test(file.name),
      );
      for (let i = 0; i < names.length; i += 8) {
        await Promise.all(
          names.slice(i, i + 8).map(async ({ name }) => {
            const path = join(dir, name);
            const stat = await lstat(path).catch((error) => {
              if (!missing(error)) throw error;
            });
            if (stat?.isFile() && stat.size && stat.size <= maxLogBytes)
              files.push({ group: group.name, name, path, updatedAt: stat.mtimeMs });
          }),
        );
        if (firstOnly && files.length) return files;
      }
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }
  return files.sort((a, b) => b.updatedAt - a.updatedAt || a.path.localeCompare(b.path));
}

async function transcript(config: FileHistory, entry: Entry, preview: boolean) {
  try {
    if ((await realpath(entry.path)) !== entry.path) return;
    const file = await open(
      entry.path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile()) return;
      const json = entry.name.endsWith('.json');
      const size =
        preview && !json && !config.summaryRequiresFullLog ? Math.min(stat.size, 65536) : stat.size;
      if (size > maxLogBytes) throw new WorkspaceError('rejected', 'Session log too large');
      const buffer = Buffer.alloc(size);
      let bytesRead = 0;
      while (bytesRead < size) {
        const part = await file.read(buffer, bytesRead, size - bytesRead, bytesRead);
        if (!part.bytesRead) return;
        bytesRead += part.bytesRead;
      }
      const text = buffer.toString('utf8');
      const lines = json ? [text] : text.split('\n');
      const tail = json ? undefined : lines.pop();
      const records = lines.filter((line) => line.trim()).map((line) => JSON.parse(line));
      // A writer can still be appending the last JSONL record. Completed lines must parse.
      if (bytesRead === stat.size && tail?.trim()) {
        try {
          records.push(JSON.parse(tail));
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
      }
      const result = config.parse(
        entry,
        records.filter((row) => row && typeof row === 'object' && !Array.isArray(row)),
      );
      if (!result?.id || result.id.length > 1000 || /[/\\\0]/.test(result.id)) return;
      result.messages = visibleReferenceMessages(result.messages);
      const title =
        result.title?.trim() || result.messages.find((m) => m.role === 'user')?.text.trim();
      if (!title && bytesRead === stat.size) return;
      return { ...result, title: (title || result.id).slice(0, 200) };
    } finally {
      await file.close();
    }
  } catch (error) {
    if (missing(error) || error instanceof SyntaxError) return;
    throw error;
  }
}

/** A file-only reader has no CLI connection, session writer, or model credentials. */
export function fileHistoryDriver(name: string, config: FileHistory): DriverPort {
  const unsupported = { status: 'unsupported', reason: 'Read-only history' } as const;
  const reject = async (): Promise<never> => {
    throw new WorkspaceError('unsupported');
  };
  const capabilities = { tools: false, systemPrompt: false, resume: false };
  let index: Promise<Entry[]> | undefined;
  let expires = 0;
  const summaries = new Map<Entry, Summary | undefined>();
  async function inventory(firstOnly: boolean) {
    const files = await entries(config, config.root, firstOnly);
    return files.length || !config.fallbackRoot
      ? files
      : entries(config, config.fallbackRoot, firstOnly);
  }
  async function hasFiles() {
    if (index && Date.now() < expires) return (await index).length > 0;
    return (await inventory(true)).length > 0;
  }
  async function catalog() {
    if (!index || Date.now() >= expires) {
      summaries.clear();
      expires = Date.now() + 30_000;
      index = inventory(false).catch((error) => {
        index = undefined;
        throw error;
      });
    }
    return index;
  }
  async function summarize(entry: Entry) {
    if (!summaries.has(entry)) {
      const result = await transcript(config, entry, true);
      if (!result) summaries.set(entry, undefined);
      else {
        const { messages: _, ...summary } = result;
        summaries.set(entry, summary);
      }
    }
    return summaries.get(entry);
  }
  return {
    name,
    capabilities,
    describe: async () => ({
      name,
      version: null,
      availability: (await hasFiles()) ? 'ready' : 'unavailable',
      capabilities: {
        ...capabilities,
        events: false,
        interrupt: false,
        steer: false,
        nativeApprovals: false,
      },
    }),
    describeCapabilities: async () => ({
      protocolVersion: 1,
      configuration: [],
      capabilities: {
        'history.search': { status: 'supported' },
        'history.read': unsupported,
        'session.create': unsupported,
        'session.resume': unsupported,
        'session.fork': unsupported,
        'session.instructions': unsupported,
        'session.updateInstructions': unsupported,
        'session.updateModel': unsupported,
        'turn.start': unsupported,
        'turn.reconcile': unsupported,
        'turn.reconcilePersisted': unsupported,
      },
    }),
    async listHistorySessions({ query, cursor, limit = 10 } = {}) {
      let offset = Number(cursor ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0)
        throw new WorkspaceError('rejected', 'Invalid history cursor');
      const files = await catalog();
      const needle = query?.trim().toLowerCase();
      const items = [];
      const end = Math.min(files.length, offset + Math.max(limit, 100));
      while (offset < end && items.length < limit) {
        const file = files[offset++]!;
        const summary = await summarize(file);
        if (!summary) continue;
        const { id, title, cwd } = summary;
        if (needle && ![id, title, cwd].some((v) => v?.toLowerCase().includes(needle))) continue;
        items.push({
          nativeSessionId: id,
          nativeSessionVersion: id,
          title,
          ...(cwd && { cwd }),
          updatedAt: file.updatedAt,
        });
      }
      return { items, ...(offset < files.length && { nextCursor: String(offset) }) };
    },
    async readHistoryReference(id) {
      if (!id || /[/\\\0]/.test(id)) throw new WorkspaceError('unavailable');
      // Resolve only through the native inventory. A caller-supplied ID is never a path.
      for (const entry of await catalog()) {
        if ((await summarize(entry))?.id !== id) continue;
        const result = await transcript(config, entry, false);
        if (result?.id === id)
          return { ...result, updatedAt: new Date(entry.updatedAt).toISOString() };
        break;
      }
      throw new WorkspaceError('unavailable');
    },
    create: reject,
    resume: reject,
    run: reject,
    close: reject,
    async dispose() {
      summaries.clear();
      index = undefined;
    },
  };
}
